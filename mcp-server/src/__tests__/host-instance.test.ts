import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, rmSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir, uptime } from "node:os";
import { join } from "node:path";
import { createServer, type AddressInfo } from "node:net";
import { pathToFileURL } from "node:url";

let TEST_ROOT: string;
jest.mock("../config.js", () => ({
  get config() {
    return {
      rootDir: TEST_ROOT,
      domain: "it",
      projectsDir: join(TEST_ROOT, "domains", "it", "projects"),
      codebasesDir: join(TEST_ROOT, "codebases"),
    };
  },
}));

import { HOST_FOLDER, alreadyRunningSentence, endHost,hostRecordPath, readHostRecord, releaseHostRecord, rightToReplace, startHost, type HostRecord, type HostStart } from "../host/instance";
import { INTERRUPTED_AT_START, recoverSessions } from "../host/recovery";
import { INTERRUPTED_BY_HOST_END } from "../host/runs";
import { createSession, readEvents, readSession, updateSession } from "../host/sessions";
import { isGroupAlive } from "../utils/process-group";
import { makeFakeClaude } from "./helpers/fake-claude";
import { OUTSIDE_SANDBOX } from "./helpers/open-sessions";
import * as registryModule from "../heavy/registry";
import { currentPidSpace } from "../heavy/registry";
import * as sessionModule from "../models/session";
import { startTimeOf } from "../models/session";
import { makeInstallFixture, mcpRoot, type InstallFixture } from "./helpers/install-fixture";
import { makeCertificate } from "./helpers/certificates";
import { AS_IN_A_TERMINAL } from "./helpers/terminal";

const started: HostStart[] = [];
const children: ChildProcessWithoutNullStreams[] = [];

async function start(port = 0): Promise<HostStart> {
  const result = await startHost(TEST_ROOT, port);
  started.push(result);
  return result;
}

async function writeRecord(record: Partial<HostRecord>): Promise<void> {
  await mkdir(join(TEST_ROOT, HOST_FOLDER), { recursive: true });
  const full: HostRecord = { address: "http://127.0.0.1:9", pid: process.pid, processStarted: startTimeOf(process.pid) ?? null, pidSpace: currentPidSpace(), root: TEST_ROOT, startedAt: "2026-12-14T08:00:00.000Z", ...record };
  await writeFile(hostRecordPath(TEST_ROOT), JSON.stringify(full));
}

const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });

const isListening = async (port: number): Promise<boolean> =>
  fetch(`http://127.0.0.1:${port}/`).then(
    () => true,
    () => false,
  );

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "host-instance-"));
  const project = join(TEST_ROOT, "domains", "it", "projects", "alpha");
  await mkdir(join(project, "state"), { recursive: true });
  await writeFile(join(project, "project.md"), "# alpha\n\nThe alpha project.\n", "utf-8");
  await writeFile(join(project, "state", "meta.yaml"), "version: 1\nlastUpdated: x\nactiveMilestones: []\n", "utf-8");
});
afterEach(async () => {
  for (const result of started.splice(0)) if (result.started) await result.handle.close();
  for (const child of children.splice(0)) if (child.exitCode === null) child.kill("SIGKILL");
  await rm(TEST_ROOT, { recursive: true, force: true });
});

describe("one host for an install", () => {
  it("writes a record of itself on its start, with its address, its process and when it started, and serves the pages of today", async () => {
    const first = await start();
    if (!first.started) throw new Error(first.sentence);
    const record = readHostRecord(TEST_ROOT);
    expect(record).toEqual({ address: `http://127.0.0.1:${first.handle.port}`, pid: process.pid, processStarted: startTimeOf(process.pid), pidSpace: currentPidSpace(), boot: readFileSync("/proc/sys/kernel/random/boot_id", "utf-8").trim(), root: TEST_ROOT, startedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) });
    const page = await fetch(`http://127.0.0.1:${first.handle.port}/`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("alpha.html");
  });

  it("does not start a second time, on the same port or another, and says where the first one is and since when", async () => {
    const first = await start();
    if (!first.started) throw new Error(first.sentence);
    const recordBefore = readFileSync(hostRecordPath(TEST_ROOT), "utf-8");
    for (const port of [first.handle.port, first.handle.port + 1]) {
      const second = await start(port);
      expect(second).toMatchObject({ started: false, running: { address: `http://127.0.0.1:${first.handle.port}`, pid: process.pid } });
      if (second.started) continue;
      expect(second.sentence).toBe(`A host of this install is running at http://127.0.0.1:${first.handle.port}, started ${second.running.startedAt} as process ${process.pid}: its pages can be read there, its buttons need the link its own terminal printed, and it is to be stopped before another is started.`);
    }
    expect(await isListening(first.handle.port + 1)).toBe(false);
    expect(readFileSync(hostRecordPath(TEST_ROOT), "utf-8")).toBe(recordBefore);
  });

  it.each([
    ["a networked host", { address: "https://duncan.test:7443" }, "a paired device is used there"],
    ["a networked host with its way closed", { address: "https://duncan.test:7443", closed: "The interface is gone." }, "a paired device is used there"],
    ["a host that had no terminal", { noLink: true as const }, "it printed no link"],
    ["a host that is starting", { address: null }, "is starting"],
  ])("speaks of no link it did not print: %s", (_case, changed, said) => {
    const sentence = alreadyRunningSentence({ address: "http://127.0.0.1:9", pid: 1, processStarted: "1", pidSpace: null, root: "/x", startedAt: "then", ...changed });
    expect(sentence).toContain(said);
    expect(sentence).not.toContain("the link its own terminal printed");
  });

  it("replaces a record whose process is gone", async () => {
    const gone = spawnSync(process.execPath, ["-e", "0"]).pid as number;
    await writeRecord({ pid: gone, processStarted: "1" });
    const result = await start();
    expect(result.started).toBe(true);
    expect(readHostRecord(TEST_ROOT)?.pid).toBe(process.pid);
  });

  it("replaces a record of a host that was killed and that its parent has not cleared away", async () => {
    // The shell starts a process that ends once the shell has become one that never asks how it ended, so it stays a zombie.
    const parent = spawn("sh", ["-c", 'while [ "$(cat /proc/$$/comm)" != sleep ]; do sleep 0.01; done & echo $!; exec sleep 30']);
    children.push(parent as ChildProcessWithoutNullStreams);
    const pid = await new Promise<number>((resolve) => parent.stdout.once("data", (said: Buffer) => resolve(Number(said.toString().trim()))));
    const state = (): string => readFileSync(`/proc/${pid}/stat`, "utf-8").split(") ")[1][0];
    while (state() !== "Z") await new Promise((resolve) => setTimeout(resolve, 20));
    await writeRecord({ pid, processStarted: startTimeOf(pid) ?? null });
    expect(await start()).toMatchObject({ started: true });
    expect(readHostRecord(TEST_ROOT)?.pid).toBe(process.pid);
  });

  it("replaces a record of a live process that is not the host that wrote it", async () => {
    const other = spawn("sleep", ["30"]);
    children.push(other as ChildProcessWithoutNullStreams);
    await writeRecord({ pid: other.pid as number, processStarted: "1" });
    expect(await start()).toMatchObject({ started: true });
    expect(readHostRecord(TEST_ROOT)?.pid).toBe(process.pid);
  });

  it("replaces a record that names another install, as a copied install holds", async () => {
    await writeRecord({ root: "/elsewhere/install" });
    expect(await start()).toMatchObject({ started: true });
    expect(readHostRecord(TEST_ROOT)?.root).toBe(TEST_ROOT);
  });

  it("holds to one host where the kernel names no space of process numbers and no start time, as off Linux", async () => {
    const spies = [jest.spyOn(registryModule, "currentPidSpace").mockReturnValue(null), jest.spyOn(sessionModule, "startTimeOf").mockReturnValue(undefined)];
    try {
      const first = await start();
      if (!first.started) throw new Error(first.sentence);
      expect(readHostRecord(TEST_ROOT)).toMatchObject({ pidSpace: null, processStarted: null });
      expect(await start(first.handle.port + 1)).toMatchObject({ started: false, running: { pid: process.pid } });
      const gone = spawnSync(process.execPath, ["-e", "0"]).pid as number;
      await writeRecord({ pid: gone, pidSpace: null, processStarted: null });
      expect(await start()).toMatchObject({ started: true });
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it("removes its record at an orderly end, and leaves another host's alone", async () => {
    const first = await start();
    expect(first.started).toBe(true);
    releaseHostRecord(TEST_ROOT);
    expect(existsSync(hostRecordPath(TEST_ROOT))).toBe(false);
    await writeRecord({ pid: 1, processStarted: "1" });
    releaseHostRecord(TEST_ROOT);
    expect(existsSync(hostRecordPath(TEST_ROOT))).toBe(true);
  });

  it("holds no secret: the record is only the address, the process, the install and the time", async () => {
    await start();
    expect(Object.keys(JSON.parse(readFileSync(hostRecordPath(TEST_ROOT), "utf-8"))).sort()).toEqual(["address", "boot", "pid", "pidSpace", "processStarted", "root", "startedAt"]);
  });
});

describe("after a restart of the system", () => {
  const stray = async (): Promise<number> => {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
    children.push(child as unknown as ChildProcessWithoutNullStreams);
    while (startTimeOf(child.pid as number) === undefined) await new Promise((resolve) => setTimeout(resolve, 10));
    return child.pid as number;
  };

  /** A record of a run whose group is a live process with the start the record names, as a restart can leave one. */
  function leftRun(group: number, host: { boot?: string }, startedAt = new Date().toISOString()): string {
    const { id } = createSession(TEST_ROOT, { project: null, firstWords: "Work." });
    updateSession(TEST_ROOT, id, (record) => ({ ...record, state: "running", runs: 1, running: { number: 1, startedAt, host: { pid: 4_194_300, processStarted: "1", pidSpace: currentPidSpace(), ...host }, group: { pid: group, processStarted: startTimeOf(group) ?? null } } }));
    return id;
  }

  it("takes no record of an earlier start for a running host, though a live process has its number and start", async () => {
    const other = await stray();
    await writeRecord({ pid: other, processStarted: startTimeOf(other) ?? null, boot: "an earlier start" });
    expect(await start()).toMatchObject({ started: true });
    expect(readHostRecord(TEST_ROOT)).toMatchObject({ pid: process.pid, boot: readFileSync("/proc/sys/kernel/random/boot_id", "utf-8").trim() });
  });

  it("judges a record that names no start of the system as before: a live process that wrote it is the host", async () => {
    const other = await stray();
    await writeRecord({ pid: other, processStarted: startTimeOf(other) ?? null });
    expect(await start()).toMatchObject({ started: false, running: { pid: other } });
  });

  it("takes over a stale record though starts before it stopped in the middle of doing so", async () => {
    const gone = spawnSync(process.execPath, ["-e", "0"]).pid as number;
    const dead = { address: null, pid: gone, processStarted: "1", pidSpace: currentPidSpace(), root: TEST_ROOT };
    await writeRecord({ pid: gone, processStarted: "1" });
    const first = rightToReplace(hostRecordPath(TEST_ROOT), readFileSync(hostRecordPath(TEST_ROOT), "utf-8"));
    const holder = JSON.stringify({ ...dead, startedAt: "one" });
    await writeFile(first, holder);
    await writeFile(rightToReplace(first, holder), JSON.stringify({ ...dead, startedAt: "two" }));
    expect(await start()).toMatchObject({ started: true });
    expect(readdirSync(join(TEST_ROOT, HOST_FOLDER)).filter((name) => name.startsWith("host.json"))).toEqual(["host.json"]);
  });

  it("knows its install under another path to the same folder", async () => {
    const link = `${TEST_ROOT}-link`;
    symlinkSync(TEST_ROOT, link);
    try {
      const first = await start();
      expect(first.started).toBe(true);
      const second = await startHost(link, 0);
      started.push(second);
      expect(second.started).toBe(false);
    } finally {
      rmSync(link);
    }
  });

  it("ends no group of an earlier start's run, though the number is alive with the same start", async () => {
    const group = await stray();
    const id = leftRun(group, { boot: "an earlier start" });
    expect(await recoverSessions(TEST_ROOT)).toEqual({ interrupted: [id], ended: [] });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(isGroupAlive(group)).toBe(true);
  });

  it("ends no group of a run that names no start and began before the system did", async () => {
    const group = await stray();
    const id = leftRun(group, {}, new Date(Date.now() - (uptime() + 3600) * 1000).toISOString());
    expect(await recoverSessions(TEST_ROOT)).toEqual({ interrupted: [id], ended: [] });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(isGroupAlive(group)).toBe(true);
  });

  it("still ends what a run of this start left", async () => {
    const group = await stray();
    const id = leftRun(group, { boot: readFileSync("/proc/sys/kernel/random/boot_id", "utf-8").trim() });
    expect(await recoverSessions(TEST_ROOT)).toEqual({ interrupted: [id], ended: [id] });
  });

  it("calls interrupted a run of an earlier start that names this process's number and start", async () => {
    const { id } = createSession(TEST_ROOT, { project: null, firstWords: "Work." });
    updateSession(TEST_ROOT, id, (record) => ({ ...record, state: "running", runs: 1, running: { number: 1, startedAt: new Date().toISOString(), host: { pid: process.pid, processStarted: startTimeOf(process.pid) ?? null, pidSpace: currentPidSpace(), boot: "an earlier start" } } }));
    expect((await recoverSessions(TEST_ROOT)).interrupted).toEqual([id]);
    expect(readSession(TEST_ROOT, id)?.state).toBe("interrupted");
  });

  it("writes the start of the system into the record of a run", async () => {
    const fake = makeFakeClaude(join(TEST_ROOT, "stand-in"));
    const hold = join(TEST_ROOT, "hold");
    await mkdir(hold);
    const result = await startHost(TEST_ROOT, 0, { runs: { program: [fake.program], environment: { FAKE_HOLD: hold }, install: { workspaces: [], checkSpending: () => undefined, ...OUTSIDE_SANDBOX } } });
    if (!result.started) throw new Error(result.sentence);
    const answer = result.runs.start({ project: null, words: "Work." });
    if (!("session" in answer)) throw new Error(answer.refused);
    expect(readSession(TEST_ROOT, answer.session.id)?.running?.host).toMatchObject({ boot: readFileSync("/proc/sys/kernel/random/boot_id", "utf-8").trim() });
    await endHost(TEST_ROOT, result);
  });
});

describe("the host and its sessions", () => {
  it("calls interrupted, at its start, a session whose run a host that was killed left going", async () => {
    const { id } = createSession(TEST_ROOT, { project: null, firstWords: "Work." });
    updateSession(TEST_ROOT, id, (record) => ({ ...record, state: "running", runs: 1, running: { number: 1, startedAt: "2026-12-14T08:00:00.000Z", host: { pid: 4_194_300, processStarted: "1", pidSpace: currentPidSpace() } } }));
    const result = await start();
    if (!result.started) throw new Error(result.sentence);
    expect(result.recovered).toEqual({ interrupted: [id], ended: [] });
    expect(readSession(TEST_ROOT, id)?.state).toBe("interrupted");
    expect(readEvents(TEST_ROOT, id).at(-1)).toMatchObject({ host: INTERRUPTED_AT_START });
  });

  it("ends its runs first at an orderly end, each whole group, records them interrupted and takes its record away", async () => {
    mkdirSync(TEST_ROOT, { recursive: true });
    const fake = makeFakeClaude(join(TEST_ROOT, "stand-in"));
    const hold = join(TEST_ROOT, "hold");
    await mkdir(hold);
    const result = await startHost(TEST_ROOT, 0, { runs: { program: [fake.program], environment: { FAKE_HOLD: hold }, install: { workspaces: [], checkSpending: () => undefined, ...OUTSIDE_SANDBOX } } });
    if (!result.started) throw new Error(result.sentence);
    const answer = result.runs.start({ project: null, words: "Work." });
    if (!("session" in answer)) throw new Error(answer.refused);
    const end = Date.now() + 10_000;
    while (fake.calls().length === 0 || !existsSync(join(hold, `${fake.calls()[0].pid}.held`))) {
      if (Date.now() > end) throw new Error("the run did not start");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await endHost(TEST_ROOT, result);
    expect(isGroupAlive(fake.calls()[0].pid)).toBe(false);
    expect(readSession(TEST_ROOT, answer.session.id)?.state).toBe("interrupted");
    expect(readEvents(TEST_ROOT, answer.session.id).at(-1)).toMatchObject({ host: INTERRUPTED_BY_HOST_END });
    expect(existsSync(hostRecordPath(TEST_ROOT))).toBe(false);
    expect(await isListening(result.handle.port)).toBe(false);
  });

  it("refuses to start on a wrong setting of how many sessions run at once, and leaves no record", async () => {
    await expect(startHost(TEST_ROOT, 0, { runs: { atOnce: { problem: "hostSessionsAtOnce in config.json is 0: it must be a whole number of at least 1." } } })).rejects.toThrow("hostSessionsAtOnce in config.json is 0");
    expect(existsSync(hostRecordPath(TEST_ROOT))).toBe(false);
  });
});

describe("the command serve", () => {
  let fixture: InstallFixture;
  const tsxLoader = pathToFileURL(join(mcpRoot, "node_modules", "tsx", "dist", "loader.mjs")).href;

  beforeEach(async () => {
    fixture = await makeInstallFixture("host-instance-serve-");
  });
  afterEach(async () => {
    for (const child of children.splice(0)) if (child.exitCode === null) child.kill("SIGKILL");
    await fixture.cleanup();
  });

  /** A serve of the install, with what it printed so far and how it ended. */
  function serve(port: number): { child: ChildProcessWithoutNullStreams; stderr: () => string; ended: Promise<number | null> } {
    const child = spawn(process.execPath, ["--import", tsxLoader, ...AS_IN_A_TERMINAL, join(mcpRoot, "src", "cli.ts"), "serve", JSON.stringify({ port })], { cwd: tmpdir(), env: { ...fixture.environment(), DUNCAN_ROOT: fixture.root } });
    children.push(child);
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    const ended = new Promise<number | null>((resolve) => child.on("close", (code) => resolve(code)));
    return { child, stderr: () => stderr, ended };
  }

  async function until(condition: () => boolean, what: string, host?: ReturnType<typeof serve>): Promise<void> {
    const deadline = Date.now() + 30_000;
    let ended: number | null | undefined;
    void host?.ended.then((code) => (ended = code));
    while (!condition()) {
      // A serve that ended will never say it: what it wrote is the cause.
      if (ended !== undefined || Date.now() > deadline) throw new Error(`waited for ${what}; serve ${ended === undefined ? "still runs" : `ended with ${String(ended)}`}; it wrote: ${host?.stderr() ?? ""}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  it("with the network setting prints the address and no link, and goes on for this machine alone once the way is shut", async () => {
    const files = makeCertificate(fixture.base);
    const port = await freePort();
    await writeFile(join(fixture.root, "config.json"), JSON.stringify({ hostNetwork: { name: "duncan.test", address: "127.0.0.1", port, ...files } }));
    const host = serve(0);
    await until(() => host.stderr().includes("devices-code"), "the serve", host);
    expect(host.stderr()).toContain(`https://duncan.test:${port}`);
    expect(host.stderr()).not.toContain("secret=");
    expect(readHostRecord(fixture.root)).toMatchObject({ address: `https://duncan.test:${port}` });

    expect(fixture.run("devices", { action: "shut" })).toMatchObject({ way: "shut" });
    await until(() => /secret=/.test(host.stderr()), "the link of the host for this machine", host);
    const link = /(http:\/\/127\.0\.0\.1:\d+)\/open\?secret=\S+/.exec(host.stderr());
    expect((await fetch(`${link?.[1]}/`)).status).toBe(200);
    expect(await isListening(port)).toBe(false);
    expect(readHostRecord(fixture.root)).toMatchObject({ address: link?.[1], pid: host.child.pid });

    const refused = fixture.runRaw("devices-code", {});
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("/devices");
    host.child.kill("SIGINT");
    expect(await host.ended).toBe(0);
  }, 90_000);

  it("does not start on a setting that is faulty, and says which fault", async () => {
    await writeFile(join(fixture.root, "config.json"), JSON.stringify({ hostNetwork: { name: "duncan.test", address: "127.0.0.1", port: 7443, certificateFile: join(fixture.base, "none.cert"), keyFile: join(fixture.base, "none.secret") } }));
    const host = serve(0);
    expect(await host.ended).toBe(78);
    expect(JSON.parse(host.stderr()).error).toContain("none.cert does not exist");
    expect(existsSync(hostRecordPath(fixture.root))).toBe(false);
  }, 60_000);

  it("answers a second serve with the first one's address and a failure code, and takes its record away on an interrupt", async () => {
    const first = serve(0);
    await until(() => /companion server on http:\/\/127\.0\.0\.1:\d+/.test(first.stderr()), "the first serve", first);
    const address = /(http:\/\/127\.0\.0\.1:\d+)/.exec(first.stderr())?.[1];
    expect(first.stderr().split("\n")[0]).toBe(`companion server on ${address} (localhost only), Ctrl-C to stop`);
    expect(readHostRecord(fixture.root)).toMatchObject({ address, pid: first.child.pid });

    const second = serve(Number(new URL(String(address)).port) + 1);
    expect(await second.ended).toBe(78);
    expect(JSON.parse(second.stderr()).error).toMatch(new RegExp(`^A host of this install is running at ${address}, started \\S+ as process ${String(first.child.pid)}: its pages can be read there, its buttons need the link its own terminal printed, and it is to be stopped before another is started\\.$`));

    first.child.kill("SIGINT");
    expect(await first.ended).toBe(0);
    expect(existsSync(hostRecordPath(fixture.root))).toBe(false);
  }, 60_000);
});
