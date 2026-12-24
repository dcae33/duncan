# Repository Mental Map

> Architecture, components, and design decisions for Duncan. Written for humans onboarding to the repo. Not auto-loaded by any AI client.

---

## 1. What this repo is

A **meta-repository** that sits above your project codebases and gives MCP-aware AI assistants the context they need to be useful across sessions. It is not the codebases themselves — those live elsewhere (or in `codebases/`, gitignored).

Three layers, in increasing scope:

```
┌──────────────────────────────────────────────────────────┐
│  workspaces/  Knowledge layer  "who you are, what you    │
│                                  decide, what you know,  │
│                                  your projects: one      │
│                                  workspace per sphere"   │
├──────────────────────────────────────────────────────────┤
│  assistant/   Operations layer "what this instance       │
│                                  recorded and derived:   │
│                                  activity, metrics,      │
│                                  graph, dashboard"       │
├──────────────────────────────────────────────────────────┤
│  codebases/   Code layer       "the actual git repos     │
│                                  you're modifying"       │
└──────────────────────────────────────────────────────────┘
```

The split between the first two is the rule that makes the rest work: **knowledge lives in workspaces, operations live in the instance.** A workspace is a sphere of your work or life (for example `work` and `life`, or one `main`) with its own folder, its own git repository and a boundary. Operational data is machine data: it is never synced and never part of a workspace.

The **workflow server** (`mcp-server/`) is the moving part. It exposes a CLI for everything you might script and an MCP server for the two operations whose structured output AI clients reason over.

---

## 2. Directory map

```
duncan/
├── .ai/
│   └── README.md                      # Tier 0 navigation hub (~300 tokens)
├── .claude/
│   ├── agents/                        # Custom Claude Code agents (personal by default — gitignored except README + .example)
│   └── skills/                        # Slash-command skills (tracked) — see §6
├── .gemini/                           # Gemini agent definitions
├── .github/
│   └── copilot-instructions.md        # Auto-loaded by GitHub Copilot
├── .cursorrules                       # Auto-loaded by Cursor IDE
├── CLAUDE.md                          # Claude Code guidance (auto-loaded)
├── GEMINI.md                          # Gemini guidance (auto-loaded)
├── README.md                          # Quick start + overview
│
├── instance.yaml                      # Which workspaces this machine mounts (instance data, not shipped)
│
├── workspaces/{ws}/                   # Knowledge layer: one per sphere, each its own git repository (see §3)
│   ├── workspace.yaml                 # sphere + boundary (never-leaves | may-sync)
│   ├── projects/{name}/               # Project context — see §4
│   ├── areas/                         # Ongoing parts of life (what, rules, projects)
│   ├── memory/                        # MEMORY.md index + one file per fact
│   ├── profile.md                     # operator identity
│   ├── decisions/                     # append-only decisions log
│   ├── growth/goals.md                # learning goals
│   ├── tasks.md                       # cross-project follow-ups
│   ├── inbox/                         # raw notes, brain dumps
│   ├── journal/                       # auto digests
│   └── reports/                       # generated reports
│
├── assistant/                         # Operations layer (see §3): this instance's machine data, never synced
│   ├── README.md
│   ├── activity/  metrics/  graph/    # event log, snapshot series, knowledge-graph index
│   ├── annotations/  screenshots/     # marks and captures
│   ├── night-shift/  evals/           # night queue and records, eval baselines
│   ├── self-improving/                # loop telemetry
│   └── dashboard/                     # rendered dashboard
│
├── codebases/                         # Cloned project repos (gitignored except README)
│
├── docs/                              # Tier 2 — human reference, never auto-loaded
│   ├── README.md
│   ├── getting-started.md
│   ├── repo-mental-map.md             # ← this file
│   ├── guides/                        # deep dives
│   └── presentations/                 # slide decks, visual guides
│
├── domains/
│   ├── it/
│   │   ├── conventions.md
│   │   ├── personas/                  # architect, code-reviewer, qa-tester, security-auditor, master-dev-mentor, ...
│   │   └── prompts/archive/           # Original workflow prompts (fallback for non-MCP clients)
│   └── finance/                       # Example second domain (analyst, auditor)
│
├── mcp-server/                        # CLI + MCP server (see §5)
│   ├── README.md
│   ├── TOOLS.md                       # full command/tool reference
│   ├── configs/                       # client config templates
│   └── src/                           # the source, in three layers (see §5)
│
├── shared/
│   ├── formats/code-style.md          # cross-domain coding standards
│   └── hooks/                         # quality gate hook templates
│
└── changelog/                         # repository evolution history
```

---

## 3. Workspaces and the `assistant/` layer

### Workspaces: where knowledge lives

`instance.yaml` at the repo root lists the mounted workspaces in order and names the default one. Each workspace folder carries a `workspace.yaml` with its sphere and its boundary: `never-leaves` (stays on this machine) or `may-sync` (may be copied to another machine, such as a home server). Create one with `workspace-init` (the command prints the `git init` line for you to run); list them with `workspaces`; find a project with `where`.

| Path in `workspaces/{ws}/` | Tracked? | Populated by | Purpose |
|---|---|---|---|
| `projects/{name}/` | yes | `init` and the workflow commands | Project context, specs, plans, state (§4) |
| `areas/{name}.md` | yes | you | An ongoing part of life: what it is, its rules, its projects |
| `memory/` | yes | the self-improving loop, `/wrap-up` | `MEMORY.md` index plus one file per fact. Injected at session start under a heading naming the workspace |
| `profile.md` | yes | you, `/start-here` | Identity, role, working style. Skills read it first to scope queries |
| `decisions/` | yes | `/wrap-up`, `/design-spec`, manually | Append-only cross-project decision log |
| `growth/goals.md` | yes | `/growth` | Active learning goals, cross-referenced to recent work |
| `tasks.md` | yes | manually, `/inbox` | Free-form follow-ups that don't fit a project's `todos.md` |
| `inbox/` | your call | you (paste raw notes) | Awaiting processing by `/inbox` |
| `journal/` | your call | `/digest`, `/weekly-review` | Auto-generated daily/weekly summaries |
| `reports/` | your call | `/report`, `/standup`, `/meeting-prep` | Generated reports, regenerable from project state |

Project names are unique across workspaces. New data goes to the workspace of the project in hand; data with no clear home goes to the default workspace (on the operator's laptop, the one that never leaves). A never-leaves workspace's content is never copied into a may-sync one, and `boundary-check` is the gate a may-sync workspace passes before it is copied anywhere.

Codebases stay at the repo root in `codebases/`, cloned per machine. A workspace never contains one.

### `assistant/`: where operations live

The activity event log, metrics and agent events, annotations, screenshots, the graph index, the night shift, self-improving telemetry, eval baselines and the dashboard stay under `assistant/`. This is machine data: it belongs to the instance, it is never synced and it is never part of a workspace. The commands that write it cover every mounted workspace. Layout: [`assistant/README.md`](../assistant/README.md).

### Legacy layout

An install with no `instance.yaml` is a legacy install: one implicit workspace `main` whose projects are in `domains/it/projects/` and whose personal files are directly in `assistant/`. It keeps working unchanged until the upgrade migrates it to workspaces.

The split is deliberate: durable knowledge worth carrying across machines sits in a workspace with a boundary you chose; machine data stays where it was produced.

---

## 4. Project structure

Each `workspaces/{ws}/projects/{name}/` is one project's context. Created by `cli init` in the default workspace, or in the workspace its `workspace` input names.

```
workspaces/{ws}/projects/{name}/
├── project.md          # Vision, stack, conventions, links to codebase
├── load-{name}.md      # Tier-1 loader (project.md + state/meta.yaml)
├── decisions/          # What was decided and why, dated; the first place `find` looks for what holds
├── knowledge/          # How it works now: an index and one page per topic, with sources (optional)
├── summary.md          # Narrative milestone-by-milestone history (you maintain)
├── roadmap.md          # What's next (you maintain)
├── todos.md            # Personal scratchpad (gitignored by default)
├── specs/              # FR-style specs (created via `cli create-spec`)
├── plans/              # YAML-task plans referencing specs (created via `cli create-plan`)
└── state/
    ├── meta.yaml       # Active milestones list (canonical)
    └── milestones/     # Per-milestone task status — {milestone}.yaml (gitignored)
```

**Codebase mapping**: by default, the source code for `workspaces/{ws}/projects/{name}/` lives at `codebases/{name}/`. One project can span multiple sub-repos under `codebases/{name}/{repo-1}/`, `codebases/{name}/{repo-2}/`, etc. If a single codebase hosts multiple projects (a shared monorepo), document the path-based attribution in `project.md` so reports route correctly.

---

## 5. Workflow server (CLI + MCP)

The work happens through `mcp-server/`. Two surfaces share the same Zod validators; task state lives in YAML files under `workspaces/{ws}/projects/{name}/state/`.

**CLI** (`node mcp-server/dist/cli.js <cmd> '<json>'`), among them:

| Command | Purpose |
|---|---|
| `init` | Initialize a project (creates directory layout) |
| `create-spec` | Create an FR-XXX spec |
| `create-plan` | Create a YAML-task plan tied to a spec |
| `claim-task` | Claim an unblocked task |
| `update-status` | Update a task's status |
| `complete` | Close a milestone |
| `find` | Answer a question in plain words with the passages of the records that decide it |
| `brief` | Print the text to hand a subagent with its task |
| `knowledge-propose` | Save the knowledge pages a session wrote, for one yes |
| `sync-conv` | CLI mirror of the `sync_conventions` MCP tool |

**MCP** — 2 tools registered:

| Tool | Purpose |
|---|---|
| `get_next_tasks` | Return available tasks + parallelism hints |
| `sync_conventions` | Return codebase fingerprint vs stored conventions |

**Why the split?** MCP tools cost tokens — the schema lives in every session even when unused. CRUD-style operations are cheap as CLI invocations. The two MCP tools are the ones whose response an AI client actually reasons over (parallel-group hints; convention diff). Full reference: [`../mcp-server/TOOLS.md`](../mcp-server/TOOLS.md).

**State** lives in YAML: `meta.yaml` (active milestone list) and `milestones/{m}.yaml` (per-task status). The CLI commands (`update-status`, `claim-task`, `complete`) write these files; agents can also edit them by hand.

**Layers of the source.** The source of the server has three layers of its own, apart from the three of the repository in §1: a core that works alone, a runner that starts agent sessions, and add-ons an engine can lack. Which folder is where and what it may import: [`guides/layers.md`](guides/layers.md).

**Tool-call flow** (deep dive in [`guides/mcp-server-architecture.md`](guides/mcp-server-architecture.md)):

```
AI client                  MCP server (stdio)        YAML state
─────────                  ──────────────────        ──────────
tools/call                  → Zod validate
                            → read project.md / plan
                            → read milestone YAML
                            ← format response
                                                     ← optional writes
```

---

## 6. Skills (`.claude/skills/`)

Slash commands in Claude Code, plain Markdown prompts on disk. Each skill reads context files and YAML state to format output for a specific operator workflow.

| Skill | What it does |
|---|---|
| `/catchup` | Get oriented in a project you haven't touched recently |
| `/standup` | Concise standup update from recent activity |
| `/digest` | Daily digest across all projects |
| `/weekly-review` | End-of-week cross-project summary + priority planning |
| `/inbox` | Process raw meeting notes into actions |
| `/report` | Project report for a specific audience and timeframe |
| `/wrap-up` | Capture session work — update context, decisions, summaries |
| `/meeting-prep` | Prepare talking points for an upcoming meeting |
| `/audit-project` | Scan project for state inconsistencies and drift |
| `/design-spec` | Create a design spec — the conceptual "why and how" |
| `/growth` | Review and update personal growth goals |

The skill prompts are plain `.md` — readable from any client. If you don't use Claude Code, read `.claude/skills/{name}/SKILL.md` and adapt.

---

## 7. Personas

Reusable system prompts for specialized AI work. Loaded on demand; never auto-loaded. `brief` puts the one that fits a task into the text for a subagent.

| Domain | Personas |
|---|---|
| `domains/it/personas/` | architect, code-reviewer, qa-tester, security-auditor, master-dev-mentor, implementer, doc-assistant |
| `domains/finance/personas/` | analyst, auditor |

Authoring guide: [`guides/creating-personas.md`](guides/creating-personas.md).

---

## 8. Three-tier loading

The repo is organized so AI clients only load what they need:

| Tier | Lives in | Loaded | Typical cost |
|---|---|---|---|
| Tier 0 | `.ai/README.md`, `CLAUDE.md` | Always | ~300–600 tokens |
| Tier 1 | Personas, project loaders, skills | On demand | ~150–500 tokens each |
| Tier 2 | `docs/`, `mcp-server/TOOLS.md` | Never auto, only when explicitly asked | 1k+ tokens each |

The Tier 0 files are deliberately terse. Tier 1 files reference rather than duplicate. Tier 2 is the deep reference humans (or agents on request) consult — never the default.

---

## 9. Parallel work

Three execution models:

| Model | How | When |
|---|---|---|
| Single session | One Claude Code session walking the plan | Solo work |
| Multiple sessions | Separate sessions per milestone, DB coordinates | Manual parallelism |
| Agent teams | Sub-agents in worktrees with permission modes | Full automation |

**Worktrees** for parallel work: `codebases/{name}/.worktrees/teammate-N`. **Port convention**: `base + (worktree_index * 10)`.

**Permission modes**:

| Mode | Edits | Creates | Git setup (branches, worktrees, staging) | Commit / push | DB ops |
|---|---|---|---|---|---|
| Default | Yes | Yes | Yes | Never | Ask lead |
| Supervised | Ask | Ask | Ask | Never | Ask lead |
| Research | No | No | No | Never | No |

**Hard rules** (every agent, every context):

- Never push to `origin`.
- Never commit to `main`/`master`.
- Never create / drop / migrate databases without the operator's explicit approval. Production is changed only by a script that runs first as a dry run, showing what it would change and where; the real run waits for the operator's yes.
- The leading agent decides which mode the team operates in.

---

## 10. Token-efficiency principles

The repo is shaped by a few hard-won principles:

- **Lists over prose** — bullets compress better than paragraphs.
- **Reference, don't repeat** — `@domains/it/personas/architect.md` instead of inlining its content into every agent.
- **Conditional loading** — "If the user mentions X, load Y" lets the same file scale across many tasks.
- **Schema cost matters** — every MCP tool exports its Zod schema into the session, used or not. The CLI side-steps that for everything an agent can script.
- **Structure over explanation** — a table of facts is cheaper and clearer than an explanatory paragraph.

Deeper: [`guides/token-optimization-techniques.md`](guides/token-optimization-techniques.md).

---

## 11. Multi-client integration

| Client | Auto-loads | Notes |
|---|---|---|
| Claude Code | `CLAUDE.md` + `.claude/skills/` + `.claude/agents/` | Best supported. Slash commands work out of the box. |
| Cursor | `.cursorrules` | MCP via `.cursor/mcp.json` (template in `mcp-server/configs/cursor.md`) |
| Gemini | `GEMINI.md` + `.gemini/agents/` | stdio MCP per `mcp-server/configs/generic-stdio.md` |
| GitHub Copilot | `.github/copilot-instructions.md` | No MCP; CLI works directly |

---

## 12. Git policy

Two kinds of repository meet here: the **instance** repository (this one) and one repository **per workspace**.

**Instance repository, tracked**: every Tier 0 / Tier 1 file, all `domains/`, `mcp-server/` source, `docs/`, `shared/`, and the shipped scaffolds in `assistant/`.

**Instance repository, gitignored**:

- `codebases/*` (cloned project repos) — except `codebases/README.md`
- `instance.yaml` is instance data and is never shipped; the contents of `workspaces/` belong to the workspaces' own repositories, not to this one
- Operational data in `assistant/` (activity log, graph index, annotations, dashboard, telemetry database, agent events)
- `.claude/agents/*` except `README.md` and `*.example.md` (custom agents are personal)
- `.claude/settings.local.json` (machine-specific permissions)
- `*.personal.md` anywhere; `**/.personal/` folders inside projects

**Each workspace repository** (created by the operator with the `git init` line `workspace-init` prints) tracks its projects, memory, profile, decisions, growth and tasks. `workspace-init` writes no `.gitignore`: whether `inbox/`, `journal/`, `reports/`, a project's `todos.md` and `state/milestones/*.yaml` are tracked is the operator's call per workspace. A workspace's repository never holds `codebases/`.

**Why this shape?** Each workspace's repository carries that sphere's durable knowledge, and its boundary decides which machines may hold a copy. Ephemeral, machine-specific, or sensitive-by-default content stays out of both.

---

## 13. Where to go next

| You want to... | Read |
|---|---|
| Set up a fresh clone | [`getting-started.md`](getting-started.md) |
| Understand the MCP layer end to end | [`guides/mcp-server-architecture.md`](guides/mcp-server-architecture.md) |
| Find the place of a change in the source | [`guides/layers.md`](guides/layers.md) |
| Author a persona | [`guides/creating-personas.md`](guides/creating-personas.md) |
| Author a Claude Code agent | [`guides/creating-claude-agents.md`](guides/creating-claude-agents.md) |
| Author a Gemini agent | [`guides/creating-gemini-agents.md`](guides/creating-gemini-agents.md) |
| Write a project context | [`guides/writing-project-contexts.md`](guides/writing-project-contexts.md) |
| Use the CLI / MCP commands | [`../mcp-server/TOOLS.md`](../mcp-server/TOOLS.md) |
| Optimize tokens | [`guides/token-optimization-techniques.md`](guides/token-optimization-techniques.md) |
| See visual guides / decks | [`presentations/`](presentations/) |
