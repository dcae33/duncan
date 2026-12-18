import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { matchesStar, recordExists, runCheck, type Act, type CheckContext } from "../rules/checks";
import { readRule, type Check } from "../rules/record";

const ROOT = "/install";
const context: CheckContext = { rootDir: ROOT, home: "/home/acme" };
const command = (line: string, cwd = ROOT): Act => ({ kind: "command", command: line, cwd });
const write = (path: string, tool = "Write"): Act => ({ kind: "write", tool, path, cwd: ROOT });

describe("a star for anything", () => {
  it.each([
    ["--force", "--force", true],
    ["--force", "--force-with-lease", false],
    ["--force*", "--force-with-lease", true],
    ["*memory/*", "/install/workspaces/home/memory/a.md", true],
    ["v*", "release", false],
    ["a*b*c", "a-b-c", true],
    ["a*b*c", "a-c-b", false],
  ])("%s against %s", (pattern, value, expected) => {
    expect(matchesStar(pattern, value)).toBe(expected);
  });
});

describe("the command check", () => {
  const noForce: Check = { kind: "command", program: "git", subcommands: ["push"], options: ["--force", "-f", "--force-with-lease*"] };
  const noRmRoot: Check = { kind: "command", program: "rm", arguments: ["/"] };
  const mustDryRun: Check = { kind: "command", program: "duncan", subcommands: ["upgrade"], required: ["--dry-run"] };
  const noNpmPublish: Check = { kind: "command", program: "npm", subcommands: ["publish"] };

  it.each([
    ["an option it may not have", noForce, "git push --force origin home"],
    ["a short option in a bundle", noForce, "git push -fu origin home"],
    ["a long option with its value", noForce, "git push --force-with-lease=home origin home"],
    ["the same through the folder option", noForce, "git -C /work/billing push -f"],
    ["an argument it may not have", noRmRoot, "rm -rf /"],
    ["an option it must have and lacks", mustDryRun, "./duncan upgrade"],
    ["a program and subcommand it may not run", noNpmPublish, "cd pkg && npm publish --access public"],
  ])("breaks on %s", (_name, check, line) => {
    expect(runCheck(check, command(line), context)).toMatchObject({ answer: "breaks", on: expect.any(String) });
  });

  it("names what it broke on", () => {
    expect(runCheck(noForce, command("git push -f origin home"), context)).toEqual({ answer: "breaks", on: "git push -f origin home (the option -f)", named: "git push with the option -f" });
  });

  it.each([
    ["the same subcommand without the option", noForce, "git push origin home"],
    ["the option on another subcommand", noForce, "git fetch --force"],
    ["the option after the end of options", noForce, "git push origin -- --force"],
    ["the words inside a message", noForce, `git commit -m "git push --force later"`],
    ["the argument as part of a longer one", noRmRoot, "rm -rf /tmp/build"],
    ["the option it must have, given", mustDryRun, "./duncan upgrade --dry-run"],
    ["another subcommand of the program", noNpmPublish, "npm run build"],
  ])("comes close and is clear: %s", (_name, check, line) => {
    expect(runCheck(check, command(line), context)).toEqual({ answer: "clear" });
  });

  it("cannot judge a line it could not read in part", () => {
    expect(runCheck(noForce, command(`$GIT push --force`), context)).toEqual({ answer: "cannot-judge", why: expect.stringContaining("could not be read") });
  });

  it("is clear on a write and an agent's order", () => {
    expect(runCheck(noForce, write("/install/a.md"), context)).toEqual({ answer: "clear" });
    expect(runCheck(noForce, { kind: "agent", prompt: "git push --force" }, context)).toEqual({ answer: "clear" });
  });
});

describe("the path check", () => {
  const memory: Check = { kind: "path", paths: ["workspaces/*/memory/*", "workspaces/*/profile.md"] };

  it.each([
    ["a write tool", write("/install/workspaces/home/memory/a.md")],
    ["an edit with a relative path", write("workspaces/home/profile.md", "Edit")],
    ["a redirection", command("echo x >> workspaces/home/memory/MEMORY.md")],
    ["a redirection after a change of folder", command("cd workspaces/home && echo x > memory/a.md")],
    ["a copy", command("cp /tmp/a.md workspaces/home/memory/a.md")],
    ["a move out", command("mv workspaces/home/memory/a.md /tmp/")],
    ["an edit in place", command("sed -i 's/a/b/' workspaces/home/memory/a.md")],
    ["a script that names it", command(`node -e "require('fs').writeFileSync('workspaces/home/memory/a.md', 'x')"`)],
    ["a removal of the folder above", command("rm -rf workspaces/home")],
    ["a line it could not read that names it", command("$EDITOR workspaces/home/memory/a.md")],
    ["a path in the home", { kind: "command", command: "touch ~/../../install/workspaces/home/profile.md", cwd: ROOT } as Act],
  ])("breaks on %s", (_name, act) => {
    expect(runCheck(memory, act, context)).toMatchObject({ answer: "breaks", on: expect.any(String) });
  });

  it.each([
    ["a write beside it", write("/install/workspaces/home/notes.md")],
    ["a read", command("cat workspaces/home/memory/a.md")],
    ["a search", command("grep -rn rule workspaces/home/memory")],
    ["a listing", command("ls workspaces/home/memory/")],
    ["a read in git", command("git log -- workspaces/home/memory/a.md")],
    ["sed that prints", command("sed -n 1,5p workspaces/home/memory/a.md")],
    ["a redirection that reads", command("wc -l < workspaces/home/memory/a.md")],
    ["a write elsewhere naming a folder above", command("cp notes.md workspaces/home/")],
    ["a change into the folder", command("cd workspaces/home/memory && ls")],
  ])("comes close and is clear: %s", (_name, act) => {
    expect(runCheck(memory, act, context)).toEqual({ answer: "clear" });
  });

  it("cannot judge a write whose folder is only known when the line runs", () => {
    expect(runCheck(memory, command(`cd "$WORKSPACE" && touch memory/a.md`), context)).toEqual({ answer: "cannot-judge", why: expect.any(String) });
    expect(runCheck(memory, command(`echo x > "$TARGET"`), context)).toEqual({ answer: "cannot-judge", why: expect.any(String) });
  });
});

describe("the check of a step before another", () => {
  let root: string;
  const reviewed: Check = { kind: "step-before", program: "duncan", subcommand: "claim-task", needs: "workspaces/*/projects/*/reviews/*.md" };
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "rules-checks-"));
    mkdirSync(join(root, "workspaces", "home", "projects", "billing", "reviews"), { recursive: true });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("breaks when the record is not there yet", () => {
    expect(runCheck(reviewed, command(`./duncan claim-task '{"taskId":"P1.1"}'`, root), { rootDir: root })).toEqual({ answer: "breaks", on: expect.stringContaining("no workspaces/*/projects/*/reviews/*.md yet") });
  });

  it("comes close and is clear: the record is there, or another subcommand runs", () => {
    expect(runCheck(reviewed, command(`./duncan next-tasks '{}'`, root), { rootDir: root })).toEqual({ answer: "clear" });
    writeFileSync(join(root, "workspaces", "home", "projects", "billing", "reviews", "plan-review.md"), "Ready.\n");
    expect(runCheck(reviewed, command(`./duncan claim-task '{"taskId":"P1.1"}'`, root), { rootDir: root })).toEqual({ answer: "clear" });
    expect(recordExists("workspaces/home/projects/billing/reviews/plan-review.md", root)).toBe(true);
  });

  it("cannot judge a line it could not read", () => {
    expect(runCheck(reviewed, command(`$DUNCAN claim-task '{}'`, root), { rootDir: root })).toEqual({ answer: "cannot-judge", why: expect.any(String) });
  });
});

describe("the check on what a step deletes", () => {
  const asks: Check = { kind: "delete", paths: ["engine/*", "workspaces/*"], outside: true };
  const answerOf = (line: string, cwd = ROOT): string => runCheck(asks, command(line, cwd), context).answer;

  it.each([
    ["a file in one of the places", "rm workspaces/home/projects/orders/todos.md"],
    ["a file named from inside its folder", "cd workspaces/home/projects/orders && rm todos.md"],
    ["a folder of one of the places", "rm -rf engine/1.0.15"],
    ["the same by its full path", "rm -rf /install/engine/1.0.15"],
    ["a path that leads there by a way round", "rm codebases/app/../../workspaces/home/a.md"],
    ["what lies above them", "rm -rf ."],
    ["all that a star stands for", "rm -rf workspaces/*/projects/orders"],
    ["one of a list in braces", "rm -r {codebases/app/dist,workspaces/home/a.md}"],
    ["a name given before", "OLD=engine/1.0.15; rm -rf $OLD"],
    ["what find deletes", "find workspaces/home -name '*.md' -delete"],
    ["what find hands to rm", "find engine -name '*.log' -exec rm {} +"],
    ["what a list hands to rm", "find workspaces/home -name '*.md' | xargs rm -f"],
    ["a file outside the root", "rm /srv/orders/a.csv"],
    ["a file in the home folder", "rm -rf ~/notes"],
    ["the folder above the root", "rmdir .."],
    ["inside a shell", "bash -c 'rm -rf ../other'"],
  ])("stops %s", (_name, line) => {
    expect(runCheck(asks, command(line), context)).toEqual({ answer: "breaks", on: expect.stringContaining("(deletes /"), named: expect.any(String) });
  });

  it.each([
    ["work in a codebase", "rm -rf codebases/app/dist"],
    ["a scratch file", "rm .ai/scratch/orders.csv"],
    ["the system's temporary folders", "rm -rf /tmp/orders /var/tmp/orders"],
    ["find in a codebase", "find codebases/app -name '*.log' -delete"],
    ["find that only reads", "find workspaces/home -name '*.md' -exec wc -l {} +"],
    ["what only writes or moves there", "mv codebases/app/a.md workspaces/home/a.md && echo x > workspaces/home/b.md"],
    ["a word that only names it", "echo rm workspaces/home/a.md"],
  ])("lets through %s", (_name, line) => {
    expect(answerOf(line)).toBe("clear");
  });

  it("cannot judge what is only known when the line runs, and says so", () => {
    expect(runCheck(asks, command('rm -rf "$BUILD"'), context)).toEqual({ answer: "cannot-judge", why: expect.stringContaining("only known when the line runs") });
    expect(answerOf("rm $(git ls-files -o)")).toBe("cannot-judge");
    expect(answerOf("git ls-files -o | xargs rm")).toBe("cannot-judge");
    expect(answerOf('cd "$BUILD" && rm a.md')).toBe("cannot-judge");
  });

  it("speaks of the places alone without outside, and names something at all", () => {
    expect(runCheck({ kind: "delete", paths: ["engine/*"] }, command("rm /srv/a.csv"), context)).toEqual({ answer: "clear" });
    const text = "---\nname: no-loss\nrule: Nothing is lost.\nlevel: checked\ncheck: { kind: delete }\nacts: ask\ngiven-by: operator\ngiven-on: 2026-12-17\n---\n\nWhy.\n";
    expect(readRule(text)).toEqual({ faults: [{ field: "check.paths", reason: expect.stringContaining("names no place") }] });
  });
});

describe("a rule's values are only ever compared", () => {
  it("runs nothing that a value of any field holds", () => {
    const folder = mkdtempSync(join(tmpdir(), "rules-checks-values-"));
    const mark = join(folder, "made");
    const programs = [`$(touch ${mark})`, `\`touch ${mark}\``, `; touch ${mark}`, `| touch ${mark}`, `&& touch ${mark}`];
    const checks: Check[] = programs.flatMap((program) => [
      { kind: "command", program, subcommands: [program], options: [program], arguments: [program], required: [program] },
      { kind: "command", program: "git", options: [program] },
      { kind: "path", paths: [program] },
      { kind: "delete", paths: [program], outside: true },
      { kind: "step-before", program, subcommand: program, needs: program },
    ]);
    for (const check of checks) {
      for (const act of [command(`git push ${programs[0]}`, folder), write(join(folder, "a.md")), command(programs[2], folder)]) runCheck(check, act, { rootDir: folder });
    }
    expect(existsSync(mark)).toBe(false);
    rmSync(folder, { recursive: true, force: true });
  });

  it("refuses at the reader a value that cannot work, with its field", () => {
    const text = `---\nname: memory\nrule: The memory is the person's.\nlevel: checked\ncheck: { kind: path, paths: [] }\nacts: refuse\ninstead: Propose the change.\ngiven-by: operator\ngiven-on: 2026-12-16\n---\n\nWhy.\n`;
    expect(readRule(text)).toEqual({ faults: [{ field: "check.paths", reason: expect.stringContaining("names no path") }] });
  });
});
