import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decide, type StepInput } from "../rules/decide";
import { loadRules } from "../rules/load";
import { closeProposal, contentOf, openProposal, PROPOSALS_FOLDER, saveProposal } from "../rules/proposals";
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
    expect(decision.decision === "deny" && decision.reason).toContain("Propose it, a rule with rules-propose and the rest with proposal-save");
  });

  it("refuses the same from a subagent", () => {
    expect(decideOn(rootOf(), "Bash", { command: `echo x > ${pathOf()}` }, "agent-7")).toMatchObject({ decision: "deny" });
  });

  it.each([`cat ${pathOf()}`, `grep -n rule ${pathOf()}`, `head -5 ${pathOf()}`, `wc -l ${pathOf()}`, `git diff -- ${pathOf()}`, `ls ${pathOf()}/..`, `git add ${pathOf()}`])("lets through what leaves the file as it is: %s", (command) => {
    expect(decideOn(rootOf(), "Bash", { command })).toEqual({ decision: "allow" });
  });
});

const MEMORY = "workspaces/home/memory";
const PROJECT = "workspaces/home/projects/orders";

describe("the everyday ways to write there", () => {
  it.each([
    ["a here document to a language", `python3 - <<'EOF'\nopen("${MEMORY}/a.md", "w").write("it's")\nEOF`],
    ["a redirection with no space", `echo x>${MEMORY}/a.md`],
    ["a name given before", `FILE=${MEMORY}/a.md; sed -i s/a/b/ "$FILE"`],
    ["a folder given a name", `DIR=${MEMORY}; echo x > "$DIR/a.md"`],
    ["a loop over the files", `for f in ${MEMORY}/*.md; do sed -i 's/a/b/' "$f"; done`],
    ["files handed on by xargs", `grep -rl foo ${MEMORY} | xargs sed -i s/a/b/`],
    ["a copy into it", `cp -r drafts ${MEMORY}`],
    ["the removal of what is above it", "rm -r workspaces/home"],
    ["a pattern over every workspace", `sed -i s/a/b/ "workspaces/**/*.md"`],
    ["what find hands on", `find ${MEMORY} -name '*.md' -exec sed -i s/a/b/ {} +`],
  ])("refuses %s", (_name, command) => {
    expect(decideOn(root, "Bash", { command })).toMatchObject({ decision: "deny", rules: ["memory-needs-a-yes"] });
  });

  it("refuses a write by the real place of a root opened through a link", () => {
    const link = `${root}-link`;
    symlinkSync(root, link);
    try {
      expect(decideOn(link, "Write", { file_path: join(realpathSync(root), MEMORY, "a.md"), content: "x" })).toMatchObject({ decision: "deny" });
    } finally {
      rmSync(link);
    }
  });
});

describe("the work beside it goes on", () => {
  it.each([
    `rm ${PROJECT}/notes.md`,
    `mv workspaces/home/inbox/a.md ${PROJECT}/a.md`,
    `rsync -a ${PROJECT}/assets/ codebases/app/assets/`,
    `find ${PROJECT} -type f -exec wc -l {} +`,
    `find workspaces -name '*.md' -exec grep -l rule {} +`,
    `echo x > ${PROJECT}/memory/notes.md`,
    `[ -f ${MEMORY}/a.md ] && echo yes`,
    `if [[ -f ${MEMORY}/a.md && -s workspaces/home/profile.md ]]; then echo yes; fi`,
    `awk '/rule/' ${MEMORY}/a.md | cut -c1-80`,
    `cp ${MEMORY}/a.md /tmp/a.md`,
    `tar czf /tmp/home.tgz ${MEMORY}`,
    `gh pr create --title "Docs" --body "It names ${MEMORY}/a.md"`,
    `for f in ${MEMORY}/*.md; do head -5 "$f"; done`,
    `python3 -c "print(open('${MEMORY}/a.md').read())"`,
    `python3 - <<'EOF'\ntext = open("src/cli.ts").read()\nopen("src/cli.ts", "w").write(text.replace("/** The old", "/** The new **"))\nEOF`,
    `node - <<'EOF'\nrequire("fs").writeFileSync("${PROJECT}/todos.md", "It is kept in ${MEMORY}/a.md for good.")\nEOF`,
  ])("lets through: %s", (command) => {
    expect(decideOn(root, "Bash", { command })).toEqual({ decision: "allow" });
  });
});

describe("the commands that keep something on the person's word", () => {
  const proposal = { type: "memory-fact", target: "workspaces/home/memory/feedback_short.md", change: "---\nname: short\n---\n\nKeep answers short, said on 2026-12-16.\n", evidence: [{ kind: "operator-correction", ref: "session" }], dedupKey: "feedback:short", confidence: 0.9, layer: "personal" };
  const line = (command: string, data: unknown): string => `./duncan ${command} '${JSON.stringify(data)}'`;

  const FACT = { proposal, date: "2026-12-16", project: "billing" };
  const keepLine = (kind: string, input: unknown, rootDir = root): string => {
    const { name, mark } = saveProposal(rootDir, contentOf(kind, input));
    return line("keep", { name, mark, approved: true });
  };
  const reasonOf = (decision: ReturnType<typeof decideOn>): string => (decision.decision === "deny" ? decision.reason : "");

  it.each([
    ["learned", FACT, ["Keep a memory-fact in the workspace of the project billing: workspaces/home/memory/feedback_short.md (layer personal), dated 2026-12-16.", `The text that will be kept, whole:\n${proposal.change}`]],
    ["established", { target: "workspaces/home/memory/feedback_short.md", date: "2026-12-16" }, ["Mark workspaces/home/memory/feedback_short.md as established"]],
    ["retired-skill", { target: "workspaces/home/skills/old/SKILL.md", date: "2026-12-16", reason: "unused" }, ["Retire the skill workspaces/home/skills/old/SKILL.md, dated 2026-12-16, because: unused"]],
    ["rule", { place: "home", file: "workspaces/home/memory/rules/short.md", text: "---\nname: short\nrule: Answer short.\nlevel: always\ngiven-by: operator\ngiven-on: 2026-12-16\n---\n\nLong ones are not read.\n", reason: "Long ones are not read.", trial: "It adds 16 characters." }, ["Keep a new rule short in the workspace home.\nThe rule: Answer short.", "Its file: workspaces/home/memory/rules/short.md\n\nIt adds 16 characters."]],
    ["rules-move", { workspace: "home", group: "answers", plan: "/plans/move.yaml", planMark: "0", rules: [{ file: "memory/CORE.md", origin: "core", line: "Answer short.", records: ["---\nname: short\nrule: Answer short.\nlevel: always\ngiven-by: operator\ngiven-on: 2026-12-16\n---\n\nAs before.\n"], marks: [] }], files: [], uncommitted: [] }, ["Move the group answers of the workspace home: 1 rule.", "1. Answer short.\n   Today: a core rule, which every session is given at its start."]],
  ])("asks for a saved proposal of the kind %s, with its text whole and the short command as the last line", (kind, input, texts) => {
    const command = keepLine(kind, input);
    for (const agent of [undefined, "agent-7"]) {
      const decision = decideOn(root, "Bash", { command }, agent);
      expect(decision).toMatchObject({ decision: "ask", rules: ["memory-needs-a-yes"] });
      const lines = decision.decision === "ask" ? decision.question.split("\n") : [];
      for (const text of texts) expect(lines.join("\n")).toContain(text);
      expect(lines.at(-1)).toBe(`The command: ${command.replace("./duncan keep '", "duncan keep ").replace(/'$/, "")} (in ${root})`);
      expect(lines.slice(0, -1).join("\n")).not.toMatch(/[{}]/);
    }
  });

  it("asks for the same written through the built command", () => {
    expect(decideOn(root, "Bash", { command: keepLine("learned", FACT).replace("./duncan", "node engine/1.0.16/mcp-server/dist/cli.js") })).toMatchObject({ decision: "ask" });
  });

  it("refuses a keep whose proposal changed after it was shown, is not there, or was kept", () => {
    const command = keepLine("learned", FACT);
    const { name, mark } = saveProposal(root, contentOf("learned", FACT));
    const file = join(root, PROPOSALS_FOLDER, `${name}.json`);
    const saved = readFileSync(file, "utf-8");
    writeFileSync(file, saved.replace("Keep answers short", "Keep answers long"));
    expect(reasonOf(decideOn(root, "Bash", { command }))).toContain("it changed after it was shown");
    writeFileSync(file, saved);
    closeProposal(root, openProposal(root, name, mark));
    expect(reasonOf(decideOn(root, "Bash", { command }))).toContain("was kept already");
    expect(reasonOf(decideOn(root, "Bash", { command: line("keep", { name: "not-there", mark, approved: true }) }))).toContain("No proposal is saved under the name not-there.");
    expect(reasonOf(decideOn(root, "Bash", { command: line("keep", { approved: true }) }))).toContain("Run the keep command that proposal-save or rules-propose answered");
  });

  it.each(["apply-proposal", "promote", "retire"])("refuses %s with its whole input, naming the two steps, in a session, a subagent and through heavy-run", (command) => {
    const input = JSON.stringify({ proposal, target: "a", approved: true, date: "2026-12-16" });
    for (const [written, agent] of [[`./duncan ${command} '${input}'`, undefined], [`./duncan ${command} '${input}'`, "agent-7"], [`cat input.json | ./duncan ${command}`, undefined], [line("heavy-run", { command: ["./duncan", command, input.replace(/'/g, "")] }), undefined]] as const) {
      const decision = decideOn(root, "Bash", { command: written }, agent);
      expect(decision).toMatchObject({ decision: "deny", rules: ["memory-needs-a-yes"] });
      for (const step of ["./duncan proposal-save", "run the keep command it gives"]) expect(reasonOf(decision)).toContain(step);
    }
  });

  it("lets a proposal be saved, whatever file it names", () => {
    expect(decideOn(root, "Bash", { command: line("proposal-save", { kind: "learned", input: FACT }) })).toEqual({ decision: "allow" });
    expect(decideOn(root, "Bash", { command: line("rules-propose", { rule: "Write nothing into workspaces/home/memory/rules/short.md by hand." }) })).toEqual({ decision: "allow" });
    expect(decideOn(root, "Bash", { command: line("rules-move-back", { group: "answers" }) })).toEqual({ decision: "allow" });
    expect(decideOn(root, "Bash", { command: line("rules-move-save", { plan: "workspaces/home/memory/plan.yaml", group: "answers" }) })).toEqual({ decision: "allow" });
  });

  it.each([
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
    ["from a pipe", `cat proposal.json | ./duncan keep`],
    ["from a redirection", `./duncan keep < proposal.json`],
    ["from a file read when the line runs", `./duncan keep "$(cat proposal.json)"`],
    ["from a variable", `./duncan keep "$PROPOSAL"`],
  ])("refuses a keeping command whose input comes %s, with the form that can", (_name, command) => {
    const decision = decideOn(root, "Bash", { command });
    expect(decision).toMatchObject({ decision: "deny" });
    expect(decision.decision === "deny" && decision.reason).toContain("Give the JSON on the command line itself");
  });

  it("refuses a keep handed to heavy-run, where the person would not be asked", () => {
    const { name, mark } = saveProposal(root, contentOf("learned", FACT));
    const decision = decideOn(root, "Bash", { command: line("heavy-run", { command: ["./duncan", "keep", JSON.stringify({ name, mark, approved: true })], cwd: "." }) });
    expect(decision).toMatchObject({ decision: "deny", rules: ["memory-needs-a-yes"] });
    expect(reasonOf(decision)).toContain("without heavy-run");
  });

  it("lets a heavy job that keeps nothing through", () => {
    expect(decideOn(root, "Bash", { command: line("heavy-run", { command: ["npm", "test"], cwd: "codebases/billing" }) })).toEqual({ decision: "allow" });
  });

  it("refuses two keeps in one line, so each gets its own yes, and a keep beside a direct write", () => {
    const [first, second] = [keepLine("learned", FACT), keepLine("established", { target: "a", date: "2026-12-16" })];
    expect(decideOn(root, "Bash", { command: `${first} && ${second}` })).toMatchObject({ decision: "deny" });
    expect(decideOn(root, "Bash", { command: `${first} && echo x >> workspaces/home/profile.md` })).toMatchObject({ decision: "deny" });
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
