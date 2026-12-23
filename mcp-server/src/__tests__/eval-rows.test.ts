import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MAX_ASSERTION_LENGTH,
  ROWS_HOME,
  checkProperty,
  checkRow,
  loadLayeredRows,
  loadRows,
  parseRow,
  propertyId,
  rowsForSkill,
  rowsHome,
  validateRow,
  type EvalRow,
} from "../evals/rows";
import { EVALS_HOME } from "../workspaces/evals-dirs";
import { legacyInstance, type LoadedInstance } from "../workspaces/instance";

/**
 * The config mock eval-cli-surface.test.ts explains: a projects-reading core's module graph reaches
 * `config.ts`, which uses `import.meta` and cannot load under the test transform. Unlike that file's
 * /nonexistent mock, this one carries the REAL repo values — the shipped corpus runs against the
 * live repo, and every core still reads only the context it is handed.
 */
jest.mock("../config.js", () => {
  const { join: joinPath } = require("node:path") as typeof import("node:path");
  const root = joinPath(__dirname, "..", "..", "..");
  return {
    config: {
      rootDir: root,
      domain: "it",
      projectsDir: joinPath(root, "domains", "it", "projects"),
      codebasesDir: joinPath(root, "codebases"),
    },
  };
});

import { CLI_COMMAND_SURFACE, defaultSurfaces, runEvals } from "../evals/run";

/** The repo root, three levels up from src/__tests__ — where the corpus home lives. */
const REPO_ROOT = join(__dirname, "..", "..", "..");

/**
 * The context production hands the surfaces: cli.ts passes the projects directory alongside the
 * root, and a projects-reading core (milestones, validate) demands it rather than defaulting to
 * ambient config. A test context without it measures a context production never runs.
 */
const SURFACE_OPTIONS = { rootDir: REPO_ROOT, projectsDir: join(REPO_ROOT, "domains", "it", "projects") };

/**
 * A row exactly as an author would write it: the surface, the question, and three properties. Used
 * verbatim as the hand-authored row and as the base every violation test mutates.
 */
const HAND_AUTHORED = `
id: query-graph-implements
surface: query-graph
description: >-
  P1.1's implements edge must reach the FR its spec declares, and the FR must be ranked above the
  plan it came from.
input:
  question: what does P1.1 implement?
  hops: 2
properties:
  - kind: contains
    text: FR-001
  - kind: order
    first: FR-001
    then: plans/p.md
`;

function row(overrides: Partial<EvalRow> = {}): EvalRow {
  return {
    id: "demo-row",
    surface: "query-graph",
    description: "A row.",
    input: { question: "what does P1.1 implement?" },
    properties: [{ kind: "contains", text: "FR-001" }],
    ...overrides,
  } as EvalRow;
}

describe("the row schema", () => {
  it("validates a hand-authored row from one file", () => {
    const parsed = parseRow(HAND_AUTHORED, "query-graph-implements.yaml");
    expect(parsed.errors).toEqual([]);
    expect(parsed.valid).toBe(true);
    expect(parsed.row?.surface).toBe("query-graph");
    expect(parsed.row?.properties).toHaveLength(2);
  });

  it("names the missing field when a required one is absent", () => {
    const { valid, errors } = validateRow({ id: "x", description: "d", input: {}, properties: [] });
    expect(valid).toBe(false);
    expect(errors.some((error) => error.startsWith("surface:"))).toBe(true);
  });

  it("refuses a row that asserts nothing", () => {
    const { errors } = validateRow(row({ properties: [] }));
    expect(errors.join(" ")).toContain("a row with no properties asserts nothing");
  });

  it("refuses a duplicated property, which would key twice in every delta", () => {
    const { valid, errors } = validateRow(
      row({ properties: [{ kind: "contains", text: "FR-001" }, { kind: "contains", text: "FR-001" }] }),
    );
    expect(valid).toBe(false);
    expect(errors.join(" ")).toContain('duplicate property "contains:FR-001"');
  });

  it("gives a property a readable, stable id", () => {
    expect(propertyId({ kind: "contains", text: "974 tests" })).toBe("contains:974 tests");
    expect(propertyId({ kind: "order", first: "a", then: "b" })).toBe("order:a > b");
    expect(propertyId({ kind: "refusal", signal: "No facts matched" })).toBe("refusal:No facts matched");
  });
});

describe("the transcript ban", () => {
  it("refuses an unknown field by name, so `expected:` cannot be smuggled in", () => {
    const { valid, errors } = validateRow({ ...row(), expected: "the whole answer" });
    expect(valid).toBe(false);
    expect(errors.join(" ")).toContain("expected");
  });

  it("refuses a multi-line assertion — a transcript needs newlines and the schema has none to give", () => {
    const { valid, errors } = validateRow(
      row({ properties: [{ kind: "contains", text: "FR-001\nplans/p.md\nspecs/s.md" }] }),
    );
    expect(valid).toBe(false);
    expect(errors.join(" ")).toContain("single line");
  });

  it("refuses an assertion longer than one fact", () => {
    const { valid, errors } = validateRow(
      row({ properties: [{ kind: "contains", text: "x".repeat(MAX_ASSERTION_LENGTH + 1) }] }),
    );
    expect(valid).toBe(false);
    expect(errors.join(" ")).toContain(`at most ${MAX_ASSERTION_LENGTH} characters`);
  });

  it("refuses a multi-line description and a multi-line input, so no string field takes a paste", () => {
    expect(validateRow(row({ description: "line one\nline two" })).valid).toBe(false);
    expect(validateRow(row({ input: { question: "line one\nline two" } })).valid).toBe(false);
  });

  it("accepts a folded YAML description, because folding produces one line", () => {
    const parsed = parseRow(HAND_AUTHORED, "f.yaml");
    expect(parsed.row?.description).not.toContain("\n");
    expect(parsed.row?.description).toContain("ranked above the plan");
  });
});

describe("property checking", () => {
  const ANSWER = [
    "Facts (3):",
    "  P1.1 implements FR-001 (plans/p.md)",
    "  P1.1 implements FR-002 (plans/p.md)",
    "  plan p contains P1.1 (plans/p.md)",
  ].join("\n");

  it("passes a fact that is present and fails one that is not, naming it", () => {
    expect(checkProperty({ kind: "contains", text: "FR-001" }, ANSWER).passed).toBe(true);
    const missing = checkProperty({ kind: "contains", text: "FR-009" }, ANSWER);
    expect(missing.passed).toBe(false);
    expect(missing.detail).toContain('missing "FR-009"');
  });

  it("detects a deliberately violated property: the ordering the answer inverts", () => {
    const inverted = "plans/p.md is the source; FR-001 is what it implements";
    const verdict = checkProperty({ kind: "order", first: "FR-001", then: "plans/p.md" }, inverted);
    expect(verdict.passed).toBe(false);
    expect(verdict.detail).toContain('"plans/p.md" precedes "FR-001"');
  });

  it("does not detect a pure rewording that keeps every property", () => {
    const reworded = [
      "3 facts found.",
      "",
      "| P1.1 | implements | FR-001 | plans/p.md |",
      "| P1.1 | implements | FR-002 | plans/p.md |",
      "| p    | contains   | P1.1   | plans/p.md |",
    ].join("\n");
    const properties: EvalRow["properties"] = [
      { kind: "contains", text: "FR-001" },
      { kind: "contains", text: "FR-002" },
      { kind: "order", first: "FR-001", then: "FR-002" },
    ];
    expect(checkRow(row({ properties }), ANSWER).every((verdict) => verdict.passed)).toBe(true);
    expect(checkRow(row({ properties }), reworded).every((verdict) => verdict.passed)).toBe(true);
  });

  it("ignores line wrapping and case, which are wording rather than fact", () => {
    const wrapped = "P1.1\n   IMPLEMENTS   fr-001\n(plans/p.md)";
    expect(checkProperty({ kind: "contains", text: "implements FR-001" }, wrapped).passed).toBe(true);
  });

  it("does not fold punctuation or word order, which carry meaning", () => {
    expect(checkProperty({ kind: "contains", text: "FR-001 implements P1.1" }, ANSWER).passed).toBe(false);
  });

  it("fails an ordering whose second fact is absent rather than calling it ordered", () => {
    const verdict = checkProperty({ kind: "order", first: "FR-001", then: "FR-404" }, ANSWER);
    expect(verdict.passed).toBe(false);
    expect(verdict.detail).toContain('"FR-404" is absent');
  });

  it("passes a refusal that fires and fails one that answers anyway", () => {
    const refused = "No facts matched. Try refresh-graph if the index is stale.";
    const answered = "No facts matched. But FR-001 is probably what you meant.";
    const property = { kind: "refusal" as const, signal: "No facts matched", absent: ["FR-001"] };
    expect(checkProperty(property, refused).passed).toBe(true);
    const fabricated = checkProperty(property, answered);
    expect(fabricated.passed).toBe(false);
    expect(fabricated.detail).toContain("refused and then answered anyway");
  });

  it("fails a refusal that never fired", () => {
    const verdict = checkProperty({ kind: "refusal", signal: "No facts matched" }, ANSWER);
    expect(verdict.passed).toBe(false);
    expect(verdict.detail).toContain("no refusal");
  });

  it("shows a bounded region rather than the whole answer", () => {
    const long = `${"filler ".repeat(400)}FR-002 then FR-001`;
    const verdict = checkProperty({ kind: "order", first: "FR-001", then: "FR-002" }, long);
    expect(verdict.passed).toBe(false);
    expect(verdict.detail!.length).toBeLessThan(300);
    expect(verdict.detail).toContain("…");
  });
});

describe("the corpus", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "eval-rows-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("loads rows in filename order and reports refusals file-qualified", async () => {
    await writeFile(join(dir, "b-row.yaml"), HAND_AUTHORED.replace("query-graph-implements", "b-row"));
    await writeFile(join(dir, "a-row.yaml"), HAND_AUTHORED.replace("query-graph-implements", "a-row"));
    await writeFile(join(dir, "broken.yaml"), "id: broken\nsurface: query-graph\n");

    const { rows, errors } = await loadRows(dir);
    expect(rows.map((loaded) => loaded.id)).toEqual(["a-row", "b-row"]);
    expect(errors.some((error) => error.startsWith("broken.yaml:"))).toBe(true);
  });

  it("refuses a second row claiming an id another file already uses", async () => {
    await writeFile(join(dir, "one.yaml"), HAND_AUTHORED);
    await writeFile(join(dir, "two.yaml"), HAND_AUTHORED);

    const { rows, errors } = await loadRows(dir);
    expect(rows).toHaveLength(1);
    expect(errors.join(" ")).toContain("already used by one.yaml");
  });

  it("treats an absent corpus as empty rather than an error — a fresh clone ships no rows", async () => {
    expect(await loadRows(join(dir, "nothing-here"))).toEqual({ rows: [], errors: [] });
  });

  describe("through the layers", () => {
    const engineDir = () => join(dir, "engine");
    const workspace = (name: string) => {
      const wsDir = join(dir, "workspaces", name);
      return { name, sphere: name, boundary: "never-leaves" as const, path: `workspaces/${name}`, dir: wsDir, projectsDir: join(wsDir, "projects"), personalDir: wsDir };
    };
    const install = (): LoadedInstance => ({ mode: "instance", rootDir: dir, default: "main", workspaces: [workspace("main"), workspace("second")] });
    const put = async (folder: string, name: string, id: string) => {
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, name), HAND_AUTHORED.replace("query-graph-implements", id));
    };

    it("loads the engine's rows and each workspace's in reading order, remembering the layer", async () => {
      await put(join(engineDir(), ROWS_HOME), "b.yaml", "engine-row");
      await put(join(dir, "workspaces", "second", "evals", "rows"), "a.yaml", "second-row");
      await put(join(dir, "workspaces", "main", "evals", "rows"), "a.yaml", "main-row");
      const loaded = await loadLayeredRows(install(), engineDir());
      expect(loaded.rows.map((loadedRow) => loadedRow.id)).toEqual(["engine-row", "main-row", "second-row"]);
      expect(loaded.origins.get("main-row")).toEqual({ layer: "main", workspace: "main", evalsDir: join(dir, "workspaces", "main", "evals") });
      expect(loaded.origins.get("engine-row")).toEqual({ layer: "engine", evalsDir: join(engineDir(), EVALS_HOME) });
      expect(loaded.searched).toEqual([join(engineDir(), ROWS_HOME), join(dir, "workspaces", "main", "evals", "rows"), join(dir, "workspaces", "second", "evals", "rows")]);
    });

    it("reads a row kept as .yml beside the .yaml ones, as a single folder does", async () => {
      await put(join(engineDir(), ROWS_HOME), "b.yaml", "engine-row");
      await put(join(dir, "workspaces", "main", "evals", "rows"), "a.yml", "short-extension-row");
      const loaded = await loadLayeredRows(install(), engineDir());
      expect(loaded.rows.map((loadedRow) => loadedRow.id)).toEqual(["engine-row", "short-extension-row"]);
    });

    it("refuses an id an earlier layer uses, names both files and keeps the earlier row", async () => {
      await put(join(engineDir(), ROWS_HOME), "shipped.yaml", "shared-id");
      await put(join(dir, "workspaces", "main", "evals", "rows"), "own.yaml", "shared-id");
      const loaded = await loadLayeredRows(install(), engineDir());
      expect(loaded.rows).toHaveLength(1);
      expect(loaded.origins.get("shared-id")?.layer).toBe("engine");
      expect(loaded.errors).toEqual(['main/own.yaml: row id "shared-id" is already used by engine/shipped.yaml']);
    });

    it("loads a single folder as loadRows does, with bare file names", async () => {
      await put(join(dir, ROWS_HOME), "one.yaml", "legacy-row");
      await put(join(dir, ROWS_HOME), "two.yaml", "legacy-row");
      const loaded = await loadLayeredRows(legacyInstance(dir, "it"), dir);
      expect(loaded.rows).toHaveLength(1);
      expect(loaded.errors).toEqual(['two.yaml: row id "legacy-row" is already used by one.yaml']);
      expect(loaded.rows).toEqual((await loadRows(join(dir, ROWS_HOME))).rows);
    });
  });

  it("has a home that exists and states its contract", () => {
    expect(ROWS_HOME).toBe(`${EVALS_HOME}/rows`);
    const readme = readFileSync(join(REPO_ROOT, EVALS_HOME, "README.md"), "utf-8");
    expect(readme).toContain("A row asserts properties. It never stores an answer.");
    expect(readme).toContain("A red row is a finding, not a bug.");
    expect(readme).toContain("Every property is checked deterministically.");
    expect(readme).toContain("rows/<id>.yaml");
  });
});

describe("tagging a row to a skill", () => {
  it("accepts a list of playbook-named skills", () => {
    const { valid, errors } = validateRow(row({ skills: ["catchup", "digest"] } as Partial<EvalRow>));
    expect(errors).toEqual([]);
    expect(valid).toBe(true);
  });

  it("refuses a skill that is not named as its playbook directory is", () => {
    const { errors } = validateRow(row({ skills: ["Catch Up"] } as Partial<EvalRow>));
    expect(errors.join(" ")).toContain("named as its playbook directory is");
  });

  it("refuses an empty list, which reads like a tag and is not one", () => {
    const { errors } = validateRow(row({ skills: [] } as Partial<EvalRow>));
    expect(errors.join(" ")).toContain("tags nothing");
  });

  it("is optional — a row about a surface rather than a reader carries no tag", () => {
    expect(validateRow(row()).valid).toBe(true);
    expect(row().skills).toBeUndefined();
  });

  it("finds a skill's rows including one tagged to several, so shared substrate counts for each", () => {
    const rows = [
      row({ id: "shared", skills: ["catchup", "digest", "standup"] } as Partial<EvalRow>),
      row({ id: "digest-only", skills: ["digest"] } as Partial<EvalRow>),
      row({ id: "untagged" }),
    ];
    expect(rowsForSkill(rows, "digest").map((tagged) => tagged.id)).toEqual(["shared", "digest-only"]);
    expect(rowsForSkill(rows, "standup").map((tagged) => tagged.id)).toEqual(["shared"]);
    expect(rowsForSkill(rows, "plan-review")).toEqual([]);
  });
});

/**
 * The corpus this repo actually ships, run against the surfaces it actually has.
 *
 * The floor the routing gate stands on: before a skill's tier may move, the rows tagged to it have to
 * be green over its real substrate. Only the `cli-command` rows are run here — the graph rows need a
 * derived index, which is personal and gitignored, and a test that goes green when someone forgot to
 * refresh their index measures nothing. The graph rows tagged to these skills are additional coverage,
 * not the floor.
 */
describe("the shipped corpus", () => {
  /** The skills this milestone routes first, and the substrates each reads. */
  const ROUTED = ["catchup", "digest", "standup"];
  const MINIMUM_GREEN = 3;

  let loaded: Awaited<ReturnType<typeof loadRows>>;

  beforeAll(async () => {
    loaded = await loadRows(rowsHome(REPO_ROOT));
  });

  it("loads with nothing refused", () => {
    expect(loaded.errors).toEqual([]);
    expect(loaded.rows.length).toBeGreaterThan(0);
  });

  it("names only registered surfaces, so no row is silently unmeasured", () => {
    const registered = [...defaultSurfaces(SURFACE_OPTIONS).keys()];
    for (const shipped of loaded.rows) {
      expect(registered).toContain(shipped.surface);
    }
  });

  for (const skill of ROUTED) {
    it(`gives ${skill} at least ${MINIMUM_GREEN} green rows over its real substrate`, async () => {
      const tagged = rowsForSkill(loaded.rows, skill).filter((row) => row.surface === CLI_COMMAND_SURFACE);
      expect(tagged.length).toBeGreaterThanOrEqual(MINIMUM_GREEN);

      const record = await runEvals(tagged, defaultSurfaces(SURFACE_OPTIONS), { date: "2026-08-18" });
      const red = record.rows.filter((result) => !result.passed);
      // Named rather than counted: a failure here has to say which fact stopped being true.
      expect(red.map((result) => `${result.rowId}: ${result.error ?? result.verdicts.filter((v) => !v.passed).map((v) => v.detail).join("; ")}`)).toEqual([]);
      expect(record.totals.errored).toBe(0);
    });
  }
});
