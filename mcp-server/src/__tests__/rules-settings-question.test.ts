import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decide, runRulesGuard, type StepInput } from "../rules/decide";
import { loadRules } from "../rules/load";
import { RULES_SETTINGS_FILE } from "../rules/settings";
import { treeRoot } from "./helpers/install-fixture";

let root: string;
let home: string;
const written = "# kept by hand\noff: [memory-needs-a-yes]\n";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "rules-settings-question-"));
  home = mkdtempSync(join(tmpdir(), "rules-settings-question-home-"));
  writeFileSync(join(root, "instance.yaml"), "version: 1\ndefault: home\nworkspaces:\n  - name: home\n    path: workspaces/home\n");
  mkdirSync(join(root, "workspaces", "home", "memory"), { recursive: true });
  mkdirSync(join(root, "codebases"), { recursive: true });
  writeFileSync(join(root, RULES_SETTINGS_FILE), written);
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

function decideOn(command: string, agent?: string) {
  const step: StepInput = { tool: "Bash", input: { command }, cwd: root, session: "session-1", ...(agent === undefined ? {} : { agent }) };
  return decide(step, loadRules({ rootDir: root, engineDir: treeRoot }).rules, { rootDir: root, home });
}

const line = (data: unknown): string => `./duncan rules-set '${JSON.stringify(data)}'`;
const fileText = (): string => readFileSync(join(root, RULES_SETTINGS_FILE), "utf-8");

describe("an agent's call", () => {
  it("is asked of the owner, with the setting before and after, and leaves the file as it was", () => {
    const { decision, events } = decideOn(line({ action: "off", rule: "git-is-the-persons" }));
    expect(decision).toMatchObject({ decision: "ask", rules: ["rules-settings"] });
    const question = decision.decision === "ask" ? decision.question : "";
    expect(question).toContain("Change the rules that are off on this install, in rules-settings.yaml:\nBefore: memory-needs-a-yes\nAfter: memory-needs-a-yes, git-is-the-persons");
    expect(question).toContain(`The command: rules-set {"action":"off","rule":"git-is-the-persons"}`);
    expect(events).toEqual([expect.objectContaining({ kind: "asked", rule: "rules-settings", place: "engine" })]);
    expect(fileText()).toBe(written);
  });

  it("asks the same of a subagent, and through the built command", () => {
    expect(decideOn(line({ action: "on", rule: "memory-needs-a-yes" }), "agent-7")).toMatchObject({ decision: { decision: "ask" }, events: [expect.objectContaining({ agent: "agent-7" })] });
    expect(decideOn(`node engine/1.0.16/mcp-server/dist/cli.js rules-set '{"action":"on","rule":"memory-needs-a-yes"}'`).decision).toMatchObject({ decision: "ask" });
  });

  it("says, where nobody can be asked, that it is refused and why, through the hook's own reason", () => {
    const output = runRulesGuard(JSON.stringify({ tool_name: "Bash", tool_input: { command: line({ action: "off", rule: "git-is-the-persons" }) }, cwd: root, session_id: "session-1" }), { rootDir: root, engineDir: treeRoot, home });
    const decision = (JSON.parse(output) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string; updatedInput: { description: string } } }).hookSpecificOutput;
    expect(decision.permissionDecision).toBe("ask");
    expect(decision.permissionDecisionReason).toContain("Where nobody can be asked, it is refused");
    expect(decision.updatedInput.description).toContain("After: memory-needs-a-yes, git-is-the-persons");
    expect(fileText()).toBe(written);
  });

  it("asks with every rule turned off, since the question is the code's own", () => {
    writeFileSync(join(root, RULES_SETTINGS_FILE), "off: [memory-needs-a-yes, git-is-the-persons]\n");
    expect(decideOn(line({ action: "on", rule: "git-is-the-persons" })).decision).toMatchObject({ decision: "ask", rules: ["rules-settings"] });
  });
});

describe("the command hidden in another", () => {
  it.each([
    ["inside a shell", `bash -c "./duncan rules-set '{\\"action\\":\\"off\\",\\"rule\\":\\"git-is-the-persons\\"}'"`],
    ["after a change of folder and a list", `cd codebases && cd .. && true; ./duncan rules-set '{"action":"off","rule":"git-is-the-persons"}'`],
    ["behind env and a full path", `env DUNCAN_QUIET=1 /srv/acme/install/duncan rules-set '{"action":"off","rule":"git-is-the-persons"}'`],
    ["in a here document handed to a shell", `bash <<'EOF'\n./duncan rules-set '{"action":"off","rule":"git-is-the-persons"}'\nEOF`],
    ["started by heavy-run", `./duncan heavy-run '{"command":["./duncan","rules-set","{\\"action\\":\\"off\\",\\"rule\\":\\"git-is-the-persons\\"}"]}'`],
  ])("is found %s, and asked", (_how, command) => {
    const { decision } = decideOn(command);
    expect(decision).toMatchObject({ decision: "ask", rules: ["rules-settings"] });
    expect(decision.decision === "ask" && decision.question).toContain("After: memory-needs-a-yes, git-is-the-persons");
  });
});

describe("what is refused before the owner is asked", () => {
  it.each([
    ["input from a pipe", "echo '{}' | ./duncan rules-set"],
    ["input made when the line runs", `./duncan rules-set "$(cat change.json)"`],
    ["input that is not JSON", "./duncan rules-set off"],
  ])("%s, with the form that can", (_what, command) => {
    const { decision } = decideOn(command);
    expect(decision).toMatchObject({ decision: "deny", rules: ["rules-settings"] });
    expect(decision.decision === "deny" && decision.reason).toContain("./duncan rules-set '<json>'");
  });

  it("two changes in one line, so each gets its own yes", () => {
    const { decision } = decideOn(`${line({ action: "off", rule: "git-is-the-persons" })} && ${line({ action: "on", rule: "memory-needs-a-yes" })}`);
    expect(decision.decision === "deny" && decision.reason).toContain("Run each change on its own");
  });

  it("a change the command itself would refuse, with its reason", () => {
    const { decision } = decideOn(line({ action: "off", rule: "sandbox" }));
    expect(decision.decision === "deny" && decision.reason).toContain("the sandbox is no rule");
    expect(fileText()).toBe(written);
    expect(existsSync(join(root, "assistant", "rules", "events.jsonl"))).toBe(false);
  });
});
