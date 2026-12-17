import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runRulesGuard } from "../rules/decide";
import { readEvents } from "../rules/events";
import { levelInWords } from "../rules/in-words";
import { loadRules } from "../rules/load";
import { RULES_SETTINGS_FILE } from "../rules/settings";
import { mainSessionRules, sheetOf } from "../rules/sheet";
import { startLines } from "../rules/status";
import { judgeCommitMessage, type MessageValues, type TextValues } from "../rules/text-checks";
import { treeRoot } from "./helpers/install-fixture";

/** The rule on machine phrasing as the product ships it: in files of text, in commit messages, and its one line for the main session. */

const THREE_WEAK = "# Doors\n\nIt is worth noting that the door serves as a crucial link.\n";

let root: string;
let stateDir: string;
const places = () => ({ rootDir: root, engineDir: treeRoot });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "rules-shipped-writing-"));
  stateDir = mkdtempSync(join(tmpdir(), "rules-shipped-writing-state-"));
  writeFileSync(join(root, "instance.yaml"), "version: 1\ndefault: home\nworkspaces:\n  - name: home\n    path: workspaces/home\n");
  mkdirSync(join(root, "workspaces", "home", "memory"), { recursive: true });
});
afterEach(() => {
  for (const folder of [root, stateDir]) rmSync(folder, { recursive: true, force: true });
});

interface Answer {
  permissionDecision?: string;
  permissionDecisionReason?: string;
  additionalContext?: string;
}

/** What the guard answers before a file is written, as the host is told it. */
function write(path: string, content: string): Answer {
  const step = { session_id: "session-1", cwd: root, hook_event_name: "PreToolUse", tool_name: "Write", tool_input: { file_path: join(root, path), content } };
  const said = runRulesGuard(JSON.stringify(step), { ...places(), stateDir });
  return said === "" ? {} : (JSON.parse(said) as { hookSpecificOutput: Answer }).hookSpecificOutput;
}

const shipped = (name: string) => loadRules(places()).rules.find((rule) => rule.name === name && rule.source.place === "engine");

describe("an exact sign in a file of text", () => {
  it("is code where the file makes it so, also when an edit brings only the line inside the fence", () => {
    mkdirSync(join(root, "docs"), { recursive: true });
    writeFileSync(join(root, "docs", "setup.md"), "# Setup\n\n```\nexport PORT=80\n```\n\nOpen the door.\n");
    const edit = (oldText: string, newText: string): string =>
      runRulesGuard(JSON.stringify({ session_id: "session-1", cwd: root, tool_name: "Edit", tool_input: { file_path: join(root, "docs", "setup.md"), old_string: oldText, new_string: newText } }), { ...places(), stateDir });
    expect(edit("export PORT=80", "export PORT=80\nexport TOKEN=INSERT_TOKEN_HERE")).toBe("");
    expect(edit("Open the door.", "Open the door with INSERT_TOKEN_HERE.")).toContain('"permissionDecision":"deny"');
  });

  it.each([
    ["markup of a chat program", "The door opens at nine. contentReference[oaicite:1]", "oaicite"],
    ["markup of a search", "The door opens at nine turn0search1.", "turn0search1"],
    ["an address never filled in", "See INSERT_SOURCE_URL for the hours.", "INSERT_SOURCE_URL"],
    ["a text never put in", "PASTE_HOURS_HERE", "PASTE_HOURS_HERE"],
    ["a date never filled in", "Seen on 2025-XX-XX.", "2025-XX-XX"],
  ])("is refused with the rule, why and what to do: %s", (_name, text, sign) => {
    const { permissionDecision, permissionDecisionReason } = write("docs/doors.md", text);
    expect(permissionDecision).toBe("deny");
    expect(permissionDecisionReason).toContain("plain-writing");
    expect(permissionDecisionReason).toContain("holds nothing a chat program left behind");
    expect(permissionDecisionReason).toContain(sign);
    expect(permissionDecisionReason).toContain("put the real value where the placeholder stands");
  });

  it.each(["doors.txt", "site/doors.html", "codebases/orders/README.md", "workspaces/home/reports/doors.md", "workspaces/home/projects/orders/docs/doors.md"])("is refused in %s too", (path) => {
    expect(write(path, "See INSERT_SOURCE_URL.").permissionDecision).toBe("deny");
  });

  it.each(["src/doors.ts", "doors.json", "workspaces/home/projects/orders/plans/20261217-doors.md", "workspaces/home/projects/orders/state/notes/doors.md", "workspaces/home/projects/orders/decisions/2026-12.md", "workspaces/home/projects/orders/todos.md"])("is let through in %s, which the rule does not look at", (path) => {
    expect(write(path, `See INSERT_SOURCE_URL.\n\n${THREE_WEAK}`)).toEqual({});
  });

  it("is let through in inline code, where a text is about it", () => {
    expect(write("docs/doors.md", "A leftover such as `oaicite` is refused.")).toEqual({});
  });
});

describe("the weak signs", () => {
  it("are let through without a word below three in one section", () => {
    expect(write("docs/doors.md", "# Doors\n\nThe door is crucial.\n")).toEqual({});
    expect(write("docs/doors.md", "# Doors\n\nIt is worth noting that the door is crucial.\n\n# Gates\n\nThe gate serves as a door.\n")).toEqual({});
  });

  it("are shown from three on, as signs to weigh, and refuse nothing", () => {
    const { permissionDecision, additionalContext } = write("docs/doors.md", THREE_WEAK);
    expect(permissionDecision).not.toBe("deny");
    expect(additionalContext).toContain('(plain-writing) In docs/doors.md, under "Doors": "crucial" once, "serves as" once, "worth noting" once.');
    expect(additionalContext).toContain("Nothing is refused for them and one alone may well be meant");
    expect(readEvents(root).events).toMatchObject([{ kind: "said", rule: "plain-writing", place: "engine" }]);
  });

  it("take the long dash for one only when it stands three times in the section", () => {
    const withDashes = (count: number): string => `# Doors\n\nIt is worth noting that the door is crucial${" — so it is".repeat(count)}.\n`;
    expect(write("docs/doors.md", withDashes(2))).toEqual({});
    expect(write("docs/doors.md", withDashes(3)).additionalContext).toContain("the sign — 3 times");
  });
});

describe("a commit's message", () => {
  const check = (): MessageValues => shipped("plain-writing-commits")?.check as MessageValues;

  it("with an exact sign is refused, and a plain one or one with a weak sign is not", () => {
    expect(judgeCommitMessage(check(), "Open the door turn0search0")).toEqual({ answer: "breaks", on: "the message holds the pattern chat-markup" });
    expect(judgeCommitMessage(check(), "Open the door, see INSERT_LINK")).toMatchObject({ answer: "breaks" });
    expect(judgeCommitMessage(check(), "Make the crucial door seamless")).toEqual({ answer: "clear" });
  });
});

describe("what the product says of the rule", () => {
  it("is one line for the main session at its start, and on no sheet", () => {
    expect(mainSessionRules(places()).map(({ name }) => name)).toEqual(["plain-writing-guide"]);
    const line = shipped("plain-writing-guide")?.rule as string;
    expect(startLines(places())).toContain(`- ${line}`);
    expect(sheetOf(places()).text).toContain("No rule of this level is in force here.");
    const guide = /domains\/it\/[a-z-]+\.md/.exec(line)?.[0] as string;
    expect(existsSync(join(treeRoot, guide))).toBe(true);
  });

  it("goes by the owner's switch, said at the start", () => {
    writeFileSync(join(root, RULES_SETTINGS_FILE), "off: [plain-writing, plain-writing-guide]\n");
    expect(write("docs/doors.md", "See INSERT_SOURCE_URL.")).toEqual({});
    const start = startLines(places()).join("\n");
    expect(start).toContain("Rules off on this install, by the owner's rules-settings.yaml: plain-writing, plain-writing-guide.");
    expect(start).not.toContain("Rules for the main session alone");
  });

  it("names a published source for each part, and looks at no conversation", () => {
    const rule = shipped("plain-writing");
    for (const part of ["refused", "weak", "judgement"] as const) for (const source of rule?.sources?.[part] ?? ["none"]) expect(source).toMatch(/https:\/\//);
    expect((rule?.check as TextValues).conversation).toBeUndefined();
    expect(levelInWords(rule as NonNullable<typeof rule>)).toContain("From 3 of these together in one section");
  });

  it("is told in the guide by the rule's own signs, each in code, with a source at every point", () => {
    const guide = readFileSync(join(treeRoot, "domains", "it", "writing.md"), "utf-8");
    const { weak } = shipped("plain-writing")?.check as TextValues;
    const words = /^- Words .*$/m.exec(guide)?.[0] ?? "";
    for (const [, word] of words.matchAll(/`([^`]+)`/g)) expect(weak?.words).toContain(word);
    for (const point of guide.slice(0, guide.indexOf("## Sources")).split("\n").filter((line) => line.startsWith("- "))) expect(point).toMatch(/ \[[WKLRD](?:, [WKLRD])*\]$/);
    expect(write("docs/guide.md", guide)).toEqual({});
  });
});
