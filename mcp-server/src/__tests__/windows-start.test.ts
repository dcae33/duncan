import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inferHeavyJob } from "../heavy/infer";
import { listJestTests, startJob } from "../heavy/run";
import { shellQuote } from "../heavy/shell";
import { probeHook } from "../rules/probe";
import { listAllTests } from "../tests-for/pick";
import { isGroupAlive, killGroup } from "../utils/process-group";
import { bashProgram, isAbsoluteLine, programStart, type StartingSystem } from "../utils/windows";
import { hasBuild, installEngineFolder } from "./helpers/hook-fixture";
import { treeRoot } from "./helpers/install-fixture";

/** What is started on Windows, and how; the system, its environment and its files are given, so this holds on every system. */

const windows = (environment: NodeJS.ProcessEnv, files: string[]): StartingSystem => ({ platform: "win32", environment, exists: (path) => files.includes(path) });
const GIT = "C:\\Program Files\\Git";
const WSL_BASH = "C:\\Windows\\System32\\bash.exe";

describe("the bash that is started", () => {
  const usual = [`${GIT}\\cmd\\git.exe`, `${GIT}\\bin\\bash.exe`, WSL_BASH];

  it("is the one the host is told of, before any other", () => {
    expect(bashProgram(windows({ CLAUDE_CODE_GIT_BASH_PATH: "E:\\git\\bash.exe", PATH: `${GIT}\\cmd` }, [...usual, "E:\\git\\bash.exe"]))).toBe("E:\\git\\bash.exe");
  });

  it("is passed over when no file is there", () => {
    expect(bashProgram(windows({ CLAUDE_CODE_GIT_BASH_PATH: "E:\\gone\\bash.exe", PATH: `${GIT}\\cmd` }, usual))).toBe(`${GIT}\\bin\\bash.exe`);
  });

  it.each([
    ["from its folder of commands", "D:\\Git\\cmd"],
    ["from its folder of programs", "D:\\Git\\bin"],
    ["from inside Git Bash", "D:\\Git\\mingw64\\bin"],
  ])("is the one beside the git on the PATH, %s, and not the one of WSL", (_name, folder) => {
    expect(bashProgram(windows({ Path: `C:\\Windows\\System32;"${folder}";C:\\tools` }, [`${folder}\\git.exe`, "D:\\Git\\bin\\bash.exe", WSL_BASH]))).toBe("D:\\Git\\bin\\bash.exe");
  });

  it("is looked for in the usual folders when the PATH names no git", () => {
    expect(bashProgram(windows({ PATH: "C:\\Windows\\System32", ProgramFiles: "C:\\Program Files" }, usual))).toBe(`${GIT}\\bin\\bash.exe`);
    const own = "C:\\Users\\ada\\AppData\\Local\\Programs\\Git\\bin\\bash.exe";
    expect(bashProgram(windows({ LOCALAPPDATA: "C:\\Users\\ada\\AppData\\Local" }, [own]))).toBe(own);
  });

  it("is bash by its name when none is found, and on any other system", () => {
    expect(bashProgram(windows({ PATH: "C:\\Windows\\System32" }, [WSL_BASH]))).toBe("bash");
    expect(bashProgram({ platform: "linux", environment: { CLAUDE_CODE_GIT_BASH_PATH: "/x/bash" }, exists: () => true })).toBe("bash");
  });
});

describe("how a command is started", () => {
  const words = ["npm", "run", "x", "--", "a b", `say "hi"`, "it's", "*.ts", "$HOME", "", "a\\b"];

  it("is through Git Bash on Windows, no word of it among the arguments, where Git Bash would read it itself", () => {
    const start = programStart(words, windows({ PATH: `${GIT}\\cmd`, KEPT: "1" }, [`${GIT}\\cmd\\git.exe`, `${GIT}\\bin\\bash.exe`]));
    expect(start.program).toBe(`${GIT}\\bin\\bash.exe`);
    expect(start.args).toEqual(["-c", 'eval "unset DUNCAN_BASH_TEXT; $DUNCAN_BASH_TEXT"']);
    expect(start.environment).toEqual({ PATH: `${GIT}\\cmd`, KEPT: "1", DUNCAN_BASH_TEXT: `exec ${words.map(shellQuote).join(" ")}` });
  });

  it("is the command itself on any other system", () => {
    const environment = { PATH: "/bin" };
    expect(programStart(words, { platform: "linux", environment })).toEqual({ program: "npm", args: words.slice(1), environment });
  });
});

it("knows the absolute path of either system in what a program lists", () => {
  for (const line of ["/work/a.test.ts", "D:\\work\\a.test.ts", "d:/work/a.test.ts"]) expect(isAbsoluteLine(line)).toBe(true);
  for (const line of ["", "a.test.ts", "warning: x", "D:"]) expect(isAbsoluteLine(line)).toBe(false);
});

/** A system that says it is Windows and has the bash of this one, so that what is started can run here. */
(process.platform === "win32" ? describe.skip : describe)("a job started as on Windows", () => {
  let folder: string;
  let system: StartingSystem;
  const quiet = { stdout: () => undefined, stderr: () => undefined };

  beforeEach(() => {
    folder = realpathSync(mkdtempSync(join(tmpdir(), "windows-start-")));
    const bash = spawnSync("bash", ["-c", "command -v bash"], { encoding: "utf-8" }).stdout.trim();
    system = { platform: "win32", environment: { ...process.env, CLAUDE_CODE_GIT_BASH_PATH: bash } };
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  function program(name: string, text: string): void {
    mkdirSync(join(folder, "bin"), { recursive: true });
    writeFileSync(join(folder, "bin", name), `#!/usr/bin/env bash\n${text}\n`);
    chmodSync(join(folder, "bin", name), 0o755);
    system = { ...system, environment: { ...system.environment, PATH: `${join(folder, "bin")}:${process.env.PATH}` } };
  }

  it("is given each word whole and gives its exit code back", async () => {
    program("npm", 'printf "[%s]" "$@"; exit 3');
    const job = startJob(["npm", "run", "a b", `say "hi"`, "it's", "$HOME", "*"], folder, quiet, undefined, system);
    expect(await job.done).toEqual({ exitCode: 3, output: `[run][a b][say "hi"][it's][$HOME][*]` });
  });

  it("does not see the text it was started by", async () => {
    program("npm", 'printf "%s" "${DUNCAN_BASH_TEXT-none}"');
    expect((await startJob(["npm", "test"], folder, quiet, undefined, system).done).output).toBe("none");
  });

  it("lists its tests, whichever system's paths they are", async () => {
    program("npx", `printf '%s\\n' 'D:\\work\\a.test.ts' '${folder}/b.test.ts' 'a line that is no path'`);
    const shape = inferHeavyJob(["npx", "jest"], folder);
    expect(shape).not.toBeNull();
    if (shape === null) return;
    expect(await listJestTests(shape, undefined, system)(["npx", "jest"], folder)).toBe(2);
    expect(await listAllTests(folder, system)).toContain("b.test.ts");
  });

  (hasBuild ? it : it.skip)("asks the hook of the rules through the bash that is chosen", () => {
    installEngineFolder(folder);
    writeFileSync(join(folder, "instance.yaml"), "version: 1\ndefault: home\nworkspaces: []\n");
    mkdirSync(join(folder, ".claude"));
    const command = 'BASH_ENV= bash "${CLAUDE_PROJECT_DIR:-.}/engine/1.0.0/.claude/hooks/rules-guard.sh"';
    writeFileSync(join(folder, ".claude", "settings.json"), JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command }] }] } }));
    const asked = join(folder, "asked");
    program("the-bash", `echo "$DUNCAN_BASH_TEXT" >>'${asked}'; exec bash "$@"`);
    const { environment } = system;
    probeHook({ rootDir: folder, engineDir: treeRoot }, { system: { platform: "win32" }, environment: { ...environment, CLAUDE_CODE_GIT_BASH_PATH: join(folder, "bin", "the-bash") } });
    expect(readFileSync(asked, "utf-8").split("\n")[0]).toBe(command);
  });
});

describe("a job that is ended", () => {
  it("is ended on Windows with its children, by the system's own command", async () => {
    const child = spawnSync(process.execPath, ["-e", ""]).pid;
    const ran: [string, string[]][] = [];
    await killGroup(child, 0, { platform: "win32", run: (program, args) => ran.push([program, args]) });
    expect(ran).toEqual([["taskkill", ["/PID", String(child), "/T", "/F"]]]);
  });

  it("is asked for by its own number on Windows, where no group can be signalled", () => {
    expect(isGroupAlive(process.pid, "win32")).toBe(true);
  });
});
