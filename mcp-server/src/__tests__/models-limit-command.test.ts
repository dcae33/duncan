import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changeSpendingLimit, LimitCommandError, type LimitContext } from "../models/limit-command";
import { limitPath, readSpendingLimit, writeSpendingLimit } from "../models/limit";
import { builtCommand } from "./helpers/built-command";
import { makeInstallFixture, type InstallFixture } from "./helpers/install-fixture";

const OLD = { month: 80, day: 8, session: 3, warnShare: 0.75 };

describe("the built command", () => {
  let fx: InstallFixture;
  beforeAll(async () => {
    fx = await makeInstallFixture("models-limit-command-");
  });
  afterAll(() => fx.cleanup());

  const runBuilt = (environment: NodeJS.ProcessEnv): ReturnType<typeof spawnSync> =>
    spawnSync("node", [builtCommand(), "models-limit", JSON.stringify({ month: 200 })], {
      cwd: tmpdir(),
      encoding: "utf-8",
      env: { ...fx.environment(), DUNCAN_ROOT: fx.root, ...environment },
      // No terminal at all: the input is closed.
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 60_000,
    });

  beforeEach(() => writeSpendingLimit(fx.root, OLD));

  it("is refused with the agent's variable set, and says the line to run", () => {
    const before = readFileSync(limitPath(fx.root), "utf-8");
    const result = runBuilt({ CLAUDE_CODE_CHILD_SESSION: "1" });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    const { error } = JSON.parse(String(result.stderr)) as { error: string };
    expect(error).toContain("CLAUDE_CODE_CHILD_SESSION");
    expect(error).toContain(`./duncan models-limit '{"month":200}'`);
    expect(readFileSync(limitPath(fx.root), "utf-8")).toBe(before);
  });

  it("is refused with no terminal, and says the line to run", () => {
    const before = readFileSync(limitPath(fx.root), "utf-8");
    const environment: NodeJS.ProcessEnv = { CLAUDE_CODE_CHILD_SESSION: undefined };
    const result = runBuilt(environment);
    expect(result.status).toBe(1);
    expect(JSON.parse(String(result.stderr)).error).toContain("no terminal");
    expect(JSON.parse(String(result.stderr)).error).toContain(`models-limit '{"month":200}'`);
    expect(readFileSync(limitPath(fx.root), "utf-8")).toBe(before);
  });

  it("is in the help", () => {
    const result = spawnSync("node", [builtCommand()], { encoding: "utf-8", env: { ...process.env, DUNCAN_ROOT: fx.root } });
    expect(String(result.stdout) + String(result.stderr)).toContain("models-limit");
  });
});

describe("the command's function with a terminal of the test's own", () => {
  let root: string;
  let shown: string[];
  let questions: string[];

  const context = (answer: string, extra: Partial<LimitContext> = {}): LimitContext => ({
    rootDir: root,
    environment: {},
    terminal: {
      isTerminal: true,
      show: (text) => shown.push(text),
      ask: async (question) => (questions.push(question), answer),
    },
    now: () => new Date(2026, 10, 11, 10, 0, 0),
    ...extra,
  });

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "models-limit-fn-"));
    shown = [];
    questions = [];
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("writes after yes, keeps the amounts not given, and shows old and new side by side", async () => {
    writeSpendingLimit(root, OLD);
    const result = await changeSpendingLimit({ month: 100 }, context("yes"));
    expect(result).toMatchObject({ changed: true, old: OLD, amounts: { ...OLD, month: 100 } });
    expect(readSpendingLimit(root)).toEqual({ state: "set", amounts: { ...OLD, month: 100 } });
    expect(shown.join("\n")).toMatch(/month\s+80\.00\s+100\.00/);
    expect(shown.join("\n")).toMatch(/day\s+8\.00\s+8\.00/);
    expect(shown.join("\n")).toContain("counted so far");
    expect(shown.join("\n")).toContain("would be written to ");
    expect(questions).toEqual(["Type yes to write them: "]);
  });

  it.each(["no", "", "y", "Yes please", "yes!"])("changes nothing for the answer %j", async (answer) => {
    writeSpendingLimit(root, OLD);
    const before = readFileSync(limitPath(root), "utf-8");
    const result = await changeSpendingLimit({ month: 100 }, context(answer));
    expect(result.changed).toBe(false);
    expect(readFileSync(limitPath(root), "utf-8")).toBe(before);
  });

  it("refuses a value out of order before asking, and leaves the file", async () => {
    writeSpendingLimit(root, OLD);
    const before = readFileSync(limitPath(root), "utf-8");
    await expect(changeSpendingLimit({ day: 100 }, context("yes"))).rejects.toThrow(/day: must be no more than month/);
    expect(questions).toEqual([]);
    expect(readFileSync(limitPath(root), "utf-8")).toBe(before);
  });

  it("needs all three amounts the first time, and writes no file before yes", async () => {
    await expect(changeSpendingLimit({ month: 80 }, context("yes"))).rejects.toThrow(/day, session missing/);
    expect(existsSync(limitPath(root))).toBe(false);
    await changeSpendingLimit({ month: 80, day: 8, session: 3 }, context("no"));
    expect(existsSync(limitPath(root))).toBe(false);
    const result = await changeSpendingLimit({ month: 80, day: 8, session: 3 }, context("yes"));
    expect(result).toMatchObject({ changed: true, old: null, amounts: OLD });
  });

  it("replaces a wrong file whole and says so", async () => {
    writeFileSync(limitPath(root), "month: 0\n");
    await expect(changeSpendingLimit({ month: 80 }, context("yes"))).rejects.toThrow(LimitCommandError);
    const result = await changeSpendingLimit({ month: 80, day: 8, session: 3 }, context("yes"));
    expect(result.notes.join(" ")).toContain("was wrong");
    expect(readSpendingLimit(root).state).toBe("set");
  });

  it("lets a person type it in the terminal of an editor, which an agent's host marks as its own", async () => {
    writeSpendingLimit(root, OLD);
    expect((await changeSpendingLimit({ session: OLD.session }, context("yes", { environment: { CLAUDECODE: "1" } }))).changed).toBe(true);
  });

  it("refuses a field it does not know", async () => {
    await expect(changeSpendingLimit({ week: 5 }, context("yes"))).rejects.toThrow(/Unknown field: week/);
  });

  it("refuses with the agent's variable, with no terminal and asks nothing", async () => {
    writeSpendingLimit(root, OLD);
    const before = readFileSync(limitPath(root), "utf-8");
    await expect(changeSpendingLimit({ month: 100 }, context("yes", { environment: { CLAUDE_CODE_CHILD_SESSION: "1" } }))).rejects.toThrow(/models-limit '\{"month":100\}'/);
    const quiet = context("yes");
    await expect(changeSpendingLimit({ month: 100 }, { ...quiet, terminal: { ...quiet.terminal, isTerminal: false } })).rejects.toThrow(/no terminal/);
    expect(questions).toEqual([]);
    expect(readFileSync(limitPath(root), "utf-8")).toBe(before);
  });
});
