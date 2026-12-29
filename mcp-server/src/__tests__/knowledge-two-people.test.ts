import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parsePage } from "../knowledge/page";
import { commitFiles, git } from "./helpers/knowledge-fixture";
import { PROJECT, REPOSITORY, makeSharedFixture, type SharedFixture } from "./helpers/shared-fixture";

/**
 * Two people change the shared pages from branches of their own. git merges them, validate names
 * what is half-merged, and the second proposes the same facts again on the first's state.
 */

let shop: SharedFixture;
let main: string;

beforeEach(async () => {
  shop = await makeSharedFixture("knowledge-two-people-");
  main = shop.repository;
}, 60_000);
afterEach(() => shop.cleanup());

const source = `${REPOSITORY}:src/slots.ts`;
const fact = (says: string, replaces?: string) => ({ says, source, ...(replaces === undefined ? {} : { replaces }) });
const commit = (top: string, message: string): void => {
  git(top, ["add", "-A", "--", "."]);
  git(top, ["commit", "-q", "-m", message]);
};
const branch = (name: string, pages: unknown[]): string => {
  const copy = shop.worktree(name);
  shop.write(pages, { copy });
  commit(copy, name);
  return copy;
};
const merge = (name: string, style = "merge"): boolean => {
  try {
    git(main, ["-c", `merge.conflictStyle=${style}`, "merge", "-q", "--no-ff", "--no-edit", name]);
    return true;
  } catch {
    return false;
  }
};
const named = (): string[] => {
  const { status, answer } = shop.run("validate", { project: PROJECT });
  expect(status).toBe(0);
  return (answer.violations as { rule: string; artifact: string }[])
    .filter(({ rule }) => /conflict-marker|statement-twice|record-missing|two-places/.test(rule))
    .map(({ rule, artifact }) => `${rule.replace("knowledge-", "")} ${artifact.split("/docs/project/")[1]}`);
};
const read = (path: string): string => readFileSync(join(main, "docs", "project", path), "utf-8");
const statements = (topic: string): string[] => parsePage(read(`knowledge/${topic}.md`), topic).page.currentTruth.map((statement) => statement.replace(/ \(.*$/, "")).sort();
/** One sound page each and one sound index. */
const isSound = (...topics: string[]): void => {
  expect(named()).toEqual([]);
  expect(shop.run("validate", { project: PROJECT }).answer.violations).toEqual([]);
  expect([...read("knowledge/INDEX.md").matchAll(/\]\(([a-z-]+)\.md\)/g)].map((found) => found[1]).sort()).toEqual(topics.sort());
};

/** A page that both start from, on the main branch. */
const start = (): void => {
  shop.write([{ topic: "slots", answer: "Ten minutes each.", facts: [fact("A slot lasts ten minutes."), fact("A slot holds four orders.")] }]);
  commit(main, "Start");
};
/** The main branch moves between the two branches, so that their pages bear different stamps. */
const moveOn = (): Promise<string> => commitFiles(main, { "src/till.ts": "export const till = 1;\n" }, "Till");

/** The second branch is abandoned and its facts proposed again on what the first brought. */
const again = (pages: unknown[]): void => {
  git(main, ["merge", "--abort"]);
  branch("again", pages);
  expect(merge("again")).toBe(true);
};

describe("two changes that met", () => {
  it.each(["merge", "diff3"])("on one page and the same statement are named, then sound (%s)", async (style) => {
    start();
    branch("one", [{ topic: "slots", facts: [fact("A slot lasts a quarter hour.", "A slot lasts ten minutes.")] }]);
    await moveOn();
    const second = [{ topic: "slots", facts: [fact("A slot lasts twenty minutes.", "A slot lasts ten minutes.")] }];
    branch("two", second);
    expect(merge("one", style)).toBe(true);
    expect(merge("two", style)).toBe(false);
    expect(new Set(named())).toEqual(new Set(["conflict-marker knowledge/slots.md"]));

    again([{ topic: "slots", facts: [fact("A slot lasts twenty minutes.", "A slot lasts a quarter hour.")] }]);
    isSound("slots");
    expect(statements("slots")).toEqual(["A slot holds four orders.", "A slot lasts twenty minutes."]);
  });

  it("on one page and different statements are named, then sound", async () => {
    start();
    branch("one", [{ topic: "slots", facts: [fact("A slot lasts a quarter hour.", "A slot lasts ten minutes.")] }]);
    await moveOn();
    const second = [{ topic: "slots", facts: [fact("A slot holds six orders.", "A slot holds four orders.")] }];
    branch("two", second);
    expect(merge("one")).toBe(true);
    expect(merge("two")).toBe(false);
    expect(new Set(named())).toEqual(new Set(["conflict-marker knowledge/slots.md"]));

    again(second);
    isSound("slots");
    expect(statements("slots")).toEqual(["A slot holds six orders.", "A slot lasts a quarter hour."]);
  });

  it("as two new pages are named at the index, then sound", async () => {
    start();
    branch("one", [{ topic: "ovens", answer: "By hand.", facts: [fact("The ovens are started by hand.")] }]);
    await moveOn();
    const second = [{ topic: "payment", answer: "At the counter.", facts: [fact("Orders are paid at the counter.")] }];
    branch("two", second);
    expect(merge("one")).toBe(true);
    expect(merge("two")).toBe(false);
    expect(new Set(named())).toEqual(new Set(["conflict-marker knowledge/INDEX.md"]));

    again(second);
    isSound("slots", "ovens", "payment");
  });

  it("that put one fact on two pages are named; the second is refused until the fact is off its page", async () => {
    start();
    const paid = fact("Orders are paid at the counter.");
    branch("one", [{ topic: "counter", answer: "For paying.", facts: [paid] }]);
    await moveOn();
    const second = { topic: "payment", answer: "At the counter.", facts: [paid, fact("No card is taken.")] };
    branch("two", [second]);
    expect(merge("one")).toBe(true);
    expect(merge("two")).toBe(false);
    expect(named()).toEqual(expect.arrayContaining(["conflict-marker knowledge/INDEX.md", "statement-twice knowledge/payment.md"]));

    git(main, ["merge", "--abort"]);
    const copy = shop.worktree("again");
    const refused = shop.propose([second], { copy });
    expect(refused.status).toBe(1);
    expect(String(refused.answer.error)).toContain("stands on the page counter already");
    shop.write([{ ...second, facts: [fact("No card is taken.")] }], { copy });
    commit(copy, "again");
    expect(merge("again")).toBe(true);
    isSound("slots", "counter", "payment");
  });
});
