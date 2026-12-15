# The sandbox for model sessions

Every model session Duncan starts runs inside a sandbox built with bubblewrap: the night's probe and memory compaction, a benchmark run, the recall eval, a review and a session of the console's host. The session sees only the folders its job needs, finds the files of secrets empty, and reaches no address but the one door Duncan holds for it. This guide says what a session can see, write and reach, how to install bubblewrap and check that it works, what a refusal looks like, how to run sessions open on your own instance, and what the sandbox does not cover. What it leaves open about secrets is in [`secrets-and-checks.md`](secrets-and-checks.md).

## What a session sees, writes and reaches

Read only:
- the system's programs, libraries and configuration (`/usr`, `/etc`, `/bin`, `/lib` and the like);
- the programs the session runs: the CLI of the host, node and git;
- the install and every workspace mounted in it, wherever the workspace lies;
- the folder of the session's own settings, and, of the CLI's own folder in your home, the settings, hooks, plugins, skills and commands. A later session of your own would run them outside any sandbox, so a session cannot change them.

Writable:
- the session's working folder, unless its job says it writes nothing there (the probe and the recall eval write nothing);
- the folders its job names. Memory compaction writes its working folder only, where it leaves its plan;
- a temporary folder of its own, which is `/tmp` inside and lies on disk;
- a folder of its own for the CLI's records, which is dropped with the session;
- the transcripts folder the CLI keeps for the session's working folder, so the night and the benchmark find the transcript afterwards. A session whose working folder is the install or a workspace, such as the recall eval, writes its transcript into its own folder instead, and your conversations kept for that folder are not seen;
- a session of the console's host, which works at the install's root, writes only the workspaces (wherever they lie), the `codebases` folder, the scratch folder `.ai/scratch`, the two records of the hooks named under [Duncan's records](#duncans-records), and a folder of its own under `assistant/host/` for its conversation and for what it asks the person. The root, the engine, the rest of `assistant/`, the hooks and settings of the install and of every repository in it, and each repository's git hooks and configuration stay read-only. [`host-sessions.md`](host-sessions.md) has the whole list;
- the registry of heavy jobs, which every session shares;
- on the subscription, the CLI's sign-in file, the one file of the CLI's folder it writes.

Absent: everything else, the rest of your home included. Your own `~/.claude.json`, which holds your MCP servers, is not there either: the CLI starts with an empty file of state of its own.

Hidden: inside the folders a session can see, every file whose name is on the list of secrets files (env files of every name, private keys and key stores) reads as empty and cannot be written, moved or removed. The credential file of your model setting is never visible. A file with a listed name that the session makes itself, in a folder it may write, is its own. An entry you lifted with `withoutShipped` changes what your own sessions may read and does not show the file to a session Duncan starts. The search for these files runs at each start: about a quarter of a second once the disk cache is warm and about two seconds the first time, measured on one install of 52,000 files.

Environment: a session gets the path, the home, the language and its related settings, the time zone and the terminal from the process that starts it, then what its job adds, then what the host gives it for its sign-in. Nothing else is inherited, so a token another tool keeps in your shell never reaches a session. The sandbox adds one setting of its own, `NPM_CONFIG_UPDATE_NOTIFIER=false`: npm otherwise asks its registry for a newer version of itself on every run, and the door would refuse and name that host each time.

Reach: a sandbox has no network of its own. Its own loopback leads to one door that Duncan holds outside:
- On a key or a gateway the door is the key keeper. The session gets the address `http://127.0.0.1:4100` inside the sandbox and a pass. The keeper listens on a socket in a folder that only your user can enter, and nothing listens on a port of the machine for the session. What it passes on and what it refuses are as described in [`model-setting.md`](model-setting.md).
- On the subscription Duncan holds no sign-in, so there is no credential to keep. The door passes the session's own encrypted connection on, unread, to the vendor's hosts alone: `api.anthropic.com` and `platform.claude.com`, on port 443. Another host or another port is refused, and the session's result names it under `refusedHosts`.
- Any other address, a name lookup and the listeners of this machine fail.

Every sandboxed session of the CLI is also told to turn off the traffic that is not needed (`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` and `ENABLE_CLAUDEAI_MCP_SERVERS=false`), so an optional service does not ask the door for a host that is not on its list.

What the install's own hooks write from inside, and what they cannot, is under [Duncan's records](#duncans-records) below.

## Install bubblewrap and check that it works

On Debian and Ubuntu:

```
sudo apt install bubblewrap
```

Bubblewrap 0.8.0 or later is needed, and a kernel that lets an ordinary user build a sandbox. It builds one on Linux only. To check:

```
node mcp-server/dist/cli.js models-status '{}'
```

The answer holds a part `sandbox` with three lines:
- `machine`: `can build the sandbox: bubblewrap 0.9.0`, or `cannot build the sandbox: ` with the reason (not installed, not Linux, a version that is too old, or the kernel's refusal) and `Install bubblewrap with: sudo apt install bubblewrap`.
- `setting`: what `session-sandbox.yaml` says. With no such file it reads `sandboxed, as nothing is set (session-sandbox.yaml is not there)`.
- `sessions`: `sandboxed`, `open, outside the sandbox, by this install's setting`, or `would be refused: ` with the reason and the line to install.

The dry run of `upgrade` carries the same part in its report, under `sandbox`, before the migrations and the notes; read `sandbox.finding` first. The part is always there, and `finding` is set only when the machine cannot build the sandbox, the setting is open or the setting is wrong. Without a finding there is nothing to do.

## What a refusal looks like

Where the sandbox cannot be built, the session is not started, and nothing is counted against the spending limit. The refusal is the rule `model-sandbox` and reads:

```
sessions run in the sandbox and this machine cannot build one: <reason>. Install bubblewrap with: sudo apt install bubblewrap
```

In the night's report the job is skipped with the rule `model-sandbox`, the model work of the night ends there, and the free jobs still run. A benchmark round stops, names the runs not started and writes no record for them, so the plan can still run after bubblewrap is installed. A setting that is wrong also refuses every session, with the problem named and never the value, until you mend it.

## A session that is cut

A timeout, a stop and the night's stop end everything inside the sandbox outright. The CLI is killed with no warning, so it cannot write the last lines of its transcript, run its end hooks, print its result line with the cost or remove its own temporary files, which go with the session's folder. A session ended that way has no printed cost, so the spending count records it at its cap. A command that cannot be started inside is counted at its cap as well. What the session had written before it was cut stays.

The session's folder lies under the system's lasting temporary folder, `/var/tmp`, in a folder named `duncan-session-` with numbers after it. It is removed when the session ends, or at the start of the next sandboxed session when the process that started it was killed. Folders named `duncan-session-` with no numbers after it, left by the version before, are not removed by Duncan and can be removed by hand.

## Duncan's records

A session that works in the install runs the install's hooks inside, and some of what they record is written. It can write `assistant/activity`, where the hooks log each turn, and `assistant/self-improving/reminder-uses.jsonl`, the count of reminders said. It cannot write, from any tool and by any route:
- the spending limit and its count (`spending-limit.yaml`, `assistant/models`);
- the setting of the sandbox (`session-sandbox.yaml`);
- the known failures of the tests and what the tests passed (`assistant/tests`);
- the host's record and the index of its sessions (`assistant/host`), which a session of the host can read and write only through its own folder;
- the records of the reviews of a change and the tests their reviewers wrote (`assistant/reviews`), which the release build reads;
- the generated settings and hooks (`.claude`) and the engine;
- the graph's index, the rest of the loop's records, the metrics and the workspaces.

The settings' denials stay beside this as a second line. It costs two things: a session's start no longer refreshes the graph index, and the hook that sends an agent back to its failing tests remembers nothing from inside, so a second turn may run the tests again. Only a session whose working folder is the install itself has these hooks; a night job, a benchmark run and a session in a workspace or a codebase have none of the install's.

The registry of heavy jobs is seen and written by every sandboxed session. A heavy job started inside is counted outside, in other sandboxes and in your own shell, and theirs by it. The price is that a session can read other jobs' command lines and folders there, and could make a job wait for nothing or let one start too soon. Duncan counts heavy jobs across the whole machine for the sake of its memory, and this is what that takes.

## Running sessions open

One setting, kept beside the model setting, runs the sessions Duncan starts outside the sandbox. Write this line in `session-sandbox.yaml` at the root of the install:

```
sessions: open
```

`sessions: sandboxed` is the other word, and a missing file means the same. A file that says anything else is wrong, and no session starts until it is mended. You change the file by hand: the generated settings deny an agent's edit and write of it, and a shell command that names it.

Duncan keeps this setting and does not endorse it. A session run open runs as your user with your whole home and the environment of the process that starts it, and reaches the network. The file of secrets then stays out of its reach only by the settings' denials and the guard on shell commands, which stop the three routes that [`secrets-and-checks.md`](secrets-and-checks.md) says stay open without the sandbox: a script that opens the file itself, a name the shell puts together, and a file reached through its folder. A session in the sandbox is the one the machine can vouch for.

Every report then says open: the session's result, each job of the night's records and the morning report (`open, outside the sandbox`), a benchmark run's record, `models-status`, and the upgrade's report, which names the setting.

Where bubblewrap cannot be built, such as a system that is not Linux, the setting is the only way sessions run.

## What the sandbox does not cover

- Sessions you open yourself, in your terminal or your editor. They run as before, with the settings' denials and the guard.
- The night's free jobs: commands that start no model session. They run as your user, as before.
- A filter on system calls, and the wall between several people on one machine.
- What a session sends to the model service in its own words, and the other things listed in [`secrets-and-checks.md`](secrets-and-checks.md) as staying open.

## Where the code is

The sandbox's rules, the description of what a session sees, are data in `mcp-server/src/sandbox/rules.ts`; bubblewrap applies them from `mcp-server/src/sandbox/bubblewrap.ts`, so another way of applying them could come later behind the same rules. A check with the installed CLI inside the sandbox, against a stand-in that spends nothing, runs when asked for with `DUNCAN_REAL_CLI_CHECK=1` (`sandbox-real-cli.test.ts`).
