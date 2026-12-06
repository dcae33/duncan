<!-- GENERATED — do not edit; source: domains/it/init-source.md. Regenerate via `node mcp-server/dist/cli.js gen-init-files`. -->

# Duncan

Token-optimized context management with a workflow CLI + MCP server. This repo sits **above** your project codebases (`codebases/`, gitignored) and holds durable project context (`workspaces/{ws}/projects/`) so AI assistants stay useful across sessions. The host LLM is a **swappable loader** — the context, workflow, memory, and conventions are repo-owned and LLM-neutral, so they travel with the repo no matter which assistant reads them.

## Workflow

Two surfaces, same Zod-validated logic:

- **CLI** (preferred — zero schema overhead in context):
  ```
  node mcp-server/dist/cli.js <cmd> '<json>'
  ```
  Core commands: `init`, `create-spec`, `create-plan`, `next-tasks`, `claim-task`, `update-status`, `complete`, `milestones`, `sync-history`. Exit 0 = success (JSON on stdout); exit 1 = error (JSON on stderr).
- **MCP server** (optional): once registered it offers `next-tasks` and `sync-conv` as the tools `get_next_tasks` and `sync_conventions`; how to register is in `mcp-server/TOOLS.md`.

Spec-first cycle: `create-spec` → `create-plan` → `next-tasks` → `claim-task` → execute → `update-status` → `complete`.

**First run?** If `.ai/setup-state.yaml` is present and not completed, this install hasn't finished setup — run **`/start-here`** first (it configures your LLM(s) and unlocks the workflow commands). An absent state file means a grandfathered install; nothing to do.

Full command + tool reference: `mcp-server/TOOLS.md`.

## Skills & commands

The workflow's **skills** are canonical playbooks at `domains/it/playbooks/{name}/SKILL.md`. Tools with custom-command support get generated thin wrappers so each skill is a native slash-command — Claude (`.claude/skills/`), Gemini CLI (`.gemini/commands/`), Cursor (`.cursor/commands/`); regenerate them with `node mcp-server/dist/cli.js sync-wrappers`. **Universal fallback (works on any tool):** to run a skill, ask your LLM to read `domains/it/playbooks/{name}/SKILL.md` and follow it — the pointer path always works, no custom-command support required.

## Workspaces

Data is split into **workspaces**, one per sphere of the operator's work or life (for example `work` and `life`, or a single `main`). Each is its own folder and git repository with a boundary: `never-leaves` (stays on this machine) or `may-sync` (may be copied to another machine). `instance.yaml` at the repo root lists the mounted workspaces and the default one.

- Projects live at `workspaces/{ws}/projects/{name}/`. Find one with `node mcp-server/dist/cli.js where '{"project":"{name}"}'` or the glob `workspaces/*/projects/{name}/`. List the workspaces with `node mcp-server/dist/cli.js workspaces '{}'`.
- Personal files (profile, memory, decisions, growth, tasks, inbox, journal, reports) are per workspace, under `workspaces/{ws}/`.
- Operational data (activity log, metrics, graph index, dashboard) stays under `assistant/`: machine data, never synced, not part of a workspace. Codebases stay in `codebases/`.
- Data with no clear home goes to the default workspace. Content from a never-leaves workspace is never copied into a may-sync one.
- `workspace-init` creates a workspace (`/start-here` does it on first run).
- `project-move` moves a project to another workspace, `workspace-unmount` retires a workspace and `workspace-mount` brings it back; never by a hand edit of `instance.yaml` or a folder move.

## Memory (repo-owned, LLM-neutral)

Accreted memory lives in each workspace's `memory/` folder. `workspaces/{ws}/memory/MEMORY.md` is the index (one line per fact), with one file per fact alongside it. The session-start hook injects every workspace's index under a heading naming the workspace and its boundary. Each workspace's core rules are in its `memory/CORE.md`. A host with no session-start hook reads that file for every mounted workspace before anything else, then the index. Consult the index for context and read individual files on demand. A new fact goes to the workspace of the project in hand, else the default workspace.

**Override (takes precedence over any host-LLM default):** persist accreted memory ONLY under a workspace's `memory/` folder (`workspaces/{ws}/memory/`), never in a host LLM's own memory store (e.g. a `~/.claude/.../memory/` directory). The repo owns its memory so it travels across LLMs.

## Scratch files

**Override (takes precedence over any host-LLM default):** keep intermediate files in `.ai/scratch/` at the repo root (gitignored, create it as needed), never in a host LLM's session scratchpad (e.g. `/tmp/claude-<uid>/.../scratchpad`), which is lost on a reboot or a WSL crash. Anything worth keeping beyond the task goes to the milestone notes or the project folder.

## Conventions

Learned coding conventions are read in layers. The base is the engine's `domains/it/conventions.md`; each workspace adds the conventions learned in it in `conventions.md` at its top (`workspaces/{ws}/conventions.md`). Before writing code, read the base, then the conventions file of the workspace of the project in hand.

**Override (takes precedence over any host-LLM default):** persist a new convention only through the approval step (`apply-proposal`), which appends it to a workspace's `conventions.md`: never into the base and never in a host LLM's own store.

## Safety Rules (non-negotiable)

- **Git: no commits, no pushes, nothing destructive.** Agents may run anything that sets up or carries out the work: fetch, create branches and worktrees (from `origin/main` with `--no-track`), switch branches in their own worktree, stash, stage, apply patches. They never `commit`, `push`, `merge`, `rebase`, `reset`, `cherry-pick` or `revert`, never delete a branch, worktree, stash or tag, and never discard uncommitted work (`restore`, `clean`, `checkout -- <path>`, forced switches). Surface a suggested commit message; the operator commits and pushes.
- **Never push to `origin`. Never commit to `main`/`master`.** Branch and let the operator merge.
- **Never create / drop / migrate databases** without explicit operator approval.

## Full Operating Rules

The complete rules — permission modes, data-and-storage, agent economy, plan/task conventions, the worktree/port convention, the workspace layout, the direct-file-reads map, the self-improving loop, and the personal-assistant layer — live in **`domains/it/agent-rules.md`**. Read it when acting in this repo. Non-MCP clients: fall back to the playbooks under `domains/it/prompts/archive/`.

## Claude Code specifics

- **Skills:** the workflow playbooks are exposed as slash-command skills under `.claude/skills/` (generated thin wrappers over `domains/it/playbooks/`). Invoke them by name (e.g. `/wrap-up`, `/plan-review`, `/catchup`); regenerate wrappers with `node mcp-server/dist/cli.js sync-wrappers`.
- **Memory on session start:** a SessionStart hook (`.claude/hooks/load-memory.sh`) injects the titles from each workspace's memory index each session, under a heading naming the workspace, for ambient parity. It surfaces the relevance-gated global core; project-scoped memories load on demand via `node mcp-server/dist/cli.js recall {project}`.
- **Memory home override (harness):** this takes precedence over Claude Code's own memory store — persist accreted memory ONLY under a workspace's `memory/` folder (`workspaces/{ws}/memory/`), never in a `~/.claude/.../memory/` directory. The repo owns its memory so it travels across LLMs.
- **Scratchpad override (harness):** this takes precedence over Claude Code's own instruction to use its session scratchpad: keep intermediate files in `.ai/scratch/`. The `scratchpad-guard` PreToolUse hook denies a Write, Edit or NotebookEdit into the scratchpad, or a shell command that names it, and gives the folder to use instead.
