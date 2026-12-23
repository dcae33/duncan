import { decideHeavyGuard } from "../heavy/guard";
import { runCheck, type Act, type CheckContext } from "../rules/checks";
import { readCommand } from "../rules/command";
import { decide } from "../rules/decide";
import { loadRules } from "../rules/load";
import { looksAt } from "../rules/text-checks";
import type { Check } from "../rules/record";
import { systemPaths } from "../utils/windows";
import { treeRoot } from "./helpers/install-fixture";

/** Paths as Windows and Git Bash write them; the system is given, so these hold on every system. */

const ROOT = "D:\\duncan";
const context: CheckContext = { rootDir: ROOT, home: "C:\\Users\\Ada Acme", platform: "win32" };
const command = (line: string, cwd = ROOT): Act => ({ kind: "command", command: line, cwd });
const guarded: Check = { kind: "path", paths: ["notes/*", "~/keep/*"] };
const answerOn = (line: string, cwd = ROOT, check: Check = guarded): string => runCheck(check, command(line, cwd), context).answer;

describe("a protected file", () => {
  it.each([
    ["a redirection, relative", "echo x > notes/a.md"],
    ["a redirection, with Git Bash's drive", "echo x > /d/duncan/notes/a.md"],
    ["a redirection, with a drive letter", "echo x > D:/duncan/notes/a.md"],
    ["a redirection, with backslashes", `echo x > "D:\\duncan\\notes\\a.md"`],
    ["a redirection, in other letters", "echo x > /D/Duncan/NOTES/a.md"],
    ["a copy, with Git Bash's drive", "cp a.md /d/duncan/notes/a.md"],
    ["a copy, with a drive letter", "cp a.md D:/duncan/notes/a.md"],
    ["a copy, with backslashes", `cp a.md 'd:\\duncan\\notes\\a.md'`],
    ["a copy, relative with backslashes", `cp a.md 'notes\\a.md'`],
    ["an option that holds the path", "tool --out=/d/duncan/notes/a.md"],
    ["after a change of folder", "cd /d/duncan/notes && echo x > a.md"],
    ["after a change of folder by a drive letter", `cd "D:\\duncan" && cp x notes/a.md`],
    ["a folder of git", "git -C /d/duncan/notes checkout -- a.md"],
    ["in the home, whose name holds a space", `cp a.md "C:/Users/Ada Acme/keep/a.md"`],
    ["in the home by its sign", "cp a.md ~/keep/a.md"],
    ["through wsl", "wsl cp a.md /mnt/d/duncan/notes/a.md"],
  ])("%s is protected", (_name, line) => {
    expect(answerOn(line)).toBe("breaks");
  });

  it.each(["echo x > /d/other/notes/a.md", "cp a.md /c/duncan/notes/a.md", "cat /d/duncan/notes/a.md", "cp notes/a.md /tmp/a.md"])("%s is let through", (line) => {
    expect(answerOn(line)).toBe("clear");
  });

  it("is protected from a write tool in each form", () => {
    for (const path of ["notes/a.md", "D:\\duncan\\notes\\a.md", "d:/duncan/notes/a.md", "/d/duncan/notes/a.md"]) expect(runCheck(guarded, { kind: "write", tool: "Write", path, cwd: ROOT, content: "x" }, context).answer).toBe("breaks");
  });
});

describe("a rule on what is deleted", () => {
  const deletes: Check = { kind: "delete", paths: ["data"], outside: true };
  it.each([
    ["rm -r /d/duncan/data", "breaks"],
    ["rm -r D:/duncan", "breaks"],
    ["cd /d && rm -r duncan", "breaks"],
    ["rm /c/other/a.md", "breaks"],
    ["rm /d/duncan/scratch/a.md", "clear"],
    ["rm scratch/a.md", "clear"],
  ])("%s: %s", (line, answer) => {
    expect(answerOn(line, ROOT, deletes)).toBe(answer);
  });
});

it("reads the folder of a run from each form", () => {
  const folderOf = (line: string): string | undefined => {
    const [run] = readCommand(line, "D:\\duncan", "C:\\Users\\ada", "win32").runs.slice(-1);
    return run.git?.folder ?? run.folder;
  };
  expect(folderOf("cd /c/work && git status")).toBe("C:\\work");
  expect(folderOf("git -C /c/work status")).toBe("C:\\work");
  expect(folderOf("env -C /c/work git status")).toBe("C:\\work");
  expect(folderOf("cd ~/x && git status")).toBe("C:\\Users\\ada\\x");
});

it("knows a file a rule on texts names, whatever slashes parts it", () => {
  const check = { kind: "text" as const, files: ["docs/*.md"], words: ["foo"] };
  for (const path of ["D:\\duncan\\docs\\a.md", "/d/duncan/docs/a.md"]) expect(looksAt(check, path, ROOT, "win32")).toBe(true);
  expect(looksAt(check, "D:\\duncan\\src\\a.md", ROOT, "win32")).toBe(false);
});

it("holds the memory of an install on Windows in each form", () => {
  const { rules } = loadRules({ rootDir: treeRoot, engineDir: treeRoot });
  const decisionOn = (line: string): string => decide({ tool: "Bash", input: { command: line }, cwd: "D:\\nowhere", session: null }, rules, { rootDir: "D:\\nowhere", home: "C:\\Users\\ada", platform: "win32", settings: { off: [], faults: [] } }).decision.decision;
  for (const place of ["assistant/memory/a.md", "/d/nowhere/assistant/memory/a.md", "D:/nowhere/assistant/memory/a.md", "'D:\\nowhere\\assistant\\memory\\a.md'"]) expect([place, decisionOn(`echo x > ${place}`), decisionOn(`cp a ${place}`)]).toEqual([place, "deny", "deny"]);
  expect(decisionOn("rm -r /d/nowhere/assistant")).toBe("deny");
  expect(decisionOn("echo x > /d/nowhere/notes.md")).toBe("allow");
  expect(decisionOn("echo x > /d/nowhere/rules-settings.yaml")).toBe("deny");
});

it("changes nothing where the system is no Windows", () => {
  const paths = systemPaths("linux");
  expect(paths.resolve("/work", "/d/folder")).toBe("/d/folder");
  expect(paths.resolve("/work", "a\\b")).toBe("/work/a\\b");
  expect(runCheck({ kind: "path", paths: ["notes/*"] }, command("echo x > /d/duncan/notes/a.md", "/d/duncan"), { rootDir: "/work", platform: "linux" }).answer).toBe("clear");
});

it("gives the heavy guard the folder a step goes to by Git Bash's drive", () => {
  const decision = decideHeavyGuard({ command: "cd /d/orders && npm test", cwd: ROOT, cliPath: "/cli.js", readPackage: () => ({ test: "jest" }), platform: "win32" });
  expect(decision.decision === "deny" && decision.wrapped).toContain(JSON.stringify({ command: ["npm", "test"], cwd: "D:\\orders" }));
});
