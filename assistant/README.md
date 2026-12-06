# Assistant: this instance's operational data

This directory holds the **operational data of one instance**: what the engine records and derives while it runs on this machine. It is machine data. It is never synced to another machine and never part of a workspace.

Knowledge lives in workspaces, not here. Your profile, memory, decisions, growth goals, tasks, inbox, journal and reports are in `workspaces/{ws}/`, one set per workspace (see `docs/repo-mental-map.md`). The split is deliberate: a workspace can be copied to another machine only after `boundary-check` clears it, and nothing in this directory ever travels with it.

In a fresh clone this directory holds only this README and the shipped scaffolds listed at the end. The engine creates the rest as you use the system.

## What lives here

| Path | Tracked? | Written by | Purpose |
|---|---|---|---|
| `activity/` | **gitignored** | `log-activity` and every workflow command | The activity event log (`events.jsonl`) and the questions log. Effort, timelines and routing figures are derived from it at read time. |
| `metrics/` | snapshots tracked, `agent-events/` **gitignored** | `snapshot-metrics`, `import-transcripts` | The dated snapshot series and the agent-event store behind `usage-report`. |
| `annotations/` | **gitignored** | `annotate-proxy` | Marks taken in the browser. |
| `screenshots/` | **gitignored** | the annotate proxy and the UI checks | Captured screens. |
| `graph/` | **gitignored** | `refresh-graph` | The knowledge-graph index. Regenerable. |
| `night-shift/` | personal, not shipped (except the README and the example config) | `night-queue`, `night-shift-run` | The night shift queue, standing config and nightly records. |
| `self-improving/` | the database is **gitignored** | the self-improving loop | Telemetry for the proposal funnel and usage. |
| `evals/` | personal, not shipped | `eval-baseline` | Recorded eval baselines. |
| `dashboard/` | **gitignored** | `gen-dashboard`, `serve` | The rendered project dashboard. Regenerable. |

All of it covers every mounted workspace but belongs to the instance. A command that needs a project finds it in whichever workspace holds it; what it records here names the project, not a path inside a workspace.

## Where the personal files are

| You want | Look in |
|---|---|
| Your profile | `workspaces/{ws}/profile.md` |
| Memory (an index plus one file per fact) | `workspaces/{ws}/memory/` |
| Decisions | `workspaces/{ws}/decisions/` |
| Growth goals | `workspaces/{ws}/growth/goals.md` |
| Open follow-ups | `workspaces/{ws}/tasks.md` |
| Raw notes to triage | `workspaces/{ws}/inbox/` |
| Daily and weekly summaries | `workspaces/{ws}/journal/` |
| Generated reports | `workspaces/{ws}/reports/` |

List the mounted workspaces with `node mcp-server/dist/cli.js workspaces '{}'`. Create one with `workspace-init`; the `/start-here` journey does it on first run. Data with no clear home goes to the default workspace.

## Scaffolds of the legacy layout

`inbox/` (with its README) and `memory/` are the shipped scaffolds of the legacy layout, which an install with no `instance.yaml` still uses. Once workspaces are mounted they are not read. The upgrade to workspaces migrates their content.

See `domains/it/prompts/archive/` for the underlying prompt patterns the skills are built from, and `.claude/skills/*/SKILL.md` for what each skill does.
