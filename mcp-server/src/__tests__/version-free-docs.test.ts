import { readFileSync } from "node:fs";
import { join } from "node:path";
import { installReading } from "../self-improving/paths";

/** The texts say how a note names a file of the engine, in the words the init files use. */

const repository = join(__dirname, "..", "..", "..");
const read = (path: string): string => readFileSync(join(repository, path), "utf-8");
const FORM = "`engine/domains/it/agent-rules.md`";

it.each(["mcp-server/TOOLS.md", "docs/guides/upgrading.md"])("%s gives the form and says that it means the folder in use", (path) => {
  const line = read(path).split("\n").find((each) => each.includes(FORM) && /with no version|takes the version out/.test(each));
  expect({ path, says: line?.includes("in the engine folder in use") }).toEqual({ path, says: true });
});

it("the agents' rules say it where they speak of writing a note", () => {
  expect(read("domains/it/agent-rules.md").split("\n").find((line) => line.startsWith("- **Writing:**"))).toContain("as `engine/{path}`, without its version");
});

it("the command's help and the upgrade playbook name it", () => {
  expect(read("mcp-server/src/cli.ts")).toMatch(/^ {2}engine-paths .*without the version, as engine\/\{path\}/m);
  expect(read("domains/it/playbooks/upgrade/SKILL.md")).toContain("in a note one with no version");
});

it("the reference names each place that keeps a version", () => {
  const entry = read("mcp-server/TOOLS.md").split("\n## ").find((each) => each.startsWith("engine-paths\n")) ?? "";
  for (const kept of ["behind an at sign", "the target of a link", "after a program", "inside a code block", "from the machine's root", "every agent file", "not markdown"]) expect({ kept, named: entry.includes(kept) }).toEqual({ kept, named: true });
});

it("an agent in an install is told the folder a path without a version lies in", () => {
  expect(installReading("engine/2.0.0")).toContain("lie under `engine/2.0.0/`. A path `engine/...` with no version, as notes give it, lies there too.");
});
