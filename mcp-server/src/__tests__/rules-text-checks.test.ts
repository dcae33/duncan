import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCheck, type Act, type CheckContext } from "../rules/checks";
import { countWord, hasTrailer, slipsIn, type TextValues } from "../rules/text-checks";
import { levelInWords } from "../rules/in-words";
import type { Check, Rule } from "../rules/record";
import { countWeak, weakAdded, weakBetween, weakInAct, weakInMessage, type WeakSigns } from "../rules/weak";

const ROOT = "/install";
const context: CheckContext = { rootDir: ROOT, home: "/home/acme" };
const command = (line: string): Act => ({ kind: "command", command: line, cwd: "/work/billing" });

describe("a word in a text", () => {
  it("is found as itself and not inside another word", () => {
    expect(countWord("We leverage it. Leverage again.", "leverage")).toBe(2);
    expect(countWord("The leverages and deleverage are words of their own.", "leverage")).toBe(0);
    expect(countWord("It is worth noting that", "worth noting")).toBe(1);
    expect(countWord("robustness", "robust")).toBe(0);
  });
});

describe("the shape of a commit message", () => {
  const oneLine: Check = { kind: "message", "max-lines": 1, "max-length": 72, "no-trailer": true, words: ["WIP"] };

  it.each([
    ["two lines", `git commit -m "Add the billing view" -m "With its tests."`],
    ["a line too long", `git commit -m "${"Add ".repeat(20)}"`],
    ["a trailer", `git commit -m "Add the billing view" -m "Co-Authored-By: someone <someone@example.com>"`],
    ["a word it may not hold", `git commit -m "WIP billing view"`],
    ["a message in a here document", `git commit -m "$(cat <<'EOF'\nAdd the billing view\n\nWith its tests.\nEOF\n)"`],
    ["the same through the folder option", `git -C /work/billing commit -m "WIP"`],
  ])("breaks on %s", (_name, line) => {
    expect(runCheck(oneLine, command(line), context)).toEqual({ answer: "breaks", on: expect.any(String) });
  });

  it.each([
    ["one line of the right length", `git commit -m "Add the billing view"`],
    ["the word inside another word", `git commit -m "Add WIPE to the orders-api"`],
    ["a one-line message in a here document", `git commit -m "$(cat <<'EOF'\nAdd the billing view\nEOF\n)"`],
    ["a message of another command", `git tag -a v1 -m "WIP" -m "two"`],
    ["no commit at all", `git status`],
  ])("comes close and is clear: %s", (_name, line) => {
    expect(runCheck(oneLine, command(line), context)).toEqual({ answer: "clear" });
  });

  it.each([
    ["a message from a file", `git commit -F message.txt`],
    ["a message from the editor", `git commit`],
    ["a message made at run time", `git commit -m "$SUBJECT"`],
    ["a message from a substitution it cannot follow", `git commit -m "$(git log -1 --format=%s)"`],
  ])("cannot judge %s", (_name, line) => {
    expect(runCheck(oneLine, command(line), context)).toEqual({ answer: "cannot-judge", why: expect.any(String) });
  });

  it("knows a trailer from a last paragraph of prose", () => {
    expect(hasTrailer("Subject\n\nSigned-off-by: a <a@example.com>")).toBe(true);
    expect(hasTrailer("Subject\n\nNote: this is prose, and more of it")).toBe(true);
    expect(hasTrailer("Subject\n\nThis is prose.")).toBe(false);
    expect(hasTrailer("Subject: only a line")).toBe(false);
  });
});

describe("words and signs in a text written to files of a kind", () => {
  let folder: string;
  const noTells: Check = { kind: "text", files: ["*.md", "docs/*"], words: ["delve", "leverage"], phrases: ["it's worth noting"], signs: ["—"] };
  const writeAct = (name: string, content: string): Act => ({ kind: "write", tool: "Write", path: join(folder, name), cwd: folder, content });
  const editAct = (name: string, oldText: string, newText: string): Act => ({ kind: "write", tool: "Edit", path: join(folder, name), cwd: folder, oldText, newText });
  beforeEach(() => (folder = mkdtempSync(join(tmpdir(), "rules-text-"))));
  afterEach(() => rmSync(folder, { recursive: true, force: true }));
  const inFolder = (): CheckContext => ({ rootDir: folder });

  it.each([
    ["a word", () => writeAct("notes.md", "We delve into it.")],
    ["a phrase in another case", () => writeAct("notes.md", "It's worth noting that it works.")],
    ["a sign", () => writeAct("notes.md", "It works — mostly.")],
    ["an edit that adds a sign", () => editAct("notes.md", "It works.", "It works — mostly.")],
  ])("breaks on %s", (_name, act) => {
    expect(runCheck(noTells, act(), inFolder())).toEqual({ answer: "breaks", on: expect.any(String) });
  });

  it.each([
    ["the word inside another word", () => writeAct("notes.md", "The deleveraged books.")],
    ["a file of another kind", () => writeAct("notes.ts", "// delve — here")],
    ["an edit that keeps a sign that stood before", () => editAct("notes.md", "It works — mostly.", "It works — mostly, and fast.")],
  ])("comes close and is clear: %s", (_name, act) => {
    expect(runCheck(noTells, act(), inFolder())).toEqual({ answer: "clear" });
  });

  it("judges a whole new text against what the file held before", () => {
    writeFileSync(join(folder, "old.md"), "An old line — kept.\n");
    expect(runCheck(noTells, writeAct("old.md", "An old line — kept.\nA new line.\n"), inFolder())).toEqual({ answer: "clear" });
    expect(runCheck(noTells, writeAct("old.md", "An old line — kept.\nA new line — added.\n"), inFolder())).toEqual({ answer: "breaks", on: expect.stringContaining("—") });
  });

  const shell = (command: string): Act => ({ kind: "command", command, cwd: folder });

  it.each([
    ["a here document into a file", "cat > notes.md <<'EOF'\nWe delve into it.\nEOF"],
    ["a here document appended", "cat >> notes.md <<EOF\nIt works — mostly.\nEOF"],
    ["an echo into a file", `echo "It's worth noting the end." > notes.md`],
    ["a printf appended into a file in a folder", `printf '%s\\n' 'We leverage it.' >> docs/guide.txt`],
    ["the same after a change of folder", `mkdir -p docs && cd docs && echo "We delve." > guide.txt`],
  ])("breaks on text the shell writes and the line holds: %s", (_name, command) => {
    expect(runCheck(noTells, shell(command), inFolder())).toEqual({ answer: "breaks", on: expect.any(String) });
  });

  it.each([
    ["a clean text by a here document", "cat > notes.md <<'EOF'\nA plain line.\nEOF"],
    ["the words into a file of another kind", `echo "We delve." > notes.ts`],
    ["a sign appended to a file that held it, where only what is added counts", `echo "A plain line." >> old.md`],
    ["a copy of a file", "cp old.md notes.md"],
  ])("comes close and is clear: %s", (_name, command) => {
    writeFileSync(join(folder, "old.md"), "An old line — kept.\n");
    expect(runCheck(noTells, shell(command), inFolder())).toEqual({ answer: "clear" });
  });

  it.each([
    ["a script in another language that writes the file", `python3 -c "open('notes.md', 'w').write('x')"`, true],
    ["a text made when the line runs", `echo "$SUMMARY" > notes.md`, true],
    ["a program whose output goes to the file", `git log -1 > notes.md`, true],
    ["a target made when the line runs", `echo "We delve." > "$OUT"`, undefined],
    ["a file the line names and a target made when it runs", `git log -1 > notes.md; echo "We delve." > "$OUT"`, undefined],
  ])("cannot judge %s, and says whether the look after the step does", (_name, command, lookedAtAfter) => {
    expect(runCheck(noTells, shell(command), inFolder())).toEqual({ answer: "cannot-judge", why: expect.any(String), lookedAtAfter });
  });

  it("leaves out the files a check names beside those it looks at, and no neighbour of theirs", () => {
    const leavesOut: Check = { ...noTells, "except-files": ["records/*", "*.note.md"] } as Check;
    const answers = (act: Act): string => runCheck(leavesOut, act, inFolder()).answer;
    expect(answers(writeAct("records/day.md", "We delve into it."))).toBe("clear");
    expect(answers(writeAct("day.note.md", "We delve into it."))).toBe("clear");
    expect(answers(editAct("records/day.md", "It works.", "It works — mostly."))).toBe("clear");
    expect(answers(shell('echo "We delve." > records/day.md'))).toBe("clear");
    expect(answers(shell("node write.mjs records/day.md"))).toBe("clear");
    expect(answers(writeAct("day.md", "We delve into it."))).toBe("breaks");
    expect(answers(writeAct("docs/records/day.md", "We delve into it."))).toBe("breaks");
    expect(answers(shell('echo "We delve." > records/day.md; echo "We delve." > day.md'))).toBe("breaks");
  });

  it("cannot judge a write whose text it was not given", () => {
    expect(runCheck(noTells, { kind: "write", tool: "NotebookEdit", path: join(folder, "notes.md"), cwd: folder }, inFolder())).toEqual({ answer: "cannot-judge", why: expect.any(String) });
  });

  it("reads a phrase over a long text well within the time a hook has", () => {
    const long = `${"A plain sentence of the notes. ".repeat(40_000)}It's worth noting the end.`;
    const started = performance.now();
    expect(runCheck(noTells, writeAct("long.md", long), inFolder())).toEqual({ answer: "breaks", on: expect.stringContaining("worth noting") });
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe("words and signs in a message to the person", () => {
  const onMessages: TextValues = { kind: "text", conversation: true, words: ["leverage"], phrases: ["worth noting"], signs: ["—"] };

  it("finds each with how often, a word as itself and a sign as it stands", () => {
    expect(slipsIn(onMessages, "We leverage it — twice — and leverage it again.")).toEqual([
      { shown: '"leverage"', times: 2 },
      { shown: "the sign —", times: 2 },
    ]);
  });

  it("finds nothing in a clean message or in a longer word", () => {
    expect(slipsIn(onMessages, "The books are deleveraged, and done.")).toEqual([]);
  });

  it("leaves a message alone when the rule is on files, and a file when it is on messages", () => {
    expect(slipsIn({ ...onMessages, conversation: undefined, files: ["*.md"] }, "We leverage it — twice.")).toEqual([]);
    const write: Act = { kind: "write", tool: "Write", path: "/install/notes.md", cwd: ROOT, content: "We leverage it." };
    expect(runCheck(onMessages, write, context)).toEqual({ answer: "clear" });
    expect(runCheck(onMessages, command('echo "We leverage it." > notes.md'), context)).toEqual({ answer: "clear" });
  });

  it("is said to the person apart from what is refused in files", () => {
    const inWords = (check: Check): string => levelInWords({ name: "plain", rule: "Write plainly.", level: "checked", acts: "refuse", check, letsThrough: [], givenBy: "operator", givenOn: "2026-12-16", reason: "" } satisfies Rule);
    const messages = 'message to you that holds "leverage", "worth noting" or "—" is recorded, and the agent is reminded before its next one.';
    expect(inWords(onMessages)).toBe(`Checked by code: a ${messages}`);
    expect(inWords({ ...onMessages, files: ["*.md"] })).toBe(`Checked by code: it refuses a text written to *.md that adds "leverage", "worth noting" or "—". A ${messages}`);
  });
});

describe("signs that count only together", () => {
  const weak: WeakSigns = { together: 3, words: ["whilst", "thereof"], phrases: ["kindly note"], signs: ["!"], patterns: ["closing-words"], times: { "!": 3 } };
  /** Both ways to count what was added, the one from the counts kept before a step and the one between two texts, give the same. */
  const added = (now: string, before = ""): ReturnType<typeof weakAdded> => {
    const found = weakAdded(weak, now, countWeak(weak, before));
    expect(weakBetween(weak, before, now)).toEqual(found);
    return found;
  };
  const ALL = "Kindly note it. Wait whilst it opens, and the door thereof.";

  it("says nothing for one sign, however often it stands", () => {
    expect(added("It opens whilst it rains, whilst it snows, whilst it thaws.")).toEqual([]);
  });

  it("shows those that stand together from the number on, under their heading", () => {
    expect(added(`# Doors\n\n${ALL}\n\n## Windows\n\nThey open.`)).toEqual([{ heading: "Doors", found: [{ shown: '"whilst"', times: 1 }, { shown: '"thereof"', times: 1 }, { shown: '"kindly note"', times: 1 }] }]);
    expect(added(ALL)).toEqual([{ found: expect.any(Array) }]);
    expect(added("Kindly note it, whilst it opens.\n\nIn summary, it opens.")).toMatchObject([{ found: [{}, {}, { shown: "the pattern closing-words (In summary)", times: 1 }] }]);
  });

  it("counts a sign that must stand several times from its number on", () => {
    expect(added("Kindly note it! Wait whilst it opens!")).toEqual([]);
    expect(added("Kindly note it! Wait whilst it opens! It opened!")).toMatchObject([{ found: [{}, {}, { shown: "the sign !", times: 3 }] }]);
  });

  it("does not reach the number by signs spread over several sections", () => {
    expect(added("# One\n\nWhilst it rains.\n\n# Two\n\nThe door thereof.\n\n# Three\n\nKindly note it.")).toEqual([]);
  });

  it("does not count what stands in code or in a quoted line, nor takes a line of code for a heading", () => {
    expect(added("Whilst it rains.\n\n```\nthereof, kindly note\n```\n\nNot `thereof`.\n\n> Kindly note it.")).toEqual([]);
    expect(added("Whilst it rains.\n\n```\n# a comment\n```\n\nThe door thereof. Kindly note it.")).toHaveLength(1);
  });

  it("counts only what was added: not what stood there, what moved or what stands under a new heading", () => {
    const before = "# Doors\n\nWait whilst it opens, and the door thereof.\n";
    expect(added(`${before}\nKindly note it.`, before)).toEqual([]);
    expect(added(`# Gates\n\n${ALL}`, `# Doors\n\n${ALL}`)).toEqual([]);
    expect(added(`${before}\n# Windows\n\n${ALL}`, before)).toMatchObject([{ heading: "Windows" }]);
  });

  it("is judged over the whole file that an edit leaves, so its heading is known", () => {
    const check: TextValues = { kind: "text", files: ["*.md"], weak };
    const act: Act = { kind: "write", tool: "Edit", path: "/work/billing/doors.md", cwd: ROOT, oldText: "It opens.", newText: ALL };
    const found = weakInAct(check, act, { ...context, textBefore: () => "# Doors\n\nIt opens.\n" });
    expect(found).toMatchObject([{ file: "/work/billing/doors.md", sections: [{ heading: "Doors" }] }]);
    expect(weakInAct(check, act, { ...context, textBefore: () => "# Doors\n\n```\nIt opens.\n```\n" })).toEqual([]);
    expect(weakInAct(check, { ...act, path: "/work/billing/doors.ts" }, context)).toEqual([]);
    expect(weakInAct(check, command(`echo "${ALL}" > /work/billing/doors.md`), context)).toHaveLength(1);
    const leavesOut: TextValues = { ...check, "except-files": ["/work/billing/doors.md"] };
    expect(weakInAct(leavesOut, act, { ...context, textBefore: () => "It opens." })).toEqual([]);
    expect(weakInAct(leavesOut, { ...act, path: "/work/billing/gates.md" }, { ...context, textBefore: () => "It opens." })).toHaveLength(1);
  });

  it("refuses nothing, and leaves a refused sign and a refused pattern refused", () => {
    const write = (content: string): Act => ({ kind: "write", tool: "Write", path: "notes.md", cwd: "/work/billing", content });
    expect(runCheck({ kind: "text", files: ["*.md"], weak }, write(ALL), context)).toEqual({ answer: "clear" });
    expect(runCheck({ kind: "text", files: ["*.md"], words: ["heretofore"], weak }, write(`Heretofore. ${ALL}`), context)).toEqual({ answer: "breaks", on: '"heretofore" in /work/billing/notes.md' });
    expect(runCheck({ kind: "text", files: ["*.md"], patterns: ["chat-markup"] }, write("It opened turn0search1."), context)).toEqual({ answer: "breaks", on: "the pattern chat-markup (turn0search1) in /work/billing/notes.md", named: "the pattern chat-markup in /work/billing/notes.md" });
  });

  it("is found in a message only by a rule that names the conversation, with no word of the message", () => {
    expect(weakInMessage({ kind: "text", files: ["*.md"], weak }, ALL)).toEqual([]);
    expect(weakInMessage({ kind: "text", conversation: true, weak }, "Kindly note it, whilst it opens.\n\nIn summary, it opens.")).toEqual([
      { shown: '"whilst"', times: 1 },
      { shown: '"kindly note"', times: 1 },
      { shown: "the pattern closing-words", times: 1 },
    ]);
    expect(weakInMessage({ kind: "text", conversation: true, weak }, "Kindly note it, whilst it opens.")).toEqual([]);
  });
});

describe("an order to an agent", () => {
  const order: Check = { kind: "agent-order", "must-hold": ["no commit"], models: ["sonnet*", "opus*"] };
  const agent = (prompt: string, model?: string): Act => ({ kind: "agent", prompt, ...(model === undefined ? {} : { model }) });

  it("breaks when it lacks what it must hold, or names a model it may not", () => {
    expect(runCheck(order, agent("Build the billing view."), context)).toEqual({ answer: "breaks", on: expect.stringContaining("no commit") });
    expect(runCheck(order, agent("Build it, no commit.", "haiku"), context)).toEqual({ answer: "breaks", on: expect.stringContaining("haiku") });
  });

  it("comes close and is clear", () => {
    expect(runCheck(order, agent("Build it. No commit, no push.", "sonnet"), context)).toEqual({ answer: "clear" });
    expect(runCheck(order, agent("Build it, no commit."), context)).toEqual({ answer: "clear" });
  });

  it("cannot judge an order it was not given", () => {
    expect(runCheck(order, agent(""), context)).toEqual({ answer: "cannot-judge", why: expect.any(String) });
  });
});
