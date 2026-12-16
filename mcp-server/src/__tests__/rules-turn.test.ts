import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readEvents } from "../rules/events";
import { anyRuleOnConversation } from "../rules/read-filter";
import { readSlips, SLIPS_FOLDER } from "../rules/slips";
import { runTurnLook } from "../rules/turn";
import { appendLines, at, bash, message, prompt, result, text, usage, writeLines, type Line } from "./helpers/claude-transcript";

/** What the agent wrote to the person, looked at when its turn ends. */

const NOW = Date.parse("2026-12-16T10:00:00Z");
const S = { sessionId: "sess-1" };
const U = usage(1, 0, 0, 1);

const ruleFile = (name: string, check: string): string => `---\nname: ${name}\nrule: The line of ${name}.\nlevel: checked\ncheck: ${check}\nacts: refuse\ninstead: Use a comma.\ngiven-by: operator\ngiven-on: 2026-12-16\n---\n\nWhy.\n`;

let root: string;
let transcript: string;
const rules = (): string => join(root, "workspaces", "home", "memory", "rules");
const says = (seconds: number, value: string): Line[] => message(S, at(seconds), `m${seconds}`, U, [text(value)]);
const look = (input: Record<string, unknown> = {}): Promise<void> => runTurnLook(JSON.stringify({ hook_event_name: "Stop", session_id: "sess-1", transcript_path: transcript, ...input }), { rootDir: root, engineDir: join(root, "engine") }, NOW);
const events = (): unknown[] => readEvents(root).events.map(({ kind, rule, step, session }) => [kind, rule, step, session]);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "rules-turn-"));
  transcript = join(root, "records", "sess-1.jsonl");
  writeFileSync(join(root, "instance.yaml"), "version: 1\ndefault: home\nworkspaces:\n  - name: home\n    path: workspaces/home\n");
  mkdirSync(rules(), { recursive: true });
  writeFileSync(join(rules(), "plain-messages.md"), ruleFile("plain-messages", '{ kind: text, conversation: true, signs: ["—"], words: [delve] }'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("what the agent wrote in the turn that ended", () => {
  it("records a slip and notes the rule, its line and the sign, and keeps nothing of the message", async () => {
    await writeLines(transcript, [prompt(S, at(0)), ...says(1, "The billing view works — mostly.")]);
    await look();
    expect(events()).toEqual([["broken", "plain-messages", "message", "sess-1"]]);
    const note = readSlips(root, "sess-1");
    expect(note).toEqual({ upTo: at(1), slips: [{ rule: "plain-messages", place: "home", line: "The line of plain-messages.", instead: "Use a comma.", found: [{ shown: "the sign —", times: 1 }] }] });
    expect(JSON.stringify([note, readEvents(root)])).not.toContain("billing");
  });

  it("is silent on a clean turn, and on a slip of an earlier turn", async () => {
    await writeLines(transcript, [prompt(S, at(0)), ...says(1, "It works — mostly."), prompt(S, at(2)), ...says(3, "It works.")]);
    await look();
    expect(events()).toEqual([]);
    expect(existsSync(join(root, SLIPS_FOLDER))).toBe(false);
  });

  it("reads each message of the turn, and nothing of its steps", async () => {
    await writeLines(transcript, [
      prompt(S, at(0)),
      ...says(1, "We delve in."),
      ...message(S, at(2), "m2", U, [bash("t1", "echo '— delve'")]),
      result(S, at(3), "t1", { content: "— delve" }),
      ...says(4, "Done — and delve — again."),
    ]);
    await look();
    expect(events()).toHaveLength(2);
    expect(readSlips(root, "sess-1")?.slips).toMatchObject([{ found: [{ shown: '"delve"', times: 2 }, { shown: "the sign —", times: 2 }] }]);
  });

  it("finds the turn's beginning past a turn longer than what is read first", async () => {
    const lines = Array.from({ length: 30 }, (_, index) => result(S, at(2 + index), `t${index}`, { content: "x".repeat(100_000) }));
    await writeLines(transcript, [prompt(S, at(0)), ...says(1, "First — here."), ...lines, ...says(60, "Done.")]);
    await look();
    expect(events()).toHaveLength(1);
  });

  it("counts a message once when the turn ends a second time before the agent was told", async () => {
    await writeLines(transcript, [prompt(S, at(0)), ...says(1, "It works — mostly.")]);
    await look();
    await appendLines(transcript, [{ ...prompt(S, at(2), "the tests fail"), isMeta: true }, ...says(3, "Mended — now.")]);
    await look();
    expect(events()).toHaveLength(2);
    expect(readSlips(root, "sess-1")).toMatchObject({ upTo: at(3), slips: [{ found: [{ times: 2 }] }] });
  });

  it("is judged by the host's copy of the last message when the record cannot be read, and the fault recorded without one", async () => {
    await look({ last_assistant_message: "It works — mostly." });
    expect(events()).toEqual([["broken", "plain-messages", "message", "sess-1"]]);
    await look();
    expect(events()).toEqual([["broken", "plain-messages", "message", "sess-1"], ["failed", "plain-messages", "message", "sess-1"]]);
  });

  it("is not looked at for a subagent, for a rule that is off, or where no rule names the conversation", async () => {
    await writeLines(transcript, [prompt(S, at(0)), ...says(1, "It works — mostly.")]);
    await look({ agent_id: "a1" });
    await look({ hook_event_name: "SubagentStop" });
    writeFileSync(join(root, "rules-settings.yaml"), "off:\n  - plain-messages\n");
    await look();
    rmSync(join(root, "rules-settings.yaml"));
    writeFileSync(join(rules(), "plain-messages.md"), ruleFile("plain-messages", '{ kind: text, files: ["*.md"], signs: ["—"] }'));
    // Nothing is read, so a record that is not there is no fault.
    await look({ transcript_path: "/nowhere.jsonl" });
    expect(events()).toEqual([]);
    expect(readdirSync(root).sort()).toEqual(["instance.yaml", "records", "workspaces"]);
  });
});

describe("the look for such a rule before anything is loaded", () => {
  it("says yes for a rule whose head names the conversation, and no for the word in a reason alone", () => {
    expect(anyRuleOnConversation(root, join(root, "engine"))).toBe(true);
    writeFileSync(join(rules(), "plain-messages.md"), `${ruleFile("plain-messages", '{ kind: text, files: ["*.md"], signs: ["—"] }')}Said in a conversation.\n`);
    expect(anyRuleOnConversation(root, join(root, "engine"))).toBe(false);
  });
});
