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

  it("documents in the reference the two inputs, the new parts of the answer, the placements for a file that matches no rule and the cache", () => {
    for (const phrase of ["`livedAt`", "`keepName`", "not an absolute path", "`keepName` that is not `true` or `false`", "`worktrees`", "`namedRoots`", "`namingNeither`", "a git command in a copied worktree acts on the old folder", "`notListed`", "`resolvesInPlace`", "`engineFileNotReleased`", "`pattern`", "`wouldNotExist`", "`ignoreLines`", "`settingsEntriesFlagged`", "`reportNote`", "`rewrittenByRule`", "from the home folder", "`.cjs`", "`.py`"]) expect(section).toContain(phrase);
    for (const phrase of ["settle a file that matches no rule", "a placement with a destination or with `leave` settles each", "`.env`", "`__pycache__`", "`.pyc`", "`compiledCacheLeftOut`", "git init", "registered the MCP server for the folder the instance lived in", "nothing is renamed"]) expect(section).toContain(phrase);
  });

  it("documents in the guide the dry run's new parts, the placement for a file that matches no rule, the stale reasons and the two cases of the switch", () => {
    const moving = guide.slice(guide.indexOf("## Moving an instance with the engine at its root into an install"), guide.indexOf("## Moving an instance from before workspaces"));
    for (const phrase of ["`livedAt`", "`keepName`", ".ai/scratch", "`reportNote`", "**worktrees**", "a git command in a copied worktree acts on the old folder", "`.env.local`", "`__pycache__`", "**ignoreLines**", "**settingsEntriesFlagged**", "also settles a file that matches no rule", "three spellings", "`stale.notListed`", "`resolvesInPlace`", "`engineFileNotReleased`", "`pattern`", "`wouldNotExist`", "`.js`", "git init", "never the copy", "nothing was renamed", "registration of the MCP server", "not an agent session"]) expect(moving).toContain(phrase);
    expect(moving).toContain('"report":"/path/to/new/.ai/scratch/plan.json"');
  });

  it("has a section for an instance from before workspaces, with its steps in order, naming livedAt and pointed to from the section on moving an instance", () => {
    const heading = "## Moving an instance from before workspaces";
    const start = guide.indexOf(`${heading}\n`);
    expect(start).toBeGreaterThan(guide.indexOf("## Moving an instance with the engine at its root into an install"));
    const route = guide.slice(start, guide.indexOf("\n## ", start + 1));
    const steps = ["Copy the old folder in full, outside it", "Lay the product at the release tag over the copy", "Install the packages and build the command in the copy", "Run the upgrade in the copy", "Move the copy"].map((step) => route.indexOf(`**${step}`));
    expect(steps.every((position) => position !== -1)).toBe(true);
    expect([...steps].sort((left, right) => left - right)).toEqual(steps);
    for (const phrase of ["`livedAt`", ".ai/setup-state.yaml", "neutralized", "never written", "yours to remove", "package registry", "does not exist yet", "workspace migration"]) expect(route).toContain(phrase);
    const moving = guide.slice(guide.indexOf("## Moving an instance with the engine at its root into an install"), start);
    expect(moving).toContain("(#moving-an-instance-from-before-workspaces)");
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
