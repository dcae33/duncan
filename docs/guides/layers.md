# The layers of the source

The source of the command line and the MCP server, `mcp-server/src`, is divided into three layers. This page says which folder is in which layer, what a folder may import, and where a new command, add-on or helper goes.

```
  above      cli.ts, index.ts, handed-in.ts: put the layers together
  ------------------------------------------------------------------
  add-ons    benchmark, night, metrics, ...   an engine can lack one
                 |
                 v
  runner     console, sessions, sandbox       starts agent sessions
                 |
                 v
  core       specs, plans, rules, memory      works alone
```

An import goes down or stays in its layer:

- A file of the core imports the core and nothing else.
- A file of the runner imports the core and the runner.
- A file of an add-on imports the core, the runner and the add-ons its line in the map names. Those lines form no circle.
- What stands above imports from every layer.

A type counts as an import, and so do an import inside a function and an export from another file. There is no list of exceptions.

The map is `mcp-server/src/layers.ts`: one line for each folder of the source and each file at its top. To move a folder to another layer, move its line and run the test.

## The folders

### The core

| Folder | What it does |
|---|---|
| `activity/` | Keeps the log of events and reads working time and timelines from it |
| `brief/` | Makes the text a subagent is handed, and what a claim gives of the records |
| `commands/` | Holds the steps of the workflow that the command line and the console share |
| `find/` | Answers a question with the passages of the records that decide it |
| `governor/` | Measures how full a session's context is and warns |
| `hand-over/` | Hands a piece of work to another install, with names masked |
| `heavy/` | Runs test suites and builds one after another, fitted to the free memory |
| `knowledge/` | Finds, checks and scaffolds the pages of a project's knowledge base |
| `memory/` | Scans and compacts the memory of a workspace |
| `notes/` | Writes the working notes of a milestone and starts a session from them |
| `posture/` | Keeps the questions a plan puts to the person |
| `product/` | Tells the product's files from an instance's and exports them |
| `release/` | Builds and tries a release archive |
| `room/` | Holds the records of a project within a size and moves what happened into its history |
| `rules/` | Holds the rules, checks steps against them and saves what the person is asked to keep |
| `scratchpad/` | Keeps files out of the host's own scratch folder |
| `secrets/` | Lists the files of secrets and refuses commands that name them |
| `self-improving/` | Takes approved learnings in and generates skills' wrappers, init files and host settings |
| `setup/` | Tracks the first setup and holds the workflow back until it is done |
| `tasks/` | Checks a task and a plan at their close |
| `templates/` | Writes the text of a new spec, plan and project |
| `tests-for/` | Picks and runs the tests of a change |
| `tools/` | Answers the two tools of the MCP server |
| `upgrade/` | Brings an instance up to a new version |
| `utils/` | Holds small helpers for files, git, programs and the vendor's transcripts |
| `validation/` | Checks specs, plans and project state |
| `workspaces/` | Finds workspaces, projects and settings, and moves them |
| `config.ts` | Reads the configuration of the install |
| `config-root.ts` | Finds the root and the engine folder |
| `layers.ts` | Is the map this page describes |
| `recall.ts` | Picks the memories that concern a project |

### The runner

| Folder | What it does |
|---|---|
| `dashboard/` | Serves the console and draws its pages |
| `host/` | Starts, follows and stops the sessions of the console |
| `models/` | Signs a model session in, starts it and keeps to the spending limit |
| `review/` | Has a fresh session read a change |
| `sandbox/` | Closes a session off from the rest of the machine |

### The add-ons

| Folder | What it does | Uses |
|---|---|---|
| `annotate/` | Lets the person mark elements of a running frontend | none |
| `benchmark/` | Runs and reports rounds that measure the harness | `evals`, `metrics` |
| `design/` | Reads design systems and checks files against their tokens | none |
| `evals/` | Runs the eval corpus and compares it with a baseline | `graph` |
| `graph/` | Builds and searches the knowledge graph | none |
| `housekeeping/` | Lists a project's leftover branches and worktrees | none |
| `instance-migration/` | Turns an old single-root instance into an install | `night` |
| `metrics/` | Records and reports figures of agent work | `annotate`, `evals`, `graph` |
| `night/` | Queues and runs jobs at night | `benchmark` |
| `what-changed/` | Makes the page that shows a change of code | none |

### Above the layers

| File | What it does |
|---|---|
| `cli.ts` | Is the command line: reads the input, calls the layers and prints the answer |
| `index.ts` | Starts the MCP server |
| `handed-in.ts` | Gives a lower layer the answers only a higher one has |

## Add a command

1. Decide what the command is for. If a workflow without it still works, it belongs to an add-on. If it starts a session, it belongs to the runner or to an add-on.
2. Write the work in the folder of that part, where a test can reach it.
3. In `cli.ts`, write a function that loads the folder when it runs, and add it to `handlers` and to the list of commands.
4. Put its name under its part in `COMMANDS` in `layers.ts`. `engine-without-parts.test.ts` fails for a command that is not there, and for one that loads something its part may not use.
5. Describe it in `mcp-server/TOOLS.md`.

## Add an add-on

1. Make a folder and give it a line in the map: `{ layer: "add-on", name, uses }`. The name is what a person reads when the part is missing. `uses` names the add-ons it imports.
2. If the core or the runner has to ask it something, hand the answer in, as described below. The console takes a page the same way, as an address and what draws it.
3. Give it its row on this page. `layers-docs.test.ts` compares the page with the map.

A command listed in `COMMANDS` whose part is missing from the engine says so in one sentence and ends with exit 1. The rest of the engine goes on. The runner counts as one part: without one of its folders, neither the runner nor an add-on is used.

## Add a helper that several layers use

Put it in the lowest layer that needs it, beside others of its subject: a helper for files in `utils/`, the name of a folder in `workspaces/`. Keep one definition. If it knows how the vendor's command line works, name its file for the vendor, as in `utils/claude-output.ts`.

## When the test says no

After an import that goes up, `layers.test.ts` fails and names both files. There are two ways to mend it:

- **Move the helper down**, when the lower layer needs a plain function, a name or a rule. Move that function and not the file it is in.
- **Hand the answer in**, when only the higher layer can give it. The lower function takes it as an optional parameter and says what it did not look at when nothing comes. `handed-in.ts` fills it in.

Run the test from `mcp-server`: `npx jest --config jest.config.cjs src/__tests__/layers.test.ts`.

## What is not solved

- Inside the core, 24 of its folders and the files `config-root.ts` and `config.ts` use each other in a circle. None of them can be taken out or understood quite alone.
- Every release still holds every part. An engine lacks one only when somebody takes its folder out of `mcp-server/dist`, and the skills of that part are still offered.
- Which parts deserve to be in the core is open. `knowledge`, `self-improving`, `activity`, `posture` and `governor` are there for now.
