import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHostRuns, type HostRuns } from "../host/runs";
import { readEvents, readSession } from "../host/sessions";
import { assertBuildFresh } from "./helpers/built-command";
import { itInSandbox, machineCheck, sandboxTestRoot } from "./helpers/sandbox-fixture";

/**
 * A repository a session of the host makes in its run is named to the person at the run's end, with
 * what in it git would run. The stand-in for the command line runs the message as a shell script, in
 * the real sandbox.
 */

let base: string;
let root: string;
let runs: HostRuns;

const IDENTITY = { GIT_AUTHOR_NAME: "a", GIT_AUTHOR_EMAIL: "a@example.org", GIT_COMMITTER_NAME: "a", GIT_COMMITTER_EMAIL: "a@example.org", GIT_CONFIG_NOSYSTEM: "1" };

beforeAll(() => {
  if (machineCheck.available) assertBuildFresh(join(__dirname, "..", "sandbox"), join(__dirname, "..", "..", "dist", "sandbox", "inside.js"));
});

const at = (path: string): string => join(root, path);

beforeEach(() => {
  base = sandboxTestRoot("host-new-repositories");
  root = join(base, "install");
  mkdirSync(join(base, "home"));
  mkdirSync(at("workspaces/main"), { recursive: true });
  mkdirSync(at("codebases/app"), { recursive: true });
  mkdirSync(at(".ai/scratch/bin"), { recursive: true });
  const git = (...words: string[]): void => void execFileSync("git", ["-C", at("codebases/app"), ...words], { env: { ...IDENTITY, PATH: process.env.PATH, HOME: join(base, "home") }, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  writeFileSync(at("codebases/app/one"), "one\n");
  git("add", ".");
  git("commit", "-qm", "one");
  const program = at(".ai/scratch/bin/claude");
  writeFileSync(program, `#!/bin/bash\nbash -c "$(cat)" >/dev/null 2>&1\necho '{"type":"result","is_error":false,"result":"done","session_id":"invented"}'\n`);
  chmodSync(program, 0o755);
  runs = createHostRuns({
    install: { rootDir: root, workspaces: [{ name: "main", dir: at("workspaces/main") }], checkSpending: () => undefined },
    program: [program],
    environment: { ...IDENTITY, HOME: join(base, "home") },
    approvalProgram: ["/usr/bin/true"],
  });
});

afterEach(async () => {
  await runs.endAll().catch(() => undefined);
  rmSync(base, { recursive: true, force: true });
});

/** The sentences the host put into the events of one session that runs a script. */
async function told(script: string): Promise<string[]> {
  const answer = runs.start({ project: null, words: script });
  if (!("session" in answer)) throw new Error(answer.refused);
  await runs.idle();
  expect(readSession(root, answer.session.id)?.lastEnd).toMatchObject({ how: "answered" });
  return readEvents(root, answer.session.id).flatMap((event) => ("host" in event ? [event.host] : []));
}

const LOOK = "Look at its hooks and settings before running git there.";
const hook = (folder: string): string => `printf '#!/bin/sh\\nexit 0\\n' > ${folder}/pre-commit && chmod +x ${folder}/pre-commit`;

describe("a repository made in a run", () => {
  itInSandbox("is named once: a clone, one with a hook, and one whose settings name another folder of hooks", async () => {
    const clone = at("codebases/copy");
    expect(await told("git clone -q codebases/app codebases/copy")).toEqual([`A repository was made in this run: ${clone}. It has no hook that would run and no setting that names a program. ${LOOK}`]);
    expect(await told(`git init -q codebases/hooked && ${hook("codebases/hooked/.git/hooks")}`)).toEqual([`A repository was made in this run: ${at("codebases/hooked")}. It has a hook that would run: pre-commit. ${LOOK}`]);
    expect(await told("git init -q codebases/named && git -C codebases/named config core.hooksPath x")).toEqual([`A repository was made in this run: ${at("codebases/named")}. Its settings name a program or another folder of hooks: core.hookspath. ${LOOK}`]);

    const before = readFileSync(at("codebases/hooked/.git/hooks/pre-commit"), "utf-8");
    expect(await told("echo more >> codebases/hooked/.git/hooks/pre-commit; echo y > codebases/hooked/file")).toEqual([]);
    expect(readFileSync(at("codebases/hooked/.git/hooks/pre-commit"), "utf-8")).toBe(before);
    expect(readFileSync(at("codebases/hooked/file"), "utf-8")).toBe("y\n");
  }, 120_000);

  itInSandbox("says nothing of a run that only commits", async () => {
    expect(await told("cd codebases/app && echo two > two && git add two && git commit -qm two")).toEqual([]);
    expect(execFileSync("git", ["-C", at("codebases/app"), "log", "--oneline"], { encoding: "utf-8" })).toContain("two");
  }, 60_000);

  itInSandbox("names a link the session left in a git folder that leads out of the repository", async () => {
    writeFileSync(join(base, "letter"), "my letter\n");
    expect(await told(`ln -sf ${join(base, "letter")} codebases/app/.git/COMMIT_EDITMSG`)).toEqual([`${at("codebases/app/.git/COMMIT_EDITMSG")} is a link that leads out of its repository, to ${join(base, "letter")}: git run there writes through it. Look at it before running git there.`]);
    expect(await told("echo y > codebases/app/file")).toEqual([]);
  }, 60_000);
});
