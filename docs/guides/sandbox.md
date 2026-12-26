# The sandbox for model sessions

Every model session Duncan starts runs inside a sandbox built with bubblewrap: the night's probe and memory compaction, a benchmark run, the recall eval, a review, a session of the console's host and a question asked there. The session sees only the folders its job needs, finds the files of secrets empty, and reaches no address but the one door Duncan holds for it. This guide says what a session can see, write and reach, how to install bubblewrap and check that it works, what a refusal looks like, what an install is on a machine that cannot build the sandbox, and what the sandbox does not cover. What it leaves open about secrets is in [`secrets-and-checks.md`](secrets-and-checks.md).

## What a session sees, writes and reaches

The lists here hold for every session but one started with a reach, which is [a view of its own](#a-session-with-a-reach).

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
- the transcripts folder the CLI keeps for the session's working folder, so the night and the benchmark find the transcript afterwards. A benchmark run with a second session or corrections has a folder of its own for each conversation, beside the round's run directories, and each session is shown the one of its conversation. A session whose working folder is the install or a workspace, such as the recall eval, writes its transcript into its own folder instead, and your conversations kept for that folder are not seen;
- a session of the console's host, which works at the install's root, writes only the workspaces (wherever they lie), the `codebases` folder, the scratch folder `.ai/scratch`, the records of the hooks named under [Duncan's records](#duncans-records), and a folder of its own under `assistant/host/` for its conversation and for what it asks the person. The root, the engine, the rest of `assistant/`, the hooks and settings of the install and of every repository in it, and each repository's git hooks and configuration stay read-only. For one run a whole repository, workspace or `codebases` folder is read-only where `.claude`, `.gemini`, `.cursor`, `.git`, `.git/hooks` or `.git/config` is a link, wherever it leads, or cannot be looked at, as a named pipe, a socket or a device there cannot, and a codebase that is a link to a folder outside what the session writes is not followed. In every repository in what it writes, at any depth, git is held where it takes its hooks, settings and remotes from, as [`host-sessions.md`](host-sessions.md) lists. [`host-sessions.md`](host-sessions.md) has the whole list;
- the registry of heavy jobs, which every session but a benchmark run and a question shares (a session with a reach and a review with marks each keep one of their own);
- on the subscription, the CLI's sign-in file, the one file of the CLI's folder it writes.

A question of the console ([`host-sessions.md`](host-sessions.md#ask-a-question)) is a third kind beside a job's session and a session of the console's host. It works at the install's root, sees what a session of the host sees and writes none of it: the workspaces, the `codebases` folder and the scratch folder are read-only. Of the install it writes only its conversation and the records that the hooks themselves write, not the saved proposals, the lines of your word on a rule or the registry of heavy jobs, which only commands write. It has no folder for requests to you, and nothing is placed in a repository for it.

Two sessions of the console may run at once and write the same folders. Before the agent of one starts, the sandbox is checked to show in those folders what was meant. Where a folder changed while the sandbox was being built, the run fails before the agent starts, the session's events say which folder, and the message can be sent again. A question writes none of these folders, so this check does not run for it: a file of secrets that a session beside it moves at that moment is still denied to it by name.

A session of the console cannot rename or remove a repository, or a folder above what guards it or above a hidden file, that was there when its run began: each such folder is a mount of its own. A rename across the edge of such a folder is one between two mounts, which `mv` and most programs carry out by copying and `git mv` refuses. A sandbox is given at most 1,500 mounts, since a start takes longer with the square of their number: 0.7 seconds at 1,000 and 1.6 at 1,500 on the machine it was timed on. A repository takes about eleven, so some 130 are writable at once. Past the bound, folders under `codebases` that hold no repository are read-only for the run first, then repositories, the deepest first, and where even that is too many, the folder that holds them. The session's events say which.

Absent: everything else, the rest of your home included. Your own `~/.claude.json`, which holds your MCP servers, is not there either: the CLI starts with an empty file of state of its own.

Hidden: inside the folders a session can see, every file whose name is on the list of secrets files (env files of every name, private keys and key stores) reads as empty and cannot be written, moved or removed. The credential file of your model setting is never visible. A link with a listed name hides what it leads to, except a folder and what guides or runs every session: the engine, the system and the programs, the folders of the hosts, `.ai` apart from its scratch folder, and the files at the top of the install. A folder that can be entered and not listed is shown empty. A file with a listed name that the session makes itself, in a folder it may write, is its own. An entry you lifted with `withoutShipped` changes what your own sessions may read and does not show the file to a session Duncan starts. The search for these files runs at each start: about a quarter of a second once the disk cache is warm and about two seconds the first time, measured on one install of 52,000 files.

Over `assistant/hand-over/`, the folder of the tables of a [hand-over](hand-over.md), lies an empty folder that cannot be written, so a table written while the session runs is not seen either. Where the install has no such folder yet, it is made at the start, and it stays after the run, since taking it away would lift it from a session that is still running.

A benchmark run sees less than the other sessions. It gets its sign-in, its limit and its denials from the install, and it is not shown the install, a workspace, or the settings, hooks, plugins, skills and commands of the CLI's own folder in your home. So it cannot read the tasks with their answers, the records of earlier runs, your notes or the source of the repository a task was taken from. It sees the system and the programs, its own run directory, its own folder of records and transcripts, and read only the real folders its task links as dependencies. It keeps a registry of heavy jobs of its own in its temporary folder, since the shared one names the commands and folders of other jobs: a heavy job it starts is not counted outside, nor theirs by it. A run whose dependencies cannot be shown without more, such as a package folder with a link to the source of a sibling package, is refused with the path when the round is planned.

Environment: a session gets the path, the home, the language and its related settings, the time zone and the terminal from the process that starts it, then what its job adds, then what the host gives it for its sign-in. Nothing else is inherited, so a token another tool keeps in your shell never reaches a session. The sandbox adds one setting of its own, `NPM_CONFIG_UPDATE_NOTIFIER=false`: npm otherwise asks its registry for a newer version of itself on every run, and the door would refuse and name that host each time.

Reach: a sandbox has no network of its own. Its own loopback leads to one door that Duncan holds outside:
- On a key or a gateway the door is the key keeper. The session gets the address `http://127.0.0.1:4100` inside the sandbox and a pass. The keeper listens on a socket in a folder that only your user can enter, and nothing listens on a port of the machine for the session. What it passes on and what it refuses are as described in [`model-setting.md`](model-setting.md).
- On the subscription Duncan holds no sign-in, so there is no credential to keep. The door passes the session's own encrypted connection on, unread, to the vendor's hosts alone: `api.anthropic.com` and `platform.claude.com`, on port 443. Another host or another port is refused, and the session's result names it under `refusedHosts`.
- Any other address, a name lookup and the listeners of this machine fail. That holds too when the console is open to your home network ([`home-network.md`](home-network.md)): a session reaches no console, and the certificate and its key lie outside every folder a session is shown.

Every sandboxed session of the CLI is also told to turn off the traffic that is not needed (`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` and `ENABLE_CLAUDEAI_MCP_SERVERS=false`), so an optional service does not ask the door for a host that is not on its list.

What the install's own hooks write from inside, and what they cannot, is under [Duncan's records](#duncans-records) below.

**Grading is no session**, and runs inside all the same: the grader's command of a code task, the two runs of `benchmark-task-check`, and the reading of what a run changed and whether it committed. Each gets a sandbox of its own with no sign-in, no door, no install, no workspace, no registry of heavy jobs and no spending. It sees the system and its programs, the copy that is graded, the folders of packages the task links (read only) and a temporary folder that is its home. It has no network, and its environment is the short list a session gets, without the marks of a session. Where the sandbox cannot be built nothing is graded and nothing runs outside. A program that lies in your home folder is not there, apart from the folders node and git are installed in.

The copy that is graded is at most 2 GB, counting what files take or claim, and 200,000 files and folders, and is made within 120 seconds. Past one of these, or on a full disk, the run is recorded without a grade and the round goes on. The settings of a run are laid anew before each of its sessions, and the packages the task links before each command. [The page of the benchmarks](../../domains/it/benchmarks/README.md) says what a task's tests may use.

## A session with a reach

A session of the console that was started with a [reach](host-for-a-program.md#a-reach) is a fourth view, beside a job's, a session of the console's host and a question. It is shown:
- the system's programs, libraries and configuration, and the programs the session runs;
- of the engine its built program (`dist`), its packages (`node_modules`) and their description (`package.json`), by those paths alone, also where the engine is a checkout and its folder is the root;
- its own folder, `assistant/host/sessions/{id}/own`, its conversation and the folder where it asks you, writable, and the folder of your answers, read-only;
- the folders of its reach, read-only or writable as named. A folder that is only read inside a written one stays read-only.

Nothing else of the install is there: not the root and its files, not the workspaces as such, not your settings of the command line, not the machine's registry of heavy jobs (it keeps one of its own in its temporary folder). A written folder is under the guards of a session of the console: what such a session is shown read-only inside it, the reach is shown read-only too. Files of secrets are hidden as everywhere. Before each run the folders are judged again by their real paths.

The command line is given no settings source, so no settings, hooks, skills, agents or instruction files of any folder are read, its own memory is turned off, and the only MCP server is the one that asks you, which needs nothing of the install. Its read tool is allowed the folders of the reach and its own, and its tools that write and edit files its own, without a question. Every shell command of such a session is asked, by a rule of the run: the command line takes some commands by itself as only reading, and such a command can follow a link to a file the session is denied.

What this does not hold:
- A link the session leaves in its own folder is followed by whoever reads there from outside.
- On the subscription the sign-in file is in the session's view. The session is denied to read it by the command line's rules, which refuse its read tool and a shell command that names the file, and every other shell command waits for your answer. A command you allow can print it, such as `grep -R` over a folder that holds a link to it.
- What the session read goes to the service of the model, and whoever can write into a folder of its reach can give it words to read.
- A session without a reach reads the records of every session of the console, the own folders among them.
- A folder inside a written one that holds something read-only or a hidden file cannot be renamed or removed, and past 1,500 mounts no run starts where another session would have folders shown read-only.

`host-reach-walls.test.ts` tries each wall from inside, and `host-reach-real-cli.test.ts` the installed command line, when asked for with `DUNCAN_REAL_CLI_CHECK=1`.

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
- `install`: `full: this machine can build the sandbox, and the sessions Duncan starts run in it`, or `trial: ` with the reason, what a trial has and lacks, and what makes it full (see [A trial](#a-trial)).
- `machine`: `can build the sandbox: bubblewrap 0.9.0`, or `cannot build the sandbox: ` with the reason (not installed, not Linux, a version that is too old, or the kernel's refusal) and, on Linux where it is not installed, `Install bubblewrap with: sudo apt install bubblewrap`.
- `sessions`: `sandboxed`, or `would be refused: ` with the trial's sentence.

The dry run of `upgrade` carries the same part in its report, under `sandbox`, before the migrations and the notes; read `sandbox.finding` first. The part is always there, and `finding` is set only on a trial. Without a finding there is nothing to do.

## What a refusal looks like

Where the sandbox cannot be built, the install is a trial: the session is not started, and nothing is counted against the spending limit. The refusal is the rule `model-sandbox` and reads, on Linux:

```
This install is a trial of Duncan, since this machine cannot build the sandbox: <reason>. The workflow works here; what Duncan starts by itself, a model session, does not. The install becomes full once bubblewrap is installed. Install bubblewrap with: sudo apt install bubblewrap
```

On a system that is not Linux its last sentence is `An install becomes full on Linux with bubblewrap installed.` Where the bubblewrap installed is too old, the sentence names the version needed and says that `sudo apt install bubblewrap` brings the one the system's packages hold, so a system whose packages are older needs a newer release. Where bubblewrap is there and the kernel does not let an ordinary user build a sandbox, or the program does not say its version, the sentence names the program: the reason before it says what to put right.

In the night's report the job is skipped with the rule `model-sandbox`, the model work of the night ends there, and the free jobs still run. A benchmark round stops, names the runs not started and writes no record for them, so the plan can still run after bubblewrap is installed.

## A session that is cut

A timeout, a stop and the night's stop end everything inside the sandbox outright. The CLI is killed with no warning, so it cannot write the last lines of its transcript, run its end hooks, print its result line with the cost or remove its own temporary files, which go with the session's folder. A session ended that way has no printed cost, so the spending count records it at its cap. A command that cannot be started inside is counted at its cap as well. What the session had written before it was cut stays.

The session's folder lies under the system's lasting temporary folder, `/var/tmp`, in a folder named `duncan-session-` with numbers after it. It is removed when the session ends, or at the start of the next sandboxed session when the process that started it was killed or the system was restarted meanwhile. Folders named `duncan-session-` with no numbers after it, left by the version before, are not removed by Duncan and can be removed by hand.

## Duncan's records

A session that works in the install runs the install's hooks inside, and some of what they record is written. It can write `assistant/activity`, where the hooks log each turn, `assistant/self-improving/reminder-uses.jsonl`, the count of reminders said, and `assistant/rules/events.jsonl`, the record of what the rules guard refused, asked, said or could not judge and of the breaches found after a step and, in `assistant/rules/after` and `assistant/rules/called`, the guard's notes for the look after a shell step and the lists of the rules a step called past what one message can name, each read back only by its own step or session. Three more are written for the rules: `assistant/rules/slips`, what a message to you held that a rule forbids, until it is said to the session; `assistant/rules/proposals`, what an agent proposes to keep, which your yes alone puts in force; and `assistant/rules/notes.jsonl`, your word on a rule, such as that it was in the way (the rest of `assistant/rules/` stays read-only). The session-start hook asks the rules guard inside the sandbox whether it holds, with a step it must refuse, and that question leaves no line in the record. It cannot write, from any tool and by any route:
- the spending limit and its count (`spending-limit.yaml`, `assistant/models`);
- the known failures of the tests and what the tests passed (`assistant/tests`);
- the host's record and the index of its sessions (`assistant/host`), which a session of the host can read and write only through its own folder;
- the records of the reviews of a change and the tests their reviewers wrote (`assistant/reviews`), which the release build reads;
- the owner's settings for rules (`rules-settings.yaml`), which only the owner changes;
- the generated settings and hooks (`.claude`) and the engine;
- the graph's index, the rest of the loop's records, the metrics and the workspaces.

The settings' denials stay beside this as a second line. It costs two things: a session's start no longer refreshes the graph index, and the hook that sends an agent back to its failing tests remembers nothing from inside, so a second turn may run the tests again. Only a session whose working folder is the install itself has these hooks; a night job, a benchmark run and a session in a workspace or a codebase have none of the install's.

The registry of heavy jobs is seen and written by every sandboxed session except a benchmark run, a question, a session with a reach and a review with marks. A heavy job started inside is counted outside, in other sandboxes and in your own shell, and theirs by it. The price is that a session can read other jobs' command lines and folders there, and the last line each of them wrote, with what has the form of a secret hidden, and could make a job wait for nothing or let one start too soon. Duncan counts heavy jobs across the whole machine for the sake of its memory, and this is what that takes.

## A trial

An install is full or a trial, and the machine alone decides: full where it can build the sandbox (Linux, bubblewrap 0.8.0 or later, and a kernel that lets an ordinary user build one), a trial where it cannot. Nothing you or an agent write changes the answer, and no session runs outside the sandbox.

A trial has the workflow: specs, plans and tasks with their closes and checks, memory, conventions, knowledge, the console's pages, heavy jobs and the tests of a change, and the night's jobs that start no model.

A trial lacks everything Duncan starts by itself, a model session: a review, a benchmark, the recall check, the night's model jobs (the probe, a queued round and the memory compaction) and the console's sessions. It lacks `benchmark-task-check` too, which starts no model and runs a task's tests in the sandbox. Each is refused with the trial's sentence under [What a refusal looks like](#what-a-refusal-looks-like), and nothing is started.

Where it says so:
- `models-status`: `sandbox.install` begins `trial: `, and `sandbox.sessions` is `would be refused: ` with the sentence.
- The first run's setup: `setup` with the action `status` gives `install` in the same words, and the first act of `/start-here` says it once.
- The upgrade's report: `sandbox.finding` begins `This install is a trial: `, and it is the first line of what is left to you.
- The console's first page: one card in place of the form that starts a session, saying that the install is a trial and cannot start sessions, why, and what makes it full. The sessions already listed and those opened elsewhere are shown as before.
- Each refusal: the night's report, a benchmark round's `stopped`, the review, and a session of the console, which says `Not started` with the sentence.

To make the install full, install bubblewrap as under [Install bubblewrap and check that it works](#install-bubblewrap-and-check-that-it-works); `models-status` then says `full`. A system that is not Linux has no way to be full yet. On a Windows machine a full install is one made inside WSL, with bubblewrap installed there; one made in Git Bash is a trial.

Until 1.0.14 a file `session-sandbox.yaml` at the root could run sessions outside the sandbox; it is no longer read, and `models-status` and the upgrade's report say so while it is there, and leave it for you to remove.

## Git that Duncan runs by itself

Duncan runs git outside the sandbox for its own work: the night's picture of the repositories, the files a task's claim keeps, the tests of a change, the review's difference, the commits of a workspace's memory, the export of a benchmark and the fetch you ask housekeeping for. That git obeys your own git settings and no program a repository's own settings name.

- **Left out for every command:** the repository's watcher (`core.fsmonitor`), its hooks, programs for differences and texts, the check of signatures, and any look inside a repository that lies in it. No command reaches another repository, so nothing missing is fetched while git reads; the fetch you ask for reaches `file`, `git`, `http`, `https` and `ssh` addresses.
- **Left out before a command that touches files:** every filter the repository's settings bring, by name. Your filter of the same name stands in its place. Where the repository's settings hold a name Duncan does not know, your filters are not used there either, since a filter can read further programs from them. The names it knows are the ones git and common tools write by themselves: how the files are read, who commits, branches, remotes' addresses, submodules, pull, push, fetch and colours.
- **What that costs:** a file such a filter turns can read as changed when it was only touched.
- **Refused:** where the repository's settings name a filter or an unknown name, Duncan takes no code out of git, makes no commit and no put-back of the memory, and exports nothing for a benchmark. A fetch is refused where they name a program for the transport. A commit of the memory runs your own commit checks, and is refused where the repository names a folder of hooks of its own.
- **Not looked at:** a repository made while a session is running is one that session does not hold, so commands that touch its files wait until the session has ended. A close and a claim stay open with the reason, a turn's end says that the tests were not run, and the night's report says that the repository was not looked at.

To allow a program, write it into your own git settings, for that one repository with git's condition on the folder. In `~/.gitconfig`:

```
[includeIf "gitdir:/path/to/repository/"]
	path = ~/.gitconfig-repository
```

and in that file the settings with the values you want, such as `clean` and `smudge` under `[filter "name"]`. A refusal and the night's report name the repository and the settings, never their values, and give these lines. A program that lies in the repository can be changed by a session.

## What the sandbox does not cover

- A repository a session of the console creates during a run is guarded from the next run on; the session's events name it at the run's end.
- Repositories are found at any depth in the workspaces, `codebases` and `.ai/scratch`, by their `.git` or as bare ones. The search does not enter `node_modules` and follows no link, so what lies there or behind a link is not guarded.
- Files your own tools obey, such as `.mcp.json`, `CLAUDE.md`, `.husky` and the scripts of a package, are a session's ordinary work: read what it wrote in a codebase before you run it outside.
- An unfinished rebase a session left can hold a command that runs when you continue it.

- Sessions you open yourself, in your terminal or your editor. They run as before, with the settings' denials and the guard.
- The night's free jobs: commands that start no model session. They run as your user, as before.
- A filter on system calls, and the wall between several people on one machine.
- What a session sends to the model service in its own words, and the other things listed in [`secrets-and-checks.md`](secrets-and-checks.md) as staying open.

## Where the code is

The sandbox's rules, the description of what a session sees, are data in `mcp-server/src/sandbox/rules.ts`; bubblewrap applies them from `mcp-server/src/sandbox/bubblewrap.ts`, so another way of applying them could come later behind the same rules. A check with the installed CLI inside the sandbox, against a stand-in that spends nothing, runs when asked for with `DUNCAN_REAL_CLI_CHECK=1` (`sandbox-real-cli.test.ts`).
