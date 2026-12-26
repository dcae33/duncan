import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { maskTexts, secondLook, secretsIn, unmask } from "../hand-over/mask";
import { parseNameList, readLists, type Lists } from "../hand-over/names";

/** A random source that a seed decides, so that a failing run can be run again. */
function seeded(seed: number): (bound: number) => number {
  let state = seed;
  return (bound) => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return (((value ^ (value >>> 14)) >>> 0) / 4294967296 * bound) | 0;
  };
}

const lists: Lists = {
  names: [
    { name: "Ada Example", parts: true },
    { name: "Zoë Placeholder", parts: false },
    { name: "Brombacher", parts: false },
    { name: "O'Sample", parts: false },
  ],
  stay: [],
};

const mask = (texts: string[], given: Lists = lists, seed = 1) => maskTexts(texts, given, seeded(seed));
const one = (text: string, given: Lists = lists): string => mask([text], given).texts[0];

/** The test's own way of looking: no capitals, no spaces, no marks on letters. */
const flat = (text: string): string => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, "");

interface Planted {
  value: string;
  /** What stands before it on its line, for a number that only a word makes a telephone number. */
  before?: string;
  also?: string[];
}

const planted: Planted[] = [
  { value: "Ada Example", also: ["Ada", "Example"] },
  { value: "ADA EXAMPLE" },
  { value: "ada\n   example", also: ["ada", "example"] },
  { value: "Ada’s", also: ["Ada"] },
  { value: "Zoë Placeholder" },
  { value: "Zoë Placeholder".normalize("NFD") },
  { value: "zoë    PLACEHOLDER" },
  { value: "Brombacher_2", also: ["Brombacher"] },
  { value: "owner_Brombacher", also: ["Brombacher"] },
  { value: "brombacher-notes", also: ["brombacher"] },
  { value: "brombacher.draft", also: ["brombacher"] },
  { value: "Brombacher7", also: ["Brombacher"] },
  { value: "O’Sample", also: ["Sample"] },
  { value: "ada.lovelace+x@example.com" },
  { value: "o'neil@mail.example.org" },
  { value: "Grace.Hopper@Example.COM" },
  { value: "DE89 3704 0044 0532 0130 00", also: ["3704 0044"] },
  { value: "DE89370400440532013000" },
  { value: "GB82 WEST 1234 5698 7654 32", also: ["5698 7654"] },
  { value: "CH9300762011623852957" },
  { value: "+44 7700 900123", also: ["7700 900123", "900123"] },
  { value: "0044 7700 900456", also: ["900456"] },
  { value: "+41 (0)79 000 00 00", also: ["000 00 00"] },
  { value: "07700 900789", before: "Tel. ", also: ["900789"] },
  { value: "(030) 5550-1234", before: "phone: ", also: ["5550-1234"] },
  { value: "https://ada:pw@files.example.com/x", also: ["ada:pw"] },
  { value: "https://example.com/reset?token=abc123", also: ["abc123"] },
  { value: "https://example.com/doc#section-of-somebody", also: ["somebody"] },
  { value: "https://example.com/people/Ada%20Example/cv", also: ["Ada%20Example"] },
  { value: "https://example.com/u/brombacher", also: ["brombacher"] },
  { value: "https://example.com/mail/grace@example.com", also: ["grace@"] },
  { value: "https://example.com/d/9fK2mQ7xLp4ZrT8wVb1N", also: ["9fK2mQ7x"] },
  { value: "www.example.com/?who=me", also: ["who=me"] },
];

const places: [string, (held: string) => string][] = [
  ["a sentence", (held) => `We spoke with ${held} and then went on.`],
  ["a table", (held) => `| who | what |\n|---|---|\n| ${held} | done |`],
  ["a code line", (held) => `const owner = "${held}";`],
  ["a list", (held) => `- first\n- ${held}\n- last`],
  ["an address", (held) => `${held}\n12 Invented Street\nSpringfield`],
];

describe("a planted value", () => {
  it.each(planted.map((entry) => [entry.value, entry] as const))("%j is gone from every place and comes back", (_value, entry) => {
    for (const [place, put] of places) {
      const text = put(`${entry.before ?? ""}${entry.value}`);
      const masked = mask([text]);
      for (const gone of [entry.value, ...(entry.also ?? [])]) expect([place, flat(masked.texts[0]).includes(flat(gone))]).toEqual([place, false]);
      expect(unmask(masked.texts[0], masked.table)).toEqual({ text, unknown: [] });
      expect(secondLook(masked.texts[0], lists)).toEqual([]);
      expect(secondLook(text, lists)).not.toEqual([]);
    }
  });
});

describe("stand-ins", () => {
  it("are of five kinds and counted by the values of a kind", () => {
    const masked = mask(["Ada Example, ada@example.com, +44 7700 900123, DE89 3704 0044 0532 0130 00, https://example.com/?a=1, Brombacher"]);
    expect(masked.texts[0].replace(/\d+/g, "n")).toBe("PERSON_n, EMAIL_n, PHONE_n, ACCOUNT_n, LINK_n, PERSON_n");
    expect(masked.counts).toEqual({ PERSON: 2, EMAIL: 1, PHONE: 1, ACCOUNT: 1, LINK: 1 });
  });

  it("are one for two spellings of one value, and the way back gives the first", () => {
    const masked = mask(["ADA EXAMPLE and Ada Example", "ada  example; +44 7700 900123 or +447700900123; A@Example.com a@example.com"]);
    expect(masked.counts).toMatchObject({ PERSON: 1, PHONE: 1, EMAIL: 1 });
    expect(unmask(masked.texts[1], masked.table).text).toBe("ADA EXAMPLE; +44 7700 900123 or +44 7700 900123; A@Example.com A@Example.com");
  });

  it("run from one to the count in each request, and the number of one value changes from request to request", () => {
    const texts = ["Ada Example, Brombacher, Zoë Placeholder, O'Sample, a@example.com, b@example.com"];
    const seen = new Set<string>();
    for (let seed = 0; seed < 60; seed++) {
      const masked = mask(texts, lists, seed);
      const numbers = [...masked.texts[0].matchAll(/PERSON_(\d+)/g)].map((match) => Number(match[1]));
      expect([...numbers].sort()).toEqual([1, 2, 3, 4]);
      seen.add(masked.texts[0].split(",")[0]);
    }
    expect([...seen].sort()).toEqual(["PERSON_1", "PERSON_2", "PERSON_3", "PERSON_4"]);
  });

  it("take a digit behind a name with them, so that no stand-in turns into another", () => {
    const text = "Brombacher1 Brombacher12 Brombacher";
    const masked = mask([text]);
    expect(masked.texts[0]).toMatch(/^PERSON_[123] PERSON_[123] PERSON_[123]$/);
    expect(unmask(masked.texts[0], masked.table).text).toBe(text);
  });

  it("are found beside an underscore on the way back, and number 1 not inside number 12", () => {
    const table = { values: { PERSON_1: "Ada", PERSON_12: "Grace" }, ownShapes: [] };
    expect(unmask("x_PERSON_1_y PERSON_12 PERSON_2", table)).toEqual({ text: "x_Ada_y Grace PERSON_2", unknown: ["PERSON_2"] });
  });

  it("leave a shape the text held already: numbers start above it and the way back does not call it unknown", () => {
    const text = "PERSON_7 and EMAIL_2 wrote to Ada Example and x@example.com";
    const masked = mask([text]);
    expect(masked.texts[0]).toBe("PERSON_7 and EMAIL_2 wrote to PERSON_8 and EMAIL_3");
    expect(unmask(masked.texts[0], masked.table)).toEqual({ text, unknown: [] });
    expect(mask(["PERSON_4 alone"]).table).toEqual({ values: {}, ownShapes: ["PERSON_4"] });
    expect(unmask("PERSON_4", mask(["PERSON_4 alone"]).table).unknown).toEqual([]);
  });

  it("do not count as a name where a list holds the word of their kind", () => {
    const given = { names: [{ name: "Person", parts: false }], stay: [] };
    expect(one("PERSON_1 is a person", given)).toBe("PERSON_1 is a PERSON_2");
    expect(secondLook("PERSON_1", given)).toEqual([]);
  });

  it("leave no number behind that only shows once the find before it is out of the way", () => {
    const masked = mask(["+44 7700 900123 12+44 7700 900456 then"]);
    expect(masked.texts[0]).toMatch(/^PHONE_[12] ?PHONE_[12] then$/);
    expect(flat(masked.texts[0])).not.toContain("900456");
  });

  it("take both of two finds that overlap, as the longer one", () => {
    const given = { names: [{ name: "Ann Marie", parts: false }, { name: "Marie Lopez", parts: false }], stay: [] };
    expect(one("with Ann Marie Lopez today", given)).toBe("with PERSON_1 today");
    expect(one("mail Ada brombacher@example.com", lists)).toBe("mail PERSON_1 EMAIL_1");
  });
});

describe("what looks alike and is none", () => {
  const page = [
    "Version 1.0.25, node v24.16.0, build 2026.12.25 and 10.0.0-rc.1.",
    "On 2026-12-25 at 09:41:07.123+01:00, or 25.12.2026, 12/25/2026, 2026-12-25T09:41:07Z.",
    "commit d94f0673a984f529dc0165cd4e46c808f91e3cd4 and 71cc264bded6, sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b",
    "CHF 1'234'567.00, EUR 12,500.50, total 100000000 bytes, +15 -3 lines",
    "id 550e8400-e29b-41d4-a716-446655440000, order AB12345678, ticket #48213",
    "hosts 192.168.100.200, 10.0.0.1:8080, fe80::1ff:fe23:4567:890a",
    "lodash@4.17.21, @types/node@24.1.0, react@18.2.0-beta.next, pkg@v1.2.3-alpha.rc, name@latest",
    "git@github.com:invented/project.git and ssh://git@invented.test/invented/project.git",
    "https://invented.test/docs/how-to-set-up-the-build-in-2026 and http://localhost:3000/health",
    "Call the function, then call it again in 2026-12-25.",
    "Adamant examples: Adaline, Examplery, Brombachers",
  ].join("\n");

  it("comes back unchanged and is no find of the second look", () => {
    const masked = mask([page]);
    expect(masked.texts[0]).toBe(page);
    expect(masked.table).toEqual({ values: {}, ownShapes: [] });
    expect(secondLook(page, lists)).toEqual([]);
  });

  it("an account number whose check digits do not hold stays", () => {
    const text = "DE88 3704 0044 0532 0130 00 and CH9300762011623852958";
    expect(mask([text]).counts.ACCOUNT).toBe(0);
  });

  it("names the groups of digits that might be a telephone number and leaves them", () => {
    const masked = mask(["reach 079 000 00 00 or 044-555-01-23, not 2026-12-25 and not 1.0.25"]);
    expect(masked.texts[0]).toContain("079 000 00 00");
    expect(masked.left).toEqual(["079 000 00 00", "044-555-01-23"]);
  });
});

describe("the second list", () => {
  const given: Lists = { names: [{ name: "Ada Example", parts: true }, { name: "Brombacher", parts: false }], stay: ["example", "brombacher"] };

  it("wins over a listed name, and says which word kept one", () => {
    const masked = mask(["An Example by Ada Example and BROMBACHER"], given);
    expect(masked.texts[0]).toBe("An Example by PERSON_1 and BROMBACHER");
    expect(masked.kept.sort()).toEqual(["brombacher", "example"]);
    expect(secondLook(masked.texts[0], given)).toEqual([]);
  });

  it("says nothing of a word that kept nothing", () => {
    expect(mask(["nothing here"], given).kept).toEqual([]);
  });
});

describe("a secret", () => {
  it("is found with its place and kind and never its value", () => {
    const key = `ghp_${"A1b2".repeat(9)}`;
    const found = secretsIn([{ place: "wanted", text: "nothing" }, { place: "piece 1", text: `line one\nthe key ${key}` }]);
    expect(found).toEqual([{ place: "piece 1", line: 2, kind: "secret-token" }]);
    expect(JSON.stringify(found)).not.toContain(key);
  });
});

describe("texts put together from a seed", () => {
  const names = ["Ada Example", "Brombacher", "Zoë Placeholder", "O'Sample", "x.y@example.com", "+44 7700 900123", "DE89370400440532013000", "https://example.com/?q=1"];
  const glue = ["", " ", "_", "-", ".", "1", "12", "\n", ", ", " (", ") ", "PERSON_3", "word "];

  it("give the text of before back to the byte, and the second look finds nothing in the masked one", () => {
    const random = seeded(42);
    for (let run = 0; run < 600; run++) {
      const text = Array.from({ length: 1 + random(8) }, () => `${glue[random(glue.length)]}${names[random(names.length)]}${glue[random(glue.length)]}`).join(" and ");
      const masked = mask([text], lists, run);
      expect([run, unmask(masked.texts[0], masked.table)]).toEqual([run, { text, unknown: [] }]);
      expect([run, secondLook(masked.texts[0], lists)]).toEqual([run, []]);
    }
  });
});

describe("the lists", () => {
  let folder: string;
  beforeEach(async () => (folder = await mkdtemp(join(tmpdir(), "hand-over-lists-"))));
  afterEach(() => rm(folder, { recursive: true, force: true }));

  it("take a name as a text, or with its parts", () => {
    expect(parseNameList("names:\n  - Brombacher\n  - name: Ada Example\n    parts: true\nstay: [Mark]\n", "masking.yaml")).toEqual({
      names: [{ name: "Brombacher", parts: false }, { name: "Ada Example", parts: true }],
      stay: ["Mark"],
    });
    expect(parseNameList("", "masking.yaml")).toEqual({ names: [], stay: [] });
  });

  it.each([
    ["an unknown key", "names: []\nkeep: [x]\n", /masking\.yaml.*keep/],
    ["an entry that is no text", "names:\n  - 12\n", /masking\.yaml.*names\.0/],
    ["no YAML", "names: [Brombacher\n", /masking\.yaml.*YAML/],
  ])("stop at %s, with the place and without the name", (_case, text, reason) => {
    expect(() => parseNameList(text, "masking.yaml")).toThrow(reason);
    expect(() => parseNameList(text, "masking.yaml")).not.toThrow(/Brombacher/);
  });

  it("count the names of every place and the words that stay only of the places that keep, and say what is missing", async () => {
    const [mine, other, gone] = ["mine", "other", "gone"].map((name) => join(folder, `${name}.yaml`));
    await writeFile(mine, "names: [Brombacher]\nstay: [Mark]\n");
    await writeFile(other, "names: [Ada]\nstay: [Brombacher]\n");
    expect(await readLists([{ path: mine, keeps: true }, { path: other, keeps: false }, { path: gone, keeps: true }])).toEqual({
      names: [{ name: "Brombacher", parts: false }, { name: "Ada", parts: false }],
      stay: ["Mark"],
      missing: [gone],
    });
    await mkdir(gone);
    await expect(readLists([{ path: gone, keeps: true }])).rejects.toThrow(/gone\.yaml cannot be read/);
  });
});

describe("a sign that draws nothing", () => {
  const signs = ["\u200d", "\u200c", "\ufe0f", "\u034f"];
  const numbered = signs.map((sign) => [`U+${sign.charCodeAt(0).toString(16).toUpperCase()}`, sign] as const);
  const within = (value: string, sign: string): string => `${value.slice(0, 2)}${sign}${value.slice(2)}`;
  const bare = (text: string): string => flat(text.replace(/\p{Default_Ignorable_Code_Point}/gu, ""));

  it.each(numbered)("%s hides neither a name nor a value of another kind, and the way back gives the spelling it had", (_number, sign) => {
    for (const value of ["Brombacher", "Ada Example", "ada.lovelace@example.com", "+44 7700 900123", "DE89 3704 0044 0532 0130 00", "https://example.com/u/brombacher"]) {
      const text = `write to ${within(value, sign)} now`;
      const masked = mask([text]);
      expect([value, masked.texts[0].replace(/_\d+/, "")]).toEqual([value, expect.stringMatching(/^write to (PERSON|EMAIL|PHONE|ACCOUNT|LINK) now$/)]);
      expect(unmask(masked.texts[0], masked.table)).toEqual({ text, unknown: [] });
      expect(secondLook(masked.texts[0], lists)).toEqual([]);
      expect(secondLook(text, lists)).not.toEqual([]);
    }
  });

  it.each(numbered)("%s inside an invented key hides it from no check for secrets", (_number, sign) => {
    const key = `ghp_${"A1b2".repeat(9)}`;
    expect(secretsIn([{ place: "wanted", text: `one\n${within(key, sign)}` }])).toEqual([{ place: "wanted", line: 2, kind: "secret-token" }]);
  });

  it.each(numbered)("%s written in the list takes nothing from the name", (_number, sign) => {
    const given = { names: [{ name: within("Brombacher", sign), parts: false }], stay: [] };
    expect(one("ask Brombacher", given)).toBe("ask PERSON_1");
    expect(one(`ask ${within("Brombacher", sign)}`, given)).toBe("ask PERSON_1");
  });

  it("counts two spellings, with and without it, as one value", () => {
    const masked = mask([`Brom\ufe0fbacher and Brombacher`]);
    expect(masked.counts.PERSON).toBe(1);
    expect(bare(masked.texts[0])).not.toContain("brombacher");
  });

  it("is found in a Persian name, with and without the non-joiner in the list and in the text", () => {
    const [plain, joined] = ["\u06a9\u0627\u0648\u0647", "\u06a9\u0627\u200c\u0648\u0647"];
    for (const listed of [plain, joined]) {
      const given = { names: [{ name: listed, parts: false }], stay: [] };
      for (const written of [plain, joined]) {
        const masked = mask([`\u0628\u0647 ${written} \u0628\u06af\u0648`], given);
        expect([listed, written, masked.texts[0]]).toEqual([listed, written, "\u0628\u0647 PERSON_1 \u0628\u06af\u0648"]);
        expect(unmask(masked.texts[0], masked.table).text).toBe(`\u0628\u0647 ${written} \u0628\u06af\u0648`);
      }
    }
  });

  it("stays where it is in an emoji, a flag and a word on no list", () => {
    const text = "\u{1f469}\u200d\u{1f4bb} \u{1f3f3}\ufe0f\u200d\u{1f308} \u{1f1e8}\u{1f1ed} \u2764\ufe0f \u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645 \u0915\u094d\u200d\u0937 soft\u00adware";
    const masked = mask([text]);
    expect(masked.texts[0]).toBe(text);
    expect(secondLook(text, lists)).toEqual([]);
  });
});

describe("a value behind or inside written escapes", () => {
  const cases: [string, string, string][] = [
    ["a line end before a name", "log: \\nBrombacher", "log: \\nPERSON_1"],
    ["a tab before a number", "a\\t+447700900123", "a\\tPHONE_1"],
    ["both escapes of a Windows line end before an account", "x\\r\\nDE89370400440532013000", "x\\r\\nACCOUNT_1"],
    ["a colour code", "\\033[1mBrombacher\\u001b[0m", "\\033[1mPERSON_1\\u001b[0m"],
    ["a letter written as its number", "ask Zo\\u00eb Placeholder", "ask PERSON_1"],
    ["a letter written as an entity", "ask Zo&euml; Placeholder", "ask PERSON_1"],
    ["slashes written as in JSON", "https:\\/\\/example.com\\/u\\/brombacher", "LINK_1"],
    ["an at written for an address in a web address", "ada.lovelace%40example.com", "EMAIL_1"],
  ];

  it.each(cases)("%s hides nothing, and the way back gives the text as it was", (_name, text, expected) => {
    const masked = mask([text]);
    expect(masked.texts[0].replace(/_\d+/g, "_1")).toBe(expected);
    expect(unmask(masked.texts[0], masked.table).text).toBe(text);
    expect(secondLook(text, lists)).not.toEqual([]);
    expect(secondLook(masked.texts[0], lists)).toEqual([]);
  });

  it("finds a key behind a written line end", () => {
    expect(secretsIn([{ place: "wanted", text: `log\\nghp_${"A1b2".repeat(9)}` }])).toEqual([{ place: "wanted", line: 1, kind: "secret-token" }]);
  });
});

describe("a name in a script that puts no space between words", () => {
  const names = (...listed: string[]): Lists => ({ names: listed.map((name) => ({ name, parts: false })), stay: [] });

  it.each([
    ["Han", "王小明", "请问王小明昨天说了什么"],
    ["Katakana", "タナカ", "きのうタナカさんが来た"],
    ["Thai", "สมชาย", "คุณสมชายมาแล้ว"],
  ])("%s: it counts wherever it stands", (_script, name, text) => {
    expect(one(text, names(name))).toBe(text.replace(name, "PERSON_1"));
  });

  it("is found behind a Han letter though it is written in Latin ones", () => {
    expect(one("王Brombacher说")).toBe("王PERSON_1说");
  });

  it.each([
    ["Arabic, behind and", "\u0623\u062d\u0645\u062f", "\u0648\u0623\u062d\u0645\u062f", "\u0648PERSON_1"],
    ["Arabic, behind for the", "\u062d\u0633\u0646", "\u0644\u0644\u062d\u0633\u0646", "\u0644\u0644PERSON_1"],
    ["Hebrew, behind and to", "\u05d3\u05d5\u05d3", "\u05d5\u05dc\u05d3\u05d5\u05d3", "\u05d5\u05dcPERSON_1"],
  ])("%s: it counts behind the short words written onto it", (_case, name, text, expected) => {
    expect(one(text, names(name))).toBe(expected);
  });

  it("names a longer word that holds a listed name and was not replaced", () => {
    const masked = mask(["Send Brombachers order to Adaline."]);
    expect(masked.texts[0]).toBe("Send Brombachers order to Adaline.");
    expect(masked.inside).toEqual(["Brombachers", "Adaline"]);
    expect(mask(["Brombacher agreed."]).inside).toEqual([]);
  });
});

describe("values written in other ways", () => {
  const gone = (text: string): string => mask([text]).texts[0].replace(/_\d+/g, "_1");

  it.each([
    ["mail at a domain that begins with digits", "li.wei88@163.com", "EMAIL_1"],
    ["mail at git of any domain", "write to git@invented.test today", "write to EMAIL_1 today"],
    ["a wide at sign", "ada\uff20example.com", "EMAIL_1"],
    ["mail at this machine", "anna@localhost", "EMAIL_1"],
    ["a number before a date", "+44 7700 900123 2026-12-25", "PHONE_1 2026-12-25"],
    ["two numbers behind a word", "Tel 030 5550123 030 5550456", "Tel PHONE_1 PHONE_1"],
    ["narrow spaces", "+33\u202f6\u202f00\u202f00\u202f00\u202f00", "PHONE_1"],
    ["en dashes and tabs", "+44\u20137700\t900123", "PHONE_1"],
    ["digits of another script", "+\u0664\u0664 \u0667\u0667\u0660\u0660 \u0669\u0660\u0660\u0661\u0662\u0663", "PHONE_1"],
    ["a field called phoneNumber", '"phoneNumber": "2125550100"', '"phoneNumber": "PHONE_1"'],
    ["an account with narrow spaces", "DE89\u202f3704\u202f0044\u202f0532\u202f0130\u202f00", "ACCOUNT_1"],
    ["an account with dashes", "DE89-3704-0044-0532-0130-00", "ACCOUNT_1"],
    ["an account with dots", "DE89.3704.0044.0532.0130.00", "ACCOUNT_1"],
    ["an account over a line end", "DE89 3704 0044\n0532 0130 00", "ACCOUNT_1"],
    ["a card number", "card 4111 1111 1111 1111, ok", "card ACCOUNT_1, ok"],
    ["a card number before its date", "4111-1111-1111-1111 12 29", "ACCOUNT_1 12 29"],
    ["a web address without a scheme", "open example.com/reset?token=abc123 now", "open LINK_1 now"],
    ["a quoted value in a web address", 'https://example.com/s?q="abc" end', "LINK_1 end"],
  ])("%s", (_name, text, expected) => {
    expect(gone(text)).toBe(expected);
  });

  it("names every other group of six digits or more", () => {
    const text = "customer 12345678, born 010190 and 9 900 123, not 2026-12-25 09:41:07, v1.0.25, 10.0.0.1, CHF 1234567 or 1'234'567.00";
    expect(mask([text]).left).toEqual(["12345678", "010190", "9 900 123"]);
  });
});

describe("a long number that may be a card", () => {
  it.each([
    ["four groups of four", "4111 1111 1111 1111 ok", "ACCOUNT_1 ok"],
    ["the form of fifteen digits", "3782-822463-10005 ok", "ACCOUNT_1 ok"],
    ["a word for a card before it", "Kreditkarte: 4111111111111111", "Kreditkarte: ACCOUNT_1"],
    ["a word for a card and odd groups", "my visa is 41111111 11111111", "my visa is ACCOUNT_1"],
  ])("is taken for one in %s", (_name, text, expected) => {
    expect(one(text).replace(/_\d+/, "_1")).toBe(expected);
  });

  it.each([
    ["a time in milliseconds", "seen 1766650000123 by the job"],
    ["an order number", "order 1001001001001002"],
    ["a row of a table", "1 0 0 1 0 0 1 0 0 1 0 0 1 0 0 2"],
    ["a card number with no word and no groups", "4111111111111111"],
    ["a word for a card on the line before", "card\n4111111111111111"],
  ])("is left in %s, and named unless it is a time", (name, text) => {
    const masked = mask([text]);
    expect(masked.texts[0]).toBe(text);
    if (name !== "a time in milliseconds") expect(masked.left).toHaveLength(1);
  });
});

describe("the groups of digits that the question names", () => {
  const left = (...texts: string[]): string[] => mask(texts).left;

  it("are no times, dates or time at the head of a log line", () => {
    const log = [
      "2026-12-25T10:11:12.345Z started",
      "2026-12-25 10:11:12,345 +0100 running",
      "25.12.2026 10:11 running",
      "Dec 25 10:11:12 host job[7]: done",
      "1766650000.123456 read",
      "[1766650000123] read",
      "20261225T101112Z read",
      "20261225101112 read",
      "[   12.345678] usb ready",
      "I1225 10:11:12.123456  4242 main.cc:7] up",
    ].join("\n");
    expect(left(log)).toEqual([]);
  });

  it("stand once each, those of nine to fifteen digits that stand alone first", () => {
    expect(left("a 123456, b 123456789, c 1234567890123456, d 987654321", "again 123456 and 123456789")).toEqual(["123456789", "987654321", "123456", "1234567890123456"]);
  });

  it.each([
    ["card_4111111111111111", "4111111111111111"],
    ["Tel 07700900123_x", "07700900123"],
    ["p+447700900123", "+447700900123"],
    ["IBANDE89370400440532013000", "89370400440532013000"],
  ])("take in a number glued to a letter or an underscore: %s", (text, number) => {
    expect(left(`id 222222222 ${text}`)).toEqual(["222222222", number]);
  });
});

describe("a Chinese name", () => {
  const names: Lists = { names: [{ name: "王小明", parts: false }], stay: [] };

  it.each([
    ["over a line end", "请问王小\n明昨天说了什么", "请问PERSON_1昨天说了什么"],
    ["with spaces between its signs", "王 小 明 来了", "PERSON_1 来了"],
    ["over a written line end", "a: 王小\\n明", "a: PERSON_1"],
  ])("is found %s", (_how, text, expected) => {
    const masked = mask([text], names);
    expect(masked.texts[0].replace(/_\d+/, "_1")).toBe(expected);
    expect(unmask(masked.texts[0], masked.table).text).toBe(text);
  });
});

describe("one address with and without a written escape before it", () => {
  it.each(["\\n", "\\t", "\\r\\n", "%0A", "\\u000a"])("has one stand-in after %s, which stays", (escape) => {
    const text = `ada@example.com and ${escape}ada@example.com`;
    const masked = mask([text]);
    expect(masked.texts[0].replace(/_\d+/g, "_1")).toBe(`EMAIL_1 and ${escape}EMAIL_1`);
    expect(masked.counts.EMAIL).toBe(1);
    expect(unmask(masked.texts[0], masked.table).text).toBe(text);
  });
});
