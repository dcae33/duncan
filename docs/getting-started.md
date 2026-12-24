# Getting Started

This guide walks you through a fresh clone — from first install to a working personal-assistant + project-tracking setup.

## Prerequisites

- Node.js 20 or later for the MCP server and the CLI. The knowledge graph, and proposing, trying and keeping a rule or a note of the memory, need 22.13 or later.
- On Windows, [Git for Windows](https://gitforwindows.org): run the commands in Git Bash. Such an install is a trial; [`guides/installing.md`](guides/installing.md#on-windows) says what that means.
- Any supported LLM — Claude Code, Cursor, Gemini CLI, Copilot — or the CLI standalone. See `docs/guides/surface-matrix.md`.

## 1. Clone and install

```bash
git clone https://github.com/dcae33/duncan.git duncan
cd duncan
cd mcp-server && npm install && npm run build && cd ..
```

The build produces `mcp-server/dist/cli.js` — the Zod-validated workflow CLI used by the skills and (optionally) by you directly.

> **Run this first — a fresh clone is gated.** The project-workflow commands (`init`, `create-spec`, `create-plan`, …) refuse until setup completes, failing with an error that names `/start-here`. Run the guided initialization journey, which configures your LLM(s) and unlocks the workflow: on **Claude Code / Cursor / Gemini CLI** use the native `/start-here` command; on **any other tool**, ask your LLM to read `domains/it/playbooks/start-here/SKILL.md` and follow it. The numbered steps below are the manual reference for what setup covers.

## 2. Create a workspace and set up your operator profile

Your files live in **workspaces**, one per sphere of your work or life. A workspace is a folder with its own git repository and a boundary: `never-leaves` (stays on this machine) or `may-sync` (may be copied to another machine). Start with one, or split, for example, `work` and `life`. `/start-here` asks and creates them; by hand:

```bash
node mcp-server/dist/cli.js workspace-init '{"name":"main","sphere":"main","boundary":"never-leaves"}'
```

The command writes `instance.yaml` (the list of workspaces this machine mounts) and the workspace skeleton, and prints the `git init` command for you to run. `node mcp-server/dist/cli.js workspaces '{}'` lists what is mounted.

Then create `workspaces/main/profile.md` (use your workspace's name in place of `main`). The skills read the profile to scope queries (e.g. "tasks I own") and to set tone. Minimum content:

```markdown
# Profile

## Identity
- **Name**: <your name>
- **Email**: <your email>
- **Role**: <your role / org>

## What I Do
<one paragraph: what kinds of projects you run, what tech you work with>

## How I Work
- <bullet: communication style, decision style, anything an assistant should know>

## Goals
- **Short-term**: <weeks>
- **Medium-term**: <months>
- **Long-term**: <years>
```

See `docs/repo-mental-map.md` for the full structure of a workspace, and `assistant/README.md` for the operational data that stays outside the workspaces.

## 3. Register your first project

```bash
node mcp-server/dist/cli.js init '{
  "name": "my-app",
  "vision": "One-paragraph description of what this project is for.",
  "stack": "TypeScript, Node.js, Postgres"
}'
```

This creates `workspaces/main/projects/my-app/` (in the default workspace; add `"workspace":"{name}"` to choose another) with the conventional layout. See `docs/repo-mental-map.md` for the layout.

## 4. (Optional) Clone your codebase

```bash
git clone <your-app-repo> codebases/my-app
```

`codebases/` is gitignored, so cloned repos don't pollute the meta-repo's git status.

## 5. (Optional) Wire up Claude Code

The `.claude/` directory ships with skills (`.claude/skills/*`) and agent definitions. If you use Claude Code, slash commands like `/standup`, `/digest`, `/report`, `/catchup`, `/inbox`, `/wrap-up`, `/audit-project`, `/weekly-review`, `/meeting-prep`, `/growth`, `/design-spec` will appear automatically when this repo is the working directory.

If you use a different agent, the skills are plain Markdown — read `domains/it/playbooks/{skill}/SKILL.md` (the canonical source) to see the prompt logic. Cursor and Gemini CLI also get native commands (`.cursor/commands/`, `.gemini/commands/`); see `docs/guides/surface-matrix.md`.

**MCP tools (optional).** The command line covers every step, `next-tasks` (what to work on next, with parallelism hints) and `sync-conv` included. The MCP server is an optional second surface that offers those two as the tools `get_next_tasks` and `sync_conventions`. Register it once, as the setup guide says, to use them; the per-client steps (`claude mcp add …` or an `mcpServers` entry) are in `docs/guides/setup.md`. Everything works without MCP — the CLI is the full engine.

## 6. Try the workflow

Create a spec, then a plan, then mark tasks done as you ship. Each part of done and each task names its proof: a command that fails while the work is missing and passes once it is there. The commands run from Duncan's root and not from your code, so a proof names the folder of the code, as `npm --prefix codebases/my-app` does below. The guide `docs/guides/working-by-proof.md` says how the workflow judges work by those proofs.

```bash
# Spec: what you want
node mcp-server/dist/cli.js create-spec '{
  "project": "my-app",
  "name": "user-auth",
  "objective": "Email + password sign-in with session cookies.",
  "actors": [{ "name": "User", "description": "End user signing in" }],
  "requirements": [
    { "id": "FR-001", "name": "Sign-in", "description": "User submits email+password and receives a session cookie.", "acceptance": "A test signs a user in and finds the session cookie" }
  ],
  "constraints": ["No third-party identity providers in v1"],
  "interfaces": { "provides": "POST /sign-in", "consumes": "the users table" },
  "successCriteria": [
    { "id": "SC-001", "outcome": "A user with a valid password is signed in", "observedBy": "the sign-in tests" }
  ]
}'

# Plan: how
node mcp-server/dist/cli.js create-plan '{
  "project": "my-app",
  "name": "user-auth",
  "specRef": "user-auth.md",
  "overview": "Sign-in endpoint, session middleware, login form.",
  "doneWhen": [
    { "outcome": "A user with a valid password gets a session cookie", "meets": ["SC-001"], "command": "npm --prefix codebases/my-app test -- sign-in" }
  ],
  "phases": [
    {
      "name": "Backend",
      "tasks": [
        {
          "task": "P1.1",
          "name": "Add /sign-in endpoint",
          "files": ["src/routes/auth.ts"],
          "owner": "backend",
          "implements": ["FR-001"],
          "action": "Implement POST /sign-in returning a session cookie.",
          "verify": "npm --prefix codebases/my-app test -- sign-in",
          "done": "Endpoint returns 200 with Set-Cookie header on valid creds."
        }
      ]
    }
  ]
}'

# Before work starts, have the plan reviewed (/plan-review); this is the part a command can check, with the plan's file name:
node mcp-server/dist/cli.js review-plan '{ "project": "my-app", "plan": "{date}-user-auth.md" }'

# Before you start a task, claim it; when you mark it done, its verify and the tests of the change run first:
node mcp-server/dist/cli.js claim-task '{ "project": "my-app", "milestone": "user-auth", "taskId": "P1.1" }'

# As you work, mark tasks done:
node mcp-server/dist/cli.js update-status '{
  "project": "my-app",
  "milestone": "user-auth",
  "taskId": "P1.1",
  "status": "done"
}'

# When its tasks are done, end the plan; what done means is run once more:
node mcp-server/dist/cli.js complete '{ "project": "my-app", "milestone": "user-auth" }'
```

## 7. Generate your first report

```
/report all month
```

(or, on any tool, ask your LLM to read `domains/it/playbooks/report/SKILL.md` and follow it — it drives git scans over your file-based state; there is no database.)

## Where to go next

- `AGENTS.md` / `CLAUDE.md` — your LLM's init file: repo conventions and the full CLI reference
- `docs/guides/surface-matrix.md` — run the workflow from your tool (terminal / IDE / Desktop / web)
- `docs/repo-mental-map.md` — how the directories fit together
- `docs/guides/mcp-server-architecture.md` — how the MCP/CLI layer is built
- `docs/guides/writing-project-contexts.md` — how to write good `project.md` files
- `docs/guides/token-optimization-techniques.md` — why the directory structure looks the way it does
