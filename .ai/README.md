# AI Context Navigator

Tool-agnostic Tier-0 entry point. Your client's per-tool file (`CLAUDE.md`, `GEMINI.md`, `.cursorrules`, `.github/copilot-instructions.md`) covers operating rules and is auto-loaded. Read this when you need a map.

## Layout

```
codebases/{name}/        # Cloned project repos (gitignored)
domains/{domain}/
  personas/              # On-demand AI lenses (empty in fresh clone)
  prompts/archive/       # Fallback prompts for non-MCP clients
instance.yaml            # Which workspaces this machine mounts (instance data)
workspaces/{ws}/         # One per sphere, each its own git repository with a boundary
  projects/{name}/       # Project context (see below)
  memory/  decisions/  growth/  inbox/  journal/  reports/  areas/  profile.md  tasks.md
assistant/               # Operational data of this instance (activity, metrics, graph); never synced
mcp-server/              # Workflow CLI + MCP server
```

Find a project with `node mcp-server/dist/cli.js where '{"project":"{name}"}'` or the glob `workspaces/*/projects/{name}/`; list the workspaces with `workspaces '{}'`.

A project:

```
workspaces/{ws}/projects/{name}/
  load-{name}.md  project.md  roadmap.md  summary.md  todos.md
  specs/  plans/  state/{meta.yaml, milestones/}
```

## Scratch folder

`.ai/scratch/` holds the files an agent writes for its own use during a task: fetched pages, generated inputs, test output, drafts. Create it when needed. It is gitignored and sits on the repo's disk, so it survives a PC reboot or a WSL crash, which the host's session scratchpad in `/tmp` does not. Anything worth keeping beyond the task goes to the milestone notes (`state/notes/{milestone}.md`) or the project folder. The operator may clear the folder at any time.

## Loading tiers

- **Tier 0** — this + per-client file. Always loaded.
- **Tier 1** — project loader, persona, skill (~150–600 tokens). On demand.
- **Tier 2** — `docs/`. Humans only.

## Starting a session

- Working a project: `workspaces/{ws}/projects/{name}/load-{name}.md`
- Need a lens: `domains/it/personas/{name}.md`
- Operator workflow (Claude Code): `/standup`, `/digest`, `/report`, `/catchup`, `/weekly-review`, `/inbox`, `/wrap-up`, `/meeting-prep`, `/audit-project`, `/design-spec`, `/growth`

## Workflow surface

Same Zod validators, YAML-based state, two transports:

- **CLI** (preferred): `node mcp-server/dist/cli.js <cmd> '<json>'` — `init`, `create-spec`, `create-plan`, `claim-task`, `update-status`, `complete`, `sync-conv`
- **MCP** (structured-output only): `get_next_tasks`, `sync_conventions`

Reference: `mcp-server/TOOLS.md`. Setup: `docs/guides/setup.md`. No MCP? Fall back to `domains/it/prompts/archive/`.

## Routing rule

When user intent matches a workflow action, use the corresponding CLI command — don't improvise. For plan creation, always `create-plan`; never enter built-in plan mode.

## Deeper

`README.md` (overview) · `docs/repo-mental-map.md` (architecture) · `assistant/README.md` (operational data) · `docs/guides/` (deep dives).
