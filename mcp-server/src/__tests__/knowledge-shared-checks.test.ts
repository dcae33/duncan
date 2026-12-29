// checks -> layout -> page -> self-improving/metadata -> utils/files -> config (import.meta); mocked so the suite loads.
jest.mock("../config.js", () => ({ config: {} }));
// Every git command still runs; what was asked is recorded, since a project without the line has to start none.
const asked: string[][] = [];
jest.mock("../utils/own-git.js", () => {
  const real = jest.requireActual("../utils/own-git.js");
  return { ...real, ownGit: (folder: string, args: string[], options: unknown) => (asked.push(args), real.ownGit(folder, args, options)) };
});

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkKnowledge } from "../knowledge/checks";
import { rootsFromProjectsDir } from "../knowledge/layout";
import { parsePage } from "../knowledge/page";
import type { Violation } from "../validation/invariants";
import { commitFiles, git } from "./helpers/knowledge-fixture";
import { PROJECT, REPOSITORY, makeSharedFixture, put, type SharedFixture } from "./helpers/shared-fixture";

/** What validate names on shared pages that two people's changes, or a slip, have broken; invented bakery pages written by hand. */

const RULES = ["knowledge-conflict-marker", "knowledge-statement-twice", "knowledge-record-missing", "knowledge-two-places"];
const FOLDER = `codebases/${REPOSITORY}/docs/project`;

interface Written {
  truth?: string[];
  confusions?: string[];
  why?: string[];
  source?: string;
}

const pageText = (topic: string, { truth = [], confusions = [], why = [], source = "src/slots.ts" }: Written = {}): string => {
  const bullets = (statements: string[]): string => statements.map((statement) => `- ${statement}\n`).join("");
  return `---\ntopic: ${topic}\ntitle: ${topic}\nsources:\n  ${REPOSITORY}:\n    - ${source}\nverified:\n  ${REPOSITORY}:\n    date: 2026-10-01\n    commit: "abcdef1"\n---\n\n## Current truth\n\n${bullets(truth)}\n## Where in code\n\n## Why\n\n${bullets(why)}\n## Common confusions\n\n${bullets(confusions)}\n## Changes\n`;
};
const indexText = (...topics: string[]): string => `# shop-api\n\n## Topics\n\n${topics.map((topic) => `- [${topic}](${topic}.md)\n`).join("")}`;
const CONFLICT = "<<<<<<< HEAD\nten\n=======\nfifteen\n>>>>>>> other";

let shop: SharedFixture;
let main: string;

beforeEach(async () => {
  shop = await makeSharedFixture("knowledge-shared-checks-");
  main = shop.repository;
  rmSync(join(main, "docs"), { recursive: true, force: true });
  asked.length = 0;
}, 60_000);
afterEach(() => shop.cleanup());

const file = (path: string, text: string, top = main): void => put(join(top, "docs", "project", path), text);
const page = (topic: string, written: Written = {}, top = main): void => file(`knowledge/${topic}.md`, pageText(topic, written), top);
const keep = (top = main): void => void git(top, ["add", "-A", "--", "docs"]);
const check = async (copy?: string): Promise<Violation[]> => {
  const roots = rootsFromProjectsDir(join(shop.install.root, "workspaces", "main", "projects"), shop.install.root);
  return checkKnowledge(roots, PROJECT, copy);
};
/** The findings of the four rules, one line each: rule, file below docs/project/, identifier. */
const found = async (copy?: string): Promise<string[]> =>
  (await check(copy)).filter(({ rule }) => RULES.includes(rule)).map(({ rule, artifact, identifier }) => `${rule.replace("knowledge-", "")} ${artifact.replace(`${FOLDER}/`, "")} ${identifier}`);

describe("a conflict marker", () => {
  it("is named in a page, the index, README.md and a decision, with its line", async () => {
    page("slots");
    file("knowledge/INDEX.md", `${indexText("slots")}>>>>>>> other\n`);
    file("README.md", "# Shop\n\n<<<<<<< HEAD\n");
    file("decisions/2026-03-04-counter.md", "# Counter\r\n\r\n||||||| base\r\n>>>>>>>\r\n");
    file("knowledge/slots.md", pageText("slots", { truth: ["One."] }).replace("- One.", CONFLICT));
    keep();
    expect(await found()).toEqual([
      "conflict-marker knowledge/slots.md line 15",
      "conflict-marker knowledge/slots.md line 19",
      "conflict-marker knowledge/INDEX.md line 6",
      "conflict-marker README.md line 3",
      "conflict-marker decisions/2026-03-04-counter.md line 3",
      "conflict-marker decisions/2026-03-04-counter.md line 4",
    ]);
    const [first] = (await check()).filter(({ rule }) => rule === "knowledge-conflict-marker");
    expect(first.message).toContain("Line 15");
    expect(first.message).not.toContain("HEAD");
  });

  it("is not seen in a code block, in an underlined heading or in other runs of signs", async () => {
    file("README.md", `Shop\n=======\n\n\`\`\`\n${CONFLICT}\n\`\`\`\n\n~~~~\n\`\`\`\n<<<<<<< HEAD\n~~~~\n\n<<<<<<<<\n<<<<<<<x\n >>>>>>> quoted\n`);
    keep();
    expect(await found()).toEqual([]);
  });

  it("is named after a code block that nothing closes", async () => {
    file("README.md", "```\n<<<<<<< HEAD\n");
    keep();
    expect(await found()).toEqual(["conflict-marker README.md line 2"]);
  });
});

describe("a statement on two shared pages", () => {
  it("is named once for each pair, at the later page by name, however it is written", async () => {
    page("counter", { confusions: ["Orders are paid at the counter (src/slots.ts)"] });
    page("opening", { truth: ["The shop opens at seven."] });
    page("payment", { truth: ["The shop opens at seven!", "orders are paid at the counter."] });
    page("till", { truth: ["Orders are paid at the  counter. ([till](../decisions/till.md))"] });
    file("decisions/till.md", "# Till\n");
    file("knowledge/INDEX.md", indexText("counter", "opening", "payment", "till"));
    keep();
    expect(await found()).toEqual([
      "statement-twice knowledge/payment.md line 15",
      "statement-twice knowledge/payment.md line 16",
      "statement-twice knowledge/till.md line 15",
      "statement-twice knowledge/till.md line 15",
    ]);
    const messages = (await check()).map(({ message }) => message).join("\n");
    expect(messages).toContain('on the page "counter"');
    expect(messages).not.toContain("counter.");
  });

  it("is none where nothing is left without the source, or both stand on one page", async () => {
    page("one", { truth: ["(src/slots.ts)", "Bread is baked at night.", "Bread is baked at night."] });
    page("two", { truth: ["(src/ovens/start.ts)"] });
    file("knowledge/INDEX.md", indexText("one", "two"));
    keep();
    expect(await found()).toEqual([]);
  });
});

describe("a link to what the repository does not hold", () => {
  const index = (...more: string[]): void => file("knowledge/INDEX.md", `${indexText("slots")}${more.join("\n")}\n`);

  it("is named on a page and in the index, by its path alone", async () => {
    page("slots", { why: ["[Gone](../decisions/gone.md#why)", "[Out](../../../../elsewhere/notes.md)", "[Code](../../../src/none.ts)"] });
    index("[Missing](missing.md)");
    keep();
    expect(await found()).toEqual([
      "record-missing knowledge/slots.md line 20: ../decisions/gone.md",
      "record-missing knowledge/slots.md line 21: ../../../../elsewhere/notes.md",
      "record-missing knowledge/slots.md line 22: ../../../src/none.ts",
      "record-missing knowledge/INDEX.md line 6: missing.md",
    ]);
    const messages = (await check()).map(({ message }) => message);
    expect(messages.filter((message) => message.includes("leaves the repository"))).toEqual([expect.stringContaining("Line 21")]);
    expect(messages.join(" ")).not.toContain("Gone");
  });

  it("is named when its address stands apart, behind a sign of a list or a quote", async () => {
    page("slots", { truth: ["[a]: ./one.md", "1. [b]: ./two.md", "> [c]: ./three.md"] });
    index();
    keep();
    const messages = (await check()).filter(({ rule }) => rule === "knowledge-record-missing").map(({ message }) => message);
    expect(messages).toHaveLength(3);
  });

  it("is none for a web address, a place on the page, a link in code, a kept file, a folder or a file of the code", async () => {
    page("slots", {
      why: [
        "[Web](https://example.com/a.md) and [mail](mailto:a@example.com) and [here](#why)",
        "Write `[Gone](../decisions/gone.md)` so",
        "[Counter](../decisions/the%20counter.md?plain=1) [folder](../decisions/) [code](../../../src/slots.ts) [readme](../README.md)",
      ],
    });
    file("README.md", "```\n[Gone](gone.md)\n```\n");
    file("decisions/the counter.md", "# Counter\n");
    index("```", "[Gone](gone.md)", "```");
    keep();
    expect(await found()).toEqual([]);
  });

  it("names a file on the disk that git does not keep, and no longer once it is staged", async () => {
    page("slots", { why: ["[Counter](../decisions/counter.md)"] });
    index();
    keep();
    file("decisions/counter.md", "# Counter\n");
    expect(await found()).toEqual(["record-missing knowledge/slots.md line 20: ../decisions/counter.md"]);
    keep();
    expect(await found()).toEqual([]);
  });

  it("says once that the links were not checked where git cannot be asked", async () => {
    page("slots", { why: ["[Gone](../decisions/gone.md)", "[Also](../decisions/also.md)"] });
    index("[Missing](missing.md)");
    writeFileSync(join(main, ".git", "index"), "no index");
    const findings = (await check()).filter(({ rule }) => rule === "knowledge-record-missing");
    expect(findings).toEqual([expect.objectContaining({ identifier: "links", message: expect.stringContaining("not checked") })]);
  });

  it("asks git once for the files it keeps and starts nothing else", async () => {
    page("slots", { why: ["[Gone](../decisions/gone.md)"] });
    page("other", { why: ["[Gone](../decisions/gone.md)"] });
    index("[Missing](missing.md)");
    keep();
    asked.length = 0;
    await check();
    expect(asked.map((args) => args.filter((word) => word === "ls-files"))).toEqual([["ls-files"]]);
  });

  it("does not fail on a file that cannot be read or a link that cannot be decoded", async () => {
    page("slots", { why: ["[Odd](%E0%A4%A)"] });
    index();
    mkdirSync(join(main, "docs", "project", "decisions", "folder.md"), { recursive: true });
    file("README.md", "\u0000\u0001<<<<<<< x\n");
    keep();
    expect(await found()).toEqual(["record-missing knowledge/slots.md line 20: %E0%A4%A"]);
  });
});

describe("a name in both places", () => {
  it("is named at the workspace's page and decision, which are passed over", async () => {
    page("slots");
    file("knowledge/INDEX.md", indexText("slots"));
    file("decisions/2026-03-04-counter.md", "# Counter\n");
    keep();
    put(join(shop.own, "knowledge", "slots.md"), pageText("slots"));
    put(join(shop.own, "knowledge", "INDEX.md"), indexText("slots"));
    put(join(shop.own, "decisions", "2026-03-04-counter.md"), "# Counter\n");
    put(join(shop.own, "decisions", "2026-03-05-ovens.md"), "# Ovens\n");
    expect(await found()).toEqual([
      "two-places workspaces/main/projects/bakery-shop/knowledge/slots.md slots.md",
      "two-places workspaces/main/projects/bakery-shop/decisions/2026-03-04-counter.md 2026-03-04-counter.md",
    ]);
  });
});

describe("a working copy that is given", () => {
  it("has its own faults named, and the clone's without it", async () => {
    const copy = shop.worktree("feature");
    file("README.md", "<<<<<<< in-the-copy\n", copy);
    keep(copy);
    file("knowledge/INDEX.md", ">>>>>>> in-the-clone\n");
    keep();
    expect(await found()).toEqual(["conflict-marker knowledge/INDEX.md line 1"]);
    expect(await found("codebases/bakery/.worktrees/feature/shop-api")).toEqual(["conflict-marker codebases/bakery/.worktrees/feature/shop-api/docs/project/README.md line 1"]);
  });

  it("names a source that neither it nor the main branch holds, and none that only one of them holds", async () => {
    const copy = shop.worktree("feature");
    await commitFiles(copy, { "src/branch.ts": "export const branch = 1;\n" }, "Branch");
    await commitFiles(main, { "src/later.ts": "export const later = 1;\n" }, "Later");
    page("gone", { source: "src/none.ts" }, copy);
    page("new", { source: "src/branch.ts" }, copy);
    page("behind", { source: "src/later.ts" }, copy);
    file("knowledge/INDEX.md", indexText("behind", "gone", "new"), copy);
    keep(copy);
    const missing = (await check(copy)).filter(({ rule }) => rule === "knowledge-source-missing");
    expect(missing.map(({ identifier }) => identifier)).toEqual([`${REPOSITORY}:src/none.ts`]);
  });

  it("is taken by the command validate", () => {
    const copy = shop.worktree("feature");
    file("README.md", "<<<<<<< x\n", copy);
    const { status, answer } = shop.run("validate", { project: PROJECT, copy });
    expect(status).toBe(0);
    expect(answer.violations.map(({ rule }: Violation) => rule)).toContain("knowledge-conflict-marker");
    expect(shop.run("validate", { project: PROJECT }).answer.violations).toEqual([]);
  });
});

describe("a project without the line", () => {
  it("is given none of these findings and starts no process", async () => {
    writeFileSync(join(shop.own, "project.md"), "# bakery-shop\n");
    const own = (path: string, text: string): void => put(join(shop.own, path), text);
    own("knowledge/slots.md", pageText("slots", { truth: ["Same."], why: ["[Gone](../decisions/gone.md)"] }).replace("## Changes\n", `## Changes\n\n${CONFLICT}\n`));
    own("knowledge/till.md", pageText("till", { truth: ["Same."] }));
    own("knowledge/INDEX.md", `${indexText("slots", "till")}>>>>>>> x\n`);
    page("slots");
    asked.length = 0;
    expect(await found()).toEqual([]);
    expect(asked).toEqual([]);
  });
});

it("reads a source of the shared repository in the copy however the page spells its name", async () => {
  const copy = shop.worktree("feature");
  await commitFiles(copy, { "src/branch.ts": "export const branch = 1;\n" }, "Branch");
  file("knowledge/new.md", pageText("new", { source: "src/branch.ts" }).replace(/^  bakery\/shop-api:/gm, "  ./bakery/shop-api:"), copy);
  file("knowledge/INDEX.md", indexText("new"), copy);
  keep(copy);
  expect((await check(copy)).filter(({ rule }) => rule === "knowledge-source-missing")).toEqual([]);
});

describe("the fingerprint of a shared page", () => {
  const stamps = async (): Promise<string[]> => (await check()).filter(({ rule }) => rule === "knowledge-stamp-invalid").map(({ identifier, message }) => `${identifier}: ${message}`);
  const withCode = (line: string): void => file("knowledge/slots.md", pageText("slots").replace('    commit: "abcdef1"\n', `    commit: "abcdef1"\n${line}`));

  it.each([
    ["no fingerprint", "", "no fingerprint"],
    ["one of another form", "    code: seen\n", "not a fingerprint"],
    ["a number", "    code: 123456789012\n", "not a fingerprint"],
    ["one part more than there are sources", "    code: 0123456789ab-0123456789ab\n", "2 parts"],
  ])("is named when it is %s", async (_said, line, said) => {
    withCode(line);
    const found = await stamps();
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(said);
  });

  it.each(["\n      - seen", "\n      seen: 1", " 1234567"])("is named on a page without sources when its code is%s", async (code) => {
    file("knowledge/slots.md", pageText("slots").replace("    - src/slots.ts\n", "").replace(`  ${REPOSITORY}:\n`, `  ${REPOSITORY}: []\n`).replace('    commit: "abcdef1"\n', `    commit: "abcdef1"\n    code:${code}\n`));
    const found = await stamps();
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("not a fingerprint");
  });

  it("says nothing of a sound one", async () => {
    withCode("    code: 0123456789ab\n");
    expect(await stamps()).toEqual([]);
  });

  it("is named under another repository, which takes none", async () => {
    file("knowledge/slots.md", pageText("slots").replace("sources:\n", "sources:\n  bakery/till:\n    - src/pay.ts\n").replace('    commit: "abcdef1"\n', '    commit: "abcdef1"\n    code: 0123456789ab\n  bakery/till:\n    date: 2026-10-01\n    commit: "abcdef1"\n    code: 0123456789ab\n'));
    const found = await stamps();
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("bakery/till");
  });

  it("is handed on by the page reader for a shared page alone", () => {
    const text = pageText("slots").replace('    commit: "abcdef1"\n', '    commit: "abcdef1"\n    code: 0123456789ab\n');
    expect(parsePage(text, "slots").page.verified[REPOSITORY]).toEqual({ date: "2026-10-01", commit: "abcdef1" });
    expect(parsePage(text, "slots", true).page.verified[REPOSITORY].code).toBe("0123456789ab");
  });

  it("is not looked for on a page of the workspace", async () => {
    put(join(shop.own, "knowledge", "slots.md"), pageText("slots"));
    expect(await stamps()).toEqual([]);
  });
});

describe("a page in a folder below docs/project/knowledge/", () => {
  it("is named by validate, at any depth", async () => {
    page("slots");
    file("knowledge/INDEX.md", indexText("slots"));
    file("knowledge/counter/collecting.md", pageText("collecting"));
    file("knowledge/counter/late/fees.md", "no head\n");
    file("knowledge/pictures/oven.txt", "no page\n");
    keep();
    const named = (await check()).filter(({ rule }) => rule === "knowledge-page-in-folder").map(({ artifact }) => artifact.replace(`${FOLDER}/`, ""));
    expect(named).toEqual(["knowledge/counter/collecting.md", "knowledge/counter/late/fees.md"]);
  });
});
