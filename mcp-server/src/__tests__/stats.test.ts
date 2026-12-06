import {
  countCliCommands,
  countMcpTools,
  countSkills,
  countPersonas,
  countTestCases,
  computeStats,
  injectStatsIntoHtml,
  type RepoStats,
} from "../utils/stats";

describe("pure inventory counters (FR-001, FR-004)", () => {
  test("countCliCommands counts handlers-map keys, not other cmd mentions", () => {
    const source = `
  const handlers: Record<string, X> = {
    "create-spec": cmdCreateSpec,
    "gen-stats": cmdGenStats,
    "complete": cmdComplete,
  };
  // a stray mention of cmdComplete in prose should not count
`;
    expect(countCliCommands(source)).toBe(3);
  });

  test("countMcpTools counts registration call sites, not imports", () => {
    const source = `import { registerGetNextTasksTool } from "./a.js";
import { registerSyncConventionsTool } from "./b.js";
registerGetNextTasksTool(server);
registerSyncConventionsTool(server);
`;
    expect(countMcpTools(source)).toBe(2);
  });

  test("countSkills counts playbook dirs and excludes the SKILLS.md index", () => {
    expect(countSkills(["wrap-up", "reflect", "design-spec", "SKILLS.md"])).toBe(3);
  });

  test("countPersonas counts persona files but not the README", () => {
    expect(countPersonas(["architect.md", "code-reviewer.md", "README.md"])).toBe(2);
  });

  test("countTestCases counts it()/test() incl. .each/.only across files", () => {
    const a = `it("one", () => {});\ntest("two", () => {});`;
    const b = `it.each([1])("three", () => {});\n  test.only("four", () => {});`;
    expect(countTestCases([a, b])).toBe(4);
  });

  test("computeStats assembles every field", () => {
    const stats = computeStats({
      cliSource: `{\n    "init": cmdInit,\n}`,
      indexSource: `registerAThingTool(server);`,
      playbookEntries: ["wrap-up", "SKILLS.md"],
      personaEntries: ["architect.md", "README.md"],
      testFileContents: [`it("x", () => {});`],
      version: "0.8.0",
    });
    expect(stats).toEqual({ version: "0.8.0", cliCommands: 1, mcpTools: 1, skills: 1, personas: 1, tests: 1 });
  });
});

describe("injectStatsIntoHtml (FR-003, FR-005)", () => {
  const stats: RepoStats = { version: "0.8.0", cliCommands: 26, mcpTools: 2, skills: 16, personas: 8, tests: 323 };
  const html = `<head>
<script id="stats-data" type="application/json">
{ "stale": true }
</script>
</head>
<body>keep me</body>`;

  test("replaces only the block contents, preserving surrounding markup", () => {
    const out = injectStatsIntoHtml(html, stats);
    expect(out).toContain('"cliCommands": 26');
    expect(out).not.toContain('"stale": true');
    expect(out).toContain("<body>keep me</body>");
    expect(out).toContain('<script id="stats-data" type="application/json">');
  });

  test("is idempotent — re-injecting the same stats is byte-identical", () => {
    const once = injectStatsIntoHtml(html, stats);
    const twice = injectStatsIntoHtml(once, stats);
    expect(twice).toBe(once);
  });

  test("returns html unchanged when the block is absent", () => {
    const noBlock = "<html><body>no block here</body></html>";
    expect(injectStatsIntoHtml(noBlock, stats)).toBe(noBlock);
  });
});
