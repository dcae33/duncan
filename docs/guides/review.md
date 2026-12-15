# Reviewing a change with a fresh session

A review reads a change with one model session that has not seen the work being done, and answers with findings: places where the change goes wrong, or where it does not meet its spec or plan. This guide says what a review is for and what it costs, how to ask for one, what the reviewer is given and what it can do, how to read its findings, and where its records are.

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

## What a finding is, and is not

A finding is one of two kinds: a defect the change brings in or leaves in the lines it touches, with the file, the line, one sentence of what goes wrong and the case that shows it; or a requirement of the spec, or a done condition of the plan, that the change does not meet, named by its id. Style, taste, naming and a wish for more tests where no defect is named are not findings.

Each finding has one of three certainties:
- **proven**: the reviewer ran something that shows it, and the finding gives what it ran and what came back;
- **shown**: the reviewer can state the failing case from the code, but ran nothing that shows it;
- **suspected**: the reviewer could neither run something that shows it nor state the failing case from the code.

A finding that names a file the repository does not hold is kept and marked as not placed. An answer that cannot be read in the brief's fixed shape is kept whole and marked unread, with no findings.

## What the reviewer can do

The reviewer works in a copy inside the sandbox, not in your repository. The copy holds the repository's files as they are, work not yet committed included and files git ignores left out, with the installed packages linked in. It is the reviewer's working folder and the only place it can write. There it has the tools that read and search files, the one that writes files, and a shell, so it may write a test or a script of its own and run it to prove a finding or to drop one. A test run or a build it starts goes through the heavy-job runner, counted with every other heavy job on the machine, and the guard for heavy jobs applies inside. The repository under review is read-only to it, so it cannot touch it. It cannot install or fetch anything: its only address is the door to the model. When the session ends, the files it added or changed in the copy are kept in a folder beside the review's record, named like it with `.kept`, and the copy is removed.

The copy is made outside the install, under `/var/tmp`, so that none of the install's instruction files, which a host reads from the folders above its working folder, reaches the reviewer.

## When there is no review

There is no review on a trial, an install on a machine that cannot build a sandbox. A reviewer has a shell and writes files, and without the sandbox nothing would keep it from the rest of the machine and its secrets. The plan is refused with the trial's sentence, which says why and what makes the install full, and nothing is copied or started. On the subscription, a review also refuses to start while a variable holding an API key is set in the environment. The sandbox itself is described in [`sandbox.md`](sandbox.md).

## Checking a finding

A reviewer can be wrong. A shown or a suspected finding is checked by the session that asked for the review, against the code, before anything is changed; a proven one is read together with what the reviewer ran. A finding that turns out wrong is said to be wrong, with the reason. The playbook fixes the small findings on your word, each checked first, and lists the larger ones with what each would take to settle. Run the tests of what was fixed with `tests-for` before calling the work done.

## What it costs

A review starts one session on the model you name, and never a second one. It is counted against the spending limit on a key or a gateway, and the limit may refuse the session ([`model-setting.md`](model-setting.md)). Its size is measured and never estimated: the plan gives the size of the change and no figure of tokens, cost or time, and the record gives the tokens and the time as they were measured. Asking for a review twice costs two sessions.

## Where the records are

Each review leaves one file under `assistant/reviews/{project}/`, named by its date and time. It holds when it ran, the project and repository, the two commits, the state of the files read, the documents given, the model, how the session ran (whether it was sandboxed, whether the sign-in was proven, the hosts refused), the tokens and the time, the files kept and their folder, the outcome and the findings. The outcome is `read`, `unread` or `ended-early`, and an early end carries its reason.

No session can write these files: the sandbox shows them read-only and the generated settings deny the edit. The release build reads them, which is why a record is not to be forged ([`releasing.md`](releasing.md)). They are machine data and never tracked.

## What the release build says of them

The answer of `release-build`, in a dry run and in a build, carries a review field: that no review is on record, or the time and model of the last review of the project whose codebase holds the tree, how many findings it had, and whether the files of the tree are the ones it read, with the number that differ and the first five names when they are not. The build never stops for it, and the record inside the archive is the same with and without a review.

## What this version leaves out

- a second session that re-checks the findings;
- sizing a review by the risk of the change;
- a status per finding: the findings are a record, and fixing them is work in the session that asked.
