import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { QUESTION_LIMIT } from "../rules/move-group";
import { commitFiles, git } from "./helpers/knowledge-fixture";
import { DECISION, MONEY, PROJECT, REPOSITORY, SLOTS, makeSharedFixture, put, type SharedFixture } from "./helpers/shared-fixture";

/** Pages and decisions carried from a project's workspace folder into the repository of its code, and back. */

jest.setTimeout(120_000);

const PROJECT_MD = "# bakery-shop\n\n## Vision\n\nBread before eight.\n";
const LINE = `**Shared pages**: ${REPOSITORY}`;
const NAME = DECISION.split("/")[1];
const READERS = "Everybody who can read the repository reads these pages";

let fx: SharedFixture;

const read = (file: string): string => readFileSync(file, "utf-8");
const own = (...path: string[]): string => join(fx.own, ...path);
const shared = (...path: string[]): string => join(fx.repository, "docs", "project", ...path);
const page = (topic: string): string => own("knowledge", `${topic}.md`);

/** A project that has two pages and a decision of its own and no line. */
async function beforeSharing(): Promise<void> {
  fx = await makeSharedFixture("duncan-carry-", "");
  rmSync(join(fx.repository, "docs"), { recursive: true });
  put(own("project.md"), PROJECT_MD);
  put(own(DECISION), "# Money at the counter\n\n**Date**: 2026-03-04\n\nNobody pays on the web.\n");
  fx.write([SLOTS, MONEY]);
}

const place = (more: Record<string, unknown> = {}) => fx.run("knowledge-place", { project: PROJECT, to: "repository", repository: REPOSITORY, topics: "all", decisions: "all", ...more });
const back = (more: Record<string, unknown> = {}) => fx.run("knowledge-place", { project: PROJECT, to: "workspace", ...more });

/** Ask and keep, both expected to go through; the question is given back. */
function carried(answer = place()): string {
  expect({ status: answer.status, error: answer.answer.error }).toEqual({ status: 0, error: undefined });
  const kept = fx.keep(answer.answer);
  expect({ status: kept.status, error: kept.answer.error }).toEqual({ status: 0, error: undefined });
  return answer.answer.text as string;
}

const refused = (answer = place()): string => {
  expect(answer.status).not.toBe(0);
  return answer.answer.error as string;
};

/** A new file counts for validate once it is staged, which the command leaves to the person. */
const findings = (): string[] => (git(fx.repository, ["add", "-A"]), fx.run("validate", { project: PROJECT }).answer.violations as { rule: string }[] | undefined)?.map(({ rule }) => rule).filter((rule) => rule.startsWith("knowledge-")) ?? [];
const statuses = (): Record<string, string> => Object.fromEntries((fx.run("knowledge-drift", { project: PROJECT }).answer.pages as { topic: string; status: string }[]).map(({ topic, status }) => [topic, status]));
const staged = (): string => git(fx.repository, ["diff", "--cached", "--name-only"]).toString();
const withoutCode = (text: string): string => text.split("\n").filter((line) => !/^\s+code:/.test(line)).join("\n");

afterEach(async () => {
  await fx.cleanup();
});

describe("carrying everything into the repository", () => {
  beforeEach(beforeSharing);

  it("asks with all that will lie there, and keeps it on the yes without staging anything", () => {
    const answer = place();
    expect(answer.status).toBe(0);
    expect(existsSync(shared())).toBe(false);
    const text = answer.answer.text as string;
    for (const said of [
      READERS,
      "A pickup slot lasts ten minutes.",
      "Orders are paid at the counter.",
      `Decision ${NAME}: Money at the counter, 5 lines. Read it whole before you say yes: workspaces/main/projects/${PROJECT}/${DECISION}`,
      "- [How people pay](payment.md) - Only at the counter.",
      "docs/project/README.md",
      `Laid aside in workspaces/main/projects/${PROJECT}/knowledge/_carried/`,
      LINE,
      "There is no list of words that must not leave",
      `Every developer's clone has to be codebases/${REPOSITORY}`,
      "merged and pulled",
      "Code: as at its last check.",
    ]) expect(text).toContain(said);

    carried(answer);
    expect(readdirSync(shared("knowledge")).sort()).toEqual(["INDEX.md", "payment.md", "pickup-slots.md"]);
    expect(readdirSync(shared("decisions"))).toEqual([NAME]);
    expect(existsSync(shared("README.md"))).toBe(true);
    expect(read(own("project.md"))).toContain(LINE);
    expect(existsSync(page("payment"))).toBe(false);
    expect(existsSync(own(DECISION))).toBe(false);
    const [day] = readdirSync(own("knowledge", "_carried"));
    expect(readdirSync(own("knowledge", "_carried", day)).sort()).toEqual(["INDEX.md", "payment.md", "pickup-slots.md"]);
    expect(readdirSync(own("decisions", "_carried", day))).toEqual([NAME]);
    expect(read(own("knowledge", "INDEX.md"))).not.toContain("payment.md");
    expect(staged()).toBe("");
    expect(findings()).toEqual([]);
    expect(statuses()).toMatchObject({ "pickup-slots": "fresh" });
    const hits = fx.run("knowledge-search", { project: PROJECT, query: "pickup slot" }).answer.hits as { shared?: true }[];
    expect(hits.map((hit) => hit.shared)).toEqual([true]);
    expect(JSON.stringify(fx.run("find", { question: "how are orders paid at the counter?", project: PROJECT }).answer)).not.toContain("_carried");
  });

  it("brings everything back the same to the byte but for the line of the fingerprint", () => {
    const before = { slots: read(page("pickup-slots")), payment: read(page("payment")), decision: read(own(DECISION)) };
    carried();
    const taken = fx.takenBy();
    carried(back());
    expect(withoutCode(read(page("pickup-slots")))).toBe(withoutCode(before.slots));
    expect(read(page("pickup-slots"))).toMatch(/\n\s+code: /);
    expect(read(page("payment"))).toBe(before.payment);
    expect(read(own(DECISION))).toBe(before.decision);
    expect(read(own("project.md"))).toBe(PROJECT_MD);
    expect(read(own("knowledge", "INDEX.md"))).toContain("](payment.md)");
    expect(fx.takenBy()).toEqual(taken);
    expect(findings()).toEqual([]);
    expect(statuses()).toMatchObject({ "pickup-slots": "fresh" });
    // A page that was back goes a second time, its line of the fingerprint made anew.
    carried();
    expect(read(shared("knowledge", "pickup-slots.md")).match(/code:/g)).toHaveLength(1);
  });

  it("goes over in rounds, each leaving a sound index on both sides", () => {
    carried(place({ topics: ["pickup-slots"], decisions: undefined }));
    expect(findings()).toEqual([]);
    expect(read(own("knowledge", "INDEX.md"))).toContain("](payment.md)");
    expect(read(shared("knowledge", "INDEX.md"))).not.toContain("payment");
    carried(place({ topics: ["payment"] }));
    expect(findings()).toEqual([]);
    expect(read(shared("knowledge", "INDEX.md"))).toContain("](payment.md)");
    expect(readdirSync(own("knowledge", "_carried")).filter((name) => name.endsWith("-2"))).toHaveLength(1);
  });

  it("only sets the line where neither pages nor decisions are named", () => {
    carried(place({ topics: undefined, decisions: undefined }));
    expect(read(own("project.md"))).toContain(LINE);
    expect(existsSync(shared())).toBe(false);
    expect(existsSync(page("payment"))).toBe(true);
    expect(refused(place({ topics: undefined, decisions: undefined }))).toContain("nothing to do");
  });

  it("says of each page whether its code stood still, moved on or cannot be checked, and lets changed code in the copy through", async () => {
    await commitFiles(fx.repository, { "src/slots.ts": "export const SLOT_MINUTES = 15;\n" }, "Longer slots");
    expect((place().answer.text as string)).toContain("Code: moved on since its last check, so it is stale.");
    put(page("pickup-slots"), read(page("pickup-slots")).replace(/commit: \S+/, "commit: deadbee0"));
    const answer = place();
    expect(answer.answer.text).toContain("Code: not checked until it is proposed again, because");
    carried(answer);
    expect(read(shared("knowledge", "pickup-slots.md"))).not.toContain("code:");
    expect(statuses()["pickup-slots"]).toBe("unverifiable");
  });

  it("does not check a page whose last check stands on a commit that the default branch does not have", async () => {
    git(fx.repository, ["checkout", "-q", "-b", "side"]);
    await commitFiles(fx.repository, { "src/other.ts": "export const other = 1;\n" }, "Beside");
    const beside = git(fx.repository, ["rev-parse", "HEAD"]).toString().trim();
    git(fx.repository, ["checkout", "-q", "main"]);
    put(page("pickup-slots"), read(page("pickup-slots")).replace(/commit: \S+/, `commit: ${beside}`));
    expect(place().answer.text).toContain(`the commit ${beside} of its last check is not on`);
  });

  it("asks for fewer at a time where the question would not fit the one question", () => {
    put(own(DECISION), `# ${"bread ".repeat(Math.ceil(QUESTION_LIMIT / 6))}\n`);
    expect(refused()).toContain("carry fewer pages and decisions at a time");
  });

  it("counts a page as checked against the code of its last check alone, whatever the copy holds", async () => {
    put(join(fx.repository, "src", "slots.ts"), "export const SLOT_MINUTES = 20;\n");
    expect(carried()).toContain("Code: as at its last check.");
    await commitFiles(fx.repository, { "src/slots.ts": "export const SLOT_MINUTES = 20;\n" }, "Twenty");
    expect(statuses()["pickup-slots"]).toBe("stale");
  });

  it.each([
    ["a comment", (text: string) => `${text}\n<!-- the mill owes us -->\n`, /pickup-slots\.md, line \d+ holds a comment/],
    ["a further section", (text: string) => `${text}\n## Private\n`, /pickup-slots\.md, line \d+ is no part of a page/],
    ["a loose line", (text: string) => text.replace("## Why", "loose words\n\n## Why"), /pickup-slots\.md, line \d+ is no part/],
    ["a further field", (text: string) => text.replace("topic:", "owner: ann\ntopic:"), /pickup-slots\.md, the field "owner" at line 2/],
    ["connects", (text: string) => text.replace("topic:", "connects:\n  - project: mill\n    how: flour\ntopic:"), /pickup-slots\.md, the field "connects" at line 2/],
    ["an anchor", (text: string) => text.replace("title: ", "title: &name "), /pickup-slots\.md.*an anchor, a tag or an alias/],
    ["a link to a page that does not go", (text: string) => text.replace("## Why\n", "## Why\n\n- [ovens](ovens.md)\n"), /pickup-slots\.md, line \d+: a link points to what is not in the repository/],
    ["the form of a secret", (text: string) => text.replace("## Why\n", `## Why\n\n- AKIA${"ABCDEFGHIJKLMNOP"}\n`), /pickup-slots\.md.*form of a secret/],
  ])("refuses a page that holds %s, by file and line", (_, changed, said) => {
    put(page("ovens"), "---\ntopic: ovens\ntitle: Ovens\naliases: []\nverified: {}\n---\n\n## Current truth\n");
    put(page("pickup-slots"), changed(read(page("pickup-slots"))));
    expect(refused(place({ topics: ["pickup-slots"] }))).toMatch(said);
    expect(existsSync(shared())).toBe(false);
  });

  it.each([
    ["a character of no width", "Nobody pays\u200b on the web.", "U+200B"],
    ["a sign that turns the order of the text", "Nobody pays \u202eon the web.", "U+202E"],
    ["a byte order mark", "\ufeffNobody pays on the web.", "U+FEFF"],
  ])("refuses a decision that holds %s, by file and line", (_, line, sign) => {
    put(own(DECISION), `# Money\n\n${line}\n`);
    expect(refused()).toContain(`${NAME}, line 3 holds a character nobody sees (${sign})`);
    expect(existsSync(shared())).toBe(false);
  });

  it("refuses a README.md among the decisions, and a decision's file name, that hold what nobody sees", () => {
    put(own("decisions", "README.md"), "# Decisions\u200b\n");
    expect(refused()).toContain("README.md, line 1 holds a character nobody sees");
    rmSync(own("decisions", "README.md"));
    put(own("decisions", "2026-03-05-ov\u200bens.md"), "# Ovens\n");
    expect(refused()).toContain("2026-03-05-ovU+200Bens.md: its name holds a character nobody sees");
  });

  it("takes no repository whose folder name holds what nobody sees, since the README is headed by it", () => {
    expect(refused(place({ repository: "bakery/shop\u200bapi" }))).toContain("is no folder under codebases/");
  });

  it("lets a decision with Windows line endings and a tab through", () => {
    put(own(DECISION), "# Money\r\n\r\n\tNobody pays on the web.\r\n");
    expect(place().answer.error).toBeUndefined();
  });

  it("names each comment of a decision by file and line with its text, and lets it through", () => {
    const long = "flour ".repeat(100).trim();
    const decision = `# Money at the counter\n\n<!-- ask the mill -->\n\nNobody pays on the web. <!--\nnot yet\n--> <!---->\n\n<!-- ${long} -->\n\n<!-- never closed\nat all\n`;
    put(own(DECISION), decision);
    const text = carried();
    const said = `Not drawn where the page is shown, in decision ${NAME}, line`;
    expect(text).toContain(`${said} 3: <!-- ask the mill -->`);
    expect(text).toContain(`${said} 5: <!-- not yet -->`);
    expect(text).toContain(`${said} 7: <!---->`);
    expect(text).toContain(`${said} 9: <!-- ${long}`.slice(0, said.length + 40));
    expect(text).toContain(`(shortened: the comment has ${long.length + 9} characters)`);
    expect(text).not.toContain(`${long} -->`);
    expect(text).toContain(`${said} 11: <!-- never closed at all`);
    expect(read(shared("decisions", NAME))).toBe(decision);
  });

  it.each([
    ["a link definition that nothing uses", "[//]: # (ask the mill)", 3, "[//]: # (ask the mill)"],
    ["a definition whose title goes on below", "[//]: # (ask\nthe mill)", 3, "[//]: # (ask the mill)"],
    ["a footnote that nothing points to", "[^mill]: ask the mill", 3, "[^mill]: ask the mill"],
    ["an element hidden by an attribute", "<div hidden>ask the mill</div>", 3, "<div hidden>ask the mill</div>"],
    ["an element hidden by its style", '<span\n  style="color: red; display : none">ask the mill</span>', 3, '<span style="color: red; display : none">ask the mill</span>'],
    ["an element that is never drawn", "<template>ask the mill</template>", 3, "<template>ask the mill</template>"],
    ["the title of a link", '[x](https://example.org "ask the mill")', 3, '](https://example.org "ask the mill")'],
    ["the title of a definition in use", "[x][mill]\n\n[mill]: https://example.org 'ask the mill'", 5, "[mill]: https://example.org 'ask the mill'"],
    ["the title of an HTML link", '<a href="https://example.org" title="ask the mill">x</a>', 3, '<a href="https://example.org" title="ask the mill">x</a>'],
  ])("names %s by line with its text", (_, form, line, said) => {
    put(own(DECISION), `# Money\n\n${form}\n`);
    expect(place().answer.text).toContain(`in decision ${NAME}, line ${line}: ${said}`);
  });

  it("names fields at the top, and nothing of what a reader sees", () => {
    put(own(DECISION), "---\nowner: the mill\n---\n\n# Money\n");
    expect(place().answer.text).toContain(`in decision ${NAME}, line 1: --- owner: the mill ---`);
    put(own(DECISION), "# Money\n\n---\n\n[the mill][mill] pays [here](https://example.org) <span style=\"opacity: 0.5\">now</span>\n\n[mill]: https://example.org\n");
    expect(place().answer.text).not.toContain("Not drawn where the page is shown");
  });

  it("reads long rows of what opens a hidden form at once", () => {
    const rows = ["](x \"", "<a ", "<a style=", "[", "[a]: ", "<div hidden ", "opacity:0"].map((opening) => opening.repeat(Math.ceil(40_000 / opening.length)));
    put(own(DECISION), `# Money\n\n${rows.join("\n")}\n<a ${"style=x ".repeat(5_000)}\n`);
    const started = Date.now();
    expect(place().status).toBeDefined();
    expect(Date.now() - started).toBeLessThan(8_000);
  });

  it("reads a comment of two signs as closed, and a long row of openings at once", () => {
    put(own(DECISION), `# Money\n\n<!--> drawn\n\n<!-- hidden -->\n${"<!--".repeat(20_000)}\n`);
    const text = place().answer.text as string;
    expect(text).toContain("line 3: <!-->\n");
    expect(text).toContain("line 5: <!-- hidden -->");
  });

  it("refuses a decision that names a file outside, and one whose name the repository has with another text", () => {
    put(own(DECISION), `${read(own(DECISION))}\nSee [the plan](../specs/money.md).\n`);
    expect(refused()).toMatch(new RegExp(`${NAME}, line 7: a link`));
    put(own(DECISION), "# Money\n");
    put(shared("decisions", NAME), "# Other\n");
    expect(refused()).toContain(`docs/project/decisions/${NAME} is there with another text`);
  });

  it("refuses a source a shared page may not have, by file and line", async () => {
    rmSync(join(fx.repository, "src", "slots.ts"));
    symlinkSync("ovens/start.ts", join(fx.repository, "src", "slots.ts"));
    expect(refused()).toMatch(/pickup-slots\.md, line \d+: the source "src\/slots\.ts"/);
  });

  it("names a word of the list in a decision, a page and an index line, without the word", () => {
    put(join(fx.install.root, ".ai", "deny-list.yaml"), "version: 1\npatterns:\n  - name: the-mill\n    pattern: Northmill\n");
    put(own(DECISION), `${read(own(DECISION))}\nNorthmill brings the change.\n`);
    put(page("payment"), read(page("payment")).replaceAll("How people pay", "How people pay Northmill"));
    put(own("knowledge", "INDEX.md"), read(own("knowledge", "INDEX.md")).replace("Only at the counter.", "Only at Northmill."));
    const answer = place();
    expect(answer.answer.error).toBeUndefined();
    const text = answer.answer.text as string;
    const listed = text.slice(text.indexOf("Words that must not leave were found"));
    expect(listed).toContain(`decision ${NAME}, line 7: the-mill`);
    expect(listed).toMatch(/payment\.md, line \d+: the-mill/);
    expect(listed).toMatch(/the index, line \d+: the-mill/);
    expect(listed.indexOf("decision ")).toBeLessThan(listed.indexOf("payment.md"));
    expect(listed.split("\n").slice(0, 4).join("\n")).not.toContain("Northmill");
  });

  it.each([
    ["a file", () => put(page("payment"), `${read(page("payment"))}- 2026-03-09 Looked at.\n`)],
    ["the line", () => put(own("project.md"), `${PROJECT_MD}\n${LINE}\n`)],
    ["the copy", () => put(shared("README.md"), "Somebody else's words.\n")],
  ])("keeps nothing when %s changed between the question and the yes", (_, change) => {
    const answer = place();
    change();
    const kept = fx.keep(answer.answer);
    expect(kept.status).not.toBe(0);
    expect(kept.answer.error).toContain("since the question");
    expect(existsSync(shared("knowledge"))).toBe(false);
    expect(existsSync(page("payment"))).toBe(true);
  });

  it("refuses a topic that is in neither place, and a repository that is not cloned", () => {
    expect(refused(place({ topics: ["nothing"] }))).toContain("nothing");
    expect(refused(place({ repository: "bakery/gone" }))).toContain("codebases/bakery/gone is not cloned");
  });

  it("writes into the working copy named and leaves the clone as it is", () => {
    const copy = fx.worktree("sharing");
    const text = carried(place({ copy: "codebases/bakery/.worktrees/sharing/shop-api" }));
    expect(text).toContain("Answers here lack these pages until they are merged and pulled");
    expect(existsSync(join(copy, "docs", "project", "knowledge", "payment.md"))).toBe(true);
    expect(existsSync(shared())).toBe(false);
  });
});

describe("what else than its text carries a page or a decision", () => {
  beforeEach(beforeSharing);

  const diary = (): string => {
    const file = join(fx.install.root, "workspaces", "main", "memory", "diary.md");
    put(file, "# Diary\n\nThe miller drinks.\n");
    return file;
  };
  const FOLDER = `workspaces/main/projects/${PROJECT}`;

  it.each([
    ["a decision that is a link", () => symlinkSync(diary(), own("decisions", "2026-05-01-link.md")), "decisions/2026-05-01-link.md is a link or no plain file"],
    ["a page that is a link", () => symlinkSync(diary(), own("knowledge", "linked.md")), "knowledge/linked.md is a link or no plain file"],
    ["a folder named as a decision", () => mkdirSync(own("decisions", "2026-05-01-folder.md")), "decisions/2026-05-01-folder.md is a link or no plain file"],
    ["an index that is a link", () => (renameSync(own("knowledge", "INDEX.md"), own("index-kept.md")), symlinkSync(own("index-kept.md"), own("knowledge", "INDEX.md"))), "knowledge/INDEX.md is a link or no plain file"],
    ["a decisions folder that is a link", () => (renameSync(own("decisions"), own("kept")), symlinkSync(own("kept"), own("decisions"))), "decisions is a link or no plain folder"],
  ])("refuses %s, by name", (_, make, said) => {
    make();
    expect(refused()).toContain(`${FOLDER}/${said}`);
    expect(existsSync(shared())).toBe(false);
  });

  it("names a word of the list in the name of a file that goes, and in the README", () => {
    put(join(fx.install.root, ".ai", "deny-list.yaml"), "version: 1\npatterns:\n  - name: the-mill\n    pattern: northmill\n    wholeWord: false\n  - name: the-shop\n    pattern: shop-api\n    wholeWord: false\n");
    put(own("decisions", "2026-05-01-northmill.md"), "# Flour\n\nBought weekly.\n");
    put(page("northmill"), read(page("payment")).replace("topic: payment", "topic: northmill"));
    const text = place().answer.text as string;
    const listed = text.slice(text.indexOf("Words that must not leave were found"));
    expect(listed).toContain("the file name 2026-05-01-northmill.md: the-mill");
    expect(listed).toContain("the file name northmill.md: the-mill");
    expect(listed).toContain("README.md, line 1: the-shop");
  });

  it("shows the text of a README.md that it writes", () => {
    const text = carried();
    for (const line of read(shared("README.md")).trimEnd().split("\n")) expect(text).toContain(line);
  });
});

describe("the way back from a copy that lacks what the default branch holds", () => {
  const PAGES = ["docs/project/knowledge/INDEX.md", "docs/project/knowledge/pickup-slots.md", "docs/project/knowledge/payment.md", `docs/project/decisions/${NAME}`, "docs/project/README.md"];
  const held = (file: string): string => read(join(fx.repository, file));

  beforeEach(async () => {
    await beforeSharing();
    carried();
    // The pages reach the default branch, and the clone is then left on a branch from before them.
    git(fx.repository, ["branch", "older"]);
    await commitFiles(fx.repository, Object.fromEntries(PAGES.map((file) => [file, held(file)])), "Shared pages");
    git(fx.repository, ["checkout", "-q", "older"]);
    put(shared("knowledge", "pickup-slots.md"), "# from before\n");
  });

  it("names what is lacking or otherwise and copies nothing", () => {
    const said = refused(back());
    expect(said).toContain("main, as last fetched");
    expect(said).toContain("docs/project/knowledge/payment.md is lacking");
    expect(said).toContain(`docs/project/decisions/${NAME} is lacking`);
    expect(said).toContain("docs/project/knowledge/pickup-slots.md has other text");
    expect(said).toContain("asItIs");
    expect(read(own("project.md"))).toContain(LINE);
    expect(existsSync(page("payment"))).toBe(false);
  });

  it("names an index that is older than the default branch's, like an older page", () => {
    git(fx.repository, ["checkout", "-q", "-f", "main"]);
    put(shared("knowledge", "INDEX.md"), held("docs/project/knowledge/INDEX.md").replace("Only at the counter.", "By card."));
    expect(refused(back())).toContain("docs/project/knowledge/INDEX.md has other text");
    expect(read(own("project.md"))).toContain(LINE);
    expect(carried(back({ asItIs: true }))).toContain("docs/project/knowledge/INDEX.md has other text");
  });

  it("takes the copy as it is where the person asks for it, and says in the question what stays behind", () => {
    const text = carried(back({ asItIs: true }));
    expect(text).toContain("Taken as the copy has it");
    expect(text).toContain("docs/project/knowledge/payment.md is lacking");
    expect(read(own("project.md"))).not.toContain(LINE);
  });

  it("lets a copy through that has all of it, whatever its line endings", () => {
    git(fx.repository, ["checkout", "-q", "-f", "main"]);
    put(shared("knowledge", "payment.md"), held("docs/project/knowledge/payment.md").replace(/\n/g, "\r\n"));
    expect(back().answer.error).toBeUndefined();
  });
});

describe("the second developer", () => {
  beforeEach(async () => {
    await beforeSharing();
    carried();
    git(fx.repository, ["add", "-A"]);
    git(fx.repository, ["commit", "-q", "-m", "Shared pages"]);
    // The same repository as another person has it: their own notes, and no line.
    put(own("project.md"), PROJECT_MD);
    rmSync(own("knowledge"), { recursive: true });
    rmSync(own("decisions"), { recursive: true });
  });

  it("is not asked as if pages of theirs went into the repository", () => {
    const text = place({ topics: undefined, decisions: undefined }).answer.text as string;
    expect(text.split("\n")[0]).toBe(`The pages of ${PROJECT} are read from the repository codebases/${REPOSITORY}, from its docs/project/. ${READERS}, and so do colleagues who read a copy of them.`);
  });

  it("only sets the line, on a branch of their own, and their step writes that one line", () => {
    git(fx.repository, ["checkout", "-q", "-b", "my-work"]);
    const taken = fx.takenBy();
    carried(place({ topics: undefined, decisions: undefined }));
    expect(read(own("project.md")).split("\n").filter((line) => !PROJECT_MD.split("\n").includes(line))).toEqual([LINE]);
    expect(fx.takenBy()).toEqual(taken);
    expect(findings()).toEqual([]);
  });

  it("is refused when their clone has another name than the pages are written with", () => {
    const other = join(fx.install.root, "codebases", "bakery", "api");
    git(join(fx.install.root, "codebases"), ["clone", "-q", fx.repository, other]);
    expect(refused(place({ repository: "bakery/api", topics: undefined, decisions: undefined }))).toMatch(/pickup-slots\.md, line \d+: .*codebases\/bakery\/shop-api/);
  });

  it("carries back beside a page of their own, is stopped by a file of another text, and takes only the line out where the repository is gone", () => {
    carried(place({ topics: undefined, decisions: undefined }));
    put(page("ovens"), "---\ntopic: ovens\ntitle: Ovens\naliases: []\nverified: {}\n---\n");
    put(own("knowledge", "INDEX.md"), "# Knowledge base\n\n## Topics\n\n- [Ovens](ovens.md) - By hand.\n");
    put(page("payment"), "my own words\n");
    expect(refused(back())).toContain("payment.md");
    rmSync(page("payment"));
    carried(back());
    expect(read(own("knowledge", "INDEX.md"))).toContain("](ovens.md)");
    expect(read(own("knowledge", "INDEX.md"))).toContain("](payment.md)");

    carried(place({ topics: undefined, decisions: undefined }));
    rmSync(fx.repository, { recursive: true, force: true });
    expect(refused(back())).toContain("withoutPages");
    carried(back({ withoutPages: true }));
    expect(read(own("project.md"))).toBe(PROJECT_MD);
  });
});

describe("a file that cannot be taken as what it should be", () => {
  beforeEach(beforeSharing);

  const HEAD = `topic: trick\ntitle: Trick\naliases: []\n`;

  it.each([
    ["text alone", "Words.\n"],
    ["an empty file", ""],
    ["an empty head", "---\n---\n\n# Trick\n"],
    ["a head of blank lines", "---\n\n\n---\n\n# Trick\n"],
    ["a head that is a list", "---\n- a\n---\n"],
    ["a head that is one word", "---\nword\n---\n"],
    ["a head never closed", "---\ntopic: trick\n"],
    ["a head with an alias to nothing", `---\n${HEAD}sources: *nowhere\nverified: {}\n---\n`],
    ["a head of aliases that grow without end", `---\n${HEAD}a: &a [x, x, x, x, x, x, x, x, x, x]\nb: &b [*a, *a, *a, *a, *a, *a, *a, *a, *a, *a]\nc: [*b, *b, *b, *b, *b, *b, *b, *b, *b, *b]\n---\n`],
    ["a head with nothing after a field", "---\ntopic:\ntitle:\naliases:\nsources:\nverified:\n---\n"],
  ])("refuses %s by the file's name, in words", (_, text) => {
    put(page("trick"), text);
    const said = refused();
    expect(said).toContain("trick.md");
    expect(said.split("\n").filter((line) => !line.startsWith("trick.md, "))).toEqual([]);
    expect(said).not.toMatch(/Cannot |TypeError|ReferenceError|destructure|undefined|is not a function/);
    expect(existsSync(shared())).toBe(false);
  });

  it.each([
    ["a page", () => page("payment")],
    ["a decision", () => own(DECISION)],
    ["the index", () => own("knowledge", "INDEX.md")],
    ["the project.md", () => own("project.md")],
  ])("names %s that cannot be read", (_, at) => {
    const file = at();
    chmodSync(file, 0);
    const said = refused();
    chmodSync(file, 0o644);
    expect(said).toContain(file.slice(fx.install.root.length + 1));
    expect(said).not.toMatch(/^EACCES/);
  });

  it("names a list of words that is a folder", () => {
    mkdirSync(join(fx.install.root, ".ai", "deny-list.yaml"), { recursive: true });
    const said = refused();
    expect(said).toContain(".ai/deny-list.yaml cannot be read (EISDIR)");
  });

  it("names a file of the repository that cannot be read on the way back", () => {
    carried();
    mkdirSync(shared("decisions", "2026-05-05-flour.md"));
    const said = refused(back({ asItIs: true }));
    expect(said).toContain("docs/project/decisions/2026-05-05-flour.md");
    expect(said).not.toMatch(/illegal operation|EISDIR:/);
    expect(read(own("project.md"))).toContain(LINE);
  });
});
