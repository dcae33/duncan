import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let mockRoot = "/nonexistent";
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: mockRoot, engineDir: mockRoot, domain: "it", projectsDir: join(mockRoot, "domains", "it", "projects"), codebasesDir: join(mockRoot, "codebases") };
  },
}));

import { claimTaskCore } from "../commands/core";
import { resolveTextWork } from "../tasks/plan-fields";
import { renderPlan } from "../templates/plan";
import { reviewPlanContent, textFilesForPeople } from "../validation/plan-review";
import { TEXT_WORK_LEVELS, validatePlan } from "../validation/schemas";
import { makeInstallFixture, treeRoot, type InstallFixture } from "./helpers/install-fixture";

/** A task that writes text for people: declared on the plan or the task, and remarked on when it is not. */

const task = (overrides: Record<string, unknown> = {}) => ({
  task: "P1.1",
  name: "The guide on deliveries",
  files: ["docs/guides/deliveries.md"],
  owner: "backend",
  parallel: false,
  blockedBy: [],
  implements: ["FR-001"],
  action: "Say how a delivery is signed for.",
  verify: "npm test",
  done: "The guide is there.",
  ...overrides,
});
const plan = (overrides: Record<string, unknown> = {}) => ({
  name: "deliveries",
  overview: "How deliveries are taken in.",
  specRef: "specs/deliveries.md",
  dependencies: [],
  phases: [{ name: "Words", tasks: [task(), task({ task: "P1.2", name: "The count", files: ["src/count.ts"] })] }],
  ...overrides,
});
const written = (overrides: Record<string, unknown> = {}): string => renderPlan(plan(overrides) as never);

describe("the declaration of text work", () => {
  it("is taken on the plan and on a task, and refused with a value that is none, naming the field and the levels", () => {
    for (const level of TEXT_WORK_LEVELS) {
      expect(validatePlan(plan({ textWork: level })).valid).toBe(true);
      expect(validatePlan(plan({ phases: [{ name: "Words", tasks: [task({ textWork: level })] }] })).valid).toBe(true);
    }
    for (const wrong of [plan({ textWork: "yes" }), plan({ phases: [{ name: "Words", tasks: [task({ textWork: "mixed" })] }] })]) {
      expect(validatePlan(wrong)).toMatchObject({ valid: false, errors: [expect.stringContaining("textWork must be one of: none, text")] });
    }
  });

  it("is read from the plan's file, a task's own before the plan's", () => {
    const own = (first: string | undefined, whole?: string): string => written({ textWork: whole, phases: [{ name: "Words", tasks: [task({ textWork: first }), task({ task: "P1.2", name: "The count" })] }] });
    expect(own("text")).toContain("  owner: backend\n  textWork: text\n");
    expect(resolveTextWork(own("text"), "P1.1")).toBe("text");
    expect(resolveTextWork(own("text"), "P1.2")).toBeNull();
    expect(own(undefined, "text")).toContain("**Status**: planned\n**Text work**: text\n");
    expect(resolveTextWork(own(undefined, "text"), "P1.2")).toBe("text");
    expect(resolveTextWork(own("none", "text"), "P1.1")).toBe("none");
    expect(resolveTextWork(own("text", "none"), "P1.1")).toBe("text");
    expect(resolveTextWork(own("text").replace("textWork: text", "textWork: perhaps"), "P1.1")).toBeNull();
  });

  it("leaves a plan without it as it was", () => {
    expect(validatePlan(plan()).valid).toBe(true);
    expect(written({ textWork: undefined })).toBe(written());
    expect(written()).not.toMatch(/text ?work/i);
    expect(resolveTextWork(written(), "P1.1")).toBeNull();
  });
});

describe("the remark on a plan that forgot it", () => {
  const remarks = (content: string) => reviewPlanContent("deliveries.md", content, null).advisories.filter(({ rule }) => rule === "text-work-undeclared");

  it("names each task that changes a text for people, and blocks nothing", () => {
    expect(remarks(written())).toEqual([
      {
        rule: "text-work-undeclared",
        message:
          "files of text for people are changed and no text work is declared, so whoever claims the task is not given the guide on writing: " +
          'P1.1 The guide on deliveries (docs/guides/deliveries.md). Add "textWork: text" to a task that writes such text, or "textWork: none" to one that does not.',
      },
    ]);
    expect(reviewPlanContent("deliveries.md", written(), null).ready).toBe(true);
    const two = written({ phases: [{ name: "Words", tasks: [task(), task({ task: "P1.2", name: "The front page", files: ["src/a.ts", "README.md"] })] }] });
    expect(remarks(two)[0].message).toContain("P1.1 The guide on deliveries (docs/guides/deliveries.md); P1.2 The front page (README.md)");
  });

  it("says nothing once the plan or the task declares, as text or as none", () => {
    for (const level of TEXT_WORK_LEVELS) {
      expect(remarks(written({ textWork: level }))).toEqual([]);
      expect(remarks(written({ phases: [{ name: "Words", tasks: [task({ textWork: level })] }] }))).toEqual([]);
    }
  });

  it("takes for text what people read, and not a plan, a note, a record, a reference, a changelog or what agents are told", () => {
    const people = ["README.md", "codebases/orders/README.md", "docs/getting-started.md", "site/about.html", "workspaces/home/reports/2026-12.md", "UPGRADE.md", "emails/welcome.txt", "slides/kick-off.pptx"];
    const others = [
      "workspaces/home/projects/orders/plans/20261217-orders.md",
      "workspaces/home/projects/orders/state/notes/orders.md",
      "docs/adr/0001-store.md",
      "docs/decisions/store.md",
      "workspaces/home/memory/rules/short.md",
      "mcp-server/TOOLS.md",
      "CHANGELOG.md",
      "domains/it/agent-rules.md",
      "domains/it/playbooks/wrap-up/SKILL.md",
      "domains/it/personas/security-reviewer.md",
      ".claude/skills/wrap-up/README.md",
      "src/orders/README.md",
      "src/pages/about.html",
      "docs/example.ts",
    ];
    expect(textFilesForPeople([...others, ...people])).toEqual(people);
  });
});

describe("the command that creates a plan", () => {
  let install: InstallFixture;
  const project = (): string => join(install.root, "workspaces", "main", "projects", "deliveries");

  beforeAll(async () => {
    install = await makeInstallFixture("text-work-");
    for (const folder of ["specs", "state/milestones"]) mkdirSync(join(project(), folder), { recursive: true });
    writeFileSync(join(project(), "project.md"), "# deliveries\n");
    writeFileSync(join(project(), "state", "meta.yaml"), "version: 1\n");
    writeFileSync(join(project(), "specs", "deliveries.md"), "# deliveries\n\n### FR-001: Taken in\nEach delivery is signed for.\n");
  });
  afterAll(() => install.cleanup());

  it("takes the field and writes it into the file, on the plan and on the task, and refuses a value that is none", () => {
    const input = { project: "deliveries", ...plan({ specRef: "deliveries", textWork: "none", doneWhen: [{ outcome: "`npm test` passes", command: "npm test" }] }) };
    input.phases = [{ name: "Words", tasks: [task({ textWork: "text" })] }];
    expect(install.runRaw("create-plan", { ...input, textWork: "perhaps" })).toMatchObject({ status: 1, stderr: expect.stringContaining("textWork must be one of: none, text") });
    const { path } = install.run("create-plan", input) as { path: string };
    const content = readFileSync(path, "utf-8");
    expect(content).toContain("\n**Text work**: none\n");
    expect(content).toContain("\n  textWork: text\n");
    expect(resolveTextWork(content, "P1.1")).toBe("text");
  });
});

describe("claiming a task", () => {
  const GUIDE = "# Writing for people\n\nWrite plainly.\n";
  beforeEach(() => {
    mockRoot = mkdtempSync(join(tmpdir(), "text-work-claim-"));
    mkdirSync(join(mockRoot, "domains", "it"), { recursive: true });
    writeFileSync(join(mockRoot, "domains", "it", "writing.md"), GUIDE);
  });
  afterEach(() => rmSync(mockRoot, { recursive: true, force: true }));

  /** The first task of a plan claimed in a project of its own, so each claim is a first one. */
  async function claim(name: string, onPlan?: string, onTask?: string): Promise<Record<string, unknown>> {
    const project = join(mockRoot, "domains", "it", "projects", name);
    for (const folder of ["plans", "state/milestones"]) mkdirSync(join(project, folder), { recursive: true });
    writeFileSync(join(project, "project.md"), `# ${name}\n`);
    writeFileSync(join(project, "plans", "20261217-deliveries.md"), written({ textWork: onPlan, phases: [{ name: "Words", tasks: [task({ textWork: onTask })] }] }));
    return (await claimTaskCore({ project: name, milestone: "deliveries", taskId: "P1.1", plan: "20261217-deliveries.md" })) as Record<string, unknown>;
  }

  it("that declares text work, by itself or by its plan, hands over the guide whole", async () => {
    for (const [name, onPlan, onTask] of [["own", undefined, "text"], ["plans", "text", undefined], ["before-the-plans", "none", "text"]] as const) {
      expect((await claim(name, onPlan, onTask)).writingGuide).toEqual({ path: "domains/it/writing.md", text: GUIDE });
    }
  });

  it("that declares none, or nothing, answers as before without a line of it", async () => {
    const answer = async (...given: Parameters<typeof claim>) => {
      const { proof: _codebaseLine, ...rest } = await claim(...given);
      return rest;
    };
    const bare = await answer("bare");
    expect(bare).toEqual({ project: "bare", milestone: "deliveries", taskId: "P1.1", status: "in_progress" });
    expect(await answer("none", "none")).toEqual({ ...bare, project: "none" });
    expect(await answer("opts-out", "text", "none")).toEqual({ ...bare, project: "opts-out" });
  });

  it("goes on when the guide cannot be read, and says so", async () => {
    rmSync(join(mockRoot, "domains", "it", "writing.md"));
    expect(await claim("missing", undefined, "text")).toMatchObject({ status: "in_progress", writingGuide: { path: "domains/it/writing.md", fault: expect.stringContaining("could not be read (ENOENT), so this task was claimed without it") } });
  });
});

describe("the guide on writing that the product ships", () => {
  it("is short, and the agents' rules name it and give no line of it", () => {
    const guide = readFileSync(join(treeRoot, "domains", "it", "writing.md"), "utf-8");
    const rules = readFileSync(join(treeRoot, "domains", "it", "agent-rules.md"), "utf-8");
    expect(guide.length).toBeLessThan(6_000);
    expect(rules).toContain("`domains/it/writing.md`");
    for (const line of guide.split("\n").filter((each) => each.startsWith("- "))) expect(rules).not.toContain(line.slice(2));
  });
});
