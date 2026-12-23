import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

/** The source read as code, without its comments: nothing but the starter starts a model, and nothing but the defaults names one. */

const SOURCE = join(__dirname, "..");

function sourceFiles(folder = SOURCE): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : sourceFiles(path);
    return entry.name.endsWith(".ts") ? [path] : [];
  });
}

interface SourceFile {
  path: string;
  strings: string[];
  calls: string[];
}

const files: SourceFile[] = sourceFiles().map((path) => {
  const strings: string[] = [];
  const calls: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) strings.push(node.text);
    if (ts.isCallExpression(node)) calls.push(ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : node.expression.getText());
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(path, readFileSync(path, "utf-8"), ts.ScriptTarget.ES2022, true));
  return { path: relative(SOURCE, path), strings, calls };
});

const filesWhere = (condition: (file: SourceFile) => boolean): string[] => files.filter(condition).map((file) => file.path).sort();
const filesCalling = (name: string): string[] => filesWhere((file) => file.calls.includes(name));

describe("the one place a session starts", () => {
  it("reads the source", () => {
    expect(files.length).toBeGreaterThan(100);
  });

  it("is the starter, which alone runs an agent's process beside the night's free jobs", () => {
    expect(filesCalling("runProcess")).toEqual(["models/session.ts", "night/runner.ts"]);
    expect(filesCalling("startSession")).toEqual(["benchmark/agent.ts", "evals/recall-eval.ts", "host/runs.ts"]);
  });

  it("names the CLI's program in its adapter, and elsewhere only to refuse it or as a host's key", () => {
    expect(filesWhere((file) => file.strings.includes("claude"))).toEqual(["models/claude-adapter.ts", "night/schema.ts", "self-improving/init-files.ts", "self-improving/skill-wrappers.ts"]);
  });

  it("starts the CLI in no shell command either", () => {
    expect(filesWhere((file) => file.strings.some((text) => /\bclaude (-p|--print)\b/.test(text)))).toEqual([]);
  });

  it("names a model only in the defaults", () => {
    expect(filesWhere((file) => file.strings.some((text) => /^(haiku|sonnet|opus|fable)$|\bclaude-(haiku|sonnet|opus|fable|\d)/i.test(text)))).toEqual(["workspaces/model-setting.ts"]);
  });
});
