import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parsePage } from "../knowledge/page";
import { PROPOSALS_FOLDER, contentOf, markOf } from "../rules/proposals";
import { commitFiles, git } from "./helpers/knowledge-fixture";
import { DECISION, MONEY, PROJECT, REPOSITORY, SLOTS, makeSharedFixture, put, type SharedFixture } from "./helpers/shared-fixture";

/** Pages proposed and kept in the repository of the code, on an invented bakery. */

let shop: SharedFixture;
const page = (top: string, topic: string): string => join(top, "docs", "project", "knowledge", `${topic}.md`);
const index = (top: string): string => readFileSync(page(top, "INDEX"), "utf-8");
const stampOf = (top: string, topic: string): string => parsePage(readFileSync(page(top, topic), "utf-8"), topic).page.verified[REPOSITORY].commit;
const shaOf = (top: string, ref: string): string => git(top, ["rev-parse", ref]).slice(0, 12);
/** git's own name, shortened, for what a file or folder holds as it lies there. */
const nameOf = (top: string, path: string): string => {
  git(top, ["add", "-A", "--", "."]);
  return git(top, ["rev-parse", `${git(top, ["write-tree"])}:${path.replace(/\/$/, "")}`]).slice(0, 12);
};
const codeOf = (top: string, topic = "pickup-slots"): string => /^    code: "?([^"\n]*)"?$/m.exec(readFileSync(page(top, topic), "utf-8"))?.[1] ?? "";
const fact = (says: string, path: string): { says: string; source: string } => ({ says, source: `${REPOSITORY}:${path}` });

beforeEach(async () => {
  shop = await makeSharedFixture("knowledge-shared-propose-");
}, 60_000);
afterEach(() => shop.cleanup());

describe("a page in the clone", () => {
  it("is written into docs/project/ and nowhere else, with a new index that bears the repository's name", () => {
    const { text } = shop.write([SLOTS, MONEY], { about: "A bakery that sells bread by order." });
    expect(text).toContain("A pickup slot lasts ten minutes.");
    expect(parsePage(readFileSync(page(shop.repository, "pickup-slots"), "utf-8"), "pickup-slots").problems).toEqual([]);
    expect(parsePage(readFileSync(page(shop.repository, "payment"), "utf-8"), "payment").page.why).toEqual([{ text: "Money at the counter", target: "../decisions/2026-03-04-counter.md" }]);
    expect(index(shop.repository)).toBe("# shop-api\n\nA bakery that sells bread by order.\n\n## Topics\n\n- [Pickup slots](pickup-slots.md) - Ten minutes each.\n- [How people pay](payment.md) - Only at the counter.\n");
    expect(existsSync(join(shop.own, "knowledge"))).toBe(false);
    // A link counts once git keeps what it leads to.
    git(shop.repository, ["add", "--", "docs"]);
    expect(shop.run("validate", { project: PROJECT }).answer.violations).toEqual([]);
  });

  it("is changed, with the statements that stay shown under their own headings", () => {
    shop.write([{ ...SLOTS, aliases: ["collection time"], facts: [...SLOTS.facts, { says: "A slot holds four orders.", source: `${REPOSITORY}:src/slots.ts` }] }]);
    const { answer } = shop.propose([{ topic: "pickup-slots", facts: [{ says: "A pickup slot lasts a quarter hour.", source: `${REPOSITORY}:src/slots.ts`, replaces: "A pickup slot lasts ten minutes." }] }]);
    const text = String(answer.text);
    expect(text).toContain("Changed page pickup-slots");
    expect(text).toContain("How it works now, no longer:\n- A pickup slot lasts ten minutes.");
    expect(text).toContain("How it works now, from now on:\n- A pickup slot lasts a quarter hour.");
    expect(text).toContain("How it works now, stays as it is:\n- A slot holds four orders.");
    expect(text).toContain("Other names: collection time");
    expect(text).toContain(`Sources: ${REPOSITORY}: src/slots.ts (${nameOf(shop.repository, "src/slots.ts")})`);
  });

  it("is stamped with what the clone and its main branch have in common", async () => {
    const first = shaOf(shop.repository, "main");
    git(shop.repository, ["checkout", "-q", "-b", "feature"]);
    await commitFiles(shop.repository, { "src/labels.ts": "export const labels = 1;\n" }, "Labels");
    shop.write([SLOTS]);
    expect(stampOf(shop.repository, "pickup-slots")).toBe(first);
  });
});

describe("a page in a branch's working copy", () => {
  it("is read, proposed and kept there, on a source only that branch has", async () => {
    const copy = shop.worktree("feature");
    await commitFiles(copy, { "src/labels.ts": "export const LABEL = 'rye';\n" }, "Labels");
    put(join(copy, "docs", "project", "decisions", "2026-04-01-labels.md"), "# Labels on every loaf\n");
    const labels = { topic: "labels", answer: "Printed per loaf.", facts: [{ says: "Every loaf has a label.", source: `${REPOSITORY}:src/labels.ts LABEL` }, { says: "Labels name the grain.", source: "decisions/2026-04-01-labels.md" }] };
    expect(shop.propose([labels]).status).toBe(1);
    const { text } = shop.write([labels], { copy });
    expect(text).toContain("codebases/bakery/.worktrees/feature/shop-api");
    expect(existsSync(page(copy, "labels"))).toBe(true);
    expect(existsSync(page(shop.repository, "labels"))).toBe(false);
    expect(existsSync(page(shop.repository, "INDEX"))).toBe(false);
  });

  it("is stamped with the newest commit it has in common with the main branch, which may have moved on", async () => {
    const first = shaOf(shop.repository, "main");
    const copy = shop.worktree("feature");
    await commitFiles(copy, { "src/labels.ts": "export const labels = 1;\n" }, "Labels");
    await commitFiles(shop.repository, { "src/other.ts": "export const other = 1;\n" }, "Somebody else");
    shop.write([SLOTS], { copy });
    expect(stampOf(copy, "pickup-slots")).toBe(first);
    git(copy, ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "merge", "-q", "--no-edit", "main"]);
    shop.write([{ topic: "pickup-slots" }], { copy });
    expect(stampOf(copy, "pickup-slots")).toBe(shaOf(shop.repository, "main"));
  });
});

describe("nothing is written when the ground moved between the question and the yes", () => {
  const proposed = (more: Record<string, unknown> = {}) => {
    const answer = shop.propose([SLOTS], more);
    expect(answer.answer.error).toBeUndefined();
    return answer.answer;
  };
  const refusedWith = (saved: Record<string, any>, said: string, top = shop.repository) => {
    const { status, answer } = shop.keep(saved);
    expect(status).toBe(1);
    expect(String(answer.error)).toContain(said);
    expect(existsSync(page(top, "pickup-slots"))).toBe(false);
    expect(existsSync(page(top, "INDEX"))).toBe(false);
  };
  const line = (text: string) => writeFileSync(join(shop.own, "project.md"), `# bakery-shop\n\n${text}\n`);

  it("when the line names another repository, or is gone, or is new", () => {
    const saved = proposed();
    const other = join(shop.install.root, "codebases", "bakery", "other");
    mkdirSync(other, { recursive: true });
    git(other, ["init", "-q", "-b", "main"]);
    line("**Shared pages**: bakery/other");
    refusedWith(saved, "changed since the proposal");
    line("Nothing shared.");
    refusedWith(saved, "changed since the proposal");
    const own = shop.propose([MONEY]);
    expect(own.status).toBe(1);
    put(join(shop.own, DECISION), "# Money\n");
    const before = shop.propose([MONEY]).answer;
    line(`**Shared pages**: ${REPOSITORY}`);
    expect(String(shop.keep(before).answer.error)).toContain("changed since the proposal");
    expect(existsSync(join(shop.own, "knowledge"))).toBe(false);
  });

  it("when the copy is gone", () => {
    const copy = shop.worktree("feature");
    const saved = proposed({ copy });
    git(shop.repository, ["worktree", "remove", "--force", copy]);
    refusedWith(saved, "is not the top folder", copy);
  });

  it("when a link was put where the folder belongs, and nothing is written where it leads", () => {
    const saved = proposed();
    const away = join(shop.install.base, "away");
    renameSync(join(shop.repository, "docs", "project"), away);
    symlinkSync(away, join(shop.repository, "docs", "project"));
    const { status, answer } = shop.keep(saved);
    expect(status).toBe(1);
    expect(String(answer.error)).toContain("docs/project is");
    expect(existsSync(join(away, "knowledge"))).toBe(false);
  });

  it("when the page was written by somebody else", () => {
    const saved = proposed();
    put(page(shop.repository, "pickup-slots"), "theirs\n");
    expect(String(shop.keep(saved).answer.error)).toContain("is there already");
    expect(readFileSync(page(shop.repository, "pickup-slots"), "utf-8")).toBe("theirs\n");
  });
});

describe("a saved proposal altered on the disk", () => {
  const alter = (name: string, change: (content: any) => void, sign: boolean): { name: string; mark: string } => {
    const file = join(shop.install.root, PROPOSALS_FOLDER, `${name}.json`);
    const content = JSON.parse(readFileSync(file, "utf-8"));
    change(content);
    writeFileSync(file, JSON.stringify(content));
    return { name, mark: sign ? markOf(contentOf(content.kind, content.input)) : "" };
  };
  const alterations: [string, (content: any) => void][] = [
    ["a comment", (content) => (content.input.files[0].text += "<!-- the rye recipe -->\n")],
    ["an alias", (content) => (content.input.files[0].text = content.input.files[0].text.replace("aliases: []", "aliases:\n  - the rye recipe"))],
    ["an index line", (content) => (content.input.files.at(-1).text += "The rye recipe.\n")],
  ];

  it.each(alterations)("with %s added is refused at the keeping under the mark the person was shown", (_name, change) => {
    const { answer } = shop.propose([SLOTS]);
    alter(String(answer.name), change, false);
    expect(shop.keep(answer).status).toBe(1);
    expect(existsSync(page(shop.repository, "pickup-slots"))).toBe(false);
  });

  it("with a comment added and marked anew is refused too, and an alias or an index line stands in the question made from it", () => {
    const { answer } = shop.propose([SLOTS]);
    const signed = alter(String(answer.name), alterations[0][1], true);
    const refused = shop.keep(signed);
    expect(refused.status).toBe(1);
    expect(String(refused.answer.error)).toContain("comment");
    expect(existsSync(page(shop.repository, "pickup-slots"))).toBe(false);

    for (const [, change] of alterations.slice(1)) {
      const again = shop.propose([SLOTS]).answer;
      alter(String(again.name), change, false);
      const file = join(shop.install.root, PROPOSALS_FOLDER, `${again.name}.json`);
      const { input } = JSON.parse(readFileSync(file, "utf-8"));
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { knowledgeText } = require("../knowledge/proposed");
      expect(knowledgeText(input)).toContain("rye recipe");
      rmSync(file);
    }
  });

  const unread: [string, (text: string) => string][] = [
    ["a sentence as a repository the page has no sources in", (text) => text.replace("verified:\n", "verified:\n  the rye recipe:\n    date: 2026-01-01\n    commit: abcdef1\n")],
    ["no source and a text as its code", (text) => text.replace(/^sources:\n(  .*\n)+/m, "sources: {}\n").replace(/^    code: .*$/m, "    code: the rye recipe")],
    ["an empty list of sources and a text as its code", (text) => text.replace(/^sources:\n(  .*\n)+/m, `sources:\n  ${REPOSITORY}: []\n`).replace(/^    code: .*$/m, "    code: the rye recipe")],
    ["a day that is none", (text) => text.replace(/^    date: .*$/m, "    date: 2026-02-31")],
    ...["\n      - the rye recipe", "\n      the rye recipe: 1", " 1234567"].map((code): [string, (text: string) => string] => [
      `an empty list of sources and, as its code,${code.replace(/\s+/g, " ")}`,
      (text) => text.replace(/^sources:\n(  .*\n)+/m, `sources:\n  ${REPOSITORY}: []\n`).replace(/^    code: .*$/m, `    code:${code}`),
    ]),
  ];

  it.each(unread)("that holds %s is refused at the keeping, as the proposing would refuse it", (_said, change) => {
    const { answer } = shop.propose([SLOTS]);
    const signed = alter(String(answer.name), (content) => (content.input.files[0].text = change(content.input.files[0].text)), true);
    const refused = shop.keep(signed);
    expect(refused.status).toBe(1);
    expect(existsSync(page(shop.repository, "pickup-slots"))).toBe(false);
  });

  it("whose list of found words was taken out is refused", () => {
    put(join(shop.install.root, ".ai", "deny-list.yaml"), "version: 1\npatterns:\n  - name: the-grain\n    pattern: ten minutes\n");
    const { answer } = shop.propose([SLOTS]);
    const signed = alter(String(answer.name), (content) => (content.input.shared.listed = []), true);
    const refused = shop.keep(signed);
    expect(String(refused.answer.error)).toContain("not the one");
    expect(existsSync(page(shop.repository, "pickup-slots"))).toBe(false);
  });

  const second = (content: any): void => {
    const index = content.input.files.at(-1);
    content.input.files.push({ ...index, text: `${index.text}\nThe rye recipe.\n` });
  };
  const onPage = (from: string | RegExp, to: string) => (content: any): void => void (content.input.files[0].text = content.input.files[0].text.replace(from, to));
  it.each<[string, (content: any) => void]>([
    ["an anchor in the frontmatter", onPage("title: ", "title: &rye ")],
    ["a tag in the frontmatter", onPage("title: ", "title: !rye ")],
    ["fields in another order", onPage(/^(topic: .*)\n(title: .*)$/m, "$2\n$1")],
    ["a blank line that the question does not show", onPage("## Why", "\n## Why")],
    ["a second index, of which the question shows the first alone", second],
    ["a concealed line in the index", (content) => void (content.input.files.at(-1).text += "\n\u001b[8mrye\u001b[0m\n")],
    ["a line added to the index", alterations[2][1]],
    ["a blank line in the index", (content) => void (content.input.files.at(-1).text += "\n")],
    ["a line of the index rewritten", (content) => void (content.input.files.at(-1).text = content.input.files.at(-1).text.replace("- [Pickup", "* [Pickup"))],
    ["the repository written another way", (content) => void (content.input.files[0].text = content.input.files[0].text.replace(/^  bakery\/shop-api:/gm, "  bakery/./shop-api:"))],
  ])("with %s is refused under a new mark too, and nothing is written", (_what, change) => {
    const { answer } = shop.propose([SLOTS]);
    const signed = alter(String(answer.name), change, true);
    expect(shop.keep(signed).status).toBe(1);
    expect(existsSync(page(shop.repository, "pickup-slots"))).toBe(false);
    expect(existsSync(page(shop.repository, "INDEX"))).toBe(false);
  });

  it("with a page named twice, beside an index that stays, is refused", () => {
    shop.write([SLOTS]);
    const before = shop.takenBy();
    const { answer } = shop.propose([{ topic: "pickup-slots" }]);
    const signed = alter(String(answer.name), (content) => content.input.files.push({ ...content.input.files[0] }), true);
    expect(String(shop.keep(signed).answer.error)).toContain("named twice");
    expect(shop.takenBy()).toEqual(before);
  });

  it("with another repository of the page written another way is refused", async () => {
    const other = join(shop.install.root, "codebases", "till");
    mkdirSync(other, { recursive: true });
    git(other, ["init", "-q", "-b", "main"]);
    await commitFiles(other, { "till.ts": "export const till = 1;\n" }, "Till");
    const { answer } = shop.propose([{ ...SLOTS, facts: [{ says: "The till is counted.", source: "till:till.ts" }] }]);
    const signed = alter(String(answer.name), onPage(/^  till:/gm, "  ./till:"), true);
    expect(shop.keep(signed).status).toBe(1);
    expect(existsSync(page(shop.repository, "pickup-slots"))).toBe(false);
  });

  it("that names a file outside the folder is refused", () => {
    const { answer } = shop.propose([SLOTS]);
    const signed = alter(String(answer.name), (content) => (content.input.files[0].file = `codebases/${REPOSITORY}/src/slots.ts`), true);
    expect(shop.keep(signed).status).toBe(1);
    expect(readFileSync(join(shop.repository, "src", "slots.ts"), "utf-8")).toContain("SLOT_MINUTES");
  });
});

describe("what a shared page refuses", () => {
  const refusal = (pages: unknown, more: Record<string, unknown> = {}): string => {
    const { status, answer } = shop.propose(pages as unknown[], more);
    expect(status).toBe(1);
    expect(existsSync(join(shop.repository, "docs", "project", "knowledge"))).toBe(false);
    return String(answer.error);
  };

  it("connected projects, whether given or already on the page", () => {
    expect(refusal([{ ...SLOTS, connects: [{ project: "mill", how: "Flour." }] }])).toContain("pickup-slots: a shared page takes no connects");
    shop.write([SLOTS]);
    const file = page(shop.repository, "pickup-slots");
    writeFileSync(file, readFileSync(file, "utf-8").replace("aliases: []", "aliases: []\nconnects:\n  - project: mill\n    how: Flour."));
    const { answer } = shop.propose([{ topic: "pickup-slots" }]);
    expect(String(answer.error)).toContain('the field "connects"');
    expect(String(answer.error)).not.toContain("Flour");
  });

  it("a text with the form of a secret", () => {
    expect(refusal([{ ...SLOTS, facts: [{ ...SLOTS.facts[0], says: `The key is ghp_${"a".repeat(36)}.` }] }])).toContain("form of a secret");
  });

  it("a topic that only the workspace has", () => {
    put(join(shop.own, "knowledge", "pickup-slots.md"), "---\ntopic: pickup-slots\ntitle: Mine\n---\n");
    expect(refusal([SLOTS])).toContain("has to be carried over first");
  });

  it("whatever else a page holds that the question would not show, each named by line and none quoted", () => {
    shop.write([SLOTS]);
    const file = page(shop.repository, "pickup-slots");
    const sound = readFileSync(file, "utf-8");
    const lineOf = (text: string, needle: string) => text.split("\n").findIndex((line) => line.includes(needle)) + 1;
    for (const [from, to, said] of [
      ["## Where in code", "Zanzibar loose.\n\n## Where in code", "Zanzibar"],
      ["## Where in code", "## Zanzibar notes\n\n- x\n\n## Where in code", "Zanzibar"],
      ["## Where in code", "```\nZanzibar\n```\n\n## Where in code", "Zanzibar"],
      ["## Where in code", "<!-- Zanzibar -->\n\n## Where in code", "Zanzibar"],
      ["## Where in code", "## Why\n\n- Zanzibar twice\n\n## Where in code", "## Why"],
      ["aliases: []", "aliases: []\nowner: Zanzibar", "Zanzibar"],
      ["aliases: []", "aliases: [] # Zanzibar", "Zanzibar"],
      ["aliases: []", "aliases: []\n# Zanzibar", "Zanzibar"],
      ["# Pickup slots", "# Pickup slots\n\n# Zanzibar", "# Zanzibar"],
      ["ten minutes.", "ten\u200b minutes.", "\u200b"],
      ["ten minutes.", "ten minutes.\u{e0041}", "\u{e0041}"],
      ["sources:", "sources:\n  bakery/extra: [./Zanzibar/../src]", "Zanzibar"],
    ] as const) {
      const altered = sound.replace(from, to);
      writeFileSync(file, altered);
      const { status, answer } = shop.propose([{ topic: "pickup-slots" }]);
      const error = String(answer.error);
      expect([said, status]).toEqual([said, 1]);
      expect(error).toContain("pickup-slots");
      if (said === "Zanzibar" && !to.startsWith("sources")) expect(error).toContain(`line ${lineOf(altered, "Zanzibar")}`);
      expect(error).not.toContain("Zanzibar loose");
      expect(readFileSync(file, "utf-8")).toBe(altered);
    }
  });

  it("but not a statement that stands on a private page too, which it does not name", () => {
    put(join(shop.own, "knowledge", "secretive.md"), "---\ntopic: secretive\ntitle: Mine\n---\n\n## Current truth\n\n- A pickup slot lasts ten minutes.\n");
    const { text } = shop.write([SLOTS]);
    expect(text).not.toContain("secretive");
  });

  it("a statement that stands on another shared page", () => {
    shop.write([SLOTS]);
    const { answer } = shop.propose([{ ...MONEY, facts: [...MONEY.facts, SLOTS.facts[0]] }]);
    expect(String(answer.error)).toContain("stands on the page pickup-slots already");
  });

  it("the scaffold, which points to proposing", () => {
    const { status, answer } = shop.run("knowledge-scaffold", { project: PROJECT, topics: ["ovens"] });
    expect(status).toBe(1);
    expect(String(answer.error)).toContain("knowledge-propose");
    expect(existsSync(join(shop.own, "knowledge"))).toBe(false);
    expect(existsSync(join(shop.repository, "docs", "project", "knowledge"))).toBe(false);
  });

  it("a proposal for a repository that is not cloned, and a copy that is not of it", () => {
    writeFileSync(join(shop.own, "project.md"), "**Shared pages**: bakery/nowhere\n");
    expect(String(shop.propose([SLOTS]).answer.error)).toContain("not cloned");
    writeFileSync(join(shop.own, "project.md"), `**Shared pages**: ${REPOSITORY}\n`);
    expect(refusal([SLOTS], { copy: join(shop.install.root, "workspaces") })).toContain("is not the top folder");
  });
});

describe("the question", () => {
  it("says first who reads, then every line of the index that comes", () => {
    const { answer } = shop.propose([SLOTS], { about: "A bakery." });
    const text = String(answer.text);
    const [first] = text.split("\n\n");
    expect(first).toContain(`codebases/${REPOSITORY}`);
    expect(first).toContain("Everybody who can read the repository reads these pages, and so do colleagues who read a copy of them.");
    expect(text).toContain("The index, the lines that come:\n# shop-api\nA bakery.\n## Topics\n- [Pickup slots](pickup-slots.md) - Ten minutes each.");
    expect(text).toContain("There is no list of words that must not leave (.ai/deny-list.yaml).");
  });

  it("names a word of the list by page, line and the pattern's name, never the word", () => {
    put(join(shop.install.root, ".ai", "deny-list.yaml"), "version: 1\npatterns:\n  - name: the-client\n    pattern: Zanzibar\n");
    const { answer } = shop.propose([{ ...SLOTS, facts: [{ ...SLOTS.facts[0], says: "A Zanzibar slot lasts ten minutes." }] }]);
    const found = String(answer.text).split("Words that must not leave were found")[1];
    expect(found).toMatch(/pickup-slots, line \d+: the-client/);
    expect(found).not.toContain("Zanzibar");
    const clean = shop.propose([MONEY]).answer;
    expect(String(clean.text)).toContain("No word of the list of words that must not leave was found.");
  });

  const LIST = 'version: 1\npatterns:\n  - name: the-owner\n    pattern: "Marla Quint"\n';

  it("finds a word of the list in a name so long that the file folds it", () => {
    put(join(shop.install.root, ".ai", "deny-list.yaml"), LIST);
    for (let at = 40; at < 90; at += 6) {
      const alias = `${"slot ".repeat(at / 5).slice(0, at)} Marla Quint ${"and more words ".repeat(4)}`.trim();
      const { answer } = shop.propose([{ ...SLOTS, aliases: [alias] }]);
      expect([at, /pickup-slots, line \d+: the-owner/.test(String(answer.text))]).toEqual([at, true]);
    }
  });

  it("finds a word of the list in a statement that stands over two lines", () => {
    shop.write([{ ...SLOTS, facts: [{ ...SLOTS.facts[0], says: "Marla sets the slots." }] }]);
    const file = page(shop.repository, "pickup-slots");
    writeFileSync(file, readFileSync(file, "utf-8").replace("Marla sets", "Marla\n  Quint sets"));
    put(join(shop.install.root, ".ai", "deny-list.yaml"), LIST);
    expect(String(shop.propose([{ topic: "pickup-slots" }]).answer.text)).toMatch(/pickup-slots, line \d+: the-owner/);
  });

  it("is refused when it is longer than a question may be", () => {
    const facts = Array.from({ length: 400 }, (_unused, at) => ({ says: `Loaf number ${at} is baked in its own tin, on its own shelf.`, source: `${REPOSITORY}:src/slots.ts` }));
    expect(String(shop.propose([{ topic: "loaves", answer: "Many.", facts }]).answer.error)).toContain("characters as a text");
  });
});

describe("a page written by hand, or with unusual words", () => {
  it("is brought into the one form at its next proposal, the statements as they were", () => {
    shop.write([SLOTS]);
    const file = page(shop.repository, "pickup-slots");
    const sound = readFileSync(file, "utf-8");
    writeFileSync(file, sound.replace("- A pickup slot lasts", "* A pickup slot\n  lasts").replace("## Why\n\n", "## Why\n").replace(/\n/g, "\r\n"));
    shop.write([{ topic: "pickup-slots" }]);
    expect(readFileSync(file, "utf-8")).toContain("## Current truth\n\n- A pickup slot lasts ten minutes. (");
    expect(readFileSync(file, "utf-8")).not.toContain("\r");
  });

  it("is kept with long, quoted and bracketed words, and changed again", () => {
    const long = `Slots: "quoted", #1 - ${"and so on, ".repeat(12)}é 漢`;
    const about = "  A bakery: bread [by order].";
    shop.write([{ ...SLOTS, title: "Pickup [new] slots", aliases: [long, "true", "2026-03-04"], answer: " Ten minutes: each. ", changed: long }], { about });
    shop.write([{ topic: "pickup-slots", answer: "Twelve. " }]);
    expect(index(shop.repository)).toContain("Twelve.");
  });

  it("keeps an index written by hand as it is, beside the lines that change", () => {
    shop.write([SLOTS]);
    const mine = "# Our shop\r\n\r\nRead me.\r\n\r\n## Topics\r\n\r\n* [Slots](./pickup-slots.md): ten.\r\n";
    writeFileSync(page(shop.repository, "INDEX"), mine);
    shop.write([{ topic: "pickup-slots", answer: "Twelve." }, MONEY]);
    expect(index(shop.repository)).toContain("Read me.\r\n");
    expect(index(shop.repository)).toContain("- [Pickup slots](pickup-slots.md) - Twelve.");
  });
});

describe("the repository of the pages written another way", () => {
  it.each(["bakery/./shop-api", "bakery//shop-api", "./bakery/shop-api", "bakery/shop-api/"])("as %s is taken for it, read in the copy and written as the line has it", (spelled) => {
    const copy = shop.worktree("feature");
    const before = shaOf(shop.repository, "main");
    put(join(copy, "src", "new.ts"), "export const fresh = 1;\n");
    shop.write([{ ...SLOTS, facts: [{ says: "New.", source: `${spelled}:src/new.ts` }] }], { copy });
    const text = readFileSync(page(copy, "pickup-slots"), "utf-8");
    expect(text).toContain(`(${REPOSITORY} src/new.ts)`);
    expect(parsePage(text, "pickup-slots").page.sources).toEqual({ [REPOSITORY]: ["src/new.ts"] });
    expect(stampOf(copy, "pickup-slots")).toBe(before);
  });

  it("on a standing page is brought into that form", () => {
    shop.write([SLOTS]);
    const file = page(shop.repository, "pickup-slots");
    writeFileSync(file, readFileSync(file, "utf-8").replace(/^  bakery\/shop-api:/gm, "  ./bakery/shop-api:"));
    shop.write([{ topic: "pickup-slots" }]);
    expect(Object.keys(parsePage(readFileSync(file, "utf-8"), "pickup-slots").page.verified)).toEqual([REPOSITORY]);
  });

  it("by the name of a link or of a working copy is refused", () => {
    shop.worktree("feature");
    symlinkSync(shop.repository, join(shop.install.root, "codebases", "alias"));
    for (const name of ["alias", "bakery/.worktrees/feature/shop-api"]) {
      const { status, answer } = shop.propose([{ ...SLOTS, facts: [{ says: "A slot.", source: `${name}:src/slots.ts` }] }]);
      expect(status).toBe(1);
      expect(String(answer.error)).toContain("by another name");
    }
  });
});

describe("a project without the line", () => {
  it("takes no copy", () => {
    writeFileSync(join(shop.own, "project.md"), "# bakery-shop\n");
    expect(String(shop.propose([SLOTS], { copy: shop.repository }).answer.error)).toContain("has no shared pages");
  });
});

describe("the fingerprint of a shared page", () => {
  const BOTH = [fact("A pickup slot lasts ten minutes.", "src/slots.ts"), fact("The ovens are started by hand.", "src/ovens/")];
  const TWO = { ...SLOTS, facts: BOTH };

  it("names each source as it lies in the copy, committed or not, in the order of the list, on one line", () => {
    const copy = shop.worktree("feature");
    writeFileSync(join(copy, "src", "slots.ts"), "export const SLOT_MINUTES = 15;\n");
    put(join(copy, "src", "ovens", "stone.ts"), "export const stone = 1;\n");
    const many = Array.from({ length: 9 }, (_unused, at) => `src/part-${at}.ts`);
    for (const path of many) put(join(copy, path), `export const part = "${path}";\n`);
    const { text } = shop.write([{ ...TWO, facts: [...BOTH, ...many.map((path, at) => fact(`Part ${at} is its own file.`, path))] }], { copy });
    const names = ["src/slots.ts", "src/ovens", ...many].map((path) => nameOf(copy, path));
    expect(codeOf(copy)).toBe(names.join("-"));
    expect(text).toContain(`src/slots.ts (${names[0]}), src/ovens/ (${names[1]}), src/part-0.ts (${names[2]})`);
  });

  it("is not taken when a source changed between the question and the yes, and nothing is written", () => {
    const { answer } = shop.propose([TWO]);
    writeFileSync(join(shop.repository, "src", "ovens", "start.ts"), "export const start = 'by timer';\n");
    const refused = shop.keep(answer);
    expect(refused.status).toBe(1);
    expect(String(refused.answer.error)).toContain("propose it again");
    expect(existsSync(page(shop.repository, "pickup-slots"))).toBe(false);
  });

  it("is not taken when a source was marked between the question and the yes", () => {
    const { answer } = shop.propose([TWO]);
    git(shop.repository, ["add", "--", "src"]);
    git(shop.repository, ["update-index", "--assume-unchanged", "src/slots.ts"]);
    const refused = shop.keep(answer);
    expect(String(refused.answer.error)).toContain("--no-assume-unchanged");
    expect(existsSync(page(shop.repository, "pickup-slots"))).toBe(false);
  });

  it("is not taken from a saved proposal in which it was altered", () => {
    const { answer } = shop.propose([TWO]);
    const file = join(shop.install.root, PROPOSALS_FOLDER, `${answer.name}.json`);
    const content = JSON.parse(readFileSync(file, "utf-8"));
    const other = (sign: string): string => (sign === "0" ? "1" : "0");
    content.input.files[0].text = content.input.files[0].text.replace(/^(    code: "?.*)([0-9a-f])("?)$/m, (_all: string, start: string, sign: string, end: string) => `${start}${other(sign)}${end}`);
    writeFileSync(file, JSON.stringify(content));
    const refused = shop.keep({ name: answer.name, mark: markOf(contentOf(content.kind, content.input)) });
    expect(refused.status).toBe(1);
    expect(existsSync(page(shop.repository, "pickup-slots"))).toBe(false);
  });

  it("replaces a stamp that is missing, malformed or does not fit the sources", () => {
    shop.write([TWO]);
    const file = page(shop.repository, "pickup-slots");
    const sound = codeOf(shop.repository);
    for (const change of ["", "    code: 12\n", "    code: seen\n    note: by me\n"]) {
      writeFileSync(file, readFileSync(file, "utf-8").replace(/^    code: .*\n/m, change));
      shop.write([{ topic: "pickup-slots" }]);
      expect(codeOf(shop.repository)).toBe(sound);
    }
  });

  it("is refused under another repository, as a field the question does not show", async () => {
    const till = join(shop.install.root, "codebases", "bakery", "till");
    mkdirSync(till, { recursive: true });
    git(till, ["init", "-q", "-b", "main"]);
    await commitFiles(till, { "src/pay.ts": "export const pay = 1;\n" }, "First");
    shop.write([{ ...SLOTS, facts: [...SLOTS.facts, { says: "Orders are paid at the till.", source: "bakery/till:src/pay.ts" }] }]);
    const file = page(shop.repository, "pickup-slots");
    expect(readFileSync(file, "utf-8").match(/^    code:/gm)).toHaveLength(1);
    writeFileSync(file, readFileSync(file, "utf-8").replace(/(  bakery\/till:\n    date: .*\n    commit: .*\n)/, "$1    code: rye\n"));
    const { status, answer } = shop.propose([{ topic: "pickup-slots" }]);
    expect(status).toBe(1);
    expect(String(answer.error)).toContain("stamps hold more");
  });

  it("names in the answer, beside the question, the sources that are not as the default branch has them", async () => {
    await commitFiles(shop.repository, { "src/till.ts": "export const till = 1;\n" }, "Till");
    const copy = shop.worktree("feature");
    await commitFiles(shop.repository, { "src/slots.ts": "export const SLOT_MINUTES = 20;\n" }, "Twenty");
    const facts = [...BOTH, fact("The till is its own file.", "src/till.ts")];
    const proposed = shop.propose([{ ...TWO, facts }], { copy }).answer;
    expect(proposed.notAsDefaultBranch).toEqual(["src/slots.ts"]);
    expect(String(proposed.text)).not.toContain("notAsDefaultBranch");
    expect(readFileSync(join(shop.install.root, PROPOSALS_FOLDER, `${proposed.name}.json`), "utf-8")).not.toContain("notAsDefaultBranch");
    expect(shop.propose([{ ...TWO, facts: BOTH.slice(1) }]).answer.notAsDefaultBranch).toBeUndefined();
  });
});

describe("where git cannot give the names", () => {
  // git cannot add a repository inside this one that has no commit, so no tree of the files can be written.
  const unreadable = (): void => {
    const inner = join(shop.repository, "vendor");
    mkdirSync(inner);
    git(inner, ["init", "-q", "-b", "main"]);
    put(join(inner, "a.ts"), "1\n");
  };

  it("nothing is proposed, and nothing is kept", () => {
    const { answer } = shop.propose([SLOTS]);
    unreadable();
    const refused = shop.propose([SLOTS]);
    expect(refused.status).toBe(1);
    expect(String(refused.answer.error)).toContain("git cannot give the names");
    expect(String(refused.answer.error)).not.toContain("sparse");
    expect(String(shop.keep(answer).answer.error)).toContain("git cannot give the names");
    expect(existsSync(page(shop.repository, "pickup-slots"))).toBe(false);
  });

  it("a page asked about with the copy is not fresh", () => {
    shop.write([SLOTS]);
    unreadable();
    const { pages } = shop.run("knowledge-drift", { project: PROJECT, copy: `codebases/${REPOSITORY}` }).answer;
    expect(pages[0].repositories[0].status).toBe("unknown-commit");
    expect(pages[0].status).toBe("unverifiable");
  });
});

describe("a source that can have no fingerprint", () => {
  const refusal = (source: string, more: Record<string, unknown> = {}): string => {
    const { status, answer } = shop.propose([{ ...SLOTS, facts: [fact("It is so.", source)] }], more);
    expect(status).toBe(1);
    expect(existsSync(page(shop.repository, "pickup-slots"))).toBe(false);
    return String(answer.error);
  };

  const cases: [string, string, string, () => void | Promise<void>][] = [
    ["one reached through a link", "src/kilns/start.ts", "reached through a link", () => symlinkSync("ovens", join(shop.repository, "src", "kilns"))],
    ["one in a repository inside this one", "vendor/a.ts", "lies in a repository inside", async () => {
      const inner = join(shop.repository, "vendor");
      mkdirSync(inner);
      git(inner, ["init", "-q", "-b", "main"]);
      await commitFiles(inner, { "a.ts": "1\n" }, "Inner");
    }],
    ["one git ignores", "src/today.log", "ignores", async () => {
      await commitFiles(shop.repository, { ".gitignore": "*.log\n" }, "Ignore");
      put(join(shop.repository, "src", "today.log"), "warm\n");
    }],
    ["one that is a link", "src/link.ts", "is a link", () => symlinkSync("slots.ts", join(shop.repository, "src", "link.ts"))],
    ["a repository inside this one", "vendor/", "repository inside", async () => {
      const inner = join(shop.repository, "vendor");
      mkdirSync(inner);
      git(inner, ["init", "-q", "-b", "main"]);
      await commitFiles(inner, { "a.ts": "1\n" }, "Inner");
    }],
    ["one that lies in docs/project/", "docs/project/decisions/2026-03-04-counter.md", "docs/project/", () => undefined],
    ["one that holds docs/project/", "docs/", "docs/project/", () => undefined],
    ["a folder git keeps nothing of", "src/empty/", "nothing git keeps", () => void mkdirSync(join(shop.repository, "src", "empty"))],
    ["a file git was told to take as unchanged", "src/slots.ts", "--no-assume-unchanged", () => void git(shop.repository, ["update-index", "--assume-unchanged", "src/slots.ts"])],
    ["a folder with a file left out of it", "src/ovens/", "--no-skip-worktree", () => void git(shop.repository, ["update-index", "--skip-worktree", "src/ovens/start.ts"])],
    ["a file under the repository's own filter", "src/slots.ts", "filter rye", () => {
      git(shop.repository, ["config", "filter.rye.clean", "cat"]);
      put(join(shop.repository, ".gitattributes"), "src/slots.ts filter=rye\n");
    }],
    ["a file under the person's filter beside a setting Duncan does not know", "src/ovens/", "filter rye", () => {
      put(join(shop.install.base, "home", ".gitconfig"), "[filter \"rye\"]\n\tclean = cat\n");
      git(shop.repository, ["config", "rye.seed", "7"]);
      put(join(shop.repository, ".gitattributes"), "src/ovens/start.ts filter=rye\n");
    }],
  ];

  it.each(cases)("is refused by page, source and reason: %s", async (_said, source, reason, arrange) => {
    await arrange();
    const error = refusal(source);
    expect(error).toContain(`pickup-slots: the source "${source}" of ${REPOSITORY} `);
    expect(error).toContain(reason);
    expect(error).not.toContain("counts as gone");
  });

  it("takes a file under the person's filter where Duncan obeys it", () => {
    put(join(shop.install.base, "home", ".gitconfig"), "[filter \"rye\"]\n\tclean = cat\n");
    put(join(shop.repository, ".gitattributes"), "src/slots.ts filter=rye\n");
    shop.write([SLOTS]);
  });

  const standing = [fact("A pickup slot lasts ten minutes.", "src/slots.ts"), fact("Labels are printed.", "src/labels.ts")];
  const spoil: [string, () => void | Promise<void>][] = [
    ["became a link", () => {
      rmSync(join(shop.repository, "src", "labels.ts"));
      symlinkSync("slots.ts", join(shop.repository, "src", "labels.ts"));
    }],
    ["is ignored now", () => {
      put(join(shop.repository, ".gitignore"), "labels.ts\n");
      git(shop.repository, ["rm", "-q", "--cached", "src/labels.ts"]);
    }],
    ["was taken out, though the default branch still has it", () => {
      git(shop.repository, ["checkout", "-q", "-b", "feature"]);
      git(shop.repository, ["rm", "-q", "src/labels.ts"]);
    }],
  ];

  it.each(spoil)("that stands on the page and %s counts as gone: refused while a statement rests on it, else it leaves the page", async (_said, arrange) => {
    await commitFiles(shop.repository, { "src/labels.ts": "export const labels = 1;\n" }, "Labels");
    shop.write([{ ...SLOTS, facts: standing }]);
    git(shop.repository, ["add", "-A", "--", "."]);
    git(shop.repository, ["commit", "-q", "-m", "Page"]);
    await arrange();
    const refused = shop.propose([{ topic: "pickup-slots" }]);
    expect(String(refused.answer.error)).toContain("a statement rests on src/labels.ts");
    shop.write([{ topic: "pickup-slots", remove: [`Labels are printed. (${REPOSITORY} src/labels.ts)`] }]);
    const text = readFileSync(page(shop.repository, "pickup-slots"), "utf-8");
    expect(text).not.toContain("labels.ts");
    expect(codeOf(shop.repository)).toBe(nameOf(shop.repository, "src/slots.ts"));
  });

  it("is told by its whole path, so that a source whose path begins as it does keeps its line and statement", async () => {
    await commitFiles(shop.repository, { "src/a.js": "1\n", "src/a.jsx": "2\n", "docs/guide.md": "Guide\n" }, "Two");
    shop.write([{ ...SLOTS, facts: [fact("The grain.", "src/a.jsx"), fact("The guide.", "docs/guide.md")] }]);
    const file = page(shop.repository, "pickup-slots");
    writeFileSync(file, readFileSync(file, "utf-8").replace("    - src/a.jsx\n", "    - src/a.js\n    - docs/\n    - src/a.jsx\n").replace("## Where in code\n\n", `## Where in code\n\n- ${REPOSITORY} src/a.js\n- ${REPOSITORY} docs/\n`));
    git(shop.repository, ["rm", "-q", "-f", "src/a.js"]);
    shop.write([{ topic: "pickup-slots" }]);
    const text = readFileSync(file, "utf-8");
    expect(parsePage(text, "pickup-slots").page.sources).toEqual({ [REPOSITORY]: ["src/a.jsx", "docs/guide.md"] });
    expect(text).toContain(`- ${REPOSITORY} src/a.jsx`);
    expect(text).toContain(`- ${REPOSITORY} docs/guide.md`);
    expect(text).not.toContain(`- ${REPOSITORY} src/a.js\n`);
    expect(text).not.toContain(`- ${REPOSITORY} docs/\n`);
  });

  it("that stands on the page as a folder and is a file now counts as gone", async () => {
    await commitFiles(shop.repository, { "src/labels/rye.ts": "1\n" }, "Labels");
    shop.write([{ ...SLOTS, facts: [fact("A pickup slot lasts ten minutes.", "src/slots.ts"), fact("Labels are printed.", "src/labels/")] }]);
    git(shop.repository, ["rm", "-q", "-r", "src/labels"]);
    put(join(shop.repository, "src", "labels"), "rye\n");
    const refused = shop.propose([{ topic: "pickup-slots" }]);
    expect(String(refused.answer.error)).toContain("a file and no folder");
  });

  it("that stands on the page under a mark is refused, not taken off it", () => {
    shop.write([SLOTS]);
    git(shop.repository, ["add", "-A", "--", "."]);
    git(shop.repository, ["update-index", "--assume-unchanged", "src/slots.ts"]);
    // Also where the proposal leaves no statement resting on it: a mark takes no source off a page.
    for (const page of [{ topic: "pickup-slots" }, { topic: "pickup-slots", remove: [`A pickup slot lasts ten minutes. (${REPOSITORY} src/slots.ts SLOT_MINUTES)`] }]) {
      const error = String(shop.propose([page]).answer.error);
      expect(error).toContain("--no-assume-unchanged");
      expect(error).not.toContain("counts as gone");
    }
  });
});

/** Proposals that name one source each, and what the refusal says. */
const proposeOn = (source: string): ReturnType<SharedFixture["propose"]> => shop.propose([{ ...SLOTS, facts: [fact("It is so.", source)] }]);
const refusedOn = (source: string): string => {
  const { status, answer } = proposeOn(source);
  expect(status).toBe(1);
  expect(existsSync(page(shop.repository, "pickup-slots"))).toBe(false);
  return String(answer.error);
};

describe("what the person read on the disk is what the fingerprint names: a sparse checkout", () => {
  const sparse = async (): Promise<void> => {
    await commitFiles(shop.repository, { "lib/keep.ts": "1\n" }, "Lib");
    git(shop.repository, ["sparse-checkout", "set", "--cone", "lib", "docs"]);
  };
  const lay = (path: string, text: string): void => put(join(shop.repository, path), text);

  it.each([
    ["a file laid there and edited, named itself", "src/slots.ts", "src/slots.ts", () => lay("src/slots.ts", "export const SLOT_MINUTES = 15;\n")],
    ["a file laid there and edited, in a named folder", "src/ovens/", "src/ovens/start.ts", () => lay("src/ovens/start.ts", "export const start = 'by timer';\n")],
  ])("refuses %s", async (_said, source, file, change) => {
    await sparse();
    change();
    const error = refusedOn(source);
    expect(error).toContain(`the source "${source}" of ${REPOSITORY} `);
    expect(error).toContain(file);
  });

  // git writes no tree at all then, so the refusal names the repository.
  it("refuses a new file in a named folder", async () => {
    await sparse();
    lay("src/ovens/start.ts", "export const start = 'by hand';\n");
    lay("src/ovens/stone.ts", "export const stone = 1;\n");
    const refusal = refusedOn("src/ovens/");
    expect(refusal).toContain("git cannot give the names");
    expect(refusal).toContain(`${REPOSITORY} has a sparse checkout, so look for new files outside it`);
  });

  it("takes a file laid there as git has it", async () => {
    await sparse();
    lay("src/ovens/start.ts", "export const start = 'by hand';\n");
    expect(proposeOn("src/ovens/").status).toBe(0);
  });
});

describe("what the person read on the disk is what the fingerprint names: an edit git does not look for", () => {
  it.each([["core.trustctime", "false"], ["core.checkStat", "minimal"]])("is seen at the keeping with %s %s", async (setting, value) => {
    const file = join(shop.repository, "src", "slots.ts");
    const old = new Date(Date.now() - 3_600_000);
    utimesSync(file, old, old);
    git(shop.repository, ["config", setting, value]);
    git(shop.repository, ["update-index", "--refresh"]);
    const { answer } = shop.propose([SLOTS]);
    // git compares the time of a file's last change by whole seconds.
    await new Promise((done) => setTimeout(done, 1200));
    writeFileSync(file, "export const SLOT_MINUTES = 90;\n");
    utimesSync(file, old, old);
    const refused = shop.keep(answer);
    expect(refused.status).toBe(1);
    expect(String(refused.answer.error)).toContain("src/slots.ts");
    expect(existsSync(page(shop.repository, "pickup-slots"))).toBe(false);
  });
});

describe("what the person read on the disk is what the fingerprint names: other ways a file is kept", () => {
  const takes = (source: string): void => expect({ error: proposeOn(source).answer.error }).toEqual({ error: undefined });

  it("takes a folder with an ignored file, a deleted one, a link and names with spaces", async () => {
    await commitFiles(shop.repository, { ".gitignore": "*.log\n", "src/ovens/old.ts": "1\n" }, "More");
    symlinkSync("start.ts", join(shop.repository, "src", "ovens", "now.ts"));
    rmSync(join(shop.repository, "src", "ovens", "old.ts"));
    put(join(shop.repository, "src", "ovens", "today.log"), "warm\n");
    put(join(shop.repository, "src", "ovens", "rye and wheat \u00e9.ts"), "1\n");
    takes("src/ovens/");
  });

  it("takes a folder in which a folder became a link", async () => {
    await commitFiles(shop.repository, { "src/ovens/deck/stone.ts": "1\n", "src/kilns/stone.ts": "2\n" }, "Deck");
    rmSync(join(shop.repository, "src", "ovens", "deck"), { recursive: true });
    symlinkSync("../kilns", join(shop.repository, "src", "ovens", "deck"));
    takes("src/ovens/");
  });

  it("takes a file git keeps with other line ends than the disk has", async () => {
    await commitFiles(shop.repository, { "src/dough.ts": "a\r\nb\r\n" }, "As written");
    await commitFiles(shop.repository, { ".gitattributes": "*.ts text=auto\n" }, "Ends");
    takes("src/dough.ts");
    put(join(shop.repository, "src", "crust.ts"), "a\r\nb\r\n");
    takes("src/crust.ts");
  });

  it("takes a checkout whose line ends git changes by the person's setting", () => {
    git(shop.repository, ["config", "core.autocrlf", "true"]);
    writeFileSync(join(shop.repository, "src", "slots.ts"), "export const SLOT_MINUTES = 10;\r\n");
    takes("src/slots.ts");
  });
});

describe("a folder that holds a repository", () => {
  const inner = async (path: string): Promise<string> => {
    const top = join(shop.repository, path);
    mkdirSync(top, { recursive: true });
    git(top, ["init", "-q", "-b", "main"]);
    await commitFiles(top, { "tooth.ts": "1\n" }, "Tooth");
    return top;
  };

  it.each([
    ["that git does not keep yet", async () => void (await inner("src/ovens/wheel"))],
    ["that is recorded in this one", async () => {
      await inner("src/ovens/wheel");
      git(shop.repository, ["add", "--", "src/ovens/wheel"]);
    }],
    ["made around files this one keeps", async () => void (await inner("src/ovens"))],
    ["two folders down, around files this one keeps", async () => {
      await commitFiles(shop.repository, { "src/ovens/deck/stone.ts": "1\n" }, "Deck");
      await inner("src/ovens/deck");
    }],
  ])("is no source, with a repository %s", async (_said, arrange) => {
    await arrange();
    const source = "src/ovens/";
    const error = refusedOn(source);
    expect(error).toContain(`the source "${source}" of ${REPOSITORY} `);
    expect(error).toContain("repository inside this one");
  });

  it("is a source all the same when git ignores that repository", async () => {
    await commitFiles(shop.repository, { ".gitignore": "wheel/\n" }, "Ignore");
    await inner("src/ovens/wheel");
    expect(proposeOn("src/ovens/").status).toBe(0);
  });

  it("that stands on the page counts as gone", async () => {
    const facts = [fact("A pickup slot lasts ten minutes.", "src/slots.ts"), fact("The ovens are started by hand.", "src/ovens/")];
    shop.write([{ ...SLOTS, facts }]);
    await inner("src/ovens/wheel");
    const error = String(shop.propose([{ topic: "pickup-slots" }]).answer.error);
    expect(error).toContain("a statement rests on src/ovens/");
    expect(error).toContain("counts as gone");
  });
});

describe("a source that goes", () => {
  it("takes its line under Where in code and no statement that rests on another source", async () => {
    await commitFiles(shop.repository, { "src/labels.ts": "1\n" }, "Labels");
    const begins = `${REPOSITORY} src/labels.ts was the first file of the shop.`;
    shop.write([{ ...SLOTS, facts: [fact(begins, "src/slots.ts"), fact("Labels are printed.", "src/labels.ts")], confusions: [fact(`${REPOSITORY} src/labels.ts is no price list.`, "src/slots.ts")] }]);
    rmSync(join(shop.repository, "src", "labels.ts"));
    shop.write([{ topic: "pickup-slots", remove: [`Labels are printed. (${REPOSITORY} src/labels.ts)`] }]);
    const text = readFileSync(page(shop.repository, "pickup-slots"), "utf-8");
    expect(text).toContain(`- ${begins}`);
    expect(text).toContain(`- ${REPOSITORY} src/labels.ts is no price list.`);
    expect(text).not.toContain(`- ${REPOSITORY} src/labels.ts\n`);
  });
});
