import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseTestMap } from "../tests-for/map";

const repoRoot = join(__dirname, "..", "..", "..");
const read = (...segments: string[]): string => readFileSync(join(repoRoot, ...segments), "utf-8");

describe("the rule agents follow", () => {
  const rules = read("domains", "it", "agent-rules.md");
  const rule = rules.split("\n").find((line) => line.startsWith("- **Run the tests of what you changed with `tests-for`.**")) ?? "";
  const heavyAt = rules.indexOf("- **Heavy jobs run only through `heavy-run`.**");

  it("sits beside the rule that heavy jobs run through heavy-run", () => {
    expect(rule).not.toBe("");
    const ruleAt = rules.indexOf(rule);
    expect(ruleAt).toBeGreaterThan(heavyAt);
    expect(rules.slice(heavyAt, ruleAt).split("\n").filter((line) => line.startsWith("- "))).toHaveLength(1);
  });

  it("says in plain words when it applies", () => {
    expect(rule).toContain("run the tests");
    expect(rule).toContain("test this");
    expect(rule).toContain("green");
  });

  it("says the change is tested with the command while work goes on, through heavy-run and remembered", () => {
    expect(rule).toContain("tests-for");
    expect(rule).toContain("after every change while work goes on");
    expect(rule).toContain("`heavy-run`");
    expect(rule).toContain("runs none");
  });

  it("says Duncan checks a task when it closes, with the tests of the change, and what does not hold it", () => {
    expect(rule).toContain("Duncan checks a task when it closes");
    expect(rule).toContain("verify command and then the tests of the change");
    expect(rule).toContain("refuses the close while either fails");
    expect(rule).toContain("flaky, or already broken before the task, does not hold the task");
  });

  it("says the whole suite runs once at the end of a plan that changes code, after the review and its fixes, and every night, and not again on files unchanged since it passed", () => {
    expect(rule).toContain("`complete` runs the whole suite of the codebase once for a plan that changes code");
    expect(rule).toContain("after the review and its fixes");
    expect(rule).toContain("every night");
    expect(rule).toContain("not repeated on files that have not changed since it passed");
  });

  it("no longer runs the whole suite only before a release", () => {
    expect(rule).not.toContain("before a release");
  });

  it("says a close is run when the change is at rest, in one sentence", () => {
    expect(rule).toContain("Run a close when the change is at rest, since a file changed while it runs keeps it open.");
  });

  it("holds no emphasis", () => {
    expect(rule).not.toMatch(/\b(IMPORTANT|MUST|NEVER|ALWAYS)\b/);
  });

  it("keeps the plan's task naming its tests, and names the tests by hand where the command has nothing to go by", () => {
    expect(rule).toContain("A plan's task still names the tests that prove it");
    expect(rule).toContain("name the tests by hand");
  });

  it("sends a missed test to the project's map", () => {
    expect(rule).toContain("missed");
    expect(rule).toContain("test-map.yaml");
  });

  it("holds no dash that machines write", () => {
    expect(rule).not.toContain("\u2014");
  });
});

describe("the plan review", () => {
  const playbook = read("domains", "it", "playbooks", "plan-review", "SKILL.md");

  it("makes a task whose check is the whole suite a finding unless it is the plan's last", () => {
    expect(playbook).toContain("A task whose `verify` runs the whole suite is a finding unless it is the plan's last task");
  });
});

describe("the guide to testing what you changed", () => {
  const guide = read("docs", "guides", "targeted-tests.md");

  it.each([
    ["what the command does", "## What it does"],
    ["how to read an answer", "## Reading an answer"],
    ["how to write a map", "## Writing a map"],
    ["when the whole suite runs", "## When the whole suite runs"],
    ["what a miss is", "## A miss"],
    ["what it does not do", "## What it does not do"],
  ])("holds %s", (_name, heading) => {
    expect(guide).toContain(heading);
  });

  it("shows a map with an invented project, whose example is a valid map", () => {
    const example = /```yaml\n([\s\S]*?)```/.exec(guide)?.[1] ?? "";
    expect(example).toContain("repositories:");
    expect(parseTestMap(example).repositories[0]).toMatchObject({ path: "shop/api", build: ["npm", "run", "build"] });
  });

  it("names every reason a test is picked and every status of an answer", () => {
    for (const word of ["`changed`", "`imports <file>`", "`names <file>`", "`map line <n>`"]) expect(guide).toContain(word);
    for (const status of ["picked", "whole", "nothing-to-run", "nothing-changed", "unsupported", "again"]) expect(guide).toContain(`\`${status}\``);
  });

  it("says the tests run without the hook's variables whichever door starts them, and what that means for a test that starts a hook", () => {
    expect(guide).toContain("The jobs run without the variables a host's hook and Duncan's own hooks add (`CLAUDE_PROJECT_DIR`, `DUNCAN_ROOT` and `DUNCAN_STARTED_SESSION`), whether a person, a close or a hook started them");
    expect(guide).toContain("A test that starts a hook entry or the built command therefore gets the same result from every door");
  });

  it("says when the whole suite is picked, and that it is not repeated on files unchanged since it passed", () => {
    for (const cause of ["`shared`", "more than half", "`\"all\":true`"]) expect(guide).toContain(cause);
    expect(guide).toContain("not repeated on files that have not changed since it passed");
  });

  it("holds no dash that machines write", () => {
    expect(guide).not.toContain("\u2014");
  });

  it("is linked from the list of guides", () => {
    const docs = read("docs", "README.md");
    expect(docs).toContain("targeted-tests.md");
    expect(docs.indexOf("targeted-tests.md")).toBeLessThan(docs.indexOf("└── presentations/"));
  });
});

describe("the guide on checks and the judgement", () => {
  const guide = read("docs", "guides", "secrets-and-checks.md");
  const judgement = guide.slice(guide.indexOf("### A failure the change did not cause"), guide.indexOf("## Checks when a plan closes"));
  const hook = guide.slice(guide.indexOf("## Sent back by the host"), guide.indexOf("## Files that hold secrets"));

  it("says no verdict is given when the files changed while the check ran, and the close stays open", () => {
    expect(judgement).toContain("when a file was added, changed or removed in between it gives no verdict at all");
    expect(judgement).toContain("the close stays open");
    expect(judgement).toContain("run the close again when the change is at rest");
    expect(judgement).toContain("`checks.changedWhileRunning`");
  });

  it("says two checks of one codebase never run side by side", () => {
    expect(judgement).toContain("two checks of one codebase never run side by side");
    expect(judgement).toContain("a check is already running there");
  });

  it("says a passing whole run takes a package's entries off, and that an entry names its door", () => {
    expect(judgement).toContain("A whole run of a package that passes, on files that did not change while it ran, takes every entry of that package off the record");
    expect(judgement).toContain("no longer known failures");
    for (const door of ["`door`", "`task`", "`plan`", "`hook`"]) expect(judgement).toContain(door);
  });

  it("says the hook does not check a project while a job runs in its codebase, nor a started session that writes nothing", () => {
    expect(hook).toContain("does not check a project while a heavy job, a check included, is running in its codebase");
    expect(hook).toContain("names the job's kind and folder");
    expect(hook).toContain("writes nothing in its working folder");
    expect(hook).toContain("is not checked at all");
  });

  it("holds no dash that machines write", () => {
    expect(guide).not.toContain("\u2014");
  });
});

describe("the reference and the night's guide", () => {
  const tools = read("mcp-server", "TOOLS.md");
  const cli = read("mcp-server", "src", "cli.ts");
  const section = tools.slice(tools.indexOf("## tests-for\n"), tools.indexOf("\n## ", tools.indexOf("## tests-for\n") + 1));

  it("has the command in the help, in the handler table and in the reference", () => {
    expect(cli).toMatch(/^ {2}tests-for /m);
    expect(cli).toContain('"tests-for": cmdTestsFor');
    expect(section.length).toBeGreaterThan(0);
  });

  it.each(["project", "files", "since", "all", "run", "again"])("gives the field %s", (field) => {
    expect(section).toContain(`| \`${field}\` |`);
  });

  it("gives the refusals, the files and the map", () => {
    for (const word of ["Invalid tests-for input", "Unknown project", "has no codebase", "The map of x is wrong", "assistant/tests/{project}/passed.json", "test-map.yaml", "tests-for missed:"]) {
      expect(section).toContain(word);
    }
  });

  it("gives the answers of a close a person or an agent will see, with their wording", () => {
    const update = tools.slice(tools.indexOf("## update-status\n"), tools.indexOf("\n## ", tools.indexOf("## update-status\n") + 1));
    const hook = tools.slice(tools.indexOf("## The send-back hook\n"), tools.indexOf("\n## ", tools.indexOf("## The send-back hook\n") + 1));
    for (const words of [
      "these files changed while the tests ran, so no failing test was judged: {files}; run the close again when the change is at rest",
      "`checks.changedWhileRunning`",
      "the tests were not run because a check is already running in codebases/{project}",
      "the `door` that judged it (`task` for the close of a task, `plan` for the close of a plan, `hook` for the send-back hook's check",
      "takes every entry of that package off",
      "tests-for: {package}: a whole run passed, so these are no longer known failures: {tests}",
      "A whole run passed, so these are no longer known failures: {package}: {test}",
      "`cleared`",
      "run without `CLAUDE_PROJECT_DIR`, `DUNCAN_ROOT` and `DUNCAN_STARTED_SESSION`",
    ]) expect(update).toContain(words);
    expect(hook).toContain("The tests of the change of {project} were not run because a job is still running there: {kind} in {folder}.");
    expect(hook).toContain("`DUNCAN_SESSION_WRITES_NOTHING=1`");
    expect(hook).toContain("is not checked at all");
  });

  it("gives the list of shipped entries a person leaves out", () => {
    expect(section).toContain("withoutShipped");
    expect(section).toContain("permissions.allow");
  });

  it("holds no dash that machines write", () => {
    expect(section).not.toContain("\u2014");
  });

  it("shows in the night's guide the standing job that runs the whole suite through the command", () => {
    const night = read("assistant", "night-shift", "README.md");
    expect(night).toContain("tests-for, '{\"project\":\"my-project\",\"all\":true,\"run\":true}'");
  });
});
