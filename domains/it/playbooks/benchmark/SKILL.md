---
name: benchmark
description: Plan a harness benchmark round (by default the pillar round) from a request, show the operator the plan with each pillar's run or reused line and its token estimate, run it or queue it for tonight's night shift only after the operator confirms in the conversation, then report it
argument-hint: "[tasks or set] [a pillar or configurations] [repeats]"
classification: judgement
classification-reason: Maps a free-form request to tasks and configurations, and decides whether the plan shown matches what the operator asked for.
---

# Benchmark

A benchmark round runs the harness on fixed tasks under chosen configurations and records what each run cost and whether it answered correctly. A round spends model tokens. On a key or a gateway it also spends money, and the spending limit may stop it: a session the limit refuses ends the round, and the records say which rule stopped it. Only the operator raises the limit, with `models-limit` typed in a terminal; give the line and wait. This skill plans a round and runs it only on the operator's confirmation.

## Never automatic

A round starts only on the operator's explicit request, made in this conversation. No hook, schedule, loop, other skill or agent starts one, and no other piece of work includes one. The one way a round runs later is a plan the operator confirmed here and you queued with `night-queue`: the night shift then runs exactly that plan, inside its budget, and nothing else. If you are running this skill as part of something else, stop and ask the operator instead.

## When the operator asks for the report

A request for the report, the results or the benchmark view is not a request for a round: plan nothing, run nothing. The report is a page of the console, `serve`, and not a slash command. `/benchmarks` is a path to open in the browser; typed as a command it starts this skill instead.

- Every round: `http://localhost:7317/benchmarks`
- One round: `http://localhost:7317/benchmarks/<round id>`, where the round id is the plan id (the rounds are listed on the first page and under `domains/it/benchmarks/runs/`).

7317 is serve's default port; if the operator started serve on another one, use that. Check that something answers before giving the address:

```
curl -s -o /dev/null -w '%{http_code}' http://localhost:7317/benchmarks
```

If nothing answers, say so and offer to start it: `node mcp-server/dist/cli.js serve '{}'` as a background process, then give the address. In the terminal, `node mcp-server/dist/cli.js benchmark-report '{"round":"<round id>"}'` prints the same figures.

## Input

`$ARGUMENTS` is the operator's request in their own words. Map it as follows.

- **Tasks**: task ids from `domains/it/benchmarks/tasks/`, or a set name (`smoke`, `full`). No tasks named means the `smoke` set.
- **Configurations**: a bare request means the pillar round over the `smoke` set: the `full` configuration plus one generated configuration per pillar with only that pillar off (`off-knowledge`, `off-memory`, and so on), written `"configs":["pillars"]` or left out. Any other configuration name is one from `domains/it/benchmarks/configs/`.
- **A named pillar** ("what does memory do for us"): narrow the round to `full` against that pillar off, `"configs":["full","off-memory"]`. The pillars are listed in `domains/it/benchmarks/pillars.yaml`; if the operator names something that is not one, say so and do not guess.
- **A comparison of two sides** ("Duncan against a plain folder"): both are configurations with a `start`, a folder the operator prepared. Pass them as `configs` and the rule as `compare`: `"compare":{"side":"with-duncan","against":"plain","margin":1}`, the side that has to win, the side it is held against, and by how many tasks. Ask the operator for the margin when they gave none: it is their rule and is fixed in the plan. How to prepare the sides and the tasks is in `domains/it/benchmarks/README.md`, "A comparison from the start".
- **Run everything again** ("redo all of it", "ignore the earlier rounds"): add `"force":true`. Without it the plan reuses a pillar's matched pair from an earlier round when nothing that pillar rests on has changed since.
- **Repeats**: the operator's number, else the command's default of 3.

Read the task and configuration files before mapping, and tell the operator how you read the request if it was ambiguous.

## Steps

1. **Plan.** This starts no agent and spends nothing.

   ```
   node mcp-server/dist/cli.js benchmark-run '{"tasks":["smoke"],"configs":["full"],"repeats":3}'
   ```

2. **Show the plan.** Report the runs (tasks, configurations, repeats, the count), the plan id, and for a pillar round each pillar's line from the plan, either `run` with the reason or `reused from <round>` with the harness commit and how many commits ago, so the operator sees what is being re-measured and what is standing on an earlier round. Give the token estimate and its notional cost from past records (the cost the same tokens would have at API prices; on the subscription nothing is billed, so call it notional), and the usage figures, the share of the five-hour and weekly limits past runs of the same task and configuration used, where the records have them. For a comparison say the rule in words, name each side with its folder, and say that a task with a second session or corrections starts up to four sessions in one run. The estimate is `unknown` until past records exist for a task and configuration; say so rather than inventing a figure. The configuration's guard cap (`guardUsd`) is a runaway stop per run, a worst case: name it as that if you mention it, and never present it as the cost. A plan with no runs means every pair is reused: say so, and do not ask to run it.

3. **Wait for confirmation.** Ask the operator whether to run it now, queue it for tonight, or neither, and stop. A request to plan is not a request to run. Only an explicit yes in the conversation, after the plan was shown, counts. If the operator changes anything, plan again.

4. **Queue for tonight.** If the operator confirmed queuing it instead of running it now:

   ```
   node mcp-server/dist/cli.js night-queue '{"action":"add","kind":"benchmark","planId":"<the plan id>"}'
   ```

   This starts nothing. Tell the operator the night shift runs the plan between 1am and 7:30 if its budget allows, run by run, and that the plan goes stale if the harness commit moves before the night or a day passes: a stale plan is skipped and reported, and has to be planned again. The morning report is at `assistant/night-shift/nights/<date>/report.md`.

5. **Run.** Only after that confirmation, and only if the operator chose to run it now:

   ```
   node mcp-server/dist/cli.js benchmark-run '{"planId":"<the plan id>"}'
   ```

   A plan older than a day, or planned before the harness commit, the engine in use or a file of a side changed, is refused: plan again and ask again.

6. **Report.** Give the summary per run (task, configuration, repeat, outcome, pass, tokens) and the records directory, `domains/it/benchmarks/runs/<plan id>/`. Then read the round:

   ```
   node mcp-server/dist/cli.js benchmark-report '{"round":"<the plan id>"}'
   ```

   For a comparison give the sentence of the verdict first, as it is printed, then the winner of each task, and the note on tokens when there is one. A stopped round has no verdict: say how many runs are missing and name no winner. When the result is to leave the machine, give the answer with `"figuresOnly":true`, which holds no word of the tasks.

   Pass on what it prints without rounding away the spread: a pillar marked not separable has no measured effect yet, whatever its median says. Point the operator at the round page in `serve`, `http://localhost:7317/benchmarks/<the plan id>`, checked as the report section above says. Records are immutable: never edit or delete one.

## If a round seems stuck

The run prints a line per run to stderr and nothing else until the round ends. If it seems stuck, run `node mcp-server/dist/cli.js benchmark-status '{}'` to see the live runs and how many minutes each has taken, tell the operator, and stop them with `benchmark-stop` (optionally `'{"run":"<run id>"}'`) only on the operator's word. A stopped run is recorded as `interrupted` and the round ends there.

## Boundaries

- Tasks and records are personal and live in the operator's parent repository. Write none into a product codebase.
- Never run the agent command yourself, and never start the CLI for a plan you did not show.
