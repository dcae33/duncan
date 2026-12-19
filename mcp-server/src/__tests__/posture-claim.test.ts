import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let mockRoot = "/nonexistent";
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: mockRoot, engineDir: mockRoot, domain: "it", projectsDir: join(mockRoot, "domains", "it", "projects"), codebasesDir: join(mockRoot, "codebases") };
  },
}));

import { claimTaskCore } from "../commands/core";
import { renderPlan } from "../templates/plan";

/** The guide on posture comes with the claim of a task under autopilot, review or driver, and with no other. */

const POSTURE_GUIDE = "# Control posture\n\nSurface each decision before writing it.\n";
const WRITING_GUIDE = "# Writing for people\n\nWrite plainly.\n";

const task = (overrides: Record<string, unknown> = {}) => ({
  task: "P1.1",
  name: "The count of deliveries",
  files: ["src/count.ts"],
  owner: "backend",
  parallel: false,
  blockedBy: [],
  implements: ["FR-001"],
  action: "Count each delivery once.",
  verify: "npm test",
  done: "The count is right.",
  ...overrides,
});

interface Declared {
  onProject?: string;
  onPlan?: string;
  onTask?: string;
  textWork?: string;
}

/** The first task of a plan claimed in a project of its own, so each claim is a first one. */
async function claim(name: string, declared: Declared = {}): Promise<Record<string, unknown>> {
  const project = join(mockRoot, "domains", "it", "projects", name);
  for (const folder of ["plans", "state/milestones"]) mkdirSync(join(project, folder), { recursive: true });
  writeFileSync(join(project, "project.md"), `# ${name}\n\n${declared.onProject === undefined ? "" : `Posture: ${declared.onProject}\n`}`);
  const plan = renderPlan({
    name: "deliveries",
    overview: "How deliveries are counted.",
    specRef: "specs/deliveries.md",
    dependencies: [],
    posture: declared.onPlan,
    phases: [{ name: "Count", number: 1, tasks: [task({ posture: declared.onTask, textWork: declared.textWork })] }],
  } as never);
  writeFileSync(join(project, "plans", "20261218-deliveries.md"), plan);
  const { proof: _codebaseLine, ...answer } = (await claimTaskCore({ project: name, milestone: "deliveries", taskId: "P1.1", plan: "20261218-deliveries.md" })) as Record<string, unknown>;
  return answer;
}

describe("claiming a task under a posture", () => {
  beforeEach(() => {
    mockRoot = mkdtempSync(join(tmpdir(), "posture-claim-"));
    mkdirSync(join(mockRoot, "domains", "it"), { recursive: true });
    writeFileSync(join(mockRoot, "domains", "it", "control-posture.md"), POSTURE_GUIDE);
    writeFileSync(join(mockRoot, "domains", "it", "writing.md"), WRITING_GUIDE);
  });
  afterEach(() => rmSync(mockRoot, { recursive: true, force: true }));

  it("hands over the guide whole, with driver from the plan", async () => {
    expect((await claim("driven", { onPlan: "driver" })).postureGuide).toEqual({ level: "driver", from: "plan", path: "domains/it/control-posture.md", text: POSTURE_GUIDE });
  });

  it("hands it over with review from the task, under a plan that says nothing", async () => {
    expect((await claim("reviewed", { onTask: "review" })).postureGuide).toEqual({ level: "review", from: "task", path: "domains/it/control-posture.md", text: POSTURE_GUIDE });
  });

  it("hands over none to a task that says standard under a plan that says driver", async () => {
    const answer = await claim("standard-task", { onPlan: "driver", onTask: "standard" });
    expect(answer).not.toHaveProperty("postureGuide");
    expect(answer.status).toBe("in_progress");
  });

  it("hands it over with review from project.md, when the plan and the task say nothing", async () => {
    expect((await claim("project-wide", { onProject: "review" })).postureGuide).toEqual({ level: "review", from: "project", path: "domains/it/control-posture.md", text: POSTURE_GUIDE });
  });

  it("answers as today, key for key, where no posture is declared or project.md says a word that is no level", async () => {
    const today = { project: "bare", milestone: "deliveries", taskId: "P1.1", status: "in_progress" };
    const bare = await claim("bare");
    expect(Object.keys(bare)).toEqual(Object.keys(today));
    expect(bare).toEqual(today);
    expect(await claim("turbo", { onProject: "turbo" })).toEqual({ ...today, project: "turbo" });
    expect(await claim("autopilot", { onProject: "autopilot" })).toMatchObject({ postureGuide: { level: "autopilot", from: "project" } });
  });

  it("goes on when the guide cannot be read, says so, and leaves the task in progress", async () => {
    rmSync(join(mockRoot, "domains", "it", "control-posture.md"));
    const answer = await claim("missing", { onPlan: "driver" });
    expect(answer.status).toBe("in_progress");
    expect(answer.postureGuide).toEqual({
      level: "driver",
      from: "plan",
      path: "domains/it/control-posture.md",
      fault: expect.stringContaining("could not be read (ENOENT), so this task was claimed without it"),
    });
    expect(answer.postureGuide).not.toHaveProperty("text");
  });

  it("hands over both guides to a task that is text work under driver", async () => {
    const answer = await claim("both", { onPlan: "driver", textWork: "text" });
    expect(answer.postureGuide).toMatchObject({ level: "driver", from: "plan", text: POSTURE_GUIDE });
    expect(answer.writingGuide).toEqual({ path: "domains/it/writing.md", text: WRITING_GUIDE });
  });
});
