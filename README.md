# Duncan

Duncan gives AI coding assistants a memory that lasts. It is a repository that sits **above your project codebases** and keeps what each project is, what was decided, what is planned, what shipped and how you work, as plain files. Beside the files it has a command line, an optional MCP server, a workflow from spec to finished task, and checks that hold an agent to your rules. The assistant is a **swappable loader**: Claude Code, Gemini CLI, Cursor, Copilot or anything that reads a text file, because the context, workflow, memory and conventions are files in this repo and not features of one assistant.

It is built for one person running several projects at once. It is under the Apache License 2.0 and needs Node 20 or later.

## Table of contents

- [Quick start](#quick-start)
- [What you can do with it](#what-you-can-do-with-it)
  - [Keep context that lasts](#keep-context-that-lasts)
  - [Run work from spec to done](#run-work-from-spec-to-done)
  - [Hold an agent to your rules](#hold-an-agent-to-your-rules)
  - [Run sessions from the browser](#run-sessions-from-the-browser)
  - [Choose where the models come from](#choose-where-the-models-come-from)
  - [Check a change](#check-a-change)
  - [Ask the repo and measure it](#ask-the-repo-and-measure-it)
  - [Annotate the running app](#annotate-the-running-app)
  - [Skills and the personal layer](#skills-and-the-personal-layer)
- [What works on which host](#what-works-on-which-host)
- [Documentation by theme](#documentation-by-theme)
- [Supported LLMs](#supported-llms)
- [Hard rules](#hard-rules)
- [Contributing](#contributing)
- [Extending the repo](#extending-the-repo)
- [Version](#version)
- [Licence and author](#licence-and-author)

## Quick start

**On Windows**, Duncan works through [Git for Windows](https://gitforwindows.org). Install that first, and run the commands below in Git Bash. An install there is a trial: it has the workflow, the memory, the checks and, in Claude Code, the rules held by code. It lacks everything that starts a session of its own: the console's sessions, the review of a change, the benchmark and the night's model jobs. A full install needs Linux, or WSL on your Windows machine, with bubblewrap 0.8.0 or later.

**Which Node.** Node 20 is enough for most of Duncan. The knowledge graph, and proposing, trying and keeping a rule or a note of the memory, need Node 22.13 or later; an older one says so when you run such a command.

The usual way in is a release archive. Beside Node, and Git for Windows where you need it, there is nothing to install: no checkout, no package feed, no network. Download `duncan-{version}.tar.gz` and its checksum file from <https://github.com/dcae33/duncan/releases>, then:

```bash
sha256sum -c duncan-{version}.tar.gz.sha256
mkdir -p my-install/engine/{version}
tar -xzf duncan-{version}.tar.gz -C my-install/engine/{version}
cd my-install
node engine/{version}/mcp-server/dist/cli.js install-init '{"name":"main","sphere":"main","boundary":"never-leaves"}'
```

`install-init` makes the folder an install: a workspace, a launcher called `duncan`, and the init files for each assistant. Then start your assistant in that folder. In Claude Code run `/start-here`; with another tool, ask it to read `engine/{version}/domains/it/playbooks/start-here/SKILL.md` and follow it. The first run configures your LLM(s) and unlocks the workflow. After that, make a project:

```bash
./duncan init '{"name":"my-app","vision":"One paragraph.","stack":"TypeScript, Node.js"}'
```

The full steps, the check of the engine folder and the route from an organisation's repository are in [`docs/guides/installing.md`](docs/guides/installing.md). To take a later release into an install, see [`docs/guides/upgrading.md`](docs/guides/upgrading.md).

**From a checkout**, which is for working on Duncan itself or reading its code:

```bash
git clone https://github.com/dcae33/duncan.git duncan
cd duncan/mcp-server && npm install && npm run build && cd ..
node mcp-server/dist/cli.js workspace-init '{"name":"main","sphere":"main","boundary":"never-leaves"}'
```

Then run `/start-here` as above. An optional step registers the MCP server: `claude mcp add duncan -- node "$PWD/mcp-server/dist/index.js"`.

Every command is `./duncan <command> '<json>'` in an install, or `node mcp-server/dist/cli.js <command> '<json>'` in a checkout: exit 0 with JSON on stdout, exit 1 with JSON on stderr. The walkthrough of a first cycle is [`docs/getting-started.md`](docs/getting-started.md); every command and MCP tool is in [`mcp-server/TOOLS.md`](mcp-server/TOOLS.md).

## What you can do with it

### Keep context that lasts

- **Workspaces** hold what you know. Each is a sphere of your work or life (`work` and `life`, or a single `main`): its own folder, its own git repository, and a boundary in `workspace.yaml`, either `never-leaves` (stays on this machine) or `may-sync` (may be copied to another machine). `instance.yaml` lists the workspaces this machine mounts. The layout, shown once:

  ```
  instance.yaml                 the workspaces this machine mounts
  workspaces/{ws}/              one per sphere, each its own git repository
    workspace.yaml              sphere and boundary
    projects/{name}/            project context, specs, plans, state
    areas/  memory/  decisions/  growth/  inbox/  journal/  reports/
    profile.md  tasks.md
  assistant/                    this machine's operational data, never synced
  codebases/{name}/             your code, cloned per machine, in no workspace
  engine/{version}/             the product, in an install; nothing writes there
  ```

  `workspaces`, `where`, `workspace-init` and `boundary-check` are in [`mcp-server/TOOLS.md`](mcp-server/TOOLS.md).
- **Per-project context** under `workspaces/{ws}/projects/{name}/`: `project.md` (vision, stack, conventions), `specs/` (requirements as `FR-XXX`), `plans/` (YAML tasks tied to requirements), `state/` (milestones and task status), plus `todos.md`, `roadmap.md`, `summary.md` and `decisions/`. Plain files, readable by any assistant. Guide: [`docs/guides/writing-project-contexts.md`](docs/guides/writing-project-contexts.md).
- **Repo-owned memory** in each workspace's `memory/` folder: one file per fact, every workspace's index loaded at session start, never a host LLM's private store. It starts empty and grows with use.
- **Learned conventions**: the engine's `domains/it/conventions.md` is the base, and what you learn goes to `workspaces/{ws}/conventions.md` through an approval step.
- **Three-tier loading** keeps the context a session starts with small. Guide: [`docs/guides/loading-strategies.md`](docs/guides/loading-strategies.md).

### Run work from spec to done

Spec-first, through the CLI: `create-spec` → `create-plan` → `/plan-review` (a mandatory gate on every plan) → `next-tasks` → `claim-task` → work → `update-status` → `complete`. The command line covers every step. `validate` finds drift across the spec, plan and state graph, and `milestones` classifies a project's work. The MCP server is an optional second surface that offers `next-tasks` and `sync-conv` as the tools `get_next_tasks` and `sync_conventions`.

- **Honest outcomes**: a task can close as `superseded` with a reason, a milestone completes with an outcome, and `revert-milestone` annotates the record without deleting.
- **Control posture**: a plan declares how much you want to be consulted (`autopilot`, `standard`, `review` or `driver`). Guide: [`docs/guides/standard-vs-driver.md`](docs/guides/standard-vs-driver.md).
- **Activity and effort**: every workflow step is logged on your machine; `activity`, `timeline` and `effort-month` read it.
- **Pages**: `gen-dashboard` writes a static page of project state, and `serve` shows it live. `what-changed` writes a page that walks through a change, and `/wrap-up` can make one.

### Hold an agent to your rules

An agent can read a rule and still miss it. Duncan gives each rule a level: held by code, said at the step it concerns, or given to every session. Two rules ship on for everyone: **memory and learned conventions change only on your yes**, and **commits, pushes, merges, history rewrites and deleting branches or stashes are yours**, whether written as `git`, through `bash -c`, in PowerShell or with the GitHub command line. A refusal says what to do instead. Give a rule in your own words: you are shown how strongly it can be held and what it would have caught in the past four weeks' sessions, and one yes puts it in force. The console's Rules page shows which rules are followed, broken or in the way. `rules-status` shows what holds on this install and `rules-set` turns a rule off. Guide: [`docs/guides/rules.md`](docs/guides/rules.md).

Files of secrets (env files, private keys, credential folders) are out of reach of the sessions Duncan starts, and a hook refuses a shell command that names one. Guide: [`docs/guides/secrets-and-checks.md`](docs/guides/secrets-and-checks.md).

### Hand work to another install

`hand-over` makes a request for a colleague's install or a second one of your own, with the names you listed masked, and writes it into a folder the two share once you have said yes to its whole text. The result comes back the same way. A name that nobody listed can still stand in it. Guide: [`docs/guides/hand-over.md`](docs/guides/hand-over.md).

### Run sessions from the browser

`serve` opens a local console. Pick a project, write what you want and press Start: the session runs on your machine, you see it work, answer its questions and approve or refuse its steps with buttons, and it keeps going when you close the tab. You can read the sessions you opened in a terminal or VS Code, and see what each costs. Start it in your own terminal, since the link it prints is for your eyes. Guide: [`docs/guides/host-sessions.md`](docs/guides/host-sessions.md). With one setting you can use it from your phone on your home network: [`docs/guides/home-network.md`](docs/guides/home-network.md).

Every session Duncan starts (the console's, a review, a benchmark, the night's jobs) runs in a **sandbox** built with bubblewrap. It sees only the folders its job needs, finds secrets files empty and reaches no network but one door Duncan holds. The sandbox builds on Linux only, with bubblewrap 0.8.0 or later. On a machine that cannot build it the install is a **trial**: the workflow, memory, checks and the console's pages work, and nothing that starts a session does. `models-status` says which you have. Guide: [`docs/guides/sandbox.md`](docs/guides/sandbox.md).

### Choose where the models come from

Sessions Duncan starts use Claude's command line, and `models-setup` picks how it signs in: your **subscription** (the default), a **key** from the vendor, or a **gateway**, a company proxy in front of the models. On a key or a gateway the session never holds the credential, a spending limit that only you can raise stops runaway cost, and a session found signing in another way is ended. `models-status` shows what the next session would use. Guide: [`docs/guides/model-setting.md`](docs/guides/model-setting.md).

### Check a change

- **`tests-for`** runs the tests that exercise what you changed, says why each was picked, and remembers what passed. It picks Jest tests. Guide: [`docs/guides/targeted-tests.md`](docs/guides/targeted-tests.md).
- **Checks at close**: a task closes only when its verify command and the tests of its change pass, and a plan closes only when the whole suite passes, or, where you set it to run at night and at a release, the tests of the plan's change. A failure the change did not cause is told apart and does not block it. Guide: [`docs/guides/secrets-and-checks.md`](docs/guides/secrets-and-checks.md).
- **`heavy-run`** runs a test suite, a build or a type-check fitted to the memory left on the machine.
- **A fresh review**: `/review-change` has one new model session, which has not seen the work, read a change and report findings. It starts only when you ask and confirm its plan, and needs the sandbox. Guide: [`docs/guides/review.md`](docs/guides/review.md).

### Ask the repo and measure it

- **One question, one step**: `find` takes a question in plain words and gives the passages of your records that decide it, each with its file, its line and its date. What holds now comes before what it replaced. It reads the files as they are, calls no model and needs no index. On Claude Code a hook gives up to two such passages with your message when they match it strongly, and nothing otherwise.
- **A knowledge base that grows**: when a plan closes, `complete` names what the project's `knowledge/` lacks or may hold wrongly. `knowledge-propose` takes the pages the session wrote, checks each statement's source and keeps them all on one yes. Guide: [`docs/guides/knowledge-base.md`](docs/guides/knowledge-base.md).
- **A subagent starts with what it needs**: `brief` prints the text to hand over with a task: the role, the facts and skills that bear on it, the conventions to read and the proof. `claim-task` gives the same facts and skills to an agent that does the task itself.
- **Knowledge graph**: `refresh-graph` derives it from specs, plans, milestones and decisions, and `query-graph` answers a question from it, with an honest no-match and an `asOf` date for the past. On Claude Code a hook refreshes the index at session start.
- **Evals and routing**: eval rows assert properties of the deterministic parts (`eval-run`, `eval-baseline`, `eval-delta`). Playbooks declare a `model-tier`, and `set-model-tier` refuses a change without a green eval delta.
- **Metrics**: `snapshot-metrics` appends one dated record to `assistant/metrics/snapshots.jsonl`; `record-question` keeps the questions a session answered another way.
- **Monthly effort**: `effort-month` splits a month's working days across projects in proportion to measured time, and `/lead-report` drafts the update.

### Annotate the running app

`annotate-proxy` fronts a running dev server (websockets and hot reload pass through), injects a selection overlay into HTML only, and never modifies the project. Point at an element, write a note, save: the mark lands in `assistant/annotations/` and a pointer appears in that project's `todos.md`; `marks` renders each one ready to act on. Start it by alias, `annotate-proxy '{"alias":"my-app"}'`, from a launch registry that records how each frontend runs (`launch-ui` prints the commands), or say "start annotate on my-app" and the `/annotate` skill does the same. The registry starts empty and is gitignored; its format is in [`mcp-server/TOOLS.md`](mcp-server/TOOLS.md).

### Skills and the personal layer

Each workspace holds your profile, decisions, growth goals, tasks, inbox, journal and reports. The workflow's skills are LLM-neutral playbooks under `domains/it/playbooks/`, and a workspace can add or replace skills under `workspaces/{ws}/skills/`. Each is a slash command where the tool supports it (`.claude/skills/`, `.gemini/commands/`, `.cursor/commands/`, made by `sync-wrappers`) and runnable anywhere by reading its file. The shipped ones are indexed in [`domains/it/playbooks/SKILLS.md`](domains/it/playbooks/SKILLS.md); an install with workspaces gets its own index at `assistant/skills-map.md`, rebuilt by `skills-map`. The daily ones are `/catchup`, `/standup`, `/digest`, `/wrap-up` and `/plan-review`. The shipped personas are in `domains/it/personas/`, and `brief` hands one to a subagent with its task; see [`docs/guides/creating-personas.md`](docs/guides/creating-personas.md).

A project may also declare a design system: `refresh-tokens` snapshots its tokens, plans carry a `uiWork` level, and `quality-gate` honors the declaration.

## What works on which host

Duncan's files and commands work with any assistant that can read a file and run a shell command. Some things need more.

| | Claude Code | Gemini CLI, Cursor, Codex, Copilot |
|---|---|---|
| Workflow, memory, conventions, checks at close | yes | yes, through the CLI |
| Slash-command skills | yes | Gemini CLI and Cursor; the others read the playbook file |
| Rules held by code (the guard before each step, in Bash and in PowerShell) | yes | no: the rules are words in the init file, read first from `.ai/rules.md` |
| Memory loaded at session start, passages of the records given with a message, an agent sent back when its change fails a test | yes | no |
| Sessions Duncan starts (console, review, night, benchmark) | yes, with Claude's command line, on Linux with bubblewrap | the same, from the command line; the session itself is always Claude's |

The table in [`mcp-server/TOOLS.md`](mcp-server/TOOLS.md) under "Rules by host" is the full account for the rules, and [`docs/guides/surface-matrix.md`](docs/guides/surface-matrix.md) covers the surfaces.

## Documentation by theme

| Theme | Where |
|---|---|
| First run and the first full cycle | [`docs/getting-started.md`](docs/getting-started.md), [`docs/guides/setup.md`](docs/guides/setup.md), [`docs/guides/installing.md`](docs/guides/installing.md) |
| Architecture and the mental map | [`docs/repo-mental-map.md`](docs/repo-mental-map.md), [`docs/guides/mcp-server-architecture.md`](docs/guides/mcp-server-architecture.md), [`docs/guides/layers.md`](docs/guides/layers.md), [`docs/guides/surface-matrix.md`](docs/guides/surface-matrix.md) |
| The commands used most, on one page | [`docs/quick-reference.md`](docs/quick-reference.md) |
| Command and tool reference | [`mcp-server/TOOLS.md`](mcp-server/TOOLS.md) |
| Rules, sandbox, secrets and models | [`docs/guides/rules.md`](docs/guides/rules.md), [`docs/guides/sandbox.md`](docs/guides/sandbox.md), [`docs/guides/secrets-and-checks.md`](docs/guides/secrets-and-checks.md), [`docs/guides/model-setting.md`](docs/guides/model-setting.md) |
| Handing work to another install | [`docs/guides/hand-over.md`](docs/guides/hand-over.md) |
| Sessions, tests and review | [`docs/guides/host-sessions.md`](docs/guides/host-sessions.md), [`docs/guides/targeted-tests.md`](docs/guides/targeted-tests.md), [`docs/guides/review.md`](docs/guides/review.md) |
| Writing context, personas and agents | [`docs/guides/writing-project-contexts.md`](docs/guides/writing-project-contexts.md), [`docs/guides/creating-personas.md`](docs/guides/creating-personas.md), [`docs/guides/creating-claude-agents.md`](docs/guides/creating-claude-agents.md), [`docs/guides/creating-gemini-agents.md`](docs/guides/creating-gemini-agents.md) |
| Token efficiency and loading | [`docs/guides/token-optimization-techniques.md`](docs/guides/token-optimization-techniques.md), [`docs/guides/loading-strategies.md`](docs/guides/loading-strategies.md) |
| Working with the agent | [`docs/guides/standard-vs-driver.md`](docs/guides/standard-vs-driver.md), [`docs/guides/mcp-code-review.md`](docs/guides/mcp-code-review.md), [`domains/it/agent-rules.md`](domains/it/agent-rules.md) |
| Taking a product release | [`docs/guides/upgrading.md`](docs/guides/upgrading.md), [`UPGRADE.md`](UPGRADE.md) |
| Per-client MCP setup | [`mcp-server/configs/`](mcp-server/configs/) |
| What each release added | [`CHANGELOG.md`](CHANGELOG.md) |
| The feature map | [`docs/feature-map/duncan.html`](docs/feature-map/duncan.html) |
| Slide decks and visual guides | [`docs/presentations/`](docs/presentations/) |

## Supported LLMs

| LLM | Init file | Notes |
|---|---|---|
| Claude Code | `CLAUDE.md` | Best supported: slash-command skills, the session hooks and the rules guard work out of the box. |
| Gemini CLI | `GEMINI.md` | Commands in `.gemini/commands/`; stdio MCP setup in `mcp-server/configs/generic-stdio.md`. |
| Cursor | `.cursorrules` | Commands in `.cursor/commands/`; MCP template in `mcp-server/configs/cursor.md`. |
| GitHub Copilot | `.github/copilot-instructions.md` | No MCP support; the CLI works directly. |
| OpenAI / Codex and cross-tool | `AGENTS.md` | The `AGENTS.md` standard: read it when there is no more specific file. |

The init files are generated from one neutral source by `gen-init-files`. Any tool that reads a text file gets the same rules, and any tool that can run a shell command gets the whole workflow through the CLI.

## Hard rules

Read before letting an agent loose. They are stated in every init file, and on Claude Code the rules guard holds the git rule and the memory rule by code.

- **Agents never commit or publish.** They never `commit`, `push`, `merge`, `rebase`, `reset`, `cherry-pick` or `revert`, never delete a branch, worktree, stash or tag, and never discard uncommitted work (`restore`, `clean`, `checkout -- <path>`, forced switches). They may fetch, create branches and worktrees, switch branches in their own worktree, stash, stage and apply patches. An agent surfaces a commit message and you commit and push.
- **Never push to `origin`; never commit to `main` or `master`.** Branch and let the operator merge.
- **Memory, profile and learned conventions change only on your yes**, through the commands that ask you.
- **Never create, drop or migrate a database** without explicit approval.
- **Heavy jobs** (a test suite, a build, a type-check, lint) run only through `heavy-run`, never bare.

On a host that runs no hooks these rules are words the agent reads, and nothing checks a step. [`docs/guides/rules.md`](docs/guides/rules.md) says what is held and what is not. [`SECURITY.md`](SECURITY.md) says what Duncan protects, what is yours to look after and how to report a flaw.

## Contributing

Faults, ideas and pull requests are welcome. [`CONTRIBUTING.md`](CONTRIBUTING.md) says how to set the product up, what a change needs and where it goes. Duncan is the work of one person, so an answer can take a while.

## Extending the repo

Everything you add lives in a place that starts empty and travels with your copy:

- **Eval rows**: `workspaces/{ws}/evals/rows/`, run beside the shipped rows (the contract is in `domains/it/evals/README.md`).
- **Skills**: the engine's playbooks under `domains/it/playbooks/` are the base; your own go in `workspaces/{ws}/skills/{name}/SKILL.md`, then `sync-wrappers` and `skills-map`.
- **Memory and conventions**: `workspaces/{ws}/memory/` and `workspaces/{ws}/conventions.md`.
- **Personas**: `workspaces/{ws}/personas/`, over the shipped ones in `domains/it/personas/`.
- **Design systems**: `workspaces/{ws}/design-systems/`.
- **Benchmark data**: tasks and plans in `workspaces/{ws}/benchmarks/`; run records and check records under `assistant/benchmarks/`.
- **The launch registry**: `assistant/launch-registry.yaml`.
- **Hooks**: `.claude/hooks/`, wired in `.claude/settings.json`; each is written to fail silently.

`layers` lists what each kind is read from and what still sits in an old location.

## Version

The version is single-sourced from `mcp-server/package.json`; the changelog is [`CHANGELOG.md`](CHANGELOG.md), and [`docs/guides/installing.md`](docs/guides/installing.md) installs it from its archive.

## Licence and author

Duncan is under the Apache License 2.0. The text is in [`LICENSE`](LICENSE) and the copyright holder is named in [`NOTICE`](NOTICE). Anyone may use, change and pass on the product under those terms. A change you send to the project is taken under the same licence, as the fifth section of the licence says.

Duncan is written by Daniel Caetano ([GitHub profile](https://github.com/dcae33)).

- The repository is at <https://github.com/dcae33/duncan>.
- The release archives are published at <https://github.com/dcae33/duncan/releases>.
- A fault is reported at <https://github.com/dcae33/duncan/issues>; a security flaw as [`SECURITY.md`](SECURITY.md) says, not in a public issue.
