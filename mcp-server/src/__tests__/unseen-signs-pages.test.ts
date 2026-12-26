import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { renderCardsPage } from "../dashboard/cards-view";
import { renderKnowledgeIndexPage, renderKnowledgePage, renderKnowledgeSearchPage } from "../dashboard/knowledge-view";
import { renderRulesPage } from "../dashboard/rules-view";
import { renderPortfolioPage, renderProjectPage } from "../dashboard/templates";
import { renderTimelinePage } from "../dashboard/timeline-view";
import { renderChangePage } from "../what-changed/page";
import { textLine } from "../dashboard/session-text";

jest.mock("../config.js", () => ({ config: {} }));

/** Every page of the console that shows what a file or an agent wrote, drawn with a sign that turns the direction and one without width in each such field. */

type Sign = (field: string) => string;
const SIGNS = "\u202E\u200B";
const signed: Sign = (field) => `${field}${SIGNS}`;

/** The files of the console that draw a page in scope, and those that draw and are out of it. */
const IN_SCOPE = ["dashboard/cards-view.ts", "dashboard/knowledge-view.ts", "dashboard/rules-view.ts", "dashboard/templates.ts", "dashboard/timeline-view.ts", "what-changed/page.ts"];
/** The host's pages and what they are drawn with. */
const OUT_OF_SCOPE = ["dashboard/desk-view.ts", "dashboard/devices-view.ts", "dashboard/session-script.ts", "dashboard/session-text.ts", "dashboard/session-view.ts", "dashboard/sessions-view.ts"];

const card = (say: Sign) => ({
  id: "C1", taskRef: "P1.1", ts: "2026-12-01T10:00:00.000Z", class: say("class"), context: say("context"), origin: "audit",
  options: [{ label: say("label"), tradeoff: say("tradeoff") }, { label: "b", tradeoff: "y" }],
  recommendation: { option: say("label"), why: "r" }, default: "b", status: "open",
});

const projectView = (say: Sign) => ({
  slug: "shop", title: say("title"), context: say("projectContext"), workspace: say("workspace"), hasKnowledge: true,
  active: [{ name: say("milestone"), status: say("milestoneStatus"), plan: null, tally: { total: 1, done: 1, inProgress: 0, pending: 0, blocked: 0, superseded: 0 } }],
  readyToComplete: [], completedCount: 1, plannedNotStarted: [say("planned")],
  decisions: [{ file: "a.md", date: say("decisionDate"), title: say("decisionTitle") }],
  ledger: [{ name: say("ledgerName"), completed: say("ledgerDate"), taskCount: 1 }],
  summary: `${say("summary")}\n${say("summaryLine")}`,
  whatChanged: [{ date: say("changeDate"), name: "a", title: say("changeTitle"), files: 1 }],
  waitingLooks: [{ milestone: say("lookPlan"), builtAt: "2026-12-01T10:00:00.000Z", looks: [{ outcome: say("outcome"), open: say("open"), see: say("see") }] }],
});

const context = (say: Sign) => ({ project: "shop", projectTitle: say("projectTitle"), knowledgeDir: "domains/it/projects/shop/knowledge" });

const rulesView = (say: Sign): any => ({
  lines: new Map([[`work/${say("rule")}`, say("ruleLine")]]),
  status: {
    hosts: [{ holds: false, why: say("why") }],
    off: [say("off")],
    unreadable: [{ file: say("unreadableFile"), faults: [say("fault")] }],
    settingsFaults: [say("settingsFault")],
    unseen: [say("unseen")],
    rules: [],
    follow: {
      weeks: 4, from: "2026-11-01", recordFrom: undefined, brokenLines: 0, brokenNotes: 0,
      rules: [{ place: "work", name: say("rule"), level: "moment", lastAt: "2026-12-01", off: false, span: { applied: 1, said: 1, broken: 0, saidBroken: 0, refused: 0, asked: 0, refusedAgain: 0, saidInTheWay: 0, cannotJudge: 0, failed: 0 } }],
      advice: [{ kind: "silent", place: say("advicePlace"), name: say("adviceName"), why: say("adviceWhy") }],
    },
  },
});

const changePage = (say: Sign, end = ""): string =>
  renderChangePage(
    {
      project: say("changeProject"), name: "a-change", title: say("changeHeading"), lead: say("lead"), repositories: [{ folder: "/r", from: "x" }],
      stops: [{ title: say("stopTitle"), before: say("before"), now: say("now"), code: [{ file: say("path"), from: 1, to: 2, notes: [{ line: 1, say: say("note") }], leftOut: say("leftOut") }] }],
    },
    [{ folder: "/r", from: "x", to: null, files: [{ path: say("path"), earlierPath: say("earlierPath"), status: "renamed", added: 1, removed: 1, binary: false, lines: [
      { kind: "removed", before: 1, after: null, text: `const a = "${say("removedCode")}";${end}` },
      { kind: "added", before: null, after: 1, text: `const a = "${say("addedCode")}";${end}` },
      { kind: "unchanged", before: 2, after: 2, text: `// ${say("comment")}${end}` },
      { kind: "added", before: null, after: 3, text: `${say("changedMore")}${end}` },
    ] }] }],
    { editorLink: () => "vscode://file/r/a" },
  );

const PAGES: Record<string, (say: Sign) => string> = {
  "open card": (say) => renderCardsPage([card(say) as any], { project: "shop", milestone: say("milestone"), staleness: { C1: { stale: true, changed: [say("changed")] } } }),
  "answered card": (say) => renderCardsPage([{ ...card(say), status: "answered", answer: say("answer"), answeredBy: say("answeredBy") } as any], { project: "shop", milestone: "prices" }),
  timeline: (say) => renderTimelinePage({ clocks: { active: { totalMs: 0, byTask: {} }, attention: { humanSignals: 0, agentTurns: 0 }, elapsed: [] }, basis: { events: 1, windows: 1, idleGapMinutes: 5, corrections: 0 }, entries: [{ ts: "2026-12-01T10:00:00.000Z", label: say("eventLabel"), ref: say("ref"), detail: say("detail") }] } as any, { project: "shop", milestone: say("milestone") }),
  project: (say) => renderProjectPage(projectView(say) as any),
  portfolio: (say) => renderPortfolioPage({ generatedAt: "2026-12-01", totals: { projects: 1, activeMilestones: 1, completedMilestones: 1, openTasks: 0 }, projects: [projectView(say)] } as any),
  "knowledge index": (say) => renderKnowledgeIndexPage({ ...context(say), exists: true, intro: `${say("intro")} \`${say("code")}\` **${say("strong")}** *${say("emphasis")}* [${say("linkText")}](https://example.org/a)`, stack: say("stack"), topics: [{ topic: "stock", title: say("topicTitle"), answer: `[${say("decisionLink")}](../decisions/a.md)`, verified: say("verified"), status: "fresh", indexed: true, hasPage: true }] }),
  "knowledge page": (say) => renderKnowledgePage({ ...context(say), topic: "stock", title: say("pageTitle"), aliases: [say("alias")], status: "stale", stamps: [{ repository: say("repository"), date: say("stampDate"), commit: "abc1234" }], stale: [{ repository: say("staleRepository"), commitCount: 1, commits: [{ sha: "abc1234", date: say("commitDate"), subject: say("subject"), files: [say("commitFile")] }] }, { repository: "b", commitCount: 0, commits: [] }], sections: [{ heading: say("sectionHeading"), lines: [`## ${say("subheading")}`, `- ${say("bullet")}`, "", say("paragraph")] }] }),
  "knowledge search": (say) => renderKnowledgeSearchPage({ ...context(say), query: say("query"), hits: [{ topic: "stock", title: say("hitTitle"), verified: say("hitDate"), lines: [{ section: say("hitSection"), text: say("hitLine") }] } as any] }),
  "knowledge search without a hit": (say) => renderKnowledgeSearchPage({ ...context(say), query: say("query"), hits: [] }),
  rules: (say) => renderRulesPage(rulesView(say)),
  "what changed": (say) => changePage(say),
};

/** What a person reads of a page: its text and its tooltips. The title of the browser's tab is left out. */
function read(html: string): string {
  const body = html.replace(/<(title|style|script)>[\s\S]*?<\/\1>/g, "");
  const tooltips = [...body.matchAll(/ title="([^"]*)"/g)].map((match) => match[1]);
  return [body.replace(/<[^>]*>/g, ""), ...tooltips].join("\n");
}

describe("unseen signs on the pages of the console", () => {
  it.each(Object.keys(PAGES))("are all shown by their number on the page: %s", (page) => {
    const text = read(PAGES[page](signed));
    expect([...new Set([...text.matchAll(/([A-Za-z]*)[\u202E\u200B]/g)].map((match) => `${page}: ${match[1]}`))]).toEqual([]);
    expect(text).toContain("\u27e8U+202E\u27e9\u27e8U+200B\u27e9");
  });

  const shownBy = (text: string): string => textLine(text).replace(/<[^>]*>/g, "");

  it.each([
    "می\u200cخواهم کتاب\u200cها", "علم\u200cہند", "क्\u200dष हिन्दी", "दर्\u200dया", "র\u200d্যাব", "ශ්\u200dරී ලංකා", "ರಾಜ್\u200cಕುಮಾರ್", "க்\u200cஷ",
    "👩\u200d👩\u200d👧 🏳️\u200d🌈 ❤️\u200d🔥 1️⃣ ☎️ #️⃣", "葛\u{e0100}", "مرحبا",
  ])("leave the word or sign '%s' as it is", (word) => {
    expect(shownBy(word)).toBe(word);
  });

  it.each([
    "pay\u200cment", "ab\u200dc", "می\u200c خ", "می\u200c\u200cخ", "ا\u200c", "a\ufe0f", "a\u{e0101}\u{e0102}", "x\u034fy", "label\u202e", "1\u200c2", "क\u200b",
    "a\u17b4", "a\u180b", "a\u180f", "x\u{e0fff}", "x\u{1d173}",
  ])("show the sign in %j", (word) => {
    expect(shownBy(word)).toContain("\u27e8U+");
  });

  it("show every sign Unicode says is drawn as nothing, where it belongs to nothing before it", () => {
    const hidden: string[] = [];
    for (let code = 0; code <= 0xe0fff; code++) {
      const sign = String.fromCodePoint(code);
      if (/\p{Default_Ignorable_Code_Point}/u.test(sign) && !shownBy(`a${sign}b`).includes("\u27e8U+")) hidden.push(code.toString(16));
    }
    expect(hidden).toEqual([]);
  }, 60_000);

  it("are shown in the words of a link of the knowledge base, wherever it leads", () => {
    const targets = ["#there", "INDEX.md", "stock.md", "../decisions/a.md", "//elsewhere", "javascript:x", "https://example.org", "/root", "other.txt"];
    const intro = targets.map((target, index) => `[${signed(`words${index}`)}](${target})`).join(" ");
    const text = read(renderKnowledgeIndexPage({ ...context((field) => field), exists: true, intro, stack: null, topics: [] }));
    expect([...text.matchAll(/words\d\u202E/g)]).toEqual([]);
  });

  it("leave what a form sends back and what a link leads to exact", () => {
    const cards = PAGES["open card"](signed);
    expect(cards).toContain(`value="${signed("label")}"`);
    expect(renderKnowledgeSearchPage({ ...context(signed), query: signed("query"), hits: [] })).toContain(`value="${signed("query")}"`);
    expect(renderProjectPage({ ...projectView(signed), slug: signed("slug") } as any)).toContain(`href="/knowledge/${signed("slug")}"`);
  });

  it("are not found in the line ends of Windows", () => {
    const windows: Sign = (field) => `${field}\r\nnext`;
    const plain: Sign = (field) => `${field}\nnext`;
    for (const page of ["answered card", "project", "rules"]) expect(read(PAGES[page](windows)).replace(/\r/g, "")).toBe(read(PAGES[page](plain)));
    expect(read(changePage((field) => field, "\r"))).not.toContain("U+000D");
  });

  it("are not found in letters of any script or in joined emoji", () => {
    const words = "Zażółć Ελληνικά עברית العربية हिन्दी 中文 한글 👩‍👩‍👧 🏳️‍🌈 👨🏽‍💻";
    const say: Sign = () => words;
    for (const page of Object.keys(PAGES)) expect(read(PAGES[page](say))).not.toContain("\u27e8U+");
    expect(read(PAGES["answered card"](say))).toContain(words);
    expect(read(PAGES["what changed"](say))).toContain(words);
  });

  it("are looked for on every file of the console that draws a page", () => {
    const source = join(__dirname, "..");
    const drawing = ["dashboard", "what-changed"]
      .flatMap((folder) => readdirSync(join(source, folder)).map((name) => `${folder}/${name}`))
      .filter((file) => /<(div|p|span|a|li|h[1-6])[ >]/.test(readFileSync(join(source, file), "utf-8")));
    expect(drawing.sort()).toEqual([...IN_SCOPE, ...OUT_OF_SCOPE].sort());
  });
});
