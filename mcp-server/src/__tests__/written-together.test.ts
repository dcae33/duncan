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

/** The named files are read slowly, so that two commands that read one without a lock both hold what was there before either wrote. */
let mockSlow: string[] = [];
let mockAfterRead: { name: string; run: () => Promise<void> } | null = null;
async function mockHeld(path: unknown): Promise<void> {
  if (mockAfterRead !== null && String(path).endsWith(mockAfterRead.name)) {
    const { run } = mockAfterRead;
    mockAfterRead = null;
    await run();
  }
  if (mockSlow.some((name) => String(path).endsWith(name))) await new Promise((wake) => setTimeout(wake, 80));
}
jest.mock("node:fs/promises", () => {
  const actual = jest.requireActual("node:fs/promises");
  return {
    ...actual,
    readFile: async (path: unknown, ...rest: unknown[]) => {
      const read = await actual.readFile(path, ...rest);
      await mockHeld(path);
      return read;
    },
  };
});
// The shared readers do not read through readFile, so they are held in the same way.
jest.mock("../utils/files.js", () => {
  const actual = jest.requireActual("../utils/files.js");
  const held = (reader: (path: string) => Promise<unknown>) => async (path: string) => {
    const read = await reader(path);
    await mockHeld(path);
    return read;
  };
  return { ...actual, readMarkdown: held(actual.readMarkdown), readYaml: held(actual.readYaml) };
});
jest.mock("../utils/plain-read.js", () => {
  const actual = jest.requireActual("../utils/plain-read.js");
  const held = async (path: string) => {
    const read = await actual.readInstallTextLater(path);
    await mockHeld(path);
    return read;
  };
  return { ...actual, readInstallTextLater: held };
});

import { answerCardCore, completeCore, settleLooksCore } from "../commands/core";
import { renderCardsPage } from "../dashboard/cards-view";
import { loadCards } from "../posture/cards";
import { reconcileHistory, recordMilestone, revertMilestone } from "../utils/history";
import { decaySummaryFile } from "../utils/summary-decay";

const projectDir = (): string => join(TEST_ROOT, "domains", "it", "projects", "shop");
const inProject = (...segments: string[]): string => join(projectDir(), ...segments);
const text = (...segments: string[]): Promise<string> => readFile(inProject(...segments), "utf-8");
const ledger = async (): Promise<any[]> => parse(await text("state", "history.yaml")).milestones;

async function milestone(name: string, plan = `# ${name}\n`): Promise<void> {
  await writeFile(inProject("plans", `20261201-${name}.md`), plan);
  await writeFile(inProject("state", "milestones", `${name}.yaml`), `milestone: ${name}\nplan: 20261201-${name}.md\ntasks:\n  P1.1:\n    status: done\n`);
}

const close = (name: string) => completeCore({ project: "shop", milestone: name });

beforeEach(async () => {
  mockSlow = [];
  mockAfterRead = null;
  TEST_ROOT = await mkdtemp(join(tmpdir(), "written-together-"));
  await mkdir(inProject("state", "milestones"), { recursive: true });
  await mkdir(inProject("state", "cards"), { recursive: true });
  await mkdir(inProject("plans"), { recursive: true });
  await writeFile(inProject("project.md"), "# shop\n");
  await writeFile(inProject("summary.md"), "# shop Summary\n");
});
afterEach(() => rm(TEST_ROOT, { recursive: true, force: true }));

describe("files that commands share, written at the same moment", () => {
  it.each(["history.yaml", "summary.md"])("keeps both of two plans closed while the reading of %s overlaps", async (slow) => {
    await milestone("alpha");
    await milestone("beta");
    mockSlow = [slow];
    await Promise.all([close("alpha"), close("beta")]);
    expect((await ledger()).map((entry) => entry.name).sort()).toEqual(["alpha", "beta"]);
    expect(await text("summary.md")).toContain("### alpha\n");
    expect(await text("summary.md")).toContain("### beta\n");
  });

  it("keeps the entry of a close beside the move of old entries", async () => {
    await writeFile(inProject("summary.md"), "# shop Summary\n\n## v2.0.0 (2026-11-01)\n\nnew\n\n## v1.1.0 (2026-10-01)\n\nprior\n\n## v1.0.0 (2026-01-01)\n\nold\n");
    await milestone("alpha");
    mockSlow = ["summary.md"];
    const [moved] = await Promise.all([decaySummaryFile("shop", "2026-12-01", "2.0.0"), close("alpha")]);
    expect(moved).toEqual({ moved: 1 });
    expect(await text("summary.md")).toContain("### alpha\n");
    expect(await text("summary.md")).not.toContain("## v1.0.0");
    expect(await text("summary-archive.md")).toContain("## v1.0.0");
  });

  it("saves all of three answers given to three cards at once", async () => {
    const card = (id: string) => ({ id, taskRef: "P1.1", ts: "2026-12-01T10:00:00.000Z", class: "pattern", context: "c", options: [{ label: "a", tradeoff: "x" }, { label: "b", tradeoff: "y" }], recommendation: { option: "a", why: "r" }, default: "a", status: "open" });
    await writeFile(inProject("state", "cards", "prices.yaml"), JSON.stringify({ v: 1, cards: ["C1", "C2", "C3"].map(card) }));
    mockSlow = ["prices.yaml"];
    await Promise.all(["C1", "C2", "C3"].map((cardId) => answerCardCore({ project: "shop", milestone: "prices", cardId, answer: "a" })));
    expect(parse(await text("state", "cards", "prices.yaml")).cards.map((entry: any) => entry.status)).toEqual(["answered", "answered", "answered"]);
  });

  it("writes back every other entry of the file as it was, the unreadable ones too, and the page counts them", async () => {
    const inbox = inProject("state", "cards", "prices.yaml");
    const card = (id: string, more = "") => `  - id: ${id}\n    taskRef: P1.1\n    ts: "2026-12-01T10:00:00.000Z"\n    class: pattern\n    context: c\n    options: [{label: a, tradeoff: x}, {label: b, tradeoff: y}]\n    recommendation: {option: a, why: r}\n    default: a\n${more}`;
    await writeFile(inbox, `# asked on Monday\nv: 1\nnote: from the operator\ncards:\n${card("C1", "    status: open\n")}${card("C2", "    status: answered\n    answer: 1234\n")}${card("C3", "    status: answred\n    answer: rock, and tell the mill\n")}`);
    await answerCardCore({ project: "shop", milestone: "prices", cardId: "C1", answer: "b" });
    const written = await text("state", "cards", "prices.yaml");
    expect(written).toContain("# asked on Monday");
    const file = parse(written);
    expect(file.note).toBe("from the operator");
    expect(file.cards.map((entry: any) => [entry.id, entry.status, entry.answer])).toEqual([["C1", "answered", "b"], ["C2", "answered", 1234], ["C3", "answred", "rock, and tell the mill"]]);
    const { cards } = await loadCards(inbox);
    expect(renderCardsPage(cards, { project: "shop", milestone: "prices" })).toContain("2 cards of this file could not be read and are not shown.");
    await expect(answerCardCore({ project: "shop", milestone: "prices", cardId: "C2", answer: "a" })).rejects.toThrow("cannot be read");
  });

  it("refuses an answer where there is no inbox, by the card's name", async () => {
    await expect(answerCardCore({ project: "shop", milestone: "nothing", cardId: "C1", answer: "a" })).rejects.toThrow('Card "C1" not found');
  });

  it("keeps both a revert and a close beside it", async () => {
    await milestone("alpha");
    await milestone("beta");
    await close("alpha");
    mockSlow = ["history.yaml"];
    await Promise.all([revertMilestone("shop", "alpha", { reason: "wrong prices", date: "2026-12-02" }), close("beta")]);
    expect((await ledger()).map((entry) => [entry.name, entry.revertedReason])).toEqual([["alpha", "wrong prices"], ["beta", undefined]]);
  });

  it("does not let sync-history replace an entry that was recorded after it looked", async () => {
    await milestone("alpha");
    const state = { milestone: "alpha", tasks: { "P1.1": { status: "done" } } };
    mockAfterRead = { name: "alpha.yaml", run: async () => void (await recordMilestone("shop", state, [], "2026-12-03", { outcome: "superseded" })) };
    const result = await reconcileHistory("shop");
    expect((await ledger()).map((entry) => [entry.name, entry.outcome, entry.completed])).toEqual([["alpha", "superseded", "2026-12-03"]]);
    expect([result.added, result.skipped]).toEqual([[], ["alpha"]]);
  });

  it("records each of several plans that sync-history finds", async () => {
    await milestone("alpha");
    await milestone("beta");
    expect((await reconcileHistory("shop")).added.sort()).toEqual(["alpha", "beta"]);
    expect(await ledger()).toHaveLength(2);
  });

  it("ends a close made inside a settled look without waiting for itself", async () => {
    await milestone("alpha", "# alpha\n\n## Done When\n- the prices read well (meets: SC-001)\n  - open: docs/a.md\n  - see: one line per price\n");
    const built = await close("alpha");
    expect(built.outcome).toBe("built");
    const { at, looks } = parse(await text("state", "milestones", "alpha.yaml")).built;
    await settleLooksCore({ project: "shop", milestone: "alpha", builtAt: at, looks });
    expect((await ledger()).map((entry) => entry.name)).toEqual(["alpha"]);
  });
});
