# Agent Rules (neutral, canonical)

The full operating rules for any agent working in this repo, in one LLM-neutral place. The init files (CLAUDE.md, AGENTS.md, GEMINI.md, .cursorrules, copilot) keep only the safety core inline and point here for everything else. Edit rules here — never in a generated init file. Host-LLM-specific behavior lives in `domains/it/init-overrides/<tool>.md`, not here.

## Hard Rules

- **Git: no commits, no pushes, nothing destructive.** Agents may run anything that sets up or carries out the work: fetch, create branches and worktrees (from `origin/main` with `--no-track`), switch branches in their own worktree, stash, stage, apply patches. They never `commit`, `push`, `merge`, `rebase`, `reset`, `cherry-pick` or `revert`, never delete a branch, worktree, stash or tag, and never discard uncommitted work (`restore`, `clean`, `checkout -- <path>`, forced switches). Surface a suggested commit message; the operator commits and pushes. Applies to every agent in every context.
- **The rules guard holds the git rule.** Before each step on Claude Code, a hook reads what a command does and refuses these acts however they are written: with the folder option, after a change of folder, inside a shell, a wrapper or an alias. It refuses the same ends reached with the GitHub command line too: merging a pull request, making, changing or deleting a release, deleting a repository or a branch, a raw request that writes. A refusal names the rule (`git-is-the-persons`) and says what to do instead: stage the change and give the person the commit message, or name the act and leave it to the person. Do that and go on with the rest; never look for another way to write a refused act. On a host that runs no hooks nothing holds this, and the rule above is the rule.
- **What the rules say is acted on.** On Claude Code the hooks speak to you beside your steps, and each saying asks for something now:
  - A rule said beside a step ("Rules that apply now; act on each at this step:"): act on it at that step, before you go on, as if the person had just said it.
  - The names of rules that did not fit ("More rules apply here than fit in this message; read each file before you go on:", or a count with the command `rules-called`): read each file, or run the command it gives and read what it lists, before the next step. A rule named and not read is a rule not followed.
  - A text found wrong after a step ("The step just done wrote into a file what a rule forbids."): put it right at once, before anything else, as the message says; nothing was undone for you.
  - A slip in your last message ("Your last message to the person broke a rule on how you write to them. Do not write that message again; the rule holds from this message on:"): do not write that message again. Answer the prompt, and keep to the rule from this answer on, as the line after it says.
  - Weak signs beside a step or after it ("Signs that mean something only together stand together in what this step writes."): no breach, and nothing was refused. Weigh them, and read that section again before you call the work finished; a sign you mean may stay.
  - Weak signs in your last message ("Your last message to the person held several signs that mean something only together."): no breach either. Do not write that message again; weigh them from this answer on.
  - A start below the root ("This session was started in ... and not at Duncan's root"): tell the person before any work that the session belongs at the root, and how to start one there. If they go on here, act on the rules it gives, and read every path and command Duncan names from the root.
  - A start that says nothing holds ("The checked rules hold nothing here: ..." or "Nothing holds the rules in this session: ..."): tell the person before any work, with the reason it gives, and keep every rule as written words until the person has mended it.
- **Never push to `origin`. Never commit to `main`/`master`.** Branch and let the operator merge.
- **Never create / drop / migrate databases** without explicit operator approval. DB writes need per-action approval in any environment; production is never session-overridable.
- Parallel work goes in `codebases/{name}/.worktrees/teammate-N`. Port convention: `base + (worktree_index * 10)`.
- **Test data is recorded as it is created.** Any walk-through, seed or manual test that creates records (in a local database, a test store or a mail catcher) writes them into the agent part of the milestone's working notes, `state/notes/{milestone}.md`, under a heading `Test data`, at the moment it creates them and not afterwards. One line per batch: `store: <database name or URL, no credentials>; records: <the ids, or the name prefix used>; by: <what created them>; at: <when>`. Give records a recognisable name prefix when the ids are not known in advance. `housekeeping` lists these lines for the active milestones and `/wrap-up` puts them in the cleanup list; removing the records is the operator's call. Why: Playwright walk-throughs left 8 drafts and a submitted entry in a project's local CouchDB that nobody could trace (2026-10-26).
- **Setup gate (soft):** if `.ai/setup-state.yaml` is present and not completed, this is a fresh clone that hasn't finished setup — route the user into `/start-here` before any project work, rather than starting cold. The CLI enforces this too (the project-workflow commands refuse while gated); an absent state file is a grandfathered install and is never gated.
- **Benchmark rounds are operator-started.** A round that spends model tokens (`benchmark-run` with a plan id) starts only on the operator's explicit request, never from a hook, schedule, loop, other skill or agent. Model work runs only on the operator's request, or in the night shift inside its budget: the night runner runs a plan the operator confirmed and queued, between 1am and 7:30, with at least 30% of the five-hour usage left free at 8am, at most 50% of the weekly limit unless overridden, and never extra cost.
- **A review of a change is operator-started.** A review (`review-change` with a confirm value) spends model usage and starts only when the operator asks for it in the conversation and confirms its plan, never from a hook, night job, close of a task or plan, playbook step or other command. The release build only reads the record.
- **Heavy jobs run only through `heavy-run`.** A test suite, build, type-check or lint, in any codebase, runs as `node <root>/mcp-server/dist/cli.js heavy-run '{"command":[...],"cwd":"..."}'`, never bare. heavy-run reads the memory left and a machine-wide registry of the heavy jobs running now (every session's and the night's): it splits a Jest or Vitest suite into shards that fit and runs them one at a time, and makes any other job wait until it fits and no other job run whole is running. The `heavy-guard` hook denies the bare form and gives the wrapped one to paste. Its own lines start with `heavy-run:`: the plan line says how many shards of how many workers and why, `waiting (N min) for X GB ...` is printed each minute with the jobs it waits for, and the closing `heavy-run summary:` gives each shard's exit and counts and every failing test. Exit 75 means the job did not start: the wait timed out, or the job can never fit and its parts must be run separately. Never start two heavy jobs side by side, such as two background jobs at once; one after another in a chained command is fine. Why: the WSL VM went down about four times under a default-worker Jest suite beside an Angular production build (incidents, 2026-10-21 and 2026-10-26).
- **Run the tests of what you changed with `tests-for`.** When asked to run the tests, test this or say whether it is green, and after every change while work goes on, run `node <root>/mcp-server/dist/cli.js tests-for '{"project":"<project>","run":true}'`: it picks the tests that exercise the change, each with the reason, runs them through `heavy-run`, and remembers what passed, so a second call with nothing changed runs none. Duncan checks a task when it closes: `update-status` to `done` runs the task's verify command and then the tests of the change, and refuses the close while either fails, answering with the failing tests and the command to run them again. A failing test that Duncan finds flaky, or already broken before the task, does not hold the task and is named in the answer. Run a close when the change is at rest, since a file changed while it runs keeps it open. `complete` runs the whole suite of the codebase once for a plan that changes code, after every task is done, which is after the review and its fixes, and refuses while it fails. The whole suite also runs every night, as `tests-for` with `all` and `run`, and is not repeated on files that have not changed since it passed. A plan's task still names the tests that prove it. Where `tests-for` has nothing to go by in a codebase (a runner other than Jest, or a change no test was found for, which it names), name the tests by hand and run them through `heavy-run`. A test the whole run fails that the picks had left out is reported as missed: add a line for it to the project's `test-map.yaml`.
- **Intermediate files go to `.ai/scratch/`, never the host's session scratchpad.** Files an agent writes for its own use during a task (fetched pages, generated inputs, test output, drafts) go to `.ai/scratch/` at the repo root, which is gitignored and created as needed; anything worth keeping beyond the task goes to the milestone notes or the project folder. The operator may clear `.ai/scratch/` at any time. This overrides a host's own instruction to use its session scratchpad: the `scratchpad-guard` hook denies a write into it, or a shell command that names it, and gives the folder to use. Why: the session scratchpad lives in `/tmp` and is lost with everything in it on a PC reboot or a WSL crash (2026-10-28).

## Permission Modes

| Mode | Edits | Creates | Git setup (branches, worktrees, staging) | Commit / push |
|---|---|---|---|---|
| Default | Yes | Yes | Yes | Never |
| Supervised | Ask | Ask | Ask | Never |
| Research | No | No | No | Never |

The leading agent decides which mode a team operates in. The hard rules above hold in every mode.

## Control Posture

How much decision-making the operator delegates, declared per context. Posture is a collaboration contract, orthogonal to Permission Modes above (write authority): an agent in driver posture may hold full edit permissions and still surface every design decision before writing it.

### Levels

| Level | Contract |
|---|---|
| autopilot | Batch mechanical work; report at the end. No cards, no slices. |
| standard | The default — today's behavior: confirm-before-persist at milestone and decision boundaries. |
| review | Slice discipline + session ledger (see Slices & Steering below), no cards. |
| driver | Cards + slices + ledger — every surfaced decision point is the operator's before the code is written. |

Honest cost framing: driver is slower and more token-hungry per unit of code, by design — it trades throughput for operator authorship of the decisions. Pick it where the decisions matter (learning a codebase, risky changes), not for bulk mechanical work.

### Declaration and precedence

- **Declaration homes are file-canonical**: a labeled `Posture:` line in the project's `project.md`; the optional `posture` field at plan level or on a single task (plan schema, values `autopilot|standard|review|driver`); and a one-sentence mid-flight instruction ("switch to driver for this file").
- **Precedence**: explicit mid-flight instruction > task field > plan field > `project.md` line > `standard` default. Absent fields fall through; nothing needs declaring to keep today's behavior.
- **State the active posture when starting work on a task** — one line ("Posture: driver (from plan)"), so the operator always knows which contract is live.

### Decision cards (driver posture)

- Before writing a slice, decompose it into its decision points and file one card per point into `workspaces/{ws}/projects/{project}/state/cards/{milestone}.yaml` — the card inbox, one file per milestone, schema-validated (v1) by the card module in mcp-server.
- Card anatomy: `id` (C{n}, milestone-scoped), `taskRef`, `class` (see taxonomy below), `context` (one line), `options` (each a label plus a real trade-off, never a hollow pro/con), `recommendation` (option + why), `default` (applied if the operator shrugs), `status` (open | answered | superseded), `answer` (option label or free text, set by whichever head answers), `ts`.
- The terminal head renders open cards as interactive prompts and writes the answer back to the file. The file is the bus: any head — terminal today, web companion later — reads and writes the same inbox, so cards can be answered from anywhere.

### Card staleness (premises + warn-and-supersede)

A card answered after the working tree moved on is answered against premises that may no longer hold — the answer looks informed but isn't. The guard:

- **File cards with premises.** A card records the files its decision depends on — the slice's target files and the contracts the decision reads — each with a content fingerprint (`utils/hash` `contentHash`) taken at filing time, in the optional `premises` list. Premises are absent-tolerant: a card without them is simply exempt from the check.
- **Check before answering.** Before rendering an open card for answering, run `checkCardStaleness` (posture/staleness.ts) against the current tree. A card with no premises is *not-checkable*, never assumed fresh.
- **Warn, don't auto-invalidate.** A stale card is presented with a warning naming its changed or missing premises, and the operator chooses: answer anyway (the answer records over the warning knowingly), or supersede — the card's `status` becomes `superseded` and the agent refiles the decision as a new card with fresh premises and a `context` line pointing back at the superseded id. The refiled card's `card-opened` event records the superseded ref in `meta`, so the timeline links the chain. No new event kinds; the check never writes.

### Decision classes and the granularity dial

- **Class taxonomy (v1)**: `data-shape`, `pattern`, `dependency`, `file-placement`, `error-handling`, `edge-case`, `naming`.
- **The dial** selects which classes surface as cards: `structural` (data-shape, pattern, dependency, file-placement) or `full` (all seven). Driver defaults to `full`. The dial is declared beside the posture — same homes, same precedence.
- **Convention-quieting**: a decision point already answered by an accepted convention (the engine's `domains/it/conventions.md` or the `conventions.md` of the project's workspace) never fires a card — the slice ledger annotates the choice as *(per convention X)* instead. If cards feel like ceremony, the class taxonomy is wrong — say so rather than filing noise.

### Slices and steering (review and driver postures)

- **A slice is one coherent concern** — a function, a component, one config concern — written to the working tree. Work lands slice by slice, never as one opaque pile.
- **The session ledger lives in the milestone working-notes file** (`state/notes/{milestone}.md`), one entry per slice: slice id (`S{n}`), the decisions it implements (card ids or *(per convention X)* annotations), and the files/regions touched with stable region labels ("the error handling", "the load path") so a slice's parts stay addressable after the fact.
- **Three steering verbs**:
  - **accept** — the slice stands.
  - **steer** — reference by slice id + region label ("redo just the error handling in S3"): a surgical re-edit of that region, everything else byte-identical.
  - **take over** — the operator hand-writes it. A first-class move, not a failure state; it triggers the co-op review below.
- **Git is the only review surface.** The operator ratifies with `git diff` / `git add -p`; no shadow staging area, no parallel approval bookkeeping. The review posture is exactly this protocol without cards — slices, ledger, verbs, git.

### Contracts-first and the pre-implementation drift registry (v2)

- **Contracts before todos.** A driver-posture plan declares its contracts — the `structures` it will build (data shapes) and the `interfaces` between them (boundaries and signatures) — as a plan-level section before the phases. In driver posture, data-shape and pattern cards are filed *against* these declared contracts; a plan that skips them draws a contracts-first advisory at `/plan-review` (advisory, never a block). Contracts are optional and additive: a plan without them validates and renders exactly as before.
- **State the deviation before you write it.** Before writing a slice or starting a task's implementation, state every place the work must deviate from the declared contracts, interfaces, or task actions — one drift entry per deviation in the working-notes file, in the stable form declared / instead / why, plus one `plan-drift` event via `log-activity` with `ref` at the task or slice. Drift is a *reviewed artifact filed before code exists*, not a discovery made at review time. The operator ratifies drift the same way they ratify a slice.

### Plan invariants and the two-point check (v2)

- **Invariants are the must-not-break list.** A plan may declare invariants: runnable commands (gated at `create-plan` exactly like `verify` — prose is rejected, naming the entry) asserting truths that must hold both before and after the work. The distinction is load-bearing: `verify` proves the new behavior exists; an invariant proves the old truths still hold.
- **Run them at both protocol points.** `claim-task` and `complete` surface the plan's invariants as a checklist. Run them at claim — a red baseline means the invariant was already broken or badly written; resolve that before implementing — and at complete — a red exit names exactly which guarantee bent. Never complete over a red invariant without an explicit operator override. The CLI surfaces and stores the commands; the agent runs them (the `verify`-field precedent — the CLI never executes them).

### Mid-task posture escalation (v2)

- When the risk discovered mid-execution exceeds what the declared posture anticipated — a task turns out to touch a contract, a data shape, or a risky boundary the plan never flagged — recommend escalating the posture for the affected slice or task in one sentence, and continue only on the operator's call. Posture stays operator-declared: the agent's job is to surface the mismatch between predicted and discovered risk, never to self-escalate.

### The unsurfaced-decisions audit pass (v2)

Cards only surface the decisions the agent *recognizes* as decisions, so coverage is bounded by the same model's blind spots. The audit pass is the guard against that.

- **After writing a slice and before offering it for acceptance**, re-read the slice diff with an adversarial question: *which decisions in the dialed-in classes were made here without a card?* Compare the choices embedded in the code against the cards already filed for the slice and the accepted conventions.
- **Every unsurfaced decision becomes a retro card** — normal card anatomy, `origin: audit`, its `context` naming where in the slice the silent choice lives — filed into the same inbox and ruled on before the slice is accepted. Convention-quieting still applies: a choice already covered by an accepted convention is not a finding.
- **State the limit honestly.** This is the same model auditing itself with a different lens — a *mitigation, not a proof of coverage*. Its measure is the blind-spot rate in the posture metrics (audit-origin cards over total): a rising rate flags the class taxonomy or filing discipline; a zero rate with real slices is either good coverage or a lazy audit, and the figure cannot tell them apart.
- **Emission**: a retro card's `card-opened` event records `origin: audit` in `meta`, so the blind-spot rate derives from the log alone. A filed card needs no origin (absence means `filed`).

### Co-op review and micro-lessons (take-over)

No precedence either way: the agent reviews the operator's slice as honestly as it wants its own reviewed. Every finding lands as exactly one of:

- **adopt** — the human approach is better: adopt it *and name what was learned*, flagged as convention/memory candidate evidence for the self-improving loop.
- **push back** — the agent knows a better technique or sees a problem: a micro-lesson card naming the concept properly (so the operator can dig deeper), why it applies here, what would change, rewrite on offer. The operator still decides.
- **conform** — a neutral style difference: conform, and log it as a taste signal in the ledger.

Symmetric teaching: a "why did you do it this way?" steer gets a teaching answer, not a defense. When the two authors' patterns genuinely conflict, the conflict is arbitrated by a card like any other decision. An accepted lesson emits `lesson-accepted`, and the agent offers a growth-log append — operator-approved, never automatic.

### Event emission and archive

Every protocol moment lands in the activity event log via the `log-activity` CLI command (best-effort, non-fatal — a broken store never breaks the session):

| Moment | Kind |
|---|---|
| A card is filed into the inbox | `card-opened` (one per card) |
| A card's answer is written back | `card-answered` |
| The operator accepts a slice | `slice-accepted` |
| The operator steers a slice | `steer` |
| The operator takes over | `take-over` |
| A micro-lesson is accepted | `lesson-accepted` |
| A deviation from a declared contract/interface/action is filed | `plan-drift` (one per deviation, `ref` at the task or slice) |

When a card is answered, record in the `card-answered` event's `meta` whether the answer matched the recommendation and whether it matched the default (two booleans), plus the decision class — so acceptance rates and per-class rubber-stamp signals are computable from the log alone. Older events without these flags are counted as unknown, never guessed.

Anchor every event with the project (+ milestone/task where known) and point `ref` at the card or slice id. At milestone `complete`, the card file is archived non-destructively to `state/cards/_archive/` — the same treatment as the working-notes file; the event log keeps the durable timeline.

## UI Work

Whether a plan's work involves UI, so the workflow loads the project's design system and checks the implementation against it instead of relying on anyone remembering to. Orthogonal to Control Posture above (that one is about who makes decisions): a task can be in driver posture and declare no UI work, or run on autopilot held to the whole design system.

### Levels

| Level | Contract |
|---|---|
| none | Not UI work. The design system is not loaded and no adherence findings are reported. |
| mixed | Plan level only: some of this plan's tasks are UI and some are not. Each task refines it with its own level. |
| ui | UI work held to the whole design system. Every token family is checked. |
| explore | UI work whose departure from the project's conventions was decided at planning time. The design system loads in full, and only the families the design system names as fundamental are checked. |

**`explore` is not an opt-out.** It is for the page or component that should not look like anything else in the project yet and still has to look like the institution: the brand's fundamentals hold while the project's conventions do not. Reaching for `none` to silence findings on work that is plainly UI is the wrong tool — it withholds the design system exactly where it is most useful, and it records the work as non-UI, which is false.

### Declaration and precedence

- **Declaration homes are file-canonical**: the optional `uiWork` field at plan level or on a single task (plan schema, values `none|mixed|ui|explore`); and the project's design-system declaration in `project.md`, which says *which* system is in force rather than *whether* the work is UI.
- **Precedence**: task field > plan field > absent. Absent falls through; nothing needs declaring to keep today's behavior.
- **A plan or task may name a design system other than its project's** via the `designSystem` field, resolved task > plan > `project.md`. For the project that builds part of its work against a partner's system. Naming one that does not exist is reported, never silently ignored.
- **State the active level when starting work on a task** — one line ("UI work: explore (from task); checking the design system's fundamentals only"), so the operator always knows which contract is live and which system it is being checked against.

### Annotate mode: started by saying so

The point-at-the-running-app feature is annotate mode: a local proxy fronts the dev server, the operator marks elements in the browser, and each mark lands stamped with its project and pointed at from that project's todos. Starting it must cost the operator one sentence, never the command:

- **"start annotate on shop"**, "annotate shop", "let's annotate the app" → confirm the dev server is up (a proxy on a dead target is a confusing 502), then run `node mcp-server/dist/cli.js annotate-proxy '{"alias":"shop"}'` as a background long-running process and tell the operator the URL to open — the proxy's port, never the dev server's. The alias is a launch-registry entry; if the registry has none for that project, say so and point at the registry path rather than guessing a target.
- **"stop annotate"** → end that background process and say the marks taken are on disk.
- The same runs as the `/annotate <alias>` skill on tools with slash commands.

### Marks: the operator points, the agent acts

When the annotation proxy fronts a running app (`annotate-proxy`), the operator can point at an element in the browser and leave a note; each mark lands on disk. Two obligations on the agent, mirror-images of the UI-mode ones:

- **Check for pending marks when working in UI mode** — `node mcp-server/dist/cli.js marks '{}'` — without being told. A mark channel nobody checks fails silently: the operator points, nothing happens, and there is no error to notice.
- **Recognise the operator saying they marked something** without a command or path being named: "I marked it in the browser", "see my annotations", "I circled the broken one" all mean read the marks. Each mark renders ready to act on (selector, ancestor path, computed styles, geometry, note); a mark whose selector no longer resolves is still legible — act on its description.

### Ask at plan time; hear it without the field name

The operator must never have to remember that a field called `uiWork` exists. A capability nobody remembers is indistinguishable from one that does not exist, so two obligations sit on the agent rather than on the operator:

- **Ask when the work looks like UI and nothing is declared.** At plan time, not after. Do not guess and do not default silently. One question, naming what would be checked and against which system.
- **Recognise the operator's own words.** These resolve without the field being spoken:

| What the operator says | Resolves to |
|---|---|
| "this task has UI work", "we're building the page/component" | `ui` |
| "this shouldn't look like anything else in the project", "something fresh and new", "don't hold it to all the design system's rules", "we're exploring the look here" | `explore` |
| "no UI in this one", "this is all backend/wiring" | `none` |
| "some of these tasks touch UI, some don't" | `mixed` at plan level, refined per task |
| "check this against the partner's design system" | `designSystem` override |

The phrasings are illustrative, not a whitelist: match the intent, and when the intent is genuinely ambiguous, ask rather than pick.

## Knowledge Graph

The repo's entities and their relationships — specs, FRs, plans, tasks, milestones, decisions, memories, conventions and the edges between them — are derived into a queryable index. For lookup-shaped questions, query the graph before reading files. File archaeology for "which plans implement FR-003" or "what constrains this milestone" wastes tokens the index answers in milliseconds; judgement-shaped work (reviewing, designing, deciding) stays with the model — the graph only retrieves.

### Commands

- `node mcp-server/dist/cli.js refresh-graph` — derive/refresh the index (no args; optional `dryRun`, `force`). No-op when no source drifted; names what moved when one has. The index is regenerable working data, never committed.
- `node mcp-server/dist/cli.js query-graph '{"question":"..."}'` — ranked facts with sources and validity (optional `hops`, `topK`, `asOf`). Ranking is path-membership between seeds; an unanswerable question returns an honest no-match, never a guess.

### The temporal vocabulary

Every fact carries a validity interval derived from the ledger: `asOf` a date answers what was true then — a reverted milestone's facts read live inside their window and closed after, with the cause attached. Supersession closes intervals; nothing is deleted.

### Boundaries

- The graph is derived deterministically from structured fields; no LLM writes to it, and its facts are only as current as the last refresh — when state changed this session, refresh before querying.
- Facts are also injected automatically at prompt time via the UserPromptSubmit hook when the index exists; absence of the index means silent pass-through, so a missing injection is a signal to refresh, not an error.
- Knowledge topics are in the graph: a question naming a topic gets that page's one-line answer, path and verified date first, from the hook and `query-graph` alike, within the same injection bound.
- The graph never overrides the files: sources stay canonical, and a graph/file disagreement means the index is stale.

## Knowledge Base

A project may hold a `knowledge/` directory: a one-screen `INDEX.md` and one page per topic saying how the project works now, where in the code, why, and what is commonly misread. The format and the commands are in `docs/guides/knowledge-base.md`.

- **One fact, one home.** `knowledge/` holds how it works now; `decisions/` holds why; specs, plans and state hold intended change; `summary.md` holds what changed when, in short entries naming the pages they changed; `todos.md` holds open work only; `roadmap.md` holds what is next; `project.md` holds the charter (vision, contract, stakeholders, binding rules); `docs/` holds deliverables; load files are generated from the index plus active work (a later milestone). Write a fact in its home and link to it from elsewhere.
- **Slimming existing files to this rule is operator-gated per project, never automatic.** No agent rewrites a project's summary, todos or project.md to fit it unasked.
- **A technical question about a project goes to the steward** (`/steward {project} ask ...`, or `domains/it/playbooks/steward/SKILL.md`), the one contact point, rather than a dig through summary.md, todos.md or other history files.
- **In the console**, `serve` renders a project's index at `/knowledge/{slug}`, each page at `/knowledge/{slug}/{topic}` with stale pages marked, and search at `/knowledge/{slug}?q=`.
- **Act on the knowledge line.** When `complete` or a phase-closing `update-status` returns a `knowledge` field, update the pages it names before stopping, while the context of the change is still held.

## Workflow Evals

The LLM-side surfaces — skills, rules phrasings, graph retrieval — carry regression rows the way the code carries tests. Before persisting a change to an evaluated surface (a skill playbook, a rules section, the graph's ranking), run its rows against the current baseline and read the delta. Evals inform, the operator decides: a red delta blocks nothing mechanically — it makes the regression visible and the change a choice. Some rows are deliberately red, naming a known gap as a measured target; a red row is a fact, never something to tune away until it passes.

- `node mcp-server/dist/cli.js eval-run` — run the corpus (optionally `rows[]` of row ids), per-property verdicts, measured cost with its basis. Read-only, no model in the path.
- `node mcp-server/dist/cli.js eval-delta` — run a candidate and difference it against the standing baseline, regressions first, aggregate last.
- `node mcp-server/dist/cli.js eval-baseline` — record a run as the immutable baseline (superseding the standing one requires a reason), or `list` what has been recorded.
- Trajectory rows evaluate recorded event traces cold — what the agent *did*, not only what it said. Output-passing, trajectory-failing is the failure class they exist to catch.
- Draft rows are mined from plan-drift events and arrive through the proposal funnel; nothing joins the corpus without operator approval.

## Model Routing

Skills carry a capability-relative model tier — `light | standard | frontier` — declared in playbook frontmatter beside a reasoned recall-or-judgement classification, surfaced through the skills map. Declarations advise the orchestrating session; the repo does not control a host LLM it does not run. Absent means frontier. Judgement skills stay frontier regardless of declaration.

- **Mapping tiers to concrete models is the session's call**, stated when a routed skill runs ("digest — tier: light"). A tier changes only through `set-model-tier` (operator-confirmed), which refuses without a cited green `eval-delta` over rows tagged to that skill — no rows, no routing, by construction.
- **Session obligations when running a routed skill** (protocol rules, like the invariants two-point check): log a `routed-run` event with the skill, tier and cost with its stated basis; on a failed property check, escalate once to the tier above, log a `model-escalation` event naming the failed check, and never loop. A run failing at frontier fails honestly.
- `node mcp-server/dist/cli.js routing-report` derives per-skill savings and escalation hotspots from the logged events at read time, every figure carrying its basis. Until sessions log runs, it is empty and says so.

## Where Models Come From and What Is Left to Spend

Asked where the models come from, what is left to spend, or to change either, run `node mcp-server/dist/cli.js models-status '{}'` and tell the operator what it says. To change the sign-in or the amounts, give the operator the line to type: `models-setup` for the sign-in, `models-limit` for the amounts. The limit is the operator's alone, so an agent never runs `models-limit`, never edits `spending-limit.yaml` or the count under `assistant/models/`, and never asks for a key or a password in the conversation. A refusal by the limit is answered with the line it gives, not worked around. The guide is `docs/guides/model-setting.md`.

The sessions Duncan starts run in a sandbox (`docs/guides/sandbox.md`). An agent whose command the sandbox refuses reports that and does not look for a way round.

On a machine that cannot build the sandbox the install is a trial: the workflow works, and nothing Duncan starts by itself runs. Asked for something that starts a session, such as a review, a benchmark, the recall check or a session of the console, an agent on a trial says that the install is a trial, why, and what makes it full, in the words of `models-status`, and looks for no way round. No setting runs a session outside the sandbox.

## The Console Is the Person's

Asked to open the console or to start a session there, give the person the command to run in their own terminal, `node mcp-server/dist/cli.js serve '{}'`, and the address, `http://127.0.0.1:7317` unless a port is given, and tell them to open the link the host prints there. An agent does not start the host itself: the link is for the person's eyes, and an agent's output is kept on disk, where another agent could read it. An agent that finds a host already running gives its address and says that the person opens the link from the terminal they started it in. One host runs per install, so a second `serve` only says where the first one is. An agent never opens that link, never sends a write to the console and never looks for the pass, since the pass is what tells the person's browser from an agent.

The console's sessions are the person's to start, to answer and to stop. An agent never answers a step or a question of a session of the host, never allows or refuses one, never starts or stops one through the console, and never sends a message to one: those are the person's writes, and the pass is what lets them be made. Asked to, it tells the person where the session's page is, which is `/sessions/{id}` on the console's address, and leaves the button to them. A session of the host that is asked for something it may not write is held by the rule on the sandbox above.

## Effort, Timeline, and Corrections

Effort is derived from the event log at read time, never stored (the `timeline` and `activity` commands): sessionized windows and three labeled clocks — elapsed (claim → done; when it landed, not effort), active (summed windows; the effort number), attention (agent turns vs human signals). Read it honestly:

- **Every surfaced effort number carries its basis** — event count, window count, idle threshold, and which parts are inferred vs exact. State what it does not measure: invisible work (meetings, thinking away from the tools) is declared out of scope, not silently absorbed into a number.
- **Flag, then correct — never silently.** When a derived figure looks wrong (a long window with few events, a likely stale session), surface it as a one-line question ("4h window, 6 events — keep or correct?") and issue a correction only on the operator's call.
- **Corrections are append-only events with the operator's reason** (`correct` command → a `correction` event with `targetKind`/`target`/`action`/`reason`); derivations honor them at read time and later corrections supersede earlier ones for the same target. The log is never edited — the operator's override is the last word while history stays intact. No new event kinds.
- **No estimates: a figure shown before work starts is measured, or it is `unknown`.** Give no estimate of tokens, time or effort for a task, a plan or a run. A figure reasoned from how long such work takes a person is wrong for an agent, whose pace is not a person's, and once shown it cannot be told from a figure that was checked. Show a figure only when it comes from a recorded run of comparable work, and name the record (a benchmark plan's per-run records, a milestone's recorded consumption, the timeline's active clock); otherwise say `unknown`. After a run that spends model usage (an implementer on a plan, a review agent, a benchmark round), read what it consumed (tokens, tool uses, the model, the tasks done) and record it with the work, in the milestone's working notes and its summary, so the next figure shown has a source.

## Text & Copy (any artifact)

The guide on writing is `domains/it/writing.md`. A main session knows of it; a subagent is given it with a task that writes text, and by nothing else.

- **Text work is declared in the plan**: `textWork: text` on the task, or on the plan when every task writes text, with `none` on a task that does not. The task's value goes before the plan's. Text work is text made for people to read, such as a page, a guide, a report, a mail or the copy of a screen. Notes, plans, code comments and commit messages are none.
- **Whoever writes the plan sets it**, without being asked. `review-plan` remarks on a task that changes a file of text for people and declares nothing.
- **Claiming such a task hands over the guide**, whole, in the answer of `claim-task`.
- **An agent started for text without a plan** gets the path of the guide in its order.

## Data & Storage

- **No parallel source of truth.** Any store (DB, cache, index) either *owns* born-structured data with no file equivalent (e.g. telemetry/event logs), or is a *rebuildable index/cache* of file-canonical truth — never a second authoritative copy. (Why v0.5.2 dropped the SQLite state DB: it duplicated file state and drifted.)
- **Persist with a purpose.** Store data only when there's a concrete plan to leverage it (analytics, recall, a feature). Redundant-but-unused storage is debt — storage decisions are justified by their consumer, not by "might be handy."

## Agent Economy

Sub-agent spawns cost 15–30k tokens of overhead before any work, and delegation is a token multiplier, never a saver (roughly 4–7× single-threaded work: spawns re-pay prompts and re-read files as fresh tokens while a main session rides its cache) — it buys isolation and parallelism only. Default to direct tool calls (read/edit/search) and batch independent calls in one message. Spawn only to execute a plan (below), or when the task needs isolation or genuinely parallel disjoint-file work (worktree convention above). Brief minimally (paths + intent, not context dumps); have agents write results to files, not return them through values.

### Clean-context plan execution (operator-directed 2026-07-13; supersedes the 2026-07-07 "reuse, don't respawn" note)

- **Small work and quick conversational fixes stay in the main session**, with no agent and no plan. Everything below is about executing a full plan.
- **Full plan execution starts from file-derived context only** — init files, `project.md` + conventions, the plan, project-scoped memory (`recall {project}`), and the plan's working-notes file — never an orchestrating conversation. The default vehicle is one fresh subagent per plan, briefed from those files: not per phase, not per task, never reused across plans. A host without subagents uses a fresh session.
- **Before a clean start, flush and curate**: write conversation-only knowledge into the plan/decisions, and update `project.md`/conventions for *currency* (fix stale facts — never dump task-scratch). Starts are lazy: on first implementation need, not at session start.
- **Working-notes file — the persistence layer**: `workspaces/{ws}/projects/{project}/state/notes/{milestone}.md`, written by `checkpoint` (`{project, milestone}`). Its generated part (progress, blockers, next actions, the plan's Done When) is rebuilt from state on every checkpoint — never edit it; the agent adds codebase notes (where things live, gotchas, mid-task decisions) to its own part after it, which checkpoint keeps verbatim. Every subsequent clean start — later session, next day, reset — runs `resume` (`{project, milestone, handoff?}`) first and resumes warm in one read of the file it names. It is scratch, not a parallel source of truth: at `complete`, fold durable bits into summary/decisions, then archive or remove it.
- **A plan's phases run in one context.** When a phase closes, update-status adds a `handoff` line telling the agent to save its notes with `checkpoint` and carry on. Reset only at the soft cap or on operator call: add pending notes to your part of the notes file, run `checkpoint` with `handoff: true`, and continue in a fresh session from the `resumePrompt` it returns; that session's first call is the `resume` the prompt names. The notes file is what makes resets cheap.
- **The context-budget line**: past the soft cap the host may inject one line saying so (Claude Code's PostToolUse hook, once per 100k step, only where `contextBudgetWarning` switches it on: off by default, `subagents` or `on`); follow it as a reset: the same notes, `checkpoint` with `handoff: true`, and the `resumePrompt` to the operator.
- **Implementer context budget (operator-directed 2026-09-28; moved to the soft cap 2026-10-16; no run-on 2026-10-28)**: an implementer sub-agent works within the soft cap of context (`contextSoftCap`, default 300k; an install sets its own in `config.json` at its root, and only a root that holds the engine uses `mcp-server/config.json`). The cap is its handover point: before it reaches the cap it adds its progress to its part of the working-notes file, runs `checkpoint` with `handoff: true` and stops. The orchestrator then retires it and spawns a fresh implementer briefed with the resume prompt. The notes file is the handoff; nothing carries over through the conversation.
- **Briefs stay minimal**: intent + file pointers + hard constraints, enough for the executor to figure the issue out itself — never diagnosis dumps or step-by-step recipes.
- **Model**: prefer a strong coding model for implementation; a prompted override is honored. No concrete model is named here on purpose — model quality shifts faster than rules should.

## Plan & Task Conventions

- **Spec-first:** every plan ties to a spec; every task implements an FR-XXX.
- **Claim before working (operator-directed 2026-10-14):** run `claim-task` before starting a task and `update-status` done when it finishes, not in a batch afterwards; at a task boundary chain them (`update-status … done && claim-task …`). Usage metrics attribute cost to whichever task is claimed when the work happens.
- **Done-criteria (operator-directed 2026-09-28):** a new spec carries `successCriteria` (SC-NNN, an observable outcome and how it is observed) and a new plan a Done When list that meets at least one of them; when the operator has not said how they will judge the work, propose a criterion and ask. While drafting a plan, also infer the posture its scope calls for and suggest `driver` where contracts or data shapes are at stake (a guideline, 2026-10-05).
- **Lists > prose; load incrementally; reference, don't repeat.**
- One project = one `workspaces/{ws}/projects/{name}/` + one `codebases/{name}/`. Project names are unique across workspaces.
- YAML tasks carry `task`, `name`, `files`, `owner`, `parallel`, `blockedBy`, `implements`, `action`, `verify`, `done`.
- **Task IDs are `P{n}.{n}`, plan-scoped.** To insert a task, append the next free number in the phase (after P3.9 comes P3.10) — sub-indexes/letter suffixes (`P3.2b`, `P3.2.1`) are invalid and rejected by the schema. A number always sorts after its lower-numbered neighbors, so an appended ID can't wedge mid-sequence; if true mid-sequence order matters, renumber the phase.
- **Plans describe, they do not prescribe code.** A task `action` is prose describing *intent and acceptance* — never code blocks or language-specific syntax. The implementing agent chooses how. `/plan-review` enforces this (`describe-not-prescribe`).
- **Task actions are as detailed as possible (operator-directed 2026-10-05): more detail gives better results, above all in UI/UX work.** Spell out, in prose, everything the implementer would otherwise guess: which views, states and widths are affected; the layout, order and grouping of elements; exact copy where it is known (labels, headings, confirmations, empty states); interaction and keyboard behaviour; what each state looks like (default, hover, focus, active, disabled, empty, error, loading); themes, reduced motion and reduced transparency; what must not change; and the operator's own words when the task comes from their feedback. Detail is not code: describing behaviour exhaustively stays within describe-not-prescribe. A one-line action on a UI task is a plan-review finding.
- **`verify` fields are runnable commands**, not prose. Enforced at `create-plan` and by `/plan-review`.
- **`/plan-review` is a mandatory gate (operator-directed 2026-07-14): no implementation work on a plan before it has passed review.** Run it after `create-plan`, resolve the findings, and only then claim tasks. Applies to every plan, including ones authored in the same session that will execute them.
- **Working tools live in this workspace, never in a codebase (operator-directed 2026-09-22).** A script that captures, back-fills, checks, generates or otherwise operates on a project without being part of what the product ships or its gate runs goes under `workspaces/{ws}/projects/{project}/tools/` (project-scoped) or `workspaces/{ws}/tools/` (shared), reaches the codebase and its env files by path, declares the packages it needs in the workspace's package file, `workspaces/{ws}/package.json`, and loads them by name; a tool never names the engine folder or a version. The one supported browser driver is `playwright-core`. Packages are installed with `tools-install` and the driver's browser with `browser-install`, each only on the operator's word (both are dry runs by default), and `browser-check` says whether a browser will start. A codebase gains no npm script, dependency or `scripts/` file for such a tool. A plan that needs one declares the tool's workspace path in its `files`.

Spec-first cycle: `create-spec` → `create-plan` → `/plan-review` (gate) → `next-tasks` → `claim-task` → execute → `update-status` → `complete`.

### Sizing plans for LLM-hard work (operator directive, 2026-08-31)

Large, complex arcs — especially UI-heavy work needing per-turn care, and any work in the
categories LLMs are weak at (visual judgement, long multi-surface refactors, design-sensitive
iteration) — are split into multiple plans rather than one, grouped to avoid back-and-forth
(foundations/primitives first, consumers after). Each plan gets a fresh implementation agent:
the agent is respawned per plan (or per big chunk), giving it more turns per plan with a clean
context. This controls usage while improving results. Apply this every time planning or
implementation work is big and complex; it is the default, not an option to argue for.

## Self-Improving Loop

The repo improves with use — operator-approved at every step (confirm-before-persist); nothing self-modifies silently. `/wrap-up` proposes improvements from a session; `/reflect` runs the whole loop on demand. The loop-internal CLI commands (producer/approval, usage→permanence, skill hygiene, measure & curate) are invoked by those skills — you rarely call them directly. Telemetry is a scoped `node:sqlite` store (personal, gitignored; needs Node ≥ 22.5). Learned content is provenance-tagged. Contracts + detail: `mcp-server/src/self-improving/README.md`; per-command reference: `mcp-server/TOOLS.md`.

## Workspaces

Knowledge lives in workspaces. Operations live in the instance.

- **A workspace is a sphere** of the operator's work or life, such as `work` and `life`, or a single `main`. It is a folder with its own git repository and a data boundary set in its `workspace.yaml`: `never-leaves` (stays on this machine) or `may-sync` (may be copied to another machine). `instance.yaml` at the repo root lists the mounted workspaces in order and names the default one. `node mcp-server/dist/cli.js workspaces '{}'` lists them with their boundary and project counts, and `where '{"project":"{name}"}'` prints a project's folder and workspace. `workspace-init` creates a new one and prints the `git init` command for the operator to run.
- **Knowledge is in workspaces.** A workspace holds `projects/`, `areas/`, `memory/`, `profile.md`, `decisions/`, `growth/goals.md`, `tasks.md`, `inbox/`, `journal/` and `reports/`. An `areas/{name}.md` file describes an ongoing part of life: what it is, its rules, its projects. Project names are unique across workspaces; a name held by two is reported as a conflict and never resolved by picking one.
- **Operations are in the instance.** The activity event log, metrics and agent events, annotations, screenshots, the graph index, the night shift, self-improving telemetry, eval baselines and the dashboard stay under `assistant/`. That is machine data: it is never synced and never part of a workspace. Codebases stay in `codebases/` at the repo root and belong to no workspace.
- **Fail closed.** New data goes to the workspace of the project in hand. Data with no clear home goes to the default workspace, which on the operator's laptop is the one that never leaves. A project name that two workspaces hold counts as no clear home.
- **A never-leaves workspace's content is never copied into a may-sync one.** That covers facts, decisions, tasks, project names and paths. A may-sync workspace is copied to another machine only after `boundary-check '{"workspace":"{ws}"}'` reports no findings.
- **Moves and retirements go through commands.** A project changes workspace through `project-move`, a workspace is retired through `workspace-unmount` and brought back through `workspace-mount`, never by a hand edit of `instance.yaml` or a folder move. Each lists the files that still name the old path and rewrites none, and the boundary rule holds for a move as for a copy: `project-move` refuses a never-leaves project into a may-sync workspace.
- **Legacy note.** A root with no `instance.yaml` is a legacy install: one implicit workspace `main` whose projects are in `domains/it/projects/` and whose personal files are in `assistant/` (`assistant/memory/`, `assistant/profile.md` and the files beside them). It runs unchanged until the upgrade migrates it to workspaces. Every other rule here uses the workspace form.

## Personal Assistant Layer

Each workspace is the operator's external brain for its sphere: profile, memory, decisions, growth, tasks, inbox, journal, reports and areas. A fresh clone has none until `/start-here` creates the first workspace. When acting as the assistant, read the profile of every mounted workspace first (`workspaces/{ws}/profile.md`).

- **Reading:** the session-start hook injects the titles from each workspace's memory index under a heading naming the workspace and its boundary. When a title bears on the task, find its line in that workspace's `memory/MEMORY.md` and read its file; a host cuts longer hook output down to a short preview, so the full lines do not reach a session on their own. `recall` and the knowledge graph cover the memory and decisions of all workspaces and record which workspace each came from. Read individual memory files under `workspaces/{ws}/memory/` on demand.
- **Writing:** a new decision, growth entry, task, inbox item, journal entry, report or memory fact goes to one workspace: the one the operator names, else the workspace of the project in hand, else the default. Content about a never-leaves workspace's projects never goes into a may-sync workspace. A proposal of the kind `learned` takes an optional `project` and `workspace` to pick the target, and `scan-stale` an optional `workspace`.
- **The memory is guarded.** A workspace's `memory/` folder (its `rules/` among it), its `profile.md` and its `conventions.md`, and in a legacy root `assistant/memory/`, `assistant/profile.md` and `domains/it/conventions.md`, are written by no tool and no shell command of an agent: the rules guard refuses it (`memory-needs-a-yes`) and names the way. Whatever you keep there goes two steps. Save it with `proposal-save`, show the person the `text` it answers as it stands, then run the `keep` line it answers, one such command a line: on Claude Code that stops and asks the person with the same text, and the yes there is the one that counts. Do not ask for a yes in the conversation first and again at the question; on a host that runs no hooks nothing stops a write, so there the yes in the conversation is the one, and `keep` still asks for `approved`. `workspace-init` and an upgrade stop the same way. The old forms, `apply-proposal`, `promote`, `retire` and `rules-set` with their whole input, are refused to you and name these two steps. A proposal refused because it changed is saved again and its new text shown. `memory-compact-apply`, `memory-fold` and `record-use` keep their agreed way.
- **A correction that is a rule becomes one record.** When the person corrects you or states how something is to be done from now on, propose it with `rules-propose`, without being told to. First look whether a rule says it already (`rules-status`, and the answer names one that is much alike): then propose a change of that one with `changes`. Choose the strongest level that can hold it: `checked` where code can tell a step that breaks it, `moment` where it matters at a command, a file, a step or a project, `always` only where it needs judgement in every answer. Give the reason in the person's words. Show the text, with what the rule would have caught, and run its `keep` line; the person answers there, once. Never write a rule's file, and never put a rule into a memory file or the conventions instead. A no ends it: change what the person names, or leave it.
- **A rule that names no way to recognise it is taken apart first.** "No typical machine phrases" or "do not sound defensive" does not say how to tell, so do not propose it as it stands and do not guess its signs. Look up what is published on it, and ask for or find the cases the person corrected. Make up to three parts of it: what is always wrong and is refused, the signs that count only together (`weak`), and what is left to judgement, which stays in words. Each part names its source in `sources`, an address or the day of a correction. Count a sign with `rules-signs` before you name it.
- **A sign the person writes themselves is never proposed as refused**, unless they say so: propose it as a weak sign or leave it out. The trial says it first where it is so ("You write yourself what this rule would refuse: ..."); change the proposal then, before you show it.
- **The rules an install keeps from before are moved by the move's commands.** Core lines, reminders and learned conventions work as they are, and are moved only when the person asks, on an engine of 1.0.16 or later and in a session started since the upgrade. Write the plan, check it with `rules-move-check`, then save one group with `rules-move-save`, show its text whole and run its `keep` line; go to the next group after the person's yes, and ask a doubtful rule alone. A rule the person does not need any more goes in the plan as `let-go`, with their reason: only on their word, and never as the same as another that says something else. `rules-move-back` takes a group back, the one kept last first, and every group goes back before the install goes to an engine before 1.0.16. Never move a rule by a write, and never propose it as a new one beside the old.
- **What the person says of a rule is noted.** When they say that a rule was in the way, or that you broke one, run `rules-note` with the rule and `in-the-way` or `broken`, at once and without asking; write nothing of what they said. No level changes by itself and you change none: when `rules-status` lists a rule under `advice`, bring it to the person with its reason and figures, and propose the change if they agree, or note `looked-at`.
- **The owner's settings for rules are the owner's.** `rules-settings.yaml` at the root (the rules that are off) is written by no agent. Propose a change with `proposal-save`, kind `rules-settings`, and keep it like any other: the owner is asked with the setting before and after. Never write the file. A session's start names the rules that are off and the rule files that could not be read; `rules-status` says the rest.
- **Operational data is not here.** The activity log, metrics, telemetry and the rest of the instance's machine data are under `assistant/`; layout in `assistant/README.md`. The workspace layout is in `docs/repo-mental-map.md`.

## Direct File Reads (no tool call needed)

- Workspaces and their projects: `node mcp-server/dist/cli.js workspaces '{}'`, or `ls workspaces/*/projects/`
- Where one project lives: `node mcp-server/dist/cli.js where '{"project":"{name}"}'`, or the glob `workspaces/*/projects/{name}/`
- Project context: `workspaces/{ws}/projects/{name}/project.md`
- Project state: `workspaces/{ws}/projects/{name}/state/meta.yaml` — active milestones
- Milestone state: `workspaces/{ws}/projects/{name}/state/milestones/{milestone}.yaml`
- Personas: shipped ones in `domains/it/personas/{name}.md` are the base; an install's own go in `workspaces/{ws}/personas/{name}.md`, and one there with a shipped name is the one to read (`layers` shows which file wins)
- Roadmap/summary/todos: `workspaces/{ws}/projects/{name}/{roadmap,summary,todos}.md`
- Specs / plans: `workspaces/{ws}/projects/{name}/{specs,plans}/`
- Personal files, per workspace: `workspaces/{ws}/profile.md`, `workspaces/{ws}/tasks.md`, `workspaces/{ws}/growth/goals.md` and the folders `workspaces/{ws}/{memory,decisions,inbox,journal,reports}/`
- Reading state across projects (for skills/reports): `domains/it/reading-project-state.md` — canonical file-based patterns that cover every workspace. No per-task timestamps exist.

## Fallback for non-MCP clients

The command line covers every step of the workflow; the MCP server is optional and, once registered, offers two of them as tools (`next-tasks` as `get_next_tasks`, `sync-conv` as `sync_conventions`). If your tool can't call MCP, load the playbooks/prompts under `domains/it/prompts/archive/` and follow them directly; read plan and task state straight from `workspaces/{ws}/projects/{name}/plans/` and `workspaces/{ws}/projects/{name}/state/milestones/{milestone}.yaml`.
