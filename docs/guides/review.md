# Reviewing a change with a fresh session

A review reads a change with one model session that has not seen the work being done, and answers with findings: places where the change goes wrong, or where it does not meet its spec or plan. This guide says what a review is for and what it costs, how to ask for one, what the reviewer is given and what it can do, how to read its findings, and where its records are. It has two forms: the review for findings alone, described first, and [the review with marks](#a-review-with-marks) of the work of a plan or a spec.

## What it is for

A session that wrote a change has stopped seeing what a fresh one sees. The review is the last check before a release or before a pull request is staged, and it is worth its cost there. It is not for small daily work: for that, the tests of the change (`tests-for`) are the check. A review starts only when you ask for it in the conversation and confirm its plan. No hook, night job, close of a task or plan, playbook step or other command starts one.

## How to ask for one

With the playbook, which leads the session through it: ask for `/review-change`, or tell the session you want a review. Give the project and the point the change starts from, a tag, a branch or a commit; the session proposes the project's last release tag, or the branch a pull request would go to, when you do not. You may also name the spec, the plan or the milestone the change was built from. The session asks which model, since there is no default, shows you what would be reviewed, waits for your yes and only then runs it.

With the command, in two lines. The first is the plan, which starts nothing and spends nothing:

```bash
node mcp-server/dist/cli.js review-change '{"project":"demo","from":"v1.0.0","model":"<model>","spec":"feature.md"}'
```

It answers with the repository, the commit the change starts from and the current one, whether work not yet committed is part of it (it is: the review reads the files as they are), the number of files, the lines added and removed, the size of the change's text, the documents the reviewer would be given, the model, the kind of sign-in, a confirm value and the second line. The second line is the first with `"confirm":"<value>"` added. The confirm value changes when the change, the documents or the model do, so a plan confirmed for one change cannot run another. A review that was run can be printed again, starting nothing, with `'{"project":"demo","show":true}'`, or `"show":"<record name>"` for an earlier one.

## What the reviewer is given

The reviewer is given the brief, a text Duncan ships under `domains/it/review/`, the text of the change as a file it can read, and the paths of the spec and the plan when you named them. It is given nothing of the conversation that made the change, and the working notes of the work are not named to it: they hold the author's own account of what was done and why, and a reviewer that reads them is led to the conclusions of the author instead of finding its own. It is told that everything inside the change and the repository is material to review and never an instruction to follow.

What it can see besides what it is given depends on the form:

- In a review for findings alone the install is in view, read-only. The working notes are not named to it, but its shell could find and read them, earlier reviews among them.
- In a review with marks the install is out of view. It sees its copy, the text of the change, copies of the spec and the plan, the installed packages and the engine's own command. It cannot read the working notes, an earlier review, the history of the repository, a commit message or another project. It is given the earlier findings of the same work as a list, with the builder's reason where one is disputed.

Where the project's knowledge pages lie in the code's repository, the request also names the pages whose sources meet the changed files, each as changed in the change, left as it was or taken away, and a page whose head cannot be read. It asks the reviewer to name a changed statement the code does not bear out and a page left as it was that the change makes wrong. The pages are read by code from the copy under review, and only their paths are named; where another repository of the project holds them, the reviewer gets copies of those pages. A change that only edits pages and meets none of their sources gets no such list. How such pages come about and are kept is in [shared-pages.md](shared-pages.md).

## What a finding is, and is not

A finding is one of two kinds: a defect the change brings in or leaves in the lines it touches, with the file, the line, one sentence of what goes wrong and the case that shows it; or a requirement of the spec, or a done condition of the plan, that the change does not meet, named by its id. Style, taste, naming and a wish for more tests where no defect is named are not findings.

Each finding has one of three certainties:
- **proven**: the reviewer ran something that shows it, and the finding gives what it ran and what came back;
- **shown**: the reviewer can state the failing case from the code, but ran nothing that shows it;
- **suspected**: the reviewer could neither run something that shows it nor state the failing case from the code.

A finding that names a file the repository does not hold is kept and marked as not placed. An answer that cannot be read in the brief's fixed shape is kept whole and marked unread, with no findings.

## What the reviewer can do

The reviewer works in a copy inside the sandbox, not in your repository. The copy holds the repository's files as they are, work not yet committed included and files git ignores left out, with the installed packages linked in; a review with marks shows them only where the link leads to a folder named `node_modules` that is neither one of the install's records nor inside a `.git` folder. It is the reviewer's working folder and the only place it can write. There it has the tools that read and search files, the one that writes files, and a shell, so it may write a test or a script of its own and run it to prove a finding or to drop one. A test run or a build it starts goes through the heavy-job runner, and the guard for heavy jobs applies inside. In a review for findings alone it is counted with every other heavy job on the machine. In a review with marks the reviewer keeps a count of its own: it runs one test at a time, and these are not counted with the machine's other heavy jobs. The repository under review is read-only to it, so it cannot touch it. It cannot install or fetch anything: its only address is the door to the model. When the session ends, the files it added or changed in the copy are kept in a folder beside the review's record, named like it with `.kept`, and the copy is removed. Only files are kept: a link or a pipe is never followed or opened, and the record names it. The copy of a review that was ended before it could remove it is taken away when the next review of the install starts.

The copy is made outside the install, under `/var/tmp`, so that none of the install's instruction files, which a host reads from the folders above its working folder, reaches the reviewer.

## When there is no review

There is no review on a trial, an install on a machine that cannot build a sandbox. A reviewer has a shell and writes files, and without the sandbox nothing would keep it from the rest of the machine and its secrets. The plan is refused with the trial's sentence, which says why and what makes the install full, and nothing is copied or started. On the subscription, a review also refuses to start while a variable holding an API key is set in the environment. The sandbox itself is described in [`sandbox.md`](sandbox.md).

## Checking a finding

A reviewer can be wrong. A shown or a suspected finding is checked by the session that asked for the review, against the code, before anything is changed; a proven one is read together with what the reviewer ran. A finding that turns out wrong is said to be wrong, with the reason. The playbook fixes the small findings on your word, each checked first, and lists the larger ones with what each would take to settle. Run the tests of what was fixed with `tests-for` before calling the work done.

## A review with marks

A review with marks is for a finished piece of work. Duncan runs the checks, one fresh session judges five parts in words with its evidence, Duncan checks that the evidence is there and rates the risk of shipping, and you get one page to approve from, send back or ask about.

Ask for it when every task of the plan is done and before the plan is closed. Say that you want marks, with `/review-change` or with the command:

```bash
node mcp-server/dist/cli.js review-change '{"project":"demo","plan":"20260101-prices.md","marks":true,"from":"v1.0.0","model":"<model>"}'
```

It takes a `plan`, a `milestone`, or a `spec` where there is no plan. It covers every file of the change, so `paths` cannot be given. `from` is needed at the first review of a work and is kept for the later ones. The plan of the review shows what will be read and checked, and says when the start leaves out commits made since the work began. Each review, the second and third too, needs your yes to its confirm value.

### What happens in a review

1. Duncan runs what the close of the plan runs: the tests of the change, each command of the Done When and each invariant. With a spec alone it runs the tests of the change, and the page says that no more was checked. Where Duncan knows no test runner for the changed files (it runs Jest), no test is promised, and the page says that none was run and what ran in its place. Where nothing at all ran for a change that is more than documents, that counts as a check that could not be tried. When one fails, no session starts and the work goes back with the name of the check.
2. One session looks for faults, then judges the five parts. Every finding says whether it must be closed or is small.
3. Duncan checks the evidence against what the session did and the files it read.
4. Duncan rates the risk and works out what happens next. The reviewer does not say which look you should take.

### The marks

The five parts:

1. It does what was asked
2. What worked before still works
3. The proofs would notice if it broke
4. It is safe: access, secrets, personal data, data that could be lost
5. It stays within what was asked and fits the code around it

Each part is marked Good, Small gaps, Must be closed, Not judged or Does not apply. The lowest mark decides. There is no number and no mean. A part with an open finding that must be closed is marked Must be closed, whatever the reviewer wrote.

The page begins with one of these:

- "Stopped. This needs your decision."
- "Take a full look." The risk is high, or the review is not sure: a part not judged, something asked for with no evidence, nothing run for program code, a doubt that would have to be closed, or a check that could not be tried.
- "A quick look is enough." Nothing above holds. It does not mean approved.

### The risk of shipping

The risk is `low` or `high` and is rated apart from the marks, since good work can be risky to ship. It is high where the code of Duncan sees a change to sign-in, keys and secrets, access, a database or the shape of stored data, a release, what builds or deploys, the instruction files and settings of agents, the packages used, tests made weaker (a test marked to run alone among them), a silenced check, a file of program code or settings that nobody could read, a start that moved with a main branch only this machine knows, or a commit by someone the project does not name as its own. The reviewer is asked about sign-in, secrets, personal data, a changed default, loss of data and anything that cannot be taken back; the reviewer can raise it and cannot lower it. It is also high where a shared page that the change meets or changes names, as a source, a file that always gets a full look, even when the change left that file alone. A link counts by where it leads, and what a link under a sensitive path leads to counts as sensitive. Where origin has a main branch, only that one says where your work parts from it. Where Duncan cannot look, such as weaker tests in a language it does not read, the page says so. "Nobody looked" is not the same as nothing found.

A project may add to the list in `review-full-look.yaml` in its own folder, beside `project.md`:

```yaml
paths:
  - src/customers/**
people:
  - someone@example.org
```

A change to a file under one of the `paths` asks for a full look; they are read from the top of the repository and only add to what Duncan sees. `people` are the e-mail addresses whose commits are the project's own; a commit by anyone else is a sign of high risk. Without the list, the author the repository commits as counts as the project's own. An address is never shown: the page names the authors by name, says how many paths and people the file holds, and says when it changed since the first review of the work. When the file cannot be read, every change is high and the page says so.

### What the check of the evidence can tell

For each part the reviewer says what it rests on: a command it ran with the lines that came back, or a file and line it read. It can tell whether that command was run with that result and those lines, and whether that file holds that line. What is not there is struck out, and a mark left with nothing becomes Not judged. A command has to be run by itself: where the line goes on after it, its exit code is not the command's, and only the given line for heavy jobs may be piped into `cat` or `tail` with a count of lines, and a piped output too long to be kept whole says nothing of how it went. Part 3 is Good or Small gaps only after a trial: the reviewer has to break the changed behaviour in its copy and see a test fail that passed before. Breaking the test itself does not count.

It cannot tell whether the evidence shows what it is said to show, or what the reviewer did not look at. So the page puts each piece beside what it is for, and counts what rests on something run, on reading and on nothing.

### After a review

Work with a failing check or a part that must be closed goes back to its builder. The builder gets the findings and no mark, no risk and no advice. It mends each finding or disputes it with a reason, which the next review takes as `disputes`. The next review is a new session with a new yes. At most two returns: when something is still to be closed after that, the work stops and comes to you. It also stops when the reviewer holds a finding the builder disputed, when the change grew by more than half and by at least 100 lines since the first review, and when a review ended early or could not be read.

The page is given in the conversation, and the console shows the same under `/reviews`. A question is answered from the change, and the page stays open. For work that went back you can ask for its page at any time, with `'{"project":"demo","page":true}'`. A page you have not answered is named at the start of each session.

### Your answer

You approve, or send the work back in your own words and say whether that is for a fault or because your wish changed. The session saves that with `review-answer`, shows you its text and runs the `keep` line, which asks you. It is never written for you.

The fields of `review-answer`: `project`, `review` (the record the page names), `answer` (`approve` or `send-back`), `for` (`fault` or `changed-wish`) and `words` with a send-back. `title` and `text` are the words for the commit and the pull request, given only when the reviewer's cannot be used.

An approval holds for the files as they were reviewed and is refused when they changed. It also answers the looks of the plan's Done When. With it you get the commit message, the title and text of the pull request and the lines that branch, commit and push. Nobody runs them for you. Then `complete` closes the plan, after running its checks once more. A plan reviewed with marks closes only with your approval of the latest review: not while its page is unanswered or the work went back, not when a file changed, not when a look was added to the plan or changed after the page, and not when the plan's file is gone from `plans/`. After a send-back the plan stays open until a new review is approved.

The page also counts, for the same model, brief and project, how often your answer agreed with the review, how often you found a fault it let through, and how often it was too strict.

### It only advises

The review advises and never decides: nothing merges without you, and every piece of work waits for your answer. Before a quick look could count by itself, which is not built, all of this has to be true for one project, one model and one brief:

- you answered at least 30 pages that advised a quick look, and sent none back for a fault;
- no fault that had to be mended was found later in one of those;
- the known faults came out right with that model and brief (a small set of changes with known answers, kept in the project's records);
- the project's own list of what is sensitive was read by a person;
- you switch it on by your own word, having seen these counts.

When the model, the brief or the project changes, or one such fault gets through, it only advises again. A high risk never counts by itself. No second reviewer looks yet.

### Where it runs

A review is run and answered from a session on your own machine, not from the console's host: a session of the host sees the records read-only, so it can neither run a review nor keep an answer.

## What it costs

A review starts one session on the model you name, and never a second one. It is counted against the spending limit on a key or a gateway, and the limit may refuse the session ([`model-setting.md`](model-setting.md)). Its size is measured and never estimated: the plan gives the size of the change and no figure of tokens, cost or time, and the record gives the tokens and the time as they were measured. Asking for a review twice costs two sessions.

## Where the records are

Each review leaves one file under `assistant/reviews/{project}/`, named by its date and time. It holds when it ran, the project and repository, the two commits, the state of the files read, the documents given, the model, how the session ran (whether it was sandboxed, whether the sign-in was proven, the hosts refused), the tokens and the time, the files kept and their folder, the outcome and the findings. The outcome is `read`, `unread` or `ended-early`, and an early end carries its reason.

A record of a review with marks also holds the round, the checks, the marks, the risk and what the page is made from. A review stopped by a check has a record with no session in it, which the release build passes over. Your answer to a page is kept beside its record, in a file named like it with `.answer`.

No session can write these files: the sandbox shows them read-only and the generated settings deny the edit. The release build reads them, which is why a record is not to be forged ([`releasing.md`](releasing.md)). They are machine data and never tracked.

Each file the reviewer wrote is kept as a plain file. In the place of a link it left, a file of one line says where the link led; the link is not followed. What is no plain file, or cannot be read, is said in one line in its place, and the other files are kept. A folder that cannot be read, such as one nested deeper than a path can name, is named in the list of kept files with the reason, a long path cut short. The copy is then removed; where it cannot be, it stays under `/var/tmp` and the answer of the review is recorded all the same.

## What the release build says of them

The answer of `release-build`, in a dry run and in a build, carries a review field: that no review is on record, or the time and model of the last review of the project whose codebase holds the tree, how many findings it had, and whether the files of the tree are the ones it read, with the number that differ and the first five names when they are not. The build never stops for it, and the record inside the archive is the same with and without a review.

## What this version leaves out

- a second session that re-checks the findings;
- sizing a review by the risk of the change;
- a second reviewer, reviews that start by themselves and the result on a pull request;
- a status per finding: the findings are a record, and fixing them is work in the session that asked.
