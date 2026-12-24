# Working by proof

Duncan judges work by its proof and not by its size. Before the work starts, the plan says what done means and how each part of it is seen. While the work goes on, each task closes only on a proof that could have failed. At the end you read each part of done with what proved it, and you look at what only you can judge. This guide says how that works and what it does not catch.

## What done means

A plan's Done When lists the outcomes you will judge the work by, each tied to a success criterion of the spec. Each entry says how it is seen, in one of two ways:

- a command, whose exit code shows the outcome, such as `npm --prefix codebases/my-app test -- sign-in`. It runs from Duncan's root, so it names the folder of the code;
- a look, for what no command can judge: what you open and what you see there when it is right, such as how a page looks or whether a text reads well.

A plan whose entries say neither is refused when it is made. Plans made before this rule are read and closed as they were.

A task's verify is a command too, and it has to be one that can fail. Duncan refuses a verify that is no command, one that only prints (`echo done`), and one whose failure is swallowed: `npm test | tail -5` passes whatever the tests did, because the pipe ends with `tail`. Write `npm test`, or begin the line with `set -o pipefail`. The answer says why a command was refused and how to write it.

The size of a task is no rule. A hundred files with one line each are a small task, and one file can be a large one. A task ends where a part can be proven by itself and something else builds on it, or where you decide something in between.

## The kinds of work

A task does one of two things to behaviour, and the plan says which.

New behaviour, or the mending of a fault, is the default. Its proof has to notice the work: the test fails without the change and passes with it.

Work that keeps behaviour as it was, such as a refactor, a clean-up or the update of a package, is marked `behaviour: keeps`. Its proof is the tests from before, passing on the old code and on the new. Those tests show that nothing broke, not that the refactor did what it was for, so the task also names its aim and how the aim is seen: a command that tells old from new, such as a search that finds no caller of the old function left, or the words `second reader`, which leave the aim to whoever reads the proofs. A task that does both is `both` and gives a proof for each part.

When the plan said nothing, the builder may say the kind when the task closes, with a reason. That reason stands in the list you read at the end, so it is no quiet way round. A kind of `keeps` or `both` said at the close names its aim and how it is seen, as the plan would have, and that command is judged as a plan's proof is.

## What a close shows

When a task is claimed, Duncan keeps the state of the files as they are, without a commit and without touching the repository's index, branches or stash.

When the task is marked done, Duncan runs its verify and the tests of the change. A test that the task's command ran and passed on the same files is not run again, and the answer names it.

Then, where it matters, it runs the proof a second time, in a copy, on the code as it was at the claim with the tests as they are now. It matters when the task mends a fault (its plan says `behaviour: fix`), when its posture is `review` or `driver`, when it touches a risky boundary (guards, secrets, releases, the shape of stored data, deployment), or when the project's test map says `secondProof: every-task`. Otherwise the close says that the second run was not asked for, which is no proof that the check would have noticed.

- where it is asked for, the proof has to fail there; if it passes, the task stays open, and the answer says that the proof does not notice the work;
- for work that keeps behaviour, the tests from before have to pass on both sides; if none of them reaches the changed code, the close says that their pass says nothing about it.

The second run takes about as long as the verify itself, plus taking the old code out of git and building it: on the tasks of the plan that brought this in, eight to nine seconds each. Where it cannot be tried, as for a document or a project whose verify is not one test run, the close says so and records the task as proven once only.

The close also compares the tests with their state at the claim and names what got weaker: a test taken out or skipped, an expectation that was there and changed, a limit made wider. Nothing is refused, since a changed wish changes its test, but the builder gives the reason for each in the plan's notes.

## The round at the end

When every task of the plan is done, closing the plan runs the whole suite once (or, where the test map leaves it to the night and the release, the tests of the plan's change), then each command of the Done When and each invariant of the plan once on the finished work. A task in the plan that nobody claimed is not done, and the close names it. A command that only runs a package's tests again, after the suite ran them whole on the same work, is not run a second time, and the answer says so. One that fails keeps the plan open.

Before the plan closes, someone who did not build it reads each part of done against its proof, with two questions: does this command show this outcome, and what could be broken while it still passes? That is normally the session that ordered the work. The close names who read the proofs and what they found, or says that nobody else did.

If the Done When has looks, the plan is then built and not yet done. The answer lists each look with what to open and what to see there, and the start of each session and the project's page in the console name the plan until you answer. You do not have to stop the work for it: whatever builds on the plan goes on, and a release built meanwhile names what nobody has looked at. When you want something changed, it becomes a task of the same plan, is proven at its close, and the looks are shown to you again. Your yes, given at the question Duncan puts to you, makes the plan done that day. No agent can give it for you.

The answer that closes the plan lists each part of done with what proved it, the tasks proven once only and why, those whose proof was not run a second time, the kinds said at a close, the tests made weaker, and the aims left to the second reader.

## What is not caught

Where no second run was asked for, nothing shows that the proof notices the work. A proof that fails without the work can still test the wrong thing. The second run shows that the proof notices the change, not that the change is right; that is what the second reader and your looks are for.

The list of commands that cannot fail is a closed list. A command Duncan cannot read is let through, and the review of the plan says so.

A task proven once only was not tried a second time. The end of the plan names each one.

Tests made weaker are named, not judged. A test taken out while another is added in the same file shows only as changed expectations.

When a fault turns up later in work that closed as proven, record it with `found-later`: the task, who found it and what the proof missed, in one line. The figures of each plan then say how many of its proven tasks were wrong, which is how you can tell whether these rules help. When the work had no task of its own, such as a mend by the main session or the build of a release, give `work` in place of the task: one line that names the work, for a plan the project knows. Such a record is counted apart, as `withoutTask`, so the count of proven tasks found wrong stays true.
