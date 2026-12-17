---
name: compact-memory
description: Compact one workspace's memory by merging overlapping rules into topic files, proposing which core rules could move to a check or a moment, and writing a plan that the apply command checks and applies, flagging anything major for the operator
argument-hint: "[workspace]"
classification: judgement
classification-reason: Deciding which rules overlap, how to merge them without changing what the operator meant, and which rules deserve a line in the core needs reading the memories themselves.
---

# Compact memory

Memory only helps while a model can act on it. This merges rules that have drifted apart, so each is stated once, in the place a session will find it. You draft a plan; `memory-compact-apply` checks it and writes it. You never edit a memory file directly here.

Run it when the operator says so. `$ARGUMENTS` names the workspace, else ask which one the session-start line named. One workspace per run.

## 1. See what is there

```
node mcp-server/dist/cli.js memory-scan '{"workspace":"<workspace>"}'
```

It reports near-duplicate clusters, stale items, broken or doubled frontmatter, oversized files, the size of the index, the rules always present (`always`: how many, how many characters every session carries, and the `candidates` a check or a moment could hold), what is new since the last run and the files changed since the last run (`changedSinceLastRun`). A cluster is a lead, not a verdict: read the files before deciding. Read `memory/CORE.md`, the changed files first, since rules now get written into files that already exist, then the new memories and the files in each cluster. Do not read `memory/_archive/` unless a rule's history matters.

## 2. Decide

**Merge** rules that say the same thing, or that a reader would want together, into one `topic_<subject>.md`. If a topic for the subject already exists, add to it, even when the rule says something the topic does not yet say: it is the subject that decides. Leave alone what stands on its own: project facts, references, and a rule whose subject no topic covers and that nothing else repeats.

**Keep what the operator said.** A rule from a correction keeps its meaning, the operator's reason and the date. Rephrase for clarity, never to soften or to generalise. When older and newer statements differ and the newer plainly replaces the older, say so in a History line with both dates.

**Never decide for the operator.** Do not resolve these; leave the files as they are and list them under `majors`:

- Two rules that contradict each other (`kind: contradiction`).
- A merge that would change what a correction means (`kind: meaning-change`).

A core rule you think should go is also the operator's call: keep it, and add a flag.

**Core rules** are the lines every session gets: imperative, one line each, grouped by topic, written to be acted on as they stand, naming no source or history. They earn their place by being needed without warning, or by having been repeated. There is no limit of characters and nothing cuts them: the aim is fewer rules that every session must carry, not fewer characters. For each of the scan's `candidates`, and any other line that applies only at a command, a kind of file or a step, propose a move of its level in a flag: to a check where a check can tell it, else to a moment with its trigger. The flag only proposes: this plan makes no such move and drops no core line. The move is made when the operator asks for it, with a plan of its own and the commands `rules-move-check`, `rules-move-save` and `keep`, a group at a time, and `rules-move-back` takes a group back. Say so in the flag in plain words, such as "say that you want this rule moved". Never shorten a line's wording for the sake of length.

**Reminders** are for rules that matter at one moment. In the topic's `metadata`, `rule` is the one line to say and `triggers` says when: `commands` are patterns matched against a shell command, `prompts` are whole words matched against a prompt. Choose words that mean that moment and little else, because a reminder that fires all the time stops being read.

## 3. Write the plan

A topic file:

```markdown
---
name: topic-commits
description: "Commit messages: one short line per repo, no body, no trailer."
metadata:
  type: feedback
  absorbed: [feedback_one_line_commit_messages.md]
  dedup-keys: ["feedback:commit-messages-one-line"]
  kept-from: [feedback_a_correction_with_no_key.md]
  triggers:
    prompts: ["commit", "commits"]
  rule: "Commit message: one short line per repo, no body, no trailer."
---

- Give one compact line per repository. (feedback_one_line_commit_messages, 2026-10-01)
```

- `description` is what the index shows and what a session decides by, so make it the rule, not a label.
- `absorbed` lists every file merged in. Name each source in the body too, so a line can be traced back.
- Every operator correction merged in needs its `dedup-key` in `dedup-keys`, so a repeat of it patches this topic, or its name in `kept-from` when it has no key.
- When you update a topic, keep everything already in `absorbed`, `dedup-keys` and `kept-from`.

The plan, as a JSON file, names only this workspace's files, by their bare names:

```json
{
  "workspace": "<workspace>",
  "writes": [{ "file": "topic_commits.md", "content": "<the whole file>" }],
  "absorptions": [{ "file": "feedback_one_line_commit_messages.md", "into": "topic_commits.md" }],
  "core": {
    "text": "<the whole of CORE.md>",
    "rewordings": [{ "from": "- the old line", "to": "- the new line" }]
  },
  "flags": [{ "kind": "stale", "detail": "what the operator may want to look at", "files": ["x.md"] }],
  "majors": [{ "kind": "contradiction", "detail": "what conflicts and why it matters", "files": ["a.md", "b.md"] }]
}
```

Everything but `workspace` is optional. Leave out `core` when it does not change; when it does, a line that changed wording goes in `rewordings`, because a line that simply disappears counts as a removal and holds back the whole rewrite. Do not write `MEMORY.md`: the apply command rebuilds it.

Plain words throughout: a flag is read by the operator, possibly weeks later, with none of this in mind.

## 4. Check it

```
node mcp-server/dist/cli.js memory-compact-check '{"workspace":"<workspace>","plan":"<path to the plan>"}'
```

Read-only. Fix every refusal. A warning means a code span, date or figure from an original is not in its topic word for word: put it back unless you rephrased it on purpose.

## 5. Apply it

```
node mcp-server/dist/cli.js memory-compact-apply '{"workspace":"<workspace>","plan":"<path to the plan>"}'
```

It refuses the whole plan with no file changed if anything is wrong. Otherwise it commits any uncommitted memory first, moves the originals unchanged to `memory/_archive/`, writes the topics and core, folds the reminder log into the use counts, rebuilds the index, writes a report and commits. Those commits are the one exception to the rule that agents do not commit, and they stay inside the workspace's `memory/` and `reports/`.

`firstPass:true` lets a run archive over half of a workspace. Pass it only when the operator asks for a first pass.

## 6. Tell the operator

In a few lines: what merged into what, how many files before and after, and the path of the report. Say the majors first, in plain words, each as a decision for them. The way back is to revert the commit that added the report.

## Boundaries

- One workspace per run. Nothing is copied between workspaces, even a rule that would help in both. A plan for a workspace that may leave this machine is refused if it names anything that may not.
- Originals are archived, never deleted. Nothing here deletes a memory.
- `apply-proposal`, `retire` and `promote` keep their own approval checks for a person who runs them, and are refused to an agent, which saves with `proposal-save` and keeps with `keep`. This path changes none of that.
- Never start the recall eval from here: it spends usage and only the operator starts it.
