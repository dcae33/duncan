// page -> self-improving/metadata -> utils/files -> config (import.meta); mocked so the suite loads.
jest.mock("../config.js", () => ({ config: {} }));

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CONNECTIONS_MAX, CONNECTION_HOW_MAX, parsePage } from "../knowledge/page";

/** The texts a person or an agent reads say what a page's connected projects are and what they tell. */

const repoRoot = join(__dirname, "..", "..", "..");
const read = (...segments: string[]): string => readFileSync(join(repoRoot, ...segments), "utf-8");

const guide = read("docs", "guides", "knowledge-base.md");
const section = guide.slice(guide.indexOf("## Connected projects"), guide.indexOf("## Page sections"));
const playbook = read("domains", "it", "playbooks", "knowledge", "SKILL.md");
const tools = read("mcp-server", "TOOLS.md");

describe("the guide on the knowledge base", () => {
  it("states the field with its limits", () => {
    expect(guide).toContain("| `connects` | no |");
    expect(section).toContain(`at most ${CONNECTION_HOW_MAX} characters`);
    expect(section).toContain(`at most ${CONNECTIONS_MAX} entries`);
  });

  it("says when a connection is worth writing and when a link is enough", () => {
    expect(section).toContain("Write a connection when");
    expect(section).toContain("A link is enough when");
  });

  it("says that the name is told, and what happens to a private project", () => {
    expect(section).toContain("The name of the project is itself told to whoever reads the page");
    expect(section).toContain("may be synced");
    expect(section).toContain("never leaves");
    expect(section).toContain("stays written in the file");
  });

  it("shows an example the page format reads without a problem", () => {
    const example = /```yaml\n(connects:[\s\S]*?)```/.exec(section)![1];
    const { page } = parsePage(`---\ntopic: uploads\ntitle: Uploads\n${example}---\n`, "uploads");
    expect(page.connects?.length).toBeGreaterThan(0);
  });
});

describe("the steward and the command reference", () => {
  it("tell the steward when to write a connection and what it tells", () => {
    expect(playbook).toContain("`connects`");
    expect(playbook).toContain("never leaves");
  });

  it("give the field of a proposal, that it replaces the list, and what the search and the graph answer", () => {
    expect(tools).toContain("takes the place of the list");
    expect(tools).toContain("connects?: [{ project, how }]");
    expect(tools).toContain("`connects` (topic to");
  });
});
