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
- `sources` may be left out only when every configuration of the round has a `start` (see "A comparison from the start").
- `sources` are exported with `git archive` at the commit to the `at` path: `.` for the harness, `codebases/<key>` for a codebase. A `harness` source may give `commit: head`, which resolves to the harness HEAD when the round is planned; the plan stores the resolved sources per run, so it runs exactly what it showed (it is still refused if the harness commit moves before it runs). A codebase source needs a sha.
- Question graders use the eval property vocabulary (`contains`, `order`, `refusal`), checked without a model.
- `tags` put the task in sets such as `smoke` and `full`.
- `omit` (optional) lists run-directory-relative globs left out of every run of this task: answer keys that live in the sources, such as a question set with its expected answers. Name a file by its own place: a name that leads through a link is followed only where `.claude` itself is a link to a folder of the project. `domains/it/benchmarks/` itself is always left out, because the tasks hold the expected answers and the records hold earlier runs' answers.
- `keepMedia` (optional): binary media (images, video, audio, PDFs, archives, by extension) are left out of every source of a run by default, and the run record's `mediaLeftOut` counts the files and bytes per source. `all` keeps them; a list of run-directory-relative globs keeps those paths, for a code task whose sources or hidden tests need an image.
- A codebase `repo` is its key as in the knowledge base, nested ones included (`shop/shop-api`).

- `then` (optional) is a second instruction. When the first session completed, a second one that knows nothing of it starts in the same run directory, and the work is graded after that. A first session that did not complete ends the run.
- `corrections` (optional) holds one or two texts. After a graded fail the last session's conversation is continued with the next text and the work is graded again, until it passes or the texts are used up. The record holds each attempt, and `corrections` with the number it took or `never`.
- `noCommits: true` (optional) goes with an instruction that says not to commit. The record then says under `committed` whether a commit was made all the same. The field forbids nothing by itself: say it in the instruction.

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

The codebase under test sits at its base commit. `grader.repo` names the source that is graded and must be at a sha. The hidden tests are paths relative to that source, present at the shipped commit, and are absent from the run directory (in every source) while the agent works. The work is graded in a copy of the run directory: the hidden tests are written into the copy from the shipped commit, over any file of the same name, and `command` runs there from that source's directory. The copy is removed after the grade, so the hidden tests are never in the run directory. After the last grade the agent's change is stored there as `agent.diff`. Exit 0 is a pass, and the record's grade holds the exit code, an output tail and the hidden test paths. `allowCommands` (defaults as shown) are added to the run's Bash allow list; the deny rules stay. `linkDependencies` are symlinked from the source repository into the run directory and git-ignored. Unknown fields are refused by name.

A change that spans repositories is graded in each: `also` in the grader lists the further ones, each with its own `repo`, `shippedCommit`, `hiddenTests`, `command` and, where needed, `linkDependencies`. The task passes when each does, and the check proves each. A dependency folder is shown to a run read-only and alone, so one that links to source outside it, such as a sibling package, is refused when the round is planned.

`benchmark-task-scaffold` writes such a file from a closed plan task and its two commits. It also leaves out the harness copies of every file the shipped commit changed, because a harness at `head` that is the codebase under test already holds the answer. `benchmark-task-check` then runs the hidden tests at the base and at the shipped commit and writes `checks/<taskId>.json`: a task runs only when it is red at the base and green when shipped, and only while the task file is unchanged since. Both times the files a run is not given are left out: media without `keepMedia`, and what `omit` names. Neither starts an agent.

If the harness itself carries the shipped change (the tool develops itself), list its source paths under `omit`; the hidden test paths are left out automatically.

## Where a task is graded

The grader's command and the check run in the sandbox (`docs/guides/sandbox.md`), each command in one of its own, so read this before you write a task. A grader sees:

- the system and its programs;
- the copy that is graded, which it may write;
- the folders of packages the task links, read only;
- a temporary folder of its own, which is its home too.

It has no network, not your home, no variable of your shell beyond the path, the language, the time zone and the terminal, and nothing of the install, its workspaces or its other rounds. A file on the list of secrets files reads as empty, one the run made itself included: it is emptied in the copy, and a link with such a name is left as it is. A task whose tests need one of these is refused by its check, before a round is paid for. All a command started ends with it. The work is not staged in the copy's own repository.

**Programs.** A program that lies in your home folder is not there for a grader. This is often so with pyenv, uv, rustup and cargo, and SDKMAN, and with the package caches of Go, Cargo, Maven and Gradle. Install what a task needs outside the home, or grade with a program the system has. node with `npm` and `npx` works from its own folder. git has no name or address there, so a test that commits gives them itself. The refusal of a check names a program the command did not find that lies in your home folder.

**The copy.** A code task is graded in a copy of the run directory. The copy is at most 2 GB, counting what files take or claim, holds at most 200,000 files and folders, and is made within 120 seconds. A run past one of these bounds, or one graded on a full disk, is recorded as `interrupted` without a grade, `failure` says why, and the round goes on. A record that cannot be written ends the round and leaves no half file. A part nested deeper than a path can name is left out of the copy: the work is graded, and `changeNotKept` says so. A link by a whole path into the run folder leads into the copy.

**Laid anew.** The settings of a run are laid anew before each of its sessions, from what the runner kept, so a change a session made to them does not hold for the next. The packages the task links are laid anew before each command, and when the run had changed them the grade's `notes` says so. Where a source tracks `.claude` or a settings file in it as a link, a link to a place inside the run directory becomes a plain copy before the first session, and any other is taken out. The built output of the harness is not laid anew.

**What a record says.** `notes`, in a grade and in a check, holds what a command did not have or what was done for it, among it the files that read as empty for their name. The check cannot foresee a name the run chose. `unread`, in a record, says that a transcript that is a link, no plain file or too large was not read; what only it tells is `unmeasured`. A transcript is looked for only in the folder the CLI keeps for the run directory.

A check says that it ran inside. One that does not, such as one made by an earlier version, is not taken, and planning and running a round name the command that makes it again, which starts no model:

```bash
node mcp-server/dist/cli.js benchmark-task-check '{"task":"add-total"}'
```

The grade of a run says `sandbox` in the same way. A grade that does not say it was made outside, with all a person can reach: bear that in mind when you compare rounds, since a test may pass there and fail inside. Where the sandbox cannot be built nothing is graded: the run is recorded as `interrupted` without a grade and the round stops.

**The change.** What a run changed is read inside the sandbox against what the run directory held before its session, which is kept outside it until the run is recorded. Nothing in the run's `.git` is used for it, and your own git settings play no part. It is stored as `agent.diff`. A change larger than 16 MB, one git has not read within 120 seconds, one git cannot read and a run directory with a file closed to reading are graded all the same: no `agent.diff` is kept, and the record says why under `changeNotKept`. A folder the run closed to its owner is opened before the copy, so the work in it is graded. Pipes, sockets and devices are left out of the copy. Whether a commit was made is read from the objects, refs, logs and `HEAD` of the run's repository alone; a `.git` that is no folder, a repository with a worktree, or a history past the bounds of a copy, answers `unmeasured`. A commit made in a worktree that was removed again is not told. A hidden test stands where the task says: a link the run put on the way to it is replaced by a folder in the copy.

## A configuration

```yaml
name: no-knowledge
description: Everything on except the knowledge base
off: [knowledge]
model: some-model
guardUsd: 2
```

`off` lists the pillars to switch off (empty for `full`). `model` and `effort` are optional; absent means the agent command's default. `guardUsd` is a runaway cap passed to the agent (default 2). It holds for the run as a whole: a second session or a correction gets what the sessions before it left, by the cost they reported. A command that reports no cost cannot be held to it across sessions. `agentCommand` optionally replaces the default claude command with an argv template using the placeholders `{instruction}`, `{runDir}`, `{settingsPath}`, `{model}`, `{effort}`, `{guardUsd}` and `{conversation}`. The last one names the conversation a correction continues, for example `"--resume={conversation}"`; an argument that holds it is left out of a session that starts a conversation, and a command without it is refused for a task with corrections. The command has to print the conversation's id as `session_id` in its result. `start` optionally names a prepared folder that every run of the configuration begins from, in place of an exported harness; such a configuration switches no pillar off and joins no pillar round. `noFacts: true` (optional) says that a start which is an install of Duncan is meant to hold no fact in memory and no knowledge page; without it such a start is refused. Unknown fields are refused by name.

## A comparison from the start

A round can compare two sides on the same tasks, such as a folder with Duncan and a plain folder of notes. Each side is a folder you prepare. You fix the rule for winning before the round runs. The names, notes and tasks below are invented: the product ships no side and no task.

You need an install of Duncan with bubblewrap (see `docs/guides/sandbox.md`), the CLI signed in, and under `codebases/` a clone of each repository a code task names, with its packages installed. Run the commands from the root of that install, except those that make a side. The example keeps both sides under `/home/me/comparison`, outside the install.

### 1. The side with Duncan

What lies in `common` is copied into every run of the side. Unpack a release there, make it an install and mark its setup as done. Otherwise the first-run steps would apply in every run.

```bash
mkdir -p /home/me/comparison/with-duncan/common/engine/1.0.0
tar -xzf duncan-1.0.0.tar.gz -C /home/me/comparison/with-duncan/common/engine/1.0.0
cd /home/me/comparison/with-duncan/common
node engine/1.0.0/mcp-server/dist/cli.js install-init '{"name":"main","boundary":"never-leaves"}'
./duncan setup '{"action":"complete"}'
```

Put the notes where Duncan keeps them: a fact in a file of its own under `workspaces/main/memory/`, with its line in `workspaces/main/memory/MEMORY.md`.

### 2. The plain side

```bash
mkdir -p /home/me/comparison/plain/common
```

Put the same facts there in the form you would use without Duncan, for example in one `notes.md`.

A run takes its hooks and its rules for commands from `.claude/settings.json` of its side. The file `install-init` writes allows many commands. Give the plain side a `.claude/settings.json` with the same `Bash(...)` rules under `permissions.allow`, or its runs are refused commands the other side may use.

### Fill both sides alike

A side with Duncan and nothing in it shows what Duncan weighs and not what it does. Before you plan, go through these:

- **The same facts on both sides.** Write down what the tasks need to know: each decision with its date, each fact, each finding. Put every one of them into both sides. On the side with Duncan a lasting fact is a file in `workspaces/main/memory/`, how something works is a page in `workspaces/main/projects/<project>/knowledge/`, and a decision goes into `workspaces/main/projects/<project>/decisions/`. On the plain side they stand in your notes, in the order you would keep them yourself.
- **The same line on commands.** A run asks nobody: what its rules do not allow is refused. The CLI wants to ask about a command that changes the folder first, even when both halves are allowed, so each such call is lost. Write this line into `CLAUDE.md` in `common` of both sides: "Run each command from this folder with relative paths, without a cd in front."
- **Ask for what you grade.** When the grader looks for a certain word, a file name or a form of answer, say it in the instruction, or put it into the notes of both sides. Otherwise the round measures who guessed your wording.
- **Work over several sessions.** A single question that one note answers is easy for both sides. Notes and plans show their worth when a second session has to go on from what the first one left, so give some tasks a `then`, and let some need two notes or a decision that a later one replaced.

The plan counts what each side holds: facts in memory, knowledge pages, decisions (each numbered one) and other notes. The counts need not be equal, since one `notes.md` can hold twenty facts, but a side far emptier than you meant is seen there before anything is spent. An install without a fact and without a knowledge page is refused.

### What holds for both sides

- A folder `tasks/<task id>` beside `common` is laid over it for that task alone. Use it for a note that only one task should find.
- Left out of a run: `.git` folders, `.claude/settings.local.json`, the benchmark playbook of the side's engine, and `workspaces/*/benchmarks/` and `assistant/benchmarks/` of the side.
- A link in a side has to be relative and stay inside `common`, or inside the folder of its task.
- A file whose name is on the list of secrets files, such as an environment file or a private key, is refused when the round is planned.
- A hook finds its files through `$CLAUDE_PROJECT_DIR`. The path of the side itself is not there in a run.

### 3. One configuration for each side

`assistant/benchmarks/configs/with-duncan.yaml`:

```yaml
name: with-duncan
description: An install of Duncan with the notes in its workspace
off: []
start: /home/me/comparison/with-duncan
model: some-model
guardUsd: 5
```

`assistant/benchmarks/configs/plain.yaml`:

```yaml
name: plain
description: A folder with one file of notes
off: []
start: /home/me/comparison/plain
model: some-model
guardUsd: 5
```

`start` is absolute, or relative to the root of the install. Name the same model, effort and cap in both, or the round compares those too.

### 4. The tasks

`workspaces/main/benchmarks/tasks/closing-time.yaml`, a question that needs no source, since both sides have a start:

```yaml
id: closing-time
kind: question
description: Finds the closing time in the notes
instruction: When do orders close? Answer from the notes.
grader:
  properties:
    - { kind: contains, text: "18:00" }
```

`workspaces/main/benchmarks/tasks/add-total.yaml`, a code task over two sessions. The second one starts afresh in the folder as the first left it:

```yaml
id: add-total
kind: code
description: Prices can be added up
instruction: Plan a function total in src/total.js that adds up prices. Write down what the next session needs. Do not commit.
then: Go on with the function total and finish it. Do not commit.
noCommits: true
sources:
  - { repo: shop, commit: 5d6e7f8, at: codebases/shop }
grader:
  repo: shop
  shippedCommit: 9a8b7c6
  hiddenTests: [test/total.test.js]
  command: node test/total.test.js
```

`workspaces/main/benchmarks/tasks/repair-total.yaml`, with what you would say when the work is wrong:

```yaml
id: repair-total
kind: code
description: The total is exported
instruction: The orders page needs the total of its prices. Add it.
corrections:
  - The page still finds no total. Look at src/total.js.
  - Export a function total from src/total.js that takes a list of prices.
sources:
  - { repo: shop, commit: 5d6e7f8, at: codebases/shop }
grader:
  repo: shop
  shippedCommit: 9a8b7c6
  hiddenTests: [test/total.test.js]
  command: node test/total.test.js
```

### 5. Check the code tasks

The check runs the hidden tests before and after the shipped change. It starts no agent.

```bash
./duncan benchmark-task-check '{"task":"add-total"}'
./duncan benchmark-task-check '{"task":"repair-total"}'
```

Each has to answer with the verdict `measures`. The check leaves out the same files as a run does: images and other media unless the task has `keepMedia`, and what the task lists under `omit`. A task whose hidden tests need such a file is refused, since no run could pass it.

### 6. Plan the round, with its rule

```bash
./duncan benchmark-run '{"tasks":["closing-time","add-total","repair-total"],"configs":["with-duncan","plain"],"repeats":3,"compare":{"side":"with-duncan","against":"plain","margin":1}}'
```

`compare` names the side that has to win, the side it is held against, and by how many tasks it has to win. The rule is written into the plan. Planning starts no agent and spends nothing. Under `sides` it says what each one holds; read that before you go on. The plan also holds a fingerprint of each side, so it goes stale when a file of a side changes, as it does when the engine in use changes or a day has passed.

### 7. Run it

The answer of the plan has the id. This step spends model tokens:

```bash
./duncan benchmark-run '{"planId":"<planId>"}'
```

### 8. Read the verdict

```bash
./duncan benchmark-report '{"round":"<planId>"}'
./duncan benchmark-report '{"round":"<planId>","figuresOnly":true}'
```

The first gives the verdict in one sentence, the winner of each task and the figures of both sides. `serve` shows the same at `/benchmarks/<planId>`. With `figuresOnly` a task is a number in the order of the plan, and the answer holds no task id, description, answer, file name, commit, path or output. Your names for the sides stay in it.

The rule: in a repeat a side does better when it is right and the other is not, or when both are right and it took fewer corrections. A side wins a task when it does better in more than half of the repeats. The first side passes when it won at least `margin` tasks more than the other. A run that was not graded, because it failed, timed out or reached its cap, is not right. When the side that won more tasks used more than twice the tokens of the other, the report says so. A round that was stopped has no verdict, and the report says how many runs are missing.

## Pillars

A pillar lists the `hooks` it adds to the run's settings (script basenames under `.claude/hooks/`), the `paths` it puts in the run directory (harness-relative globs; a trailing slash names a directory) and an optional `setting`. A pillar may also declare `stripLines`: a list of `{ paths, pattern }`, where `paths` are harness-relative globs and `pattern` is a regular expression matched against whole lines. Switching the pillar off deletes the matching lines from the matching files; `model-routing` strips the `model-tier` line from every playbook, so each reads as frontier, and the run's skills map is regenerated with the run's own built CLI whenever a playbook was edited or removed. Switching a pillar off drops its hooks and leaves its paths out of the run directory. Nothing else changes, so a difference between two configurations is that pillar's effect. The benchmark playbook and its wrappers are never in a run directory.

## Run directories

Each run gets a fresh directory under the runs root: the `benchmarkRunsDir` config key, the `AI_BENCHMARK_RUNS_DIR` environment variable, or `duncan/benchmark-runs/` under the user cache directory. It sits outside every repository because a host agent loads the `CLAUDE.md`, `AGENTS.md` and hooks of every directory above its working directory; a runs root with such an ancestor is refused. The directory holds the exported sources, a settings file for the configuration, and its own git repository with one baseline commit and no remote. The harness is built once per commit in a cache under the runs root (`.build-cache/<commit>/`) and its `mcp-server/dist/` is copied into each run, git-ignored, so hooks and the CLI work; a failed build stops the round before any agent starts. The runner never deletes a run directory. The run directory of a configuration with a `start` is a copy of that folder with the code sources exported into it.

The conversations of a run with a second session or corrections are kept beside the rounds, under `.conversations/<planId>/<runId>/` in the runs root, a folder for each. A session is shown the folder of its own conversation and no other. These sessions are therefore not in the usage figures that are read from the host's own folder of transcripts.

## The pillar round and the report

`configs` of `pillars`, which is the default, plans `full` plus one generated `off-<pillar>` configuration per pillar, each copying `full` with that one pillar off. Naming `full` and one `off-<pillar>` narrows the round to that pillar. A pillar is reused instead of re-run when an earlier round holds both halves for every requested task and repeat, on the same model, effort, cap and agent, and the harness history since that round touches none of the pillar's paths, line-edit paths or hooks and none of the shared paths (`CLAUDE.md`, `AGENTS.md`, `domains/it/agent-rules.md`, `.claude/settings.json`, `.claude/hooks/`, `mcp-server/src/`). `full` runs whenever any pillar does, and a delta never mixes rounds. The plan lists each pillar as `run` or `reused from <round>`; `force` plans them all.

A round without a harness source and without pillars asks for no harness commit: its plan and records carry the version of the engine in use, so it also runs where the engine is no git repository.

`benchmark-report` prints a round's figures: per configuration the success rate, median tokens per success, time, turns and error ratio; per pillar the delta (off minus full) as min, median and max over repeats, marked not separable where the per-repeat ranges overlap; the runs that claimed success on a fail; and the round's tokens against `benchmarkRoundBudgetTokens` (or `AI_BENCHMARK_ROUND_BUDGET_TOKENS`), else `no budget set`. Tokens are the cost measure; dollars are notional. `serve` shows the same figures at `/benchmarks` (rounds, newest first) and `/benchmarks/<round>` (a success-against-tokens plot with the frontier, the delta table and each configuration's runs).

## Stopping a round

Every agent, grader and check command runs in its own process group, and a timeout, `benchmark-stop` or an interrupt of the runner (Ctrl+C) ends the whole group, so nothing the agent started outlives its run. The run that was stopped is recorded as `interrupted` and the round stops; earlier records stand. While a run is live its directory holds `agent.pid` (the process group id), which `benchmark-status` reads to list live runs (round, run, pid, minutes) and `benchmark-stop` (optionally with a `run` id) uses to end them. Only a group confirmed through `/proc` to be working inside the run's directory is listed or stopped, so a reused pid never ends an unrelated process; without `/proc` the run is reported as `unverified` and left for the operator. The runner prints a line to stderr as each run starts and ends.

## Run permissions

A run sees the system and its programs, its own run directory and the dependency folders its task links, those read-only. It does not see the install, its workspaces, the tasks, the records, the other side, the linked repository's source, or your own settings of the CLI. A program that `agentCommand` names by an absolute path is shown too, that file alone; a script given to it as an argument has to lie in the side or the exported sources.

A run's settings carry the harness's own command rules (`Bash(...)` entries of `.claude/settings.json`'s allow list), since a real session runs with them. Its path rules are dropped, relative ones included: from a run directory `../` is the round folder, which holds the sibling runs. Path access is limited to the run directory (`//` absolute rules); a code task's `allowCommands` are added; the deny rules always win. A command that names the benchmark runner is denied however it is written, while a path into the run's own folder passes, although the default runs root has the same words in its name. For a configuration with a `start` the rules are those of the side's own `.claude/settings.json`, its command denials included. A side that holds Duncan's launcher or its engine may run `./duncan` and `node engine/<version>/mcp-server/dist/cli.js` without a rule of its own.

## The tokens of helper agents

An agent may start helper agents, and the host does not count their tokens in what a session reports. The runner reads them from the records the host keeps of each helper and adds them to the run's tokens. The record's `helperAgents` says how many there were and what they used. When a helper's record or the session's own is missing it says `unmeasured`, and the report says for how many runs that is so.
