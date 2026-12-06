import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import {
  ROOT_SCOPE,
  LIGHT_SCOPE,
  parseTokens,
  resolveValue,
  buildSnapshot,
  detectSnapshotDrift,
  indexByResolvedValue,
} from "../design/tokens";

const STAMP = {
  path: "codebases/acme-design-system/projects/design-system/src/lib/theme/custom-properties.css",
  takenOn: "2026-08-10",
  designSystemName: "acme",
  designSystemVersion: "0.1.0",
};

describe("token parsing", () => {
  it("reads a plain declaration with its scope", () => {
    const tokens = parseTokens(":root { --primary-50: #B8014C; }");
    expect(tokens).toHaveLength(1);
    expect(tokens[0]).toMatchObject({
      name: "--primary-50",
      raw: "#B8014C",
      resolved: "#B8014C",
      scope: ROOT_SCOPE,
    });
  });

  it("captures the trailing comment as the token's stated intent", () => {
    const tokens = parseTokens(":root { --primary-50: #B8014C; /* Acme brand pink */ }");
    expect(tokens[0]?.comment).toBe("Acme brand pink");
  });

  it("leaves comment undefined when there is none", () => {
    const tokens = parseTokens(":root { --primary-50: #B8014C; }");
    expect(tokens[0]?.comment).toBeUndefined();
  });

  it("joins a value written across multiple lines", () => {
    const css = `:root {
      --font-display: "Zilla Slab", "Roboto Slab",
                      "Cambria", Georgia, serif;
    }`;
    const tokens = parseTokens(css);
    expect(tokens[0]?.raw).toBe('"Zilla Slab", "Roboto Slab", "Cambria", Georgia, serif');
  });

  it("keeps light and root values distinct", () => {
    const css = ":root { --surface: #000; } .light { --surface: #fff; }";
    const tokens = parseTokens(css);
    expect(tokens.find((t) => t.scope === ROOT_SCOPE)?.resolved).toBe("#000");
    expect(tokens.find((t) => t.scope === LIGHT_SCOPE)?.resolved).toBe("#fff");
  });

  it("names a conditional scope by its own condition", () => {
    const css = `@media (prefers-reduced-transparency: reduce) {
      :root, .light { --field-glass-filter: none; }
    }`;
    const tokens = parseTokens(css);
    expect(tokens[0]?.scope).toBe("@media (prefers-reduced-transparency: reduce)");
  });

  it("ignores declarations that are not custom properties", () => {
    const tokens = parseTokens(":root { color: red; --real: blue; background: green; }");
    expect(tokens.map((token) => token.name)).toEqual(["--real"]);
  });

  it("ignores rules that carry no tokens", () => {
    const css = ":root { --a: 1px; } .globe-pin { transform: scale(1.2); }";
    expect(parseTokens(css).map((token) => token.name)).toEqual(["--a"]);
  });
});

describe("alias resolution", () => {
  it("follows a single hop to the literal value", () => {
    const tokens = parseTokens(":root { --primary-50: #B8014C; --cta: var(--primary-50); }");
    const cta = tokens.find((token) => token.name === "--cta");
    expect(cta?.raw).toBe("var(--primary-50)");
    expect(cta?.resolved).toBe("#B8014C");
  });

  it("follows a chain of several hops", () => {
    const tokens = parseTokens(
      ":root { --a: #fff; --b: var(--a); --c: var(--b); --d: var(--c); }",
    );
    expect(tokens.find((token) => token.name === "--d")?.resolved).toBe("#fff");
  });

  it("prefers a same-scope value over the root value", () => {
    const css = `:root { --ink: #000; --text: var(--ink); }
                 .light { --ink: #333; --text: var(--ink); }`;
    const tokens = parseTokens(css);
    const light = tokens.find((token) => token.name === "--text" && token.scope === LIGHT_SCOPE);
    expect(light?.resolved).toBe("#333");
  });

  it("falls back to the root value when the scope declares none", () => {
    const css = ":root { --ink: #000; } .light { --text: var(--ink); }";
    const tokens = parseTokens(css);
    expect(tokens.find((token) => token.name === "--text")?.resolved).toBe("#000");
  });

  it("uses the declared fallback when the referenced token does not exist", () => {
    const tokens = parseTokens(":root { --gap: var(--missing, 8px); }");
    expect(tokens[0]?.resolved).toBe("8px");
  });

  it("returns the raw value rather than throwing on a cycle", () => {
    const tokens = parseTokens(":root { --a: var(--b); --b: var(--a); }");
    expect(() => parseTokens(":root { --a: var(--b); --b: var(--a); }")).not.toThrow();
    expect(tokens[0]?.resolved).toContain("var(");
  });

  it("resolves a value embedding an alias among other text", () => {
    const byScope = new Map([[ROOT_SCOPE, new Map([["--blur", "12px"]])]]);
    expect(resolveValue("blur(var(--blur))", ROOT_SCOPE, byScope)).toBe("blur(12px)");
  });
});

describe("snapshot and drift", () => {
  const css = ":root { --primary-50: #B8014C; }";

  it("stamps the source path, fingerprint and date", () => {
    const snapshot = buildSnapshot(css, STAMP);
    expect(snapshot.source.path).toBe(STAMP.path);
    expect(snapshot.source.takenOn).toBe("2026-08-10");
    expect(snapshot.source.hash).toHaveLength(12);
    expect(snapshot.designSystem).toEqual({ name: "acme", version: "0.1.0" });
  });

  it("reports no drift against the stylesheet it was taken from", () => {
    expect(detectSnapshotDrift(buildSnapshot(css, STAMP), css).drifted).toBe(false);
  });

  it("reports drift when a value changes, and says what to do", () => {
    const report = detectSnapshotDrift(buildSnapshot(css, STAMP), ":root { --primary-50: #000; }");
    expect(report.drifted).toBe(true);
    expect(report.reason).toContain("Refresh the snapshot");
  });

  it("reports drift on reformatting that changes no values", () => {
    const reformatted = ":root {\n  --primary-50: #B8014C;\n}";
    expect(detectSnapshotDrift(buildSnapshot(css, STAMP), reformatted).drifted).toBe(true);
  });
});

describe("value index for the adherence check", () => {
  it("maps a literal back to the token holding it, aliases included", () => {
    const tokens = parseTokens(":root { --primary-50: #B8014C; --cta: var(--primary-50); }");
    const index = indexByResolvedValue(tokens);
    expect(index.get("#b8014c")?.map((token) => token.name)).toEqual(["--primary-50", "--cta"]);
  });

  it("only indexes the requested scope", () => {
    const tokens = parseTokens(":root { --surface: #000; } .light { --surface: #fff; }");
    expect(indexByResolvedValue(tokens, ROOT_SCOPE).has("#fff")).toBe(false);
    expect(indexByResolvedValue(tokens, LIGHT_SCOPE).has("#fff")).toBe(true);
  });
});

describe("against the real Acme stylesheet", () => {
  // The design system sits at codebases/acme-design-system, whose path from the test's cwd differs
  // between the product clone and the parent repository. Try both rather than silently skipping in
  // one of them: a skipped test reads as a pass.
  const RELATIVE = "acme-design-system/projects/design-system/src/lib/theme/custom-properties.css";
  const stylesheet = [
    join(process.cwd(), "../..", RELATIVE),
    join(process.cwd(), "../codebases", RELATIVE),
  ].find((candidate) => existsSync(candidate)) ?? "";
  const available = stylesheet.length > 0;
  const maybe = available ? it : it.skip;

  maybe("represents every declaration in the file", () => {
    const css = readFileSync(stylesheet, "utf8");
    // Count independently of the parser, avoiding two things that look like declarations and are not:
    // prose inside a comment that names a token (`--cta: base pink.`), and BEM modifier selectors
    // with a pseudo-class (`.globe-pin--selected:hover {`). Both match a naive `--name:` search.
    const declaredInFile = css
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split("\n")
      .filter((line) => !line.trimEnd().endsWith("{"))
      .join("\n")
      .match(/--[A-Za-z0-9_-]+\s*:/g);
    expect(parseTokens(css)).toHaveLength(declaredInFile?.length ?? 0);
  });

  maybe("does not mistake a token named in a comment for a declaration", () => {
    const tokens = parseTokens(readFileSync(stylesheet, "utf8"));
    const ctaDeclarations = tokens.filter((token) => token.name === "--cta");
    // `--cta` is described in prose inside a comment and declared once per theme scope. Every record
    // must be a real declaration, so none may carry the comment's prose as its value.
    for (const declaration of ctaDeclarations) {
      expect(declaration.raw).not.toContain("base pink");
    }
  });

  maybe("resolves the Acme brand pink through its alias chain", () => {
    const tokens = parseTokens(readFileSync(stylesheet, "utf8"));
    const index = indexByResolvedValue(tokens);
    expect(index.get("#b8014c")?.length).toBeGreaterThan(0);
  });

  maybe("leaves no root-scope alias unresolved", () => {
    const tokens = parseTokens(readFileSync(stylesheet, "utf8"));
    const unresolved = tokens.filter(
      (token) => token.scope === ROOT_SCOPE && token.resolved.includes("var("),
    );
    expect(unresolved).toEqual([]);
  });
});
