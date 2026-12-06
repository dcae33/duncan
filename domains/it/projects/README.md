# Projects (legacy location)

Projects live in workspaces: `workspaces/{ws}/projects/{name}/`, found with `node mcp-server/dist/cli.js where '{"project":"{name}"}'`. This folder is where an install with no `instance.yaml` (the legacy layout) keeps its projects, until the upgrade migrates them into a workspace. The layout below is the same in either place.

Each subdirectory is one project — vision, specs, plans, milestone state, and historical context.

In a fresh clone this directory has no projects in it. Add yours via the workflow CLI (no manual file shaping needed):

```bash
node mcp-server/dist/cli.js init '{
  "name": "my-app",
  "vision": "One-paragraph description of what this project is for and who it serves.",
  "stack": "TypeScript, Node.js, Postgres"
}'
```

That creates `my-app/` with the conventional layout below: here in a legacy install, or in the default workspace's `projects/` folder (`workspaces/{ws}/projects/my-app/`) once workspaces are mounted. Add `"workspace":"{name}"` to choose another workspace.

## Conventional layout

```
workspaces/{ws}/projects/{name}/
├── project.md          # vision, stack, conventions, links to codebases
├── load-{name}.md      # tier-1 loader: reads project.md + state/meta.yaml
├── summary.md          # narrative milestone-by-milestone history (you maintain)
├── roadmap.md          # what's next (you maintain)
├── todos.md            # personal scratchpad (gitignored by default)
├── specs/              # FR-style specs (created via `create-spec`)
├── plans/              # YAML-task plans referencing specs (created via `create-plan`)
└── state/
    ├── meta.yaml       # active milestones (legacy; SQLite is the source of truth)
    └── milestones/     # per-milestone runtime state (gitignored)
```

## Workflow

Spec-first cycle:
1. `create-spec` — define what you want (FRs, actors, constraints)
2. `create-plan` — define how (phases of YAML tasks tied to FRs)
3. `claim-task` / `update-status` — mark progress as you execute
4. `complete` — close the milestone when all tasks are done

See `CLAUDE.md` (repo root) for the full command reference, and `.claude/skills/` for the conversational workflows that wrap them (`/standup`, `/digest`, `/report`, `/catchup`, etc.).

## Codebase mapping

By default a project's source code lives at `codebases/{name}/` (the `codebases/` directory is gitignored — clone your repos there manually). One project can span multiple sub-repos under `codebases/{name}/{repo-1}/`, `codebases/{name}/{repo-2}/`, etc.

If a single codebase hosts multiple projects (a shared monorepo), document the path-based attribution in the project's `project.md` so reports and audits can route changes correctly.
