import { findPattern, PATTERN_NAMES, PATTERNS, proseOf, type PatternName } from "../rules/patterns";

const DASH = "\u2014";
const APOSTROPHE = "\u2019";
const ROCKET = "\u{1f680}";
const KEY = "\u{1f511}";
const CHECK_MARK = "\u2705";

const lines = (...parts: string[]): string => parts.join("\n");

/** Invented texts that hold each pattern, in several forms, with how often it stands there. */
const HOLDING: Record<PatternName, [name: string, text: string, times: number][]> = {
  "chat-markup": [
    ["a reference to a source", "The bridge was built in 1911 :contentReference[oaicite:1]{index=1}.", 1],
    ["two names of search results", "It opened in May turn0search0 and closed in June citeturn12view3.", 2],
    ["a citation's name", "See the report [oai_citation:0].", 1],
  ],
  "unfilled-placeholder": [
    ["a source and a place to paste", "Read more at INSERT_SOURCE_URL and PASTE_THE_LINK_HERE.", 2],
    ["a date with no month", "Accessed on 2025-XX-XX.", 1],
  ],
  "not-just-but": [
    ["with but also", "The garden is not just a place to rest, but also a place to learn.", 1],
    ["with only, over two lines", "The bakery sells not only bread\nbut cakes too.", 1],
    ["with a second half that says what it is", `This is not merely a shop ${DASH} it${APOSTROPHE}s a promise.`, 1],
    ["with a number that holds a point", "It is not simply 2.5 times faster, but also smaller.", 1],
  ],
  "not-this-it-is-that": [
    ["in one sentence", "It's not a tool, it's a partner.", 1],
    ["over two sentences", "This is not a shop. It is a home for readers.", 1],
    ["with the curly apostrophe and a dash", `The library isn${APOSTROPHE}t a building${DASH}it${APOSTROPHE}s an idea.`, 1],
  ],
  "clause-on-the-end": [
    ["that says what it shows", "The festival drew a crowd, highlighting the town's love of music.", 1],
    ["twice, the last with no point", "Rain fell all week, underscoring the need for a roof. The hall filled, reflecting years of work", 2],
  ],
  "closing-words": [
    ["as the last paragraph", "The path is long.\n\nIn conclusion, bring water.", 1],
    ["in three paragraphs", "Overall, it works.\n\nIn summary it works.\n\nDespite these challenges, it works.", 3],
  ],
  "bold-list": [
    ["with the colon inside", lines("- **Faster setup:** The wizard asks less.", "- **Better search:** Every page is found.", "- **Clear prices:** Nothing is hidden."), 1],
    ["with the colon outside and a plain item among them", lines("1. **Setup**: It asks less.", "2. **Search**: It finds more.", "3. A word on prices.", "4. **Prices**: They are clear."), 1],
    ["twice, parted by a paragraph", lines("* **One:** It is.", "* **Two:** It is.", "* **Three:** It is.", "", "Then the second.", "", "* **One:** It is.", "* **Two:** It is.", "* **Three:** It is."), 2],
  ],
  "emoji-opening": [
    ["before a heading", `## ${ROCKET} Getting started`, 1],
    ["before items, one of them bold", lines(`- ${ROCKET} Fast`, `- **${KEY} Safe** by default`), 2],
  ],
};

/** Invented texts that come near each pattern and do not hold it. */
const NEAR: Record<PatternName, [name: string, text: string][]> = {
  "chat-markup": [
    ["words that only look alike", "The content reference is in return0search0 and in turn 0 of the search."],
    ["a name in inline code", "A chat program leaves `contentReference[oaicite:1]` behind."],
    ["a fenced block", lines("```", "turn0search0", "```")],
  ],
  "unfilled-placeholder": [
    ["a template's own fields", "Dear {{name}}, your visit is on 2025-XX-XX."],
    ["fields a reader is to replace", "Replace [Year], <name> and YYYY-MM-DD, and set YOUR_API_KEY."],
    ["a setting in capitals", "Raise INSERT_BATCH_SIZE when the import is slow."],
    ["the form named in inline code", "Never leave `INSERT_SOURCE_URL` in a page."],
  ],
  "not-just-but": [
    ["a plain sentence with not and but", "The shop is not open on Monday, but the bakery is."],
    ["not just, with nothing set against it", "This is not just for children."],
    ["the two halves in two sentences", "It is not only cheap. The colour is nice, but the handle is short."],
    ["a quoted line", "> It is not just a shop, but also a home."],
  ],
  "not-this-it-is-that": [
    ["how something stands", "The job is not running, it is stopped."],
    ["where something is", "This is not the folder. It is in the one beside it."],
    ["two things", "The first is not a lock. The second one is the lock."],
  ],
  "clause-on-the-end": [
    ["verbs in a list", "The editor does folding, highlighting and printing."],
    ["a verb that opens the sentence", "Ensuring the door is shut, she left."],
    ["a means, with by", "It keeps order by ensuring that each step waits."],
  ],
  "closing-words": [
    ["inside a paragraph", "It is long.\nOverall, it works, and in summary it is fine."],
    ["overall as an ordinary word", "Overall structure of the page\n\nThe overall length is ten."],
  ],
  "bold-list": [
    ["terms with their meanings", lines("- Slug: the short name of a page.", "- Draft: a page nobody sees.", "- Owner: who answers for it.")],
    ["bold terms that a sentence goes on from", lines("- **Slug**: the short name.", "- **Draft**: not seen yet.", "- **Owner**: who answers.")],
    ["options in code", lines("- **`--all`**: Every page.", "- **`--draft`**: Drafts too.", "- **`--owner`**: One owner.")],
    ["fewer than three", lines("- **Setup:** It asks less.", "- **Search:** It finds more.")],
    ["the smaller part of a list", lines("- **A:** It is.", "- **B:** It is.", "- **C:** It is.", "- Plain.", "- Plain.", "- Plain.")],
  ],
  "emoji-opening": [
    ["a mark of how something stands", lines(`- ${CHECK_MARK} Linux`, "- \u274c Windows", "- \u26a0\ufe0f macOS")],
    ["an emoji inside a sentence", `- Ready ${ROCKET}`],
    ["a sign that is no emoji", "- \u00a9 2020 Acme"],
  ],
};

describe.each(PATTERN_NAMES)("the pattern %s", (name) => {
  it("says what it finds and where that was published", () => {
    expect(PATTERNS[name].finds).toMatch(/\.$/);
    expect(PATTERNS[name].source).toMatch(/https:\/\//);
  });

  it.each(HOLDING[name])("is found: %s", (_form, text, times) => {
    expect(findPattern(name, text)).toHaveLength(times);
    expect(findPattern(name, text)).toEqual(findPattern(name, text));
  });

  it.each(NEAR[name])("is not found: %s", (_form, text) => {
    expect(findPattern(name, text)).toEqual([]);
  });
});

describe("what was found", () => {
  it("is shown with its words as they stand, inline code too", () => {
    expect(findPattern("not-just-but", "We ship not just `core` but also `extras`.")).toEqual(["not just `core` but"]);
    expect(findPattern("clause-on-the-end", "It rained,\nensuring a\ngood harvest.")).toEqual(["ensuring a good harvest"]);
  });

  it("is cut short", () => {
    const [shown] = findPattern("clause-on-the-end", `It rained, ensuring ${"more and ".repeat(15)}more.`);
    expect(shown).toHaveLength(83);
    expect(shown).toMatch(/\.\.\.$/);
  });
});

describe("the prose of a text", () => {
  it("leaves out code and quoted lines and moves nothing", () => {
    const text = lines("One `two` three", "> four", "~~~ts", "five", "```", "~~~", "six ``se`ven`` eight");
    const prose = proseOf(text);
    expect(prose).toHaveLength(text.length);
    expect(prose.match(/\w+/g)).toEqual(["One", "three", "six", "eight"]);
    expect(prose.indexOf("eight")).toBe(text.indexOf("eight"));
  });

  it("reads a lone backtick as itself, and a block that is never closed to the end", () => {
    expect(proseOf("a ` b\n\nc ` d")).toBe("a ` b\n\nc ` d");
    expect(proseOf("a\n```\nb").trim()).toBe("a");
  });
});

describe("the time a pattern takes", () => {
  it.each([
    ["a frame begun again and again", "not just "],
    ["a frame with its first half alone", "it is not a thing, "],
    ["clauses with no end", ", ensuring a"],
    ["backticks of every length", "` `` ``` ```` "],
    ["empty lines", "\n \n"],
    ["spaces", "\n                "],
    ["items that open in bold", "- **a\n"],
    ["capitals with lines", "INSERT_A_"],
    ["braces", "{{a "],
  ])("grows with the length of the text and no faster: %s", (_name, piece) => {
    const timeOf = (length: number): number => {
      const text = piece.repeat(Math.ceil(length / piece.length));
      const start = performance.now();
      for (const name of PATTERN_NAMES) findPattern(name, text);
      return performance.now() - start;
    };
    timeOf(50_000);
    const short = timeOf(100_000);
    const long = timeOf(800_000);
    // Eight times the text: a time that grew with its square would be 64 times.
    expect(long).toBeLessThan(Math.max(short, 10) * 24);
  });
});
