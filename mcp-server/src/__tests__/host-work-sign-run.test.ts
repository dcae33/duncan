import { mkdirSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

let TEST_ROOT: string;
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, domain: "it", projectsDir: join(TEST_ROOT, "domains", "it", "projects"), codebasesDir: join(TEST_ROOT, "codebases") };
  },
}));

import { startServer, type ServeHandle } from "../dashboard/server";
import { createHostRuns, type HostRuns } from "../host/runs";
import { readEvents } from "../host/sessions";
import { makeFakeClaude } from "./helpers/fake-claude";
import { OUTSIDE_SANDBOX } from "./helpers/open-sessions";

/**
 * A run of the host with the stand-in program, read through the part the page asks for at set moments
 * from its start to after its end. The host and the server share a clock the test sets, so a silence is
 * the clock's and no test waits on wall time; the stand-in waits between its lines for the test's word.
 */

let base: string;
let hold: string;
let clock: Date;
let runs: HostRuns;
let handle: ServeHandle;
const START = Date.parse("2026-12-16T02:22:38.900Z");
const at = (seconds: number): Date => new Date(START + seconds * 1000);

beforeEach(async () => {
  base = realpathSync(await mkdtemp(join(tmpdir(), "host-work-sign-run-")));
  TEST_ROOT = join(base, "install");
  hold = join(base, "hold");
  mkdirSync(join(TEST_ROOT, "domains", "it", "projects"), { recursive: true });
  mkdirSync(hold);
  clock = at(0);
  const fake = makeFakeClaude(base);
  runs = createHostRuns({
    install: { rootDir: TEST_ROOT, workspaces: [], checkSpending: () => undefined, ...OUTSIDE_SANDBOX },
    program: [fake.program],
    environment: { FAKE_HOLD: hold, FAKE_PAUSE: "1", FAKE_RETRY: "1", FAKE_THINKING: "1", FAKE_MODEL: "claude-made-for-the-test" },
    now: () => clock,
  });
  handle = await startServer(0, { vendorFolder: join(base, "vendor"), runs, now: () => clock });
});

afterEach(async () => {
  for (const name of readdirSync(hold)) {
    if (name.endsWith(".held")) writeFileSync(join(hold, name.replace(".held", ".release")), "");
    if (name.includes(".paused-")) writeFileSync(join(hold, name.replace(".paused-", ".go-")), "");
  }
  await runs.idle();
  await handle.close();
  await rm(base, { recursive: true, force: true });
});

async function until<T>(found: () => T | undefined, what: string): Promise<T> {
  const end = Date.now() + 10_000;
  for (;;) {
    const value = found();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error(what);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Wait for the stand-in to stop after its line number n, or before its result for "held". */
const stopped = (after: number | "held"): Promise<string> =>
  until(() => readdirSync(hold).find((file) => (after === "held" ? file.endsWith(".held") : file.endsWith(`.paused-${after}`))), `the stand-in did not stop after ${String(after)}`);

/** Wait until the host has written the run's lines up to the number given, so each has the time of the clock as it was. */
const written = (id: string, count: number): Promise<true> => until(() => (readEvents(TEST_ROOT, id).length >= count ? true : undefined), `the host did not write ${count} lines`);

async function goOn(after: number | "held"): Promise<void> {
  const name = await stopped(after);
  writeFileSync(join(hold, after === "held" ? name.replace(".held", ".release") : name.replace(".paused-", ".go-")), "");
}

const signOf = async (id: string): Promise<string> => {
  const answer = await fetch(`http://127.0.0.1:${handle.port}/sessions/${id}/items?after=0`);
  return (JSON.parse(await answer.text()) as { "work-sign": string })["work-sign"];
};
const wordsOf = (sign: string): string => sign.replace(/<[^>]*>/g, "").trim();

it("reads what the run does and the growing time since its last sign of life, from the start to after the end", async () => {
  const started = runs.start({ project: null, words: "Find the port." });
  if (!("session" in started)) throw new Error(started.refused);
  const { id } = started.session;

  // The lines are hook, ready, retry, two thinking_tokens lines and the first output, each followed by a stop.
  await written(id, 1);
  clock = at(1.5);
  expect(wordsOf(await signOf(id))).toBe("Starting the agent last sign of life 1 s ago");
  clock = at(2.3);
  await goOn(1);
  await written(id, 2);
  clock = at(45.3);
  expect(wordsOf(await signOf(id))).toBe("Thinking last sign of life 43 s ago");
  await goOn(2);
  await written(id, 3);
  clock = at(65.3);
  const retrying = await signOf(id);
  expect(wordsOf(retrying)).toBe("A call to the service failed. Trying again, attempt 1 of 10 last sign of life 20 s ago");
  expect(retrying).toContain(`data-since="${at(45.3).toISOString()}"`);
  expect(retrying).toContain("data-moving");
  clock = at(66);
  await goOn(3);
  await written(id, 4);
  clock = at(67);
  expect(wordsOf(await signOf(id))).toBe("Thinking last sign of life 1 s ago");
  await goOn(4);
  await goOn(5);
  await written(id, 6);
  await goOn(6);
  await stopped("held");
  clock = at(131);
  expect(wordsOf(await signOf(id))).toBe("Thinking last sign of life 1 min 4 s ago");
  await goOn("held");
  await runs.idle();
  expect(await signOf(id)).toBe('<div id="work-sign"></div>');
});
