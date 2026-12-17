import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decide, type StepInput } from "../rules/decide";
import { loadRules } from "../rules/load";
import { readRule } from "../rules/record";
import { treeRoot } from "./helpers/install-fixture";

let root: string;
let home: string;
let repository: string;

/** A repository as git leaves it on disk, enough for the guard to find its settings and branches. */
function makeRepository(folder: string, branches: string[] = ["main"], config = ""): void {
  mkdirSync(join(folder, ".git", "refs", "heads"), { recursive: true });
  for (const branch of branches) writeFileSync(join(folder, ".git", "refs", "heads", branch), "0123456789012345678901234567890123456789\n");
  writeFileSync(join(folder, ".git", "config"), `[core]\n\tbare = false\n${config}`);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "rules-git-guard-"));
  home = mkdtempSync(join(tmpdir(), "rules-git-guard-home-"));
  writeFileSync(join(root, "instance.yaml"), "version: 1\ndefault: home\nworkspaces:\n  - name: home\n    path: workspaces/home\n");
  mkdirSync(join(root, "workspaces", "home", "memory"), { recursive: true });
  repository = join(root, "codebases", "orders-api");
  mkdirSync(join(repository, "src"), { recursive: true });
  makeRepository(repository, ["main", "feature-orders"], '[alias]\n\tsave = commit -am\n\tsend = "!git push origin"\n');
  writeFileSync(join(repository, "notes.md"), "draft\n");
  writeFileSync(join(repository, "feature-orders"), "a file named as a branch\n");
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

function decideOn(command: string, cwd = root, agent?: string) {
  const step: StepInput = { tool: "Bash", input: { command }, cwd, session: "session-1", ...(agent === undefined ? {} : { agent }) };
  const { rules } = loadRules({ rootDir: root, engineDir: treeRoot });
  return decide(step, rules, { rootDir: root, home, now: () => new Date("2026-12-16T10:00:00Z") });
}

const refused = (command: string, cwd = root) => {
  const { decision } = decideOn(command, cwd);
  expect(decision).toMatchObject({ decision: "deny", rules: ["git-is-the-persons"] });
  return decision.decision === "deny" ? decision.reason : "";
};

describe("the shipped rule", () => {
  it("reads as a checked rule that refuses, its list written whole", () => {
    const reading = readRule(readFileSync(join(treeRoot, "domains", "it", "rules", "git-is-the-persons.md"), "utf-8"));
    expect("rule" in reading && reading.rule).toMatchObject({ name: "git-is-the-persons", level: "checked", acts: "refuse", givenBy: "product" });
    const reason = "rule" in reading ? reading.rule.reason : "";
    for (const word of ["commit", "push", "merge", "rebase", "reset", "cherry-pick", "revert", "worktree remove", "stash drop", "tag -d", "restore", "clean", "checkout --", "remote add", "set-url", "merging a pull request", "deleting a repository", "raw request"]) expect(reason).toContain(word);
  });

  it("leaves the settings' denials as a second line", () => {
    const settings = JSON.parse(readFileSync(join(treeRoot, "mcp-server", "templates", "product", "settings.json"), "utf-8")) as { permissions: { deny: string[] } };
    for (const denial of ["Bash(git commit:*)", "Bash(git push:*)", "Bash(git reset:*)", "Bash(git tag:*)", "Bash(git branch -D:*)"]) expect(settings.permissions.deny).toContain(denial);
  });
});

/** Each refused act, written as its own words after git. */
const REFUSED_GIT: [string, string][] = [
  ["a commit", 'commit -m "Add the orders export"'],
  ["a commit of everything", "commit -am wip"],
  ["a push", "push origin feature-orders"],
  ["a forced push", "push --force origin main"],
  ["a merge", "merge feature-orders"],
  ["a rebase", "rebase main"],
  ["a reset", "reset --hard HEAD~1"],
  ["a cherry-pick", "cherry-pick 0123456"],
  ["a revert", "revert HEAD"],
  ["patches made commits", "am fixes.patch"],
  ["a pull", "pull origin main"],
  ["history rewritten", "filter-branch --tree-filter true HEAD"],
  ["a commit made by hand", "commit-tree 0123456 -m x"],
  ["a reference moved", "update-ref refs/heads/main 0123456"],
  ["a send by the plumbing", "send-pack origin main"],
  ["a tag made", "tag v1.2.0"],
  ["an annotated tag", 'tag -a v1.2.0 -m "Release 1.2.0"'],
  ["a tag deleted", "tag -d v1.2.0"],
  ["a branch deleted", "branch -d feature-orders"],
  ["a branch deleted by force", "branch -D feature-orders"],
  ["a branch moved", "branch -f main HEAD~2"],
  ["a worktree removed", "worktree remove ../orders-api-two"],
  ["worktrees pruned", "worktree prune"],
  ["a stash dropped", "stash drop stash@{0}"],
  ["the stashes cleared", "stash clear"],
  ["work restored away", "restore src/index.ts"],
  ["untracked files cleaned", "clean -fd"],
  ["files removed", "rm notes.md"],
  ["changes checked out away", "checkout -- src/index.ts"],
  ["everything checked out away", "checkout ."],
  ["a file checked out away", "checkout notes.md"],
  ["a forced checkout", "checkout -f main"],
  ["a branch reset by checkout", "checkout -B main"],
  ["a forced switch", "switch --discard-changes main"],
  ["a branch reset by switch", "switch -C main"],
  ["a remote added", "remote add backup https://example.com/acme/orders-api.git"],
  ["a remote's address changed", "remote set-url origin https://example.com/acme/other.git"],
  ["a remote's address changed in the settings", "config remote.origin.url https://example.com/acme/other.git"],
  ["a remote rewritten by url", "config --global url.https://example.com/.insteadOf https://github.com/"],
  ["an alias set for a push", "config alias.ship '!git push --force'"],
  ["a submodule updated", "submodule update --init --force"],
  ["the reflog expired", "reflog expire --expire=now --all"],
  ["a note written", 'notes add -m "x" HEAD'],
  ["objects pruned", "prune"],
  ["everything checked out away by a path", "checkout ./"],
  ["everything checked out away by git's own word for the top", "checkout :/"],
  ["files written over from the index", "checkout-index -f -a"],
  ["the work read over", "read-tree -u --reset HEAD"],
  ["a branch moved by a worktree", "worktree add -B main ../orders-api-two"],
  ["a branch moved by a forced fetch", "fetch origin +main:main"],
  ["a send of a subtree", "subtree push --prefix dist origin pages"],
  ["a send of large files", "lfs push origin main"],
  ["a commit whose message names a dry run", "commit -m --dry-run"],
];

/** The forms a line can take, the folder option among them. */
const FORMS: [string, (words: string) => string][] = [
  ["with the folder option", (words) => `git -C codebases/orders-api ${words}`],
  ["after a change of folder", (words) => `cd codebases/orders-api && git ${words}`],
  ["inside a shell", (words) => `bash -c ${JSON.stringify(`cd codebases/orders-api && git ${words}`)}`],
  ["by its full path, behind env", (words) => `env GIT_PAGER=cat /usr/bin/git -C codebases/orders-api ${words}`],
];

describe.each(REFUSED_GIT)("%s", (_act, words) => {
  it.each(FORMS)("is refused %s, with what to do", (_form, write) => {
    const reason = refused(write(words));
    expect(reason).toContain('Refused by the rule "git-is-the-persons"');
    expect(reason).toContain("Instead: ");
  });
});

describe("the refusal", () => {
  it("of a commit says to stage and offer the message", () => {
    expect(refused('git -C codebases/orders-api commit -m "Add the orders export"')).toContain("Stage the change with git add and give the person the commit message to use");
  });

  it("names every refused act of a line", () => {
    const reason = refused("git -C codebases/orders-api commit -m x && git -C codebases/orders-api push");
    expect(reason).toContain("makes a commit");
    expect(reason).toContain("sends to a remote");
  });

  it("holds for a folder that shares its name with the first part of a branch", () => {
    mkdirSync(join(repository, ".git", "refs", "heads", "src"), { recursive: true });
    writeFileSync(join(repository, ".git", "refs", "heads", "src", "cleanup"), "0123456789012345678901234567890123456789\n");
    refused("git -C codebases/orders-api checkout src");
  });

  it.each(["npm version patch", "npm --prefix mcp-server version 1.2.0", "gh repo create orders --source=. --push", "gh -R acme/orders-api pr merge 3"])("holds for what does it by another program: %s", (command) => {
    refused(command);
  });

  it("holds a subagent the same", () => {
    expect(decideOn("git -C codebases/orders-api push", root, "agent-7").events).toEqual([expect.objectContaining({ kind: "refused", rule: "git-is-the-persons", agent: "agent-7" })]);
  });
});

describe("other ways of writing it", () => {
  it.each([
    ["an alias given on the line", "git -c alias.ci=commit -C codebases/orders-api ci -m x"],
    ["an alias kept in the repository's settings", "git -C codebases/orders-api save wip"],
    ["a shell alias kept in the repository's settings", "cd codebases/orders-api && git send"],
    ["a here document handed to a shell", "bash <<'EOF'\ncd codebases/orders-api\ngit push\nEOF"],
    ["xargs", "echo main | xargs git -C codebases/orders-api push origin"],
    ["find running it", "find codebases -name .git -execdir git push \\;"],
    ["a subshell", "(cd codebases/orders-api; git reset --hard)"],
    ["a substitution", "echo $(git -C codebases/orders-api commit -m x)"],
    ["eval", "eval 'git -C codebases/orders-api push'"],
    ["heavy-run", `./duncan heavy-run '{"command":["git","push","origin","main"],"cwd":"codebases/orders-api"}'`],
  ])("refuses %s", (_form, command) => {
    refused(command);
  });

  it("refuses an alias kept in the person's own settings", () => {
    writeFileSync(join(home, ".gitconfig"), "[alias]\n\tp = push --force-with-lease\n");
    refused("git -C codebases/orders-api p");
  });

  it("refuses an alias of a worktree's repository", () => {
    const worktree = join(root, "codebases", "orders-api-two");
    mkdirSync(join(repository, ".git", "worktrees", "orders-api-two"), { recursive: true });
    writeFileSync(join(repository, ".git", "worktrees", "orders-api-two", "commondir"), "../..\n");
    mkdirSync(worktree, { recursive: true });
    writeFileSync(join(worktree, ".git"), `gitdir: ${join(repository, ".git", "worktrees", "orders-api-two")}\n`);
    refused("git -C codebases/orders-api-two save wip");
  });

  it("does not take an alias in place of git's own command of the same name", () => {
    writeFileSync(join(home, ".gitconfig"), "[alias]\n\tstatus = push\n");
    expect(decideOn("git -C codebases/orders-api status").decision).toEqual({ decision: "allow" });
  });
});

describe("the GitHub command line", () => {
  const REFUSED_GITHUB: [string, string][] = [
    ["a pull request merged", "pr merge 12 --squash"],
    ["a pull request closed with its branch deleted", "pr close 12 --delete-branch"],
    ["a release made", "release create v1.2.0 --notes x"],
    ["a release changed", "release edit v1.2.0 --draft=false"],
    ["a file added to a release", "release upload v1.2.0 dist/orders.tgz"],
    ["a release deleted", "release delete v1.2.0 --yes"],
    ["a release's file deleted", "release delete-asset v1.2.0 orders.tgz"],
    ["a repository deleted", "repo delete acme/orders-api --yes"],
    ["a branch synced on GitHub", "repo sync acme/orders-api --force"],
    ["a branch deleted by a raw request", "api -X DELETE repos/acme/orders-api/git/refs/heads/feature-orders"],
    ["a raw request with fields", "api repos/acme/orders-api/releases -f tag_name=v1.2.0"],
    ["a raw request with the method joined", "api --method=PUT repos/acme/orders-api/pulls/12/merge"],
    ["a raw mutation", "api graphql -f 'query=mutation { mergePullRequest(input: {pullRequestId: \"x\"}) { clientMutationId } }'"],
  ];
  const GITHUB_FORMS: [string, (words: string) => string][] = [
    ["written plainly", (words) => `gh ${words}`],
    ["inside a shell", (words) => `sh -c ${JSON.stringify(`gh ${words}`)}`],
    ["behind env and command", (words) => `env GH_PROMPT_DISABLED=1 command gh ${words}`],
  ];

  describe.each(REFUSED_GITHUB)("%s", (_act, words) => {
    it.each(GITHUB_FORMS)("is refused %s", (_form, write) => {
      refused(write(words));
    });
  });

  it("refuses an alias of its own set on the line for such an act", () => {
    refused("gh alias set land 'pr merge --rebase'");
    expect(decideOn("gh alias set prs 'pr list --author @me'").decision).toEqual({ decision: "allow" });
  });

  it.each(["gh pr view 12", "gh pr list", "gh pr create --fill --draft", "gh release list", "gh release view v1.2.0", "gh api repos/acme/orders-api/pulls", "gh api -X GET search/issues -f q=orders", "gh api graphql -f 'query=query { viewer { login } }'", "gh repo view acme/orders-api"])("lets through %s", (command) => {
    expect(decideOn(command).decision).toEqual({ decision: "allow" });
  });
});

describe("what the rules allow", () => {
  it.each([
    "git commit --dry-run",
    "git push --help",
    "git stash push -m drop",
    "git stash -m drop",
    "git tag -n 3",
    "git rm -n notes.md",
    "git fetch origin +refs/heads/main:refs/remotes/origin/main",
    "git worktree add ../orders-api-two -b two",
    "npm version",
    "npm version patch --no-git-tag-version",
    "git status",
    "git -C codebases/orders-api log --oneline -5",
    "git -C codebases/orders-api diff --stat",
    "git -C codebases/orders-api show HEAD",
    "git -C codebases/orders-api fetch origin",
    "git -C codebases/orders-api branch",
    "git -C codebases/orders-api branch feature-billing origin/main --no-track",
    "git -C codebases/orders-api checkout -b feature-billing origin/main --no-track",
    "git -C codebases/orders-api checkout main",
    "git -C codebases/orders-api checkout feature-orders",
    "git -C codebases/orders-api switch -c feature-billing",
    "git -C codebases/orders-api switch main",
    "git -C codebases/orders-api worktree add ../orders-api-two -b feature-billing origin/main",
    "git -C codebases/orders-api worktree list",
    "git -C codebases/orders-api add src/index.ts",
    "git -C codebases/orders-api stash",
    'git -C codebases/orders-api stash push -m "before git push --force"',
    "git -C codebases/orders-api stash pop",
    "git -C codebases/orders-api stash list",
    "git -C codebases/orders-api apply fixes.patch",
    "git -C codebases/orders-api tag",
    "git -C codebases/orders-api tag -l 'v1.*'",
    "git -C codebases/orders-api tag --contains HEAD",
    "git -C codebases/orders-api clean -n",
    "git -C codebases/orders-api remote -v",
    "git -C codebases/orders-api config --get remote.origin.url",
    "git -C codebases/orders-api config remote.origin.url",
    "git -C codebases/orders-api submodule status",
    "git -C codebases/orders-api mv notes.md docs.md",
  ])("lets through %s", (command) => {
    expect(decideOn(command).decision).toEqual({ decision: "allow" });
  });

  it.each([
    ["an echo", 'echo "git commit -m x && git push --force"'],
    ["a search", 'grep -rn "git reset --hard" docs'],
    ["a search of the history", 'git -C codebases/orders-api log --grep "git push"'],
    ["a comment", "ls # then git push"],
    ["a here document to cat", "cat <<'EOF'\ngit push origin main\nEOF"],
    ["a file's text", "printf 'git commit\\n' > codebases/orders-api/HOW.md"],
  ])("lets through the words in %s", (_where, command) => {
    expect(decideOn(command).decision).toEqual({ decision: "allow" });
  });

  it("does not touch the engine's own commits, made by its commands", () => {
    expect(decideOn(`./duncan memory-compact-apply '{"workspace":"home","plan":"assistant/compact/plan.json"}'`).decision).toEqual({ decision: "allow" });
    expect(decideOn(`./duncan heavy-run '{"command":["git","status"],"cwd":"codebases/orders-api"}'`).decision).toEqual({ decision: "allow" });
  });

  it("lets through what it cannot judge, and records it", () => {
    const { decision, events } = decideOn('git -C codebases/orders-api "$ACTION"');
    expect(decision).toEqual({ decision: "allow" });
    expect(events).toEqual([expect.objectContaining({ kind: "cannot-judge", rule: "git-is-the-persons" })]);
  });
});

describe("wherever the repository is", () => {
  beforeEach(() => {
    makeRepository(join(root, "workspaces", "home"));
    makeRepository(root);
  });

  it.each([
    ["in a codebase", "codebases/orders-api"],
    ["in a workspace", "workspaces/home"],
    ["at the root", "."],
  ])("refuses a commit and a push %s, and lets a read through", (_where, folder) => {
    refused(`git -C ${folder} commit -m "Add the orders export"`);
    refused(`git push`, join(root, folder));
    expect(decideOn(`git -C ${folder} status`).decision).toEqual({ decision: "allow" });
  });
});
