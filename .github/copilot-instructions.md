<!-- GENERATED — do not edit; source: domains/it/init-source.md. Regenerate via `node mcp-server/dist/cli.js gen-init-files`. -->

# Duncan

Token-optimized context management with a workflow CLI + MCP server. This repo sits above your project codebases (`codebases/`, gitignored) and holds durable project context (`workspaces/{ws}/projects/`) so AI assistants stay useful across sessions. The host LLM is a swappable loader: the context, workflow, memory and conventions are repo-owned and LLM-neutral, so they travel with the repo no matter which assistant reads them.

## Workflow

Two surfaces, same Zod-validated logic:

- CLI (preferred, zero schema overhead in context):
  ```
  node mcp-server/dist/cli.js <cmd> '<json>'
  ```
  Exit 0 = success (JSON on stdout); exit 1 = error (JSON on stderr).
- MCP server (optional): once registered it offers `next-tasks` and `sync-conv` as the tools `get_next_tasks` and `sync_conventions`; how to register is in `mcp-server/TOOLS.md`.

Spec-first cycle: `create-spec` → `create-plan` → `next-tasks` → `claim-task` → execute → `update-status` → `complete`.

First run? If `.ai/setup-state.yaml` is present and not completed, this install hasn't finished setup: run `/start-here` first (it configures your LLM(s) and unlocks the workflow commands). An absent state file means a grandfathered install; nothing to do.

Full command + tool reference: `mcp-server/TOOLS.md`.

## Skills & commands

The workflow's skills are canonical playbooks at `domains/it/playbooks/{name}/SKILL.md`. Tools with custom-command support get generated thin wrappers so each skill is a native slash command: Claude (`.claude/skills/`), Gemini CLI (`.gemini/commands/`), Cursor (`.cursor/commands/`). Regenerate them with `node mcp-server/dist/cli.js sync-wrappers`. On any other tool, ask your LLM to read `domains/it/playbooks/{name}/SKILL.md` and follow it; that works with no custom-command support.

## Workspaces

Data is split into workspaces, one per sphere of the operator's work or life (for example `work` and `life`, or a single `main`). Each is its own folder and git repository with a boundary: `never-leaves` (stays on this machine) or `may-sync` (may be copied to another machine). `instance.yaml` at the repo root lists the mounted workspaces and the default one.

- Projects live at `workspaces/{ws}/projects/{name}/`. Find one with `node mcp-server/dist/cli.js where '{"project":"{name}"}'` or the glob `workspaces/*/projects/{name}/`. List the workspaces with `node mcp-server/dist/cli.js workspaces '{}'`.
- Operational data (activity log, metrics, graph index, dashboard) stays under `assistant/`: machine data, never synced, not part of a workspace. Codebases stay in `codebases/`.
- Data with no clear home goes to the default workspace. Content from a never-leaves workspace is never copied into a may-sync one.
- `project-move` moves a project to another workspace, `workspace-unmount` retires a workspace and `workspace-mount` brings it back; never by a hand edit of `instance.yaml` or a folder move.

## Memory (repo-owned, LLM-neutral)

Accreted memory lives in each workspace's `memory/` folder. `workspaces/{ws}/memory/MEMORY.md` is the index (one line per fact), with one file per fact alongside it. The session-start hook injects every workspace's index under a heading naming the workspace and its boundary. The rules a session acts on at all times are in `.ai/rules.md` at the root, a sheet made from every mounted workspace's rules and never edited by hand. A host that loads no file by itself reads that sheet before anything else, then the index, and acts on each of its lines as it stands. A rule for the main session alone is not in the sheet: the session-start hook gives it, and on a host without that hook the main conversation, and no subagent, runs `node mcp-server/dist/cli.js rules-status '{"short":true}'` before anything else and acts on the lines it prints. Consult the index for context and read individual files on demand. A new fact goes to the workspace of the project in hand, else the default workspace.

Override, which takes precedence over any host-LLM default: persist accreted memory only under a workspace's `memory/` folder (`workspaces/{ws}/memory/`), never in a host LLM's own memory store (e.g. a `~/.claude/.../memory/` directory). The repo owns its memory so it travels across LLMs.

## Scratch files

Override, which takes precedence over any host-LLM default: keep intermediate files in `.ai/scratch/` at the repo root (gitignored, create it as needed), never in a host LLM's session scratchpad (e.g. `/tmp/claude-<uid>/.../scratchpad`), which is lost on a reboot or a WSL crash. Anything worth keeping beyond the task goes to the milestone notes or the project folder.

## Conventions

Learned coding conventions are read in layers. The base is the engine's `domains/it/conventions.md`; each workspace adds the conventions learned in it in `conventions.md` at its top (`workspaces/{ws}/conventions.md`). Before writing code, read the base, then the conventions file of the workspace of the project in hand.

Override, which takes precedence over any host-LLM default: persist a new convention only through the approval step (`proposal-save`, then `keep` on the person's yes), which appends it to a workspace's `conventions.md`: never into the base and never in a host LLM's own store.

## Safety rules

- Git: no commits, no pushes, nothing destructive. Agents may run anything that sets up or carries out the work: fetch, create branches and worktrees (from `origin/main` with `--no-track`), switch branches in their own worktree, stash, stage, apply patches. They never `commit`, `push`, `merge`, `rebase`, `reset`, `cherry-pick` or `revert`, never delete a branch, worktree, stash or tag, and never discard uncommitted work (`restore`, `clean`, `checkout -- <path>`, forced switches). Surface a suggested commit message; the operator commits and pushes. Never push to `origin` and never commit to `main` or `master`: branch and let the operator merge.
- The rules guard (a hook, on Claude Code) holds the git rule and the memory: it refuses a refused act however it is written and says what to do instead; do that and never look for another way to write it. Where it puts a step to the person, wait for the answer. A workspace's `memory/`, `profile.md` and `conventions.md`, and `rules-settings.yaml`, change only by `proposal-save` and then `keep`, which asks the person; a correction that is a rule is proposed with `rules-propose`. On a host that runs no hooks, these rules are words and hold as written.
- **Never create, drop or migrate databases** without explicit operator approval. Production is changed only by a script that runs first as a dry run showing what it would change and where; the real run waits for the operator's yes, and the script reads secrets by name and prints neither them nor the data it touches.
- Heavy jobs (a test suite, a build, a type-check, lint) run only through `node mcp-server/dist/cli.js heavy-run '{"command":[...],"cwd":"..."}'`, never bare: it fits them to the memory left. The tests of a change run with `tests-for`.

## Full Operating Rules

The complete rules live in `domains/it/agent-rules.md`. Read it when acting in this repo. Non-MCP clients: fall back to the playbooks under `domains/it/prompts/archive/`.

## Copilot-specific

GitHub Copilot does not call MCP — the CLI is your primary surface. Where these instructions name an MCP tool such as `get_next_tasks`, use the command `next-tasks` (or read the plan file under `workspaces/{ws}/projects/{name}/plans/` and task status from `workspaces/{ws}/projects/{name}/state/milestones/{milestone}.yaml`; `workspaces/*/projects/{name}/` finds the project's workspace).
