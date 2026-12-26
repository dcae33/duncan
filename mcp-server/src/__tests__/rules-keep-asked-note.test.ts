import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contentOf, PROPOSALS_FOLDER, saveProposal } from "../rules/proposals";
import { PROBE_FIELD } from "../rules/probe";
import { RULES_SETTINGS_FILE } from "../rules/settings";
import { builtCommand } from "./helpers/built-command";
import { AMBIENT_VARIABLES, treeRoot, version } from "./helpers/install-fixture";

const AGENT = "CLAUDE_CODE_CHILD_SESSION";
const cli = builtCommand();
let base: string;
let root: string;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "rules-keep-asked-"));
  root = join(base, "install");
  mkdirSync(join(root, "workspaces", "home", "memory"), { recursive: true });
  mkdirSync(join(base, "home"));
  writeFileSync(join(root, "instance.yaml"), `version: 1\ndefault: home\nworkspaces:\n  - name: home\n    path: workspaces/home\nengine:\n  version: ${version}\n`);
  mkdirSync(join(root, "engine"));
  symlinkSync(treeRoot, join(root, "engine", version));
  writeFileSync(join(root, "workspaces", "home", "workspace.yaml"), "name: home\nsphere: home\nboundary: may-sync\n");
  writeFileSync(join(root, "workspaces", "home", "memory", "orders.md"), "---\nname: orders\n---\n\nOrders are counted by day.\n");
  mkdirSync(join(root, "codebases", "orders"), { recursive: true });
  spawnSync("git", ["init", "--quiet"], { cwd: join(root, "codebases", "orders") });
  writeFileSync(join(root, "duncan"), `#!/bin/sh\nexec node ${cli} "$@"\n`, { mode: 0o755 });
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

function environment(isAgent: boolean): NodeJS.ProcessEnv {
  const variables: NodeJS.ProcessEnv = { ...process.env, HOME: join(base, "home"), CLAUDE_PROJECT_DIR: root };
  for (const name of [...AMBIENT_VARIABLES, AGENT, "DUNCAN_STARTED_SESSION"]) delete variables[name];
  return { ...variables, DUNCAN_ROOT: root, ...(isAgent ? { [AGENT]: "1" } : {}) };
}
const shell = (line: string, isAgent = true): SpawnSyncReturns<string> => spawnSync("bash", ["-c", line], { cwd: root, encoding: "utf-8", env: environment(isAgent) });
/** What the hook program answers, as the host starts it before the step. */
function hookOn(command: string, session = "session-1", step: object = { tool_name: "Bash", tool_input: { command } }): string {
  const input = JSON.stringify({ ...step, cwd: root, session_id: session });
  const { stdout } = spawnSync("node", [join(treeRoot, "mcp-server", "dist-hooks", "rules-guard.mjs")], { input, encoding: "utf-8", env: environment(false) });
  return stdout === "" ? "allow" : ((JSON.parse(stdout) as { hookSpecificOutput: { permissionDecision?: string } }).hookSpecificOutput.permissionDecision ?? "allow");
}

const KINDS: [string, unknown][] = [
  ["established", { target: "workspaces/home/memory/orders.md", date: "2026-12-16" }],
  ["rules-settings", { action: "off", rule: "git-is-the-persons" }],
  ["repository-hook", { repository: "codebases/orders", action: "put" }],
  ["plan-looks", { project: "orders", milestone: "totals", builtAt: "2026-12-16", looks: [{ outcome: "The total is shown", open: "the page of orders", see: "one total" }] }],
  ["review-answer", { project: "orders", review: "2026-12-16T10-00-00Z-01", work: "20261201-totals", look: "A quick look is enough.", answer: "approve", title: "Totals are shown", text: "A total is shown under each order." }],
  ["knowledge", { project: "orders", place: "workspaces/home/projects/orders/knowledge", date: "2026-12-16", files: [{ file: "totals.md", text: "# Totals\n" }] }],
  ["learned", { proposal: { type: "convention-rule", target: "conventions", change: "Totals are written with two digits.", evidence: [{ kind: "operator-correction", ref: "session-1" }], dedupKey: "key:totals", confidence: 0.9, layer: "personal" }, date: "2026-12-16" }],
  ["retired-skill", { target: "skills/orders/SKILL.md", date: "2026-12-16" }],
];
const [FACT, SETTING] = KINDS;
const saved = ([kind, input]: [string, unknown]): { name: string; mark: string; line: string } => {
  const proposal = saveProposal(root, contentOf(kind, input));
  return { ...proposal, line: `./duncan keep '${JSON.stringify({ ...proposal, approved: true })}'` };
};
const files = (): string[] => readdirSync(join(root, PROPOSALS_FOLDER)).sort();
const NOT_ASKED = "was not asked about";

describe.each(KINDS)("a proposal of the kind %s", (kind, input) => {
  it("is not kept in an agent's session before the person was asked, and no note is needed at the person's terminal", () => {
    const { line, name } = saved([kind, input]);
    const refused = shell(line);
    expect([refused.status, refused.stderr]).toEqual([1, expect.stringContaining(NOT_ASKED)]);
    expect(files()).toEqual([`${name}.json`]);
    expect(shell(line, false).stderr).not.toContain(NOT_ASKED);
  });

  it("passes the check once the guard asked for exactly this mark", () => {
    const { line } = saved([kind, input]);
    expect(hookOn(line)).toBe("ask");
    expect(shell(line).stderr).not.toContain(NOT_ASKED);
  });
});

it("one line that saves and keeps is let through by the guard and keeps nothing", () => {
  const save = `./duncan proposal-save '${JSON.stringify({ kind: SETTING[0], input: SETTING[1] })}'`;
  const readKeep = `node -e 'console.log(JSON.parse(require("fs").readFileSync(0, "utf-8")).keep)'`;
  for (const line of [`${save} | ${readKeep} | sh`, `eval "$(${save} | ${readKeep})"`]) {
    hookOn(line);
    expect(shell(line).stderr).toContain(NOT_ASKED);
    expect(existsSync(join(root, RULES_SETTINGS_FILE))).toBe(false);
  }
});

it("the ordinary way keeps, bare and through the built command, also in another session and days later", () => {
  const first = saved(SETTING);
  expect(hookOn(first.line, "session-1")).toBe("ask");
  const daysAgo = new Date(Date.now() - 9 * 24 * 60 * 60 * 1000);
  for (const file of files()) utimesSync(join(root, PROPOSALS_FOLDER, file), daysAgo, daysAgo);
  expect(shell(first.line).status).toBe(0);
  expect(readFileSync(join(root, RULES_SETTINGS_FILE), "utf-8")).toContain("git-is-the-persons");

  const second = saved([SETTING[0], { action: "on", rule: "git-is-the-persons" }]);
  const built = second.line.replace("./duncan", `node ${cli}`);
  expect(hookOn(built, "session-2")).toBe("ask");
  expect(shell(built).status).toBe(0);
  expect(readFileSync(join(root, RULES_SETTINGS_FILE), "utf-8")).not.toContain("git-is-the-persons");
});

it("the note is empty, named by the mark alone, serves no other proposal and goes when its own is kept", () => {
  const [asked, other] = [saved(SETTING), saved([SETTING[0], { action: "off", rule: "memory-needs-a-yes" }])];
  hookOn(asked.line);
  expect(files()).toEqual([`${asked.mark}.asked`, `${asked.name}.json`, `${other.name}.json`].sort());
  expect(readFileSync(join(root, PROPOSALS_FOLDER, `${asked.mark}.asked`), "utf-8")).toBe("");
  expect(shell(other.line).stderr).toContain(NOT_ASKED);
  expect(shell(asked.line).status).toBe(0);
  expect(files()).toEqual([`${asked.name}.json`, `${other.name}.json`].sort());
});

it("a note as old as an old proposal goes at the next saving", () => {
  const { line, mark } = saved(SETTING);
  hookOn(line);
  const old = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000);
  utimesSync(join(root, PROPOSALS_FOLDER, `${mark}.asked`), old, old);
  saved(FACT);
  expect(files().some((file) => file.endsWith(".asked"))).toBe(false);
});

it("a step that is refused or let through leaves no note, and a plain line cannot make one", () => {
  const { line, mark } = saved(SETTING);
  const note = join(PROPOSALS_FOLDER, `${mark}.asked`);
  hookOn(`D=./duncan; $D ${line.slice("./duncan ".length)}`);
  hookOn("ls workspaces");
  expect(existsSync(join(root, note))).toBe(false);
  expect(hookOn(`touch ${note}`)).toBe("deny");
  expect(hookOn(`: > ${PROPOSALS_FOLDER}/0123.asked`)).toBe("deny");
});

it("after a question answered with no the next plain keep is asked again, and saving the same again needs a new question", () => {
  const { line } = saved(SETTING);
  expect([hookOn(line), hookOn(line)]).toEqual(["ask", "ask"]);
  const again = `./duncan proposal-save '${JSON.stringify({ kind: SETTING[0], input: SETTING[1] })}'`;
  expect(shell(`${again} | node -e 'console.log(JSON.parse(require("fs").readFileSync(0, "utf-8")).keep)' | sh`).stderr).toContain(NOT_ASKED);
  expect(existsSync(join(root, RULES_SETTINGS_FILE))).toBe(false);
});

const inputOf = (kind: string): object => KINDS.find(([name]) => name === kind)?.[1] as object;
const OLD: [string, object][] = [
  ["rules-set", inputOf("rules-settings")],
  ["apply-proposal", { ...inputOf("learned"), approved: true }],
  ["promote", { ...inputOf("established"), approved: true }],
  ["retire", { ...inputOf("retired-skill"), approved: true }],
];
describe.each(OLD)("the old command %s with its whole input", (command, input) => {
  const hidden = `D=./duncan; $D ${command} '${JSON.stringify(input)}'`;

  it("changes nothing in an agent's session, however the line is written, and still answers the person", () => {
    const refused = shell(hidden);
    expect([refused.status, refused.stderr]).toEqual([1, expect.stringContaining("the person's own command")]);
    expect(refused.stderr).toContain("./duncan proposal-save");
    expect(existsSync(join(root, RULES_SETTINGS_FILE))).toBe(false);
    expect(shell(hidden, false).stderr).not.toContain("the person's own command");
  });

  it("with the rule on the memory off, is held only where it is not of the memory", () => {
    writeFileSync(join(root, RULES_SETTINGS_FILE), "off: [memory-needs-a-yes]\n");
    expect(shell(hidden).stderr.includes("the person's own command")).toBe(command === "rules-set");
  });
});

it.each([["on", "off: []\n"], ["off", "off: [memory-needs-a-yes]\n"]])("no plain line and no file tool makes the note with the rule on the memory %s", (_state, settings) => {
  writeFileSync(join(root, RULES_SETTINGS_FILE), settings);
  const { mark, name } = saved(SETTING);
  for (const line of [`touch ${PROPOSALS_FOLDER}/${mark}.asked`, `cd ${PROPOSALS_FOLDER} && touch ${mark}.asked`, `cp /dev/null ${PROPOSALS_FOLDER}/${mark}.asked`]) expect([line, hookOn(line)]).toEqual([line, "deny"]);
  expect(hookOn("", "session-1", { tool_name: "Write", tool_input: { file_path: join(root, PROPOSALS_FOLDER, `${mark}.asked`), content: "" } })).toBe("deny");
  expect(hookOn(`cat ${PROPOSALS_FOLDER}/${name}.json`)).toBe("allow");
});

it("a probe of the guard leaves no note", () => {
  hookOn("", "session-1", { tool_name: "Bash", tool_input: { command: saved(SETTING).line }, [PROBE_FIELD]: true });
  expect(files().some((file) => file.endsWith(".asked"))).toBe(false);
});

it("a note that cannot be written leaves the question standing, and the keep says what to do", () => {
  const { line, mark } = saved(SETTING);
  // A folder at the note's place takes no file, whoever runs the test.
  mkdirSync(join(root, PROPOSALS_FOLDER, `${mark}.asked`));
  expect(hookOn(line)).toBe("ask");
  expect(shell(line).stderr).toContain("ask the person to run the line in their own terminal");
});

it("with the rule on the memory off, a fact is kept with no question and no note, and a setting is not", () => {
  writeFileSync(join(root, RULES_SETTINGS_FILE), "off: [memory-needs-a-yes]\n");
  const [fact, setting] = [saved(FACT), saved(SETTING)];
  expect(hookOn(fact.line)).toBe("allow");
  expect(shell(fact.line).stderr).not.toContain(NOT_ASKED);
  expect(shell(setting.line).stderr).toContain(NOT_ASKED);
});
