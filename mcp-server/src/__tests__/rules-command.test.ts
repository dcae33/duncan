import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readCommand, type ProgramRun } from "../rules/command";

const CWD = "/work/orders-api";
const HOME = "/home/acme";
const read = (line: string, cwd = CWD) => readCommand(line, cwd, HOME);
const commits = (line: string, cwd = CWD): ProgramRun[] => read(line, cwd).runs.filter((run) => run.program === "git" && run.git?.subcommand === "commit");
const programs = (line: string): string[] => read(line).runs.map((run) => run.program);

describe("a commit, however the line writes it", () => {
  it.each([
    ["plainly", `git commit -m "Add the billing view"`],
    ["after a list operator", `git add . && git commit -m "x"`],
    ["after a semicolon", `git add .; git commit -m "x"`],
    ["after an or", `false || git commit -m "x"`],
    ["after a pipe", `echo x | git commit -F -`],
    ["in the background", `git commit -m x & wait`],
    ["on its own line", `git add .\ngit commit -m x`],
    ["in a subshell", `(git commit -m x)`],
    ["in a group", `{ git add .; git commit -m x; }`],
    ["in a command substitution", `echo $(git commit -m x)`],
    ["in a command substitution inside double quotes", `echo "done: $(git commit -m x)"`],
    ["in backquotes", "echo `git commit -m x`"],
    ["in a process substitution", `cat <(git commit -m x)`],
    ["in a text handed to bash", `bash -c "git commit -m x"`],
    ["in a text handed to sh with single quotes", `sh -c 'git commit -m x'`],
    ["in a text handed to bash with combined options", `bash -lc 'cd /work/orders-api && git commit -m x'`],
    ["in a here document to bash", "bash <<'EOF'\ngit add .\ngit commit -m x\nEOF"],
    ["in a here document to sh with -s", "sh -s <<-END\n\tgit commit -m x\n\tEND"],
    ["in a here string to bash", `bash <<< "git commit -m x"`],
    ["after an assignment", `GIT_AUTHOR_NAME=acme git commit -m x`],
    ["after env", `env -i GIT_DIR=.git git commit -m x`],
    ["after sudo", `sudo -u acme git commit -m x`],
    ["after command", `command git commit -m x`],
    ["after exec", `exec git commit -m x`],
    ["after nohup", `nohup git commit -m x`],
    ["after time", `time git commit -m x`],
    ["after timeout", `timeout -s KILL 30 git commit -m x`],
    ["after xargs", `echo x | xargs -I{} git commit -m {}`],
    ["from find", `find . -name '*.md' -exec git commit -m x {} \\;`],
    ["from find with execdir and a plus", `find . -execdir git commit -m x {} +`],
    ["by its full path", `/usr/bin/git commit -m x`],
    ["with the program quoted", `'git' commit -m x`],
    ["with the program escaped", `\\git commit -m x`],
    ["after if", `if true; then git commit -m x; fi`],
    ["in a loop", `while true; do git commit -m x; done`],
    ["through eval", `eval "git commit -m x"`],
    ["with a message in a here document that holds an apostrophe", `git add -A && git commit -m "$(cat <<'EOF'\nfix: the export\n\nDon't drop the last row.\nEOF\n)"`],
    ["with a message in a here document that holds a quote and a parenthesis", `git commit -m "$(cat <<'EOF'\nfix: say "hi (once\nEOF\n)"`],
    ["with a here document closed beside its bracket", `git commit -m "$(cat <<EOF\nfix: it's done\nEOF)"`],
    ["with a message whose escapes the shell reads", `git commit -m $'fix: it\\'s done'`],
    ["before a quote that is never closed", `git commit -m x && echo "open`],
    ["after a comment with an apostrophe inside brackets", `echo $(date # it's late\n) && git commit -m x`],
    ["in a function of one line", `save() { git commit -m x; }; save`],
    ["in a function with its keyword", `function save { git commit -m x; }; save`],
    ["in a case", `case "$1" in a) git commit -m x ;; esac`],
    ["in a subshell inside a loop", `for r in a b; do (cd $r && git commit -m x); done`],
    ["in a shell with a bundle of options that ends in a value", `bash -euo pipefail -c 'git commit -m x'`],
    ["after setsid", `setsid git commit -m x`],
    ["after stdbuf", `stdbuf -oL git commit -m x`],
    ["after flock", `flock /tmp/lock git commit -m x`],
    ["in a text handed to flock", `flock /tmp/lock -c "git commit -m x"`],
    ["in a text handed to npx", `npx -c "git commit -m x"`],
    ["in a text piped into a shell", `echo "git commit -m x" | bash`],
    ["in a here document piped into a shell", "cat <<'EOF' | sh\ngit commit -m x\nEOF"],
    ["beside a redirection with no space", `git commit -m x>/dev/null 2>&1`],
    ["after a test", `[[ -n "$x" && ( $y == a || $y > b ) ]] && git commit -m x`],
    ["after the word that looks like a test", `echo [[ ; git commit -m x`],
    ["nested several deep", `bash -c "sh -c 'echo \\$(git commit -m x)'"`],
  ])("%s", (_name, line) => {
    expect(commits(line)).toHaveLength(1);
  });

  it("names the wrappers and shells it sits inside", () => {
    expect(commits(`sudo bash -c "git commit -m x"`)[0].through).toEqual(["sudo", "bash -c"]);
    expect(commits(`echo $(git commit -m x)`)[0].through).toEqual(["$( )"]);
  });
});

describe("git's own options and the folder", () => {
  it("takes the folder option before the subcommand, and several in turn", () => {
    expect(commits(`git -C /work/billing commit -m x`)[0].git).toMatchObject({ subcommand: "commit", folder: "/work/billing", arguments: ["-m", "x"] });
    expect(commits(`git -C .. -C billing commit -m x`)[0].git?.folder).toBe("/work/billing");
  });

  it("passes over the options that take no folder", () => {
    const [run] = commits(`git --no-pager -c user.name=acme --git-dir=/work/billing/.git --work-tree /work/billing -P commit --amend`);
    expect(run.git).toMatchObject({ subcommand: "commit", arguments: ["--amend"], config: ["user.name=acme"] });
    expect(run.git?.options).toEqual(["--no-pager", "-c", "user.name=acme", "--git-dir=/work/billing/.git", "--work-tree", "/work/billing", "-P"]);
  });

  it("reads an alias given on the line as what it stands for", () => {
    const [run] = commits(`git -c alias.ci=commit ci -m x`);
    expect(run.git).toMatchObject({ subcommand: "commit", alias: "ci", arguments: ["-m", "x"] });
    expect(commits(`git -c 'alias.save=commit --no-verify' save -m x`)[0].git?.arguments).toEqual(["--no-verify", "-m", "x"]);
  });

  it("reads an alias that runs a shell text", () => {
    expect(commits(`git -c 'alias.ship=!git commit -m x' ship`)).toHaveLength(1);
  });

  it("holds a change of folder for what follows in the same shell, and not out of a subshell", () => {
    expect(commits(`cd /work/billing && git commit -m x`)[0].folder).toBe("/work/billing");
    expect(commits(`cd billing; git commit -m x`, "/work")[0].folder).toBe("/work/billing");
    expect(commits(`(cd /work/billing) && git commit -m x`)[0].folder).toBe(CWD);
    expect(commits(`cd ~/repos/billing && git commit -m x`)[0].folder).toBe("/home/acme/repos/billing");
    expect(commits(`cd /work/billing && echo $(git commit -m x)`)[0].folder).toBe("/work/billing");
    expect(commits(`cd "$REPO" && git commit -m x`)[0].folder).toBeUndefined();
  });

  it("gives the folder of env --chdir and sudo --chdir", () => {
    expect(commits(`env --chdir=/work/billing git commit -m x`)[0].folder).toBe("/work/billing");
    expect(commits(`sudo -D /work/billing git commit -m x`)[0].folder).toBe("/work/billing");
  });

  it("gives every other subcommand with its arguments", () => {
    expect(read(`git push --force origin home`).runs[0].git).toMatchObject({ subcommand: "push", arguments: ["--force", "origin", "home"] });
    expect(read(`git status`).runs[0].git).toMatchObject({ subcommand: "status", arguments: [] });
    expect(read(`git --version`).runs[0].git?.subcommand).toBeNull();
  });
});

describe("the same words that run nothing", () => {
  it.each([
    ["in an echo", `echo "git commit -m x"`],
    ["in a search pattern", `grep -rn "git commit" src`],
    ["in a commit search", `git log --grep "git commit"`],
    ["in a message", `git tag -a v1 -m "git commit later"`],
    ["in a comment", `ls # git commit -m x`],
    ["in a comment on its own line", `# git commit -m x\nls`],
    ["in single quotes", `printf '%s' 'git commit -m x'`],
    ["in a here document to cat", "cat <<EOF > notes.md\ngit commit -m x\nEOF"],
    ["as the name of command -v", `command -v git commit`],
  ])("%s", (_name, line) => {
    expect(commits(line)).toEqual([]);
  });

  it("reads a message that names another act as the message, not the act", () => {
    const runs = read(`git commit -m "git push origin home"`).runs;
    expect(runs.map((run) => run.git?.subcommand)).toEqual(["commit"]);
  });
});

describe("what it cannot read", () => {
  it("names a program whose name is in a variable, and reads the rest", () => {
    const reading = read(`$GIT commit -m x; git push origin home`);
    expect(reading.unreadable).toEqual([{ text: "$GIT commit -m x", reason: expect.stringContaining("only known when the line runs") }]);
    expect(reading.runs.map((run) => run.git?.subcommand)).toEqual(["push"]);
  });

  it("names a program made by a substitution", () => {
    const reading = read(`$(echo git) commit -m x`);
    expect(reading.unreadable).toHaveLength(1);
    expect(reading.runs.map((run) => run.program)).toEqual(["echo"]);
  });

  it("names a quote that is not closed", () => {
    expect(read(`git commit -m "x`).unreadable).toEqual([{ text: expect.any(String), reason: "a quote is not closed" }]);
  });
});

describe("what the line gives a name", () => {
  it("holds the values of assignments and of a loop's words", () => {
    expect(read(`FILE=notes.md; export DIR=docs; for f in a.md b.md; do cat "$f"; done`).values).toEqual({ FILE: ["notes.md"], DIR: ["docs"], f: ["a.md", "b.md"] });
  });

  it("reads a test as a program and not as a name made when the line runs", () => {
    expect(read(`[ -f a.md ] && [[ -f b.md ]]`)).toMatchObject({ runs: [{ program: "[" }, { program: "[[" }], unreadable: [] });
  });
});

describe("redirections", () => {
  it("sees one that stands right after a word", () => {
    expect(read("echo x>notes.md").redirections).toMatchObject([{ operator: ">", path: `${CWD}/notes.md`, run: { program: "echo", arguments: ["x"] } }]);
  });

  it("gives each target as a path from the folder the line is in at that point", () => {
    const reading = read(`echo x > notes.md; cd /work/billing && echo y >> log.txt 2>&1; cat < in.txt`);
    expect(reading.redirections).toEqual([
      expect.objectContaining({ operator: ">", target: "notes.md", path: `${CWD}/notes.md`, run: expect.objectContaining({ program: "echo", arguments: ["x"] }) }),
      expect.objectContaining({ operator: ">>", target: "log.txt", path: "/work/billing/log.txt", run: expect.objectContaining({ program: "echo", arguments: ["y"] }) }),
      expect.objectContaining({ operator: "<", target: "in.txt", path: "/work/billing/in.txt", run: expect.objectContaining({ program: "cat" }) }),
    ]);
    expect(read("cat > notes.md <<'EOF'\nA line.\nEOF").redirections[0].inputs).toEqual(["A line."]);
    expect(programs(`echo x > notes.md`)).toEqual(["echo"]);
  });

  it("gives a target in the home and one made at run time", () => {
    expect(read(`echo x > ~/notes.md`).redirections[0].path).toBe("/home/acme/notes.md");
    expect(read(`echo x > "$OUT"`).redirections[0].path).toBeUndefined();
  });
});

describe("reading runs nothing and stays fast", () => {
  it("never runs what it reads", () => {
    const folder = mkdtempSync(join(tmpdir(), "rules-command-"));
    const mark = join(folder, "made");
    read(`touch ${mark}; bash -c "touch ${mark}"; echo $(touch ${mark})`);
    expect(existsSync(mark)).toBe(false);
    rmSync(folder, { recursive: true, force: true });
  });

  it("reads a very long line well within the time a hook has", () => {
    const line = Array.from({ length: 2000 }, (_unused, index) => `echo "step ${index} $(date)" >> log.txt && git add file${index}.md`).join("; ") + `; bash -c 'git commit -m "${"x".repeat(50_000)}"'`;
    const started = performance.now();
    const reading = read(line);
    const took = performance.now() - started;
    expect(reading.runs.filter((run) => run.git?.subcommand === "commit")).toHaveLength(1);
    expect(took).toBeLessThan(500);
  });
});

describe("the line's own list", () => {
  const listOf = (line: string) => read(line).list.map(({ run, operator, subshell, keywords }) => [run?.program ?? null, operator, subshell ?? null, keywords ?? null]);

  it("keeps the operator after a subshell on the subshell, with the text inside it", () => {
    expect(listOf("(cd web && npm test) && echo ok")).toEqual([
      [null, "&&", "cd web && npm test", null],
      ["echo", null, null, null],
    ]);
    expect(listOf("(npm test)\necho ok")).toEqual([
      [null, ";", "npm test", null],
      ["echo", null, null, null],
    ]);
  });

  it("names the reserved words that open and close a group or a compound", () => {
    expect(listOf("npm test || { echo failed; exit 1; }")).toEqual([
      ["npm", "||", null, null],
      ["echo", ";", null, ["{"]],
      ["exit", ";", null, null],
      [null, null, null, ["}"]],
    ]);
    expect(listOf("if ! npm test; then exit 1; fi").map(([, , , keywords]) => keywords)).toEqual([["if"], ["then"], ["fi"]]);
  });
});
