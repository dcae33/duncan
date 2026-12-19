import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { isGroupAlive, killGroup } from "../benchmark/process-group";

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
