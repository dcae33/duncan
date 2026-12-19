# Standard vs Driver posture — a side-by-side

A human reference for choosing between the two control postures after the control-posture v2 changes. Posture is a **collaboration contract** — how much decision-making you delegate — declared per context and orthogonal to write permissions. There are four levels (`autopilot`, `standard`, `review`, `driver`); this guide contrasts the two you will reach for most.

The honest one-liner: **driver trades throughput for authorship.** You pick it where the decisions matter — learning a codebase, a risky data model, a change you want to own — not for bulk mechanical work. Standard is the default and stays out of your way.

> **Sources.** The claims below are rendered from the project's control-posture design spec (`control-posture.md`, Pros & Cons + v2 candidates) and the 2026-07-19 field-alignment research (`control-posture-field-alignment.md`), which checks this design against Google ADK, LangGraph, GitHub Spec Kit, and the approval-fatigue literature. Those files are the project's planning context; this guide credits them as provenance rather than restating their evidence.

## Stage by stage

| Stage | Standard | Driver |
|---|---|---|
| **Planning** | Spec → plan → `/plan-review` → execute. The plan's author proposes a posture with its reason in `postureReason`; unset, it falls through to `standard`. The operator is asked about it with the reviewer's recommendation. | Same spine, plan stamped `posture: driver` with its reason. Plan-review adds a contracts-first advisory. |
| **Contracts** | Not declared. | The plan declares its `structures` (data shapes) and `interfaces` (boundaries) before the phases. Data-shape and pattern cards are filed *against* these. |
| **Todos** | Tasks execute; decisions are made inline as the agent sees fit. | Each slice is decomposed into its decision points; each point that isn't already answered by a convention becomes a **card** you answer before code is written. |
| **Drift** | Deviations surface (if at all) at review time. | A pre-implementation delta pass: before writing, the agent files every deviation from the declared contracts/actions as a `plan-drift` entry (*declared / instead / why*) — reviewed *before* the code exists. |
| **Invariants** | `verify` proves the new behavior exists. Plan-level **invariants** hold for every plan that declares them, at any posture: runnable commands asserting the *old* truths still hold. The agent runs them at the claim, where `claim-task` lists them and a red baseline means one was already broken. The close of the plan, `complete`, runs them itself after the whole suite when the plan's Done When says how its entries are seen; for an older plan the agent runs them before `complete`. Never complete over a red invariant without an explicit override. | The same as standard: posture changes nothing about them. |
| **Implementation** | Work lands as coherent task output. | Work lands **slice by slice** to the working tree, each slice tied to the card ids it implements. |
| **Decision-making mid-build** | The agent decides and proceeds. | You decide at each card. If discovered risk outgrows the declared posture, the agent recommends escalating for that slice and waits — it never self-escalates. |
| **Review surface** | `git diff` at the end. | `git diff` / `git add -p`, plus three steering verbs — **accept**, **steer** (surgically redo one region by slice id), **take over** (you hand-write it, triggering co-op review). Git is the only review surface; no shadow staging. |
| **Audit trail** | Task state + summary. | Every protocol moment (`card-opened`, `card-answered`, `steer`, `take-over`, `plan-drift`, …) lands in the append-only event log, giving a decision timeline and honest effort attribution as side effects. |
| **Cost profile** | Fast; fewer round-trips. | Slower and more token-hungry *per unit of code*, **by design** — many small rounds in exchange for you authoring the decisions. |

## What driver buys you (from the design spec)

- The operator at the forefront of every decision **without** losing execution speed on already-ratified choices.
- **Taste-transfer compounding**: cards become loop evidence, which becomes conventions, which quiet future cards — the mode gets cheaper the longer you run it.
- Two-way learning: micro-lessons on take-over make you a better developer while the agent learns the system's intent — co-op, not hierarchy.
- A decision timeline and honest effort attribution, for free, via the event log.

## The costs to respect (from the design spec)

- **Slower per unit of code** — many small rounds. The mitigation is per-context posture: driver for the risky data model, standard for the test scaffold, the same afternoon.
- **Approval fatigue is the failure mode**, not a nuisance. The field research is blunt here: rubber-stamping is illusory oversight, worse than no approval layer. The guards are the granularity dial and convention-quieting — and, new in v2, **measurement**: the `loop-metrics` posture section watches the matched-recommendation rate and raises a rubber-stamp signal past the field's 90% instant-accept mark. If cards feel like ceremony, the class taxonomy is wrong — fix the taxonomy, don't push through.
- **Steering quality depends on disciplined small slices.** Sloppy slicing degrades the whole mode, because steer references a slice by id and region.

## Choosing

Reach for **driver** when you want to own the decisions: an unfamiliar codebase, a schema or contract change, anything where being wrong is expensive or where you're trying to learn. Stay in **standard** for well-understood, mechanical, or high-volume work where confirm-before-persist at the milestone boundary is oversight enough. You don't choose once — posture is declared per context, so a single session can run driver for the data model and standard for everything around it.

The v2 additions that make the table above real — the approval-rate metric, contracts-first artifacts, the drift registry and mid-task escalation — are the field-signal accommodations catalogued in the design spec's v2-candidates section; the field-alignment research records why each one earns its place.
