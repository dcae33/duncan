import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createHostRuns, type HostRuns, type HostRunsContext } from "../host/runs";
import { createSession, listSessions, readSession, sessionFolder, sessionsFolder, updateSession, type HostSessionRecord } from "../host/sessions";
import * as models from "../models/session";
import { SECRET_FILE_NAMES } from "../secrets/list";
import { assertBuildFresh } from "./helpers/built-command";
import { makeFakeClaude } from "./helpers/fake-claude";
import { releasedRecordSchema } from "./helpers/released-session-record";
import { machineCheck, sandboxTestRoot } from "./helpers/sandbox-fixture";

/**
 * A session of the host started with a reach: what is refused before anything is made, what its record
 * holds, and what every one of its runs is given. The runs are in the real sandbox: these tests fail
 * where the machine has none.
 */

jest.setTimeout(60_000);

const engine = join(__dirname, "..", "..");
const SECRET_NAME = SECRET_FILE_NAMES.find((name) => !name.includes("*")) as string;

let base: string;
let root: string;
let home: string;
let outside: string;
let runsFolder: string;
let hosts: HostRuns[];
let spy: jest.SpyInstance;

const at = (path: string): string => join(root, path);

function put(path: string, content = "x\n"): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

const BILLING = "workspaces/main/projects/billing";

beforeAll(() => {
  if (machineCheck.available) assertBuildFresh(join(engine, "src"), join(engine, "dist", "cli.js"));
});

beforeEach(() => {
  base = sandboxTestRoot("hr");
  root = join(base, "mine");
  home = join(base, "home");
  outside = join(base, "outside");
  runsFolder = sandboxTestRoot("r");
  hosts = [];
  for (const path of ["instance.yaml", "AGENTS.md", ".claude/settings.json", ".ai/rules.md", ".ai/scratch/note.md", "assistant/host/host.json", "assistant/hand-over/table.yaml", "docs/guide.md"]) put(at(path), path === "instance.yaml" ? "" : "x\n");
  put(at(`${BILLING}/state/now.md`), "now\n");
  put(at(`${BILLING}/project.md`), "billing\n");
  put(at("codebases/web/.git/config"), "[core]\n");
  put(at("codebases/web/.git/hooks/pre-commit"));
  put(join(outside, "private.md"));
  mkdirSync(join(home, ".claude"), { recursive: true });
  mkdirSync(at("assistant/host/sessions"), { recursive: true });
  spy = jest.spyOn(models, "startSession");
});

afterEach(async () => {
  for (const host of hosts) await host.endAll();
  jest.restoreAllMocks();
  rmSync(base, { recursive: true, force: true });
});

function host(extra: Partial<HostRunsContext> = {}, environment: NodeJS.ProcessEnv = {}): HostRuns {
  const made = createHostRuns({
    install: { rootDir: root, workspaces: [{ name: "main", dir: at("workspaces/main") }], checkSpending: () => undefined, foldersForTests: { runs: runsFolder, home } },
    program: [makeFakeClaude(join(base, "program")).program],
    environment: { HOME: home, ...environment },
    runBy: "program",
    ...extra,
  });
  hosts.push(made);
  return made;
}

beforeEach(() => mkdirSync(join(base, "program"), { recursive: true }));

interface Reach {
  read?: string[];
  write?: string[];
}

const full = (folders: string[] = []): string[] => folders.map((folder) => (folder.startsWith("/") || folder.startsWith("./") ? folder : at(folder)));
const given = (reach: Reach): { read: string[]; write: string[] } => ({ read: full(reach.read), write: full(reach.write) });

const sessionsThere = (): string[] => readdirSync(sessionsFolder(root)).sort();

function started(runs: HostRuns, reach: Reach, more: { name?: string; project?: string | null } = {}): HostSessionRecord {
  const answer = runs.start({ project: null, words: "Hello.", ...more, reach: given(reach) });
  if (!("session" in answer)) throw new Error(answer.refused);
  return answer.session;
}

const record = (id: string): HostSessionRecord => readSession(root, id) as HostSessionRecord;

/** What the CLI of the last run said it did, as the stand-in reports what it tried. */
function lastTried(id: string): { tried: Record<string, { write: string; folder: string }>; seen: Record<string, string> } {
  const lines = readFileSync(join(sessionFolder(root, id), "events.jsonl"), "utf-8").trim().split("\n").map((line) => JSON.parse(line) as { line?: string });
  const results = lines.flatMap((event) => (event.line === undefined ? [] : [JSON.parse(event.line) as { type?: string; result?: string }])).filter((event) => event.type === "result");
  return JSON.parse(results[results.length - 1].result as string) as ReturnType<typeof lastTried>;
}

const trying = (): NodeJS.ProcessEnv => ({
  FAKE_TRY: JSON.stringify({ files: { named: at(`${BILLING}/state/now.md`), beside: at(`${BILLING}/project.md`), own: "mine.md" }, look: [at("docs"), at("AGENTS.md")] }),
});

/** What the runs were given, as the starter was asked. */
const asked = (): models.SessionRequest[] => spy.mock.calls.map(([request]) => request as models.SessionRequest);

describe("a start with a reach that is refused", () => {
  const cases: [string, () => Reach, string][] = [
    ["a path that is not full", () => ({ read: ["./workspaces/main"] }), "is not a full path"],
    ["a path that climbs", () => ({ read: [`${at(BILLING)}/../billing`] }), 'climbs with ".."'],
    ["a file", () => ({ read: [`${BILLING}/project.md`] }), "is a file"],
    ["one that is not there", () => ({ read: [`${BILLING}/nothing`] }), "is not there"],
    ["the root", () => ({ read: [root] }), "is the install's root or a folder above it"],
    ["a folder above the root", () => ({ read: [base] }), "is the install's root or a folder above it"],
    ["one outside the install", () => ({ read: [outside] }), "is not inside the install or a workspace of it"],
    ["assistant", () => ({ read: ["assistant"] }), "no session is given"],
    ["another session's folder", () => ({ read: [sessionFolder(root, other())] }), "no session is given"],
    ["another session's conversation", () => ({ write: [join(sessionFolder(root, other()), "conversation")] }), "no session is given"],
    [".ai", () => ({ read: [".ai"] }), "no session is given"],
    ["a hosts' folder", () => ({ read: [".claude"] }), "no session is given"],
    ["git's hooks", () => ({ write: ["codebases/web/.git/hooks"] }), "no session is given"],
    ["a folder no session reads", () => ({ read: ["assistant/hand-over"] }), "no session is given"],
    ["a write to an engine of the install", () => ({ write: ["engine/1.0.0/mcp-server"] }), "no session is given"],
    ["a link to the records", () => ({ read: [linked("assistant")] }), "no session is given"],
    ["a link out of the install", () => ({ read: [linked(outside)] }), "is not inside the install or a workspace of it"],
    ["a link to the root", () => ({ write: [linked(root)] }), "is the install's root or a folder above it"],
    ["a folder only a host's session reads, to write", () => ({ write: ["docs"] }), "is not writable for a session of the host"],
  ];

  let others: string | undefined;
  const other = (): string => (others ??= createSession(root, { project: null, firstWords: "another" }).id);
  function linked(target: string): string {
    const link = at(`${BILLING}/link`);
    symlinkSync(target.startsWith("/") ? target : at(target), link);
    return link;
  }

  beforeEach(() => {
    others = undefined;
    mkdirSync(at("engine/1.0.0/mcp-server"), { recursive: true });
  });

  it.each(cases)("refuses %s, says why and leaves nothing behind", (_how, reach, sentence) => {
    const wanted = reach();
    const before = sessionsThere();
    const answer = host().start({ project: null, words: "Hello.", reach: { read: full(wanted.read), write: full(wanted.write) } });
    expect(answer).toEqual({ refused: expect.stringContaining(sentence) });
    expect((answer as { refused: string }).refused).toContain("No session was started.");
    expect(sessionsThere()).toEqual(before);
    expect(asked()).toEqual([]);
  });

  it("refuses fifty-one folders and ten thousand by their number", () => {
    for (const count of [51, 10_000]) {
      const answer = host().start({ project: null, words: "Hello.", reach: { read: Array.from({ length: count }, (_, number) => at(`docs/${number}`)), write: [] } });
      expect(answer).toEqual({ refused: `A reach names at most 50 folders, and this one names ${count}. No session was started.` });
    }
    expect(sessionsThere()).toEqual([]);
  });

  it("leaves nothing behind where the install is a trial", () => {
    jest.spyOn(models, "trialRefusal").mockReturnValue("This install is a trial.");
    expect(host().start({ project: null, words: "Hello.", reach: given({ read: ["docs"] }) })).toEqual({ refused: "This install is a trial." });
    expect(sessionsThere()).toEqual([]);
  });

  it("says nothing of whether a path outside the install is there", () => {
    const sentences = [join(outside, "private.md"), outside, join(outside, "not-there"), join(outside, "private.md", "below"), "/root/not-there-either"].map((path) =>
      (host().start({ project: null, words: "Hello.", name: "Ada", reach: { read: [path], write: [] } }) as { refused: string }).refused.replace(path, "PATH"),
    );
    expect(new Set(sentences)).toEqual(new Set(["PATH is not inside the install or a workspace of it. No session was started."]));
  });
});

describe("the record of a session with a reach", () => {
  it("holds the real paths and the own folder, in a format of its own that no older reader takes, with a name or without", async () => {
    symlinkSync(at(`${BILLING}/state`), at(`${BILLING}/linked`));
    const runs = host();
    for (const name of [undefined, "Ada"]) {
      const session = started(runs, { read: [`${BILLING}/linked`], write: ["codebases/web"] }, name === undefined ? {} : { name });
      const own = join(sessionFolder(root, session.id), "own");
      expect(record(session.id)).toMatchObject({ format: 4, reach: { read: [at(`${BILLING}/state`)], write: [at("codebases/web")], own } });
      expect(statSync(own).mode & 0o777).toBe(0o700);
      const written = JSON.parse(readFileSync(join(sessionFolder(root, session.id), "session.json"), "utf-8")) as unknown;
      expect(releasedRecordSchema.safeParse(written).success).toBe(false);
      await runs.idle();
    }
  });

  it("is a session of today without one, with no folder of its own", async () => {
    const runs = host();
    const answer = runs.start({ project: null, words: "Hello." });
    await runs.idle();
    const { id, format } = (answer as { session: HostSessionRecord }).session;
    expect(format).toBe(1);
    expect(record(id).reach).toBeUndefined();
    expect(existsSync(join(sessionFolder(root, id), "own"))).toBe(false);
  });

  it("keeps kind, name and reach whatever a change says, and no question has a reach", async () => {
    const runs = host();
    const { id } = started(runs, { read: ["docs"] }, { name: "Ada" });
    await runs.idle();
    const reach = record(id).reach;
    updateSession(root, id, ({ reach: _reach, name: _name, ...present }) => ({ ...present, kind: "question" }));
    expect(record(id)).toMatchObject({ format: 4, name: "Ada", reach });
    expect(record(id).kind).toBeUndefined();
    const path = join(sessionFolder(root, id), "session.json");
    writeFileSync(path, JSON.stringify({ ...record(id), kind: "question" }));
    expect(listSessions(root).sessions).toEqual([]);
  });

  it("is kept where a name is not taken", () => {
    const answer = host({ runBy: "person" }).start({ project: null, words: "Hello.", reach: given({ read: ["docs"] }) });
    expect(answer).toHaveProperty("session.reach");
  });
});

describe("the runs of a session with a reach", () => {
  it("are given its reach and nothing else, after a message, after going on and after a new start of the host", async () => {
    expect(machineCheck.reason).toBeUndefined();
    const first = host({}, trying());
    const { id } = started(first, { read: [`${BILLING}/state`] }, { project: "billing" });
    await first.idle();
    const own = (record(id).reach as { own: string }).own;
    const check = (run: number): void => {
      expect(record(id).lastEnd).toMatchObject({ how: "answered" });
      expect(lastTried(id).tried.named.write).not.toBe("done");
      expect(lastTried(id).tried.beside.write).not.toBe("done");
      expect(lastTried(id).tried.own.write).toBe("done");
      expect(Object.values(lastTried(id).seen)).toEqual(["ENOENT", "ENOENT"]);
      // The folder made beside the file is there from the run before.
      expect(lastTried(id).tried.own.folder).toBe(run === 1 ? "done" : "EEXIST");
    };
    check(1);
    first.send(id, "More.");
    await first.idle();
    check(2);
    updateSession(root, id, (present) => ({ ...present, state: "interrupted" }));
    first.goOn(id);
    await first.idle();
    check(3);
    await first.endAll();
    const second = host({}, trying());
    second.send(id, "And again.");
    await second.idle();
    check(4);

    expect(asked()).toHaveLength(4);
    for (const request of asked()) {
      expect(request.cwd).toBe(own);
      expect(request.reach).toEqual({ read: [at(`${BILLING}/state`)], write: [], asking: { asked: join(sessionFolder(root, id), "asked"), answers: join(sessionFolder(root, id), "answers") } });
      expect(request.conversationFolder).toBe(join(sessionFolder(root, id), "conversation"));
      for (const absent of ["isHostSession", "readsOnly", "writable", "readable", "withoutInstall", "writesWorkingFolder"] as const) expect(request[absent]).toBeUndefined();
      const argv = request.argv({});
      expect(argv.slice(argv.indexOf("--setting-sources"), argv.indexOf("--setting-sources") + 2)).toEqual(["--setting-sources", ""]);
      expect(argv.join(" ")).toContain(join("dist", "host", "asking-server.js"));
      expect(request.environment).toMatchObject({ CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" });
    }
    expect(asked()[0].input).toContain(`You read ${at(`${BILLING}/state`)}.`);
    expect(asked()[0].input).toContain(`Your own folder is ${own}`);
    expect(asked()[0].input).not.toContain("The work is in the project");
    expect(asked()[0].input).toContain("billing");
  });

  it("start nothing where a folder is another one, and the message waits until it is back", async () => {
    expect(machineCheck.reason).toBeUndefined();
    const runs = host({}, trying());
    const { id } = started(runs, { write: [`${BILLING}/state`] });
    await runs.idle();
    const state = at(`${BILLING}/state`);
    for (const change of [
      () => (renameSync(state, `${state}-away`), symlinkSync(outside, state)),
      () => (renameSync(state, `${state}-away`), symlinkSync(at("docs"), state)),
      () => renameSync(state, `${state}-away`),
    ]) {
      change();
      runs.send(id, "Go.");
      await runs.idle();
      expect(record(id).lastEnd).toMatchObject({ how: "refused", reason: expect.stringContaining(state) });
      expect(record(id).waiting.map((message) => message.text)).toContain("Go.");
      expect(record(id).state).toBe("done");
      rmSync(state, { force: true });
      renameSync(`${state}-away`, state);
      const before = record(id).waiting.length;
      runs.send(id, "Now.");
      await runs.idle();
      expect(before).toBeGreaterThan(0);
      expect(record(id).waiting).toEqual([]);
      expect(record(id).lastEnd).toMatchObject({ how: "answered" });
    }
    expect(asked().filter((request) => request.cwd !== (record(id).reach as { own: string }).own)).toEqual([]);
  });

  it("start nothing where the own folder is a link or gone", async () => {
    expect(machineCheck.reason).toBeUndefined();
    const runs = host({}, trying());
    const { id } = started(runs, {});
    await runs.idle();
    const own = (record(id).reach as { own: string }).own;
    for (const change of [() => (rmSync(own, { recursive: true }), symlinkSync(outside, own)), () => rmSync(own, { force: true })]) {
      change();
      runs.send(id, "Go.");
      await runs.idle();
      expect(record(id).lastEnd).toMatchObject({ how: "refused", reason: expect.stringContaining(own) });
    }
    expect(readdirSync(outside)).toEqual(["private.md"]);
  });

  it("do not blank what the run needs for a link left in the own folder", async () => {
    expect(machineCheck.reason).toBeUndefined();
    const runs = host({}, trying());
    const { id } = started(runs, {});
    await runs.idle();
    symlinkSync(join(engine, "package.json"), join((record(id).reach as { own: string }).own, SECRET_NAME));
    runs.send(id, "Go.");
    await runs.idle();
    expect(record(id).lastEnd).toMatchObject({ how: "answered" });
  });

  it("tell of a repository made in the own folder, and nothing of what a link in it leads to", async () => {
    expect(machineCheck.reason).toBeUndefined();
    put(join(outside, "tools", "secret-program"), "#!/bin/sh\n");
    chmodSync(join(outside, "tools", "secret-program"), 0o755);
    const runs = host({}, trying());
    const { id } = started(runs, {});
    await runs.idle();
    const own = (record(id).reach as { own: string }).own;
    const hold = join(own, "hold");
    mkdirSync(hold);
    const held = host({}, { FAKE_HOLD: hold });
    held.send(id, "Go.");
    while (!readdirSync(hold).some((name) => name.endsWith(".held"))) await new Promise((wake) => setTimeout(wake, 50));
    // As the command line was given them inside: the empty list of sources among them.
    const argv = JSON.parse(readFileSync(join(hold, readdirSync(hold)[0]), "utf-8")) as string[];
    expect(argv[argv.indexOf("--setting-sources") + 1]).toBe("");
    mkdirSync(join(own, "made", ".git"), { recursive: true });
    put(join(own, "made", ".git", "HEAD"));
    symlinkSync(join(outside, "tools"), join(own, "made", ".git", "hooks"));
    writeFileSync(join(hold, readdirSync(hold)[0].replace(/held$/, "release")), "");
    await held.idle();
    const events = readFileSync(join(sessionFolder(root, id), "events.jsonl"), "utf-8");
    expect(events).toContain(`A repository was made in this run: ${join(own, "made")}.`);
    expect(events).not.toContain("secret-program");
  });
});
