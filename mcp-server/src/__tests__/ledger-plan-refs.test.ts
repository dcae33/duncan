import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Mock config BEFORE importing modules that depend on it (mirrors validate-engine.test.ts).
let TEST_ROOT: string;
jest.mock("../config.js", () => ({
  get config() {
    return {
      rootDir: TEST_ROOT,
      domain: "it",
      projectsDir: join(TEST_ROOT, "domains", "it", "projects"),
      codebasesDir: join(TEST_ROOT, "codebases"),
    };
  },
}));

import { loadProjectModel } from "../validation/invariants";

const PROJECT = "ledger-fixture";

function projectDir(): string {
  return join(TEST_ROOT, "domains", "it", "projects", PROJECT);
}

/**
 * Ledger fixture covering the three eras this model has to read: entries with an
 * explicit plan pointer, the "plans/"-prefixed variant, and legacy entries that
 * predate the field entirely. Plus a non-done entry, which is present in the
 * ledger yet is not closure.
 */
const HISTORY = `project: ${PROJECT}
milestones:
  - name: bare-plan-ref
    started: 2026-01-01
    completed: 2026-01-02
    status: done
    plan: 20260101-bare.md
    tasks:
      P1.1:
        status: done
        name: A task
  - name: prefixed-plan-ref
    started: 2026-01-03
    completed: 2026-01-04
    status: done
    plan: plans/20260103-prefixed.md
    tasks:
      P1.1:
        status: done
        name: A task
  - name: legacy-no-plan-field
    started: 2026-01-05
    completed: 2026-01-06
    status: done
    tasks:
      P1.1:
        status: done
        name: A task
  - name: never-started
    started: 2026-01-07
    status: incomplete
    plan: 20260107-never-started.md
    tasks:
      P1.1:
        status: pending
        name: A task
`;

async function writeFixture(): Promise<void> {
  await mkdir(join(projectDir(), "state"), { recursive: true });
  await mkdir(join(projectDir(), "specs"), { recursive: true });
  await mkdir(join(projectDir(), "plans"), { recursive: true });
  await writeFile(join(projectDir(), "project.md"), `# ${PROJECT}\n`, "utf8");
  await writeFile(
    join(projectDir(), "state", "meta.yaml"),
    "version: 2\nactiveSpecs: []\nactiveMilestones: []\n",
    "utf8",
  );
  await writeFile(join(projectDir(), "state", "history.yaml"), HISTORY, "utf8");
}

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "ledger-plan-refs-"));
  await writeFixture();
});

afterEach(async () => {
  await rm(TEST_ROOT, { recursive: true, force: true });
});

describe("project model carries ledger status and plan refs", () => {
  test("every ledger entry is represented, whatever its era", async () => {
    const model = await loadProjectModel(PROJECT);
    expect(model.ledgerEntries.map((entry) => entry.name).sort()).toEqual([
      "bare-plan-ref",
      "legacy-no-plan-field",
      "never-started",
      "prefixed-plan-ref",
    ]);
  });

  test("a bare plan reference is kept as written", async () => {
    const model = await loadProjectModel(PROJECT);
    const entry = model.ledgerEntries.find((candidate) => candidate.name === "bare-plan-ref");
    expect(entry?.plan).toBe("20260101-bare.md");
  });

  test("a plans/-prefixed reference is normalised to the bare filename", async () => {
    const model = await loadProjectModel(PROJECT);
    const entry = model.ledgerEntries.find((candidate) => candidate.name === "prefixed-plan-ref");
    expect(entry?.plan).toBe("20260103-prefixed.md");
  });

  test("a legacy entry with no plan field yields null, not a guess", async () => {
    const model = await loadProjectModel(PROJECT);
    const entry = model.ledgerEntries.find((candidate) => candidate.name === "legacy-no-plan-field");
    expect(entry?.plan).toBeNull();
  });

  test("status is carried through verbatim, so non-done entries stay distinguishable", async () => {
    const model = await loadProjectModel(PROJECT);
    const statuses = Object.fromEntries(
      model.ledgerEntries.map((entry) => [entry.name, entry.status]),
    );
    expect(statuses).toEqual({
      "bare-plan-ref": "done",
      "prefixed-plan-ref": "done",
      "legacy-no-plan-field": "done",
      "never-started": "incomplete",
    });
  });

  test("the pre-existing ledgered-name set is unchanged", async () => {
    const model = await loadProjectModel(PROJECT);
    expect([...model.ledgeredMilestones].sort()).toEqual([
      "bare-plan-ref",
      "legacy-no-plan-field",
      "never-started",
      "prefixed-plan-ref",
    ]);
  });

  test("a project with no history.yaml loads with an empty ledger, not an error", async () => {
    await rm(join(projectDir(), "state", "history.yaml"), { force: true });
    const model = await loadProjectModel(PROJECT);
    expect(model.ledgerEntries).toEqual([]);
    expect(model.loadErrors).toEqual([]);
  });
});
