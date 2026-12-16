import { readFileSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// apply -> metadata/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { applyProposal } from "../self-improving/apply";
import type { Proposal } from "../self-improving/proposal";

const repoRoot = join(__dirname, "..", "..", "..");
const read = (path: string): string => readFileSync(join(repoRoot, path), "utf-8");
const playbook = read("domains/it/playbooks/wrap-up/SKILL.md");
const rules = read("domains/it/agent-rules.md");

const STEP_HEADING = "### 9. Clean Up What the Session Left";
const stepOf = (text: string): string => text.slice(text.indexOf(STEP_HEADING), text.indexOf("### 10. Output Summary"));

describe("the wrap-up cleanup step", () => {
  const step = stepOf(playbook);

  it("runs the housekeeping inventory in text form for each project the session worked in", () => {
    expect(playbook).toContain(STEP_HEADING);
    expect(step).toContain("For each project the session worked in");
    expect(step).toContain(`node mcp-server/dist/cli.js housekeeping '{"project":"{project}","format":"text"}'`);
  });

  it("runs none of the commands, and leaves local database cleanup to the operator", () => {
    expect(step).toContain("**Run none of the commands.**");
    expect(step).toContain("Deleting test data from a local database needs the operator's OK");
    expect(playbook).toContain("- **Cleanup commands are the operator's**");
  });

  it("persists the list in the project's todos instead of leaving it in chat", () => {
    expect(step).toContain("**Persist the list.**");
    expect(step).toContain("`## Cleanup (housekeeping, YYYY-MM-DD)`");
    expect(step).toContain("replacing the previous cleanup section");
  });

  it("shows the list in the output summary", () => {
    const summary = playbook.slice(playbook.indexOf("### 10. Output Summary"), playbook.indexOf("## Rules"));
    expect(summary).toContain("### Cleanup (housekeeping)");
    expect(summary).toContain("the commands for the safe items, exactly as the inventory printed them");
  });

  it("fetches only when the operator asks", () => {
    expect(step).toContain('No fetch unless the operator asks for one** (`"fetch":true`)');
  });
});

describe("the what-changed step", () => {
  const stepStart = playbook.indexOf("### 4a. Make the Page of What Changed");
  const step = playbook.slice(stepStart, playbook.indexOf("### 5. Log Decisions"));

  it("sits after the context files and before the decisions, without renumbering", () => {
    expect(stepStart).toBeGreaterThan(playbook.indexOf("### 4. Update Context Files"));
    expect(stepStart).toBeGreaterThan(0);
    for (const heading of ["### 5. Log Decisions", "### 6. Log Questions Asked", "### 9. Clean Up What the Session Left", "### 10. Output Summary"]) {
      expect(playbook).toContain(heading);
    }
  });

  it("makes the page through the playbook when code changed, for the whole milestone when one was closed", () => {
    expect(step).toContain("`what-changed` playbook (`domains/it/playbooks/what-changed/SKILL.md`)");
    expect(step).toContain("When the session changed code in a project's repositories");
    expect(step).toContain("When a milestone was closed in this wrap-up, the page covers the whole milestone");
    expect(step).toContain("starts no agent and no model run");
  });

  it("gives the page's path in the output summary, and says so when no code changed", () => {
    expect(step).toContain("Give the page's path from the root in the output summary");
    expect(step).toContain("No code changed, no page made");
    const summary = playbook.slice(playbook.indexOf("### 10. Output Summary"), playbook.indexOf("## Rules"));
    expect(summary).toContain("### What Changed");
  });

  it("uses no em dash", () => {
    expect(step).not.toContain("\u2014");
  });
});

describe("the test data convention", () => {
  it("is a hard rule beside the worktree convention, with the line format the inventory reads", () => {
    const hardRules = rules.slice(rules.indexOf("## Hard Rules"), rules.indexOf("## Permission Modes"));
    expect(hardRules).toContain("**Test data is recorded as it is created.**");
    expect(hardRules).toContain("under a heading `Test data`, at the moment it creates them");
    expect(hardRules).toContain("`store: <database name or URL, no credentials>; records: <the ids, or the name prefix used>; by: <what created them>; at: <when>`");
    expect(hardRules.indexOf("Parallel work goes in")).toBeLessThan(hardRules.indexOf("Test data is recorded"));
  });
});

describe("a skill-patch dry run on the wrap-up playbook", () => {
  let dir: string;
  let target: string;
  const opts = { approved: true, date: "2026-10-27" };
  const patch = (extra: Partial<Proposal>): Proposal => ({
    type: "skill-patch",
    target,
    change: "Name the delivery stage of every milestone the session touched.",
    evidence: [{ kind: "operator-correction", ref: "session:housekeeping#1" }],
    dedupKey: "skill:wrap-up",
    confidence: 0.9,
    layer: "product",
    ...extra,
  });

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "wrap-up-playbook-"));
    await mkdir(join(dir, "wrap-up"), { recursive: true });
    target = join(dir, "wrap-up", "SKILL.md");
    await writeFile(target, playbook, "utf-8");
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("keeps the cleanup step whole through an append patch", async () => {
    await applyProposal(patch({}), opts);
    const patched = await readFile(target, "utf-8");
    expect(stepOf(patched)).toBe(stepOf(playbook));
    expect(patched).toContain("Name the delivery stage of every milestone the session touched.");
  });

  it("keeps the cleanup step whole through a section patch on a neighbouring step", async () => {
    await applyProposal(patch({ patch: { mode: "section", anchor: "8. Reflect & Propose Improvements (self-improving loop)" } }), opts);
    const patched = await readFile(target, "utf-8");
    expect(stepOf(patched)).toBe(stepOf(playbook));
    expect(patched.indexOf("Name the delivery stage")).toBeLessThan(patched.indexOf(STEP_HEADING));
  });

  it("lands a section patch aimed at the cleanup step inside it, keeping every line it had", async () => {
    await applyProposal(patch({ patch: { mode: "section", anchor: "9. Clean Up What the Session Left" } }), opts);
    const patchedStep = stepOf(await readFile(target, "utf-8"));
    for (const line of stepOf(playbook).split("\n")) expect(patchedStep).toContain(line);
    expect(patchedStep).toContain("Name the delivery stage");
  });

  it("refuses a replace that would drop the step with most of the body", async () => {
    await expect(applyProposal(patch({ patch: { mode: "replace" } }), opts)).rejects.toThrow(/would shrink/);
    expect(await readFile(target, "utf-8")).toBe(playbook);
  });
});

describe("the playbooks that keep something on the person's word", () => {
  const playbooks = ["wrap-up", "reflect"].map((name) => ({ name, text: read(`domains/it/playbooks/${name}/SKILL.md`) }));

  it.each(playbooks)("$name takes the two steps, and gives no old form as the way", ({ text }) => {
    expect(text).toContain("node mcp-server/dist/cli.js proposal-save '{ \"kind\": \"learned\"");
    expect(text).toContain("node mcp-server/dist/cli.js keep '{ \"name\": \"{name}\", \"mark\": \"{mark}\", \"approved\": true }'");
    expect(text).not.toMatch(/cli\.js (apply-proposal|promote|retire) /);
    expect(text).toMatch(/on a host that runs no hooks [^\n]*the yes in the conversation/i);
  });

  it.each(playbooks)("$name sends a correction that is a rule through its own command, and reads or notes what is said of rules", ({ text }) => {
    expect(text).toContain("`rules-propose`");
    expect(text).toContain("`rules-note`");
    expect(text).toMatch(/not? (longer )?into a memory file or the conventions by default/);
  });

  it("wrap-up says how to tell a rule from a fact", () => {
    for (const phrase of ["**A rule or a fact.**", "Can it be followed or broken by a step, a text or an answer?", "node mcp-server/dist/cli.js rules-propose "]) expect(playbooks[0].text).toContain(phrase);
  });

  it("reflect reads what the status proposes and brings each kind with its figures", () => {
    const { text } = playbooks[1];
    expect(text).toContain("node mcp-server/dist/cli.js rules-status '{}'");
    for (const kind of ["stronger", "not-held-by-code", "in-the-way", "silent"]) expect(text).toContain(`- \`${kind}\`:`);
  });

  it.each([["wrap-up", 49], ["reflect", 10]])("%s has no more lines with an em dash than before", (name, before) => {
    const lines = playbooks.find((playbook) => playbook.name === name)!.text.split("\n").filter((line) => line.includes("\u2014"));
    expect(lines.length).toBeLessThanOrEqual(before);
  });
});
