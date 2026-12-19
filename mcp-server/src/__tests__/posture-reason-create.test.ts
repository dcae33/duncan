import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeInstallFixture, type InstallFixture } from "./helpers/install-fixture";

/** create-plan passes the reason for the posture on to the plan, and says what its author left out. */

const task = {
  task: "P1.1",
  name: "Take a delivery in",
  files: ["src/deliveries/take.ts"],
  owner: "backend",
  implements: ["FR-001"],
  action: "Take a delivery in.",
  verify: "npm test",
  done: "A delivery is taken in.",
};

const REASON = "Standard: the work adds one function to the count of deliveries and touches no shape, no contract and no boundary.";

describe("create-plan with the reason for the posture", () => {
  let install: InstallFixture;
  const project = (): string => join(install.root, "workspaces", "main", "projects", "deliveries");
  const input = (name: string, fields: Record<string, unknown> = {}) => ({
    project: "deliveries",
    name,
    specRef: "deliveries",
    overview: "Take each delivery in.",
    doneWhen: [{ outcome: "A delivery taken in is counted", command: "npm test" }],
    phases: [{ name: "Build", tasks: [task] }],
    ...fields,
  });
  const plansWritten = (): string[] => (existsSync(join(project(), "plans")) ? readdirSync(join(project(), "plans")) : []);

  beforeAll(async () => {
    install = await makeInstallFixture("posture-reason-create-");
    for (const folder of ["specs", "state/milestones"]) mkdirSync(join(project(), folder), { recursive: true });
    writeFileSync(join(project(), "project.md"), "# deliveries\n");
    writeFileSync(join(project(), "state", "meta.yaml"), "version: 1\n");
    writeFileSync(join(project(), "specs", "deliveries.md"), "# deliveries\n\n### FR-001: Taken in\nEach delivery is signed for.\n");
  });
  afterAll(async () => {
    await install.cleanup();
  });

  it("writes the reason on the line under the Posture line", () => {
    const { path } = install.run("create-plan", input("with-reason", { posture: "standard", postureReason: REASON })) as { path: string };
    expect(readFileSync(path, "utf-8").split("\n").slice(0, 5)).toEqual(["# with-reason", "", "**Status**: planned", "**Posture**: standard", `**Posture reason**: ${REASON}`]);
  });

  it("writes a plan with no posture, and asks for the posture with its reason", () => {
    const answer = install.run("create-plan", input("no-posture")) as Record<string, unknown>;
    expect(existsSync(answer.path as string)).toBe(true);
    expect(answer.postureAsk).toEqual(expect.stringMatching(/^No posture is given: /));
    expect(answer.postureAsk).toContain("postureReason");
    expect(answer.postureAsk).toContain("domains/it/control-posture.md");
    expect(answer.postureAsk).toContain("docs/guides/standard-vs-driver.md");
  });

  it("writes a plan with a posture and no reason, and asks for the reason", () => {
    const answer = install.run("create-plan", input("no-reason", { posture: "review" })) as Record<string, unknown>;
    expect(existsSync(answer.path as string)).toBe(true);
    expect(answer.postureAsk).toEqual(expect.stringMatching(/^The posture review is given with no reason: /));
    expect(answer.postureAsk).toContain("postureReason");
    expect(answer.postureAsk).toContain("domains/it/control-posture.md");
  });

  it("answers as before when both are given", () => {
    const answer = install.run("create-plan", input("both", { posture: "driver", postureReason: REASON })) as Record<string, unknown>;
    expect(Object.keys(answer).sort()).toEqual(["path", "phases", "totalTasks"]);
  });

  it.each([
    ["of two lines", { posture: "standard", postureReason: "The first line.\nThe second line." }],
    ["of blanks", { posture: "standard", postureReason: "    " }],
    ["of 601 characters", { posture: "standard", postureReason: "x".repeat(601) }],
    ["with no posture", { postureReason: REASON }],
  ])("refuses a reason %s, naming the field, and writes no plan", (_case, fields) => {
    const before = plansWritten();
    const result = install.runRaw("create-plan", input("refused", fields));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("postureReason");
    expect(plansWritten()).toEqual(before);
    expect(before.some((file) => file.endsWith("-refused.md"))).toBe(false);
  });
});
