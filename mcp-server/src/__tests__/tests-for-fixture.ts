import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { TestsForContext } from "../tests-for/command";

/** Small git repositories for the tests of the picking, made in the system's temporary folder. */

const roots: string[] = [];

export function git(folder: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "core.quotepath=off", ...args], {
    cwd: folder,
    encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
  });
}

export function makeRoot(prefix: string): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), `${prefix}-`)));
  roots.push(root);
  return root;
}

export function makeRepository(root: string, name = "repository"): string {
  const folder = join(root, name);
  mkdirSync(folder, { recursive: true });
  git(folder, "init", "-q", "-b", "main");
  return folder;
}

export function commitAll(folder: string, message = "commit"): string {
  git(folder, "add", "-A");
  git(folder, "commit", "-q", "-m", message);
  return git(folder, "rev-parse", "HEAD").trim();
}

export function put(folder: string, path: string, text: string): void {
  mkdirSync(dirname(join(folder, path)), { recursive: true });
  writeFileSync(join(folder, path), text);
}

export function removeRoots(): void {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
}

const mcpRoot = join(__dirname, "..", "..");

export interface SmallProject {
  name: string;
  app: string;
  context: TestsForContext;
}

/** An install with a folder of projects, and a way to add a project of one package with four tests. */
export function makeInstall(prefix: string): { root: string; makeProject: (map?: string) => SmallProject } {
  const root = makeRoot(prefix);
  put(root, "instance.yaml", "version: 1\ndefault: main\nworkspaces:\n  - name: main\n    path: workspaces/main\n");
  put(root, "workspaces/main/workspace.yaml", "name: main\nsphere: main\nboundary: never-leaves\ndescription: test\n");
  mkdirSync(join(root, "codebases"), { recursive: true });
  let counter = 0;
  const makeProject = (map?: string): SmallProject => {
    const name = `shop${(counter += 1)}`;
    put(root, `workspaces/main/projects/${name}/project.md`, `# ${name}\n`);
    if (map !== undefined) put(root, `workspaces/main/projects/${name}/test-map.yaml`, map.replaceAll("NAME", name));
    const app = makeRepository(join(root, "codebases"), name);
    put(app, ".gitignore", "node_modules\n");
    put(app, "package.json", JSON.stringify({ devDependencies: { jest: "*" }, jest: { testEnvironment: "node" } }));
    for (const file of ["a", "b", "c"]) {
      put(app, `src/${file}.js`, `module.exports = "${file}";\n`);
      put(app, `src/__tests__/${file}.test.js`, `require("../${file}");\ntest("${file}", () => {});\n`);
    }
    put(app, "src/__tests__/d.test.js", 'test("d", () => {});\n');
    commitAll(app, "base");
    symlinkSync(join(mcpRoot, "node_modules"), join(app, "node_modules"));
    return {
      name,
      app,
      context: { rootDir: root, codebasesDir: join(root, "codebases"), projectDir: (project) => join(root, "workspaces/main/projects", project), cliPath: "/built/cli.js" },
    };
  };
  return { root, makeProject };
}
