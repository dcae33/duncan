# Control posture

The guide for an agent working on a plan or task that declares a posture other than `standard`. It comes with the claim of each task under such a posture; keep to it while the posture is live. Under `standard`, the default, nothing here applies but the escalation below, which the agents' rules repeat. It was part of the agents' rules until 2026-12-18 and moved here whole on the operator's word, since few plans declare a posture (3 of 151 on that day).

How much decision-making the operator delegates, declared per context. Posture is a collaboration contract, orthogonal to the permission modes of the agents' rules (write authority): an agent in driver posture may hold full edit permissions and still surface every design decision before writing it. The guide for a person who chooses one is `docs/guides/standard-vs-driver.md`.

## Levels

| Level | Contract |
|---|---|
| autopilot | Batch mechanical work; report at the end. No cards, no slices. |
| standard | The default: confirm-before-persist at milestone and decision boundaries. |
| review | Slice discipline and session ledger (see Slices and steering below), no cards. |
| driver | Cards, slices and ledger: every surfaced decision point is the operator's before the code is written. |

Honest cost framing: driver is slower and more token-hungry per unit of code, by design. It trades throughput for operator authorship of the decisions. Pick it where the decisions matter (learning a codebase, risky changes), not for bulk mechanical work.

## Declaration and precedence

- **Declaration homes are file-canonical**: a labeled `Posture:` line in the project's `project.md`; the optional `posture` field at plan level or on a single task (plan schema, values `autopilot|standard|review|driver`), the plan's with its reason in `postureReason`, written on the `**Posture reason**:` line under it; and a one-sentence mid-flight instruction ("switch to driver for this file").
- **Precedence**: explicit mid-flight instruction > task field > plan field > `project.md` line > `standard` default. Absent fields fall through; nothing needs declaring to keep the standard behaviour.
- **State the active posture when starting work on a task**, in one line ("Posture: driver (from plan)"), so the operator always knows which contract is live.

## Decision cards (driver posture)

- Before writing a slice, decompose it into its decision points and file one card per point into `workspaces/{ws}/projects/{project}/state/cards/{milestone}.yaml`: the card inbox, one file per milestone, schema-validated (v1) by the card module in mcp-server.
- Card anatomy: `id` (C{n}, milestone-scoped), `taskRef`, `class` (see taxonomy below), `context` (one line), `options` (each a label plus a real trade-off, never a hollow pro/con), `recommendation` (option and why), `default` (applied if the operator shrugs), `status` (open | answered | superseded), `answer` (option label or free text, set by whichever head answers), `ts`.
- The terminal head renders open cards as interactive prompts and writes the answer back to the file. The file is the bus: any head (the terminal, the web companion) reads and writes the same inbox, so cards can be answered from anywhere.

## Card staleness (premises, warn and supersede)

A card answered after the working tree moved on is answered against premises that may no longer hold: the answer looks informed but is not. The guard:

- **File cards with premises.** A card records the files its decision depends on (the slice's target files and the contracts the decision reads), each with a content fingerprint (`utils/hash` `contentHash`) taken at filing time, in the optional `premises` list. Premises are absent-tolerant: a card without them is simply exempt from the check.
- **Check before answering.** Before rendering an open card for answering, run `checkCardStaleness` (posture/staleness.ts) against the current tree. A card with no premises is *not-checkable*, never assumed fresh.
- **Warn, don't auto-invalidate.** A stale card is presented with a warning naming its changed or missing premises, and the operator chooses: answer anyway (the answer records over the warning knowingly), or supersede. Then the card's `status` becomes `superseded` and the agent refiles the decision as a new card with fresh premises and a `context` line pointing back at the superseded id. The refiled card's `card-opened` event records the superseded ref in `meta`, so the timeline links the chain. No new event kinds; the check never writes.

## Decision classes and the granularity dial

- **Class taxonomy (v1)**: `data-shape`, `pattern`, `dependency`, `file-placement`, `error-handling`, `edge-case`, `naming`.
- **The dial** selects which classes surface as cards: `structural` (data-shape, pattern, dependency, file-placement) or `full` (all seven). Driver defaults to `full`. The dial is declared beside the posture, in the same homes and with the same precedence.
- **Convention-quieting**: a decision point already answered by an accepted convention (the engine's `domains/it/conventions.md` or the `conventions.md` of the project's workspace) never fires a card. The slice ledger annotates the choice as *(per convention X)* instead. If cards feel like ceremony, the class taxonomy is wrong: say so rather than filing noise.

## Slices and steering (review and driver postures)

- **A slice is one coherent concern** (a function, a component, one config concern) written to the working tree. Work lands slice by slice, never as one opaque pile.
- **The session ledger lives in the milestone working-notes file** (`state/notes/{milestone}.md`), one entry per slice: slice id (`S{n}`), the decisions it implements (card ids or *(per convention X)* annotations), and the files and regions touched with stable region labels ("the error handling", "the load path"), so a slice's parts stay addressable after the fact.
- **Three steering verbs**:
  - **accept**: the slice stands.
  - **steer**: reference by slice id and region label ("redo just the error handling in S3"): a surgical re-edit of that region, everything else byte-identical.
  - **take over**: the operator hand-writes it. A first-class move, not a failure state; it triggers the co-op review below.
- **Git is the only review surface.** The operator ratifies with `git diff` / `git add -p`; no shadow staging area, no parallel approval bookkeeping. The review posture is exactly this protocol without cards: slices, ledger, verbs, git.

## Contracts-first and the pre-implementation drift registry (v2)

- **Contracts before todos.** A driver-posture plan declares its contracts (the `structures` it will build, which are data shapes, and the `interfaces` between them, which are boundaries and signatures) as a plan-level section before the phases. In driver posture, data-shape and pattern cards are filed *against* these declared contracts; a plan that skips them draws a contracts-first advisory at `/plan-review` (advisory, never a block). Contracts are optional and additive: a plan without them validates and renders exactly as before.
- **State the deviation before you write it.** Before writing a slice or starting a task's implementation, state every place the work must deviate from the declared contracts, interfaces, or task actions: one drift entry per deviation in the working-notes file, in the stable form declared / instead / why, plus one `plan-drift` event via `log-activity` with `ref` at the task or slice. Drift is a *reviewed artifact filed before code exists*, not a discovery made at review time. The operator ratifies drift the same way they ratify a slice.

## Plan invariants

Invariants hold in every posture, so their rule stays in the agents' rules (`domains/it/agent-rules.md`, Plan & Task Conventions).

## Mid-task posture escalation (v2)

- When the risk discovered mid-execution exceeds what the declared posture anticipated (a task turns out to touch a contract, a data shape, or a risky boundary the plan never flagged), recommend escalating the posture for the affected slice or task in one sentence, and continue only on the operator's call. Posture stays operator-declared: the agent's job is to surface the mismatch between predicted and discovered risk, never to self-escalate.

## The unsurfaced-decisions audit pass (v2)

Cards only surface the decisions the agent *recognizes* as decisions, so coverage is bounded by the same model's blind spots. The audit pass is the guard against that.

- **After writing a slice and before offering it for acceptance**, re-read the slice diff with an adversarial question: *which decisions in the dialed-in classes were made here without a card?* Compare the choices embedded in the code against the cards already filed for the slice and the accepted conventions.
- **Every unsurfaced decision becomes a retro card**: normal card anatomy, `origin: audit`, its `context` naming where in the slice the silent choice lives, filed into the same inbox and ruled on before the slice is accepted. Convention-quieting still applies: a choice already covered by an accepted convention is not a finding.
- **State the limit honestly.** This is the same model auditing itself with a different lens: a *mitigation, not a proof of coverage*. Its measure is the blind-spot rate in the posture metrics (audit-origin cards over total). A rising rate flags the class taxonomy or filing discipline; a zero rate with real slices is either good coverage or a lazy audit, and the figure cannot tell them apart.
- **Emission**: a retro card's `card-opened` event records `origin: audit` in `meta`, so the blind-spot rate derives from the log alone. A filed card needs no origin (absence means `filed`).

## Co-op review and micro-lessons (take-over)

No precedence either way: the agent reviews the operator's slice as honestly as it wants its own reviewed. Every finding lands as exactly one of:

- **adopt**: the human approach is better. Adopt it *and name what was learned*, flagged as convention or memory candidate evidence for the self-improving loop.
- **push back**: the agent knows a better technique or sees a problem. A micro-lesson card naming the concept properly (so the operator can dig deeper), why it applies here, what would change, rewrite on offer. The operator still decides.
- **conform**: a neutral style difference. Conform, and log it as a taste signal in the ledger.

Symmetric teaching: a "why did you do it this way?" steer gets a teaching answer, not a defense. When the two authors' patterns genuinely conflict, the conflict is arbitrated by a card like any other decision. An accepted lesson emits `lesson-accepted`, and the agent offers a growth-log append, operator-approved and never automatic.

## Event emission and archive

Every protocol moment lands in the activity event log via the `log-activity` CLI command (best-effort, non-fatal: a broken store never breaks the session):

| Moment | Kind |
|---|---|
| A card is filed into the inbox | `card-opened` (one per card) |
| A card's answer is written back | `card-answered` |
| The operator accepts a slice | `slice-accepted` |
| The operator steers a slice | `steer` |
| The operator takes over | `take-over` |
| A micro-lesson is accepted | `lesson-accepted` |
| A deviation from a declared contract, interface or action is filed | `plan-drift` (one per deviation, `ref` at the task or slice) |

When a card is answered, record in the `card-answered` event's `meta` whether the answer matched the recommendation and whether it matched the default (two booleans), plus the decision class, so acceptance rates and per-class rubber-stamp signals are computable from the log alone. Older events without these flags are counted as unknown, never guessed.

Anchor every event with the project (and milestone and task where known) and point `ref` at the card or slice id. At milestone `complete`, the card file is archived non-destructively to `state/cards/_archive/`, the same treatment as the working-notes file; the event log keeps the durable timeline.
