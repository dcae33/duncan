import {
  parseAutonomyConfig,
  autonomyFor,
  DEFAULT_AUTONOMY,
} from "../self-improving/autonomy";

describe("autonomy config", () => {
  it("parses a config with per-type levels", () => {
    const { config, errors } = parseAutonomyConfig(
      [
        "levels:",
        "  memory-fact: auto-apply-if-high-confidence",
        "  skill-create: always-ask",
      ].join("\n"),
    );
    expect(errors).toEqual([]);
    expect(autonomyFor(config, "memory-fact")).toBe("auto-apply-if-high-confidence");
    expect(autonomyFor(config, "skill-create")).toBe("always-ask");
  });

  it("defaults an unconfigured type to always-ask", () => {
    const { config } = parseAutonomyConfig("levels: {}");
    expect(autonomyFor(config, "convention-rule")).toBe(DEFAULT_AUTONOMY);
    expect(autonomyFor(config, "convention-rule")).toBe("always-ask");
  });

  it("defaults to always-ask for an empty/whitespace config", () => {
    const { config, errors } = parseAutonomyConfig("");
    expect(errors).toEqual([]);
    expect(autonomyFor(config, "memory-fact")).toBe("always-ask");
  });

  it("reports an error for an invalid autonomy level", () => {
    const { errors } = parseAutonomyConfig("levels:\n  memory-fact: do-whatever-you-want");
    expect(errors.length).toBeGreaterThan(0);
  });
});
