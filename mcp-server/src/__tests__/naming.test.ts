import { KEBAB_CASE, isKebabCase, toKebabCase } from "../utils/naming";

describe("KEBAB_CASE / isKebabCase", () => {
  test("accepts valid kebab-case slugs", () => {
    expect(isKebabCase("auth")).toBe(true);
    expect(isKebabCase("mcp-workflow-engine")).toBe(true);
    expect(isKebabCase("v2-api-gateway")).toBe(true);
    expect(isKebabCase("automate-the-history-ledger")).toBe(true);
  });

  test("rejects non-kebab-case strings", () => {
    expect(isKebabCase("Automate The Ledger")).toBe(false);
    expect(isKebabCase("camelCase")).toBe(false);
    expect(isKebabCase("trailing-")).toBe(false);
    expect(isKebabCase("-leading")).toBe(false);
    expect(isKebabCase("double--hyphen")).toBe(false);
    expect(isKebabCase("under_score")).toBe(false);
    expect(isKebabCase("")).toBe(false);
  });

  test("KEBAB_CASE is the single source of truth and matches isKebabCase", () => {
    expect(KEBAB_CASE.test("good-slug")).toBe(isKebabCase("good-slug"));
    expect(KEBAB_CASE.test("Bad Slug")).toBe(isKebabCase("Bad Slug"));
  });
});

describe("toKebabCase", () => {
  test("normalizes a descriptive phrase to a kebab-case slug", () => {
    expect(toKebabCase("Automate the history ledger")).toBe("automate-the-history-ledger");
    expect(toKebabCase("Single-User Simplification")).toBe("single-user-simplification");
  });

  test("collapses runs of non-alphanumerics and trims edges", () => {
    expect(toKebabCase("  Hello,  World!  ")).toBe("hello-world");
    expect(toKebabCase("v2 / API gateway")).toBe("v2-api-gateway");
    expect(toKebabCase("a___b---c")).toBe("a-b-c");
  });

  test("leaves an already-valid slug unchanged", () => {
    expect(toKebabCase("mcp-workflow-engine")).toBe("mcp-workflow-engine");
  });

  test("output of a non-empty phrase is itself valid kebab-case", () => {
    const slug = toKebabCase("Automate the history ledger!!!");
    expect(isKebabCase(slug)).toBe(true);
  });

  test("returns empty string when nothing usable remains", () => {
    expect(toKebabCase("   ")).toBe("");
    expect(toKebabCase("!!!")).toBe("");
  });
});
