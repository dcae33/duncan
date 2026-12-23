import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decideHeavyGuard } from "../heavy/guard";
import { inferHeavyJob } from "../heavy/infer";
import { readCommand } from "../rules/command";
import { decide } from "../rules/decide";
import { loadRules } from "../rules/load";
import { treeRoot } from "./helpers/install-fixture";

/** Programs by their Windows names, and what a line hands to another shell of Windows, read on every system. */

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "windows-programs-"));
  writeFileSync(join(root, "instance.yaml"), "version: 1\ndefault: home\nworkspaces:\n  - name: home\n    path: workspaces/home\n");
  mkdirSync(join(root, "workspaces", "home", "memory"), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function decideOn(command: string) {
  const { rules } = loadRules({ rootDir: root, engineDir: treeRoot });
  return decide({ tool: "Bash", input: { command }, cwd: root, session: "session-1" }, rules, { rootDir: root, home: "/home/acme" });
}
const reasonOf = (command: string): string => {
  const { decision } = decideOn(command);
  return decision.decision === "deny" ? decision.reason : decision.decision;
};
const programs = (line: string): string[] => readCommand(line, "/work", "/home/acme").runs.map((run) => run.program);
const encoded = (text: string): string => Buffer.from(text, "utf16le").toString("base64");

describe("the name of a program", () => {
  it.each([
    ["git.exe push origin main", "git"],
    [`"C:\\Program Files\\Git\\cmd\\git.exe" push`, "git"],
    [`"/mnt/c/Program Files/Git/cmd/GIT.EXE" push`, "git"],
    ["gh.exe pr merge 7", "gh"],
    ["npm.cmd test", "npm"],
    ["tool.BAT", "tool"],
    ["./my.exe.txt", "my.exe.txt"],
    ["./some.exe/run", "run"],
    ["./Tool", "Tool"],
  ])("%s is read as %s", (line, name) => {
    expect(programs(line)).toEqual([name]);
  });

  it.each([
    ["git.exe push origin main", "sends to a remote"],
    [`"C:\\Program Files\\Git\\cmd\\git.exe" push`, "sends to a remote"],
    [`"C:/Program Files/Git/cmd/git.exe" commit -m x`, "makes a commit"],
    ["sudo git.exe push", "sends to a remote"],
    ["env.exe GIT_DIR=x git.exe push", "sends to a remote"],
    ["bash.exe -c 'git push'", "sends to a remote"],
    ["gh.exe pr merge 7", "merges a pull request"],
    ["npm.cmd version patch", "makes a commit and a tag"],
  ])("%s is refused, and the refusal says it %s", (line, what) => {
    expect(reasonOf(line)).toContain(what);
  });

  it("is known to the heavy guard", () => {
    const readPackage = () => ({ test: "jest" });
    for (const program of ["npm.cmd", "C:\\Program Files\\nodejs\\npm.cmd", "npm.exe"]) expect(inferHeavyJob([program, "test"], "/work", readPackage)).toMatchObject({ kind: "test", launcher: "npm" });
    expect(inferHeavyJob(["C:\\work\\node_modules\\.bin\\tsc.cmd"], "/work", readPackage)).toMatchObject({ kind: "build" });
    expect(inferHeavyJob(["tsc.exe.txt"], "/work", readPackage)).toBeNull();
    expect(decideHeavyGuard({ command: "npm.cmd test", cwd: "/work", cliPath: "/cli.js", readPackage }).decision).toBe("deny");
  });
});

/** Each way a line hands a text to another shell, with a place for the text. */
const FORMS: [string, (text: string) => string][] = [
  ["cmd /c, the words apart", (text) => `cmd /c ${text}`],
  ["cmd /c, one text", (text) => `cmd /c "${text}"`],
  ["cmd //c, as Git Bash writes it", (text) => `cmd //c "${text}"`],
  ["cmd.exe with more options", (text) => `cmd.exe /d /s /c "${text}"`],
  ["cmd /k", (text) => `CMD.EXE /K "${text}"`],
  ["cmd on its input", (text) => `echo "${text}" | cmd`],
  ["powershell -Command", (text) => `powershell -NoProfile -ExecutionPolicy Bypass -Command "${text}"`],
  ["powershell with no option", (text) => `powershell.exe "${text}"`],
  ["powershell with no option, the words apart", (text) => `powershell ${text}`],
  ["pwsh -c", (text) => `pwsh -c '${text}'`],
  ["pwsh -com", (text) => `pwsh -NoLogo -com ${text}`],
  ["powershell -EncodedCommand", (text) => `powershell -EncodedCommand ${encoded(text)}`],
  ["pwsh -enc", (text) => `pwsh -enc ${encoded(text)}`],
  ["powershell on its input", (text) => `powershell -Command - <<'EOF'\n${text}\nEOF`],
  ["wsl", (text) => `wsl ${text}`],
  ["wsl.exe --", (text) => `wsl.exe -- ${text}`],
  ["wsl with a distribution", (text) => `wsl -d Ubuntu -u acme -e ${text}`],
  ["wsl with a shell", (text) => `wsl bash -lc "${text}"`],
  ["one inside the other", (text) => `cmd /c "powershell -c ${text}"`],
];

describe.each(FORMS)("%s", (_name, form) => {
  it("is refused for a push, by the act it is", () => {
    expect(reasonOf(form("git push origin main"))).toContain("git push origin main: sends to a remote");
  });

  it("lets a harmless command through with nothing recorded", () => {
    expect(decideOn(form("git status --short"))).toEqual({ decision: { decision: "allow" }, events: [] });
  });
});

describe("what cannot be read", () => {
  it.each(["cmd /c \"%TOOL% push\" git", "powershell -c \"& $git push\"", "powershell -EncodedCommand $TEXT", "powershell -EncodedCommand notbase64!", "powershell -c \"$TEXT\"", "wsl $git push"])("%s is let through and recorded as not judged", (line) => {
    const { decision, events } = decideOn(line);
    expect(decision).toEqual({ decision: "allow" });
    expect(events).toContainEqual(expect.objectContaining({ kind: "cannot-judge", rule: "git-is-the-persons" }));
  });
});

describe("a text for cmd", () => {
  it.each([
    ["two commands parted by one ampersand", "cmd /c 'cd sub & git push'"],
    ["a program by a path with backslashes", `cmd /c '"C:\\Program Files\\Git\\cmd\\git.exe" push'`],
    ["a caret in the name", "cmd /c 'g^it push'"],
    ["in a condition", "cmd /c 'if exist .git (git push) else (echo no)'"],
    ["in a loop", "cmd /c 'for %i in (a b) do git push origin %i'"],
    ["through call", "cmd /c 'call git push'"],
    ["through start", `cmd /c 'start "" /b git push'`],
    ["after an at", "cmd /c '@git push'"],
  ])("%s is refused", (_name, line) => {
    expect(reasonOf(line)).toContain("sends to a remote");
  });

  it.each([
    ["a redirection", "echo x > workspaces\\home\\memory\\a.md"],
    ["a copy", "copy /y a.md workspaces\\home\\memory\\a.md"],
    ["a deletion", "del /q workspaces\\home\\memory\\a.md"],
    ["a folder removed whole", "rd /s /q workspaces"],
    ["a move", "move workspaces\\home\\memory\\a.md b.md"],
    ["a new name", "ren workspaces\\home\\memory\\a.md b.md"],
    ["after a change of folder", "cd workspaces\\home & del memory\\a.md"],
    ["by a name the line gives a value", "set P=workspaces\\home\\memory\\a.md& del %P%"],
  ])("%s of the memory is refused", (_name, text) => {
    expect(reasonOf(`cmd /c '${text}'`)).toContain('"memory-needs-a-yes"');
  });

  it("is let through when it only reads the memory", () => {
    expect(decideOn("cmd /c 'type workspaces\\home\\memory\\a.md 2>nul | findstr rule'")).toEqual({ decision: { decision: "allow" }, events: [] });
  });

  it("keeps a message with signs in quotes whole", () => {
    const { runs } = readCommand(`cmd /c 'git log --grep "a & git push" && echo done'`, "/work", "/home/acme");
    expect(runs.map((run) => [run.program, ...run.arguments])).toEqual([["git", "log", "--grep", "a & git push"], ["echo", "done"]]);
  });
});
