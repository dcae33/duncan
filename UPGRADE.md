# Upgrade notes

What to read and do when you take a release into an existing install. One section per engine version, newest first. `node mcp-server/dist/cli.js upgrade '{}'` prints the sections between the version your instance recorded and the one you are moving to. The full procedure is in [`docs/guides/upgrading.md`](docs/guides/upgrading.md). A release's feature list is in [`CHANGELOG.md`](CHANGELOG.md); this file holds only what needs your attention.

## 1.0.29 (2026-12-29)

### What changed

- **Nothing to migrate.** `upgrade` records 1.0.29 and has nothing else to apply. Shared pages are off until a project's `project.md` has the line that turns them on.

### What you need to do

- **End all sessions of the console and stop it before you start the new one,** and let heavy jobs finish first. Do not run two versions side by side on one install.
- **Start a new agent session,** as after every upgrade.
- **To share pages, everybody who shares takes 1.0.29 first.** 1.0.28 does not know the line and reads nothing of `docs/project/`. Then follow `docs/guides/shared-pages.md`.

### Good to know

- **No team has used shared pages yet.** What was tried and what the fingerprint cannot see stands in `CHANGELOG.md`, under "Known and open".
- **Going back to 1.0.28 hides shared pages; it deletes none.** 1.0.28 reads neither `docs/project/` nor the folders named `_carried` where carrying moved your own pages. So `find`, the search, `knowledge-drift`, the graph and `validate` answer as if the project had neither pages nor decisions, and say nothing about it. To keep them, take the main branch into your clone and pull, then run `knowledge-place` with `"to":"workspace"` and say yes to it **before** you go back: 1.0.28 then reads the pages that were copied back. The pages in the repository stay for those who go on. Then follow "Going back to the version before" in `docs/guides/upgrading.md`; `upgrade` of 1.0.28 refuses to go backwards.

## 1.0.28 (2026-12-26)

### What changed

- **Nothing to migrate.** `upgrade` records 1.0.28 and has nothing else to apply. The review with marks, the console for a program, names, reaches, caps and connected projects are each off or unused until you ask for them.
- **A model setting with an entry for a gateway beside `key` or `subscription` is refused.** 1.0.27 dropped such an entry in silence and sent the sessions to the vendor. An install that has one starts no model session until it is put right.
- **The console of 1.0.27 can be held still by a session.** A named pipe in place of a file that the console reads stops it, with every session in it. 1.0.28 reads such a file no more.
- **The checks of your benchmark tasks have to be made again,** since they ran outside the sandbox. A task whose tests need a program in your home folder, the network or a git name fails there until you change it: read "Where a task is graded" in `domains/it/benchmarks/README.md`.
- **The first `refresh-graph` in an install with workspaces makes the graph anew,** once.

### What you need to do

- **End all sessions of the console and stop it before you start the new one,** and let heavy jobs finish first. Do not run two versions side by side on one install.
- **Run `models-status`.** If it refuses the setting, take the entry it names out of `models` in `config.json`, or set `signIn` to `gateway`.
- **If you had meant a gateway there, renew the key.** Your sessions never reached the gateway. With `signIn` `key` the credential in your file went to the vendor, in every session and in the test that `models-setup` makes. Have the gateway give you a new one, put it into the file, and run `models-setup` again.
- **An address that stands only in a workspace's shared part** is not refused with `key` or `subscription`. `models-status` says that it does not count.
- **Before the next benchmark round, run `benchmark-task-check` for each task.** It starts no model. A trial install refuses it: run it in your own.
- **If the console of 1.0.27 has stopped answering,** look for a pipe from the install's root: `find -L workspaces codebases assistant .ai/scratch -type p`. Stop the console, take the pipe away and go on with the upgrade.
- **Start a new agent session,** as after every upgrade.

### Good to know

- **A grade from before and one from now were made in different places.** A record made inside says so under `sandbox`. A test may have passed outside and fail inside, so bear that in mind when you compare rounds.
- **What no person has tried.** All of this is held by tests and by attacks written for it, with a stand-in for the model:
  - a review with marks, by a real model or on a plan somebody waited for;
  - a console run by a program somebody uses, over days;
  - a session with a reach on real work, and whether being asked before every shell command is bearable;
  - a real gateway that reads the header with the name, and a real bill beside the costs on the records;
  - a benchmark round graded inside the sandbox with real runs;
  - connected projects in anyone's own knowledge pages;
  - the new pages, looked at in a browser.
- **Still not tried from 1.0.27:** the console after a restart and after a sleep, handing work over in a real session, and a question asked from the phone.
- **Going back to 1.0.27** was not tried. From the code:
  - Take `hostProgram` out of `config.json` first. 1.0.27 does not know it and would start the console for a person, with a link.
  - Take `nameHeader` and `takenOut` out of `models`.
  - 1.0.27 does not list a session that has a name, a reach or a cap. The records stay where they are.
  - A plan reviewed with marks closes there without your approval being asked for.
  - A named pipe can hold the console still again.
  - The benchmark grades outside the sandbox again: run it only on tasks and texts you trust.

## 1.0.27 (2026-12-26)

### What changed

- **Nothing to migrate.** `upgrade` records 1.0.27 and has nothing else to apply. Handing work over, the service, the console on an interface and the page of now are each off until you set them up.
- **The upgrade adds two lines to the generated settings file.** They keep an agent from the tables that turn the stand-ins of a hand-over back into names. A settings file with entries of your own is left as it is, and the upgrade names the lines that wait.
- **More is refused to an agent on Claude Code:** a `keep` you were not asked about, a change of `instance.yaml` or of the `workspace.yaml` of a mounted workspace, and `rules-set`, `apply-proposal`, `promote` and `retire` given the whole text. In your own terminal they work as before.
- **`heavy-run` has a new exit code, 124,** for a run it ended itself: at the limit you set, or because Jest had finished and did not exit. A second `serve` on one install ends with 78, before it was 1. Scripts of yours that read these codes need a look.

### What you need to do

- **End all sessions of the console and stop it before you start the new one,** and let heavy jobs finish first. Do not run two versions side by side on one install.
- **Start a new agent session,** as after every upgrade.
- **For the service, a tunnel or a second person,** follow `docs/guides/home-network.md`. Print the description of the service again after each upgrade; `upgrade` reminds you.
- **For handing work over,** make your list of names first: `docs/guides/hand-over.md`.

### Good to know

- **A test that leaves something open now fails its run** where Jest says it did not exit. `--detectOpenHandles` names what is open.
- **Add three lines to the ignore file of a workspace you keep in git** if you begin to use the page of now and do not want the new places tracked: `**/projects/*/now.md`, `**/projects/*/later.md` and `**/projects/*/history/`.
- **What was tried of the console from outside:** one Android phone through a WireGuard tunnel, on the same WiFi as the machine. Not tried: a restart, a sleep, the way from outside the home, an iPhone, and two accounts on one machine.
- **Not tried by a person yet:** handing work over in a real session of Claude Code, and a question asked from the phone. Both are held by tests, and the hand-over was attacked by a separate checker with two installs side by side.
- **Going back to 1.0.26:** put an address in place of an interface's name in `hostNetwork`, and take the service out, since 1.0.26 has no part of either. It does not list questions, does not search `history/`, and does not keep an agent from the tables in `assistant/hand-over/`: close your hand-overs before, or delete that folder. The change back in `instance.yaml` is made by your own hand.

## 1.0.26 (2026-12-25)

### What changed

- **Nothing to migrate.** `upgrade` records 1.0.26 and has nothing else to apply.
- **The sandbox of the console's sessions is tighter.** The change notes say what it holds now and what a session can no longer do.
- **Git that Duncan runs by itself leaves out programs that a repository's own settings name,** such as a filter. Your own git settings hold as before.

### What you need to do

- **End all sessions of the console and stop it before you start the new one.** While the old console runs, start no session of the new version on the same install: the two do not see each other's lock, and a session could then write in a folder that is meant to be closed to it. The old sandbox is in use until you have started the new console.
- **If sessions of the console have worked in your codebases, look once at what git would run there.** In each repository, `git config --local --list --show-origin` lists the settings, and `.git/hooks` holds the hooks; those that end in `.sample` never run. There should be no hook, no program and no other folder that you do not know. A file named `commondir` directly in `.git` does not belong there.
- **Start a new agent session,** as after every upgrade.

### Good to know

- **A filter that only a repository names,** as git-lfs or git-crypt set up for one repository, is no longer used by Duncan's own git. Where that matters, Duncan refuses and gives the lines that allow it in your own git settings.
- **A session of the console needs a home folder it can write.** Duncan keeps a lock in `~/.local/state/duncan` of your account. Before, `/var/tmp` was enough.
- **A session starts a little slower:** about half a second on an install with 50 repositories.
- **Going back to 1.0.25** brings the old sandbox back. Do not start sessions from the console or a phone there.

## 1.0.25 (2026-12-24)

### What changed

- **Nothing to migrate.** `upgrade` records 1.0.25 and has nothing else to apply. Plans, sessions and test records from before are read as they are.
- **A close asks less by itself.** A task's proof is no longer run a second time on the code from before, except for mended faults, reviewed work and risky boundaries. To have it for every task as before, write `secondProof: every-task` into the project's test map.
- **The upgrade adds one line to the generated settings file.** It keeps an agent from the command that shows a pairing code. A settings file with entries of your own is left as it is, and the upgrade names the line that waits.
- **The console's first page has another order:** what waits, the box, then the other sessions.

### What you need to do

- **Start a new agent session,** as after every upgrade.
- **Stop the console and start it again** to have the new pages.
- **For your phone,** follow `docs/guides/home-network.md`. The console stays on this machine alone until you do.

### Good to know

- **`wholeSuite: at-night-and-release` is yours to set,** and only where the night job or your releases really run the whole suite. A version before this one refuses a test map that holds the line.
- **What was tried of the phone:** an Android phone with Chrome, once, on a home network with WSL. An iPhone was not tried.
- **Going back to 1.0.24:** take `wholeSuite` and `secondProof` out of your test maps first. 1.0.24 does not know `hostNetwork` and listens on this machine alone.

## 1.0.24 (2026-12-24)

### What changed

- **Nothing to migrate.** `upgrade` records 1.0.24 and has nothing else to apply.
- **The upgrade writes the start pages and the hosts' commands again.** They are shorter. What no longer stands on the start page is in `domains/it/agent-rules.md` or a guide.
- **The hook on messages gives passages of `find`** in place of the graph's facts, and says nothing on most messages.
- **A plan of a benchmark round may be refused** where one side is an install with no fact in memory and no knowledge page.

### What you need to do

- **Start a new agent session,** as after every upgrade.
- **For a benchmark task made before,** run `benchmark-task-check` again when its hidden tests may need an image or a file the task leaves out. An older check is still accepted.

### Good to know

- **A closed plan may end with a question about the project's knowledge.** A no leaves nothing behind.
- **Going back to 1.0.23:** the knowledge pages stay readable. Answer a waiting proposal of knowledge first, since 1.0.23 does not know that kind.

## 1.0.23 (2026-12-23)

### What changed

- **Nothing to migrate.** `upgrade` records 1.0.23 and has nothing else to apply.
- **The upgrade writes the generated settings file again.** Five of its hooks now run before or after PowerShell steps too. A settings file with entries of your own is left as it is, and the upgrade names the lines that wait.
- **More is refused than before.** A push or a commit written as `git.exe`, or handed to `cmd`, `powershell` or `wsl`, was let through and no longer is, on Linux and WSL too.

### What you need to do

- **Start a new agent session,** as after every upgrade.
- **On Windows, have Git for Windows installed.** The hooks need its bash.

### Good to know

- **PowerShell in Claude Code on Windows:** where Git Bash is installed, Claude Code leaves its PowerShell tool off while a settings file denies a Bash command, which Duncan's does. When you turn it on yourself, the hooks hold its steps.
- **`heavy-run` on Windows:** Git Bash changes an argument such as `/c` into a drive before a program gets it. Run a job that needs one through a script of the package.
- **Going back to 1.0.21:** nothing is kept that it cannot read.

## 1.0.21 (2026-12-23)

### What changed

- **Nothing to migrate.** `upgrade` records 1.0.21 and has nothing else to apply. Benchmark tasks, plans and records from before are read as they are.
- **A benchmark run no longer sees the install.** A configuration whose command runs a script from the install has to name the program itself, or have the script in the run's folder.
- **A command of your own for the agent** needs an argument with `{conversation}` when a task has corrections.

### What you need to do

- **Start a new agent session,** as after every upgrade. Its init files explain the new form of a path into the engine.
- **Run `engine-paths` once** to take the version out of the engine paths in your notes. It shows each change before it writes.

### Good to know

- **A heavy job started inside a benchmark run** is not counted with your other heavy jobs, nor they with it. Run no other heavy job beside a round.
- **Going back to 1.0.20:** its init files do not explain paths without a version, and it does not know the new fields of a benchmark round.

## 1.0.20 (2026-12-23)

### What changed

- **Nothing to migrate.** `upgrade` records 1.0.20 and has nothing else to apply. Session records, plans and test records from before are read as they are.
- **A new console session runs on the standard class.** Before, it named no model and the command line chose its own default, which may have been the frontier model. To keep that, pick frontier in the form, or set `hostSessionClass` or `hostProjectClasses` in `config.json`.
- **The upgrade adds three lines to the generated settings file.** They refuse an agent's edit of the note of a move of rules, the saved proposals and the records of the tests. A settings file with entries of your own is left as it is, and the upgrade names the lines that wait.
- **Some tests run once more.** The executable bit now counts, so each executable file of a repository reads as changed until the next pass. The first change of a version number still picks the whole suite, since the record from before does not hold what is needed to tell.

### What you need to do

- **Start a new agent session,** as after every upgrade.
- **Stop the console and start it again** to have the sign of work and the choice of the class.

### Good to know

- **A review recorded before this version** reads executable files as changed, so the release build may say that files differ since that review.
- **A session started before this version** names no model, as before, and its page says "No class was chosen."
- **Going back to 1.0.19:** its console reads the new session records and ignores the class. A session it changes loses its class.

## 1.0.19 (2026-12-18)

### What changed

- **Nothing to migrate.** `upgrade` records 1.0.19 and has nothing else to apply.
- **`/steward` became `/knowledge`.** The upgrade writes the hosts' commands again: `/knowledge` is new, and the command Duncan generated as `/steward` is taken away. On Claude Code `/steward` is then the host's own command, which is another thing.
- **The upgrade rewrites the generated settings file once more.** It loses four lines, `Write(**/spending-limit.yaml)`, `Write(**/assistant/models/**)`, `Write(**/assistant/reviews/**)` and `Write(**/assistant/host/**)`. Each keeps its `Edit(...)` line, which is the one the host reads. A settings file with entries of your own is left as it is, as before, and names only those.

### What you need to do

- **Start a new agent session,** as after every upgrade.
- **Say `/knowledge` where you said `/steward`,** also in notes or scripts of your own that name the command or the path `domains/it/playbooks/steward/`.

### Good to know

- **Going back to 1.0.18:** nothing is kept that 1.0.18 cannot read. Its upgrade writes `/steward` and the four lines again.

## 1.0.18 (2026-12-18)

### What changed

- **Nothing to migrate.** `upgrade` records 1.0.18 and has nothing else to apply. Plans made before need nothing: they are read, worked on and closed as they were, and a plan whose Done When names no command and no look runs no command at its close. One change reaches them: a task in the plan that nobody claimed now counts as not done, and `complete` names it; claim and close it, or close the plan as superseded with a reason.
- **A new plan has to say how each part of done is seen,** with a command or a look, and its proofs have to be able to fail. A verify such as `npm test | tail -5` is refused when the plan is made; write `npm test`, or begin the line with `set -o pipefail`.
- **A close takes longer:** the proof of a task runs a second time without the work, 8 to 9 seconds a task on this product's own tests.
- **The agents' rules changed** by the list of the workflow's rules: see the changelog. Control posture is now in `domains/it/control-posture.md`.

### What you need to do

- **Start a new agent session,** as after every upgrade.
- **Otherwise nothing has to be done.**

### Good to know

- **A plan with looks is built, not done,** until you say yes to them at the question Duncan puts to you. Until then it is named at the start of each session.
- **Going back to 1.0.17:** it reads the milestones' state as before and passes over what 1.0.18 kept there (the state at a claim, the proof of a close, the tests made weaker). A plan that is built and waits for your looks is closed by `complete` of 1.0.17 as done, without asking you; answer its looks first.

## 1.0.17 (2026-12-17)

### What changed

- **Nothing to migrate.** `upgrade` records 1.0.17 and has nothing else to apply. Coming from a version before 1.0.16, read the notes of 1.0.16 below too: they hold what changes for you.
- **Two things a rule could not do:** go in the move of your rules with nothing in its place, and hold a deletion by where it leads. No rule of yours changes by itself, and the rules the product ships are as they were.

### What you need to do

- **Start a new agent session,** as after every upgrade.
- **Otherwise nothing has to be done.**

### Good to know

- **Going back to 1.0.16:** it does not read a rule with the check `delete`, says so at the start of a session and holds nothing of it. Take such a rule away first, and take back with 1.0.17 a moved group in which you let a rule go.

## 1.0.16 (2026-12-17)

### What changed

- **Nothing to migrate.** `upgrade` records 1.0.16 and has nothing else to apply. The rules your workspaces have keep working as they are.
- **The upgrade rewrites the generated settings file.** It gains three hooks: the rules guard before a step, the look after a shell step and the look at a turn's end. A settings file that holds an entry of your own is left as it is, as since 1.0.12, and then **nothing holds the rules**: they are words a session reads. The upgrade's report names the entry, and `rules-status` says that the checked rules hold nothing. In an install the start of a session does not say it, since the old settings start the old version's hook.
- **An agent is refused more.** It makes no commit, push, merge or release and discards no work, however the command is written, and it writes nothing into a workspace's memory, profile or conventions without your yes.
- **What you keep is asked in two steps.** An agent saves it with `proposal-save`, and `keep` stops for your yes with the whole text. `apply-proposal`, `promote` and `retire` are refused to an agent and still work for you.
- **Every codebase gets two local files,** `CLAUDE.local.md` and `.claude/settings.local.json`, which lead a session started there by mistake to the root. The upgrade lays them, and its dry run names the codebases. A codebase that comes later gets them at the next start of a session at the root, which says so. Git is told to leave them out, in a list it never sends, and what you have in them stays.
- **A rule on writing is on.** In a file of text, what a chat program leaves of its markup and a placeholder never filled in are refused; other signs are shown to the agent when several stand together. The plans, notes and memory of a workspace are not looked at.
- **The core rules are no longer cut.** They come to every session whole, through the file `.ai/rules.md`.

### What you need to do

1. **Read in the upgrade's report whether the settings file waits.** If it does, move the entry it names to `.claude/settings.local.json` and run `gen-init-files` again. Until then no rule is held.
2. **If the root of your install is a repository,** add these lines to its `.gitignore`, since both hold machine data, the first with rules of workspaces that never leave the machine:

   ```
   /.ai/rules.md
   /assistant/rules/
   ```

3. **Start a new agent session,** so that it reads the new hooks and the rules. `rules-status '{}'` then shows every rule and, under `hosts`, whether this host holds them.
4. **Turn off what does not fit you,** one name a command. The rule on writing is three:

   ```
   ./duncan rules-set '{"action":"off","rule":"plain-writing"}'
   ./duncan rules-set '{"action":"off","rule":"plain-writing-commits"}'
   ./duncan rules-set '{"action":"off","rule":"plain-writing-guide"}'
   ```

5. **Move your rules when you choose,** or never. Do it after the new session has started: say that you want the rules of a workspace moved, and you are asked a group at a time. The guide is [`docs/guides/rules.md`](docs/guides/rules.md), under "Moving the rules you have".

### Good to know

- **Going back to an engine before 1.0.16:** take every moved group back first, the last one kept first. An older engine does not read the new rule files, so a moved rule would hold nothing there. The steps are in [`docs/guides/upgrading.md`](docs/guides/upgrading.md), under "Going back to the version before".
- **The hook for commit messages** goes into a repository only when you ask for it and say yes.
- **A rule always present that you keep in a session of the console** reaches the other sessions at the next start of a session outside the console.
- **If you publish releases of the product:** the line that `release-build` prints makes the release with notes that GitHub writes. An agent is refused that command, so you run it yourself.

## 1.0.15 (2026-12-15)

### What changed

- **Nothing to migrate.** `upgrade` records 1.0.15 and has nothing else to apply.
- **`session-sandbox.yaml` is no longer read.** An install that held it saying open now starts the sessions Duncan starts inside the sandbox, or, where the machine cannot build one, refuses them: the install is then a trial, which has the workflow and no session Duncan starts by itself. The upgrade's report and `models-status` name the file while it is there. It may be removed, and nothing removes it.
- **The settings file loses three lines when it is generated again:** `Edit(**/session-sandbox.yaml)`, `Write(**/session-sandbox.yaml)` and `Bash(*session-sandbox.yaml*)`. A settings file that holds an entry of your own is left as it is and listed as waiting, as since 1.0.12, and the lines go once you move that entry to `.claude/settings.local.json` and run `gen-init-files` again.
- **`models-status` no longer has the line `setting`.** It has `install`: full, or trial with the reason, what a trial has and lacks, and what makes it full.

### What you need to do

- **Read `sandbox.finding` in the upgrade's report.** It is set only on a trial, and it says why and what makes the install full.
- **To make a trial full,** install bubblewrap 0.8.0 or later, on Debian and Ubuntu with `sudo apt install bubblewrap`, and check with `models-status '{}'`, which then says `full`. A system that is not Linux has no way to be full yet.
- **Remove `session-sandbox.yaml` from the root** when you like: it does nothing now.
- **Otherwise nothing has to be done.**

## 1.0.14 (2026-12-15)

### What changed

- **Nothing to migrate.** `upgrade` records 1.0.14 and has nothing else to apply.
- **The upgrade rewrites the generated settings file once more.** It gains two denials, `Edit(**/assistant/host/**)` and `Write(**/assistant/host/**)`, for the records of the console's host. A settings file that holds an entry of your own is left as it is and listed as waiting, as since 1.0.12, and the new lines arrive once you move that entry to `.claude/settings.local.json` and run `gen-init-files` again. The sandbox holds the folder read-only whatever the file says.
- **The console's sessions need a new session of your own to start with.** The memory hook changed: it prints nothing when a conversation is continued. Hooks are read when a session starts, so start a new session after the upgrade.
- **Every write of the console now asks for the pass.** A page that sent a write from a bookmark is refused until you open the link that `serve` prints, once. The link opens once: a browser that lost its pass, or another browser, needs `serve` started again for a new link. The buttons need the pages' scripts. See [`docs/guides/host-sessions.md`](docs/guides/host-sessions.md).
- **A new setting, `hostSessionsAtOnce`,** in `config.json` at the root, is how many sessions the host runs at once. Without it the count is 3. A value that is not a whole number of at least 1 stops `serve` from starting and says what is wrong. No other command is affected.

### What you need to do

- **If the root of your install is a repository,** add this line to its `.gitignore`, since the host's record and its sessions are machine data:

  ```
  /assistant/host/
  ```

- **Start a new agent session** after the upgrade, so that it reads the new hooks.
- **To use the console's sessions,** start `serve` yourself in your own terminal, and open the link it prints in your browser. It opens once. Sessions run in the sandbox, so bubblewrap must be installed as since 1.0.12.
- **Otherwise nothing has to be done.**

## 1.0.13 (2026-12-14)

### What changed

- **Nothing to migrate.** `upgrade` records 1.0.13 and has nothing else to apply.
- **The upgrade rewrites the generated settings file once more.** It gains two denials, `Edit(**/assistant/reviews/**)` and `Write(**/assistant/reviews/**)`, for the records of the reviews. A settings file that holds an entry of your own is left as it is and listed as waiting, as since 1.0.12, and the new lines arrive once you move that entry to `.claude/settings.local.json` and run `gen-init-files` again. Until then the sandbox is the only line for the records of a session Duncan starts, and a session you open yourself has none.
- **A new command, `review-change`,** reads a change with one fresh session and spends model usage only when run with the confirm value of its plan. Nothing in the upgrade starts one. See [`docs/guides/review.md`](docs/guides/review.md).

### What you need to do

- **If the root of your install is a repository,** add this line to its `.gitignore`, since what a review found is machine data:

  ```
  /assistant/reviews/
  ```

- **Expect the first whole run of a project's suite after the upgrade to clear entries from its known failures.** A whole run that passes now takes the package's entries off the list and names them. That is intended: those entries had stayed on it after the tests passed.
- **Otherwise nothing has to be done.**

## 1.0.12 (2026-12-12)

### What changed

- **Nothing to migrate.** `upgrade` records 1.0.12 and has nothing else to apply. It regenerates the host settings and the init files; a settings file that holds entries of your own is left as it is and listed as waiting, as before.
- **Every model session Duncan starts now runs in a sandbox built with bubblewrap,** unless the install's setting says open. Where bubblewrap is not installed, or the system is not Linux, or the kernel does not let an ordinary user build a sandbox, the session is not started. See [`docs/guides/sandbox.md`](docs/guides/sandbox.md).
- **The upgrade report has a part `sandbox`,** before the migrations and the notes. It says whether this machine can build the sandbox and what the setting says, and its `finding` says what to do. Run the dry run with the command of the new version to see it: the command of the version before has no such part.
- **A new setting, `session-sandbox.yaml`,** at the root of the install, with the line `sessions: open`, runs the sessions Duncan starts outside the sandbox. Duncan keeps that setting and does not endorse it. A file that says anything else is wrong, and no session starts until you mend it.
- **The generated settings deny an agent's edit of the setting:** `Edit(**/session-sandbox.yaml)`, `Write(**/session-sandbox.yaml)` and `Bash(*session-sandbox.yaml*)`.
- **A session that works in the install can write two records only,** `assistant/activity` and `assistant/self-improving/reminder-uses.jsonl`. A session's start no longer refreshes the graph index, and the hook that sends an agent back to its tests remembers nothing from inside.

### What you need to do

- **Install bubblewrap,** version 0.8.0 or later:

  ```
  sudo apt install bubblewrap
  ```

- **Check that it works** with `node mcp-server/dist/cli.js models-status '{}'`. The part `sandbox` says `can build the sandbox: bubblewrap` with a version, and `sessions` says `sandboxed`.
- **Until bubblewrap is installed, no session starts.** A refused session says why and gives the line above. The night skips its model work with the rule `model-sandbox`, and its free jobs run. If you want sessions to run without the sandbox, write `sessions: open` in `session-sandbox.yaml` at the root; every report then says open.
- **If your `.claude/settings.json` holds entries of your own,** the generator leaves it as it is, and the three lines above that deny an agent's edit of the setting are missing from it. You can tell by the answer of `upgrade` or `gen-init-files`, which says the file holds entries of your own and was left as it is, or by searching the file for `session-sandbox`. Move your own entries to `.claude/settings.local.json`, which the host merges itself and no release touches, and run `gen-init-files` again: the file is then rewritten with the lines. Or add the three lines to the `deny` list by hand. Until then, a session Duncan starts has the sandbox as its only line for the setting, and a session you open yourself has none.
- **Let heavy jobs end before the first sandboxed session.** A heavy job started by the version before and still running when a sandboxed session starts may go uncounted by that session for as long as it runs.
- **Folders named `duncan-session-` with no numbers after the name,** left under `/var/tmp` by the version before or by a test, are not removed by Duncan. You can remove them by hand. A folder with numbers after the name belongs to the sandbox and is removed by Duncan.
- **Otherwise nothing has to be done.**

## 1.0.11 (2026-12-11)

### What changed

- **Nothing to migrate.** `upgrade` records 1.0.11 and has nothing else to apply. It regenerates the host settings and the init files; a settings file that holds entries of your own is left as it is and listed as waiting, as before.
- **`update-status` and `complete` can now refuse.** A task is set to `done` only when its verify command and the tests of its change pass, and a plan with files in a codebase is completed only when the whole suite passes. A refusal exits 1 with a field `checks` that names what failed and the command to run it again. A script of your own that sets a task to `done` has to handle that exit.
- **The generated settings deny reading files that hold secrets,** for your sessions and for every session Duncan starts, and a hook refuses shell commands that name them. Each denial you lift with `withoutShipped` is named by the upgrade. A script that opens such a file itself still can; see [`docs/guides/secrets-and-checks.md`](docs/guides/secrets-and-checks.md).
- **A new command, `env-names`,** answers with the names an env file defines, never a value.
- **Two new hooks** are registered in the generated settings: one before every shell command, and one at the end of a sub-agent's turn and of a session Duncan started. The second sends the agent back to its failing tests once.
- **The generated `CLAUDE.md` now loads `AGENTS.md`** and holds only the part for Claude Code.

### What you need to do

- **If a file of your own also loads `AGENTS.md`** (a `CLAUDE.local.md` with an import line for it, for one), it now loads twice, since `CLAUDE.md` already does. Take the line out of your file.
- **If a whole run or a test of your project fails for a reason that has nothing to do with a task,** the first close after it names the test as flaky or broken before the task and records it in `assistant/tests/{project}/known-failures.json`, which the ignore line of 1.0.10 (`/assistant/tests/`) already keeps out of git.
- **Otherwise nothing has to be done.**

## 1.0.10 (2026-12-11)

### What changed

- **Nothing to migrate.** `upgrade` records 1.0.10 and has nothing else to apply.
- **Nothing has to be done.** A new session picks up the command `tests-for`, and the rule in the agent rules, as soon as the version is in use.
- **A new command, `tests-for`,** picks, runs and remembers the tests of a change, with a map per project in `workspaces/{ws}/projects/{project}/test-map.yaml`. See [`docs/guides/targeted-tests.md`](docs/guides/targeted-tests.md) and [`mcp-server/TOOLS.md`](mcp-server/TOOLS.md).
- **Sessions on the subscription are held to the vendor's address** in settings of their own; their environment and arguments are as before.
- **The console and the annotation proxy refuse changes sent by a page of another site.** Restart them after the upgrade. A script of your own that posts to them has to send `content-type: application/json`.
- **A new setting, `withoutShipped`,** lists entries of the generated host settings you do not want. The upgrade names each denial left out.

### What you need to do

- **If the root of your install is a repository,** add this line to its `.gitignore`, since what passed the tests is machine data:

  ```
  /assistant/tests/
  ```

- **If you want the night to run the whole suite through the command,** change the `tests` job of `assistant/night-shift/standing.yaml` to the line shown in [`assistant/night-shift/README.md`](assistant/night-shift/README.md). That file is yours and the upgrade does not touch it.
- **Otherwise nothing has to be done.**

## 1.0.9 (2026-12-11)

### What changed

- **Nothing to migrate.** `upgrade` records 1.0.9 and has nothing else to apply.
- **An install that keeps the subscription has nothing to do.** With no model setting, sessions sign in as they always did and the night shift works as before.
- **The shipped settings file gains denials.** It denies agents the command `models-limit`, edits to `spending-limit.yaml` and edits under `assistant/models/`. The upgrade rewrites `.claude/settings.json` for the new version when it holds only what a release shipped. A file with an entry of your own is left as it is, and the report names that entry; add the lines below.
- **New commands `models-setup`, `models-status` and `models-limit`,** and a guide to the model setting, [`docs/guides/model-setting.md`](docs/guides/model-setting.md). See [`mcp-server/TOOLS.md`](mcp-server/TOOLS.md).

### What you need to do

- **If your settings file is your own,** add these lines to the `deny` list of `.claude/settings.json`:

  ```json
  "Bash(*models-limit*)",
  "Edit(**/spending-limit.yaml)",
  "Write(**/spending-limit.yaml)",
  "Edit(**/assistant/models/**)",
  "Write(**/assistant/models/**)"
  ```

- **If the root of your install is a repository,** add this line to its `.gitignore`, since the count of what sessions cost is machine data:

  ```
  /assistant/models/
  ```

- **If you move to a key or a gateway,** follow the guide: set the limit at the vendor first, then run `models-setup`, then set the amounts with `models-limit` in a terminal. No session starts on a key until the amounts are set.
- **Otherwise nothing has to be done.** A new session picks up the settings.

## 1.0.8 (2026-12-11)

### What changed

- **Nothing to migrate.** `upgrade` records 1.0.8 and has nothing else to apply.
- **`curl` and `wget` are no longer allowed unchecked.** The shipped settings file drops the two rules, so the host asks before it runs either. The upgrade rewrites `.claude/settings.json` for the new version when it holds only what a release shipped; a file with an entry of your own is left as it is and the report names that entry.
- **New command `what-changed` and a step of `/wrap-up` that makes a page.** The pages are written under `assistant/what-changed/` and listed by `serve`; see [`mcp-server/TOOLS.md`](mcp-server/TOOLS.md).

### What you need to do

- **If you want `curl` or `wget` allowed unchecked again,** add the rule to your local settings file, `.claude/settings.local.json`, which the host merges itself and no release touches:

  ```json
  { "permissions": { "allow": ["Bash(curl:*)", "Bash(wget:*)"] } }
  ```

- **If the root of your install is a repository,** add this line to its `.gitignore`, since the pages hold your projects' code:

  ```
  /assistant/what-changed/
  ```

- **Otherwise nothing has to be done.** A new session picks up the skill and the settings.

## 1.0.7 (2026-12-09)

### What changed

- **Nothing to migrate.** `upgrade` records 1.0.7 and has nothing else to apply.
- **The dry run of the upgrade may list more than before.** It now lists every live file that names an engine folder other than the one being taken, as `engine-paths` does, and a path a host imports behind an at sign, such as an agent file that loads a persona from the engine folder.
- **An agent file that loads from the old engine folder holds that folder.** Until 1.0.7, `engine-paths` could call the old folder free while such a file still named it.

### What you need to do

- **Show what `engine-paths` would correct, and apply it on your word:** `./duncan engine-paths '{}'` and then `./duncan engine-paths '{"dryRun":false}'`. Remove an old engine folder only when its `free` is true.
- **If you removed an engine folder after taking 1.0.6,** check that no agent file of your own under `.claude/agents` or `.gemini/agents` names it behind an `@`: the dry run of `engine-paths` lists any such pointer under `left`, since its target is gone. Point it at the engine folder in use by hand.
- **If the root of your install is a repository,** add these lines to its `.gitignore`, so the files written each day are no longer shown:

  ```
  /assistant/metrics/snapshots.jsonl
  /assistant/self-improving/reminder-uses.jsonl
  ```

  A metrics series tracked earlier stays tracked until you untrack it with `git rm --cached assistant/metrics/snapshots.jsonl`, which keeps the file on disk.
- **Otherwise nothing has to be done.**

## 1.0.6 (2026-12-09)

### What changed

- **Nothing to migrate.** `upgrade` records 1.0.6 and has nothing else to apply.
- **The dry run of the upgrade may list live files it did not list before.** It now reads every file of each mounted workspace and the agent files of your own under `.claude/agents` and `.gemini/agents`, not only memory. `engine-paths` corrects what it lists, on your word.
- **The old engine folder is removed only after `engine-paths` reports it free.** Its answer lists each engine folder that is not in use with `free`; no command removes the folder.
- **The lock file beside a workspace's package file is tracked.** `tools-install` names it, `workspaces/{ws}/package-lock.json`, and the package manager writes it.

### What you need to do

- **Show what `engine-paths` would correct, and apply it on your word:** `./duncan engine-paths '{}'` and then `./duncan engine-paths '{"dryRun":false}'`. A pointer it names under `left` has no target in the new folder and needs your hand. Remove the old engine folder only when its `free` is true.
- **Track the lock file** of each workspace that has tool packages: add `package-lock.json` beside `package.json` in that workspace's repository.
- **If the root of your install is a repository,** add this line to its `.gitignore` so the night shift's dated records are no longer tracked:

  ```
  /assistant/night-shift/nights/
  ```

  Nights tracked earlier stay tracked until you untrack them. The standing jobs file stays tracked.
- **Otherwise nothing has to be done.**

## 1.0.5 (2026-12-06)

### What changed

- **Nothing to migrate and nothing installed by the upgrade.** `upgrade` records 1.0.5 and has nothing else to apply. No package is installed and no browser is fetched.
- **A workspace can declare the packages of its tools.** The new commands `tools-install`, `browser-check` and `browser-install` are described in [`mcp-server/TOOLS.md`](mcp-server/TOOLS.md). The packages live in the workspace and an upgrade does not touch them.
- **The engine no longer carries the browser driver.** `playwright-core` left the engine's own dependencies, where it was only declared for tools to borrow.

### What you need to do

- **If a tool took a package through the engine folder,** change it as [`docs/guides/workspace-tools.md`](docs/guides/workspace-tools.md) describes, under A tool written for the old rule: declare the package, install it, load it by name and drop the engine path.
- **If your tools used the engine's copy of the browser driver,** install it in the workspace with `./duncan tools-install '{"workspace":"main","add":["playwright-core"],"dryRun":false}'` and fetch its browser with `./duncan browser-install '{"workspace":"main","dryRun":false}'`, naming your own workspace. Both default to a dry run, and `./duncan browser-check '{}'` says whether a browser will start.
- **Tools that took the browser driver from the engine stop until `tools-install` is applied.** The engine no longer carries the driver, so such a tool finds none until the workspace has its own.
- **A memory rule that sends tools to the engine's package file is out of date.** `engine-paths` may correct the path inside it and make it look current; rewrite the rule by hand to name the workspace's package file.
- **Otherwise nothing has to be done.**

## 1.0.4 (2026-12-06)

### What changed

- **Nothing to migrate.** `upgrade` records 1.0.4 and has nothing else to apply.
- **From this version the product is used under the Apache License 2.0.** The text is in [`LICENSE`](LICENSE) and the copyright holder is named in [`NOTICE`](NOTICE).
- **`scan-personal` lets the root `NOTICE` name its owner,** as it does the root `LICENSE`.

### What you need to do

- **Nothing has to be done.** A deny-list written for an earlier version reads unchanged. If you keep an identifier that is meant to stand in a few named files, such as an author's name in a readme, the optional field `allowIn` of a pattern lets that one pattern off in those files; see [`mcp-server/TOOLS.md`](mcp-server/TOOLS.md), under `scan-personal`.

## 1.0.3 (2026-12-05)

### What changed

- **Nothing to migrate.** `upgrade` records 1.0.3 and has nothing else to apply.
- **The upgrade of an install writes the new launcher with the root's other files.** The launcher gains the word `mcp`, which starts the MCP server of the recorded version.
- **Wrappers and init files carry a statement for an install** of how a playbook's command line and paths are read there.
- **`next-tasks` is new and `sync-conv` answers.** Both are commands now; see [`mcp-server/TOOLS.md`](mcp-server/TOOLS.md).

### What you need to do

- **If you registered the MCP server before, with a path into an engine folder,** remove that registration once and make it again through the launcher, as [`docs/guides/setup.md`](docs/guides/setup.md) describes: `claude mcp remove duncan`, then `claude mcp add duncan -- /absolute/path/to/root/duncan mcp`, and start a new session. It then holds across every later upgrade.
- **If the server was never registered, nothing has to be done.** It is optional.
- **Pointers in memory that name the old engine folder** are listed in the answer of the upgrade (`stale`), which gives the command line in `correctWith`. Show them with `./duncan engine-paths '{}'` and apply with `./duncan engine-paths '{"dryRun":false}'` on your word. Records keep what they said.

## 1.0.2 (2026-12-03)

### What changed

- **Nothing to migrate.** `upgrade` records 1.0.2 and has nothing else to apply.
- **Run the upgrade of an install from the new version's own folder.** Unpack 1.0.2 into `engine/1.0.2/`, check it with `node engine/1.0.2/mcp-server/dist/cli.js engine-verify '{}'`, and run `node engine/1.0.2/mcp-server/dist/cli.js upgrade '{}'` from there. Run from anywhere else, or from a folder not named after its version, it is refused and writes nothing. The steps are in [`docs/guides/upgrading.md`](docs/guides/upgrading.md), under Taking a release in an install.
- **The upgrade now writes the root's files itself.** The init files, the launcher, the host settings and the command wrappers are written from the new engine folder once the version is recorded. You no longer run `gen-init-files` and `sync-wrappers` after it.
- **The dry run shows these notes.** It also lists what the apply writes.

### What you need to do

Read the list of live files that name the old engine folder (`stale` in the answer, with the path that resolves now). The upgrade rewrites none of them: a rule in a workspace's memory, a note or a script that points at `engine/{old version}/` is yours to correct. The mentions in plans, decisions and the like are only counted. Then start a new agent session, so the host loads the new hooks and init files. The old engine folder is left as it was; remove it when you are done with it.

## 1.0.1 (2026-12-03)

### What changed

- **Nothing to migrate.** An install on 1.0.0 has no migration to run: `upgrade` records 1.0.1 and has nothing else to apply.
- **The new engine folder holds no init files and no command wrappers.** The release archive leaves out the engine's `CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `.cursorrules`, `.github/copilot-instructions.md` and the wrapper folders of the three hosts. This is intended: the root's own files are the ones a session should load.
- **An install upgraded with the 1.0.1 command writes its root files again by hand.** The 1.0.1 command records the version and nothing else. An install upgraded with it keeps init files, host settings and command wrappers that name the old engine folder until you run `./duncan gen-init-files '{}'` and `./duncan sync-wrappers '{}'`. From 1.0.2 on the upgrade writes them itself, so the two commands are needed only for the step to 1.0.1. The steps are in [`docs/guides/upgrading.md`](docs/guides/upgrading.md), under Taking a release in an install.
- **Nothing else needs a hand.** `project-move`, `workspace-unmount` and `workspace-mount` are new commands you may use from now on; see [`mcp-server/TOOLS.md`](mcp-server/TOOLS.md). A mirror of a release in an organisation's repository is installed as [`docs/guides/installing.md`](docs/guides/installing.md) describes.

## 1.0.0 (2026-11-19)

### What changed

- **First release.** The numbering starts here, and the numbers used before are history. A new install starts from the release archive: see [`docs/guides/installing.md`](docs/guides/installing.md). The notes below are for an install that was made before workspaces existed; it reads as 0.9.0, so `upgrade` brings it forward to 1.0.0.
- **Workspaces.** Projects and personal files now live in workspaces (`workspaces/{ws}/`), each with its own folder, repository and boundary (`never-leaves` or `may-sync`). `instance.yaml` at the repository root lists them. An install with no `instance.yaml` still works unchanged until it is migrated.
- **Upgrade.** `upgrade` compares the engine version with the one your instance recorded in `instance.yaml` and applies the migrations in between. `engine-drift` lists the engine files you changed against the product. The `/upgrade` skill walks an agent through a release.
- **Export.** `export-product`, `product-classify` and `scan-personal` build and check the clean product tree. They matter if you maintain the product; an ordinary install can ignore them.

### What the migration does to you

Migration `001-legacy-to-main` runs on an install that has no `instance.yaml`. It creates the workspace `main`, moves all projects from `domains/it/projects/` and the personal files from `assistant/` (profile, memory, decisions, growth, tasks, inbox, journal, reports) into `workspaces/main/`, and rewrites root-relative mentions of the old paths in the moved markdown and YAML files. Operational data stays under `assistant/`. If your instance already has an `instance.yaml` with workspaces, it does nothing.

### What you need to do after the migration

1. **Run the dry run first** and read the plan: `node mcp-server/dist/cli.js upgrade '{}'`. Every move and every rewritten file is listed. A conflict (for example a project name that already exists in `workspaces/main/projects/`) stops the apply before it changes anything.
2. **Keep a checkpoint branch** with the command the dry run prints, then apply with `upgrade '{"dryRun":false}'`.
3. **Commit the move.** `workspaces/main` is its own repository, so start it and commit there first (`git -C workspaces/main init`, then add and commit). Then, in the instance repository, check that `/workspaces/` is in `.gitignore` and commit the removal of the old locations together with the new `instance.yaml`. The instance repository's history keeps the old copies.
4. **Review the rewritten paths.** The apply lists every moved file whose old paths were rewritten. Skim a few. Files that were not moved can still name the old paths (scripts, hooks, notes under `assistant/`): `grep -rn "domains/it/projects" .` finds them.
5. **Check the result.** `node mcp-server/dist/cli.js workspaces '{}'` lists `main` with your project count, and a second `upgrade '{}'` says `current`.

### An instance with the engine at its root

An instance that has the engine at its root, as a checkout does, is not upgraded in place. It moves into a new install in a new folder with `migrate-instance`, and the old folder is read and never changed. In short:

1. Make an empty folder and unpack the release archive into its `engine/1.0.0/` folder (see [`docs/guides/installing.md`](docs/guides/installing.md)). Do not run `install-init`.
2. From the engine folder inside it, run the dry run and read it: `node engine/1.0.0/mcp-server/dist/cli.js migrate-instance '{"from":"/path/to/old","report":"/path/to/report.json"}'`. It writes nothing. A file that matches no rule stops it and is named.
3. Place or leave a path by hand with `placements` where the rule is not what you want, then apply: `migrate-instance '{"from":"/path/to/old","dryRun":false}'`. Run it from a plain terminal with no agent session open on the old folder, since a session writes its records there. It writes only inside the new folder, prints the old folder's fingerprint before and after, and ends with the check.
4. Run `migrate-instance '{"from":"/path/to/old","check":true}'` whenever you want to see again that nothing was lost.
5. Do the switch the apply prints, in the same sitting: rename the old folder, give the new folder the old name, create the scheduled task again from `night-shift-install`, commit what the migration added in each workspace. To go back, rename the two folders again.

Records (plans, decisions, todos, journals) are copied as they were and not rewritten. The report lists the live files that name a path that moved, with the path that resolves now, so you can correct them. A night job that ran the engine's own test suite is left out and listed, because an install has no suite. The full procedure is in [`docs/guides/upgrading.md`](docs/guides/upgrading.md).

### Not changed

Commands that take a `project` find it in any workspace without new arguments, so existing habits, plans and milestones keep working. Codebases stay in `codebases/` at the repository root.
