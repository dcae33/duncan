# Documentation Folder

**Purpose**: Human reference materials — guides, examples, and presentations that are NOT loaded by AI tools.

## What goes here

This folder is **Tier 2** content — material humans read but AI clients should not auto-load:

- Detailed implementation guides
- Extended examples and walkthroughs
- Architecture decision records (ADRs)
- Migration guides
- Troubleshooting docs
- Slide decks and visual guides (`presentations/`)

## What does NOT go here

**AI context** lives elsewhere:
- Personas → `domains/{domain}/personas/`
- Project contexts → `workspaces/{ws}/projects/`
- Workflow prompts → `domains/{domain}/prompts/archive/` (fallback for non-MCP clients)
- Tier-0 navigation → `.ai/README.md`, root `README.md`, `CLAUDE.md`, `GEMINI.md`

**Personal / operator content** lives in the workspaces, one set per workspace:
- Operator profile → `workspaces/{ws}/profile.md`
- Decisions log → `workspaces/{ws}/decisions/`
- Growth goals → `workspaces/{ws}/growth/goals.md`
- Generated reports and journals → `workspaces/{ws}/reports/`, `workspaces/{ws}/journal/`

**Operational data** (activity log, metrics, graph index, dashboard) stays per instance in `assistant/`; it is never synced.

## Usage with AI tools

AI clients can read specific docs/ files when explicitly asked, but they should **never** be part of auto-loaded context.

**Don't**: "Load all files in `docs/`"
**Do**: "If you need details on X, read `docs/<specific-file>.md`"

## Current contents

```
docs/
├── README.md                           # this file
├── getting-started.md                  # fresh-clone walkthrough
├── repo-mental-map.md                  # architecture reference (static)
├── feature-map/
│   └── duncan.html            # interactive feature map (open in a browser)
├── guides/
│   ├── mcp-server-architecture.md      # JSON-RPC, Zod, MCP transport, end-to-end flow
│   ├── layers.md                       # the three layers of the source: what a folder may import, where a new command goes
│   ├── surface-matrix.md               # run the workflow from any tool (terminal/IDE/Desktop/web)
│   ├── creating-personas.md
│   ├── creating-claude-agents.md
│   ├── creating-gemini-agents.md
│   ├── writing-project-contexts.md
│   ├── token-optimization-techniques.md
│   ├── loading-strategies.md
│   ├── mcp-code-review.md
│   ├── workspace-tools.md              # where a tool lives, its packages, and its browser
│   ├── model-setting.md                # where model sessions sign in, the spending limit, the key keeper
│   ├── sandbox.md                      # the sandbox of every model session: what it sees, writes and reaches, bubblewrap, the setting that runs sessions open
│   ├── review.md                       # review a change with a fresh session: what it is for, how to ask, what it reads, its findings and records
│   ├── host-sessions.md                # agent sessions from the console: open it, start and answer a session, what the guard protects and what not
│   ├── host-for-a-program.md           # a script of your own runs the console's sessions: the setting, the pass, every address, the number of the surface
│   ├── secrets-and-checks.md           # checks at a task's and a plan's close, the files of secrets, what the sandbox closes and what stays open
│   ├── hand-over.md                    # hand work to another install: the shared folder, what is masked and what is not, who can still get at the names
│   ├── targeted-tests.md               # test what you changed: the tests-for command, its map, its misses
│   └── upgrading.md                    # take a product release: merge, migrations, drift
└── presentations/                      # slide decks and visual guides
```

**Interactive feature map** — `feature-map/duncan.html` is a self-contained, dependency-free HTML artifact (opens by double-click) that maps the whole repo: feature constellation, spec-first lifecycle, per-feature *achieved / caveats / future-proofing* cards, skills catalog, seamless-prompting examples, client surface, file/state model, and an onboarding path. It supersedes the static `repo-mental-map.md` as the living overview. To build the same map for another project, see `guides/creating-a-feature-map.md`.

**Surfaces guide** — `guides/surface-matrix.md` maps every usage surface (terminal, Claude Code, Cursor, Gemini CLI, VS Code + Copilot, Claude Desktop, and the web companion) to the core journeys, with each tool's auto-load, MCP, and skill-command story — and the universal pointer fallback for tools without native commands.

## Token efficiency

Keeping detailed documentation outside the AI auto-load path means:

- AI sessions only load what they need (~1–3k tokens vs ~22k unoptimized)
- Lower per-session cost
- AI gets relevant context, not everything
- Humans still have deep references when they want them

## Contributing

1. Ask: "Is this AI context, operator content, or human reference?"
2. AI context → appropriate `domains/` folder
3. Operator content → `assistant/`
4. Human reference → here in `docs/`
5. If you create a new subdirectory, update this README
