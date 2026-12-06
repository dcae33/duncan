import { generateStats } from "../utils/stats";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A minimal fixture repo: two CLI commands, two MCP tools, three skill dirs,
// two personas (+README), one test file with two cases, and a feature map
// carrying the marked inline stats block.
async function buildFixtureRepo(root: string): Promise<void> {
  const srcDir = join(root, "mcp-server", "src");
  const testsDir = join(srcDir, "__tests__");
  await mkdir(testsDir, { recursive: true });
  await writeFile(
    join(srcDir, "cli.ts"),
    `const handlers = {\n    "init": cmdInit,\n    "gen-stats": cmdGenStats,\n  };\n`,
    "utf-8",
  );
  await writeFile(
    join(srcDir, "index.ts"),
    `import { registerGetNextTasksTool } from "./a.js";\nregisterGetNextTasksTool(server);\nregisterSyncConventionsTool(server);\n`,
    "utf-8",
  );
  await writeFile(join(root, "mcp-server", "package.json"), JSON.stringify({ version: "0.8.0" }), "utf-8");

  const playbooks = join(root, "domains", "it", "playbooks");
  for (const skill of ["wrap-up", "reflect", "design-spec"]) await mkdir(join(playbooks, skill), { recursive: true });
  await writeFile(join(playbooks, "SKILLS.md"), "# index\n", "utf-8");

  const personas = join(root, "domains", "it", "personas");
  await mkdir(personas, { recursive: true });
  await writeFile(join(personas, "architect.md"), "x", "utf-8");
  await writeFile(join(personas, "README.md"), "x", "utf-8");

  await writeFile(join(testsDir, "sample.test.ts"), `it("a", () => {});\ntest("b", () => {});\n`, "utf-8");

  const featureMap = join(root, "docs", "feature-map");
  await mkdir(featureMap, { recursive: true });
  await writeFile(
    join(featureMap, "duncan.html"),
    `<head>\n<script id="stats-data" type="application/json">\n{ "stale": true }\n</script>\n</head>\n<body>untouched</body>\n`,
    "utf-8",
  );
}

let root: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "doc-stats-"));
  await buildFixtureRepo(root);
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("generateStats — end to end (FR-001, FR-002, FR-003, FR-005)", () => {
  test("writes stats.json with the derived counts", async () => {
    const result = await generateStats(root);
    expect(result.stats).toEqual({ version: "0.8.0", cliCommands: 2, mcpTools: 2, skills: 3, personas: 1, tests: 2 });
    expect(result.htmlUpdated).toBe(true);

    const written = JSON.parse(await readFile(join(root, "docs", "feature-map", "stats.json"), "utf-8"));
    expect(written).toEqual(result.stats);
  });

  test("injects the counts into the feature map's block while preserving surrounding markup", async () => {
    const html = await readFile(join(root, "docs", "feature-map", "duncan.html"), "utf-8");
    expect(html).toContain('"cliCommands": 2');
    expect(html).not.toContain('"stale": true');
    expect(html).toContain("<body>untouched</body>");
  });

  test("FR-005: a second run leaves stats.json and the HTML byte-identical", async () => {
    const statsPath = join(root, "docs", "feature-map", "stats.json");
    const htmlPath = join(root, "docs", "feature-map", "duncan.html");
    const statsBefore = await readFile(statsPath, "utf-8");
    const htmlBefore = await readFile(htmlPath, "utf-8");

    const result = await generateStats(root);
    expect(result.htmlUpdated).toBe(false); // nothing changed

    expect(await readFile(statsPath, "utf-8")).toBe(statsBefore);
    expect(await readFile(htmlPath, "utf-8")).toBe(htmlBefore);
  });

  test("stats.json is still written when the feature map is absent", async () => {
    const bare = await mkdtemp(join(tmpdir(), "doc-stats-bare-"));
    await buildFixtureRepo(bare);
    await rm(join(bare, "docs"), { recursive: true, force: true });
    await mkdir(join(bare, "docs", "feature-map"), { recursive: true });
    const result = await generateStats(bare);
    expect(result.htmlUpdated).toBe(false);
    expect(JSON.parse(await readFile(result.statsPath, "utf-8")).cliCommands).toBe(2);
    await rm(bare, { recursive: true, force: true });
  });
});
