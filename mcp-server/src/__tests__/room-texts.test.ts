import { readFileSync } from "node:fs";
import { join } from "node:path";

/** The skills that catch up, wrap up, report and plan a meeting read the page where a project has one. */

const shipped = join(__dirname, "..", "..", "..");
const read = (...path: string[]): string => readFileSync(join(shipped, ...path), "utf-8");
const skill = (name: string): string => read("domains", "it", "playbooks", name, "SKILL.md");

describe.each(["catchup", "wrap-up", "meeting-prep", "report"])("the skill %s", (name) => {
  it("reads the page and the open items where there is one, and asks for the past with find", () => {
    const text = skill(name);
    for (const word of ["now.md", "todos.md", "history/", "find '{", "without `now.md`"]) expect(text).toContain(word);
  });
});

describe("the wrap-up", () => {
  it("writes the page over and says what left it", () => {
    for (const word of ["written over", "what left", "later.md", "history-move", "6,000", "12,000"]) expect(skill("wrap-up")).toContain(word);
  });
});

describe("the rules and the start page", () => {
  it("say that code holds the list of open items", () => {
    expect(read("domains", "it", "agent-rules.md")).toMatch(/`todos\.md` holds open work only \(with `now\.md`, code holds its size\)/);
  });

  it("name the page in the source of the start page", () => {
    expect(read("domains", "it", "init-source.md")).toContain("`now.md`");
  });
});

describe("the guide on the first move", () => {
  it("gives the four judgements, what counts as shown, the order of what the person sees and that nothing is written before a yes", () => {
    const guide = read("docs", "guides", "room-to-grow.md");
    for (const word of ["**open**", "**later**", "**done**", "**given up**", "history-move", "Before the yes", "read at that moment", "later.md", "now.md"]) expect(guide).toContain(word);
  });
});

describe.each(["changelog", "lead-report", "weekly-review", "standup", "growth", "document"])("the skill %s, which reads closings", (name) => {
  it("looks for those that left summary.md too", () => {
    expect(skill(name)).toContain("history/YYYY-MM.md");
  });
});

describe.each([".gitignore", join("mcp-server", "templates", "product", "gitignore")])("%s", (name) => {
  it("keeps what leaves the todos as private as they are", () => {
    const lines = read(name).split("\n");
    for (const line of ["**/projects/*/todos.md", "**/projects/*/history/", "**/projects/*/later.md", "**/projects/*/now.md"]) expect(lines).toContain(line);
  });
});
