import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { loadRules } from "../rules/load";
import { countForbidden, forbiddenBy, forbiddenShown, type TextValues } from "../rules/text-checks";
import { weakBetween } from "../rules/weak";
import { treeRoot } from "./helpers/install-fixture";

/** What the product gives to people and agents, held to the rule on machine phrasing it ships, by the code and the sections of the guard. */

const AREAS: Record<string, string[]> = {
  "the front page and the security page": ["README.md", "SECURITY.md"],
  "the changelog and the upgrade notes": ["CHANGELOG.md", "UPGRADE.md"],
  "the documents": ["docs"],
  "the reference": ["mcp-server/TOOLS.md"],
  "the agents' rules, the conventions and the guides on writing and on control posture": ["domains/it/agent-rules.md", "domains/it/conventions.md", "domains/it/writing.md", "domains/it/control-posture.md"],
  "the playbooks": ["domains/it/playbooks"],
  "the personas": ["domains/it/personas"],
  "the source of the init files": ["domains/it/init-source.md", "domains/it/init-overrides"],
};
const check = loadRules({ rootDir: treeRoot, engineDir: treeRoot }).rules.find(({ name }) => name === "plain-writing")?.check as TextValues;

/** The files of text at a path or below it, from the checkout's root. */
function textsAt(path: string): string[] {
  if (!statSync(join(treeRoot, path)).isDirectory()) return [path];
  return readdirSync(join(treeRoot, path)).flatMap((name) => textsAt(`${path}/${name}`)).filter((file) => /\.(md|html|txt)$/.test(file));
}

/** Each place in a text where a refused sign stands or the weak ones reach their number, by file and heading. */
function placesIn(file: string, text: string): string[] {
  const refused = forbiddenBy(check).filter((sign) => countForbidden(text, sign) > 0);
  const weak = weakBetween(check.weak as NonNullable<TextValues["weak"]>, "", text);
  return [
    ...refused.map((sign) => `${file}: ${forbiddenShown(sign)}`),
    ...weak.map(({ heading, found }) => `${file}, under "${heading ?? "its top"}": ${found.map(({ shown, times }) => `${shown} ${times}`).join(", ")}`),
  ];
}

describe("the product's own texts", () => {
  it.each(Object.entries(AREAS))("%s hold no refused sign and no pile of weak ones", (_area, paths) => {
    const files = paths.flatMap(textsAt);
    expect(files.length).toBeGreaterThanOrEqual(paths.length);
    expect(files.flatMap((file) => placesIn(file, readFileSync(join(treeRoot, file), "utf-8")))).toEqual([]);
  });

  it("are named by file and heading when they do, so the test above sees what it looks for", () => {
    expect(placesIn("doors.md", "# Doors\n\nIt is worth noting that the door serves as a crucial link, see INSERT_SOURCE_URL.\n\n# Gates\n\nA crucial gate.\n")).toEqual([
      "doors.md: the pattern unfilled-placeholder",
      'doors.md, under "Doors": "crucial" 1, "serves as" 1, "worth noting" 1',
    ]);
  });

  it("name the two steps of keeping something, and not the command agents are refused, in the feature maps", () => {
    for (const map of ["duncan.html", "repo-as-a-graph.html"]) {
      const text = readFileSync(join(treeRoot, "docs", "feature-map", map), "utf-8");
      expect(text).toContain("proposal-save");
      expect(text).not.toContain("apply-proposal");
    }
  });
});
