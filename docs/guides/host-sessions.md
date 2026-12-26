# Agent sessions from the console

The console, `serve`, can start agent sessions, show them as they work, ask you before a step they want to take, put their questions to you and stop them. You do it from your own browser, on your own machine. A session keeps going when you close the tab, and it waits for you when it needs an answer. This guide says how to open the console, how to start and answer a session, how to ask a question that changes nothing, which model it runs on, what its page shows while a run goes, what a session of the console is and what it may write, what happens when the console stops, what it costs, what the guard protects against and what it does not, and how these sessions live beside the sessions of the vendor's own apps. The sandbox these sessions run in is described in [`sandbox.md`](sandbox.md). A script of your own can run these sessions in your place, as [`host-for-a-program.md`](host-for-a-program.md) says. The reference is the section on `serve` in `mcp-server/TOOLS.md`.

## Open the console

Start it yourself, from the install, in a terminal of your own that you leave open. An agent asked to open the console gives you this command and the address, and does not start it: the link the console prints is for your eyes, and what an agent sees is kept on disk.

```
node mcp-server/dist/cli.js serve '{}'
```

In an install the launcher does the same: `./duncan serve '{}'`. The port is 7317 unless you pass `{"port": 7400}`. The console listens on this machine only, at `http://127.0.0.1:{port}`, unless you set `hostNetwork` to open it to your home network: then there is one encrypted address for every device, a device is paired with a code and no link is printed, as [`home-network.md`](home-network.md) says. What this guide says of the link and of `127.0.0.1` holds without that setting.

It prints the address and then a link, once:

```
companion server on http://127.0.0.1:7317 (localhost only), Ctrl-C to stop
Open this link in your browser to let that browser change things here. It opens once, and it is printed only now:
http://127.0.0.1:7317/open?secret=...
```

Open the link in your browser. It opens once. The browser shows a page for a moment and goes on to the first page, and the link is left neither in the address bar nor in the history. From then on that browser holds two things: a cookie, which the browser keeps for 30 days, and a second value, which it keeps for the console's own address with its port. That browser is yours: whatever changes something here, a button that starts a session or answers one, asks for both. A browser without them can read the pages and cannot change anything. A button it presses shows this sentence under the form: "This browser is not the one the host was opened in: open the link the host printed in its terminal."

The buttons need the pages' scripts. A browser with scripts off is told so on the link's page, and has used the link up: turn scripts on and start the console again.

The link is printed once and is kept nowhere: not in a file, not in a record, not in the environment of a session. A link opened a second time opens nothing and says so: "This link was opened already and opens nothing again: start the host again in your terminal for a new link." So a link read later, from a terminal's scrollback or from what an agent saw, opens nothing. A link with a wrong secret is refused and does not use the real one up.

If you lose the link, or the browser has lost its cookie or its second value, or you want to use another browser, stop the console with Ctrl-C and start it again. A console that is started again makes a new link, and the old cookie and value no longer work. So a page you bookmarked and opened after a restart shows its pages and refuses its buttons until you open the new link once. Ctrl-C ends the runs that were going: those sessions show as "Interrupted", and go on at a click, as the section on the console stopping says.

One console runs per install. A second `serve` in the same install starts nothing and says where the first one is, with exit code 78. Another install can run its own console on another port.

Two people each have an install, in an account of the operating system of their own: [Two people on one machine](home-network.md#two-people-on-one-machine) has the steps. With `hostPerson` in `config.json`, a name of the person's choice, every page says `Host of` and that name.

The static pages that the `dashboard` command writes show no sessions.

## Start a session

The first page lists the sessions, and under them is the form "Ask, or start a session". For a session, pick a project, or "No project", leave the model as it is or pick another, write what you want in your own words and press "Start". Starting a session needs the page's script, which the page runs by itself. The button stays disabled until it has loaded. The first page follows its list by itself: every few seconds it asks the console which sessions there are and in which state, and when that has changed it loads again. It does not load again while you have written something in the form, while the form is being sent, or while the tab is hidden. A session's last line is shown as its words, without the marks of a link, strong words or code. Where the form is, the page says when this browser holds no second value of the pass: that it cannot change things here yet, and that the link the console printed in its terminal makes it able to. The line goes when the browser holds the value. On a trial the form is not there: one card in its place says that the install is a trial and cannot start sessions, why, and what makes it full.

Where the console sees that no session could start, the card "No session can start yet" stands in place of the form and says what is missing and what to do, and a start is refused with the same words. It does so for a sign-in, a key or a spending limit that is not there, a model setting that cannot be used, sessions on hold, and a vendor's command line that is not on the console's path. A sign-in that has run out is not seen: the session starts and ends as "Failed".

A session you start with a project is told that the work is in that project. A session with none works at the install's root and finds its own way.

If the session cannot start, it is still in the list, as "Not started", with the reason in the starter's own words. The spending limit, the sign-in and, on a trial, the trial's sentence are the usual ones. Your message stays, and it is sent again with the next message you send to that session.

## Ask a question

Beside starting a session you can ask a question. Write it in the same box and press "Ask". It is answered from your own files and from what the model knows, and nothing is put to you to allow. Ask when you want to know something. Start a session when something is to be done. A question takes your words and nothing else: it has no project, and it runs on the class of a session with no project.

It reads all of the install's folders: the workspaces, wherever they lie, the `codebases` folder, the scratch folder and the rest of the install, and no other file of the machine. The command line is allowed to read by those folders, so a file elsewhere would have to be asked about, which is refused at once; the command line's own sign-in file is denied to it by name, by its path, by its real path and through a link. What it reads goes to the vendor of the model, as in a session. Files of secrets read as empty, as in a session. It has no web, no shell and no way to change a file, and a hook of the install that would ask you is refused at once. Before your first words the console tells the agent this, so that it says when a session is needed.

It is held to reading twice. For your workspaces, your `codebases` folder and the scratch folder either alone would hold:
- the [sandbox](sandbox.md) shows it your folders read-only;
- the command line is given only the tools that read files, find files and search in them (`Read`, `Glob`, `Grep`), with nobody to ask.

Two things the sandbox leaves writable, as for a session, are held by the tools alone: the command line's sign-in file on a subscription, which the command line has to read and renew and which therefore lies in the sandbox, and the records that the install's hooks write.

On a phone, the page of a question that is answered opens on the answer.

What you send on its page under "Ask on" is a question too, and a question never becomes a session. It takes a place in the line with the sessions and counts against the same number at once, and its cost counts against the spending limit. In the list it says "Question". A console of an earlier release does not list it.

Something is written all the same, by the console and by the install's hooks, and nothing of it in your workspaces, your codebases or your scratch folder:
- `assistant/host/sessions`: its record, its conversation and what its runs printed;
- `assistant/models/spending`: the count of its cost;
- `assistant/activity`: the hooks' log of activity;
- `assistant/self-improving/reminder-uses.jsonl`: the count of the memory reminders said;
- `assistant/rules/after`, `assistant/rules/called`, `assistant/rules/slips` and `assistant/rules/events.jsonl`: what the hooks of the rules note;
- `assistant/models/hold.json`: only where a run shows another sign-in than the setting's, after which no session starts until the models are set up again.
- `assistant/hand-over`: only the folder itself, empty, where the install has none yet. It is made so that no session, and no question, can look into it later.

Outside the install, on a subscription the command line may renew its own sign-in file, as in a session.

## The model a session runs on

The field "Model" of the form offers the classes of the install's model setting, light, standard and frontier, each with the name the install gives it, such as "Standard (sonnet)". Standard is selected, unless the install or the project has a default of its own. When you pick a project, the form selects that project's default. A class you picked yourself stays when you change the project. A session keeps its class for all its runs: the class cannot be changed after the start.

An install that sets nothing runs a new session on the standard class. Before this version a session of the console named no model, and the command line chose its own default.

The top of a session's page says the class and the model the command line reported when the run began, such as "Class: standard. Model reported: sonnet.", so you can see when what ran is not what was asked. Until the first run has reported, it says "No model reported yet." A session started before this version has no class: its runs name no model, as before, and its page says "No class was chosen."

Two settings in `config.json` at the root, beside `hostSessionsAtOnce`, give the defaults:
- `hostSessionClass` is the class of the console's sessions of every project, standard when it is not set;
- `hostProjectClasses` gives single projects a class of their own by name, such as `{"billing": "light"}`. A project the install does not hold is left alone, since its workspace may be mounted again.

A class picked in the form comes before the project's default, and the project's default before the install's. A value that is none of the classes stops the console from starting and says which entry is wrong. The reference has the details.

## What a session of the console is

It is a session opened at the root of the install, as one you open by hand would be. It has the install's memory, rules and hooks, and the same sign-in and spending limit as every session Duncan starts, which [`model-setting.md`](model-setting.md) describes. Each run names the model of the session's class, as the model setting names it. It starts through the one place that starts every model session, so it runs in the sandbox. A machine that cannot build the sandbox starts no session: the install is a trial, and the page says why, as [`sandbox.md`](sandbox.md) does.

This part and the next are about the console's usual session. A session can also be started with a [reach](host-for-a-program.md#a-reach): it then sees the folders named for it and a folder of its own, has none of the install's memory, rules or hooks, and writes nothing else of what is listed below without a step you allow inside those folders.

The install's memory is loaded when the session starts and not again at each message: the memory hook prints nothing when it sees a conversation continued.

Only one MCP server runs in such a session, the one that asks you for approvals. The install's own MCP servers are not started in it.

A session is a conversation. Each message you send is one run of the vendor's command line that continues the conversation and ends with the answer. Nothing is held open between messages, so little is lost when the console stops.

A run is cut after 24 hours of running (time the machine slept does not count), and the page then says "Cut off". A run that reaches the most a run may spend under the spending limit is ended before its next step, and the page says that too.

## What a session may write

It writes where its work is, as one at the root by hand would:
- every workspace of the install, wherever it lies;
- the `codebases` folder;
- the scratch folder `.ai/scratch`, which is made when it is missing;
- what the install's own hooks record when they run inside: `assistant/activity`, `assistant/self-improving/reminder-uses.jsonl`, `assistant/rules/events.jsonl`, the rules guard's `assistant/rules/after` and `assistant/rules/called`, and for the rules `assistant/rules/slips`, `assistant/rules/proposals` and `assistant/rules/notes.jsonl`;
- a folder of its own under `assistant/host/` that holds the conversation the command line keeps for it, and the place where it writes what it asks you. Nothing else of `assistant/` is writable.

It cannot write, by any tool and any route:
- the engine, every folder of it;
- the files at the top of the install, so it cannot make a spending limit where there is none;
- the rest of `assistant/`, the host's own record and the index of sessions among it, and the answers you give;
- the hooks and settings of the install, and in every repository in what it writes the folders of the hosts (`.claude`, `.gemini` and `.cursor`);
- in each git folder what sends git elsewhere or runs later outside: the git hooks (`hooks`), `config`, `commondir`, `config.worktree`, `branches` and `remotes`, for each worktree its `commondir`, `gitdir` and `config.worktree`, the same in every submodule's folder, and a `.git` that is a file. All else in `.git` is writable, so git works as before;
- for one run, a whole repository or workspace where `.claude`, `.gemini`, `.cursor`, `.git`, `.git/hooks` or `.git/config` is a link, wherever it leads, or cannot be looked at, and the whole `codebases` folder where it cannot be listed. With a real file or folder there it is writable again.

A codebase that is itself a link is followed only to a folder inside what the session writes. One that leads elsewhere outside the install is not seen; a checkout or a worktree inside `codebases` is. The session's events say each of these before the agent's first line, with the path and, for a link, where it leads.

A repository is every folder there that has a `.git` or is a bare repository, at any depth; `node_modules` is not searched and no link is followed. So a session can commit, branch, merge, rebase, stash, fetch and push, and add and remove a worktree of its own, while `git config`, a sparse checkout and the note of a tracked branch are refused (the branch is made). A switch or a merge that changes files under `.claude`, `.gemini` or `.cursor` leaves the old files there, and git shows them as changed: such a merge is yours to make. `git clean -d` and `git clean -dfx` say that they cannot remove the held empty folders and end with a failure, after removing the rest. `git worktree remove` of a worktree, and `rm -r` of a repository, that was there when the run began end with the system's words "Device or resource busy", after removing what is not held: remove such a repository or worktree yourself once the run has ended. An unfinished rebase a session left is looked at before you continue it, since its steps can hold a command.

While a run goes you may see empty folders and files where one of these does not exist yet. A repository without `.claude`, say, shows an empty `.claude` folder, and one without `.git/hooks` shows an empty `hooks` folder, so that the session cannot make there the file that would run later. The host takes them away when the run ends, if they are still empty and its own.

A repository made during a run is not held for it, so until the run ends Duncan runs no git that touches its files and says so where it would have looked. What Duncan's own git obeys is in [`sandbox.md`](sandbox.md#git-that-duncan-runs-by-itself).

The sandbox's own description is in [`sandbox.md`](sandbox.md).

## While a run goes

Under the conversation, above the message box, a sign shows that the agent is at work, what it is doing and how long ago its run last gave a sign of life. Its words say one of these:
- "Starting the agent", until the command line says it is ready;
- "Thinking", when it is ready and no step is open: the model has been asked and has not answered, or is answering;
- "Running a step: Bash: npm test", with the tool and what the step is about as the conversation shows them, or "Running 3 steps, the latest ..." when several are open;
- "A call to the service failed. Trying again, attempt 2 of 10 (status 529)", the status left out when the command line gave none;
- "Waits for your answer", with how long, while a step or a question waits for you;
- the place in the line, while the session waits its turn.

The time beside the words, such as "last sign of life 43 s ago", counts on each second. A sign of life is any line the run wrote, shown in the conversation or not, or a sentence of the console about that run; before the first line it is the start of the run. The time is in seconds up to a minute, then in minutes and seconds, and still so over an hour: "61 min 5 s". The page concludes nothing from it. It ends no run and gives no warning after a length of silence: whether to stop the run is yours to decide.

The mark beside the words moves slowly while the agent or the service is at work, and is still while the session waits for you or for its turn. With reduced motion asked for in the browser or the system it moves more slowly, and the words and the time stay as they are. When you press "Send", the sign says "Sending your message" at once, and from the console's answer on it says what the run does. When the run ends, however it ends, the sign is gone. If the page loses its connection to the console, the sign stops and says "This page no longer hears from the host, since 14:03:05", and it takes up again when the connection is back.

A call to the service that failed and was tried again leaves one quiet line in the conversation, such as "A call to the service failed and was tried again 3 times (status 529).", so a slow run can be explained afterwards.

## How a step is asked

A session is supervised. What the install's settings do not allow outright is asked, and the session waits for you for as long as it takes, with no tab open too. A waiting session shows as "Waits for you" in the list, and a note at the top of every page of the console says how many wait and links to the one that has waited longest.

Open the session's page. The step that waits is open and shows what the agent wants to do, in full: the whole command, or the change to a file as what is taken out and what is put in. Under it are "Allow" and "Refuse". With a refusal you may write words for the agent, which it reads as the reason.

- There is no button that allows always. Each step is allowed or refused once.
- The first answer counts. If the step was answered already, for example from another tab, the page says how it was answered.
- A step the install's settings allow outright is not asked. A step they deny is never offered: no button gets past a rule that denies it. A command that only reads, such as `echo`, the command line never asks about at all, whatever the rules say.
- A request too long to show whole, over 64 KiB, is refused and not cut, since you approve only what you see.

A step you allowed is then taken, and the page shows its result when it comes. A step is one line that opens. Its line says the tool and what it was about, and it opens on its input and its result.

## How a question is answered

When the agent puts a question, the page shows it with its choices as buttons. Where several may be picked, they are boxes and not round buttons. Under each question is a field for words of your own. Questions put together are answered together, with "Answer", or you press "Refuse to answer" and may give your words.

## Messages, the stop, how many at once

The message box is at the foot of the page. A message sent while a run is going waits and is shown as waiting, under "Waiting to be sent". It runs after the run that is going. Beside each waiting message is "Take back", which removes it before it runs.

"Stop" ends the run that is going, and the programs the agent started with it. The conversation stays and takes another message. You can stop a session that waits for an approval too. The messages that waited are kept, and a message you send afterwards starts the next run.

At most three sessions run at once. A fourth waits its turn: its page and the list say "Waits for a free place: number 1 in the line." and it starts when a run ends. A session in the line has "Leave the line" instead of "Stop", and leaving it keeps its messages. The count is a setting of the install, `hostSessionsAtOnce` in `config.json` at the root, a whole number of at least 1. A wrong value stops the console from starting and says what is wrong. The reference has the details.

## After a sleep

What waited for you still waits, and a run is not cut for the time the machine slept. A run whose connection to the model was lost ends as "Interrupted", says so, and goes on with "Go on". The console can also run as a service that starts with the machine: [`home-network.md`](home-network.md#5-let-it-run-by-itself) has both.

## What happens when the console stops

Ctrl-C ends every run first, with its programs, and then the console. A session that was running is then listed as "Interrupted". A console that was killed, or a machine that stopped, leaves the same: the next console finds the run that was going, ends what is left of its programs when it can tell they are the run's own, and calls the session interrupted. A session that was waiting for its turn is "Done", with its messages kept. It starts again only when you send a message.

Open an interrupted session and press "Go on". The page shows beforehand the words that it will send to the agent. They say which step was open, whether it had been taken or was still waiting for your answer, that its outcome is unknown, and that the agent must look at what was done before it goes on and ask again for whatever needs asking. The command line itself neither asks again nor repeats a step after an interruption, so the host says it in those words. A question is told instead that nothing was changed and that it may read again what it needs. Where the run was interrupted before the command line had written the conversation down, the conversation starts anew and the words you wrote go with it. A step that needs asking is asked again before it is taken. A message you send to an interrupted session, without pressing "Go on", goes on first with those same words and then sends yours, so the agent is never left without them. The page shows that message under "Sent by the host", apart from the messages you sent.

Closing every tab changes nothing for a session. A tab that comes back, or loses its connection and finds it again, shows everything, with nothing missing and nothing twice. A conversation that the command line lost, which can happen when a run is ended in its first moments, is started anew with the same message, and the page says so.

## What it costs

Each session shows the tokens it has used, the four kinds (in, out, read from the cache, written to it), and a cost, on its page and in the list as "N tokens, $X counted". Both are as the command line reported them. A conversation's cost is counted once and not again at every message. On a subscription the cost is the command line's count and not a charge. On a key or a gateway the run is counted against the spending limit as every session is.

## Sessions opened elsewhere

A section of the first page, "Opened elsewhere", lists the sessions of this install that were opened in a terminal, in VS Code or in the desktop app, and can be read. They are the transcripts the command line keeps for the install's folder, in the folder named by `CLAUDE_CONFIG_DIR` or else `~/.claude`, and only those changed in the last seven days. A session of another folder is not listed.

You can read them and nothing else. A desk session has no button and no box, and no address changes it. It is shown as far as the file was written when the page was drawn, so one that is still being written to shows only what was there. Images are named and not shown, and a session's subagents are not shown.

## What it protects against

- **A session answering for you.** The secret of the link and the pass are in the console's process and nowhere else: not in a file, a record, a log, nor in the environment, the arguments or the settings of a session. What a session asks is written in one folder it can write. What you answer is written in another that is read-only to it. A session sends no write to the console, since it has no pass.
- **A server that is sent your cookie.** Another server at `127.0.0.1`, which your browser sends the cookie to whatever its port, cannot act with it: a write needs the second value too.
- **A link read later.** The link opens once, so a link copied from a terminal's scrollback or an agent's transcript after you opened it opens nothing.
- **A page of another site.** A write is refused when it comes from another site's page, whether the browser says so by its origin or by its fetch metadata. The cookie is `SameSite=Strict`, so another site's page does not send it. The console sends no permission for another site to read its answers.
- **A request under another name.** A request that names another host than this machine's own is refused, for the pages and the reads too, and a write that is not JSON is refused, which includes a plain form.
- **What a session says.** Everything that comes from a session, the agent's words, a tool's answer and the name of a file, is shown as text, with headings, lists, tables and code, and runs nothing in the page. A link written in an answer opens apart, hands the other site nothing and shows its address beside the words. Only web addresses become links. The pages run only the console's own scripts and cannot be shown inside another page. The credential of the install's model setting is hidden wherever a session's words are shown.

## What it does not protect against

- **A program you run yourself on the machine.** A program that runs as you can read your browser's files and what your terminal shows, so the pass cannot hold it off. Another server at `127.0.0.1` that you open in the same browser, such as another install's console, a dev server or one behind the annotation proxy, is still sent the cookie, since a browser sends a cookie by host name and not by port. It can do nothing with it: a write also needs the second value, which the browser keeps for the console's own address with its port and sends to no other server. A page of that server cannot read it either.
- **Another account of the machine.** It can see the command lines of running programs: the sandbox's, with the paths it shows, and what the agent runs, a search for your words among it. What you write to a session is not on one.
- **A link opened before you.** The link opens once for whoever opens it first. Open it yourself as soon as the console prints it, from the terminal you started it in.
- **A session's own requests.** A session can write a request of its own into the folder where it writes what it asks, and so put it before you. The page shows it whole, as it shows any, and it can be answered only by you. It cannot answer for you. Read what you allow: what the page shows is what is approved.
- **The reads.** The pages and the addresses that read ask for no pass. A page of another site cannot read them, but a program on the machine can, as it can read the files they come from. They hold what the sessions said and did. The credential hidden on the pages is the one of the install's model setting: a token a session prints in some other form is not recognised.
- **A repository the session makes itself.** What the guard holds is laid when a run starts, in every repository there at any depth. A repository a session creates during a run is guarded from the next run on, and a hook it was given stays and is then held as it is. At the end of each run the session's events name every repository that was not there at its start, with a hook it has that would run and the names of settings in it that run a program, and every link in a git folder that leads out of its repository: git run there writes through such a link. Look at these before you run git there.
- **What a session wrote, run outside.** Files your tools obey, such as `.mcp.json`, `CLAUDE.md`, `.husky` and the scripts of a package, are ordinary work of a session and are not guarded: read what a session wrote in a codebase before you run it outside. An unfinished rebase a session left can hold a command that runs when it is continued: look at it first. The search for repositories does not enter `node_modules` and follows no link.
## Beside the vendor's own apps

The sessions you open in a terminal, in VS Code or in the desktop app are the desk sessions above. The console reads their transcripts and nothing of the vendor's cloud: it reads and changes no session of another install and none of your account's remote sessions.

A session of the console is not listed in the vendor's apps. Its conversation is kept in the console's records, in the session's own folder under `assistant/host/sessions/`, and not where the vendor's apps look. To read it, open its page here.

## Where the records are

All under `assistant/host/`, machine data that is never tracked:
- `host.json` is the running console's record: its address, its process, the install's root and when it started. It holds nothing that lets a program act as you.
- `sessions/{id}/` is one session: `session.json` is its record, `events.jsonl` is each line the command line printed and each sentence of the host, `sent.jsonl` is the messages you sent, `conversation/` is the conversation the command line keeps, `asked/` is what the session asks you and `answers/` is what you answered. A session with a [reach](host-for-a-program.md#a-reach) has `own/` too, the folder it runs in, which the console never clears away. Every session without a reach, and every question, can read all of these.

A session whose folder is damaged is left out of the list alone, and the first page says how many it left out.

## What this version leaves out

- A button that allows a step always.
- Changing the class of a session after its start.
- Reaching the console from outside your home. On your home network, see [`home-network.md`](home-network.md).
- A sound or a notice of the system when a session waits. The page's title says "Waits for you" and the note at the top of the pages shows it.
- Paging a long conversation: a page is drawn whole.
- Showing an image from a tool's answer.
