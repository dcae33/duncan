# Night shift

A runner the operator's PC starts at 00:55. Between 1am and 7:30 it runs the queued benchmark plans, memory compaction for any workspace that is due, and the standing free jobs, one at a time, inside a budget, and leaves a morning report. On the subscription the budget is read from its own usage figures. On a key it is the spending limit, and on a gateway it is the key's budget at the gateway where that can be read and the spending limit where amounts are set. `models-status '{}'` says which of the three this install uses; the guide is `docs/guides/model-setting.md`. The night's model jobs run in the sandbox of every session Duncan starts (`docs/guides/sandbox.md`), and the morning report says so for each job. It changes nothing outside its own files, except a workspace's memory through compaction. Commands are in `mcp-server/TOOLS.md` (`night-queue`, `night-skip`, `night-weekly-override`, `night-shift-run`, `night-status`, `night-stop`, `night-report`, `night-shift-install`); the `night` skill works them for you.

## Files

The product ships this README and `standing.example.yaml`. Everything else here is personal and lives in the operator's parent repository, not in a product codebase. The directory is `assistant/night-shift/`, or the `nightShiftDir` config key, or `AI_NIGHT_SHIFT_DIR`.

| Path | Holds |
|---|---|
| `queue/<id>.yaml` | One queued job per file; the directory is created by the first `night-queue add` |
| `standing.yaml` | The free jobs that run every night |
| `skip/<date>.yaml` | A night that runs nothing |
| `overrides/weekly-<resetsAt>.yaml` | A weekly ceiling for one seven-day window |
| `nights/<date>/` | One night: `plan.json`, `jobs/<jobId>.json`, `snapshot-before.json`, `snapshot-after.json`, `report.md`, `report.json`, `runner.log`, and `runner.pid` while it runs |

`<date>` is the local date when the runner starts: the night of 26 to 27 October is `2026-10-27`. Records are written once and never edited or deleted; the report is recomputed from them.

## A queue entry

```yaml
id: round-20261026t150000-a1b2c3
kind: benchmark
planId: round-20261026T150000-a1b2c3
queuedAt: 2026-10-26T15:10:00.000Z
note: pillar round
```

Written by `night-queue`, which checks that the plan exists and is not stale. `benchmark` is the only kind; a codebase grant or an overnight task is refused. An entry is done when a job record ended it (`completed`, `failed` or `stale`), and pending otherwise, so a job skipped for budget is tried again the next night. A plan older than a day, or planned before the harness commit moved, is recorded stale and has to be planned again.

## Standing jobs

Copy `standing.example.yaml` to `standing.yaml` and edit it.

```yaml
jobs:
  - id: tests
    command: [node, mcp-server/dist/cli.js, heavy-run, '{"command":["npm","test"],"cwd":"mcp-server"}']
    cwd: .
    timeoutMinutes: 45
    days: [monday, friday]
```

The whole suite can run through `tests-for` instead, which does not repeat a run on files that have not changed since it passed, and names a test the day's picks had left out in the morning report:

```yaml
jobs:
  - id: tests
    command: [node, mcp-server/dist/cli.js, tests-for, '{"project":"my-project","all":true,"run":true}']
    cwd: .
    timeoutMinutes: 45
```

- `command` is an argv list, never a shell string. A command that starts `claude` or names the benchmark runner is refused: a standing job is free.
- `cwd` is relative to the config root. `timeoutMinutes` defaults to 30 and is at most 120; a job's timeout is cut so it ends by 07:55. `days` is optional; without it the job runs every night.
- A heavy job (a test suite, a build, a type-check, lint) runs through `heavy-run`, which splits a test suite into shards that fit the memory left and makes a build wait for a session's heavy job to finish. Write it as above, or write the bare command: the runner passes any heavy command it recognises through the harness's own `heavy-run` (the dry run shows the wrapped form), so the job record keeps the job's exit code and ends with heavy-run's summary. A night runs one job at a time.

## Memory compaction

Nothing to queue: each night the runner asks `memory-scan` whether a workspace is due (ten new memories, or seven days since the last run with something to do), and plans a `compact-<workspace>` job only then, after the queued plans, because a plan goes stale in a day and compaction can wait. It passes the same gate as any model job.

The model only drafts. It runs on Sonnet with settings that let it read that workspace's `memory/` and nothing else, write only its working directory, and run only `memory-compact-check`. When it finishes, the runner itself passes its plan to `memory-compact-apply`, which refuses a plan that would lose track of a rule, leaves anything major for the operator, and commits inside the workspace. A job that fails or times out leaves memory as it was and is not tried again for seven days (`recent-failure`). The morning report has a section for it.

The session-start hook stays silent about a due workspace while nights are running. Without the night shift it prints one line, and compaction waits for the operator to start `/compact-memory`.

## The gate

Before every job, and before every run of a benchmark plan, the runner decides start or skip, and a skip is recorded with its rule and figures:

What decides depends on the sign-in. `api-key`, `limit-status`, `near-limit`, `morning-free` and `weekly` are the subscription's, and they decide nothing on a key or a gateway.

| Rule | Skips |
|---|---|
| `api-key` | Subscription only. Everything: `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_USE_BEDROCK` or `CLAUDE_CODE_USE_VERTEX` is set. The runner refuses to start |
| `cutoff` | Any job at or after 07:30, under every sign-in |
| `limit-status` | A model job, when the last reading's status is not `allowed` or it shows overage in use |
| `near-limit` | A model job, when five-hour utilization is over 85% |
| `morning-free` | A model job that would leave under 30% of the five-hour window free at 8am (at most 70% used when its window resets after 08:00, 85% otherwise) |
| `weekly` | A model job, when the nights have used over 50% of this week, unless an override is set |
| `spending-limit` | Key and gateway. A model job, when no amounts are set (on a key), when `spending-limit.yaml` is wrong, or when less than five cents is left of the least of the session's, the day's and the month's amount |
| `gateway-budget` | Gateway. A model job, when the key's budget at the gateway, read before each job, has less than five cents left |
| `no-budget` | Gateway. A model job, when no amounts are set and the gateway's budget cannot be read |
| `money-refused` | Key and gateway. The vendor or the gateway refused a session over money; the job is recorded skipped and no other model session starts that night |
| `sign-in` | Key and gateway. A hold is on the install's sessions, or the service refused the credential; the job is recorded skipped and the night's model work ends. `models-setup` lifts a hold |
| `model-sandbox` | Every sign-in. Sessions run in the sandbox and this machine cannot build one, or the setting `session-sandbox.yaml` is wrong; the job is recorded skipped with the reason and the line that installs bubblewrap, and the night's model work ends |

On the subscription the estimate of a model job is the median five-hour change of past runs of the same task and configuration; with no past run it counts as 20 points. After every run the usage is read again: once it is close to the limit, or a run is cut by it, no model job starts again that night, and the free jobs still run. A key or a gateway has no probe and no usage reading: the limit's count and the gateway's budget are read for each model job and each run of a round, and the night's model work ends at the first money rule that skips. A gateway that answers slowly can add up to 10 seconds to each such read. The limit is changed only by the operator, with `models-limit` in a terminal. Free jobs are subject only to `cutoff`, and to `api-key` on the subscription. `model-sandbox` is not about usage or money: it is the starter's own refusal, and the free jobs still run. Model jobs run with settings that deny `rm`, `git commit`, `push`, `reset`, `restore`, `clean`, `checkout`, `switch`, `stash`, branch deletion and `worktree remove`, and allow writes only under the job's work directory and the night's directory.

## The sandbox

The probe, each queued benchmark run and each memory compaction start their session in the sandbox, unless the install's setting `session-sandbox.yaml` says `sessions: open` (see `docs/guides/sandbox.md`). Compaction writes its working directory only, where it leaves its plan; the probe writes nothing. The free jobs are commands, not model sessions, and the sandbox does not cover them.

A machine that cannot build the sandbox (bubblewrap is not installed, the system is not Linux, or the kernel refuses) does no model work: the first model job is skipped with the rule `model-sandbox` and a reason that begins `sessions run in the sandbox and this machine cannot build one` and ends `Install bubblewrap with: sudo apt install bubblewrap`, every later model job is skipped with `model work was stopped earlier tonight by model-sandbox`, and the free jobs run as on any night. `models-status '{}'` and the dry run of `upgrade` say whether this machine can build it before a night fails.

## Installing the night

1. Build the CLI: `cd mcp-server && npm run build`.
2. Copy `standing.example.yaml` to `standing.yaml` and edit it.
3. Try it: `node mcp-server/dist/cli.js night-shift-run '{"dryRun":true}'` plans tonight and starts nothing.
4. In this WSL distribution, run `node mcp-server/dist/cli.js night-shift-install '{}'`. It prints the `schtasks /Create` command and the matching `/Delete`, and runs neither. The task's action is just `wsl.exe -d <distribution> -- bash -l '<root>/scripts/night-shift.sh'`, because the scheduler caps a command at 261 characters; a path too long for that is refused with its length.
5. Paste the create command into a Windows cmd prompt (not PowerShell, which escapes quotes differently). The task starts the launcher at 00:55 every night and nothing else. It runs only while you are logged on to Windows, and the PC must not be asleep at 00:55. A laptop must also be on mains power: Windows creates the task so that it does not start on battery and stops if the power is unplugged. A night missed for any of these reasons is not caught up.

The launcher, `scripts/night-shift.sh`, finds the repository root from its own path, runs `night-shift-run`, and appends its output to `nights/runner-launch.log` under the same records root the runner uses: `AI_NIGHT_SHIFT_DIR`, else `nightShiftDir` in `mcp-server/config.json`, else this folder. The runner refuses to start outside 00:50 to 07:30 (except with `dryRun`), and on the subscription with an API key in the environment, so a night on the subscription cannot cost money. A night on a key or a gateway costs money by design, up to what the limit and the budget leave.

## The morning report

`nights/<date>/report.md`, or `node mcp-server/dist/cli.js night-report '{}'`. First any change outside the night's own files (a snapshot of the config root and every repository under `codebases/` before and after; fetched remote refs do not count), then what memory compaction changed, then the usage at the start and the end, how many jobs were planned and ran, how long they took and what the plan left out and why, each job with its outcome, tokens, notional cost and change in usage, what the free jobs found (validate's violations, test counts, a usage report's total, its share with no project and its top projects, when the job asks for JSON), the skips with their rules, and the queue left for the next night. When some job carries how its session ran, the table has a column `ran` after `outcome`: `inside the sandbox`, `open, outside the sandbox`, `some inside, some open` (a job whose sessions differ), or `-` for a free job and a skipped job. A night recorded before the sandbox has no column. Right under the title, once, a night whose sessions were not all sandboxed says it: `This night's sessions ran open: the setting session-sandbox.yaml of this install lets them run outside the sandbox, so no model job of tonight was sandboxed.`, or, when the setting changed during the night, `Some of this night's sessions ran open and some inside the sandbox: the setting session-sandbox.yaml of this install changed during the night.` A fully sandboxed night has no such line. After the table, each job whose door refused a host has one line, `- <jobId>: the door of the sandbox refused this host, which a session asked for: <host>.` (`these hosts` for more than one): a host a session asked for that is not on the door's list, which on the subscription is the vendor's two hosts. A session refused for want of a sandbox is listed under the skips with its rule and reason. On the subscription costs are notional: tokens at API prices, nothing billed. On a key or a gateway the usage section names the sign-in and gives what the night counted, what is spent and left of the day and the month, the warning when it was passed, and for a gateway the key's budget where it is known; the cost is counted money there, and the report says so. A night's `money.json` holds those figures, and a report of an older night reads as it did.

## Skipping, overriding, stopping

- Skip a night: `night-skip '{"reason":"travelling"}'` (tonight), or `'{"date":"YYYY-MM-DD"}'`; `'{"undo":true}'` takes it back.
- Raise this week's ceiling: `night-weekly-override '{"ceiling":0.7}'`. It needs a usage reading from an earlier night, and ends with the weekly window.
- Stop a night that misbehaves: `night-status '{}'` shows it and its current job; `night-stop '{}'` ends the runner and the job's process group, and the job is recorded as interrupted. Neither touches benchmark runs started by hand.
- Remove the scheduler entry: paste the delete command `night-shift-install` printed.
