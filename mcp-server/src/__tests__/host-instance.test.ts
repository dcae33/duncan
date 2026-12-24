import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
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

import { HOST_FOLDER, endHost, hostRecordPath, readHostRecord, releaseHostRecord, startHost, type HostRecord, type HostStart } from "../host/instance";
import { INTERRUPTED_AT_START } from "../host/recovery";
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
    expect(record).toEqual({ address: `http://127.0.0.1:${first.handle.port}`, pid: process.pid, processStarted: startTimeOf(process.pid), pidSpace: currentPidSpace(), root: TEST_ROOT, startedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) });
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

  it("replaces a record whose process is gone", async () => {
    const gone = spawnSync(process.execPath, ["-e", "0"]).pid as number;
    await writeRecord({ pid: gone, processStarted: "1" });
    const result = await start();
    expect(result.started).toBe(true);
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
    expect(Object.keys(JSON.parse(readFileSync(hostRecordPath(TEST_ROOT), "utf-8"))).sort()).toEqual(["address", "pid", "pidSpace", "processStarted", "root", "startedAt"]);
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
    const child = spawn(process.execPath, ["--import", tsxLoader, join(mcpRoot, "src", "cli.ts"), "serve", JSON.stringify({ port })], { cwd: tmpdir(), env: { ...fixture.environment(), DUNCAN_ROOT: fixture.root } });
    children.push(child);
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    const ended = new Promise<number | null>((resolve) => child.on("close", (code) => resolve(code)));
    return { child, stderr: () => stderr, ended };
  }

  async function until(condition: () => boolean, what: string): Promise<void> {
    const deadline = Date.now() + 30_000;
    while (!condition()) {
      if (Date.now() > deadline) throw new Error(`waited for ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  it("with the network setting prints the address and no link, and goes on for this machine alone once the way is shut", async () => {
    const files = makeCertificate(fixture.base);
    const port = await freePort();
    await writeFile(join(fixture.root, "config.json"), JSON.stringify({ hostNetwork: { name: "duncan.test", address: "127.0.0.1", port, ...files } }));
    const host = serve(0);
    await until(() => host.stderr().includes("devices-code"), "the serve");
    expect(host.stderr()).toContain(`https://duncan.test:${port}`);
    expect(host.stderr()).not.toContain("secret=");
    expect(readHostRecord(fixture.root)).toMatchObject({ address: `https://duncan.test:${port}` });

    expect(fixture.run("devices", { action: "shut" })).toMatchObject({ way: "shut" });
    await until(() => /secret=/.test(host.stderr()), "the link of the host for this machine");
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
    expect(await host.ended).toBe(1);
    expect(JSON.parse(host.stderr()).error).toContain("none.cert does not exist");
    expect(existsSync(hostRecordPath(fixture.root))).toBe(false);
  }, 60_000);

  it("answers a second serve with the first one's address and a failure code, and takes its record away on an interrupt", async () => {
    const first = serve(0);
    await until(() => /companion server on http:\/\/127\.0\.0\.1:\d+/.test(first.stderr()), "the first serve");
    const address = /(http:\/\/127\.0\.0\.1:\d+)/.exec(first.stderr())?.[1];
    expect(first.stderr().split("\n")[0]).toBe(`companion server on ${address} (localhost only), Ctrl-C to stop`);
    expect(readHostRecord(fixture.root)).toMatchObject({ address, pid: first.child.pid });

    const second = serve(Number(new URL(String(address)).port) + 1);
    expect(await second.ended).toBe(1);
    expect(JSON.parse(second.stderr()).error).toMatch(new RegExp(`^A host of this install is running at ${address}, started \\S+ as process ${String(first.child.pid)}: its pages can be read there, its buttons need the link its own terminal printed, and it is to be stopped before another is started\\.$`));

    first.child.kill("SIGINT");
    expect(await first.ended).toBe(0);
    expect(existsSync(hostRecordPath(fixture.root))).toBe(false);
  }, 60_000);
});
