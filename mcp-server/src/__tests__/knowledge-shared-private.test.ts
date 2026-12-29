import { existsSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { foldedStatement, parseIndex, parsePage, withoutComments } from "../knowledge/page";
import { linkTargets } from "../knowledge/shared-rules";
import { PROJECT, REPOSITORY, SLOTS, makeSharedFixture, put, type SharedFixture } from "./helpers/shared-fixture";

/**
 * A workspace filled with one file of every kind, each with a mark of its own. None is let onto a
 * shared page as a source or a link, and no mark reaches anything git would take in the repository.
 */

let shop: SharedFixture;

/** From the workspace's project folder; a leading ../ leads to the workspace itself. */
const PRIVATE = [
  "project.md",
  "summary.md",
  "todos.md",
  "roadmap.md",
  "now.md",
  "decisions/2026-05-05-private.md",
  "specs/private.md",
  "plans/20260505-private.md",
  "state/meta.yaml",
  "state/notes/private.md",
  "history/private.md",
  "knowledge/private-page.md",
  "../../memory/private.md",
  "../../memory/MEMORY.md",
  "../../profile.md",
  "../../conventions.md",
  "../../tasks.md",
  "../../journal/2026-05-05.md",
  "../../inbox/private.md",
  "../../areas/private.md",
  "../../reports/private.md",
  "../../growth/goals.md",
  "../../decisions/private.md",
];
const mark = (at: number): string => `quokka${at}`;

beforeAll(async () => {
  shop = await makeSharedFixture("knowledge-shared-private-");
  PRIVATE.forEach((path, at) => {
    const head = path === "project.md" ? `**Shared pages**: ${REPOSITORY}\n\n` : "";
    put(join(shop.own, path), `${head}# Title ${mark(at)}\n\nText ${mark(at)}.\n`);
  });
}, 60_000);
afterAll(() => shop.cleanup());

const marksIn = (text: string): string[] => text.match(/quokka\d+/g) ?? [];
const nothingWritten = (): void => {
  for (const [name, content] of shop.takenBy()) expect([name, marksIn(`${name} ${content}`)]).toEqual([name, []]);
  expect(existsSync(join(shop.repository, "docs", "project", "knowledge"))).toBe(false);
};
const refusedWithout = (pages: unknown[]): string => {
  const { status, answer } = shop.propose(pages);
  expect(status).toBe(1);
  expect(marksIn(String(answer.error))).toEqual([]);
  nothingWritten();
  return String(answer.error);
};

/** The path as a shared page would have to write it, from docs/project/ and from its knowledge folder. */
const ways = (path: string): { source: string; link: string } => {
  const file = join(shop.own, path);
  return { source: relative(join(shop.repository, "docs", "project"), file), link: relative(join(shop.repository, "docs", "project", "knowledge"), file) };
};

describe("a private file of every kind", () => {
  it.each(PRIVATE)("%s is no source, by the way from the repository or by its name in the workspace", (path) => {
    for (const source of [ways(path).source, path, join(shop.own, path)]) {
      expect(refusedWithout([{ topic: "leak", answer: "x", facts: [{ says: "Bread is baked.", source }] }])).toContain("leak:");
    }
    refusedWithout([{ topic: "leak", answer: "x", facts: [{ says: "Bread is baked.", source: `${REPOSITORY}:${ways(path).source}` }] }]);
  });

  it.each(PRIVATE)("%s is no link, in a statement, a title, a name, the index line, the log or the first paragraph", (path) => {
    const { link } = ways(path);
    const linked = `[see](${link})`;
    for (const change of [
      { facts: [{ ...SLOTS.facts[0], says: `Slots, ${linked}.` }] },
      { title: `Slots ${linked}` },
      { aliases: [linked] },
      { answer: linked },
      { changed: linked },
    ]) {
      expect(refusedWithout([{ ...SLOTS, ...change }])).toContain("pickup-slots");
    }
    const about = shop.propose([SLOTS], { about: linked });
    expect(about.status).toBe(1);
    nothingWritten();
  });

  it("is not reached by an absolute address, a file address, a link by reference, a picture or a link in the code's repository", () => {
    const file = join(shop.own, "todos.md");
    symlinkSync(file, join(shop.repository, "src", "peek.md"));
    for (const target of [file, `file://${file}`, `<${ways("todos.md").link}>`, `${ways("todos.md").link} "title"`, "%2e%2e/%2e%2e/todos.md", "../../../src/peek.md", "~/notes.md"]) {
      refusedWithout([{ ...SLOTS, facts: [{ ...SLOTS.facts[0], says: `Slots, [see](${target}).` }] }]);
    }
    refusedWithout([{ ...SLOTS, facts: [{ ...SLOTS.facts[0], says: `Slots ![see](${ways("todos.md").link})` }] }]);
    refusedWithout([{ ...SLOTS, facts: [{ ...SLOTS.facts[0], says: `Slots <a href="${ways("todos.md").link}">see</a>` }] }]);
  });

  it("is no source through a link in the code's repository that leads to it", () => {
    expect(refusedWithout([{ ...SLOTS, facts: [{ says: "Bread is baked.", source: `${REPOSITORY}:src/peek.md` }] }])).toContain("leads out of");
  });

  it("and what docs/project/ does not hold is no source and no link: another file of the folder, a decision that is not there", () => {
    put(join(shop.repository, "docs", "project", "README.md"), "# First page\n");
    for (const source of ["README.md", "decisions/../README.md"]) {
      const { status, answer } = shop.propose([{ ...SLOTS, facts: [{ says: "Bread is baked.", source }] }]);
      expect([source, status]).toEqual([source, 1]);
      expect(String(answer.error)).toContain("no decision in docs/project/decisions/");
    }
    const { answer } = shop.propose([{ ...SLOTS, facts: [{ ...SLOTS.facts[0], says: "Slots, [see](../decisions/2026-01-01-nowhere.md)." }] }]);
    expect(String(answer.error)).toContain("a link points to what is not in the repository");
    expect(existsSync(join(shop.repository, "docs", "project", "knowledge"))).toBe(false);
  });

  it("while a web address, the code and a decision of the folder may be linked", () => {
    const { text } = shop.write([{ ...SLOTS, facts: [{ ...SLOTS.facts[0], says: "Slots, [code](../../../src/slots.ts), [why](../decisions/2026-03-04-counter.md), [site](https://example.org/a), `[not](../../x.md)`." }] }]);
    expect(text).toContain("https://example.org/a");
    expect(marksIn(String(text))).toEqual([]);
    expect(shop.run("validate", { project: PROJECT }).answer.violations.filter(({ rule }: { rule: string }) => rule.startsWith("knowledge-source"))).toEqual([]);
  });
});

describe("a sign nobody sees", () => {
  const HIDDEN: [string, string][] = [
    ["the code that conceals text in a terminal", "\u001b[8mrye"],
    ["a code that wipes the line", "rye\u001b[1K"],
    ["a backspace", "rye\b\b\b"],
    ["a line separator", "a\u2028rye"],
    ["a private-use sign", "a\uE000rye"],
    ["variation signs", "a\u{E0101}\u{E0120}"],
    ["a sign with no width", "a\u200brye"],
    ["the blank of Braille", "a\u2800rye"],
  ];
  const FIELDS: [string, (text: string) => [Record<string, unknown>, Record<string, unknown>]][] = [
    ["the line of the index", (text) => [{ answer: text }, {}]],
    ["the first paragraph of the index", (text) => [{}, { about: text }]],
    ["a title", (text) => [{ title: text }, {}]],
    ["another name", (text) => [{ aliases: [text] }, {}]],
    ["a statement", (text) => [{ facts: [{ ...SLOTS.facts[0], says: text }] }, {}]],
    ["the log", (text) => [{ changed: text }, {}]],
  ];

  it.each(FIELDS)("is refused in %s, whichever it is", (_field, change) => {
    // The first paragraph is written into a new index alone.
    rmSync(join(shop.repository, "docs", "project", "knowledge"), { recursive: true, force: true });
    const before = shop.takenBy();
    for (const [kind, hidden] of HIDDEN) {
      const [page, more] = change(`Said openly ${hidden} so.`);
      expect([kind, shop.propose([{ ...SLOTS, ...page }], more).status]).toEqual([kind, 1]);
    }
    expect(shop.takenBy()).toEqual(before);
  });

  it("while an emoji of several parts is drawn and so may stand", () => {
    const { status } = shop.propose([{ ...SLOTS, answer: "Baked by \u{1F469}\u200d\u{1F373} \u2764\uFE0F." }], { about: "Bread \u{1F35E}." });
    expect(status).toBe(0);
  });
});

describe("a link into the workspace", () => {
  const link = (): string => ways("todos.md").link;

  it.each([
    ["between two escaped backticks", (to: string) => `\\\` [a](${to}) \\\``],
    ["after an escaped backtick and before a real one", (to: string) => `\\\` [a](${to}) \`x\``],
    ["in a frame", (to: string) => `<iframe src="${to}"></iframe>`],
    ["in an embedded object", (to: string) => `<object data="${to}"></object>`],
    ["in the second address of an element", (to: string) => `<video src="https://example.org/a" poster="${to}"></video>`],
    ["in a set of pictures", (to: string) => `<img srcset="https://example.org/a 1x, ${to} 2x">`],
    ["in a style", (to: string) => `<div style="background: url(${to})">a</div>`],
  ])("is refused %s", (_way, says) => {
    const before = shop.takenBy();
    const { status, answer } = shop.propose([{ ...SLOTS, topic: "leak", facts: [{ ...SLOTS.facts[0], says: says(link()) }] }]);
    expect(status).toBe(1);
    expect(String(answer.error)).toContain("link");
    expect(shop.takenBy()).toEqual(before);
  });

  it("is refused on a standing page where only the whole statement shows it outside code", () => {
    shop.write([SLOTS]);
    const file = join(shop.repository, "docs", "project", "knowledge", "pickup-slots.md");
    writeFileSync(file, readFileSync(file, "utf-8").replace("lasts ten minutes.", `lasts \`ten\n  minutes\` [a](${link()}) \`now\`.`));
    const { status, answer } = shop.propose([{ topic: "pickup-slots" }]);
    expect(status).toBe(1);
    expect(String(answer.error)).toContain("link");
  });
});

describe("a link in a name that the file folds", () => {
  it("is refused wherever the fold falls", () => {
    const before = shop.takenBy();
    for (let length = 40; length < 90; length += 3) {
      const alias = `${"slot ".repeat(20).slice(0, length).trim()} [a]( ${ways("todos.md").link} )`;
      expect([length, shop.propose([{ ...SLOTS, topic: "leak", aliases: [alias] }]).status]).toEqual([length, 1]);
    }
    expect(shop.takenBy()).toEqual(before);
  });
});

describe("a definition of a link behind a sign of a list or a quote", () => {
  // A topic of its own: other tests here leave a link on the standing page, which would refuse by itself.
  it.each(["", "* ", "1. ", "2) ", "> ", "> - "])("is a link still, as \"%s[notes]: address\"", (sign) => {
    const address = ways("todos.md").link;
    const { status, answer } = shop.propose([{ topic: "leak", answer: "x", facts: [{ ...SLOTS.facts[0], says: `${sign}[notes]: ${address}` }] }]);
    expect(status).toBe(1);
    expect(String(answer.error)).toContain("a link");
  });
});

describe("a definition of a link", () => {
  it.each(["[`n`]:", "[the `n`]:"])("is one with code in its label, as %s", (label) => {
    const { status, answer } = shop.propose([{ topic: "leak", answer: "x", facts: [{ ...SLOTS.facts[0], says: `${label} ${ways("todos.md").link}` }] }]);
    expect(status).toBe(1);
    expect(String(answer.error)).toContain("a link");
  });

  it.each(["[WIP]: the wheel turns slowly now", "[Beta]: only on Mondays, see the till"])("is none in \"%s\"", (says) => {
    const { status, answer } = shop.propose([{ topic: "leak", answer: "x", facts: [{ ...SLOTS.facts[0], says }] }]);
    expect([status, answer.error]).toEqual([0, undefined]);
  });

  it.each([
    "[n]: ../a",
    "- > 1. [n]: ../a",
    "[n]:../a",
    "[n]: ../a \"title\"",
    "[n]: ../a 'a \\' title'  ",
    "[n]: ../a (title)",
    "[n]: <../a>",
    "[n]: <../a> \"title\"",
    "[n]: ../a \"a title that goes on",
    "[n]: ../a 'a title that goes on",
    "[n]: ../a (a title that goes on",
    "[`n`]: ../a",
  ])("is read from %s", (line) => {
    expect(linkTargets(line)).toEqual(["../a"]);
  });

  it.each(["[n]: ../a and more", "[n]: ../a \"title\" and more", "[n]: <../a>\"title\"", "[n]: <../a> more", "[n]: ../a (see (b))", "`[n]: ../a`", "[n] : ../a"])("is not read from %s", (line) => {
    expect(linkTargets(line)).toEqual([]);
  });

  it.each(["[a](<../a b>)", "![a](<../a b>)", "`x` [a](<../a b>) `y`", "\\` [a](<../a b>) \\`", "``a`b`` [a](<../a b>)", "`` ` [a](<../a b>)"])("leaves the links of %s as they were", (line) => {
    expect(linkTargets(line)).toEqual(["../a b"]);
  });

  it.each(["`[a](../a)`", "``a ` [a](../a) ``", "```x` `` [a](../a)```"])("finds no link in the code of %s", (line) => {
    expect(linkTargets(line)).toEqual([]);
  });
});

describe("a long line made to be hard", () => {
  const manyRuns = (length: number): string => {
    let line = "";
    for (let run = 1; line.length < length; run++) line += `${"`".repeat(run)}a`;
    return line;
  };
  // Each is read in a few milliseconds. A pattern that tries the line again from each place takes several seconds.
  it.each<[string, (line: string) => unknown, () => string]>([
    ["signs of a list, spaced", linkTargets, () => `${"*   ".repeat(20)}x`],
    ["comments opened and never closed", withoutComments, () => "<!--".repeat(150_000)],
    ["blanks before the end of a statement", foldedStatement, () => `a${" ".repeat(200_000)}b`],
    ["links' texts opened before a statement's end", foldedStatement, () => "([".repeat(120_000)],
    ["links' addresses opened before a statement's end", foldedStatement, () => "([](".repeat(80_000)],
    ["addresses in angles opened", linkTargets, () => "](<a ".repeat(80_000)],
    ["addresses of one machine opened", linkTargets, () => "<file:".repeat(70_000)],
    ["runs of backticks of every length", linkTargets, () => manyRuns(4_000_000)],
    ["a section's heading of blanks", (line) => parsePage(line, "a"), () => `## a${" ".repeat(5_000)}b`],
    ["a title of blanks", parseIndex, () => `# a${" ".repeat(5_000)}b`],
  ])("holds nothing up: %s", (_said, read, make) => {
    const line = make();
    const began = Date.now();
    read(line);
    expect(Date.now() - began).toBeLessThan(2500);
  }, 120_000);
});
