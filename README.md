# Duncan

A repository that sits **above your project codebases** and gives AI coding assistants durable context: what each project is, what was decided, what is planned, what shipped, and how you work. The host LLM is a **swappable loader** — Claude Code, Gemini CLI, Cursor, Copilot or anything that reads a text file — because the context, the workflow, the memory and the conventions are files in this repo, not features of one assistant.

It is built for one operator running several projects at once, and it grows with use: the repo indexes itself, measures itself, and captures what you ask of it.

## Table of contents

- [Quick start](#quick-start)
- [What you get](#what-you-get)
  - [Durable context](#durable-context)
  - [The workflow](#the-workflow)
  - [Ask the repo](#ask-the-repo)
  - [Measure the repo](#measure-the-repo)
  - [Annotate the running app](#annotate-the-running-app)
  - [The personal layer and its skills](#the-personal-layer-and-its-skills)
- [Documentation by theme](#documentation-by-theme)
- [Supported LLMs](#supported-llms)
- [Hard rules](#hard-rules)
- [Extending the repo](#extending-the-repo)
- [Version](#version)
- [Licence and author](#licence-and-author)

## Quick start

To install from a release archive, with only Node and no checkout, follow [`docs/guides/installing.md`](docs/guides/installing.md). The steps below are for a checkout.

```bash
# 1. Clone next to your other projects
git clone https://github.com/dcae33/duncan.git duncan
cd duncan

# 2. Build the CLI and MCP server
cd mcp-server && npm install && npm run build && cd ..

# 3. (optional) Register the MCP server with Claude Code
claude mcp add duncan -- node "$PWD/mcp-server/dist/index.js"

# 4. First run: the setup journey configures your LLM(s) and unlocks the workflow
#    In Claude Code: /start-here   (any other tool: read domains/it/playbooks/start-here/SKILL.md and follow it)

# 5. Create your first workspace (a sphere of your work or life: its own folder and git repository),
#    unless /start-here already did, and initialize your first project in it
node mcp-server/dist/cli.js workspace-init '{"name":"main","sphere":"main","boundary":"never-leaves"}'
node mcp-server/dist/cli.js init '{"name":"my-app","vision":"One paragraph.","stack":"TypeScript, Node.js"}'
```

Every command is `node mcp-server/dist/cli.js <command> '<json>'`: exit 0 with JSON on stdout, exit 1 with JSON on stderr. The full walkthrough is [`docs/getting-started.md`](docs/getting-started.md); every command and MCP tool is documented in [`mcp-server/TOOLS.md`](mcp-server/TOOLS.md).

## What you get

### Durable context

- **Workspaces** hold what you know. Each is a sphere of your work or life (`work` and `life`, or a single `main`): its own folder, its own git repository, and a boundary in `workspace.yaml`, either `never-leaves` (stays on this machine) or `may-sync` (may be copied to another machine). `instance.yaml` lists the workspaces this machine mounts. Data with no clear home goes to the default workspace. The layout, shown once:

  ```
  instance.yaml                 the workspaces this machine mounts (instance data, not shipped)
  workspaces/{ws}/              one per sphere, each its own git repository
    workspace.yaml              sphere and boundary
    projects/{name}/            project context, specs, plans, state
    areas/  memory/  decisions/  growth/  inbox/  journal/  reports/
    profile.md  tasks.md
  assistant/                    this machine's operational data: activity, metrics, graph, dashboard
  codebases/{name}/             your code, cloned per machine, in no workspace
  ```

  An install with no `instance.yaml` is a legacy install: one implicit workspace with projects in `domains/it/projects/` and personal files in `assistant/`, unchanged until the upgrade migrates it. `workspaces`, `where`, `workspace-init` and `boundary-check` are in [`mcp-server/TOOLS.md`](mcp-server/TOOLS.md).
- **Per-project context** under `workspaces/{ws}/projects/{name}/`: `project.md` (vision, stack, conventions), `specs/` (requirements as `FR-XXX`), `plans/` (YAML tasks tied to requirements), `state/` (active milestones, task status, the completed-milestone ledger), plus `todos.md`, `roadmap.md`, `summary.md` and `decisions/`. Plain files: diffable, mergeable, readable by any assistant. Guide: [`docs/guides/writing-project-contexts.md`](docs/guides/writing-project-contexts.md).
- **Repo-owned memory** in each workspace's `memory/` folder: one file per fact, every workspace's index loaded at session start under a heading naming the workspace, never a host LLM's private store. Ships empty; yours accretes with use.
- **Learned conventions**: the engine's `domains/it/conventions.md` is the base, read before code is written, and what you learn goes to `workspaces/{ws}/conventions.md`.
- **Three-tier loading** keeps a session's meta-context small: what is always loaded, what loads on demand, what humans read. Guide: [`docs/guides/loading-strategies.md`](docs/guides/loading-strategies.md).

### The workflow

Spec-first, through the CLI: `create-spec` → `create-plan` → `/plan-review` (a mandatory gate on every plan) → `next-tasks` → `claim-task` → work → `update-status` → `complete`. The command line covers every step; `next-tasks` returns available tasks with parallelism hints, and the MCP server is an optional second surface that offers `next-tasks` and `sync-conv` as the tools `get_next_tasks` and `sync_conventions`; `validate` detects drift across the spec → plan → state graph; `milestones` classifies a project's work.

- **Honest outcomes**: a task can close as `superseded` with a reason, a milestone completes with an outcome, `revert-milestone` annotates the ledger without deleting, and every consumer understands the vocabulary.
- **Control posture**: plans declare how much the operator wants to be consulted (`standard`, `review`, `driver`, `autopilot`), with contracts and runnable invariants checked at claim and completion. Guide: [`docs/guides/standard-vs-driver.md`](docs/guides/standard-vs-driver.md).
- **An event log** (`assistant/activity/`, personal) records every workflow moment; `activity` and `timeline` derive effort and decision timelines from it.
- **A web companion** renders project state locally: `gen-dashboard` for a static page, `serve` for a live one.

### Ask the repo

`refresh-graph` derives a queryable **knowledge graph** from the repo's own structured fields — specs, plans, milestones, decisions, the ledger — and `query-graph` answers a question from it, ranked by how tightly a fact joins the things you named, with an honest no-match. Every fact carries a validity window, so `asOf` answers as of a past date. Two hooks keep it ambient: the index refreshes at session start and the ranked facts for each prompt are injected before the model wakes, within a fixed byte budget.

### Measure the repo

- **Eval corpus** — rows (the shipped ones in `domains/it/evals/rows/`, yours in a workspace's `evals/rows/`) assert properties of deterministic surfaces; `eval-run`, `eval-baseline` (immutable) and `eval-delta` (regressions first) turn them into a regression net for the LLM-facing side; `eval-mine` drafts rows from recorded plan drift.
- **Model routing** — playbooks declare a `model-tier`; `set-model-tier` refuses a change without a green eval delta; `routing-report` digests the savings.
- **Metrics series** — `snapshot-metrics` appends one dated record over nine sources to `assistant/metrics/snapshots.jsonl`, including the context governor's usage figures from agent events; milestone completion captures automatically; history backfills from recorded baselines.
- **Questions store** — the graph logs every question it answers; `record-question` and `/wrap-up` capture the ones a session answered another way, with how well.
- **Waiting clock** — prompt and stop hooks record when the agent went quiet and when you next acted; `activity` reports effort with that waiting removed.
- **Monthly effort** — `effort-month` splits a month's working days across projects in proportion to measured time, and `/lead-report` drafts the update in your own structure.

### Annotate the running app

`annotate-proxy` fronts a running dev server (websockets and hot reload pass through), injects a selection overlay into HTML only, and never modifies the project. Point at an element, write a note, save: the mark lands in `assistant/annotations/` stamped with its project and a pointer appears in that project's `todos.md`; `marks` renders each one ready to act on. The picker offers the full element stack under a click, lets you walk the ancestor ladder before saving, holds CSS animation still while armed, and anchors selectors on ids and purposeful attributes before falling back to structure.

Start it by alias — `annotate-proxy '{"alias":"my-app"}'` — from a launch registry that records how each frontend runs (`launch-ui` prints the commands), or say "start annotate on my-app": the `/annotate` skill does the same. The registry ships empty and is gitignored; the format is in [`mcp-server/TOOLS.md`](mcp-server/TOOLS.md).

### The personal layer and its skills

Each workspace holds your operator profile, decisions, growth goals, tasks, inbox, journal and reports (`workspaces/{ws}/`). `assistant/` holds only this machine's operational data, which is never synced. The workflow's skills are LLM-neutral playbooks under `domains/it/playbooks/`, and a workspace can add or replace skills of its own under `workspaces/{ws}/skills/`. Each is exposed as a slash command where the tool supports it (`.claude/skills/`, `.gemini/commands/`, `.cursor/commands/`, regenerated by `sync-wrappers`, pointing at the skill that wins) and runnable anywhere by reading its file. The shipped playbooks are indexed in [`domains/it/playbooks/SKILLS.md`](domains/it/playbooks/SKILLS.md); an instance with workspaces gets its own index of every skill and the layer it comes from at `assistant/skills-map.md`, rebuilt by `skills-map`. The daily ones are `/catchup`, `/standup`, `/digest`, `/wrap-up` and `/plan-review`. Domain personas live in `domains/it/personas/` (ships with the guide only; see [`docs/guides/creating-personas.md`](docs/guides/creating-personas.md)).

A **design-system contract** rounds it out: a project may declare its design system, `refresh-tokens` snapshots its tokens, plans carry a `uiWork` level, and `quality-gate` honors the declaration.

## Documentation by theme

| Theme | Where |
|---|---|
| First run and the first full cycle | [`docs/getting-started.md`](docs/getting-started.md), [`docs/guides/setup.md`](docs/guides/setup.md) |
| Architecture and the mental map | [`docs/repo-mental-map.md`](docs/repo-mental-map.md), [`docs/guides/mcp-server-architecture.md`](docs/guides/mcp-server-architecture.md), [`docs/guides/surface-matrix.md`](docs/guides/surface-matrix.md) |
| Command and tool reference | [`mcp-server/TOOLS.md`](mcp-server/TOOLS.md) |
| Writing context, personas and agents | [`docs/guides/writing-project-contexts.md`](docs/guides/writing-project-contexts.md), [`docs/guides/creating-personas.md`](docs/guides/creating-personas.md), [`docs/guides/creating-claude-agents.md`](docs/guides/creating-claude-agents.md), [`docs/guides/creating-gemini-agents.md`](docs/guides/creating-gemini-agents.md) |
| Token efficiency and loading | [`docs/guides/token-optimization-techniques.md`](docs/guides/token-optimization-techniques.md), [`docs/guides/loading-strategies.md`](docs/guides/loading-strategies.md) |
| Working with the agent | [`docs/guides/standard-vs-driver.md`](docs/guides/standard-vs-driver.md), [`docs/guides/mcp-code-review.md`](docs/guides/mcp-code-review.md), [`domains/it/agent-rules.md`](domains/it/agent-rules.md) |
| Taking a product release | [`docs/guides/upgrading.md`](docs/guides/upgrading.md), [`UPGRADE.md`](UPGRADE.md) |
| Per-client MCP setup | [`mcp-server/configs/`](mcp-server/configs/) |
| What each release added | [`CHANGELOG.md`](CHANGELOG.md) |
| The feature map | [`docs/feature-map/duncan.html`](docs/feature-map/duncan.html) |
| Slide decks and visual guides | [`docs/presentations/`](docs/presentations/) |

## Supported LLMs

| LLM | Init file | Notes |
|---|---|---|
| Claude Code | `CLAUDE.md` | Best supported: slash-command skills and the session hooks work out of the box. |
| Gemini CLI | `GEMINI.md` | Commands in `.gemini/commands/`; stdio MCP setup in `mcp-server/configs/generic-stdio.md`. |
| Cursor | `.cursorrules` | Commands in `.cursor/commands/`; MCP template in `mcp-server/configs/cursor.md`. |
| GitHub Copilot | `.github/copilot-instructions.md` | No MCP support; the CLI works directly. |
| OpenAI / Codex and cross-tool | `AGENTS.md` | The `AGENTS.md` standard — read it when there is no more specific file. |

The init files are generated from one neutral source by `gen-init-files`. **Bring your own LLM**: any tool that reads a text file gets the same rules; any tool that can run a shell command gets the whole workflow through the CLI.

## Hard rules

Read before letting an agent loose; they are stated in every init file.

- **Git is read-only for agents.** No `add`, `commit`, `merge`, `push`, `reset` or `rebase`; agents surface a commit message and the operator commits.
- **Never push to `origin`; never commit to `main`.** Branch and let the operator merge.
- **Never create, drop or migrate a database** without explicit approval.

## Extending the repo

Everything a user adds lives in a place that ships empty and travels with their copy:

- **Eval rows** — `workspaces/{ws}/evals/rows/`, run beside the shipped rows (the contract is in `domains/it/evals/README.md`).
- **Skills**: the engine's playbooks under `domains/it/playbooks/` are the base; your own go in `workspaces/{ws}/skills/{name}/SKILL.md`, then `sync-wrappers` and `skills-map`.
- **Memory and conventions**: `workspaces/{ws}/memory/` and `workspaces/{ws}/conventions.md`.
- **Personas** — `workspaces/{ws}/personas/`, over the shipped ones in `domains/it/personas/`.
- **Design systems** — `workspaces/{ws}/design-systems/`.
- **Benchmark data** — tasks and plans in `workspaces/{ws}/benchmarks/`; run records, check records and calibration configurations under `assistant/benchmarks/`.
- **The launch registry** — `assistant/launch-registry.yaml`.

`layers` lists what each kind is read from and what still sits in an old location.
- **Hooks** — `.claude/hooks/`, wired in `.claude/settings.json`; each is written to fail silently.

Branching out is expected: the mechanism is the product, the data is yours.

## Version

The version is single-sourced from `mcp-server/package.json`; the changelog is [`CHANGELOG.md`](CHANGELOG.md), and [`docs/guides/installing.md`](docs/guides/installing.md) installs it from its archive.

## Licence and author

Duncan is under the Apache License 2.0. The text is in [`LICENSE`](LICENSE) and the copyright holder is named in [`NOTICE`](NOTICE). Anyone may use, change and pass on the product under those terms. A change you send to the project is taken under the same licence, as the fifth section of the licence says.

Duncan is written by Daniel Caetano ([GitHub profile](https://github.com/dcae33)).

- The repository is at <https://github.com/dcae33/duncan>.
- The release archives are published at <https://github.com/dcae33/duncan/releases>.
- A fault is reported at <https://github.com/dcae33/duncan/issues>.
