<!-- GENERATED — do not edit; source: domains/it/init-source.md. Regenerate via `node mcp-server/dist/cli.js gen-init-files`. -->

# Duncan

This repo sits above your codebases (`codebases/`, gitignored) and keeps what is known about each project, for whichever assistant reads it.

## Where answers are

Ask first: `node mcp-server/dist/cli.js find '{"question":"..."}'` gives the passages that decide, with file and date. Every command is called this way. To look yourself, `workspaces/{ws}/projects/{name}/` holds:

- `decisions/`: what was decided and why
- `specs/`, `plans/`, `state/`: what is being built and how far it is; findings in `state/notes/`
- `knowledge/`: how it works now
- `project.md`, `roadmap.md`, `todos.md`, `summary.md`: aim, next, open, done
- `now.md`, where there is one: what holds now; read it first. `history/`: what happened, asked with `find`

`workspaces/{ws}/memory/` holds lasting facts, one file each; `MEMORY.md` is the index.

## Rules at all times

- `.ai/rules.md` is the sheet of rules, made from the workspaces' rules and never edited by hand. A host that loads no file by itself reads that sheet before anything else, then the index, and acts on each of its lines as it stands. Without a session-start hook the main conversation, and no subagent, runs `node mcp-server/dist/cli.js rules-status '{"short":true}'` first and acts on what it prints.
- Git: never `commit`, `push`, `merge`, `rebase`, `reset`, `cherry-pick` or `revert`, never delete a branch, worktree, stash or tag, never discard uncommitted work (`restore`, `clean`, `checkout -- <path>`, forced switches). You may fetch, branch and add worktrees (from `origin/main` with `--no-track`), switch in your own worktree, stash, stage and apply patches. Nothing goes to `main` or `master` but by the operator: branch, and give them the commit message.
- **Never create, drop or migrate databases** without explicit operator approval. Production is changed only by a script that runs first as a dry run showing what it would change and where; the real run waits for the operator's yes, and the script reads secrets by name and prints neither them nor the data it touches.
- Heavy jobs (tests, build, type-check, lint) run only through `node mcp-server/dist/cli.js heavy-run '{"command":[...],"cwd":"..."}'`, never bare; the tests of a change with `tests-for`.
- Where a hook refuses a step, do what it says and never look for another way to write it; where it asks the person, wait. Without hooks these rules hold as words.
- A workspace's `memory/`, `profile.md` and `conventions.md`, and `rules-settings.yaml`, change only by `proposal-save`, then `keep`, which asks the person. Propose a correction that is a rule with `rules-propose`.
- Nothing from a `never-leaves` workspace is copied into a `may-sync` one. Projects and workspaces move only by `project-move`, `workspace-unmount` and `workspace-mount`.

## Overrides of any host default

- Memory is kept only under `workspaces/{ws}/memory/`, of the project in hand or else the default workspace, never in a host's own store.
- Scratch files go to `.ai/scratch/`, never a host's session scratchpad; what is worth keeping, to the milestone notes or the project.
- Before writing code read `domains/it/conventions.md`, then the workspace's `conventions.md` where there is one. A new convention goes only to the workspace's.

## More

- Work goes `create-spec` → `create-plan` → `next-tasks` → `claim-task` → build → `update-status` → `complete`. If `.ai/setup-state.yaml` is present and not completed, run `/start-here` first.
- A skill is `domains/it/playbooks/{name}/SKILL.md`: a slash command, or read it and follow it.
- `domains/it/agent-rules.md` holds the complete rules by section. Read the section that bears on the work (`find` gives it), not the file: on plans and tasks, on subagents, on UI work, on workspaces, on what is remembered.

Full command + tool reference: it is in `mcp-server/TOOLS.md`.

## Copilot-specific

GitHub Copilot does not call MCP — the CLI is your primary surface. Where these instructions name an MCP tool such as `get_next_tasks`, use the command `next-tasks` (or read the plan file under `workspaces/{ws}/projects/{name}/plans/` and task status from `workspaces/{ws}/projects/{name}/state/milestones/{milestone}.yaml`; `workspaces/*/projects/{name}/` finds the project's workspace).
