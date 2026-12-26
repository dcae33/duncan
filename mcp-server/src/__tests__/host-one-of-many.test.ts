import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { currentPidSpace } from "../heavy/registry";
import { startTimeOf } from "../models/session";
import { makeInstallFixture, mcpRoot, type InstallFixture } from "./helpers/install-fixture";

/** Real processes side by side, each asking for the host of one install at the same moment, over a record a stopped host left. */

const AT_ONCE = 6;
const ROUNDS = 48;
const tsxLoader = pathToFileURL(join(mcpRoot, "node_modules", "tsx", "dist", "loader.mjs")).href;

/** One of the starts: it waits for the moment it is given, asks for the host, says what came of it and ends the host again when told. */
const STARTER = `
import { createInterface } from "node:readline";
const { startHost, endHost } = await import(process.env.INSTANCE_MODULE);
const root = process.env.DUNCAN_ROOT;
let start;
const say = (answer) => process.stdout.write("RESULT " + JSON.stringify(answer) + "\\n");
for await (const line of createInterface({ input: process.stdin })) {
  const order = JSON.parse(line);
  if (order.at !== undefined) {
    while (Date.now() < order.at) {}
    try {
      start = await startHost(root, 0);
      say({ started: start.started, pid: process.pid });
    } catch (error) {
      say({ problem: error.message });
    }
  } else {
    if (start?.started) await endHost(root, start);
    start = undefined;
    say({ ended: true });
  }
}
`;

interface Starter {
  child: ChildProcessWithoutNullStreams;
  ask: (order: Record<string, unknown>) => Promise<{ started?: boolean; pid?: number; problem?: string }>;
}

let fixture: InstallFixture;
let starters: Starter[] = [];

function makeStarter(script: string): Starter {
  const child = spawn(process.execPath, ["--import", tsxLoader, script], { env: { ...fixture.environment(), DUNCAN_ROOT: fixture.root, INSTANCE_MODULE: pathToFileURL(join(mcpRoot, "src", "host", "instance.ts")).href } });
  let buffer = "";
  let errors = "";
  const waiting: ((answer: Record<string, never>) => void)[] = [];
  child.stderr.on("data", (chunk: Buffer) => (errors += chunk.toString()));
  child.stdout.on("data", (chunk: Buffer) => {
    buffer += chunk.toString();
    const lines = buffer.split("\n");
    buffer = lines.pop() as string;
    for (const line of lines) if (line.startsWith("RESULT ")) waiting.shift()?.(JSON.parse(line.slice(7)) as Record<string, never>);
  });
  child.on("close", () => waiting.splice(0).forEach((answer) => answer({ problem: errors } as never)));
  return {
    child,
    ask: (order) =>
      new Promise((resolve) => {
        waiting.push(resolve);
        child.stdin.write(`${JSON.stringify(order)}\n`);
      }),
  };
}

const boot = (): string => readFileSync("/proc/sys/kernel/random/boot_id", "utf-8").trim();

/** What a round finds in the record's place. */
async function leave(kind: number): Promise<void> {
  const folder = join(fixture.root, "assistant", "host");
  await mkdir(folder, { recursive: true });
  const record = { address: "http://127.0.0.1:9", pidSpace: currentPidSpace(), root: fixture.root, startedAt: new Date().toISOString() };
  const stale = [
    JSON.stringify({ ...record, pid: spawnSync(process.execPath, ["-e", "0"]).pid, processStarted: "1", boot: boot() }),
    // This test's own process: alive with exactly this number and start, in a record of an earlier start of the system.
    JSON.stringify({ ...record, pid: process.pid, processStarted: startTimeOf(process.pid), boot: "an earlier start" }),
    "",
    "{ half a rec",
  ];
  await writeFile(join(folder, "host.json"), stale[kind % stale.length]);
}

beforeAll(async () => {
  fixture = await makeInstallFixture("host-one-of-many-");
  const script = join(fixture.base, "starter.mjs");
  await writeFile(script, STARTER);
  starters = Array.from({ length: AT_ONCE }, () => makeStarter(script));
  // Every one is loaded before the first round, so that the rounds measure the taking and not the loading.
  const ready = await Promise.all(starters.map((starter) => starter.ask({})));
  expect(ready).toEqual(starters.map(() => ({ ended: true })));
}, 90_000);

afterAll(async () => {
  for (const starter of starters) starter.child.kill("SIGKILL");
  await fixture.cleanup();
});

it("many starts at the same moment over a stale record make one host, every time", async () => {
  const wrong: string[] = [];
  for (let round = 0; round < ROUNDS; round += 1) {
    await leave(round);
    const at = Date.now() + 15;
    const answers = await Promise.all(starters.map((starter) => starter.ask({ at })));
    const winners = answers.filter((answer) => answer.started === true);
    const problems = answers.filter((answer) => answer.problem !== undefined);
    const record = JSON.parse(readFileSync(join(fixture.root, "assistant", "host", "host.json"), "utf-8")) as { pid: number };
    if (winners.length !== 1 || problems.length > 0 || record.pid !== winners[0].pid) wrong.push(`round ${round}: ${winners.length} hosts, ${problems.map((answer) => answer.problem).join(" ")}`);
    await Promise.all(starters.map((starter) => starter.ask({ stop: true })));
  }
  expect(wrong).toEqual([]);
}, 120_000);
