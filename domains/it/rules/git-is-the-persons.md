---
name: git-is-the-persons
rule: History, what is sent, branches, worktrees, stashes, tags, uncommitted work and the remotes are the person's; an agent stages and offers the message.
level: checked
check: { kind: command, program: git, subcommands: [commit, push, merge, rebase, reset, cherry-pick, revert, am, pull, restore, clean, rm, filter-branch, filter-repo, commit-tree, update-ref, fast-import, send-pack, http-push] }
acts: refuse
instead: Stage the change with git add and give the person the commit message to use; the person commits, pushes and deletes.
lets-through: [reading, fetch, a new branch, a new worktree, switching branches, staging, stash, apply, the engine's own commits made by its commands]
given-by: product
given-on: 2026-12-16
---

A commit, a push or a deletion cannot be taken back by the person once it is made or sent, and a change of the remotes sends later work somewhere else. The agents' rules forbid these already; this rule holds them by what a command does, however it is written: with the folder option, after a change of folder, inside a shell, a wrapper or an alias.

Refused to an agent, in git:

- what makes or rewrites history: commit, merge, rebase, cherry-pick, revert, am, pull, reset, filter-branch, filter-repo, commit-tree, update-ref, fast-import, replace, notes that write, a tag made, a branch forced or moved over another (branch -f, -M, -C, checkout -B, switch -C);
- what sends it somewhere: push, send-pack, http-push;
- what deletes a branch, a worktree, a stash or a tag: branch -d, -D, --delete, worktree remove and prune, stash drop and clear, tag -d;
- what throws away uncommitted work: restore, clean (but for its dry run), rm, checkout -- with paths, checkout . and checkout of a file, checkout -f and -p, switch -f and --discard-changes, reflog expire and delete, prune;
- what changes the remotes: remote add, remove, rename, set-url, set-head and set-branches, and git config on remote. and url. settings;
- submodule, but for status, summary and the commands foreach runs, which are read in turn;
- an alias, given on the line or kept in git's settings, that stands for one of these.

Refused the same with the GitHub command line: merging a pull request, closing one with its branch deleted, making, changing or deleting a release, deleting a repository, syncing a branch on GitHub, and a raw request that writes.

Let through: reading, fetch, a new branch or worktree, switching branches, staging, stash, apply. The engine's own commits, made by its commands and not typed by an agent, are not touched. The denials in the settings stay as a second line.

## History

- 2026-12-16: shipped with the product, on for every install.
