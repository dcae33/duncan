# Workflow Reference — CLI Commands and MCP Tools

This package exposes the workflow through two surfaces. The **CLI** handles everything that's safely expressed as JSON-in / JSON-out — the workflow commands plus the self-improving-loop commands (below). The **MCP server** is an optional second surface: once registered, it offers two of the commands, `next-tasks` and `sync-conv`, as the tools `get_next_tasks` and `sync_conventions` (2 tools). The command line covers every step without it. Both share the same Zod validators in `src/validation/schemas.ts`; task state lives in YAML files under `workspaces/{ws}/projects/{name}/state/` (see Workspaces below).

CLI commands return JSON data on stdout (exit 0) or `{ "error": ... }` on stderr (exit 1). The `{ "success": true, ... }` envelope and error codes below apply to the MCP tools.

**A part the engine does not hold.** An engine can lack an add-on or the runner. A command whose part, as `COMMANDS` in `src/layers.ts` names it, is not there answers in one sentence on stderr with exit 1, such as `{ "error": "The command night-status cannot run: this install does not have the night shift." }`, and is left out of the list of commands. A command of the core goes on and says what it did not look at. The parts and what each needs are in `docs/guides/layers.md`.

**Root override.** `DUNCAN_ROOT`, when set to an existing directory carrying a root marker (`CLAUDE.md`, `.ai`, `instance.yaml` or `domains/`, as the upward walk requires), replaces the detected repository root for one process, and the projects and codebases directories follow it. It is read ahead of `rootDir` in `mcp-server/config.json` and the upward walk from the CLI's own location, so a second checkout's built CLI can read and check another tree without editing a tracked file (`DUNCAN_ROOT=/path/to/other node mcp-server/dist/cli.js validate '{"project":"x"}'`). An empty value is ignored; a value that is not a directory or carries no marker writes one warning to stderr and falls back to the usual resolution. The context soft cap keeps its own setting.

**Settings.** What an install chooses (`contextSoftCap`, `contextBudgetWarning`, the benchmark, night and heavy job settings, `hostSessionsAtOnce`, `hostSessionClass`, `hostProjectClasses`, `hostPerson`, `hostNetwork`, `hostProgram`, `whatChangedEditor`, `domain`, `handOver`) is read from `config.json` at the root, beside `instance.yaml`. A missing or unreadable file gives the defaults. The file in the engine's `mcp-server` folder keeps one job in every layout, helping to find the root through its `rootDir` (after `DUNCAN_ROOT`, before the upward walk); its other keys count only where the engine is the root, as on every instance in the single-root layout, and there a key in the root's own file wins over the same key in the engine's. A `rootDir` in the root's own file is ignored. The root's file also holds `settledClashes`, the operator's choices for a name two workspaces hold (see `settle-clash`). Nothing writes a settings file but `settle-clash`. `hostSessionsAtOnce` is how many sessions the host runs at once, a whole number of at least 1, 3 when it is absent or null. Any other value (0, a negative number, a fraction, a string, true, a list) is not replaced by the default: `serve` refuses to start and says `hostSessionsAtOnce in config.json is {value}: it must be a whole number of at least 1, the most sessions the host runs at once (3 when it is not set).` Every other command starts as before. `hostSessionClass` is the class of model of the console's new sessions of every project, one of `light`, `standard` and `frontier`, standard when it is absent or null. `hostProjectClasses` gives a class to single projects by name, such as `{"billing": "light"}`; a project the install does not hold is left alone, since its workspace may be mounted again. A value that is none of the classes is not replaced by the default either: `serve` refuses to start and names the entry, `hostSessionClass in config.json is "huge": it must be one of light, standard, frontier, the class of the console's sessions of every project (standard when it is not set).`, or for a project `hostProjectClasses in config.json gives the project billing "opus": it must be one of light, standard, frontier.` Every other command starts as before.

**Two folders: the root and the engine folder.** The root is the folder of `instance.yaml`: it holds the workspaces, the machine data under `assistant/`, the codebases and the files generated for the hosts (`CLAUDE.md` and the other init files, the skill wrappers). The engine folder holds what the engine ships: the playbooks, the source of the init files, the built command, the launcher script, `UPGRADE.md` and this reference. It is the root itself when the root has an `mcp-server` folder, as every instance in the single-root layout has; otherwise it is `engine/{version}/` under the root, with the version taken from the `engine` block of `instance.yaml`. In an install the launcher `duncan` at the root starts the command of the engine version `instance.yaml` records, with the arguments and exit code passed through, so a path to it does not go stale at an upgrade. Two words are its own when given alone: `night` hands over to the night script of that version, and `mcp` hands over to the MCP server of that version (`mcp-server/dist/index.js`), which speaks the protocol on its standard streams and gets nothing from the launcher on standard output. With any further argument either word goes to the command like any other. A root with neither, or whose version has no folder, is refused with a message naming the folder looked for, by the first command that reads an engine file. The upward walk from the CLI's own location stops at the first folder with a root marker; when that folder sits at `engine/{name}/` under a folder holding `instance.yaml`, the outer folder is the root, so a command run from inside an install's engine works on the install. The hook scripts and the night launcher find the engine from where they sit and take the project folder the host names (or `DUNCAN_ROOT`) as the root, so they work from inside `engine/{version}/` with the root's workspaces and records. Nothing writes into an engine folder of its own. Learned conventions and skills are read in layers, the engine's first and then each workspace's in the order `instance.yaml` lists them, and what an instance learns or changes is written to a workspace (see "Layers: conventions and skills" under the workspaces section). Personas, design systems, eval rows and fixtures, benchmark tasks and plans have homes in the workspaces, and run records, check records, calibration configurations and the launch registry under `assistant/` (see "Layers: personas, design systems and eval rows" under the workspaces section); the old locations are still read. The init overrides ship with the engine, and the deny list stays at the root.

All responses use the envelope `{ "success": true, ...data }` on success or `{ "success": false, "error": { "code", "message", "suggestion", "context?" } }` on failure.

## Error codes

| Code | Meaning |
|---|---|
| `NOT_FOUND` | Project, file, milestone, or task does not exist |
| `VALIDATION_ERROR` | Input failed schema or business-rule validation |
| `ALREADY_EXISTS` | Spec / plan / project already exists at that path |
| `BLOCKED` | Task cannot proceed because dependencies are incomplete |
| `STATE_CONFLICT` | Task already claimed by someone else, or already done |
| `LEGACY_FORMAT` | Legacy XML plan files detected; migration required |

---

# Part 1 — CLI commands (`node mcp-server/dist/cli.js <command> '<json>'`)

JSON can be passed as the second argument or piped on stdin. **For prose-bearing input** (notes, summaries, anything with quotes, newlines, or shell metacharacters), prefer stdin or a file — inline JSON gets mangled by the shell:

```bash
echo '<json>' | node mcp-server/dist/cli.js <command>      # stdin
node mcp-server/dist/cli.js <command> "$(cat args.json)"   # from a file
```

Well-formed inline JSON still works. An unparseable inline argument fails with a message naming the stdin/file alternative.

## init

Initialize a new project: creates `workspaces/{ws}/projects/{name}/` with the conventional layout (`project.md`, `summary.md`, `roadmap.md`, `todos.md`, `specs/`, `plans/`, `state/`). With workspaces mounted (see Workspaces below) the project is created in the default workspace's `projects/` folder, or in the workspace named by `workspace`.

| Field | Type | Required | Description |
|---|---|---|---|
| `name` | string | yes | kebab-case project identifier |
| `vision` | string | yes | One-paragraph description |
| `stack` | string | yes | Tech stack summary |
| `conventions` | string | no | Coding conventions block |
| `hasCodebase` | boolean | no | Create a `codebases/{name}/` placeholder (default: false) |
| `workspace` | string | no | The workspace to create the project in; default the instance's default workspace. Only `main` is valid in legacy mode |

Errors: `VALIDATION_ERROR` (bad name), `ALREADY_EXISTS` (a project of that name in any mounted workspace; the message names the workspace), an unknown workspace. With workspaces mounted the result also carries `workspace`.

```bash
node mcp-server/dist/cli.js init '{
  "name": "my-api",
  "vision": "REST API for inventory across warehouses.",
  "stack": "Node.js, Express, PostgreSQL, TypeScript",
  "hasCodebase": true
}'
```

## create-spec

Create an FR-XXX spec file under `workspaces/{ws}/projects/{project}/specs/{name}.md`, where `{ws}` is the workspace that holds the project. Validates ID sequence, non-empty fields, schema shape.

| Field | Type | Required | Description |
|---|---|---|---|
| `project` | string | yes | Project name |
| `name` | string | yes | Spec filename in kebab-case (no `.md`) |
| `objective` | string | yes | 1–2 sentences |
| `actors` | object[] | yes | Each: `{ name, description }` |
| `requirements` | object[] | yes | Sequential from FR-001. Each: `{ id, name, description, acceptance }` |
| `constraints` | string[] | yes | Non-functional requirements |
| `interfaces` | object | yes | `{ provides, consumes }` |
| `openQuestions` | string[] | no | Items needing clarification |
| `successCriteria` | object[] | yes (new specs) | How the operator will judge the whole work, distinct from per-FR `acceptance`. Sequential from SC-001. Each: `{ id, outcome, observedBy }`, where `observedBy` is a command, route, capture or document. Rendered as `## Success Criteria` after the Objective. Specs written before the field parse unchanged and are never rewritten. |

Errors: `NOT_FOUND` (project), `VALIDATION_ERROR`, `ALREADY_EXISTS`.

```bash
node mcp-server/dist/cli.js create-spec '{
  "project": "my-app",
  "name": "user-auth",
  "objective": "Enable users to authenticate via OAuth2 and manage sessions.",
  "actors": [{"name": "End User", "description": "Authenticates and accesses protected resources"}],
  "requirements": [{
    "id": "FR-001",
    "name": "OAuth2 Login",
    "description": "Support OAuth2 authorization code flow",
    "acceptance": "User logs in via Google OAuth2 and receives a session token"
  }],
  "constraints": ["Support Google and GitHub providers"],
  "interfaces": { "provides": "POST /auth/login, POST /auth/logout", "consumes": "OAuth2 provider APIs" },
  "successCriteria": [{
    "id": "SC-001",
    "outcome": "A new user signs in with Google and lands on the dashboard",
    "observedBy": "the /login route in the dev server"
  }]
}'
```

## create-plan

Create a YAML-task plan tied to a spec. Validates spec ref exists, task IDs are unique, `blockedBy` refs resolve, and parallel tasks don't share files.

| Field | Type | Required | Description |
|---|---|---|---|
| `project` | string | yes | Project name |
| `name` | string | yes | Plan name (no date prefix, no `.md`) |
| `specRef` | string | yes | Spec filename, e.g. `user-auth.md` |
| `overview` | string | yes | 2–3 sentences |
| `doneWhen` | object[] | yes (new plans) | What done means for this milestone. Each: `{ outcome, meets?, command?, look? }`, `meets` naming the spec's SC ids, and beside the outcome how it is seen: `command`, whose exit code shows it and which is judged as a task's verify, or `look: { open, see }`, what the person opens and what is there when it is right, for what no command can judge. E.g. `[{ "outcome": "/login signs a new user in", "meets": ["SC-001"], "command": "npm --prefix codebases/my-app test -- login" }]`. A command runs from the root, so it names the folder of the code. Rejected when an entry names neither, when its command cannot fail, when its look names nothing that can be seen, when a `meets` id is not in the spec, or when the spec declares criteria and no entry meets one; a spec without criteria imposes nothing. Rendered as `## Done When` after the Overview, the command or the look on indented lines below its entry, surfaced by `claim-task` and `complete`. At plan-review, `done-when-unseen` holds back a plan whose entries say how they are seen when one of them does not; a plan from before, with outcomes alone, draws only `done-when-vague` on an entry that names nothing observable. `ui-done-unrendered` flags a `ui`/`explore` plan whose entries name nothing rendered (an advisory). |
| `dependencies` | string[] | no | Other plans that must complete first |
| `posture` | string | no | Plan-level control posture: `autopilot`, `standard`, `review`, or `driver`. Rendered as a `**Posture**:` line; unknown values fail with a field-level error. Absent falls through the resolution chain (task > plan > `project.md` > `standard`) — see domains/it/control-posture.md. |
| `postureReason` | string | no | Why the plan's posture fits the work: one line, not blank, of at most 600 characters. Rendered as a `**Posture reason**:` line straight under the `**Posture**:` line. Refused, naming the field and writing nothing, when it holds more than one line, only blanks or more than 600 characters, and when it is given with no `posture`. A plan made without it is the plan of today. |
| `uiWork` | string | no | Plan-level UI-work declaration: `none`, `mixed`, `ui` or `explore`. Rendered as a `**UI work**:` line, which `review-plan` reads; without it a plan that touches UI files draws the `ui-work-undeclared` advisory. Per-task `uiWork` refines it — see agent-rules.md § UI Work. |
| `textWork` | string | no | Whether the plan's tasks write text for people: `none` or `text`. Rendered as a `**Text work**:` line. `claim-task` reads it, and gives the guide on writing with a task that is `text`. Without it, or the task's own value, a plan that changes a file of text for people draws the `text-work-undeclared` advisory of `review-plan`, which names each such task with the file and blocks nothing. Such a file is a page or a document in a folder like `docs/`, `guides/` or `reports/`, or one such as a README; notes, plans, specs and changelogs are none. |
| `designSystem` | string | no | Plan-level design-system override, the name of a design system, found in a workspace's `design-systems/` folder (the old `domains/{domain}/design-systems/` is still read, and a workspace system of the same name wins). Rendered as a `**Design system override**:` line; resolved task > plan > `project.md`. |
| `contracts` | object | no | Contracts-first declaration (control posture), rendered as a `## Contracts` section before the phases. `{ structures?, interfaces? }`, each a list of `{ name, description }`. Both keys optional and empties tolerated; a plan without it renders unchanged. In driver posture, data-shape and pattern cards are filed against these — a driver plan lacking them draws the `contracts-first` advisory at plan-review. |
| `invariants` | string[] | no | Must-not-break runnable commands, rendered as a `## Invariants` section. Each is gated at create-plan as a `verify` is: one that cannot fail is refused, naming the entry. Listed by `claim-task`, and run by `complete` for a plan whose Done When says how its entries are seen (below); absent parses unchanged. |
| `phases` | object[] | yes | Each phase: `{ name, tasks[] }` |

Each task in `phases[].tasks`:

| Field | Type | Required | Description |
|---|---|---|---|
| `task` | string | yes | `P{n}.{n}` format, e.g. `P1.1` |
| `name` | string | yes | Short, action-oriented |
| `files` | string[] | yes | Files to create / modify |
| `owner` | string | yes | `backend`, `frontend`, `research`, `lead`, ... |
| `posture` | string | no | Per-task posture override for a single risky task (same values as the plan-level field). Existing plans without it parse unchanged. |
| `textWork` | string | no | `none` or `text` for this task; goes before the plan's. |
| `parallel` | boolean | no | Default false |
| `blockedBy` | string[] | no | Task IDs that must finish first |
| `implements` | string[] | yes | FR-XXX IDs from the spec |
| `action` | string | yes | Implementation instructions (multiline OK) |
| `verify` | string | yes | A command that can fail, run from the root, so it names the folder of the code (`npm --prefix codebases/my-app test`). Refused, with the reason and how to write it: prose or no command, a command that only prints (`echo`, `printf`, `true`, `:`, `pwd`), and one whose failure is swallowed: a pipe into a program that always ends well (`tail`, `head`, `wc`, `tee`, `cat` and the like, unless `set -o pipefail` comes first), an alternative `\|\| X` where X always ends well, or a list whose last part always ends well. A part the reader cannot read is let through, and plan-review names it (`verify-unread`). |
| `done` | string | yes | Expected outcome |
| `behaviour` | string | no | What the task does to behaviour: `new`, `keeps` or `both`. Unsaid means new behaviour or the mending of a fault, whose verify has to fail without the work. `keeps` is work that keeps behaviour as it was (a refactor, a clean-up, the update of a package), proven by the tests from before passing on both sides; `both` does each. Rendered on the task only when given. |
| `aim` | string | with `keeps` or `both` | What the work that keeps behaviour is for, in one line. |
| `aimSeen` | string | with `keeps` or `both` | How the aim is seen: a command that tells old from new, judged as a verify, or the words `second reader`. |

Returns `{ path, phases, totalTasks }`, and `postureAsk` when the plan was made with no `posture`, or with a `posture` and no `postureReason`: one sentence that says which of the two is missing, that the author proposes a posture with its reason before the plan goes to the operator, who decides, and where the levels are described. The plan is written all the same.

Errors: `NOT_FOUND`, `VALIDATION_ERROR`, `ALREADY_EXISTS`, `LEGACY_FORMAT`.

## claim-task

Claim an unblocked task (sets status `in_progress`). Returns related tasks in the same phase. Single-user: no `assignee` is required or recorded.

| Field | Type | Required | Description |
|---|---|---|---|
| `project` | string | yes | Project name |
| `milestone` | string | yes | Milestone name. May be a descriptive phrase; it is normalized to kebab-case (e.g. "Automate the history ledger" → `automate-the-history-ledger`). |
| `taskId` | string | yes | e.g. `P1.1` |
| `plan` | string | no | Plan filename this milestone belongs to. Auto-resolved from the milestone name if omitted (matches a plan file containing the name). |

On first touch, the milestone records its `plan` (so it stays consistent with `milestoneStateSchema` and the validate engine). If no plan can be resolved and none is passed, the command fails — a milestone must belong to a plan (spec-first). A `taskId` the plan does not hold is refused, with the tasks it holds.

When the milestone's plan has a Done When section, the response carries `doneWhen` (the parsed entries), so the executor sees the outcome being worked toward even in a fresh context. Plans without it produce today's output unchanged.

When the milestone has a working-notes file (written by `checkpoint`), the response carries `notesPath`, the file's path from the repo root, so the executor resumes from it. The notes themselves are never echoed.

When the milestone's plan declares `invariants`, the response carries `invariants: { commands, reminder }` — the must-not-break checklist plus the two-point-contract reminder. This is the **claim** point of the two-point check: run the commands now; a red baseline means the invariant was already broken or badly written. The claim lists the commands and runs none; `complete` runs them for a plan whose Done When says how its entries are seen. Plans without invariants produce today's output unchanged.

**The state at the claim.** For each repository of `codebases/{project}`, the claim keeps the files as they are, committed or not, staged or not, of any task, and leaving out what git ignores: the repository's index is copied to a temporary file, `git add --all` and `git write-tree` run against the copy, and the tree's id is kept on the task's entry as `claimed` with the commit it stood on. No commit, ref, branch or stash is made, and the repository's own index is only read. A second claim of the task keeps the first state; the close drops it. Where the files cannot be kept (a codebase with no repository, files that cannot be read), the answer carries `proof`: "the proof of this task will be tried once only: {why}". A project with no codebase says nothing of it.

When the task is text work, by its own `textWork` or the plan's, the response carries `writingGuide`: `path`, the file from the repo root, and `text`, the guide on writing (`domains/it/writing.md`) whole. A guide that cannot be read gives `fault` in place of `text`, and the claim stands. The claim of any other task holds no line of it.

When the posture live for the task is `autopilot`, `review` or `driver`, the response carries `postureGuide`: `level`, `from` (where it was declared: `task`, `plan` or `project`), `path`, the file from the repo root, and `text`, the guide on control posture (`domains/it/control-posture.md`) whole. The posture is the task's own `posture` field, else the plan's, else the labelled `Posture:` line of the project's `project.md`; a word there that is no level is passed over, and the claim is not refused for it. A guide that cannot be read gives `fault` in place of `text`, and the claim stands. Under `standard`, or with no posture declared, the claim holds no line of it. A task that is text work under such a posture gets both guides. A posture the operator says in the middle of the work reaches no command.

Errors: `VALIDATION_ERROR`, `NOT_FOUND`, `STATE_CONFLICT`, `BLOCKED`.

## update-status

Update a single task's status. Creates the milestone state row if missing (recording its `plan`) and bumps `lastUpdated`. Appends a non-fatal `detect` summary (validate run) to the response since state just changed.

| Field | Type | Required | Description |
|---|---|---|---|
| `project` | string | yes | Project name |
| `milestone` | string | yes | Milestone name (descriptive phrases are normalized to kebab-case) |
| `taskId` | string | yes | e.g. `P1.1` |
| `status` | string | yes | `pending`, `in_progress`, `blocked`, `done`, or `superseded` |
| `blocker` | string | no | Reason (only when `status` is `blocked`) |
| `reason` | string | with `superseded` | Why the task was closed without being run. Required, and the command refuses without it. |
| `plan` | string | no | Plan filename this milestone belongs to. Auto-resolved from the milestone name if omitted; fails if unresolvable and not passed. |
| `kind` | string | no | With `done`, only where the plan says no `behaviour` for the task: `new`, `keeps` or `both`, said at the close. Refused where the plan says a kind. |
| `kindReason` | string | with `kind` | Why the task is of that kind. It stands in the list the second reader and the person read at the end of the plan. |
| `aim`, `aimSeen` | string | with `kind` `keeps` or `both` | As the task fields of `create-plan`: the aim, and how it is seen (a command that tells old from new, judged as a verify, or the words `second reader`). Refused, writing nothing, when either is missing or the command cannot fail. |

`superseded` is terminal the way `done` is: it records a task deliberately closed without being run, because the question it answered changed. The `reason` is demanded at the moment the status is set — a superseded task with no reason is indistinguishable from an abandoned one, which is the ambiguity the status exists to remove — and it is stored on the task in the milestone state file. A superseded task is not offered by `get_next_tasks` and cannot be claimed; set it back to `pending` if its question is live again.

A task that is `done` already stays as it is: the answer says so, and no check runs.

**The checks of a close.** Setting a task to `done` runs its checks first, from the root: the task's `verify` command from the plan, then the tests of the change through `tests-for` with `run` (a plan with no codebase folder under `codebases/` runs its verify alone, and a task with no verify and no change runs nothing). Both must pass. A failure leaves the task as it was, answers with exit 1 and the field `checks` in `details`, and writes no state. A runner that cannot start for lack of memory (heavy-run's exit 75) leaves the task open and says so in `checks.notStarted`: a task is never marked done unchecked. A failing test that Duncan judges not to be the work's does not hold the close: the test runs once more, and a pass is `flaky`; it then runs on the code the work started from, which is the last commit taken out of git into a folder under `.ai/scratch/` and removed again, and a failure there too is `broken-before`. Either way the task closes, the test is named under `checks.outside` with its evidence, and it is recorded as a known failure (below). A test that fails only with the change, a doubt about any of this (no starting commit, a test file the starting commit lacks, a build that fails there) and a verify that fails keep the task open. The judgement gives a verdict only on the files the first run tested: after the second run and after the run on the starting code it reads the repository's files again, and when one was added, changed or removed it judges no test, records nothing and leaves the close open with `notStarted` "these files changed while the tests ran, so no failing test was judged: {files}; run the close again when the change is at rest" (the first ten files, then "(the first 10 of {n})"), the files listed in `checks.changedWhileRunning`; a state that cannot be read counts as changed. A check holds an entry of the kind `check` in the registry of heavy jobs from its first run to the end of its judgement, which takes no memory and makes no job wait; a second check of the same codebase does not start and answers with `notStarted` "the tests were not run because a check is already running in codebases/{project}: {that check, such as the tests of task P1.1}, started at {time}". The jobs of a check and of `tests-for` run without `CLAUDE_PROJECT_DIR`, `DUNCAN_ROOT` and `DUNCAN_STARTED_SESSION`, whichever door started them. The answer of a close that went through carries the same field. The runners' own output goes to stderr, so stdout stays the one answer.

`checks` holds `ran`, `passed` and `failed` (each entry `{ check: "verify" | "tests", command }`, at the close of a plan also `suite`, `done-when` and `invariant`, and a passed one there with `provenBy` when it was not run again, a failed one with `exitCode`, `failing` and the command that runs it again), `outside` (`{ package, test, verdict: "flaky" | "broken-before", evidence }`), `notStarted` when nothing could be checked, `changedWhileRunning` when files moved during the check, `cleared` (`"{package}: {test}"`) when a whole run that passed took entries off the known failures, and on a close `message`.

**A task that changed nothing.** When nothing in the project's repositories changed since the task was claimed, its close runs the verify and no tests, also when the tree differs from the last pass on record. The claim kept a tree of each repository, and each has to be the tree of now, by the rule of the same tree under `tests-for`. The entry of the check `tests` then stands in `checks.passed` with `provenBy` "nothing in the repositories changed since the task was claimed" and not in `checks.ran`, and the message says "The tests were not run: nothing in the repositories changed since the task was claimed." The tests run as for any task where the claim kept no tree, where a tree cannot be read, and where git's trees do not show every difference: `core.fileMode` or `core.symlinks` off, `core.autocrlf` on or `input`, an attribute that turns line ends or filters content, `core.trustctime` off or `core.checkStat` minimal, a file git was told to take as unchanged, or a test map that names a package in a repository nested in another. A change made before the claim is tested when the plan closes.

**Known failures.** `assistant/tests/{project}/known-failures.json`, machine data that is never tracked: for each test file judged outside a task, the judgement, the task, the `door` that judged it (`task` for the close of a task, `plan` for the close of a plan, `hook` for the send-back hook's check; an entry written before has none and reads as before), the commit it was judged against and when. Only the judgement adds to it, and the generated settings deny a session an edit of it. A whole run of a package that passes, on files that did not change while it ran, takes every entry of that package off (the file is kept, with an empty list when none is left); the run says so on a line of its own, "tests-for: {package}: a whole run passed, so these are no longer known failures: {tests}", its package's `outcome.cleared` names them, and a close adds the line "A whole run passed, so these are no longer known failures: {package}: {test}, ...". A failing whole run, a run of picks and a run during which a file changed take nothing off. A test recorded as broken before on the commit that is still the starting commit is not run again at the next close; the night report reads the file.

**The proof without the work.** After the verify and the tests passed, the close runs the proof a second time on the code from the claim where it is asked for (below), as one more heavy job under the same entry of the registry. It compares the tree kept at the claim with a tree of the files now. It is asked for new behaviour, `fix` and the new part of `both` when the task mends a fault (`behaviour: fix`), its posture is `review` or `driver`, a file it names or changed is at a risky boundary by the signs of `review-plan`, or the test map says `secondProof: every-task`; otherwise the proof records `not-asked`, and the end of the plan lists the task under `notAsked`. Test files a task's verify ran and passed on the same files are not run again by the close and are named in `leftOut` or `provenBy`. Where it is asked, the kept tree is taken out of git into a folder under `.ai/scratch/`, the test files of now laid over it, the installed packages linked, the code built where the project's test map says, and the verify run there: it has to fail. A pass keeps the task open with exit 1, "the proof does not notice the work: its verify passes on the code from the claim too". A build of the old code that fails counts, and is recorded as the weaker sign `fails-without-build`. For work that keeps behaviour, the change is given to `tests-for`; the tests it picks that existed at the claim run on the kept tree, and on the work too when test files changed. A failure on either side keeps the task open; no such test gives `kept-unreached`, which closes and says that a pass says nothing of the changed code. An `aimSeen` command runs from the root and has to pass; `second reader` waits for that reader. Where this cannot be tried (no state kept at the claim, no change in the repositories, no verify, a verify that is not one `heavy-run`, or one that runs in a repository the work did not touch), the task is proven once only, with the reason. The record is kept on the done task as `proof`: `kind`, `parts` (each `{ part: "new" | "keeps", shown: "fails-without" | "fails-without-build" | "once-only" | "kept" | "kept-unreached", evidence }`), `aim`, `saidAtClose` and `ranOn`. The close's message ends with "How it was proven: ...".

**Tests made weaker.** The close also reads `git diff` of the test files against the tree kept at the claim and names what got weaker: a test file taken out (`file-removed`), fewer test titles (`test-removed`), more skipped tests (`test-skipped`), an expectation that was there and is gone (`expectation-changed`), and a limit of a `toBeLessThan` family made wider (`limit-wider`). A file git sees as renamed, a test moved to another file and an expectation added are not named. Nothing is refused: the message names each, asks for the reason in the task's notes, and the done task keeps them as `weakened` (each `{ file, what, detail }`) for the end of the plan.

**The phase-boundary handoff.** When a `done` or `superseded` status closes the last open task of a plan phase (tasks `P{n}.*`) and a later phase exists, the response carries `handoff`: one line telling the agent to save its notes with `checkpoint` and carry on with the next phase. A reset, at the soft cap or on the operator's call, uses `checkpoint` with `handoff: true` and continues from its `resumePrompt`. The last phase, any other status, a task that was already closed, and a phase with a task still open add nothing. It rides the CLI output, so it works on every host.

**The knowledge line.** When a `done` or `superseded` status closes the last open task of a plan phase (the last phase included) and any knowledge page's `sources` meet that phase's task files, the response carries `knowledge: { pages: [{ topic, page, files }], reminder }`: the pages, their repo-relative paths, the task files that met them, and a reminder to propose what changed in them with `knowledge-propose`, once, when the work is finished. A task file under `codebases/` is matched against the repository key it begins with; any other task file is read as a path inside each repository the page lists. A path meets a source when one equals or contains the other. No intersection adds nothing here; `complete` also names what the knowledge base lacks. A knowledge read problem never changes the command's outcome. For a project with shared pages the files are looked up in the working copy they name, its pages are read there, a file of that copy counts as the same file under `codebases/`, and the reminder names the copy; a fault of the line stands in the reminder.

## complete

Close out a milestone. Validates every task is terminal — `done` or `superseded` — counting each task of the plan, so that one never claimed is not done and the refusal names it; optionally appends `summaryNotes` to `summary.md`, records the milestone in the history ledger, and appends a non-fatal `detect` summary (validate run) to the response since state just changed.

| Field | Type | Required | Description |
|---|---|---|---|
| `project` | string | yes | Project name |
| `milestone` | string | yes | Milestone name |
| `summaryNotes` | string | no | Appended to `summary.md` |
| `outcome` | string | no | `completed` (the default) or `superseded` |
| `reason` | string | with `outcome: superseded` | Why the milestone closed with work left unrun. Required, and the command refuses without it. |
| `reader` | object | no | `{ by, found }`: who read the proofs against what done means and did not build the plan, and what the reading found (`nothing` when it found nothing). Refused, writing nothing, when either is missing or empty. Leave it out when nobody else read them. |

**A plan reviewed with marks.** Once `review-change` with `marks` has reviewed a plan, `complete` closes it as done only when the latest review of it has the person's approval and the files are the approved ones; else the refusal says which is missing and nothing is written. The approval counts as the yes to the plan's looks, which are settled once the checks of the close passed. It covers the looks the page showed: where the plan's looks were added to or changed since, the close is refused and a new review is the way. A yes to the looks alone is refused for such a plan. A reviewed milestone is known by its name as well as by its plan's file, so a renamed plan is held the same, and one whose file is gone from `plans/` is refused. Closing as `superseded` needs no approval.

`outcome: "superseded"` with a `reason` is the one-move close: every still-open task (`pending`, `in_progress`, `blocked`, or in the plan and never claimed) becomes `superseded` carrying that reason, and the milestone closes — so a spike overtaken by events ends in one honest command instead of a per-task ritual. Anything else a task records is left exactly as written, including an earlier supersession and the legacy `completed`, and if that leaves the milestone non-terminal the call refuses **before writing anything**: a refused close leaves the state file byte-identical.

The ledger entry records the outcome — `superseded` when any task was, `completed` otherwise — and carries each superseded task's reason. Naming `completed` cannot override a superseded task; the entry would then disagree with its own task list. An entry written before this field existed has no `outcome` and reads as `completed`.

When the plan has a Done When section, the response carries `doneWhen: { checklist, reminder }` (unticked `- [ ]` lines; the operator judges each) and the ledger entry records the entries as `doneWhen: [{ outcome, meets? }]`. Plans without the section, and ledger entries written before it, are unchanged.

When any knowledge page's `sources` meet the plan's task files (all of them), the response carries the same `knowledge: { pages, reminder }` field `update-status` adds at a phase close; otherwise nothing is added. Under `lacks: [{ topic, from }]` it also names what no page covers yet, also in a project with no `knowledge/`: from the plan's spec, the decisions it or the spec names or that were taken since the milestone began, and the folders its files lie in. Pages and topics together are at most five where topics are named; a plan closed as superseded names none.

When the plan declares `invariants`, the response carries `invariants: { commands, reminder }`, the **complete** point of the two-point check. For a plan whose Done When says how its entries are seen, `complete` has run them already (below). For a plan from before, run them and confirm they still pass: never complete over a red invariant without an explicit operator override. Plans without invariants produce today's output unchanged.

**What done means, run.** For a plan whose Done When says how its entries are seen (a `command` or a `look` on an entry), `complete` runs each command of the Done When and each invariant once from the root, after the whole suite and only when it passed; a command that an entry and an invariant share runs once. A command that runs again what the suite just ran whole and passed, on the same work, is not run: `npx jest` or the package's own `npm test` in the package's folder (by one `cd`, `--prefix`, or a `heavy-run` with that `cwd`), when the test script is `jest` with nothing that changes which tests run or how they end, and no `pretest` or `posttest`. It stands in `checks.passed` with `provenBy`, and the message says it was not run again; anything more on the line, a variable set or a script that may differ, and it runs. One that fails keeps the plan open with exit 1, named in `checks` like a failed test. A plan from before, with outcomes alone, runs no command, as before.

**The proofs of the plan.** The answer carries `proofs` for such a plan, or for any plan whose tasks kept a proof record: `entries` (each part of done with `provenBy`: the command that passed, the look that waits for the person or was seen on a day, or for a plan from before "judged by the person"), `onceOnly` (the tasks proven once only, with why), `saidAtClose` (the kinds said at a close, with their reason), `weakened` (the tests made weaker, with their task) and `aimsToRead` (the aims left to the second reader).

**A plan with looks is built first.** When every task is done and every check passed, and the Done When has looks, the plan is not done yet: the milestone's state records `built` (the moment, the looks, the summary notes and the reader) and the answer is `outcome: "built"` with `proofs`, `reader` and `looks: { text, keep }`. Nothing of `meta.yaml`, the summary or the ledger is written, so the milestone stays active and work that builds on it goes on. Show the person `text` whole; their yes is the `keep` line, which the guard puts to the person: it closes the plan as done that day, and the summary gets "**Looks**: seen by the person on {day}". A second `complete` on a built plan shows the same looks and runs nothing again; a `reader` given then is kept with the build. Any claim or status change of a task takes the build back, so a wish is a task added to the plan, proven at its close, and `complete` shows the looks again; a yes to the older build is refused. A wish written into the plan and not yet claimed holds the yes too: it is refused, writing nothing, naming the task. A plan closed as superseded is not held for its looks.

**The second reader.** A plan whose Done When says how its entries are seen, whose tasks kept a proof record, or that is given a `reader`, names its reader in the answer (`reader`: the one given, or `{ nobody: "nobody else has read the proofs: the session that built the plan closes it" }`) and in the summary ("**Proofs read by**: {by}. Found: {found}", or "nobody but the session that built the plan"). A plan from before with no reader closes as before.

**The reader and the builders.** Given a `reader`, the close first takes in what the host wrote since the last import, as the usage report does, and then compares the session that issued this call with the sessions that claimed the plan's tasks or took one over by a handover. The answer carries `readerComparison` beside `reader`: `finding` is `builder` (that session claimed `claimed` of the plan's `tasks` tasks, so the reader is the builder, or one of the builders when other sessions claimed the rest), `other` (it claimed none of them) or `not-compared` with its `reason` (there is no record of this host's sessions, the records could not be read, this close was not found running in them or was found running in more than one session, or no claim of the plan's tasks was found), and `sentence` says the same in words and ends the summary's line "**Proofs read by**". The comparison refuses nothing and holds nothing back: the plan closes in each case. A reader given to a built plan is compared then and kept with the build, and the close the person's yes makes repeats what was found. Only the command line gives the close the host's records; the console's close says it was not compared. A close without a reader imports nothing and carries no `readerComparison`.

**Where the whole suite runs.** A repository entry of the test map may say `wholeSuite: at-night-and-release`. The close of a plan then runs, for that repository, the tests of what differs from the files at the plan's first claim, kept in the plan's state as `since`, and `checks.wholeSuite` says when the whole suite last passed. Without the line, or without the state of the first claim, it runs the whole suite. `secondProof: every-task` has each task's proof run a second time.

**Working copies.** A git worktree of a repository under `codebases/{project}` that the plan's tasks name is read in place of it, by the claim, the closes and the hook.

**The whole suite at the close.** Closing a milestone whose plan names files under `codebases/{project}/` runs the whole suite of that codebase once, through `tests-for` with `all` and `run`, after the check that every task is terminal and before anything is written; a repository whose test map says `wholeSuite` runs the tests of the plan's change in its place (above). The suite is not run again when the files have not changed since it last passed, whichever of the five ways under `tests-for` ran it: `heavy-run` of the whole suite, `tests-for`, the hook, or a close. A failure refuses the close with exit 1 and `checks` in `details`, naming the failing tests and, under `missed`, those no pick had chosen; a failure judged outside the plan (as for a task) does not hold it and is named under `outside`. A runner that cannot start leaves the milestone open. A milestone with no file in a codebase closes as before, and so does one closed with `outcome: "superseded"`.

Errors: `NOT_FOUND`, `STATE_CONFLICT` (response includes `remainingTasks`).

## checkpoint

Write or refresh the milestone's working-notes file, `state/notes/{milestone}.md`, from its plan and milestone state (resolved the way `claim-task` resolves them).

| Field | Type | Required | Description |
|---|---|---|---|
| `project` | string | yes | Project name |
| `milestone` | string | yes | Milestone name (descriptive phrases are normalized to kebab-case) |
| `handoff` | boolean | no | Also record a handoff and return a resume prompt for a fresh session |

**Two parts.** The generated part sits between `<!-- checkpoint:start … -->` and `<!-- checkpoint:end -->` and is rebuilt on every checkpoint: the plan, its Done When, tasks done, in progress, blocked (with blocker), superseded (with reason) and pending, and the next actions (the task in progress, then the unblocked pending tasks in plan order, each with its verify). It holds no timestamp, id or model output, so two checkpoints of the same state are byte-identical. Everything outside the markers is the agent's part — codebase notes, mid-task decisions, drift — and is kept verbatim. A file without the markers (hand-written before checkpoint existed) is kept whole as the agent's part, after the generated one, on its first checkpoint.

Returns `{ notesPath, changed }` (`notesPath` from the repo root; `changed` false when the text is identical and the file is left as it was). With `handoff: true` it also appends a `session-handoff` activity event — `task` the task in progress, if one, and `meta: { handoffId, nextAction }` — and returns `handoffId` (`h-` plus six hex digits) and `resumePrompt`: one line naming the project, milestone and handoff id and the exact `resume` command to run first. The notes are never echoed.

Errors: `VALIDATION_ERROR` naming the field — a missing `project` or `milestone`, an unknown project, a milestone with neither state nor a plan, a non-boolean `handoff`.

## resume

Start a fresh session on a milestone warm: one command, then one read of the file it names.

| Field | Type | Required | Description |
|---|---|---|---|
| `project` | string | yes | Project name |
| `milestone` | string | yes | Milestone name |
| `handoff` | string | no | The handoff id from `checkpoint`'s resume prompt |

It rebuilds the generated part of the notes from state first, so the state a session resumes from is never stale even after a session that stopped without a checkpoint; a milestone without a notes file gets one. That refresh does not count as a checkpoint. It then appends a `session-resumed` activity event (`task` the task in progress, `meta: { handoffId?, notesBehind }`) and returns:

- `notesPath` — the notes file, from the repo root; read it next
- `nextAction` — what to do first: the task in progress (`continue P2.1 …`), else the first unblocked pending task, else `complete the milestone`; null when everything left is blocked
- `inProgress` — the ids of the tasks in progress
- `handoff` — `{ id, found }` when one was named, else null. An id the activity log does not hold is `found: false`, not an error: the session still resumes
- `notesBehind` — true when the milestone has activity after the file was last checkpointed or edited (for a file that did not exist, any activity at all): the agent-written part may be behind

The output stays a few lines of JSON whatever the notes hold. Read-only on the notes beyond the refresh. The `handoff` id is what links the two sessions in the metrics (see `import-transcripts`).

## The send-back hook

For a host whose hooks can send an agent back to work (Claude Code), `.claude/hooks/send-back.sh` (Stop and SubagentStop, via the checked-in entry `mcp-server/dist-hooks/send-back.mjs`, timeout 420 seconds; SubagentStart notes the state of the files under `assistant/tests/sub-agents/`, so a sub-agent that changed nothing, one that only read or searched, is let go) runs when a sub-agent ends its turn, or when a session Duncan started does. A session Duncan started has `DUNCAN_STARTED_SESSION=1` in its environment, which every model session started through `startSession` is given; a person's own session has not, and is never touched. The hook runs the tests of the change of every project with a folder under `codebases/` through `tests-for` with `run` and the judgement of `update-status`. A failure that is the change's exits 2 with the failures on stderr, which sends the agent back. The continuation the host flags with `stop_hook_active` ends the turn, so an agent that cannot fix a test is sent back once and not looped. A project with nothing changed runs nothing, a runner that cannot start lets the turn end and says why, and every failure of the hook itself exits 0. A project with a live heavy job in its codebase or in a folder inside it, a check's own entry included, is not checked: the turn ends with exit 0 and the line "The tests of the change of {project} were not run because a job is still running there: {kind} in {folder}.", and the one send-back is not spent. A session Duncan started that writes nothing in its working folder carries `DUNCAN_SESSION_WRITES_NOTHING=1` beside the mark, set by the starter when the request says so (the recall eval's sessions do), and is not checked at all. Gemini CLI and Cursor have no such hook and their files are unchanged: the checks at a task's and a plan's close hold for them as for every host.

## The list of secrets files

One list in the engine (`src/secrets/list.ts`) names the files that hold secrets: env files of every name (`.env` and `.env.*`, examples included), private keys and key stores (`*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.jks`, `*.keystore`, `id_rsa`, `id_dsa`, `id_ecdsa`, `id_ed25519`), the home's `.ssh`, `.aws`, `.azure`, `.config/gcloud`, `.docker`, `.kube`, `.config/containers` and `.config/gh` folders, `.git-credentials`, `.config/git/credentials`, `.netrc`, the vendor's `.claude/remote` folder, the install's own folder `assistant/hand-over/` with the tables of a hand-over, at any depth (`Read(//**/assistant/hand-over/**)`, and the settings deny its edit too), and the credential file the install's model setting names, by the path as written and by its real path. It becomes `Read` deny rules in the host's generated settings (`//**/.env` for a name at any depth, `~/.ssh/**` for the home), which the host also applies to its own search tools and to the file commands it recognises, and in the settings of every session Duncan starts: the night's jobs, the compaction jobs, the benchmark's runs and the model setting's sessions. An entry a person does not want is listed in `withoutShipped` as `permissions.deny: "Read(//**/.env.*)"`; the generator and the upgrade name it as left out. The guide is `docs/guides/secrets-and-checks.md`.

The shell guard is `.claude/hooks/secrets-guard.sh` (PreToolUse on every Bash and PowerShell call, entry `mcp-server/dist-hooks/secrets-guard.mjs`, timeout 5 seconds). It refuses a command in which a word names a file of the list: directly, by a path, behind a pipe, as a program's argument, as an option's value (`--env-file=.env`), as the source or target of a redirection, or inside the text of an inline script. The reason names the file and the command `env-names`. It allows everything else, and everything when it cannot run. What it does not see: a script file that opens the file itself, a name the shell builds (a variable, a glob), and a file reached by its folder.

## env-names

The names an env file defines, and the host of a value that is an address, never a value.

| Field | Type | Required | Description |
|---|---|---|---|
| `project` | string | yes | A project of a mounted workspace with a folder under `codebases/` |
| `file` | string | yes | The env file, as a path from the project's codebase or absolute inside it |

Output: `{ project, file, names: [{ name, host? }] }`, the names in the order of the file, each once. A host is given for a URL of any scheme, for `host:port` and for an IPv4 address, and never the user, password or path of a URL. Refused with exit 1, by name: a file outside the project's codebase (a path that climbs out of it and a link that leads out are the same), a file that does not exist or cannot be read as a file, a project that is unknown or has no codebase, and a file that does not parse as an env file (binary data, or a line that is no setting, a comment or empty), which is named by its line numbers and never its text.

## The context-budget hook

The budget trigger: a host hook, not a command. After every tool call, `.claude/hooks/context-budget.sh` (PostToolUse, via the checked-in entry `mcp-server/dist-hooks/context-budget.mjs`) reads the tail of the session's transcript for the latest assistant usage and takes the context as input plus cache read plus cache creation. Past the **soft cap** it injects one line as PostToolUse `additionalContext`: the context and the cap, then checkpoint with handoff on a milestone and give the operator the `resumePrompt`, otherwise stop at a natural point and suggest a fresh session.

- **Opt-in.** `contextBudgetWarning` in `config.json` at the root says who sees the line: `"off"` (the default, since organic session growth is acceptable and the status line shows the context), `"subagents"` (only subagents, for the implementer context budget in agent-rules) or `"on"` (every session); `true` and `false` read as on and off. The environment variable `AI_CONTEXT_BUDGET_WARNING` overrides it for one session; an unusable value is ignored. When off, the hook returns before reading the transcript.
- **The soft cap** is `contextSoftCap` in `config.json` at the root (tokens, default **300000**), read through `config.ts`. The environment variable `AI_CONTEXT_SOFT_CAP` overrides it for one session (e.g. a low cap to see a crossing); a value that is not a positive whole number is ignored.
- **Once per crossing.** The steps are the cap and every further 100k (300k, 400k, 500k…); each warns once per session. A context that drops (the host compacted) and climbs again warns only past a step not yet warned. Subagents climb their own steps: a subagent's hook carries its parent's `transcript_path` with its own `agent_id`, so its context is read from `{session}/subagents/agent-{agent_id}.jsonl` beside the parent's and its state is keyed by that id. A subagent whose transcript is missing is not warned (never with the parent's context).
- **State** is the highest step warned per session, in `assistant/activity/context-budget.json` (gitignored), pruned of sessions older than 7 days on write. Losing it costs at most one repeated warning.
- **Silent otherwise.** With the warning off for the session, below the cap, at a step already warned, and on any failure (no dist, an unreadable transcript, malformed stdin, no node) it prints nothing and exits zero, so it costs no tokens on the calls that do not cross.

## The status line

The governor's main surface: a host status line, not a command. `.claude/settings.json` installs `.claude/hooks/statusline.sh` as Claude Code's `statusLine` (via the checked-in entry `mcp-server/dist-hooks/statusline.mjs`, module `src/governor/statusline.ts`). The host runs it after every assistant message and renders the line under the prompt, so it costs no model tokens:

```
ctx 142k / 1M · 14% · cap 300k 47% · Opus 5.5 · 5h 34% · personal/main
```

- **The context** is input plus cache read plus cache creation of the latest message, as the context-budget hook takes it, shown against the window and against the **soft cap** (`contextSoftCap`, `AI_CONTEXT_SOFT_CAP`). Then the model, the five-hour limit's use, and the current branch of the session's directory (git, at most half a second).
- **Colour** marks the context's share of the cap and the five-hour limit's share: green, yellow from 50%, red from 80%. `NO_COLOR` turns it off.
- **Always one line.** Before the first message the context shows `ctx —`; input that will not parse, an unbuilt dist or a missing node prints `ctx ?`. It never prints an error.
- **Other hosts:** the module is host-neutral (session JSON in, one line out); Claude Code is the only adapter today.

## annotate-proxy

Front an already-running dev server so UI work can be pointed at: passes everything through (websocket upgrades included, so hot reload survives), injects the selection overlay into HTML responses only, rewrites the Content-Security-Policy header in transit, and never modifies the project it proxies. Long-running, localhost-only.

| Field | Type | Required | Description |
|---|---|---|---|
| `alias` | string | either this… | **The normal way to start.** An alias from the launch registry (below): the entry's port becomes the target and its project the stamp — `'{"alias":"my-app"}'`. Refused beside `target` or `project`. |
| `target` | string | …or these two | Origin of the running dev server, e.g. `http://localhost:4200` |
| `project` | string | | Which project these marks belong to. Validated against the projects directory; an unknown alias is refused naming every valid one. |
| `port` | number | no | Listen port, default 7318 |

`project` is required and never guessed. The proxy fronts whatever dev server it is pointed at and a dev server does not know which project it is, so without an alias a mark arrives carrying a URL and nothing else — and gets carried to its project by hand, or not at all. Every mark saved by the session is stamped with the alias (the proxy's own, not the page's: a page can say anything), and a one-line pointer is appended to that project's `todos.md`:

```
## Marks from the browser

Pointed at in a proxied session; read one in full with `marks '{"id":"..."}'`.

- [ ] mark `cafe1234` on /checkout — this red is not our red
```

The routing is append-only and best-effort. It never rewrites or reorders the file, and a todos file that cannot be written changes nothing about the save — the mark is on disk before the routing is attempted, and the response's `routedTo` is `null` rather than the path when it did not happen.

### What the picker does in the page

While the picker is armed the page is held still: an injected stylesheet pauses CSS animations and stops transitions, and it is removed the moment the mark is saved or abandoned. A frozen frame is pickable and a moving one is luck. An app's own `!important` rule on a more specific selector still outranks it, which is the limit of doing this with a stylesheet.

Clicking offers **the whole stack** at that point, not silently the topmost element, and the confirm panel steps **up the ancestor ladder and back down** — so a click that landed on a sibling painted over the thing meant, or inside it, is corrected without re-clicking. Each step is labeled with the tag, id, classes, test id and role the stored mark already records. A point with one element under it behaves exactly as it did.

A saved mark records what was animating on the element at pick time, by name and progress. This covers CSS animations and transitions; motion driven by JavaScript is not visible from the page, and the mark says so where it renders rather than reading as "nothing was moving".

Selectors anchor on the sturdiest handle the element actually has — an id, then a test hook or another written-on-purpose attribute (`name`, `aria-label`, `role`), then an author-written class — and fall back to a structural `nth-of-type` path only when there is no handle. Every candidate is checked against the live page and refused if it names more than one element, so a duplicated id or a shared class produces an honest structural selector rather than one that resolves to somebody else. The basis used is recorded on the mark as `id`, `attribute`, `class` or `structure`, with a line on how far to trust it.

## launch-ui

**Read-only.** Print the two commands that put a project's frontend behind the annotation proxy: the dev server, then the proxy pointed at it. It prints and never executes — both are long-running processes that own a terminal and a port, and a tool that spawns them decides when they stop.

| Field | Type | Required | Description |
|---|---|---|---|
| `alias` | string | yes | Registry alias. An unknown one is refused naming every known one. |
| `proxyPort` | number | no | Proxy listen port for the printed invocation, default 7318 |

### The launch registry

`assistant/launch-registry.yaml` at the root (the old `domains/{domain}/.personal/launch-registry.yaml` is still read while the new file is absent) — one block per runnable frontend:

```yaml
my-project:
  command: npm start
  cwd: codebases/my-project
  port: 4200
my-project-admin:
  command: npm run start:admin
  cwd: codebases/my-project
  port: 4300
  project: my-project
```

| Key | Description |
|---|---|
| *(the block name)* | The alias — the lookup key, and the project stamp unless `project` says otherwise |
| `command` | The dev-server command, run as-is in `cwd` |
| `cwd` | Where to run it, relative to the repo root unless already absolute |
| `port` | The port the dev server listens on — what the proxy is pointed at |
| `project` | Optional: the project this frontend's marks belong to. One project can run several frontends — a user-facing app and an admin app — and only one block can carry the project's own name; the others declare it here. |

The proxy invocation is **derived, not stored**: a copy of the port in the file is a second place for it to be right, and so a second place for it to go wrong the day the dev server moves.

The registry is **personal data and ships with no entries**. It names one machine's checkouts, paths and ports, so what this repo carries is the mechanism, this documentation and the sample above — never an operator's registry. `.personal/` is gitignored throughout the repo, which is why the file lives there: a registry cannot reach a commit by being forgotten about. A missing registry is not an error to decode — the refusal is the setup instruction, naming the path and the shape of one entry.

## marks

Read what the operator marked in the browser — each mark rendered ready to act on (project, selector with its stated trust, ancestor path, computed styles, geometry, what was animating, note). Marks live under `assistant/annotations/` (gitignored, lingering until explicitly cleared).

| Field | Type | Required | Description |
|---|---|---|---|
| `id` | string | no | Name one mark |
| `clear` | boolean | no | Delete all marks (the only removal path) |

A mark taken before the proxy required a project renders unchanged, saying so where the project would be.

## revert-milestone

Mark a ledgered milestone reverted. **Operator-confirmed** (`approved: true`), the shape `promote` and `retire` use, because it edits the project's record of what happened rather than its working state.

| Field | Type | Required | Description |
|---|---|---|---|
| `project` | string | yes | Project name |
| `milestone` | string | yes | Milestone name (descriptive phrases are normalized to kebab-case) |
| `reason` | string | yes | Why it was reverted. Required: a bare revert records that something was undone while losing the part a later reader needs. |
| `approved` | boolean | yes | Must be `true` — operator confirmation |
| `date` | string | no | `YYYY-MM-DD`, defaults to today. Pass it when recording a revert after the fact, so the entry carries the date it happened. |

The entry gains `revertedOn` and `revertedReason` in place. Nothing is deleted, reordered, or otherwise altered — the work happened, and reverted is an outcome rather than an erasure, so an entry that was ledgered keeps everything it said. Reverting a milestone absent from `state/history.yaml` is refused: there is no record to annotate, and the message names `complete` or `sync-history` as the way to record it first.

## milestones

**Read-only.** Classify a project's milestones from file-canonical state into `active`, `completed`, and `plannedNotStarted`. Surfaces a milestone that has a plan in `plans/` but no state file yet — invisible from `meta.yaml` alone until the first `claim-task` lazily bootstraps it — so a resuming session can see it as a candidate next focus. Performs no writes and never auto-activates.

| Field | Type | Required | Description |
|---|---|---|---|
| `project` | string | yes (unless `all`) | Project name |
| `all` | boolean | no | `true` lists every project of every mounted workspace instead: `{ projects: [{ project, workspace, active, completed, readyToComplete, plannedNotStarted }] }`, `workspace` present only when workspaces are mounted. Not combined with `project` |

Output: `{ project, active: [...], completed: [...], plannedNotStarted: [...] }` (with workspaces mounted, `workspace` follows `project`). Classification: `active` = listed in `meta.yaml` `activeMilestones` or with a state file that still has incomplete tasks; `completed` = recorded in `state/history.yaml` or with a state file whose tasks are all done; `plannedNotStarted` = a plan exists with no corresponding state file.

## next-tasks

**Read-only.** The available tasks of a milestone: the same logic and the same answer as the MCP tool `get_next_tasks`, so a session with no server registered can ask what to work on next.

| Field | Type | Required | Description |
|---|---|---|---|
| `project` | string | yes | Project name |
| `milestone` | string | yes | The milestone's name (the YAML filename in `state/milestones/` without `.yaml`) or a plan name found in `plans/` |

Output: `{ success, project, milestone, totalTasks, doneTasks, availableTasks, hints, allComplete }`, each field as the `get_next_tasks` entry below describes it. Tasks that are done, superseded, blocked by hand or waiting on a task that is not done are left out. Refusals, exit 1 with the message on standard error and the code and suggestion under `details`: a missing `project` or `milestone`, a plan in the old format (`LEGACY_FORMAT`), no plan for the milestone, a plan with no tasks (`NOT_FOUND`). It writes nothing.

## sync-conv

**Read-only.** Gather the codebase data for a convention review: the same logic and the same answer as the MCP tool `sync_conventions`, described below. Capturing or pausing session or project state for resume is not this command: use **`/wrap-up`**.

| Field | Type | Required | Description |
|---|---|---|---|
| `project` | string | yes | Project name |

Output: `{ success, project, currentConventions, codebaseFingerprint }` as the `sync_conventions` entry below shows. Refusals, exit 1: a missing `project`, a project that does not exist, a project with no folder in `codebases/` (the code and suggestion under `details`). It writes nothing.

## validate

Detect cross-artifact drift across a project's spec→plan→state graph. **Read-only**: loads specs, plans, `meta.yaml`, and milestone YAMLs, runs invariants, and returns a JSON violations list. Performs no writes. Reuses `validation/schemas.ts` and deliberately does **not** re-check within-plan invariants Zod already enforces at create time.

| Field | Type | Required | Description |
|---|---|---|---|
| `project` | string | yes | Project name |
| `copy` | string | no | A project with shared pages alone: a working copy of the repository, checked in place of the clone under `codebases/` |

Invariants checked:
- Every task `implements` FR exists in the plan's referenced spec (`implements-fr-resolves`).
- Every `activeMilestones` entry in `meta.yaml` has a milestone YAML file (`active-milestone-has-file`).
- Every task id in a milestone YAML exists in that milestone's plan (`milestone-task-in-plan`).
- Every task `verify` is a runnable command, not prose (`verify-runnable`).
- A spec hasn't drifted since a plan was authored — FRs added/removed or content changed against the snapshot stamped at `create-plan` (`spec-drift-fr-added`/`spec-drift-fr-removed`/`spec-drift-content`). Plans with no snapshot are skipped.
- Every spec success criterion is met by some plan's Done When once all of that spec's plans are closed (`success-criterion-unmet`). When none of those plans has a Done When section (criteria added after the work was archived), the finding is listed under `exempted`, never dropped.
- The project's `knowledge/` directory, when it has one, is structurally sound (artifact: the repo-relative knowledge file). `knowledge-frontmatter-invalid`: the frontmatter does not parse, lacks `topic` or `title`, or its topic is not the file stem; `aliases` is not a list of strings; `sources` is not a mapping of lists; or a source path is empty, names the repository root (`.`), is absolute or leaves its repository (that path is dropped; the rest are posix-normalised, a trailing slash kept for a directory). `knowledge-section-missing`: a page lacks one of the five headings (identifier names it). `knowledge-index-missing`: pages exist but no `INDEX.md`. `knowledge-index-entry-without-page` and `knowledge-page-not-indexed`: the index and the pages disagree. `knowledge-source-missing`: a source path is not in its repository's working tree, or a directory source is not a directory (identifier `repository:path`); checked only when the working tree is on the default branch `knowledge-drift` measures against, read from the repository's `.git` files (a linked worktree's `.git` file followed), and skipped for a tree on another branch or a detached HEAD, which may predate a path (drift checks the paths at the default branch's tip instead). A checkout that cannot be read is checked as on the default branch. `knowledge-repository-missing`: a source repository is not its own git top level under `codebases/`, reported once per page and repository with its paths left unchecked. `knowledge-stamp-invalid`: a source repository without a stamp, a stamp for a repository not in `sources`, or a malformed date or sha. Files starting with an underscore are ignored, a project without `knowledge/` adds nothing, and none of these rules is withheld on archived plans. `knowledge-repository-missing` stays in the output but is not recorded as violation telemetry: it says which codebases this machine has cloned, so counting it would make `loop-metrics` differ per machine.
- A project with shared pages has both places checked, and on the shared files these findings besides, each with the line in `identifier` and message, no message quoting more than a link's path. `knowledge-shared-place` (on `project.md`): the line for shared pages is faulty, `docs/project/` holds a link, or `copy` is refused; no other knowledge check runs then. `knowledge-conflict-marker`: a line outside a code block, in a page, the index, `README.md` or a decision, begins with seven `<`, `|` or `>` followed by a space or the line's end. `knowledge-statement-twice`: a statement under Current truth or Common confusions of two shared pages, compared as `knowledge-propose` compares it; one finding for each pair of pages, at the later one by name. `knowledge-record-missing`: a relative link on a page or in the index, outside code, to what `git ls-files` does not list in the clone or copy, or out of the repository; where git cannot be asked, one finding with the identifier `links` says so. `knowledge-two-places`: a page or decision whose name stands in the workspace and in the repository, on the workspace's file. `knowledge-page-in-folder`: a file in a folder below `docs/project/knowledge/`, which is no page and which no command gives. `knowledge-left-over`: a file a cut-off `knowledge-place` left beside the one it was writing (`{name}.md.{number}.{letters}.duncan.tmp`), in the project's folder or in `docs/project/`; the next `knowledge-place` clears it and says so. Before the line is set, `docs/project/` is looked for in the repositories that the project's pages name as sources. On a shared page `knowledge-stamp-invalid` also names a stamp of the shared repository with no `code`, a malformed one or one with another number of parts than the page has sources, and a `code` under another repository. A source in the shared repository that a copy on a branch of its own lacks is `knowledge-source-missing` only when the clone, on the default branch, lacks it too. Without the line `validate` starts no process for the knowledge base; with it git is asked for the files it keeps, and whether `copy` is a working copy of the repository.

Output: `{ project, violations: [{ rule, artifact, identifier, message }], summary: { count } }`. Exit 0 with an empty array when clean.

> Task IDs (`P{phase}.{task}`) are **plan-scoped by design** — a cross-plan duplicate-ID check is intentionally excluded; it would flag every healthy multi-plan project.

### Triggers (detect mode only — fix mode is never automatic)

Detect is cheap and read-only, so it runs at several points; **none of them ever apply fixes**:

- **Session start** — run `validate` for the active project to surface inherited drift.
- **After `update-status` / `complete`** — these commands append a non-fatal `detect` summary (`{ count, violations }`) to their JSON output, since state just changed. A failure in detect never changes the host command's success.
- **`create-plan` gate** — the verify-quality predicate (`validation/verify-quality.ts`) rejects prose verifies at creation time, extending the existing Zod gate.

Scan caching is intentionally **not** implemented: scanning happens inside the CLI (outside the LLM context), so a fresh scan and a cached result return identical JSON — caching would save CPU, not tokens, and detect is already sub-second. Revisit only if a per-project scan becomes noticeably slow (e.g. invariants begin reading source files).

## review-plan

**Read-only.** The deterministic checks of a draft plan, which `/plan-review` runs first.

| Field | Type | Required | Description |
|---|---|---|---|
| `project` | string | yes | Project name |
| `plan` | string | yes | The plan's file name in `plans/` |

Returns `{ plan, findings: [{ rule, taskId?, message }], advisories, ready }`, and `posture` when the plan has a `**Posture reason**:` line, shows a sign, or stands at another level than standard. Only `findings` hold a plan back; `ready` is true when there are none, and an entry of `advisories` never changes it.

- Findings: `verify-runnable` (a task's verify or an invariant cannot fail, with the reason), `describe-not-prescribe` (code in an action), `done-when-unseen` (in a plan whose Done When says how its entries are seen, an entry with neither a command nor a look, a command that cannot fail, or a look whose `see` is vague).
- Advisories: `verify-unread` (a part of a verify the reader could not read), `verify-looks-only` (a task with a file of program code whose verify only looks for a word or a file), `one-proof-two-tasks` (two tasks in a row with the same verify where nothing else waits for the first), `done-when-vague`, `ui-done-unrendered`, `ui-work-undeclared`, `text-work-undeclared`, `contracts-first` and `posture-unreasoned` (below).
- `posture`: `{ level, from, reason?, signs }`, material for the question to the operator that changes nothing else in the answer: the posture in effect (the plan's line, else the project's in `project.md`, else `standard`), where it comes from (`plan`, `project` or `default`), the plan's reason when it has one, and every sign, `[]` when there is none.
- The signs of what a plan touches, read from the plan alone and with no model: a Contracts section (`{ kind: "contracts" }`); and, as `{ kind, task, file }`, a task's file of a data shape (`data-shape`: a file in a `migration` or `migrations` folder, a file or folder named `schema` or `schemas`, a file ending in `.sql`, `.prisma`, `.proto` or `.graphql`, a file whose name starts with `openapi` or `swagger`) or of a risky boundary (`boundary`: an environment file, a file or folder named `auth`, `secret`, `secrets`, `credential`, `credentials`, `permission`, `permissions`, `guard`, `guards`, `release` or `releases`, a file with `guard` as one of the words of its name, a file under `.github/workflows`, a file in a `deploy`, `infra`, `terraform` or `k8s` folder, a Dockerfile). A name is matched without its last ending, case ignored. A test file, a document (a file ending in `.md`, `.mdx` or `.txt`), the words of an overview or an action, and the files of a task that declares `review` or `driver` for itself are never a sign.
- `posture-unreasoned` is drawn when all three hold: the plan shows a sign, the posture in effect is `standard` or `autopilot`, and the plan has no `**Posture reason**:` line. It names the level, where it comes from and the signs (three, then the count of the rest), and says to add the reason or choose `review` or `driver`.

No finding or advisory counts the files or folders of a task.

## looks

**Read-only.** The plans built and not yet answered by the person: their looks wait.

| Field | Type | Required | Description |
|---|---|---|---|
| `project` | string | no | One project; default every project of the install |
| `startLines` | boolean | no | With `true`, the lines the start of a session prints instead of JSON: a heading and one line per plan, kept within `limit`, the plans past it counted in a last line that names this command |
| `limit` | number | no | With `startLines`, the most characters; default 1,500 |

Returns `{ waiting: [{ project, milestone, builtAt, looks }] }`, and `pages` when reviews with marks wait for the person's answer (each with `project`, `name`, `work`, `title`, `next`, `reviewed`). The lines name a waiting page by its plan or spec. The session-start hook prints the lines, and the console's page of a project shows each plan's looks under "Waiting for your look".

## history-move

Takes what happened out of a file of a project and puts it, word for word, into `history/YYYY-MM.md`.

| Field | Type | Required | Description |
|---|---|---|---|
| `project` | string | yes | The project |
| `file` | string | yes | A markdown file of the project, from its folder, outside `history/` |
| `take` | string[] | no | What to move: each a heading line or an item line as it stands, or an id `L12:1a2b3c4d` from the list; `L12-20` names those lines. A heading takes all that stands under it, an item what is indented under it |

**Without `take`** nothing is written and the answer is `{ movable, holds }`: ticked items, and sections that hold no open item, each with `id`, `line`, `first`, `characters` and `date`. `holds` are those that say "waits for", "open:" or "next:", with the words in `says`. An item or section with an open box is in neither.

**With `take`** each piece goes into the month of the date it carries (its first line, its text, or a heading above it), else of today, under a line that says from which file and on which day it was moved. The whole move is written down first, the months are written and read back, and only then is the source written without the pieces. A move that was stopped is finished by the next one; one during which the source was saved stops itself and takes nothing out. A name that fits no piece, or more than one, refuses the whole list, and nothing is moved. Where another file of the workspace links to a heading that goes, one line with that anchor and a link to the month stays in its place.

Returns `{ moved: [{ first, to }] }`; `left` names a piece that had changed since it was copied and so stayed; `alreadyDone` says the same list was moved before and the file is unchanged since; `finished` names a stopped move that was finished first.

In a project with `now.md`, `complete` uses the same move: the oldest closings leave `summary.md` until it is within its limit, and the answer names each file still over under `over`.

## room-start

**Read-only.** Prints what the start of a session gives of the projects that have a page of now (`now.md`).

| Field | Type | Required | Description |
|---|---|---|---|
| `cwd` | string | no | The folder the session was started in. Below `codebases/{project}` or the project's own folder, that project's page is printed; else the projects with a page are named |
| `limit` | number | no | The room there is for the page; without it only the page's own limit (6,000 characters, or the project's) cuts. A longer page is cut at a line and names its file |

After that, each line names a file over its size limit: `now.md` 6,000 characters, `todos.md` 12,000 and 50 open items, `summary.md` 20,000. A project's `state/meta.yaml` may set its own under `limits` (`now`, `todos`, `openItems`, `summary`), none above twice the usual. A save by a file tool that would take a file further over its limit is refused before it is written. With no project that has the page, nothing is printed.

## found-later

Record a fault found in a task that closed as proven, so the figures of a plan say how many of its proven tasks were wrong.

| Field | Type | Required | Description |
|---|---|---|---|
| `project` | string | yes | Project name |
| `milestone` | string | yes | The plan's milestone |
| `taskId` | string | one of `taskId` and `work` | The task whose proof missed it |
| `work` | string | one of `taskId` and `work` | In place of `taskId`, for work of the plan that had no task (a mend by the main session, the build of a release): one line of at most 120 characters that names the work the fault lay in |
| `by` | string | yes | Who found it: `later-task`, `second-reader`, `release-checks` or `person` |
| `missed` | string | yes | What the proof had missed, in one line of at most 300 characters, in the finder's own words |

The record, with the day, goes to the project's `state/found-later.yaml`; the same record twice is kept once. Refused for a task not in the plan's state or ledger entry, still open, or superseded. A record with `work` is kept in the same file with `work` in place of the task; it needs a plan the project knows by its state or its ledger, open or closed. Both `taskId` and `work` are refused, and so is neither, a `work` of two lines or one over the limit; each refusal says what to give. Returns `recorded` (or `recorded: false` with the reason) and `figures`: `closedAsProven`, the plan's tasks closed as proven, `foundWrong`, how many of them were found wrong, a task counted once, and `withoutTask`, the plan's records without a task, which count toward neither. The usage report's quality section gives the three figures per plan, the last in the row "found wrong later, without a task". A file from before has a task on each record and reads as before.

## activity

**Read-only.** Labeled effort figures derived live from the append-only activity event log. `claim-task`, `update-status`, and `complete` each append one anchored event (`task-claimed` / `task-status` with the new status in `meta` / `milestone-completed`) as a best-effort, non-fatal side effect — a store failure never changes a command's exit code or output. The store is JSONL at `assistant/activity/events.jsonl` (personal, gitignored; the mechanism ships, the data never does). Time is **derived at read, never stored**: sessionization clusters events into activity windows, and the clocks report over them.

| Field | Type | Required | Description |
|---|---|---|---|
| `project` | string | yes | Project anchor to report on |
| `milestone` | string | no | Restrict to one milestone |
| `task` | string | no | Restrict to one task |
| `idleGapMinutes` | number | no | Window-closing idle threshold (default 15); a query-time knob, never persisted |
| `since` / `until` | string | no | ISO timestamp bounds (inclusive) |

Output carries every figure's **basis** so nothing reads as false precision: `basis` = `{ events, windows, idleGapMinutes, corrections, malformedSkipped }`; `active` = summed activity-window durations (`totalMs`/`totalHours` plus `byProject`/`byMilestone`/`byTask`) — the effort number, with idle gaps and stale sessions contributing nothing; `elapsed` = per task, first claim to done (when it landed, not effort). Invisible work (meetings, thinking away from the tools) is declared out of scope, not silently absorbed. With no store present the command exits 0 with an explicit empty-basis result.

**The waiting clock** measures the span from the agent going quiet to the operator's next action, so effort figures can leave it out. Two host hooks emit the markers — `turn-start` on UserPromptSubmit (the operator acted) and `turn-end` on Stop (the agent went quiet), carried by `.claude/hooks/turn-marker.sh` and best-effort like every other emitter. A marker carries the session id as `ref`, so parallel sessions pair their own ends and starts, and the pseudo-project `-`, because a hook cannot know which project a session serves; markers never form or join windows and never appear as a project in any figure. Output gains two sections: `waiting` = `{ markers, intervals, totalMs, totalHours, withinWindowsMs, withinWindowsHours }` — closed waits only, since an open one has no honest duration yet, with `withinWindows` the part that fell inside the scoped windows *with nothing running*; and `attended` = `{ totalMs, totalHours }`, active minus that part — the effort number with waiting-on-operator taken out. A wait with any event strictly inside it subtracts nothing: something was running through it (a delegated implementer keeps emitting while the operator is away), and misclassifying work as dead time would falsify the record in the costlier direction. A log without markers reports zero waiting and `attended` equal to `active`.

**Corrections** (`correction` events: `meta` = `{ targetKind: 'window'|'task', target, action: 'discard'|'set', value?, reason }`) adjust derived numbers at read time without ever editing the log; later corrections supersede earlier ones for the same target. A window is targeted by its `ref` (its first event's timestamp); a task by its `project/milestone/task` key. The **`correct` command** (below) is the validated surface that issues them.

## effort-month

**Read-only.** A month's effort the way it is reported upward: the calendar's working days (weekdays minus the holidays you name) split across projects **in proportion to measured attended time** — sessionized activity with quiet waits removed — in half days, summing back to the working days exactly. Work the tools cannot see (meetings, thinking away from the keyboard) enters only as named `additions`. Every figure carries its basis, and the caveat says what it must: measured time undercounts by construction, so the operator adjusts the days before sending.

| Field | Type | Required | Description |
|---|---|---|---|
| `month` | string | yes | `YYYY-MM` |
| `holidays` | string[] | no | `YYYY-MM-DD` dates; only weekdays inside the month reduce the working days |
| `hoursPerDay` | number | no | What a day stands for when reading additions (default 8); the split itself is proportional |
| `additions` | object[] | no | `{ project, hours, reason }` — echoed on the project so the report can name them |
| `idleGapMinutes` | number | no | The sessionization threshold, as for `activity` |

Output: `weekdays`, `holidays`, `workingDays`, then `projects[]` by days descending — `attendedHours`, `manualHours`, `totalHours`, `days`, `shipped[]` (milestones completed in the month with dates and outcomes), `active[]`, `additions[]` — plus `unmeasured[]` (projects with nothing measured, listed rather than dropped) and `basis`. Rounding drift settles by largest remainder, ties to the smaller share, so the same month always splits the same way. The `/lead-report` playbook composes the narrative around these numbers.

## setup (the mandatory setup gate)

The first-run setup gate (M6, first-run-tutorial). A fresh clone ships a tracked `.ai/setup-state.yaml` marked incomplete, so the **project-workflow commands** (`init`, `create-spec`, `create-plan`, `claim-task`, `update-status`, `complete`) refuse until setup completes, failing with an error that names `/start-here`. **Every other command passes by construction** — the `setup` command itself, everything the tutorial needs (`gen-init-files`, `sync-wrappers`, `recall`, the loop commands), and all read-only commands — so the tutorial can never lock itself out. **Grandfathering:** an **absent** state file reads as complete, so pre-gate installs (including a live repo that predates the gate) are never gated; delete the file to opt out entirely.

The `setup` command inspects and advances the state via `action`:

| `action` | Effect |
|---|---|
| `status` (default) | Report `{ present, gated, completed, skipped, acts, skip?, install }`. `install` says whether the install is full or a trial, in the words of `models-status`: the first run's setup says it once, in its first act |
| `stamp` (`act`) | Record an act as completed (the `/start-here` acts call this) |
| `complete` | Flip the completed flag (the tutorial does this at the intermission) |
| `skip` (`approved:true`, `reason`, `by?`) | Approval-gated expert escape hatch; records skip provenance and completes |

The gate is deterministic and LLM-neutral; a soft gate in `agent-rules.md` + the init files routes any host LLM into `/start-here` when the state file is present and incomplete.

## timeline

**Read-only.** The per-milestone decision timeline plus the three clocks, derived live from the event log — the chronological companion to `activity`'s effort summary.

| Field | Type | Required | Description |
|---|---|---|---|
| `project` | string | yes | Project anchor |
| `milestone` / `task` | string | no | Restrict the view |
| `idleGapMinutes` | number | no | Window-closing idle threshold (default 15); query-time, never persisted |
| `since` / `until` | string | no | ISO timestamp bounds |

Output: `entries[]` (ordered `{ ts, kind, label, ref?, task?, windowRef?, detail? }` — each protocol moment labeled, associated with its activity window; unknown kinds keep their raw name), and `clocks` = `{ elapsed, active, attention }` — elapsed (claim→done per task, when it landed), active (summed windows with corrections applied, the effort number), attention (`{ agentTurns, humanSignals, byKind, humanSignalKinds }` — the agent-turn vs human-signal split, with the classification stated). `basis` carries `{ events, windows, idleGapMinutes, corrections }`. Corrections are reflected at read time; the log is never edited. Empty store → an explicit empty view.

## correct

Append one **validated, append-only** correction (decision-timeline, M5) so a derived figure is adjusted at read time without ever editing the log. The meta shape is validated first (raw `log-activity` is not); the append is best-effort/non-fatal.

| Field | Type | Required | Description |
|---|---|---|---|
| `project` | string | yes | Project anchor |
| `targetKind` | string | yes | `window` or `task` |
| `target` | string | yes | A window `ref` (its first event's timestamp) or a `project/milestone/task` key |
| `action` | string | yes | `discard` or `set` |
| `value` | number | for `set` | Milliseconds; a `set` requires it |
| `reason` | string | yes | The operator's reason (required — the human's word is on the record) |
| `milestone` / `task` | string | no | Anchors for the emitted event |

A malformed correction is rejected naming the bad field. `applyCorrections` honors the appended event at read time (later corrections supersede earlier ones for the same target).

## log-activity

Append one activity event from a control-posture protocol moment (domains/it/control-posture.md, emission map). The terminal head's explicit emitter — where the workflow commands emit ambiently, this is called at card/slice/lesson moments.

| Field | Type | Required | Description |
|---|---|---|---|
| `kind` | string | yes | One of the closed vocabulary: `task-claimed`, `task-status`, `milestone-completed`, `correction`, `card-opened`, `card-answered`, `slice-accepted`, `steer`, `take-over`, `lesson-accepted`, `plan-drift`, `routed-run`, `escalation`, `tier-change`, `turn-start`, `turn-end`, `session-handoff`, `session-resumed`. Unknown kinds are rejected at the command layer to keep the vocabulary honest. The two turn markers are the hooks' to emit (see `activity` above), and the two session kinds `checkpoint` and `resume`'s; they are in the vocabulary because it is the event store's, not because a session should log them by hand. |
| `project` | string | yes | Project anchor — always required |
| `milestone` | string | no | Milestone anchor |
| `task` | string | no | Task anchor, e.g. `P1.1` |
| `ref` | string | no | Pointer at the protocol artifact — a card id (`C2`), slice id (`S3`), or the task/slice a drift is filed against |
| `meta` | object | no | Kind-specific payload (e.g. `{ answer }` on `card-answered`) |

**`plan-drift`** (control posture) records one pre-implementation deviation from a declared contract, interface, or task action — `meta` = `{ declared, instead, why }`, `ref` at the task or slice. It is filed *before* the code exists, so drift is a reviewed artifact, not a review-time discovery.

**Model-routing kinds**: `routed-run` — `meta` = `{ skill, tier, tokens, frontierTokens, basis }`, where `basis` says how the frontier counterfactual was arrived at and is required, because a cost figure without one is a claim rather than a measurement. `escalation` — `meta` = `{ skill, from, to, check }`, exactly one tier step up, naming the check that failed; escalating from `frontier` is refused, since a run that fails there fails honestly. `tier-change` — appended by `set-model-tier` with the eval-delta citation that licensed it, so the ledger of tier moves is derivable from the log. `set-model-tier` writes the tier into the skill that wins: with workspaces mounted, an engine skill is first copied into a workspace (the one of `project`, else the default) and the copy is changed, so the engine is never written; a skill a workspace already holds is changed in place; legacy mode changes the playbook. The result's `playbook` names the file changed. The shapes are validated where `routing-report` reads them, not only where they are written: a record that does not validate is counted as unknown with the rule it broke named, and contributes to no figure.

**`card-answered` meta convention** (control posture): when answering a card, record `matchedRecommendation` and `matchedDefault` (booleans) and the decision `class` in `meta`, so the posture metrics section (below) computes acceptance and per-class rubber-stamp signals from the log alone. Events missing the flags are counted as unknown, never guessed.

**`card-opened` origin convention** (unsurfaced-decisions-audit): a retro card raised by the adversarial audit pass records `origin: audit` in the `card-opened` `meta`; a normally filed card needs no origin (absence means `filed`). The blind-spot rate in the posture section derives from this. The card schema carries the same optional `origin` field (`filed | audit`).

**Card premises + staleness** (card-staleness-guard): the card schema carries an optional `premises` list — `{ path, hash }` entries fingerprinting the files a decision depends on at filing time (`utils/hash` `contentHash`, the spec-evolution precedent). `checkCardStaleness(card, root)` (posture/staleness.ts) re-fingerprints each premise and returns `{ stale, checkable, premises: [{ path, state }], changed }` where state is `fresh | changed | missing`; a card with no premises is `checkable: false`, never assumed fresh. Pure, no writes, tolerant of missing files. A stale card triggers the warn-and-supersede flow (domains/it/control-posture.md): answer knowingly, or supersede and refile with fresh premises and a back-reference. No new commands or event kinds.

The timestamp is **stamped by the command, never accepted from the caller**. The store append is best-effort and non-fatal: a store failure still exits 0, reporting `appended: false` with a note — a broken store never breaks the session.

---

## One question, one step: find

| Field | Type | Required | Description |
|---|---|---|---|
| `question` | string | yes | The question in plain words, as asked |
| `project` | string | no | Reads that project's records and what holds for its workspace; absent reads every workspace |
| `budget` | number | no | Characters the printed answer may take, default 3000 |

Read-only, no model and no index: the files are read as they are now. It searches each project's knowledge, decisions, specs, state notes, project page, roadmap, todos, summary and research, each workspace's memory, areas, decisions and conventions, and the skills by name and description. Output, printed as compact JSON: `{ passages: [{ file, line, kind, date?, workspace?, boundary?, heading, text, shortened?, replacedBy? }] }`, best first.

- **A passage** is a numbered decision, a section, or a bullet, paragraph or table row of a long section, with the headings it stands under. A text too long for its share is cut to its first words and the stretch that holds the most of what was asked, with `shortened: true`.
- **Order.** A word weighs more the rarer it is in the records, and more in a heading or in the bold words that open a decision. Plurals, `-ing`, `-ed`, British and American spelling, and a day written in another form count as the same word. A question that names a project counts for that project's records and narrows nothing. Of passages that bear on the question about equally, a decision goes first and a newer one before an older.
- **What holds now.** A decision that a later one replaces, or that says so of itself, comes after the one that holds, with its place in `replacedBy`; the one that holds comes along when only the older one matched. `(in part)` after the place means that the later decision changed only a part. What is read is a closed list of words (`replaces decision 3`, `superseded by`, `no longer holds` and their like); a decision that is only mentioned is left as it is. A decision with a sentence saying that the very thing asked for no longer holds goes first.
- **Duncan's own working.** A question about Duncan itself is answered from the engine's rules (kind `rule`, from `domains/it/agent-rules.md`) and guides (kind `guide`, from `docs/guides/`) beside the records. A question that names neither Duncan nor one of its things, commands or skills gets a text of Duncan (these and its skills) only where the text's own title holds at least half of what was asked; rules and guides then come after the records, and only when they also hold most of it.
- **Shared pages.** For a project with the line `**Shared pages**`, its pages and decisions are read from `docs/project/` of that repository's clone, then from the workspace under other names. Those passages have `shared: true`, and every passage from the project's workspace folder has `own: true`. A shared page whose code has moved on has `moved`: one sentence that names the sources and the day of the newest step that changed them, or says why it could not be told. The order of the passages does not change by it, and the budget counts the new fields. `notes` says where the shared part of a project is not here (a repository not cloned, a folder not there yet) or that its line is at fault, in which case its pages and decisions are left out; with `project` a fault is an error. A project without the line is answered as before.
- **Nothing found.** When no passage bears on the question the answer says so in `message` and gives the files and folders to look in as `lookIn`; it does not fill up with weak hits. Where no record could answer because there is none yet, it says so and names no folder. Where texts of Duncan were held back, the sentence says so and that naming Duncan asks for them.

**With a message.** On Claude Code the hook `recall-graph.sh` looks for a message of the person's that asks something, or names a project or a topic, and gives up to two passages in at most 900 characters, only when they match strongly. State notes, specs, todos, summaries and research are not given this way; `find` still reads them. It is silent for a notice of a finished job, a permission text, a command, a text pasted by the host and a question about the work in hand, and it gives no passage twice in a conversation before a compaction. A passage of a project with shared pages is marked `shared` or `own`, and carries the sentence of `moved`. When it fails it says nothing.

## Knowledge graph: refresh-graph / query-graph

The repo's derived, regenerable index. `refresh-graph` re-derives it from the repo's structured sources (no args; `dryRun?`, `force?`) and no-ops when nothing drifted. `query-graph` answers a question from the index — ranked, temporal, honest no-match:

| Field | Type | Required | Description |
|---|---|---|---|
| `question` | string | yes | The question, verbatim |
| `hops` | number | no | Walk depth from the seeds |
| `topK` | number | no | Facts shown (rank-then-truncate) |
| `asOf` | string | no | Answer as of a past date |

**Knowledge topics.** A project with shared pages gives the graph the pages and decisions of `docs/project/` in its repository's clone, and the workspace's own under other names; a line at fault leaves both out. Each project's `knowledge/` is a source: every page (underscore files aside) is a `topic` entity named `{project}/{topic}`, described by its `INDEX.md` one-line answer (else its first Current truth statement), titled with the page title, sourced to the page path and dated by its oldest verified stamp. Its aliases are the topic name, the title and every frontmatter alias. Each source path is a `codepath` entity named `{repository}:{path}` (`shop/shop-api:src/auth/`), one per distinct path, so pages describing the same file meet at one node. A codepath's identity is its name exactly as written, case and the split between repository and path included, with only a trailing slash dropped (`src/auth` and `src/auth/` are one node; `src/Auth.ts` and `src/auth.ts` are two). Two predicates join a topic to them: `describes` (topic to codepath, dated by that repository's stamp) and `cites` (topic to a spec or decision of the same project its Why section links to). A third, `connects` (topic to another project), stands for each connection of the page whose project is there and may be told, dated as the topic is; the words are not in the graph, and a name no project has makes no node. A workspace's boundary counts as a source: changing it makes the next refresh build the graph anew. A Why link cites only when, resolved relative to the page in the case it is written in, it lands on the file that spec or decision was read from. A relative Why link that does not, and a page whose frontmatter will not parse, are counted skips with the reason; a web link (any URL scheme, or `//host`) is neither cited nor skipped. A page edit is source drift like any other. **Schema change.** The entities table gains a nullable `title` column, set for topics only. An index built before it gains the column in place on its next write (`refresh-graph`, which also rewrites every row), never on a read: `query-graph` and metrics capture leave the file as they found it, and a topic read from an index without the column renders its qualified name (`shop/roles`) where the title would go. After porting, the first `refresh-graph` adds the column.

**Topic lines.** When the question names a topic (by name, title or alias), that topic leads the seeds and the answer opens with one line per matched topic, at most two, the longer match first: `{title}: {answer} ({page path}, verified {date})`, or `unverified`. An answer longer than 280 characters is cut there and ends in `…`. Identical questions give identical bytes. The engine still holds the hook that gave the graph's facts with every prompt (`graph/hook.ts`), rendered by the same function, but no shipped hook calls it: `find` answers messages now. In it the topic lines count against the same 3,000-byte bound and displace the lowest-ranked facts (stated in the withheld-facts note), and a matched topic is injected even when no fact connects to it. If two topic lines and no facts still exceed the bound, the hook drops to one topic line, then to none, where it needs at least one fact as before. **The hook's topic gate.** A topic seeds the hook only when the prompt also names the topic's project (seeds the project entity), or names the topic by its full title or by an alias or name of more than one word. A single-word alias alone ("roles" in a prompt about another project) contributes nothing to the hook: no topic line and no facts through the topic. `query-graph` is not gated. A question whose seeds are not within the hop limit of a topic renders exactly as before.

`query-graph` prints text, never JSON. The command also appends each question it answers (verbatim, with match counts) to the personal questions store at `assistant/activity/questions.jsonl` — best-effort, after the answer renders, so a store failure never touches the answer. The session-start hook and the eval surfaces reach the graph library directly and write nothing — the sweep's zero-telemetry property is asserted in the suite.

## What a subagent is handed: brief

| Field | Type | Required | Description |
|---|---|---|---|
| `task` | string | one of the two forms | The task in words |
| `project`, `plan`, `taskId` | string | the other form | A task of a plan, `plan` with or without its date; `project` may also go with `task` |
| `role` | string | no | A persona by name. Absent: the task's `owner` when a persona has that name, else `doc-assistant` for a task that writes a text and `implementer` for any other |

Read-only, no model. Prints the text to hand over, at most 6,000 characters: the role's brief (a workspace's own persona before the shipped one), the task with its files and what it carries out of the spec, up to four facts and three skills that bear on it, the conventions to read, the guide on writing for a task that writes a text (`textWork: text`, or words that say so), the proof, and that the subagent starts no agents. What is cut names the file with the rest.

Facts are decisions, knowledge, memory, conventions and areas of the project and its workspace, weighed by `find`; one that holds less than half of the task's words, or not in its title, is not given, and neither is one that was replaced. With no fact or skill that bears on the task the text has no part for them.

`claim-task` gives the same to the agent that does the task itself, as `bearsOn: { facts, skills }`, each one line with its place, in at most 1,500 characters; without any the answer has no such field.

## Knowledge base: knowledge-scaffold / knowledge-search / knowledge-drift / knowledge-gaps / knowledge-propose

A project's optional `knowledge/` directory holds a one-screen `INDEX.md` and one page per topic (`{topic}.md`) with fixed frontmatter (`topic`, `title`, `aliases`, `sources` per repository key, `verified` per repository key with `date` and `commit`) and five sections (Current truth, Where in code, Why, Common confusions, Changes). The format is in `docs/guides/knowledge-base.md`; the steward's playbook (`domains/it/playbooks/knowledge/SKILL.md`) asks and maintains on top of these commands. None runs a model. Files starting with an underscore are not pages, and a project without `knowledge/` gives empty results, never an error.

**Shared pages.** A line `**Shared pages**: {repository}` in a project's `project.md`, the repository being its folder under `codebases/`, puts the project's pages and decisions into `docs/project/` of that repository: `README.md`, `knowledge/` and `decisions/`. Every command above then reads the shared ones first and the workspace's own after them; a topic in both places is the shared one. Where the repository is not cloned or has no such folder, a reading gives the workspace's part and says so under `notes`. A line that stands twice, is empty or names a folder outside `codebases/` is a fault that each command says, and so is a link among `docs/`, `docs/project/` and the files in it. Without the line nothing changes.

**Carrying (`knowledge-place`).** What a developer does with it on the first day is in `docs/guides/shared-pages.md`. `project`, and `to` as `repository` or `workspace`. It works out what would be done, saves it as a proposal and answers as `proposal-save` does; `keep` works it out again, refuses when a file, the line or the copy changed, and does it. Nothing is staged, committed or deleted.

- **To the repository:** `repository` (its folder under `codebases/`), optional `copy`, and `topics` and `decisions`, each a list or `"all"`; with neither only the line is set, which is the second developer's whole step. The question names the readers, each page's statements, each decision by file, title and length, the lines of the index, the lines with a word of `.ai/deny-list.yaml`, the repository's folder name that every developer's clone has to bear, and what is laid aside. A page gets `code` from its sources at the commit of its own stamp; where that commit cannot be used it goes without and is not checked until proposed again. Refused, by file and line: what the question would not show, `connects`, a link or source that would lead outside, the form of a secret, a decision (a `README.md` among them) whose text or file name holds a character nobody sees, and a name in the repository with another text (the same text is passed over). What a reader of a shown decision would not see is let through, since it can be meant: the question names it by file and line and shows its text, shortened after 200 characters and said so. That is HTML comments, fields at the top, link definitions nothing uses, titles of links, and elements hidden by an attribute or their style; other ways of hiding are not found. Also refused: anything in the project's `knowledge/` or `decisions/` that is no plain file, a link among them. A word of the list is looked for in the file names that go and in a new `README.md` too, whose text the question shows. What went is laid aside in `knowledge/_carried/{date}/` and `decisions/_carried/{date}/`.
- **Back:** optional `copy`. Pages, index and decisions are copied into the project's folder and the line is taken out; the repository is not touched. A file there with another text stops it. It is refused while the default branch, as last fetched, holds a page, index or decision that the copy lacks or has otherwise, and names them; `asItIs: true` takes the copy as it is, and the question then says what stays behind. No network is asked, so pull first. Where the repository is not cloned or has no `docs/project/`, `withoutPages: true` takes only the line out.
- **Order:** new files, the line, then laying aside. A failed write puts everything back. A run cut off by force leaves either the workspace's pages counting as before, or names in both places, which `validate` says; the same command finishes it.

### knowledge-propose

| Field | Type | Required | Description |
|---|---|---|---|
| `project` | string | yes | Project name; a project that does not exist is refused |
| `pages` | object[] | no | One object a page, below. Absent: the answer is `{ project, lacks: [{ topic, from }] }`, up to five topics that no page covers, from the project's newest decisions |
| `leaveOut` | string[] | no | Topics of `pages` to leave out of the proposal |
| `about` | string | no | The opening paragraph of an index that is not there yet |
| `copy` | string | no | Shared pages alone: a folder inside the install that is the top of a working copy of the repository, read and written in place of the clone under `codebases/`. Also taken by `knowledge-drift` and `validate`. Refused for another repository, a folder within a copy, or a project without shared pages |

A page takes `topic` (kebab-case), `answer` (the one line of the index, required for a new page), `facts` (at least one for a new page) and, as wanted, `title`, `aliases`, `confusions`, `remove` (statements of the page that no longer hold), `changed` (the line of its log) and `connects`. `connects?: [{ project, how }]` names the other projects the topic is connected to; when given it takes the place of the list that stands, so an empty list takes the field away, and when absent what stands stays. A list that `validate` would report on is refused, without naming a project that may not be told; a connection the list takes out that is told nowhere stands in the proposal's text as the number of its entry, with neither name nor words. A fact or a confusion is `{ says, source, replaces? }`: `source` is `{repository}:{path}`, with a symbol of the file after a space if wanted, or a record of the project such as `decisions/2026-03-04-shop.md`; `replaces` names the statement of the page it takes the place of. What is not named on a page that exists stays as it is, and a page given with its topic alone is stamped as checked.

Writes nothing into the knowledge base. It makes each page in its form, with the source after the statement, the links, the paths and the stamps (today and the tip of each repository's default branch), and saves all pages and the index as one proposal. Refused, each with the page's name: a source that does not exist or lies outside the project, a file of the secrets list as a source, a text with the form of a secret, a statement that stands on another page or twice, and a proposal longer than one question holds (9,000 characters). Output as of `proposal-save`: `{ name, mark, text, keep }`. `keep` writes every page after the person's yes, and refuses when a file changed since; when one cannot be written, none is.

**For shared pages** the proposal writes into `docs/project/knowledge/` of the copy or the clone and nowhere else, and only the pages and the index. A new index bears the repository's name. A page is stamped with the newest commit the copy and the default branch have in common. For the shared repository the stamp has a third field, `code`, the fingerprint: for each source, in the order of the page's list, the first 12 signs of git's own name for what the file or folder holds, joined by hyphens on one line. It is read from the copy as git would commit it whole at that moment, staged, unstaged and new files counted and ignored ones not; git keeps the objects, and no index or branch is touched. Where git cannot give the names, nothing is proposed or kept. A proposal replaces that stamp whole, so a page whose fingerprint is missing, malformed or does not fit its sources is mended by proposing it again. The answer names under `notAsDefaultBranch` the sources that are not as the default branch's tip has them; it stands beside the question and is not saved with the proposal. A source can have no fingerprint when the copy does not hold it, when git ignores it, when it is a link or a repository inside this one, when it is, holds or lies in `docs/project/`, when it is or holds a file git was told to take as unchanged or to leave out of the folder, or one under a filter that Duncan's git does not obey there. It has none either when it is a folder that holds a repository git does not ignore, or when a file of it on the disk is not what git would commit, as after an edit in a sparse checkout or one that git did not notice: each file is read again, with its line ends and filters. Named by the proposal, such a source is refused with the reason. Standing on the page, it counts as gone, also when the default branch still has it: it leaves the page with its line under Where in code, and a statement that rests on it has to be replaced or removed first. A mark or a filter takes no source off a page: the refusal says what to change in the copy. Whether a line or a statement is of a source is told on a shared page by the whole path. Only shared pages are changed, and only they are asked whether a statement stands twice. Refused, each with the page's name: a repository that is not cloned; a topic that stands only in the workspace; a source that is a record outside `docs/project/decisions/`; a link to anything but a web address, a file of the repository or of `docs/project/`; `connects`; and whatever a page's text holds that the question does not show, such as a comment, a further section or field, loose lines or a character nobody sees, by line. A repository named by another spelling of its folder is taken and written plainly; the shared repository under another name, that of a link or of a working copy, is refused. A page and the index are written only as what the question shows gives them again, and a file named twice is refused. The question says first where the pages go and who reads them, then shows each page with its other names, sources (those of the shared repository each with its part of the fingerprint) and the statements that stay, every line of the index that comes, and the lines on which a word of `.ai/deny-list.yaml` was found, by page, line and pattern name, or that there is no list. `keep` works out the place from the line and the copy again, reads each page as the proposal does and refuses one with any fault, reads the sources again and refuses when the fingerprint is another than the proposal's, makes the question again from the files and refuses when either differs.

### knowledge-scaffold

| Field | Type | Required | Description |
|---|---|---|---|
| `project` | string | yes | Project name; a project that does not exist is refused |
| `topics` | string[] | no | Kebab-case topic names; a name that is not kebab-case is refused, naming it, before anything is written |

Creates `knowledge/INDEX.md` (title, a placeholder paragraph and Stack line, an empty Topics heading) and `knowledge/_template.md` (the frontmatter keys and the five headings, each with a comment saying what belongs there) when absent, and one page per named topic from the template with its frontmatter filled, plus an index bullet for each page it created. A project with shared pages is refused: its pages are written with `knowledge-propose`. Never overwrites a file: an existing page is reported as kept, and the only change to an existing file is the index bullets for pages this run created, added at the end of the Topics section. A second identical run creates nothing. Output: `{ project, created, kept, updated }`, repo-relative paths.

### knowledge-search

| Field | Type | Required | Description |
|---|---|---|---|
| `query` | string | yes | The question, as asked |
| `project` | string | no | Absent searches every project with a `knowledge/` directory |
| `limit` | number | no | Hits returned, default 3 |
| `budget` | number | no | Characters the printed result may take, default 1500 |

Read-only. Matching folds case, accents and plurals and ignores words shorter than three letters and common stop words. An alias or title phrase found in the question outranks words shared with the topic, title or aliases, which outrank words shared with the page's statements and its Where in code bullets (ranking only: Where in code is never returned as a line). An unknown project, a path-like name included, returns empty `hits` and `projects`. Output, printed as compact JSON: `{ query, projects, hits: [{ project, topic, title, page, verified, score, lines: [{ section, text }] }], truncated }`. For a project with shared pages a hit has `shared` or `own`, and a shared page whose code has moved on has `moved`, the sentence `find` gives. A hit also has `connects?: [{ project, how }]`, the connected projects of the page that may be told, absent when there is none; the name of one counts for ranking like the words of a statement. `verified` is the oldest date across the page's stamps, or `unverified`; `lines` are at most three Current truth or Common confusions statements, most query words first, or the page's first Current truth statement when only its name matched. Hits order by score, then project, then topic, so the same query over the same tree prints identical bytes. When the printed result (query, projects and hits) exceeds the budget, this is left out in turn until it fits, and `truncated` is true: every connection but the first two of the top hit, from the last; the other hits' lines, lowest hit first; the other hits, lowest first; the two connections of the top hit; the top hit's lines. The top hit is always kept with its page path, so only a query or project list longer than the budget on its own leaves the output over it.

### knowledge-drift

| Field | Type | Required | Description |
|---|---|---|---|
| `project` | string | yes | Project name |
| `copy` | string | no | Shared pages alone: the working copy whose pages are judged and whose code is compared with them, as under `knowledge-propose` |

Changes no file, index or branch: runs git read commands (`rev-parse`, `cat-file`, `merge-base`, `log`, `rev-list`, and for shared pages `ls-tree`) without a shell in each source repository, with `GIT_DIR`, `GIT_WORK_TREE` and `GIT_INDEX_FILE` dropped from git's environment. Without `copy` it writes nothing. With `copy`, for shared pages, it reads the copy's files as git would commit them: it also runs `ls-files`, `check-attr`, `check-ignore`, `add` and `write-tree` on an index of its own in a temporary folder, which leaves objects in git's store. Each repository is measured at its default branch, whatever is checked out: the branch `origin/HEAD` points to when set, else a local `main`, else `master`, else `HEAD` as a last resort; `ref` names the one used and `head` is its tip. For each page, each repository it lists is `fresh` (stamped at that tip, or no commit since the stamp touched the page's paths, and every path present at the tip), `stale` (commits since the stamp touched them, or a source path the tip does not hold, listed in `missingSources`; a directory source must be a directory there), `missing-repository` (no git top level with a commit at `codebases/{key}`), or `unknown-commit` (no stamp, a stamp naming no commit, or a stamp the default branch does not contain, such as a feature branch's head); the last two carry a `reason`. A page is `stale` when any repository is or lists `missingSources` (an `unknown-commit` repository keeps its status and reason), `unverifiable` when none is stale and any is missing or unknown, `untracked` with no sources, `fresh` otherwise. Output: `{ project, pages: [{ topic, page, status, repositories: [{ repository, verifiedCommit, ref, head, status, reason?, commits?, commitCount?, missingSources?, changedSources?, changedInCopy? }] }], summary: { fresh, stale, untracked, unverifiable } }`; a stale repository lists the newest ten commits (`sha`, `date`, `subject`, `files` among the page's paths) and the total in `commitCount`. A directory source catches any file under it. File names are read NUL-separated, so quotes, tabs and newlines in a name come back as written. A merge is listed only when it differs on the page's paths from every parent (one that took a side whole is skipped and that side's commits are listed); its `files` are those it changed relative to its first parent. Needs git 2.31 or later (`--diff-merges`). Only committed history moves a status, but for a shared page asked about with `copy`. Exit 0 whatever the pages' status; exit 1 only for a missing project.

For a project with shared pages, a shared page is judged in the repository it lies in by the fingerprint of its sources and by no commit: it is `fresh` while each source is what the fingerprint names, however that code came there, merged, squashed, replayed or moved by hand. Without `copy` each source is read at the default branch's tip. With `copy`, each source, and the page itself, is what a merge of the copy into the default branch would give by git's plainest rule, from the newest commit they have in common: the side that alone changed it, or both when they are the same. A source changed on both sides and not the same is `stale`; a page changed on both sides is the copy's. The pages listed are those the copy holds. Renames are not followed. A source that is there on neither side is listed as missing; without `copy`, one that the clone's `HEAD` holds is not. A page without a fingerprint, with a malformed one, one that does not fit its sources, or a malformed date or commit, is never fresh: the entry is `unknown-commit` with the reason, as it is where git cannot be asked and, with `copy`, for a source under a mark or a filter as above, or with a file on the disk that git would not commit as it is. The entry's `changedSources` names each source that is not as the page has it, and with `copy`, `changedInCopy` those of them that the copy itself changed since the common commit. `commits` holds the steps of the default branch along first parents, after the stamped commit, that changed a source of `changedSources` since it last stood as the page has it, and all of them when it never did; there are none where the stamped commit is not on the branch, or where the difference lies in the copy alone, and the status is the same. Code of a second repository on the page is judged by its commit, as on every page.

### knowledge-gaps

| Field | Type | Required | Description |
|---|---|---|---|
| `project` | string | no | One project's gaps |
| `since` | string | no | YYYY-MM-DD; gaps recorded on or after it |

Read-only over the questions store. An open gap is a record with a project and `gap: true`, `sourceKind` code or none, or `quality` unanswered, that no later record of the same project closes by naming its `ts` in `closesGap`. Output: `{ store, total, projects: [{ project, count, gaps: [{ ts, question, sourceKind?, quality?, note? }] }], skipped }`, projects in name order. A missing store lists nothing, exit 0.

## snapshot-metrics

Append one dated record of the repo's metric sources to the tracked series at `assistant/metrics/snapshots.jsonl` — the longitudinal store future feature decisions measure against (the mechanism ships; the accumulated series is each install's own). Nine sources, each read in isolation: the eval corpus (run live), the questions store, the knowledge-graph index, test-case count (the suite's figure in the engine folder's `release.yaml` when it has one, else counted over the engine folder's source tests, and named missing when it has neither), portfolio validate totals, cumulative sessionized effort, routing events, ledgered milestones per project, and the usage block from the agent events. A source that cannot be read is named in the record's `missing` list and costs no other section.

| Field | Type | Required | Description |
|---|---|---|---|
| `trigger` | string | no | `on-demand` (default), `complete`, or `wrap-up` — the approved capture cadence; completions also capture automatically, never blocking the completion |
| `backfill` | boolean | no | Derive history instead of capturing: one record per recorded eval baseline (its corpus totals + cumulative ledger milestones at its date), idempotent by baseline id, everything unmeasured named `missing`. Nothing is interpolated. |

**The usage block** (schema version 2; version-1 records still read). Before capturing, the command runs the incremental `import-transcripts`, as `usage-report` does, then records `usage`: `{ window: { since, until }, figures, totals, import: { eventsWritten, durationMs } }`. `figures` are the context governor's baseline figures (the `usage-report` **context** section) over the seven days ending at the capture, each with its basis; `totals` are cumulative over every stored event — `turns`, `contextSum`, `above400kContextSum`, `imageTokens`, `mainTokens`, `subagentTokens`, `unattributedTokens` — so any two snapshots difference cleanly, except `unattributedTokens`, which is read under the attribution rule in force at each capture, so a difference between a snapshot from before the kept-project rule and one from after it does not measure usage; `import` states what the import it ran wrote and how long it took. An unreadable transcript root or agent-event store puts `usage` in `missing` and costs no other source. The capture a `complete` makes runs no import and reads the store as the last import left it (no `import` field). Backfilled records carry no usage block. Once the operator drops `snapshot:usage` (`review-data-point`), the block is no longer captured, and not named missing.

## import-transcripts

Import what is new in the host's session transcripts into the agent-event store: one event per tool call (tool, target, the issuing message's tokens and context size, images read, the estimated size of its result, duration, ok or error), one per API message that issued no call, and session and subagent start and end records. Claude Code is the only host with an importer; it reads every directory under `~/.claude/projects`, each session's main file and its `subagents/agent-*.jsonl`.

**On demand only.** No hook runs it, so a session does no work for metrics: run it by hand, or let a report run it before it reads. It is read-only over the transcripts and writes only the store at `assistant/metrics/agent-events/` (one JSONL file per month, personal and gitignored) and its cursor beside it, `import-cursor.json`.

**Incremental and idempotent.** The cursor records each transcript's size, modification time and the byte offset read to, so unchanged files are not opened and grown ones are read from where the last run stopped. Every event carries the host's dedup keys (message id, tool-use id), and events the store already holds are dropped before appending, so a second run, a lost cursor or a rewritten file never writes an event twice. One API message is written by the host as several records repeating the same usage; its tokens are counted once, on its first tool call.

**Shell commands are never stored in full**: only the head (the first segment's program and first subcommand, past any leading `cd` hop, assignment or subshell, plus the script name of `npm run` and the like; a workflow CLI call keeps its command name) and a hash of the full text. Workflow CLI calls also keep the project, milestone, task, status and handoff id (a string `handoff`, as `resume` names it) from their JSON argument, single-quoted, double-quoted with escaped quotes, or echoed into the call on stdin; an argument built from a variable keeps only the command name.

**Tool results are measured, never kept**: each call records `resultTokens`, its result's text length divided by four plus the image estimate when it returned images (`resultTokensBasis: "estimated"`). The schema is version 4 (version 4 added the workflow call's `handoff`); events written by earlier versions lack the later fields, so rebuild the store (delete it with its cursor and re-import) to measure them.

**Attribution by handoff.** A session whose `resume` names a handoff id the activity log recorded takes that handoff's project, milestone and task from its first event, with basis `handoff` (beside `claim`, `inherited`, `path`, `kept`, `opening` and `unattributed`), until a claim of its own takes over; resuming again follows the latest. The session that handed off is the one whose `checkpoint` call for that milestone is the latest at or before the handoff, and the pair is returned as a session link. A resume naming an unknown id attributes nothing and is reported with the rejected claims (`unknown-handoff`).

**A session keeps its project.** Attribution is read from the events when a report runs, never stored. Outside a claim, a session keeps the project last named in it: a successful workflow call of any command that carries a project the instance knows sets it (a failed call, an unknown name, or a claim or resume the result rejects sets nothing), and a path under a project's folder or codebase sets it only while no workflow call has. A claimed, handed-off or inherited project holds while its task is open; once no task is open, a workflow call that names another project moves the session to that one (basis `kept`, no milestone or task) until it claims again, and a path never does. Precedence for one event: a believed claim or handoff first, then the event's own path (for that event only, whatever is kept), then the kept project (basis `kept`), then the opening project (basis `opening`). The events a session records before anything in it names a project take the first project it names, as `opening`. A subagent spawned outside a task starts from its parent's kept project, or from the parent's opening project when the parent had named nothing yet, until it names or claims something itself. `kept` and `opening` carry the project only, never a milestone or task. A session in which nothing ever names a project stays unattributed, and so do its tokens.

**How far back it reaches is the host's decision.** Claude Code deletes transcripts older than its `cleanupPeriodDays` setting (in `~/.claude/settings.json`), and what it deleted before the first import is gone. The result states, per transcript directory, the window the remaining files cover, and for sessions the cursor knew that have since been deleted, the gap they leave (`pruned`); events already imported are never removed.

| Field | Type | Required | Description |
|---|---|---|---|
| `dir` | string | no | One transcript directory, by name under the root or as an absolute path; default every directory |
| `dryRun` | boolean | no | Read and count everything, write neither events nor cursor |
| `since` | string | no | ISO date or timestamp: import only events at or after it. A windowed pass reads its files whole and leaves the cursor untouched |

Returns `filesRead`, `filesUnchanged`, `eventsWritten` (on a dry run, the events that would be), `duplicatesDropped`, `messagesDeduplicated`, `linesSkipped`, `coverage[]` and `pruned[]` (each `{ dir, files, earliest, latest }`), `unreadable[]` (`{ path, reason }` for a directory or file that could not be read; never fatal), `failedMonths`, and `durationMs`.

## usage-report

Where agent work goes, read from the agent-event store: which files and commands cost the most, what every session re-learns, what a milestone cost by task and phase, and what the workflow's quality signals say about it.

**Run on demand by the operator.** No hook runs it and nothing injects it into a session, so collecting stays free of AI tokens. An agent reads a report only when the operator asks for one. Every section is capped at `limit` rows (per project where a section groups by project) and states how many rows the cap cut, so reading a report costs a bounded number of tokens.

**Imports first.** Before reading, it runs the incremental `import-transcripts` over every transcript directory and reports how long that took (`import.durationMs`), so the cost of keeping the store fresh stays visible. `noImport: true` skips it and reads the store as it is. Otherwise read-only: it reads only the store's month files its window reaches, attributes events to project, milestone and task at read time (see `import-transcripts`), then applies the filters.

**Every figure carries its basis**: `measured` (tokens and context size the host reported per message), `estimated` (result sizes, at about four characters a token, and image tokens) or `unmeasured` (nothing recorded it; reported as such, never as zero).

| Field | Type | Required | Description |
|---|---|---|---|
| `project` | string | no | Only events attributed to this project |
| `milestone` | string | no | Only events attributed to this milestone |
| `task` | string | no | Only events attributed to this task id |
| `since` | string | no | ISO date or timestamp, inclusive |
| `sinceDays` | number | no | The last this many days, counted back from now; for a standing job, where a date would go stale. Not with `since` |
| `until` | string | no | ISO date or timestamp, exclusive |
| `section` | string | no | One of `hotspots`, `rediscovery`, `cost`, `images`, `subagents`, `steps`, `quality`, `context`, `hours`, `review`; default all |
| `limit` | number | no | Rows per section, per group where the section groups; default 10 |
| `format` | string | no | `json` (default) or `text`, the same content as short tables |
| `noImport` | boolean | no | Skip the import and read the store as it is |

An unknown option or a bad value is refused with an error naming the option.

Sections:

- **hotspots**: files read most, ranked by estimated result tokens, with reads, sessions and re-reads within one session; playbooks and rule files (agent-rules, conventions, CLAUDE, AGENTS, GEMINI) listed as their own group.
- **rediscovery**: shell commands repeated across sessions, by command hash and shown by head only, ranked by sessions times result tokens; and files read in the first ten calls of three or more sessions.
- **cost**: measured tokens per project, milestone, task, phase, basis and workflow command, each with its share of the filtered total; time in a milestone with no task open is its own row. The `basis` rows list, per project, the tokens attributed by `claim`, `inherited`, `handoff`, `path`, `kept` and `opening`, so a reader sees how much of a project's total rests on a kept or opening project and not on a claim, handoff or path. Two notes state the share of the window's tokens with no project and the share that is kept or opening.
- **images**: image count and estimated image tokens per project and milestone, and their share of all input.
- **subagents**: tokens in subagent sessions per token in their parent sessions, per milestone and overall, with the subagent count.
- **steps**: context size at each workflow call (claim-task, update-status, complete and the rest), median and maximum per command.
- **quality**: corrections and take-overs (activity log), superseded tasks and milestones (ledger and milestone state), reopened tasks, gate failures (test, build and check commands that failed) and annotation marks, each naming its source.
- **context**: the context governor's baseline figures, one row each with its basis — main-session turns, mean context per turn, the share of context spent on turns above 400k (a turn exactly at 400,000 is not above), the first turn's context per main session (min, median at index floor(n/2) of the sorted list, max), image tokens, the subagent multiplier (subagent tokens per token of every main session) and the unattributed share (over the window before the project, milestone and task filters). A turn is one API message of a main session; subagent turns never enter the three governor figures. A window with no main-session turns reports them unmeasured.
- **hours**: agent hours and attended hours per project, measured from the stored events (no model call, no new capture). A stretch of work is two events of one session no more than 15 minutes apart, and it counts for the project of the event that closes it, by the attribution rule above. Agent hours count every session, subagents included; attended hours count the main sessions only, where a reply within 15 minutes keeps the stretch going. Time that sessions cover together counts once, per project and in the total row. Rows carry the number of main sessions. The window and every filter apply, and a stretch is never cut at an event a filter leaves out. It cannot see work away from the tools, nor a pause of more than 15 minutes between two events. The turn markers of the activity log are not read: a late stray stop can stretch one turn over days.
- **review**: the data points due for review (see `review-data-point`) and not dropped — each with name, owner, introduced and review date, and a use figure: for a record field, the share of the window's events carrying it; for an event kind, the share of events of that kind; for a section or the snapshot usage block, how many `usage-report` or `snapshot-metrics` calls the agent events show in the window. Least used first; says so in one note when nothing is due.

Returns `{ coverage: { window, files, monthFiles, events, skipped }, import: { ran, eventsWritten, durationMs, pruned?, unreadable? }, filters, sections: { [name]: { rows, cut, basis, notes, groupBy? } } }`. `coverage.files` counts the transcript files whose records reach into the window; `import.pruned` names history the host has deleted since an earlier import.

## review-data-point

Record the operator's keep or drop of a data point. Every measured data point is in the registry (`mcp-server/src/metrics/data-points.ts`) with the date it arrived and a review date 60 days later: each agent-event field by name, each event kind as `kind:<name>`, each `usage-report` section as `section:<name>`, and the snapshot usage block as `snapshot:usage`. The `usage-report` **review** section lists those due, with their use; the reflect playbook offers them to the operator and records each answer here.

Decisions are appended, one JSON line each, to `assistant/metrics/data-point-reviews.jsonl` — tracked, like the snapshot series, because they are operator records. The latest decision per name wins (by date, then by order appended), so a later keep undoes a drop. **keep** moves the next review to the decision's date plus 60 days. **drop** takes the data point out of capture and reports from then on: the importer leaves a dropped field off new events and writes no event of a dropped kind, `usage-report` does not compute a dropped section and reports it dropped, a section resting on a dropped field reports its figures unmeasured with a note naming the field, and `snapshot-metrics` stops recording a dropped usage block. Stored events are never rewritten; older ones that carry a dropped field read as before.

| Field | Type | Required | Description |
|---|---|---|---|
| `name` | string | yes | A registered data point; any other name is refused |
| `decision` | string | yes | `keep` or `drop`. Fields every event needs (`v`, `kind`, `host`, `sessionId`, `ts`, and the per-kind keys `tool`, `toolUseId`, `messageId`) cannot be dropped; the refusal names the field |
| `reason` | string | no | Why, in the operator's words |
| `date` | string | no | YYYY-MM-DD; default today |

Returns `{ review, store, state, nextReview }`, the state (`due`, `not-due`, `dropped`) as of the decision's date. A malformed line in the store is skipped, never fatal.

# Part 1b — Self-improving loop commands

The loop lets the repo improve with use — new skills, skill patches, profile/memory facts, conventions — **operator-approved at every step (confirm-before-persist); nothing self-modifies silently.** These commands are loop-internal: the `/wrap-up` and `/reflect` skills invoke them. Telemetry is a scoped `node:sqlite` store at `assistant/self-improving/telemetry.db` (personal, gitignored, created on first write; needs Node 22.13 or later; an older one gets the error `This command needs Node 22.13 or later, and this is Node {version}.`). Full contracts and the data model live in `src/self-improving/README.md`.

| Command | Purpose | Key fields | Writes? |
|---|---|---|---|
| `propose` | Evaluate a batch of candidate proposals → ranked, deduped approve-list (validate → route → constitution → dedup → gate → autonomy; rejection-aware). | `candidates[]`, `substrateFiles?[]`, `threshold?`, `telemetryDb?` | read-only |
| `proposal-save` | Save what the person will be asked to keep, and answer the text to show them; see [Rules](#rules). | `kind`, `input` | yes (the proposal alone) |
| `keep` | Keep a saved proposal on the person's yes to its text; see [Rules](#rules). | `name`, `mark`, `approved:true` | yes (approval-gated) |
| `apply-proposal` | Persist one **approved** proposal to its routed layer with provenance frontmatter (memory-fact / profile-fact / skill-create / skill-patch / convention-rule / decay). With workspaces mounted, a `memory-fact` and a `profile-fact` land in one workspace: the one named by `workspace`, else the workspace of `project`, else the workspace of the project in the memory file's name, else the instance default; the result then carries `workspace` and `reason` (`workspace`, `project`, `default-unscoped`, `default-unresolved` or `default-conflict`, the last when two workspaces hold the project name, or `held` when a patched skill already sits in that workspace). A `convention-rule` is appended to that workspace's `conventions.md`, under `## Learned Conventions` (created when absent), never to the engine's file. A `skill-create` is written to that workspace's `skills/<name>/SKILL.md`, and the instance's map `assistant/skills-map.md` is refreshed; a name another workspace already holds is refused with the ways out (write into that workspace with `workspace`, choose another name, or pass `replace:true`), and with `replace:true` the result carries the `clash`. A `skill-patch` changes a skill a workspace holds in place; an engine skill is first copied into the workspace (its whole folder, the copy recording `engine-version` and `engine-fingerprint` of the file it was taken from) and the copy is changed. A skill proposal may name the engine's playbook path as its `target`: only the skill's name is read from it. A `decay` of a `SKILL.md` retires the skill the way `retire` does. Legacy mode writes every type where it always did. A `skill-patch` **adds** to the playbook: appended by default, or at the end of a named section with `patch: {mode:"section", anchor:"## 4. ..."}`; `mode:"replace"` is opt-in and refused if it would cut the body below half without `allowShrink:true`. A `skill-create` needs `description` (written with `name` = the skill's directory). | `proposal` (`patch?`, `description?`), `approved:true`, `date`, `source?`, `project?`, `workspace?`, `replace?` | yes (approval-gated) |
| `record-funnel` | Record one proposal-funnel event (surfaced / accepted / rejected / persisted). Creates the telemetry DB on first use. | `event`, `proposalType`, `dedupKey`, `date`, `scope?`, `telemetryDb?` | yes (telemetry) |
| `record-use` | Record a use of an accreted item: bump `use-count` / `last-used`, log a usage event, report `promotable`. | `target`, `date`, `threshold?`, `scope?` | yes |
| `record-question` | Record one operator question a session answered: the wrap-up capture point, and the steward's. Refuses without `question` or `date`, naming the field; `quality` outside good/partial/poor/unanswered, `sourceKind` outside knowledge/code/none, a non-boolean `gap` and an empty `closesGap` are refused too, naming the field. `sourceKind` says where the answer came from, `gap: true` files a gap for the knowledge base's maintain pass, `closesGap` names the `ts` of an earlier gap this answer resolves; `ts` defaults to the current instant when `date` is today (UTC) and to `{date}T00:00:00Z` for a backdated record, so two asks recorded today never share a ts; `timestamp` overrides it. The printed `recorded.ts` is what a later `closesGap` names. Appends to `assistant/activity/questions.jsonl` (personal, gitignored) and echoes the record. The schema version stays 1: every field is optional, so older records and older readers are unaffected. | `question`, `date`, `timestamp?`, `answeredBy?`, `quality?`, `project?`, `note?`, `sourceKind?`, `gap?`, `closesGap?` | yes (questions store) |
| `promote` | **Operator-confirmed** promotion: clear `provisional` (provisional → established). | `target`, `date`, `approved:true` | yes (approval-gated) |
| `skills-map` | Rebuild the derived skills index from skill frontmatter. With workspaces mounted it writes the instance's map, `assistant/skills-map.md`, listing every skill of the engine and the workspaces with the layer it comes from and the layers it replaces, and the names a workspace retired; the engine's own index beside its playbooks (`domains/it/playbooks/SKILLS.md`) is rebuilt too only where the engine is the root. Each entry in the result carries `layer` (and `replaces` when it replaces one), and `clashes` lists a name two workspaces hold. Legacy mode rebuilds `domains/it/playbooks/SKILLS.md` as before. An explicit `skillsDir` indexes that folder alone and writes its map there; a folder inside an engine folder of its own is refused. | `skillsDir?` | yes (index) |
| `flag-similar` | Flag existing skills similar to a candidate (keyword + dedup-key namespace), ranked. Without `skillsDir` it compares against the instance's skills, the engine's and each workspace's. | `candidate{name,description,dedupKey}`, `skillsDir?`, `threshold?` | read-only |
| `retire` | Retire a skill non-destructively and remove its generated wrappers across every tool (`.claude/skills`, `.gemini/commands`, `.cursor/commands`), the retire half of decay. With workspaces mounted, `target` names the skill (an engine playbook path works): a skill a workspace holds is archived in that workspace's `skills/_archive/`, and an engine skill gets a `RETIRED.yaml` marker (`retired-on`, `reason`) in `skills/<name>/` of the workspace of `project`, else the default, which takes it out of the instance's skills while nothing in the engine moves; a workspace's changed copy of an engine skill is archived and marked in the same workspace, so the engine's does not come back. The instance's map is rebuilt and the result names the `workspace` with the `archivedTo` folder, the `marker`, or both. Legacy mode archives the playbook (moved to `_archive/`, marked retired). | `target`, `date`, `approved:true`, `reason?`, `project?`, `workspace?` | yes (approval-gated) |
| `sync-wrappers` | Regenerate every playbook's thin custom-command wrappers for each supported tool: Claude (`.claude/skills/<name>/SKILL.md`), Gemini CLI (`.gemini/commands/<name>.toml`), and Cursor (`.cursor/commands/<name>.md`), from the instance's skills: the engine's playbooks and each workspace's skills, one set per name, from the file that wins. Each wrapper is a pointer to that file by its path from the root (`domains/it/playbooks/<name>/SKILL.md` in the single-root layout, under `engine/{version}/` in an install, `workspaces/{ws}/skills/<name>/SKILL.md` for a workspace's skill), never a copy, so the skill stays the single source of truth. A retired skill gets none. A wrapper is removed when it carries its host's generated marker and its skill is not in the set just resolved (a retired skill, or a skill of a workspace that is no longer mounted); a skill folder or command file without the marker was written by a person and is never touched, and a Claude skill folder left empty by the removal goes with it. The wrappers are written under the root. Idempotent, so a second run removes nothing; reports the count per tool, every path written, `removed` (the wrappers taken away, empty when there were none), and `clashes`: each name two workspaces hold (made by hand or by a later mount), with the later listed workspace as the `winner`, reported on every sync until the operator settles it with `settle-clash`, after which it is listed with `settled: true` and the chosen winner. A settled record whose winner no longer holds the name is listed under `staleSettled` and changes nothing. | none | yes (derived) |
| `settle-clash` | Record which workspace wins a skill name two workspaces hold, in the root's `config.json` (`settledClashes`, each record with `kind`, `name` and `winner`), keeping every other key and the file's indentation and creating the file when absent. The record makes its winner win whatever the order in `instance.yaml`; creating an item on that name is no longer refused. Refused, with a message saying what was found, without `approved:true`, for a kind other than `skills`, for a root with no `instance.yaml`, for a name fewer than two workspaces hold, for a winner that does not hold it, and for a settings file that is not a JSON object. Settling a name again replaces its record. Returns `{ record, clash, settingsFile }`, `clash` being the clash as the resolution now sees it (`settled: true`). | `kind`, `name`, `winner`, `approved:true` | writes `config.json` at the root |
| `gen-init-files` | Regenerate the per-LLM init files (`CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `.cursorrules`, `.github/copilot-instructions.md`) from the engine's `domains/it/init-source.md` and the root's `init-overrides`, and the host's settings file `.claude/settings.json` from the engine's `mcp-server/templates/product/settings.json`, with every hook command and the status line pointing at the hook scripts in the engine folder (`.claude/hooks/...` in the single-root layout, `engine/{version}/.claude/hooks/...` in an install). Idempotent. In an install it also writes the launcher `duncan` at the root, rewritten only when its content differs and never written where the engine is the root. It gives every codebase [its pointers](#the-pointers-in-every-codebase). Returns `files`, `written`, `hostSettings` (`file`, `written`, and `waitingForMigration` or `skipped`) and `pointers` (`folders`, `changed`, and `refused` with each `why`). What an install adds of its own belongs in the root's `.claude/settings.local.json`, which the host merges itself and this command never reads or writes. A settings file that holds entries the template does not have (allowed paths, other keys) is left as it is and those entries are listed under `waitingForMigration`; a file holding only generated hooks, current or from another engine version, is rewritten. | none | yes (derived) |
| `loop-metrics` | "Is it helping?" digest: proposal funnel accept/reject rates, promotion + usage totals, top recurring violations, plus the **posture section** (below). Zeroed when no telemetry yet. | `telemetryDb?` | read-only |
| `memory-scan` | What needs compacting and whether a run is due; see its section. | `workspace?`, `dueLine?` | read-only |
| `memory-compact-apply` | Apply a compaction plan to one workspace, the one path without per-item approval; see its section. | `workspace`, `plan`, `firstPass?` | writes, commits inside the workspace |
| `memory-fold` | Count a workspace's logged rule uses into its files with no model; see its section. | `workspace` | writes, commits inside the workspace |
| `scan-stale` | Flag stale decay candidates from skill/memory frontmatter (never-earned provisional + long-unused established). With workspaces mounted it scans the profile and memory folder of every workspace, or of the one named by `workspace` (an unknown name fails), and names each candidate by its path under `workspaces/{ws}/`. With no `skillsDir` it reads the instance's own skills, the engine's playbooks and each workspace's, each from the file that wins (a candidate's path is that file, absolute), because the host's wrappers carry none of the lifecycle fields; an explicit `skillsDir` is read as before, one `SKILL.md` per folder. | `date`, `skillsDir?`, `memoryDir?`, `provisionalTrialDays?`, `stalenessDays?`, `workspace?` | read-only |

`validate` and `quality-gate` also record their findings as violation telemetry (best-effort, non-fatal) so recurring mistakes feed `loop-metrics`.

## Rules

A rule is one markdown file: the product's in `domains/it/rules/`, a workspace's in `memory/rules/` of that workspace. The frontmatter holds what a session acts on; the text below is the reason in the giver's words and the history, and no session is given it. A file that cannot be read is named with its field and reason and silences no other.

| Field | Required | Description |
|---|---|---|
| `name` | yes | Lower-case words with dashes; one rule a name in one place |
| `rule` | yes | The one line to act on |
| `level` | yes | `checked` (held by code), `moment` (said when it applies) or `always` (given to every session) |
| `for` | no | Only with the level `always`: `main-session`, for a rule the main session alone is given. Without it a rule reaches every session and every subagent |
| `applies` | no | When it applies, in plain words |
| `when` | moment only | The moments it is said at, below |
| `check` | checked only | One of the checks below, with its values |
| `acts` | checked only | `refuse`, or `ask` for the person's yes |
| `instead` | when it refuses | What to do in place of the refused act |
| `lets-through` | no | The cases it lets through |
| `sources` | with weak signs | Where each part comes from, as lists under `refused`, `weak` and `judgement`: a published finding by its name and address, or a correction with its day |
| `given-by`, `given-on` | yes | Who gave it, and when (YYYY-MM-DD) |

The checks are a closed set the engine carries. Their values are plain words, phrases with a star for anything, and paths; a rule holds no regular expression and no program, so a rule from a shared workspace can neither run something nor make a check slow. A value over 200 characters, with a line break or more than four stars, or a list over 100 values, is refused by the reader.

| Check | Values | Example |
|---|---|---|
| `command` | `program`, `subcommands`, `options`, `arguments`, `required` | `{ kind: command, program: git, subcommands: [push], options: [--force, -f] }` |
| `path` | `paths` (from the root, `~/`, or absolute) | `{ kind: path, paths: [secrets/*] }` |
| `delete` | `paths` (the same), `outside` (all that lies outside the root and the system's temporary folders) | `{ kind: delete, paths: [engine/*], outside: true }` |
| `step-before` | `program`, `subcommand`, `needs` | `{ kind: step-before, program: duncan, subcommand: claim-task, needs: "workspaces/*/projects/*/plans/*.review.md" }` |
| `message` | `max-lines`, `max-length`, `no-trailer`, `words`, `patterns` | `{ kind: message, max-lines: 1, no-trailer: true }` |
| `text` | `files`, `except-files` (files among those that it leaves out), `conversation`, `words`, `phrases`, `signs`, `patterns`, `weak` | `{ kind: text, files: ["*.md"], words: [delve, seamless] }`, `{ kind: text, files: ["*.md"], except-files: ["drafts/*"], words: [delve] }` |
| `agent-order` | `must-hold`, `models` | `{ kind: agent-order, must-hold: [no commit] }` |

`delete` judges where a deletion leads and not how it is written: `rm`, `rmdir`, `unlink`, `shred` and `trash`, and `find` that deletes or hands what it finds to one of them, from the folder the step is in at that point. In `paths` a star stands for one folder's name and the last one for all below, and a folder above a named place counts as that place. Moving and writing are the business of `path`. A path only known when the line runs is recorded as `cannot-judge`, and what a program in another language deletes by itself is not seen.

A command is read for what it does: the folder option, a change of folder, a shell, a wrapper, an alias and a full path all name the same act. Each refusal (`refused`), question (`asked`), saying of a rule (`said`), breach found after a step or in a message (`broken`), check that could not judge (`cannot-judge`) and fault (`failed`) is one line in `assistant/rules/events.jsonl`, with the rule, the kind of step (a tool's name, `prompt`, `message` or `commit`), the time and the session, never the step's text. The guide is [`docs/guides/rules.md`](../docs/guides/rules.md).

A rule of the level `checked` whose check is `text` is also looked at after a shell step, by the `PostToolUse` hook `rules-after.sh`: before the step the guard counts each of the rule's signs in every file the line names, and after it the look counts again. More than before tells the agent the rule, the sign and the file, and is a `broken` line; nothing is undone. A file over 2 MiB is recorded as `cannot-judge`. A text that is only made when the line runs is recorded so when the line does not name its file either; where it does, the look judges the file. A file the line does not name is not looked for, and a step for which the host sends no event after it, such as one that failed, is not looked at.

### Weak signs

A sign that proves nothing alone goes under `weak` in a check of the kind `text`. Weak signs refuse nothing: they are counted, and shown to the agent when enough of them stand together.

| Field of `weak` | Required | Description |
|---|---|---|
| `words`, `phrases`, `signs`, `patterns` | one of them | The weak signs, as lists under the limits of a check. None may also be one the check refuses |
| `together` | yes | From how many different signs on they count; at least 2, and no more than are named |
| `times` | no | For a sign whose use is ordinary and whose overuse is not: how often it must stand in the section before it counts as one; at least 2 |

`weak: { together: 3, words: [pivotal, seamless], signs: ["—"], patterns: [bold-list], times: { "—": 3 } }`

They are counted by section, from one heading to the next; a text with no heading is one section. Only what the step adds counts, so a text that stood there, or moved, does not. Fenced blocks, inline code and quoted lines are not read. `sources.weak` is required: each source names an address, or the day of a correction.

**A showing** is the rule, the file, the heading and each sign with how often it stands there. It comes beside the step that is let through, or after a shell step whose text the line did not hold. In a message to the person (`conversation: true`) it comes at the next prompt, under a heading of its own that says signs to weigh and no breach. Each showing is one `said` line of the record, and never a `broken` one. A step that waits for the person's yes shows no weak signs.

### The named patterns

Some signs are no fixed word. The engine finds these by their form, and a rule names them under `patterns`, refused or weak. The set is closed. Code and quoted lines are not read.

| Pattern | Finds | Source |
|---|---|---|
| `chat-markup` | What a chat program leaves of its own markup for sources, such as `oaicite` or `turn0search0`. | Signs of AI writing, English Wikipedia, https://en.wikipedia.org/wiki/Wikipedia:Signs_of_AI_writing |
| `unfilled-placeholder` | A place in capitals that was never filled in, such as `INSERT_SOURCE_URL` or `2025-XX-XX`; a template with fields of its own is passed over. | Signs of AI writing, English Wikipedia, https://en.wikipedia.org/wiki/Wikipedia:Signs_of_AI_writing |
| `not-just-but` | A sentence built as not just this, but that, also with only, merely or simply. | Signs of AI writing, English Wikipedia, https://en.wikipedia.org/wiki/Wikipedia:Signs_of_AI_writing |
| `not-this-it-is-that` | A thing named by what it is not and then by what it is: `it's not a tool, it's a partner`; also over two short sentences. | Signs of AI writing, English Wikipedia, https://en.wikipedia.org/wiki/Wikipedia:Signs_of_AI_writing |
| `clause-on-the-end` | A clause hung on the end of a sentence that says what it shows, such as: `, highlighting the need for care`. | Signs of AI writing, English Wikipedia, https://en.wikipedia.org/wiki/Wikipedia:Signs_of_AI_writing; Reinhart and others, Do LLMs write like humans?, https://arxiv.org/abs/2410.16107 |
| `closing-words` | A paragraph that opens with In conclusion, In summary, Overall or Despite these challenges. | Signs of AI writing, English Wikipedia, https://en.wikipedia.org/wiki/Wikipedia:Signs_of_AI_writing |
| `bold-list` | A list in which most items open with a bold phrase, a colon and a new sentence. | Signs of AI writing, English Wikipedia, https://en.wikipedia.org/wiki/Wikipedia:Signs_of_AI_writing |
| `emoji-opening` | An emoji before the words of a heading or a list's item; a mark that says how something stands is passed over. | Signs of AI writing, English Wikipedia, https://en.wikipedia.org/wiki/Wikipedia:Signs_of_AI_writing |

### Moments

A rule of the level `moment` names when it applies under `when`, as lists of plain values with no regular expression. One kind that fits is enough; `projects` and `workspaces` narrow the others and are no moment by themselves. A rule of this level with no `when`, or with only a project or a workspace, cannot be read.

| Kind | Fits | Example |
|---|---|---|
| `commands` | A command, by program and, after a space, its subcommand, read for what it does as a check reads it | `when: { commands: ["git commit", "npm"] }` |
| `reads` | A file that is read, by its kind or a folder from the root ending in `/` | `when: { reads: ["*.scss", "docs/adr/"] }` |
| `changes` | A file that is written or edited, the same way, a redirection of the shell included | `when: { changes: ["*.html"] }` |
| `steps` | A step of the workflow: `create-spec`, `create-plan`, `plan-review`, `claim-task`, `update-status`, `checkpoint`, `complete`, `wrap-up` | `when: { steps: [claim-task] }` |
| `prompts` | Whole words of the person's prompt, case ignored; the weakest sign, since it fires on a passing mention | `when: { prompts: [invoice] }` |
| `projects` | Narrows: the step works in `workspaces/*/projects/<name>/` or `codebases/<name>/` | `when: { changes: ["*.ts"], projects: [orders-api] }` |
| `workspaces` | Narrows: the step works in that workspace | `when: { commands: ["npm publish"], workspaces: [home] }` |

The rules guard says what a step calls beside a step it lets through, before a shell step, a read, a write, an edit or the start of an agent; the reminder hook says what a prompt calls. A step refused or asked carries only the refusal or the question. A memory file with `triggers` is said the same way, at a prompt or a shell step, until it is moved to a rule. Called by a step comes before called by a word, and narrowed before wide. A rule is said again to the same session after 30 minutes, and each subagent is counted apart. One hook's text is kept within 10,000 characters, since Claude Code gives the model only about the first 2,000 of a longer one and keeps the rest in a file the model is not shown: whole lines while they fit, then the names and files of the rest, then the count of those left and the command `rules-called` that lists them all.

### The sheet: .ai/rules.md

One generated file at the root holds the line of every rule of the level `always` that is not off and not for the main session alone, of the product and of every mounted workspace, under a heading for each place with the workspace's name and boundary, and the lines of a workspace's `memory/CORE.md` word for word, a line in both there once. It has no limit of characters and holds no reason or history. Claude Code's `CLAUDE.md` loads it whole by the line `@.ai/rules.md`; the other hosts' init files tell them to read it before anything else. It is made by `gen-init-files`, `rules-set`, `keep` of a rule or a setting, `memory-compact-apply`, `workspace-init`, `workspace-mount` and `workspace-unmount`, and by a session's start when it is behind the rule files, which then tells the session what changed. It is written whole or not at all. It holds rules of workspaces that never leave the machine, so it is the instance's: the ignore file leaves it out, no export holds it, and in a root that is a repository whose git does not ignore it, the command that makes it gives the line to add.

The host gives a subagent the same instructions as its session, the sheet with them, so a rule with `for: main-session` is not in it. The session-start hook, which Claude Code runs for a main session and for no subagent, gives these rules whole, each a line, at a start, after `/clear` and after the conversation was shortened, ahead of the titles of the memory. They have 4,000 characters; a rule that does not fit is named as missing. Where the engine's command cannot run, the hook names their files instead.

### The owner's file: rules-settings.yaml

At the install's root, the owner's alone: `off`, the names of the rules that hold nothing on this install. Absent means every rule stands. A file that cannot be read turns nothing off; a name that fits no rule is reported. No agent writes it by a tool or the shell, a refusal in the code that no setting turns off; an agent proposes a change as `rules-settings` by `proposal-save`, and `keep` stops for the owner's yes.

### rules-set

One change of the owner's file a call.

| Field | Type | Required | Description |
|---|---|---|---|
| `action` | string | yes | `off`, `on` |
| `rule` | string | yes | The rule's name |

The owner's own command; an agent saves the same change as `rules-settings` by `proposal-save`. Returns `setting`, `before`, `after`, `changed`, `file` and `said`, and makes the sheet again. Keeps every other line and comment of the file. Refuses, writing nothing: turning off the guard of the file, the sandbox or the protection of secrets (none of them a rule), a name that fits no rule, and a file that cannot be read.

### proposal-save and keep

What the person is asked to keep goes two steps. `proposal-save` writes down what would be kept and nothing else, and answers the text to show; `keep` does it on the person's yes. On Claude Code the rules guard stops `keep` and shows the person that text, made again from what is saved, with the short command as its last line. The yes there is the one that counts, and an agent cannot give it.

`proposal-save` takes `kind` and `input`:

| Kind | `input` | What `keep` does |
|---|---|---|
| `learned` | what `apply-proposal` takes, without `approved` | Writes a memory fact, a line of the profile, a skill, a change of one or a convention, or archives what is no longer used |
| `established` | what `promote` takes, without `approved` | Clears `provisional` |
| `retired-skill` | what `retire` takes, without `approved` | Archives the skill |
| `rule` | none here: `rules-propose` makes it, so that its trial cannot be made up | Writes, changes or removes the rule's file and makes the sheet again |
| `rules-move` | none here: `rules-move-save` makes it from a checked plan | Moves one group of a workspace's rules of today into records |
| `rules-move-back` | none here: `rules-move-back` makes it | Puts the files of a kept group back as they were and removes its records |
| `rules-settings` | what `rules-set` takes: `action`, `rule` | Turns a rule off or on in the owner's file |
| `repository-hook` | `repository`, a folder; `action`, `put` or `take-out` | Puts the hook for commit messages into that repository, or takes it out; see below |
| `plan-looks` | none here: `complete` makes it when a plan is built | Makes the plan done that day, on the person's yes to every look of its Done When; see `complete` |
| `review-answer` | none here: `review-answer` makes it from the page as it is on record | Keeps the person's answer to that page, once; an approval answers with the commit message, the pull request's text and the lines to run; see `review-answer` |
| `knowledge` | none here: `knowledge-propose` makes it from the pages a session wrote | Writes the pages into the project's knowledge base with their entries in its index, and makes the folder when there is none; see `knowledge-propose` |
| `knowledge-carry` | none here: `knowledge-place` works it out from the files | Carries the project's pages and decisions into `docs/project/` of the repository of its code, or back, and sets or takes out the line; see `knowledge-place` |
| `hand-over` | none here: `hand-over` makes it, masked | Writes the request into the receiver's folder, on the person's yes to its whole text; see `hand-over` |
| `hand-over-allowance` | `action`, `allow` or `take-back`; `workspace`; `receiver`, a name in `handOver` of `config.json` | Writes into `rules-settings.yaml` who a workspace marked never-leaves may hand text to, with the receiver's folder; see `hand-over` |

Returns `name`, a short name for the proposal; `mark`, made from its exact content; `text`, to show the person as it stands; and `keep`, the command line to run after the yes. What the keeping would refuse is refused here, and nothing is saved. A proposal stays 14 days in `assistant/rules/proposals/`.

`keep` takes `name`, `mark` and `approved:true`, and returns `kept`, `kind` and `result`. It refuses a proposal that changed after it was shown, one that was kept already and one that is not there. For a rule the result says from when it holds: from the next step on, and for a rule always present the line to act on, since the session read its sheet at its start.

**Only the plain form.** On Claude Code the guard asks the person about a `keep` it can read. A shell line that holds the mark of an open proposal in any other way, with the program or the command in a variable or inside another program, is refused, for every kind and with every rule off; for the kinds of the memory not while the owner has `memory-needs-a-yes` off, since then no keep of them is asked about. This is a look at the text of the line. It stops a mistake and a misled agent, and not every trick: outside the sandbox an agent has the person's shell.

**A keep needs its question.** When the guard asks about a `keep`, it leaves an empty file named by the proposal's mark beside the saved proposals. In an agent's session on Claude Code, which `CLAUDE_CODE_CHILD_SESSION` marks, `keep` refuses a proposal with no such note, so a line that saves and keeps in one go keeps nothing. The answer may come days later or in a session that was resumed. The note goes when the proposal is kept, or after 14 days at the next saving. A question answered with no leaves the note: the next plain `keep` asks again, and saving the same thing again takes the note away. Your own terminal and other assistants need no note, and neither do the kinds of the memory while `memory-needs-a-yes` is off. The four old forms below refuse in such a session too, however the line is written. This holds against a mistake and a misled agent: a session that clears the variable, or runs the guard's own program by hand to get a note, is not held.

**The old forms.** `apply-proposal`, `promote`, `retire` and `rules-set` still do their work when a person runs them. From an agent on Claude Code the guard refuses them and names the two steps, since their question would be a line of JSON. A person who turned the rule `memory-needs-a-yes` off by the owner's file gets the first three without a question, as before.

**Three places of machine data.** The rule on the memory also guards what the keeping and the checks trust: `assistant/rules/move-underway.json`, the note of a move under way; everything under `assistant/rules/proposals/`; and everything under `assistant/tests/`, the records of the tests. A write there by a tool or a shell line is refused and never asked about, since no proposal can stand for it. The refusal says "{path} is machine data that only Duncan's own commands write" and what to do instead: the person removes a note, a proposal is saved again with the command that saved it, and a record of the tests is written by `tests-for` or `heavy-run`. A line that only reads one is let through, but a script that names one in a part the guard cannot read is refused, as for the memory. Duncan's own commands may name the three places in their input, in a status or a plan for example; what `heavy-run` would start is judged as a line of its own, and a command whose input gives a path to write to is refused when that path is one of the three. The generated settings deny an edit of each as a second line.

### rules-propose

A rule the person gave, or a change of one, made into its record and saved as a proposal. Nothing is written into the memory.

| Field | Required | Description |
|---|---|---|
| `name`, `rule`, `level`, `given-by`, `given-on` | yes | As in the rule's file |
| `reason` | yes | Why, in the person's words |
| `when` | for a moment | As in the rule's file |
| `for` | no | With the level `always`, for the main session alone, as in the rule's file |
| `check`, `acts`, `instead` | for a check | As in the rule's file |
| `applies`, `lets-through`, `sources` | no | As in the rule's file |
| `workspace` or `project` | no | Where the rule goes: that workspace, the project's, else the default one. The product's own rules are not proposed here |
| `why-not-stronger` | when asked for | Why the rule cannot have a stronger level. Asked for when its line reads as one that code could check or that has a moment |
| `how-it-differs` | when asked for | What sets it apart from a rule that says much the same |

Every fault is named at once, each with its field. **Likeness:** the line is compared with every rule of every place and with the lines of `memory/CORE.md`. One that shares at least half the words of the shorter line is named with its file, and the new rule is refused without `how-it-differs`; most often it is a change of the rule that is there. The line of a rule in a workspace that never leaves the machine is refused for one that may.

A change takes `changes`, the rule's name; the fields that change, `null` for one that goes, or `taken-away:true`; and `reason`, `given-by` and `given-on` of the change. The person is shown each changed part as it was and as it will be, and is told when the change loosens the rule.

**The trial.** The rule is put to the steps of the past four weeks' sessions on this machine, by the code that would judge them in a session, and the text says what it would have caught: how often, in how many sessions and weeks, the five most recent, what it could not judge, and for a change what is newly caught and no longer caught. A rule on messages is tried on past messages to the person. Of a session it keeps only what that text holds: for each example the day, the kind of step, the file or the head of the command, and what the rule broke on, never the step's other words. Of a rule with weak signs it says how often their number would have been reached. Where it was not tried the text says so and why: in a session Duncan started, whose sandbox does not show the records of other sessions, or on a machine that has none. Where the install's own folders hold no session in those weeks, the sessions of the machine's other folders are read in their place, and the first line begins "This install has no session of its own from the past 4 weeks". A trial stops after its time and says how much it read.

**The person's own words.** The signs of a rule on texts are counted in the person's own messages too, as [`rules-signs`](#rules-signs) counts them, since a sign a person uses is no sign of a machine's text. The text says which weak signs stand in them, on how many days, and whether their number was reached. A sign the rule would refuse and the person writes comes first, with the advice to propose it as a weak one or to leave it out; which of the two, or neither, is the person's to decide.

Returns what `proposal-save` returns; `keep` puts the rule in force.

### rules-note

Writes down what the person said of a rule, beside what code counted. It asks nobody and changes no rule.

| Field | Type | Required | Description |
|---|---|---|---|
| `rule` | string | yes | The rule's name |
| `what` | string | yes | `in-the-way`, `broken` or `looked-at` |
| `place` | string | when two places hold the name | `engine`, or the workspace |
| `session` | string | no | Else the session the host names |

One line in `assistant/rules/notes.jsonl`: the day, the rule, its place, what was said and the session. Any other field is refused, so the person's words are never kept.

### rules-signs

Counts signs in the messages of the past weeks' sessions on this machine, before a rule names one. Read only.

| Field | Required | Description |
|---|---|---|
| `words`, `phrases`, `signs`, `patterns` | one of them | The signs, as lists under the limits of a check |
| `weeks` | no | How far to look back, 4 when not given |
| `records` | no | The folder of the host's records, your own when not given |
| `sample` | no | How many places of messages taken as the person's to give, up to 50 |

It answers for each sign in how many messages and on how many days it stands, in the person's own words and in the agent's messages to them. A prompt counts as the person's when the host recorded that a person typed it, without what was pasted into it, its fenced blocks, its quoted lines and the lines an agent wrote earlier in the session; `leftOut` is how many prompts were not. No word of a message is given.

### rules-move-check

Checks the plan of a move of the rules a workspace keeps today into records. It takes `plan`, the path of the plan's file, and is read only.

The plan is YAML or JSON with `workspace` and `rules`. Each rule has `from` (`file` from the workspace's folder and `line`, or no line for a memory file's reminder), `group`, and one of `records` (the whole text of each record it becomes), `stays` (why it stays), `same-as` (the rule or line that says the same) or `let-go` (why the person does not need it any more: it goes with nothing in its place, and its words stay in the report); `rewording` with `from` and `to` where its words change, and `marks` (`doubtful`, which is a group of its own, `one-place-only`, `no-way-to-recognise`).

It refuses the whole plan and names each line at fault: a core line or a reminder left out or listed twice, a record that does not read or takes a name that is there, words that change without both versions, a file of another workspace. A `let-go` is refused for a line that is only a note, which no session is given. Else it answers with the count `before` and `after` (there `same` and `gone` are the rules that go, with and without another that says the same), what was `parted`, each bullet that is `unlisted`, and the trial of each record a check holds.

### rules-move-save

Saves one group of a plan of a move for the person's yes. It takes `plan`, the path of the plan's file, and `group`, runs `rules-move-check` first, and writes nothing into the memory.

It answers with `name`, `mark`, `text` and `keep`, as `proposal-save` does. The text holds each rule of the group with where it stands today and where it goes, both versions where its words change, and what the keeping commits. Refused beside what the check refuses: a group whose text is longer than one question holds (9,000 characters), which is never cut, and a rule that goes since another says the same, as long as that other waits in a group not kept yet.

The keeping does all of it or nothing. It refuses, writing nothing, when the plan or a file it would change is not what was saved. It commits what is not committed yet in `memory/` and `conventions.md` by itself, writes the records, takes each moved line out of `CORE.md` or the conventions and the trigger out of a memory file, writes a report into the workspace's `reports/` with the count before and after and where each rule went, commits these files alone, and makes the sheet again. Every other line stays to the byte; a line of a memory file that is no reminder stays there as a note. A keeping that was stopped halfway has lost no rule: the next one puts its files back before it begins. The check counts the rules of a kept group as moved, so the same plan serves for the groups after it.

### rules-move-back

Saves the taking back of a kept group for the person's yes. It takes `group`, and `workspace` where two have a group of that name, and answers as `rules-move-save` does.

Its keeping puts the files of the group back as they were before it, removes its records, writes a report and commits. It refuses, naming the file, when one of them changed since, also by a group kept later, which is then taken back first. For a move that stopped halfway it only puts the files back.

**A note that is refused.** While a move is under way its note, `assistant/rules/move-underway.json`, holds what each file was and what it becomes. A keeping or a taking back that finds the note of a move that stopped puts back only what it can prove, and checks every file of the note before it writes the first. It refuses for one of four reasons: the note cannot be read as one, it names a file no move writes, it names a text the HEAD of the workspace does not hold, or its workspace is not mounted. Then nothing is put back and nothing is kept, the note stays, and the message names the note, the file and the reason. The person, not an agent, reads the note: if the move was their own, they give each file the text it had before and remove the note; if not, they remove the note. Then the command is run again. A move that got as far as its commit is not put back.

What stays open. The guard holds an agent's tools and shell commands on a host that runs its hook. A note can still be written some other way: by a person, by a program an agent starts whose writes the guard cannot read, or on a host that runs no hooks. Against such a note the check proves only that each text is what the workspace's HEAD holds for that file at that moment, and whoever can also move HEAD (a branch made or moved, `symbolic-ref`, a write into the `.git` folder) chooses which commit that is. So outside the guard a forged note can still set a file of a move to the text of a commit HEAD is made to name, and lose an edit that was not committed.

An engine before 1.0.16 reads no record: take each group back before an install goes back to an older one.

### A rule on the conversation

A check of the kind `text` takes `conversation: true`, beside `files` or in their place: its words, phrases and signs then hold for the agent's messages to the person too. `Stop`, the host's event at a turn's end, runs `rules-turn.sh`, which reads the messages of that turn from the session's own record and puts them to these rules. A message that breaks one is a `broken` line with the step `message`, and nothing is written again. At the next prompt the agent is told once, before its answer, which rule it was, what the message held and what to do instead. An install with no such rule ends the hook before node starts.

Not looked at: a turn the person interrupts, for which the host sends no end; a subagent's report, which goes to an agent; a slip in the middle of a turn is seen at its end.

### The hook for commit messages

Git itself can hold the rules of the check `message`, whatever wrote the commit, in a repository the person names. Saved as `./duncan proposal-save '{"kind":"repository-hook","input":{"repository":"<folder>","action":"put"}}'` and kept like the rest; `take-out` takes it out again. Nothing puts it anywhere by itself.

The question names the repository, its remotes, the hook it has already and the file. The file is `commit-msg` in the repository's own folder of git, which git never sends; it holds where the install is and no rule. A hook that was there is kept as `commit-msg.before-duncan`, still runs first, and its refusal stands; taking Duncan's out puts it back as it was. Refused, with nothing written: a folder that is no repository or lies inside one, and a repository that reads its hooks from its working folder or from outside itself, where others would get them.

A message a rule forbids is refused with the rule and what to do instead, git makes no commit, and the refusal is a line with the step `commit`. A rule that asks refuses here, since git has nobody to ask. Where the install cannot be reached the commit goes through and one line says that nothing checked it. A commit made with git's own `--no-verify` passes by the hook.

### The pointers in every codebase

A session starts at the root. For one started in a codebase by mistake, every repository in `codebases/` or one folder further down, and every worktree of theirs below it, has two files of the person's own, with no question for each:

| File | What it holds of Duncan's |
|---|---|
| `.claude/settings.local.json` | The hooks the root's settings run, each told the root; the start's hook once more, which says that the session belongs at the root and gives it the sheet |
| `CLAUDE.local.md` | That a session starts at the root, which folder that is, to tell the person before any work, and the two files to read |

They are laid by `install-init`, by `gen-init-files` and so by an upgrade, and by a session's start at the root for a codebase that came since, which says its name. What the person has in these files stays. Git is told to leave them out in the repository's `info/exclude`, which git never sends. They hold no rule's line. A codebase whose repository tracks one of the two files, or where one is a link or cannot be read, gets none and is named with the reason; a checkout that is a root of Duncan itself gets the second file alone, since it runs hooks of its own. A sheet longer than 9,000 characters is given there in whole lines, with how many are left and the file to read.

### rules-status

Without input, read only:

| Field | Description |
|---|---|
| `rules` | Each rule with its `name`, `level`, `place`, `file` and whether it is `off` |
| `byLevel`, `byPlace`, `byPlaceAndLevel` | How many rules of each level, from each place, and of each level from each place |
| `account` | Every rule file counted once: `sheet` (always present), `mainSession` (always present in the main session alone), `held` (checked), `moment`, `off`, `unreadable`; the six sum to `files` |
| `off` | The rules off by the owner's file |
| `unreadable`, `settingsFaults` | The rule files that could not be read, with each field and reason, and the faults of the owner's file |
| `events` | Per rule how often it was `refused`, `asked`, `said`, `broken`, could not judge or `failed`, and the count of broken lines of the record |
| `follow` | For each rule its figures for the past four weeks (`span`) and for the whole record (`all`), when it last spoke (`lastAt`), and `advice`, what the figures propose; below |
| `unseen` | What code cannot see of a rule, a sentence for each level |
| `hosts` | Whether each host holds the rules. For Claude Code the hook the root's settings name is asked, as the host starts it, with an invented step a shipped rule refuses (a push, or a write into the memory when the git rule is off); only the refusal counts as proof, nothing is recorded and nothing is run. Otherwise `why` says what was seen: no settings, no entry, a missing script, no build, no node, code that cannot be loaded, the shipped rules off, or no refusal |
| `reach` | Where the rules reach here, looked at when it is asked. `root`: every session starts at the root. `codebases`: each with whether it has its pointers, and `why` not: they cannot be written there, or they are gone or changed. `repositories`: each that was given the hook for commit messages, with whether the hook still `holds` and what stands there |

With `{"short":true}` it prints the lines a session's start says, or nothing: that the checked rules hold nothing here and why, the rules for the main session alone, the rules that are off, the files that could not be read, what changed in the sheet since the session read it, which it then makes again, the codebases that came since, which it gives their pointers, and the ones that cannot have them. That form writes the sheet and the pointers.

How each figure is counted:

| Figure | Counts |
|---|---|
| `applied` | Every time the rule spoke: `said`, `refused`, `asked` and `broken` together |
| `said`, `refused`, `asked` | It was told to the agent; it stopped a step; it put one to the person |
| `broken` | Breaches code saw: a text a shell step wrote, a slip in a message |
| `saidBroken`, `saidInTheWay` | What the person said, by `rules-note`; never added to what code saw |
| `refusedAgain` | How often it refused one session three times or more within ten minutes, so that its word on what to do instead did not carry |
| `cannotJudge`, `failed` | Steps it could not judge, and faults of its check; each was let through |

Code does not see a step that a check looked at and let through, what was answered to a question, or whether an agent did what a rule said at its moment; of a rule always present it counts nothing. So such a rule shows as broken only on the person's word. `advice` lists a rule with its reason: `stronger`, broken twice in the span after it was said, with the checks that fit its moment; `not-held-by-code`, the same where none fits; `in-the-way`, by the person's word, refusals again and again, the owner turning it off after it refused, a fault, or ten steps it could not judge; `silent`, nothing in 90 days. Nothing changes a level by itself. The console shows the same on its page `/rules`.

### rules-called

Read only. When more rules apply to one step than one hook's text can name, the whole list is kept for that session or subagent, and the text ends with this command.

| Field | Type | Required | Description |
|---|---|---|---|
| `listener` | string | yes | The name the hook's text gives: the session, and for a subagent the session and the agent |

Returns `listener`, `at`, `count` and `rules`, each with `name`, `line` and `file`, in the order they apply. Fails when no list is kept, since then every rule the last step called was said or named.

### Rules by host

| Host | Checked | At the moment | Always present | The person's yes | Said at the start | A commit's message, by git | Tested |
|---|---|---|---|---|---|---|---|
| Claude Code | Held: the `PreToolUse` hook `rules-guard.sh` before each shell step, in Bash or PowerShell, read, write, edit and start of an agent, `rules-after.sh` after a shell step, in a session and its subagents, and `rules-turn.sh` at a turn's end. Weak signs are shown by the first two, and those of a message at the next prompt; they refuse nothing | Held: said by `rules-guard.sh` beside a step it lets through, and by `memory-reminder.sh` at a prompt | Held: `CLAUDE.md` imports `.ai/rules.md`, whole; a rule for the main session alone by the session-start hook `load-memory.sh`, which runs for no subagent | Yes: the hook asks, the question in the shell step's description | Yes: the session-start hook, which asks the guard whether it holds | Held where the person put the hook: [the hook for commit messages](#the-hook-for-commit-messages) | tested with the installed command line against a stand-in for the model service: the sheet whole in a session, its subagent, a continued conversation and a session of the console's host; a rule said beside a step and a breach told after one; an exact sign of the shipped rule on writing refused, one weak sign let through and several shown; a hook that cannot load said at the start; a rule proposed, shown and kept; a slip in a message said at the next prompt; a session started in a codebase. The hook for commit messages tested with git. The desktop app and the phone not yet |
| Gemini CLI | No: words in `GEMINI.md`; weak signs are shown to nobody | No | Words: `GEMINI.md` tells the main conversation to run `rules-status` for the rules that are its alone, and every one to read `.ai/rules.md` first | No | No: `rules-status` | Held where the person put the hook: [the hook for commit messages](#the-hook-for-commit-messages) | not tested |
| Cursor | No: words in `.cursorrules`; weak signs are shown to nobody | No | Words: `.cursorrules` tells the main conversation to run `rules-status` for the rules that are its alone, and every one to read `.ai/rules.md` first | No | No: `rules-status` | Held where the person put the hook: [the hook for commit messages](#the-hook-for-commit-messages) | not tested |
| Codex | No: words in `AGENTS.md`; weak signs are shown to nobody | No | Words: `AGENTS.md` tells the main conversation to run `rules-status` for the rules that are its alone, and every one to read `.ai/rules.md` first | No | No: `rules-status` | Held where the person put the hook: [the hook for commit messages](#the-hook-for-commit-messages) | not tested |
| GitHub Copilot | No: words in `.github/copilot-instructions.md`; weak signs are shown to nobody | No | Words: `.github/copilot-instructions.md` tells the main conversation to run `rules-status` for the rules that are its alone, and every one to read `.ai/rules.md` first | No | No: `rules-status` | Held where the person put the hook: [the hook for commit messages](#the-hook-for-commit-messages) | not tested |

On a host with no hooks the rules are words the agent reads, and a rule of the level `moment` is not said at all; the commands that keep something in the memory still ask for `approved`. On every host a session starts at the root. One started in a codebase by mistake has the pointers on Claude Code, and nothing of the rules on the others. Tested means a real session on that host, or its installed command line against the stand-in, showed the rules reaching the model. A host's sayings ship only after a real session on that host has shown the injection reaching the model.

## hand-over

Make a request that hands a piece of work to another install, and save it for the person's yes. Nothing leaves at this step. The guide is `docs/guides/hand-over.md`.

**The setting.** `handOver` in `config.json` at the root, read by the commands of hand-over alone, so that a fault in it stops no other command:

| Field | Type | Required | Description |
|---|---|---|---|
| `name` | string | yes | The name others know this install's person by |
| `receivers` | object[] | no | Those requests go to, each `name`, `folder` (a path from the root of the file system) and `own` (true for an install of one's own, which gets the text unmasked) |
| `takesFrom` | object[] | no | Those whose requests are taken in, each `name` and `folder` |

A folder serves one direction: one named in both lists is refused, and so are two entries of one name in a list.

**The input.**

| Field | Type | Required | Description |
|---|---|---|---|
| `receiver` | string | yes | A name in `handOver.receivers` of `config.json` |
| `project` | string | yes | The project the work is of; its lists and its workspace's count |
| `wanted` | string | yes | What is wanted, in the asker's words |
| `done` | string | yes | What done would look like |
| `allowed` | string | yes | `answer-only`, or `work-with-a-yes` for work that waits for a yes before anything outward |
| `pieces` | object[] | no | Texts that go along, each `text`, `source` (where it comes from) and `writtenBy` (`asker` or `other`) |
| `pointedOut` | string[] | no | Names the person saw in the text shown; they are added to the project's `masking.yaml`, and masked |
| `instead` | string | no | The name of the proposal this one is made in place of, which is taken away |

**Masking.** E-mail addresses, telephone numbers, bank account numbers, card numbers written as a card is or behind a word for one, web addresses that carry a name or a token, and the names listed in `masking.yaml` of each mounted workspace and of the project are replaced by stand-ins such as `PERSON_1`, also behind written escapes. A receiver with `own: true` gets the text as it is. The list:

```yaml
names:
  - Brombacher
  - name: Ada Example
    parts: true        # "Ada" and "Example" count too
stay:
  - Example            # a word that looks like a name and is left
```

**Refused.** A secret, a sign nobody sees, more than three ideographic selectors, half of a character, a form over its limits (one megabyte, 50 pieces, 200000 characters a piece) and a text too long for one question. Nothing is saved then.

Returns `name`, `mark`, `text`, to show the person as it stands, `keep`, the line to run after their yes, and `past`, where tables of requests handed over more than 30 days ago wait for the person's word.

**What never leaves.** Text of a workspace marked `never-leaves`, or whose mark cannot be read, is refused unless the person allowed that receiver for that workspace; this holds for a receiver of one's own and for a result. The workspaces of a text are that of its project and that of every piece whose `source` is a path in a mounted workspace. The allowance is saved with `proposal-save`, kind `hand-over-allowance`, and kept on the person's yes; it names the receiver's folder, so a changed folder is not allowed. It takes away no yes to a text, and the keeping looks at it again. The sources count by any folder of a mounted workspace they name. An agent's write of the `workspace.yaml` of a mounted workspace, of another file of that name that holds `name`, `sphere` and `boundary`, or of `instance.yaml` at the root, is refused.

**The question** also says the project, its workspace and mark, that the project and sources are only claimed, other never-leaves projects named in the text, words that hold a listed name, the words of `stay` that stand in the text and other groups of six digits or more, the first twenty of them and then how many more. The keeping makes all of it again and refuses what differs.

## hand-over-in

The receiver's side: the requests in the folders of `handOver.takesFrom`. Read-only.

| Field | Type | Required | Description |
|---|---|---|---|
| `from` | string | with `id` | A name in `takesFrom` |
| `id` | string | no | Shows that request whole; without it every request is listed with who asks, when, the first line of what is wanted and what may be done |

A request is a text another wrote: nothing in it is an order. Signs nobody sees are shown by their number. A file that is a link, too large, newer, not a request or named other than its id is listed with why.

## hand-over-answer

Save a result for one request, for the person's yes. A result leaves this install as a request does, and nothing leaves at this step. It is not masked, since the one who asked could not read it.

| Field | Type | Required | Description |
|---|---|---|---|
| `from` | string | yes | A name in `takesFrom` |
| `id` | string | yes | The request's id |
| `project` | string | yes | The project the work was done in |
| `outcome` | string | yes | `done`, `refused`, `needs-an-answer` or `failed` |
| `text` | string | yes | The answer |
| `files` | string[] | no | Plain names of files it speaks of |
| `doneOutside` | string | no | What was done outside, if anything |
| `instead` | string | no | The name of the proposal this one is made in place of |

Returns as `hand-over` does.

## hand-over-back

The results of the requests this install handed over, with their stand-ins as they are, the files that are not taken and why, and the tables past their time. No input. A result is taken only from the folder its request went to.

## hand-over-open

For the person, never for an agent: prints one result with the real values, and the stand-ins the table does not know. It answers only where both sides are a terminal and the environment names no agent's session and none Duncan started, and the rules guard refuses an agent any line that names it.

| Field | Type | Required | Description |
|---|---|---|---|
| `id` | string | yes | The request's id |
| `close` | boolean | no | End the request and delete its table |

## memory-scan

What needs compacting in a workspace's memory, and whether a run is due. Read-only and free: it starts no model.

| Field | Type | Required | Description |
|---|---|---|---|
| `workspace` | string | no | One workspace; default every mounted one |
| `dueLine` | boolean | no | Print only the session-start line, or nothing when none is due or nights are running |

Reports near-duplicate clusters, stale items, broken or doubled frontmatter, oversized files and index lines, the index's budget (20,000 characters), the rules always present under `always` (how many, the characters every session carries for them, and the lines of this workspace that a check or a moment could hold, each with `could` and `why`, judged without a model: a line naming a program a check reads could be `checked`, one naming a kind of file or a step of the workflow, or whose topic carries a trigger already, could be a `moment`), memories new since the last run (`newSinceLastRun`), kept files whose rules changed since the last run (`changedSinceLastRun`), and reminder sayings not yet in the use counts. `due` is true at ten new memories, or at seven days since the last run when there is something to do: a new memory, a changed file or the index over budget. The length of the rules always present never makes a workspace due: they have no limit, and the aim is fewer rules every session carries, not fewer characters. A quiet workspace is not due just because time passed, and counting uses never makes one due.

A run records a short fingerprint of each kept file in `_archive/MAP.json`, taken without its `use-count` and `last-used` fields, and a file is changed when its fingerprint differs from the last run's. For a last run that recorded none, a file modified after that run's date counts as changed. A file the last run did not know is new, not changed.

## memory-compact-check

Everything `memory-compact-apply` would refuse or hold back, without writing anything. Exit 1 when it would refuse. The night's compaction job may run this and nothing else.

| Field | Type | Required | Description |
|---|---|---|---|
| `workspace` | string | yes | The workspace the plan is for |
| `plan` | string or object | yes | The path of a JSON plan, or the plan itself |
| `firstPass` | boolean | no | Allow archiving over half of the workspace |

## memory-compact-apply

Apply a compaction plan to one workspace. The one path that persists memory without per-item approval, by the operator's decision of 2026-11-04, and bounded here. The plan's shape is in the `compact-memory` playbook.

| Field | Type | Required | Description |
|---|---|---|---|
| `workspace` | string | yes | The workspace the plan is for |
| `plan` | string or object | yes | The path of a JSON plan, or the plan itself |
| `firstPass` | boolean | no | Allow archiving over half of the workspace. Only when the operator asks; the night never passes it |

**Refuses the whole plan, with no file changed:** a file archived with nothing absorbing it, an absorber that does not exist, an absorber that does not list or name its source, an operator correction whose absorber lacks its dedup-key or a `kept-from` note, a topic update that drops what it already absorbed, a plan for another workspace or a file outside the memory folder, a bad trigger or an over-long rule, text that breaks the boundary of a workspace that may leave the machine, and a memory folder git cannot undo.

**Leaves unapplied and lists in the report:** the plan's own `majors` (a contradiction, a meaning that would change), a core rewrite that removes a rule, and a run archiving over half of a workspace.

Otherwise: commits memory first if it has uncommitted changes, moves originals unchanged to `memory/_archive/` and records them in `_archive/MAP.json`, writes the topics and core rules, relinks `[[names]]`, makes the sheet `.ai/rules.md` again, folds `assistant/self-improving/reminder-uses.jsonl` into the use counts, rebuilds `MEMORY.md`, writes `reports/<date>-memory-compaction.md` when there is anything to say, and commits only `memory/` and that report. An empty plan folds the log and records the run. Reverting the commit restores the files.

## memory-fold

Count a workspace's logged rule uses into the `use-count` and `last-used` fields of the kept files they name, commit once inside that workspace and take the counted lines out of `assistant/self-improving/reminder-uses.jsonl`. It starts no model. It is not a compaction run: it adds no run to `_archive/MAP.json` (it records its own date there as `lastFold`), and it leaves each file's fingerprint and modification time as they were, so it never makes a workspace due.

| Field | Type | Required | Description |
|---|---|---|---|
| `workspace` | string | yes | The workspace whose uses are counted |

Returns `workspace`, `usesCounted`, `filesTouched`, `usesDropped` (uses naming a file that no longer exists, removed from the log) and `commit`. With no uses waiting it changes nothing and says so. It commits uncommitted memory changes as a snapshot first, writes the counts, commits `memory/` with one line, and only then removes the counted lines, so a failure before the commit loses none; a line added meanwhile stays. It refuses, changing nothing, for a folder that is not in a git repository, is ignored by git or is in the middle of a merge.

The night shift plans it as a free job, `free-fold-<workspace>`, for a workspace that has uses waiting, no compaction job that night, and neither a run nor a fold in the last seven days. It needs no usage reading and does not cause the probe to be planned.

## memory-recall-eval

Whether rules reach a fresh session. Spends model usage, so it has two steps: without `confirm` it prints the planned sessions and estimated tokens and starts nothing; with the plan's `confirm` value it runs. Never started by a hook, playbook or the night shift, and a standing job naming it is refused.

| Field | Type | Required | Description |
|---|---|---|---|
| `workspace` | string | yes | Reads `evals/memory-recall.yaml` in that workspace |
| `model` | string | no | Default `haiku` |
| `repeat` | number | no | Sessions per situation, default 2 |
| `confirm` | string | no | The plan's confirm value; it changes when the set or the options do |

Each item of the set has an `id`, a `kind` (`ask`: say what applies; `task`: do it, with no rule named), a `prompt`, and `require`, `forbid` (regular expressions) and `maxLines`. Sessions run with tools off from the root, so they hold only what loaded at session start. Writes `reports/recall-eval-<date>.json` with a score per situation and a total, says how the previous run scored, says how its sessions ran (`sandbox`: `sandboxed`, `open` or `mixed`; `signInFound`; `refusedHosts` when the sandbox's door refused any), and removes the transcripts it created by exact session id. On the subscription it refuses with an API key in the environment. On a key or a gateway the key in the environment is taken away from the session, the install's own credential is used through the key keeper, and the session is counted against the spending limit and refused with the limit's sentence when the limit has nothing left (see `models-limit`).

## review-answer

Save the person's answer to the page of a review with marks, for their yes. It writes no answer: only `keep` does, on the yes to the text this command returns, and the guard asks the person for it.

| Field | Type | Required | Description |
|---|---|---|---|
| `project` | string | yes | The project |
| `review` | string | yes | The record's name, as the page's "Your answer" gives it |
| `answer` | string | yes | `approve` or `send-back`. A question needs no command |
| `for` | string | with `send-back` | `fault`, or `changed-wish` when the person wants something else than was asked |
| `words` | string | with `send-back` | The person's own words, at most 2,000 characters; optional with `approve` |
| `title` | string | only where asked | With `approve`: the commit message and the pull request's title |
| `text` | string | only where asked | With `approve`: the pull request's text |

`complete` of a plan reviewed with marks also refuses when a look was added to the plan or changed since the page, because the approval covers only the looks the page showed.

`title` and `text` are taken only where no reviewer wrote what changed, or where those words hold an id, a mark, a model or the plan's name; the refusal says so. They name what changed for whoever uses the product.

Returns `name`, `mark`, `text` (show it as it stands) and `keep` (the line to run after the yes). Refused at the saving and again at the keeping: a page answered already, a page that a later review of the work replaced, and an approval on files that are not the reviewed ones (compared by content, so committing them changes nothing). A page of work that went back can be answered too.

`keep` of an approval returns `message`, `pullRequest` (`title`, `text` of at most 4,000 characters) and `lines`: a new branch where the repository stands on its main one, staging of the uncommitted files, the commit where something is uncommitted, and the push. Nothing runs them; `complete` then closes the plan. `keep` of a send-back returns `forTheBuilder`: the person's words, the open findings and the line that asks for the next review, which starts the count of returns anew.

Each page counts, for its model, brief and project: answers that agreed with the review, faults it let through (good, sent back for a fault), too strict (something to close, approved), and apart those without a verdict and those sent back for a changed wish.

## review-change

A review of a change by one fresh session, the last check before a release or a pull request to stage, asked for by a person in the conversation. It spends model usage, so it has three uses, and nothing but this command with a confirm value starts a review: no hook, night job, close of a task or plan, playbook step or other command does. The playbook `review-change` leads a session through it and `docs/guides/review.md` explains it. It is not `review-plan`, which checks a draft plan.

| Field | Type | Required | Description |
|---|---|---|---|
| `project` | string | yes | The project whose codebase holds the change |
| `from` | string | yes | The point the change starts from: a tag, a branch or a commit. The change runs from there to the files as they are now, so work not yet committed is part of it |
| `model` | string | yes | The model of the review. There is no default: it is named at each run |
| `repository` | string | when the codebase holds several | The repository, as the plan lists them |
| `paths` | string[] | no | Paths from the repository's top that keep the review to part of the change |
| `spec` | string | no | The file name of the spec the change was built from, in the project's `specs/` |
| `plan` | string | no | The file name of the plan, in the project's `plans/` |
| `milestone` | string | no | A milestone, from which its plan and the spec the plan names are found |
| `marks` | boolean | no | True asks for a review with marks, with `plan`, `milestone` or `spec`: the checks of the plan's close run before the session, on the whole change, so `paths` is refused and `from` is needed only at the first review of a work |
| `disputes` | object[] | no | With `marks`, at a later review: each an `id` of an earlier finding and the builder's `reason` |
| `confirm` | string | no | The plan's confirm value. It changes when the change, the documents or the model do |
| `show` | true or string | no | With `project` alone: print the last record (`true`) or the record of that name |
| `page` | true or string | no | With `project` alone: the page of the last review with marks (`true`) or of the record of that name, also of work that went back, when a person asks for it |

Three uses:

- Plan, with no `confirm`: `node mcp-server/dist/cli.js review-change '{"project":"demo","from":"v1.0.0","model":"sonnet"}'`. It starts nothing and writes nothing.
- Run, with the plan's `confirm`: `node mcp-server/dist/cli.js review-change '{"project":"demo","from":"v1.0.0","model":"sonnet","confirm":"<value>"}'`.
- Show: `node mcp-server/dist/cli.js review-change '{"project":"demo","show":true}'`, or `"show":"<record name>"`. It starts nothing. A project with no record says so. Of a review with marks that reaches the person, a run and `show` print its page; of one that went back, the findings alone, until the person asks with `"page":true`, which answers with `page`, the text, and `address`, where the console shows it (`/reviews` lists those that wait).

**The plan** holds `project`, `repository`, `startCommit`, `currentCommit`, `includesUncommittedWork`, `paths` when given, `files`, `linesAdded`, `linesRemoved`, `textBytes` (the size of the change's text as the reviewer is given it), `documents` (the spec and the plan, by path), `model`, `signIn`, `confirm`, `command` (the line that runs it) and a note that nothing has started. It gives no estimate of tokens, cost or time. The change is read with the reader of the page of what changed, and the files as they are now, so a review before the commit sees the work not yet committed.

**A run** makes the plan again and refuses a `confirm` that is not its own. It writes the text of the change under `.ai/scratch/review-change/`, makes a copy of the repository's files as they are (ignored files left out, the installed packages linked in) in a folder of its own under `/var/tmp`, outside the install so that the reviewer is given none of the install's instruction files, and starts one session through the starter every other session uses: sandboxed, counted against the spending limit, with the copy as its working folder and only writable place, and the tools that read and search files, write them and run a shell, where a test or a build goes through `heavy-run`. The real repository is read-only to it. The reviewer is given the brief, the text of the change as a file and the paths of the spec and the plan when they were named, and nothing of the conversation that made the change: the working notes of the work are not named to it. In a review for findings alone the install is still in view, read-only, so its shell could find them. In a review with marks the install is out of view: the reviewer is given copies of the spec and the plan and cannot read the notes, earlier reviews, the history or another project, and it keeps a count of heavy jobs of its own. It answers with `record` (the path), `outcome` (`read`, `unread` or `ended-early`, with `reason`), `findings` (the plain lines, the proven ones first), `tokens` as measured, `session` (how it ran: `sandbox`, `signInFound`, `refusedHosts`), `keptFiles` and `changeFolder`. The files the reviewer added or changed are kept beside the record, in a folder named like it with `.kept`, and the copy is removed. Never a second session.

**A run with marks** first runs what the close of the plan runs. When a check fails, no session starts, `outcome` is `check-failed` and the record holds the failed checks. Where no check at all ran for a change that is more than documents, `checks.notTried` names the tests of the change. After a session it holds `next` (`back`, `stopped` or `person`) and the `checks`. The project's own list for a full look is `review-full-look.yaml` in its folder, with `paths` and `people`.

**The record** is one file per review under `assistant/reviews/{project}/`, named by date and time, machine data that is never tracked. It holds the time, the project and repository, the two commits, the state of the files read, the documents given, the model, how the session ran, the files kept and their folder, the tokens and the time, the outcome and the findings. A finding has `kind` (`defect`, a defect the change brings in or leaves in the lines it touches, or `requirement-not-met`, a requirement of the spec or a done condition of the plan that the change does not meet), `certainty` (`proven`, when the reviewer ran something that shows it; `shown`, when it can state the failing case from the code; `suspected`, when it could do neither), `file`, `line`, `wrong`, `case`, for a proven one `ran` and `output`, the `requirement`'s id when there is one, and `placed`, false when the repository does not hold the file, which marks the finding as not placed. A proven finding that names no run is kept as shown. An answer that cannot be read in the brief's fixed shape is kept whole, marked unread, with no findings. A session cannot write the records: the sandbox shows them read-only and the generated settings deny the edit. The release build reads the last one for the `review` field of its answer.

**Kept files.** Each is kept as a plain file. In the place of a link stands a file of one line that says where it led; the link is not followed. What is no plain file or cannot be read is said in one line in its place, and a file that cannot be kept at all is named in the list with the reason. A folder that cannot be read, such as one nested deeper than a path can name, is named there too. A copy that cannot be removed does not lose the answer.

**Refusals**, each with its reason and nothing started: no `project`, `from` or `model`; an unknown project or one with no codebase; several repositories and none named, listing them; a starting point git does not know; an empty change, also after `paths`; a spec, plan or milestone that is not found; a trial, an install on a machine that cannot build the sandbox, with the trial's sentence (see `models-status`); a `confirm` that is not the plan's; and, on the subscription, an API key variable set in the environment.

## recall

**Read-only.** Print the relevance-scoped memory index as markdown (not JSON).

| Field | Type | Required | Description |
|---|---|---|---|
| `project` | string | no | A project name: the global core plus that project's memories. Without it, the global core alone |
| `titles` | boolean | no | True prints the global core as titles within 9,000 characters, the form the session-start hook injects: above about 10,000 a host replaces a hook's output with a short preview. Over the limit, the longest list gives up project and reference notes first, then later rules, and counts what it left out. Takes precedence over `project` |
| `budget` | number | no | With `titles`, the characters to stay within in place of 9,000. The session-start hook passes what the lines it printed before leave, the core rules among them where the root's `CLAUDE.md` does not load the sheet |

With workspaces mounted the output has one block per workspace, in mount order, each headed `## Memory index: workspace {name} (boundary: {boundary})` and followed by `Repo-owned, LLM-neutral. Read individual files under {folder}/ on demand.` and the selected pointers of that workspace's `memory/MEMORY.md`. A workspace with no index still gets its heading. Memories are scoped against the projects of all workspaces. The session-start hook prints the same blocks. With no `instance.yaml` the output is the single legacy block headed `## Operator memory index — assistant/memory/MEMORY.md`, unchanged. The command takes no `workspace` input: it always reads every mounted workspace.

## benchmark-run

Plan a harness benchmark round, or run a confirmed plan. **Spends model tokens only when given a `planId`.** A round runs each task under each configuration for a number of repeats, in a fresh run directory built outside every repository, and writes one immutable record per run. Tasks, configurations, pillars and the file shapes are described in `domains/it/benchmarks/README.md`. A round starts only on the operator's explicit request; the `benchmark` skill plans, shows the plan and waits for confirmation.

| Field | Type | Required | Description |
|---|---|---|---|
| `tasks` | string or string[] | for a plan | Task ids from the `benchmarks/tasks/` folder of any workspace (the old `domains/it/benchmarks/tasks/` is still read), or a set name such as `smoke` (a tag on tasks) |
| `configs` | string or string[] | no | Configuration names from the engine's shipped `domains/it/benchmarks/configs/` and the instance's own `assistant/benchmarks/configs/`, `off-<pillar>` for the generated configuration with one pillar off, or `pillars` for the whole pillar round. Default `pillars` |
| `repeats` | integer | no | Runs per task and configuration, 1 to 20, default 3 |
| `force` | boolean | no | Plan every pillar of a pillar round instead of reusing matched pairs from earlier rounds |
| `compare` | object | no | The rule of a comparison: `side` (the configuration that has to win), `against` (the one it is held against) and `margin` (by how many tasks, a whole number of at least one). Both must be in the round. It is written into the plan, and refused beside a `planId` |
| `planId` | string | for a run | The id a plan printed. With it, `tasks`, `configs` and `repeats` are ignored |

**Without `planId`** it validates the inputs, writes the round plan to `benchmarks/plans/<planId>.json` of the workspace holding the tasks (a round whose tasks come from more than one workspace is refused) and returns it with a `confirm` line. The plan lists the runs, the harness commit and a token estimate: per run, the median of past records with the same task and configuration, otherwise `unknown`; the total is `unknown` while any run is unknown. It starts no agent and spends no tokens. A code task is refused unless its check record is current and measures (see `benchmark-task-check`).

**A comparison of two sides.** A configuration may give `start`, a prepared folder with `common`, which every run of it gets, and `tasks/<task id>`, which is laid over it for that task. The run directory is a copy of the two with the task's code sources exported into it, and a task needs no harness source when every configuration has a start. A start that is not there, a link that leads out of it and a file on the list of secrets files are refused by path. The plan's `sides` holds each configuration's folder, its fingerprint and what it `holds`: `facts` in memory, knowledge `pages`, `decisions` (each numbered one) and other `notes`. A side that is an install with no fact and no knowledge page is refused unless its configuration has `noFacts: true`. A side that changed since makes the plan stale. A run may use the launcher and the command line of its side without a rule of its own. A round with no harness source and no pillar needs no harness commit: the plan and the records carry `engineVersion`, and the plan is stale when that version changed. How to prepare a comparison is in `domains/it/benchmarks/README.md`, "A comparison from the start".

**More than one session.** A task may give `then`, a second instruction for a session of its own in the folder as the first left it; `corrections`, one or two texts that continue the last session's conversation after a graded fail; and `noCommits`. A grader may name further repositories under `also`. The record then holds `sessions` (per start of the agent its id, tokens, time and `contextAtFirstAnswer`), `attempts` (per grading its grade and, at a fail, `claimedSuccess`), `corrections` (a number or `never`), `committed`, and `failure` when a later session ended the run; its tokens, time and cost are those of all sessions.

**Helper agents.** A run's `tokens` hold those of the helper agents its sessions started, which the host leaves out of what a session reports. `helperAgents`, in the record and in each of its `sessions`, gives their `count` and `tokens`, or the basis `unmeasured` when a record of the host is missing.

**The cap.** The configuration's cap holds for the run as a whole. A run whose later session the spending limit refuses is recorded as `interrupted` with the reason, and the round ends there.

**The pillar round.** `configs` of `pillars` (the default) expands to `full` plus one generated `off-<pillar>` configuration per pillar, each copying `full`'s model, effort, guard cap and agent command with that one pillar off. A pillar is reused rather than run when an earlier round holds both `full` and `off-<pillar>` for every requested task and repeat, on the same footing, and the harness history from that round's commit to the plan's touches none of the pillar's paths, line-edit paths or hooks and none of the shared paths (`CLAUDE.md`, `AGENTS.md`, `domains/it/agent-rules.md`, `.claude/settings.json`, `.claude/hooks/`, `mcp-server/src/`). `full` runs whenever any pillar does, and a reused pillar's pair always comes from one round. The plan's `pillars` lists each pillar as `run` with the reason, or `reused from <round> (harness <sha>, N commits ago)`. A task source of `harness` may give `commit: head`, resolved to the harness HEAD when the plan is made and stored per run, so the plan runs what it showed.

**With `planId`** it loads the plan, refuses one that is unknown, older than 24 hours, whose harness commit has moved, or that was already run, then runs every run in order: build the run directory, run the agent command, grade the answer by the task's properties (a code task: in a copy of the run directory write the hidden tests and run the task's command, then store `agent.diff` in the run directory; the command and the reading of the change run inside the sandbox), read the transcript figures and write the record with exclusive create to `domains/it/benchmarks/runs/<planId>/<runId>.json`. A timeout, a non-zero exit and a spent cap are recorded as outcomes (`timed-out`, `agent-failed`, `capped`), never thrown. The runner writes a `[n/total] <run> started` and `<outcome>` line to stderr per run, so a long round is not silent. Outcomes are `graded`, `timed-out`, `agent-failed`, `capped` and `interrupted`. Returns `{ planId, runs[], recordsDir }`, one `{ task, configuration, repeat, outcome, pass, tokens }` per run.

The default agent command is `claude -p … --output-format stream-json --verbose`: each record takes the result line's figures as before and gains `usage`, the subscription's five-hour and weekly utilization, reset times, limit status and `isUsingOverage` from the stream's last `rate_limit_event` (absent when the stream had none: unknown, never zero). A single JSON object, as a custom `agentCommand` may print, still parses with no `usage`. The night shift runs queued plans through this same runner, with a check before every run.

**Sign-in and money.** Every run's session is started through the install's model setting (see `models-setup`). On a key or a gateway a round spends money: each run is counted against the spending limit, the CLI is given the run's cap, and a session the limit refuses ends the round there, with the rule and the sentence in the answer and the runs not started listed; the earlier records stand. A run is `not-started` when its session was refused. A configuration that names its model keeps it. Only the operator raises the limit.

**Grading.** A code task whose check record does not say it ran inside is refused with the command that makes it again. A code grade has `grade.sandbox`; a grade without it was made outside. A record gains `changeNotKept`, the reason, when the run was graded and its change is not stored (larger than 16 MB, not read within 120 seconds, not readable, or a file of the run directory closed to reading; a folder closed to its owner is opened before the copy and graded). Where the sandbox cannot be built at the time of grading, the run is recorded as `interrupted` with no grade and the round stops with the rule `model-sandbox`. A copy for the grading past 2 GB (what files take or claim), 200,000 files and folders or 120 seconds, or a full disk, records the run as `interrupted` with no grade and the reason in `failure`, and the round goes on. A part nested deeper than a path can name is left out and `changeNotKept` says so. Settings are laid anew before each session, and the packages the task links before each command. A code grade may carry `notes`: what a command did not have or what was done for it. A record may carry `unread`: a transcript that was not read, with what only it tells `unmeasured`.

**The sandbox.** Every run's session runs in the sandbox, and on a trial none starts (see `models-status` and `docs/guides/sandbox.md`). Each record gains `sandbox` (`sandboxed`, or `open` in a record of 1.0.14 or earlier and in the product's own tests) and `refusedHosts` (each host the door refused the session, once, when there is one); a record written before has neither and reads as before. The answer gains `sandbox` at the round: `sandboxed`, `open` or `mixed`, and no field when no run says. A session refused on a trial ends the round with `stopped` set to the rule `model-sandbox` and the trial's sentence as the reason, which on Linux ends with `Install bubblewrap with: sudo apt install bubblewrap`, and `notStarted` listing every run left; no record is written for a run that did not start, so the plan can still be run once bubblewrap is installed. A run's file `agent.pid` is read-only inside the sandbox, so a run cannot put another process number there.

The runs root is the `benchmarkRunsDir` config key, the `AI_BENCHMARK_RUNS_DIR` environment variable, or `duncan/benchmark-runs/` under the user cache directory. A root with an ancestor holding `CLAUDE.md`, `AGENTS.md`, `.ai/` or `.git` is refused. Binary media are left out of every source of a run directory during the export, so their bytes are never copied: images (png, jpg, jpeg, gif, webp, bmp, tiff, ico, heic), video (webm, mp4, mov, mkv, avi), audio (mp3, wav, ogg, m4a), pdf and archives (zip, tar, gz, tgz, 7z), recognised by extension in any case; SVG is text and stays. A task opts back in with `keepMedia`: `all`, or a list of run-directory-relative globs. The record's `mediaLeftOut` gives, per source, the files and bytes left out, so a missing screenshot reads as a removal. The runner never deletes a run directory, and records are never edited or deleted by any command.

Exit 1 on a missing or stale plan, unknown tasks or configurations, invalid benchmark files (named per file), or an invalid runs root.

## benchmark-status

List the benchmark runs that are live now; read-only, no input. Returns `{ live: [{ round, run, pid, minutes }] }`: the round id, the run id, the run's process group id and the minutes since it started. A live run is one whose run directory holds `agent.pid` (written with the process group id while its agent or its grader command runs, removed when it ends) and whose process group is still alive; a stale file is ignored. The pid files sit under the runs root, so this works from any shell.

## benchmark-stop

Stop the live benchmark runs.

| Field | Type | Required | Description |
|---|---|---|---|
| `run` | string | no | A run id from `benchmark-status`; without it every live run is stopped |

It ends each run's whole process group, SIGTERM and then SIGKILL after a short grace period, so nothing the agent started (test runners, builds) survives. The run it stopped is recorded as `interrupted` and its round stops there; the earlier records stand. Returns `{ stopped, unverified }` in the shape `benchmark-status` lists. A group is signalled only when one of its processes is confirmed, through `/proc`, to be working inside the run's directory, so a pid file whose pid was reused by an unrelated process never kills it. Where that cannot be checked (no `/proc`), the run is listed under `unverified` and left running for the operator to stop by hand. An interrupt (Ctrl+C or SIGTERM) of the runner itself does the same for its current run. Every agent, grader and check command runs in its own process group, and a timeout ends the whole group the same way.

## benchmark-task-scaffold

Write a code task from a closed plan task. Starts no agent and spends no tokens.

| Field | Type | Required | Description |
|---|---|---|---|
| `project` | string | yes | Project name |
| `plan` | string | yes | The plan's file name |
| `task` | string | yes | The plan task id, such as `P1.1` |
| `shippedCommit` | string | yes | The commit that shipped the task |
| `base` | string | yes | The commit the task was started from |
| `repo` | string | no | Codebase key, default `duncan` |

It writes `benchmarks/tasks/<milestone>-<task>.yaml` in the workspace of the project: the instruction from the task's name and action, the hidden tests from the test files its `verify` names that exist at the shipped commit, the command from its `verify`, the harness at `head` and the codebase at `base`. It refuses to overwrite a task, a commit the repository does not hold, equal commits and a `verify` that names no test file. Every file the shipped commit changed that the harness also holds at the same path goes into the task's `omit`: in a self-hosting harness at `head` (Duncan benchmarking itself) the shipped change is already there, and the agent must not find it. Returns `{ taskId, path, hiddenTests, command, linkDependencies, omit }`.

## benchmark-task-check

Check that a code task measures something. Starts no agent and spends no tokens.

| Field | Type | Required | Description |
|---|---|---|---|
| `task` | string | yes | A code task id |

It exports the graded source at the base and at the shipped commit into temporary directories under the runs root, without the files a run is not given (media the task does not keep, and what its `omit` names), links the task's dependencies, writes the hidden tests into both, runs the task's command in each, in the sandbox a grading runs in (on a trial it is refused with the trial's sentence), records under `sandbox` how it ran, adds `notes` to a result where the command did not have something, and writes `assistant/benchmarks/checks/<task>.json` with an instance file (`domains/it/benchmarks/checks/<task>.json` without one, a place an instance file still reads): the task file's content hash, each result (exit code and a 2,000-character output tail), the verdict and when. The verdict is `measures` only when the tests fail at the base and pass when shipped; otherwise `refused` with the reason. Exit 0 with the verdict whatever it is. `benchmark-run` refuses a code task with no record, a refused one, or a task file that changed since.

## benchmark-report

Report a benchmark round from its records; read-only.

| Field | Type | Required | Description |
|---|---|---|---|
| `round` | string | no | A round id, default the latest |
| `format` | string | no | `text` (default) or `json`, with the same figures |
| `figuresOnly` | boolean | no | The verdict and the figures without a word of the tasks: a task is its number in the plan's order, and no task id, description, answer, file name, commit, path or output is in the answer. The names of the configurations stay |

For a round whose plan has `compare`, the verdict (`verdict` in JSON): one sentence that says whether the side passed, the winner of each task with its repeats, and per side the tasks won, the runs that were right, the tokens, the commits made against the task's word, the success claimed on a fail and the median context at the first answer. In a repeat a side does better when it is right and the other is not, or both are right and it took fewer corrections; it wins a task when it does better in more than half of the repeats; it passes when it won at least `margin` tasks more. A run that was not graded is not right. `tokensNote` says so when the side that won more tasks used more than twice the tokens. While runs are missing there is no verdict: `passed` is null and the sentence says how many are missing.

`helperAgentsUnread` is the number of runs whose helper agents could not be read; the text says so when there is one, since those runs are counted too low.

Per configuration: runs, success rate, median tokens per success, median wall time, median turns, median error ratio (failed over total tool calls) and outcomes other than graded. Per pillar: the delta against `full` (off minus full) for success rate and median tokens per success, computed per repeat index and shown as min, median and max, marked not separable where the two configurations' per-repeat ranges overlap; a reused pillar's delta comes from its own round, named. Also the runs whose answer claimed success on a fail, and the round's tokens against the budget: the `benchmarkRoundBudgetTokens` config key (positive integer; `AI_BENCHMARK_ROUND_BUDGET_TOKENS` overrides it) or the words `no budget set`. Every figure names its basis; tokens are the cost measure and dollars are notional. Exit 1 only for an unknown round. The same figures are on `serve` at `/benchmarks` and `/benchmarks/<round>`.

## night-queue

Manage the night shift's queue. Starts nothing. The night shift (see `night-shift-run`) runs the queued benchmark plans between 1am and 7:30, inside its budget; the records root is `assistant/night-shift/` (the `nightShiftDir` config key, or `AI_NIGHT_SHIFT_DIR`), and `assistant/night-shift/README.md` describes every file.

| Field | Type | Required | Description |
|---|---|---|---|
| `action` | string | yes | `add`, `list` or `remove` |
| `kind` | string | for add | `benchmark`, the only kind in this version; any other, including a codebase grant or an overnight task, is refused by name |
| `planId` | string | for add | A plan id from `benchmark-run` without a plan id; the plan must exist and not be stale |
| `note` | string | no | Free text kept with the entry |
| `id` | string | for remove | The entry id, the plan id in lower case |

`add` writes `queue/<id>.yaml` (`id`, `kind`, `planId`, `queuedAt`, `note`) and creates the queue directory on the first add. `list` returns `{ pending, done }`: an entry is done when a job record that ended it exists (`completed`, `failed` or `stale`, or any record that ran some of its runs, since a plan runs once), and pending otherwise, so a job skipped for budget is tried again the next night. The runner never edits or deletes a queue file; only `remove` does. Exit 1 on an unknown or stale plan, a refused kind, a plan already queued or an unknown entry.

## night-skip

Make one night run nothing. Starts nothing.

| Field | Type | Required | Description |
|---|---|---|---|
| `date` | string | no | `YYYY-MM-DD`; default tonight: today before 00:50, otherwise tomorrow |
| `reason` | string | no | Kept in the skip file and shown in the report |
| `undo` | boolean | no | `true` removes the skip |

Writes `skip/<date>.yaml`. A second call for the same date returns `alreadySkipped: true` with the file's content. A night with a skip file plans no jobs, takes no snapshot, and its report says it was skipped and why.

## night-weekly-override

Raise the weekly ceiling the nights may use, for the current seven-day window only.

| Field | Type | Required | Description |
|---|---|---|---|
| `ceiling` | number | yes | 0 to 1; the default ceiling is 0.5 |

It needs a usage reading on file from an earlier night or probe, since the reading names the window, and it refuses otherwise (and when the latest reading's window has ended). It writes `overrides/weekly-<resetsAt>.yaml` (`ceiling`, `setAt`), so the override ends with its window.

## night-shift-run

Run the night shift, or plan one with `dryRun`. **Spends model tokens when a benchmark plan is queued**, always inside the budget gate; started by the scheduler entry (`night-shift-install`) or by the operator.

| Field | Type | Required | Description |
|---|---|---|---|
| `dryRun` | boolean | no | Plan and report every job as `would-run` or `would-skip` with its rule, start no process, write under `nights/<date>/dry-run/` |

Refuses outside 00:50 to 07:30 local time unless `dryRun`. On the subscription it also refuses with `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_USE_BEDROCK` or `CLAUDE_CODE_USE_VERTEX` set, so a night on the subscription can never turn into money. On a key or a gateway a night costs money by design, up to what the spending limit and the gateway's budget leave, and the key in the environment is taken away from every session. A night is run once: a second start for the same date is refused, and a missed night is never caught up. In order:

1. the skip check; 2. a snapshot of the config root and every git repository under `codebases/` (HEAD, branch, local branches, stashes, `git status`, worktrees; remote-tracking refs left out, so a fetch counts as clean); 3. on the subscription, when a plan is queued, a probe (one line on the cheapest model, guard cap $0.05, in its own work directory with the night's settings) for a usage reading; a key and a gateway run no probe; 4. each queued benchmark plan, run by run through the benchmark runner; 5. the standing free jobs from `standing.yaml`; 6. the second snapshot; 7. `report.md` and `report.json`.

Jobs run one after another, each in its own process group. **The budget gate** runs before every job and every benchmark run, and skips with the rule and figures recorded. What decides depends on the sign-in. On the subscription the usage rules decide, as follows. On a key the spending limit decides (`spending-limit`) and `cutoff`. On a gateway the key's budget at the gateway decides where it can be read (`gateway-budget`), the amounts where they are set (`spending-limit`), and with neither the night does no model work (`no-budget`), and `cutoff`. The usage rules decide nothing off the subscription: `api-key` (an API key variable is set, refuses the whole night); `cutoff` (no job starts at or after 07:30); `limit-status` (a model job is skipped when the last reading's status is not `allowed` or it shows `isUsingOverage`); `near-limit` (five-hour utilization over 85%); `morning-free` (the window the job would run in must leave at least 30% free at 8am: utilization plus the estimate at most 0.70 when that window resets after 08:00, 0.85 otherwise); `weekly` (the nights have used over 50% of this week, or over the override). Free jobs are subject only to `cutoff`, and to `api-key` on the subscription. `spending-limit` skips a model job when no amounts are set (on a key), when `spending-limit.yaml` is wrong, or when less than five cents is left of the least of the session's, the day's and the month's amount; `gateway-budget` when the key's budget, read before each job and each run of a round (10 seconds at most), has less than five cents left; `no-budget` when a gateway has no amounts and its budget cannot be read. Each of these ends the night's model work. Three more rules end it: `money-refused`, when the vendor or the gateway refused a session over money, with no retry, `sign-in`, when a hold is on the install or the service refused the credential, and `model-sandbox`, on a trial, when this machine cannot build the sandbox. The job that was refused is skipped with that rule and the trial's sentence as the reason (`This install is a trial of Duncan, since this machine cannot build the sandbox: <reason>. ...`); each model job after it is skipped with `model work was stopped earlier tonight by model-sandbox`, and the free jobs still run. On the subscription a job's estimate is the median five-hour change of past runs of the same task and configuration (the probe: the probe), and an unknown estimate counts as 20 points. After every model job and run the usage is re-read: on `limit-status` or `near-limit`, or a run cut by the limit (`cut`), no model job starts again that night and the free jobs still run. A free job's timeout is cut so it ends by 07:55. A free job whose command is heavy (a test suite, a build, a type-check, lint, recognised as `heavy-run` recognises them) is run through the harness's own `heavy-run`, so it sizes itself around anything a session left running; the dry run shows the wrapped command.

A memory compaction's plan is read only when it is a plain file; a link or anything else fails the job with the reason that it is not a plain file of the job's folder, and memory is unchanged.

Files in `nights/<date>/`: `money.json` (on a key or a gateway: the limit's standing and the key's budget at the end of the night, which the report reads), `plan.json`, `jobs/<jobId>.json` (written once, never edited: kind, source, start and end, outcome, skip rule and figures, usage before and after, tokens, notional cost, round and run ids, exit code and a 2,000-character output tail), `jobs/<jobId>.out` (a free job's whole output, at most its last 1,000,000 characters, when it is longer than the tail; named in the record's `outputFile`), `snapshot-before.json`, `snapshot-after.json`, `report.md`, `report.json`, `runner.log` and, while it runs, `runner.pid`. Every model job's session (the probe, each run of a benchmark round, each compaction) runs in the sandbox unless the install's setting says open, and its record carries `sandbox` (`sandboxed`, `open` or `mixed` for a job whose sessions differ) and `refusedHosts`; a job that started no session carries neither. Model jobs run with generated settings: permission mode `dontAsk`, reads anywhere, edits and writes only under the job's work directory and the night's directory, and `rm`, `git commit`, `push`, `reset`, `restore`, `clean`, `checkout`, `switch`, `stash`, `branch -d`/`-D`, `worktree remove` and the benchmark runner denied. Job work directories are under `nightShiftWorkDir` (`AI_NIGHT_WORK_DIR`, default `duncan/night-shift/` under the user cache directory), refused when an ancestor holds `CLAUDE.md`, `AGENTS.md`, `.ai/` or `.git`. `AI_NIGHT_CLOCK` (an ISO time) starts the runner's clock at that time, for tests. Exit 1 on a refusal.

## night-status

List the live night; read-only, no input. Returns `{ live: [{ date, pid, group, minutes, verified, current? }] }` with the current job (`jobId`, `kind`, `minutes`, `group`, `verified`). A night is live when its `runner.pid` names a living process that sits in the recorded process group, with some process of the group working in the config root; a stale file or a reused pid is not listed. Benchmark runs started by hand are not listed here (see `benchmark-status`).

## night-stop

Stop the live night. SIGTERMs the runner, which ends the current job's whole process group, records the job as `interrupted`, takes the second snapshot and writes the report; a runner still alive after 30 seconds is killed with its job's group. Returns `{ stopped, unverified }` in the shape `night-status` lists; only a runner confirmed as the night's own is signalled, and benchmark runs started by hand are never touched.

## night-report

Print a night's morning report, recomputed from its records; read-only.

| Field | Type | Required | Description |
|---|---|---|---|
| `date` | string | no | `YYYY-MM-DD`, default the latest night |
| `format` | string | no | `text` (default) or `json`, with the same figures |

In this order: any change outside the night's own files from the two snapshots (or "clean"), the usage at the start and the end, how many jobs were planned and ran, how long they took and what the plan left out and why (`planned` in the JSON), each job with kind, start and end, outcome, tokens, notional cost and the change in five-hour and weekly use (each row links its record, `jobs/<jobId>.json`, and a job that ran a benchmark round also links the round's page in the console, `http://localhost:7317/benchmarks/<round id>` (`roundPage` in the JSON), with the `serve` command named under the table), the findings of each free job that ran, the skips with their rules and figures, and the queue left for the next night. **Findings** are read from the job's whole output, or its tail for an older record: for `validate`, the violation count, each violation's rule, artifact and identifier (at most 10, the rest counted; from a cut tail, what is left of it and how many more the summary counts) and the exempted count; for a test run, Jest's or Vitest's counts, or heavy-run's totals over every shard, and the failing tests; for a usage report in JSON, its total, window, share with no project and top three projects (`usage` in the JSON); for a job that exited non-zero, the last 10 lines of its error output; otherwise a line saying the output was not read, with the record linked. **How the sessions ran.** When some job of the night carries `sandbox`, the table has a column `ran` after `outcome`: `inside the sandbox`, `open, outside the sandbox`, `some inside, some open`, or `-` for a free job and a skipped job. A night recorded before has no column. Once, right under the title, a night whose sessions were not all sandboxed says so: `This night's sessions ran open, so no model job of tonight was sandboxed.`, or `Some of this night's sessions ran open and some inside the sandbox.` Only a night of 1.0.14 or earlier, or of the product's own tests, ran open. A sandboxed night has no such line. After the table, a job whose door refused a host has the line `- <jobId>: the door of the sandbox refused this host, which a session asked for: <host>.` (`these hosts` for more than one). A session refused on a trial shows under Skips with the rule `model-sandbox` and the trial's sentence, which begins `This install is a trial of Duncan`. The JSON has `jobs[].sandbox`, `jobs[].refusedHosts` and, at the top, `sessions` (`sandboxed`, `open` or `mixed`; absent when no job says).

On the subscription costs are notional (tokens at API prices; nothing is billed). On a key or a gateway the usage section names the sign-in (`signIn` in the JSON) and gives what the night counted, what is spent and left of the day and the month, the warning when its share was passed, and for a gateway the key's budget where it is known (`money` in the JSON), and the cost is counted money; a report of a night before the sign-in was recorded reads as it did. The runner writes the same into `report.md` and `report.json`. Exit 1 only for a night with no record.

## night-shift-install

Print the Windows Task Scheduler commands for the night shift; runs nothing and creates no task, no input. Returns `{ create, delete, action, note }`: `create` is a `schtasks /Create` for a daily task named `duncan night shift` at 00:55 whose action is `wsl.exe -d <WSL_DISTRO_NAME> -- bash -l '<engine folder>/scripts/night-shift.sh'`, the launcher's absolute path, and `delete` is the matching `schtasks /Delete`. In an install (the engine in `engine/{version}/`) the action names the launcher at the root instead, `bash -l '<root>/duncan' night`, and the launcher hands the word `night` over to the night script of the engine version `instance.yaml` names, so the task survives an update; the length limit is checked on that action. The launcher `scripts/night-shift.sh` takes the folder above its own as the engine and finds the root as the command does (`DUNCAN_ROOT` when it names a folder, else the folder above `engine/{name}/` when that holds `instance.yaml`, else the engine folder itself), makes sure `nights/` exists under the records root the runner uses (`AI_NIGHT_SHIFT_DIR`, else `nightShiftDir` in the root's `config.json`, or in `mcp-server/config.json` where the engine is the root, else `assistant/night-shift/`; without node, the variable or the default), clears `NODE_OPTIONS`, runs the engine's `node mcp-server/dist/cli.js night-shift-run '{}'` with the root as the working folder and as `DUNCAN_ROOT`, and appends everything it prints to `nights/runner-launch.log`. It exists because the scheduler caps a task's command at 261 characters: when the action would still be longer (a very long path), the command refuses and names the limit and the length. The path is quoted so spaces survive. Paste the commands into a Windows cmd prompt, not PowerShell, which escapes quotes differently. The task runs only while the operator is logged on to Windows (the Task Scheduler default), and the PC must not be asleep at 00:55. Exit 1 when `WSL_DISTRO_NAME` is not set.

## models-setup

Set where the install's models come from, and test it with no model run. Writes the `models` key of `config.json` at the root, every other key as it was, only when the test passes, and lifts a hold.

| Field | Type | Required | Description |
|---|---|---|---|
| `signIn` | string | yes | `subscription`, `key` or `gateway` |
| `credentialFile` | string | for a key or a gateway | The absolute path of a file that holds the credential alone on one line. It must be outside the install and every workspace and readable and writable by its owner alone (`chmod 600`), or it is refused with the path and the reason, never the content. The credential is never printed, logged or recorded |
| `workspace` | string | no | A mounted workspace whose `modules.yaml` holds the shared part under `models:` |
| `address` | string | for a gateway | `https://`, or `http://` for this machine itself; no user name, password, query or fragment |
| `credentialKind` | string | for a gateway | `bearer` or `api-key`, the header the credential goes in |
| `names` | object | no | `light`, `standard`, `frontier`: the model name for each class, defaults `haiku`, `sonnet`, `opus` |
| `nameHeader` | string | no | For a gateway: the header a session's name goes in, for example `x-litellm-customer-id`. No header that carries the credential, the connection, the length, kind or encoding of the body, or the version or betas of the service. Kept as it was when not given |
| `takenOut` | array | no | For a gateway: further headers no session may send, under the same refusals as `nameHeader`. Kept as it was when not given; `[]` empties it |
| `confirm` | string | no | The gateway's address, given back after it was shown |

The shared part (`address`, `credentialKind`, `names`, `budgetPath`) may sit in `modules.yaml` of the workspace named; the machine's part wins. `nameHeader` and `takenOut` are the machine's part alone, since a session writes the workspaces, and are refused in the shared part; a key and the subscription leave them out, and `models-setup` given one beside either refuses before anything is sent. A session with a name has it put on each request to the gateway. With `nameHeader` set, the headers LiteLLM reads a customer or a cost's heading from are taken out of every session's requests. `budgetPath` is the path on the gateway's address that tells what a key has spent and may spend, `/key/info` when absent. With `signIn` `key` or `subscription`, an `address`, `confirmedAddress`, `credentialKind` or `budgetPath` in the machine's part is refused: no session starts, and `models-status` shows which entry it is. `models-setup` given one refuses before anything is sent (`budgetPath` is no field of the command). In a shared part `address`, `credentialKind` and `budgetPath` are no problem, and `models-status` says on its `address` line that a shared address does not count for the sign-in. A gateway's address is shown first with the line to confirm it, and nothing is sent and nothing written until it is confirmed; an address that later changes stops every session until it is confirmed again. The test asks the vendor or the gateway for its list of models with the credential: a refused credential, an address that does not answer, and a name the gateway does not list each give their own message and write nothing; a service with no list of models says so and checks neither. For the subscription it says that the first session is the test. Returns `{ configured, signIn, notes, settingsFile, holdLifted }`, or for an unconfirmed gateway `{ configured: false, address, from, confirm, notes }` with the line to run. Exit 1 on a refusal.

## models-status

What the next model session would use, one line each; **read-only**. Starts nothing and sends nothing unless given `check`.

| Field | Type | Required | Description |
|---|---|---|---|
| `check` | boolean | no | On a gateway, ask it for the key's budget with the key |

Returns `signIn`, `address`, `credential` (in place, or why not usable), `models`, `hold`, `environment` (the names, never the values, of variables here that a session does not get) and `problems`. It returns `names`, one line, where `hostProgram` is set, so that sessions may have a name, and no header is in effect. On a key and a gateway it also returns `spending`: `amounts`, `today` and `month` (counted, of the amount, and left), `setAside` (what sessions with no end hold, counted at their caps), `warning` and, on a gateway, `budget`. A key with no amounts says that no session will start and gives the line that sets them. The subscription has no `spending`.

It also returns `sandbox`, which says whether the install is full or a trial (the guide is `docs/guides/sandbox.md`), from the machine alone, in three lines and a fourth where it applies:
- `install`: `full: this machine can build the sandbox, and the sessions Duncan starts run in it`, or `trial: this machine cannot build the sandbox: <reason>. A trial has the workflow: ... It lacks everything Duncan starts by itself, a model session: ...` followed by what makes it full: on Linux `The install becomes full once bubblewrap is installed. Install bubblewrap with: sudo apt install bubblewrap`, elsewhere `An install becomes full on Linux with bubblewrap installed.`
- `machine`: `can build the sandbox: bubblewrap 0.9.0` with the version found, or `cannot build the sandbox: <reason>`, followed on Linux by `. Install bubblewrap with: sudo apt install bubblewrap`, where the reason is that bubblewrap is not installed, that the system is not Linux, that its version is older than 0.8.0 or the kernel's refusal.
- `sessions`: `sandboxed`, or on a trial `would be refused: ` followed by the trial's sentence, the one the starter refuses every session with: `This install is a trial of Duncan, since this machine cannot build the sandbox: <reason>. The workflow works here; what Duncan starts by itself, a model session, does not.` and what makes it full.
- `oldSetting`, only where the file `session-sandbox.yaml`, which until 1.0.14 could run sessions outside the sandbox, is still at the root: `<path> is no longer read, whatever it says: the sessions Duncan starts run in the sandbox, or are refused on a trial. It may be removed; Duncan leaves it in place.`

**No setting opens a session.** Nothing a person or an agent writes makes a session run outside the sandbox: the file named above is not read, and no variable of the environment or argument of a command does it. A session runs inside the sandbox or does not start.

## models-limit

Set the spending limit of an install that pays per use. **Only a person changes it.** It shows the old and the new amounts side by side and writes `spending-limit.yaml` at the root after the person types `yes` in the terminal; any other answer changes nothing.

| Field | Type | Required | Description |
|---|---|---|---|
| `month` | number | the first time | Dollars per calendar month of the machine's local time |
| `day` | number | the first time | Dollars per day |
| `session` | number | the first time | Dollars per session |
| `warnShare` | number | no | The share of the day or the month at which it warns, `0.75` when absent |

The amounts are above zero, the session's no more than the day's and the day's no more than the month's. Fields not given keep their values. It refuses, changing nothing and before anything is read, when `CLAUDE_CODE_CHILD_SESSION` is set (an agent runs it) and when stdin and stderr are not both a terminal, and the refusal gives the line a person can type, which is how an agent proposes a change. A `spending-limit.yaml` that is wrong is replaced whole. The shipped settings and those of every session Duncan starts deny agents the command, edits to `spending-limit.yaml` and edits under `assistant/models/`, where the count is kept. This stops a mistake and not a determined agent running as the same user: the limit at the vendor is the wall (`docs/guides/model-setting.md`).

Before each session on a key or a gateway the starter reads the count (`assistant/models/spending/<YYYY-MM>.jsonl`, a file per month, nothing rewritten), sets aside the session's cap under a lock and gives the CLI that cap. A refusal says the amount reached, what was spent, and when it opens again or the line that raises it. A session with no end counts as its cap. A count that cannot be read, for example a line cut by a power cut, refuses every session and names the file and line; a lock left behind is named in the refusal and removed by hand. Returns `{ changed, file, old, amounts, spentThisMonthUsd, notes }`. Exit 1 on a refusal.

## heavy-run

Run a heavy job (a test suite, a build, a type-check, lint) sized to the memory the machine has left. Agents put it in front of every such command, in any codebase; the `heavy-guard` PreToolUse hook denies the bare form, in Bash and in PowerShell, and gives the wrapped one, which is written for the Bash tool and runs as it stands: a variable is left for the shell to fill in, and after a `cd` into a folder that a variable names the line gives no folder of its own. A pattern such as `src/*.ts` is handed on as written and not expanded. The hook never changes a command by itself, since a rule of yours on the command as it was written would then no longer hold. Built after the WSL VM went down four times under a default-worker Jest suite beside an Angular production build.

| Field | Type | Required | Description |
|---|---|---|---|
| `command` | string[] | yes | The job as an argv array: `["npm","test"]`, not `"npm test"`. It is run without a shell; on Windows it is started through Git Bash, which finds `npm` and `npx`, with each word handed over as it is |
| `cwd` | string | no | Where the job runs, default the current directory; a relative path is resolved against it |
| `kind` | string | no | `test`, `build`, `typecheck`, `lint` or `other`; inferred from the argv when left out |
| `timeoutMinutes` | number | no | How long one wait may last before giving up, default 30. It does not limit the job |
| `limitMinutes` | number | no | How long the job itself may run, counted from its start and over all its shards, never the wait. None by default, and a job without one is never ended for its age. At the limit the job and all it started are ended, no further shard starts, and the run says that it reached its limit and what it last did |
| `format` | string | no | `text` (default) or `json` |

**Exit codes.** The job's own, 75 when it could not start (the wait timed out, or it can never fit), 124 when heavy-run ended the run, at its limit or after its Jest said it was over, and 130, 143 or 129 when heavy-run was told to end.

**What it runs.** The kind and the tool come from the argv: `npx`, `npm`/`yarn`/`pnpm` test and run forms (the script is read from the `package.json` of `cwd`, following chained scripts such as `npm run lint && npm run build && npm test`), and the tools `jest`, `vitest`, `tsc` (`typecheck` with `--noEmit`, else `build`), `ng build`/`test`/`lint`, `nest build` and `eslint`.

- **A Jest or Vitest run** (one test runner and nothing else) is split into shards with the runner's `--shard` option and run one shard at a time. Each worker is estimated at the per-worker peak of a default run, so when fewer workers fit than a default run uses (one per core, less one), the files are divided over that many more shards. Each shard gets `--maxWorkers=N` (or `--runInBand`, or Vitest's `--no-file-parallelism`, for one) and `--passWithNoTests`; the command's own worker options are replaced. Never more shards than test files (Jest is asked with `--listTests`; Vitest is not listed). A run that names its tests runs whole with the workers that fit. A shard starts with the workers that fit at that moment, never more than planned, so a dip in memory slows it rather than holding it back; it waits only when not even one process in band fits. Exit codes and failing test names are combined over the shards.
- **Any other heavy job**, and a test run inside a chained script, runs whole once its estimated peak fits. A job run whole also waits for every other job run whole, so two unsplit heavy jobs never run together; shards only wait for memory.

**Capacity.** `MemAvailable` from `/proc/meminfo` (Node's free memory where there is none) less the headroom less the estimated peaks of the registered jobs still running. A running job's current use is already out of `MemAvailable`, so the reading errs towards waiting. Configuration in `config.json` at the root: `heavyHeadroomMb` (default 4096; `AI_HEAVY_HEADROOM_MB` for one session), `heavyJobsDir` (default `duncan/heavy-jobs/` under the user cache directory; `AI_HEAVY_JOBS_DIR`) and `heavyJobEstimates`, any of `testInBandMb` 2048, `testWorkerMb` 1024, `typecheckMb` 1536 (tsc and nest build), `buildMb` 4096 (ng build and ng test), `lintMb` 1536 and `otherMb` 2048.

**The registry.** One JSON file per running job (`id`, `pid`, `pgid`, `runnerPid`, `argv`, `cwd`, `kind`, `estimatedPeakMb`, `startedAt`, `shard`, `start`, and what the job does: `stillSince`, `wroteAt`, `lastLine`, `isCpuUnknown`, `workspace`), written under a lock before the job starts and removed when it ends. A job goes with its heavy-run: an interrupt, a request to end or the end of its terminal (SIGINT, SIGTERM, SIGHUP) ends the job and all it started within two seconds, also a job that does not listen, on Windows the job and its children. A heavy-run killed outright can end nothing: its job goes on and counts. An entry whose process and group are gone counts as gone and is deleted by the next reader, and so does one whose process number a later process has: the entry records when its process started, and one of an earlier version is judged by its age. Every session and the night runner share it. The last line of a job is read by every session that sees the registry, as its command and folder are, and goes with the entry. Before it is written, what has the form of a secret (the product's own rules) and the password in an address are shown as `(hidden)`; in what heavy-run tells a waiter, a job of another workspace than the reader's shows no last line, only that it wrote and when. A command that must outlive its terminal is started with `setsid`, not `nohup`: Node takes the ignored signal back.

**What a job does.** The heavy-run that started a job looks every few seconds at the processor time of the job and of all it started, and at what it last wrote. Used no processor time means less than one hundredth of one processor, and a process that ends or starts counts as work. Where the system does not say what a process used (Windows, macOS), only the silence is told. All of it is measured by a clock that no sleep of the machine and no set of the time of day moves. The last line is cut to 160 signs and shown without colours and unseen signs.

**What is over, and only that, is ended.** A Jest whose run is completed and which does not exit says so itself: `Jest did not exit ...`. heavy-run gives Jest a time of its own for that statement with each run (`--openHandlesTimeout`, where the Jest installed for the folder has it), so that text a test prints is not taken for it. When the statement has come and the job then has used no processor time for half a minute, its heavy-run ends it. The run is no pass, whatever its tests said: it ends with 124, its counts and failing tests are told as read, something a test opened is still open (`--detectOpenHandles` names it), the shards that follow run, and no close takes it for a pass. A command that has `--detectOpenHandles`, `--forceExit` or a time of its own, a chained script and a Jest that does not know the setting are left as they are: told, never ended. A process a test left running that works too little to be counted, such as one that only sends a little each second, is ended with it. Nothing else is ever ended, however long it stands still, since a job may wait for a network, a container or a person; only a limit you set ends one.

**Inside a heavy job.** A job is handed `DUNCAN_HEAVY_JOB`, the entries of the jobs it is part of. A heavy-run it calls does not wait for those and does not count their memory; every other job counts as before.

**Examples.**

```
# The clone's Jest suite
node /path/to/duncan/mcp-server/dist/cli.js heavy-run '{"command":["npm","test"],"cwd":"/path/to/repo/mcp-server"}'
# An Angular production build
node /path/to/duncan/mcp-server/dist/cli.js heavy-run '{"command":["npx","ng","build","--configuration","production"],"cwd":"/path/to/app"}'
# One test file
node /path/to/duncan/mcp-server/dist/cli.js heavy-run '{"command":["npx","jest","src/__tests__/night-report.test.ts"]}'
```

**Reading the output.** heavy-run's own lines start with `heavy-run:`; the job's output passes through between them.

- `heavy-run: test (jest), 3 shards of 12 workers: 12.6 GB free for heavy jobs fits 12 workers at 1.0 GB; a default run spreads 210 test files over 31 workers, so 3 shards of 12` is the plan and why.
- `heavy-run: shard 2/3 (12 workers, est. 12.0 GB): npm test -- --maxWorkers=12 --shard=2/3 --passWithNoTests` starts a shard, and `heavy-run: shard 2/3 exit 0 in 41s (70 passed, 0 failed)` ends it.
- `heavy-run: waiting (3 min) for 4.0 GB; 1.2 GB free for heavy jobs (15.2 GB available - 4.0 GB headroom - 10.0 GB held by 2 jobs): pid 1234 test shard 1/4 "npx jest" in /repo, 2 min, 2.0 GB` is printed when a wait starts and every minute after it; `waiting ... to finish: one job run whole at a time` names the job run whole it waits for.
- A job that has stood still for a minute or more is told as such in brackets, in the waiting line, in the line that gives up and in `reason`: `pid 1234 test "npx jest" in /repo, 9 min, 2.0 GB (it has used no processor time for 7 min, it last wrote 7 min ago: "Ran all test suites.")`. The words in quotes are the job's own. A job that works reads as before. Where its heavy-run is gone and the job is not, the brackets say `the heavy-run that started it is gone and the job goes on: only the person ends it, by its process group 1234`. An agent ends no other's job: it tells the person.
- An entry nobody has touched for a minute is told as `nobody has watched it for 4 min`, with no figure of processor time, and neither is one whose heavy-run is gone.
- Where something the job left in a session of its own holds its output after the job was ended, the run does not wait for it: it says `left alive, holding the job's output: process 1234` and leaves it.
- After five minutes without processor time, and every five minutes after, the owner's own output says `heavy-run: the job has used no processor time for 5 min, ...; it goes on`.
- The closing `heavy-run summary:` gives the outcome (`ran`, `timed-out`, `never-fits`, `interrupted`), the exit code, wall time, time waited, each shard's exit, duration and counts, the test totals and every failing test.

A `cwd` that does not exist or is a file is refused at once with its whole path and which of the two it is (exit 1), also when the folder goes while the job waits.

With `format` `json`, stdout carries only the summary (`command`, `cwd`, `kind`, `tool`, `outcome`, `shardsPlanned`, `shardsRun`, `workersPerShard`, `reason`, `capacity`, `shards[]`, `counts`, `failingTests`, `waitedMs`, `wallMs`, `exitCode`, and `remembered` as below) and the job's stdout and heavy-run's lines go to stderr.

**When a whole pass is remembered.** heavy-run always runs what it is given and reads no record of what passed. When it was given the whole suite of a package and nothing more, and the suite passed, it writes the record `tests-for` writes for a whole run of its own, so `tests-for`, the hook at a turn's end and the closes do not run the suite again on the same tree. The whole suite is `npx jest` or the package's own `npm test`, judged as `complete` judges a command of a plan. All of this has to hold:

- the folder is a package of a project of a mounted workspace, as `tests-for` finds packages, and its runner is Jest;
- every shard that was planned ran and ended with 0;
- the files read before the first shard are the same after the last;
- none of the variables a hook sets is set: `CLAUDE_PROJECT_DIR`, `DUNCAN_ROOT`, `DUNCAN_STARTED_SESSION` and `DUNCAN_SESSION_WRITES_NOTHING`;
- the build the project's map names for the package is not due. That build command, run through heavy-run in the package's folder and ended with 0, is remembered from its start.

So a run that names a test file, gives an option such as `-t`, fails, is interrupted or loses a shard is not remembered. After a test run one line on stderr, in both formats, says what became of it: "heavy-run: the pass of the whole suite of {package} is remembered: tests-for and a close do not run it again while the files stay the same", or "heavy-run: the tests passed, and this is not remembered as a pass of the whole suite: {reason}", or, when the run did not pass, "heavy-run: no pass of the whole suite is remembered: {reason}". The summary holds `remembered` (`{ package, written, reason }`, the reason only when `written` is false) for the whole suite of a package Duncan knows, and for no other command.

**Exit codes.** The job's own (the first failing shard's for a split run); 75 when a wait timed out, or at once when the job's estimate is more than the machine's memory less the headroom (`never-fits`: run its parts separately); 130 or 143 when interrupted; 1 for invalid input.

## tests-for

Pick the tests of a project's change, each with the reason it was picked, and with `run` run them through `heavy-run`'s own function and remember what passed. It reads git in the project's codebase and changes nothing there. The guide is `docs/guides/targeted-tests.md`.

| Field | Type | Required | Description |
|---|---|---|---|
| `project` | string | yes | A project of a mounted workspace with a folder under `codebases/` |
| `files` | string[] | no | The changed files, as paths from the project's codebases folder or absolute, instead of the change read from git; not with `since` |
| `since` | string | no | A commit: the change is the files that differ from it now, working files included; not with `files` |
| `all` | boolean | no | Pick the whole suite; not with `files` or `since` |
| `run` | boolean | no | Run what was picked: the build first where the map names one and is due, then the tests, one package after the other |
| `again` | boolean | no | Run the picks of the last change once more; with `all`, run the whole suite although it passed on these files |
| `folder` | string | no | A working copy of the project to read; without it those of the tasks in progress, else `codebases/` |
| `seen` | boolean | no | Alone beside `project`: mark the failed whole runs of the night as seen, on the person's word |

**The change.** What differs from the files as they were when their tests last passed through this command: staged, unstaged and new files, whatever commits lie between, ignored files left out. With none kept, what differs from the last commit. Nothing changed since a pass is an answer of its own, with when, and runs nothing.

**The same tree.** A record of a pass stands only for the tree it was made on. Two trees are the same when the repository holds the same paths that git tracks or sees as new and does not ignore, and each path has the same content, or the same target for a link, and the same executable bit. Left out are what git ignores, the installed packages and the built output among it, and what is no file: an empty folder, a repository nested in this one. A new time of change and what is staged count for nothing. Where a state or a record cannot be read, the tests run.

**The version field.** A `package.json` or `package-lock.json` at the package's top in which only the version changed is no change of the configuration and does not pick the whole suite. The version means three fields: the top-level `version` of `package.json`, the top-level `version` of the lock file, and the `version` of the entry with the empty name under its `packages`. Such a file is still a changed file, so a test that imports it, names it or is mapped to it is picked, and the answer names it under `versionOnly`. Any other field changed with it picks the whole suite, and so does a file named by hand or one whose text before is not known, such as after a record from before 1.0.20. This holds for the picks only: with `all`, and at the close of a plan, a tree with another version is another tree and the whole suite runs.

**How a test is picked.** Four sources, each named in the answer with its reason: `changed` (the test file itself), `imports <file>` (Jest's own listing of the tests related to a changed file; one call per changed file while there are twelve or fewer, one call for all above that), `names <file>` (the test's text names a changed file that nothing imports, by its path or its file name, a common name such as `index` or `README` counting with its folder) and `map line <n>` (a line of the project's map). A changed file no test was found for is listed under `noTestFound`. The whole suite is picked, with its cause, when the map marks a changed file `shared`, when a Jest configuration, `package.json`, a lock file or `tsconfig` of the package changed in more than its version, when more than half of the test files are picked, or with `all`. A package whose runner is not Jest is named and nothing is picked.

**The answer.** `{ project, packages: [{ package, runner, status, message, basis, changed, count: { picked, of }, picks: [{ test, reasons }], whole, noTestFound, versionOnly, passedAt, command }] }`. `status` is `picked`, `whole`, `nothing-to-run`, `nothing-changed`, `unsupported` or `again`; `command` is the heavy-run line that runs the picks. With `run` the runner's output passes through as heavy-run prints it, each package is announced by a `tests-for:` line, the answer ends the output with `exitCode` and each package's `outcome` (`ran`, `build`, `exitCode`, `passed`, and `missed` after a miss), and the exit code is the tests' (the build's when the build failed, 75 when the runner could not start).

**Keeping what passed.** A pass keeps the state of the files as it was read before the run; a failure keeps the earlier one. A call that names `files` or `since`, or runs `again`, keeps only its picks and never says the change passed. A whole run that passes keeps the state as the last whole run and starts the list of picks since afresh. A whole pass by any of five ways stands for `tests-for`, the hook at a turn's end and the closes of a task and of a plan: `heavy-run` of the whole suite, `tests-for` with `run`, the hook's check, the close of a task whose picks were the whole suite, and the close of a plan. A whole run in which a test failed keeps no state, also when the failure is judged flaky or broken before, so the next of them runs the suite again. A whole run that fails after an earlier whole run passed names the failing test files that no pick since had chosen as missed, with the files that differ from that run, in one line, `tests-for missed: {json}`, which the night's findings read.

**The map.** `workspaces/{ws}/projects/{project}/test-map.yaml`, a list `repositories`; each entry has `path` (a package below `codebases/`) and, all optional, `lines` (each with `changed` and `tests`, both patterns from the package's folder), `shared` (patterns whose change calls for the whole suite), `build` (a command as a list of words) and `from` (the patterns the build reads, default every file). A file of the same git repository outside the package is written with its path climbing out of the package, as `../docs/**`. A wrong map is refused with its line number and field, and so is a package that does not exist or a `tests` pattern that matches no test file; no map is no error.

**Refusals.** `Invalid tests-for input` (a missing or unknown field, `files` with `since`, `all` with `files` or `since`), `Unknown project "x"` (in no mounted workspace), `Project "x" has no codebase` and `The map of x is wrong` (the problems are under `details.problems`), and a commit that is not one.

**Files.** The map above, and machine data that is never tracked under `assistant/tests/{project}/passed.json`: for each package the state of its repository's files when its tests last passed, the same for the last whole run that passed, the test files picked since that run, the last picks, when the build last ran, and with each state a second fingerprint of `package.json` and `package-lock.json` made without their version.

**Leaving out what the install ships.** The key `withoutShipped` of the install's settings file, `config.json` at the root, is a list of entries of the host's generated settings that a person does not want, written as the generator's own reports print them, such as `permissions.allow: "Bash(npm test:*)"`. The generated settings leave them out at every generation and upgrade; an entry that is not shipped is reported by name, and a denial left out is named in the answers of `gen-init-files` and `upgrade`, since it is kept and not endorsed.

## what-changed

Make the page that shows what changed in a project's code: the outcome, the map of the changed files, at most seven stops with before, now and the code, and every file in full on request. The change is read from git; the words are the agent's, written from what the session knows (the `what-changed` skill says how). The command reads git and never writes it, starts no model run and needs no network.

| Field | Type | Required | Description |
|---|---|---|---|
| `project` | string | yes | A project of this install; a name that is no project is refused |
| `name` | string | yes | The page's name, kebab-case; making a page of the same name replaces it |
| `title` | string | yes | States the outcome in words a person who was not there understands |
| `lead` | string | yes | One to three sentences |
| `repositories` | array | yes | One or more `{folder, from, to?}`: `folder` is the project's codebases folder itself or one below it (a relative path is read from the root; linked worktrees are folders like any other), `from` the commit the change starts from (a hexadecimal hash of four or more digits, or `HEAD`), `to` the commit it ends at. With no `to` the change runs up to the files as they are now: staged, unstaged and new files that are not ignored |
| `stops` | array | yes | One to seven `{title, before, now, code}`; `code` holds one or more pieces `{file, from, to, repository?, notes?, leftOut?}` |

A piece names the file (as git names it in the repository), its first and last line after the change, or before it for a file that was removed, and a removed line counts at the line that follows it. It must hold a changed line. `repository` is needed when the page has several repositories. `notes` is a list of `{line, say}`, each on a line the piece shows. `leftOut` is one sentence on the changed lines of the file the piece does not show; the page says how many there are in any case. A field the input does not know is refused.

**Refusals.** Any problem writes nothing and answers with exit 1 and `details.problems`, every problem found, each naming its stop and what is wrong: a file that is not in the change, lines that hold no changed line, a note on a line the piece does not show, no stop or more than seven, a stop with no before or no now, a name that is not kebab-case, a folder outside the codebases folder or not the top of a repository or worktree, a commit that does not resolve, a project that does not exist, and words (title, lead, stop titles, before, now, notes, `leftOut`) that name a task, a requirement or a criterion by its identifier or a milestone of the project by its name when the name holds a hyphen or a digit. Text between backticks is code and is not checked.

**Files.** `assistant/what-changed/{project}/{name}/index.html` and `record.json` under the install's root: machine data, never tracked, written whole or not at all, a page of the same name left as it was when the writing fails. The page is one file that loads nothing from outside and holds everything it shows, with a policy that allows its own style and script by hash and nothing else, so it reads the same after the work is committed, rebased or its branch deleted. Environment files and private keys are listed by name and never shown; lock files, generated and minified files, binary files and files with more than 2,000 changed lines are listed with their counts and not drawn. `record.json` holds the format number, when the page was made, the input, the commits, the count per file and the lines of each stop's pieces (with their syntax pieces and marked words, and no markup). The lines of files no stop shows are in the page only.

**Answer.** `page` and `record` (paths from the root), `files`, `added` and `removed` (git's counts), `stops`, and `warnings` when the setting below holds a value it does not know.

**Setting.** `whatChangedEditor` in `config.json` at the root: `vscode` (the default, also when absent) links each piece and each file in full to its place in VS Code, with the remote address and the distribution's name inside WSL; `off` leaves the links out. Any other value is reported under `warnings` and counts as `vscode`.

## housekeeping

Inventory what a project's work has left behind, with the exact commands that would clean each item up, for the operator to run. Read-only: it runs none of the commands, and git reads run with optional locks off, so not even an index refresh is written. `/wrap-up` shows its text form for each project the session worked in.

| Field | Type | Required | Description |
|---|---|---|---|
| `project` | string | yes | A project with `workspaces/{ws}/projects/<project>/` (in any mounted workspace) or `codebases/<project>/` |
| `fetch` | boolean | no | Run `git fetch` in each repository first, default `false`; the only write the command can make, and only when asked |
| `defaultBranch` | string | no | The branch to judge every worktree against, before every candidate below; a branch name, found as `origin/<name>` and then locally. A name that exists in neither is refused, naming it, and nothing is judged |
| `format` | string | no | `json` (default) or `text`, the cleanup list as the wrap-up shows it |

**Worktrees.** Every worktree of every repository under `codebases/<project>` (the directory itself when it is a repository, else each directory one level inside it holding `.git`), wherever the worktree lives. Each carries `path`, `repository` (from `codebases/<project>`), `branch`, `head`, `mainCheckout`, `defaultBranch` (the input when given, else `origin/HEAD`, `origin/main`, `origin/master`, `main`, `master`, and last the branch the repository's main checkout is on: its upstream when it has one, the local branch otherwise; a detached head gives no candidate, and the `reason` of an unjudged worktree lists what was tried), `inDefaultBranch` (HEAD is an ancestor of it), `containedIn`, `branchOnRemote` (a remote-tracking ref exists, as of the last fetch), `dirtyFiles`, `lastChangeAt` (the later of the HEAD commit and the dirty files' modification times), `verdict`, `reason` and `commands`.

- **`containedIn`** names the default-branch commit that already holds every change the worktree has against its merge base: unmerged commits, staged, unstaged and untracked files alike. A file is held by a later commit that touched it when that commit's version is identical, or when it adds and removes the same lines as the worktree does, a tenth of them allowed to differ (a file with under ten changed lines must match fully). That second rule covers a change another commit took and extended; the `reason` says how many files were identical and how many lines were not found verbatim.
- **Verdicts**, in this order: `in-use` for the repository's main checkout (never proposed for removal), a locked worktree, one a process works in, or one changed in the last 24 hours; `removable` when clean and in the default branch (or its directory is gone: `git worktree prune`); `contained` when every change is held; `unmerged-work` otherwise; `unknown` with the reason when git could not answer. Commands: `git -C <repo> worktree remove <path>` (with `--force` only when contained and dirty, said in the reason) and `git -C <repo> branch -d <branch>`, or `-D` with the reason when the branch is held by content or `-d` would check a ref that does not hold it. When the worktree is the only thing in its `codebases/<project>/.worktrees/<name>/` folder, `rmdir <folder>` follows the remove line, since `git worktree remove` deletes only the `<repo>` folder; a folder that also holds another repository's worktree, or anything else, gets none. `in-use`, `unmerged-work` and `unknown` carry no command.

**Branches.** Local branches no worktree has checked out whose tip is in the default branch, the default branch's own local name left out, and with it every branch `origin` holds when the verdicts are judged against a branch only this clone has (the main checkout's own, with no upstream), since such a branch may be the one the work is published from; the branch delete that comes with a worktree's removal is left out by the same rule: `repository`, `branch`, `head`, `defaultBranch`, `branchOnRemote`, `lastChangeAt`, `reason`, `commands`.

**Empty folders.** `emptyFolders` lists the folders under `codebases/<project>/.worktrees/` that are already empty, as an earlier worktree removal leaves them: `path`, `reason`, `commands` (`rmdir <path>`). `rmdir` removes a folder only while it is empty, so neither this command nor the one after a remove line can take anything with it.

**Servers.** Listening TCP ports (from `/proc/net/tcp` and `tcp6`, matched to processes through `/proc/<pid>/fd`) whose process works under `codebases/<project>`: `pid`, `command`, `port`, `cwd`, `startedAt`, `stopCommand` (`kill <pid>`). Another user's processes are passed over.

**Containers.** Running Docker containers whose mounts, compose working directory or working directory lie under `codebases/<project>`: `id`, `name`, `image`, `mounts`, `stopCommand` (`docker stop <name>`). Docker gets 3 seconds per call; when it is missing, stopped or slow, `containers` is empty and `containersUnavailable` gives the reason.

**Test data.** The lines under a `Test data` heading in the agent part of each active milestone's working notes (`state/notes/<milestone>.md`), per milestone with `notesPath` and `entries` (`line`, `store`). The convention (agent-rules, Hard Rules) writes one line per batch of records, `store: <database or URL>; records: <ids or name prefix>; by: <what created them>; at: <when>`; a line in another form is listed with `store: null`.

`generatedAt` and `fetchFailures` (`repository`, `reason`) complete the JSON; every list is present, empty when there is nothing. The text form groups worktrees, branches and empty folders as safe to clean up (empty folders last), needing a decision, and in use or unknown (no command), then servers, containers and test data, each item on one line with its commands beneath. Exit 1 for invalid input, an unknown project or a `defaultBranch` that names no branch.

```
node mcp-server/dist/cli.js housekeeping '{"project":"shop","format":"text"}'
```

## product-classify

Classify every file of a tree as `engine`, `instance`, `neutralized` or `unclassified` through the engine manifest, `engine-manifest.yaml` at the repository root. Read-only: it lists files with `git ls-files` (tracked, then untracked and not ignored) and nothing else, and walks the folder instead (skipping `.git`, `node_modules` and `dist`) when the root is not a git repository, so it also works on an exported tree before that is initialised. A file the manifest names exactly that git ignores (a generated `AGENTS.md`) is added and listed under `ignoredButNamed`.

| Field | Type | Required | Description |
|---|---|---|---|
| `root` | string | no | The tree to classify, absolute or relative to the repository root; default the repository root. The manifest is always the repository's own |
| `show` | string[] | no | Classes whose paths to list, from `engine`, `instance`, `neutralized`, `unclassified`; default none, only counts |

Returns `root`, `source` (`git` or `walk`), `total`, `counts` per class, `unclassified` (every path that matched nothing), `ties` (paths where entries of different classes matched equally; the class that ships less won), `ignoredButNamed`, `ok`, and `paths` for the classes asked for in `show`. **Exits 1 while any path is unclassified**, with the same JSON on stderr: a path that matches no entry is never guessed.

The manifest has three groups of globs (`*` and `?` inside one path segment, `**` across folders, a trailing `/` for everything beneath a folder). The most specific match wins, so a file's own entry beats its folder's and a deeper folder beats its parent. `engine` ships and is replaced by patches; `instance` never ships; `neutralized` entries (`path` plus exactly one of `template`, a file under `mcp-server/templates/product/`, or `removeSection`, a markdown heading to drop) ship in a neutral version, and the instance's own version differing is expected. An optional `shipsEmpty` list names folders the product creates empty. Unknown fields are refused by name.

```
node mcp-server/dist/cli.js product-classify '{"show":["unclassified"]}'
```

## scan-personal

Scan a tree for personal and organisational identifiers before anything ships. Read-only. Two sets of checks:

- **The deny-list**, `.ai/deny-list.yaml` of the instance running the command. It is **instance data and never ships**: it is made of the operator's own identifiers, and a scanned tree that contains the file is itself a finding (`deny-list-file`, reported without reading it). A missing file is an error, since an empty list would pass everything.
- **Built-in secret checks**: `secret-private-key` (a `-----BEGIN ... PRIVATE KEY-----` line), `secret-token` (long token-shaped strings with the typical provider prefixes: `sk-`, `ghp_` and its siblings, `github_pat_`, `glpat-`, `xox*-`, `AKIA`, `AIza`, `npm_`, three-part `eyJ` tokens) and `secret-password-assignment` (`password`, `passwd` or `pwd` assigned a literal value; a field name, a placeholder or an environment reference is not reported).

Deny-list format:

```yaml
version: 1
patterns:
  - name: operator-name        # lowercase letters, digits, hyphens; unique; what a finding reports
    pattern: "Jane Roe"        # literal text, not a regular expression
    caseSensitive: false       # optional, default false
    wholeWord: false           # optional, default false: true needs a non-word character (or the line edge) on both sides
    allowIn: [README.md]       # optional, default none: files whose text this pattern is not applied to
```

`allowIn` is a list of one or more file paths, relative to the scanned root and written with forward slashes. Each is the whole path of one file, never a pattern, so `docs/guide.md` does not let off a `guide.md` in another folder. In those files this one pattern gives no finding in the text, and every other pattern and every secret check still applies to them; the file's path is still checked against the whole deny-list. Use it for an identifier that is meant to stand in a few named files, such as an author's name in a readme. An empty path, an empty list and an unknown field are refused. A deny-list without `allowIn` reads as it always did.

| Field | Type | Required | Description |
|---|---|---|---|
| `root` | string | no | The tree to scan, absolute or relative to the repository root; default the repository root |
| `engineOnly` | boolean | no | Scan only the files `product-classify` puts in the `engine` class (the engine paths before export) |
| `format` | string | no | `json` (default) or `text`: one `file:line  pattern` line per finding, then the summary |

Every text file under the root is read, except `.git`, `node_modules`, `dist`, files over 8 MB and binary files (a NUL in the first 8000 bytes; their names are still checked). A file's path is checked against the deny-list too (reported at line 0). The files `LICENSE` and `NOTICE` directly at the scanned root may name the owner, so the deny-list is not applied to their text and the secret checks are; a file of either name below the root is scanned like any other. Each finding is `file`, `line`, `column`, `pattern` and `kind` (`deny-list` or `secret`); **the matched text is never printed**, for a secret or an identifier, so the output is safe to keep in a log. A pattern is reported once per line.

Returns `root`, `filesScanned`, `skipped` (`binary`, `large`), `findings`, `byPattern`, `ok` and `summary` (one line: files scanned, findings, files and patterns hit). **Exits 1 on any finding**, with the same JSON on stderr (in `text` format the lines and the summary go to stdout).

```
node mcp-server/dist/cli.js scan-personal '{"root":"codebases/duncan"}'
node mcp-server/dist/cli.js scan-personal '{"engineOnly":true,"format":"text"}'
```

## export-product

Build the product tree from this repository: the clean instance a new user gets. Takes the manifest's engine paths and leaves everything else behind. **It never runs git**; the operator or the orchestrator initialises and commits the result.

| Field | Type | Required | Description |
|---|---|---|---|
| `target` | string | yes | Where the tree goes, absolute or relative to the repository root (for example `codebases/duncan`) |
| `dryRun` | boolean | no | Default `true`: print the plan and write nothing. Pass `false` to write |
| `overwrite` | boolean | no | Default `false`: refuse a target that already holds files. With `true` it writes over files of the same path and deletes nothing |

What it does, in order: classifies the repository through `engine-manifest.yaml` and refuses while any path is unclassified; checks the target; copies every engine file (permissions kept); writes each neutralized file in its neutral form (a `template` from `mcp-server/templates/product/`, the parent's file with the `removeSection` sections dropped, or, for `regenerate: skills-map`, the playbook index rebuilt from the playbooks that were exported); creates each `shipsEmpty` folder that would otherwise be empty with a `.gitkeep`; writes `.ai/setup-state.yaml` marked incomplete, so the first-run gate sends a new user to `/start-here`; then runs the personal-data scan (`scan-personal`) on the written tree. **A finding fails the export** (exit 1, naming the files and listing file, line and pattern name of each finding); the tree stays on disk for inspection. Instance files, and the deny-list itself, are never copied.

Refusals (exit 1, nothing written): a target that is the repository or contains it; a target inside the repository's own files (its tracked and untracked-not-ignored files; a folder under the ignored `codebases/` is fine); a target that already holds files without `overwrite`; an unclassified path; a template the manifest names that does not exist.

A dry run returns the whole `plan` (one entry per file with `action` `copy`, `template`, `remove-section`, `regenerate`, `create-empty` or `generate`), `counts` per action, `overwrites` (plan paths that already exist in the target) and a **preview of the scan** over the text the plan would write, so a planted identifier shows before anything is written. A real run returns the same without `plan`, with `written` and the scan of the target on disk. The first export is built in the parent; once the product repository exists, later engine changes are made there and reach the parent by merge, not by this command.

```
node mcp-server/dist/cli.js export-product '{"target":"codebases/duncan"}'                 # the plan
node mcp-server/dist/cli.js export-product '{"target":"codebases/duncan","dryRun":false}' # write it
```

## Workspaces: instance.yaml, workspace.yaml and legacy mode

Data can be split into **workspaces**, each its own folder (and its own git repository) with a data boundary. An instance mounts several of them. Without an instance file the engine is in **legacy mode** and nothing about the layout changes.

**`instance.yaml`** sits at the repository root. It is instance data: it describes this machine's mount and is not shipped.

```yaml
version: 1               # must be 1
default: work            # the workspace new data goes to; must be one of the listed names
workspaces:              # ordered; at least one
  - name: work           # kebab-case, unique
    path: workspaces/work    # a folder inside the root, relative to it; two workspaces may not share a path
  - name: life
    path: workspaces/life
engine:                  # optional: written by upgrades
  version: 1.0.0         # the engine version the instance last upgraded to
  migrations: [m-one]    # ids of the migrations already applied
```

**`workspace.yaml`** sits in each workspace folder:

```yaml
name: work               # must equal the instance.yaml entry
sphere: work             # a free label such as work or life
boundary: never-leaves   # never-leaves (stays on this machine) or may-sync (may be copied to another machine)
description: One line.   # optional, a single line
```

Unknown fields are refused by name, a duplicate workspace name, a `default` that names no listed workspace, a path that is absolute or leaves the root, a missing folder, and a missing or mismatched `workspace.yaml` are each an error that names the file and the field. An invalid `instance.yaml` stops every command (the configuration cannot load), because reading the legacy paths instead would put new data in the wrong tree; `workspaces` and the other three workspace commands print the errors. A root holding `instance.yaml` counts as a repository root, like one holding `CLAUDE.md`.

A workspace folder holds `projects/`, `areas/`, `memory/` (a `MEMORY.md` index plus one file per fact, and `_archive/`, which holds the compaction state: `_archive/MAP.json` records what each compaction absorbed and a fingerprint of every kept file, so a memory folder copied without its `_archive/` reads as all new and a compaction is planned), `profile.md`, `decisions/`, `growth/goals.md`, `tasks.md`, `inbox/`, `journal/`, `reports/`, `conventions.md` (the conventions learned in it) and `skills/` (its own skills, one folder per skill). Codebases stay at the repository root in `codebases/`, cloned per machine; they never live in a workspace. Operational data (the activity log, metrics, the graph index, the dashboard) stays under `assistant/` and belongs to the instance, not to a workspace.

**Projects across workspaces.** A project is a folder under a workspace's `projects/`. Names are unique across the mounted workspaces: every command that takes a `project` finds it in whichever workspace holds it, and a name held by two workspaces is an error naming both, never resolved by picking one. A project that does not exist yet is created in the default workspace, or in the one `init` is given. Commands that list projects tag each with its `workspace`.

**Legacy mode** (no `instance.yaml`): one implicit workspace named `main` (sphere `main`, boundary `never-leaves`) whose projects are `domains/{domain}/projects/` and whose personal files are under `assistant/`. Command output is exactly what it was before workspaces existed: no `workspace` field appears anywhere. An existing install keeps working untouched until it is upgraded.

**Commands that enumerate** cover every mounted workspace and tag each project with its `workspace` in structured output: `milestones` with `all:true`, `snapshot-metrics` (capture, backfill and the capture after `complete`), `usage-report`, `effort-month`, `refresh-graph` (project nodes carry the workspace), `knowledge-search` without a `project` (each hit carries the workspace), `gen-dashboard` and `serve` (cards, pages and live updates). `validate` and `housekeeping` name the workspace of the project they ran on. A project name held by two workspaces is reported as a conflict, never merged, by the enumerators that would merge it by name (`refresh-graph`, `knowledge-search` without a `project`, metrics capture and `effort-month`). Commands that take one `project` work in any workspace.

**The personal layer is per workspace.** Memory, profile, decisions, growth, tasks, inbox, journal and reports live in each workspace (`workspaces/{ws}/memory/`, `profile.md`, `decisions/`, `growth/goals.md`, `tasks.md`, `inbox/`, `journal/`, `reports/`). `recall` and the session-start hook print every workspace's memory index under a heading naming the workspace and its boundary. `refresh-graph` indexes each workspace's memory and decisions with the workspace recorded. `apply-proposal` writes a memory or profile fact to the workspace of the project it is about, else the default workspace, and `scan-stale` scans one workspace or all. Fail closed: data with no clear workspace goes to the default workspace.

**Layers: conventions and skills.** Both are read in layers: the engine's base first, then each mounted workspace in the order `instance.yaml` lists them. Learned conventions add up: the engine's `domains/it/conventions.md` (which, in the single-root layout, still holds the sections learned before workspaces) and every workspace's `conventions.md` are read by `quality-gate`, `scan-stale` (each workspace's file, and the engine's only where the engine is the root) and `refresh-graph` (a workspace's file carries its name). Skills replace by name: a workspace's `skills/<name>/SKILL.md` with an engine playbook's name replaces it, a new name is added, and a `RETIRED.yaml` marker in a workspace's `skills/<name>/` takes the name out. The same name in two workspaces is a clash: the later listed workspace wins until the operator settles it with `settle-clash`, creating it is refused without `replace:true` (the refusal names `settle-clash`), and `skills-map` and `sync-wrappers` report it, as settled with the chosen winner once recorded. Every command that lists skills (`skills-map`, `flag-similar`, `eval-mine`, `set-model-tier`, the night's compaction job) reads the same resolved set. A new convention or skill is written to the workspace of the project in hand, else the default; nothing is written into the engine folder. Legacy mode has one layer, the root's own, and writes where it always did.

**Layers: personas, design systems and eval rows.** Personas replace by name: `workspaces/{ws}/personas/{name}.md` over the engine's `domains/it/personas/`; no command resolves one, a host reads it by path. Design systems are read from each workspace's `design-systems/` folder and from the old `domains/{domain}/design-systems/` while it holds any. Eval rows add up: the engine's `domains/it/evals/rows/` and each workspace's `evals/rows/` are all run by `eval-run`, a row's recorded log or fixture is looked up in its own layer's `evals/` folder and then the engine's, and a repeated row id is reported. Benchmark tasks and plans live in a workspace's `benchmarks/` folder; run records, task check records and calibration configurations are machine data under `assistant/benchmarks/`; the pillars file and the shipped configurations stay the engine's. The old locations are still read. The `layers` command lists all of it.

**Operational data stays per instance.** The activity log, metrics, annotations, screenshots, the graph index, the night shift, self-improving telemetry, eval baselines and the dashboard stay under `assistant/` (the paths named in the sections of those commands). They are machine data, never synced and not part of any workspace.

## workspace-init

Create a workspace: the folder skeleton, its `workspace.yaml`, and its entry in `instance.yaml` (created, with this workspace as the default, when absent). **It never runs git**: it prints the command for you to run.

| Field | Type | Required | Description |
|---|---|---|---|
| `name` | string | yes | kebab-case workspace name |
| `sphere` | string | yes | A free label, such as `work` or `life` |
| `boundary` | string | yes | `never-leaves` or `may-sync` |
| `path` | string | no | Folder relative to the root; default `workspaces/{name}` |
| `description` | string | no | One line |

The skeleton: `projects/`, `areas/` (with a `README.md` saying what an area file holds), `memory/` (with an empty `MEMORY.md` index), `profile.md` (headings only), `decisions/`, `growth/goals.md`, `tasks.md`, `inbox/` (with a `README.md`), `journal/`, `reports/`, and `workspace.yaml`. Folders that would otherwise be empty get a `.gitkeep`. No `.gitignore` is written; what stays out of the repository is your call.

Returns `name`, `path`, `dir`, `default`, `instanceCreated`, `created` (every file and folder written), `gitInit` (for example `git -C workspaces/life init`) and `warnings`. A warning is given when this call created `instance.yaml` while projects exist under `domains/{domain}/projects`: they belong to no workspace and are not read until moved. **Refuses** a name already listed, a path already used by another workspace or that is not empty, a path outside the root, and an `instance.yaml` that is invalid. Everything is checked before anything is written, and `instance.yaml` is written last.

When the call creates `instance.yaml`, it also records the engine state (the version in `mcp-server/package.json` and every migration up to it as applied), because a fresh instance has nothing to migrate: `upgrade` then reads `current`. It records nothing when projects still sit under `domains/{domain}/projects` (the upgrade has to move them), and it never touches the `engine` block of an existing `instance.yaml`.

```
node mcp-server/dist/cli.js workspace-init '{"name":"life","sphere":"life","boundary":"may-sync"}'
```

## workspaces

**Read-only.** List the mounted workspaces. No input.

Returns `mode` (`instance` or `legacy`), `default`, `workspaces` (per workspace: `name`, `sphere`, `boundary`, `path` relative to the root, `isDefault`, `projects` count, and `description` when set) `conflicts` (project names held by more than one workspace, each with the workspaces holding it; empty when names are unique) and `engine`: `dir` (the engine folder, absolute), `version` (the engine version `instance.yaml` records, when it records one) and `layout` (`root` when the engine sits at the root, `own-folder` when it sits in `engine/{version}/`) and, when the engine folder carries a `release.yaml`, `release` with the `version` and `commit` it names.

```
node mcp-server/dist/cli.js workspaces '{}'
```

## workspace-unmount

Take a workspace out of `instance.yaml`. **The workspace folder is left byte for byte as it was**: no file in it is read for writing, moved or removed. The command writes only the entry in `instance.yaml` (and the default, when a new one is named) and takes away the generated wrappers of the workspace's skills. It never runs git, creates nothing and deletes nothing else, and it rewrites no file that names the folder.

| Field | Type | Required | Description |
|---|---|---|---|
| `name` | string | yes | The mounted workspace to take out |
| `default` | string | no | The new default workspace; required when the unmounted one is the default, and it must stay mounted |

Returns `name`, `path` (the folder as written in `instance.yaml`, left on disk), `default` (after the change), `projects` (how many projects of the folder no command reads any more), `removedWrappers` (the wrappers taken away, from the root), `stale` and `records`. `stale` lists the live files that still name a path under the folder: the memory folders and top files of the workspaces that stay, and the root's own top files and settings files, each as `file` with its `mentions` (`line` and `mention`). `records` counts the mentions in record folders (plans, specs, decisions, journal, reports and the like) per folder, as `folder`, `files` and `mentions`, without listing them. Nothing is rewritten: the list is what the operator corrects.

**Refuses**, each answer starting with the reason: `unknown workspace`, `last mounted workspace`, `default workspace without a new default`, `new default not mounted`, and `no instance file` or `instance file invalid`. A refusal changes nothing, and `details.refusal` holds its name. Exit 1.

```
node mcp-server/dist/cli.js workspace-unmount '{"name":"home"}'
```

```json
{"name":"home","path":"workspaces/home","default":"main","projects":2,"removedWrappers":[".claude/skills/garden/SKILL.md",".cursor/commands/garden.md",".gemini/commands/garden.toml"],"stale":[{"file":"workspaces/main/memory/note.md","mentions":[{"line":3,"mention":"workspaces/home/memory/MEMORY.md"}]}],"records":[{"folder":"workspaces/main/projects/billing/plans","files":1,"mentions":1}]}
```

## workspace-mount

Add an existing workspace folder to `instance.yaml`, the way back for a workspace that `workspace-unmount` took out. It reads the folder's `workspace.yaml` with the validation `instance.yaml` already has, adds the entry at the end of the order, and writes the wrappers of the workspace's skills. It never runs git, creates no workspace skeleton and deletes nothing: `workspace-init` stays the only way to create a workspace.

| Field | Type | Required | Description |
|---|---|---|---|
| `path` | string | yes | An existing workspace folder inside the root, relative to it or absolute |
| `default` | boolean | no | `true` makes it the default workspace; otherwise the default stays as it was |

Returns `name`, `path` (relative to the root), `boundary`, `default` (after the change), `projects` (how many the folder holds) and `writtenWrappers` (the wrappers of this workspace's skills).

**Refuses**, each answer starting with the reason: `folder outside the root`, `folder missing`, `workspace.yaml missing`, `workspace.yaml invalid` (naming the field), `path already mounted`, `name already mounted`, `project name already held` (naming the project and the mounted workspace that holds it, because a name held by two is treated everywhere as no clear home), and `no instance file` or `instance file invalid`. A refusal changes nothing. Exit 1.

```
node mcp-server/dist/cli.js workspace-mount '{"path":"workspaces/home"}'
```

```json
{"name":"home","path":"workspaces/home","boundary":"may-sync","default":"main","projects":2,"writtenWrappers":[".claude/skills/garden/SKILL.md",".cursor/commands/garden.md",".gemini/commands/garden.toml"]}
```

## project-move

Move a project's folder to another workspace. Without `apply` it is a dry run: it reports what would move and what would be stale, and writes nothing. With `apply` it moves the folder from its workspace's `projects/` into the target's, inside the root, as one move, and writes nothing else. **It never runs git and deletes nothing**: the answer carries the lines to run in the two workspace repositories. It rewrites no mention of the old path.

| Field | Type | Required | Description |
|---|---|---|---|
| `project` | string | yes | The project to move |
| `to` | string | yes | The name of a mounted workspace |
| `apply` | boolean | no | Default `false`; `true` moves the folder |

Returns `project`, `from` and `to` (workspace names), `applied`, `files` (the files in the folder), `stale`, `records`, `git` and `warnings`. `stale` lists the live files that still name the project's old path: its own files, the memory folder and top files of every mounted workspace, and the root's own files, each as `file` with its `mentions` (`line`, `mention` and `now`, the path that resolves after the move). `records` counts the mentions in record folders per folder (`folder`, `files`, `mentions`) without listing them. `git` holds two lines, `git -C <source workspace> add -A projects/<project>` and the same for the target, for the operator to run and commit.

**Refuses** before anything is written, each answer starting with the reason: `not found`, `held by two workspaces`, `target not mounted`, `same workspace`, `name taken in target` (the target already holds an entry of that name), and `never-leaves into may-sync`. The last has no override and no field that allows it: content of a never-leaves workspace is not copied into a may-sync one. A move the other way, or between workspaces of one boundary, is allowed. `details.refusal` holds the name. Exit 1.

```
node mcp-server/dist/cli.js project-move '{"project":"kitchen","to":"main","apply":true}'
```

```json
{"project":"kitchen","from":"home","to":"main","applied":true,"files":2,"stale":[{"file":"workspaces/main/memory/note.md","mentions":[{"line":3,"mention":"workspaces/home/projects/kitchen/plans/p.md","now":"workspaces/main/projects/kitchen/plans/p.md"}]}],"records":[],"git":["git -C workspaces/home add -A projects/kitchen","git -C workspaces/main add -A projects/kitchen"],"warnings":["1 live file(s) still name workspaces/home/projects/kitchen; nothing was rewritten"]}
```

## tools-install

Declare and install the packages of a workspace's tools. A workspace keeps a package file of its own at its top, `workspaces/{ws}/package.json`, and its tools load what it declares by name from `workspaces/{ws}/node_modules`. **The default is a dry run, and nothing else starts this command**: no hook, schedule, upgrade, migration or night job runs it. The dry run writes nothing and runs nothing. With `dryRun` set to `false` it makes the package file when absent, makes sure the workspace's `.gitignore` holds the rule `node_modules/`, runs the package manager that ships with Node once in the workspace's folder, and reads back the version of each declared package. It reaches the package registry the machine is set up for.

| Field | Type | Required | Description |
|---|---|---|---|
| `workspace` | string | no | A mounted workspace; the default workspace when absent |
| `add` | array of strings | no | Packages to add to the declared ones: a registry name (lower-case letters, digits, dots, hyphens and underscores, with an optional `@scope/`), with an optional `@` and a version or range |
| `dryRun` | boolean | no | Default `true`; `false` applies |

The package file is made, when absent, with exactly a `name` (`{workspace}-tools`), `private` set to `true` and an empty `dependencies`. An existing file is never rewritten by the command, only by the package manager.

Returns, for the dry run, `status` (`dry-run`), `workspace`, `dir`, `packageFile` (`path` and `exists`), `lockFile` (`path` and `exists`: the lock file the package manager keeps beside the package file, which this command never writes or removes), `declared` (the dependencies as they are), `adding` (the names given), `command` (the package manager's argument list), `cwd` and `ignore` (`present`, `would-add` or `would-create`). The applied run returns `status` `installed`, the same fields (`lockFile` read after the package manager ran) with `ignore` as `present`, `added` or `created`, and `installed`: each declared package with the `version` found in the workspace's `node_modules`, or `null` when it is not there.

**Refuses**, each answer starting with the reason: an unknown workspace, a package name that is an option, a path or an address (checked before anything is written or run), a package file that is not valid JSON, a package manager that cannot be started, and a package manager that fails, whose last lines the answer carries. Exit 1.

```
node mcp-server/dist/cli.js tools-install '{"workspace":"main","add":["sample-kit@^1.2.0"]}'
node mcp-server/dist/cli.js tools-install '{"workspace":"main","add":["sample-kit@^1.2.0"],"dryRun":false}'
```

## browser-check

**Read-only.** Say whether the one supported browser driver, `playwright-core`, will start a browser in a workspace. The driver is ready when two things hold: the package is installed in the workspace, and the browser builds that exact version asks for are on the machine. The builds are learned from the driver's own installer run as a dry run, so the answer follows the installed version. The command writes nothing, downloads nothing and starts nothing but that dry run.

| Field | Type | Required | Description |
|---|---|---|---|
| `workspace` | string | no | A mounted workspace; the default workspace when absent |

Returns `workspace`, `driver` (`name`, `installed` and, when installed, `version`), `builds` (each build the installer names, as `name`, `location` and `present`), `ready` (true when the driver is installed and every build is present; a dry run that names no build is never ready) and `next`: the command lines that make it ready, empty when ready. They are the `tools-install` line with the driver when it is not installed, and the `browser-install` line when a build is missing. Exit 0 in each of these cases.

**Refuses** an unknown workspace. Exit 1.

```
node mcp-server/dist/cli.js browser-check '{"workspace":"main"}'
```

## browser-install

Fetch the browser the driver in a workspace needs, by the driver's own installer, so that the driver and its browser cannot drift apart. **The default is a dry run, and nothing else starts this command**: no hook, schedule, upgrade, migration or night job runs it. The dry run lists the driver, the builds and the argument list that would start the installer, and starts no install. With `dryRun` set to `false` it starts that installer once, from the workspace's own copy of the driver, then answers as `browser-check` does. The download is the driver's own and goes to the user's cache, not into the workspace. It needs the network.

| Field | Type | Required | Description |
|---|---|---|---|
| `workspace` | string | no | A mounted workspace; the default workspace when absent |
| `dryRun` | boolean | no | Default `true`; `false` applies |

Returns, for the dry run, `status` (`dry-run`), `workspace`, `driver`, `builds`, `command` and `cwd`. The applied run returns `status` `installed` and the fields of `browser-check`.

**Refuses**, each answer starting with the reason: an unknown workspace, a workspace without the driver (the message gives the `tools-install` line), and an installer that fails or cannot be started, whose last lines the answer carries, as an organisation's network may make it. Exit 1.

```
node mcp-server/dist/cli.js browser-install '{"workspace":"main"}'
node mcp-server/dist/cli.js browser-install '{"workspace":"main","dryRun":false}'
```

## install-init

Make a folder an install from an unpacked release archive. Run it from the command inside the engine folder, `node engine/{version}/mcp-server/dist/cli.js install-init '{...}'`, in a folder that holds no `instance.yaml`. The install is the folder two levels above the engine folder, and the engine folder must be named for the version its `mcp-server/package.json` carries. The command reads no configuration: before it runs there is no instance. **It writes nothing inside the engine folder and runs no git**; its answer ends with the git command that would make the folder a repository, for you to run or not.

| Field | Type | Required | Description |
|---|---|---|---|
| `name` | string | yes | kebab-case name of the first workspace |
| `boundary` | string | yes | `never-leaves` or `may-sync` |
| `sphere` | string | no | A free label such as `work` or `life`; default the name |
| `description` | string | no | One line |

What it writes at the root: the first workspace (the code of `workspace-init`); `instance.yaml` with the engine version and every shipped migration recorded; `config.json` from the engine's template; the folders the product ships empty, each with a `.gitkeep`, except the projects folder the workspaces replace; `.ai/setup-state.yaml` marked incomplete, so the first-run gate applies; a `.gitignore` made from the engine's own plus the lines an install needs (the engine folder and every generated host file ignored, `instance.yaml`, `config.json` and the night shift's records not); and the generated files of every supported host (the init files, the skill wrappers and `.claude/settings.json`, with their paths into the engine folder) with the launcher `duncan`. A `config.json` or `.gitignore` already at the root is kept as it is and listed in `kept`. `install-init` is not one of the commands the first-run gate holds back.

Returns `root`, `engineDir`, `version`, `workspace`, `kept` and `gitInit`. **Refuses**, writing nothing: a folder that already holds an `instance.yaml` or an `mcp-server` folder (the message names which), a command that does not sit in `engine/{version}/`, and an input without a name or a boundary.

```
node engine/1.0.0/mcp-server/dist/cli.js install-init '{"name":"main","sphere":"main","boundary":"never-leaves"}'
```

## engine-verify

**Read-only.** Compare an engine folder with the release record at its top, `release.yaml`. No input. The folder checked is the one the command sits in when that folder lies in the root's engine folder (`engine/{version}/`), so a later version can be checked before the upgrade; otherwise it is the folder in use, as for a command of a checkout pointed at an install. Through the launcher the command sits in the folder in use.

Returns `engineDir`, `inUse` (whether the checked folder is the one `instance.yaml` records), `recorded` (the version `instance.yaml` records, in an install), `compared`, and when it compared: `version` and `commit` (as the record names them), `equal`, and the `missing`, `changed` and `added` files, each a path from the engine folder. Exit 0 when the folder equals the record and 1 when it does not; the report is then under `details` on stderr. Where the engine folder has no record (the engine is the root, or a checkout) it returns `compared: false` with a message that there is nothing to compare with, and exits 0. A record that does not fit its shape is an error that names the field. Writes nothing.

```
node mcp-server/dist/cli.js engine-verify '{}'
```

## migrate-instance

Turn an instance with the engine at its root into an install in a new folder. Run it from the command inside `engine/{version}/` of the new folder, which holds an unpacked release archive and no `instance.yaml`: `node engine/{version}/mcp-server/dist/cli.js migrate-instance '{...}'`. The command reads no configuration, as `install-init`. **The old root is only read and never written, the engine folder is never written, and no git is run.** The default is a dry run.

| Field | Type | Required | Description |
|---|---|---|---|
| `from` | string | yes | The source: the old root, or a staging copy of it, a folder with `instance.yaml` and `engine-manifest.yaml`. It is read and never written |
| `dryRun` | boolean | no | Default `true`: print the plan and write nothing. `false` applies it |
| `check` | boolean | no | Compare the old root with the new install and write nothing; cannot be combined with `dryRun` false |
| `placements` | array | no | `{path, destination}`, `{path, leave}` (the value is the reason) or `{settingsEntry, leave}`; a placement on a folder covers what is under it. Give the same list to the apply and the check |
| `report` | string | no | A file outside the old root that receives the full plan (or the full check) as JSON. Best written under `.ai/scratch` of the new folder or outside it |
| `livedAt` | string | no | The absolute path the instance lived at, which its files name. Default: `from`. Refused when it is not an absolute path, when it lies inside the new folder or when the new folder lies inside it |
| `keepName` | boolean | no | `true`: the new folder keeps its own name at the switch, and the worktree pointers inside it are rewritten. Default `false`: the new folder takes the lived-at folder's name. Any other value is refused |

`livedAt` and `keepName` are given alike to the dry run, the apply and the check. The short answer and the report name both beside `from` and `into`. With neither input every other part of the answer is what 1.0.5 gives.

**The plan.** Every file of the old root gets one answer: `engine` (the archive ships the same file), `changed-engine` (differs from the archive's or is not in it; listed by folder, kept only if placed), `left-by-release-rule` (the source and the build settings), `generated`, `copy` or `carried` with its destination, `placed`, or `left` with its reason. An environment file at the root, `.env` or that name followed by a dot and more, is an instance file and goes to the same path, because an install ignores it. Python's compiled cache, a folder named `__pycache__` and a file ending in `.pyc`, is left behind with its reason among the instance files of the engine tree and inside a workspace's tree (the tree's entry counts the files left, `compiledCacheLeftOut`); under `codebases/`, `assistant/`, the scratch folder and the host's project memory it is copied like any other file. A workspace, `codebases/`, `assistant/`, `.ai/scratch` and `.claude/projects` are copied whole, one entry each with its file count and size; a workspace that is a link to a folder outside the old root stays where it is. Carried: the learned sections of `domains/it/conventions.md` (appended once to the default workspace's `conventions.md`), the keys of `mcp-server/config.json` that differ from the template (`config.json` at the root, without `rootDir`), the own entries of `.claude/settings.json` (joined into `.claude/settings.local.json`) and the standing night jobs (commands that start the engine rewritten to the launcher; a job that runs the engine's own test suite is left out and listed). The plan also lists the mentions of paths that no longer resolve (live files line by line, records counted by folder) and the conflicts, a conflict being a file of the new folder whose content differs from what the plan would write. Nothing is rewritten by the report.

**What the answer adds.** `worktrees`: the count of git worktrees under `codebases/`, the count of their pointer files (the `.git` file of the worktree and the `gitdir` file in the repository's folder for it), for each root the pointers name the number that name it (`namedRoots`), the pointers that name neither the lived-at folder nor the source (`namingNeither`, by path), whether the apply rewrites them (`rewritten`, true only with `keepName`) and one sentence for the operator (`sentence`): with `keepName` the apply rewrites the pointers inside the new folder, and without it the pointers resolve again after the rename, and until then a git command in a copied worktree acts on the old folder. In `stale`, `notListed` counts the mentions that are not listed, by reason: `resolvesInPlace` (the path resolves from the folder of the file that holds it or from its project's folder), `engineFileNotReleased` (an engine file the release does not hold), `pattern` (a placeholder such as a brace pair or a star, so no path) and `wouldNotExist` (the proposed path would not exist after the apply for another reason). The stale scan reads a mention of the lived-at folder by its absolute path, by its path from the home folder and by its path from the root; with `keepName` every line of a live file that names the lived-at folder by its absolute or home path is listed, with the same path under the new folder or with the moved path when it moved. It reads files ending in `.md`, `.yaml`, `.yml`, `.json`, `.txt`, `.toml`, `.sh`, `.mjs`, `.cjs`, `.js`, `.ts`, `.py` and `.html`. `ignoreLines`: the lines of the old root's ignore file that the install's ignore file does not hold, comments and blank lines left out; the install's file replaces the old one. `settingsEntriesFlagged`: each own settings entry that is kept and names a path the plan moves, or the lived-at folder with `keepName`, with its text and the path that resolves now; the entry is carried unchanged. `reportNote`: one sentence, present only when the report file lies inside the new folder and outside its `.ai/scratch`, since the first commit of the new folder takes it. The check adds `rewrittenByRule`, the count of pointer files whose new content is the source's with one root replaced, which it accounts for apart from the copies and does not call a loss.

**The apply** (`dryRun` false) writes only inside the new folder: the copies, then the carried content, then the install (`instance.yaml`, `config.json` and `.gitignore` when absent, the launcher and the generated host files). It keeps `migration-receipt.yaml` in the new folder, unfinished until the run ends, so a stopped run can be started again and skips what is in place. Progress is printed on stderr, one line per tree. It prints the fingerprint of the old root before the first write and after the last, runs the check and ends with the switch: the exact commands for the operator, none of which it runs. With `keepName` the apply also rewrites, inside the new folder only, each worktree pointer that names the lived-at folder or the source so that it names the new folder; the source's pointers stay as they were. The switch names the real folders: the lived-at folder is renamed and the new folder takes its name, never a staging copy, which the switch names as a folder you may remove once the check has passed; with `keepName` nothing is renamed and every path lies under the new folder. A workspace with no git folder gets `git init` before its add and commit. After the renames a step in words, with no command of a host, says: if a host registered the MCP server for the folder the instance lived in, remove that registration from inside that folder, then register the launcher of the install.

**Placements** also settle a file that matches no rule, such as a file in a folder of your own under the domain folder: a placement that names the file or a folder above it, with a destination or with `leave` and a reason, answers it for the plan, the apply and the check, under the refusals every placement has. A file that matches no rule and has no placement stops the plan before the first write; the message names each file (the first five and the count, the full list in the details) and says that a placement with a destination or with `leave` settles each.

**The check** says per file: same content at its destination, content carried into a named file (shown piece by piece), or left behind with its reason. Any other answer is a loss.

**Refuses**, writing nothing: a new folder that already holds an `instance.yaml` unless the receipt of its own unfinished run lies in it; an old root that is not an instance with the engine at its root; a new folder inside the old root or the old root inside the new folder; a `livedAt` that is not an absolute path or that holds the new folder or lies inside it; a `keepName` that is not `true` or `false`; an engine folder with no release record or not named for its version; a file that matches no rule and has no placement (named, with the way to settle it); a placement that names a path not in the inventory, a destination inside the engine folder or outside the new folder, two placements for one path, a leave with no reason, or a destination in a `may-sync` workspace for a path from a `never-leaves` workspace; a report file inside the old root; a plan with a conflict.

Exit 0 on success. Exit 1 on a refusal, a conflict, a loss found by the check, or an old root whose fingerprint changed during the run; the details are on stderr.

```
node engine/1.0.0/mcp-server/dist/cli.js migrate-instance '{"from":"/path/to/old","report":"/path/to/plan.json"}'          # the dry run
node engine/1.0.0/mcp-server/dist/cli.js migrate-instance '{"from":"/path/to/old","dryRun":false}'                        # apply
node engine/1.0.0/mcp-server/dist/cli.js migrate-instance '{"from":"/path/to/old","check":true}'                          # check
```

## release-build

Build the release archive from a product tree into a target folder outside it. The default is a dry run.

| Field | Type | Required | Description |
|---|---|---|---|
| `target` | string | yes, except with `walk` | The folder for the archive and its checksum file, outside the tree; absolute or relative to the root |
| `tree` | string | no | The product tree, a git checkout; default the root. The deny list is `.ai/deny-list.yaml` of the root the command runs in |
| `dryRun` | boolean | no | Default `true`: list the steps and what each would write, and whether the tree would be refused, and write nothing. Pass `false` to build |
| `trial` | boolean | no | Default `false`. With `true` the checks of the clean tree and the tag are skipped, the archive is named `duncan-{version}-trial.tar.gz` and `release.yaml` says it is a trial |
| `workDir` | string | no | The working folder; default a new folder in the system's temporary one, removed however the run ends; a folder you give is never removed |
| `walk` | string | no | An archive to walk by hand, in place of a build: absolute, or read from the folder the command is started in. It stands alone or with `keep`, and writes nothing but its report |
| `keep` | boolean | no | With `walk`: keep the temporary install, and name it in `kept` |

The steps run in order and each is a gate that stops the build, naming itself, and a working folder you gave stays as it was: **tree** (no uncommitted change, and the current commit carries the tag `v` plus the version of `mcp-server/package.json`), **export** and **scan** (`export-product` into the working folder, then the personal data scan: any finding fails the build at the `scan` step), **install** and **build** (`npm ci` and `npm run build` in the working folder), **suite** (the exported tree's tests as one heavy job through `heavy-run`, with capped workers), **stage** (the built command and the production packages, read from the lock file, go in; the source with its tests, the compiler and test settings and the development packages stay out), **archive** (`release.yaml` with the version, the commit, the lowest Node version of the production packages, the suite's figures, the scan's result and the SHA-256 of every other file, then the archive packed with the system's `tar` and its `.sha256` file), and **walk** (below: the archive is used once as a newcomer would, and `engine-verify` must find the engine folder unchanged; a wrong step stops the build, and so does one not tried for another reason than `system`). Only a passing archive and its checksum file are copied into the target. Two builds of one commit give the same file list and checksums, because `release.yaml` holds no build time.

**The walk** unpacks an archive into a temporary install, in a folder with a space and an accented letter, with a home of its own and the network off where `unshare` allows it, and uses it as a newcomer would: the install, the setup, a project with a small codebase, a spec, a plan of one task and its review, the claim, the work, the close with its proof, the end of the plan and a question to the records, with the inputs that the archive's own `docs/getting-started.md` gives. It starts no model. A wrong step does not end it. It also does what people do wrongly (a command before the setup, a step twice, a name in capitals or misspelled, a close without the work or stopped halfway, a missing program) and calls the hooks as the host does, from the settings the install wrote. The report holds `version`, `system`, `network`, `right` (how many), `wrong` and `notTried` (the names), `seconds`, and `steps`, each with its `name`, what it `expects` and its `outcome`: `right`; `wrong` with what `came`; or `not-tried` with the `reason` and `because`: `earlier-step` (a step it needs went wrong), `version` (that version lacks the command) or `system` (this machine lacks what it takes). With a wrong step the exit code is 1 and the error names each. An older archive is walked by the same steps.

It reads git and never writes it: no tag, no commit, no push, no upload. It needs the package registry; nothing it produces does. Returns `version`, `commit`, `review`, `archive`, `checksum`, `size`, `files`, `suite`, `scanFindings`, `walk` (its report, as above) and `publish`, the commands a person runs to publish the two files (empty for a trial). A dry run returns `version`, `commit`, `review`, the steps and `publish`.

`waiting` is in a dry run and in a build when plans of the project whose codebase holds the tree are built and wait for the person's looks: `plans` (each `{ milestone, builtAt, looks }`, the looks by their outcome) and `says`, a sentence that the build holds work the person has not seen. The build never stops for it; a reading that fails counts as nothing waiting.

`review` is in a dry run and in a build, and says one of three things, in `says` and in fields: that no review is on record (`onRecord` false), also when the tree is not a project's codebase; or the last review of the project whose codebase holds the tree, with `at`, `model`, `outcome`, `findings` (how many it had), `proven` and `shown` (how many of them carry each of those certainties), and either `sameFiles` true, when the files of the tree are the ones it read, or `sameFiles` false with `differing` holding `count` and the `first` five names, when they are not. A review whose outcome is `unread` or `ended-early` is reported as such, as a review that found nothing readable. The build never stops, warns in a step or changes its exit for the review, and the `release.yaml` inside the archive is the same with and without one. **Refuses**: a target inside the tree, a tree with an uncommitted change or without the tag (a trial skips both), a deny list that is missing, an archive that already exists in the target, a failing gate (exit 1, with `step` and `details` on stderr).

```
node mcp-server/dist/cli.js release-build '{"tree":"codebases/duncan","target":".ai/scratch/release"}'                  # the plan
node mcp-server/dist/cli.js release-build '{"tree":"codebases/duncan","target":".ai/scratch/release","dryRun":false}'  # build it
node mcp-server/dist/cli.js release-build '{"walk":"duncan-1.0.24.tar.gz"}'                                             # walk one archive
```

## where

**Read-only.** Print a project's folder and workspace.

| Field | Type | Required | Description |
|---|---|---|---|
| `project` | string | yes | Project name |

Returns `project`, `workspace`, `boundary`, `path` (the project folder relative to the root) and `dir` (absolute). Errors: the project is in no workspace, or in more than one (a conflict naming both).

## layers

**Read-only.** List what the instance is made of, per kind, and what still sits in an old location waiting for the migration.

| Field | Type | Required | Description |
|---|---|---|---|
| `kind` | string | no | One kind only: `conventions`, `skills`, `personas`, `design-systems`, `eval-rows`, `benchmark-tasks`, `benchmark-plans`, `benchmark-configs`, `run-records`, `task-checks`, `launch-registry`, `settings` or `host-settings` |
| `items` | boolean | no | `true` names every item with the file that wins; without it only counts and the names that differ from the base are printed |

For each layered kind: the layers in reading order with their folders and counts, the names a layer replaces and from which layer, retired names, clashes with their settled state, the place a new item would be written with the reason, and `waiting` (the items in an old location, with `cannotTell` when the engine manifest cannot tell instance items from shipped ones). For benchmark data, run and check records, the launch registry and the settings: the places read with counts, where a new item goes and what waits. `host-settings` lists the entries of an existing host settings file that wait, asked of the generator without writing. Writes nothing.

## boundary-check

**Read-only.** Scan a workspace that may leave the machine for work data. It is the gate any copy of a workspace to another machine must pass.

| Field | Type | Required | Description |
|---|---|---|---|
| `workspace` | string | yes | A mounted workspace whose boundary is `may-sync` |
| `format` | string | no | `json` (default) or `text`: one `file:line  pattern` line per finding, then the notes and a summary |

What it looks for: the names of the projects in `never-leaves` workspaces, as whole words in any capitalisation (also in file names), and the patterns of the instance's deny-list at `.ai/deny-list.yaml`, read by the same code as `scan-personal`, so the pattern format is the one described there. The built-in secret checks of `scan-personal` are not applied; this command is about work data. Binary files are skipped (their names are still checked) as are `.git`, `node_modules` and `dist`.

Each finding is `file` (relative to the workspace), `line` (0 when the pattern matched the file name), `pattern` (the deny-list pattern name, or `project:{name}`) and `kind` (`project-name` or `deny-list`). **The matched text is never printed.** Returns `workspace`, `projectNames` (what was looked for), `denyList` (`read` or `missing`), `filesScanned`, `findings`, `ok`, `summary` and `notes`. Without a deny-list only the project names are checked, and `notes` says so. A deny-list that cannot be read or is invalid is an error, not a pass. **Exits 1 on any finding**, with the same JSON on stderr. **Refuses** a `never-leaves` workspace (including the only workspace of a legacy root): it stays on this machine, so there is nothing to gate.

```
node mcp-server/dist/cli.js boundary-check '{"workspace":"life"}'
```

## upgrade

Bring this instance up to the engine version of the working tree. The engine is the product (code, rules, playbooks, templates); the instance is your own data. A release reaches a root that carries the engine as a git merge from the product remote, and an install as a new folder `engine/{version}/`; `upgrade` then does what a merge or a copy cannot: the migrations that move or rewrite your own files. **It never runs git and never commits.**

| Field | Type | Required | Description |
|---|---|---|---|
| `dryRun` | boolean | no | Default `true`: report and write nothing. `false` applies the migrations and records the version |

The engine version of the working tree is `version` in `mcp-server/package.json`. The instance records the version it last upgraded to, and the ids of the migrations it applied, in the `engine` block of `instance.yaml`. An instance with no `engine` block, and a legacy install with no `instance.yaml`, reads as `0.9.0` with nothing applied.

**The sandbox part.** Every report holds `sandbox`, placed before `pending` and `notes`: the lines `install`, `machine`, `sessions` and, where the old file is still there, `oldSetting` of `models-status`, in the same words, and `finding` on a trial. Neither ever refuses an upgrade: the status stays `pending` or `applied`. On a trial `finding` is `This install is a ` followed by the status's `install` line, so it begins `This install is a trial: this machine cannot build the sandbox: <reason>.`, and it is the first line of `needsOperator`. The `oldSetting` line is in `needsOperator` too, after it; nothing removes the file. A full install with no old file has no `finding` and adds nothing to `needsOperator`.

- **Same version, nothing pending:** `status: "current"`, nothing to do.
- **Working tree older than the record:** refused (`status: "refused"`, exit 1) with a message. An upgrade only moves forward: merge the newer product version, or switch to the branch that has it.
- **Working tree newer:** `status: "pending"` on a dry run. The report lists each pending migration with the file operations it plans (`create`, `move`, `rewrite`, `remove`, and `conflict` for anything it would refuse to overwrite), the upgrade notes of every version after the recorded one up to the working tree's (the `## x.y.z` sections of `UPGRADE.md`), and `checkpoint`, the git command that keeps a checkpoint branch. Run it on a clean working tree before you apply.
- **`dryRun: false`:** the migrations apply in order. Each id is recorded in `instance.yaml` when its migration finishes, and the new version is recorded once all of them did. `status: "applied"` lists `changed` and `needsOperator` (what only you can do, ending with the commit to make) and `commitMessage`. A migration that fails stops the run with its id unrecorded (`status: "failed"`, exit 1); the ones before it stay recorded, the version is not updated, and the next run continues at the failed one. Migrations are idempotent, so running again is safe.

**In an install** (a root that holds no engine of its own) the upgrade is run with the command of the version being taken, from `engine/{version}/`, and the notes are read from that folder. It is refused (`status: "refused"`, exit 1, nothing written) when the command does not sit in the root's engine folder or sits in a folder not named after the version it carries; the message names the folder it would have to sit in. The dry run adds `willWrite` (the kinds of root file the apply writes), `stale` (the live files that name an engine folder other than the one being taken, the old one and any older one a file still names, which is the scope `engine-paths` reads, each with `file` and `mentions` of `line`, `mention` and `now`: every file of each mounted workspace and the agent files of your own under `.claude/agents` and `.gemini/agents`, apart from the readme and the examples the product ships there, and the root's own files named below) and `records` (the mentions in record folders, counted per folder as `project-move` answers them); the upgrade rewrites none of them. Of the root's top the list takes only the files the engine reads or writes there (`instance.yaml`, `config.json`, the migration receipt, the launcher and the init files) and the host's settings files, so a file a person left at the root is not listed. Where `stale` is not empty the answer, in the dry run and in the applied run, carries `correctWith`, the command line that runs `engine-paths` through the launcher (`./duncan engine-paths '{}'`), and `needsOperator` names it. The applied run records the version and then writes the init files, the launcher, the host settings and the command wrappers of the three hosts from the new folder, lists them under `changed` and the wrappers it removed for skills the new version lacks under `removedWrappers`; a failed migration writes none of them. It asks you to start a new agent session and says the old engine folder is left as it was and may be removed once `engine-paths` reports it free, with that command's line; where `stale` is empty it adds that no live file names the folder now. No command removes an engine folder: the removal is yours. A `current` answer from an older version's command adds `newer`: each later version unpacked in the engine folder with `version` and the `command` line that runs its upgrade. Where the root has no git folder the answer has no `checkpoint`, no `commitMessage` and no line that names git. Where the engine is the root, none of this applies and nothing is written but `instance.yaml` and the migrations' files.

Migration `001-legacy-to-main` (engine 1.0.0) turns a legacy install into one workspace: it creates workspace `main` (boundary `never-leaves`, the default) with the same skeleton as `workspace-init`, moves every project from `domains/{domain}/projects/` and the personal files (profile, memory, decisions, growth, tasks, inbox, journal, reports) from `assistant/` into it, and rewrites root-relative mentions of the old paths inside the moved markdown and YAML files. Operational data stays under `assistant/`. It does nothing in an instance that already has workspaces, and it refuses, before changing anything, when the move would overwrite something that is not an untouched skeleton file.

The patch flow, in one paragraph: fetch the product remote (`git fetch product`), merge its `next` branch into your branch (`git merge product/next`) and settle any conflict, run `upgrade` as a dry run and read the plan and the notes, keep the checkpoint branch, run `upgrade` with `dryRun:false`, then review `git status` and commit the result yourself. The `/upgrade` skill walks an agent through the same steps and stops for you at each git command.

```
node mcp-server/dist/cli.js upgrade '{}'
node mcp-server/dist/cli.js upgrade '{"dryRun":false}'
```

## engine-paths

In an install, show or correct the pointers that the live files hold into an engine folder other than the one `instance.yaml` records. It reads every file of each mounted workspace and the agent files of your own under `.claude/agents` and `.gemini/agents` (not the readme and the examples the product ships there), the same files the upgrade lists, for every engine folder other than the one in use. A path a host imports behind an at sign (`@engine/{version}/...`) is read and corrected with its sign kept.

**A note names no version.** `engine/{path}` with no version between, such as `engine/domains/it/agent-rules.md`, means that file in the engine folder in use, and the init files say so to every agent. In a note, which is any markdown file of a workspace that is no record, the command takes the version out, also of a path into the folder in use, so a later release leaves the note right; `node engine/{version}/mcp-server/dist/cli.js` becomes `./duncan`. A path that a program or a host has to find keeps a version and gets the one in use: behind an at sign, as the target of a link, after a program such as `bash`, inside a code block, written from the machine's root, and in every agent file and every file that is not markdown. A new memory fact, line of the profile, convention or rule has the version in use taken out before the person is shown its text; a path into another version stays, since a note may speak of that version.

The upgrade lists the pointers and writes none; this command is what corrects them, on your word.

| Field | Type | Required | Description |
|---|---|---|---|
| `dryRun` | boolean | no | Default `true`: show what would change and write nothing. `false` rewrites |
| `leave` | string[] | no | Files from the root that this run does not rewrite. Their mentions stand under `left` with the reason "the person left it". A name that is no file with a mention is refused before anything is written, and the refusal names it. The list holds for one run. |

Output: `{ status, dryRun, message, files, left, records, folders }`. `status` is `nothing` (no pointer can be corrected), `pending` (a dry run with pointers to correct) or `applied`. `files` lists each file with `mentions` of `line`, `mention`, `now` and `text`, the line the mention stands on, cut to at most 200 characters around the mention. `left` lists the mentions that stay, each with `file`, `line`, `mention`, `text` and `reason`: "the person left it" for a file named in `leave`, "it names the engine folder and not a file in it" for a bare folder name such as `engine/1.0.14`, which is never rewritten, and otherwise that the path does not exist in the engine folder in use. `records` counts the mentions in record folders (plans, specs, decisions, state and the like) per folder and never rewrites them. Two more kinds of file count as records here and in the upgrade's list: every file in a folder named `research`, at any depth, and every file whose name holds a date written as year, month and day, such as `handover-2026-12-09.md`, counted under its own folder. `folders` answers for each engine folder at the root that is named like a version and is not the one in use: `path`, `mentions` (the live mentions that still name it: in a dry run those found now, in an applied run those left after the correction), `left` (how many of them the command cannot correct, already listed under `left`) and `free`, true when no live file names the folder. A record never holds a folder, and a pointer that is corrected no longer does. A folder is free to remove when its `free` is true; no command removes an engine folder, and the removal is yours. A pointer is corrected when its target exists in the engine folder in use, an absolute mention of the root from the root on. An applied run writes only the listed live files: no record, no generated file of the root and no file of an engine folder. A second run finds nothing to correct. Where the engine is the root the answer is `nothing`, exit 0.

## engine-drift

**Read-only.** List where this instance's engine files differ from the product version it last merged, so a personal edit to an engine file is visible and can become an override or an upstream change instead of a silent fork.

| Field | Type | Required | Description |
|---|---|---|---|
| `ref` | string | no | Any ref git can resolve. Default: the product remote's `next` branch |
| `remote` | string | no | Default `product` |
| `branch` | string | no | Default `next` |

Every path that `engine-manifest.yaml` classes as engine is compared with the same path in the product ref by git blob id, using read-only git (`rev-parse`, `ls-tree`, `hash-object` without `-w`). The working tree counts, committed or not. Returns `ref`, `status` (`known` or `unknown`), `commit`, and:

- `engine.changed`: engine files present in both with different content, which is a personal edit.
- `engine.missing`: engine files of the product that this instance does not have.
- `engine.localOnly`: engine paths only this instance has. Listed, not counted as drift.
- `expected`: every neutralized file (the product ships a neutral version, you keep your own) with its state: `differs`, `same`, `missing-here` or `absent-in-product`. A difference here is expected and never counts as drift.
- `drift` (true when an engine file changed or is missing), `summary`, and for `unknown` a `reason`.

A product ref that does not exist (no `product` remote yet, a branch not fetched, a name git cannot resolve) is reported as `status: "unknown"` with the git commands that would add it. It is not an error and the exit code is 0.

```
node mcp-server/dist/cli.js engine-drift '{}'
```

## gen-dashboard (web companion, tier 1)

**Read-only.** Renders project state — context, active milestones with task tallies, the history ledger, decisions, and summaries — into self-contained HTML (a portfolio index plus one page per project) under `assistant/dashboard/` (gitignored, personal, regenerable; the generator ships, the rendered HTML doesn't). Optional `project` renders a single project. Never mutates project state; safe to regenerate. Pages are inline-styled with a neutral default theme (no org branding), openable over `file://` with no external requests — the feature-map precedent scaled to the whole portfolio.

The render is two reusable layers the tier-2 live server (`serve`, M4) drives from live reads instead of a one-shot generation: a data-shaping layer (`dashboard/model.ts`, reusing `loadProjectModel` + `classifyMilestones`) and a template layer (`dashboard/templates.ts`, plain render-model in, HTML out) — the strict-superset seam between web tiers.

## serve (web companion, tier 2)

**Long-running, localhost-only.** `serve` (optional `port`, default 7317) starts the local companion server, distinct from the MCP stdio mode. It live-renders the substrate by driving the tier-1 templates from live reads on each request, and lets the operator act on it through the same validated command layer as the CLI. No web-owned state; the browser renders files and writes only through the shared cores.

- **Pages**: `/` (portfolio), `/{slug}.html` (project), `/cards/{slug}/{milestone}` (card inbox) — routed by slug, not filesystem path.
- **Knowledge**: `GET /knowledge/{slug}` (the index: paragraph, Stack line, a search box, and a Topics table of title, one-line answer, verified date and a status pill: Fresh, Stale, Untracked, Unverifiable, or Freshness unknown when drift cannot run), `GET /knowledge/{slug}/{topic}` (one page: aliases, verified stamps, the five sections, the connected projects that may be told, each linking to its project page where the install holds it, and when drift says stale a card naming each commit since verification with its date, subject and files), and `GET /knowledge/{slug}?q=` (search: the `knowledge-search` hits for that project at its default limit and budget, each with the connected projects it was given as one line of text; an empty `q` shows the form alone). Data comes from the knowledge parsers, `knowledge-search` and one `knowledge-drift` run per request. A project without `knowledge/` renders the index route's empty state (200); an unknown project is 404 `Project not found`, an unknown topic 404 `Topic not found`. Every page is reachable at its topic name, `search` included. The project page links `Knowledge base` when the project has `knowledge/INDEX.md` (the static `gen-dashboard` snapshot does not).
- **Shared pages**: for a project with the line `**Shared pages**`, the index, each shared page, the search and the project page say above that the pages lie in that repository and who reads them. The index shows the shared topics, and below them under `Your own pages` the ones that only the workspace has; an own page says that it is one. A stale shared page's card names the sources that differ, and the steps that changed them where there are any; a search hit says `moved` as `knowledge-search` does. The project page lists the decisions of both places and marks the shared ones; where the line is at fault it says so in their place, and the knowledge routes answer 500 with that sentence. Nothing here writes a page. A project without the line renders as before.
- **What changed**: a project's page lists its pages made by `what-changed`, newest first, each with its title, the date and the count of files, read from their record files (one that cannot be read is left out), and `GET /what-changed/{project}/{name}` serves one with its policy also as a header; a name or project that has no page answers 404, and no address reaches a file outside `assistant/what-changed/`. The static dashboard shows no list, as it shows no knowledge link.
- **Live read**: `/events` is a server-sent-events stream; a debounced recursive watcher over the projects tree pushes a coarse per-view invalidation on any change, so a terminal `claim-task` refreshes an open tab.
- **Run by a program** (`hostProgram` in `config.json`, `{"passFile": "{full path}"}`, never beside `hostNetwork`; see [the guide](../docs/guides/host-for-a-program.md)): `serve` listens on `127.0.0.1`, prints its address and no link, with a terminal and without, and every address, reads and streams included, asks for the pass as `Authorization: Bearer`. A request without it gets `401` and `{"error":"refused"}`. A start takes a `name`, and each act and read of a session can be given one; a start also takes a `reach`, `{"read"?, "write"?}` with full paths, after which the session sees those folders, its own and nothing else of the install ([A reach](../docs/guides/host-for-a-program.md#a-reach)); `GET /host/waiting` and `GET /host/surface` are reads of the same surface. A wrong entry or pass file ends the start with exit 78 and the reason. What this section says of the link, of the pass of a browser and of paired devices does not hold here.
- **One host per install**: at its start `serve` writes `assistant/host/host.json`, machine data never tracked: its address, its process, the system's mark of its start, the install's root and when it started, and nothing that lets a program act as the person. A second `serve` of the same install, on the same port or another, starts nothing and ends with exit 78 and `{"error": "A host of this install is running at http://127.0.0.1:{port}, started {time} as process {pid}: its pages can be read there, its buttons need the link its own terminal printed, and it is to be stopped before another is started."}`. The sentence speaks of a link only where the running host printed one: of a networked host it says that a paired device is used, and of a host with no terminal that it printed no link. A record of an earlier start of the system, or whose process is gone, is another process now or names another install, is stale, and of any number of starts at the same moment exactly one replaces it. The record is removed when the host ends in an orderly way, Ctrl-C included. No session can write the folder: the sandbox holds `assistant/host/` read-only, and the generated settings deny `Edit` and `Write` there.
- **With no terminal** (the error output is no terminal, as under a service manager): `serve` prints no link and no code in any case. Without `hostNetwork` it starts for this machine alone and says in one line that its pages can be read there and that its buttons need a start in a terminal. With `hostNetwork` set and the way from the network shut it does not start; when the way is shut while it runs, it starts no server for this machine, ends its runs and itself, and the host for this machine alone is started by hand in a terminal. With a terminal, where the server for this machine cannot start after a shut, as with its port taken, the host ends in the same orderly way, says why and exits with `75`. `serve` does not start, with `78`, where `config.json` cannot be read as a JSON object. On Windows alone, Git Bash gives a person no terminal that `serve` can see: there, where the variable `MSYSTEM` of Git Bash is set, none of the three standard streams is a terminal and neither an agent nor a session Duncan started is running the command, it counts as a terminal.
- **The address of the setting**: in numbers, or the name of one network interface, whose one private IPv4 address the host takes (IPv6 is passed over). An address of 169.254, which a machine gives itself, is never listened on: given in numbers it is refused, and on the interface it counts as no address. A public IPv4 address given in numbers ends the start. A public address or two private ones on a named interface, or a `name` that is an address and not the interface's, keep the way closed, at the start as later: nothing listens and the host waits. An address that is not there yet is no fault: the host starts and waits for it. While it runs it looks every 5 seconds; when the address is gone, changes or would not pass the checks of a start, nothing listens, the log says why, `host.json` holds the reason as `closed`, and it opens again through the same checks. Sessions go on and devices stay paired; the pages say for a day when the way was closed. `devices` (`list`) and `devices-code` say from the record of a running host that the way is closed for now and why.
- **A sleep, and a lost connection**: codes and the certificate are judged by the time of day. The limit of a run, 24 hours, counts the time the host ran and not the time the machine slept. A run that the command line ends because the connection to the model failed is recorded as interrupted, with a sentence that begins "The run was interrupted: the connection to the model was lost." and can go on. So is a run that, after a jump of the clock of more than a minute, waits 6 minutes for the model with nothing from it; a tool or a hook at work, or a held step, is waiting for something else.
- **How it ends**, read by a service manager from the exit code: `0` an orderly end, also at a stop, which ends the runs and takes at most about half a minute; `75` a fault that may pass by itself, such as a certificate not valid yet by the machine's clock or a port still taken (an address that is not there yet is waited for and ends nothing); `78` a fault that will not, such as another host of the install, a wrong setting or a certificate that is missing, expired or not for the name. Any other code is a crash.
- **The link and the pass**: in a terminal, after its first line `serve` prints the link `http://127.0.0.1:{port}/open?secret={secret}` once, on a line of its own. The link opens once. The first opening with the right secret answers a small page and nothing else: it sets a cookie that holds the first value of the pass (`HttpOnly`, `SameSite=Strict`, no domain, `Max-Age` of 30 days), and it hands the second value to the host's script `/scripts/open.js`, which keeps it in the browser's `localStorage` for the console's own address with its port and goes on to `/` in place of the link, so the secret leaves the address bar and the history. The page is sent with `no-store` and a policy that runs only the host's own script; with scripts off it says that the console's buttons need them. A second opening, with the same secret, is refused with 403 and sets nothing: "This link was opened already and opens nothing again: start the host again in your terminal for a new link." A wrong or missing secret is refused with the pass's sentence, sets nothing and leaves the link usable. A write needs both values: the cookie, and the second value in the header `x-duncan-host-pass`, which the console's pages send from `localStorage`. A cookie alone is refused, since a browser sends it to every server on 127.0.0.1 whatever its port, and the second value only the console's own pages can read. The secret and both values live in the host's process alone: they are never written to a file, an environment, a record or a log, and never printed again. A host started again makes new ones, so a browser that kept the old pass, from a bookmark for example, is refused until it opens the new link. A browser that lost its pass, or another browser, needs the host started again.
- **Validated write**: `POST /api/{claim-task|update-status|complete|answer-card}` calls the same command core (`commands/core.ts`) the CLI calls, one write path. A write is refused with 403 in this order: a request under another host's name, answered in plain text ("This server answers only to this machine's own name", as every address answers it), then, as JSON with an `error`, one from another site's page ("a page of another site may not change anything here"), one that is not JSON ("send JSON, as application/json"), and then one without the pass ("This browser is not the one the host was opened in: open the link the host printed in its terminal."). The pages and the reads ask for no pass. Invalid input returns the command-layer error (400); there is no raw web file write. The annotation proxy is a server of its own and asks for no pass.
- **Pages of sessions**: `GET /` (and `/index.html`) is the first page: the sessions in the index's order (waiting for the person, running, then the rest, newest first in each), a line naming the entries the index could not read, the form "Ask, or start a session", whose one box of words is sent by "Ask" to `session-ask` and by "Start" to `session-start` (on a trial, in its place, one card: `This install is a trial`, why it cannot start sessions, and what makes it full), `Opened elsewhere` with the desk sessions and then the portfolio. `GET /sessions/{id}` is one session's page, drawn whole from its files; `GET /desk/{id}` is a desk session's page, read only. A name that is no session of the host, or no desk session of the last seven days, answers 404 `Session not found` in plain text. A waiting session shows as a note at the top of every page the host draws, the first page, a project's page, the cards, the timeline, the benchmarks and the knowledge base among them. The pages the `dashboard` command writes show no session and no note. The pages of sessions are sent with a policy that allows no script but the host's own (`script-src 'self'`) and one style element by its hash, `x-frame-options: DENY`, `nosniff`, `no-referrer` and `no-store`. Their two scripts are served at `/scripts/first-page.js` and `/scripts/session.js`, and the link's page's at `/scripts/open.js`.
- **Writes of sessions**: each is `POST /api/{name}` with a JSON body, refused as every write is (see Validated write: another host's name, not a POST, another site's page, not JSON, then no pass), and a server started without a pass takes none. After those, a body that is not of the address's form answers 400 `{"error": "The request is not of the form this address takes: send {the form}."}`, and a refusal of the host's own function answers 400 `{"error": "{its words}"}`. A name that is no address is an unknown command (404), whatever name an object has by itself. A host that runs no sessions answers 404 for all of them. The answer is 200 with the JSON below.
  - `session-ask` takes `{"words": "{text}"}` and nothing else, and answers `{"session": {record}}` of a question. A question's record has `"kind": "question"` and `"format": 2`, written when it is made and changed by no later write. A record of a session has `"format": 1` and no `kind`. An engine of an earlier release reads only format 1, so it names a question's folder under `hidden` and never goes on with it as a session that writes. Each run of a question, a follow-up sent with `session-send` or `session-go-on` among them, only reads: the sandbox shows the install's folders read-only, the command line is run with `--tools Read,Grep,Glob`, `--permission-prompts none` and `--disable-slash-commands`, and no approval server. Its allow rules are `Read(//{folder}/**)` for the install's root, each workspace, the `codebases` folder, the scratch folder and each engine folder, by the path written and by the real path, and none of the tools by name; its denials add the command line's own sign-in file to those of every session. Where a conversation starts anew after an interruption came before the command line had written it down, the run's message holds the person's earlier words before the new one, for a question and for a session. A run of another sign-in than the setting's writes `assistant/models/hold.json`, for a question as for a session. On a trial, and where no session could start, the address answers 400 with the sentence and makes no record. A question is counted against the spending limit as `a question of the host`.
  - `session-start` takes `{"project": "{name}" | null, "words": "{text}", "modelClass": "light" | "standard" | "frontier"}`, where `"modelClass"` may be left out, and answers `{"session": {record}}`. A project the install does not have is refused (`There is no project {name} in this install: no session was started.`), and so is a class that is none of the three (`"huge" is not a class of model: the classes are light, standard, frontier. No session was started.`). The class of the new session is, in this order: the class fixed for the project, the class sent, the project's default, the install's default, standard. A class sent for a project whose class is fixed is set aside, with no refusal. The record keeps the class as `modelClass`, and every run of the session hands its name in the model setting to the command line as `--model`; a record from before has no `modelClass`, and its runs name no model. The first run starts at once, or the session waits its turn (`state` `waiting-turn`, with its `place`). A refusal of the starter, such as the spending limit, the sign-in or, on a trial, the trial's sentence, is not an answer of this address: the session is made and its record says `lastEnd` `{"how": "refused", "reason": "{the starter's words}"}`.
  - `session-send` takes `{"session", "text"}` and answers `{"message": {"id", "text", "at"}, "waits": true | false}`. `session-take-back` takes `{"session", "message"}` and answers `{"takenBack": "{id}"}`; a message that is no longer waiting is refused.
  - `session-stop` takes `{"session"}` and ends the run that is going with its whole process group, or takes a session that waits its turn out of the line, and answers `{"stopped": true, "sentence": "{what it did}"}`. A session with no run going is refused (`The session has no run going: nothing was stopped.`). `session-go-on` takes `{"session"}`, is for an interrupted session alone, and answers as a send does; its message is the host's.
  - A cap for a run: `session-start`, `session-ask`, `session-send` and `session-go-on` also take `"capUsd"`, the most the one run may spend, a number of dollars from 0.05 to 1000000; the install's own limit holds where it is smaller. A subscription takes none, and neither does a message to an interrupted session. A record that holds or has held a message with a cap has `"format": 5`, and every record lists under `ended` what each run cost and how it ended: [`docs/guides/host-for-a-program.md`](../docs/guides/host-for-a-program.md#caps-and-costs).
  - `session-answer-step` takes `{"session", "step", "decision": "allow" | "refuse", "words"?}`; words go with a refusal only. `session-answer-question` takes `{"session", "step", "decision": "answer", "answers": {"{question}": {"choices": ["{label}"]} | {"words": "{own words}"}}}` or `{"session", "step", "decision": "refuse", "words"?}`. Both answer `{"answered": {...}, "session", "step"}`. The first answer counts: one given already is refused with how it was given, as is one for a step whose run ended before an answer came, a step that was a question where the other address was used and the reverse, a choice the question lacks, several choices where one may be picked and a question left without an answer. A step is approved only as it is shown: a request over 64 KiB, or not of the form, is refused to the session at once, and the person is not offered it.
  - There is no address that allows a step always.
- **Reads of sessions**: they ask for no pass and change nothing. `GET /host/sessions` answers `{"sessions": [{record}], "hidden": [{"folder", "reason"}]}` in the order of the first page; `hidden` names an entry of the index that could not be read, which is left out alone. `GET /host/sessions/{id}` answers the record. `GET /host/sessions/{id}/events?after={place}` answers `{"events": [{"place", "event"}], "last"}`. The place of an event is its number in the session's events file counted from 1, and `after` is a whole number, 0 for before the first; anything else answers 400. `GET /host/sessions/{id}/stream` is `text/event-stream`: `: following`, then `id: {place}`, `event: line` and `data: {the event}` for each event after the place, and `event: state` with the record at the start and at each change of state. A reader that comes back sends the last place it saw as `Last-Event-ID` or as `?after=`, and is given what came after it, nothing before and nothing twice. `GET /sessions/{id}/items?after={place}` answers `{"last", "state", "items": [{"key", "html"}], "session-top", "work-sign", "held-apart", "controls", "mark"}`: the same drawing the page was made with, from that place on, for the page that follows its session; an item given again under its key replaces the first. `"work-sign"` is the sign of a run at work, empty when no run goes: what the run does, read from its events, the moment of its last sign of life and the host's clock at the drawing, which the page's script counts on from. `"session-top"` says the session's class and the model the command line reported in the ready line of the latest run that has one. Every JSON answer is `application/json; charset=utf-8` with `nosniff` and `no-store`.
- **The host's records**: under `assistant/host/`, never tracked, and read-only to every session. `host.json` is the host's record. `sessions/{id}/` is one session, `{id}` being 32 lowercase hexadecimal characters, and holds `session.json` (the record: state, project, first words, times, the conversation's identifier, the messages that wait, the place in the line, the runs, tokens, cost, how the last run ended, its last line, and while a run goes the steps held for the person), `events.jsonl` (one JSON line per event: `{"run", "at", "line"}` for a line the command line printed, or `{"run", "at", "host"}` for a sentence of the host), `sent.jsonl` (the messages, one line `{"run", "at", "text"}` per run), `conversation/` (where the command line keeps the conversation, writable inside the session at that place alone), `asked/` and `answers/`. What a session asks is a file in `asked/`, written by the approval tool from inside the sandbox, which may write there. What the person answers is a file in `answers/`, written by the host alone: it is read-only inside. A file is written beside and linked to its name, so no reader sees half of one. A session's folder that cannot be read is left out of the list and named under `hidden`.
- **No sign-in yet**: where no session could start, the first page of the host that `serve` starts says what is missing in place of the form, and a start is refused with the same words. That is so for a sign-in, a key or a spending limit that is missing, for a hold on model sessions, and for a vendor's command line that is not on the host's path. The vendor's variable for a long-lived sign-in (`CLAUDE_CODE_OAUTH_TOKEN`) does not count, since no session is given it.
- **Whose host it is**: the setting `hostPerson` of `config.json` at the root, a name the person chose, plain text of at most 40 signs (see Settings above). Every page the server draws then says `Host of` and the name at its top, and the title of its tab ends with the name. A page of what changed is sent as its file holds it, with a policy of its own, and takes no name. The page that asks for a code, the page of the terminal's link, every refusal, the headers and the names of the cookies hold no name. The joiners inside an emoji and between letters of a script that joins them, and the mark that draws a sign as an emoji, are part of a name. A name that is empty, shows nothing, is longer than 40 signs or holds signs that are not seen stops the start of `serve` with a sentence. Without the setting the pages name nobody.
- **Folders another account can read**: at its start `serve` says on its error output, and the page of devices says in a card, which folder of the install another account can read, on real paths: the root, `assistant`, its `host` and `sessions` folders and the workspaces, wherever they lie, and each folder above one of these that another account can change. It names the accounts, or says every other account, or names a group of which this machine does not list every account. Its line is `chmod go-rwx` for a folder to be read and `chmod go-w` for one to be changed; for a folder of another account than the one the host runs as it says who has to close it. It closes nothing. It judges by the folders' marks: access lists beside them are not seen, `root` is not counted, and on Windows nothing is looked at. With `hostPerson` set, the start of a host without `hostNetwork`, and a shut, also say that every account of the machine can read its pages.
- **How many sessions run at once**: the setting `hostSessionsAtOnce` of `config.json` at the root (see Settings above). Another session waits its turn.
- **The class of a session**: the form of the first page offers the classes of the model setting with the install's name for each, and selects the default of the project picked. The defaults are `hostSessionClass` and `hostProjectClasses` (see Settings above). The code that starts the host can give, beside its other options, `fixedClassOf` (`HostOptions` in `src/host/instance.ts`): a function that takes a project's name, or null for a session with no project, and answers at once the class fixed for it, or nothing. A fixed class wins over everything else, and the form shows no choice of class for that project. The host asks it for every project of the install, and for no project, when it starts, and refuses to start on an answer that is none of the classes (`The class fixed for the project atlas is "opus": it must be one of light, standard, frontier. The host does not start.`); a throw counts as such an answer. It is no setting. `serve` gives none.
- **Card UI**: the inbox page renders open cards (options, tradeoffs, recommendation, default, plus origin / premises / staleness state) as answerable prompts; answering `POST`s to `/api/answer-card`, which writes the answer and `answeredBy` to the inbox file through the card path and emits `card-answered` with the v2 meta conventions. The terminal agent picks up the answer by watching the file.
- **Tier-3 non-preclusion** (hosted multi-user is a later deployment, not a redesign): no absolute-path assumptions in the card/event protocols, a transport-agnostic write boundary, slug-keyed routing, and an optional `answeredBy` field on the card schema.

### loop-metrics posture section (control posture)

Derived live from the activity event log (`assistant/activity/events.jsonl`), not from telemetry — the same derived-not-stored posture as the `activity` command; a missing store yields a zeroed section. Under `digest.posture`:

- **`acceptance`** — `matchedRecommendation` and `matchedDefault` as `{ rate, matched, basis, unknown }` (basis = answered cards carrying the flag; `unknown` = flag-less, counted not guessed), plus `byClass[]` with the same rates per decision class (flag-less class → an `unknown` bucket).
- **`timeToAnswer`** — `{ perCard: [{ ref, ms }], averageMs, basis }`, pairing `card-opened` to `card-answered` on the same `ref`.
- **`steersPerSlice`** — `{ steers, slices, ratio }` (slices = distinct refs that saw a steering verb).
- **`takeOverRate`** — `{ takeOvers, steeringEvents, rate }` over the steering-verb events (`slice-accepted` + `steer` + `take-over`).
- **`rubberStamp`** — `{ raised, rate, threshold, basis, minBasis, signal }`. Raised when the matched-recommendation rate is at or above the field's instant-accept threshold (0.9) **and** the basis clears a minimum (3), so a single all-matched card can't cry wolf. Phrased as a signal, never a judgment.
- **`blindSpot`** — `{ audit, total, rate, byMilestone[], signal }` (unsurfaced-decisions-audit). Audit-origin `card-opened` events over all opened cards — how many decisions the adversarial audit pass caught that filing missed. Origin-less events count as `filed`. Two honest readings, never a verdict: a rising rate flags the class taxonomy or filing discipline; a zero rate with real slices present is either good coverage or a lazy audit. Audit cards carry `origin: audit` in the `card-opened` meta (a filed card needs no origin — absence means `filed`); the retro-card protocol lives in domains/it/control-posture.md.

---

# Part 2 — MCP tools

These are registered by `src/index.ts`, and only when a host registers the server, which is optional. `get_next_tasks` and `sync_conventions` give the answer of a command: `next-tasks` and `sync-conv` call the same logic. `approve` is offered only to a session of the host and has no command.

## Registering the MCP server

A host is told one line, once, with the absolute path of the root. In an install it names the launcher with the word `mcp` (for Claude Code, `claude mcp add duncan -- /absolute/path/to/root/duncan mcp`) and holds across upgrades. Where the engine is the root it names the server entry (`claude mcp add duncan -- node /absolute/path/to/root/mcp-server/dist/index.js`). Removal is the host's own (`claude mcp remove duncan`), and a new session is needed for either. A host can keep a registration for the folder it was made in: Claude Code keeps it private to one user and one project, in its own configuration under the project's absolute folder. A registration from before a move or a rename therefore stays tied to the old folder, so an old one is looked for and removed from inside that folder. Registering and removing change the host's own configuration, so the operator runs them and an agent session does not. The setup guide, `docs/guides/setup.md`, gives both cases, and the host pages in `mcp-server/configs/` give each host's own form.

## get_next_tasks

**Purpose**: return the next available tasks for a milestone — not done, not blocked, unclaimed (or claimed by current user) — plus parallelism hints.

**Surfaces**: the command `next-tasks` gives the same answer. The tool suits a host that picks structured tools up on its own; the response is what an agent reasons over to decide whether to spawn parallel teammates and which task IDs to spawn against.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `project` | string | yes | Project name (kebab-case directory under a workspace's `projects/`) |
| `milestone` | string | yes | Milestone name (matches the YAML filename in `state/milestones/` without `.yaml`, or a plan name discoverable in `plans/`) |

**Returns**:

```jsonc
{
  "success": true,
  "project": "my-app",
  "milestone": "auth-v1",
  "totalTasks": 12,
  "doneTasks": 4,
  "availableTasks": [
    {
      "taskId": "P2.1",
      "name": "Add session middleware",
      "files": ["src/auth/session.ts"],
      "action": "...",
      "verify": "npm run typecheck",
      "blockedBy": [],
      "status": "pending",
      "contextHints": [...]   // matches from project.md context-hints, if any
    }
  ],
  "hints": {
    "parallelGroups": [["P2.1", "P2.2"], ["P2.3"]],
    "suggestedApproach": "parallel",   // "parallel" | "sequential" | "mixed"
    "taskCount": 2                       // how many parallel groups exist
  },
  "allComplete": false
}
```

Errors: `NOT_FOUND` (no plan file or no tasks), `LEGACY_FORMAT`.

## approve

**Purpose**: ask the person whether a step may be taken, or put the agent's questions to them, and wait for the answer. It is the tool the command line asks before a step its settings do not allow outright in a session of the host (`--permission-prompt-tool`).

**Offered only to a session of the host.** The server registers it only when its environment names the two folders of the session's asking, `DUNCAN_HOST_ASKED` and `DUNCAN_HOST_ANSWERS`. A server registered with a host for your own work has no such tool.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `tool_name` | string | yes | The tool the agent wants to use. A question the agent puts arrives as the tool `AskUserQuestion` |
| `input` | object | yes | What the tool would be given, in full |
| `tool_use_id` | string | no | The command line's identifier of the use. It names the files of the request and of the answer when it is made of letters, digits, `_` and `-`; otherwise, or when a request of that name exists already, the tool names its own |

**Returns**: the one form the command line takes from a permission prompt tool, as JSON text: `{"behavior": "allow", "updatedInput": {...}}` for an allowed step (and for an answered question, with the answers), or `{"behavior": "deny", "message": "{the person's words}"}`, the words being `The person refused this step.` when none were given. The call stays open until the person answers, for a night if it takes one: the limit on the wait is the command line's, which the host sets for a run, not the tool's. It writes the request into `asked/` and reads the answer from `answers/` of the session's folder (see serve, the host's records).

## sync_conventions

**Purpose**: gather codebase data so the agent can compare what's stored in `project.md`'s `## Conventions` section against what the codebase actually does.

**Surfaces**: the command `sync-conv` gives the same answer. The agent is meant to diff stored vs detected conventions and surface what's drifted; a structured response makes that diff cheap.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `project` | string | yes | Project name (kebab-case) |

**Returns**:

```jsonc
{
  "success": true,
  "project": "my-app",
  "currentConventions": "...",          // text from project.md ## Conventions section
  "codebaseFingerprint": {
    "root": {
      "stack": { "dependencies": {...}, "devDependencies": {...}, "scripts": {...} },
      "typescript": { "compilerOptions": {...} },
      "configs": ["eslint.config.mjs", "tailwind.config.ts", ...]
    },
    "subprojects": {                     // populated when the codebase has multiple sub-repos
      "frontend": { "stack": {...}, "typescript": {...}, "configs": [...] },
      "backend":  { "stack": {...}, "typescript": {...}, "configs": [...] }
    },
    "folderStructure": ["frontend", "backend", "shared"]
  }
}
```

Detected config patterns: `angular.json`, `nest-cli.json`, `eslint.config.{js,mjs}`, `.eslintrc.{json,js,yaml,yml}`, `jest.config.{ts,js}`, `tailwind.config.{js,ts}`, `vite.config.{ts,js}`, `webpack.config.{ts,js}`, `nx.json`, `.prettierrc{,.json}`.

Errors: `NOT_FOUND` (project or codebase missing).

---

## Choosing the right surface

| You want to... | Use |
|---|---|
| Initialize a project | CLI `init` |
| Create a spec | CLI `create-spec` |
| Create a plan | CLI `create-plan` |
| See what to work on next | CLI `next-tasks` (or the MCP tool `get_next_tasks`) |
| See a project's milestones (incl. planned-but-unstarted) | CLI `milestones` |
| Claim / mark a task done | CLI `claim-task` / `update-status` |
| Close a milestone | CLI `complete` |
| Keep what a project now knows, with one yes | CLI `knowledge-propose` |
| Scaffold a project's knowledge base | CLI `knowledge-scaffold` |
| Ask any question of the records: a decision, a spec, a note, a memory, a skill | CLI `find` |
| Hand a task to a subagent | CLI `brief` |
| Search knowledge pages for a question | CLI `knowledge-search` (or ask through `/knowledge`) |
| Find knowledge pages gone stale against the code | CLI `knowledge-drift` |
| List the questions the knowledge base could not answer | CLI `knowledge-gaps` |
| Capture / pause session/project state for resume | **`/wrap-up`** |
| Audit codebase vs stored conventions | CLI `sync-conv` (or the MCP tool `sync_conventions`) |

The CLI alone covers every step. If your client has no shell, fall back to the prompt files under `domains/it/prompts/archive/` for the legacy human-driven equivalents.

## devices

The paired devices of a host that is open to the home network (`hostNetwork` in `config.json`, see [the guide](../docs/guides/home-network.md)). Input: `action`, one of `list` (the default), `remove` (with `device`, the id or the name; a name two devices share takes nothing off), `remove-all` and `shut`. `shut` closes the way from the network and takes every device off; a host that runs goes on for this machine alone and prints a new link in its terminal, and one without a terminal, a service's, ends its runs and itself. It works while the host runs and while it does not. On a host a program runs (`hostProgram`) no device is paired: `list` says so, and no code is shown. An agent may run it on the person's word, since it only closes; a session the host started cannot write the host's records and is told the page of devices. It never shows a code.

## devices-code

Shows the code that pairs one device, ten signs for five minutes, in the person's own terminal and nowhere else. It is refused without a terminal, where an agent or a session Duncan started runs it, by the rules guard and by the generated host settings. `reopen:true` opens again a way that was shut; the host is then to be started again.

## host-service

Prints on standard output the description of a systemd service for the host of this install and its engine in use, of the account that runs the command, and in its first lines what a person types to put it in, to have it run with nobody signed in, to read its log and to take it out. It installs nothing and takes no input. The file is `~/.config/systemd/user/duncan-host-{id}.service`, `{id}` made of the install's folder. Node, the command line `claude` and bubblewrap are named by their full paths, found on the path of the terminal that runs it, and it is refused where `claude` is not found, or where one of these paths, the install's among them, holds a dollar sign or a backslash. To print it over the one in place, print into a file beside it and move that over only on success, as the description's own lines do: a shell empties a file it prints into before the command has run. The service starts `serve` again after a failure with a pause that grows from 10 seconds to two minutes, gives up after 8 starts within 20 minutes, and never tries again after exit 78. It restricts no namespaces and no new privileges, which bubblewrap needs for the sandbox of a session. Where systemd does not run, the command says that it knows systemd alone. Where neither `hostNetwork` nor `hostProgram` is set it says so on standard error, since a host with no terminal then serves pages that can only be read, on this machine. With `hostProgram` the description is the same and the program reaches the service with its pass.

`upgrade` reads the file in place and names it under `needsOperator` when it names another engine than the one being taken, or is not the one `host-service` would print now.

`serve` with `hostNetwork` set listens on that one address over TLS alone, prints the address and no link, and does not start where the certificate or its key is missing, expired, open to others or not for the name, or where an address given in numbers is not a private one or is one of 169.254. A private address this machine does not have yet is waited for. The setting's port is the one used; `port` of `serve` then counts only for a host whose way from the network is shut.
