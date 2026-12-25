import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findTranscript } from "../benchmark/agent";
import { SANDBOX_SETTING_FILE } from "../secrets/vendor-files";
import { transcriptFolderName } from "../utils/claude-transcripts";
import { killGroup } from "../utils/process-group";
import { claudeAdapter } from "../models/claude-adapter";
import { removeLeftSessionFolders, startSession, type ModelInstall, type SessionRequest, type SessionResult } from "../models/session";
import * as bubblewrap from "../sandbox/bubblewrap";
import * as sandboxRules from "../sandbox/rules";
import { assertBuildFresh } from "./helpers/built-command";
import { makeFakeClaude, type FakeClaude } from "./helpers/fake-claude";
import { OUTSIDE_SANDBOX } from "./helpers/open-sessions";
import { startModelStandIn, type ModelStandIn } from "./helpers/model-stand-in";
import { itInSandbox, machineCheck, sandboxTestRoot } from "./helpers/sandbox-fixture";

const SECRET = "invented-credential";
const OUTSIDE = "invented-outside-value";

let base: string;
let root: string;
let work: string;
let home: string;
let fake: FakeClaude;
let install: ModelInstall;
let checked: jest.Mock;
let standIn: ModelStandIn | undefined;

beforeAll(() => {
  if (machineCheck.available) assertBuildFresh(join(__dirname, "..", "sandbox"), join(__dirname, "..", "..", "dist", "sandbox", "inside.js"));
});

beforeEach(() => {
  base = sandboxTestRoot("sandbox-session");
  root = join(base, "install");
  work = join(base, "work");
  home = join(base, "home");
  for (const folder of [root, work, home]) mkdirSync(folder, { recursive: true });
  writeFileSync(join(base, "credential"), `${SECRET}\n`, { mode: 0o600 });
  // In the working folder, which the session sees and writes, so the stub and its log are reached inside.
  fake = makeFakeClaude(work);
  checked = jest.fn(() => undefined);
  install = { rootDir: root, workspaces: [], checkSpending: checked };
  process.env.DUNCAN_TEST_OUTSIDE = OUTSIDE;
});

afterEach(async () => {
  delete process.env.DUNCAN_TEST_OUTSIDE;
  await standIn?.close();
  standIn = undefined;
  rmSync(base, { recursive: true, force: true });
});

const signIn = (models: Record<string, unknown>): void => writeFileSync(join(root, "config.json"), JSON.stringify({ models }));

async function serve(): Promise<ModelStandIn> {
  standIn = await startModelStandIn({ credential: SECRET });
  install = { ...install, vendorAddress: standIn.address };
  return standIn;
}

const request = (extra: Partial<SessionRequest> = {}): SessionRequest => ({
  argv: ({ settingsPath }) => [fake.program, "-p", "hello", ...(settingsPath === undefined ? [] : ["--settings", settingsPath])],
  cwd: work,
  timeoutMs: 20_000,
  install,
  ...extra,
  environment: { HOME: home, ...extra.environment },
});

/** The lines a process the stub started has written so far. */
const beats = (file: string): number => (existsSync(file) ? readFileSync(file, "utf-8").split("\n").length : 0);

async function until(condition: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > end) throw new Error("waited too long");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Whether the file stops growing: what wrote it is gone. */
async function stillAfter(file: string): Promise<boolean> {
  const before = beats(file);
  await new Promise((resolve) => setTimeout(resolve, 600));
  return beats(file) === before;
}

describe("each sign-in runs inside", () => {
  itInSandbox("the subscription: sandboxed, its door refuses another host and names it, and the stand-in is reached at its own address", async () => {
    const service = await serve();
    const result = await startSession(request({ environment: { FAKE_REACH: `${service.address}/v1/models,http://1.1.1.1/`, FAKE_CONNECT: "example.com:443" } }));
    expect(result).toMatchObject({ exitCode: 0, signInFound: "proven", sandbox: "sandboxed", refusedHosts: ["example.com:443"] });
    expect(fake.reaches()[0]).toEqual({ pid: expect.any(Number) as number, reached: { [`${service.address}/v1/models`]: true, "http://1.1.1.1/": false }, connected: 403 });
    expect(service.received.map((received) => `${received.method} ${received.path}`)).toEqual(["GET /v1/models"]);
  }, 30_000);

  itInSandbox("the subscription with a stand-in for the vendor: the door lists no host, so not even the vendor's own is reached", async () => {
    await serve();
    const result = await startSession(request({ environment: { FAKE_CONNECT: "api.anthropic.com:443" } }));
    expect(result).toMatchObject({ exitCode: 0, sandbox: "sandboxed", refusedHosts: ["api.anthropic.com:443"] });
    expect(fake.reaches()[0].connected).toBe(403);
  }, 30_000);

  itInSandbox("every sandboxed session of the CLI has its optional traffic turned off, on the subscription and on a key", async () => {
    const service = await serve();
    await startSession(request());
    signIn({ signIn: "key", credentialFile: join(base, "credential") });
    await startSession(request({ environment: { FAKE_ASK: "1" } }));
    expect(fake.calls().map((call) => call.quiet)).toEqual(["1", "1"]);
    expect(claudeAdapter.sandboxVariables).toMatchObject({ CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" });
    expect(service.received).toHaveLength(1);
  }, 30_000);

  itInSandbox("a key: the keeper is the door, the stub reaches the stand-in through it and reaches nothing else", async () => {
    const service = await serve();
    signIn({ signIn: "key", credentialFile: join(base, "credential") });
    const result = await startSession(request({ environment: { FAKE_ASK: "1", FAKE_REACH: `${service.address}/v1/models,http://1.1.1.1/` } }));
    expect(result).toMatchObject({ exitCode: 0, signInFound: "proven", sandbox: "sandboxed" });
    expect(result).not.toHaveProperty("refusedHosts");
    const [call] = fake.calls();
    expect(call.environment.ANTHROPIC_BASE_URL).toBe("http://127.0.0.1:4100");
    expect(call.found).toEqual([]);
    expect(fake.reaches()[0].reached).toEqual({ [`${service.address}/v1/models`]: false, "http://1.1.1.1/": false });
    expect(service.received).toHaveLength(1);
    expect(service.received[0].headers["x-api-key"]).toBe(SECRET);
  }, 30_000);

  itInSandbox("a gateway: the same, with the credential in the header its kind needs", async () => {
    const service = await serve();
    signIn({ signIn: "gateway", credentialFile: join(base, "credential"), credentialKind: "bearer", address: service.address, confirmedAddress: service.address, names: { light: "small", standard: "medium", frontier: "large" } });
    const result = await startSession(request({ environment: { FAKE_ASK: "1" } }));
    expect(result).toMatchObject({ exitCode: 0, signInFound: "proven", sandbox: "sandboxed" });
    expect(service.received[0].headers.authorization).toBe(`Bearer ${SECRET}`);
  }, 30_000);

  itInSandbox("a program with no adapter: sandboxed too, with no door", async () => {
    const script = join(work, "stub.mjs");
    writeFileSync(script, `fetch("http://1.1.1.1/", { signal: AbortSignal.timeout(2000) }).then(() => console.log("reached"), () => console.log("unreached:" + (process.env.DUNCAN_TEST_OUTSIDE ?? "none")));\n`);
    const result = await startSession(request({ argv: () => ["node", script] }));
    expect(result).toMatchObject({ exitCode: 0, sandbox: "sandboxed", signInFound: "not-proven" });
    expect(result.stdout.trim()).toBe("unreached:none");
  }, 30_000);
});

describe("what the session is given inside", () => {
  itInSandbox("an environment from the list, the job's and the adapter's, and nothing else of the starter's", async () => {
    await startSession(request({ environment: { FAKE_FIND: Buffer.from(OUTSIDE).toString("hex") } }));
    expect(fake.calls()[0].found).toEqual([]);
    expect(fake.calls()[0].started).toBe("1");
  }, 30_000);

  itInSandbox("its own copy of its settings, in a folder that holds nothing else, gone when it ends", async () => {
    const nightFolder = join(base, "night");
    mkdirSync(nightFolder);
    writeFileSync(join(nightFolder, "probe.settings.json"), JSON.stringify({ permissions: { deny: ["Bash(rm:*)"] } }));
    writeFileSync(join(nightFolder, "other-job.settings.json"), "{}");
    const script = join(work, "list.mjs");
    writeFileSync(script, `import { readdirSync } from "node:fs"; import { dirname } from "node:path"; const at = process.argv.indexOf("--settings"); console.log(JSON.stringify(readdirSync(dirname(process.argv[at + 1]))));\n`);
    const result = await startSession(request({ argv: ({ settingsPath }) => ["node", script, "--settings", String(settingsPath)], settingsPath: join(nightFolder, "probe.settings.json") }));
    expect(JSON.parse(result.stdout)).toEqual(["settings.json"]);
    // Only this process's own: another test file that runs beside this one has session folders of its own there.
    expect(readdirSync("/var/tmp").filter((name) => new RegExp(`^duncan-session-\\d+-${process.pid}-`).test(name))).toEqual([]);
  }, 30_000);

  itInSandbox("writes in its working folder and in the folders it names, and nowhere else", async () => {
    const named = join(base, "records");
    mkdirSync(named);
    const script = join(work, "write.mjs");
    writeFileSync(script, `import { writeFileSync } from "node:fs"; for (const path of process.argv.slice(2)) { try { writeFileSync(path, "x"); console.log("wrote " + path); } catch (error) { console.log(error.code + " " + path); } }\n`);
    const targets = [join(work, "out.txt"), join(named, "out.txt"), join(root, "out.txt"), join(base, "out.txt")];
    const result = await startSession(request({ argv: () => ["node", script, ...targets], writable: [named] }));
    expect(result.stdout.trim().split("\n")).toEqual([`wrote ${targets[0]}`, `wrote ${targets[1]}`, `EROFS ${targets[2]}`, `EROFS ${targets[3]}`]);
    const nothing = await startSession(request({ argv: () => ["node", script, join(work, "again.txt")], writesWorkingFolder: false }));
    expect(nothing.stdout.trim()).toBe(`EROFS ${join(work, "again.txt")}`);
  }, 30_000);
});

describe("a session of the host", () => {
  beforeEach(() => {
    mkdirSync(join(root, "workspaces", "main", "projects", "billing"), { recursive: true });
    mkdirSync(join(root, "codebases", "orders-api", ".claude"), { recursive: true });
    writeFileSync(join(root, "codebases", "orders-api", ".claude", "settings.json"), "{}\n");
    mkdirSync(join(root, "assistant", "host"), { recursive: true });
    writeFileSync(join(root, "assistant", "host", "host.json"), "{}\n");
    install = { ...install, workspaces: [{ name: "main", dir: join(root, "workspaces", "main") }] };
  });

  itInSandbox("reaches the sandbox as the host's: it writes what a person at the root writes, not what guards it, and is not a session that writes nothing", async () => {
    const script = join(work, "write.mjs");
    writeFileSync(script, `import { writeFileSync } from "node:fs"; console.log(String(process.env.DUNCAN_SESSION_WRITES_NOTHING)); for (const path of process.argv.slice(2)) { try { writeFileSync(path, "x"); console.log("wrote " + path); } catch (error) { console.log(error.code + " " + path); } }\n`);
    const targets = [join(root, "workspaces", "main", "projects", "billing", "notes.md"), join(root, "codebases", "orders-api", "index.ts"), join(root, ".ai", "scratch", "draft.md"), join(root, "AGENTS.md"), join(root, "codebases", "orders-api", ".claude", "settings.json"), join(root, "assistant", "host", "host.json")];
    const result = await startSession(request({ argv: () => ["node", script, ...targets], cwd: root, isHostSession: true, writable: [work] }));
    expect(result.stdout.trim().split("\n")).toEqual(["undefined", ...targets.slice(0, 3).map((target) => `wrote ${target}`), ...targets.slice(3).map((target) => `EROFS ${target}`)]);
  }, 30_000);

  itInSandbox("shows an empty read-only folder where a hosts' folder is absent for the run, and leaves nothing of it after, nor anything of the person's", async () => {
    const script = join(work, "make.mjs");
    writeFileSync(script, `import { mkdirSync, writeFileSync } from "node:fs"; for (const path of process.argv.slice(2)) { try { mkdirSync(path + "/hooks"); console.log("made " + path); } catch (error) { console.log(error.code + " " + path); } }\n`);
    const absent = [join(root, "workspaces", "main", ".claude"), join(root, "codebases", "orders-api", ".gemini")];
    const result = await startSession(request({ argv: () => ["node", script, ...absent], cwd: root, isHostSession: true, writable: [work] }));
    expect(result.stdout.trim().split("\n")).toEqual(absent.map((path) => `EROFS ${path}`));
    for (const path of absent) expect(existsSync(path)).toBe(false);
    expect(existsSync(join(root, "workspaces", "main", ".git"))).toBe(false);
    expect(readFileSync(join(root, "codebases", "orders-api", ".claude", "settings.json"), "utf-8")).toBe("{}\n");
  }, 30_000);

  itInSandbox("keeps its conversation in the folder the request names, where a later run finds it, and nothing in the person's own folder of the CLI", async () => {
    const conversation = join(root, "assistant", "host", "sessions", "s1", "conversation");
    const result = await startSession(request({ cwd: root, isHostSession: true, conversationFolder: conversation, writable: [work], environment: { FAKE_TRANSCRIPT: "1" } }));
    expect(result).toMatchObject({ exitCode: 0, sandbox: "sandboxed" });
    const sessionId = JSON.parse(result.stdout.trim().split("\n").pop() as string).session_id as string;
    expect(readdirSync(conversation)).toEqual([`${sessionId}.jsonl`]);
    expect(existsSync(join(home, ".claude"))).toBe(false);
  }, 30_000);
});

describe("ending and following a session", () => {
  itInSandbox("a timeout ends a process the stub started inside, and is told as a timeout", async () => {
    const heart = join(work, "beats");
    const result = await startSession(request({ timeoutMs: 2_000, environment: { FAKE_HANG: "1", FAKE_CHILD: heart } }));
    expect(result).toMatchObject({ timedOut: true, interrupted: false, sandbox: "sandboxed" });
    expect(beats(heart)).toBeGreaterThan(1);
    expect(await stillAfter(heart)).toBe(true);
  }, 30_000);

  itInSandbox("a stop through the file of the running job ends a process the stub started, and is told as an interruption", async () => {
    const heart = join(work, "beats");
    const pidFile = join(base, "running.pid");
    const started = startSession(request({ pidFile, environment: { FAKE_HANG: "1", FAKE_CHILD: heart } }));
    await until(() => beats(heart) > 2 && existsSync(pidFile));
    await killGroup(Number(readFileSync(pidFile, "utf-8").trim()));
    const result = await started;
    expect(result).toMatchObject({ timedOut: false, interrupted: true });
    expect(await stillAfter(heart)).toBe(true);
    expect(existsSync(pidFile)).toBe(false);
  }, 30_000);

  itInSandbox("an exit code comes through, and the output is followed line by line", async () => {
    const result = await startSession(request({ environment: { FAKE_FAIL_WITH: "the task failed" } }));
    expect(result).toMatchObject({ exitCode: 1, timedOut: false, interrupted: false, signInFound: "proven" });
  }, 30_000);

  itInSandbox("a wrong sign-in seen in the first event ends the session inside", async () => {
    const result = await startSession(request({ environment: { FAKE_SOURCE: "ANTHROPIC_API_KEY", FAKE_HANG: "1" } }));
    expect(result).toMatchObject({ signInFound: "wrong", timedOut: false });
    expect(result.endedEarly).toContain("the session was ended");
  }, 30_000);

  itInSandbox("a transcript the stub writes in the CLI's folder is found afterwards where the CLI keeps it", async () => {
    const result = await startSession(request({ environment: { FAKE_TRANSCRIPT: "1" } }));
    const sessionId = JSON.parse(result.stdout.trim().split("\n").pop() as string).session_id as string;
    const transcripts = join(home, ".claude", "projects");
    expect(await findTranscript(transcripts, sessionId)).toBe(join(transcripts, transcriptFolderName(work), `${sessionId}.jsonl`));
    expect(readdirSync(join(home, ".claude"))).toEqual(["projects"]);
  }, 30_000);
});

describe("refused, inside or outside", () => {
  it("is refused with the trial's sentence, the reason and the line that installs bubblewrap where there is none, before the check on spending", async () => {
    const path = process.env.PATH;
    process.env.PATH = join(base, "empty");
    try {
      const result = await startSession(request());
      expect(result.notStarted).toEqual({ rule: "model-sandbox", reason: expect.stringContaining(bubblewrap.INSTALL_LINE) as string });
      expect(result.notStarted?.reason).toMatch(/^This install is a trial of Duncan, since this machine cannot build the sandbox: bubblewrap is not installed/);
    } finally {
      process.env.PATH = path;
    }
    expect(checked).not.toHaveBeenCalled();
    expect(fake.calls()).toEqual([]);
  });

  /** Inside where this machine can build the sandbox, and refused with the trial's sentence where it cannot. */
  const insideOrRefused = (result: SessionResult): void => {
    if (machineCheck.available) expect(result).toMatchObject({ exitCode: 0, sandbox: "sandboxed" });
    else expect(result.notStarted?.reason).toMatch(/^This install is a trial of Duncan/);
  };

  it.each([
    ["the old file saying open", () => writeFileSync(join(root, SANDBOX_SETTING_FILE), "sessions: open\n")],
    ["the old file saying something wrong", () => writeFileSync(join(root, SANDBOX_SETTING_FILE), "sessions: opened\n")],
    ["the install's settings file naming the value", () => writeFileSync(join(root, "config.json"), JSON.stringify({ outsideSandboxForTests: true }))],
    ["a variable of the environment named for the value", () => (process.env.outsideSandboxForTests = "true")],
  ])("runs inside or is refused with %s, which no code reads", async (_name, arrange) => {
    arrange();
    try {
      insideOrRefused(await startSession(request({ environment: { outsideSandboxForTests: "true" } })));
    } finally {
      delete process.env.outsideSandboxForTests;
    }
  }, 30_000);

  it("runs inside or is refused when the value handed in code is anything but true", async () => {
    insideOrRefused(await startSession(request({ install: { ...install, outsideSandboxForTests: "true" as unknown as boolean } })));
  }, 30_000);

  it("runs outside only with the value handed in code, and is then given neither the sandbox's variables nor a door, and the result says open", async () => {
    const result = await startSession(request({ install: { ...install, ...OUTSIDE_SANDBOX }, environment: { FAKE_FIND: Buffer.from(OUTSIDE).toString("hex") } }));
    expect(result).toMatchObject({ exitCode: 0, sandbox: "open" });
    expect(fake.calls()[0].found).toEqual(["DUNCAN_TEST_OUTSIDE"]);
    expect(fake.calls()[0].quiet).toBeNull();
  });

  it("is sandboxed with no install at all", async () => {
    const result = await startSession({ ...request(), install: undefined });
    if (machineCheck.available) expect(result.sandbox).toBe("sandboxed");
    else expect(result.notStarted?.rule).toBe("model-sandbox");
  }, 30_000);
});

describe("folders a starter that is gone left behind", () => {
  const SPACE = /\d+/.exec(readlinkSync("/proc/self/ns/pid"))?.[0] ?? "";
  const started = (processNumber: number): string => readFileSync(`/proc/${processNumber}/stat`, "utf-8").split(") ")[1].split(" ")[19];
  let parent: string;
  const folder = (name: string): string => {
    mkdirSync(join(parent, name), { mode: 0o700 });
    writeFileSync(join(parent, name, "held"), "x");
    return join(parent, name);
  };

  beforeEach(() => {
    parent = mkdtempSync(join(sandboxTestRoot("left-folders"), "parent-"));
  });

  it("removes the folder of a process that is gone and one whose number another process took later, and keeps the living starter's, other kinds of name and other process spaces", async () => {
    const gone = folder(`duncan-session-${SPACE}-4194300-1-aaaaaa`);
    const reused = folder(`duncan-session-${SPACE}-${process.pid}-1-bbbbbb`);
    const living = folder(`duncan-session-${SPACE}-${process.pid}-${started(process.pid)}-cccccc`);
    const oldKind = folder("duncan-session-dddddd");
    const otherSpace = folder(`duncan-session-1-4194300-1-eeeeee`);
    const notOurs = folder(`other-${SPACE}-4194300-1-ffffff`);
    await removeLeftSessionFolders(parent);
    expect([gone, reused].map((path) => existsSync(path))).toEqual([false, false]);
    expect([living, oldKind, otherSpace, notOurs].map((path) => existsSync(path))).toEqual([true, true, true, true]);
  });

  it("takes away first the empty folders a killed run placed, and only those that are still its own and empty", async () => {
    const places = join(sandboxTestRoot("left-places"), "repository");
    const [empty, filled, other] = [".claude", ".gemini", ".cursor"].map((name) => join(places, name));
    for (const path of [empty, filled, other]) mkdirSync(path, { recursive: true });
    writeFileSync(join(filled, "settings.json"), "{}\n");
    const record = (path: string, inodeOffset = 0): Record<string, unknown> => ({ path, device: statSync(path).dev, inode: statSync(path).ino + inodeOffset });
    const gone = folder(`duncan-session-${SPACE}-4194300-1-gggggg`);
    writeFileSync(join(gone, "placed.json"), JSON.stringify([record(empty), record(filled), record(other, 1)]));
    // The lock below a home of the test's own.
    await removeLeftSessionFolders(parent, { home: parent });
    expect(existsSync(gone)).toBe(false);
    expect([empty, filled, other].map((path) => existsSync(path))).toEqual([false, true, true]);
    rmSync(join(places, ".."), { recursive: true, force: true });
  });

  const EARLIER_BOOT = "00000000-0000-4000-8000-000000000000";
  const thisBoot = (): string => readFileSync("/proc/sys/kernel/random/boot_id", "utf-8").trim();
  const recordOfStart = (path: string, boot?: string): void => writeFileSync(join(path, "run.json"), JSON.stringify({ written: [], repositories: [], ...(boot === undefined ? {} : { boot }) }));
  const living = (end: string): string => folder(`duncan-session-${SPACE}-${process.pid}-${started(process.pid)}-${end}`);

  it("removes the folder of an earlier start of the system though a process has its starter's number, in any process space, and keeps one of this start and one that says none", async () => {
    const earlier = living("aaaaaa");
    const earlierBeside = folder("duncan-session-1-4194300-1-bbbbbb");
    const now = living("cccccc");
    const nowBeside = folder("duncan-session-1-4194300-1-dddddd");
    const unsaid = living("eeeeee");
    const notOurs = folder(`other-${SPACE}-4194300-1-ffffff`);
    for (const path of [earlier, earlierBeside, notOurs]) recordOfStart(path, EARLIER_BOOT);
    for (const path of [now, nowBeside]) recordOfStart(path, thisBoot());
    recordOfStart(unsaid);
    await removeLeftSessionFolders(parent);
    expect([earlier, earlierBeside].map((path) => existsSync(path))).toEqual([false, false]);
    expect([now, nowBeside, unsaid, notOurs].map((path) => existsSync(path))).toEqual([true, true, true, true]);
  });

  it("takes away what earlier starts placed where it is still empty or as made and their own, also where the disk has another number after the restart", async () => {
    const places = join(sandboxTestRoot("left-earlier"), "repository");
    const names = ["empty", "filled", "renumbered", "replaced", "other", "file", "written", "shared"];
    const [empty, filled, renumbered, replaced, other, file, written, shared] = names.map((name) => join(places, name));
    for (const path of [empty, filled, renumbered, replaced, other, shared]) mkdirSync(path, { recursive: true });
    for (const path of [file, written]) writeFileSync(path, ".\n");
    writeFileSync(join(filled, "mine.md"), "the person's\n");
    const record = (path: string, changed: Record<string, unknown> = {}): Record<string, unknown> => {
      const { dev, ino, birthtimeMs } = statSync(path);
      return { path, device: dev, inode: ino, born: birthtimeMs, ...changed };
    };
    const elsewhere = statSync(places).dev + 16;
    const first = living("gggggg");
    const second = living("hhhhhh");
    for (const path of [first, second]) recordOfStart(path, EARLIER_BOOT);
    writeFileSync(
      join(first, "placed.json"),
      JSON.stringify([
        record(empty),
        record(filled, { device: elsewhere }),
        record(renumbered, { device: elsewhere }),
        record(replaced, { device: elsewhere, born: statSync(replaced).birthtimeMs - 1000 }),
        record(other, { inode: statSync(other).ino + 1 }),
        record(file, { device: elsewhere, content: ".\n" }),
        record(written, { content: "" }),
        record(shared),
      ]),
    );
    writeFileSync(join(second, "placed.json"), JSON.stringify([record(shared)]));
    // The lock below a home of the test's own.
    await removeLeftSessionFolders(parent, { home: parent });
    expect(names.filter((name) => existsSync(join(places, name)))).toEqual(["filled", "replaced", "other", "written"]);
    rmSync(join(places, ".."), { recursive: true, force: true });
  });

  itInSandbox("is done at the start of a sandboxed session, and the session's own folder says whose it is", async () => {
    const left = join("/var/tmp", `duncan-session-${SPACE}-4194300-1-zzzzzz`);
    mkdirSync(left, { mode: 0o700 });
    writeFileSync(join(left, "held"), "x");
    writeFileSync(join(work, "s.json"), "{}");
    const script = join(work, "name.mjs");
    writeFileSync(script, `import { basename, dirname } from "node:path"; const at = process.argv.indexOf("--settings"); console.log(basename(dirname(dirname(process.argv[at + 1]))));\n`);
    try {
      const result = await startSession(request({ argv: ({ settingsPath }) => ["node", script, "--settings", String(settingsPath)], settingsPath: join(work, "s.json") }));
      expect(result.stdout.trim()).toMatch(new RegExp(`^duncan-session-${SPACE}-${process.pid}-${started(process.pid)}-[A-Za-z0-9]{6}$`));
      expect(existsSync(left)).toBe(false);
    } finally {
      rmSync(left, { recursive: true, force: true });
    }
  }, 30_000);
});

describe("a sandbox of the host that a changing folder spoils", () => {
  beforeEach(() => {
    mkdirSync(join(root, "codebases", "orders-api"), { recursive: true });
  });
  afterEach(() => void jest.restoreAllMocks());

  const hostRequest = (told: string[]): SessionRequest => request({ cwd: root, isHostSession: true, writable: [work], tell: (sentence) => told.push(sentence) });

  itInSandbox("ends before the agent starts, says which folder and that the message can be sent again, and lets the next start run", async () => {
    const honest = bubblewrap.expectedMounts;
    jest.spyOn(bubblewrap, "expectedMounts").mockImplementationOnce((description, emptyFile) => {
      const expected = honest(description, emptyFile);
      if (expected !== undefined) expected.required[join(root, "codebases")] = "0:0 /another";
      return expected;
    });
    const told: string[] = [];
    const ended = await startSession(hostRequest(told));
    expect(ended.endedEarly).toBe(`A folder changed while the sandbox was being built (${join(root, "codebases")}), so the session did not start: the message can be sent again.`);
    expect(told).toEqual([ended.endedEarly]);
    expect(ended.stdout).toBe("");
    expect(fake.calls()).toEqual([]);

    expect(await startSession(hostRequest(told))).toMatchObject({ exitCode: 0, sandbox: "sandboxed" });
    expect(fake.calls()).toHaveLength(1);
    expect(told).toHaveLength(1);
  }, 30_000);

  itInSandbox("is told in the same way when the folders cannot be made, and throws nothing", async () => {
    jest.spyOn(sandboxRules, "makeSandboxFolders").mockRejectedValueOnce(Object.assign(new Error("ENOENT: no such file or directory"), { path: join(root, "codebases", "gone") }));
    const told: string[] = [];
    const ended = await startSession(hostRequest(told));
    expect(ended.endedEarly).toContain(`A folder changed while the sandbox was being built (${join(root, "codebases", "gone")})`);
    expect(told).toEqual([ended.endedEarly]);
    expect(fake.calls()).toEqual([]);
    expect((await startSession(hostRequest(told))).exitCode).toBe(0);
  }, 30_000);
});
