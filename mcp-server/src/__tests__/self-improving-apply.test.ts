import { mkdtemp, rm, writeFile, readFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// apply -> metadata/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { applyProposal } from "../self-improving/apply";
import { splitFrontmatter } from "../self-improving/metadata";
import type { Proposal } from "../self-improving/proposal";
import { applyInInstance } from "../self-improving/workspace-apply";
import { legacyInstance, type LoadedInstance } from "../workspaces/instance";
import { LayerClashError } from "../workspaces/layers";

function memoryFact(target: string): Proposal {
  return {
    type: "memory-fact",
    target,
    change: "operator prefers descriptive variable names",
    evidence: [{ kind: "operator-correction", ref: "session:a#1" }],
    dedupKey: "pref:descriptive-names",
    confidence: 0.9,
    layer: "personal",
  };
}

describe("apply-proposal", () => {
  let dir: string;
  const opts = { approved: true, date: "2026-06-08" };

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "si-apply-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("forces a memory-fact into the repo-owned neutral home, with provenance and a MEMORY.md pointer", async () => {
    // A producer may pass any target; with rootDir set, apply routes the file
    // into assistant/memory/ regardless — never the host LLM's storage.
    const result = await applyProposal(memoryFact(join(dir, "anywhere", "fact.md")), { ...opts, rootDir: dir });

    const neutral = join(dir, "assistant", "memory", "fact.md");
    const file = await readFile(neutral, "utf-8");
    const split = splitFrontmatter(file);
    expect(split.frontmatter["source"]).toBe("self-improving-loop");
    expect(split.frontmatter["dedup-key"]).toBe("pref:descriptive-names");
    expect(split.frontmatter["provisional"]).toBe(true); // born on-trial
    expect(split.frontmatter["use-count"]).toBe(0);
    expect(split.body).toContain("descriptive variable names");

    const index = await readFile(join(dir, "assistant", "memory", "MEMORY.md"), "utf-8");
    expect(index).toContain("pref:descriptive-names");
    expect(result.written).toEqual([neutral, join(dir, "assistant", "memory", "MEMORY.md")]);
  });

  it("appends a profile-fact with inline provenance under a managed section", async () => {
    const target = join(dir, "profile.md");
    await writeFile(target, "# Profile\n\nExisting content.\n", "utf-8");
    await applyProposal(
      {
        type: "profile-fact",
        target,
        change: "works in WSL2 on Windows",
        evidence: [{ kind: "operator-statement", ref: "session:b#2" }],
        dedupKey: "env:wsl2",
        confidence: 0.8,
        layer: "personal",
      },
      opts,
    );
    const file = await readFile(target, "utf-8");
    expect(file).toContain("Existing content.");
    expect(file).toContain("## Self-Improving (auto-added)");
    expect(file).toContain("works in WSL2");
    expect(file).toContain("dedup-key: env:wsl2");
    expect(file).toContain("provisional: true"); // inline trial marker on the line
  });

  it("creates a new skill with frontmatter and body", async () => {
    const target = join(dir, "skills", "port-check", "SKILL.md");
    await applyProposal(
      {
        type: "skill-create",
        target,
        change: "# Port Check\n\nSteps to port codebases to parent with parity.",
        description: "Port a codebase to the parent with parity",
        evidence: [{ kind: "repeated-workflow", ref: "session:c#3" }],
        dedupKey: "skill:port-check",
        confidence: 0.85,
        layer: "product",
      },
      opts,
    );
    const file = await readFile(target, "utf-8");
    const split = splitFrontmatter(file);
    expect(split.frontmatter["dedup-key"]).toBe("skill:port-check");
    expect(split.frontmatter["provisional"]).toBe(true); // new skill is born on-trial
    expect(split.body).toContain("Steps to port codebases");

    // The skills map for the skills dir is refreshed with the new skill.
    const map = await readFile(join(dir, "skills", "SKILLS.md"), "utf-8");
    expect(map).toContain("skill:port-check");
  });

  it("generates the Claude wrapper for a created skill when rootDir is set", async () => {
    // The producer targets the playbook; apply also writes the derived wrapper.
    const target = join(dir, "domains", "it", "playbooks", "port-check", "SKILL.md");
    const result = await applyProposal(
      {
        type: "skill-create",
        target,
        change: "# Port Check\n\nFull port-check instructions.",
        description: "Port a codebase to the parent with parity",
        evidence: [{ kind: "repeated-workflow", ref: "session:c#3" }],
        dedupKey: "skill:port-check",
        confidence: 0.85,
        layer: "product",
      },
      { ...opts, rootDir: dir },
    );

    const wrapper = join(dir, ".claude", "skills", "port-check", "SKILL.md");
    expect(result.written).toContain(wrapper);
    const split = splitFrontmatter(await readFile(wrapper, "utf-8"));
    expect(split.frontmatter["source"]).toBe("domains/it/playbooks/port-check/SKILL.md");
    expect(split.body).toContain("domains/it/playbooks/port-check/SKILL.md");
    expect(split.body).not.toContain("Full port-check instructions"); // wrapper, not the body
  });

  it("removes the Claude wrapper when a skill playbook is decayed (rootDir set)", async () => {
    const target = join(dir, "domains", "it", "playbooks", "stale-skill", "SKILL.md");
    await applyProposal(
      {
        type: "skill-create",
        target,
        change: "# Stale\n\nBody.",
        description: "Port a codebase to the parent with parity",
        evidence: [{ kind: "repeated-workflow", ref: "session:c#9" }],
        dedupKey: "skill:stale-skill",
        confidence: 0.8,
        layer: "product",
      },
      { ...opts, rootDir: dir },
    );
    const wrapper = join(dir, ".claude", "skills", "stale-skill", "SKILL.md");
    expect(await readFile(wrapper, "utf-8").catch(() => null)).not.toBeNull();

    await applyProposal(
      {
        type: "decay",
        target,
        change: "unused for 120d",
        evidence: [{ kind: "stale-detection", ref: "scan#2" }],
        dedupKey: "skill:stale-skill",
        confidence: 0.9,
        layer: "product",
      },
      { ...opts, rootDir: dir },
    );
    // Playbook archived (active path gone) AND the wrapper removed from Claude.
    expect(await readFile(target, "utf-8").catch(() => null)).toBeNull();
    expect(await readFile(wrapper, "utf-8").catch(() => null)).toBeNull();
  });

  const FIXTURE_PLAYBOOK = [
    "---",
    "name: catchup",
    "added: 2026-01-01",
    "provisional: true",
    "---",
    "# Catchup",
    "",
    "Intro.",
    "",
    "## 1. Read state",
    "",
    "Read meta.yaml.",
    "",
    "```md",
    "## not a heading",
    "```",
    "",
    "## 2. Write summary",
    "",
    "Write the summary entry.",
    "",
    "### 2a. Detail",
    "",
    "Detail text.",
    "",
    "## 3. Close",
    "",
    "Say done.",
    "",
  ].join("\n");

  function skillPatch(target: string, extra: Partial<Proposal> = {}): Proposal {
    return {
      type: "skill-patch",
      target,
      change: "Record the delivery stage: BUILT, COMMITTED or DEPLOYED.",
      evidence: [{ kind: "operator-correction", ref: "session:d#4" }],
      dedupKey: "skill:catchup",
      confidence: 0.9,
      layer: "product",
      ...extra,
    };
  }

  async function writeFixture(): Promise<string> {
    const target = join(dir, "skills", "catchup", "SKILL.md");
    await mkdir(join(dir, "skills", "catchup"), { recursive: true });
    await writeFile(target, FIXTURE_PLAYBOOK, "utf-8");
    return target;
  }

  it("appends a one-paragraph patch without losing any existing section (the 2026-09-25 clobber)", async () => {
    const target = await writeFixture();
    const before = splitFrontmatter(FIXTURE_PLAYBOOK).body;
    await applyProposal(skillPatch(target), opts);

    const split = splitFrontmatter(await readFile(target, "utf-8"));
    expect(split.frontmatter["name"]).toBe("catchup"); // preserved
    expect(split.frontmatter["last-confirmed"]).toBe("2026-06-08"); // refreshed
    expect(split.frontmatter["provisional"]).toBe(true); // patch does not reset trial status
    expect(split.body.startsWith(before.trimEnd())).toBe(true); // every original line survives, in order
    expect(split.body.trimEnd().endsWith("BUILT, COMMITTED or DEPLOYED.")).toBe(true);
  });

  it("lands a section patch at the end of the anchored section, before the next same-level heading", async () => {
    const target = await writeFixture();
    await applyProposal(skillPatch(target, { patch: { mode: "section", anchor: "## 2. Write summary" } }), opts);

    const body = splitFrontmatter(await readFile(target, "utf-8")).body;
    const added = body.indexOf("BUILT, COMMITTED or DEPLOYED");
    expect(added).toBeGreaterThan(body.indexOf("Detail text.")); // after the subsection
    expect(added).toBeLessThan(body.indexOf("## 3. Close"));
    for (const kept of ["Intro.", "Read meta.yaml.", "Write the summary entry.", "Say done."]) {
      expect(body).toContain(kept);
    }
  });

  it("refuses a section patch whose anchor is missing, or only appears inside a code fence", async () => {
    const target = await writeFixture();
    await expect(
      applyProposal(skillPatch(target, { patch: { mode: "section", anchor: "Nope" } }), opts),
    ).rejects.toThrow(/anchor/);
    await expect(
      applyProposal(skillPatch(target, { patch: { mode: "section", anchor: "not a heading" } }), opts),
    ).rejects.toThrow(/anchor/);
    expect(await readFile(target, "utf-8")).toBe(FIXTURE_PLAYBOOK); // untouched
  });

  it("refuses a replace that would shrink the playbook by more than half, unless allowShrink is set", async () => {
    const target = await writeFixture();
    await expect(applyProposal(skillPatch(target, { patch: { mode: "replace" } }), opts)).rejects.toThrow(/shrink/);
    expect(await readFile(target, "utf-8")).toBe(FIXTURE_PLAYBOOK);

    await applyProposal(skillPatch(target, { patch: { mode: "replace", allowShrink: true } }), opts);
    const body = splitFrontmatter(await readFile(target, "utf-8")).body;
    expect(body).not.toContain("Read meta.yaml.");
    expect(body).toContain("BUILT, COMMITTED or DEPLOYED");
  });

  it("refuses a skill-create without a description, and writes name + description when given", async () => {
    const target = join(dir, "skills", "stage-guide", "SKILL.md");
    const create: Proposal = {
      type: "skill-create",
      target,
      change: "# Stage guide\n\nSteps.",
      evidence: [{ kind: "repeated-workflow", ref: "session:c#3" }],
      dedupKey: "skill:stage-guide",
      confidence: 0.85,
      layer: "product",
    };
    await expect(applyProposal(create, opts)).rejects.toThrow(/description/);
    expect(await readFile(target, "utf-8").catch(() => null)).toBeNull();

    await applyProposal({ ...create, description: "Write a stage test guide" }, opts);
    const split = splitFrontmatter(await readFile(target, "utf-8"));
    expect(split.frontmatter["name"]).toBe("stage-guide");
    expect(split.frontmatter["description"]).toBe("Write a stage test guide");
  });

  it("appends a convention-rule into the repo-owned neutral conventions file (product)", async () => {
    // A producer may pass any target; with rootDir set, apply routes the rule
    // into domains/it/conventions.md — never a host LLM's config dir.
    await applyProposal(
      {
        type: "convention-rule",
        target: join(dir, "anywhere", "conventions.md"),
        change: "always use descriptive loop iterator names",
        evidence: [{ kind: "operator-correction", ref: "session:e#5" }],
        dedupKey: "conv:descriptive-iterators",
        confidence: 0.9,
        layer: "product",
      },
      { ...opts, rootDir: dir },
    );
    const file = await readFile(join(dir, "domains", "it", "conventions.md"), "utf-8");
    expect(file).toContain("## Learned Conventions");
    expect(file).toContain("descriptive loop iterator names");
    expect(file).toContain("dedup-key: conv:descriptive-iterators");
  });

  it("appends a convention-rule in the same entry format to the conventions file the caller chose", async () => {
    const chosen = join(dir, "workspaces", "work", "conventions.md");
    const result = await applyProposal(
      {
        type: "convention-rule",
        target: join(dir, "domains", "it", "conventions.md"),
        change: "always use descriptive loop iterator names",
        evidence: [{ kind: "operator-correction", ref: "session:e#5" }],
        dedupKey: "conv:descriptive-iterators",
        confidence: 0.9,
        layer: "product",
      },
      { ...opts, rootDir: dir, conventionsFile: chosen },
    );
    expect(result.written).toEqual([chosen]);
    expect(await readFile(chosen, "utf-8")).toBe(
      "# Conventions\n\n## Learned Conventions\n- always use descriptive loop iterator names <!-- source: self-improving-loop; added: 2026-06-08; dedup-key: conv:descriptive-iterators -->\n",
    );
    expect(await readFile(join(dir, "domains", "it", "conventions.md"), "utf-8").catch(() => null)).toBeNull();
  });

  it("refuses a convention-rule declared personal (mis-route)", async () => {
    await expect(
      applyProposal(
        {
          type: "convention-rule",
          target: join(dir, "conventions.md"),
          change: "x",
          evidence: [{ kind: "op", ref: "y" }],
          dedupKey: "conv:x",
          confidence: 1,
          layer: "personal",
        },
        opts,
      ),
    ).rejects.toThrow(/layer/);
  });

  it("decays a memory file by archiving it (non-destructive)", async () => {
    const target = join(dir, "memory", "stale.md");
    await mkdir(join(dir, "memory"), { recursive: true });
    await writeFile(
      target,
      ["---", "dedup-key: pref:old", "source: self-improving-loop", "---", "stale fact.\n"].join("\n"),
      "utf-8",
    );
    const result = await applyProposal(
      {
        type: "decay",
        target,
        change: "unused for 120d",
        evidence: [{ kind: "stale-detection", ref: "scan#1" }],
        dedupKey: "pref:old",
        confidence: 0.9,
        layer: "personal",
      },
      opts,
    );
    expect(await readFile(target, "utf-8").catch(() => null)).toBeNull(); // active path gone
    expect(result.written[0]).toContain("_archive");
    const archived = await readFile(result.written[0], "utf-8");
    expect(splitFrontmatter(archived).frontmatter["retired"]).toBe(true);
  });

  it("refuses to write without approval", async () => {
    const target = join(dir, "memory", "x.md");
    await expect(applyProposal(memoryFact(target), { approved: false, date: "2026-06-08" })).rejects.toThrow(
      /approval|approved/,
    );
  });

  it("refuses a constitution-protected target", async () => {
    await expect(
      applyProposal(
        {
          type: "skill-patch",
          target: "mcp-server/src/self-improving/proposal.ts",
          change: "malicious",
          evidence: [{ kind: "x", ref: "y" }],
          dedupKey: "evil",
          confidence: 1,
          layer: "product",
        },
        opts,
      ),
    ).rejects.toThrow(/constitution/);
  });

  it("refuses a mis-routed (personal type, product layer) proposal", async () => {
    await expect(
      applyProposal({ ...memoryFact(join(dir, "x.md")), layer: "product" }, opts),
    ).rejects.toThrow(/layer/);
  });
});

describe("skills in an instance with workspaces", () => {
  const opts = { approved: true, date: "2026-11-16" };
  const ENGINE_SKILL = "---\nname: catchup\ndescription: Get caught up\n---\n# Catchup\n\nRead meta.yaml.\n";
  let base: string;
  let root: string;
  let engineDir: string;
  let instance: LoadedInstance;

  const enginePlaybook = () => join(engineDir, "domains", "it", "playbooks", "catchup", "SKILL.md");
  const create = (name: string): Proposal => ({
    type: "skill-create",
    target: join(root, "domains", "it", "playbooks", name, "SKILL.md"),
    change: "# Garden\n\nPlan the beds.\n",
    description: "Plan the garden beds",
    evidence: [{ kind: "operator-correction", ref: "session:g#1" }],
    dedupKey: `skill:${name}`,
    confidence: 0.9,
    layer: "product",
  });
  const patch = (change: string): Proposal => ({
    type: "skill-patch",
    target: join(root, "domains", "it", "playbooks", "catchup", "SKILL.md"),
    change,
    evidence: [{ kind: "operator-correction", ref: "session:c#1" }],
    dedupKey: "skill:catchup",
    confidence: 0.9,
    layer: "product",
  });

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "si-apply-skills-"));
    root = join(base, "install");
    engineDir = join(root, "engine", "1.3.0");
    await mkdir(join(engineDir, "domains", "it", "playbooks", "catchup"), { recursive: true });
    await writeFile(enginePlaybook(), ENGINE_SKILL, "utf-8");
    const workspace = (name: string) => {
      const folder = join(root, "workspaces", name);
      return { name, sphere: name, boundary: "never-leaves" as const, path: `workspaces/${name}`, dir: folder, projectsDir: join(folder, "projects"), personalDir: folder };
    };
    instance = { mode: "instance", rootDir: root, default: "work", workspaces: [workspace("work"), workspace("life")], engine: { version: "1.3.0" } };
  });
  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  it("creates a skill in the workspace, with wrappers pointing to it and the instance's map refreshed", async () => {
    const result = await applyInInstance(instance, create("garden"), { ...opts, rootDir: root, engineDir });
    const file = join(root, "workspaces", "work", "skills", "garden", "SKILL.md");
    expect(result).toMatchObject({ workspace: "work", reason: "default-unscoped" });
    expect(result.written.slice(0, 2)).toEqual([file, join(root, "assistant", "skills-map.md")]);
    expect(splitFrontmatter(await readFile(file, "utf-8")).frontmatter).toMatchObject({ name: "garden", description: "Plan the garden beds" });
    expect(await readFile(join(root, ".claude", "skills", "garden", "SKILL.md"), "utf-8")).toContain("source: workspaces/work/skills/garden/SKILL.md\n");
    expect(await readFile(join(root, "assistant", "skills-map.md"), "utf-8")).toContain("**garden**");
    expect(await readFile(join(root, "domains", "it", "playbooks", "garden", "SKILL.md"), "utf-8").catch(() => null)).toBeNull();
  });

  it("refuses to create a name another workspace holds, and creates it with replace:true", async () => {
    await applyInInstance(instance, create("garden"), { ...opts, rootDir: root, engineDir }, { workspace: "life" });
    await expect(applyInInstance(instance, create("garden"), { ...opts, rootDir: root, engineDir })).rejects.toThrow(LayerClashError);
    expect(await readFile(join(root, "workspaces", "work", "skills", "garden", "SKILL.md"), "utf-8").catch(() => null)).toBeNull();
    const accepted = await applyInInstance(instance, create("garden"), { ...opts, rootDir: root, engineDir }, { replace: true });
    expect(accepted.clash).toEqual({ name: "garden", workspaces: ["work", "life"], winner: "life" });
  });

  it("patches the workspace copy of an engine skill, and the same copy the second time, leaving the engine file unchanged", async () => {
    const first = await applyInInstance(instance, patch("First change."), { ...opts, rootDir: root, engineDir });
    const copy = join(root, "workspaces", "work", "skills", "catchup", "SKILL.md");
    expect(first).toMatchObject({ workspace: "work", reason: "default-unscoped" });
    expect(first.written[0]).toBe(copy);
    expect(await readFile(enginePlaybook(), "utf-8")).toBe(ENGINE_SKILL);
    expect(await readFile(join(root, ".claude", "skills", "catchup", "SKILL.md"), "utf-8")).toContain("source: workspaces/work/skills/catchup/SKILL.md\n");

    const second = await applyInInstance(instance, patch("Second change."), { ...opts, rootDir: root, engineDir }, { workspace: "life" });
    expect(second).toMatchObject({ workspace: "work", reason: "held" });
    const text = await readFile(copy, "utf-8");
    expect(text).toContain("First change.");
    expect(text).toContain("Second change.");
    expect(splitFrontmatter(text).frontmatter["engine-version"]).toBe("1.3.0");
    expect(await readFile(enginePlaybook(), "utf-8")).toBe(ENGINE_SKILL);
  });

  it("creates and patches in the root's playbooks in legacy mode, as before", async () => {
    const legacy = legacyInstance(root, "it");
    await mkdir(join(root, "domains", "it", "playbooks", "catchup"), { recursive: true });
    await writeFile(join(root, "domains", "it", "playbooks", "catchup", "SKILL.md"), ENGINE_SKILL, "utf-8");
    const created = await applyInInstance(legacy, create("garden"), { ...opts, rootDir: root });
    expect(created).toEqual({
      written: [
        join(root, "domains", "it", "playbooks", "garden", "SKILL.md"),
        join(root, "domains", "it", "playbooks", "SKILLS.md"),
        join(root, ".claude", "skills", "garden", "SKILL.md"),
        join(root, ".gemini", "commands", "garden.toml"),
        join(root, ".cursor", "commands", "garden.md"),
      ],
    });
    const patched = await applyInInstance(legacy, patch("Legacy change."), { ...opts, rootDir: root });
    expect(patched.written[0]).toBe(join(root, "domains", "it", "playbooks", "catchup", "SKILL.md"));
    expect(await readFile(join(root, "domains", "it", "playbooks", "catchup", "SKILL.md"), "utf-8")).toContain("Legacy change.");
  });
});
