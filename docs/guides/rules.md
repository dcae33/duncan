# Rules that hold

A rule written in the memory is read by an agent and, on a long day, sometimes not followed. Duncan gives each rule one of three levels, so that what code can hold is held by code, what matters only at one step is said at that step, and only what needs judgement all the time is carried by every session. This guide says what the levels are and how to choose one, what a session is given and when, what a session says when its rules do not hold and what to do then, what you are asked, how to give a rule in your own words, how to take apart one that nobody can check, how to move the rules you already have, how to see whether your rules are followed, how to turn one off, and what is still not held. The form of a rule and the commands are in `mcp-server/TOOLS.md`, under Rules.

## Three levels, and how to choose

Each rule is one file in a workspace's `memory/rules/`, with its line, its level and, for the first two, what holds it. The text below the head is your reason and the history; no session is given it.

- `checked`: held by code. Before an agent takes a step, a hook reads what the step would do and refuses it, saying what to do in its place, or stops it for your yes. Example: "No package is published from here", with a check on the command `npm publish`.
- `moment`: said when it applies. The same hook says the rule's line beside the step it speaks of, and only then. Example: "Every page keeps its keyboard order", said when a file `*.html` is changed.
- `always`: given to every session whole, with the host's own instructions. Example: "Answer in the language the person writes in."

To choose, take the strongest level that can hold the rule. If code can tell a step that breaks it, from the command or the file and its text, make it `checked`. If it matters only at a command, a kind of file, a step of the workflow or in one project, make it `moment`, and prefer a step or a file to words of a prompt, since words fire on a passing mention. Only a rule that needs judgement in every answer is `always`: every session carries it, so each one costs every session room.

## What a checked rule does

The rules of this level that ship with the product are on for everybody:

- `memory-needs-a-yes`: a workspace's memory, its rules among it, its profile and its learned conventions are written by no tool and no shell command of an agent. What an agent wants to keep there it saves first (`proposal-save`, and `rules-propose` for a rule), and `keep` then stops for your yes, as do `workspace-init` and an upgrade, which write such files too. The clean-up of the memory and the counting of uses go on as agreed.
- `git-is-the-persons`: a commit, a send, a merge, a rewrite of history, the deletion of a branch, a worktree, a stash or a tag, throwing away uncommitted work and a change of the remotes are refused to an agent, and so are the same ends reached with the GitHub command line (merging a pull request, a release, deleting a repository, a raw request that writes). Reading, fetch, a new branch or worktree, staging, stash and apply stay allowed.
- `plain-writing`: a file of text holds nothing a chat program left behind and no placeholder that was never filled in. Other signs of machine writing are shown to the agent when several stand together, and refuse nothing; [taking a rule apart](#taking-apart-a-rule-that-names-no-way-to-recognise-it) says why. `plain-writing-commits` refuses the same two in a commit message.

A rule is held by what a command does, not by how it begins. `git -C repo commit`, `cd repo && git commit`, `bash -c "git commit"`, `/usr/bin/git commit`, an alias given on the line or kept in git's settings, and a command handed to `heavy-run` are the same commit. The words inside a message, a search or an echo are not.

The same holds for Windows. A program is known by its name, so `git.exe` and `"C:\Program Files\Git\cmd\git.exe"` are git, also when they are started from WSL. What a line hands to `cmd /c`, to `powershell` or `pwsh`, encoded or not, or to `wsl` is judged as if it stood on the line itself. A step of Claude Code's PowerShell tool is read as a Bash step is: a commit inside a block or after `$answer =`, a file of the memory written with `Set-Content`, its alias or `>`, and a text given to `Invoke-Expression` are refused as they are in Bash. On Windows a file is the same file as `D:\duncan\notes.md`, as `/d/duncan/notes.md` and by its path from the folder of the step.

A rule of your own can also hold what an agent deletes, by where it leads: your records, the engine's folder, or anything outside Duncan. "Ask me before you delete something outside Duncan" is enough for the agent to propose it. Work in a codebase and temporary files stay free.

A refusal reads like this:

```
Refused by the rule "git-is-the-persons": History, what is sent, ... (git -C codebases/orders-api commit -m "Add the export": makes a commit). Instead: Stage the change with git add and give the person the commit message to use; the person commits.
```

The agent does what it says and goes on with the rest of the task. A check that cannot judge a step, such as a program whose name is only known when the line runs, lets it through and records that it could not. So does one that cannot read a PowerShell line, for example one with a quote that is never closed; what it does see on that line it still refuses.

A rule on the text of files is also looked at after a shell step. A script can write a file whose text the line does not show. For each file the line names, the hook counts the forbidden signs before the step and again after it; where there are more, the agent is told which rule, which sign and which file, and to put it right at once. Nothing is undone.

## What a session is given, and when

- At its start: every rule of the level `always`, of the product and of every mounted workspace, whole and with no limit of characters. Those that every session gets are in `.ai/rules.md` at the root, a sheet made from the rule files and never edited by hand; Claude Code's `CLAUDE.md` loads it by an import line, and the other hosts' init files tell them to read it first. It holds rules of workspaces that never leave the machine, so it stays on the machine: the ignore file leaves it out, and no export holds it.
- At its start, and to the main session alone: the rules always present that carry `for: main-session`. The main session is the one you talk to. It starts other agents, subagents, and they are given the sheet and not these. Use it for a rule on how the whole conversation is led, which an agent with one task does not need. The shipped `plain-writing-guide` is one: it names the guide on writing, and a subagent gets that guide only with a task that the plan marks as text work. The start of the session says these rules, and they have room for 4,000 characters; one that does not fit is named as missing.
- Beside a step: the rules of the level `moment` that the step calls, by its command, the file it reads or changes, its project or workspace, or the step of the workflow. A rule is said again only after half an hour, and a subagent hears it apart, since it has heard nothing.
- At a prompt: the rules called by words of the prompt.

The sheet is made again whenever a rule changes through Duncan: a rule kept or changed on your yes, a change of the owner's settings, a clean-up of the memory, a workspace made, mounted or unmounted. A rule file changed in an editor is found at the next start, which makes the sheet again and tells the session what changed. When more rules apply to one step than fit in one message, the session is given as many whole lines as fit, then the names of the rest with their files, and, past that, the command `rules-called` that lists them all. No rule that applies is left out without a word.

## What a session says at its start, and what to do

When all is well, only the rules for the main session alone. Otherwise, before anything else:

- "The checked rules hold nothing here: ..." with the reason: no settings, no hook in them, a script or a build missing, node not found, code that cannot be loaded, or the shipped rules off. The start asks the hook itself with a step it must refuse, so a hook that is silent for any reason is caught. "Nothing holds the rules in this session: ..." means the engine's own command could not run. Either way the agent tells you before any work. Do what the reason says, often a build of the engine or `gen-init-files` after an upgrade, then start a new session; `rules-status` says more.
- The rules that are off on this install, and the rule files that could not be read, by name. A file that cannot be read holds nothing until you mend it; `rules-status` gives the field and the reason.
- What changed in the sheet since the session read it: the lines added, changed and taken away. The session acts on them as they are now.
- The codebases that came since and were given the way to the rules, once, and the ones that could not be given it, with the reason.

`./duncan rules-status '{}'` gives the whole picture: every rule with its level and place, how many of each level from each place, each rule file counted once (in the sheet, for the main session alone, held, called at a moment, off, or unreadable, the six summing to the files), what each rule did and what that proposes, whether this host holds the rules, and where they reach: each codebase and each repository with the hook for commit messages.

## What you are asked, and how it looks

Where a rule leaves a step to you, the hook asks the host for your yes. The question names the rule, then says exactly what would be done, whole and in plain words: the text that would be kept and where, or a setting before and after. Of the command itself there is one short line at the end. The question is put in the description of the shell step, which is what the terminal, the desktop app and the phone show beside the command. Nothing is remembered: a changed step is asked again, and your no is final for that step.

In a session where nobody can be asked, such as a run with no permission prompt, the step is refused, and the agent is told it waits for you and why. No mode lets such a step through unseen.

Seen on a phone, in a session of the desktop app in automatic mode: the question arrives, the session waits until it is answered, and the text is there to its last word.

## Giving a rule in your own words

Say it in the conversation, as you would to a person: "never install a package with force, it broke the lock file twice last week". The agent writes it down as one rule, at the strongest level that can hold it, looks whether a rule says the same already, tries it on what was done on this machine in the past four weeks, and puts it before you. This is what you are then shown:

```
Keep a new rule no-forced-install in the workspace home.
The rule: Install packages without forcing.
How it holds: Checked by code: it refuses a run of npm install with --force.
What the agent is told to do instead: Run npm install and read what it says.
Why: Two forced installs broke the lock file last week. (given by operator on 2026-12-16)
Its file: workspaces/home/memory/rules/no-forced-install.md

Tried on this machine's sessions of the past 4 weeks, since 2026-11-18: 12 sessions, 840 steps, reads and prompts counted.
It would have refused 2 steps, in 2 sessions, by week from the oldest: 0, 0, 1, 1.
Each of them:
- 2026-12-14, Bash npm install: npm install with the option --force
- 2026-12-04, Bash npm install: npm install with the option --force

The command: duncan keep {"name":"rule-no-forced-install","mark":"3f0c...","approved":true} (in /home/you/duncan)
```

**One yes puts it in force**, from the very next step on, in the session you are in and in every other one. A rule always present is read by a session at its start, so the one you are in acts on it from the answer, and the others from their next start. After a no nothing is written. If the proposal changed between the question and your yes, nothing is kept either, and the agent has to show you the new text.

**Questions before the one that counts.** Where a session asks you for each shell step, the host also asks before the commands that only prepare a rule: `./duncan rules-propose` and `./duncan proposal-save`. They keep nothing. The question that keeps something is the one for `keep`, with the text above. The settings Duncan ships leave it so. If you do not want these questions, add one entry to `.claude/settings.local.json` at the root, which is your own file and is changed by no release:

```json
{ "permissions": { "allow": ["Bash(./duncan:*)"] } }
```

If that file has an `allow` list already, put `"Bash(./duncan:*)"` into it. The entry lets every command of the launcher run without a question from the host, and that is much: the launcher's command for heavy jobs starts any program it is given. Duncan's own guards hold as before: what they refuse stays refused, also inside a heavy job, and `keep` still stops for your yes.

Read these parts before you say yes:

- *How it holds.* If it says "Always present" and you think code could see it, say so: every session carries such a rule. Where the line reads as one that code could hold, the text gives the agent's reason why not.
- *The trial.* It says what the rule would have stopped or said in the past weeks, with the most recent cases. Where this install has no session of its own yet, the rule is tried on the sessions of this machine's other folders, and the first line says so: they show how you work, but not how you work here. Cases you would have wanted stopped speak for the rule. Cases you would have wanted let through say that it would be in your way: say no, and what it should let through. No case means only that nothing like it was done lately. Where the text says "Not tried on past sessions", it gives the reason; a session started from the console cannot see the records of the others.
- *Much like it is kept already.* The rule that is there, with its file. Most often you want that one changed.

A change of a rule comes the same way. Each part that changes is shown twice, a change that loosens the rule says so, and below it stands the trial of both versions:

```
Change the rule no-forced-install of the workspace home.
The rule: Install packages without forcing.
How it holds, until now: Checked by code: it refuses a run of npm install with --force.
How it holds, from now on: Checked by code: it asks you about a run of npm install with --force.
What the agent is told to do instead: Run npm install and read what it says.
Why: One old project needs it now and then. (given by operator on 2026-12-20)
This loosens it: what was refused is asked.
Its file: workspaces/home/memory/rules/no-forced-install.md
```

To let a rule go, say "I do not need that rule any more". You are shown it whole, and your yes takes its file away. Where the workspace is a repository and the file was committed, git still has it.

The rules the product ships are not changed this way; turn one off if it does not fit you.

## Taking apart a rule that names no way to recognise it

"Release notes must not read like an advertisement" is a fair rule, and no code can hold it as it stands: it does not say how to tell. An agent that only reads it has to guess, and guesses differently each time. So before such a rule gets a level it is taken apart. Say the rule as you mean it; the agent looks up how others recognise the thing, asks you for cases you have corrected, and proposes up to three parts:

- *What is always wrong.* A word, a phrase or a form that nobody would use on purpose there. This part is refused.
- *What means something only with others.* Each of these signs is ordinary alone. From a number on in one section of a text, the agent is shown them and reads the text again before it calls the work finished. This part refuses nothing.
- *What only a reader can judge.* It stays in the rule's line or its reason, in words.

Each part names where it comes from: a published finding with its address, or a correction of yours with its day. Here is the rule on release notes, taken apart:

```
Keep a new rule plain-release-notes in the workspace home.
The rule: Release notes say what changed for the reader and do not advertise.
How it holds: Checked by code: it refuses a text written to */release-notes/*.md that adds "game changer". From 3 of these together in one section of a text written to */release-notes/*.md, the agent is shown them and asked to read it again, and nothing is stopped: "exciting", "powerful", "effortless", "we are proud" and "!" (from 2 times on).
Source of what is refused: The correction of 2026-12-10
Source of the signs that count only together: The correction of 2026-12-10
Source of the signs that count only together: A guide to release notes, https://example.com/release-notes
Source of what is left to judgement: The correction of 2026-12-10
What the agent is told to do instead: Say what the reader can do now that they could not do before.
Why: The notes of the last release read like an advertisement. (given by operator on 2026-12-10)
Its file: workspaces/home/memory/rules/plain-release-notes.md

Tried on this machine's sessions of the past 4 weeks, since 2026-11-18: 12 sessions, 840 steps, reads and prompts counted.
It would have refused 0 steps.
The number from which its weak signs count, which refuse nothing, would have been reached at 2 steps that write a text, in 2 sessions, by week from the oldest: 0, 1, 0, 1. The agent is shown them then and asked to read the text again.
Each of them:
- 2026-12-08, Write docs/release-notes/2.4.md
- 2026-11-27, Edit docs/release-notes/2.3.md
Its signs were counted in your own words, 310 messages.
Nothing it would refuse stands in them.
Of the signs that count only together, "powerful" in 4 of your 310 messages, on 3 days, last on 2026-12-09. Their number was reached in none of them.
```

Read two things in it. The first is the number: a sign you would let pass alone belongs among those that count only together. The second is what it says of your own messages. A sign you write yourself is no sign of a machine's text, so if the rule would refuse one, the text says so first and advises to make it a weak sign or to leave it out. That is your choice. Your messages are counted on this machine, and no word of them is kept.

The shipped rule `plain-writing` was made this way, from a page of the English Wikipedia on the signs of machine writing and four studies. It refuses two forms, counts some seventy words and a few forms from three in a section on, and leaves the rest to the guide on writing, `domains/it/writing.md`, which gives each sign with its source. The long dash is one weak sign among them, and only from three times in a section on.

The forms the engine can recognise are a closed set, listed in `mcp-server/TOOLS.md` under "The named patterns".

## Moving the rules you have

A workspace that is older than 1.0.16 keeps its rules in other places: lines in `memory/CORE.md`, memory files that remind at certain words, learned conventions. They work as before, and nothing makes you move them. Moved into rules of their own, each can be held at the strongest level that fits, be counted, and be turned off by its name.

**The order matters:**

1. Take the release, 1.0.16 or later. An engine before it does not read the new files, so a rule moved earlier would hold nothing.
2. Start a new session. The one that was open still runs on what it read at its start.
3. Move the rules, one group at a time.
4. Should you ever go back to an engine before 1.0.16, take every group back first.

To begin, say "let us move the rules of this workspace". The agent sorts them and writes a plan: for each rule where it stands today, where it goes, and the group it is asked in. A rule in doubt is a group of its own. `./duncan rules-move-check` refuses a plan that leaves out a rule of `CORE.md` or a reminder, names one twice, or changes words without showing both versions. The workspace has to be a git repository, since each group is committed there.

Then, for each group:

- The agent saves it with `rules-move-save`, and you are asked with the group's whole text: each rule with its words, where it stands today, how it holds from now on, and both versions where the words change. A rule you do not need any more can go at this point: say so, and it stands in the text as one that nothing holds from now on. Its words stay in the report.
- Your yes moves the whole group or, if anything goes wrong, none of it. After a no nothing is written; say what should be different, and the agent changes the plan and asks again.
- What was not committed yet in the memory is committed first, by itself, so that nothing of yours is mixed in. The move is a commit of its own, with a report in the workspace's `reports/` that counts the rules before and after and says where each went. The count changes only where a rule was parted into several, where a note became a rule, where two said the same, or where you let one go, and the report says which.
- The rules hold from the next step on. A rule always present reaches the other sessions at their next start.

If something reads wrong later, say "take the group back" and its name. You are asked once more, and then the files of the group are as they were and its new rules are gone. Where a later group changed the same file, the later one comes back first; the answer names it. So to take everything back, begin with the group kept last.

A move that was stopped halfway, by a power cut for example, has lost no rule. Run the same `keep` again, or take the group back: either puts the files in order first.

Sometimes the answer is that the note of the stopped move was refused. The note is the file `assistant/rules/move-underway.json`, in which a move writes what each file was before it begins. Duncan puts back only what it can prove from the note, and refuses it when it cannot be read, names a file no move writes, names a text the last commit of the workspace does not hold, or names a workspace that is not mounted. Nothing was put back then, nothing was kept, and the note is still there. What to do is yours and not the agent's, which can neither change nor remove the note:

1. Open the note and see which move it speaks of.
2. If the move was yours, give each file it names the text it had before, then remove the note. The texts are in the note under `was`, and in the workspace's git history.
3. If you know of no such move, remove the note and look at who could have written it.
4. Have the command run again.

## Whether your rules are followed

Open the console and choose Rules, or go to its address `/rules`. The page shows every rule with what it did in the past four weeks, which rules are off, and what the figures propose. `./duncan rules-status '{}'` gives the same as data. Each rule has four figures:

- **Applied**: how often it spoke, whether it refused, asked, was said or was seen broken.
- **Said**: how often the agent was told it.
- **Broken**: how often it was not followed, told apart as seen by code and said by you.
- **In the way**: how often it refused one session three times or more within ten minutes, which says that its word on what to do instead did not help, and how often you said it was in the way.

A high figure under Applied is no fault: the rule does its work. Code does not see everything, and the page says what it cannot: whether an agent did what a rule said at its moment, and anything of a rule always present, which is why such a rule shows no figure there.

**Your word counts.** "That rule was in the way" or "you broke the rule on short answers" is enough: the agent writes down the rule, the day and the session, never your words, and asks you nothing. It changes no rule.

**What is proposed.** A rule broken twice in the four weeks after it was said is proposed for a stronger level, with the checks that could hold it, or named as one that code cannot hold. One that was in the way, and one that has not spoken in 90 days, are listed for a look. Nothing moves by itself: a change comes to you as a question like any other, and "I looked at it, leave it" takes a rule off the list until something new happens.

## A slip in the conversation

A rule on words or signs may name the conversation, such as "no long dash in what you write to me". A message cannot be taken back once you have read it, so it is not refused. At the end of the agent's turn its messages are looked at; a slip counts as broken on the page, and at your next prompt the agent is told what it was and what to do instead, once, before it answers. It does not write the message again.

## The check git makes of a commit message

The rules on commit messages hold for an agent on Claude Code. Git can hold them for every commit in a repository, whatever wrote it, yours included, if you put a hook there. Ask the agent for it and name the repository. You are shown which repository it is, its remotes, so that you see whether others share it, and what becomes of a hook it has already, and your yes puts it in. Nothing puts it anywhere by itself.

The hook lies in the repository's own folder of git, which is never sent, so nobody else gets it. It holds no rule, only where this install is. A hook that was there runs first, as before. When a message breaks a rule, git makes no commit and says which rule it was and what to do instead. If the install is not there any more, the commit goes through and one line says that nothing checked it. Git's own `--no-verify` passes it by.

To take it out again, ask for that and say yes: the hook that was there before is put back as it was. A repository that keeps its hooks in a folder it shares, or outside itself, is given none, and you are told why.

## A session belongs at the root

Start every session at Duncan's root, and say there which project you mean. A session started in a codebase by mistake is told so and tells you before any work. So that it is not without your rules until you do, every codebase has two small files that lead to the root, `CLAUDE.local.md` and `.claude/settings.local.json`. With them such a session is given the rules always present, the hooks hold it and say the rules as at the root, and what they record goes to the root.

You are asked nothing for them. An install and an upgrade lay them, and the start of a session at the root gives them to a codebase that came since and names it once. They are for this machine: git is told to leave them out, in a list it never sends, and what you have in these files yourself stays. They hold no rule's line.

Claude Code may ask at a terminal in a codebase whether to load files from outside the folder. That question is its own and comes from the root's `CLAUDE.md`. Both answers are fine: after a no the rules reach the session by its hook.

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

It says the setting before and after, writes it and keeps every other line of the file. No agent writes the file by a tool or the shell, and that refusal is code and no rule, so it cannot itself be turned off. An agent may propose the change: you are shown the setting before and after and it is made on your yes, so you can decide from the phone. The sandbox and the protection of secrets are no rules and cannot be turned off here. On a host for several people, a session in the sandbox cannot write the root, so the file is the administrator's.

## What is not held

A check stops a mistake, not a person or a program set on getting round it. What holds a session Duncan starts is the sandbox. Not held:

- a codebase that could not be given the two files that lead to the root: its repository tracks one of them, or one is a link or cannot be read. It is named at each start. A session there has none of the rules, and so has one started in a folder of the machine that is no codebase of this root;
- a session started in a repository that lies inside a codebase, such as a submodule: it reads the word on where to start and has none of the hooks;
- the root's permission denials, such as the one on reading a file with secrets, in a session started in a codebase: the hook still guards its shell steps there, and opening such a file by itself is not refused;
- weak signs in a text that a script wrote and the line did not name;
- what would be said beside a step that waits for your yes, weak signs and rules of the level `moment` alike: the question stands alone there;
- your words outside the records of Claude Code on this machine, such as mails and documents, and what you type in Duncan's own console: the count of signs in your own messages knows nothing of them;
- a rule always present that you keep in a session of the console: it is kept, and reaches the sheet at the next start of a session outside the console, since the sandbox does not let that session write the sheet;
- a rule that is only said: code does not see whether the agent did what it says. Such a breach is counted only when you say so;
- a message in the middle of a turn: a slip is seen when the turn ends. A turn you interrupt does not end for the host, so its messages are not looked at, and neither is a subagent's report, which goes to an agent;
- the rules and the hooks from inside the console's sandbox where they need the whole machine: a rule proposed there is not tried on past sessions, and the hook for commit messages is put in from a session at the terminal or the desktop app;
- a file a script writes without the line naming it: the look after a shell step counts only the files the line names;
- the look after a shell step that failed: the host may send no event for it, so a script that wrote and then failed is not looked at;
- a command that hides what it does: a program or a path that is only known when the line runs, a script in another language that writes a file it builds the name of, an alias kept in the GitHub command line's own settings file (which is on the list of secrets files, so the hook does not read it);
- what another program does by itself: a script file, a deletion made in another language, a make target or a release tool that commits, a command sent to another machine or a container, an archive unpacked or a patch applied over the folder that holds the memory;
- the note of a move under way, where it is written past the guard. The guard holds an agent's tools and shell commands on a host that runs its hook. A note can still be written some other way: by a person, by a program an agent starts whose writes the guard cannot read, or on a host that runs no hooks. Against such a note the check proves only that each text is what the workspace's HEAD holds for that file at that moment, and whoever can also move HEAD (a branch made or moved, `symbolic-ref`, a write into the `.git` folder) chooses which commit that is. So outside the guard a forged note can still set a file of a move to the text of a commit HEAD is made to name, and lose an edit that was not committed;
- Claude Code on Windows without Git for Windows: its hooks need bash, so nothing checks a step there;
- a program run outside the host: a cron job, your own terminal, an editor. A person who edits a file is not an agent and is not stopped;
- a host that runs no hooks. Gemini CLI, Cursor, Codex and GitHub Copilot read the sheet and the rules as words in their init files; nothing checks a step there, no rule is said at its moment, and the two files in a codebase do nothing for them. The hook for commit messages holds there too, since git runs it. The table in `mcp-server/TOOLS.md` says what holds on each host.

The settings' own denials stay as a second line beside the hook. They name Bash commands alone. On Windows with Git Bash, Claude Code leaves its PowerShell tool off while a settings file denies a Bash command, unless you turn it on yourself with a permission entry for PowerShell or its own switch. Duncan ships no such entry. Where you turn the tool on, the hooks hold its steps and the denials do not.

Three places outside the memory are guarded with it, since Duncan trusts what they hold: the note of a move under way (`assistant/rules/move-underway.json`), the saved proposals (`assistant/rules/proposals/`) and the records of the tests (`assistant/tests/`). Only Duncan's own commands write them. An agent's write there is refused and you are not asked. An agent may read them, but a script that reads one of them by its path is refused, as for the memory, because the guard cannot see that it only reads. The files as they were when a task was claimed are named in the project's state, which lies outside this guard.

## For people who work on the product

The product's checkout has no `instance.yaml`, so it reads as a legacy root, and its own `.claude/settings.json` runs the rules guard like any install. An agent working in the checkout is therefore refused a direct edit of `domains/it/conventions.md` and of `assistant/memory/` there, and a commit, as anywhere. Edit the base conventions by hand, or turn `memory-needs-a-yes` off for that checkout in its own `rules-settings.yaml`. The rules themselves are in `mcp-server/src/rules/`, the hooks' entries in `.claude/hooks/rules-guard.sh`, `.claude/hooks/rules-after.sh` and `.claude/hooks/rules-turn.sh` with `mcp-server/dist-hooks/`, and the shipped rules in `domains/it/rules/`; the self-improving loop may change none of them.
