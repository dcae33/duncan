import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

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

import { runDetect, runInvariants } from "../validation/invariants";

const PROJECT = "criteria-fixture";
const RULE = "success-criterion-unmet";
const dir = (...parts: string[]) => join(TEST_ROOT, "domains", "it", "projects", PROJECT, ...parts);

const SPEC_WITH_CRITERIA = `# x

## Objective
Do the thing.

## Success Criteria
- **SC-001**: The report shows the figure
  Observed by: npm run report
- **SC-002**: The page renders the table
  Observed by: /reports

## Functional Requirements

### FR-001: A thing
It does the thing.
`;

const LEGACY_SPEC = "# x\n\n## Objective\nDo the thing.\n\n### FR-001: A thing\nIt does the thing.\n";

function plan(doneWhen: string[] | null): string {
  const section = doneWhen === null ? "" : `## Done When\n${doneWhen.map((line) => `- ${line}`).join("\n")}\n\n`;
  return `# m

## Overview
Do it.

${section}## Spec
specs/x.md

---

## Phase 1: Work

- task: P1.1
  name: A task
  files: [src/a.ts]
  owner: backend
  parallel: false
  blockedBy: []
  implements: [FR-001]
  action: Do the thing.
  verify: npm test
  done: It works.
`;
}

/** Each plan is ledgered done (closed) unless named in `live`, which makes its milestone active. */
async function writeFixture(spec: string, plans: Record<string, string>, live: string[] = []): Promise<void> {
  await mkdir(dir("state", "milestones"), { recursive: true });
  await mkdir(dir("plans"), { recursive: true });
  await mkdir(dir("specs"), { recursive: true });
  await writeFile(dir("project.md"), `# ${PROJECT}\n`, "utf8");
  await writeFile(dir("specs", "x.md"), spec, "utf8");
  const ledgered: string[] = [];
  for (const [name, content] of Object.entries(plans)) {
    const file = `20260101-${name}.md`;
    await writeFile(dir("plans", file), content, "utf8");
    if (live.includes(name)) {
      await writeFile(dir("state", "milestones", `${name}.yaml`), `milestone: ${name}\nplan: ${file}\ntasks:\n  P1.1:\n    status: in_progress\n`, "utf8");
      continue;
    }
    ledgered.push(
      `  - name: ${name}\n    started: 2026-01-01\n    completed: 2026-01-02\n    status: done\n    plan: ${file}\n    tasks:\n      P1.1:\n        status: done\n        name: A task\n`,
    );
  }
  await writeFile(
    dir("state", "meta.yaml"),
    `version: 2\nactiveMilestones: [${live.join(", ")}]\n`,
    "utf8",
  );
  await writeFile(dir("state", "history.yaml"), `project: ${PROJECT}\nmilestones:\n${ledgered.join("") || "  []\n"}`, "utf8");
}

const unmet = async () => (await runDetect(PROJECT)).violations.filter((violation) => violation.rule === RULE);

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "done-criteria-validate-"));
});
afterEach(async () => {
  await rm(TEST_ROOT, { recursive: true, force: true });
});

describe("success-criterion-unmet", () => {
  test("reports the criterion no closed plan meets, and not the one that is met", async () => {
    await writeFixture(SPEC_WITH_CRITERIA, { m1: plan(["`npm run report` prints the figure (meets: SC-001)"]) });
    const found = await unmet();
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ artifact: "specs/x.md", identifier: "SC-002" });
  });

  test("criteria met across several closed plans draw nothing", async () => {
    await writeFixture(SPEC_WITH_CRITERIA, {
      m1: plan(["`npm run report` prints the figure (meets: SC-001)"]),
      m2: plan(["/reports shows the table (meets: SC-002)"]),
    });
    expect(await unmet()).toEqual([]);
  });

  test("stays silent while any plan of the spec is still live", async () => {
    await writeFixture(
      SPEC_WITH_CRITERIA,
      { m1: plan(["`npm run report` prints the figure (meets: SC-001)"]), m2: plan(["/reports shows the table"]) },
      ["m2"],
    );
    expect(await unmet()).toEqual([]);
  });

  test("a spec with criteria but no plans yet draws nothing", async () => {
    await writeFixture(SPEC_WITH_CRITERIA, {});
    expect(await unmet()).toEqual([]);
  });

  test("a legacy spec without criteria imposes nothing", async () => {
    await writeFixture(LEGACY_SPEC, { m1: plan(null), m2: plan(["/reports shows the table"]) });
    const detect = await runDetect(PROJECT);
    expect([...detect.violations, ...detect.exempted].filter((violation) => violation.rule === RULE)).toEqual([]);
  });

  test("criteria added after every plan was archived without Done When are exempted, not dropped", async () => {
    await writeFixture(SPEC_WITH_CRITERIA, { m1: plan(null) });
    const detect = await runDetect(PROJECT);
    expect(detect.violations.filter((violation) => violation.rule === RULE)).toEqual([]);
    expect(detect.exempted.filter((violation) => violation.rule === RULE).map((violation) => violation.identifier)).toEqual([
      "SC-001",
      "SC-002",
    ]);
  });

  test("runInvariants carries the rule unpartitioned", async () => {
    await writeFixture(SPEC_WITH_CRITERIA, { m1: plan(null) });
    const all = await runInvariants(PROJECT);
    expect(all.filter((violation) => violation.rule === RULE)).toHaveLength(2);
  });
});
