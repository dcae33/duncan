---
name: what-changed
description: Make the page that shows what changed in a project's code, for a session or a closed milestone, from what the session already knows
argument-hint: "[project] [session|milestone name]"
classification: judgement
classification-reason: Chooses the few changes that explain the rest and words them for a reader who was not there.
---
# What Changed

You are the personal assistant for the operator described in the workspace profiles (`workspaces/{ws}/profile.md`, one per mounted workspace). Read them first.

This skill makes one page that shows what changed in the code: where it is, what it did before and what it does now, and the few changes that matter, in the order that explains them. The command reads the change from git, checks what you wrote against it and writes the page. You choose the stops and write the words from what the session knows. Start no agent and no model run; the command starts none either.

## Input

`$ARGUMENTS` may include:
- **Project**: the project whose codebases changed (infer from the files touched if not given)
- **Scope**: the session (the default) or a milestone by name, for the work of the whole milestone

## Process

### 1. Find where the change starts

The command needs, for each repository, the commit the change starts from. It runs up to the files as they are now unless you give an ending commit, so work that is not committed yet is included.

- **A session**: the commit the work began from, which is what `HEAD` pointed at when the session began. If that is not known, the commit the branch was made from: `git -C {repository} merge-base HEAD origin/main` (or the branch the work was cut from). Take the full or abbreviated hash.
- **A milestone**: the commit before its first change. Read the day it started in the milestone's state file (`started`), and take the first line of `git -C {repository} log --reverse --since="{day} 00:00" --format=%H`, leaving out a commit that day made for other work. The change starts at that commit's parent: `git -C {repository} rev-parse {commit}^`. When nothing was committed since, it starts at `HEAD`.
- **Several repositories or worktrees**: one page holds them all. List each in `repositories`; each is the project's codebases folder itself or a folder below it. A piece of code then names its repository.

With no change to the code, say so and make no page.

### 2. Choose the stops

At most seven. Read the diff, then choose the few changes that explain the rest.

- **The outcome first.** The title states what is now true, in words a person who was not there understands: "Duncan will not call an old version safe to delete while something still uses it", not "Fix stale path scan". The lead is one to three sentences on the same, with the reason it matters.
- **In the order that explains them**, not by file name or by the order the files changed. The first stop is the change a reader needs before the next one makes sense; tests and small follow-ups come last.
- **Before and now, a sentence each.** What was so before, what is so now, as a reader would observe it. Not what the code does line by line.
- **A note only where a line would be misread**, on a single line of the code shown. Most pieces need none.
- **Name the changed lines you leave out.** Each piece says by itself how many changed lines of its file it does not show; add `leftOut`, one sentence on what they are ("The old loop body, moved into a small function and working as before").
- **No identifiers of the records.** Never write a task, requirement, criterion or milestone by its identifier (`P1.2`, `FR-004`, `SC-001`, a milestone's name). Say what the thing is. Text between backticks is code and is not checked.
- **Never claim what the code shown does not support.** A claim about behaviour must be visible in the lines of the stop, or true of a test that you ran. When unsure, say less.

### 3. Run the command

```bash
node mcp-server/dist/cli.js what-changed '{
  "project": "{project}",
  "name": "{kebab-case-name}",
  "title": "{the outcome}",
  "lead": "{one to three sentences}",
  "repositories": [{"folder": "codebases/{repository}", "from": "{commit}"}],
  "stops": [
    {
      "title": "{what changed here}",
      "before": "{what was so before}",
      "now": "{what is so now}",
      "code": [
        {"file": "{path in the repository}", "from": 10, "to": 24,
         "notes": [{"line": 14, "say": "{why this line}"}],
         "leftOut": "{what the other changed lines are}"}
      ]
    }
  ]
}'
```

- `from` and `to` of a piece are the first and last line **after the change**, counting the removed lines that sit among them. For a file that was removed, they are the lines it had.
- A piece must hold at least one changed line, and a note must be on a line the piece shows.
- With an ending commit (`"to"` in a repository), the page is the same one however the work is committed later.
- On any problem the command lists every one, each naming its stop, and writes nothing: fix them and run it again. A page of the same name is replaced.

### 4. Report the page

The answer holds the paths of the page and the record from the root, the counts of files and lines, and the number of stops. Give the page's path, and mention that `serve` lists it on the project's page. If the answer carries a warning about the editor setting, pass it on.

## Rules

- **The page is machine data.** It holds code of the project and lives under `assistant/what-changed/`, which is never tracked. Do not copy it into a repository.
- **Write for someone who was not there.** If a sentence needs the session to be understood, rewrite it.
- **Keep the words plain.** No em dashes, no marketing words, no claims of quality.
