import { readFileSync } from "node:fs";
import { join } from "node:path";
import { capitalisedInside } from "../hand-over/capitalised";
import { maskTexts } from "../hand-over/mask";
import { parseNameList } from "../hand-over/names";
import { parseHandOverSetting } from "../hand-over/settings";

const repoRoot = join(__dirname, "..", "..", "..");
const read = (...parts: string[]): string => readFileSync(join(repoRoot, ...parts), "utf-8");

const guide = (): string => read("docs", "guides", "hand-over.md");

function section(text: string, heading: string): string {
  const start = text.indexOf(`\n${heading}\n`);
  if (start === -1) return "";
  const level = heading.slice(0, heading.indexOf(" ") + 1);
  const end = text.indexOf(`\n${level}`, start + heading.length);
  return text.slice(start, end === -1 ? undefined : end);
}

const fenced = (text: string, language: string): string[] => [...text.matchAll(new RegExp(`\`\`\`${language}\\n([\\s\\S]*?)\`\`\``, "g"))].map((match) => match[1]);

const expectPhrases = (text: string, phrases: string[]): void => {
  for (const phrase of phrases) expect(text).toContain(phrase);
};

/** No document calls a masked text more than masked. */
const PRAISE = /\b(clean|cleaned|safe|safely|anonymous|anonymised|anonymized)\b/i;

const COMMANDS = ["hand-over", "hand-over-in", "hand-over-answer", "hand-over-back", "hand-over-open"];

describe("the guide on handing over: the limits", () => {
  it("says how to make the shared folder for two accounts, hand over and take back", () => {
    expectPhrases(guide(), ["sudo usermod -aG duncan-share", "sudo chmod 2770", "A folder serves one direction", "## Hand a request over", "## Take a request in", "## Take the result back"]);
  });

  it("says what is masked and what is not", () => {
    expectPhrases(section(guide(), "## What is masked"), ["E-mail addresses", "Telephone numbers", "Bank account numbers", "Web addresses that carry a name or a token", "`masking.yaml`"]);
    expectPhrases(section(guide(), "## What is not masked"), [
      "A name that is on no list",
      "another grammatical form",
      "a nickname",
      "inside a longer word",
      "Postal addresses",
      "Pictures are not masked",
      "A result is not masked",
      "A receiver of your own",
    ]);
  });

  it("says what the receiver learns all the same", () => {
    expectPhrases(section(guide(), "## What the receiver learns all the same"), ["the matter", "your style", "who asks and when"]);
  });

  it("says that a masked request is still another's text and that its readers are not fenced yet", () => {
    expectPhrases(section(guide(), "## A request is a text another wrote"), [
      "A masked request is still a text written by another",
      "not yet fenced",
      "somebody you do not trust",
      "read it yourself first",
    ]);
  });

  it("says who can still get at the table", () => {
    expectPhrases(section(guide(), "## Who can still get at the table"), [
      "the settings and the hook stop an agent on Claude Code",
      "A script that puts the path together is stopped only in the sandbox",
      "On other assistants nothing stops it",
      "every session of the install can read the lists of names",
      "A backup of the folder `assistant` holds the tables, also those deleted since",
    ]);
  });

  it("says where the question is held and what it does not cover", () => {
    expectPhrases(section(guide(), "## Where the question is held, and where not"), [
      "held by code on Claude Code alone",
      "The question holds the command and not the folder",
      "an agent's script outside the sandbox among them",
      "with no question",
      "do not give an agent's session that folder",
    ]);
  });

  it("says that the line with the names is refused by the rules guard and not by the settings", () => {
    expect(guide()).toContain("The rules guard refuses an agent any line that names it; the settings hold no denial for it");
  });

  it("says what a workspace marked never-leaves needs, and how to allow and take back", () => {
    const part = section(guide(), "## A workspace marked never-leaves");
    expectPhrases(part, [
      "only to a receiver you allowed for it",
      '"kind":"hand-over-allowance"',
      '"action":"allow"',
      '"action":"take-back"',
      "Each text is asked about all the same",
      "not recognised",
      "Pasted text is known only by a project's name",
      "not against a session that hides where a text comes from",
    ]);
  });

  it("never calls a masked text clean or safe, and is plain", () => {
    const text = guide();
    expect(text).not.toMatch(PRAISE);
    expect(text).not.toContain("—");
    // A list inside a code block has its own dashes.
    expect(text.replace(/```[\s\S]*?```/g, "")).not.toMatch(/ - |–/);
    expect(text).not.toMatch(/\bP\d\.\d\b|\bFR-\d|\bSC-\d|\/home\//);
  });
});

describe("the guide on handing over: its examples are true of the code", () => {
  const slips = (): string => section(guide(), "### Three things that slip through");
  const lists = () => parseNameList(fenced(slips(), "yaml")[0], "the guide");
  const examples = (): string[] => fenced(slips(), "text")[0].trim().split("\n");
  const mask = (text: string) => maskTexts([text], lists(), () => 0);

  it("lists the names its examples speak of, and those names are masked where they stand as listed", () => {
    expect(mask("Ask Ada about the Brombacher order.").counts.PERSON).toBe(2);
  });

  it("has three examples that each come out unmasked", () => {
    expect(examples()).toHaveLength(3);
    for (const example of examples()) {
      const masked = mask(example);
      expect(masked.texts[0]).toBe(example);
      expect(masked.counts.PERSON).toBe(0);
    }
  });

  it("shows a name in no list that begins a sentence, which the capitalised words do not name", () => {
    expect(examples()[0].startsWith("Priyanka ")).toBe(true);
    expect(capitalisedInside([examples()[0]], [])).not.toContain("Priyanka");
  });

  it("shows a listed name in another grammatical form, which the capitalised words do name", () => {
    expect(examples()[1]).toContain("Brombachers");
    expect(capitalisedInside([examples()[1]], [])).toContain("Brombachers");
  });

  it("shows a nickname in small letters, which nothing names", () => {
    expect(examples()[2]).toContain(" addie ");
    expect(capitalisedInside([examples()[2]], [])).toEqual([]);
  });

  it("gives a setting that the code which reads it takes", () => {
    const [example] = fenced(section(guide(), "## Name who you hand to"), "json");
    const setting = parseHandOverSetting(JSON.parse(example).handOver);
    expect(setting.receivers).toHaveLength(1);
    expect(setting.takesFrom).toHaveLength(1);
  });
});

describe("the commands of hand-over", () => {
  const help = read("mcp-server", "src", "cli.ts");
  const tools = read("mcp-server", "TOOLS.md");

  it.each(COMMANDS)("%s stands in the help, the reference and the guide", (command) => {
    expect(help).toMatch(new RegExp(`^  ${command} `, "m"));
    expect(tools).toContain(`\n## ${command}\n`);
    expect(guide()).toMatch(new RegExp(`${command}(?![-a-z])`));
  });

  it("the reference holds the setting", () => {
    expectPhrases(section(tools, "## hand-over"), ["`handOver`", "`name`", "`receivers`", "`takesFrom`", "`own`", "docs/guides/hand-over.md"]);
  });

  it("the reference's list of secrets files holds the folder of the tables", () => {
    expectPhrases(section(tools, "## The list of secrets files"), ["`assistant/hand-over/`", "`Read(//**/assistant/hand-over/**)`"]);
  });
});

describe("the other documents", () => {
  it("lists the guide with the others", () => {
    expect(read("README.md")).toContain("docs/guides/hand-over.md");
    expect(read("docs", "README.md")).toContain("hand-over.md");
  });

  it("names masking with its limits on the page on security", () => {
    const row = read("SECURITY.md").split("\n").find((line) => line.startsWith("| Text you hand to another install ")) ?? "";
    expectPhrases(row, [
      "masked",
      "A name on no list",
      "pictures",
      "results are not masked",
      "held by code on Claude Code alone",
      "whoever may write in the shared folder",
      "the rules guard",
      "stopped only in the sandbox",
      "on other assistants nothing",
      "(docs/guides/hand-over.md)",
    ]);
    expect(row).not.toMatch(PRAISE);
  });

  it("names the folder of the tables in the guides on secrets and on the sandbox", () => {
    expectPhrases(section(read("docs", "guides", "secrets-and-checks.md"), "## Files that hold secrets"), ["`assistant/hand-over/`", "(hand-over.md)"]);
    expectPhrases(section(read("docs", "guides", "sandbox.md"), "## What a session sees, writes and reaches"), ["`assistant/hand-over/`", "an empty folder", "stays after the run"]);
  });
});
