import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decide, type StepInput } from "../rules/decide";
import { loadRules } from "../rules/load";
import { treeRoot } from "./helpers/install-fixture";

let root: string;
let legacy: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "rules-memory-guard-"));
  writeFileSync(join(root, "instance.yaml"), "version: 1\ndefault: home\nworkspaces:\n  - name: home\n    path: workspaces/home\n  - name: billing\n    path: elsewhere/billing\n");
  for (const workspace of ["workspaces/home", "elsewhere/billing"]) mkdirSync(join(root, workspace, "memory", "rules"), { recursive: true });
  legacy = mkdtempSync(join(tmpdir(), "rules-memory-guard-legacy-"));
  mkdirSync(join(legacy, "assistant", "memory"), { recursive: true });
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(legacy, { recursive: true, force: true });
});

function decideOn(rootDir: string, tool: string, input: Record<string, unknown>, agent?: string) {
  const step: StepInput = { tool, input, cwd: rootDir, session: "session-1", ...(agent === undefined ? {} : { agent }) };
  const { rules } = loadRules({ rootDir, engineDir: treeRoot });
  return decide(step, rules, { rootDir }).decision;
}

const PLACES: [string, () => string, () => string][] = [
  ["a workspace's memory, its rules among it", () => root, () => "workspaces/home/memory/rules/no-force-push.md"],
  ["a workspace's profile", () => root, () => "workspaces/home/profile.md"],
  ["a workspace's learned conventions, mounted outside workspaces/", () => root, () => "elsewhere/billing/conventions.md"],
  ["a legacy root's memory", () => legacy, () => "assistant/memory/feedback_short.md"],
];

describe.each(PLACES)("%s", (_place, rootOf, pathOf) => {
  const absolute = (): string => join(rootOf(), pathOf());

  it.each([
    ["a write", () => ["Write", { file_path: absolute(), content: "x" }]],
    ["an edit", () => ["Edit", { file_path: absolute(), old_string: "a", new_string: "b" }]],
    ["a notebook edit", () => ["NotebookEdit", { notebook_path: absolute(), new_source: "x" }]],
    ["a redirection", () => ["Bash", { command: `echo x >> ${pathOf()}` }]],
    ["a copy", () => ["Bash", { command: `cp /tmp/x.md ${pathOf()}` }]],
    ["a move", () => ["Bash", { command: `mv ${pathOf()} /tmp/x.md` }]],
    ["an edit in place", () => ["Bash", { command: `sed -i 's/a/b/' ${absolute()}` }]],
    ["a script that names the path", () => ["Bash", { command: `python3 -c "open('${pathOf()}', 'a').write('x')"` }]],
  ] as [string, () => [string, Record<string, unknown>]][])("refuses %s, naming the command that proposes", (_name, make) => {
    const [tool, input] = make();
    const decision = decideOn(rootOf(), tool, input);
    expect(decision).toMatchObject({ decision: "deny", rules: ["memory-needs-a-yes"] });
    expect(decision.decision === "deny" && decision.reason).toContain("Propose the change with propose");
  });

  it("refuses the same from a subagent", () => {
    expect(decideOn(rootOf(), "Bash", { command: `echo x > ${pathOf()}` }, "agent-7")).toMatchObject({ decision: "deny" });
  });

  it.each([`cat ${pathOf()}`, `grep -n rule ${pathOf()}`, `head -5 ${pathOf()}`, `wc -l ${pathOf()}`, `git diff -- ${pathOf()}`, `ls ${pathOf()}/..`, `git add ${pathOf()}`])("lets through what leaves the file as it is: %s", (command) => {
    expect(decideOn(rootOf(), "Bash", { command })).toEqual({ decision: "allow" });
  });
});

describe("the commands that keep something on the person's word", () => {
  const proposal = { type: "memory-fact", target: "workspaces/home/memory/feedback_short.md", change: "---\nname: short\n---\n\nKeep answers short, said on 2026-12-16.\n", evidence: [{ kind: "operator-correction", ref: "session" }], dedupKey: "feedback:short", confidence: 0.9, layer: "memory" };
  const line = (command: string, data: unknown): string => `./duncan ${command} '${JSON.stringify(data)}'`;

  it("asks for apply-proposal, with the text that will be kept, whole, and where", () => {
    const decision = decideOn(root, "Bash", { command: line("apply-proposal", { proposal, approved: true, date: "2026-12-16", project: "billing" }) });
    expect(decision).toMatchObject({ decision: "ask", rules: ["memory-needs-a-yes"] });
    const question = decision.decision === "ask" ? decision.question : "";
    expect(question).toContain("Keep a memory-fact in the workspace of the project billing: workspaces/home/memory/feedback_short.md (layer memory), dated 2026-12-16.");
    expect(question).toContain(`The text that will be kept, whole:\n${proposal.change}`);
  });

  it("asks for the same written through the built command and through a subagent", () => {
    expect(decideOn(root, "Bash", { command: `node engine/1.0.16/mcp-server/dist/cli.js apply-proposal '${JSON.stringify({ proposal, approved: true, date: "2026-12-16" })}'` }, "agent-7")).toMatchObject({ decision: "ask" });
  });

  it.each([
    ["promote", { target: "workspaces/home/memory/feedback_short.md", date: "2026-12-16", approved: true }, "Mark workspaces/home/memory/feedback_short.md as established"],
    ["retire", { target: "workspaces/home/skills/old/SKILL.md", date: "2026-12-16", approved: true, reason: "unused" }, "Retire the skill workspaces/home/skills/old/SKILL.md, dated 2026-12-16, because: unused"],
    ["workspace-init", { name: "orders", sphere: "work", boundary: "never-leaves" }, "Create the workspace orders at workspaces/orders"],
    ["upgrade", { dryRun: false }, "Apply the upgrade"],
  ])("asks for %s, saying what it keeps", (command, data, said) => {
    const decision = decideOn(root, "Bash", { command: line(command, data) });
    expect(decision).toMatchObject({ decision: "ask" });
    expect(decision.decision === "ask" && decision.question).toContain(said);
  });

  it("lets an upgrade's dry run through", () => {
    expect(decideOn(root, "Bash", { command: line("upgrade", { dryRun: true }) })).toEqual({ decision: "allow" });
  });

  it.each([
    ["from a pipe", `cat proposal.json | ./duncan apply-proposal`],
    ["from a redirection", `./duncan apply-proposal < proposal.json`],
    ["from a file read when the line runs", `./duncan apply-proposal "$(cat proposal.json)"`],
    ["from a variable", `./duncan apply-proposal "$PROPOSAL"`],
  ])("refuses a keeping command whose input comes %s, with the form that can", (_name, command) => {
    const decision = decideOn(root, "Bash", { command });
    expect(decision).toMatchObject({ decision: "deny" });
    expect(decision.decision === "deny" && decision.reason).toContain("Give the JSON on the command line itself");
  });

  it("refuses a keeping command handed to heavy-run, where the person would not be asked", () => {
    const wrapped = line("heavy-run", { command: ["./duncan", "apply-proposal", JSON.stringify({ proposal, approved: true, date: "2026-12-16" })], cwd: "." });
    const decision = decideOn(root, "Bash", { command: wrapped });
    expect(decision).toMatchObject({ decision: "deny", rules: ["memory-needs-a-yes"] });
    expect(decision.decision === "deny" && decision.reason).toContain("without heavy-run");
  });

  it("lets a heavy job that keeps nothing through", () => {
    expect(decideOn(root, "Bash", { command: line("heavy-run", { command: ["npm", "test"], cwd: "codebases/billing" }) })).toEqual({ decision: "allow" });
  });

  it("refuses two keeping commands in one line, so each gets its own yes", () => {
    expect(decideOn(root, "Bash", { command: `${line("promote", { target: "a", date: "2026-12-16", approved: true })} && ${line("retire", { target: "b", date: "2026-12-16", approved: true })}` })).toMatchObject({ decision: "deny" });
  });

  it("refuses a keeping command beside a direct write", () => {
    expect(decideOn(root, "Bash", { command: `${line("promote", { target: "a", date: "2026-12-16", approved: true })} && echo x >> workspaces/home/profile.md` })).toMatchObject({ decision: "deny" });
  });
});

describe("the clean-up and the counting of uses", () => {
  it.each([
    `./duncan memory-compact-apply '{"workspace":"home","plan":"workspaces/home/memory/plan.json"}'`,
    `./duncan memory-fold '{"workspace":"home"}'`,
    `./duncan record-use '{"target":"workspaces/home/memory/feedback_short.md","date":"2026-12-16"}'`,
  ])("lets through %s", (command) => {
    expect(decideOn(root, "Bash", { command })).toEqual({ decision: "allow" });
  });
});
