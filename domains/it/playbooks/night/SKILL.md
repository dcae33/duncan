---
name: night
description: Work the night shift with the operator by queuing a confirmed benchmark plan for tonight, skipping a night, setting the weekly override, showing tonight's plan through a dry run, and reading the last morning report
argument-hint: "[queue | skip | override | plan | report | status]"
classification: judgement
classification-reason: Maps a free-form request to the one night action it means, and checks that a plan to queue was confirmed by the operator and that a ceiling to set was named by them.
---

# Night

The night shift is a runner the operator's PC starts at 00:55. It runs the queued benchmark plans, memory compaction for any workspace that is due, and the standing free jobs, one at a time, inside a budget, and leaves a morning report. What sets the budget depends on where the install's models come from (`models-status '{}'` says): on the subscription it is the subscription's own usage figures, on a key it is the spending limit, and on a gateway it is the key's budget at the gateway where that can be read, and the spending limit where amounts are set. This skill manages the night's files and reads its report. It never runs a night.

## The operator's rules

These hold for every night, and none of them is yours to relax. The three about usage (the five-hour share free at 8am, the weekly share, and overage) are the subscription's. On a key or a gateway the money decides in their place, as the last rule below says.

- Model work runs only between 1am and 8am, inside the budget. The runner starts no job at or after 07:30.
- At least 30% of the five-hour usage is free at 8am. A job that would leave less is skipped.
- The nights use at most 50% of the weekly limit, unless the operator has set a higher ceiling for this week.
- Never extra cost. On the subscription the runner refuses to start with an API key in the environment, and stops model work the moment the subscription shows it is using overage.
- On a key or a gateway a night does spend money, and only what the limit allows. The spending limit decides on a key. On a gateway the key's budget decides where it can be read, and the amounts where they are set. With neither, the night does no model work and the report says so. A session the vendor or the gateway refuses over money ends the night's model work with no retry. Only the operator sets or raises the limit, with `models-limit` typed in a terminal; give the line and never run it. The probe runs only on the subscription, since its one purpose is to read the usage figures. The free jobs and the 07:30 cutoff hold under every sign-in.
- Model jobs run in the sandbox of every session Duncan starts, and no setting runs them outside it. Where this machine cannot build the sandbox the install is a trial: the night does no model work and the free jobs run. The first model job is refused with the trial's sentence, which the report shows: why, and on Linux the line that installs bubblewrap. Every model job after it is skipped. If the operator asks for model jobs on a trial, say that the install is a trial and what makes it full, and look for no way round.
- No codebase changes. A night changes nothing outside its own files, except a workspace's memory through compaction, and the morning report shows any difference at the top.
- Nothing is deleted outside the night's own files, and no record is ever edited.

## Never automatic

You do not start a night. The scheduler entry starts it, and the operator installs that entry with the commands `night-shift-install` prints. You also do not start a benchmark round yourself: a plan reaches the night only after the operator confirmed it in the benchmark skill. If you are running this skill as part of something else, stop and ask the operator instead.

## What the operator can ask for

`$ARGUMENTS` is the request in the operator's own words. Map it to one of these.

1. **Queue a plan for tonight.** Only a plan the operator already saw and confirmed queuing, with its plan id from the benchmark skill. If they have not planned one, send them to the benchmark skill first; do not plan one here.

   ```
   node mcp-server/dist/cli.js night-queue '{"action":"add","kind":"benchmark","planId":"<the plan id>"}'
   ```

   It starts nothing. A plan that is unknown or stale is refused: plan again in the benchmark skill. `{"action":"list"}` shows what is pending and what is done, and `{"action":"remove","id":"<entry id>"}` takes an entry out, only on the operator's word. An entry skipped for budget stays pending and is tried again the next night. Only the benchmark kind is accepted: refuse any request for a codebase change or an overnight task.

2. **Skip a night.** Tonight by default, or a date:

   ```
   node mcp-server/dist/cli.js night-skip '{"reason":"<why, if they said>"}'
   node mcp-server/dist/cli.js night-skip '{"date":"2026-11-03"}'
   node mcp-server/dist/cli.js night-skip '{"undo":true}'
   ```

   A second call for the same date says it is already skipped.

3. **Raise the weekly ceiling.** Only to a figure the operator names. Ask which if they did not.

   ```
   node mcp-server/dist/cli.js night-weekly-override '{"ceiling":0.7}'
   ```

   It needs a usage reading on file from an earlier night, and ends with the weekly window it was set for. Tell the operator that.

4. **Show tonight's plan.** A dry run, which plans and reports every job as would-run or would-skip with the rule and the estimate, and starts no job:

   ```
   node mcp-server/dist/cli.js night-shift-run '{"dryRun":true}'
   ```

   Always with `"dryRun":true`. Never run it without. Report each job, its estimate (`unknown` counts as 20 points) and any would-skip with its rule.

5. **Read the last report.**

   ```
   node mcp-server/dist/cli.js night-report '{}'
   ```

   Give the report in its own order: any change outside the night's files first, then what memory compaction changed and anything it left for the operator to decide, then the usage at the start and the end, then each job with its cost and change in usage and, in the column `ran`, whether it ran `inside the sandbox`, `open, outside the sandbox` or `some inside, some open`, with the line at the top of the report when a night's sessions were not all sandboxed and a line per job whose door refused a host, then what each free job found (validate's violations, the tests' counts and failing tests, the last error lines of a job that failed), then the skips with their rules, then the queue left. Costs are notional on the subscription: the tokens priced at API rates, nothing billed. On a key or a gateway the report names the sign-in and gives what the night counted and what is left of the day and the month, with the warning when it was passed, and for a gateway what is left of the key's budget where that is known; there the cost is money counted, not notional. A change outside the night's files is the first thing to say, whatever else the night did. `'{"date":"YYYY-MM-DD"}'` reads an earlier night; the files are at `assistant/night-shift/nights/<date>/report.md`.

6. **See or stop a live night.** `night-status` lists it with its current job. `night-stop` ends it, only on the operator's word; the interrupted job is recorded as interrupted.

## How last night's round went

When the operator asks how last night's benchmark round went, read the report first (step 5): the round's job row names its round id. The round's own page is in the console, `serve`, and not a slash command: `http://localhost:7317/benchmarks/<round id>`, with every round at `http://localhost:7317/benchmarks`. 7317 is serve's default port; if the operator started serve on another one, use that. Check that something answers (`curl -s -o /dev/null -w '%{http_code}' http://localhost:7317/benchmarks`); if nothing does, say so and offer to start it with `node mcp-server/dist/cli.js serve '{}'` as a background process, then give the address.

## Boundaries

- The queue, standing jobs, records and reports are personal and live in the operator's parent repository. Write none into a product codebase.
- Do not edit `standing.yaml` unless the operator asks; it is theirs, and its jobs are free commands only. A standing job never starts a model.
- Do not create the scheduler entry. `night-shift-install` prints the create and delete commands; give them to the operator to run.
