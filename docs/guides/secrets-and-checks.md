# Secrets and checks

Two things changed in how an agent works in the install: a task and a plan close only when their tests pass, and the files that hold secrets are out of reach of every session Duncan starts. This guide says what each does, what it leaves open, and how to read an answer.

## Checks when a task closes

`update-status` with `done` runs two checks from the root, in this order:

1. The task's `verify` command from the plan.
2. The tests of the change, through `tests-for` with `run`. A project with no folder under `codebases/` has only the verify, and a task with no verify and no change runs nothing. When nothing in the project's repositories changed since the task was claimed, the tests are not run and the answer says so; [Targeted tests](targeted-tests.md) says when git cannot tell.

Both must pass. If one fails, the task stays as it was, the command exits 1 and the answer holds a field `checks`: what ran, what passed, what failed with the command that runs it again, and the failing tests. The agent fixes them and asks again. If the runner cannot start for lack of memory, nothing is run and the task stays open; a task is never marked done unchecked.

### A failure the change did not cause

A failing test does not always come from the work. Duncan tells for itself: it runs the failing test once more, and a pass means the test is flaky. It then runs the test on the code the work started from, the last commit, taken out of git into a folder under `.ai/scratch/` and removed again, and a failure there too means the test was broken before the task. In either case the task closes, the answer names the test with its evidence under `checks.outside`, and the test is recorded in `assistant/tests/{project}/known-failures.json` so that the night report shows it and the next close does not run it again against the same commit. A test that fails only with the change keeps the task open, and so does any doubt: no starting commit, a test file the starting commit does not hold, a build that fails there, a failure that names no test.

The judgement speaks only of the files the first run tested. After the second run and after the run on the starting code it reads the repository's files again, and when a file was added, changed or removed in between it gives no verdict at all: nothing is recorded, the close stays open, and its answer names the files that changed (the first ten, with the count when there are more) and says to run the close again when the change is at rest. The files are listed under `checks.changedWhileRunning`. This holds for the close of a task, the close of a plan and the hook's check.

A check holds an entry of its own in the registry of heavy jobs from its first run to the end of its judgement, so two checks of one codebase never run side by side: the second stays open and says that the tests were not run because a check is already running there. The entry takes no memory and makes no heavy job wait.

Each entry of the record names the check that wrote it, in `door`: `task`, `plan` or `hook`. A whole run of a package that passes, on files that did not change while it ran, takes every entry of that package off the record, and its answer says on a line of its own that a whole run passed and which tests are no longer known failures. This is how a wrong entry leaves the record.

Agents cannot write the record: the generated settings deny it, and only the judgement and a passing whole run change it. Read it to see what is broken and fix it as a job of its own.

Git that these checks run obeys your own git settings and no program a repository's settings name. Where git was not run, the task stays open and the answer says why, with how to allow a setting ([`sandbox.md`](sandbox.md#git-that-duncan-runs-by-itself)).

## Checks when a plan closes

`complete` runs the whole suite of the project's codebase once, after every task is done, which is after the review and its fixes, and only for a plan that names files under `codebases/{project}/`. It does not run again when the files have not changed since the whole suite passed. Where the test map says `wholeSuite: at-night-and-release`, the close runs the tests of the plan's change in its place and says when the whole suite last passed (`docs/guides/targeted-tests.md`). A failure refuses the close and names the failing tests, those the picks had missed among them. A plan that changes no code, and one closed as superseded, close as before.

## Sent back by the host

On Claude Code, when a sub-agent that changed a file, or a session Duncan started, ends its turn, a hook runs the tests of the change and, if one fails with the change, sends the agent back with the failures. It does so once: the continuation the host flags ends the turn, so an agent that cannot fix a test does not loop. A session you opened yourself is never touched. The hook does not check a project while a heavy job, a check included, is running in its codebase: the agent may be waiting on a job of its own, or another session is at work there. The turn ends with a line that names the job's kind and folder, and the one send-back is not spent. A session Duncan started that writes nothing in its working folder, such as each session of the recall eval, is not checked at all. Gemini CLI and Cursor have no such hook; the checks at a task's and a plan's close hold for them all the same.

## Files that hold secrets

One list in the engine names them: env files of every name (`.env` and `.env.*`, examples included), private keys and key stores, the SSH, cloud, container and git credential folders of the home, the vendor's remote-control token, and the credential file your model setting names. The settings Duncan generates deny reading every one of them, for your own sessions and for every session Duncan starts: the night's, the benchmark's and the model setting's. The host applies the denial to its file tools, to its search and to the file commands it recognises, such as `cat`, `head` and `sed`. Inside the sandbox of a session Duncan starts, the files are hidden as well, as the section on what the sandbox closes says.

The list also holds a folder of the install itself: `assistant/hand-over/`, with the tables that turn the stand-ins of a [hand-over](hand-over.md) back into names. The settings deny reading and editing it, the guard on shell commands refuses a command that names it, and in the sandbox an empty folder lies over it.

To keep one off the list on your instance, put its entry in `withoutShipped` in `config.json`, written as the generator prints it:

```
{ "withoutShipped": ["permissions.deny: \"Read(//**/.env.*)\""] }
```

The generator and the upgrade name each denial left out, since it is kept and not endorsed.

### The guard on shell commands

The host's denial does not stop a program that opens a file itself, so a guard runs before every shell command and refuses one in which a word names a file of the list: directly, by a path, behind a pipe, as an argument or an option's value, as the target of a redirection, or in the text of an inline script. It guards the steps of Bash and of PowerShell alike, and on Windows it knows a file by a path with backslashes, with a drive letter or as Git Bash writes a drive. The refusal names the file and the command to use instead.

That command is `env-names`. It answers with the names an env file defines, and for a value that is an address its host, so a configuration can be checked without reading it:

```
node mcp-server/dist/cli.js env-names '{"project":"shop","file":"api/.env"}'
```

```
{ "project": "shop", "file": "api/.env", "names": [ { "name": "DATABASE_URL", "host": "db.example.com" }, { "name": "API_TOKEN" } ] }
```

It never prints a value, a password or a token, and it reads only files in the project's codebase.

## What the sandbox closes, and what stays open

The guard reads the text of a command and nothing more, so three routes were open to a session that is allowed to run a script:

- A script file that opens the secret itself, with the path inside it and not in the command. This was seen with the real host: asked, the host runs the script and its output holds the file.
- A name the shell puts together, such as a variable, a glob or a command substitution, since the guard sees the words before the shell expands them.
- A file reached through its folder, such as a change of directory into `~/.ssh` and then a file name that is not on the list.

For every session Duncan starts, the sandbox ([`sandbox.md`](sandbox.md)) closes all three. A file with a listed name inside a folder the session can see reads as empty and cannot be written, whatever opens it: a script, a name put together or a folder walked. The home's folders of secrets are not there at all, and the credential file of your model setting is never visible. The check with the installed CLI inside the sandbox, against a stand-in that spends nothing, saw each route refused. The guard and the denials stay as a second line.

The three routes are still open to a session you open yourself and to the night's free jobs, which the sandbox does not cover. No setting runs a session Duncan starts outside the sandbox: on a trial, where this machine cannot build it, the night's jobs that start a model are refused with the trial's sentence, and the ones that start none run.

What stays open inside the sandbox:

- What a session sends to the model service in its own words. A session that can read a file can put what it read into a message, and the service receives it. The sandbox decides what a session can read, not what it says.
- A flaw in the kernel. The sandbox is the kernel's own separation, and a flaw there could let a session out of it.
- The subscription's sign-in, within the session's own reach. The CLI renews its sign-in by writing its file, so on the subscription that file is laid in the sandbox for the session to read and write. A session of the console with a [reach](host-for-a-program.md#a-reach) is denied to read it by the command line's rules, which refuse its read tool and a shell command that names the file. Every other shell command of such a session waits for your answer, and a command you allow can print the file through a link without naming it.
- Whatever a session writes in its own folders: its working folder and the folders its job names. It may leave anything there.

Four smaller things, said plainly:

- On the subscription the door passes the connection on unread, so it cannot tell what is sent to the vendor's hosts or to which account there.
- A file with a listed name that is made while a session runs is not hidden from it. The search for such files runs when the session starts.
- A secrets file that also has a second name on the same disk (a hard link) is hidden under its listed name only.
- A file a package ships under a listed name, such as a test certificate, reads as empty inside.

### What a session writes of Duncan's own records

When a session works in the install, the hooks run inside and these records are written: `assistant/activity`, `assistant/self-improving/reminder-uses.jsonl`, `assistant/rules/events.jsonl`, and the rules guard's notes for the look after a shell step and lists of the rules a step called, in `assistant/rules/after` and `assistant/rules/called`, what a message held that a rule forbids, in `assistant/rules/slips`, the saved proposals, in `assistant/rules/proposals`, and your word on a rule, in `assistant/rules/notes.jsonl`. The records that say what an agent may do or what it has spent cannot be written from inside: the spending limit and its count, the known failures of the tests, the generated settings and hooks, the engine and the sandbox's own setting. Two things follow. A session's start no longer refreshes the graph index, and the hook that sends an agent back to its tests remembers nothing from inside.

The registry of heavy jobs is seen and written by every sandboxed session except a benchmark run, a question, a session with a reach and a review with marks. A session can read other jobs' command lines and folders there, and the last line each of them wrote, with what has the form of a secret hidden, and could make a job wait or let one start too soon. That is the price of counting heavy jobs across the whole machine. Where heavy-run ends a run whose Jest did not exit, a process a test left running that works too little to be counted, such as one that only sends a little each second, is ended with it.

A session's own folder is kept under the system's lasting temporary folder and removed when the session ends, or at the next session's start when its starter was killed.

### What the guard refuses that is harmless

The guard also refuses some commands that are harmless: a word that only ends like a key file in an inline script (`jq .a.key`), and the name `.env` in a command that edits `.gitignore`. Use the file tools for those.

What a session of the console leaves for you to run is yours to read first. The guard holds, in every repository there when a run starts, what git takes its hooks, settings and remotes from; a repository made in a run is guarded from the next one and named in the session's events. Files your tools obey, such as `.mcp.json`, `CLAUDE.md`, `.husky` and the scripts of a package, are not guarded, and an unfinished rebase is looked at before it is continued. [`sandbox.md`](sandbox.md) says how repositories are found and what a session cannot do there.
