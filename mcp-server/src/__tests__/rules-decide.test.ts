import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decide, decideAndRecord, QUESTION_LIMIT, registerGuard, runRulesGuard, type StepInput } from "../rules/decide";
import { readEvents, RULES_EVENTS_FILE } from "../rules/events";
import type { LoadedRule } from "../rules/load";
import { HOOK_TEXT_LIMIT } from "../rules/moments";
import type { Check } from "../rules/record";
import { PROBE_FIELD } from "../rules/probe";
import { WEAK_HEADER } from "../rules/weak";

const NOW = () => new Date("2026-12-16T10:00:00.000Z");

function rule(name: string, check: Check, acts: "refuse" | "ask", place = "home"): LoadedRule {
  return {
    name,
    rule: `The line of ${name}.`,
    level: "checked",
    check,
    acts,
    ...(acts === "refuse" ? { instead: `Do it the way ${name} says.` } : {}),
    letsThrough: [],
    givenBy: "operator",
    givenOn: "2026-12-16",
    reason: "Why.",
    source: { place, file: `workspaces/${place}/memory/rules/${name}.md` },
  };
}

const noForce = rule("no-force-push", { kind: "command", program: "git", subcommands: ["push"], options: ["--force", "-f"] }, "refuse");
const askPublish = rule("publish-asks", { kind: "command", program: "npm", subcommands: ["publish"] }, "ask");
const noTag = rule("no-tag", { kind: "command", program: "git", subcommands: ["tag"] }, "refuse");
const askPush = rule("push-asks", { kind: "command", program: "git", subcommands: ["push"] }, "ask");

let root: string;
beforeEach(() => (root = mkdtempSync(join(tmpdir(), "rules-decide-"))));
afterEach(() => rmSync(root, { recursive: true, force: true }));

const bash = (command: string, agent?: string): StepInput => ({ tool: "Bash", input: { command }, cwd: "/work/billing", session: "session-1", ...(agent === undefined ? {} : { agent }) });
const context = () => ({ rootDir: root, now: NOW });

describe("the three answers", () => {
  it("lets through a step no rule speaks of", () => {
    expect(decide(bash("git push origin home"), [noForce], context())).toEqual({ decision: { decision: "allow" }, events: [] });
  });

  it("refuses with the rule, why in one line, and what to do in its place", () => {
    const { decision } = decide(bash("git push --force origin home"), [noForce], context());
    expect(decision).toEqual({
      decision: "deny",
      reason: 'Refused by the rule "no-force-push": The line of no-force-push. (git push --force origin home (the option --force)). Instead: Do it the way no-force-push says.',
      rules: ["no-force-push"],
    });
  });

  it("asks with the rule and exactly what would be done, and says where the yes is given", () => {
    const { decision } = decide(bash("cd pkg && npm publish"), [askPublish], context());
    expect(decision).toEqual({
      decision: "ask",
      question: 'The rule "publish-asks" asks for your yes: The line of publish-asks.\nRun in /work/billing:\ncd pkg && npm publish',
      reason: expect.stringContaining("waits for the person's yes"),
      rules: ["publish-asks"],
    });
    expect(decision.decision === "ask" && decision.reason).toContain("Where nobody can be asked, it is refused");
  });

  it("asks again for a changed step, and for the same step twice: nothing is remembered", () => {
    expect(decide(bash("npm publish"), [askPublish], context()).decision.decision).toBe("ask");
    expect(decide(bash("npm publish"), [askPublish], context()).decision.decision).toBe("ask");
    expect(decide(bash("npm publish --tag next"), [askPublish], context()).decision.decision).toBe("ask");
  });

  it("decides the same for a subagent's step", () => {
    expect(decide(bash("git push -f", "agent-7"), [noForce], context()).decision.decision).toBe("deny");
  });
});

describe("several rules at once", () => {
  it("names every refusal", () => {
    const { decision } = decide(bash("git tag v1 && git push -f origin v1"), [noForce, noTag], context());
    expect(decision).toMatchObject({ decision: "deny", rules: ["no-force-push", "no-tag"] });
    expect(decision.decision === "deny" && decision.reason.split("\n")).toHaveLength(2);
  });

  it("lets a refusal win over a question, and names the question too", () => {
    const { decision } = decide(bash("git push -f origin home"), [askPush, noForce], context());
    expect(decision).toMatchObject({ decision: "deny", rules: ["push-asks", "no-force-push"] });
    expect(decision.decision === "deny" && decision.reason).toContain('The rule "push-asks" would also ask');
  });

  it("puts every question in one", () => {
    const { decision } = decide(bash("git push origin home && npm publish"), [askPush, askPublish], context());
    expect(decision).toMatchObject({ decision: "ask", rules: ["push-asks", "publish-asks"] });
  });
});

describe("a refusal by more rules than a hook's text carries", () => {
  it("keeps whole lines while they fit, then names the rest and counts what is left, within the limit", () => {
    const many = [...Array(300).keys()].map((index) => rule(`no-tag-${String(index).padStart(3, "0")}`, { kind: "command", program: "git", subcommands: ["tag"] }, "refuse"));
    const { decision, events } = decide(bash("git tag v1"), many, context());
    expect(decision.decision).toBe("deny");
    const reason = decision.decision === "deny" ? decision.reason : "";
    expect(reason.length).toBeLessThanOrEqual(HOOK_TEXT_LIMIT);
    expect(reason).toContain('Refused by the rule "no-tag-000"');
    expect(reason.split("\n").at(-1)).toMatch(/^\d+ more rules refuse this step too: no-tag-\d+, .*, and \d+ others\.$/);
    expect(events).toHaveLength(300);
  });
});

describe("a question too long to be read whole", () => {
  it("is refused with that reason", () => {
    const { decision, events } = decide(bash(`npm publish --message "${"x".repeat(QUESTION_LIMIT)}"`), [askPublish], context());
    expect(decision).toMatchObject({ decision: "deny", reason: expect.stringContaining("a person approves only what he sees") });
    expect(events.map((event) => event.kind)).toEqual(["refused"]);
  });
});

describe("what could not be judged, and a fault", () => {
  it("lets through a step a check cannot judge, and records it", () => {
    const { decision, events } = decide(bash("$GIT push -f"), [noForce], context());
    expect(decision).toEqual({ decision: "allow" });
    expect(events).toEqual([{ at: "2026-12-16T10:00:00.000Z", kind: "cannot-judge", rule: "no-force-push", place: "home", step: "Bash", session: "session-1" }]);
  });

  it("lets through a step whose check fails, and records the failure", () => {
    registerGuard("broken-guard", () => {
      throw new Error("a fault in the rules' own code");
    });
    const broken = rule("broken-guard", { kind: "path", paths: ["x"] }, "refuse", "engine");
    const { decision, events } = decide(bash("git push -f"), [broken, noForce], context());
    expect(decision).toMatchObject({ decision: "deny", rules: ["no-force-push"] });
    expect(events.map((event) => [event.rule, event.kind])).toEqual([["broken-guard", "failed"], ["no-force-push", "refused"]]);
  });
});

describe("the record", () => {
  it("writes one line for each refusal, question and failure, never the text of the step", () => {
    decideAndRecord(bash("git push -f origin secret-branch-name", "agent-7"), [noForce], context());
    decideAndRecord(bash("npm publish"), [askPublish], context());
    decideAndRecord(bash("$GIT push -f secret-branch-name"), [noForce], context());
    const written = readFileSync(join(root, RULES_EVENTS_FILE), "utf-8");
    expect(written).not.toContain("secret-branch-name");
    expect(readEvents(root)).toEqual({
      events: [
        { at: "2026-12-16T10:00:00.000Z", kind: "refused", rule: "no-force-push", place: "home", step: "Bash", session: "session-1", agent: "agent-7" },
        { at: "2026-12-16T10:00:00.000Z", kind: "asked", rule: "publish-asks", place: "home", step: "Bash", session: "session-1" },
        { at: "2026-12-16T10:00:00.000Z", kind: "cannot-judge", rule: "no-force-push", place: "home", step: "Bash", session: "session-1" },
      ],
      broken: 0,
    });
  });

  it("changes no decision when it cannot be written", () => {
    const blocked = join(root, "a-file");
    writeFileSync(blocked, "not a folder");
    expect(decideAndRecord(bash("git push -f"), [noForce], { rootDir: blocked, now: NOW })).toMatchObject({ decision: "deny" });
    expect(decideAndRecord(bash("npm publish"), [askPublish], { rootDir: blocked, now: NOW })).toMatchObject({ decision: "ask" });
  });
});

describe("weak signs a step puts together in a file", () => {
  const TOGETHER = "Wait whilst it opens, and the door thereof.";
  const guarded = (content: string, extra: Record<string, unknown> = {}): { permissionDecision?: string; additionalContext?: string } => {
    const output = runRulesGuard(JSON.stringify({ session_id: "session-1", cwd: root, tool_name: "Write", tool_input: { file_path: join(root, "notes.md"), content }, ...extra }), { rootDir: root, engineDir: join(root, "engine"), now: NOW().getTime(), stateDir: root });
    return output === "" ? {} : (JSON.parse(output) as { hookSpecificOutput: Record<string, string> }).hookSpecificOutput;
  };
  const said = (): string[] => readEvents(root).events.map(({ kind, rule, step }) => `${kind} ${rule} ${step}`);
  const ruleFile = (name: string, level: string, fields: string): void =>
    writeFileSync(join(root, "workspaces", "home", "memory", "rules", `${name}.md`), `---\nname: ${name}\nrule: The line of ${name}.\nlevel: ${level}\n${fields}\ngiven-by: operator\ngiven-on: 2026-12-16\n---\n\nWhy.\n`);

  beforeEach(() => {
    writeFileSync(join(root, "instance.yaml"), "version: 1\ndefault: home\nworkspaces:\n  - name: home\n    path: workspaces/home\n");
    mkdirSync(join(root, "workspaces", "home", "memory", "rules"), { recursive: true });
    ruleFile("plain-words", "checked", 'check: { kind: text, files: ["*.md"], words: [heretofore], weak: { together: 2, words: [whilst, thereof] } }\nacts: refuse\ninstead: Use a plain word.\nsources: { weak: ["own correction, 2026-02-03"] }');
  });

  it("lets one through with nothing said", () => {
    expect(guarded("Wait whilst it opens.")).toEqual({});
    expect(said()).toEqual([]);
  });

  it("lets the step through and shows them, one line of the record", () => {
    expect(guarded(`# Doors\n\n${TOGETHER}`)).toEqual({ hookEventName: "PreToolUse", additionalContext: `${WEAK_HEADER}\n- The line of plain-words. (plain-words) In notes.md, under "Doors": "whilst" once, "thereof" once.` });
    expect(said()).toEqual(["said plain-words Write"]);
  });

  it("says the rules of the moment after them", () => {
    ruleFile("read-notes", "moment", 'when: { changes: ["*.md"] }');
    const { additionalContext = "" } = guarded(TOGETHER);
    expect(additionalContext.indexOf(WEAK_HEADER)).toBe(0);
    expect(additionalContext).toContain("- The line of read-notes.");
    expect(said()).toEqual(["said plain-words Write", "said read-notes Write"]);
  });

  it("still refuses an exact sign of the same rule, and then shows none", () => {
    const answer = guarded(`Heretofore: ${TOGETHER}`);
    expect(answer.permissionDecision).toBe("deny");
    expect(answer.additionalContext).toBeUndefined();
    expect(said()).toEqual(["refused plain-words Write"]);
  });

  it("shows nothing for a rule that is off, nor to a probe", () => {
    expect(guarded(TOGETHER, { [PROBE_FIELD]: true })).toEqual({});
    writeFileSync(join(root, "rules-settings.yaml"), "off: [plain-words]\n");
    expect(guarded(TOGETHER)).toEqual({});
    expect(said()).toEqual([]);
  });

  it("cuts a long list at whole lines and counts the rest, within what a hook carries", () => {
    const long = Array.from({ length: 200 }, (_, index) => `# Door ${index}\n\n${TOGETHER}`).join("\n\n");
    const { additionalContext = "" } = guarded(long);
    expect(additionalContext.length).toBeLessThanOrEqual(HOOK_TEXT_LIMIT / 2);
    expect(additionalContext).toMatch(/\n- and \d+ more sections of the files written; read them whole\.$/);
  });
});
