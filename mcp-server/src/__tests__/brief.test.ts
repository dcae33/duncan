// brief -> get-next-tasks -> config (import.meta); mocked so the suite loads.
jest.mock("../config.js", () => ({ config: {} }));

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { BRIEF_LIMIT, CLAIM_LIMIT } from "../brief/brief";
import { makeInstallFixture, type InstallFixture } from "./helpers/install-fixture";

/** What a subagent is handed for two tasks of an invented bakery, and what a claim gives the agent that does the task itself. */

let install: InstallFixture;
const HOME = "workspaces/work/projects/bakery-shop";

const FILES: Record<string, string> = {
  [`${HOME}/project.md`]: "# bakery-shop\n\n## Vision\n\nBread before eight.\n",
  [`${HOME}/decisions/2026-03-04-shop.md`]: "# The shop\n\n**Date**: 2026-03-04\n\n1. **Vouchers are printed on yellow paper** (owner, 2026-03-04). A voucher that is printed on white paper is not taken.\n2. **The brochure on harvest bread is short** (owner, 2026-03-05). It names the baker and no price.\n",
  [`${HOME}/specs/vouchers.md`]: "# vouchers\n\n## Functional Requirements\n\n### FR-001: Vouchers printed at the till\nThe till prints a voucher when a customer asks for one.\n\n### FR-002: A brochure on harvest bread\nThe brochure tells what harvest bread is.\n\n### FR-003: Warm lamps\nThe lamps are warm.\n",
  [`${HOME}/plans/20260601-vouchers.md`]: [
    "# vouchers", "", "## Spec", "specs/vouchers.md", "", "## Phase 1: One", "",
    "- task: P1.1\n  name: Vouchers printed on paper\n  files: [codebases/bakery-shop/src/till.ts]\n  owner: backend\n  parallel: false\n  blockedBy: []\n  implements: [FR-001]\n  action: Let the till print a voucher.\n  verify: npm run check-vouchers\n  done: A voucher comes out of the till.\n",
    "- task: P1.2\n  name: The brochure on harvest bread\n  files: [docs/brochure.md]\n  owner: backend\n  textWork: text\n  parallel: false\n  blockedBy: []\n  implements: [FR-002]\n  action: Write the brochure on harvest bread.\n  verify: npm run check-brochure\n  done: The brochure lies on the counter.\n",
    "- task: P1.3\n  name: Warm lamps\n  files: [codebases/bakery-shop/src/lamps.ts]\n  owner: backend\n  parallel: false\n  blockedBy: []\n  implements: [FR-003]\n  action: Make them warm.\n  verify: npm run check-lamps\n  done: They are warm.\n",
  ].join("\n"),
  "workspaces/work/skills/voucher-check/SKILL.md": "---\nname: voucher-check\ndescription: Use to check vouchers printed on paper at the till\n---\n\n# Check\n\nHold it to the light.\n",
  "workspaces/work/skills/brochure-harvest/SKILL.md": "---\nname: brochure-harvest\ndescription: Use for a brochure on harvest bread\n---\n\n# Brochure\n\nOne page.\n",
  "workspaces/work/conventions.md": "## Learned Conventions\n\n- Test names are sentences.\n",
  "workspaces/home/memory/lamps.md": "---\nname: lamps\n---\n\n# Vouchers printed on paper\n\nThe vouchers printed on paper at home are blue.\n",
};

const put = (path: string, text: string): void => {
  mkdirSync(dirname(join(install.root, path)), { recursive: true });
  writeFileSync(join(install.root, path), text, "utf-8");
};
const brief = (input: Record<string, unknown>): string => {
  const { status, stdout, stderr } = install.runBuiltRaw(install.engineDir, "brief", input);
  expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
  return stdout.trimEnd();
};
const refusal = (input: Record<string, unknown>): string => install.runBuiltRaw(install.engineDir, "brief", input).stderr;
const ofPlan = (taskId: string, more: Record<string, unknown> = {}): string => brief({ project: "Bakery Shop", plan: "vouchers", taskId, ...more });
const claim = (taskId: string) => JSON.parse(install.runBuiltRaw(install.engineDir, "claim-task", { project: "bakery-shop", milestone: "vouchers", taskId }).stdout) as Record<string, any>;

beforeAll(async () => {
  install = await makeInstallFixture("brief-", [{ name: "work" }, { name: "home", boundary: "may-sync" }]);
  await install.addBuiltCommand();
  for (const [path, text] of Object.entries(FILES)) put(path, text);
});
afterAll(() => install.cleanup());

describe("the text for a subagent", () => {
  it("hands a task of code its role, its facts and skills, the conventions, the proof and the limits", () => {
    const text = ofPlan("P1.1");
    for (const held of ["## Your role: implementer", "Let the till print a voucher.", "codebases/bakery-shop/src/till.ts", "FR-001: Vouchers printed at the till", "Vouchers are printed on yellow paper", "voucher-check (workspaces/work/skills/voucher-check/SKILL.md)", "domains/it/conventions.md`", "workspaces/work/conventions.md`", "npm run check-vouchers", "A voucher comes out of the till.", "Start no agents.", ".ai/rules.md", `${HOME}/specs/vouchers.md`]) expect(text).toContain(held);
    for (const other of ["harvest", "writing.md", "are blue"]) expect(text).not.toContain(other);
    expect(text.length).toBeLessThanOrEqual(BRIEF_LIMIT);
  });

  it("hands a task that writes a text the writer's role, the guide on writing, and other facts and skills", () => {
    const text = ofPlan("P1.2");
    for (const held of ["## Your role: doc-assistant", "domains/it/writing.md`", "The brochure on harvest bread is short", "brochure-harvest (", "npm run check-brochure"]) expect(text).toContain(held);
    for (const other of ["yellow", "voucher-check (", "implementer"]) expect(text).not.toContain(other);
  });

  it("says nothing of facts or skills when none bears on the task", () => {
    const text = ofPlan("P1.3");
    expect(text).not.toContain("## What is known");
    expect(text).not.toContain("## Skills that fit");
  });

  it("takes a task in words, with its role and its kind read from them", () => {
    expect(brief({ task: "Print the vouchers on paper at the till", project: "bakery-shop" })).toContain("Vouchers are printed on yellow paper");
    expect(brief({ task: "Write a page about harvest bread", project: "bakery-shop" })).toContain("## Your role: doc-assistant");
    expect(brief({ task: "Print the vouchers on paper at the till", role: "qa-tester" })).toContain("## Your role: qa-tester");
  });

  it("gives a workspace's own role before the shipped one", () => {
    put("workspaces/work/personas/implementer.md", "# Implementer\n\n**Role**: The one who knows this bakery's till.\n");
    expect(ofPlan("P1.1")).toContain("The one who knows this bakery's till.");
    expect(ofPlan("P1.1")).not.toContain("Senior developer");
  });

  it("holds its limit with a long task and a long role, and says where the rest is", () => {
    put("workspaces/work/personas/talker.md", `# Talker\n\n${"Speaks of vouchers printed on paper at length. ".repeat(200)}\n`);
    const text = brief({ task: `Print the vouchers on paper. ${"Mind the till and the yellow paper. ".repeat(300)}`, role: "talker", project: "bakery-shop" });
    expect(text.length).toBeLessThanOrEqual(BRIEF_LIMIT);
    expect(text).toContain("(the rest: workspaces/work/personas/talker.md)");
    expect(text).toContain("Start no agents.");
  });

  it("refuses what is not there, naming what is", () => {
    expect(refusal({ project: "bakery-shop", plan: "vouchers", taskId: "P9.9" })).toContain("P1.1, P1.2, P1.3");
    expect(refusal({ project: "bakery-shop", plan: "none", taskId: "P1.1" })).toContain('No plan \\"none\\"');
    expect(refusal({ task: "x", role: "clown" })).toContain("implementer");
    expect(refusal({})).toContain("Missing required: task, or project, plan and taskId");
  });
});

describe("the claim of a task", () => {
  it("gives the same facts and skills to the agent that does it itself, within its room", () => {
    const { bearsOn } = claim("P1.1");
    expect(bearsOn.facts).toEqual([expect.stringContaining("Vouchers are printed on yellow paper")]);
    expect(bearsOn.skills).toEqual([expect.stringContaining("voucher-check (workspaces/work/skills/voucher-check/SKILL.md)")]);
    expect(JSON.stringify({ bearsOn }, null, 2).length).toBeLessThanOrEqual(CLAIM_LIMIT);
  });

  it("stays as it was when nothing bears on the task", () => {
    expect(claim("P1.3")).not.toHaveProperty("bearsOn");
  });
});
