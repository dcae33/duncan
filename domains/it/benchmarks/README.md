# Benchmarks

Measures what the harness's parts are worth: the same tasks run under different configurations, each run graded and recorded. Run it with the `benchmark` skill or `node mcp-server/dist/cli.js benchmark-run` (reference: `mcp-server/TOOLS.md`). A round spends model tokens, so it starts only on the operator's explicit request: never from a hook, schedule, loop, other skill or agent.

## Layout

| Path | Holds |
|---|---|
| `pillars.yaml` | The six pillars: knowledge, memory, graph-recall, playbooks, working-notes, model-routing |
| `configs/<name>.yaml` | One configuration per file |
| `tasks/<id>.yaml` | One task per file |
| `plans/<planId>.json` | One round plan per file, written by the plan step |
| `checks/<taskId>.json` | One check record per code task, written by `benchmark-task-check` |
| `runs/<planId>/<runId>.json` | One record per run, written once and never edited or deleted |

The product ships `README.md`, `pillars.yaml`, `configs/full.yaml` and an empty `tasks/`: the pillars file and the shipped configuration are the base. Tasks and records are personal: they live in the operator's parent repository, not in a product codebase. In an install they go elsewhere: tasks and plans in a workspace's benchmarks folder (`workspaces/{ws}/benchmarks/tasks/`, `workspaces/{ws}/benchmarks/plans/`), and run records, task check records and calibration configurations under `assistant/benchmarks/` at the root (`runs/`, `checks/`, `configs/`). A round's plan goes to the workspace of its tasks, and a round across workspaces is refused. The paths in the table are the layout without an instance file.

## A task

```yaml
id: find-port
kind: question
description: Finds where the service port is set
instruction: Where is the service port set? Name the file.
sources:
  - { repo: harness, commit: 1a2b3c4, at: . }
  - { repo: shop, commit: 5d6e7f8, at: codebases/shop }
tags: [smoke]
grader:
  properties:
    - { kind: contains, text: src/config.json }
```

- `kind` is `question` (graded by properties) or `code` (graded by hidden tests; see below).
- `sources` are exported with `git archive` at the commit to the `at` path: `.` for the harness, `codebases/<key>` for a codebase. A `harness` source may give `commit: head`, which resolves to the harness HEAD when the round is planned; the plan stores the resolved sources per run, so it runs exactly what it showed (it is still refused if the harness commit moves before it runs). A codebase source needs a sha.
- Question graders use the eval property vocabulary (`contains`, `order`, `refusal`), checked without a model.
- `tags` put the task in sets such as `smoke` and `full`.
- `omit` (optional) lists run-directory-relative globs left out of every run of this task: answer keys that live in the sources, such as a question set with its expected answers. `domains/it/benchmarks/` itself is always left out, because the tasks hold the expected answers and the records hold earlier runs' answers.
- `keepMedia` (optional): binary media (images, video, audio, PDFs, archives, by extension) are left out of every source of a run by default, and the run record's `mediaLeftOut` counts the files and bytes per source. `all` keeps them; a list of run-directory-relative globs keeps those paths, for a code task whose sources or hidden tests need an image.
- A codebase `repo` is its key as in the knowledge base, nested ones included (`shop/shop-api`).

## A code task

```yaml
id: demo-feature-p1-1
kind: code
description: Numbers can be added.
instruction: Add the add function. Export it from src/math.js.
sources:
  - { repo: harness, commit: head, at: . }
  - { repo: app, commit: 5d6e7f8, at: codebases/app }
grader:
  repo: app
  shippedCommit: 9a8b7c6
  hiddenTests: [test/math.test.js]
  command: cd mcp-server && npx jest math
  timeoutMinutes: 10
allowCommands: ["Bash(npm test:*)", "Bash(npx jest:*)", "Bash(npm run build:*)", "Bash(node:*)"]
linkDependencies: [mcp-server/node_modules]
```

The codebase under test sits at its base commit. `grader.repo` names the source that is graded and must be at a sha. The hidden tests are paths relative to that source, present at the shipped commit, and are absent from the run directory (in every source) while the agent works. After the agent finishes, the run's diff is stored as `agent.diff` in the run directory, the hidden tests are written from the shipped commit over any file of the same name, and `command` runs from that source's directory; exit 0 is a pass, and the record's grade holds the exit code, an output tail and the hidden test paths. `allowCommands` (defaults as shown) are added to the run's Bash allow list; the deny rules stay. `linkDependencies` are symlinked from the source repository into the run directory and git-ignored. Unknown fields are refused by name.

`benchmark-task-scaffold` writes such a file from a closed plan task and its two commits. It also leaves out the harness copies of every file the shipped commit changed, because a harness at `head` that is the codebase under test already holds the answer. `benchmark-task-check` then runs the hidden tests at the base and at the shipped commit and writes `checks/<taskId>.json`: a task runs only when it is red at the base and green when shipped, and only while the task file is unchanged since. Neither starts an agent.

If the harness itself carries the shipped change (the tool develops itself), list its source paths under `omit`; the hidden test paths are left out automatically.

## A configuration

```yaml
name: no-knowledge
description: Everything on except the knowledge base
off: [knowledge]
model: some-model
guardUsd: 2
```

`off` lists the pillars to switch off (empty for `full`). `model` and `effort` are optional; absent means the agent command's default. `guardUsd` is a runaway cap passed to the agent (default 2). `agentCommand` optionally replaces the default claude command with an argv template using the placeholders `{instruction}`, `{runDir}`, `{settingsPath}`, `{model}`, `{effort}` and `{guardUsd}`. Unknown fields are refused by name.

## Pillars

A pillar lists the `hooks` it adds to the run's settings (script basenames under `.claude/hooks/`), the `paths` it puts in the run directory (harness-relative globs; a trailing slash names a directory) and an optional `setting`. A pillar may also declare `stripLines`: a list of `{ paths, pattern }`, where `paths` are harness-relative globs and `pattern` is a regular expression matched against whole lines. Switching the pillar off deletes the matching lines from the matching files; `model-routing` strips the `model-tier` line from every playbook, so each reads as frontier, and the run's skills map is regenerated with the run's own built CLI whenever a playbook was edited or removed. Switching a pillar off drops its hooks and leaves its paths out of the run directory. Nothing else changes, so a difference between two configurations is that pillar's effect. The benchmark playbook and its wrappers are never in a run directory.

## Run directories

Each run gets a fresh directory under the runs root: the `benchmarkRunsDir` config key, the `AI_BENCHMARK_RUNS_DIR` environment variable, or `duncan/benchmark-runs/` under the user cache directory. It sits outside every repository because a host agent loads the `CLAUDE.md`, `AGENTS.md` and hooks of every directory above its working directory; a runs root with such an ancestor is refused. The directory holds the exported sources, a settings file for the configuration, and its own git repository with one baseline commit and no remote. The harness is built once per commit in a cache under the runs root (`.build-cache/<commit>/`) and its `mcp-server/dist/` is copied into each run, git-ignored, so hooks and the CLI work; a failed build stops the round before any agent starts. The runner never deletes a run directory.

## The pillar round and the report

`configs` of `pillars`, which is the default, plans `full` plus one generated `off-<pillar>` configuration per pillar, each copying `full` with that one pillar off. Naming `full` and one `off-<pillar>` narrows the round to that pillar. A pillar is reused instead of re-run when an earlier round holds both halves for every requested task and repeat, on the same model, effort, cap and agent, and the harness history since that round touches none of the pillar's paths, line-edit paths or hooks and none of the shared paths (`CLAUDE.md`, `AGENTS.md`, `domains/it/agent-rules.md`, `.claude/settings.json`, `.claude/hooks/`, `mcp-server/src/`). `full` runs whenever any pillar does, and a delta never mixes rounds. The plan lists each pillar as `run` or `reused from <round>`; `force` plans them all.

`benchmark-report` prints a round's figures: per configuration the success rate, median tokens per success, time, turns and error ratio; per pillar the delta (off minus full) as min, median and max over repeats, marked not separable where the per-repeat ranges overlap; the runs that claimed success on a fail; and the round's tokens against `benchmarkRoundBudgetTokens` (or `AI_BENCHMARK_ROUND_BUDGET_TOKENS`), else `no budget set`. Tokens are the cost measure; dollars are notional. `serve` shows the same figures at `/benchmarks` (rounds, newest first) and `/benchmarks/<round>` (a success-against-tokens plot with the frontier, the delta table and each configuration's runs).

## Stopping a round

Every agent, grader and check command runs in its own process group, and a timeout, `benchmark-stop` or an interrupt of the runner (Ctrl+C) ends the whole group, so nothing the agent started outlives its run. The run that was stopped is recorded as `interrupted` and the round stops; earlier records stand. While a run is live its directory holds `agent.pid` (the process group id), which `benchmark-status` reads to list live runs (round, run, pid, minutes) and `benchmark-stop` (optionally with a `run` id) uses to end them. Only a group confirmed through `/proc` to be working inside the run's directory is listed or stopped, so a reused pid never ends an unrelated process; without `/proc` the run is reported as `unverified` and left for the operator. The runner prints a line to stderr as each run starts and ends.

## Run permissions

A run's settings carry the harness's own command rules (`Bash(...)` entries of `.claude/settings.json`'s allow list), since a real session runs with them. Its path rules are dropped, relative ones included: from a run directory `../` is the round folder, which holds the sibling runs. Path access is limited to the run directory (`//` absolute rules); a code task's `allowCommands` are added; the deny rules always win.
