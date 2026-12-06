import {
  scanTokenAdherence,
  ADHERENCE_SOURCE,
  familyOf,
  familiesInTokens,
} from "../design/adherence";
import { parseTokens } from "../design/tokens";

const TOKENS = parseTokens(`
  :root {
    --primary-50: #B8014C;  /* Acme brand pink */
    --cta: var(--primary-50);
    --space-3: 12px;  /* base spacing step */
    --overlay: rgba(0, 0, 0, 0.72);
    --z-modal: 10;
  }
  .light {
    --primary-50: #900040;
  }
`);

const file = (content: string) => [{ path: "button.css", content }];

describe("token adherence", () => {
  it("reports a hardcoded value the design system already holds", () => {
    const findings = scanTokenAdherence(file(".btn { background: #B8014C; }"), TOKENS);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ file: "button.css", line: 1, token: "#B8014C" });
    expect(findings[0]?.description).toContain("var(--cta)");
  });

  it("names the semantic alias rather than the ramp step it points at", () => {
    const findings = scanTokenAdherence(file("a { color: #b8014c; }"), TOKENS);
    expect(findings[0]?.description).toContain("--cta");
  });

  it("carries the token's comment so the suggestion explains itself", () => {
    const findings = scanTokenAdherence(file(".card { padding: 12px; }"), TOKENS);
    expect(findings[0]?.description).toContain("base spacing step");
  });

  it("can be asked for the shortest name instead of the semantic alias", () => {
    const findings = scanTokenAdherence(file("a { color: #B8014C; }"), TOKENS, {
      preferShortestName: true,
    });
    expect(findings[0]?.description).toContain("--cta");
  });

  it("matches case-insensitively", () => {
    expect(scanTokenAdherence(file("a { color: #b8014C; }"), TOKENS)).toHaveLength(1);
  });

  it("matches a dimension held by a token", () => {
    const findings = scanTokenAdherence(file(".card { padding: 12px; }"), TOKENS);
    expect(findings[0]?.description).toContain("--space-3");
  });

  it("normalises whitespace inside functional values", () => {
    const findings = scanTokenAdherence(file(".b { background: rgba(0,0,0,0.72); }"), TOKENS);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.description).toContain("--overlay");
  });

  it("reports file and line accurately in a multi-line file", () => {
    const findings = scanTokenAdherence(file("a {\n  color: red;\n}\n.b { color: #B8014C; }"), TOKENS);
    expect(findings[0]?.line).toBe(4);
  });

  it("includes the offending line as an excerpt", () => {
    const findings = scanTokenAdherence(file(".btn { background: #B8014C; }"), TOKENS);
    expect(findings[0]?.excerpt).toBe(".btn { background: #B8014C; }");
  });
});

describe("what adherence deliberately does not report", () => {
  it("says nothing about a literal no token holds", () => {
    expect(scanTokenAdherence(file(".x { color: #123456; }"), TOKENS)).toEqual([]);
  });

  it("does not flag the design system declaring its own tokens", () => {
    expect(scanTokenAdherence(file("  --primary-50: #B8014C;"), TOKENS)).toEqual([]);
  });

  it("ignores commented-out lines", () => {
    expect(scanTokenAdherence(file("  /* was #B8014C before the rebrand */"), TOKENS)).toEqual([]);
    expect(scanTokenAdherence(file("  // color: #B8014C;"), TOKENS)).toEqual([]);
  });

  it("does not match a bare number against a dimension token", () => {
    // `--z-modal: 10` must not make `z-index: 10` a finding.
    expect(scanTokenAdherence(file(".m { z-index: 10; }"), TOKENS)).toEqual([]);
  });

  it("reports a repeated value once per line, not once per occurrence", () => {
    const findings = scanTokenAdherence(
      file(".x { color: #B8014C; border-color: #B8014C; }"),
      TOKENS,
    );
    expect(findings).toHaveLength(1);
  });

  it("returns nothing when the design system has no tokens in the scope", () => {
    expect(scanTokenAdherence(file(".x { color: #B8014C; }"), [])).toEqual([]);
  });
});

describe("theme scope", () => {
  it("compares against the requested scope only", () => {
    const lightOnly = scanTokenAdherence(file(".x { color: #900040; }"), TOKENS, {
      scope: "light",
    });
    expect(lightOnly).toHaveLength(1);
    expect(scanTokenAdherence(file(".x { color: #900040; }"), TOKENS)).toEqual([]);
  });
});

describe("telemetry", () => {
  it("declares a source distinct from convention findings", () => {
    expect(ADHERENCE_SOURCE).toBe("design-adherence");
  });
});

describe("restricting the scan to a family subset", () => {
  it("reports nothing outside the named families", () => {
    const findings = scanTokenAdherence(file(".btn { padding: 12px; }"), TOKENS, {
      families: ["primary"],
    });
    expect(findings).toEqual([]);
  });

  it("still reports inside the named families", () => {
    const findings = scanTokenAdherence(file(".btn { background: #B8014C; }"), TOKENS, {
      families: ["primary", "cta"],
    });
    expect(findings).toHaveLength(1);
    expect(findings[0]?.token).toBe("#B8014C");
  });

  it("reproduces the unrestricted findings exactly when no subset is given", () => {
    const source = ".btn { background: #B8014C; padding: 12px; }";
    expect(scanTokenAdherence(file(source), TOKENS, {})).toEqual(
      scanTokenAdherence(file(source), TOKENS),
    );
  });

  it("treats an empty subset as excluding everything rather than as absent", () => {
    const findings = scanTokenAdherence(file(".btn { background: #B8014C; }"), TOKENS, {
      families: [],
    });
    expect(findings).toEqual([]);
  });

  it("classifies families the same way the suggestion constraint does", () => {
    expect(familyOf("--text-body-lg")).toBe("text");
    expect(familyOf("--primary-50")).toBe("primary");
    expect(familyOf("cta")).toBe("cta");
  });

  it("lists the families a token set populates, so a declaration can be checked", () => {
    expect(familiesInTokens(TOKENS)).toEqual(["cta", "overlay", "primary", "space", "z"]);
  });
});
