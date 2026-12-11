import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { builtCommand } from "./helpers/built-command";

let root: string;
let app: string;
let from: string;

function git(...args: string[]): string {
  return execFileSync("git", args, {
    cwd: app,
    encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
  });
}

function run(input: unknown, extra: Record<string, string> = {}) {
  const result = spawnSync("node", [builtCommand(), "what-changed", JSON.stringify(input)], {
    cwd: tmpdir(),
    encoding: "utf8",
    env: { ...process.env, DUNCAN_ROOT: root, NODE_OPTIONS: "", ...extra },
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

const input = (overrides: Record<string, unknown> = {}) => ({
  project: "demo",
  name: "first-page",
  title: "The app counts words",
  lead: "A new function counts the words of a text.",
  repositories: [{ folder: "codebases/app", from }],
  stops: [
    {
      title: "Counting",
      before: "Nothing counted words.",
      now: "`countWords` returns the count.",
      code: [{ file: "src/count.ts", from: 1, to: 3, notes: [{ line: 2, say: "Splits on spaces." }] }],
    },
  ],
  ...overrides,
});

const pageFile = () => join(root, "assistant", "what-changed", "demo", "first-page", "index.html");

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "what-changed-command-")));
  await mkdir(join(root, "domains"), { recursive: true });
  await mkdir(join(root, "mcp-server"), { recursive: true });
  await mkdir(join(root, "workspaces", "main", "projects", "demo"), { recursive: true });
  await writeFile(join(root, "instance.yaml"), "version: 1\ndefault: main\nworkspaces:\n  - name: main\n    path: workspaces/main\n", "utf-8");
  await writeFile(join(root, "workspaces", "main", "workspace.yaml"), "name: main\nsphere: main\nboundary: never-leaves\ndescription: test\n", "utf-8");
  await writeFile(join(root, "workspaces", "main", "projects", "demo", "project.md"), "# demo\n\nA demo.\n", "utf-8");
  app = join(root, "codebases", "app");
  await mkdir(join(app, "src"), { recursive: true });
  git("init", "-q", "-b", "main");
  await writeFile(join(app, "src", "keep.ts"), "export const keep = 1;\n");
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  from = git("rev-parse", "HEAD").trim();
  await writeFile(join(app, "src", "count.ts"), "export function countWords(text: string) {\n  return text.split(' ').length;\n}\n");
  await writeFile(join(app, "src", "keep.ts"), "export const keep = 2;\n");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("the what-changed command", () => {
  it("writes a page and a record from uncommitted work and answers with the counts", async () => {
    const result = run(input());
    expect(result.status).toBe(0);
    const answer = JSON.parse(result.stdout);
    expect(answer).toEqual({
      page: "assistant/what-changed/demo/first-page/index.html",
      record: "assistant/what-changed/demo/first-page/record.json",
      files: 2,
      added: 4,
      removed: 1,
      stops: 1,
    });
    const html = await readFile(pageFile(), "utf-8");
    expect(html).toContain("<h1>The app counts words</h1>");
    expect(html).toContain("<code>countWords</code>");
    const record = JSON.parse(await readFile(join(root, answer.record), "utf-8"));
    expect(record.format).toBe(1);
    expect(record.commits[0]).toMatchObject({ from: expect.stringMatching(/^[0-9a-f]{40}$/), to: null });
    expect(record.files.map((file: { path: string }) => file.path)).toEqual(["src/count.ts", "src/keep.ts"]);
    expect(record.stops[0].code[0].lines.map((line: { text: string }) => line.text)[0]).toContain("countWords");
    expect(record.stops[0].code[0].lines[0].parts.length).toBeGreaterThan(1);
  });

  it("keeps the same page, byte for byte, after the work is committed and the branch deleted", async () => {
    expect(run(input()).status).toBe(0);
    const before = await readFile(pageFile(), "utf-8");
    git("checkout", "-q", "-b", "work");
    git("add", "-A");
    git("commit", "-q", "-m", "work");
    const committed = git("rev-parse", "HEAD").trim();
    // Made again from the commit, the page is the same one: it holds nothing of how the change was reached.
    const again = run(input({ repositories: [{ folder: "codebases/app", from, to: committed }] }));
    expect(again.status).toBe(0);
    expect(await readFile(pageFile(), "utf-8")).toBe(before);
    git("checkout", "-q", "main");
    git("branch", "-q", "-D", "work");
    expect(await readFile(pageFile(), "utf-8")).toBe(before);
  });

  it("replaces a page of the same name", async () => {
    expect(run(input()).status).toBe(0);
    expect(run(input({ title: "A second title" })).status).toBe(0);
    expect(await readFile(pageFile(), "utf-8")).toContain("<h1>A second title</h1>");
    expect(await readdir(join(root, "assistant", "what-changed", "demo"))).toEqual(["first-page"]);
  });

  it("refuses with every problem and writes nothing, leaving an earlier page as it was", async () => {
    expect(run(input()).status).toBe(0);
    const earlier = await readFile(pageFile(), "utf-8");
    const bad = input({
      lead: "Meets FR-001.",
      stops: [{ title: "Gone", before: "a", now: "b", code: [{ file: "src/none.ts", from: 1, to: 2 }, { file: "src/keep.ts", from: 9, to: 9 }] }],
    });
    const result = run(bad);
    expect(result.status).toBe(1);
    const { details } = JSON.parse(result.stderr);
    expect(details.problems).toHaveLength(3);
    expect(details.problems.join("\n")).toContain('stop 1 "Gone", piece 1: src/none.ts is not in the change');
    expect(await readFile(pageFile(), "utf-8")).toBe(earlier);
    expect(await readdir(join(root, "assistant", "what-changed", "demo"))).toEqual(["first-page"]);
  });

  it("writes nothing for a refusal on a first page", async () => {
    const result = run(input({ name: "Not Kebab" }));
    expect(result.status).toBe(1);
    await expect(readdir(join(root, "assistant"))).rejects.toThrow();
  });

  it("refuses a project that does not exist", async () => {
    const result = run(input({ project: "ghost" }));
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stderr).details.problems).toEqual(["project ghost does not exist"]);
  });

  it("reports an unknown editor setting and keeps the links on", async () => {
    await writeFile(join(root, "config.json"), JSON.stringify({ whatChangedEditor: "emacs" }), "utf-8");
    const answer = JSON.parse(run(input(), { WSL_DISTRO_NAME: "" }).stdout);
    expect(answer.warnings).toHaveLength(1);
    expect(await readFile(pageFile(), "utf-8")).toContain("vscode://file");
  });

  it("leaves the links out when the setting is off", async () => {
    await writeFile(join(root, "config.json"), JSON.stringify({ whatChangedEditor: "off" }), "utf-8");
    expect(run(input()).status).toBe(0);
    expect(await readFile(pageFile(), "utf-8")).not.toContain("vscode://");
  });
});
