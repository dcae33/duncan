# Evals

This is the corpus home. The deterministic side of this repo has had regression coverage for a long time; this directory is where the LLM side gets its own. Each file under `rows/` is one **eval row**: one question put to one workflow surface, plus the properties a correct answer has to satisfy.

Rows live here rather than under `mcp-server/` because they are part of the product, not part of its test harness — they travel with the repo, they are read by people, and they outlive any one assistant.

The rows here are the shipped base. An install's own go in a workspace: rows in `workspaces/{ws}/evals/rows/`, fixtures and recorded logs beside them in `workspaces/{ws}/evals/fixtures/` and `workspaces/{ws}/evals/traces/`. All are run together, a row's log or fixture is looked up in its own workspace folder and then here, and a row id already used is refused. Add rows for the surfaces you actually depend on.

## The authoring contract

**A row asserts properties. It never stores an answer.** Wording moves — a rendered fact gains a suffix, a refusal gains the command that fixes it — while intent holds. A stored answer reddens on every one of those edits and measures nothing, so the schema gives one nowhere to live: every string field is single-line and capped (200 characters for an assertion), and unknown fields are refused by name. If you find yourself wanting to paste an answer, the property you actually mean is one fact from it.

**A red row is a finding, not a bug.** A row that fails on purpose — because it measures a revision that has not shipped — belongs in the corpus with its description saying so. An eval suite whose first baseline is all green has measured nothing.

**Every property is checked deterministically.** No model judges anything, here or anywhere beneath here. A property this repo cannot check with code is a property v1 does not accept.

## Shape

One row per file, `rows/<id>.yaml`:

```yaml
id: query-graph-implements          # stable slug; it keys this row in every baseline and delta
surface: query-graph                # named exactly as the CLI command is
description: >-
  Why this row exists, in a sentence or two. For a deliberately red row, say what it measures.
skills:                             # optional: whose substrate this row measures (playbook dir names)
  - catchup
input:
  question: what does P1.1 implement?
properties:
  - kind: contains                  # a fact that must appear
    text: FR-001
  - kind: order                     # a relative ordering that must hold
    first: FR-001
    then: FR-002
  - kind: refusal                   # a refusal that must fire
    signal: No facts matched
    absent:                         # optional: what it must not have invented instead
      - FR-001
```

Matching normalises whitespace and case on both sides, so line wrapping and capitalisation never decide a verdict. Nothing else is normalised: punctuation and word order carry meaning.

### Surfaces

`surface` names a registered surface, not an arbitrary command. Three exist:

- **`query-graph`** — the knowledge-graph index. `input` is the question, plus optional `hops`, `topK`, `asOf`.
- **`cli-command`** — any command on the read-only allowlist. `input.command` names it and the rest of the input is its arguments; the row asserts over exactly what the CLI prints. The allowlist is a code-level map of read-only cores (`activity`, `milestones`, `recall`, `review-plan`, `timeline`, `validate`), so a row naming a command that writes finds nothing to run and is refused with the allowlist named. Rows are repo files — whatever a row could name, anyone who can write a file could run — which is why the set is closed and widening it is a reviewed code change. `review-plan` also takes `fixture`, a sample plan under `fixtures/plans/` in this directory, in place of `project` and `plan`, so a row can assert an advisory on a plan built to draw it; like a trace log, the path cannot leave the corpus home.
- **`trace`** — what a run actually did, read cold from a recorded log. `input` is the anchor (`project`, plus optional `milestone`, `task`, `plan`) and `log`, a fixture path under this directory (e.g. `traces/unclaimed-task.jsonl`). The surface renders the trajectory verdicts as text and the ordinary property kinds assert over them, so trajectory rows need no second vocabulary. The log must sit under the corpus home, for the same reason the command list is closed.

### Tagging a row to a skill

`skills` is optional and lists the playbook directories whose substrate the row measures. It is what makes *no rows, no routing* checkable: `set-model-tier` refuses a tier change whose cited eval delta did not cover the rows tagged to that skill. Most rows need no tag — they are about a surface rather than about who reads it — and one row may carry several, because the recall skills lean on the same graph.

## Running them

```bash
node mcp-server/dist/cli.js eval-run '{}'                                  # every row, per-property verdicts
node mcp-server/dist/cli.js eval-run '{"rows": ["query-graph-implements"]}' # one row
node mcp-server/dist/cli.js eval-baseline '{"date": "2026-08-18"}'         # record this run as the baseline
node mcp-server/dist/cli.js eval-delta '{}'                                # candidate vs baseline, regressions first
```

Trajectory fixtures live in `traces/` — committed logs, not the operator's live `assistant/activity/events.jsonl`: a row reading the live log would redden the week the operator's own work changed shape, and would measure nothing on a fresh clone.

Baselines are recorded under `assistant/evals/` — personal regression history, alongside the activity log and the graph index, not part of the shipped corpus.

Recorded `plan-drift` events are candidate rows, and `eval-mine` drafts them:

```bash
node mcp-server/dist/cli.js eval-mine '{}'   # drafts, or a stated reason each drift cannot be a row
```

It proposes and never writes. A draft becomes a row when you put it in `rows/` yourself.

Every run reports its cost as bytes in and bytes out. That is a proxy, stated as one: it is what can be measured honestly with no model in the loop.
