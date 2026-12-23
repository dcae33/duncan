import { readdirSync, readFileSync } from "node:fs";
import { join, posix, sep } from "node:path";
import ts from "typescript";
import type { Layer, LayerMap } from "../../layers.js";

/** An import from one file to another, both as paths below the source. */
export interface ImportPair {
  from: string;
  to: string;
}

export interface LayerFindings {
  /** Imports of a file in a higher layer. */
  upward: ImportPair[];
  /** Imports of an add-on by an add-on whose line does not name it. */
  unnamed: ImportPair[];
  /** Add-ons a line names and no file of that add-on imports, as "add-on: named". */
  unused: string[];
  /** Add-ons whose lines name each other in a circle, each circle sorted. */
  circles: string[][];
  /** Folders and files at the top of the source the map does not hold. */
  unmapped: string[];
  /** Lines of the map the source has no folder or file for. */
  gone: string[];
  /** Imports whose path is computed, which nobody can place in a layer. */
  unreadable: string[];
}

const HEIGHT: Record<Layer, number> = { core: 0, runner: 1, "add-on": 2, above: 3 };

const TESTS = "__tests__";

export const topOf = (file: string): string => file.split("/")[0];

function sourceFiles(source: string): string[] {
  return readdirSync(source, { recursive: true, encoding: "utf-8" })
    .map((file) => file.split(sep).join("/"))
    .filter((file) => file.endsWith(".ts") && topOf(file) !== TESTS)
    .sort();
}

/** The expression that names the file an import takes from, in each form an import has, or undefined for any other node. */
function importedPath(node: ts.Node): ts.Node | undefined {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return node.moduleSpecifier;
  if (ts.isImportTypeNode(node)) return ts.isLiteralTypeNode(node.argument) ? node.argument.literal : node.argument;
  if (ts.isExternalModuleReference(node)) return node.expression;
  if (ts.isCallExpression(node)) {
    const called = node.expression;
    if (called.kind === ts.SyntaxKind.ImportKeyword) return node.arguments[0];
    if (ts.isIdentifier(called) && called.text === "require") return node.arguments[0];
  }
  return undefined;
}

/** Every import between files of the source, once a pair, and those whose path is computed. */
export function readImports(source: string): { pairs: ImportPair[]; unreadable: string[] } {
  const pairs = new Map<string, ImportPair>();
  const unreadable: string[] = [];
  for (const from of sourceFiles(source)) {
    const text = readFileSync(join(source, from), "utf-8");
    const file = ts.createSourceFile(from, text, ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node): void => {
      const path = importedPath(node);
      if (path && ts.isStringLiteralLike(path)) {
        if (path.text.startsWith(".")) {
          const to = posix.join(posix.dirname(from), path.text).replace(/\.js$/, ".ts");
          pairs.set(`${from} ${to}`, { from, to });
        }
      } else if (path) {
        const line = file.getLineAndCharacterOfPosition(node.getStart()).line + 1;
        unreadable.push(`${from}:${line}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return { pairs: [...pairs.values()], unreadable };
}

/** The groups of names that reach each other, each sorted; a name alone counts only when it names itself. */
export function circlesOf(uses: ReadonlyMap<string, ReadonlySet<string>>): string[][] {
  const reach = new Map<string, Set<string>>();
  for (const start of uses.keys()) {
    const seen = new Set<string>();
    const open = [...(uses.get(start) ?? [])];
    for (let next = open.pop(); next !== undefined; next = open.pop()) {
      if (seen.has(next)) continue;
      seen.add(next);
      open.push(...(uses.get(next) ?? []));
    }
    reach.set(start, seen);
  }
  const circles = new Map<string, string[]>();
  for (const [name, seen] of reach) {
    if (!seen.has(name)) continue;
    const circle = [...seen].filter((other) => reach.get(other)?.has(name)).sort();
    circles.set(circle.join(" "), circle);
  }
  return [...circles.values()];
}

/** The folders of one layer that use each other in a circle. */
export function folderCircles(source: string, map: LayerMap, layer: Layer): string[][] {
  const uses = new Map<string, Set<string>>();
  for (const { from, to } of readImports(source).pairs) {
    const [user, used] = [topOf(from), topOf(to)];
    if (user === used || map[user]?.layer !== layer || map[used]?.layer !== layer) continue;
    uses.set(user, (uses.get(user) ?? new Set()).add(used));
  }
  return circlesOf(uses);
}

export function checkLayers(source: string, map: LayerMap): LayerFindings {
  const { pairs, unreadable } = readImports(source);
  const tops = new Set(sourceFiles(source).map(topOf));
  const upward: ImportPair[] = [];
  const unnamed: ImportPair[] = [];
  const used = new Set<string>();
  for (const pair of pairs) {
    const from = map[topOf(pair.from)];
    const to = map[topOf(pair.to)];
    if (!from || !to) continue;
    if (HEIGHT[from.layer] < HEIGHT[to.layer]) upward.push(pair);
    if (from.layer !== "add-on" || to.layer !== "add-on" || topOf(pair.from) === topOf(pair.to)) continue;
    used.add(`${topOf(pair.from)}: ${topOf(pair.to)}`);
    if (!from.uses?.includes(topOf(pair.to))) unnamed.push(pair);
  }
  const lines = Object.entries(map).map(([name, part]) => [name, new Set(part.uses ?? [])] as const);
  return {
    upward,
    unnamed,
    unused: lines.flatMap(([name, uses]) => [...uses].map((other) => `${name}: ${other}`)).filter((line) => !used.has(line)),
    circles: circlesOf(new Map(lines)),
    unmapped: [...tops].filter((name) => !Object.hasOwn(map, name)),
    gone: Object.keys(map).filter((name) => !tops.has(name)),
    unreadable,
  };
}

/** For each command of the command line, the files its function imports, and those of the functions beside it that it calls. */
export function commandImports(commandLine: string): Map<string, Set<string>> {
  const file = ts.createSourceFile("cli.ts", readFileSync(commandLine, "utf-8"), ts.ScriptTarget.Latest, true);
  const functions = new Map<string, { names: Set<string>; imports: Set<string> }>();
  const commands = new Map<string, string>();
  for (const statement of file.statements) {
    if (!ts.isFunctionDeclaration(statement) || statement.name === undefined) continue;
    const names = new Set<string>();
    const imports = new Set<string>();
    const visit = (node: ts.Node): void => {
      const path = ts.isImportTypeNode(node) ? undefined : importedPath(node);
      if (path && ts.isStringLiteralLike(path) && path.text.startsWith(".")) imports.add(posix.normalize(path.text).replace(/\.js$/, ".ts"));
      if (ts.isIdentifier(node)) names.add(node.text);
      if (ts.isVariableDeclaration(node) && node.name.getText() === "handlers" && node.initializer && ts.isObjectLiteralExpression(node.initializer)) {
        for (const entry of node.initializer.properties) {
          if (ts.isPropertyAssignment(entry) && ts.isStringLiteral(entry.name)) commands.set(entry.name.text, entry.initializer.getText());
        }
        return;
      }
      ts.forEachChild(node, visit);
    };
    visit(statement);
    functions.set(statement.name.text, { names, imports });
  }
  const importsOf = (name: string, seen: Set<string>): string[] => {
    const found = functions.get(name);
    if (found === undefined || seen.has(name)) return [];
    seen.add(name);
    return [...found.imports, ...[...found.names].flatMap((called) => importsOf(called, seen))];
  };
  return new Map([...commands].map(([command, name]) => [command, new Set(importsOf(name, new Set()))]));
}
