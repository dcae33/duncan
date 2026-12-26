import { basename, relative, resolve } from "node:path";
import { type LineCommand, readLine } from "./shell-line.js";

/** Whether a shell line writes a file: what it redirects to or gives a writing command, and not what it only reads. */

const INTERPRETERS = new Set(["node", "nodejs", "bun", "deno", "npx", "tsx", "ts-node", "python", "python3"]);
const SHELLS = new Set(["bash", "sh", "zsh"]);

/** Calls in a script that write the file their first argument names; a second group of its own marks a name held in a variable. */
const WRITE_CALLS: readonly RegExp[] = [
  /\bwriteFile(?:Sync)?\(\s*(["'`])(.*?)\1/g,
  /\bopen\(\s*(["'])(.*?)\1\s*,\s*["'][wa]/g,
  /\bPath\(\s*(["'])(.*?)\1\s*\)\.write_(?:text|bytes)/g,
];
const WRITE_BY_VARIABLE = /\bwriteFile(?:Sync)?\(\s*([A-Za-z_$][\w$]*)\s*,/g;

function scriptWrites(script: string, isFile: (word: string) => boolean): boolean {
  if (WRITE_CALLS.some((call) => [...script.matchAll(call)].some((match) => isFile(match[2])))) return true;
  return [...script.matchAll(WRITE_BY_VARIABLE)].some(([, name]) => {
    const given = new RegExp(`(?<![\\w$])${name.replace(/\$/g, "\\$")}\\s*=\\s*(["'\`])(.*?)\\1`).exec(script)?.[2];
    return given !== undefined && isFile(given);
  });
}

interface Place {
  folder: string;
  path: string;
  /** The folder the line has moved to so far. */
  at: string;
  variables: Map<string, string>;
}

function commandWrites(command: LineCommand, place: Place): boolean {
  const filled = (word: string): string => word.replace(/\$\{?(\w+)\}?/g, (all, name: string) => place.variables.get(name) ?? all);
  const words = command.words.map(filled);
  while (/^\w+=/.test(words[0] ?? "")) {
    const [name, ...value] = (words.shift() as string).split("=");
    place.variables.set(name, value.join("="));
  }
  const isFile = (word: string): boolean => word !== "" && relative(place.folder, resolve(place.at, word)) === place.path;
  if (command.redirected.map(filled).some(isFile)) return true;

  const [first = "", ...given] = words;
  const program = basename(first);
  const operands = given.filter((word) => !word.startsWith("-"));
  const inPlace = (flag: RegExp): boolean => given.some((word) => flag.test(word)) && operands.some(isFile);
  const isPatched = (): boolean => command.documents.some((document) => document.split("\n").some((row) => row.startsWith("+++ ") && isFile(row.slice(4).split("\t")[0].replace(/^b\//, ""))));
  /** A file copied or moved onto the file, by its own name or into the file's folder. */
  const isLandedOn = (): boolean => {
    const last = operands.at(-1);
    if (operands.length < 2 || last === undefined) return false;
    return isFile(last) || operands.slice(0, -1).some((source) => isFile(`${last}/${basename(source)}`));
  };
  if (program === "cd") {
    place.at = resolve(place.at, given[0] ?? ".");
    return false;
  }
  if (program === "tee" || program === "rm" || program === "truncate") return operands.some(isFile);
  if (program === "sed") return inPlace(/^(-[A-Za-z]*i|--in-place)/);
  if (program === "perl") return inPlace(/^-[A-Za-z0-9]*i/);
  if (program === "patch") return operands.some(isFile) || isPatched();
  if (program === "git") return given[0] === "apply" && isPatched();
  if (program === "cp") return isLandedOn();
  // A file moved away is broken as one removed is.
  if (program === "mv") return isLandedOn() || operands.slice(0, -1).some(isFile);
  if (SHELLS.has(program)) {
    const scripts = [...command.documents, ...(given.includes("-c") ? [given[given.indexOf("-c") + 1] ?? ""] : [])];
    return scripts.some((script) => writesFrom(script, { ...place }));
  }
  return INTERPRETERS.has(program) && [...given, ...command.documents].some((script) => scriptWrites(script, isFile));
}

const writesFrom = (line: string, place: Place): boolean => readLine(line).commands.some((command) => commandWrites(command, place));

/** Whether the line, begun in the folder, writes the file at the path from that folder. */
export const writesFile = (line: string, path: string, folder: string): boolean => writesFrom(line, { folder, path, at: folder, variables: new Map() });
