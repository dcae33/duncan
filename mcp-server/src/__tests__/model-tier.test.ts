import { spawnSync } from "node:child_process";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// skills-map -> metadata/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import {
  DEFAULT_MODEL_TIER,
  MODEL_TIERS,
  SKILL_CLASSIFICATIONS,
  UNCLASSIFIED,
  buildSkillsMap,
  renderSkillsMap,
} from "../self-improving/skills-map";
import { gateTierChange, playbookPath, tierChangeTarget } from "../evals/routing";
import { setFrontmatterField } from "../utils/frontmatter";
import { legacyInstance } from "../workspaces/instance";

/**
 * The tier declaration and the taxonomy, read where skills are already indexed.
 *
 * Every refusal here is checked for the rule it names, not just for failing. A skills map that drops a
 * mistyped tier silently is indistinguishable from one whose author never declared a tier at all, and
 * the whole point of the declaration is that somebody decided something.
 */

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "model-tier-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function writeSkill(name: string, frontmatter: string[]): Promise<void> {
  await mkdir(join(dir, name), { recursive: true });
  await writeFile(
    join(dir, name, "SKILL.md"),
    ["---", ...frontmatter, "---", `# ${name}\n\nBody.\n`].join("\n"),
    "utf-8",
  );
}

async function entry(name: string) {
  const entries = await buildSkillsMap(dir);
  return entries.find((candidate) => candidate.name === name)!;
}

describe("the vocabulary", () => {
  it("is capability-relative and closed, with frontier as the untouched default", () => {
    expect(MODEL_TIERS).toEqual(["light", "standard", "frontier"]);
    expect(SKILL_CLASSIFICATIONS).toEqual(["recall", "judgement"]);
    expect(DEFAULT_MODEL_TIER).toBe("frontier");
  });
});

describe("reading a declaration", () => {
  it("surfaces a declared tier and a reasoned classification through the map", async () => {
    await writeSkill("catchup", [
      "name: catchup",
      "dedup-key: skill:catchup",
      "model-tier: light",
      "classification: recall",
      "classification-reason: It reads project state and the memory index and reports them.",
    ]);

    const catchup = await entry("catchup");
    expect(catchup.modelTier).toBe("light");
    expect(catchup.tierDeclared).toBe(true);
    expect(catchup.classification).toBe("recall");
    expect(catchup.classificationReason).toBe(
      "It reads project state and the memory index and reports them.",
    );
    expect(catchup.refusals).toEqual([]);
  });

  it("reads an undeclared skill as frontier and unclassified — today's behaviour exactly", async () => {
    await writeSkill("plan-review", ["name: plan-review", "dedup-key: skill:plan-review"]);

    const planReview = await entry("plan-review");
    expect(planReview.modelTier).toBe("frontier");
    expect(planReview.tierDeclared).toBe(false);
    expect(planReview.classification).toBe(UNCLASSIFIED);
    expect(planReview.classificationReason).toBe("");
    expect(planReview.refusals).toEqual([]);
  });

  it("keeps every field it already read — the declaration is additive", async () => {
    await writeSkill("digest", [
      "name: digest",
      "description: A daily digest.",
      "dedup-key: skill:digest",
      "model-tier: light",
      "classification: recall",
      "classification-reason: It derives figures from the activity log.",
    ]);

    const digest = await entry("digest");
    expect(digest.dedupKey).toBe("skill:digest");
    expect(digest.description).toBe("A daily digest.");
    expect(digest.keywords).toContain("digest");
  });
});

describe("refusing a declaration", () => {
  it("refuses a tier outside the closed set, naming the set and why it is capability-relative", async () => {
    await writeSkill("standup", ["name: standup", "model-tier: haiku-class"]);

    const standup = await entry("standup");
    expect(standup.refusals.join(" ")).toContain("is not one of light, standard, frontier");
    expect(standup.refusals.join(" ")).toContain("survives model generations");
    // Refused, so it behaves as if it were never declared.
    expect(standup.modelTier).toBe("frontier");
    expect(standup.tierDeclared).toBe(false);
  });

  it("refuses a bare classification, naming the reason as the point of the taxonomy", async () => {
    await writeSkill("report", ["name: report", "classification: recall"]);

    const report = await entry("report");
    expect(report.refusals.join(" ")).toContain("needs classification-reason");
    expect(report.refusals.join(" ")).toContain("cites nothing");
    expect(report.classification).toBe(UNCLASSIFIED);
  });

  it("refuses a whitespace-only reason, which is a bare classification wearing a coat", async () => {
    await writeSkill("growth", ["name: growth", "classification: judgement", 'classification-reason: "   "']);

    const growth = await entry("growth");
    expect(growth.refusals.join(" ")).toContain("needs classification-reason");
    expect(growth.classification).toBe(UNCLASSIFIED);
  });

  it("refuses a classification outside the closed set", async () => {
    await writeSkill("inbox", ["name: inbox", "classification: lookup", "classification-reason: Because."]);

    const inbox = await entry("inbox");
    expect(inbox.refusals.join(" ")).toContain("is not one of recall, judgement");
    expect(inbox.classification).toBe(UNCLASSIFIED);
  });

  it("refuses a reason with nothing to be a reason for", async () => {
    await writeSkill("document", ["name: document", "classification-reason: It looks things up."]);

    const document = await entry("document");
    expect(document.refusals.join(" ")).toContain("says why about nothing");
  });

  it("refuses one skill without taking the index down", async () => {
    await writeSkill("broken", ["name: broken", "model-tier: cheap"]);
    await writeSkill("fine", ["name: fine", "model-tier: light", "classification: recall", "classification-reason: Reads."]);

    const entries = await buildSkillsMap(dir);
    expect(entries.map((candidate) => candidate.name)).toEqual(["broken", "fine"]);
    expect((await entry("fine")).modelTier).toBe("light");
  });

  it("says a routing declaration went unread when the frontmatter itself did not parse", async () => {
    // Real skills carry e.g. `argument-hint: [project|all] [--fix]`, which is invalid YAML.
    await writeSkill("audit-project", ["name: audit-project", "argument-hint: [project|all] [--fix]", "model-tier: light"]);

    const audit = await entry("audit-project");
    expect(audit.refusals.join(" ")).toContain("frontmatter did not parse");
    expect(audit.modelTier).toBe(DEFAULT_MODEL_TIER);
  });
});

describe("the rendered map", () => {
  it("badges each skill with its classification and tier, saying when the tier is the default", async () => {
    await writeSkill("catchup", [
      "name: catchup",
      "model-tier: light",
      "classification: recall",
      "classification-reason: It reads and reports.",
    ]);
    await writeSkill("plan-review", ["name: plan-review"]);

    const rendered = renderSkillsMap(await buildSkillsMap(dir));
    expect(rendered).toContain("**catchup**");
    expect(rendered).toContain("[recall · light]");
    expect(rendered).toContain("[unclassified · frontier by default]");
  });

  it("leaves the reason out of the index and in the frontmatter it was written in", async () => {
    await writeSkill("catchup", [
      "name: catchup",
      "classification: recall",
      "classification-reason: A sentence long enough that seventeen of them would be a document.",
    ]);

    const rendered = renderSkillsMap(await buildSkillsMap(dir));
    expect(rendered).not.toContain("would be a document");
  });
});

/**
 * The gate: a tier moves only behind a green delta that covered the skill's own rows.
 *
 * Each refusal is asserted for the gap it names, not merely for refusing. An operator told "refused"
 * has to guess; an operator told which rows were not covered has the next command to run.
 */
describe("the tier-change gate", () => {
  const GREEN = { regressions: [], rowsRun: ["catchup-recall-index-cited", "graph-no-match-honest"], baselineId: "2026-08-18" };

  function request(overrides: Partial<Parameters<typeof gateTierChange>[0]> = {}) {
    return {
      skill: "catchup",
      to: "light" as const,
      citation: "/repo/delta.json",
      delta: GREEN,
      taggedRows: ["catchup-recall-index-cited"],
      classification: "recall",
      ...overrides,
    };
  }

  it("allows a change whose cited delta is green and covers the skill's rows", () => {
    const verdict = gateTierChange(request());
    expect(verdict.refusals).toEqual([]);
    expect(verdict.allowed).toBe(true);
    expect(verdict.covered).toEqual(["catchup-recall-index-cited"]);
  });

  it("refuses with no citation, naming the uncheckable claim rather than the missing file alone", () => {
    const verdict = gateTierChange(request({ delta: null }));
    expect(verdict.allowed).toBe(false);
    expect(verdict.refusals.join(" ")).toContain("/repo/delta.json");
    expect(verdict.refusals.join(" ")).toContain("nobody can check is not a claim");
  });

  it("refuses a delta carrying a regression, naming the evaluator that went backwards", () => {
    const verdict = gateTierChange(
      request({
        delta: { ...GREEN, regressions: [{ rowId: "catchup-recall-index-cited", evaluator: "contains:MEMORY.md" }] },
      }),
    );
    expect(verdict.refusals.join(" ")).toContain("1 regression(s)");
    expect(verdict.refusals.join(" ")).toContain("contains:MEMORY.md");
  });

  it("refuses when the cited run never covered a row tagged to the skill, naming the row", () => {
    const verdict = gateTierChange(request({ taggedRows: ["catchup-recall-index-cited", "catchup-timeline-no-activity-honest"] }));
    expect(verdict.refusals.join(" ")).toContain("did not cover 1 row(s)");
    expect(verdict.refusals.join(" ")).toContain("catchup-timeline-no-activity-honest");
  });

  it("refuses a skill with no rows at all — no rows, no routing, by construction", () => {
    const verdict = gateTierChange(request({ taggedRows: [] }));
    expect(verdict.refusals.join(" ")).toContain("no eval rows are tagged to");
    expect(verdict.refusals.join(" ")).toContain("no rows, no routing");
  });

  it("refuses a delta that cannot say what it ran, rather than assuming it ran everything", () => {
    const verdict = gateTierChange(request({ delta: { regressions: [] } }));
    expect(verdict.refusals.join(" ")).toContain("does not record which rows it ran");
  });

  it("never moves a judgement skill off frontier, however green the delta", () => {
    const verdict = gateTierChange(request({ skill: "plan-review", classification: "judgement" }));
    expect(verdict.allowed).toBe(false);
    expect(verdict.refusals.join(" ")).toContain("judgement skills stay on frontier in this milestone");
  });

  it("lets a judgement skill be declared frontier, which is where it already is", () => {
    const verdict = gateTierChange(request({ skill: "plan-review", classification: "judgement", to: "frontier" }));
    expect(verdict.allowed).toBe(true);
  });

  it("names every gap at once, so a refusal is not a queue of one-at-a-time surprises", () => {
    const verdict = gateTierChange(
      request({
        delta: { regressions: [{ rowId: "r", evaluator: "e" }], rowsRun: [] },
        taggedRows: ["catchup-recall-index-cited"],
        classification: "judgement",
      }),
    );
    expect(verdict.refusals).toHaveLength(3);
  });
});

describe("writing the declaration", () => {
  const PLAYBOOK = [
    "---",
    "name: catchup",
    "description: Get caught up on a project you haven't touched recently",
    'argument-hint: "<project> [timeframe]"',
    "model-tier: frontier",
    "classification: recall",
    "classification-reason: Reads project state and reports it.",
    "---",
    "",
    "# Context Catch-Up",
    "",
    "Body text, untouched.",
    "",
  ].join("\n");

  it("replaces an existing declaration and leaves every other byte alone", () => {
    const edited = setFrontmatterField(PLAYBOOK, "model-tier", "light");

    expect(edited.previous).toBe("frontier");
    expect(edited.text).toContain("model-tier: light");
    // Byte-for-byte on everything else: the only line that differs is the one that changed.
    const before = PLAYBOOK.split("\n");
    const after = edited.text.split("\n");
    expect(after).toHaveLength(before.length);
    const changed = before.map((line, index) => (line === after[index] ? null : index)).filter((index) => index !== null);
    expect(changed).toEqual([4]);
  });

  it("adds the declaration when there is none, without reflowing what was already there", () => {
    const undeclared = PLAYBOOK.replace("model-tier: frontier\n", "");
    const edited = setFrontmatterField(undeclared, "model-tier", "light");

    expect(edited.previous).toBeNull();
    expect(edited.text).toContain("model-tier: light");
    expect(edited.text).toContain('argument-hint: "<project> [timeframe]"');
    expect(edited.text).toContain("classification-reason: Reads project state and reports it.");
    expect(edited.text.endsWith("Body text, untouched.\n")).toBe(true);
  });

  it("refuses a file with no frontmatter rather than inventing a block for it", () => {
    expect(() => setFrontmatterField("# Just a body\n", "model-tier", "light")).toThrow("no frontmatter fence");
  });

  it("refuses a frontmatter that never closes rather than guessing where it ends", () => {
    expect(() => setFrontmatterField("---\nname: x\n", "model-tier", "light")).toThrow("never closed");
  });

  it("points at the playbook a skill's declaration lives in", () => {
    expect(playbookPath("catchup")).toBe("domains/it/playbooks/catchup/SKILL.md");
  });
});

describe("the set-model-tier command", () => {
  const source = readFileSync(join(__dirname, "..", "cli.ts"), "utf-8");
  const handler = source.slice(
    source.indexOf("async function cmdSetModelTier"),
    source.indexOf("async function cmdCreateSpec"),
  );

  it("is dispatched and documented in the help, with parity across both lists", () => {
    const dispatched = [...source.matchAll(/^\s{4}"([a-z][a-z0-9-]*)":\s*cmd[A-Za-z]+,$/gm)].map((match) => match[1]);
    const block = source.slice(source.indexOf("\nCommands:\n"), source.indexOf("\nAll args as JSON."));
    const documented = [...block.matchAll(/^ {2}([a-z][a-z0-9-]*) /gm)].map((match) => match[1]);

    expect(dispatched).toContain("set-model-tier");
    expect(documented).toContain("set-model-tier");
    expect(dispatched.filter((command) => !documented.includes(command))).toEqual([]);
    expect(documented.filter((command) => !dispatched.includes(command))).toEqual([]);
  });

  it("is operator-confirmed, like promote and retire", () => {
    expect(handler).toContain("approved !== true");
    expect(handler).toContain("approved:true");
  });

  it("reads the skills map for the classification rather than parsing the frontmatter a second time", () => {
    expect(handler).toContain("instanceSkills(config)");
  });

  it("appends the citation to the log, so the ledger of tier moves is derivable from it", () => {
    expect(handler).toContain("TIER_CHANGE_KIND");
    expect(handler).toContain("citation");
  });
});

describe("the tier change and the engine folder", () => {
  const mcpRoot = join(__dirname, "..", "..");
  const tsxLoader = pathToFileURL(join(mcpRoot, "node_modules", "tsx", "dist", "loader.mjs")).href;
  const PLAYBOOK_TEXT = "---\nname: catchup\ndedup-key: skill:catchup\nclassification: recall\nclassification-reason: It reads state.\n---\n# catchup\n";

  function setTier(root: string, tier = "light") {
    return spawnSync(
      "node",
      ["--import", tsxLoader, join(mcpRoot, "src", "cli.ts"), "set-model-tier", JSON.stringify({ skill: "catchup", tier, delta: "delta.json", approved: true })],
      { cwd: tmpdir(), encoding: "utf-8", env: { ...process.env, DUNCAN_ROOT: root, NODE_OPTIONS: "" }, timeout: 90_000 },
    );
  }

  async function playbookAt(engineDir: string): Promise<string> {
    const path = join(engineDir, "domains", "it", "playbooks", "catchup", "SKILL.md");
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, PLAYBOOK_TEXT, "utf-8");
    return path;
  }

  it("targets the playbook in the engine folder in legacy mode", () => {
    expect(tierChangeTarget(legacyInstance(dir, "it"), dir, "catchup")).toEqual({ file: join(dir, "domains", "it", "playbooks", "catchup", "SKILL.md") });
  });

  it("reaches the gate in one folder", async () => {
    await writeFile(join(dir, "CLAUDE.md"), "# fixture\n", "utf-8");
    await mkdir(join(dir, "mcp-server"));
    await playbookAt(dir);
    const single = setTier(dir);
    expect(single.status).toBe(1);
    // The gate refuses for want of a cited delta.
    expect(JSON.parse(single.stderr).error).toBe('Tier change refused for "catchup"');
  }, 120_000);

  it("in an install changes a workspace copy, the same copy the second time, and never the engine; the gate still refuses without a green delta", async () => {
    const install = await mkdtemp(join(tmpdir(), "model-tier-install-"));
    try {
      await mkdir(join(install, "workspaces", "main"), { recursive: true });
      await writeFile(join(install, "workspaces", "main", "workspace.yaml"), "name: main\nsphere: main\nboundary: never-leaves\n", "utf-8");
      await writeFile(
        join(install, "instance.yaml"),
        "version: 1\ndefault: main\nworkspaces:\n  - name: main\n    path: workspaces/main\nengine:\n  version: 1.3.0\n",
        "utf-8",
      );
      const engineDir = join(install, "engine", "1.3.0");
      const path = await playbookAt(engineDir);

      const refused = setTier(install);
      expect(refused.status).toBe(1);
      expect(JSON.parse(refused.stderr).error).toBe('Tier change refused for "catchup"');
      expect(existsSync(join(install, "workspaces", "main", "skills"))).toBe(false);

      await mkdir(join(install, "workspaces", "main", "evals", "rows"), { recursive: true });
      await writeFile(join(install, "workspaces", "main", "evals", "rows", "catchup-recall-project-scoped.yaml"), readFileSync(join(mcpRoot, "..", "domains", "it", "evals", "rows", "catchup-recall-project-scoped.yaml")), "utf-8");
      await writeFile(join(install, "delta.json"), JSON.stringify({ regressions: [], rowsRun: ["catchup-recall-project-scoped"], baselineId: "b1" }), "utf-8");

      const changed = setTier(install);
      expect({ status: changed.status, stderr: changed.stderr }).toEqual({ status: 0, stderr: "" });
      const copy = join(install, "workspaces", "main", "skills", "catchup", "SKILL.md");
      expect(JSON.parse(changed.stdout)).toMatchObject({ from: "frontier (undeclared)", to: "light", playbook: copy });
      expect(readFileSync(copy, "utf-8")).toContain("model-tier: light\n");
      expect(readFileSync(copy, "utf-8")).toContain("engine-version: 1.3.0\n");

      const again = setTier(install, "standard");
      expect({ status: again.status, stderr: again.stderr }).toEqual({ status: 0, stderr: "" });
      expect(JSON.parse(again.stdout)).toMatchObject({ from: "light", to: "standard", playbook: copy });
      expect(readFileSync(copy, "utf-8").match(/model-tier:/g)).toHaveLength(1);

      expect(readFileSync(path, "utf-8")).toBe(PLAYBOOK_TEXT);
      expect(readdirSync(join(engineDir, "domains", "it", "playbooks"))).toEqual(["catchup"]);
    } finally {
      await rm(install, { recursive: true, force: true });
    }
  }, 240_000);

  it("is resolved by the command before the playbook is read", () => {
    const source = readFileSync(join(__dirname, "..", "cli.ts"), "utf-8");
    const handler = source.slice(source.indexOf("async function cmdSetModelTier"), source.indexOf("async function cmdCreateSpec"));
    expect(handler.indexOf("tierChangeTarget(config.instance, config.engineDir")).toBeGreaterThan(-1);
    expect(handler.indexOf("tierChangeTarget(config.instance, config.engineDir")).toBeLessThan(handler.indexOf("readFile(target"));
  });
});
