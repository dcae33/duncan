# Changelog

Newest first. Each entry describes what a user of this repo gains; commands are `node mcp-server/dist/cli.js <command>` unless named as a hook or skill.

## 1.0.29 (2026-12-29)

Two or three developers can share what is known about one project: its knowledge pages and decisions lie beside its code, and Duncan says when the code has moved on since a page was checked. No team has used it yet. Without the line that turns it on, a project keeps its pages where they were.

### New
- **A project's knowledge pages and decisions can lie in the repository of its code,** in `docs/project/`. Each developer has Duncan on their own machine, and there is no server and no new sign-in. A line `**Shared pages**: {repository}` in `project.md` turns it on. `knowledge-place` carries pages and decisions there, or back, after you have read the question and said yes. What goes to the repository is moved aside in your workspace and not deleted; it stages and commits nothing. Everybody who can read the repository reads them, and what was pushed once stays in its history. Your notes, profile, memory, tasks, specs and plans stay in your workspace. The guide for the first day: `docs/guides/shared-pages.md`.
- **A shared page says when its code has moved on.** It keeps a fingerprint of the files and folders it names, and counts as checked while the main branch holds the same content, whether the change was merged, squashed, replayed or moved by hand. `find`, `knowledge-search`, `knowledge-drift`, the console, the hook that adds passages to your message and the brief of a subagent say so. The knowledge graph does not look at the code, and names the command that does.
- **`find` marks a passage as `shared` or `own`,** so that you see whether your colleagues have it too.
- **`validate` names what sharing breaks:** a conflict marker, one statement on two pages, a link to a file the repository does not hold, a page whose fingerprint is missing or broken, a name both in the repository and in your workspace, and a page laid in a folder below `knowledge/`. With `copy` it looks at a working copy, as `knowledge-propose` and `knowledge-drift` do.
- **A review of finished work is told which shared pages the change meets,** and asked whether the code bears them out. The risk is high where such a page names a file that always gets a full look.
- **Colleagues without access to the code can read a copy** of the pages in a small repository of its own. The guide has the lines that make it.

### Refused now
For a project with shared pages:

- **A page that links to a file of your workspace or gives one as its source,** or holds what the question would not show, a connected project (`connects`) or what has the form of a secret. A path or a name of your workspace written as plain words is not refused: read for it before your yes.
- **A yes after the code has changed** since the question, and a page that names a file git would not commit as it lies on the disk, or a folder that holds a repository of its own.
- **`knowledge-scaffold`.** Shared pages are written with `knowledge-propose`.
- **Taking the pages back while the main branch holds what your copy lacks,** unless you ask for your copy as it is.

A project without the line is refused nothing that it was not refused before.

### Fixes
- **`validate` with many findings is quicker:** it records them in one write.
- **A heading line with thousands of blanks** no longer holds up the reading of a knowledge page.

### Known and open
- **The fingerprint does not cover a page's own text.** A statement altered by hand still counts as checked while its code stays. It also does not see code the page does not name, what a link inside a named folder leads to, somebody who writes a new fingerprint by hand, or whether the author read the code.
- **Nothing protects from a participant who means harm.** The pages are trusted as the code is, by who may write to the repository.
- A statement can be worded from a private note that your assistant read. No program sees that: read each line before your yes.
- A word of your list (`.ai/deny-list.yaml`) and a hidden comment in a decision are named in the question and not refused. Without a list, no word is looked for.
- Git can put two changes of one page together without a word. Whoever comes second proposes the page again.
- A decision changed or added by hand passes no question. `scan-personal` knows the words on your list and the form of a secret, and does not look for characters nobody sees.
- Answers come from your clone as it lies. Without a pull, old pages give old answers without a word.
- A line written `**Shared pages:**`, with the colon inside the bold, or in small letters is passed over without a word.
- Two rare ways of writing a link into your workspace are not refused. The path stands in the question; the content of the file does not go.
- A footnote of one word is refused on a page as a link.
- Very long lines make some commands slow, and lists nested thousands deep in a page's head end a proposal with an error that names no page.
- No person has used it in a team. What one person tried: a program that walks the git steps of the first day with invented data and repositories on one machine, and a look at the console's page. No real model has written a shared page, and nothing was tried on Windows.
- `validate` of 1.0.28 passes some broken plans without a word: a status that does not exist, a task that waits for one that is not there, a part of done that names a criterion the spec lacks, and two tasks with one id. This was reported from use and is not changed here.
- Safe access to the logs of your systems is not in this release, and what was known and open in 1.0.28 stays so.

### Guides and reference
- New: `docs/guides/shared-pages.md`. `knowledge-base.md` and `review.md` in `docs/guides/`, the knowledge and wrap-up skills and `mcp-server/TOOLS.md` have the changes above.

## 1.0.28 (2026-12-26)

A plan's finished work can be reviewed with marks, a program of your own can run the console's sessions, and the benchmark grades inside the sandbox. If you use the console of 1.0.27, read the first two points under Safety.

### New
- **A review with marks for finished work.** Ask for it when the tasks of a plan are done. Duncan runs the plan's checks. One fresh session then judges five parts in words, Duncan checks that the evidence it names is there, and the risk of shipping is rated apart. Work with a gap goes back to its builder, at most twice. You get one page to approve from, send back or ask about, and your answer is kept only on your yes. The review only advises: it merges and releases nothing, and no real model has tried it yet. The guide: `docs/guides/review.md`.
- **A script of your own can run the console's sessions.** Set `hostProgram` in `config.json` with the path of a pass file. The console then answers only a program on this machine that has the pass, and prints no link. The program starts sessions, follows them, answers what they ask and stops them. What it is promised has a number, told at `GET /host/surface`. The guide: `docs/guides/host-for-a-program.md`.
- **On such a console a session can carry a name,** given at its start. An act with another name is refused, and a list, a session or a stream asked for one name shows nothing of another's. The console can count sessions per name, and one that waits for its person can leave its place to others.
- **A session can be started with a reach.** Name the folders it reads and the folders it writes. It sees those, a folder of its own and what the command line needs to run, and nothing else of your install: no other project, no other session's records, none of your settings, instructions or memory. Every shell command of such a session waits for a yes, also one that only lists or searches.
- **A message can carry a cap.** `capUsd` is the most that one run may spend. It is refused on a subscription, where nothing could hold it. The install's own limit still holds when it is smaller. Each ended run stands on the session's record with its cost, its cap and how it ended.
- **A gateway can be told whom each session is for.** Set `nameHeader` with `models-setup`: the session's name goes into that header, and what the session itself sent there is taken out. It is refused with `key` or `subscription`. The guide: `docs/guides/model-setting.md`.
- **A page of knowledge can name the projects its topic is connected to,** with a few words on how. The search, the graph and the console tell them, and a question that names the other project finds the page. A connection from a workspace that may be synced to a project of one that never leaves is told nowhere. The guide: `docs/guides/knowledge-base.md`.

### Safety
- **A session can hold the console of 1.0.27 still, and no longer this one.** A named pipe is a file that makes its reader wait until somebody writes into it. In 1.0.27 a session could put one where the console reads: in its folder of questions, a workspace, a codebase or the activity records. The console then waited for ever, with every session in it. Earlier versions were not tried. The console now reads what a session can write only where it is a plain file. A page that needs the file leaves it out or answers with an error until the pipe is gone, and the others go on. We know of no case.
- **A gateway's address without the sign-in `gateway` was dropped in silence.** With `signIn` `key` or `subscription` the sessions went to the vendor, while the setting read as if they went to your gateway. Now no session starts, and a sentence says what to take out. If you meant a gateway, renew the key: see `UPGRADE.md`.
- **The benchmark runs the code of a finished run inside the sandbox when it grades it.** Until this release that code ran outside, with all you can reach. The tests of a task now have no network, no sign-in, no home folder and nothing of the install. Where the sandbox cannot be built, nothing is graded.
- **A credential file stays hidden and denied when the model setting is broken,** as long as the setting names it by its full path.
- **What a reviewer leaves in its copy is kept without following a link,** and a file or folder made to be unreadable no longer loses the review.

### Refused now
- **Every session under a model setting with an entry for a gateway beside another sign-in:** `address`, `confirmedAddress`, `credentialKind` or `budgetPath` with `signIn` `key` or `subscription`.
- **Closing a plan that was reviewed with marks before you approved it,** or after its files changed since your approval. A plan that was never reviewed closes as before.
- **`benchmark-task-check` on a trial install,** as everything Duncan starts by itself in a sandbox.
- **A benchmark task whose check ran outside the sandbox.** The refusal names the command that makes the check again; it starts no model.
- **A run too large to grade:** its copy may take 2 GB, 200,000 files and folders and 120 seconds. Such a run is recorded without a grade and the round goes on.

### Changes
- **The start of a plan's work is kept at its first claim,** for every plan, so that a review can say which commits its start leaves out.
- **The night's report names the sign-in as you wrote it** when the model setting is refused, and gives that reason.

### Fixes
- **A review ended by force no longer leaves its copy of your code behind for good.** The next review clears it away.

### Known and open
- No real model has answered the brief of the review with marks. No second reviewer looks, and no review starts by itself.
- An agent with a full shell can write a review's answer file by hand. The review is a rail for agents that mean well and no wall.
- On a subscription, a session can read the sign-in file of the vendor's command line. A question cannot. A session with a reach is kept from it by the command line's rules, but a shell command you allow can still print it.
- A session without a reach, and a question, read the records of every session of the console, the own folders of sessions with a reach among them.
- A run that ends without a report and had no cap adds nothing to the count of what was spent. Give every run a cap where the count matters.
- Some commands in the terminal and the hooks still wait for a pipe laid in place of a file they read, until it is gone. That holds up the one command or step and not the console.
- Safe access to the logs of your systems is not in this release.
- What no person has tried yet stands in `UPGRADE.md`, under "Good to know".
- A benchmark task that names a file to leave out through a link in another of its sources does not leave it out. Name each file by its own place.

### Guides and reference
- New: `docs/guides/host-for-a-program.md`. `review.md`, `sandbox.md`, `model-setting.md`, `host-sessions.md` and `knowledge-base.md` in `docs/guides/`, the page of the benchmarks and `mcp-server/TOOLS.md` have the changes above.

## 1.0.27 (2026-12-26)

You can ask a question that changes nothing, hand work to another install, run the console as a service, and keep a project's records small.

### New
- **Ask a question from the console or your phone.** Write it in the box and press "Ask". It is answered from your files, with nothing to allow. It cannot change your workspaces, codebases or scratch folder, and has no shell and no web. What it reads goes to the vendor of the model, as in a session, and its cost counts against your spending limit.
- **Hand work to another install.** `hand-over` writes a request into a folder that two installs share, and the result comes back the same way. The names on your lists, e-mail addresses, and telephone and account numbers in their usual forms are replaced by stand-ins. You see the whole text first, and it leaves on your yes. Masking does not find everything: a name on no list stays. The guide shows what slips through: `docs/guides/hand-over.md`.
- **The console runs as a service.** `host-service` prints the description for systemd and the lines to type, so that the console is there after a restart. The guide also has the steps for reaching it from outside your home through a WireGuard tunnel of your own.
- **The console follows a network that changes.** `hostNetwork` takes the name of a network interface in place of an address. When the address goes, the console closes the way and opens it again when it can; sessions go on and devices stay paired.
- **Two people on one machine.** Each has an account, an install and a console of their own, and with `hostPerson` every page says whose it is. The console names folders of yours that other accounts can read, with the line that closes them.
- **A page that says where a project stands.** A project with a `now.md` gets that page at the start of a session. The sizes of `now.md`, `todos.md` and `summary.md` are then held: a save over the limit is refused and says what to move. `history-move` takes what is past out of a file, word for word, into one file a month, where `find` still reads it. A project without `now.md` stays as it is. The guide: `docs/guides/room-to-grow.md`.

### Changes
- **Who waits for a heavy job reads what that job does:** how long it has used no processor time, and its last line, with what has the form of a secret hidden.
- **A Jest that has finished and does not exit is ended** after half a minute without work, and counts as no pass. `limitMinutes` ends any run at a limit you set. Nothing else is ended for standing still.
- **An interrupted heavy job goes with all it started,** also when its terminal is closed.
- **An agent keeps nothing you were not asked about.** On Claude Code, `keep` in an agent's session refuses a proposal whose question never came. `rules-set`, `apply-proposal`, `promote` and `retire` given the whole text refuse there too.
- **An agent cannot change where your workspaces lie or whether one may leave:** `instance.yaml` and the `workspace.yaml` of a mounted workspace are yours to edit.
- **A run is not cut for the time the machine slept.** When a run loses its connection to the model it ends as interrupted, and "Go on" goes on with it.
- **Where no session could start, the console says so first,** with what is missing, such as a sign-in or a spending limit, in place of the form.
- **`find` answers in a new install from your records.** Duncan's own texts come only when the question is about Duncan, and it says when it held some back.
- **More unseen signs show by their number,** on every page that shows what others wrote.

### Fixes
- **A lock left by a program that crashed opens again,** and two commands no longer hold one at the same time. Plans closed at the same moment all stand in the summary.
- **Every answer to a card is saved** when several come at once.
- **A stop in the first moments of a session ends it whole.** Before, the sandbox and its program could go on alone. What a session or a heavy job started in a group of its own is ended with it too.
- **A run stopped before it began gives its share of the spending limit back.**
- **`heavy-run` names a folder that does not exist at once,** in place of a missing program.
- **A step on the phone takes no tap for the first 1.2 seconds** after it appears on an open page, so that a tap meant for something else allows nothing.

### Known and open
- The benchmark still runs the code of a finished run outside the sandbox when it grades it. Until that is changed, run a benchmark only on tasks and texts you trust.
- On a subscription, a session can read the sign-in file of the vendor's command line. A question cannot.
- A request from another install is a text somebody else wrote, and agents are not yet fenced for it. Read a stranger's request yourself before an agent does.

### Guides and reference
- New: `docs/guides/hand-over.md` and `docs/guides/room-to-grow.md`. `docs/guides/home-network.md` has the service, the tunnel, sleep and two people, and says at each part what was tried. `docs/guides/host-sessions.md`, `docs/guides/sandbox.md` and `mcp-server/TOOLS.md` have the changes above.

## 1.0.26 (2026-12-25)

A release for safety. If you start sessions from the console or a phone, take it before you go on using them.

### Safety
- **The sandbox of the console's sessions holds what it promised.** In the versions before, a session that was led astray, by a text it read for example, could get round it: make a program of its own run later outside the sandbox, through git, or see a folder outside the install. It needed such a session; nobody on the network could do it. No case of it is known.
- **Git is held in every repository of the install, at any depth.** Its hooks, its settings and what sends it elsewhere are read-only for a session, and nothing that holds them can be moved. Commits, branches, merges, rebases, stashes, fetches, pushes and new worktrees go on as before.
- **Links and closed folders a session leaves behind open nothing** to a later one, and stop neither it nor the console.
- **Git that Duncan runs by itself obeys your git settings and no program a repository names.** Where it could not look, it says so, and no check counts that as passed.
- **Duncan writes to no file outside through a link** that stands where a session can write.
- **The end of one session takes no protection off another** that is still running.
- **A session that cannot start ends alone.** A full disk, a folder that cannot be written or a connection broken off at the wrong moment ended the console before, with every session in it. Now that one session fails and says why.

### Changes
- **You are told of a repository a session made,** with its hooks and the settings that run a program, so that you can look before you use git there.
- **A session cannot rename or remove a repository or a worktree that was there when it began.** In a worktree or a nested repository, a merge that changes files under `.claude`, `.gemini` or `.cursor` leaves the old files there: such a merge is yours to make. In a codebase itself it was so already.
- **`git clean -d` in a session ends with a failure** after it has removed the rest, since it cannot remove the folders that are held.

### Known and open
- The benchmark still runs the code of a finished run outside the sandbox when it grades it. Until that is changed, run a benchmark only on tasks and texts you trust.
- On a subscription, a session can read the sign-in file of the vendor's command line, since that program needs it to work. A session reaches no network but the vendor's, so the file does not leave by itself; do not let a session write it anywhere.
- What a session wrote into a codebase, such as scripts and the settings of your tools, is its ordinary work and not held: read it before you run it.

### Guides and reference
- `docs/guides/sandbox.md` says what is held, what that costs and how you allow a program to git. `docs/guides/host-sessions.md` and `docs/guides/secrets-and-checks.md` have their parts of it.

## 1.0.25 (2026-12-24)

Your phone can steer sessions at home, each release is used once before it goes out, and tests run less often without being left out.

### New
- **The console from your phone, on your home network.** With one setting, `hostNetwork`, the console answers other devices over an encrypted address. A phone is paired once with a code and stays paired until you take it off. From it you start sessions, follow them, allow or refuse a step and answer a question. Without the setting nothing changes. The guide goes from nothing to a paired phone: `docs/guides/home-network.md`.
- **It is held against strangers on the network.** Whoever is not paired gets one page, the same at every address, with no name on it. Codes are long, last five minutes and serve one device. Requests and connections of strangers are limited, refused tries show on your pages, and one command shuts the way.
- **`devices` and `devices-code`:** the first lists the paired devices, takes one or all off, or shuts the way. The second shows the code for a new device, to a person in a terminal only and never to an agent.
- **Each release is used once before it is built.** `release-build` walks the archive as a newcomer would, from the install to a finished plan, does on the way what people do wrongly, and calls the hooks as the host does. One wrong step stops the build. `"walk"` does the same for one archive by hand.
- **The whole suite can wait for the night and the release.** A project's test map may say `wholeSuite: at-night-and-release`: the end of a plan then runs the tests of its change. The night job tests every working copy whose files have not passed whole, newest first, and a failure is named at the start of your next session.

### Changes
- **Work in a git worktree counts.** The claim, the closes, the hook and `tests-for` read the working copy that a plan's tasks name, so the right tests are picked and a pass is remembered there.
- **A test that just passed is not run again at a close.** The proof is run a second time on the code from before only for a mended fault (`behaviour: fix`), a task under review or driver, a risky boundary, or where the test map says `secondProof: every-task`.
- **What an agent wrote shows its unseen signs.** A character that is invisible or turns the text around it stands on a session's page by its number, so a command reads as it runs. A held step says in words what it wants, with the command or the file whole.
- **The first page begins with what waits for you,** then the box for a new session, then the rest. A session that waits says so at its top and leads to the step.
- **Every page of the console is sent with a policy** that lets it run only the console's own scripts.

### Fixes
- The example of the getting-started guide proved its task in the wrong folder, so a newcomer's first task could not be closed.
- A mistyped command names the nearest ones, in place of the whole list.
- A task that the plan does not hold is refused when it is claimed.
- Closing a task or a plan a second time changes nothing. Before, it opened a finished plan again or wrote it into the summary twice.
- On Windows a project is found when its name is written in capitals.

### Guides and reference
- New: `docs/guides/home-network.md`. The guides on targeted tests, on working by proof and on releasing, and `mcp-server/TOOLS.md`, have the changes above.

## 1.0.24 (2026-12-24)

A question gets its deciding record in one step, a session starts with about half the text, and finished work proposes what to remember.

### New
- **`find` answers a question from your records.** Asked in plain words, it gives the passages that decide it, each with its file, line and date: decisions, knowledge pages, specs, notes, memory, conventions and skills. A decision that a later one replaced comes after the one that holds, marked with its place. It uses no model and no index, so it reads the files as they are now. When nothing bears on the question it says so and names the folders to look in.
- **One yes at the end of a plan keeps what the project now knows.** `complete` names what the knowledge base lacks or may hold wrongly, also in a project that has none yet. `knowledge-propose` checks the pages a session wrote for it, source by source, and puts them to you as one question. You can leave a page out by name.
- **`brief` writes what a subagent is handed:** its role, the task, the facts and skills that bear on it, the conventions, and the proof that says it is done. `claim-task` gives the same facts and skills to an agent that does the task itself.
- **A project is found however its name is written,** with capitals, spaces, dashes or underscores. An unknown name is answered with the nearest ones.

### Changes
- **A session starts with about half the text.** The start page begins with where answers are, and sends an agent to the section of the rules that fits its work, not to the whole file. The descriptions of the skills are shorter, and long titles of the memory index are cut to their subject. No rule was dropped, and no skill.
- **Fewer facts come with a message, and surer ones.** The hook gives up to two passages of `find`, only on a strong match, and is silent on most messages. It took the place of the graph's facts; `query-graph` and the graph stay.
- **A rule is said once in a conversation,** and again after a compaction or when the rules guard refused a step it speaks of.
- **The refusal of a bare heavy job gives a command that runs as it stands,** with the folder, quotes and variables it had.

### Fixes
- **A benchmark round measures the two sides better.** A path into the runs folder is no longer refused, a side may use its own launcher, and the tokens of helper agents are counted, or marked as unread. The check of a task leaves out the same files as a run does.
- **A side with an install that holds no fact and no knowledge page is refused** when a round is planned, unless its configuration says `noFacts: true`. The plan shows what each side holds.

### Guides and reference
- The benchmarks readme says how to fill both sides of a comparison alike. `docs/guides/knowledge-base.md` and `mcp-server/TOOLS.md` have the new commands.

## 1.0.23 (2026-12-23)

The rules hold on Windows as they do on Linux, and the commands an agent is sent to work there.

### New
- **PowerShell steps are held by the rules.** The guards read a step of Claude Code's PowerShell tool as they read one in Bash: commits and pushes, the memory, files of secrets, heavy jobs and your own rules. A commit inside a block, a file written with `Set-Content` or a text given to `Invoke-Expression` is seen too.
- **A new rule is tried on your other sessions** where the install has none of its own yet, and the text says so. Before, somebody new saw no past case at all.

### Changes
- **Windows programs are known by their names.** `git.exe`, `gh.exe`, `npm.cmd` and their full paths are read as the programs they are, also when they are started from WSL. What a line hands to `cmd`, `powershell`, `pwsh` or `wsl` is judged too. Before, a push written this way got past the rules, on Linux as well.
- **On Windows a protected file is known by any form of its path,** `/d/folder` as Git Bash writes it among them.
- **`heavy-run` starts `npm` and `npx` on Windows,** gives back the job's exit code, and ends a job's children when it is stopped. Before, the guard sent an agent to a command that could not start.
- **On Windows Duncan starts the bash of Git for Windows,** and not the one of WSL. Before, `rules-status` could say that the rules held nothing although they did.
- **A command that needs a newer Node says so.** The knowledge graph, and proposing, trying and keeping a rule or a note of the memory, need Node 22.13 or later; the rest runs on Node 20.

### Guides and reference
- The Quick start and `docs/guides/installing.md` say what Windows needs and what an install there lacks, `docs/guides/rules.md` what the guards read in PowerShell.

## 1.0.21 (2026-12-23)

A benchmark round can compare two prepared folders and say which did better.

### New
- **Two folders compared on the same tasks.** A configuration of a benchmark round names a folder with `start`, for example an install of Duncan on one side and a plain folder of notes on the other. It works on an install whose engine is no git repository. The plan keeps a fingerprint of each folder and goes stale when one changes.
- **A verdict by a rule set before the round.** `compare` in the plan says which side has to win, against which, and by how many tasks. `benchmark-report` and the round's page in the console say in one sentence whether it did. With `figuresOnly` the report holds no word of the tasks. A stopped round gets no verdict.
- **Tasks closer to real work.** A task can have a second session that starts fresh (`then`), one or two corrections after a fail (`corrections`), and can say that nothing is to be committed (`noCommits`). A code task can be graded in several repositories (`also` in its grader).
- **An engine can lack a part.** The source is divided into a core, a runner and add-ons. An engine without a part says so in one sentence when a command needs it, and goes on with the rest.
- **For contributors:** `CONTRIBUTING.md`, checks that run on a pull request, and a quick reference of the commands.

### Changes
- **A benchmark run sees only what it was given.** It is no longer shown the install, its workspaces, the shared registry of heavy jobs or your own settings of the command line. Before, a run could read the tasks with their answers and the records of earlier runs.
- **Hidden tests never lie in the folder the agent works in.** The work is graded on a copy, which is removed afterwards.
- **Notes name an engine file without its version,** as `engine/{path}`, so a release leaves them right. `engine-paths` takes the version out of the notes you have.
- **A linked package folder with a link to source outside it is refused** when the round is planned.

### Guides and reference
- The benchmarks readme shows a comparison from the start, `docs/guides/layers.md` the division of the source, `docs/guides/sandbox.md` what a benchmark run sees. `mcp-server/TOOLS.md` names the new fields.

## 1.0.20 (2026-12-23)

The console shows an agent at work, and a whole test run that passed counts once.

### New
- **The console's sessions show that an agent is at work.** Above the message box of a session's page a sign says what the run is doing (starting, thinking, running a step, trying a failed call again, waiting for your answer or for its turn) and how long ago it last gave a sign of life. It is gone when the run ends, and says so when the page no longer hears from the host. The page ends nothing and warns at no length of silence.
- **A failed call that was tried again stays in the conversation,** as one quiet line with how often it was tried.
- **A console session runs on a class of model you choose.** The form offers light, standard and frontier, each with the install's name for it. A session keeps its class, and the top of its page says the class and the model the command line reported. `hostSessionClass` and `hostProjectClasses` in `config.json` at the root set the class a new session starts on when none is picked.
- **A plan says why it has its posture.** `create-plan` takes `postureReason` and writes it under the posture. When the posture or its reason is missing, the answer says what to propose. The review of a plan remarks when a plan that touches data shapes or a risky boundary stands at standard or autopilot with no reason, and puts the posture to you with a recommendation. It holds no plan back for it.
- **The claim of a task under autopilot, review or driver gives the guide on posture,** so the agent has it at hand. That adds about 4,200 tokens to such a claim, measured once. A claim under standard is as before.
- **The close of a plan says when its reader built it.** When you name who read the proofs, `complete` says whether that session claimed tasks of the plan, and how many. It refuses nothing.
- **A fault can be recorded against a plan with no task.** `found-later` takes `work` in place of `taskId`, and the usage report counts these apart.

### Changes
- **One whole test run that passed is enough.** `heavy-run` of a Jest package's test script now writes the same record as `tests-for`, the hook at a turn's end and the closes, and prints a line that says so or why not. `tests-for`, the hook and the closes do not run the suite again while the files stay the same. `heavy-run` still runs what it is given, every time.
- **A task that changed nothing in the repositories closes on its verify, without tests.** This needs git to show every difference: with `core.autocrlf` on or `input`, `core.fileMode` off, or an attribute that converts files, the tests run as before.
- **A version changed alone in `package.json` or the lock file no longer asks for the whole suite.** The answer names such files under `versionOnly`. The executable bit of a file now counts as a change.
- **A stopped move of rules is put back only from what can be proven.** The note such a move leaves is checked against the last commit of the workspace before a file is touched. When it does not hold, nothing is put back, nothing is kept, and the answer says what you can do.
- **Three more places are written by Duncan's own commands alone:** the note of a move under way, the saved proposals and the records of the tests. An agent's write there is refused.
- **`engine-paths` leaves dated records as they were written:** files in a research folder and files with a date in their name. It shows each mention with its line, and takes `leave` for files you want left alone.
- **The rules sheet prints no heading without a rule under it.**

### Fixes
- Stopping a run now waits until its processes are gone. Before, the stop could answer while one was still ending.

### Guides and reference
- `docs/guides/host-sessions.md` has the sign of work and the choice of the class; `docs/guides/targeted-tests.md` the one record and the gate as one command; `docs/guides/rules.md` what a refused note asks of you and what stays open; `docs/guides/standard-vs-driver.md` that invariants hold at any posture. `mcp-server/TOOLS.md` names the new fields and answers.

## 1.0.19 (2026-12-18)

A start of Claude Code without Duncan's two warnings.

### Changes
- **`/steward` is now `/knowledge`.** Claude Code has a built-in `/steward` of its own, which watches a pull request, and the built-in wins: Duncan's command was no longer loaded there, and each start said so. The command that asks a project's knowledge base a question, or maintains it, is `/knowledge {project} ask ...` and `/knowledge {project} maintain` on every host. Its playbook is `domains/it/playbooks/knowledge/SKILL.md`. The steward keeps its name as the one who keeps a knowledge base, in the guide, the console and the records of questions.
- **The generated settings lose four denials that did nothing.** `Write(**/spending-limit.yaml)`, `Write(**/assistant/models/**)`, `Write(**/assistant/reviews/**)` and `Write(**/assistant/host/**)` stood beside the same four as `Edit(...)`. Claude Code reads a rule on a file in its `Edit` form only, which holds for every tool that writes a file, and warned of each `Write` line at every start. The `Edit` lines stay, so the files are denied as before. The settings Duncan writes for a session with nobody watching lose the same form for the install's settings file.

## 1.0.18 (2026-12-18)

Work is judged by its proof and not by its size.

### New
- **A plan is no longer held back for its size.** The review of a plan counted the files and folders of a task and asked to cut a large one in two. That count is gone, and no number takes its place. The review remarks, and holds nothing back, when two tasks in a row have the same proof and nothing else waits for the first (`one-proof-two-tasks`).
- **A proof that cannot fail is refused.** A verify, an invariant or a command of the Done When is refused when it is no command, when it only prints, or when its failure is swallowed, such as `npm test | tail -5`. The answer says why and how to write it. A task that changes program code and is proven only by looking for a word or a file draws a remark.
- **Each part of done says how it is seen.** An entry of a new plan's Done When names a command, or a look: what you open and what you see there, for what no command can judge. A new plan whose entries say neither is refused.
- **A task says which work keeps behaviour.** `behaviour: keeps` marks a refactor, a clean-up or the update of a package, with its aim and how the aim is seen; `both` does each. Unsaid means new behaviour. Where the plan said nothing, the kind may be said at the close with a reason, and for work that keeps behaviour with its aim and how the aim is seen.
- **The close runs the proof a second time, without the work.** The claim keeps the state of the files without a commit. At the close the verify runs again on the code from the claim, in a copy: for new behaviour it has to fail there, or the task stays open because its proof does not notice the work. For work that keeps behaviour, the tests from before have to pass on both sides. Where this cannot be tried, the close says why and records the task as proven once only.
- **Tests made weaker are named.** A test taken out or skipped, an expectation that was there and changed and a limit made wider are named at the close. Nothing is refused; the reason goes into the plan's notes.
- **The close of a plan runs what done means.** After the whole suite, each command of the Done When and each invariant runs once on the finished work, and one that fails keeps the plan open. A command that only runs a package's tests again after the suite ran them whole is not run a second time. The answer lists each part of done with what proved it, the tasks proven once only, the kinds said at a close, the tests made weaker and the aims left to a second reader.
- **What only you can judge waits for you at the end.** A plan with looks is built when everything else is proven, and done on your yes. The start of each session, the project's page in the console, `looks` and a release built meanwhile name what waits. A wish is a task of the same plan, proven at its close before the looks are shown again.
- **Someone who did not build it reads the proofs.** `complete` takes `reader`, who read the proofs and what they found, and says in its answer and the summary when nobody else did.
- **A fault found after a close is written down.** `found-later` records the task, who found it and what the proof missed, and the usage report gives each plan's tasks closed as proven and how many of them were found wrong.
- **Two commands at once lose nothing of a plan's state.** Claims, closes and the end of a plan write the milestone's state under a lock.

### Changes
- **A task of the plan that nobody claimed is not done.** `complete` counted only the tasks claimed, so a plan could close past a task never started. It now counts every task of the plan and names the one never claimed; a close as superseded records it as superseded with the reason.
- **A close takes longer.** The second run of a proof costs about as much as the verify again, plus taking the old code out of git and building it: 8 to 9 seconds a task on this product's own tests.
- **The rules of the workflow were each asked what they protect,** and the agents' rules follow the answers. The rule that cut hard work into several plans is gone. The rule that asked for as much detail as possible in a task now holds for work on screens; elsewhere a task's text says what the code and the records cannot. An approved plan is carried to its end, and the builder stops only for your decision, a limit you set or a handover. An agent given a plan or a task starts no agent of its own. Control posture moved whole into a guide of its own, `domains/it/control-posture.md`, read when a plan declares a posture other than standard. Production data is changed only by a script that shows first, in a dry run, what it would change and where, and waits for your yes. The agents' rules went from 9,785 to 8,936 words.
- **The review of a plan** reads the proofs: does each command show its outcome, and what could break while it still passes. `/wrap-up` has the reading of the proofs before `complete`.
- **The usage report reads calls made through the launcher,** `./duncan claim-task ...`, as workflow calls.

### Guides and reference
- A new guide, `docs/guides/working-by-proof.md`: what done means, the kinds of work, what a close shows, the round at the end and what is not caught. The first example of `docs/getting-started.md` had a proof whose failure a pipe swallowed; it is mended, and a test holds every proof the documents show to the same check.
- `mcp-server/TOOLS.md` names the new fields, answers and commands, with new sections for `review-plan`, `looks` and `found-later`.

## 1.0.17 (2026-12-17)

A rule you do not need any more can go, and a rule can hold what an agent deletes by where it leads.

### New
- **Let a rule go while you move your rules.** A plan of the move can say `let-go` with the reason. You see the rule and that nothing holds it from now on, its words stay in the report, and taking the group back brings it back. Until now a rule could go in the move only where another said the same. A rule that has its own file goes as before, when you say that you do not need it.
- **A check on what a step deletes.** `delete` holds the places a rule names, and with `outside: true` all that lies outside the root and the system's temporary folders. It follows the path: from inside a folder, through a name the line gives, a list in braces or `find`. Work in a codebase and temporary files stay free.

### Guides and reference
- The guide `docs/guides/rules.md` and the section Rules in `mcp-server/TOOLS.md` say both, with what is not seen.

## 1.0.16 (2026-12-17)

Your rules are held by code where code can hold them, said at the step they speak of, and given whole to every session.

### New
- **A rule is one file at one of three levels.** A rule file in a workspace's `memory/rules/` has its line, its level and your reason. `checked` is held by code before a step, `moment` is said at the step it speaks of, and `always` is given to every session. `rules-status` lists every rule with its level and place, and counts each file once.
- **Two guards ship with the product and are on.** `git-is-the-persons` refuses an agent each commit, push, merge and whatever loses work, however the command is written. `memory-needs-a-yes` refuses an agent every write into a workspace's memory, its profile and its conventions, and names the way that asks you. A refusal says which rule, why, and what to do in its place.
- **The rules always present come whole.** They stand in one generated file, `.ai/rules.md`, which `CLAUDE.md` loads. It has no limit of characters; the start of a session gave at most 3,000 of the core rules before. A rule with `for: main-session` is given to the session you talk to and to no agent it starts.
- **Rules are said at their step.** A rule of the level `moment` is said beside a command, a file that is read or changed, a project, a step of the workflow or words of a prompt. When more apply than fit, the rest are named, and `rules-called` lists them all.
- **Give a rule in your own words.** The agent makes it into one rule with `rules-propose`, at the strongest level that can hold it, and tries it on the past four weeks of sessions on this machine. You see the whole text and what it would have caught, and one yes puts it in force from the next step.
- **See whether rules are followed.** The console has a page of the rules at `/rules`: how often each applied, was said, was broken and was in the way, and what that proposes. Say that a rule was in the way or was broken, and the agent notes it with `rules-note`, never your words.
- **A slip in the conversation.** A rule may name the agent's messages to you. A slip is recorded at the end of the turn, and the agent is reminded once, before its next answer.
- **Git can check a commit message,** in a repository you name, whatever wrote the commit. Nothing puts the hook there but your yes, and a hook that was there still runs first.
- **Every codebase has the way to the rules.** A session started in a codebase by mistake says so, and is given the rules until you start one at the root.
- **Signs that count only together.** A rule on texts can name weak signs. One alone is let through; from a number on in one section the agent is shown them and reads the text again. Eight named patterns find what is no fixed word, such as a placeholder never filled in. Each part of such a rule names its source, and `rules-signs` counts a sign in your own messages before a rule names it.
- **The shipped rule on machine phrasing.** `plain-writing` is made from the English Wikipedia's page on the signs of such writing and four studies. It refuses what a chat program left behind and placeholders never filled in. Some seventy words, a few phrases and patterns and the long dash are weak signs. `plain-writing-commits` refuses the same two in a commit message, and `plain-writing-guide` names the guide on writing, `domains/it/writing.md`.
- **A task that writes text gets the guide on writing.** A plan or a task declares `textWork: text`, and claiming it hands the guide over whole. No other task holds a line of it. The review of a plan names a task that seems to write text and declares nothing.
- **Move the rules you have.** Core rules, reminders and learned conventions go into rule files a group at a time, with `rules-move-check`, `rules-move-save` and `keep`. Each group is one question, one commit and a report with the count before and after, and `rules-move-back` takes it back.
- **A security page,** `SECURITY.md`: what Duncan protects, where that ends and how to report a flaw.

### Changes
- **What is kept goes two steps.** `proposal-save` writes down what would be kept, and `keep` does it on your yes to its text. On Claude Code the question names what would be written and where, in plain words. `apply-proposal`, `promote` and `retire` still work for a person, and are refused to an agent.
- **You decide which rules are off,** in `rules-settings.yaml` at the root, by `rules-set`. Every start of a session says which ones are.
- **A start says when nothing holds the rules.** The hook is asked with a step it must refuse, so a hook that is silent for any reason is named with the reason.
- **The clean-up of the memory counts no characters of core rules.** It proposes which of them could move to a check or a moment.
- **The generated settings gain three hooks:** the rules guard before a step, the look after a shell step, and the look at a turn's end.

### Guides and reference
- A new guide, `docs/guides/rules.md`: the levels, what you are asked, how to give a rule, take one apart, move the ones you have or turn one off, and what is not held. The reference in `mcp-server/TOOLS.md` has the section Rules, with a table of what holds on each host. The `README.md` is written again.
- The product's own texts pass its rule on writing, and a test holds them to it.

## 1.0.15 (2026-12-15)

An install on a machine that cannot build the sandbox is a trial of Duncan, and no setting runs a session outside the sandbox.

### New
- **A trial.** An install on a machine that cannot build the sandbox is a trial: a system that is not Linux, or Linux without bubblewrap 0.8.0 or later, or a kernel that does not let an ordinary user build one. The machine alone decides. A trial has the workflow: specs, plans and tasks with their closes and checks, memory, conventions, knowledge, the console's pages, heavy jobs and the tests of a change, and the night's jobs that start no model. It lacks everything Duncan starts by itself: a review, a benchmark, the recall check, the night's model jobs and the console's sessions. Each is refused with one sentence, `This install is a trial of Duncan, since this machine cannot build the sandbox: <reason>. ...`, which says why and what makes the install full, and nothing is started.
- **The install says what it is.** `models-status` gains `sandbox.install`: full, or trial with what it has and lacks and what makes it full. The upgrade's report says the same, and on a trial its `finding` is the first thing left to you. The first run's setup says it once: `setup` with the action `status` gains `install`, and the first act of `/start-here` tells it to the person. On a trial the console's first page shows one card in place of the form that starts a session.

### Changes
- **The setting that ran sessions open is removed.** `session-sandbox.yaml` at the root is no longer read: a session starts inside the sandbox or does not start, whatever the file says. `models-status` and the upgrade's report name the file while it is there and say it may be removed; nothing removes it. `models-status` no longer has the line `setting`.
- **The generated settings lose the three lines that guarded that file,** and so do the settings of the night's jobs and of a benchmark run.
- **The first page follows its list.** A new waiting session shows without a reload, which the page does not make while you have written in the form, while the form is sent or while the tab is hidden.
- **A session's last line is shown as its words** on the first page, without the marks of a link, strong words or code.
- **The first page says when this browser holds no pass,** beside the form, before any button is pressed.
- **The host's own message is shown as the host's.** The words it sends to go on with are labelled "Sent by the host" on the session's page.
- **A second start says how the first is used:** its pages can be read at its address, its buttons need the link its own terminal printed, and it is stopped before another is started.
- **A review on a trial is refused with the trial's sentence.**
- **The night's report** says `This night's sessions ran open, so no model job of tonight was sandboxed.` of a night that ran open, which only a night of 1.0.14 or earlier can have.
- **The agent rules say what an agent does on a trial:** asked for something that starts a session, it says that the install is a trial, why and what makes it full, and looks for no way round.

### Guides and reference
- The guide on the sandbox, `docs/guides/sandbox.md`, has a section on the trial in place of the one on running sessions open. The guides on the console's sessions, the review, the model setting and secrets and checks, the night's playbook and the reference in `mcp-server/TOOLS.md` say what is true now.

## 1.0.14 (2026-12-15)

The console starts, follows, answers and stops agent sessions from your browser.

### New
- **The console starts agent sessions.** On the first page of `serve`, pick a project or none, write what you want and press Start. The session is one opened at the root of the install as you would open it by hand, with its memory, rules and hooks, on the model setting's sign-in and inside the spending limit, and it runs in the sandbox. Where the sandbox cannot be built no session starts, and the page says why.
- **One host per install.** A second `serve` of the same install starts nothing and says where the first one is.
- **A link and a pass make a browser yours.** `serve` prints a link once, and the link opens once: opened a second time, from a terminal's scrollback or an agent's transcript, it opens nothing. Opening it makes that browser the one that may change things. The browser keeps a cookie for 30 days and a second value for the console's own address with its port, and every write of the console asks for both, so another server on the machine that is sent the cookie can do nothing with it. The link is kept in no file and no session ever has it. A browser that kept the pass of a console that was started again is refused until it opens the new link, and a browser that lost it needs the console started again.
- **What a session of the host may write.** The workspaces, the codebases and the scratch folder, as a session opened by hand at the root does. It cannot write the engine, the records under `assistant/`, the files at the top of the install, the hooks and settings of the install and of every repository in it, or each repository's git hooks and configuration. While a run goes, an empty folder may show where a repository has no such folder yet.
- **Approvals and questions are buttons.** A step the install's settings do not allow outright is shown whole, a command or the change to a file, with Allow and Refuse, and a refusal may carry words for the agent. There is no button that allows always. A question is shown with its choices as buttons, several where several may be picked, and a field for your own words. The session waits for as long as it takes, with no tab open too, and a waiting session shows on every page of the console.
- **Messages, the queue and the stop.** A message sent during a run waits, is shown as waiting and can be taken back. Stop ends the run and the agent's own programs with it, also while the session waits for an approval, and the conversation takes another message. At most three sessions run at once, a setting of the install, and another waits its turn and says its place in the line.
- **A session that was interrupted goes on at a click.** When the console stops, the session is listed as interrupted. Go on shows the words it will send: which step was open, that its outcome is unknown, and that the agent looks at what was done before it goes on.
- **Sessions opened elsewhere can be read.** The sessions of this install opened in a terminal, in VS Code or in the desktop app in the last seven days are listed apart and can be read, and nothing about them can be changed from the console.
- **What it costs is seen.** Each session shows its tokens and its cost as the command line reported them.
- **What a session says is shown as text.** Headings, lists, tables and code are drawn, and nothing from a session runs in the page. A link opens apart and shows its address, and the install's credential is hidden.

### Fixed
- **A write address named by a name every object has was taken for an address.** A name such as `constructor` is now an unknown command.

### Changes
- **Every write of the console asks for the pass, the writes that existed before among them.** A page that sent a write from a bookmark, such as an answer on the cards' page, is refused until you open the link once. The pages and the reads ask for no pass.
- **The memory hook prints nothing when a conversation is continued.** A session's memory is loaded when it starts and not again at each message. What the hook prints at a start and after a compaction is the same as before.
- **The generated settings deny an agent's edit of the host's records,** `Edit(**/assistant/host/**)` and `Write(**/assistant/host/**)`, and the sandbox shows the folder read-only.
- **A new setting, `hostSessionsAtOnce`,** in `config.json` at the root: how many sessions run at once, 3 when it is not set.
- **The agent rules gain a short section on the console:** an agent asked to open the console gives you the command for your own terminal and does not start the host itself, since the link is for your eyes. An agent never answers a step or a question of a session of the host, and never starts or stops one through the console. Those writes are yours.

### Guides and reference
- A new guide, `docs/guides/host-sessions.md`, says how to open the console, start and answer a session, what the guard protects against and what it does not, and how these sessions live beside the vendor's own apps. The guide on the sandbox lists what a session of the host may write. The reference of `serve` in `mcp-server/TOOLS.md` lists every address, the setting and the records under `assistant/host/`, and says that the tool `approve` of Duncan's MCP server is offered only to a session of the host.

## 1.0.13 (2026-12-14)

A change can be reviewed by a fresh session before a release, and the judgement of failing tests no longer speaks when it cannot know.

### New
- **`review-change` has one fresh session read a change.** With the project, the point the change starts from and a model, it starts nothing and answers with its plan: the repository, the two commits, whether work not yet committed is part of it, the files and lines, the size of the change's text, the documents and the kind of sign-in, with a confirm value. Run with that value, it starts one session in the sandbox, counted against the spending limit, and leaves a record under `assistant/reviews/{project}/` with the findings, each marked proven, shown or suspected. With `show` it prints a record again and starts nothing.
- **The reviewer works in a copy.** It reads the change and the repository, and may write a test or a script of its own and run it through `heavy-run` to prove a finding or drop one. The repository under review is read-only to it, it can install and fetch nothing, and the files it wrote are kept in a folder beside the record. The copy lies outside the install, so no instruction file of the install reaches the reviewer. A review is refused where sessions run open or the sandbox cannot be built.
- **A playbook, `/review-change`,** leads a session through it: it asks which model, shows what would be reviewed, waits for your yes, runs it, gives the findings in plain language and fixes on your word.
- **The release build says whether the commit was reviewed.** The answer of `release-build`, in a dry run and in a build, has a `review` field: that no review is on record, or the time and model of the last review, how many findings it had, and whether the files of the tree are the ones it read, with the number that differ and the first five names when they are not. It never stops a build, and the archive's record is the same with and without a review.
- **A guide,** `docs/guides/review.md`, says what a review is for, how to ask for one, what the reviewer is given and not given, what a finding is, what it costs and where the records are.

### Fixed
- **A test was called flaky when you took the change back while a close ran, and the task closed.** A close now gives no verdict and stays open when a file changed while its tests ran, names the files and asks you to run it again when the change is at rest.
- **A test was called broken before the task when a hook had started the check.** The hook's own environment, the folder variable of the host, Duncan's root variable and the marks of a started session, made a test fail that passes from a terminal. The jobs of a check now run without those three, whichever door starts them.
- **The hook that sends an agent back to its tests checked when it should not.** It ran the tests of a project each time a sub-agent paused while a job was still running in that project's codebase, and it checked every session Duncan started that could change nothing. It now skips both. A check in progress also counts as a job, so a second check of the same codebase does not start beside it.
- **Known failures stayed on the list for good.** Nothing took an entry off, so a test that was flaky once was named as known after it had long passed.

### Changes
- **A whole run that passes clears the package's known failures and names them.** `tests-for` prints the line, and a close of a plan carries it. A whole run during which a file changed clears nothing. Each new entry names the door that wrote it: task, plan or hook.
- **A close stays open when a file changes while it runs,** as above, and the rule on tests in the agent rules says to run a close when the change is at rest.
- **The agent rules gain a rule:** a review starts only when you ask for it in the conversation and confirm its plan, and the release build only reads the record.
- **The generated settings deny an agent's edit of a review's record,** and the sandbox shows the records read-only.

### Guides and reference
- The guide on releasing lists what the build's answer holds, the review field included. The guide on the sandbox lists the reviews' records among those a session cannot write, and the guides on checks and on targeted tests describe the new judgement. The command reference describes `review-change`, the review field of `release-build`, the new answers of `update-status` and the send-back hook.

## 1.0.12 (2026-12-12)

Every model session Duncan starts runs in a sandbox, and three small things the last release left are fixed.

### New
- **Sessions run in a sandbox.** The night's probe and memory compaction, a benchmark run and the recall eval run inside a sandbox built with bubblewrap. A session sees only what its job needs: the system's programs, the CLI, node and git, and the install and its workspaces, read only; its working folder and the folders its job names, writable; a temporary folder of its own. The rest of your home is absent, and the CLI's settings, hooks, plugins, skills and commands are read only, since a later session of your own would run them outside any sandbox.
- **Files of secrets read as empty.** Inside what a session can see, every file whose name is on the list of secrets files reads as nothing and cannot be written, moved or removed, and the credential file of your model setting is never visible. A script that opens the file itself, a name the shell puts together and a file reached through its folder, the three routes the guide on secrets listed as open, find nothing. A check with the installed CLI, against a stand-in that spends nothing, saw each of them refused.
- **No network but one door.** A session has no network of its own. On a key or a gateway the door is the key keeper, which listens on a socket only your user can enter and no longer on a port of the machine. On the subscription Duncan holds no sign-in, so the door passes the session's own encrypted connection on, unread, to the vendor's two hosts alone, and a host it refuses is named in the session's result.
- **A short environment.** A session gets the path, the home, the language, the time zone and the terminal, what its job adds and what the host needs for its sign-in. A token another tool keeps in your shell never reaches it.
- **Duncan's hooks and heavy jobs work inside.** The hooks of the install run in the sandbox and their log of activity is written. The records that say what an agent may do or what it has spent (the spending limit and its count, the known failures of the tests, the generated settings and hooks, the engine) cannot be written from inside. Heavy jobs are counted across the whole machine, inside and outside every sandbox.
- **A session that is cut ends outright.** A timeout, a stop and the night's stop end everything inside the sandbox at once. The session loses what it had not yet written and is counted at its cap.
- **A session is refused where the sandbox cannot be built.** The refusal says why and gives the line that installs bubblewrap: `sudo apt install bubblewrap`. The night skips its model work with the rule `model-sandbox` and runs its free jobs.
- **A setting runs sessions open.** `session-sandbox.yaml` at the root of the install, with the line `sessions: open`, runs the sessions Duncan starts outside the sandbox. Duncan keeps that setting and does not endorse it. The generated settings deny an agent's edit of it.
- **Every report says how a session ran.** A session's result, each job of the night's records and the morning report (a column `ran`), and a benchmark run's record say `sandboxed` or `open`. `models-status` says whether this machine can build the sandbox, with bubblewrap's version or the reason it cannot, and what the setting says. The dry run of `upgrade` carries the same part, named `sandbox`, with a `finding` when there is something to do.

### Changes
- **`housekeeping` no longer lists a branch the remote holds as safe to delete** when it judges the branches against a branch that only this clone has, since the branch may be the one the clone's work is published from.
- **The files every session loads name `heavy-run` in one line,** with the form of the command, so a session runs a heavy job through it from its first command.
- **The question before a raise of the spending limit is short.** The file is named on a line of its own, and the question reads `Type yes to write them: `, so a narrow terminal does not draw it twice as the answer is typed.

### Guides and reference
- A new guide, `docs/guides/sandbox.md`, says what a session sees, writes and reaches, how to install bubblewrap and tell that it works, what a refusal looks like, what a session that is cut loses, how to run sessions open and what the sandbox does not cover. The guide on secrets says which routes are now closed and what stays open, and the guide on the model setting says where the key keeper listens for a sandboxed session.
- The command reference describes the new parts of `models-status`, of the night's report and its gate rules, of a benchmark run's record and of the upgrade's report. The agent rules gain a line: the sessions Duncan starts run in the sandbox, and an agent whose command it refuses reports that and does not look for a way round. The night's guide and playbook explain the column and the lines of the morning report, and what a night does on a machine that cannot build the sandbox.

## 1.0.11 (2026-12-11)

Three rules the agents were asked to follow become checks that hold with any model, and the instructions every session loads say less, and say it plainly.

### New
- **A task closes only when its tests pass.** `update-status` with `done` runs the task's verify command and then the tests of the change through `tests-for`. If either fails, the task stays as it was, the command exits 1 and the answer holds a field `checks`: what ran, what passed, what failed with the command to run it again. If the runner cannot start for lack of memory, the task stays open and the answer says so.
- **A failure the change did not cause does not block it.** Duncan runs the failing test once more, and a pass means it is flaky; it then runs it on the code the work started from, taken out of git into a temporary folder, and a failure there too means it was broken before the task. The task closes, the test is named in the answer and recorded in `assistant/tests/{project}/known-failures.json`, which the generated settings deny a session to write.
- **A plan closes only when the whole suite passes.** `complete` runs the whole suite of the project's codebase once, after every task is done, when the plan names files in it, and not again when the files have not changed since it passed. A failure names the failing tests, those the picks had missed among them.
- **An agent is sent back to its failing tests.** On Claude Code, a hook runs when a sub-agent that changed a file, or a session Duncan started, ends its turn, and sends the agent back with the failures when its change breaks a test. It does so once. A session you opened yourself is never touched.
- **Files that hold secrets are out of reach.** One list names env files of every name, private keys, the SSH, cloud, container and git credential folders of the home, the vendor's remote-control token and the credential file of your model setting. The generated settings deny reading them, for your sessions and for every session Duncan starts: the night's, the benchmark's and the model setting's. `withoutShipped` lifts an entry, and the upgrade names it.
- **A guard on shell commands.** A hook before every shell command refuses one that names a file of the list, by a path, behind a pipe, as an argument or in an inline script, with the reason and the command to use instead.
- **`env-names` checks a configuration without reading it.** It answers with the names an env file defines, and the host of a value that is an address, never a value, for a file in the project's codebase.

### Changes
- **The generated `CLAUDE.md` loads `AGENTS.md`** with the host's own import line and adds only the part for Claude Code, so a session reads each line of the shared text once. The files of the other hosts are as before.
- **The instructions say it in plain words.** The agent rules and the init files lose capitalised words, bold that raised the voice and a few lines that only repeated what the folders and the command help show. No rule changed its meaning.
- **The rule on tests in the agent rules** says that the tests of the change run while work goes on, that Duncan checks a task and a plan when they close, and that the whole suite runs once at the end of a plan that changes code and every night. It replaces the whole suite before a release.

### Guides and reference
- A new guide, `docs/guides/secrets-and-checks.md`, says what is protected, what stays open until the sandbox (a script that opens the file itself) and how to read a refusal. The command reference describes the checks at the close of a task and a plan, the known failures, the send-back hook, the list of secrets files, the guard and `env-names`.

## 1.0.10 (2026-12-11)

The tests of a change, picked, run and remembered by one command, and three small things the last two releases left open.

### New
- **`tests-for` runs the tests of what you changed.** Given a project, it picks the test files that exercise the change, says why each was picked (the test changed, it reaches a changed file through imports as Jest itself tells, it names a changed file that nothing imports, or a line of the project's map says so), says how many of how many that is and which changed files no test was found for, and gives the `heavy-run` line that runs them. With `run` it runs them through the heavy-job runner, builds first where the map names a build that is due, and exits with the tests' code. It reads git in the project's codebase and changes nothing there, and starts no model.
- **It remembers what passed.** A pass keeps the state of the files, so the next call tests only what differs from it, however many commits lie between, and a call with nothing changed says what passed and when and runs none. A failure keeps the earlier state, so the same tests stay picked until they pass. A call may name files or a commit instead, and `again` runs the last picks once more. The state is machine data under `assistant/tests/{project}/` and is never tracked.
- **A map says what no import shows.** `test-map.yaml` in the project's folder of its workspace holds lines of the form: when files like these change, run tests like those; patterns that call for the whole suite; and the command that builds and the files it builds from. It adds nothing to the project's repository, a wrong line is refused with its line number and field, and without a map the other sources still work. The guide is [`docs/guides/targeted-tests.md`](docs/guides/targeted-tests.md).
- **The whole suite runs when it is due.** When the map marks a changed file as shared, when the configuration of the tests or the packages changed, when more than half of the test files are picked, or when asked, and the answer says which. The whole suite also runs before a release and every night; a whole run is not repeated on files that have not changed since it passed.
- **What the picks missed is found.** When a whole run fails a test that no pick since the last whole run that passed had chosen, the answer names it as missed with the files that had changed, so a line can be added to the map, and the night's morning report shows it under the tests job.
- **Agents follow the rule.** The agent rules say a change is tested with the command while work goes on, and the plan review flags a task whose check is the whole suite unless it is the plan's last.
- **A shipped permission can be taken away.** The key `withoutShipped` of `config.json` lists entries of the generated host settings you do not want, written as the generator's own reports print them, such as `permissions.allow: "Bash(npm:*)"`. They are left out at every generation and upgrade, an entry that is not shipped is reported by name, and a denial left out is named in the answers of `gen-init-files` and `upgrade`, since it is kept and not endorsed.

### Changes
- **A session on the subscription keeps to its address.** Sessions the night, memory compaction and the benchmark start on the subscription get the vendor's address in settings of their own, so a settings file in the session's folder cannot send them elsewhere. Sessions on a key or a gateway were safe from it since 1.0.9. Everything else about the subscription stays as it was.
- **The ignore file leaves out `/assistant/tests/`,** where what passed is kept, beside the line of `/assistant/models/`.
- **The version's test no longer moves at each release.** It compares the package file, the lock file and the newest entries of the changelog and the upgrade notes with each other.
- **The help line of `night-report` no longer calls every cost notional.** It does so only on the subscription.

### Fixes
- **A web page of another site can no longer change anything through the console or the annotation proxy.** While `serve` or the annotation proxy ran, a page open in the same browser could send it a change, such as a task's status or a mark for an agent to read. Both now refuse a change that comes from another site's page or is not sent as JSON, and the console answers only under this machine's own name.

### Guides and reference
- The command reference describes `tests-for`, the map, the files it keeps and the list of shipped entries a person leaves out; the night's guide shows the standing job that runs the whole suite through the command.

## 1.0.9 (2026-12-11)

Where model sessions get their models, a limit on what they may cost that only you raise, and the night shift under each of the three places.

### New
- **Three places the models can come from.** The subscription, as before and by default; a key from the vendor; or a gateway, a proxy of your company's in front of the models. `models-setup` sets one on this machine and tests it by asking the service for its list of models, which runs no model and costs nothing. The credential is named by the path of a file outside the install and every workspace that only you can read; it is never printed, logged or recorded. A gateway's address is shown first and trusted only once you confirm it. The shared part (address, credential kind, model names) can live in a workspace's `modules.yaml`.
- **Model names come from the setting.** A job asks for a class of model, light, standard or frontier, and the setting says which model each class is. With no names set the models are the ones used until now.
- **`models-status` says what the next session would use.** The sign-in, the address, whether the credential is in place, the model names, a hold, what in your environment a session does not get, and on a key or a gateway what is spent and left today and this month. It reads and sends nothing, unless a gateway is asked for its key's budget with `check`.
- **A key keeper stands between a session and the service.** On a key or a gateway a session is given an address on this machine and a pass, never the credential. The keeper passes on only what a session needs, follows no redirect, stops working when the session ends and ends the session at once when the service refuses the credential.
- **A hold stops every session when one signs in the wrong way.** A session found using something other than the setting is ended, and none starts until `models-setup` is run again.
- **A spending limit that only a person raises.** `spending-limit.yaml` holds the dollars per month, per day and per session, and the share at which a warning shows. Before each session on a key or a gateway the cost it may reach is set aside and counted, a session that would pass an amount is refused with the amount, what was spent and how to raise it, and the CLI is given the session's cap. `models-limit` changes the amounts after you type `yes` in a terminal and refuses, with the line to type, inside an agent's session or with no terminal. Nothing ships in the file.
- **The night shift under each sign-in.** On the subscription it works as it did. On a key the spending limit decides, on a gateway the key's budget at the gateway where it can be read and the amounts where they are set, and with neither no model work runs. A session refused over money ends the night's model work, and no probe runs off the subscription. The morning report names the sign-in and gives what the night counted and what is left, and calls a cost notional only on the subscription.
- **`docs/guides/model-setting.md`.** How to set up each of the three, what to set at the vendor for a key, how the limit works, what it does not cover and what the key keeper can and cannot do.

### Changes
- **The shipped settings file gains denials.** It denies agents `models-limit`, edits to `spending-limit.yaml` and edits under `assistant/models/`. The settings of the sessions the night, memory compaction and the benchmark start deny the same and edits to `config.json`.
- **The ignore file leaves out `/assistant/models/`,** where the count of what sessions cost and a hold are kept, beside the line of the pages of what changed.
- **A key in the environment is taken away from sessions off the subscription.** On the subscription the night still refuses to start with one.
- **The recall eval and the benchmark rounds start their sessions through the setting,** so on a key or a gateway they are counted against the limit and stop when it has nothing left.

### Guides and reference
- The command reference describes `models-setup`, `models-status` and `models-limit`, and the changed rules of `night-shift-run`, `night-report`, `benchmark-run` and `memory-recall-eval`. The agent rules say what an agent does when asked where the models come from or what is left to spend, the night's playbook and guide say what decides under each sign-in, and the benchmark playbook says a round costs money on a key or a gateway.

## 1.0.8 (2026-12-11)

What changed in the code, shown on one page when a session or a milestone ends, and curl and wget checked by the host again.

### New
- **`what-changed` makes the page of a change.** Given a project, a name, a title that states the outcome, a lead, the repositories with the commit the change starts from, and one to seven stops, it reads the change from git and writes `index.html` and `record.json` under `assistant/what-changed/{project}/{name}/`. The page opens with the outcome, then a map of the changed files in groups (code, tests, docs, the rest) with their sizes and the stops that show them, then the stops with before, now and the code, then every file in full, folded. Changed words are marked inside a changed line and the code is coloured for TypeScript, JavaScript, JSON, HTML, CSS, SCSS, Python, shell, YAML and Markdown.
- **The command reads any change git can see.** A range of commits, or everything since a commit up to the files as they are now, with staged, unstaged and new files that are not ignored; several repositories and worktrees on one page. The repositories are only read.
- **It refuses what is not there and says every problem at once.** A file or lines that are not part of the change, a note on a line the piece does not show, more than seven stops, a stop without its before or now, and words that name a task, requirement, criterion or milestone by its identifier are reported together, each naming its stop, and nothing is written.
- **Nothing is hidden in silence.** Each piece says how many changed lines of its file it leaves out and links to the file in full. Lock files, generated and minified files, binary files and files with more than 2,000 changed lines are listed with their counts and not drawn. Environment files and private keys are listed and never shown.
- **The page is safe to open and does not change.** All text from the change is escaped, the page loads nothing from outside and its policy allows its own style and script by hash. It holds everything it shows, so it reads the same after the work is committed or its branch deleted.
- **The page is easy to move through.** The stop numbers stay in view, J and K and taps move between stops, the stop reached is briefly marked and the ones seen are remembered on that machine. It reads on a phone, in light and dark, and respects reduced motion.
- **Each piece opens in VS Code,** also from WSL. The setting `whatChangedEditor` in `config.json` turns the links off with `off`.
- **`serve` lists the pages.** A project's page lists its pages newest first, with the title, the date and the count of files, and opens them at `/what-changed/{project}/{name}`.
- **The `what-changed` skill and a step of `/wrap-up`.** The skill says how to choose the stops and write for a reader who was not there. `/wrap-up` makes a page when the session changed code, for the whole milestone when one was closed, and says so when there was no code change.

### Changes
- **`curl` and `wget` are no longer allowed unchecked.** The shipped settings file drops the two rules, so the host's own check sees them. A settings file that holds only what a release shipped, including these two rules, is rewritten by the upgrade for the new version; one with an entry of your own is still left as it is, and the report names that entry only.
- **The ignore file leaves out `/assistant/what-changed/`,** beside the dashboard's line.

### Fixes
- **A running night is never missed.** The file that says a night is running was rewritten in place, so a command that read it at that moment took it for no night at all, and could have started a second one. It is now swapped in whole.

### Guides and reference
- The command reference describes `what-changed` with its fields, refusals, files and setting, the line on settings names `whatChangedEditor`, and the entry of `serve` describes the pages.

## 1.0.7 (2026-12-09)

What taking 1.0.6 on two installs showed: an old engine folder could be called free while an agent file still loaded from it, and the root of an install still changed every day.

### Fixes
- **A path a host imports behind an at sign is read.** An agent file that loads a persona as `@engine/{version}/...` or by its absolute path behind `@` was read by neither the upgrade nor `engine-paths`, so the old engine folder was called free while that file still named it. Both now read and correct such a path and keep the sign. A path after an at sign inside a longer word, such as an address, is still not read.
- **The upgrade lists what `engine-paths` reads.** The upgrade's `stale` and `records` now cover every engine folder other than the one being taken, the old one and any older one a file still names. Before, they covered the folder being left only, and the two answers differed under the same field names.
- **An install's root no longer changes with daily use.** Its ignore file leaves out the metrics series (`/assistant/metrics/snapshots.jsonl`), which is written on that machine each day, and the shipped ignore file leaves out the record of the memory reminders used (`/assistant/self-improving/reminder-uses.jsonl`), as the product's own ignore file already did. An ignore file that exists is not touched.

## 1.0.6 (2026-12-09)

Moving an older instance into an install, and taking a release in an install, no longer leave what a person has to find by hand.

### New
- **`migrate-instance` takes `livedAt` and `keepName`.** `livedAt` is the absolute path the instance lived at, for a move whose source is a staging copy; without it the source is that path, as before. `keepName` says the new folder keeps its own name instead of taking the old folder's name at the switch. The short answer and the report name both values, and a `livedAt` that is not absolute, that lies inside the new folder or that holds it is refused with nothing written.
- **The switch fits the case.** With a copy as the source it renames the lived-at folder and never the copy, and names the copy as a folder you may remove once the check has passed. With `keepName` it renames nothing and every path in it lies under the new folder. A workspace that is no repository gets its `git init` before its add and commit. A step on the registration of the MCP server, in words and after the renames, names the folder the instance lived at.
- **Worktrees under `codebases/` are counted, and their pointers are rewritten when the new folder keeps its name.** The report counts the worktrees and their two pointer files and names the root the pointers name. With `keepName` the apply rewrites them inside the new folder only and the check accounts for them as rewritten by rule; the source is never written.
- **The stale list of a move holds what is stale.** Mentions of the lived-at root are found by the absolute path and by the path from the home folder. A mention that resolves from its own file's folder or its project's folder is left out, and so is one with no path that will exist; the answer counts those by reason under `notListed`. Scripts ending in `.js`, `.cjs`, `.ts` and `.py` are read, by the move and by the upgrade.
- **A placement settles a file that matches no rule.** A placement that names the file or a folder above it, with a destination or with `leave` and a reason, lets the plan go on, and the refusal for an unsettled file names placements. `.env` and its local variants at the root are instance files and are copied.
- **The report names what the move replaces, carries and leaves.** It lists the lines of the old ignore file that the install's does not hold, flags a carried settings entry that names a path the plan moves, leaves Python's compiled cache behind with its reason, and says when the report file lies inside the new folder where the first commit would take it.
- **Notes kept per project under `assistant/projects/` move with their projects.** The workspace migration plans each such folder into the `.personal` folder of its project and rewrites the mentions of the old path. A folder with no project stays and is named, with the sentence that the moved notes lie inside the workspace's repository.
- **The upgrade of an install lists every live file that names the old engine folder, and `engine-paths` corrects them.** That is every file of each mounted workspace, scripts and project descriptions among them, and the agent files of your own under `.claude/agents` and `.gemini/agents`. A pointer is corrected when its target exists in the engine folder in use. Records are counted and never changed.
- **`engine-paths` says for each engine folder not in use whether it is free.** The answer gains `folders`: for each, its path, the live mentions that still name it, the ones the command cannot correct, and `free`. A record never holds a folder back.
- **`tools-install` names the lock file.** The dry run and the applied answer carry `lockFile`, the path of the lock file beside the workspace's package file and whether it exists.

### Changes
- **The applied upgrade no longer calls the old engine folder free to remove.** It says the folder is left as it was and may be removed once `engine-paths` reports it free, and gives the command. No command removes an engine folder.
- **An install's repository leaves the dated night records out.** The ignore file of a new install and of one laid down by the move holds `/assistant/night-shift/nights/`; the standing jobs file stays tracked. An ignore file that exists is not touched.
- **The release build and its smoke test remove their temporary folders however the run ends.** A working folder given with `workDir` is still kept.
- **The refusal of `migrate-instance` for a root with no `instance.yaml` names the section of the upgrading guide** for an instance from before workspaces.

### Guides and reference
- The upgrading guide has a section for moving an instance from before workspaces, says what the stale list of an install covers, that the checkpoint branch and the commit of an install's root cover one tracked line, that the apply never looks for the checkpoint branch, and when the old engine folder may be removed.
- The installing guide says the night's dated records are ignored and the standing jobs file is tracked. The releasing guide says a release that ends a rule names in its upgrade note the kind of memory to review.
- The guide on workspace tools names the lock file and why it is tracked, says any script in the workspace finds the workspace's packages, and covers a browser already on the machine, a tool with a package file of its own, tools on another driver, a page that fades in, and the further points for changing a tool written for the old rule.
- The command reference describes the new inputs and answers, the folders of `engine-paths`, `lockFile`, and says a host can keep a registration of the MCP server for the folder it was made in, so an old one is removed from inside that folder by the operator.

## 1.0.5 (2026-12-06)

A workspace has a home for the packages its tools need, and a scriptable browser is a capability of Duncan.

### New
- **A workspace has a package file of its own, and `tools-install` installs what it declares.** The file is `workspaces/{ws}/package.json`, made when absent, and the packages go to `workspaces/{ws}/node_modules`, which survives every upgrade. The default is a dry run that shows the file, the packages, the package manager's command line and the ignore rule, and writes nothing. Applied, it runs the package manager once in the workspace, makes sure the workspace's `.gitignore` holds `node_modules/`, and lists the installed versions. A name that is an option, a path or an address is refused before anything runs.
- **One supported browser driver, `playwright-core`, with `browser-check` and `browser-install`.** `browser-check` reads only: it says whether the driver is installed in the workspace and in which version, which browser builds that version needs and which are present, and the command lines that make it ready. `browser-install` fetches the driver's own matching browser by the driver's own installer; its default is a dry run, and it refuses with the `tools-install` line when the driver is absent.
- **Nothing downloads on its own.** No hook, script, upgrade, migration or night job names `tools-install` or `browser-install`, and a test holds it.

### Changes
- **The engine no longer declares the browser driver.** `playwright-core` is gone from the engine's package file and its lock file; nothing in the engine used it.
- **The rule on working tools says the new home.** A shared tool lives under `workspaces/{ws}/tools/`, a tool declares its packages in the workspace's package file and loads them by name, and a tool never names the engine folder or a version (`domains/it/agent-rules.md`).

### Guides and reference
- A guide, `docs/guides/workspace-tools.md`, says where a tool lives, how it gets a package, how a browser is made ready and checked, what to do behind a network that blocks the download, and how to change a tool written for the old rule. The documents index links it and the upgrading guide says an upgrade leaves installed tool packages alone.
- The command reference has a section for each of `tools-install`, `browser-check` and `browser-install`, and the help lists them.

## 1.0.4 (2026-12-06)

Duncan is under the Apache License 2.0 from this version, which is the first public release.

### New
- **The licence is the Apache License 2.0.** The text is in `LICENSE`, unchanged from the published one.
- **A notice file, `NOTICE`, names the copyright holder.** It ships with every export and every release archive, beside `LICENSE`.
- **The package names its licence, its author and where the project lives.** `mcp-server/package.json` and the lock file read `Apache-2.0`, and the package file gains the author, the repository, the home page and the issue tracker.
- **A deny-list pattern can be allowed in named files with `allowIn`.** In those files that one pattern gives no finding, and every other pattern and the secret checks still apply to them. A deny-list without it reads as before.

### Changes
- **`scan-personal` treats the notice file at the scanned root as it treats the licence file.** For both, at the root only, the deny-list is left out and the secret checks stay. A file of either name below the root is scanned like any other.
- **The agent rules say that no estimate is given.** A figure shown before work starts comes from a recorded run, named with its record, or it is `unknown`; after a run that spends model usage, what it consumed is recorded with the work (`domains/it/agent-rules.md`, Effort, Timeline, and Corrections).

### Guides and reference
- The readme has a section Licence and author with the terms, the author and the addresses of the repository, its releases page and its issue tracker. Its quick start clones from the project's address, and its section Version no longer names a number.
- The getting started guide and the setup guide clone from the project's address, and the installing guide names the releases page.
- The command reference describes `allowIn` in the deny-list's format and names the two owner files in the section of `scan-personal`.

## 1.0.3 (2026-12-05)

The workflow is complete from the command line, and the MCP server has one registration that holds across versions.

### New
- **`next-tasks` gives the available tasks of a milestone.** It answers what the MCP tool `get_next_tasks` answers, from the same logic, so a session with no server registered can do every step of the spec-first cycle. It reads only.
- **`sync-conv` gathers the codebase data for a convention review.** It answers what the MCP tool `sync_conventions` answers, where it used to refuse and point to the tool.
- **The launcher's word `mcp` starts the MCP server of the recorded version.** In an install, `./duncan mcp` hands over to the server of the version `instance.yaml` records, so a host is told once and the registration holds across upgrades. With any further argument the word goes to the command as before.
- **`engine-paths` corrects the pointers in memory that name another engine folder.** A dry run shows each with its file, line and the path it becomes; applied, it rewrites those whose target exists in the engine folder in use, names the others, and changes no record, no root file and no engine file.

### Fixes
- **The upgrade names the command that corrects its list.** Where it lists live files that still name the old engine folder, its answer carries `correctWith`, the line that runs `engine-paths`, and says so in what is left to you. The list takes from the root's top only the files the engine reads or writes there, so a file a person left at the root is no longer listed.
- **Wrappers and init files say how a playbook's lines are read in an install.** There the command line of a playbook is the launcher at the root and its paths into the engine's folders lie under the engine folder in use; every wrapper of the three hosts and every init file now says so, and the wrapper's marker names the launcher. Where the engine is the root nothing changes.
- **The init files, the agent rules and the plan review playbook name a command for every step.** The cycle has `next-tasks`, and the MCP server is presented as optional.
- **The first-run tutorial names the registration.** Its wiring act gives the line that registers the server for the layout at hand and the line that removes it, and its foundation act says an install arrives built.

### Guides and reference
- The setup guide and the pages for Claude Code, Cursor, VS Code and a generic stdio client give one registration and one removal for an install and for a root that carries the engine, and no registration names a path inside `engine/{version}/`. A form the host's documentation does not confirm was left out.
- The command reference has entries for `next-tasks`, `sync-conv`, `engine-paths` and the launcher's second word, and the command's help lists them. Both readme files, the getting started page, the surface matrix and the loading strategies guide say the command line covers every step and the server is an optional second surface.
- The upgrading guide and the `/upgrade` skill name `engine-paths` as what follows the upgrade.

## 1.0.2 (2026-12-03)

Fixes to how an install takes a later version, found on the first real upgrade of an install, and one eval row.

### Fixes
- **The dry run of an upgrade shows the notes of the version being taken.** In an install the upgrade read the notes of the old version's folder and showed none. It now reads them from the folder of the command that runs it.
- **An upgrade of an install writes the root's files itself.** After the version is recorded it writes the init files, the launcher, the host settings and the command wrappers of the three hosts from the new engine folder, so no root file names the old folder and no command is left to run by hand. The dry run names what the apply will write, and the answer lists what was written and which wrappers were removed. A failed migration writes none of them.
- **An upgrade started from the wrong place is refused.** A command that does not sit in the root's engine folder, or sits in a folder not named after its version, writes nothing and names the folder it has to sit in. The old version's command, asked to upgrade while a later version is unpacked, says which one and gives the command line that runs it.
- **The answer fits a root that is no repository.** It names no checkpoint, no commit message and no git command there. In an install it asks you to start a new agent session and says the old engine folder is left as it was.
- **The upgrade lists the files that still name the old engine folder.** Live files of the root and the workspaces are listed with their lines and the path that resolves now; mentions in plans, decisions and the like are counted. Nothing is rewritten.
- **`engine-verify` checks the folder it sits in.** From a later version's folder it checks that folder before the upgrade and says it is not the folder in use yet. The answer gains `inUse` and `recorded`.
- **The eval row that checks recall cites the memory index holds in an instance with workspaces,** and a test runs the whole shipped corpus in an install with workspaces.

### Guides and skills
- [`docs/guides/upgrading.md`](docs/guides/upgrading.md) and [`docs/guides/installing.md`](docs/guides/installing.md) describe the route as it is: the new engine folder, its check, the dry run, the apply, the check through the launcher and a new session.
- The `/upgrade` skill has a route for an install, found by what is on disk, beside the one for a root that carries the engine.
- A test walks the whole route on an install with two engine folders.

## 1.0.1 (2026-12-03)

Fixes from the first installs, and three commands for changes that were done by hand.

### Fixes
- **The release archive no longer carries the engine's init files and command wrappers.** In an install they sat under `engine/{version}/`, where a session that read a file there loaded a second init file and a second list of every skill. The root's own files are still generated by `install-init`, and `engine-verify` reports the smaller folder as equal.
- **An answer over 64 KB arrives whole on a pipe.** Every command now finishes writing before it exits, for the JSON answer, the JSON error and the text formats. Exit codes and answer shapes are unchanged. A large argument that another process writes into the command's standard input is read whole as well, where it used to be refused as invalid JSON.
- **A stale build is named.** The tests that start the built command check it against the source first and fail with one line that names the stale build and `npm run build`.
- **`housekeeping` gives verdicts whatever the default branch is called.** After the usual candidates it takes the branch the repository's main checkout is on, and the new optional input `defaultBranch` names the branch to judge against.
- **The stale path listing finds mentions under a moved folder.** A file under a moved folder is matched by the longest moved prefix, inside quoted strings and after other text, and the path that resolves now is given with the rest kept. A sibling folder whose name only starts the same way is not a match.
- **The shipped recall eval row holds in an instance with workspaces,** and a carried standing jobs file no longer keeps the comment of a job the migration left out.

### New commands
- **`project-move`** moves a project to another workspace. Without `apply` it only reports. It lists the live files that still name the old path and never rewrites them, never runs git, and refuses a never-leaves project into a may-sync workspace.
- **`workspace-unmount`** takes a workspace out of `instance.yaml` and leaves its folder untouched. It reports the live files that still name a path under the folder.
- **`workspace-mount`** brings a workspace folder that exists back into `instance.yaml`.
- **`sync-wrappers` removes the wrappers of skills that no longer resolve,** such as those of an unmounted workspace. Only wrappers that carry the generated marker are removed, and the answer lists them in `removed`.

### Guides
- [`docs/guides/installing.md`](docs/guides/installing.md) covers an install from an organisation's repository that mirrors a release.
- [`docs/guides/releasing.md`](docs/guides/releasing.md) says which command builds a release when the maintainer's instance is an install.
- [`docs/guides/upgrading.md`](docs/guides/upgrading.md) says how an install takes a later version: the new engine folder, the upgrade, then the root's files written again.

## 1.0.0 (2026-11-19)

The first release. The numbering starts here: the numbers the engine used before are history and are kept below.

### An archive that carries what it needs
- **One release archive.** `duncan-1.0.0.tar.gz` holds the built command and the packages it runs on, with a checksum file beside it. A person installing needs Node and nothing else: no checkout, no package feed, no network. The lowest Node version it runs on is in `release.yaml`, at the top of the archive.
- **`install-init`** makes a folder an install. Unpack the archive into `engine/1.0.0/` of an empty folder and run the command from inside it. It writes `instance.yaml` with the engine version, a first workspace, `config.json`, a `.gitignore` that fits an install, a first-run state, and the generated files for every supported host. It runs no git and prints the command that would make the folder a repository. It refuses a folder that already holds an `instance.yaml` or an `mcp-server` folder.
- **`engine-verify`** compares the engine folder with `release.yaml` and names every missing, changed or added file. The engine folder is never written by any command, and this is how that is checked. `workspaces` now names the release and commit the engine folder carries.
- **The launcher `duncan`** sits at the root of an install and starts the command of the engine version `instance.yaml` names. Use it where a path into `engine/1.0.0/` would go stale at the next update: standing jobs, notes, and what you type. `night-shift-install` prints an action that names it, and `./duncan night` starts the night.
- **Suite figures travel with the archive.** An install has no source to count tests from, so the metrics snapshot reads the figures from `release.yaml`.

### For a maintainer
- **`release-build`** builds the archive from a tagged product tree into a folder outside it. Each step is a gate: a clean tree whose commit carries the tag `v` plus the version, the export with the personal data scan, the install of packages and the build, the suite as one heavy job, the cut to production packages, `release.yaml`, the archive with its checksum file, and a smoke step that unpacks the archive into a temporary install and uses it once with the network off where the system allows. The default is a dry run. `trial:true` skips the tag and clean-tree checks and names the archive as a trial. It reads git and never writes it: no tag, no upload, no push.
- **The same commit gives the same content.** Two builds list the same files with the same checksums, because `release.yaml` carries no build time.
- **Guides.** [`docs/guides/installing.md`](docs/guides/installing.md) and [`docs/guides/releasing.md`](docs/guides/releasing.md).

### An install from before workspaces
- Migration `001-legacy-to-main` carries the number 1.0.0, and an install that recorded nothing reads as 0.9.0, so such an install can still be brought forward with `upgrade`. An instance that recorded a number above 1.0.0 is not upgraded in place. It moves into a new install.

## Before the first release

Everything below was released under the earlier numbers, including an earlier 1.0.0. It is kept as it was.

### 1.2.0 — 2026-11-02

#### Memory that keeps itself small
- **Automatic compaction.** `memory-scan` says what needs compacting and whether a run is due, at no model cost. A model drafts a plan by the `compact-memory` playbook, and `memory-compact-apply` checks and applies it: it refuses a plan that would lose track of a rule, leaves anything major for you, archives originals and commits inside the workspace. The night shift runs it when a workspace is due; without the night shift a session-start line says so and it waits for you. Reminder sayings are folded into the use counts on each run.
- **Recall eval.** `memory-recall-eval` tests whether rules reach a fresh session, from a set you keep in the workspace. It prints a plan and runs only with the plan's confirm value.

#### Named Duncan
- **The engine is called Duncan everywhere.** The npm package is `duncan-mcp`, the MCP server `duncan`, the root override `DUNCAN_ROOT` (was `AI_INTEGRATIONS_ROOT`), the user cache folder `duncan/`, and the night-shift task `duncan night shift`. An existing clone renames its folder and re-registers the MCP server; a night-shift task installed under the old name is deleted and created again.

#### Workspaces and the boundary check
- **Workspaces.** Projects and personal files (profile, memory, decisions, growth, tasks, inbox, journal, reports) live in workspaces under `workspaces/{ws}/`, listed in `instance.yaml`. Each workspace has a sphere (a free label such as work or life), its own repository and a boundary: `never-leaves` stays on this machine, `may-sync` may be copied to another one. `workspace-init` creates one and prints its `git init` line, `workspaces` lists them, `where` finds a project. An install with no `instance.yaml` keeps working as one implicit workspace.
- **Memory that reaches the session.** The session-start hook now injects titles, within 9,000 characters, through `recall` with `titles:true`. Above about 10,000 characters Claude Code replaces a hook's output with a 2 KB preview, so a full index never reached a session. Full lines stay in each `MEMORY.md` and in `recall`.
- **Core rules, in full, every session.** A workspace's `memory/CORE.md` is printed ahead of the titles, within 3,000 characters across workspaces. Titles alone do not remind anyone, and the hook also runs when a session compacts, so these survive that too.
- **Reminders at the moment a rule applies.** A memory's frontmatter can name `triggers` (shell command patterns and prompt words) and a one-line `rule`. The `memory-reminder` hook injects the line on a match, with no model involved: at most three rules and 600 characters per event, each rule again only after 30 minutes. It never decides whether a command runs.
- **Topic memories.** A `topic_*.md` merges overlapping rules: it counts as a rule at session start, and answers to the self-improving loop for the keys it absorbed through `metadata.dedup-keys`.
- **Every command covers every workspace.** Milestones, metrics, usage and effort reports, the graph, knowledge search, the dashboard and the live server read all workspaces and tag each project with its own. A project name held by two workspaces is reported as a conflict, never merged. Memory is injected at session start under a heading per workspace, and a new fact goes to the workspace of the project it is about, else to the default one.
- **`boundary-check`** scans a `may-sync` workspace for the names of projects in `never-leaves` workspaces and for the patterns of the instance deny-list, and exits 1 on any finding. It is the gate a copy to another machine passes.

#### Product export and the personal-data scan
- **Engine manifest.** `engine-manifest.yaml` classifies every path as engine (ships and is replaced by releases), instance (your data, never ships) or neutralized (a file holding both, shipped in a neutral version). `product-classify` reports the counts and any path the manifest does not cover.
- **`scan-personal`** checks a tree against a deny-list of names, addresses, hostnames, project names and home paths kept as instance data, plus built-in checks for private keys and token-shaped strings. It prints file, line and pattern name, never the matched text, and exits 1 on any finding. The `LICENSE` file at the scan root names its owner, so the deny-list skips its text; the secret checks still read it.
- **`export-product`** builds the clean product tree from an instance: engine files copied, neutralized files written in their neutral form, empty folders with their READMEs, a fresh first-run state, then the scan, refusing to finish on a finding. A dry run shows the plan and writes nothing. It never runs git.

#### Upgrade and engine drift
- **`upgrade`** compares the engine version of the working tree with the one the instance recorded in `instance.yaml`, lists the pending migrations with the files each would move or rewrite, and prints the upgrade notes of every version in between. A dry run is the default. With `dryRun:false` it applies the migrations in order, records each one as it finishes and then the new version; a failing migration stops the run with its id unrecorded, and the next run continues there. It never commits.
- **Migration 001** turns a legacy install into one workspace named `main`: projects and personal files move into it and root-relative mentions of the old paths are rewritten in the moved markdown and YAML files. It refuses before writing when something would be overwritten.
- **`engine-drift`** lists the engine files this instance changed or lacks compared with the product version it last merged (the `product` remote, branch `next`), using read-only git. Neutralized files are listed apart as expected divergence, and a missing product ref is reported as unknown.
- **The `/upgrade` skill** walks an agent through a release: clean tree, fetch and merge by the operator, drift, dry run, the notes, a checkpoint branch, apply, and the commit message to use. [`docs/guides/upgrading.md`](docs/guides/upgrading.md) is the guide and [`UPGRADE.md`](UPGRADE.md) holds the notes for each version.

### 1.1.0 — 2026-09-06

#### Ask the repo
- **Knowledge graph.** `refresh-graph` derives a queryable index from the repo's own structured fields (specs, plans, milestones, decisions, the ledger) into `assistant/graph/`; `query-graph` answers a question from it, ranked by how tightly a fact bridges the things the question named, with an honest no-match. Every fact carries a validity window, so `asOf` answers as of a past date.
- **Facts before the model wakes.** A prompt hook (`.claude/hooks/recall-graph.sh`) injects the ranked facts for each prompt within a fixed byte budget; a session-start hook (`refresh-graph.sh`) keeps the index fresh. Both are silent on any failure.
- **Spoken names work.** A hyphenated name in the index matches its spoken form in a question (`annotation proxy` finds `annotation-proxy`); a predicate the question names (`implement`) wins ties.

#### Measure the repo
- **Eval corpus.** Rows under `domains/it/evals/rows/` assert properties of deterministic surfaces — `query-graph` and an allowlisted set of read-only commands (`activity`, `milestones`, `recall`, `timeline`, `validate`). `eval-run` runs them, `eval-baseline` records immutable baselines, `eval-delta` differences a candidate against the standing baseline regressions-first, `eval-mine` drafts rows from recorded plan-drift events. A trace surface evaluates what a run did, not only what it printed.
- **Model routing.** Playbooks declare a `model-tier` (`light` / `standard` / `frontier`); `set-model-tier` refuses a change without a green eval delta covering the skill's rows; `routing-report` digests routed-run and escalation events.
- **Metrics series.** `snapshot-metrics` appends one dated record over eight sources — corpus health, questions asked, graph size, test count, portfolio validation, cumulative effort, routing, ledgered milestones — to `assistant/metrics/snapshots.jsonl`; milestone completion captures automatically; `backfill: true` derives history from recorded baselines.
- **Questions store.** `query-graph` logs each question it answers; `record-question` captures the ones a session answered another way, with how well; `/wrap-up` harvests them. Eval sweeps never write to it.
- **Monthly effort report.** `effort-month` splits a month's working days across projects in proportion to attended time (quiet waits removed, named additions for work the tools cannot see), in half days that sum back exactly, with shipped and active milestones per project and a basis on every figure; the `/lead-report` skill composes the narrative around it and hands the numbers back to adjust before sending.
- **Waiting clock.** Prompt and stop hooks (`turn-marker.sh`) record when the agent went quiet and when the operator next acted; `activity` reports `waiting` and `attended` — effort with waiting-on-operator taken out, but only where nothing was running.

#### Point at the running app — annotate mode
- **`annotate-proxy`** fronts a running dev server (websockets and hot reload pass through), injects a selection overlay into HTML only, and never modifies the proxied project. Start it with a registry alias (`'{"alias":"my-app"}'`), or say "start annotate on my-app" — the `/annotate` skill does the same.
- **Launch registry.** `domains/{domain}/.personal/launch-registry.yaml` (gitignored) records how each frontend runs; `launch-ui` prints the dev-server command and the proxy invocation. One project may register several frontends via a `project` field.
- **Marks.** Point at an element, write a note, save: the mark lands under `assistant/annotations/` stamped with its project, and a pointer is appended to that project's `todos.md`. `marks` renders them ready to act on. The picker offers the full element stack under a click, lets you walk the ancestor ladder before saving, pauses CSS animation while armed, records what was animating, and anchors selectors on ids, purposeful attributes and author classes before falling back to structure.

#### Honest outcomes
- Tasks can close as `superseded` (with a required reason) and milestones complete with an `outcome`; `revert-milestone` annotates the ledger without deleting; `get_next_tasks`, the dashboard, `sync-history` and `validate` all understand the vocabulary.
- `validate` withholds findings on plans whose milestones are done, reporting them under `exempted` with a count.
- `milestones` classifies a project's work as active, completed, ready-to-complete or planned.

#### Design-system contract
- A project may declare its design system; `refresh-tokens` snapshots its tokens, plans carry a `uiWork` level, and `quality-gate` honors the declaration. The agent asks at plan time when work looks like UI and nothing is declared.

#### Front door
- README rewritten for 1.1: intro, table of contents, features grouped by what you do with them, documentation by theme, how to extend the repo.

#### Under the hood
- Hooks resolve through `CLAUDE_PROJECT_DIR`, so a session whose shell sits in a subdirectory still finds them.
- The three JSONL stores share one writer/reader; comments cite nothing outside the repo; the test suite grew from 546 to 1,430.

**Still open from 1.0:** the swappable-loader thesis has not yet been proven end to end on a non-Claude client.

### 1.0.0 — 2026-07-28

The stranger-usable cut: clone, initialize any supported LLM, run a full spec → plan → execute → complete cycle unaided. Event log, control posture, web companion, decision timeline, first-run tutorial, feature map.
