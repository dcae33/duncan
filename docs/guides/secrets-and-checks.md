# Secrets and checks

Two things changed in how an agent works in the install: a task and a plan close only when their tests pass, and the files that hold secrets are out of reach of every session. This guide says what each does, what it leaves open, and how to read an answer.

## Checks when a task closes

`update-status` with `done` runs two checks from the root, in this order:

1. The task's `verify` command from the plan.
2. The tests of the change, through `tests-for` with `run`. A project with no folder under `codebases/` has only the verify, and a task with no verify and no change runs nothing.

Both must pass. If one fails, the task stays as it was, the command exits 1 and the answer holds a field `checks`: what ran, what passed, what failed with the command that runs it again, and the failing tests. The agent fixes them and asks again. If the runner cannot start for lack of memory, nothing is run and the task stays open; a task is never marked done unchecked.

### A failure the change did not cause

A failing test does not always come from the work. Duncan tells for itself: it runs the failing test once more, and a pass means the test is flaky. It then runs the test on the code the work started from, the last commit, taken out of git into a folder under `.ai/scratch/` and removed again, and a failure there too means the test was broken before the task. In either case the task closes, the answer names the test with its evidence under `checks.outside`, and the test is recorded in `assistant/tests/{project}/known-failures.json` so that the night report shows it and the next close does not run it again against the same commit. A test that fails only with the change keeps the task open, and so does any doubt: no starting commit, a test file the starting commit does not hold, a build that fails there, a failure that names no test.

Agents cannot write the record: the generated settings deny it, and only the judgement writes it. Read it to see what is broken and fix it as a job of its own.

## Checks when a plan closes

`complete` runs the whole suite of the project's codebase once, after every task is done, which is after the review and its fixes, and only for a plan that names files under `codebases/{project}/`. It does not run again when the files have not changed since the whole suite passed. A failure refuses the close and names the failing tests, those the picks had missed among them. A plan that changes no code, and one closed as superseded, close as before.

## Sent back by the host

On Claude Code, when a sub-agent that changed a file, or a session Duncan started, ends its turn, a hook runs the tests of the change and, if one fails with the change, sends the agent back with the failures. It does so once: the continuation the host flags ends the turn, so an agent that cannot fix a test does not loop. A session you opened yourself is never touched. Gemini CLI and Cursor have no such hook; the checks at a task's and a plan's close hold for them all the same.

## Files that hold secrets

One list in the engine names them: env files of every name (`.env` and `.env.*`, examples included), private keys and key stores, the SSH, cloud, container and git credential folders of the home, the vendor's remote-control token, and the credential file your model setting names. The settings Duncan generates deny reading every one of them, for your own sessions and for every session Duncan starts: the night's, the benchmark's and the model setting's. The host applies the denial to its file tools, to its search and to the file commands it recognises, such as `cat`, `head` and `sed`.

To keep one off the list on your instance, put its entry in `withoutShipped` in `config.json`, written as the generator prints it:

```
{ "withoutShipped": ["permissions.deny: \"Read(//**/.env.*)\""] }
```

The generator and the upgrade name each denial left out, since it is kept and not endorsed.

### The guard on shell commands

The host's denial does not stop a program that opens a file itself, so a guard runs before every shell command and refuses one in which a word names a file of the list: directly, by a path, behind a pipe, as an argument or an option's value, as the target of a redirection, or in the text of an inline script. The refusal names the file and the command to use instead.

That command is `env-names`. It answers with the names an env file defines, and for a value that is an address its host, so a configuration can be checked without reading it:

```
node mcp-server/dist/cli.js env-names '{"project":"shop","file":"api/.env"}'
```

```
{ "project": "shop", "file": "api/.env", "names": [ { "name": "DATABASE_URL", "host": "db.example.com" }, { "name": "API_TOKEN" } ] }
```

It never prints a value, a password or a token, and it reads only files in the project's codebase.

## What waits for the sandbox

The guard reads the text of a command and nothing more. These stay open until the sandbox of a later release closes them, and a session that is allowed to run a script can reach a secret through them:

- A script file that opens the secret itself, with the path inside it and not in the command. This was seen with the real host: asked, the host runs the script and its output holds the file.
- A name the shell puts together, such as a variable, a glob or a command substitution, since the guard sees the words before the shell expands them.
- A file reached through its folder, such as a change of directory into `~/.ssh` and then a file name that is not on the list.

The guard also refuses some commands that are harmless: a word that only ends like a key file in an inline script (`jq .a.key`), and the name `.env` in a command that edits `.gitignore`. Use the file tools for those.
