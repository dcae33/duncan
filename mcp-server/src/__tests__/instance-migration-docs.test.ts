import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildRules, loadDenyList, scanText } from "../product/scan";

const repoRoot = join(__dirname, "..", "..", "..");
const read = (...segments: string[]): string => readFileSync(join(repoRoot, ...segments), "utf-8");

const COMMAND = "migrate-instance";

describe("the migrate-instance documentation", () => {
  const tools = read("mcp-server", "TOOLS.md");
  const cli = read("mcp-server", "src", "cli.ts");
  const upgrade = read("UPGRADE.md");
  const guide = read("docs", "guides", "upgrading.md");
  const section = tools.slice(tools.indexOf(`## ${COMMAND}\n`), tools.indexOf("\n## ", tools.indexOf(`## ${COMMAND}\n`) + 1));
  const help = cli.match(new RegExp(`^ {2}${COMMAND} .*$`, "m"))?.[0] ?? "";

  it("is in the CLI help, in the handler table and in TOOLS.md", () => {
    expect(help).not.toBe("");
    expect(cli).toContain(`"${COMMAND}": `);
    expect(section.length).toBeGreaterThan(0);
  });

  it("documents every field, what it writes and where, its refusals and its exit codes", () => {
    for (const field of ["`from`", "`dryRun`", "`check`", "`placements`", "`report`"]) expect(section).toContain(field);
    for (const phrase of ["never written", "no git", "migration-receipt.yaml", "**Refuses**", "Exit 0", "Exit 1", "fingerprint", "inside the engine folder", "`never-leaves`"]) expect(section).toContain(phrase);
    for (const phrase of ["dry run", "never writes", "runs no git", "refuses", "report"]) expect(help.toLowerCase()).toContain(phrase.toLowerCase());
  });

  it("is named by the upgrade notes and the upgrading guide, which name only commands that exist", () => {
    expect(upgrade).toContain(COMMAND);
    expect(guide).toContain(COMMAND);
    for (const text of [upgrade, guide]) {
      const named = [...text.matchAll(/(?:cli\.js|\.\/duncan) ([a-z][a-z-]*)/g)].map((match) => match[1]);
      for (const command of named) expect({ command, inTable: cli.includes(`"${command}": `) }).toEqual({ command, inTable: true });
    }
  });

  it("carries no em dash in the guide and the notes", () => {
    expect(upgrade).not.toContain("—");
    expect(guide).not.toContain("—");
  });

  it("passes the personal data scan's deny list", async () => {
    let rules;
    try {
      rules = buildRules(await loadDenyList(repoRoot));
    } catch {
      // A product checkout holds no deny list; release-build scans the tree with the instance's list.
      rules = buildRules({ patterns: [] });
    }
    for (const [name, text] of [["TOOLS.md", section], ["UPGRADE.md", upgrade], ["upgrading.md", guide]]) expect({ name, findings: scanText(name, text, rules) }).toEqual({ name, findings: [] });
  });
});
