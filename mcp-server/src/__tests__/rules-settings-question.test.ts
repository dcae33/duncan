import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decide, runRulesGuard, type StepInput } from "../rules/decide";
import { loadRules } from "../rules/load";
import { contentOf, saveProposal } from "../rules/proposals";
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

/** Saves the change and gives the input of the keep that its saving answers. */
const keepInput = (data: unknown): string => JSON.stringify({ ...saveProposal(root, contentOf("rules-settings", data)), approved: true });
const line = (data: unknown): string => `./duncan keep '${keepInput(data)}'`;
const OFF = { action: "off", rule: "git-is-the-persons" };
const fileText = (): string => readFileSync(join(root, RULES_SETTINGS_FILE), "utf-8");

describe("an agent's call", () => {
  it("is asked of the owner, with the setting before and after, and leaves the file as it was", () => {
    const { decision, events } = decideOn(line({ action: "off", rule: "git-is-the-persons" }));
    expect(decision).toMatchObject({ decision: "ask", rules: ["rules-settings"] });
    const question = decision.decision === "ask" ? decision.question : "";
    expect(question).toContain("Change the rules that are off on this install, in rules-settings.yaml:\nBefore: memory-needs-a-yes\nAfter: memory-needs-a-yes, git-is-the-persons");
    expect(question.split("\n").at(-1)).toBe(`The command: duncan keep ${keepInput(OFF)} (in ${root})`);
    expect(events).toEqual([expect.objectContaining({ kind: "asked", rule: "rules-settings", place: "engine" })]);
    expect(fileText()).toBe(written);
  });

  it("asks the same of a subagent, and through the built command", () => {
    expect(decideOn(line({ action: "on", rule: "memory-needs-a-yes" }), "agent-7")).toMatchObject({ decision: { decision: "ask" }, events: [expect.objectContaining({ agent: "agent-7" })] });
    expect(decideOn(line({ action: "on", rule: "memory-needs-a-yes" }).replace("./duncan", "node engine/1.0.16/mcp-server/dist/cli.js")).decision).toMatchObject({ decision: "ask" });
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
    ["inside a shell", (input: string) => `bash -c "./duncan keep '${input.replace(/"/g, '\\"')}'"`],
    ["after a change of folder and a list", (input: string) => `cd codebases && cd .. && true; ./duncan keep '${input}'`],
    ["behind env and a full path", (input: string) => `env DUNCAN_QUIET=1 /srv/acme/install/duncan keep '${input}'`],
    ["in a here document handed to a shell", (input: string) => `bash <<'EOF'\n./duncan keep '${input}'\nEOF`],
  ])("is found %s, and asked", (_how, written) => {
    const { decision } = decideOn(written(keepInput(OFF)));
    expect(decision).toMatchObject({ decision: "ask", rules: ["rules-settings"] });
    expect(decision.decision === "ask" && decision.question).toContain("After: memory-needs-a-yes, git-is-the-persons");
  });
});

describe.each([["off", written], ["on", "off: []\n"]])("what is refused before the owner is asked, with the rule on the memory %s", (_state, settings) => {
  beforeEach(() => writeFileSync(join(root, RULES_SETTINGS_FILE), settings));
  const reasonOn = (command: string): string => {
    const { decision } = decideOn(command);
    expect(decision.decision).toBe("deny");
    return decision.decision === "deny" ? decision.reason : "";
  };

  it.each([
    ["on the line", `./duncan rules-set '${JSON.stringify(OFF)}'`],
    ["from a pipe", "echo '{}' | ./duncan rules-set"],
    ["through heavy-run", `./duncan heavy-run '${JSON.stringify({ command: ["./duncan", "rules-set", JSON.stringify(OFF)] })}'`],
  ])("rules-set with its whole input, %s, with the two steps", (_how, command) => {
    expect(reasonOn(command)).toContain(`./duncan proposal-save '{"kind":"rules-settings"`);
  });

  it.each([
    ["from a pipe", "echo '{}' | ./duncan keep"],
    ["made when the line runs", `./duncan keep "$(cat change.json)"`],
  ])("a keep whose input comes %s, with the form that can", (_how, command) => {
    expect(reasonOn(command)).toContain("./duncan keep '<json>'");
  });

  it("a keep through heavy-run, alone or beside another", () => {
    const wrapped = `./duncan heavy-run '${JSON.stringify({ command: ["./duncan", "keep", keepInput(OFF)] })}'`;
    expect(reasonOn(wrapped)).toContain("without heavy-run");
    const fact = saveProposal(root, contentOf("established", { target: "workspaces/home/memory/orders.md", date: "2026-12-16" }));
    expect(reasonOn(`${wrapped}; ./duncan keep '${JSON.stringify({ ...fact, approved: true })}'`)).toContain("Run each on its own");
  });

  it("two changes in one line, so each gets its own yes", () => {
    expect(reasonOn(`${line(OFF)} && ${line({ action: "on", rule: "memory-needs-a-yes" })}`)).toContain("Run each on its own");
  });

  it("a change the command itself would refuse, with its reason", () => {
    expect(reasonOn(line({ action: "off", rule: "sandbox" }))).toContain("the sandbox is no rule");
    expect(fileText()).toBe(settings);
    expect(existsSync(join(root, "assistant", "rules", "events.jsonl"))).toBe(false);
  });
});

it("a keep of the memory is not asked while the owner has that rule off, and one of the settings still is", () => {
  const fact = saveProposal(root, contentOf("established", { target: "workspaces/home/memory/orders.md", date: "2026-12-16" }));
  expect(decideOn(`./duncan keep '${JSON.stringify({ ...fact, approved: true })}'`).decision).toEqual({ decision: "allow" });
  expect(decideOn(line(OFF)).decision).toMatchObject({ decision: "ask", rules: ["rules-settings"] });
});
