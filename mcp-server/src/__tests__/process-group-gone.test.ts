import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isGroupAlive, killGroup } from "../utils/process-group";
import { runProcess } from "../utils/run-program";
import { itInSandbox } from "./helpers/sandbox-fixture";

/** A group of a leader and one member it starts; both report ready once their handlers stand. */
interface Group {
  leader: ChildProcess;
  member: number;
}

const MEMBER = (ignoreTerm: boolean): string => `
${ignoreTerm ? 'process.on("SIGTERM", () => undefined);' : ""}
setInterval(() => undefined, 1000);
process.stdout.write("ready\\n");
`;

const LEADER = (ignoreTerm: boolean): string => `
const { spawn } = require("node:child_process");
${ignoreTerm ? 'process.on("SIGTERM", () => undefined);' : ""}
const member = spawn(process.execPath, ["-e", ${JSON.stringify(MEMBER(ignoreTerm))}], { stdio: ["ignore", "pipe", "ignore"] });
member.stdout.once("data", () => process.stdout.write(member.pid + "\\n"));
setInterval(() => undefined, 1000);
`;

const started: Group[] = [];

async function startGroup(ignoreTerm: boolean): Promise<Group> {
  const leader = spawn(process.execPath, ["-e", LEADER(ignoreTerm)], { detached: true, stdio: ["ignore", "pipe", "ignore"] });
  const [chunk] = (await once(leader.stdout as NodeJS.ReadableStream, "data")) as [Buffer];
  const group = { leader, member: Number(String(chunk).trim()) };
  started.push(group);
  return group;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function awaitEnd(group: Group): Promise<void> {
  if (group.leader.exitCode === null && group.leader.signalCode === null) await once(group.leader, "exit");
  while (isAlive(group.member)) await new Promise((resolve) => setTimeout(resolve, 20));
}

afterEach(async () => {
  for (const group of started.splice(0)) {
    try {
      process.kill(-(group.leader.pid as number), "SIGKILL");
    } catch {
      // Already gone.
    }
    await awaitEnd(group);
  }
});

describe("killGroup", () => {
  it("answers with no grace only when a group whose two members ignore SIGTERM is gone", async () => {
    const group = await startGroup(true);
    const leaderPid = group.leader.pid as number;
    expect(isGroupAlive(leaderPid)).toBe(true);

    await killGroup(leaderPid, 0);
    expect(isGroupAlive(leaderPid)).toBe(false);
  });

  it("answers when a group that ends on SIGTERM within the grace is gone", async () => {
    const group = await startGroup(false);
    const leaderPid = group.leader.pid as number;

    await killGroup(leaderPid);
    expect(isGroupAlive(leaderPid)).toBe(false);
  });

  it("answers at once for a group already gone", async () => {
    const group = await startGroup(false);
    const leaderPid = group.leader.pid as number;
    process.kill(-leaderPid, "SIGKILL");
    await awaitEnd(group);

    const first = await Promise.race([
      killGroup(leaderPid).then(() => "answered"),
      new Promise<string>((resolve) => setImmediate(() => resolve("waited"))),
    ]);
    expect(first).toBe("answered");
    expect(isGroupAlive(leaderPid)).toBe(false);
  });
});

/** The processes that hold the mark on their command line and are running. */
const marked = (mark: string): number[] =>
  readdirSync("/proc")
    .filter((name) => /^\d+$/.test(name) && Number(name) !== process.pid)
    .filter((name) => {
      try {
        const stat = readFileSync(`/proc/${name}/stat`, "utf-8");
        return !/^ [ZX]/.test(stat.slice(stat.lastIndexOf(")") + 1)) && readFileSync(`/proc/${name}/cmdline`, "utf-8").includes(mark);
      } catch {
        return false;
      }
    })
    .map(Number);

describe("what a group started and that left it", () => {
  const onLinux = process.platform === "linux" ? it : it.skip;
  const mark = `left-the-group-${process.pid}`;
  afterEach(() => {
    if (process.platform === "linux") for (const pid of marked(mark)) process.kill(pid, "SIGKILL");
  });

  onLinux("ends with it", async () => {
    const leader = spawn("/bin/sh", ["-c", `setsid /bin/sh -c 'echo ready; sleep 30; : ${mark}' & wait`], { detached: true, stdio: ["ignore", "pipe", "ignore"] });
    await once(leader.stdout as NodeJS.ReadableStream, "data");
    expect(marked(mark).length).toBeGreaterThan(1);
    await killGroup(leader.pid as number);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(marked(mark)).toEqual([]);
  });

  itInSandbox("is a sandbox that was still being set up, ended at any moment of its start", async () => {
    const system = ["--ro-bind", "/usr", "/usr", "--symlink", "usr/bin", "/bin", "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64"];
    const ended = Array.from({ length: 40 }, async (_, round) => {
      await new Promise((resolve) => setTimeout(resolve, round * 60));
      const child = spawn("bwrap", ["--unshare-all", "--unshare-user", "--disable-userns", "--die-with-parent", "--new-session", "--proc", "/proc", "--dev", "/dev", ...system, "--", "/bin/sh", "-c", `sleep 30; : ${mark}`], { stdio: "ignore", detached: true });
      const until = performance.now() + (round % 20) * 0.5;
      while (performance.now() < until);
      await killGroup(child.pid as number);
    });
    await Promise.all(ended);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(marked(mark)).toEqual([]);
  }, 30_000);
});

describe("an ending", () => {
  const onLinux = process.platform === "linux" ? it : it.skip;
  const mark = `ending-${process.pid}`;
  const leaders: number[] = [];
  const folders: string[] = [];
  const sleep = (milliseconds: number): Promise<unknown> => new Promise((resolve) => setTimeout(resolve, milliseconds));
  const until = async (holds: () => boolean): Promise<void> => {
    const deadline = Date.now() + 8000;
    while (!holds() && Date.now() < deadline) await sleep(10);
  };
  const lead = (program: string, args: string[]): number => {
    const leader = spawn(program, args, { detached: true, stdio: "ignore", cwd: join(__dirname, "../..") });
    leaders.push(leader.pid as number);
    return leader.pid as number;
  };
  const folder = (): string => {
    folders.push(mkdtempSync(join(tmpdir(), "ending-")));
    return folders[folders.length - 1];
  };

  /** A program that, told to end, takes 300 ms to put itself away. */
  const puttingAway = (away: string, up: string): string =>
    `process.on("SIGTERM", () => setTimeout(() => { require("fs").writeFileSync(${JSON.stringify(away)}, ""); process.exit(); }, 300)); require("fs").writeFileSync(${JSON.stringify(up)}, ""); setTimeout(() => {}, 30000);`;

  afterEach(async () => {
    jest.restoreAllMocks();
    for (const leader of leaders.splice(0)) {
      try {
        process.kill(-leader, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
    if (process.platform === "linux") for (const pid of marked(mark)) process.kill(pid, "SIGKILL");
    await until(() => process.platform !== "linux" || marked(mark).length === 0);
    for (const path of folders.splice(0)) rmSync(path, { recursive: true, force: true });
  });

  onLinux("lets nothing of the ender run while the group is held still", async () => {
    const group = await startGroup(false);
    const leaderPid = group.leader.pid as number;
    const real = process.kill.bind(process);
    let ran = false;
    let ranWhileHeld: boolean | undefined;
    jest.spyOn(process, "kill").mockImplementation((pid, signal) => {
      const sent = real(pid, signal);
      if (pid === -leaderPid && signal === "SIGSTOP") queueMicrotask(() => (ran = true));
      if (pid === -leaderPid && signal === "SIGCONT") ranWhileHeld = ran;
      return sent;
    });
    await killGroup(leaderPid);
    expect(ranWhileHeld).toBe(false);
  });

  onLinux("asked by a member of the group does not hold it, the ender with it", async () => {
    const module = JSON.stringify(join(__dirname, "../utils/process-group.ts"));
    const script = `require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)", "${mark}"], { stdio: "ignore" }); require(${module}).killGroup(process.pid); // ${mark}`;
    const leader = lead(process.execPath, ["--require", "tsx/cjs", "-e", script]);
    await until(() => !isGroupAlive(leader));
    expect(marked(mark)).toEqual([]);
  }, 20_000);

  onLinux("gives what left the group and is told to end the rest of the grace", async () => {
    const away = join(folder(), "put-away");
    const up = `${away}.up`;
    const outside = puttingAway(away, up);
    const script = `const child = require("child_process").spawn(process.execPath, ["-e", ${JSON.stringify(outside)}, "${mark}"], { detached: true, stdio: "ignore" }); process.on("SIGTERM", () => { child.kill("SIGTERM"); process.exit(); }); setInterval(() => {}, 1000);`;
    const leader = lead(process.execPath, ["-e", script]);
    await until(() => existsSync(up));
    const begun = Date.now();
    await killGroup(leader, 10_000);
    expect(existsSync(away)).toBe(true);
    // Half of the grace: a loaded machine stretches the putting away, and an ending that waits the grace out takes all of it.
    expect(Date.now() - begun).toBeLessThan(5000);
  }, 30_000);

  onLinux("leaves nothing that was started, after the look, by what had left the group", async () => {
    const idle = `require("child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)", "late-${mark}"], { stdio: "ignore" })`;
    const starter = (deaf: boolean): string => `${deaf ? 'process.on("SIGTERM", () => {});' : ""} setInterval(() => ${idle}, 80);`;
    const outsiders = [false, true].map((deaf) => `spawn(process.execPath, ["-e", ${JSON.stringify(starter(deaf))}, "${mark}"], { detached: true, stdio: "ignore" });`);
    const script = `const { spawn } = require("child_process"); ${outsiders.join(" ")} process.on("SIGTERM", () => setTimeout(() => process.exit(), 300)); setInterval(() => {}, 1000);`;
    const leader = lead(process.execPath, ["-e", script]);
    await until(() => marked(`late-${mark}`).length > 1);
    await killGroup(leader, 800);
    await sleep(150);
    expect(marked(mark)).toEqual([]);
  }, 20_000);

  onLinux("is over before the run it ended answers", async () => {
    const stop = new AbortController();
    const script = `setsid /bin/sh -c 'sleep 30; : ${mark}' >/dev/null 2>&1 & echo ready; wait`;
    await runProcess(["/bin/sh", "-c", script], folder(), 20_000, {}, undefined, () => setTimeout(() => stop.abort("stopped"), 100), stop.signal);
    // Waited for without the event loop, so that nothing still to be done gets done meanwhile.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    expect(marked(mark)).toEqual([]);
  });

  onLinux("leaves what left the group its grace when a member outlives the leader", async () => {
    const path = folder();
    const [away, up, memberUp] = ["put-away", "up", "member-up"].map((name) => join(path, name));
    const member = `process.on("SIGTERM", () => setTimeout(() => process.exit(), 150)); require("fs").writeFileSync(${JSON.stringify(memberUp)}, ""); setInterval(() => {}, 1000);`;
    const script = `const { spawn } = require("child_process"); spawn(process.execPath, ["-e", ${JSON.stringify(member)}, "${mark}"], { stdio: "ignore" }); const child = spawn(process.execPath, ["-e", ${JSON.stringify(puttingAway(away, up))}, "${mark}"], { detached: true, stdio: "ignore" }); process.on("SIGTERM", () => { child.kill("SIGTERM"); process.exit(); }); setInterval(() => {}, 1000);`;
    const stop = new AbortController();
    const run = runProcess([process.execPath, "-e", script], path, 20_000, {}, undefined, undefined, stop.signal);
    await until(() => existsSync(up) && existsSync(memberUp));
    stop.abort("stopped");
    await run;
    expect(existsSync(away)).toBe(true);
  });

  onLinux("asked again with no grace is over at once", async () => {
    const group = await startGroup(true);
    const leaderPid = group.leader.pid as number;
    const begun = Date.now();
    await Promise.all([killGroup(leaderPid, 10_000), killGroup(leaderPid, 0)]);
    expect(isGroupAlive(leaderPid)).toBe(false);
    expect(Date.now() - begun).toBeLessThan(5000);
  });
});
