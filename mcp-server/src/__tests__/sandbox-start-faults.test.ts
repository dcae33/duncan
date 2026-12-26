import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { connect } from "node:net";
import { join } from "node:path";
import * as heavy from "../heavy/registry";
import { claudeAdapter } from "../models/claude-adapter";
import * as hold from "../models/hold";
import { startSession, type ModelInstall, type SessionRequest, type SessionResult } from "../models/session";
import * as bubblewrap from "../sandbox/bubblewrap";
import { makeSandboxFolders, type SandboxDescription } from "../sandbox/rules";
import * as vendorDoor from "../sandbox/vendor-door";
import * as plainWrite from "../utils/plain-write";
import { runProcess } from "../utils/run-program";
import { whoseFolder } from "../utils/session-folders";
import { assertBuildFresh } from "./helpers/built-command";
import { makeFakeClaude } from "./helpers/fake-claude";
import { itInSandbox, machineCheck, sandboxTestRoot } from "./helpers/sandbox-fixture";

/**
 * A fault of this machine at a start is a run that failed, with its sentence: the start answers, what it had
 * made is taken away, and the next start works once the cause is gone. Every folder the starter uses is one of
 * the test's own, the lock below an invented home among them.
 */

jest.mock("node:os", () => ({ ...jest.requireActual<object>("node:os") }));
jest.mock("node:child_process", () => ({ ...jest.requireActual<object>("node:child_process") }));
const childProcess = jest.requireMock<typeof import("node:child_process")>("node:child_process");
// A copy whose calls a case can stand in for, which the module's own names do not allow.
jest.mock("node:fs/promises", () => ({ ...jest.requireActual<object>("node:fs/promises") }));
const fsPromises = jest.requireMock<typeof import("node:fs/promises")>("node:fs/promises");
const os = jest.requireMock<typeof import("node:os")>("node:os");

let base: string;
let root: string;
let runs: string;
let home: string;
let told: string[];
let ended: jest.Mock;
let install: ModelInstall;
const closedAfter: string[] = [];
const made: string[] = [];

/** Where nothing is, so that something is placed in the install for the run. */
const PLACES = ["codebases/app/.claude", "workspaces/main/.git"];

beforeAll(() => {
  if (machineCheck.available) assertBuildFresh(join(__dirname, "..", "sandbox"), join(__dirname, "..", "..", "dist", "sandbox", "inside.js"));
});

beforeEach(() => {
  base = sandboxTestRoot("start-faults");
  root = join(base, "install");
  runs = join(base, "r");
  home = join(base, "account");
  for (const folder of [root, runs, home, join(root, "codebases", "app"), join(root, "workspaces", "main")]) mkdirSync(folder, { recursive: true });
  told = [];
  ended = jest.fn(async () => {});
  install = {
    rootDir: root,
    workspaces: [{ name: "main", dir: join(root, "workspaces", "main") }],
    checkSpending: () => ({ allowed: true, ended }),
    foldersForTests: { runs, home },
  };
});

afterEach(() => {
  jest.restoreAllMocks();
  for (const path of closedAfter.splice(0)) if (existsSync(path)) chmodSync(path, 0o700);
  openFolders(base);
  for (const folder of [base, ...made.splice(0)]) rmSync(folder, { recursive: true, force: true });
});

/** A case that fails can leave a folder closed, which would stay on the disk. */
function openFolders(folder: string): void {
  if (!existsSync(folder) || !lstatSync(folder).isDirectory()) return;
  chmodSync(folder, 0o700);
  for (const name of readdirSync(folder)) openFolders(join(folder, name));
}

function close(path: string): void {
  closedAfter.push(path);
  chmodSync(path, 0o500);
}

const request = (extra: Partial<SessionRequest> = {}): SessionRequest => ({
  argv: () => ["/bin/bash", "-c", "echo DONE"],
  cwd: root,
  timeoutMs: 20_000,
  install,
  isHostSession: true,
  environment: { HOME: join(base, "account") },
  tell: (sentence) => told.push(sentence),
  ...extra,
});

const lockFolder = (): string => join(home, ".local", "state", "duncan");
const placedLeft = (): string[] => PLACES.filter((place) => existsSync(join(root, place)));

function expectFailedStart(result: SessionResult, words: RegExp): void {
  expect(result).toMatchObject({ exitCode: null, stdout: "" });
  expect(result.endedEarly).toMatch(/^The session did not start \(/);
  expect(result.endedEarly).toMatch(words);
  expect(told).toEqual([result.endedEarly]);
  // Nothing ran, so what was set aside is given back.
  for (const [end] of ended.mock.calls) expect(end).toEqual({ notStarted: true });
}

async function expectNextWorks(): Promise<void> {
  told = [];
  const result = await startSession(request());
  expect(result).toMatchObject({ exitCode: 0, stdout: "DONE\n" });
  expect(told).toEqual([]);
  expect(readdirSync(runs)).toEqual([]);
  expect(placedLeft()).toEqual([]);
}

const full = (): never => {
  throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
};

describe("a start that a fault of this machine ends", () => {
  itInSandbox("no folder can be made for the run", async () => {
    close(runs);
    expectFailedStart(await startSession(request()), /EACCES.*mkdtemp/);
    chmodSync(runs, 0o700);
    await expectNextWorks();
  }, 60_000);

  itInSandbox("the disk is full where the run's folder is made", async () => {
    jest.spyOn(fsPromises, "mkdtemp").mockImplementationOnce(async () => full());
    expectFailedStart(await startSession(request()), /the disk is full/);
    await expectNextWorks();
  }, 60_000);

  itInSandbox("the run's record cannot be written", async () => {
    jest.spyOn(plainWrite, "replacePlain").mockImplementationOnce(full);
    expectFailedStart(await startSession(request()), /the disk is full/);
    expect(readdirSync(runs)).toEqual([]);
    await expectNextWorks();
  }, 60_000);

  itInSandbox("the record of what is placed cannot be written, and what was placed goes", async () => {
    const write = jest.requireActual<typeof fsPromises>("node:fs/promises").writeFile;
    jest.spyOn(fsPromises, "writeFile").mockImplementation(async (path, ...rest) => (String(path).endsWith("placed.json") ? full() : write(path, ...rest)));
    expectFailedStart(await startSession(request()), /the disk is full/);
    expect(placedLeft()).toEqual([]);
    expect(readdirSync(runs)).toEqual([]);
    jest.restoreAllMocks();
    await expectNextWorks();
  }, 60_000);

  itInSandbox("the lock cannot be taken", async () => {
    mkdirSync(lockFolder(), { recursive: true, mode: 0o700 });
    close(lockFolder());
    expectFailedStart(await startSession(request()), /lock .*could not be taken: EACCES/);
    expect(readdirSync(runs)).toEqual([]);
    expect(placedLeft()).toEqual([]);
    chmodSync(lockFolder(), 0o700);
    await expectNextWorks();
  }, 60_000);

  itInSandbox("the disk is full where the lock is taken", async () => {
    // Made and then not written whole, as a full disk leaves it.
    jest.spyOn(heavy, "tryLock").mockImplementation((lock) => {
      mkdirSync(lock);
      return full();
    });
    expectFailedStart(await startSession(request()), /the disk is full.*lock .*could not be taken/);
    expect(readdirSync(runs)).toEqual([]);
    expect(existsSync(join(lockFolder(), "placed.lock"))).toBe(false);
    jest.restoreAllMocks();
    await expectNextWorks();
  }, 60_000);

  itInSandbox("there is no home for the account", async () => {
    install.foldersForTests = { runs, home: join(base, "nowhere") };
    expectFailedStart(await startSession(request()), /lock .*could not be taken: ENOENT/);
    expect(existsSync(join(base, "nowhere"))).toBe(false);
    install.foldersForTests = { runs, home };
    await expectNextWorks();
  }, 60_000);

  itInSandbox("the home cannot be written", async () => {
    close(home);
    expectFailedStart(await startSession(request()), /lock .*could not be taken: EACCES/);
    chmodSync(home, 0o700);
    await expectNextWorks();
  }, 60_000);

  itInSandbox("the lock's place holds a file, which stays", async () => {
    mkdirSync(lockFolder(), { recursive: true, mode: 0o700 });
    writeFileSync(join(lockFolder(), "placed.lock"), "the person's\n");
    expectFailedStart(await startSession(request()), /placed\.lock is no folder of this account/);
    expect(readFileSync(join(lockFolder(), "placed.lock"), "utf-8")).toBe("the person's\n");
    rmSync(join(lockFolder(), "placed.lock"));
    await expectNextWorks();
  }, 60_000);

  itInSandbox("the lock's folder is a link, which is not gone through", async () => {
    const elsewhere = join(base, "elsewhere");
    mkdirSync(elsewhere);
    mkdirSync(join(home, ".local", "state"), { recursive: true });
    symlinkSync(elsewhere, lockFolder());
    expectFailedStart(await startSession(request()), /duncan is no folder of this account/);
    expect(readdirSync(elsewhere)).toEqual([]);
    rmSync(lockFolder());
    await expectNextWorks();
  }, 60_000);
});

describe("the lock", () => {
  itInSandbox("is made for the account alone", async () => {
    mkdirSync(lockFolder(), { recursive: true });
    chmodSync(lockFolder(), 0o755);
    await expectNextWorks();
    expect(statSync(lockFolder()).mode & 0o777).toBe(0o700);
  }, 60_000);

  itInSandbox("lies below the home the system names for the account, whatever a program is told", async () => {
    const taken = jest.spyOn(heavy, "tryLock").mockImplementation(() => {
      throw new Error("not taken here");
    });
    install.foldersForTests = { runs };
    // As a program told another home would have it.
    jest.spyOn(os, "homedir").mockReturnValue(join(base, "told"));
    const named = { ...os.userInfo(), homedir: home };
    jest.spyOn(os, "userInfo").mockReturnValue(named);
    await startSession(request());
    expect(taken.mock.calls[0][0]).toBe(join(lockFolder(), "placed.lock"));
  }, 60_000);

  itInSandbox("is shown to no session, though the session writes the home it lies in", async () => {
    const script = `ls -A ${lockFolder()}; echo mine > ${lockFolder()}/mine || echo REFUSED`;
    const result = await startSession(request({ argv: () => ["/bin/bash", "-c", script], writable: [home] }));
    expect(result.stdout).toBe("REFUSED\n");
    expect(readdirSync(lockFolder())).toEqual([]);
  }, 60_000);
});

describe("what fails after the work is said once and passed over", () => {
  itInSandbox("the lock cannot be left", async () => {
    const release = heavy.releaseLock;
    jest.spyOn(heavy, "releaseLock").mockImplementation((lock) => {
      release(lock);
      throw new Error("EACCES: the lock stays");
    });
    const result = await startSession(request());
    expect(result).toMatchObject({ exitCode: 0, stdout: "DONE\n" });
    expect(told).toEqual([expect.stringMatching(/^After this run: the lock could not be taken away \(EACCES: the lock stays\)/)]);
    jest.restoreAllMocks();
    await expectNextWorks();
  }, 60_000);

  itInSandbox("the run's folder cannot be cleared away: it keeps no record of a run, and the next start clears it", async () => {
    const script = "mkdir /tmp/closed && echo x > /tmp/closed/x && chmod 500 /tmp/closed && echo DONE";
    const result = await startSession(request({ argv: () => ["/bin/bash", "-c", script] }));
    expect(result).toMatchObject({ exitCode: 0, stdout: "DONE\n" });
    expect(told).toEqual([expect.stringMatching(/^After this run: its folder could not be cleared away/)]);
    const [left] = readdirSync(runs);
    expect(existsSync(join(runs, left, "run.json"))).toBe(false);
    chmodSync(join(runs, left, "tmp", "closed"), 0o700);
    await expectNextWorks();
  }, 60_000);

  itInSandbox("the run's folder stays whole, and its record of a run goes all the same", async () => {
    const remove = jest.requireActual<typeof fsPromises>("node:fs/promises").rm;
    const spy = jest.spyOn(fsPromises, "rm").mockImplementation(async (path, options) => (options?.recursive === true ? full() : remove(path, options)));
    expect(await startSession(request())).toMatchObject({ exitCode: 0, stdout: "DONE\n" });
    const [left] = readdirSync(runs);
    expect(existsSync(join(runs, left, "run.json"))).toBe(false);
    spy.mockRestore();
    jest.restoreAllMocks();
    await expectNextWorks();
  }, 60_000);

  itInSandbox("a folder of an earlier run that cannot be cleared away", async () => {
    const space = /\d+/.exec(readlinkSync("/proc/self/ns/pid"))?.[0];
    const closed = join(runs, `duncan-session-${space}-4194300-1-aaaaaa`, "closed");
    mkdirSync(closed, { recursive: true });
    writeFileSync(join(closed, "x"), "x");
    close(closed);
    expect(await startSession(request())).toMatchObject({ exitCode: 0, stdout: "DONE\n" });
    expect(told).toEqual([expect.stringMatching(/a folder of an earlier run could not be cleared away/)]);
    chmodSync(closed, 0o700);
    await expectNextWorks();
  }, 60_000);

  itInSandbox("what was spent cannot be recorded, and how the session ended cannot be either", async () => {
    install.checkSpending = () => ({ allowed: true, ended: async () => full() });
    install.observe = full;
    const result = await startSession(request());
    expect(result).toMatchObject({ exitCode: 0, stdout: "DONE\n" });
    expect(told).toEqual([expect.stringMatching(/^After this run: what it spent could not be recorded/), expect.stringMatching(/^How this session ended could not be recorded/)]);
  }, 60_000);

  itInSandbox("a door that does not close, and a note that cannot be kept", async () => {
    const work = join(base, "work");
    mkdirSync(work);
    const fake = makeFakeClaude(work);
    // The door is a socket in the run's folder, and a socket's path is short.
    const short = mkdtempSync("/var/tmp/d-");
    made.push(short);
    install.foldersForTests = { runs: short, home };
    const start = vendorDoor.startVendorDoor;
    jest.spyOn(vendorDoor, "startVendorDoor").mockImplementation(async (...given) => {
      const door = await start(...given);
      return { ...door, close: async () => (await door.close(), Promise.reject(new Error("the door stays"))) };
    });
    const asked: string[] = [];
    const result = await startSession(request({ argv: () => [fake.program, "-p", "hello"], cwd: work, isHostSession: false, tell: (sentence) => (asked.push(sentence), full()) }));
    expect(result).toMatchObject({ exitCode: 0 });
    expect(asked).toEqual([expect.stringMatching(/the door to the vendor did not close \(the door stays\)/)]);
  }, 60_000);

  it("the hold on a wrong sign-in cannot be written", async () => {
    const work = join(base, "work");
    mkdirSync(work);
    const fake = makeFakeClaude(work);
    jest.spyOn(claudeAdapter, "credentialSourceOf").mockReturnValue("another");
    jest.spyOn(claudeAdapter, "signInFinding").mockReturnValue("wrong");
    jest.spyOn(hold, "writeHold").mockImplementation(full);
    install.outsideSandboxForTests = true;
    const result = await startSession(request({ argv: () => [fake.program, "-p", "hello"], cwd: work, isHostSession: false }));
    expect(result).toMatchObject({ signInFound: "wrong" });
    expect(told).toEqual([expect.stringMatching(/the hold on a wrong sign-in could not be written/)]);
  }, 60_000);
});

describe("a run folder of another account", () => {
  /** A folder of another account cannot be made here: the look at the owner is told that this one is another's. */
  const asAnother = (folder: string): number => (folder.endsWith("-theirs") ? Number(process.getuid?.()) + 1 : lstatSync(folder).uid);

  const broken = (name: string): string => {
    const folder = join(runs, name);
    mkdirSync(folder);
    writeFileSync(join(folder, "run.json"), "{");
    writeFileSync(join(folder, "placed.json"), "[null]");
    return folder;
  };

  itInSandbox("with a broken record is not read, and stays", async () => {
    const theirs = broken("duncan-session-1-1-1-theirs");
    install.foldersForTests = { runs, home, ownerOf: asAnother };
    const read = jest.spyOn(fsPromises, "readFile");
    expect(await startSession(request())).toMatchObject({ exitCode: 0, stdout: "DONE\n" });
    expect(read.mock.calls.filter(([path]) => String(path).startsWith(theirs))).toEqual([]);
    expect(told).toEqual([]);
    expect(existsSync(theirs)).toBe(true);
  }, 60_000);

  itInSandbox("one of this account with a broken record counts for nothing", async () => {
    broken("duncan-session-1-1-1-mine");
    expect(await startSession(request())).toMatchObject({ exitCode: 0, stdout: "DONE\n" });
    expect(told).toEqual([]);
  }, 60_000);

  itInSandbox("one whose owner cannot be seen is not taken for no run", async () => {
    broken("duncan-session-1-1-1-unseen");
    install.foldersForTests = {
      runs,
      home,
      ownerOf: (folder) => {
        if (folder.endsWith("-unseen")) throw Object.assign(new Error("EIO"), { code: "EIO" });
        return lstatSync(folder).uid;
      },
    };
    expectFailedStart(await startSession(request()), /could not be seen whose/);
  }, 60_000);

  it("whose a folder is", () => {
    const folder = join(base, "r");
    expect(whoseFolder(folder)).toBe("own");
    expect(whoseFolder(folder, () => Number(process.getuid?.()) + 1)).toBe("another");
    expect(whoseFolder(join(folder, "none"))).toBe("gone");
    expect(
      whoseFolder(folder, () => {
        throw Object.assign(new Error("EIO"), { code: "EIO" });
      }),
    ).toBe("unknown");
  });
});

describe("a start that the sandbox cannot be built for by a changed folder keeps its own sentence", () => {
  itInSandbox("and gives back what was set aside", async () => {
    jest.spyOn(bubblewrap, "expectedMounts").mockImplementationOnce(() => {
      throw Object.assign(new Error("ENOENT: gone"), { code: "ENOENT", path: "/gone" });
    });
    const result = await startSession(request());
    expect(result.endedEarly).toContain("A folder changed while the sandbox was being built (/gone)");
    expect(ended.mock.calls).toEqual([[{ notStarted: true }]]);
  }, 60_000);
});

describe("a stop asked before the program starts", () => {
  it("starts none", async () => {
    const stop = new AbortController();
    stop.abort("enough");
    const marker = join(base, "ran");
    expect(await runProcess(["/bin/sh", "-c", `: > ${marker}`], base, 10_000, {}, undefined, undefined, stop.signal)).toMatchObject({ endedEarly: "enough", exitCode: null });
    expect(existsSync(marker)).toBe(false);
  });
});

describe("the file that names a program's group", () => {
  it.each(["cannot be written", "cannot be taken away"])("costs neither the program nor its starter anything where it %s", async (fault) => {
    const base = mkdtempSync(join(os.tmpdir(), "group-file-"));
    try {
      const file = join(base, "run.pid");
      const stand = (): void => void mkdirSync(join(file, "in-the-way"), { recursive: true });
      if (fault === "cannot be written") stand();
      const answer = runProcess(["/bin/sh", "-c", "sleep 0.4; echo done"], base, 10_000, {}, file);
      if (fault === "cannot be taken away") {
        await new Promise((resolve) => setTimeout(resolve, 150));
        rmSync(file, { force: true });
        stand();
      }
      expect(await answer).toMatchObject({ exitCode: 0, stdout: "done\n" });
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

describe("what comes from a session or for it while it runs ends no starter", () => {
  it("a session that breaks its connection off as the door refuses it", async () => {
    const door = await vendorDoor.startVendorDoor({ port: 1, hosts: ["api.anthropic.com"], parent: base });
    try {
      for (let count = 0; count < 60; count += 1) {
        await new Promise<void>((resolve) => {
          const socket = connect(door.door.socket, () => socket.write("CONNECT elsewhere.test:443 HTTP/1.1\r\nhost: elsewhere.test\r\n\r\n", () => socket.destroy()));
          socket.on("error", () => {});
          socket.on("close", () => resolve());
        });
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(door.refused()).toEqual(["elsewhere.test:443"]);
    } finally {
      await door.close();
    }
  });

  it("a program that cannot be started for want of file handles is one that did not start", async () => {
    jest.spyOn(childProcess, "spawn").mockImplementationOnce((() => {
      const child = new EventEmitter();
      setImmediate(() => child.emit("error", Object.assign(new Error("spawn /bin/sh EMFILE"), { code: "EMFILE" })));
      return child;
    }) as never);
    expect(await runProcess(["/bin/sh", "-c", "true"], base, 5_000, {})).toMatchObject({ exitCode: null, stdout: "", spawnError: "spawn /bin/sh EMFILE" });
  });

  itInSandbox("a reader of its lines that fails is said once, and the work goes on to its end", async () => {
    const result = await startSession(request({ argv: () => ["/bin/bash", "-c", "echo one; echo two; printf three"], follow: () => full() }));
    expect(result).toMatchObject({ exitCode: 0, stdout: "one\ntwo\nthree" });
    expect(told).toEqual([expect.stringMatching(/line of this run could not be passed on.*ENOSPC/)]);
  }, 60_000);

  itInSandbox("a stop that comes before the program is started gives back what was set aside for it", async () => {
    const stop = new AbortController();
    const result = await startSession(request({ argv: () => (stop.abort("stopped first"), ["/bin/bash", "-c", "echo DONE"]), stop: stop.signal }));
    expect(result).toMatchObject({ stdout: "", exitCode: null, endedEarly: "stopped first" });
    expect(ended.mock.calls).toEqual([[{ notStarted: true }]]);
  }, 60_000);

  itInSandbox("a note that cannot be kept after the work leaves the work as it ended", async () => {
    const result = await startSession(request({ argv: () => ["/bin/bash", "-c", "git init -q codebases/made; echo DONE"], tell: () => full() }));
    expect(result).toMatchObject({ exitCode: 0, stdout: "DONE\n" });
    expect(result.endedEarly).toBeUndefined();
  }, 60_000);
});

describe("a hold that cannot be written", () => {
  it("holds in this process all the same, and is written once it can be, for whoever lifts it", () => {
    const inTheWay = `${hold.holdPath(root)}.tmp`;
    mkdirSync(inTheWay, { recursive: true });
    expect(() => hold.writeHold(root, { at: "2026-03-01T10:00:00.000Z", expected: "a key", found: "none", run: "one" })).toThrow();
    expect(hold.holdReason(root)).toContain("where a key was expected");
    rmSync(inTheWay, { recursive: true });
    expect(hold.holdReason(root)).toContain("where a key was expected");
    expect(existsSync(hold.holdPath(root))).toBe(true);
    expect(hold.liftHold(root)).toBe(true);
    expect(hold.holdReason(root)).toBeUndefined();
  });
});

describe("a file placed for a run", () => {
  it("does not stay half written where the disk fills", async () => {
    const place = join(root, "codebases", "app", "commondir");
    const real = fsPromises.open;
    jest.spyOn(fsPromises, "open").mockImplementation((async (path: string, flags: string) => {
      const handle = await real(path, flags);
      if (path === place) handle.writeFile = async () => full();
      return handle;
    }) as never);
    const entry = { path: place, access: "read-only", from: join(runs, "kept"), made: true, placed: true, file: true, content: ".\n" };
    await expect(makeSandboxFolders({ paths: [entry] } as unknown as SandboxDescription)).rejects.toThrow("ENOSPC");
    expect(existsSync(place)).toBe(false);
  });
});
