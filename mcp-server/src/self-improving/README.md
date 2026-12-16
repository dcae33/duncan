# self-improving

The self-improving loop: the repo gets better with use — it proposes new skills,
skill patches, and profile/memory facts; the operator approves item-by-item; the
substrate accretes. **Phase 0** locked the data-model contracts (below). **Phase 1**
adds the first producer and approval surface (the producer surface, further below):
`/wrap-up` reflects on a session, `propose` ranks candidates, `proposal-save` saves one
with the text to show, the operator approves and `keep` persists it. `apply-proposal`,
`promote` and `retire` do the same work for a person who runs them; from an agent on Claude
Code the rules guard refuses them and names the two steps. Confirm-before-persist holds for every path but one: memory compaction, `memory-compact-apply`, applies on its own by the operator's decision of 2026-11-04, and is bounded by what it refuses (see Memory compaction below).

## Phase 0 — contracts

The data-model contracts everything is built on. This layer ships **no behavior** —
nothing here observes, proposes, or persists. It exists so the expensive-to-retrofit
part (the data model) is locked before any producer is written against it.

Everything is reused from existing project patterns: Zod for validation
(`validation/schemas.ts` style), the atomic file helpers (`utils/files.ts`), and
the `yaml` dependency.

## The locked contracts

| File | Contract | Guarantees |
|------|----------|-----------|
| `proposal.ts` | **Proposal schema** | The single structure every proposal uses: closed `type` set, `target`, `change`, operator-grounded `evidence` (≥1), `dedupKey`, `confidence`, `layer`. `validateProposal` rejects malformed input. |
| `metadata.ts` | **Provenance & lifecycle metadata** | Frontmatter vocabulary on accreted skills/memory (`source`, `added`, `evidence`, `last-confirmed`, `last-used`, `use-count`, `provisional`, `dedup-key`, `applicability`). `recordUse` / `updateMetadata` change fields without disturbing the body. One vocabulary powers provenance + decay + analytics. |
| `routing.ts` | **Layer routing** | `routeLayer` maps type → `product` (skills/conventions) or `personal` (profile/memory). Personal types are a frozen set with no code path to `product` — re-entanglement is structurally impossible. |
| `autonomy.ts` | **Per-type autonomy** | `auto-apply-if-high-confidence` vs `always-ask`; unconfigured types default to `always-ask`. Lives in an operator-owned file (`assistant/self-improving/autonomy.yaml`), constitution-protected. |
| `gating.ts` | **Evidence labeling** (usage-earned) | Single operator-grounded sightings always surface — there is no pre-add count gate (a cross-session count is unreachable and would silently drop first sightings). The threshold survives only as a confidence *label* (`single` vs `reinforced`), never a visibility gate. Permanence is earned post-add via usage (see `usage.ts`). |
| `telemetry.ts` | **Telemetry store** | Append-only event log on `node:sqlite`. Additive and rebuildable, never a parallel source of truth. `migrate` is create-if-absent + idempotent; `appendEvent` / `queryEvents` are the only surface callers depend on. |
| `constitution.ts` | **Constitution protection** | Declares loop-immutable files (proposal schema, autonomy config, routing/gating/constitution, the future persist logic + reflection skill). `checkConstitution` rejects any proposal targeting one — they change only via spec → plan → review. |

## Principles these contracts enforce

- **Confirm-before-persist** is the keystone: proposals are few, ranked, cheap to judge.
- **Learn only from operator corrections**, never the agent's own assertions (`evidence` is operator-grounded).
- **Layer separation**: personal data (profile/memory) never routes to the product branch.
- **No parallel source of truth**: the telemetry DB owns born-structured events and is rebuildable; it never duplicates file-canonical state.
- **The loop can't edit its own constitution.**

## Telemetry: personal vs product

The telemetry **schema is code** — the `migrate()` function in `telemetry.ts`,
which ships with the product. The telemetry **DB file**
(`assistant/self-improving/telemetry.db`) is personal, born on first use via
create-if-absent, and gitignored. A fresh clone has no DB file; the first
`openTelemetryDb()` call creates an empty one from the migration. The product
branch therefore carries the schema (in code), never a binary DB.

`node:sqlite` is flagged experimental in Node 22 and emits an `ExperimentalWarning`
on first use — acceptable for a personal, rebuildable store. If it is ever removed,
swap to `better-sqlite3`; only the `telemetry.ts` surface would change.

`schema.sql` is the human-readable mirror of the schema for review; the runtime
source of truth is the inlined `MIGRATION` constant in `telemetry.ts`, and a test
fails if the two drift — so the SQL file documents without becoming a second authority.

## Phase 1 — producer surface (propose → confirm → persist)

The first behavior, wired into `/wrap-up`. Pure logic (`propose`, `apply`, `dedup`)
is side-effect-free and unit-tested; telemetry side effects go through the CLI.

| File | Role |
|------|------|
| `dedup.ts` | Classifies a candidate against the substrate (`new` / `patch` / `duplicate`) by scanning lifecycle frontmatter dedup-keys — enforces patch-don't-proliferate. |
| `propose.ts` | The evaluation pipeline: validate → route → constitution-check → dedup → label → autonomy, returning a ranked, deduped approve-list. Single sightings surface (labeled `single`); rejection-aware: keys the operator recently declined are `suppressed` (unless importance-flagged). Writes nothing. |
| `apply.ts` | `applyProposal` — persists one **approved** proposal to its routed destination (memory-fact + MEMORY.md pointer, profile-fact append, skill-create with `name`/`description`, additive skill-patch: append or `section` under an anchor heading, `replace` only on request and never below half the body without `allowShrink`) with provenance frontmatter; new items are born `provisional`. Refuses without approval, on constitution targets, or on layer leakage. |
| `funnel.ts` | Records the proposal funnel (surfaced → accepted/rejected → persisted) over the Phase 0 telemetry store and answers funnel-count + recent-rejection queries. The first real telemetry consumer. |
| `usage.ts` | `recordUsage` bumps `use-count`/`last-used`, logs a usage event, and reports `promotable` once an item crosses the threshold; `promote` clears `provisional` on **operator confirmation** (not automatic). **Usage-earned permanence**: real use, not a pre-add count, is what qualifies an item to stick. |

**CLI commands** (the agent-facing surface, used by `/wrap-up`):
- `proposal-save '{kind, input}'` → saves what will be asked and answers its `name`, its `mark`, the `text` to show and the command that keeps it. The kinds `learned`, `established` and `retired-skill` take what the three commands below take, without `approved`.
- `keep '{name, mark, approved:true}'` → does what the command of its kind does, once, on the operator's yes to that text; refused when the proposal changed after it was shown. A correction that is a rule goes through `rules-propose` instead (see `mcp-server/TOOLS.md`, Rules).
- `propose '{candidates[], substrateFiles?[], threshold?, telemetryDb?}'` → ranked approve-list with per-item disposition. Read-only. Loads the operator autonomy config and recent rejections if present.
- `apply-proposal '{proposal, approved:true, date, project?, workspace?}'` → persists one approved item. Confirm-before-persist; refuses without `approved:true`. With workspaces mounted, a memory-fact or profile-fact lands in one workspace (`workspace`, else the workspace of `project`, else the instance default) and the result names it with a `reason`.
- `record-funnel '{event, proposalType, dedupKey, date, telemetryDb?}'` → records one funnel transition. **This is what creates the telemetry DB on first use** (gitignored, personal).
- `record-use '{target, date, threshold?, scope?}'` → records a use: bumps `use-count`/`last-used`, logs a usage event, and reports `promotable`.
- `promote '{target, date, approved:true}'` → operator-confirmed promotion: clears `provisional` (established).

The producer/actuator commands (`propose`, `apply-proposal`) are intentionally side-effect-free; `record-funnel` and `record-use` are the explicit telemetry/metadata writers, so the loop's pure logic stays fully testable.

### Usage-earned permanence

The loop does **not** require seeing a pattern twice before adding it — cross-session occurrences aren't persisted, so that count is unreachable and silently drops first sightings. Instead: a single operator-grounded sighting surfaces → operator approves → the item is **born `provisional`** → real use (`record-use`) makes it **promotable** at the threshold → the operator confirms (`promote`) → **established**. Items that never get used stay provisional and are decay candidates (Phase 3). (Promotion is operator-confirmed by choice; auto-promote-on-use is a one-line change in `usage.ts`.)

## Skill dedup & merge

Guards against a skill landfill with a cheap-filter-then-judge flow — pure logic, no ML.

| File | Role |
|------|------|
| `skills-map.ts` | A **derived, rebuildable** index of the playbooks dir (name, dedup-key, description, keywords) — the SKILLS analog of `MEMORY.md`. `apply` refreshes it on skill-create; `syncSkillsMap` rebuilds it. A lookup cache over file-canonical frontmatter, never a parallel source of truth. |
| `skill-wrappers.ts` | Skills are **repo-owned playbooks**: canonical content lives at `domains/it/playbooks/<name>/SKILL.md`; each `.claude/skills/<name>/SKILL.md` is a **generated thin wrapper** (discovery frontmatter + a pointer to the playbook). `renderWrapper` (pure), `generateWrapper`/`syncWrappers` (idempotent), `removeWrapper` (on retire). The wrapper is derived — never a second source of truth. |
| `similarity.ts` | `flagSimilar` — deterministic flagger: keyword Jaccard + shared dedup-key sub-namespace, ranked. Flags candidates for the agent to compare; never decides. (FTS5/embeddings = future upgrade.) |
| `retire.ts` | `retireSkill` — **non-destructive** retire (the retire half of decay): moves a skill playbook to `_archive/` and marks it `retired`, preserving content + history (and its wrapper is removed). Approval-gated; never deletes. |

**The flow** (in `/wrap-up`, on a `skill-create`):
```
candidate ─▶ flag-similar (over SKILLS map) ─▶ agent compares the flagged few
   ├─ distinct  → skill-create
   ├─ variation → skill-patch (survivor)
   └─ overlap   → MERGE = skill-patch survivor + retire absorbed
                   └─▶ operator approves each ─▶ keep the patch, then the retirement (archive)
```

**CLI:** `skills-map` (rebuild the index over `domains/it/playbooks`), `flag-similar '{candidate, skillsDir?, threshold?}'` (read-only), `retire '{target, date, approved:true, reason?}'` (archive playbook + remove wrapper), `sync-wrappers '{}'` (regenerate all `.claude/skills` wrappers from playbooks, idempotent). Nothing merges or retires without approval.

## Producers & metric

A second producer plus the measurement layer.

| File | Role |
|------|------|
| `apply.ts` (`convention-rule`) | A recurring operator correction becomes a **convention-rule** appended with provenance to `conventions.md` in a workspace (the project's, else the default), never to the engine's base `domains/it/conventions.md`. Routes to product; approval-gated. |
| `metrics.ts` | `recordViolation` logs a violation event; `buildDigest` aggregates the telemetry store into the **is-it-helping** view — proposal funnel with acceptance/rejection rates, promotion + usage totals, and top recurring violations. Read-only over telemetry. |

`validate` and `quality-gate` record their findings as violation telemetry **best-effort** (a telemetry failure never changes their result), so recurring mistakes are measurable and feed the digest's "where I keep getting it wrong."

**CLI:** `loop-metrics` → the is-it-helping digest (read-only; zeroed when there's no telemetry yet).

## Decay & reflect

Keeps the substrate bounded, and adds the on-demand cadence.

| File | Role |
|------|------|
| `decay.ts` | `detectStale` — deterministic detect half of decay: flags never-earned provisional items (use-count 0 past a trial age) and long-unused established ones, ranked, with reasons. Flags only; removes nothing. |
| `retire.ts` (`archiveFile`) | Generalized non-destructive archive for a single file-based item (memory file): move to `_archive/` + mark retired. Pairs with `retireSkill` for skill dirs. |
| `apply.ts` (`decay`) | On approval, archives the target — skill dir via retire, memory file via `archiveFile`. Never deletes; recoverable from `_archive/`. |

**Flow:** `scan-stale` flags candidates → `proposal-save` a `decay` → operator approves → `keep` → archived (not deleted). Decay is confirm-before-persist; nothing is removed automatically.

**`/reflect` skill** runs the loop on demand (distinct from `/wrap-up`'s session capture): improvement proposals + decay scan + the `loop-metrics` digest, as one operator-reviewed batch. It is the constitution-declared reflection skill.

**CLI:** `scan-stale '{date, skillsDir?, memoryDir?, provisionalTrialDays?, stalenessDays?, workspace?}'` (read-only). With workspaces mounted it scans the profile and memory folder of every workspace, or of the one named by `workspace`; each candidate is named by its path under `workspaces/{ws}/`, so a decay proposal for it archives beside that file.

## Memory compaction

The one exception to confirm-before-persist, and the only one. `memory-scan` says what needs compacting and starts no model; a model drafts a plan, by the `compact-memory` playbook; `memory-compact-apply` checks and applies it. The bounds are in code (`mcp-server/src/memory/compact.ts`), not in the model's instructions. It refuses the whole plan, with no file changed, when an archived file maps to nothing, an absorber does not exist, an operator correction's absorber lacks its dedup-key or a `kept-from` note, or the plan touches another workspace or breaks the boundary of one that may leave the machine. Anything major stays unapplied and goes in the report: a contradiction, a meaning that would change, a core rule removed, or a run archiving over half of a workspace. Originals move unchanged to `memory/_archive/`, and each run is one commit in the workspace that can be reverted. `apply-proposal`, `retire` and `promote` keep their approval checks, and a proposal cannot target these modules. Outside the night shift it runs only when the operator starts it.

### Workspaces

Profile and memory are personal files, and with workspaces mounted they are per workspace: `workspaces/{ws}/profile.md` and `workspaces/{ws}/memory/`. The routing in `workspace-apply.ts` sends a memory-fact or profile-fact to the workspace of the project it is about (`project`, or the project slug in the memory file's name), else the instance default, and a name that two workspaces hold counts as no clear workspace and goes to the default. Proposals and telemetry are not workspace files: they stay in `assistant/self-improving/`. Conventions and skills are read in layers (the engine's base first, then each workspace in the order of `instance.yaml`) and written to a workspace, never to the engine's folder. The rule for the order, for replacing by name and for where a new item goes lives in `workspaces/layers.ts` (`mcp-server/src/workspaces/layers.ts`); no command joins the root with one of those paths itself. A never-leaves workspace's content is never copied into a may-sync one, so the loop never writes a fact about a never-leaves project into a may-sync workspace. With no `instance.yaml` (the legacy layout) none of this applies: a memory-fact is written where the proposal says, `assistant/memory/` by default, and the scan reads `assistant/profile.md`.
