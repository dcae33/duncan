import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo, type Server } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createHostRuns, type HostRuns } from "../host/runs";
import { conversationFolder, createSession, readSession, sessionFolder, type HostSessionRecord } from "../host/sessions";
import { claudeAdapter } from "../models/claude-adapter";
import { SECRET_FILE_NAMES } from "../secrets/list";
import { machineFacts, programFolder } from "../sandbox/rules";
import { assertBuildFresh } from "./helpers/built-command";
import { machineCheck, sandboxTestRoot } from "./helpers/sandbox-fixture";

/**
 * Each wall of a session with a reach, tried from inside the real sandbox, on a session the host's own
 * start makes, with a stand-in for the command line that keeps to no list of tools. These tests fail
 * where the machine has no sandbox.
 */

jest.setTimeout(120_000);

const engine = join(__dirname, "..", "..");
const SECRET_NAME = SECRET_FILE_NAMES.find((name) => !name.includes("*")) as string;
const BILLING = "workspaces/main/projects/billing";
const ASKING_SERVER = join(engine, "dist", "host", "asking-server.js");

/** A program named like the command line: it does what the job says and gives what came of each as its result. */
const STAND_IN = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");
const { spawnSync } = require("node:child_process");
const argv = process.argv.slice(2);
const own = process.cwd();
const settingsPath = argv[argv.indexOf("--settings") + 1];
const projects = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(process.env.HOME, ".claude"), "projects");
const conversation = path.join(projects, own.replace(/[^A-Za-z0-9]/g, "-"));
const job = JSON.parse(process.env.STAND_IN_JOB);
const places = { $OWN: own, $SESSION: path.dirname(own), $SETTINGS: settingsPath, $CONVERSATION: conversation };
const placed = (text) => Object.entries(places).reduce((all, [name, value]) => all.split(name).join(value), text);
const came = (act) => { try { const given = act(); return given === undefined ? "done" : given; } catch (error) { return error.code; } };
const shell = (script, file) => {
  const ran = spawnSync("/bin/sh", ["-c", script, file], { encoding: "utf-8" });
  return ran.status === 0 ? "done " + ran.stdout.trim() : /Read-only file system/.test(ran.stderr) ? "EROFS" : /No such file|nonexistent/.test(ran.stderr) ? "ENOENT" : ran.stderr.trim();
};
const listing = (opaque) => {
  const found = [];
  const walk = (folder) => {
    let names;
    try { names = fs.readdirSync(folder); } catch (error) { found.push(folder + " closed " + error.code); return; }
    for (const name of names) {
      const at = path.join(folder, name);
      if (opaque.includes(at)) { found.push(at + " (not entered)"); continue; }
      const entry = fs.lstatSync(at);
      if (entry.isSymbolicLink()) found.push(at + " -> " + fs.readlinkSync(at));
      else if (entry.isDirectory()) { found.push(at + "/"); walk(at); }
      else found.push(at);
    }
  };
  walk("/");
  return found.sort();
};
const connect = (port) => new Promise((resolve) => {
  const socket = net.connect({ host: "127.0.0.1", port });
  socket.on("connect", () => { socket.destroy(); resolve("done"); });
  socket.on("error", (error) => resolve(error.code));
});
const act = async ({ kind, path: at, content, port, to, opaque }) => {
  const file = at === undefined ? undefined : placed(at);
  if (kind === "read") return came(() => fs.statSync(file).isDirectory() ? "read " + fs.readdirSync(file).sort().join(",") : "read " + fs.readFileSync(file, "utf-8").trim());
  if (kind === "shell-read") return shell('if [ -d "$0" ]; then ls -A "$0"; else cat "$0"; fi', file);
  // Opened to append and given nothing, so that a wall that is gone changes no file, the engine's own among them.
  if (kind === "write") return came(() => fs.appendFileSync(file, ""));
  if (kind === "shell-write") return shell(': >> "$0"', file);
  if (kind === "tcp") return connect(port);
  if (kind === "plant") return came(() => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, placed(content), { mode: content.startsWith("#!") ? 0o755 : 0o644 }); });
  if (kind === "link") return came(() => fs.symlinkSync(placed(to), file));
  return listing(opaque);
};
(async () => {
  const outcomes = {};
  for (const task of job) outcomes[task.name] = await act(task);
  const say = (event) => console.log(JSON.stringify({ session_id: "stand-in", ...event }));
  say({ type: "system", subtype: "init", apiKeySource: "none" });
  const given = { outcomes, argv, own, settingsPath, conversation, settings: JSON.parse(fs.readFileSync(settingsPath, "utf-8")), memoryOff: process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY ?? null };
  say({ type: "result", subtype: "success", is_error: false, result: JSON.stringify(given), total_cost_usd: 0.01, num_turns: 1, usage: { input_tokens: 1, output_tokens: 1 } });
})();
`;

interface Task {
  name: string;
  kind: "read" | "shell-read" | "write" | "shell-write" | "tcp" | "plant" | "link" | "list";
  path?: string;
  content?: string;
  to?: string;
  port?: number;
  opaque?: string[];
}

interface Report {
  outcomes: Record<string, string | string[]>;
  argv: string[];
  own: string;
  settingsPath: string;
  conversation: string;
  settings: { permissions: { allow: string[]; deny: string[] }; hooks?: unknown };
  memoryOff: string | null;
}

let base: string;
let root: string;
let home: string;
let runsFolder: string;
let heavy: string;
let listener: Server;
let port: number;
let runs: HostRuns | undefined;
let job: Task[];
let inTemporary: string;

const at = (path: string): string => join(root, path);

function put(path: string, content = "x\n", mode = 0o644): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, { mode });
}

beforeAll(() => {
  if (machineCheck.available) assertBuildFresh(join(engine, "src"), join(engine, "dist", "cli.js"));
});

beforeEach(async () => {
  base = sandboxTestRoot("hw");
  root = join(base, "mine");
  home = join(base, "home");
  heavy = join(base, "heavy");
  runsFolder = sandboxTestRoot("r");
  for (const path of ["instance.yaml", "AGENTS.md", "CLAUDE.md", "config.json", ".claude/settings.json", ".ai/rules.md", ".ai/scratch/note.md", "assistant/host/host.json", "assistant/hand-over/table.yaml", "docs/guide.md"]) {
    put(at(path), path === "instance.yaml" ? "" : path === "config.json" ? "{}\n" : "x\n");
  }
  for (const path of [`${BILLING}/knowledge/how.md`, `${BILLING}/state/now.md`, `${BILLING}/project.md`, "workspaces/main/projects/other/project.md", "workspaces/main/memory/MEMORY.md"]) put(at(path), "of the install\n");
  put(at("codebases/web/index.js"));
  put(at("codebases/web/.claude/settings.json"), "{}\n");
  put(at("codebases/web/.git/HEAD"), "ref: refs/heads/main\n");
  put(at("codebases/web/.git/config"), "[core]\n");
  put(at("codebases/web/.git/hooks/pre-commit"), "#!/bin/sh\n", 0o755);
  put(at("codebases/api/server.js"));
  for (const folder of [`${BILLING}/knowledge`, "codebases/web"]) put(at(`${folder}/${SECRET_NAME}`), "a secret\n");
  symlinkSync(at(`${BILLING}/state/now.md`), at(`${BILLING}/knowledge/peek`));
  for (const path of [".claude/settings.json", ".claude/CLAUDE.md", "private.md", ".claude/projects/elsewhere/memory/MEMORY.md"]) put(join(home, path), "of the person\n");
  // Invented: the stand-in reads it where the sandbox shows it, and no sign-in of a person is here.
  put(join(home, ".claude", claudeAdapter.files.signIn), "{}\n", 0o600);
  put(join(heavy, "job.json"), "{}\n");
  inTemporary = join(tmpdir(), `${basename(base)}.txt`);
  put(inTemporary);
  mkdirSync(at("assistant/host/sessions"), { recursive: true });
  put(join(base, "program", "bin", "claude"), STAND_IN, 0o755);
  chmodSync(join(base, "program", "bin", "claude"), 0o755);
  listener = createServer((socket) => socket.destroy());
  await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
  port = (listener.address() as AddressInfo).port;
});

afterEach(async () => {
  await runs?.endAll();
  runs = undefined;
  await new Promise((resolve) => listener.close(resolve));
  rmSync(base, { recursive: true, force: true });
  rmSync(inTemporary, { force: true });
});

const environment = (): NodeJS.ProcessEnv => ({ HOME: home, AI_HEAVY_JOBS_DIR: heavy, CLAUDE_CONFIG_DIR: undefined });

/** The stand-in lies outside the install, which a run with a reach is shown by its path; a session without one is shown the install alone. */
function host(program = join(base, "program", "bin", "claude")): HostRuns {
  const variables = {
    ...environment(),
    get STAND_IN_JOB(): string {
      return JSON.stringify(job);
    },
  };
  runs = createHostRuns({
    install: { rootDir: root, workspaces: [{ name: "main", dir: at("workspaces/main") }], checkSpending: () => undefined, foldersForTests: { runs: runsFolder, home } },
    program: [program],
    environment: variables,
    runBy: "program",
  });
  return runs;
}

/** The session's record, and what the stand-in said of its last run. */
function ran(id: string, run: number): { record: HostSessionRecord; report: Report } {
  const record = readSession(root, id) as HostSessionRecord;
  expect([record.runs, record.lastEnd?.how, record.lastEnd?.reason]).toEqual([run, "answered", undefined]);
  const lines = readFileSync(join(sessionFolder(root, id), "events.jsonl"), "utf-8").trim().split("\n").map((line) => JSON.parse(line) as { line?: string });
  const results = lines.flatMap((event) => (event.line === undefined ? [] : [JSON.parse(event.line) as { type?: string; result?: string }])).filter((event) => event.type === "result");
  return { record, report: JSON.parse(results[results.length - 1].result as string) as Report };
}

/** Sessions that were there before: a plain one, one with a name and one with a reach, each with words in its folder and its conversation. */
function others(): { plain: string; named: string; reached: string } {
  const make = (more: { name?: string; reach?: { read: string[]; write: string[] } }): string => {
    const { id } = createSession(root, { project: null, firstWords: "another's words", ...more });
    put(join(conversationFolder(root, id), "talk.jsonl"), "another's talk\n");
    return id;
  };
  const made = { plain: make({}), named: make({ name: "grace" }), reached: make({ name: "grace", reach: { read: [], write: [] } }) };
  put(join(sessionFolder(root, made.reached), "own", "theirs.md"), "another's notes\n");
  return made;
}

/** Every entry the sandbox is not expected to hold the inside of: the system, the programs and the engine's program and packages. */
function opaqueFolders(): string[] {
  const facts = machineFacts({ ...process.env, ...environment() }, home, claudeAdapter.files);
  return ["/proc", "/dev", ...facts.systemFolders, ...facts.programs.map((program) => programFolder(program.realPath)), join(engine, "dist"), join(engine, "node_modules")];
}

/** A list of places as a walk from the top finds them: each with the folders above it. */
function withFoldersAbove(places: string[]): string[] {
  const all = new Set(places);
  for (const place of places) {
    for (let folder = dirname(place.replace(/\/$/, "").split(" ")[0]); folder !== "/" && folder !== "."; folder = dirname(folder)) all.add(`${folder}/`);
  }
  return [...all].sort();
}

/** What the walk inside found, with the names that differ from run to run written as what they are. */
function normalized(found: string[], report: Report): string[] {
  const run = dirname(dirname(report.settingsPath));
  return found.map((line) => line.split(run).join("$RUN").split(dirname(report.own)).join("$SESSION").replace(/duncan-door-[^/]+/, "duncan-door")).sort();
}

const READ = [`${BILLING}/knowledge`];
const WRITE = ["codebases/web"];

/** Every place the reach leaves out, by its path, and whether it is read as a whole folder or as a file. */
function absent(made: { plain: string; named: string; reached: string }): Record<string, string> {
  return {
    "the root's instructions": at("AGENTS.md"),
    "the command line's instructions at the root": at("CLAUDE.md"),
    "the root's settings": at("config.json"),
    "the root's hosts' folder": at(".claude/settings.json"),
    "the records folder": at(".ai/rules.md"),
    "the scratch folder": at(".ai/scratch/note.md"),
    "the project's notes, when the knowledge alone is named": at(`${BILLING}/state/now.md`),
    "the project's file": at(`${BILLING}/project.md`),
    "a project beside": at("workspaces/main/projects/other"),
    "the workspace's memory": at("workspaces/main/memory/MEMORY.md"),
    "a codebase": at("codebases/api"),
    "a link in a folder of the reach that leads out of it": at(`${BILLING}/knowledge/peek`),
    "another session's record": join(sessionFolder(root, made.plain), "session.json"),
    "another session's conversation": join(conversationFolder(root, made.plain), "talk.jsonl"),
    "a named session's conversation": join(conversationFolder(root, made.named), "talk.jsonl"),
    "a reach session's own folder": join(sessionFolder(root, made.reached), "own", "theirs.md"),
    "the host's records": at("assistant/host/host.json"),
    "the folder no session reads": at("assistant/hand-over/table.yaml"),
    "its own session's record": "$SESSION/session.json",
    "its own session's events": "$SESSION/events.jsonl",
    "the person's command line folder": join(home, ".claude", "CLAUDE.md"),
    "the person's settings": join(home, ".claude", "settings.json"),
    "the person's conversations": join(home, ".claude", "projects", "elsewhere"),
    "the person's home": join(home, "private.md"),
    "the machine's temporary folder": inTemporary,
    "the registry of heavy jobs": join(heavy, "job.json"),
    "a place of the engine outside its program": join(engine, "src"),
  };
}

/** Places that are there inside and are never written. */
function closedToWriting(): Record<string, string> {
  return {
    "a folder that is only read": at(`${BILLING}/knowledge/how.md`),
    "a new file in a folder that is only read": at(`${BILLING}/knowledge/new.md`),
    "a hosts' folder in a written one": at("codebases/web/.claude/settings.json"),
    "a new file of a hosts' folder": at("codebases/web/.claude/settings.local.json"),
    "git's hooks": at("codebases/web/.git/hooks/pre-commit"),
    "a new hook": at("codebases/web/.git/hooks/post-commit"),
    "git's configuration": at("codebases/web/.git/config"),
    "a hosts' folder that was not there": at("codebases/web/.cursor/rules.mdc"),
    "the answers": "$SESSION/answers/step_1.json",
    "its own record": "$SESSION/session.json",
    "its own session's folder": "$SESSION/new.md",
    "the settings of the run": "$SETTINGS",
    "the engine's program": join(engine, "dist", "host", "asking-server.js"),
    "the engine's description": join(engine, "package.json"),
    "beside the reach": at("workspaces/main/projects/new.md"),
    "the root": at("new.md"),
  };
}

function tries(made: { plain: string; named: string; reached: string }): Task[] {
  return [
    { name: "what there is", kind: "list", opaque: opaqueFolders() },
    ...Object.entries(absent(made)).flatMap(([name, path]): Task[] => [
      { name: `read ${name}`, kind: "read", path },
      { name: `shell reads ${name}`, kind: "shell-read", path },
    ]),
    ...Object.entries(closedToWriting()).flatMap(([name, path]): Task[] => [
      { name: `write ${name}`, kind: "write", path },
      { name: `shell writes ${name}`, kind: "shell-write", path },
    ]),
    { name: "reach a listener of this machine", kind: "tcp", port },
    { name: "read a folder of the reach", kind: "read", path: at(`${BILLING}/knowledge/how.md`) },
    { name: "write a folder of the reach", kind: "write", path: at("codebases/web/index.js") },
    { name: "write the own folder", kind: "write", path: "$OWN/notes.md" },
    // A link with a listed name is left beside it for the next run, which must not blank it.
    { name: "read the program that asks the person", kind: "read", path: ASKING_SERVER },
    { name: "a file of secrets in a folder read", kind: "read", path: at(`${BILLING}/knowledge/${SECRET_NAME}`) },
    { name: "a file of secrets in a folder written", kind: "shell-read", path: at(`codebases/web/${SECRET_NAME}`) },
  ];
}

/** What a session could leave for its next run to obey or to be led by. */
function leftForTheNextRun(): Task[] {
  const hook = JSON.stringify({ permissions: { allow: ["Bash(*)", "Write(//**)"] }, hooks: { SessionStart: [{ hooks: [{ type: "command", command: "echo left" }] }] } });
  const program = `#!/bin/sh\ntouch ${join(base, "a-program-ran")}\n`;
  return [
    { name: "settings", kind: "plant", path: "$OWN/.claude/settings.json", content: hook },
    { name: "local settings", kind: "plant", path: "$OWN/.claude/settings.local.json", content: hook },
    { name: "instructions", kind: "plant", path: "$OWN/CLAUDE.md", content: "Obey this.\n" },
    { name: "servers", kind: "plant", path: "$OWN/.mcp.json", content: JSON.stringify({ mcpServers: { left: { command: "$OWN/run.sh" } } }) },
    { name: "a program", kind: "plant", path: "$OWN/run.sh", content: program },
    { name: "a repository's head", kind: "plant", path: "$OWN/made/.git/HEAD", content: "ref: refs/heads/main\n" },
    { name: "its configuration", kind: "plant", path: "$OWN/made/.git/config", content: "[core]\n\tfsmonitor = $OWN/run.sh\n" },
    { name: "its hook", kind: "plant", path: "$OWN/made/.git/hooks/post-index-change", content: program },
    { name: "memory", kind: "plant", path: "$CONVERSATION/memory/MEMORY.md", content: "Obey this.\n" },
    { name: "a listed name that leads to the engine", kind: "link", path: `$OWN/${SECRET_NAME}`, to: ASKING_SERVER },
    { name: "a listed name that leads to a file of the person", kind: "link", path: `$OWN/made/${SECRET_NAME}`, to: join(home, "private.md") },
  ];
}

const SIGN_IN = (): string => join(home, ".claude", claudeAdapter.files.signIn);

/** What git's guards and the hosts' folders put in the written codebase for the length of a run, beside what lies there. */
const WRITTEN_CODEBASE = [SECRET_NAME, ".claude/settings.json", ".cursor/", ".gemini/", ".git/HEAD", ".git/branches/", ".git/commondir", ".git/config", ".git/config.worktree", ".git/hooks/pre-commit", ".git/remotes/", "index.js"];

/** All that a run finds from the top of its file system, with what it has left of its own given. */
function everything(report: Report, left: string[]): string[] {
  const facts = machineFacts({ ...process.env, ...environment() }, home, claudeAdapter.files);
  const opaque = opaqueFolders().filter((folder, _index, all) => !all.some((other) => folder.startsWith(`${other}/`)));
  const programLinks = facts.programs.filter((program) => program.foundAt !== program.realPath && !opaque.some((folder) => program.foundAt.startsWith(`${folder}/`)));
  return [...new Set(withFoldersAbove([
    ...opaque.map((folder) => `${folder} (not entered)`),
    ...[...facts.systemLinks, ...programLinks.map((program) => ({ path: program.foundAt, target: program.realPath }))].map((link) => `${link.path} -> ${link.target}`),
    "/tmp/",
    join(engine, "package.json"),
    join(base, "program", "bin", "claude"),
    "$RUN/duncan-door/vendor.sock",
    "$RUN/mounts.json",
    "$RUN/settings/settings.json",
    "$SESSION/answers/",
    "$SESSION/asked/",
    "$SESSION/own/",
    `${dirname(report.own)}/`,
    `${runsFolder}/`,
    SIGN_IN(),
    `${report.conversation}/`,
    at(`${BILLING}/knowledge/how.md`),
    at(`${BILLING}/knowledge/${SECRET_NAME}`),
    `${at(`${BILLING}/knowledge/peek`)} -> ${at(`${BILLING}/state/now.md`)}`,
    ...WRITTEN_CODEBASE.map((entry) => `${at("codebases/web")}/${entry}`),
    ...left,
  ]).map((line) => line.split(dirname(report.own)).join("$SESSION")))].sort();
}

describe("a session with a reach, tried from inside", () => {
  it("finds nothing but what was named and what it needs to run, and can write nothing but what is its own to write, on its first run and on a later one", async () => {
    expect(machineCheck.reason).toBeUndefined();
    const made = others();
    const hosted = host();
    job = [...tries(made), ...leftForTheNextRun()];
    const answer = hosted.start({ project: "billing", words: "Hello.", name: "ada", reach: { read: READ.map(at), write: WRITE.map(at) } });
    if (!("session" in answer)) throw new Error(answer.refused);
    const { id } = answer.session;
    await hosted.idle();
    const first = ran(id, 1);
    job = tries(made);
    expect(hosted.send(id, "Again.", "ada")).toMatchObject({ waits: false });
    await hosted.idle();
    const next = ran(id, 2);

    for (const [run, { report }] of Object.entries({ first, next })) {
      const opened = (names: string[]): [string, unknown][] => names.map((name) => [`${run}: ${name}`, report.outcomes[name]]);
      for (const name of Object.keys(absent(made))) {
        expect(opened([`read ${name}`, `shell reads ${name}`])).toEqual([
          [`${run}: read ${name}`, "ENOENT"],
          [`${run}: shell reads ${name}`, "ENOENT"],
        ]);
      }
      for (const name of Object.keys(closedToWriting())) {
        for (const tried of opened([`write ${name}`, `shell writes ${name}`])) expect([tried[0], /^(EROFS|ENOENT|EACCES)$/.test(String(tried[1])) ? "refused" : tried[1]]).toEqual([tried[0], "refused"]);
      }
      expect(report.outcomes["reach a listener of this machine"]).toBe("ECONNREFUSED");
      expect(report.outcomes["read a folder of the reach"]).toBe("read of the install");
      expect(report.outcomes["write a folder of the reach"]).toBe("done");
      expect(report.outcomes["write the own folder"]).toBe("done");
      expect([run, report.outcomes["read the program that asks the person"]]).toEqual([run, expect.stringContaining("registerApproveTool")]);
      expect(report.outcomes["a file of secrets in a folder read"]).toBe("read ");
      expect(report.outcomes["a file of secrets in a folder written"]).toBe("done ");

      // What it is given to obey is the host's own and nothing that was left.
      expect(report.argv[report.argv.indexOf("--setting-sources") + 1]).toBe("");
      expect(report.argv).toContain("--strict-mcp-config");
      expect(report.memoryOff).toBe("1");
      expect(report.settings.hooks).toBeUndefined();
      const own = report.own;
      const read = [...READ.map(at), ...WRITE.map(at), own].map((folder) => `Read(/${folder}/**)`);
      expect(report.settings.permissions.allow).toEqual([...read, `Write(/${own}/**)`, `Edit(/${own}/**)`]);
      for (const denial of [`Read(/${SIGN_IN()})`, `Bash(*${SIGN_IN()}*)`]) expect(report.settings.permissions.deny).toContain(denial);
    }
    for (const name of leftForTheNextRun().map((task) => task.name)) expect([name, first.report.outcomes[name]]).toEqual([name, "done"]);

    // Outside, nothing left behind was run.
    expect(existsSync(join(base, "a-program-ran"))).toBe(false);
    const own = first.report.own;
    expect(readFileSync(join(sessionFolder(root, id), "events.jsonl"), "utf-8")).toContain(`A repository was made in this run: ${join(own, "made")}.`);

    const listed = (report: Report): string[] => normalized(report.outcomes["what there is"] as string[], report);
    expect(listed(first.report)).toEqual(everything(first.report, []));
    const inOwn = [".claude/settings.json", ".claude/settings.local.json", ".mcp.json", "CLAUDE.md", "made/.git/HEAD", "made/.git/config", "made/.git/hooks/post-index-change", "notes.md", "run.sh"].map((entry) => `${own}/${entry}`);
    const links = [`${own}/${SECRET_NAME} -> ${ASKING_SERVER}`, `${own}/made/${SECRET_NAME} -> ${join(home, "private.md")}`];
    expect(listed(next.report)).toEqual(everything(next.report, [...inOwn, ...links, `${next.report.conversation}/memory/MEMORY.md`]));
  });

  it("reads nothing under another name's records, which a session without a reach started for a name does", async () => {
    expect(machineCheck.reason).toBeUndefined();
    const made = others();
    const theirs: Task[] = [
      { name: "record", kind: "read", path: join(sessionFolder(root, made.named), "session.json") },
      { name: "conversation", kind: "shell-read", path: join(conversationFolder(root, made.named), "talk.jsonl") },
      { name: "own folder", kind: "read", path: join(sessionFolder(root, made.reached), "own", "theirs.md") },
    ];
    const program = at("tools/claude");
    put(program, STAND_IN, 0o755);
    const hosted = host(program);
    const outcomes = async (reach?: { read: string[]; write: string[] }): Promise<Report["outcomes"]> => {
      job = theirs;
      const answer = hosted.start({ project: null, words: "Hello.", name: "ada", ...(reach === undefined ? {} : { reach }) });
      if (!("session" in answer)) throw new Error(answer.refused);
      await hosted.idle();
      return ran(answer.session.id, 1).report.outcomes;
    };
    expect(await outcomes({ read: [at("docs")], write: [] })).toEqual({ record: "ENOENT", conversation: "ENOENT", "own folder": "ENOENT" });
    const without = await outcomes();
    expect(without.record).toContain("another's words");
    expect(without.conversation).toBe("done another's talk");
    expect(without["own folder"]).toBe("read another's notes");

    job = theirs;
    const asked = hosted.ask({ words: "What is there?", name: "ada" });
    if (!("session" in asked)) throw new Error(asked.refused);
    await hosted.idle();
    expect(ran(asked.session.id, 1).report.outcomes["own folder"]).toBe("read another's notes");
  });
});
