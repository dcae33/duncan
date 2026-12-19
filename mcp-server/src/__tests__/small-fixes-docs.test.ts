import { readFileSync } from "node:fs";
import { join } from "node:path";

/** The guides, the reference, the agents' rules and the playbook say what the product does after the small fixes of the workflow. */

const repo = join(__dirname, "..", "..", "..");
const read = (path: string): string => readFileSync(join(repo, path), "utf-8");

/** The cells of the row of a markdown table whose first cell holds the label, without the label. */
function rowCells(text: string, label: string): string[] {
  const row = text.split("\n").find((line) => line.startsWith("|") && line.split("|")[1]?.includes(label));
  if (!row) throw new Error(`no row ${label}`);
  return row.split("|").slice(2, -1).map((cell) => cell.trim());
}

describe("the guide on standard and driver", () => {
  const guide = read("docs/guides/standard-vs-driver.md");

  it("gives invariants to no column alone: both cells of the row name them and say who runs them and when", () => {
    const [standard, driver] = rowCells(guide, "**Invariants**");
    for (const cell of [standard, driver]) expect(cell).toMatch(/invariant|the same/i);
    expect(standard).toMatch(/invariants/i);
    const row = `${standard} ${driver}`;
    expect(row).toMatch(/every plan that declares them/);
    expect(row).toContain("`claim-task`");
    expect(row).toContain("`complete`");
    expect(driver).not.toMatch(/^Plus\b/);
  });

  it("says that invariants hold at any posture, and lists them no more among the additions of driver", () => {
    expect(guide).toMatch(/invariants[^.]*hold for every plan that declares them, at any posture/i);
    const last = guide.trimEnd().split("\n\n").pop() as string;
    expect(last).not.toMatch(/invariant/i);
  });
});

describe("the mental map's hard rule on databases", () => {
  const map = read("docs/repo-mental-map.md");
  const line = map.split("\n").find((text) => text.startsWith("- ") && /databases/.test(text) && /migrate/.test(text)) ?? "";

  it("says what AGENTS.md says: the operator's approval, the dry run first, and the real run on his yes", () => {
    expect(line).toMatch(/approval/);
    expect(line).toMatch(/dry run/);
    expect(line).toMatch(/operator's yes/);
    expect(read("AGENTS.md")).toMatch(/dry run[^.]*;[^.]*operator's yes/);
  });
});

/** The text of a part of a markdown file, from its heading to the next heading of the same level. */
function part(text: string, heading: string): string {
  const level = heading.split(" ")[0];
  const start = text.indexOf(`\n${heading}\n`);
  if (start < 0) throw new Error(`no ${heading}`);
  const end = text.indexOf(`\n${level} `, start + heading.length + 2);
  return text.slice(start, end < 0 ? undefined : end);
}

describe("the reference of the commands", () => {
  const tools = read("mcp-server/TOOLS.md");

  it("gives postureGuide in the answer of claim-task, its four parts, when it comes and what a guide that cannot be read gives", () => {
    const entry = part(tools, "## claim-task");
    for (const word of ["`postureGuide`", "`level`", "`from`", "`path`", "`text`", "`fault`", "`autopilot`", "`review`", "`driver`", "project.md"]) expect(entry).toContain(word);
  });

  it("says what the close says of its reader: the three findings, and that nothing is refused", () => {
    const entry = part(tools, "## complete");
    for (const word of ["`readerComparison`", "`builder`", "`other`", "`not-compared`", "`claimed`", "`reason`", "`sentence`", "refuses nothing"]) expect(entry).toContain(word);
  });

  it("gives engine-paths its text, leave, the bare folder name and the two more kinds of record", () => {
    const entry = part(tools, "## engine-paths");
    for (const word of ["`text`", "`leave`", "200 characters", "it names the engine folder and not a file in it", "the person left it", "`research`", "a date"]) expect(entry).toContain(word);
  });

  it("gives found-later its second form with work and the figure withoutTask", () => {
    const entry = part(tools, "## found-later");
    for (const word of ["`work`", "120 characters", "`withoutTask`", "without a task"]) expect(entry).toContain(word);
  });
});

describe("the posture guide with the claim", () => {
  it("is no longer opened by the agent before a claim: the agents' rules say it comes with the claim, and keep the duty for a posture said in the middle of the work", () => {
    const rules = part(read("domains/it/agent-rules.md"), "## Control Posture");
    expect(rules).not.toMatch(/read the guide `domains\/it\/control-posture\.md` before/);
    expect(rules).toContain("comes with the claim");
    expect(rules).toContain("in the middle of the work");
  });

  it("is said by the guide itself to come with the claim, in its opening", () => {
    const opening = read("domains/it/control-posture.md").split("\n## ")[0];
    expect(opening).toContain("comes with the claim");
    expect(opening).not.toContain("Read it before the first task of such a plan");
  });
});

describe("the wrap-up playbook and the guide on working by proof", () => {
  it("say what the close now tells of the reader", () => {
    const step = part(read("domains/it/playbooks/wrap-up/SKILL.md"), "### 3a. Before a Plan Closes: Someone Else Reads the Proofs");
    for (const word of ["claimed", "not compared", "refuses nothing"]) expect(step).toContain(word);
  });

  it("name the second form of found-later", () => {
    const guide = read("docs/guides/working-by-proof.md");
    expect(guide).toContain("`work`");
    expect(guide).toMatch(/found-later[^\n]*`work`|`work`[^\n]*found-later/);
  });
});
