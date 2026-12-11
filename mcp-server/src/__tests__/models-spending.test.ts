import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, appendFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { writeSpendingLimit } from "../models/limit";
import { MIN_CAP_USD, createSpendingChecker, readStanding, spendingDir, spendingFile, type SpendingAnswer, type SpendingChecker } from "../models/spending";

const AMOUNTS = { month: 80, day: 8, session: 3, warnShare: 0.75 };
const mcpRoot = join(__dirname, "..", "..");

let root: string;
let clock: Date;
let check: SpendingChecker;

const at = (day: number, hours = 10, minutes = 0, month = 11): Date => new Date(2026, month - 1, day, hours, minutes, 0);
const asked = (override: Partial<Parameters<SpendingChecker>[0]> = {}): Promise<SpendingAnswer> =>
  check({ signIn: "key", purpose: "a test", ...override });
const allowed = async (override: Partial<Parameters<SpendingChecker>[0]> = {}): Promise<Extract<SpendingAnswer, { allowed: true }>> => {
  const answer = await asked(override);
  if (!answer.allowed) throw new Error(`refused: ${answer.reason}`);
  return answer;
};
const refused = async (override: Partial<Parameters<SpendingChecker>[0]> = {}): Promise<string> => {
  const answer = await asked(override);
  if (answer.allowed) throw new Error("expected a refusal");
  return answer.reason;
};
/** A session that starts and ends with the given cost, in one step. */
const spend = async (costUsd: number, override: Partial<Parameters<SpendingChecker>[0]> = {}): Promise<number | undefined> => {
  const answer = await allowed(override);
  await answer.ended({ costUsd });
  return answer.capUsd;
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "models-spending-"));
  clock = at(11);
  check = createSpendingChecker(root, { now: () => clock });
  writeSpendingLimit(root, AMOUNTS);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("the cap answered", () => {
  it("is the job's own cap when that is the least", async () => {
    expect((await allowed({ capUsd: 1 })).capUsd).toBe(1);
  });

  it("is the session's amount when the job has no cap or a bigger one", async () => {
    expect((await allowed()).capUsd).toBe(3);
    expect((await allowed({ capUsd: 10 })).capUsd).toBe(3);
  });

  it("is what is left of the day when that is the least", async () => {
    await spend(2.5);
    await spend(2.5);
    await spend(1.5);
    expect((await allowed({ capUsd: 3 })).capUsd).toBe(1.5);
  });

  it("is what is left of the month when that is the least", async () => {
    writeSpendingLimit(root, { month: 25, day: 10, session: 3, warnShare: 0.75 });
    for (const day of [1, 2]) {
      clock = at(day);
      for (const cost of [3, 3, 3, 1]) await spend(cost);
    }
    clock = at(3);
    expect(await spend(3)).toBe(3);
    expect(await spend(2)).toBe(2);
    expect(await refused()).toContain("the month's amount of 25.00 dollars is reached");
  });

  it("is refused when the day's amount is reached, with the amount, what was spent and when it opens", async () => {
    await spend(3);
    await spend(3);
    await spend(2);
    const reason = await refused();
    expect(reason).toContain("the day's amount of 8.00 dollars is reached");
    expect(reason).toContain("8.00 dollars counted");
    expect(reason).toContain("2026-11-12 at 00:00");
    expect(reason).toContain("models-limit");
  });

  it("is refused when the month's amount is reached, naming when it opens", async () => {
    writeSpendingLimit(root, { month: 6, day: 6, session: 3, warnShare: 0.75 });
    await spend(3);
    await spend(3);
    const reason = await refused();
    expect(reason).toContain("the month's amount of 6.00 dollars is reached");
    expect(reason).toContain("2026-12-01");
  });

  it("is refused when it would be under five cents", async () => {
    await spend(3);
    await spend(3);
    await spend(1.97);
    expect(MIN_CAP_USD).toBe(0.05);
    expect(await refused()).toContain("day");
    expect(await refused({ capUsd: 0.02 })).toContain("under the 0.05 dollars");
  });
});

describe("what a session sets aside", () => {
  it("takes the cap of a session that is still running off what the next may have", async () => {
    const first = await allowed();
    expect(first.capUsd).toBe(3);
    await allowed();
    const third = await allowed();
    expect(third.capUsd).toBe(2);
    expect(await refused()).toContain("set aside by sessions running now");
  });

  it("counts a session with no end as its whole cap, and a killed one the same", async () => {
    await allowed();
    const killed = await allowed({ capUsd: 2 });
    await killed.ended({});
    const standing = readStanding(root, AMOUNTS, clock);
    expect(standing.day.heldUsd).toBe(3);
    expect(standing.day.spentUsd).toBe(2);
    expect(standing.running).toBe(1);
    expect(standing.day.leftUsd).toBe(3);
  });

  it("counts a cost that is not a number or is negative as the whole cap", async () => {
    await (await allowed()).ended({ costUsd: Number.NaN });
    await (await allowed()).ended({ costUsd: -1 });
    expect(readStanding(root, AMOUNTS, clock).day.spentUsd).toBe(6);
  });

  it("counts the cost the CLI reported, also when it is above the cap", async () => {
    await (await allowed({ capUsd: 1 })).ended({ costUsd: 1.6 });
    await (await allowed({ capUsd: 1 })).ended({ costUsd: 0.4 });
    expect(readStanding(root, AMOUNTS, clock).day.spentUsd).toBe(2);
  });

  it("gives the cap back when the process was never started", async () => {
    await (await allowed()).ended({ notStarted: true });
    expect(readStanding(root, AMOUNTS, clock).day.spentUsd).toBe(0);
    expect(readStanding(root, AMOUNTS, clock).running).toBe(0);
  });

  it("counts a continued conversation for what it added", async () => {
    await (await allowed()).ended({ costUsd: 1, conversation: "talk-1" });
    await (await allowed()).ended({ costUsd: 1.75, conversation: "talk-1" });
    expect(readStanding(root, AMOUNTS, clock).day.spentUsd).toBe(1.75);
    // A total under what was counted adds nothing, and another conversation is counted whole.
    await (await allowed()).ended({ costUsd: 1.5, conversation: "talk-1" });
    await (await allowed()).ended({ costUsd: 0.5, conversation: "talk-2" });
    expect(readStanding(root, AMOUNTS, clock).day.spentUsd).toBe(2.25);
  });

  it("records what the session is for, when it started and the cap", async () => {
    await allowed({ purpose: "the night's compaction" });
    const lines = readFileSync(spendingFile(root, clock), "utf-8").trim().split("\n").map((line) => JSON.parse(line));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ kind: "start", purpose: "the night's compaction", capUsd: 3, at: clock.toISOString() });
  });
});

describe("two sessions started together", () => {
  const room = { month: 80, day: 3, session: 3, warnShare: 0.75 };

  it("cannot both have the last of the room, in one process", async () => {
    writeSpendingLimit(root, room);
    const answers = await Promise.all([asked(), asked()]);
    expect(answers.filter((answer) => answer.allowed)).toHaveLength(1);
  });

  it("cannot both have it, in two processes", async () => {
    writeSpendingLimit(root, room);
    const source = pathToFileURL(join(mcpRoot, "src", "models", "spending.ts")).href;
    const script = `import { createSpendingChecker } from ${JSON.stringify(source)};
      const check = createSpendingChecker(process.argv[1], { now: () => new Date(2026, 10, 11, 10, 0, 0) });
      const answer = await check({ signIn: "key", purpose: "two at once" });
      process.stdout.write(answer.allowed ? "allowed" : "refused");`;
    const loader = pathToFileURL(join(mcpRoot, "node_modules", "tsx", "dist", "loader.mjs")).href;
    const run = (): Promise<string> =>
      new Promise((resolve, reject) => {
        const child = spawn("node", ["--import", loader, "--input-type=module", "-e", script, root], { cwd: mcpRoot });
        let out = "";
        child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
        child.on("error", reject);
        child.on("close", () => resolve(out));
      });
    const outcomes = await Promise.all([run(), run(), run()]);
    expect(outcomes.filter((outcome) => outcome === "allowed")).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome === "refused")).toHaveLength(2);
  }, 30_000);

  it("refuses when another process holds the count for too long", async () => {
    mkdirSync(spendingDir(root), { recursive: true });
    writeFileSync(join(spendingDir(root), "lock"), "1\n");
    const impatient = createSpendingChecker(root, { now: () => clock, lockWaitMs: 60 });
    const answer = await impatient({ signIn: "key", purpose: "a test" });
    expect(answer.allowed).toBe(false);
    expect(answer.allowed ? "" : answer.reason).toContain(join(spendingDir(root), "lock"));
  });
});

describe("the turn of the day and of the month", () => {
  it("counts a session in the day and the month it started in", async () => {
    clock = at(11, 23, 59);
    const late = await allowed();
    clock = at(12, 0, 1);
    await late.ended({ costUsd: 3 });
    expect(readStanding(root, AMOUNTS, at(11, 23, 59)).day.spentUsd).toBe(3);
    expect(readStanding(root, AMOUNTS, at(12, 0, 1)).day.spentUsd).toBe(0);
    expect(readStanding(root, AMOUNTS, at(12, 0, 1)).month.spentUsd).toBe(3);
  });

  it("opens a new day at midnight with the month carried", async () => {
    clock = at(11, 23, 59);
    await spend(3);
    await spend(3);
    await spend(2);
    expect(await refused()).toContain("day");
    clock = at(12, 0, 0);
    expect((await allowed()).capUsd).toBe(3);
  });

  it("opens a new month at its first minute, in a file of its own", async () => {
    clock = at(30, 23, 59);
    await spend(3);
    clock = at(1, 0, 0, 12);
    expect(readStanding(root, AMOUNTS, clock).month.spentUsd).toBe(0);
    await spend(1);
    expect(readdirSync(spendingDir(root)).filter((name) => name.endsWith(".jsonl")).sort()).toEqual(["2026-11.jsonl", "2026-12.jsonl"]);
  });

  it("enters the end of a session in the file of its start", async () => {
    clock = at(30, 23, 59);
    const late = await allowed();
    clock = at(1, 0, 5, 12);
    await late.ended({ costUsd: 2 });
    expect(readFileSync(spendingFile(root, at(30, 23, 59)), "utf-8")).toContain('"kind":"end"');
    expect(existsSync(spendingFile(root, clock))).toBe(false);
  });
});

describe("a count that cannot be read", () => {
  it("refuses the session and names the file and the line of a broken line", async () => {
    await spend(1);
    appendFileSync(spendingFile(root, clock), "{not json\n");
    const reason = await refused();
    expect(reason).toContain(spendingFile(root, clock));
    expect(reason).toContain("line 3");
  });

  it("refuses for a line that is not an entry and for an end with no start", async () => {
    mkdirSync(spendingDir(root), { recursive: true });
    appendFileSync(spendingFile(root, clock), `${JSON.stringify({ kind: "start", id: "x" })}\n`);
    expect(await refused()).toContain("is not an entry");
    rmSync(spendingFile(root, clock));
    appendFileSync(spendingFile(root, clock), `${JSON.stringify({ kind: "end", id: "ghost", at: clock.toISOString(), costUsd: 1, reportedUsd: 1, basis: "reported" })}\n`);
    expect(await refused()).toContain("never started");
  });

  it("starts nothing and writes no entry when it refuses", async () => {
    mkdirSync(spendingDir(root), { recursive: true });
    appendFileSync(spendingFile(root, clock), "garbage\n");
    const before = readFileSync(spendingFile(root, clock), "utf-8");
    await refused();
    expect(readFileSync(spendingFile(root, clock), "utf-8")).toBe(before);
  });
});

describe("the warning", () => {
  it("says when the share of the day is passed, counting the cap just set aside", async () => {
    await spend(3);
    await spend(1);
    const answer = await allowed({ capUsd: 2 });
    expect(answer.warning).toContain("of the day's 8.00 dollars");
    expect(answer.warning).toContain("75%");
  });

  it("says when the share of the month is passed", async () => {
    writeSpendingLimit(root, { month: 8, day: 8, session: 3, warnShare: 0.5 });
    await spend(2);
    expect((await allowed({ capUsd: 3 })).warning).toContain("the month's");
  });

  it("says nothing before the share", async () => {
    expect((await allowed({ capUsd: 1 })).warning).toBeUndefined();
  });
});

describe("each sign-in", () => {
  it("answers the job's own cap on the subscription and writes no file", async () => {
    const answer = await allowed({ signIn: "subscription", capUsd: 7 });
    expect(answer.capUsd).toBe(7);
    await answer.ended({ costUsd: 5 });
    expect(existsSync(spendingDir(root))).toBe(false);
  });

  it("refuses a key with no amounts and gives the line that sets them", async () => {
    rmSync(join(root, "spending-limit.yaml"));
    const reason = await refused();
    expect(reason).toContain("no amounts are set");
    expect(reason).toContain("models-limit");
    expect(existsSync(spendingDir(root))).toBe(false);
  });

  it("refuses a key whose file is wrong, naming the field", async () => {
    writeFileSync(join(root, "spending-limit.yaml"), "month: 80\nday: 0\nsession: 3\n");
    expect(await refused()).toContain("day");
    expect(await refused({ signIn: "gateway" })).toContain("day");
  });

  it("lets a gateway with no amounts through with the job's cap, and still counts it", async () => {
    rmSync(join(root, "spending-limit.yaml"));
    const answer = await allowed({ signIn: "gateway", capUsd: 2 });
    expect(answer.capUsd).toBe(2);
    await answer.ended({ costUsd: 1.25 });
    expect(readFileSync(spendingFile(root, clock), "utf-8")).toContain('"costUsd":1.25');
    expect((await allowed({ signIn: "gateway" })).capUsd).toBeUndefined();
  });

  it("holds a gateway with amounts to them", async () => {
    expect((await allowed({ signIn: "gateway", capUsd: 10 })).capUsd).toBe(3);
  });
});
