# Rules that hold

A rule written in the memory is read by an agent and, on a long day, sometimes not followed. Duncan gives each rule one of three levels, so that what code can hold is held by code, what matters only at one step is said at that step, and only what needs judgement all the time is carried by every session. This guide says what the levels are and how to choose one, what a session is given and when, what a session says when its rules do not hold and what to do then, what you are asked, how to turn a rule off, and what is still not held. The form of a rule and the commands are in `mcp-server/TOOLS.md`, under Rules.

## Three levels, and how to choose

Each rule is one file in a workspace's `memory/rules/`, with its line, its level and, for the first two, what holds it. The text below the head is your reason and the history; no session is given it.

- `checked`: held by code. Before an agent takes a step, a hook reads what the step would do and refuses it, saying what to do in its place, or stops it for your yes. Example: "No package is published from here", with a check on the command `npm publish`.
- `moment`: said when it applies. The same hook says the rule's line beside the step it speaks of, and only then. Example: "Every page keeps its keyboard order", said when a file `*.html` is changed.
- `always`: given to every session whole, with the host's own instructions. Example: "Answer in the language the person writes in."

To choose, take the strongest level that can hold the rule. If code can tell a step that breaks it, from the command or the file and its text, make it `checked`. If it matters only at a command, a kind of file, a step of the workflow or in one project, make it `moment`, and prefer a step or a file to words of a prompt, since words fire on a passing mention. Only a rule that needs judgement in every answer is `always`: every session carries it, so each one costs every session room.

## What a checked rule does

Two rules ship with the product and are on for everybody:

- `memory-needs-a-yes`: a workspace's memory, its rules among it, its profile and its learned conventions are written by no tool and no shell command of an agent. The commands that keep something there on your word (`apply-proposal`, `promote`, `retire`, and `workspace-init` and an upgrade, which write such files too) stop for your yes. The clean-up of the memory and the counting of uses go on as agreed.
- `git-is-the-persons`: a commit, a send, a merge, a rewrite of history, the deletion of a branch, a worktree, a stash or a tag, throwing away uncommitted work and a change of the remotes are refused to an agent, and so are the same ends reached with the GitHub command line (merging a pull request, a release, deleting a repository, a raw request that writes). Reading, fetch, a new branch or worktree, staging, stash and apply stay allowed.

A rule is held by what a command does, not by how it begins. `git -C repo commit`, `cd repo && git commit`, `bash -c "git commit"`, `/usr/bin/git commit`, an alias given on the line or kept in git's settings, and a command handed to `heavy-run` are the same commit. The words inside a message, a search or an echo are not.

A refusal reads like this:

```
Refused by the rule "git-is-the-persons": History, what is sent, ... (git -C codebases/orders-api commit -m "Add the export": makes a commit). Instead: Stage the change with git add and give the person the commit message to use; the person commits.
```

The agent does what it says and goes on with the rest of the task. A check that cannot judge a step, such as a program whose name is only known when the line runs, lets it through and records that it could not.

A rule on the text of files is also looked at after a shell step. A script can write a file whose text the line does not show. For each file the line names, the hook counts the forbidden signs before the step and again after it; where there are more, the agent is told which rule, which sign and which file, and to put it right at once. Nothing is undone.

## What a session is given, and when

- At its start: every rule of the level `always`, of the product and of every mounted workspace, whole and with no limit of characters. They are in `.ai/rules.md` at the root, a sheet made from the rule files and never edited by hand; Claude Code's `CLAUDE.md` loads it by an import line, and the other hosts' init files tell them to read it first. It holds rules of workspaces that never leave the machine, so it stays on the machine: the ignore file leaves it out, and no export holds it.
- Beside a step: the rules of the level `moment` that the step calls, by its command, the file it reads or changes, its project or workspace, or the step of the workflow. A rule is said again only after half an hour, and a subagent hears it apart, since it has heard nothing.
- At a prompt: the rules called by words of the prompt.

The sheet is made again whenever a rule changes through Duncan: a change of the owner's settings, a clean-up of the memory, a workspace made, mounted or unmounted. A rule file changed in an editor is found at the next start, which makes the sheet again and tells the session what changed. When more rules apply to one step than fit in one message, the session is given as many whole lines as fit, then the names of the rest with their files, and, past that, the command `rules-called` that lists them all. No rule that applies is left out without a word.

## What a session says at its start, and what to do

Nothing, when all is well. Otherwise, before anything else:

- "The checked rules hold nothing here: ..." with the reason: no settings, no hook in them, a script or a build missing, node not found, code that cannot be loaded, or the shipped rules off. The start asks the hook itself with a step it must refuse, so a hook that is silent for any reason is caught. "Nothing holds the rules in this session: ..." means the engine's own command could not run. Either way the agent tells you before any work. Do what the reason says, often a build of the engine or `gen-init-files` after an upgrade, then start a new session; `rules-status` says more.
- The rules that are off on this install, and the rule files that could not be read, by name. A file that cannot be read holds nothing until you mend it; `rules-status` gives the field and the reason.
- What changed in the sheet since the session read it: the lines added, changed and taken away. The session acts on them as they are now.

`./duncan rules-status '{}'` gives the whole picture: every rule with its level and place, how many of each level from each place, each rule file counted once (in the sheet, held, called at a moment, off, or unreadable, the five summing to the files), how often each rule refused, asked, was said, was broken or could not judge, and whether this host holds the rules.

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

A rule named under `off` holds nothing on this install, whatever workspace it came from, and is left out of the sheet; it changes nothing for anybody else, and an upgrade keeps the file. Each session's start says which rules are off. A file that cannot be read turns nothing off, and a name that fits no rule is reported.

Change the file with the command, typed in your terminal:

```
./duncan rules-set '{"action":"off","rule":"memory-needs-a-yes"}'
./duncan rules-set '{"action":"on","rule":"memory-needs-a-yes"}'
```

It says the setting before and after, writes it and keeps every other line of the file. No agent writes the file by a tool or the shell, and that refusal is code and no rule, so it cannot itself be turned off. An agent may run `rules-set`: it then stops for your yes with the setting before and after, so you can decide from the phone. The sandbox and the protection of secrets are no rules and cannot be turned off here. On a host for several people, a session in the sandbox cannot write the root, so the file is the administrator's.

## What is not held

A check stops a mistake, not a person or a program set on getting round it. What holds a session Duncan starts is the sandbox. Not held:

- a session started in a folder below the root, such as a codebase: it gets none of the root's instructions, the rules among them, and no hook of the root runs there. Start sessions at the root;
- a file a script writes without the line naming it: the look after a shell step counts only the files the line names;
- the look after a shell step that failed: the host may send no event for it, so a script that wrote and then failed is not looked at;
- a command that hides what it does: a program named in a variable, a script in another language that writes a file it builds the name of, an alias kept in the GitHub command line's own settings file (which is on the list of secrets files, so the hook does not read it);
- a program run outside the host: a cron job, your own terminal, an editor. A person who edits a file is not an agent and is not stopped;
- a host that runs no hooks. Gemini CLI, Cursor, Codex and GitHub Copilot read the sheet and the rules as words in their init files; nothing checks a step there and no rule is said at its moment. The table in `mcp-server/TOOLS.md` says what holds on each host.

The settings' own denials stay as a second line beside the hook.

## For people who work on the product

The product's checkout has no `instance.yaml`, so it reads as a legacy root, and its own `.claude/settings.json` runs the rules guard like any install. An agent working in the checkout is therefore refused a direct edit of `domains/it/conventions.md` and of `assistant/memory/` there, and a commit, as anywhere. Edit the base conventions by hand, or turn `memory-needs-a-yes` off for that checkout in its own `rules-settings.yaml`. The rules themselves are in `mcp-server/src/rules/`, the hooks' entries in `.claude/hooks/rules-guard.sh` and `.claude/hooks/rules-after.sh` with `mcp-server/dist-hooks/`, and the shipped rules in `domains/it/rules/`; the self-improving loop may change none of them.
