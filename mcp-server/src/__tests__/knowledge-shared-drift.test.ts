// drift -> layout -> page -> self-improving/metadata -> utils/files -> config (import.meta); mocked so the suite loads.
jest.mock("../config.js", () => ({ config: {} }));

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { readSources } from "../knowledge/checked";
import { knowledgeDrift, type PageDrift } from "../knowledge/drift";
import { rootsFromProjectsDir } from "../knowledge/layout";
import { treeOfFiles } from "../tasks/claimed-state";
import { commitFiles, git } from "./helpers/knowledge-fixture";
import { PROJECT, REPOSITORY, makeSharedFixture, put, type SharedFixture } from "./helpers/shared-fixture";

/** When a shared page counts as checked: while its sources are the ones it was checked against, on histories git makes of an invented bakery's changes. */

const TOPIC = "pickup-slots";
const PAGE_PATH = `docs/project/knowledge/${TOPIC}.md`;
const PAGE = {
  topic: TOPIC,
  answer: "Ten minutes each.",
  facts: [
    { says: "A pickup slot lasts ten minutes.", source: `${REPOSITORY}:src/slots.ts SLOT_MINUTES` },
    { says: "The ovens are started by hand.", source: `${REPOSITORY}:src/ovens/start.ts` },
  ],
};

let shop: SharedFixture;
let main: string;
let value = 100;

beforeEach(async () => {
  shop = await makeSharedFixture("knowledge-shared-drift-");
  main = shop.repository;
}, 60_000);
afterEach(() => shop.cleanup());

const drift = async (copy?: string, topic = TOPIC): Promise<PageDrift> => {
  const roots = rootsFromProjectsDir(join(shop.install.root, "workspaces", "main", "projects"), shop.install.root);
  const report = await knowledgeDrift(roots, PROJECT, copy);
  return report.pages.find((page) => page.topic === topic) as PageDrift;
};
const entry = async (copy?: string) => (await drift(copy)).repositories[0];
const statusOf = async (copy?: string): Promise<string> => (await drift(copy)).status;

const commit = (top: string, message: string): void => {
  git(top, ["add", "-A", "--", "."]);
  git(top, ["commit", "-q", "-m", message]);
};
/** The code of the slots, or of the ovens, with a value of its own. */
const slots = (top: string): Promise<string> => commitFiles(top, { "src/slots.ts": `export const SLOT_MINUTES = ${++value};\n` }, `Slots ${value}`);
const ovens = (top: string): Promise<string> => commitFiles(top, { "src/ovens/start.ts": `export const start = ${++value};\n` }, `Ovens ${value}`);
const unrelated = (top: string): Promise<string> => commitFiles(top, { "src/till.ts": `export const till = ${++value};\n` }, `Till ${value}`);
/** The page proposed, kept and committed in a copy. */
const check = (copy: string, page: Record<string, unknown> = PAGE): void => {
  shop.write([page], { copy });
  commit(copy, "Page");
};
const recheck = (copy: string): void => check(copy, { topic: TOPIC });
const read = (top: string, path: string): string => readFileSync(join(top, path), "utf-8");
/** The page as it lies in a folder, with one thing in it changed by hand. */
const byHand = (top: string, from: string | RegExp, to: string): void => writeFileSync(join(top, PAGE_PATH), read(top, PAGE_PATH).replace(from, to));
/** A merge whose page is then taken whole from the branch, as somebody who keeps their own page does. */
const keepingTheirPage = (branch: string): void => {
  try {
    git(main, ["merge", "-q", "--no-ff", "--no-commit", branch]);
  } catch {
    // The page is in conflict, which the next line answers.
  }
  put(join(main, PAGE_PATH), `${git(main, ["show", `${branch}:${PAGE_PATH}`])}\n`);
  git(main, ["add", "-A", "--", "."]);
  git(main, ["commit", "-q", "-m", `Merge ${branch}`]);
};
/** The page's own words changed, its stamp left as it is. */
const mend = (top: string): void => {
  const file = join(top, PAGE_PATH);
  writeFileSync(file, readFileSync(file, "utf-8").replace("started by hand", "started by their hands"));
  commit(top, "Spelling");
};
const merge = (branch: string, ...more: string[]): void => {
  git(main, ["merge", "-q", "--no-ff", "--no-edit", ...more, branch]);
};
const squash = (branch: string): void => {
  git(main, ["merge", "-q", "--squash", branch]);
  git(main, ["commit", "-q", "-m", `Squash ${branch}`]);
};

/** A branch that changes the slots and checks the page, merged. */
const firstPull = async (): Promise<string> => {
  const copy = shop.worktree("first");
  await slots(copy);
  check(copy);
  merge("first");
  return copy;
};

describe("a page whose sources the default branch holds as they were read", () => {
  it.each([
    ["merged", (branch: string) => merge(branch)],
    ["squashed", squash],
    ["fast-forwarded", (branch: string) => void git(main, ["merge", "-q", "--ff-only", branch])],
  ])("is fresh when the pull request is %s", async (how, land) => {
    const copy = shop.worktree("feature");
    await slots(copy);
    check(copy);
    if (how !== "fast-forwarded") await unrelated(main);
    land("feature");
    expect(await statusOf()).toBe("fresh");
    expect((await entry()).changedSources).toBeUndefined();
    expect((await entry()).commits).toBeUndefined();
  });

  it("is fresh when the commits are replayed one by one with the page proposed after the code", async () => {
    const copy = shop.worktree("feature");
    await slots(copy);
    check(copy);
    await unrelated(main);
    git(main, ["cherry-pick", "feature~1", "feature"]);
    expect(await statusOf()).toBe("fresh");
  });

  it("is fresh when the code was turned back to what was read", async () => {
    await firstPull();
    const was = read(main, "src/slots.ts");
    await slots(main);
    expect(await statusOf()).toBe("stale");
    await commitFiles(main, { "src/slots.ts": was }, "Back");
    expect(await statusOf()).toBe("fresh");
    expect((await entry()).commits).toBeUndefined();
  });

  it("is fresh when a branch took the main branch in, had its page proposed and was moved onto it by hand", async () => {
    const copy = shop.worktree("feature");
    await unrelated(copy);
    await ovens(main);
    git(copy, ["merge", "-q", "--no-edit", "main"]);
    check(copy);
    git(main, ["merge", "-q", "--ff-only", "feature"]);
    expect(await statusOf()).toBe("fresh");
  });

  const shallow = (): void => {
    const full = `${main}-full`;
    rmSync(join(shop.install.root, "codebases", "bakery", ".worktrees"), { recursive: true, force: true });
    renameSync(main, full);
    execFileSync("git", ["clone", "-q", "--depth", "1", pathToFileURL(full).href, main], { stdio: "ignore" });
  };

  it("is fresh in a shallow clone that lacks the stamped commit", async () => {
    await firstPull();
    await unrelated(main);
    shallow();
    expect(await statusOf()).toBe("fresh");
  });

  it("is stale in such a clone once the code differs, with no steps to name", async () => {
    await firstPull();
    await ovens(main);
    shallow();
    expect(await statusOf()).toBe("stale");
    expect((await entry()).changedSources).toEqual(["src/ovens/start.ts"]);
    expect((await entry()).commits).toBeUndefined();
  });

  it("is fresh when the stamped commit is no longer on the default branch", async () => {
    await firstPull();
    const alone = git(main, ["commit-tree", "-m", "All in one", "HEAD^{tree}"]);
    git(main, ["update-ref", "refs/heads/main", alone]);
    expect(await statusOf()).toBe("fresh");
  });
});

describe("a page whose sources are not as they were read", () => {
  it("names no steps when the stamped commit is no longer on the default branch", async () => {
    await firstPull();
    await ovens(main);
    const alone = git(main, ["commit-tree", "-m", "All in one", "HEAD^{tree}"]);
    git(main, ["update-ref", "refs/heads/main", alone]);
    const repository = await entry();
    expect(repository.status).toBe("stale");
    expect(repository.commits).toBeUndefined();
  });

  it("is stale once the code changes without it, with the sources and the steps named", async () => {
    await firstPull();
    const later = await ovens(main);
    const repository = await entry();
    expect(repository.status).toBe("stale");
    expect(repository.changedSources).toEqual(["src/ovens/start.ts"]);
    expect(repository.commits).toEqual([expect.objectContaining({ sha: later, files: ["src/ovens/start.ts"] })]);
    expect(repository.commitCount).toBe(1);
  });

  it("names the steps since a source last stood as the page has it", async () => {
    await firstPull();
    const was = read(main, "src/ovens/start.ts");
    await ovens(main);
    await commitFiles(main, { "src/ovens/start.ts": was }, "Back");
    const last = await ovens(main);
    expect((await entry()).commits?.map(({ sha }) => sha)).toEqual([last]);
  });

  it.each(["page first, both committed apart", "code committed together with the page"])("is stale when the code was edited after the page: %s", async (order) => {
    const copy = shop.worktree("feature");
    if (order.startsWith("page first")) {
      check(copy);
      await slots(copy);
    } else {
      shop.write([PAGE], { copy });
      writeFileSync(join(copy, "src", "slots.ts"), "export const SLOT_MINUTES = 45;\n");
      commit(copy, "Page and code");
    }
    const before = await drift(copy);
    expect(before.status).toBe("stale");
    expect(before.repositories[0].changedSources).toEqual(["src/slots.ts"]);
    expect(before.repositories[0].changedInCopy).toEqual(["src/slots.ts"]);
    expect(before.repositories[0].commits).toBeUndefined();
    merge("feature");
    expect(await statusOf()).toBe("stale");
    expect((await entry()).commits?.map(({ sha }) => sha)).toEqual([git(main, ["rev-parse", "HEAD"])]);
  });

  it("is stale without a copy in a clone that stands on a branch with code of its own", async () => {
    git(main, ["checkout", "-q", "-b", "feature"]);
    await slots(main);
    check(main);
    expect(await statusOf()).toBe("stale");
    expect((await entry()).changedInCopy).toBeUndefined();
    expect(await statusOf(`codebases/${REPOSITORY}`)).toBe("fresh");
  });

  it("is never fresh when somebody else's code came in between, and fresh once it was taken in and the page proposed again", async () => {
    const copy = shop.worktree("feature");
    await slots(copy);
    check(copy);
    await ovens(main);
    expect(await statusOf(copy)).toBe("stale");
    expect((await entry(copy)).changedInCopy).toBeUndefined();
    merge("feature");
    expect(await statusOf()).toBe("stale");

    const second = shop.worktree("again");
    await slots(second);
    await ovens(main);
    git(second, ["merge", "-q", "--no-edit", "main"]);
    recheck(second);
    merge("again");
    expect(await statusOf()).toBe("fresh");
  });

  it.each([
    ["ours", "stale"],
    ["theirs", "fresh"],
  ])("is judged by the code a merge left, the %s side's: %s", async (side, status) => {
    const copy = shop.worktree("feature");
    await ovens(copy);
    check(copy);
    await ovens(main);
    merge("feature", "-X", side);
    expect(await statusOf()).toBe(status);
  });

  it.each(["ours", "theirs"])("is stale after two pull requests from one base that each changed a source, whichever page was kept (%s)", async (side) => {
    const [one, two] = [shop.worktree("one"), shop.worktree("two")];
    await slots(one);
    check(one);
    await ovens(two);
    check(two);
    merge("one");
    expect(await statusOf()).toBe("fresh");
    merge("two", "-X", side);
    expect(await statusOf()).toBe("stale");
  });

  it("is stale when the second page is kept whole and was checked against the old code", async () => {
    const [one, two] = [shop.worktree("one"), shop.worktree("two")];
    check(shop.worktree("first"));
    merge("first");
    for (const copy of [one, two]) git(copy, ["merge", "-q", "--ff-only", "main"]);
    await slots(one);
    recheck(one);
    check(two, { topic: TOPIC, facts: [{ says: "A slot holds four orders.", source: `${REPOSITORY}:src/slots.ts` }] });
    merge("one");
    keepingTheirPage("two");
    expect(await statusOf()).toBe("stale");
  });

  it("is stale when the work goes on in the branch after its first merge", async () => {
    const copy = await firstPull();
    await slots(copy);
    merge("first");
    expect(await statusOf()).toBe("stale");
  });

  it("keeps a page stale that was checked before the main branch was taken in", async () => {
    const copy = shop.worktree("feature");
    await unrelated(copy);
    check(copy);
    await ovens(main);
    git(copy, ["merge", "-q", "--no-edit", "main"]);
    git(main, ["merge", "-q", "--ff-only", "feature"]);
    expect(await statusOf()).toBe("stale");
  });

  it("is never fresh with several common commits and code of others that was not read", async () => {
    const copy = shop.worktree("feature");
    await commitFiles(copy, { "src/labels.ts": "export const labels = 1;\n" }, "Labels");
    const own = git(copy, ["rev-parse", "HEAD"]);
    const theirs = await ovens(main);
    git(copy, ["merge", "-q", "--no-edit", theirs]);
    merge(own);
    expect(git(copy, ["merge-base", "--all", "HEAD", "main"]).split("\n")).toHaveLength(2);
    check(copy);
    await ovens(main);
    expect(await statusOf(copy)).toBe("stale");
    merge("feature");
    expect(await statusOf()).toBe("stale");
  });
});

describe("a change of the page by hand", () => {
  const rename = (top: string): void => {
    const file = join(top, "docs", "project", "knowledge", "collection.md");
    renameSync(join(top, PAGE_PATH), file);
    writeFileSync(file, readFileSync(file, "utf-8").replace("topic: pickup-slots", "topic: collection"));
    commit(top, "Renamed");
  };

  it("takes nothing from a page that is fresh", async () => {
    await firstPull();
    mend(main);
    expect(await statusOf()).toBe("fresh");
  });

  it("renews nothing alone", async () => {
    await firstPull();
    await ovens(main);
    mend(main);
    expect(await statusOf()).toBe("stale");
  });

  it("renews nothing together with new code", async () => {
    await firstPull();
    const copy = shop.worktree("second");
    await ovens(copy);
    mend(copy);
    squash("second");
    expect(await statusOf()).toBe("stale");
  });

  it("after the code does not hide the code before the merge", async () => {
    const copy = shop.worktree("feature");
    check(copy);
    await slots(copy);
    mend(copy);
    expect((await entry(copy)).changedInCopy).toEqual(["src/slots.ts"]);
  });

  it.each(["merge", "squash"])("renews nothing when the page is renamed with new code (%s)", async (how) => {
    // The page's own merge brings no code, so that nothing but the renaming branch changes a source.
    check(shop.worktree("first"));
    merge("first");
    const copy = shop.worktree("second");
    await ovens(copy);
    rename(copy);
    if (how === "merge") merge("second");
    else squash("second");
    expect((await drift(undefined, "collection")).status).toBe("stale");
  });

  it("leaves a renamed page fresh whose code stands", async () => {
    await firstPull();
    rename(main);
    expect((await drift(undefined, "collection")).status).toBe("fresh");
  });
});

describe("on the branch, before the merge", () => {
  it("is never fresh where both sides changed a source, whichever of the two the page was checked against", async () => {
    check(shop.worktree("first"));
    merge("first");
    const copy = shop.worktree("feature");
    await slots(copy);
    recheck(copy);
    await slots(main);
    expect(await statusOf(copy)).toBe("stale");

    const late = shop.worktree("late");
    await slots(late);
    const second = shop.worktree("second");
    await slots(second);
    recheck(second);
    merge("second");
    expect(await statusOf()).toBe("fresh");
    expect(await statusOf(late)).toBe("stale");
  });

  it.each(["the one side", "the other side"])("is never fresh where git's common commits disagree on a source and the page has %s", async (side) => {
    check(shop.worktree("first"));
    merge("first");
    const copy = shop.worktree("feature");
    const was = read(copy, "src/slots.ts");
    await slots(copy);
    const mine = git(copy, ["rev-parse", "HEAD"]);
    const theirs = await ovens(main);
    git(copy, ["merge", "-q", "--no-edit", theirs]);
    merge(mine);
    const now = read(copy, "src/slots.ts");
    await commitFiles(main, { "src/slots.ts": was }, "Back");
    if (side === "the other side") writeFileSync(join(copy, "src", "slots.ts"), was);
    shop.write([{ topic: TOPIC }], { copy });
    writeFileSync(join(copy, "src", "slots.ts"), now);
    expect(git(copy, ["merge-base", "--all", "HEAD", "main"]).split("\n")).toHaveLength(2);
    expect(await statusOf(copy)).toBe("stale");
  });

  it("names as changed in the copy only what the copy changed", async () => {
    await firstPull();
    await ovens(main);
    const copy = shop.worktree("feature");
    const repository = await entry(copy);
    expect(repository.changedSources).toEqual(["src/ovens/start.ts"]);
    expect(repository.changedInCopy).toBeUndefined();
  });

  it("does not call a file missing that the copy holds and has not committed", async () => {
    const copy = shop.worktree("feature");
    writeFileSync(join(copy, "src", "labels.ts"), "export const labels = 1;\n");
    shop.write([{ ...PAGE, facts: [...PAGE.facts, { says: "Every loaf has a label.", source: `${REPOSITORY}:src/labels.ts` }] }], { copy });
    const repository = await entry(copy);
    expect(repository.missingSources).toBeUndefined();
    expect(repository.status).toBe("fresh");
  });

  it("does not call a file that only the branch has missing", async () => {
    const copy = shop.worktree("feature");
    await commitFiles(copy, { "src/labels.ts": "export const labels = 1;\n" }, "Labels");
    check(copy, { ...PAGE, facts: [...PAGE.facts, { says: "Every loaf has a label.", source: `${REPOSITORY}:src/labels.ts` }] });
    const page = await drift(copy);
    expect(page.status).toBe("fresh");
    expect(page.repositories[0].missingSources).toBeUndefined();

    git(copy, ["rm", "-q", "src/labels.ts"]);
    git(copy, ["commit", "-q", "-m", "No labels"]);
    expect((await entry(copy)).missingSources).toEqual(["src/labels.ts"]);
    expect(await statusOf(copy)).toBe("stale");
  });

  it("names the code changed there, committed and not, and nothing that was changed back", async () => {
    const copy = shop.worktree("feature");
    await slots(copy);
    check(copy);
    expect((await entry(copy)).changedInCopy).toBeUndefined();

    const was = read(copy, "src/slots.ts");
    await slots(copy);
    writeFileSync(join(copy, "src", "ovens", "start.ts"), "export const start = 'later';\n");
    const page = await drift(copy);
    expect(page.status).toBe("stale");
    expect(page.repositories[0].changedInCopy).toEqual(["src/slots.ts", "src/ovens/start.ts"]);

    await commitFiles(copy, { "src/slots.ts": was, "src/ovens/start.ts": "export const start = 'by hand';\n" }, "Back");
    expect(await statusOf(copy)).toBe("fresh");
    expect((await entry(copy)).changedInCopy).toBeUndefined();
  });

  it("judges a page that the default branch alone changed as that one", async () => {
    await firstPull();
    const old = shop.worktree("old");
    const second = shop.worktree("second");
    await slots(second);
    recheck(second);
    merge("second");
    expect(await statusOf(old)).toBe("fresh");
  });

  it("counts a file of a folder that is new, and none that git ignores", async () => {
    await commitFiles(main, { ".gitignore": "*.log\n" }, "Ignore");
    const copy = shop.worktree("feature");
    check(copy, { ...PAGE, facts: [{ says: "Each oven has its own file.", source: `${REPOSITORY}:src/ovens/` }] });
    writeFileSync(join(copy, "src", "ovens", "today.log"), "warm\n");
    expect(await statusOf(copy)).toBe("fresh");
    writeFileSync(join(copy, "src", "ovens", "stone.ts"), "export const stone = 1;\n");
    expect((await entry(copy)).changedSources).toEqual(["src/ovens/"]);
  });

  it("takes other line ends on the disk for the same code", async () => {
    await commitFiles(main, { ".gitattributes": "* text=auto\n" }, "Line ends");
    const copy = shop.worktree("feature");
    check(copy);
    writeFileSync(join(copy, "src", "slots.ts"), read(copy, "src/slots.ts").replace(/\n/g, "\r\n"));
    expect(await statusOf(copy)).toBe("fresh");
  });

  it("is never fresh where git may not see what the disk holds", async () => {
    const copy = shop.worktree("feature");
    check(copy);
    git(copy, ["update-index", "--assume-unchanged", "src/slots.ts"]);
    writeFileSync(join(copy, "src", "slots.ts"), "export const SLOT_MINUTES = 99;\n");
    const repository = await entry(copy);
    expect(repository.status).toBe("unknown-commit");
    expect(repository.reason).toContain("src/slots.ts");
  });

  it("is never called fresh there and stale after the merge, over many changes of both sides", async () => {
    check(shop.worktree("first"));
    merge("first");
    let seed = 7;
    const pick = (of: number): number => (seed = (seed * 48271) % 2147483647) % of;
    const PATHS = ["src/slots.ts", "src/ovens/start.ts"];
    let fresh = 0;
    for (let round = 0; round < 24; round++) {
      recheck(shop.worktree(`base-${round}`));
      merge(`base-${round}`);
      const copy = shop.worktree(`round-${round}`);
      const change = async (top: string): Promise<void> => {
        const path = PATHS[pick(2)];
        const text = `export const SLOT_MINUTES = ${pick(3)};\n`;
        if (pick(3) > 0 && read(top, path) !== text) await commitFiles(top, { [path]: text }, "Change");
      };
      await change(copy);
      if (pick(2) === 0) recheck(copy);
      await change(copy);
      await change(main);
      const before = await statusOf(copy);
      merge(`round-${round}`, "-X", "theirs");
      if (before === "fresh") {
        fresh += 1;
        expect([round, await statusOf()]).toEqual([round, "fresh"]);
      }
    }
    expect(fresh).toBeGreaterThan(3);
  }, 120_000);
});

describe("a page without a sound fingerprint", () => {
  it.each<[string, string | RegExp, string]>([
    ["no fingerprint", /^    code: .*\n/m, ""],
    ["a fingerprint of another form", /^    code: .*$/m, "    code: seen"],
    ["a number for a fingerprint", /^    code: .*$/m, "    code: 123456789012"],
    ["a source added by hand", "    - src/slots.ts\n", "    - src/slots.ts\n    - src/till.ts\n"],
    ["a date that is none", /^    date: .*$/m, "    date: soon"],
  ])("is never fresh with %s, and is once proposed again", async (_, from, to) => {
    await unrelated(main);
    await firstPull();
    byHand(main, from, to);
    commit(main, "By hand");
    const page = await drift();
    expect(page.status).toBe("unverifiable");
    expect(page.repositories[0].status).toBe("unknown-commit");
    expect(page.repositories[0].reason).toBeDefined();
    const copy = shop.worktree("again");
    recheck(copy);
    merge("again");
    expect(await statusOf()).toBe("fresh");
  });

  it("puts many sources on one line, so that two pages that each changed one conflict", async () => {
    check(shop.worktree("first"));
    merge("first");
    const [one, two] = [shop.worktree("one"), shop.worktree("two")];
    await slots(one);
    recheck(one);
    await ovens(two);
    recheck(two);
    expect(read(one, PAGE_PATH)).toMatch(/^    code: [0-9a-f]{12}-[0-9a-f]{12}$/m);
    merge("one");
    expect(() => merge("two")).toThrow();
    expect(read(main, PAGE_PATH)).toContain("<<<<<<<");
  });
});

/**
 * A known limit, wanted as it is for now: one person checked the page against new code, the other added
 * a statement on the old, and git puts the two pages together without a word. The statement then stands
 * beside a fingerprint of code its author never read. Whoever comes second proposes the page again.
 * git does it where neither changes the stamped commit beside the fingerprint, as on two branches that
 * both start from one that holds the page and is not merged yet.
 */
describe("two pages that git puts together without a word", () => {
  const meet = async (onto: string): Promise<void> => {
    const branchOff = (name: string): string => {
      const copy = shop.worktree(name);
      git(copy, ["merge", "-q", "--ff-only", onto]);
      return copy;
    };
    const [one, two] = [branchOff("one"), branchOff("two")];
    await slots(one);
    check(one, { topic: TOPIC, changed: "Seen." });
    check(two, { topic: TOPIC, facts: [{ says: "A slot holds four orders.", source: `${REPOSITORY}:src/slots.ts` }], changed: "Seen." });
  };

  it("read as fresh, though one statement was not held against the new code", async () => {
    const shared = shop.worktree("shared");
    check(shared);
    await meet("shared");
    git(shared, ["merge", "-q", "--no-edit", "one"]);
    git(shared, ["merge", "-q", "--no-edit", "two"]);
    merge("shared");
    expect(read(main, PAGE_PATH)).toContain("A slot holds four orders.");
    expect(await statusOf()).toBe("fresh");
  });

  it("do not come about between two pull requests from the main branch, where the stamped commit moved too", async () => {
    check(shop.worktree("first"));
    merge("first");
    await meet("main");
    merge("one");
    expect(() => merge("two")).toThrow();
  });
});

describe("what stays as it was", () => {
  it("judges another repository on the same page as before", async () => {
    const till = join(shop.install.root, "codebases", "bakery", "till");
    mkdirSync(till, { recursive: true });
    git(till, ["init", "-q", "-b", "main"]);
    await commitFiles(till, { "src/pay.ts": "export const pay = 1;\n", "src/slots.ts": "export const perDay = 4;\n" }, "First");
    const copy = shop.worktree("feature");
    await slots(copy);
    check(copy, { ...PAGE, facts: [...PAGE.facts, { says: "Orders are paid at the till.", source: "bakery/till:src/pay.ts" }, { says: "The till counts the slots.", source: "bakery/till:src/slots.ts" }] });
    merge("feature");
    const later = await commitFiles(till, { "src/pay.ts": "export const pay = 2;\n" }, "Cards");
    const page = await drift(copy);
    expect(page.repositories.map(({ repository, status }) => [repository, status])).toEqual([
      [REPOSITORY, "fresh"],
      ["bakery/till", "stale"],
    ]);
    expect(page.repositories[1].commits?.map(({ sha }) => sha)).toEqual([later]);
    expect(page.repositories[1].changedInCopy).toBeUndefined();
    expect(page.repositories[1].changedSources).toBeUndefined();

    // The shared repository has a file of this name, which says nothing about the till's.
    git(till, ["rm", "-q", "src/slots.ts"]);
    git(till, ["commit", "-q", "-m", "No count"]);
    expect((await drift(copy)).repositories[1].missingSources).toEqual(["src/slots.ts"]);
  });

  it("judges a page of the workspace alone as before", async () => {
    await commitFiles(main, { "src/labels.ts": "export const labels = 1;\n" }, "Labels");
    const stamp = git(main, ["rev-parse", "--short=12", "HEAD"]);
    git(main, ["checkout", "-q", "-b", "feature"]);
    await commitFiles(main, { "src/new.ts": "export const fresh = 1;\n" }, "New");
    put(
      join(shop.own, "knowledge", `${TOPIC}.md`),
      `---\ntopic: ${TOPIC}\ntitle: Pickup slots\nsources:\n  ${REPOSITORY}:\n    - src/new.ts\nverified:\n  ${REPOSITORY}:\n    date: 2026-10-01\n    commit: "${stamp}"\n---\n\n## Current truth\n\n## Why\n\n## Where in code\n\n## Common confusions\n\n## Changes\n`,
    );
    const page = await drift();
    expect(page.own).toBe(true);
    expect(page.repositories[0].missingSources).toEqual(["src/new.ts"]);
  });

});

describe("the repository of the page written another way by hand", () => {
  const respell = (name: string): void => {
    const file = join(main, PAGE_PATH);
    writeFileSync(file, readFileSync(file, "utf-8").replace(/^  bakery\/shop-api:/gm, `  ${name}:`));
    commit(main, "Respelled");
  };

  it("is judged as the repository it is, and leaves a fresh page fresh", async () => {
    await firstPull();
    respell("bakery/./shop-api");
    expect(await statusOf()).toBe("fresh");
    await ovens(main);
    expect(await statusOf()).toBe("stale");
  });

  it("is never fresh under the name of a link to it", async () => {
    await firstPull();
    symlinkSync(main, join(shop.install.root, "codebases", "alias"));
    respell("alias");
    const page = await drift();
    expect(page.status).toBe("unverifiable");
    expect(page.repositories[0].reason).toContain("another name");
  });
});

describe("a copy whose disk is not what git would commit", () => {
  const checkedCopy = (): string => {
    check(shop.worktree("first"));
    merge("first");
    return shop.worktree("feature");
  };

  it("is stale when a source was taken out there and not committed, though the default branch holds it", async () => {
    const copy = checkedCopy();
    rmSync(join(copy, "src", "slots.ts"));
    expect(await statusOf(copy)).toBe("stale");
    expect((await entry(copy)).changedSources).toEqual(["src/slots.ts"]);
    expect(await statusOf()).toBe("fresh");
  });

  it("is never fresh when a file outside its sparse checkout was laid there and edited", async () => {
    const copy = checkedCopy();
    git(copy, ["sparse-checkout", "set", "--cone", "docs"]);
    put(join(copy, "src", "slots.ts"), "export const SLOT_MINUTES = 99;\n");
    expect(await statusOf(copy)).not.toBe("fresh");
    expect((await entry(copy)).reason).toContain("src/slots.ts");
  });

  it("is stale when a repository was made inside a named folder", async () => {
    shop.write([{ ...PAGE, facts: [{ says: "The ovens are started by hand.", source: `${REPOSITORY}:src/ovens/` }] }]);
    commit(main, "Page");
    const inner = join(main, "src", "ovens", "wheel");
    mkdirSync(inner);
    git(inner, ["init", "-q", "-b", "main"]);
    await commitFiles(inner, { "tooth.ts": "1\n" }, "Tooth");
    expect(await statusOf(`codebases/${REPOSITORY}`)).toBe("stale");
  });
});

describe("the reading of a source against a tree of the files that is not what the disk holds", () => {
  const read = async (arrange: () => void, path = "src/ovens/"): Promise<{ reason: string; mended?: true } | undefined> => {
    const tree = (await treeOfFiles(main)) as string;
    arrange();
    return (await readSources(main, tree, [path]))?.none.get(path);
  };

  it.each([
    ["holds other content", "src/ovens/start.ts", "src/ovens/", () => writeFileSync(join(main, "src", "ovens", "start.ts"), "export const start = 0;\n")],
    ["lacks a file of the folder that lies on the disk", "src/ovens/stone.ts", "src/ovens/", () => put(join(main, "src", "ovens", "stone.ts"), "1\n")],
    ["holds a file the disk does not", "src/ovens/start.ts", "src/ovens/", () => rmSync(join(main, "src", "ovens", "start.ts"))],
    ["lacks a folder whose files lie on the disk", "src/kilns/fire.ts", "src/kilns/", () => put(join(main, "src", "kilns", "fire.ts"), "1\n")],
    ["holds a file where the disk has a link", "src/ovens/start.ts", "src/ovens/", () => {
      rmSync(join(main, "src", "ovens", "start.ts"));
      symlinkSync("../slots.ts", join(main, "src", "ovens", "start.ts"));
    }],
  ])("names the file, and takes no source off a page, when the tree %s", async (_said, file, path, arrange) => {
    const without = await read(arrange, path);
    expect(without?.reason).toContain(file);
    expect(without?.mended).toBe(true);
  });

  it("names a link where the tree has a file that holds the link's address", async () => {
    put(join(main, "src", "ovens", "now.ts"), "start.ts");
    const without = await read(() => {
      rmSync(join(main, "src", "ovens", "now.ts"));
      symlinkSync("start.ts", join(main, "src", "ovens", "now.ts"));
    });
    expect(without?.reason).toContain("src/ovens/now.ts");
  });

  it("names a link in a folder whose address is another now", async () => {
    symlinkSync("start.ts", join(main, "src", "ovens", "now.ts"));
    const without = await read(() => {
      rmSync(join(main, "src", "ovens", "now.ts"));
      symlinkSync("../slots.ts", join(main, "src", "ovens", "now.ts"));
    });
    expect(without?.reason).toContain("src/ovens/now.ts");
  });

  it("finds nothing where the tree is what the disk holds", async () => {
    symlinkSync("start.ts", join(main, "src", "ovens", "now.ts"));
    expect(await read(() => undefined)).toBeUndefined();
  });
});
