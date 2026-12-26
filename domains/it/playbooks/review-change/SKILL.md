---
name: review-change
description: "Use only when the person asks for it: a review of a change by one fresh model session"
argument-hint: "[project] [the point the change starts from] [spec, plan or milestone]"
classification: judgement
classification-reason: Decides whether the starting point and the documents fit what the person asked for, and judges each finding against the code before a fix.
---

# Review change

A review reads a change with one fresh session, which has not seen the work being done, and answers with findings. A session that wrote a change has stopped seeing what a fresh one sees, so the review is the last check before a release or before a pull request is staged. It spends model usage: on a key or a gateway it also spends money and the spending limit may refuse the session, and on a subscription it counts against the plan's limits. Only the person raises the limit, with `models-limit` typed in a terminal; give the line and wait. This skill plans a review and runs it only on the person's yes.

## Never automatic

A review starts only on the person's request, made in this conversation, for the change in question. No hook, night job, close of a task or plan, loop, other skill or agent starts one, and no other piece of work includes one. It is not for small daily work. If you are running this skill as part of something else, stop and ask the person instead.

## Input

`$ARGUMENTS` is the person's request in their own words. Map it as follows.

- **The project**, whose codebase holds the change.
- **The point the change starts from**: a tag, a branch or a commit. The change runs from there to the files as they are now, so work not yet committed is part of it. When it is missing, propose the project's last release tag, or the branch a pull request would go to, and ask; do not choose it for them.
- **Optionally the spec, the plan or the milestone** the change was built from, which the reviewer is given to check the change against. A milestone finds its plan, and the plan names its spec.
- **The repository** when the codebase holds several, and **paths** when the person wants only part of the change reviewed.
- **Whether they want marks**: a review of the finished work of a plan or spec, with a page to approve from. It has its own steps, under "A review with marks".

## Steps

1. **Ask for the model.** When the person has not named one, ask which model. Never choose one for them: the command has no default.

2. **Plan.** This starts no session and spends nothing.

   ```
   node mcp-server/dist/cli.js review-change '{"project":"<project>","from":"<tag, branch or commit>","model":"<model>","spec":"<file>"}'
   ```

   When the plan is refused because this install cannot sandbox a session, say that, give the reason the command gave, and stop: there is no review without the sandbox. Say that nothing has started. Any other refusal is given with its reason, and the input is corrected with the person.

3. **Show the plan in plain language.** Say what would be reviewed: the repository, from where to where (the starting point and the commit it is at now), whether uncommitted work is part of it, the files and the lines added and removed, the size of the text the reviewer is given, the documents it is given, the model and the kind of sign-in. Say that nothing has started. Give no estimate of tokens or cost: the plan holds none, and the measured figures come after the run.

4. **Wait for the person's yes.** Ask whether to run it and stop. Only an explicit yes in the conversation, after the plan was shown, counts. A yes given earlier, for another change or another model, does not count. If anything changes, plan again.

5. **Run.** Only after that yes, with the confirm value the plan printed, and wait for the command to end:

   ```
   node mcp-server/dist/cli.js review-change '{"project":"<project>","from":"<tag, branch or commit>","model":"<model>","spec":"<file>","confirm":"<the plan's confirm value>"}'
   ```

   A confirm value that is not the plan's is refused; plan again and ask again. One yes runs one review: never start a second session without a new yes.

6. **Give the findings in plain language.** The proven findings first, with what the reviewer ran and what came back, then the shown ones. Give each as a link the person can open, to the file and line under the codebase (`codebases/<repository>/<file>#L<line>`), then what goes wrong and the case that shows it. Say how many findings are suspected, since a suspected finding is a doubt and not a result. Say where the tests the reviewer wrote were kept: the folder beside the record, named like it with `.kept`. Give the measured tokens and how the session ran (sandboxed, whether the sign-in was proven, any host refused). When the outcome is `unread` or `ended-early`, say so and show the reason or the answer's place in the record, and do not run it again without being asked. The record can be printed again, starting nothing, with `node mcp-server/dist/cli.js review-change '{"project":"<project>","show":true}'`.

7. **Ask what to fix.** On the person's word, fix the small findings in this session, each checked against the code first, since a reviewer can be wrong. List the larger ones for the person with what each would take to settle. A finding that turns out wrong is said to be wrong, with the reason. Run the tests of what was fixed through `tests-for` before the work is called done.

## A review with marks

Ask only when the person asks for marks. It comes when every task of the plan is done and before `complete`. Steps 1, 3 and 4 above hold, and the plan and the run take `marks`:

```
node mcp-server/dist/cli.js review-change '{"project":"<project>","plan":"<file>","marks":true,"from":"<tag, branch or commit>","model":"<model>"}'
```

A `milestone` or, where there is no plan, a `spec` may name the work. `paths` is refused, and `from` is left out after the first review of the work. Show the folder, the start and what the plan says about the start and left-out commits. Each review, the second and third too, takes its own plan and its own yes. The run first checks what the close of the plan checks; when a check fails, no session starts.

### When the work went back

The run prints the findings and the failed checks, with no mark, no risk and no advice. Give them as printed to the builder, the agent or session that built the work, and add no mark from anywhere else. The builder mends each or disputes it with a reason. Then plan the next review, with the disputes:

```
node mcp-server/dist/cli.js review-change '{"project":"<project>","plan":"<file>","marks":true,"model":"<model>","disputes":[{"id":"f1","reason":"<the builder's reason>"}]}'
```

At most two returns: after them the work stops and comes to the person. A person who asks for the page of returned work gets it with `'{"project":"<project>","page":true}'`.

### When there is a page

Give the page whole in the conversation, as printed: do not summarise it or leave out what speaks against the work. The console shows the same under `/reviews`. Answer a question from the change and the page's own words; the page stays open.

### The person's answer

The person approves or sends back. Never write the answer for them, and do not take silence or a question as an answer. Save it in their own words:

```
node mcp-server/dist/cli.js review-answer '{"project":"<project>","review":"<record name from the page>","answer":"send-back","for":"fault","words":"<their words>"}'
```

The fields are `project`, `review`, `answer` (`approve` or `send-back`), `for` (`fault` or `changed-wish`, with a send-back), `words` (their words, needed with a send-back) and, with an approval, `title` and `text`. Give `title` and `text` only when the command refuses the reviewer's words. Then show the `text` it returns as it stands and run the `keep` line, which asks the person.

### After the answer

An approval returns the commit message, the pull request's title and text and the lines that branch, commit and push. Give them as they stand and run none. Then `complete` closes the plan. It refuses while the page is unanswered, when a file changed since the approval, and when a look was added to the plan or changed after the page; a new review is the way on. After a send-back give the builder `forTheBuilder`; the plan stays open until a new review is approved.

## Boundaries

- Only on the person's request; one review per yes.
- The findings are a record under `assistant/reviews/`, which no session edits: the sandbox shows it read-only and the generated settings deny the edit. Never change a record, and never delete one.
- The reviewer works in a copy and cannot touch the repository under review; the fixes are made here, in this session, on the person's word.
- Run the tests of what was fixed through `tests-for`, never bare, before the work is called done.
