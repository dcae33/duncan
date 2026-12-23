import { join } from "node:path";
import { mkdtempSync, mkdirSync, renameSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";

const ROOT = mkdtempSync(join(tmpdir(), "ui-claim-"));

let mockInstance: Record<string, unknown> = {};

jest.mock("../config.js", () => ({
  get config() {
    return {
      ...mockInstance,
      rootDir: ROOT,
      domain: "it",
      projectsDir: join(ROOT, "domains", "it", "projects"),
      codebasesDir: join(ROOT, "codebases"),
    };
  },
}));

import { existsSync, readFileSync } from "node:fs";
import { claimTaskCore } from "./helpers/handed-in";
import { makeInstallFixture } from "./helpers/install-fixture";
import { scanDeclaredDesignSystem } from "../design/scan";

const PROJECT = "demo";
const projectDir = join(ROOT, "domains", "it", "projects", PROJECT);
const systemDir = join(ROOT, "domains", "it", "design-systems", "acme");

function plan(uiWorkLine: string, taskUiWork = ""): string {
  return `# ui-demo

**Status**: planned
${uiWorkLine}

## Spec
specs/ui-demo.md

---

## Phase 1: Work

- task: P1.1
  name: Build the card
  files: [card.css]
  owner: frontend
${taskUiWork}  parallel: false
  blockedBy: []
  implements: [FR-001]
  action: Build it.
  verify: npm test
  done: Built.
`;
}

function writeProject(designSystemLine: string, planContent: string): void {
  mkdirSync(join(projectDir, "plans"), { recursive: true });
  mkdirSync(join(projectDir, "state", "milestones"), { recursive: true });
  writeFileSync(
    join(projectDir, "project.md"),
    `# ${PROJECT}\n\n${designSystemLine}\n`,
    "utf8",
  );
  writeFileSync(join(projectDir, "plans", "20260811-ui-demo.md"), planContent, "utf8");
}

function writeDesignSystem(): void {
  mkdirSync(systemDir, { recursive: true });
  writeFileSync(
    join(systemDir, "tokens.json"),
    JSON.stringify({
      source: { path: "x.css", hash: "aaaaaaaaaaaa", takenOn: "2026-08-11" },
      designSystem: { name: "acme", version: "0.1.0" },
      tokens: [
        { name: "--primary-50", raw: "#B8014C", resolved: "#B8014C", scope: "root" },
        { name: "--spacing-4", raw: "1rem", resolved: "1rem", scope: "root" },
        { name: "--primary-50", raw: "#900040", resolved: "#900040", scope: "light" },
      ],
    }),
    "utf8",
  );
  writeFileSync(join(systemDir, "rules.md"), "Never imply endorsement of a listed entity.\n", "utf8");
}

const claim = () =>
  claimTaskCore({ project: PROJECT, milestone: "ui-demo", taskId: "P1.1", plan: "20260811-ui-demo.md" });

afterEach(() => {
  mockInstance = {};
  rmSync(join(ROOT, "domains"), { recursive: true, force: true });
  rmSync(join(ROOT, "workspaces"), { recursive: true, force: true });
});
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

describe("claiming a UI task", () => {
  it("surfaces the design system when the plan declares UI work", async () => {
    writeDesignSystem();
    writeProject("Design system: acme@0.1.0", plan("**UI work**: ui"));
    const result = await claim();
    expect(result.designSystem?.name).toBe("acme");
    expect(result.designSystem?.version).toBe("0.1.0");
  });

  it("surfaces binding rules, which are what must not be violated", async () => {
    writeDesignSystem();
    writeProject("Design system: acme", plan("**UI work**: ui"));
    const result = await claim();
    expect(result.designSystem?.bindingRules).toContain("endorsement");
  });

  it("surfaces a token index rather than every token value", async () => {
    writeDesignSystem();
    writeProject("Design system: acme", plan("**UI work**: ui"));
    const result = await claim();
    expect(result.designSystem?.tokenIndex).toMatchObject({
      primary: ["--primary-50"],
      spacing: ["--spacing-4"],
    });
    expect(JSON.stringify(result.designSystem)).not.toContain("#B8014C");
  });

  it("indexes the default scope only, so light and dark do not both appear", async () => {
    writeDesignSystem();
    writeProject("Design system: acme", plan("**UI work**: ui"));
    const result = await claim();
    expect(result.designSystem?.tokenIndex.primary).toHaveLength(1);
  });

  it("reports the pin alongside, so drift is visible at claim", async () => {
    writeDesignSystem();
    writeProject("Design system: acme@0.1.0 (pin: deadbeefdead)", plan("**UI work**: ui"));
    const result = await claim();
    expect(result.designSystem?.pin.status).toBe("drifted");
  });

  it("surfaces it for a mixed plan too", async () => {
    writeDesignSystem();
    writeProject("Design system: acme", plan("**UI work**: mixed"));
    expect((await claim()).designSystem).toBeDefined();
  });

  it("lets a task override a plan that declares none", async () => {
    writeDesignSystem();
    writeProject("Design system: acme", plan("**UI work**: none", "  uiWork: ui\n"));
    expect((await claim()).designSystem).toBeDefined();
  });
});

describe("claiming a task that is not UI work", () => {
  it("returns today's payload unchanged when the plan declares none", async () => {
    writeDesignSystem();
    writeProject("Design system: acme", plan("**UI work**: none"));
    expect((await claim()).designSystem).toBeUndefined();
  });

  it("returns it unchanged when the plan declares nothing at all", async () => {
    writeDesignSystem();
    writeProject("Design system: acme", plan(""));
    expect((await claim()).designSystem).toBeUndefined();
  });

  it("lets a task opt out of a UI plan", async () => {
    writeDesignSystem();
    writeProject("Design system: acme", plan("**UI work**: ui", "  uiWork: none\n"));
    expect((await claim()).designSystem).toBeUndefined();
  });
});

describe("when the design system cannot be resolved", () => {
  it("stays quiet when the project declares none", async () => {
    writeDesignSystem();
    writeProject("", plan("**UI work**: ui"));
    const result = await claim();
    expect(result.designSystem).toBeUndefined();
    expect(result.status).toBe("in_progress");
  });

  it("stays quiet when the declared design system has no token snapshot", async () => {
    writeProject("Design system: acme", plan("**UI work**: ui"));
    const result = await claim();
    expect(result.designSystem).toBeUndefined();
    expect(result.status).toBe("in_progress");
  });
});

describe("the UI-work declaration governs the adherence scan, not only the claim payload", () => {
  const CARD = [{ path: "card.css", content: ".card { color: #B8014C; }" }];

  const scan = (context?: { milestone?: string; task?: string }) =>
    scanDeclaredDesignSystem(PROJECT, CARD, context);

  it("reports findings when no plan context is supplied, exactly as before", async () => {
    writeDesignSystem();
    writeProject("Design system: acme", plan("**UI work**: none"));
    const result = await scan();
    expect(result.findings).toHaveLength(1);
    expect(result.uiWork).toBeUndefined();
  });

  it("resolves the level through the shared function when given plan context", async () => {
    writeDesignSystem();
    writeProject("Design system: acme", plan("**UI work**: ui"));
    const result = await scan({ milestone: "ui-demo", task: "P1.1" });
    expect(result.uiWork).toBe("ui");
  });

  it("resolves a task-level declaration over the plan's", async () => {
    writeDesignSystem();
    writeProject("Design system: acme", plan("**UI work**: none", "  uiWork: ui\n"));
    const result = await scan({ milestone: "ui-demo", task: "P1.1" });
    expect(result.uiWork).toBe("ui");
  });

  it("stays quiet for a project that declares no design system", async () => {
    writeDesignSystem();
    writeProject("No design system here", plan("**UI work**: ui"));
    const result = await scan({ milestone: "ui-demo", task: "P1.1" });
    expect(result.findings).toEqual([]);
    expect(result.designSystem).toBeUndefined();
  });
});

describe("the four levels produce the findings the spec describes", () => {
  // Two literals: a brand colour (fundamental family) and a spacing step (not fundamental).
  const CARD = [{ path: "card.css", content: ".card { color: #B8014C; padding: 1rem; }" }];

  const withFundamentals = (families: string[] | null) => {
    writeDesignSystem();
    writeFileSync(
      join(systemDir, "design-system.yaml"),
      `name: acme\nversion: 0.1.0\n${families ? `fundamentals:\n${families.map((f) => `  - ${f}`).join("\n")}\n` : ""}`,
      "utf8",
    );
  };

  const scanAt = (level: string) => {
    writeProject("Design system: acme", plan(`**UI work**: ${level}`));
    return scanDeclaredDesignSystem(PROJECT, CARD, { milestone: "ui-demo", task: "P1.1" });
  };

  it("checks every family at ui", async () => {
    withFundamentals(["primary"]);
    const result = await scanAt("ui");
    expect(result.findings.map((f) => f.token).sort()).toEqual(["#B8014C", "1rem"]);
  });

  it("checks nothing at none", async () => {
    withFundamentals(["primary"]);
    const result = await scanAt("none");
    expect(result.findings).toEqual([]);
    expect(result.note).toContain("no UI work");
  });

  it("checks the fundamental families only at explore", async () => {
    withFundamentals(["primary"]);
    const result = await scanAt("explore");
    expect(result.findings.map((f) => f.token)).toEqual(["#B8014C"]);
    expect(result.note).toContain("primary");
  });

  it("treats mixed like ui, matching what claim-task surfaces", async () => {
    withFundamentals(["primary"]);
    const result = await scanAt("mixed");
    expect(result.findings).toHaveLength(2);
  });

  it("reports rather than silently passing when explore has no fundamentals to check", async () => {
    withFundamentals(null);
    const result = await scanAt("explore");
    expect(result.findings).toEqual([]);
    expect(result.note).toContain("declares no fundamentals");
  });

  it("names a declared family that matches no token instead of dropping it", async () => {
    withFundamentals(["primary", "invented"]);
    const result = await scanAt("explore");
    expect(result.note).toContain("invented");
    expect(result.findings.map((f) => f.token)).toEqual(["#B8014C"]);
  });

  it("is unchanged for a plan that declares nothing at all", async () => {
    withFundamentals(["primary"]);
    writeProject("Design system: acme", plan(""));
    const declared = await scanDeclaredDesignSystem(PROJECT, CARD, {
      milestone: "ui-demo",
      task: "P1.1",
    });
    expect(declared.findings).toHaveLength(2);
    expect(declared.uiWork).toBeUndefined();
    expect(declared.note).toBeUndefined();
  });
});

describe("naming a design system other than the project's", () => {
  const planWithOverride = (line: string, taskLines = "") =>
    plan("**UI work**: ui", taskLines).replace("**Status**: planned", `**Status**: planned\n${line}`);

  it("surfaces the named system at claim so the agent knows what it is working to", async () => {
    writeDesignSystem();
    writeProject("Design system: other", planWithOverride("**Design system override**: acme"));
    const result = await claim();
    expect(result.designSystem?.name).toBe("acme");
    expect(result.designSystem?.overridesProject).toBe("other");
  });

  it("lets a task override the plan's override", async () => {
    writeDesignSystem();
    writeProject(
      "Design system: other",
      planWithOverride("**Design system override**: nowhere", "  designSystem: acme\n"),
    );
    const result = await claim();
    expect(result.designSystem?.name).toBe("acme");
  });

  it("reports an unknown design system rather than silently ignoring it", async () => {
    writeDesignSystem();
    writeProject("Design system: acme", planWithOverride("**Design system override**: nonexistent"));
    const result = await claim();
    expect(result.designSystem?.status).toBe("unresolved");
    expect(result.designSystem?.message).toContain("nonexistent");
    expect(result.designSystem?.tokenIndex).toBeUndefined();
  });

  it("falls back to the project's design system when nothing is named", async () => {
    writeDesignSystem();
    writeProject("Design system: acme", plan("**UI work**: ui"));
    const result = await claim();
    expect(result.designSystem?.name).toBe("acme");
    expect(result.designSystem?.overridesProject).toBeUndefined();
    expect(result.designSystem?.pin).toBeDefined();
  });

  it("surfaces the design system at claim for exploratory work too", async () => {
    writeDesignSystem();
    writeProject("Design system: acme", plan("**UI work**: explore"));
    const result = await claim();
    expect(result.designSystem?.name).toBe("acme");
    expect(result.designSystem?.tokenIndex).toBeDefined();
  });

  it("withholds the design system for a task declaring no UI work", async () => {
    writeDesignSystem();
    writeProject("Design system: acme", plan("**UI work**: none"));
    const result = await claim();
    expect(result.designSystem).toBeUndefined();
  });

  it("checks against the named system rather than the project's", async () => {
    writeDesignSystem();
    writeProject("Design system: other", planWithOverride("**Design system override**: acme"));
    const result = await scanDeclaredDesignSystem(
      PROJECT,
      [{ path: "card.css", content: ".card { color: #B8014C; }" }],
      { milestone: "ui-demo", task: "P1.1" },
    );
    expect(result.designSystem).toBe("acme");
    expect(result.findings).toHaveLength(1);
  });

  it("reports rather than falling back when the scan's named system does not resolve", async () => {
    writeDesignSystem();
    writeProject("Design system: acme", planWithOverride("**Design system override**: nonexistent"));
    const result = await scanDeclaredDesignSystem(
      PROJECT,
      [{ path: "card.css", content: ".card { color: #B8014C; }" }],
      { milestone: "ui-demo", task: "P1.1" },
    );
    expect(result.findings).toEqual([]);
    expect(result.note).toContain("nonexistent");
  });
});

describe("a design system held by a workspace", () => {
  const workspaceDir = join(ROOT, "workspaces", "main");

  function useWorkspaceInstance(): void {
    mockInstance = {
      engineDir: join(ROOT, "engine"),
      instance: {
        mode: "instance",
        rootDir: ROOT,
        default: "main",
        workspaces: [{ name: "main", sphere: "main", boundary: "never-leaves", path: "workspaces/main", dir: workspaceDir, projectsDir: join(ROOT, "domains", "it", "projects"), personalDir: workspaceDir }],
      },
    };
    mkdirSync(join(workspaceDir, "design-systems"), { recursive: true });
    writeDesignSystem();
    renameSync(systemDir, join(workspaceDir, "design-systems", "acme"));
  }

  it("is surfaced at claim", async () => {
    useWorkspaceInstance();
    writeProject("Design system: acme", plan("**UI work**: ui"));
    expect((await claim()).designSystem?.name).toBe("acme");
  });

  it("gives the unresolved report naming the places searched when an override names no system", async () => {
    useWorkspaceInstance();
    writeProject("Design system: acme", plan("**UI work**: ui", "  designSystem: ghost\n"));
    const result = await claim();
    expect(result.designSystem?.status).toBe("unresolved");
    expect(result.designSystem?.message).toContain("domains/it/design-systems/, workspaces/main/design-systems/");
  });

  it("is refreshed in the folder it is found in", async () => {
    const fixture = await makeInstallFixture("ui-refresh-");
    try {
      const dir = join(fixture.root, "workspaces", "main", "design-systems", "shop");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "design-system.yaml"), "name: shop\ntokenSource: tokens.css\nversion: 1.0.0\n", "utf8");
      writeFileSync(join(fixture.root, "tokens.css"), ":root {\n  --primary-50: #112233;\n}\n", "utf8");
      const result = fixture.run("refresh-tokens", { designSystem: "shop" });
      expect(result.snapshot).toBe(join(dir, "tokens.json"));
      expect(JSON.parse(readFileSync(join(dir, "tokens.json"), "utf8")).tokens).toHaveLength(1);
      expect(existsSync(join(fixture.engineDir, "domains", "it", "design-systems"))).toBe(false);
    } finally {
      await fixture.cleanup();
    }
  }, 90_000);
});
