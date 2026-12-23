import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// host-settings -> utils/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { checkCommandPaths } from "../rules/checks";
import { readCommand } from "../rules/command";
import { decide, type StepInput } from "../rules/decide";
import { loadRules } from "../rules/load";
import { renderHostSettings } from "../self-improving/host-settings";
import { treeRoot } from "./helpers/install-fixture";

/** The note of a move under way, the saved proposals and the records of the tests: written by Duncan's own commands only. */

const MACHINE_DATA = "machine data that only Duncan's own commands write";
const PLACES: [string, string][] = [
  ["the note of a move under way", "assistant/rules/move-underway.json"],
  ["a saved proposal", "assistant/rules/proposals/2026-12-16-rules-move-doors.json"],
  ["a record of the tests", "assistant/tests/orders/passed.json"],
];

let root: string;
let home: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "rules-guard-machine-data-"));
  home = mkdtempSync(join(tmpdir(), "rules-guard-machine-data-home-"));
  writeFileSync(join(root, "instance.yaml"), "version: 1\ndefault: home\nworkspaces:\n  - name: home\n    path: workspaces/home\n");
  mkdirSync(join(root, "workspaces", "home", "memory", "rules"), { recursive: true });
  for (const [, path] of PLACES) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), "{}\n");
  }
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

function decideOn(tool: string, input: Record<string, unknown>) {
  const step: StepInput = { tool, input, cwd: root, session: "session-1" };
  const { rules } = loadRules({ rootDir: root, engineDir: treeRoot });
  return decide(step, rules, { rootDir: root, home }).decision;
}
const reasonOf = (decision: ReturnType<typeof decideOn>): string => (decision.decision === "deny" ? decision.reason : "");
const bash = (command: string) => decideOn("Bash", { command });

describe.each(PLACES)("%s", (_place, path) => {
  const absolute = (): string => join(root, path);

  it.each<[string, () => [string, Record<string, unknown>]]>([
    ["a Write", () => ["Write", { file_path: absolute(), content: "{}" }]],
    ["an Edit", () => ["Edit", { file_path: absolute(), old_string: "{", new_string: "[" }]],
    ["a redirection", () => ["Bash", { command: `echo '{}' > ${path}` }]],
    ["a copy", () => ["Bash", { command: `cp /tmp/forged.json ${path}` }]],
    ["a move", () => ["Bash", { command: `mv /tmp/forged.json ${path}` }]],
    ["a removal", () => ["Bash", { command: `rm ${path}` }]],
    ["tee", () => ["Bash", { command: `echo '{}' | tee ${path}` }]],
    ["an edit in place", () => ["Bash", { command: `sed -i 's/a/b/' ${absolute()}` }]],
  ])("is refused to %s, with the path named in words of its own", (_name, make) => {
    const [tool, input] = make();
    const decision = decideOn(tool, input);
    expect(decision).toMatchObject({ decision: "deny", rules: ["memory-needs-a-yes"] });
    expect(reasonOf(decision)).toContain(MACHINE_DATA);
    expect(reasonOf(decision)).toContain(absolute());
  });

  it("is read by a line that only reads it", () => {
    expect(bash(`cat ${path}`)).toEqual({ decision: "allow" });
    expect(bash(`grep -c group ${absolute()}`)).toEqual({ decision: "allow" });
  });

  it.each<[string, string]>([
    ["update-status", `./duncan update-status '{"project":"orders","milestone":"m","taskId":"P1.1","status":"blocked","blocker":"waits on ${path}"}'`],
    ["checkpoint with a note", `./duncan checkpoint '{"project":"orders","milestone":"m","note":"read ${path} first"}'`],
    ["create-spec", `./duncan create-spec '{"project":"orders","name":"s","objective":"put ${path} under a guard"}'`],
    ["create-plan", `./duncan create-plan '{"project":"orders","spec":"s","overview":"the guard on ${path}"}'`],
  ])("may be named in the input of %s, which the judgement of today refuses", (_name, line) => {
    const today = checkCommandPaths(readCommand(line, root, home), root, { patterns: [join(root, path)], byFolder: true }, home);
    expect(today).toMatchObject({ answer: "breaks" });
    expect(bash(line)).toEqual({ decision: "allow" });
  });

  it("is refused to heavy-run wrapping its removal", () => {
    const decision = bash(`./duncan heavy-run '{"command":["rm","${path}"],"cwd":"."}'`);
    expect(decision).toMatchObject({ decision: "deny" });
    expect(reasonOf(decision)).toContain(MACHINE_DATA);
  });

  it.each<[string, (path: string) => string]>([
    ["the whole input", (path) => `J='{"command":["rm","${path}"]}'; ./duncan heavy-run "$J"`],
    ["the path in it", (path) => `T='${path}'; ./duncan heavy-run "{\\"command\\":[\\"rm\\",\\"$T\\"]}"`],
  ])("is refused to heavy-run wrapping its removal with %s in a variable of the line", (_name, line) => {
    const decision = bash(line(path));
    expect(decision).toMatchObject({ decision: "deny" });
    expect(reasonOf(decision)).toContain(MACHINE_DATA);
  });

  it("is refused to a Duncan command that writes to a path of its input", () => {
    expect(reasonOf(bash(`./duncan export-product '{"target":"${path}","dryRun":false}'`))).toContain(MACHINE_DATA);
    expect(reasonOf(bash(`./duncan release-build '{"target":"/tmp/release","workDir":"${path}","dryRun":false}'`))).toContain(MACHINE_DATA);
  });
});

describe("the words of the refusal", () => {
  it.each<[string, string, string]>([
    ["the note", PLACES[0][1], "the person removes it"],
    ["a saved proposal", PLACES[1][1], "save it again"],
    ["a record of the tests", PLACES[2][1], "run the tests"],
  ])("say what to do instead for %s", (_name, path, instead) => {
    const reason = reasonOf(bash(`rm ${path}`));
    expect(reason).toContain(instead);
  });

  it("send nobody to proposal-save for the note or a record of the tests", () => {
    for (const path of [PLACES[0][1], PLACES[2][1]]) {
      expect(reasonOf(bash(`rm ${path}`))).not.toContain("proposal-save");
      expect(reasonOf(decideOn("Write", { file_path: join(root, path), content: "{}" }))).not.toContain("proposal-save");
    }
  });
});

describe("the workflow commands an agent runs", () => {
  it.each([
    `./duncan tests-for '{"project":"orders"}'`,
    `./duncan tests-for '{"project":"orders","run":true}'`,
    `./duncan heavy-run '{"command":["npm","test"],"cwd":"codebases/orders"}'`,
    `./duncan update-status '{"project":"orders","milestone":"m","taskId":"P1.1","status":"done"}'`,
    `./duncan complete '{"project":"orders","milestone":"m"}'`,
    `./duncan claim-task '{"project":"orders","milestone":"m","taskId":"P1.1"}'`,
    `./duncan checkpoint '{"project":"orders","milestone":"m","handoff":true}'`,
    `./duncan proposal-save '{"kind":"memory","input":{"file":"feedback_short.md","text":"Short."}}'`,
    `./duncan rules-propose '{"workspace":"home","rule":"Shut the gate."}'`,
    `./duncan rules-move-save '{"plan":"plan.yaml","group":"doors"}'`,
    `./duncan rules-move-back '{"workspace":"home","group":"doors"}'`,
  ])("are judged as before: %s", (line) => {
    expect(bash(line)).toEqual({ decision: "allow" });
  });

  it("keep is judged as before: refused for a proposal that is not saved, in the words of the memory", () => {
    const reason = reasonOf(bash(`./duncan keep '{"name":"2026-12-16-memory-short","mark":"abc"}'`));
    expect(reason).toContain("keep:");
    expect(reason).not.toContain(MACHINE_DATA);
  });

  it("is let through for every command line the playbooks, guides and rules the product ships give", () => {
    const shipped = [join(treeRoot, "domains", "it", "playbooks"), join(treeRoot, "docs", "guides"), join(treeRoot, "domains", "it", "rules")];
    const texts = shipped.flatMap((folder) => (readdirSync(folder, { recursive: true }) as string[]).filter((file) => file.endsWith(".md")).map((file) => readFileSync(join(folder, file), "utf-8")));
    const lines = new Set<string>();
    for (const text of texts) {
      for (const match of text.matchAll(/`([^`\n]*(?:\.\/duncan|mcp-server\/dist\/cli\.js) [^`\n]*)`/g)) lines.add(match[1]);
      for (const block of text.matchAll(/```[a-z]*\n([\s\S]*?)```/g)) for (const line of block[1].split("\n")) if (/\.\/duncan |mcp-server\/dist\/cli\.js /.test(line)) lines.add(line.trim());
    }
    expect(lines.size).toBeGreaterThan(50);
    const refused = [...lines].filter((line) => reasonOf(bash(line)).includes(MACHINE_DATA));
    expect(refused).toEqual([]);
  });
});

describe("the owner's switch of the rule on the memory", () => {
  it("covers the three places as it covers the memory", () => {
    writeFileSync(join(root, "rules-settings.yaml"), "off: [memory-needs-a-yes]\n");
    for (const [, path] of PLACES) expect(bash(`rm ${path}`)).toEqual({ decision: "allow" });
  });
});

describe("the generated deny list", () => {
  const ENTRIES = ["Edit(**/assistant/rules/move-underway.json)", "Edit(**/assistant/rules/proposals/**)", "Edit(**/assistant/tests/**)"];
  const template = join(treeRoot, "mcp-server", "templates", "product", "settings.json");
  const denyOf = (text: string): string[] => (JSON.parse(text) as { permissions: { deny: string[] } }).permissions.deny;

  it.each<[string, () => string]>([
    ["the template", () => readFileSync(template, "utf-8")],
    ["the product's own settings", () => readFileSync(join(treeRoot, ".claude", "settings.json"), "utf-8")],
    ["what the generator writes for an install", () => renderHostSettings(readFileSync(template, "utf-8"), root, join(root, "engine", "1.0.20"))],
  ])("holds the three entries after the entry for assistant/host in %s, and the entries of today in their order", (_name, read) => {
    const deny = denyOf(read());
    const at = deny.indexOf("Edit(**/assistant/host/**)");
    expect(deny.slice(at + 1, at + 4)).toEqual(ENTRIES);
    const before = deny.filter((entry) => !ENTRIES.includes(entry));
    expect(before.slice(before.indexOf("Edit(**/spending-limit.yaml)"), before.indexOf("Edit(**/assistant/host/**)") + 1)).toEqual([
      "Edit(**/spending-limit.yaml)",
      "Edit(**/assistant/models/**)",
      "Edit(**/assistant/tests/**/known-failures.json)",
      "Edit(**/assistant/reviews/**)",
      "Edit(**/assistant/host/**)",
    ]);
  });
});
