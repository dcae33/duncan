# Quick reference

The commands used most, on one page. In an install a command is `./duncan <command> '<json>'`; in a checkout it is `node mcp-server/dist/cli.js <command> '<json>'`. It ends with 0 and JSON on stdout, or with 1 and the reason on stderr. Every command with every field is in [`mcp-server/TOOLS.md`](../mcp-server/TOOLS.md).

## The way of a piece of work

| Step | Command | What it needs |
|---|---|---|
| Make a project | `init` | `name`, `vision`, `stack` |
| Say what is wanted | `create-spec` | requirements and how you will judge the result |
| Cut it into tasks | `create-plan` | the spec, tasks with a proof each, what done means |
| Check the plan | `review-plan` | `project`, `plan` |
| See what comes next | `next-tasks` | `project` |
| Take a task | `claim-task` | `project`, `milestone`, `taskId` |
| Close it | `update-status` | the same, and `status`; the proof and the tests of the change run |
| Hand over or stop | `checkpoint` | `project`, `milestone`, and `handoff` for a new session |
| Hand a task to a subagent | `brief` | `project`, `plan`, `taskId`, or `task` in words |
| Take it up again | `resume` | `project`, `milestone` |
| Close the plan | `complete` | `project`, `milestone`; the whole suite runs if it has not passed on these files, or the tests of the plan's change where the test map leaves the suite to the night and the release |

Most people say what they want to their assistant, and it runs these.

## Finding things

| You want | Command |
|---|---|
| An answer to a question in plain words, with its file and date | `find` |
| Where a project lies | `where` |
| The state of a project's work | `milestones` |
| What is remembered for a project | `recall` |
| How specs, plans and decisions hang together | `query-graph` |
| Where the records contradict each other | `validate` |

## Tests and heavy jobs

| You want | Command |
|---|---|
| The tests of what you changed | `tests-for` with `project` and `run` |
| The whole suite once | `tests-for` with `project`, `all` and `run` |
| Any build or check, fitted to the memory left | `heavy-run` with `command` and `cwd` |

## Rules and memory

| You want | Command |
|---|---|
| Which rules hold here | `rules-status` |
| A new rule in your words | `rules-propose`, then `keep` on your yes |
| A rule off or on | `rules-set` |
| Something remembered | `proposal-save`, then `keep` on your yes |
| What a project now knows, on its knowledge pages | `knowledge-propose`, then `keep` on your yes |
| Pages and decisions into the repository of the code, for two or three developers, or back | `knowledge-place`, then `keep` on your yes |

## Sessions and models

| You want | Command |
|---|---|
| The console in the browser | `serve`, in a terminal of your own |
| Which model and sign-in the next session has | `models-status` |
| Another sign-in | `models-setup` |
| A fresh session to read a change | `review-change`: it shows its plan first and spends nothing until you confirm |
| Marks and a page to approve a plan's work | `review-change` with `marks`, before the plan is closed |
| Keep your answer to that page | `review-answer`, then your yes to `keep` |

## Looking after the install

| You want | Command |
|---|---|
| To see whether the engine is as it was shipped | `engine-verify` |
| To take a new version | `upgrade`: it shows what it would do first |
| To see what can be cleaned up | `housekeeping` |

## As slash commands

On Claude Code, Gemini CLI and Cursor: `/start-here` the first time, `/catchup` when you come back to a project, `/plan-review` before work begins, `/wrap-up` at the end of a session, `/knowledge` to ask a project a question. The full list is in [`SKILLS.md`](../domains/it/playbooks/SKILLS.md).
