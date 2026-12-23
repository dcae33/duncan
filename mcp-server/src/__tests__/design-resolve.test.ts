import {
  fingerprintTokens,
  checkPin,
  parseDesignSystemDeclaration,
  renderDesignSystemDeclaration,
  resolveDesignSystem,
} from "../design/resolve";
import type { TokenSnapshot } from "../design/tokens";
import { resolveUiWork, resolveDesignSystemOverride } from "../tasks/plan-fields";

function snapshot(overrides: Partial<TokenSnapshot> = {}): TokenSnapshot {
  return {
    source: { path: "tokens.css", hash: "aaaaaaaaaaaa", takenOn: "2026-08-10" },
    designSystem: { name: "acme", version: "0.1.0" },
    tokens: [
      { name: "--primary-50", raw: "#B8014C", resolved: "#B8014C", scope: "root" },
      { name: "--cta", raw: "var(--primary-50)", resolved: "#B8014C", scope: "root" },
    ],
    ...overrides,
  } as TokenSnapshot;
}

describe("design-system declaration", () => {
  it("parses a name, version and pin", () => {
    const declaration = parseDesignSystemDeclaration(
      "# shop\n\nDesign system: acme@0.1.0 (pin: a1b2c3d4e5f6)\n",
    );
    expect(declaration).toEqual({
      designSystem: "acme",
      pinnedVersion: "0.1.0",
      pinnedHash: "a1b2c3d4e5f6",
    });
  });

  it("parses a bare declaration with no version or pin", () => {
    expect(parseDesignSystemDeclaration("Design system: acme\n")).toEqual({ designSystem: "acme" });
  });

  it("tolerates the bolded form the posture line also uses", () => {
    expect(parseDesignSystemDeclaration("**Design system**: acme@0.1.0\n")).toMatchObject({
      designSystem: "acme",
      pinnedVersion: "0.1.0",
    });
  });

  it("returns null for a project that declares none", () => {
    expect(parseDesignSystemDeclaration("# some project\n\nPosture: standard\n")).toBeNull();
  });

  it("round-trips through render", () => {
    const declaration = { designSystem: "acme", pinnedVersion: "0.1.0", pinnedHash: "a1b2c3d4e5f6" };
    expect(parseDesignSystemDeclaration(renderDesignSystemDeclaration(declaration))).toEqual(
      declaration,
    );
  });
});

describe("pin fingerprint", () => {
  it("is stable across a refresh that changes no token values", () => {
    const first = snapshot();
    const second = snapshot({
      source: { path: "tokens.css", hash: "bbbbbbbbbbbb", takenOn: "2026-09-01" },
    });
    expect(fingerprintTokens(first)).toBe(fingerprintTokens(second));
  });

  it("changes when a token value changes", () => {
    const changed = snapshot({
      tokens: [
        { name: "--primary-50", raw: "#000000", resolved: "#000000", scope: "root" },
        { name: "--cta", raw: "var(--primary-50)", resolved: "#000000", scope: "root" },
      ],
    });
    expect(fingerprintTokens(changed)).not.toBe(fingerprintTokens(snapshot()));
  });

  it("does not depend on declaration order", () => {
    const reordered = snapshot({ tokens: [...snapshot().tokens].reverse() });
    expect(fingerprintTokens(reordered)).toBe(fingerprintTokens(snapshot()));
  });
});

describe("pin checking", () => {
  it("matches when nothing has moved", () => {
    const current = snapshot();
    const report = checkPin(
      { designSystem: "acme", pinnedHash: fingerprintTokens(current), pinnedVersion: "0.1.0" },
      current,
    );
    expect(report.status).toBe("matched");
  });

  it("reports drift and says to re-pin", () => {
    const report = checkPin({ designSystem: "acme", pinnedHash: "deadbeefdead" }, snapshot());
    expect(report.status).toBe("drifted");
    expect(report.message).toContain("has moved since this project pinned it");
    expect(report.message).toContain("Re-pin");
  });

  it("calls out tokens moving without a version bump", () => {
    const report = checkPin(
      { designSystem: "acme", pinnedHash: "deadbeefdead", pinnedVersion: "0.1.0" },
      snapshot(),
    );
    expect(report.message).toContain("moved without a release");
  });

  it("names both versions when the version moved too", () => {
    const report = checkPin(
      { designSystem: "acme", pinnedHash: "deadbeefdead", pinnedVersion: "0.0.9" },
      snapshot(),
    );
    expect(report.message).toContain("0.0.9");
    expect(report.message).toContain("0.1.0");
  });

  it("treats a declaration with no pin as unpinned rather than as drift", () => {
    const report = checkPin({ designSystem: "acme" }, snapshot());
    expect(report.status).toBe("unpinned");
    expect(report.message).toContain("without a pin");
  });
});

describe("resolution", () => {
  it("resolves a declared project to its design system with axes applied", () => {
    const resolved = resolveDesignSystem({
      declaration: { designSystem: "acme" },
      snapshot: snapshot(),
    });
    expect(resolved?.name).toBe("acme");
    expect(resolved?.version).toBe("0.1.0");
    expect(resolved?.tokens).toHaveLength(2);
    expect(resolved?.axes.find((axis) => axis.id === "viewport")).toBeDefined();
  });

  it("applies a project's axis overrides", () => {
    const resolved = resolveDesignSystem({
      declaration: { designSystem: "acme" },
      snapshot: snapshot(),
      axisOverrides: [{ id: "viewport", values: [{ name: "medium", definition: "<900px" }] }],
    });
    const viewport = resolved!.axes.find((axis) => axis.id === "viewport")!;
    expect(viewport.values.find((value) => value.name === "medium")?.definition).toBe("<900px");
  });

  it("carries binding rules when the design system has them", () => {
    const resolved = resolveDesignSystem({
      declaration: { designSystem: "acme" },
      snapshot: snapshot(),
      bindingRules: "Never imply endorsement of a listed entity.",
    });
    expect(resolved?.bindingRules).toContain("endorsement");
  });

  it("resolves a project that declares nothing to nothing, without error", () => {
    expect(resolveDesignSystem({ declaration: null, snapshot: snapshot() })).toBeNull();
  });

  it("resolves to nothing when a declaration has no snapshot to resolve against", () => {
    expect(
      resolveDesignSystem({ declaration: { designSystem: "acme" }, snapshot: null }),
    ).toBeNull();
  });
});

describe("UI-work resolution, shared by claim-task and the adherence scan", () => {
  const plan = (body: string) => body.trim();

  const PLAN_LEVEL = plan(`
**UI work**: mixed

- task: P1.1
  name: Wire the service
  files: [src/api.ts]

- task: P1.2
  name: Build the panel
  uiWork: ui
  files: [src/panel.css]
`);

  it("prefers the task's own declaration over the plan's", () => {
    expect(resolveUiWork(PLAN_LEVEL, "P1.2")).toBe("ui");
  });

  it("falls through to the plan's declaration when the task declares nothing", () => {
    expect(resolveUiWork(PLAN_LEVEL, "P1.1")).toBe("mixed");
  });

  it("returns null when neither declares, so today's behaviour is the default", () => {
    expect(resolveUiWork(plan(`
- task: P1.1
  name: Wire the service
  files: [src/api.ts]
`), "P1.1")).toBeNull();
  });

  it("falls through for a task that is not in the plan at all", () => {
    expect(resolveUiWork(PLAN_LEVEL, "P9.9")).toBe("mixed");
  });

  it("resolves explore like any other level", () => {
    expect(resolveUiWork(plan(`
- task: P1.1
  name: Try a new look
  uiWork: explore
  files: [src/hero.css]
`), "P1.1")).toBe("explore");
  });

  it("reads the level from the task it was asked about, not the first task declaring one", () => {
    expect(resolveUiWork(plan(`
- task: P1.1
  name: Build the panel
  uiWork: ui
  files: [src/panel.css]

- task: P1.2
  name: Wire the service
  files: [src/api.ts]
`), "P1.2")).toBeNull();
  });
});

describe("naming a design system other than the project's", () => {
  const OVERRIDE_PLAN = `
**UI work**: ui
**Design system override**: partner-ds

- task: P1.1
  name: Build against the partner system
  files: [src/panel.css]

- task: P1.2
  name: Build against ours
  designSystem: acme
  files: [src/card.css]
`.trim();

  it("prefers the task's override over the plan's", () => {
    expect(resolveDesignSystemOverride(OVERRIDE_PLAN, "P1.2")).toBe("acme");
  });

  it("falls through to the plan's override when the task names none", () => {
    expect(resolveDesignSystemOverride(OVERRIDE_PLAN, "P1.1")).toBe("partner-ds");
  });

  it("returns null when nothing is named, so the project's declaration stands", () => {
    expect(
      resolveDesignSystemOverride(`
- task: P1.1
  name: Build it
  files: [src/card.css]
`.trim(), "P1.1"),
    ).toBeNull();
  });

  it("keeps hyphenated design-system names whole", () => {
    expect(resolveDesignSystemOverride(OVERRIDE_PLAN, "P1.1")).toBe("partner-ds");
  });

  it("resolves independently of the UI level, which is a separate declaration", () => {
    expect(resolveUiWork(OVERRIDE_PLAN, "P1.2")).toBe("ui");
    expect(resolveDesignSystemOverride(OVERRIDE_PLAN, "P1.2")).toBe("acme");
  });
});
