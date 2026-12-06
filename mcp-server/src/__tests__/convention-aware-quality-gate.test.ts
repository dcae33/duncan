// metrics -> usage -> metadata -> utils/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { parseLearnedConventions } from "../validation/stack-rules";
import { scanConventions } from "../validation/quality-gate";
import { openTelemetryDb, queryEvents } from "../self-improving/telemetry";
import {
  recordViolation,
  VIOLATION_EVENT,
  CONVENTION_VIOLATION_EVENT,
} from "../self-improving/metrics";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { collectSources } from "../graph/refresh";
import { applyInInstance, staleScanConventions, staleScanSkills } from "../self-improving/workspace-apply";
import { detectStaleLines, parseLineItems } from "../self-improving/line-items";
import { initWorkspace } from "../workspaces/init";
import { loadInstance, type LoadedInstance } from "../workspaces/instance";
import { layersOf, readEntryLayers } from "../workspaces/layers";
import { workspaceContext } from "../workspaces/commands";

// A conventions.md with the merged human IT-standards above the learned section,
// mirroring the real v0.8.0 file: a token-bearing bullet, a prose-only bullet,
// inline provenance comments, and content the gate must never read.
const CONVENTIONS_MD = `# Conventions

## Standards
- Human IT standard mentioning a forbidden \`secret_key\` that must NEVER be scanned.

## Learned Conventions

Accreted by the self-improving loop (operator-approved).

- Do not bake a version into a field name (e.g. \`v2_onboarding\`); name the dimension instead. <!-- source: self-improving-loop; added: 2026-06-15; dedup-key: convention:name-the-axis-not-the-value -->
- Comments should explain the non-obvious why to an outside reader, not narrate self-evident code. <!-- source: self-improving-loop; added: 2026-06-15; dedup-key: convention:shared-code-comments -->
`;

describe("parseLearnedConventions (FR-001)", () => {
  test("one provenance-stripped entry per bullet, classified token-bearing vs prose-only", () => {
    const conventions = parseLearnedConventions(CONVENTIONS_MD);
    expect(conventions).toHaveLength(2);

    const tokenBearing = conventions[0];
    expect(tokenBearing.tokenBearing).toBe(true);
    expect(tokenBearing.tokens).toContain("v2_onboarding");
    expect(tokenBearing.description).not.toMatch(/<!--/); // provenance stripped
    expect(tokenBearing.description).not.toMatch(/dedup-key/);

    const proseOnly = conventions[1];
    expect(proseOnly.tokenBearing).toBe(false);
    expect(proseOnly.tokens).toEqual([]);
  });

  test("content outside the Learned Conventions section is never read", () => {
    const conventions = parseLearnedConventions(CONVENTIONS_MD);
    // The Standards section's `secret_key` token must not leak into any entry.
    expect(conventions.flatMap((convention) => convention.tokens)).not.toContain("secret_key");
    expect(conventions.some((convention) => /Human IT standard/.test(convention.description))).toBe(false);
  });

  test("a missing file or missing section yields zero entries and no error", () => {
    expect(parseLearnedConventions("")).toEqual([]);
    expect(parseLearnedConventions("# Conventions\n\n## Standards\n- only standards here\n")).toEqual([]);
  });
});

describe("scanConventions (FR-002, FR-003)", () => {
  const conventions = parseLearnedConventions(CONVENTIONS_MD);

  test("FR-002: a token-bearing convention produces a file:line finding carrying its description", () => {
    const { findings } = scanConventions(
      [{ path: "src/a.ts", content: "const x = 1;\nconst v2_onboarding = true;\n" }],
      conventions,
    );
    const hit = findings.find((finding) => finding.token === "v2_onboarding");
    expect(hit).toBeDefined();
    expect(hit?.file).toBe("src/a.ts");
    expect(hit?.line).toBe(2);
    expect(hit?.description).toContain("name the dimension");
  });

  test("FR-002: a prose-only convention produces no scan finding", () => {
    const { findings } = scanConventions(
      [{ path: "src/clean.ts", content: "export const why = 1; // explains the non-obvious why\n" }],
      conventions,
    );
    // The prose-only convention names no token; the only possible finding would be
    // from the token-bearing one, which does not appear in this content.
    expect(findings).toEqual([]);
  });

  test("FR-003: every convention is surfaced as a review-reminder, provenance-stripped, no file:line", () => {
    const { reviewReminders } = scanConventions([], conventions);
    expect(reviewReminders).toHaveLength(2); // both prose-only and token-bearing
    expect(reviewReminders.every((reminder) => !/<!--/.test(reminder))).toBe(true);
    expect(reviewReminders.some((reminder) => /name the dimension/.test(reminder))).toBe(true);
    expect(reviewReminders.some((reminder) => /non-obvious why/.test(reminder))).toBe(true);
  });

  test("FR-003: an absent section yields an empty reminders list and no findings", () => {
    const result = scanConventions([{ path: "a.ts", content: "v2_onboarding\n" }], []);
    expect(result.reviewReminders).toEqual([]);
    expect(result.findings).toEqual([]);
  });
});

describe("source-tagged violation telemetry (FR-004)", () => {
  test("convention findings record under a distinct event kind; project findings keep the default", () => {
    const db = openTelemetryDb(":memory:");
    recordViolation(db, { rule: "any", target: "a.ts", timestamp: "2026-06-29T00:00:00Z", source: "project" });
    recordViolation(db, { rule: "v2_onboarding", target: "b.ts", timestamp: "2026-06-29T00:01:00Z", source: "convention" });

    expect(queryEvents(db, { event: VIOLATION_EVENT })).toHaveLength(1);
    expect(queryEvents(db, { event: CONVENTION_VIOLATION_EVENT })).toHaveLength(1);
    db.close();
  });

  test("source defaults to a project anti-pattern when omitted (backward compatible)", () => {
    const db = openTelemetryDb(":memory:");
    recordViolation(db, { rule: "any", target: "a.ts", timestamp: "2026-06-29T00:00:00Z" });
    expect(queryEvents(db, { event: VIOLATION_EVENT })).toHaveLength(1);
    expect(queryEvents(db, { event: CONVENTION_VIOLATION_EVENT })).toHaveLength(0);
    db.close();
  });
});

describe("learned conventions read across layers", () => {
  let base: string;
  let root: string;
  let engineDir: string;
  let instance: LoadedInstance;

  const learned = (line: string) => `# Conventions\n\n## Learned Conventions\n- ${line} <!-- source: self-improving-loop; added: 2026-01-10; dedup-key: ${line.slice(0, 12).replace(/\W/g, "-")} -->\n`;

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "conventions-layers-"));
    root = join(base, "install");
    engineDir = join(root, "engine", "1.0.0");
    await mkdir(join(engineDir, "domains", "it"), { recursive: true });
    await writeFile(join(engineDir, "domains", "it", "conventions.md"), learned("Never call `legacy_fetch` directly."), "utf-8");
    await initWorkspace(root, { name: "work", sphere: "work", boundary: "never-leaves" });
    await initWorkspace(root, { name: "life", sphere: "life", boundary: "may-sync" });
    await writeFile(join(root, "workspaces", "life", "conventions.md"), learned("Do not name a flag `v2_onboarding`."), "utf-8");
    instance = loadInstance(root, "it");
  });
  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  test("the gate applies a convention only a workspace holds and one only the base holds", () => {
    const conventions = readEntryLayers(instance, engineDir, "conventions").flatMap((layer) => parseLearnedConventions(layer.text));
    const { findings } = scanConventions(
      [{ path: "src/a.ts", content: "legacy_fetch();\nconst v2_onboarding = 1;\n" }],
      conventions,
    );
    expect(findings.map((finding) => finding.token).sort()).toEqual(["legacy_fetch", "v2_onboarding"]);
  });

  test("the stale scan lists a workspace's stale line with a target the decay step accepts, and skips an engine folder of its own", async () => {
    const files = staleScanConventions(instance, engineDir);
    expect(files).toEqual(["workspaces/work/conventions.md", "workspaces/life/conventions.md"]);
    const lines = [];
    for (const file of files) {
      const text = await readFile(join(root, file), "utf-8").catch(() => "");
      lines.push(...parseLineItems(text, file, "Learned Conventions"));
    }
    const [candidate] = detectStaleLines(lines, { now: "2026-11-02" });
    expect(candidate.path).toMatch(/^workspaces\/life\/conventions\.md#/);

    await applyInInstance(
      instance,
      {
        type: "decay",
        target: join(root, candidate.path),
        change: "no longer used",
        evidence: [{ kind: "scan-stale", ref: candidate.path }],
        dedupKey: "decay:v2",
        confidence: 0.8,
        layer: "product",
      },
      { approved: true, date: "2026-11-02", rootDir: root },
    );
    expect(await readFile(join(root, "workspaces", "life", "conventions.md"), "utf-8")).not.toContain("v2_onboarding");
    expect(await readFile(join(root, "workspaces", "life", "_archive", "conventions-lines.md"), "utf-8")).toContain("v2_onboarding");
  });

  test("the stale scan reads the base where the engine is the root, as in today's layout", () => {
    expect(staleScanConventions(instance, root)).toEqual(["domains/it/conventions.md", "workspaces/work/conventions.md", "workspaces/life/conventions.md"]);
  });

  test("the graph reads each layer's file as a conventions source, a workspace's carrying its name", async () => {
    const sources = (await collectSources(root, "it", workspaceContext(instance).workspaces, layersOf(instance, engineDir, "conventions"))).filter(
      (source) => source.kind === "conventions",
    );
    expect(sources.map((source) => [source.path, source.workspace])).toEqual([
      ["engine/1.0.0/domains/it/conventions.md", undefined],
      ["workspaces/life/conventions.md", "life"],
    ]);
  });
});

describe("the stale scan reads the instance's skills", () => {
  let base: string;
  let root: string;
  let engineDir: string;
  let instance: LoadedInstance;

  const skill = (lifecycle: string) => `---\nname: x\ndescription: A skill\n${lifecycle}---\n\n# Body\n`;
  const STALE = "added: 2026-01-01\nlast-used: 2026-01-02\nuse-count: 1\n";

  async function write(file: string, text: string): Promise<void> {
    await mkdir(join(file, ".."), { recursive: true });
    await writeFile(file, text, "utf-8");
  }

  function scan(extra: Record<string, unknown> = {}): { candidates: { path: string }[] } {
    const mcpRoot = join(__dirname, "..", "..");
    const result = spawnSync(
      "node",
      ["--import", pathToFileURL(join(mcpRoot, "node_modules", "tsx", "dist", "loader.mjs")).href, join(mcpRoot, "src", "cli.ts"), "scan-stale", JSON.stringify({ date: "2026-11-16", ...extra })],
      { cwd: base, encoding: "utf-8", env: { ...process.env, DUNCAN_ROOT: root, NODE_OPTIONS: "" }, timeout: 90_000 },
    );
    expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: "" });
    return JSON.parse(result.stdout);
  }

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "stale-skills-"));
    root = join(base, "install");
    engineDir = join(root, "engine", "1.0.0");
    await write(join(engineDir, "domains", "it", "playbooks", "digest", "SKILL.md"), skill(STALE));
    await write(join(engineDir, "domains", "it", "playbooks", "fresh", "SKILL.md"), skill(""));
    await initWorkspace(root, { name: "work", sphere: "work", boundary: "never-leaves" });
    await write(join(root, "workspaces", "work", "skills", "garden", "SKILL.md"), skill(STALE));
    await write(join(root, "workspaces", "work", "skills", "shed", "SKILL.md"), skill("added: 2026-11-10\nuse-count: 0\n"));
    await write(join(root, ".claude", "skills", "wrapped", "SKILL.md"), skill(STALE));
    await writeFile(join(root, "instance.yaml"), `${await readFile(join(root, "instance.yaml"), "utf-8")}engine:\n  version: 1.0.0\n`, "utf-8");
    instance = loadInstance(root, "it");
  });
  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  test("lists the file that wins for each skill, a workspace's and the engine's alike", () => {
    expect(staleScanSkills(instance, engineDir)).toEqual([
      join(engineDir, "domains", "it", "playbooks", "digest", "SKILL.md"),
      join(engineDir, "domains", "it", "playbooks", "fresh", "SKILL.md"),
      join(root, "workspaces", "work", "skills", "garden", "SKILL.md"),
      join(root, "workspaces", "work", "skills", "shed", "SKILL.md"),
    ]);
  });

  test("makes a workspace skill and an engine playbook with stale fields candidates, and a skill without them not", () => {
    const paths = scan().candidates.map((candidate) => candidate.path).sort();
    expect(paths).toEqual([join(engineDir, "domains", "it", "playbooks", "digest", "SKILL.md"), join(root, "workspaces", "work", "skills", "garden", "SKILL.md")]);
  });

  test("reads an explicit skills folder as before, and not the instance's skills", () => {
    expect(scan({ skillsDir: ".claude/skills" }).candidates.map((candidate) => candidate.path)).toEqual([join(root, ".claude", "skills", "wrapped", "SKILL.md")]);
  });

  test("gives a candidate the decay step accepts, retiring an engine skill by marker", async () => {
    const [candidate] = scan().candidates.filter((entry) => entry.path.includes("playbooks"));
    await applyInInstance(
      instance,
      { type: "decay", target: candidate.path, change: "unused", evidence: [{ kind: "scan-stale", ref: candidate.path }], dedupKey: "decay:digest", confidence: 0.8, layer: "product" },
      { approved: true, date: "2026-11-16", rootDir: root, engineDir },
    );
    expect(await readFile(join(root, "workspaces", "work", "skills", "digest", "RETIRED.yaml"), "utf-8")).toContain("retired-on");
    expect(await readFile(join(engineDir, "domains", "it", "playbooks", "digest", "SKILL.md"), "utf-8")).toContain("use-count: 1");
  }, 120_000);
});
