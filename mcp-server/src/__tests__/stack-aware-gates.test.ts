import { parseStackRules, suggestVerify } from "../validation/stack-rules";
import { scanFiles } from "../validation/quality-gate";

const NODE_PROJECT_MD = `# Demo

## Stack
- TypeScript on Node.js

## Commands
- Build: \`npm run build\`
- Tests: \`npm test\`

## Conventions
- **TypeScript anti-patterns** (flag in review): \`any\` types; \`console.log\` left in committed source; non-null \`!\`.
`;

const ANGULAR_PROJECT_MD = `# Demo

## Stack
- Angular

## Commands
- Tests: \`ng test --watch=false\`

## Conventions
- nothing notable
`;

describe("stack-rules-parse", () => {
  test("extracts commands and anti-pattern tokens from project.md", () => {
    const rules = parseStackRules(NODE_PROJECT_MD);
    expect(rules.commands.map((command) => command.command)).toContain("npm test");
    expect(rules.antiPatterns).toHaveLength(1);
    // Greppable tokens only: `any` and `console.log` kept; `!` dropped (too short / punctuation).
    expect(rules.antiPatterns[0].tokens).toEqual(expect.arrayContaining(["any", "console.log"]));
    expect(rules.antiPatterns[0].tokens).not.toContain("!");
  });

  test("returns empty rules when sections are absent", () => {
    const rules = parseStackRules("# Bare\n\nNothing here.\n");
    expect(rules.commands).toEqual([]);
    expect(rules.antiPatterns).toEqual([]);
  });
});

describe("stack-rules-suggest", () => {
  test("suggests the declared test command, differing per project.md with no code change", () => {
    expect(suggestVerify(parseStackRules(NODE_PROJECT_MD))).toBe("npm test");
    expect(suggestVerify(parseStackRules(ANGULAR_PROJECT_MD))).toBe("ng test --watch=false");
  });

  test("returns null when no commands are declared", () => {
    expect(suggestVerify(parseStackRules("# X\n## Stack\n- thing\n"))).toBeNull();
  });
});

describe("quality-gate-scan", () => {
  const antiPatterns = parseStackRules(NODE_PROJECT_MD).antiPatterns;

  test("flags a declared anti-pattern in a task file with file:line", () => {
    const findings = scanFiles(
      [{ path: "src/a.ts", content: "const ok = 1;\nconsole.log(ok);\nlet value: any = ok;\n" }],
      antiPatterns,
    );
    const tokens = findings.map((finding) => finding.token);
    expect(tokens).toContain("console.log");
    expect(tokens).toContain("any");
    expect(findings.find((finding) => finding.token === "console.log")?.line).toBe(2);
  });

  test("a clean file produces no findings", () => {
    const findings = scanFiles(
      [{ path: "src/clean.ts", content: "export const sum = (left: number, right: number) => left + right;\n" }],
      antiPatterns,
    );
    expect(findings).toEqual([]);
  });

  test("scans only the files passed in (inherently scoped to the task)", () => {
    const findings = scanFiles(
      [{ path: "only.ts", content: "console.log('x');\n" }],
      antiPatterns,
    );
    expect(findings.every((finding) => finding.file === "only.ts")).toBe(true);
  });

  test("word-boundary matching avoids substring false positives", () => {
    // "many" contains "any" but should not match the bare-word `any` token.
    const findings = scanFiles([{ path: "x.ts", content: "const many = 1;\n" }], antiPatterns);
    expect(findings).toEqual([]);
  });
});
