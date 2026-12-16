import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REPEAT_AFTER_MS } from "../memory/reminder";
import { HOOK_TEXT_LIMIT, calledRules, momentSaying, readCalled, type MomentEvent } from "../rules/moments";
import { RULES_EVENTS_FILE } from "../rules/events";
import { RULES_SETTINGS_FILE } from "../rules/settings";

let root: string;
let stateDir: string;
const NOW = Date.parse("2026-12-16T10:00:00Z");

const rule = (name: string, when: string, line = `The line of ${name}.`): string => `---\nname: ${name}\nrule: ${line}\nlevel: moment\nwhen: ${when}\ngiven-by: operator\ngiven-on: 2026-12-16\n---\n\nWhy ${name} exists.\n`;
const put = (workspace: string, name: string, text: string): void => {
  mkdirSync(join(root, "workspaces", workspace, "memory", "rules"), { recursive: true });
  writeFileSync(join(root, "workspaces", workspace, "memory", "rules", `${name}.md`), text);
};
const context = (session = "s1", agent?: string) => ({ rootDir: root, engineDir: join(root, "engine"), now: NOW, session, stateDir, ...(agent === undefined ? {} : { agent }) });
const names = (event: MomentEvent): string[] => calledRules(event, context()).map((rule) => rule.name);
const edit = (path: string): MomentEvent => ({ tool: "Edit", input: { file_path: join(root, path), old_string: "a", new_string: "b" }, cwd: root });
const read = (path: string): MomentEvent => ({ tool: "Read", input: { file_path: join(root, path) }, cwd: root });
const shell = (command: string, cwd = root): MomentEvent => ({ tool: "Bash", input: { command }, cwd });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "rules-moments-"));
  stateDir = mkdtempSync(join(tmpdir(), "rules-moments-state-"));
  writeFileSync(join(root, "instance.yaml"), "version: 1\ndefault: home\nworkspaces:\n  - name: home\n    path: workspaces/home\n  - name: team\n    path: workspaces/team\n");
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(stateDir, { recursive: true, force: true });
});

describe("each kind of moment", () => {
  beforeEach(() => {
    put("home", "commit-message", rule("commit-message", '{ commands: ["git commit"] }'));
    put("home", "any-npm", rule("any-npm", "{ commands: [npm] }"));
    put("home", "styles-read", rule("styles-read", '{ reads: ["*.scss"] }'));
    put("home", "api-changed", rule("api-changed", '{ changes: ["codebases/orders-api/src/"] }'));
    put("home", "plan-made", rule("plan-made", "{ steps: [create-plan] }"));
    put("home", "release-words", rule("release-words", "{ prompts: [release notes] }"));
  });

  it("a command, by program and subcommand, read for what it does", () => {
    expect(names(shell('git -C codebases/orders-api commit -m "Add billing"'))).toEqual(["commit-message"]);
    expect(names(shell("cd codebases/orders-api && npm test"))).toEqual(["any-npm"]);
    expect(names(shell('echo "git commit" && git log'))).toEqual([]);
  });

  it("a file read and a file changed, by kind and by folder", () => {
    expect(names(read("codebases/orders-api/src/theme.scss"))).toEqual(["styles-read"]);
    expect(names(edit("codebases/orders-api/src/billing.ts"))).toEqual(["api-changed"]);
    expect(names(shell("echo x > codebases/orders-api/src/notes.txt"))).toEqual(["api-changed"]);
    expect(names(read("codebases/orders-api/src/billing.ts"))).toEqual([]);
  });

  it("a step of the workflow, by the command that takes it", () => {
    expect(names(shell(`./duncan create-plan '{"project":"orders-api"}'`))).toEqual(["plan-made"]);
    expect(names(shell(`./duncan claim-task '{"project":"orders-api"}'`))).toEqual([]);
  });

  it("whole words of a prompt", () => {
    expect(names({ prompt: "Write the Release Notes now" })).toEqual(["release-words"]);
    expect(names({ prompt: "the releases noted" })).toEqual([]);
  });
});

describe("a rule on interface work", () => {
  beforeEach(() => {
    put("home", "page-copy", rule("page-copy", '{ reads: ["*.html"], changes: ["*.html", "*.lang.ts"] }', "Read a page's copy as prose before it ships."));
  });

  it("is called when a page's file is edited or read for a change", () => {
    expect(names(edit("codebases/orders-api/src/app/billing.page.html"))).toEqual(["page-copy"]);
    expect(names(read("codebases/orders-api/src/app/billing.page.html"))).toEqual(["page-copy"]);
    expect(names(edit("codebases/orders-api/src/app/billing.lang.ts"))).toEqual(["page-copy"]);
  });

  it("is not called when its subject is mentioned in passing", () => {
    expect(names({ prompt: "the billing page looks fine, now fix the api" })).toEqual([]);
    expect(names(shell('grep -rn "page" codebases/orders-api/src'))).toEqual([]);
  });
});

describe("a rule narrowed to a project", () => {
  beforeEach(() => {
    put("home", "orders-tests", rule("orders-tests", "{ commands: [npm], projects: [orders-api] }"));
    put("home", "home-notes", rule("home-notes", '{ changes: ["*.md"], workspaces: [home] }'));
  });

  it("is called in the project and its workspace, and not outside", () => {
    expect(names(shell("npm test", join(root, "codebases", "orders-api")))).toEqual(["orders-tests"]);
    expect(names(shell("npm test", join(root, "codebases", "billing")))).toEqual([]);
    expect(names(edit("workspaces/home/projects/orders-api/notes.md"))).toEqual(["home-notes"]);
    expect(names(edit("workspaces/team/projects/orders-api/notes.md"))).toEqual([]);
  });

  it("comes before one called more widely, and a step before a word", () => {
    put("home", "any-npm", rule("any-npm", "{ commands: [npm] }"));
    put("home", "word-npm", rule("word-npm", "{ prompts: [npm] }"));
    expect(names(shell("npm test", join(root, "codebases", "orders-api")))).toEqual(["orders-tests", "any-npm"]);
  });
});

describe("every rule that applies is accounted for", () => {
  it("whole lines while they fit, the rest by name and file", () => {
    const line = (number: number): string => `Rule ${number} of the billing work, said whole, ${"keep the orders notes beside the code ".repeat(4).trim()}`;
    for (let number = 0; number < 120; number += 1) put(number % 2 === 0 ? "home" : "team", `rule-${String(number).padStart(3, "0")}`, rule(`rule-${String(number).padStart(3, "0")}`, "{ prompts: [deploy] }", line(number)));
    const answer = momentSaying({ prompt: "deploy it" }, context());
    expect(answer.said.length).toBeGreaterThan(10);
    expect(answer.named.length).toBeGreaterThan(0);
    expect(answer.said.length + answer.named.length).toBe(120);
    expect(answer.text.length).toBeLessThanOrEqual(HOOK_TEXT_LIMIT);
    for (const named of answer.named) expect(answer.text).toContain(`- ${named.name} (${named.file})`);
  });

  it("with several hundred rules called at once, names what fits, ends with how many more and the command that lists them all, and keeps that list", () => {
    for (let number = 0; number < 600; number += 1) put("home", `page-rule-${String(number).padStart(3, "0")}`, rule(`page-rule-${String(number).padStart(3, "0")}`, '{ changes: ["*.html"] }'));
    const answer = momentSaying(edit("codebases/orders-api/src/billing.html"), context("s1", "agent-2"));
    expect(answer.text.length).toBeLessThanOrEqual(HOOK_TEXT_LIMIT);
    expect(answer.unnamed.length).toBeGreaterThan(0);
    expect(answer.said.length + answer.named.length + answer.unnamed.length).toBe(600);
    const last = answer.text.split("\n").at(-1) as string;
    expect(last).toBe(`${answer.unnamed.length} more rules apply here than this message can name. List every rule this step calls, with its line and file, and read them before you go on: ./duncan rules-called '{"listener":"s1-agent-2"}'`);
    for (const named of answer.named) expect(answer.text).toContain(`- ${named.name} (${named.file})`);
    expect(readCalled(root, "s1-agent-2")?.rules.map((called) => called.name)).toEqual([...answer.said, ...answer.named, ...answer.unnamed].map((called) => called.name));
    const said = readFileSync(join(root, RULES_EVENTS_FILE), "utf-8").trim().split("\n");
    expect(said).toHaveLength(answer.said.length + answer.named.length);
    // The rules not named are not taken as heard, so the next step names them.
    const next = momentSaying(edit("codebases/orders-api/src/orders.html"), context("s1", "agent-2"));
    expect(next.said.length + next.named.length + next.unnamed.length).toBe(answer.unnamed.length);
  });

  it("keeps no list when every rule was said or named", () => {
    put("home", "page-rule", rule("page-rule", '{ changes: ["*.html"] }'));
    expect(momentSaying(edit("codebases/orders-api/src/billing.html"), context()).unnamed).toEqual([]);
    expect(readCalled(root, "s1")).toBeNull();
  });

  it("leaves out a rule that is off, and a rule file at fault silences no other", () => {
    put("home", "plain-copy", rule("plain-copy", "{ prompts: [copy] }"));
    put("home", "copy-review", rule("copy-review", "{ prompts: [copy] }"));
    put("home", "broken", "---\nname: broken\nlevel: moment\n---\n\nNo rule line.\n");
    writeFileSync(join(root, RULES_SETTINGS_FILE), "off: [plain-copy]\n");
    expect(names({ prompt: "check the copy" })).toEqual(["copy-review"]);
  });

  it("holds a memory file of today among them, by its patterns and words", () => {
    mkdirSync(join(root, "workspaces", "home", "memory"), { recursive: true });
    writeFileSync(join(root, "workspaces", "home", "memory", "topic_heavy.md"), '---\nname: topic-heavy\nmetadata:\n  rule: "One heavy job at a time."\n  triggers:\n    commands: ["\\\\bjest\\\\b", "[unclosed"]\n    prompts: [gate]\n---\n\nBody.\n');
    expect(names(shell("npx jest src"))).toEqual(["topic_heavy"]);
    expect(names({ prompt: "run the gate" })).toEqual(["topic_heavy"]);
  });
});

describe("how often", () => {
  beforeEach(() => {
    put("home", "copy-review", rule("copy-review", "{ prompts: [copy] }"));
  });

  it("says a rule again only after the reminders' time, for a session", () => {
    expect(momentSaying({ prompt: "copy" }, context()).said).toHaveLength(1);
    expect(momentSaying({ prompt: "copy" }, { ...context(), now: NOW + 60_000 }).text).toBe("");
    expect(momentSaying({ prompt: "copy" }, { ...context(), now: NOW + REPEAT_AFTER_MS }).said).toHaveLength(1);
  });

  it("counts each subagent apart, since it has heard nothing", () => {
    expect(momentSaying({ prompt: "copy" }, context("s1")).said).toHaveLength(1);
    expect(momentSaying({ prompt: "copy" }, context("s1", "agent-1")).said).toHaveLength(1);
    expect(momentSaying({ prompt: "copy" }, context("s1", "agent-2")).said).toHaveLength(1);
    expect(momentSaying({ prompt: "copy" }, context("s1", "agent-1")).text).toBe("");
  });
});
