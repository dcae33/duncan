# Rules that hold

A rule written in the memory is read by an agent and, on a long day, sometimes not followed. A checked rule is held by code instead: before an agent takes a step, a hook reads what the step would do and refuses it, saying what to do in its place, or stops it for your own yes. This guide says what a checked rule does, what you are asked and how it looks, how to turn a rule off, and what the checks do not hold off. The form of a rule and the two commands are in `mcp-server/TOOLS.md`, under Rules.

## What a checked rule does

Each rule is one file with its line, its level and its check. Two rules ship with the product and are on for everybody:

- `memory-needs-a-yes`: a workspace's memory, its rules among it, its profile and its learned conventions are written by no tool and no shell command of an agent. The commands that keep something there on your word (`apply-proposal`, `promote`, `retire`, and `workspace-init` and an upgrade, which write such files too) stop for your yes. The clean-up of the memory and the counting of uses go on as agreed.
- `git-is-the-persons`: a commit, a send, a merge, a rewrite of history, the deletion of a branch, a worktree, a stash or a tag, throwing away uncommitted work and a change of the remotes are refused to an agent, and so are the same ends reached with the GitHub command line (merging a pull request, a release, deleting a repository, a raw request that writes). Reading, fetch, a new branch or worktree, staging, stash and apply stay allowed.

A rule is held by what a command does, not by how it begins. `git -C repo commit`, `cd repo && git commit`, `bash -c "git commit"`, `/usr/bin/git commit`, an alias given on the line or kept in git's settings, and a command handed to `heavy-run` are the same commit. The words inside a message, a search or an echo are not.

A refusal reads like this:

```
Refused by the rule "git-is-the-persons": History, what is sent, ... (git -C codebases/orders-api commit -m "Add the export": makes a commit). Instead: Stage the change with git add and give the person the commit message to use; the person commits.
```

The agent does what it says and goes on with the rest of the task. A check that cannot judge a step, such as a program whose name is only known when the line runs, lets it through and records that it could not.

## What you are asked, and how it looks

Where a rule leaves a step to you, the hook asks the host for your yes. The question names the rule, then says exactly what would be done, whole: the text a proposal would keep and where, or a setting before and after. The question is put in the description of the shell step, which is what the terminal, the desktop app and the phone show beside the command. Nothing is remembered: a changed step is asked again, and your no is final for that step.

In a session where nobody can be asked, such as a run with no permission prompt, the step is refused, and the agent is told it waits for you and why. No mode lets such a step through unseen.

Seen on a phone, in a session of the desktop app in automatic mode: the question arrives, the session waits until it is answered, and the text is there to its last word. The host also shows the command as it was typed, so a change of the memory is followed by the fields that go with it. The text that is kept is the one the question names as whole.

## Turning a rule off

What you decide about rules on one install is in `rules-settings.yaml` at its root:

```yaml
off:
  - memory-needs-a-yes
```

A rule named under `off` holds nothing on this install, whatever workspace it came from; it changes nothing for anybody else, and an upgrade keeps the file. Each session's start says which rules are off, and which rule files could not be read, so nobody works under a rule that is off without being told. `rules-status` says the rest. A file that cannot be read turns nothing off, and a name that fits no rule is reported.

Change the file with the command, typed in your terminal:

```
./duncan rules-set '{"action":"off","rule":"memory-needs-a-yes"}'
./duncan rules-set '{"action":"on","rule":"memory-needs-a-yes"}'
```

It says the setting before and after, writes it and keeps every other line of the file. No agent writes the file by a tool or the shell, and that refusal is code and no rule, so it cannot itself be turned off. An agent may run `rules-set`: it then stops for your yes with the setting before and after, so you can decide from the phone. The sandbox and the protection of secrets are no rules and cannot be turned off here. On a host for several people, a session in the sandbox cannot write the root, so the file is the administrator's.

## What the checks do not hold off

A check stops a mistake, not a person or a program set on getting round it. What holds a session Duncan starts is the sandbox. Not held:

- a command that hides what it does: a program named in a variable, a script in another language that writes a file it builds the name of, an alias kept in the GitHub command line's own settings file (which is on the list of secrets files, so the hook does not read it);
- a program run outside the host: a cron job, your own terminal, an editor. A person who edits a file is not an agent and is not stopped;
- a host that runs no hooks. Gemini CLI, Cursor, Codex and GitHub Copilot read the rules as words in their init files, and nothing stops a step there. The table in `mcp-server/TOOLS.md` says what holds on each host.

The settings' own denials stay as a second line beside the hook.

## For people who work on the product

The product's checkout has no `instance.yaml`, so it reads as a legacy root, and its own `.claude/settings.json` runs the rules guard like any install. An agent working in the checkout is therefore refused a direct edit of `domains/it/conventions.md` and of `assistant/memory/` there, and a commit, as anywhere. Edit the base conventions by hand, or turn `memory-needs-a-yes` off for that checkout in its own `rules-settings.yaml`. The rules themselves are in `mcp-server/src/rules/`, the hook's entry in `.claude/hooks/rules-guard.sh` and `mcp-server/dist-hooks/rules-guard.mjs`, and the shipped rules in `domains/it/rules/`; the self-improving loop may change none of them.
