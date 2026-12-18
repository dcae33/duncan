import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";

let TEST_ROOT = "/nonexistent";
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, domain: "it", projectsDir: join(TEST_ROOT, "domains", "it", "projects"), codebasesDir: join(TEST_ROOT, "codebases") };
  },
}));

import { claimTaskCore, completeCore, updateStatusCore } from "../commands/core";
import { currentPidSpace, lockDeadline, releaseLock, tryLock } from "../heavy/registry";
import type { CloseChecked, CloseChecks, TaskChecksRequest } from "../tasks/close-checks";

/** Commands that change a plan's state at the same moment each keep their change: the state is written under a lock, read again there, and never locked while tests run. */

const TASK = (id: string) => `- task: ${id}\n  name: a\n  files: [docs/a.md]\n  owner: lead\n  parallel: false\n  blockedBy: []\n  implements: [FR-001]\n  action: do\n  verify: npm test\n  done: ok\n`;
const PLAN = `# prices\n\n## Done When\n- the prices are right (meets: SC-001)\n\n## Phase 1: One\n\n${TASK("P1.1")}\n${TASK("P1.2")}\n${TASK("P1.3")}`;

const projectDir = (): string => join(TEST_ROOT, "domains", "it", "projects", "shop");
const statePath = (): string => join(projectDir(), "state", "milestones", "prices.yaml");
const lockPath = (): string => `${statePath()}.lock`;
const state = async (): Promise<any> => parse(await readFile(statePath(), "utf-8"));
const wait = (ms: number): Promise<void> => new Promise((wake) => setTimeout(wake, ms));

/** Checks that hold every close until all the given number have started, as two tests running side by side would. */
function checksTogether(count: number, seen: { lockHeld: boolean[] } = { lockHeld: [] }): CloseChecks {
  let started = 0;
  return {
    task: async (request: TaskChecksRequest): Promise<CloseChecked> => {
      started += 1;
      while (started < count) await wait(5);
      seen.lockHeld.push(existsSync(lockPath()));
      await wait(30);
      return { closes: true, message: "", checks: { ran: [], passed: [], failed: [], outside: [] }, proof: { kind: "new", parts: [{ part: "new", shown: "fails-without", evidence: `proof of ${request.taskId}` }], ranOn: "" } };
    },
    milestone: async () => ({ closes: true, message: "", checks: { ran: [], passed: [], failed: [], outside: [] } }),
  };
}

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "state-together-"));
  await mkdir(join(projectDir(), "state", "milestones"), { recursive: true });
  await mkdir(join(projectDir(), "plans"), { recursive: true });
  await writeFile(join(projectDir(), "project.md"), "# shop\n");
  await writeFile(join(projectDir(), "plans", "20261201-prices.md"), PLAN);
  await writeFile(statePath(), "milestone: prices\nplan: 20261201-prices.md\ntasks:\n  P1.1:\n    status: in_progress\n  P1.2:\n    status: in_progress\n");
});
afterEach(() => rm(TEST_ROOT, { recursive: true, force: true }));

const close = (taskId: string, checks: CloseChecks) => updateStatusCore({ project: "shop", milestone: "prices", taskId, status: "done" }, { checks });

describe("two commands at once", () => {
  it("two closes whose checks run side by side both stay done, each with its own proof", async () => {
    const seen = { lockHeld: [] as boolean[] };
    const checks = checksTogether(2, seen);
    await Promise.all([close("P1.1", checks), close("P1.2", checks)]);
    const tasks = (await state()).tasks;
    expect(tasks["P1.1"]).toMatchObject({ status: "done", proof: { parts: [{ evidence: "proof of P1.1" }] } });
    expect(tasks["P1.2"]).toMatchObject({ status: "done", proof: { parts: [{ evidence: "proof of P1.2" }] } });
    expect(seen.lockHeld).toEqual([false, false]);
    expect(existsSync(lockPath())).toBe(false);
  });

  it("a claim made while a close's checks run is kept by the close", async () => {
    const checks = checksTogether(1);
    const closing = close("P1.1", checks);
    await wait(5);
    await claimTaskCore({ project: "shop", milestone: "prices", taskId: "P1.3" });
    await closing;
    const tasks = (await state()).tasks;
    expect(tasks["P1.1"].status).toBe("done");
    expect(tasks["P1.3"].status).toBe("in_progress");
    expect(tasks["P1.2"].status).toBe("in_progress");
  });
});

describe("the lock", () => {
  it("makes a command wait while another holds it, and then lets it write", async () => {
    expect(tryLock(lockPath(), lockDeadline())).toBe(true);
    let finished = false;
    const closing = close("P1.1", checksTogether(1)).then(() => {
      finished = true;
    });
    await wait(150);
    expect(finished).toBe(false);
    expect((await state()).tasks["P1.1"].status).toBe("in_progress");
    releaseLock(lockPath());
    await closing;
    expect((await state()).tasks["P1.1"].status).toBe("done");
  });

  it("left behind by a command that stopped, is seen as that and taken over at once", async () => {
    const stopped = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf-8" });
    await mkdir(lockPath());
    await writeFile(join(lockPath(), "owner"), `${stopped.stdout} ${currentPidSpace() ?? ""}\n`);
    const started = Date.now();
    await claimTaskCore({ project: "shop", milestone: "prices", taskId: "P1.3" });
    expect(Date.now() - started).toBeLessThan(1000);
    expect((await state()).tasks["P1.3"].status).toBe("in_progress");
    expect(existsSync(lockPath())).toBe(false);
  });

  it("is let go when the change is refused: a task claimed while the plan's checks ran stops the close, and nothing is written", async () => {
    const withLook = PLAN.replace("(meets: SC-001)\n", "(meets: SC-001)\n  - open: docs/a.md\n  - see: one line per price\n");
    await writeFile(join(projectDir(), "plans", "20261201-prices.md"), withLook.replace(`\n${TASK("P1.3")}`, ""));
    await writeFile(statePath(), "milestone: prices\nplan: 20261201-prices.md\ntasks:\n  P1.1:\n    status: done\n  P1.2:\n    status: done\n");
    const checks: CloseChecks = {
      ...checksTogether(1),
      milestone: async () => {
        await writeFile(join(projectDir(), "plans", "20261201-prices.md"), withLook);
        await claimTaskCore({ project: "shop", milestone: "prices", taskId: "P1.3" });
        return { closes: true, message: "", checks: { ran: [], passed: [], failed: [], outside: [] } };
      },
    };
    await expect(completeCore({ project: "shop", milestone: "prices" }, { checks })).rejects.toThrow("changed while the checks ran");
    expect((await state()).built).toBeUndefined();
    expect((await state()).tasks["P1.3"].status).toBe("in_progress");
    expect(existsSync(lockPath())).toBe(false);
  });

  it("a task written into the plan while its checks ran, and never claimed, stops the close by its name", async () => {
    const withLook = PLAN.replace("(meets: SC-001)\n", "(meets: SC-001)\n  - open: docs/a.md\n  - see: one line per price\n");
    await writeFile(join(projectDir(), "plans", "20261201-prices.md"), withLook.replace(`\n${TASK("P1.3")}`, ""));
    await writeFile(statePath(), "milestone: prices\nplan: 20261201-prices.md\ntasks:\n  P1.1:\n    status: done\n  P1.2:\n    status: done\n");
    const checks: CloseChecks = {
      ...checksTogether(1),
      milestone: async () => {
        await writeFile(join(projectDir(), "plans", "20261201-prices.md"), withLook);
        return { closes: true, message: "", checks: { ran: [], passed: [], failed: [], outside: [] } };
      },
    };
    await expect(completeCore({ project: "shop", milestone: "prices" }, { checks })).rejects.toThrow("changed while the checks ran and are not done; the plan holds P1.3, never claimed");
    expect((await state()).built).toBeUndefined();
    expect((await state()).tasks["P1.3"]).toBeUndefined();
    expect(existsSync(lockPath())).toBe(false);
  });
});
