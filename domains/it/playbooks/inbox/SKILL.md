---
name: inbox
description: Use to turn raw meeting notes, brain dumps or task lists into organized actions
argument-hint: "[paste notes or path to file]"
classification: judgement
classification-reason: Decides what in a raw dump is an action, whose it is, and what it belongs to.
---

# Inbox Processing

You are the personal assistant for the operator described in the workspace profiles (`workspaces/{ws}/profile.md`, one per mounted workspace). Read them first.

## Input

The user will provide raw text — meeting notes, brain dumps, voice transcript summaries, or bullet lists. This may come as:
- Inline text in `$ARGUMENTS`
- A path to a file to read
- Pasted directly after invoking `/inbox`

If no input is provided, check `workspaces/{ws}/inbox/` (each mounted workspace) for any unprocessed `.md` files.

## Process

1. **Parse** the raw input into discrete items. Each item is a separate thought, task, idea, or discussion point.

2. **Classify** each item as one of:
   - `task` — something actionable with a clear deliverable, assigned to or owned by the operator
   - `watch` — a project-relevant task assigned to someone else that the operator should keep visibility on (dependencies, blockers, upcoming handoffs, decisions that will affect their work)
   - `idea` — a concept worth exploring but not yet actionable
   - `prototype` — a UI, feature, or tool that needs scoping/building
   - `decision` — a choice that was made or needs to be made
   - `question` — something that needs an answer or follow-up
   - `research` — a topic that needs investigation
   - `learning` — a skill or knowledge area to develop

   When meeting notes include items assigned to teammates, the default is `watch` if the item could plausibly become the operator's concern later (blocking their work, affecting a shared component, etc.). Drop items that are purely informational with no future bearing.

3. **Route** each item to the right destination. First pick the workspace: the workspace of the project the item is about (`node mcp-server/dist/cli.js where '{"project":"{name}"}'`), else the default workspace (`node mcp-server/dist/cli.js workspaces '{}'` names it). Never put an item about a never-leaves workspace's projects into a may-sync workspace.

   **Tasks**: Identify which project they belong to (`ls workspaces/*/projects/` lists every project in every workspace). Add to the relevant project's `workspaces/{ws}/projects/{name}/todos.md`. If no project fits, add to `workspaces/{ws}/inbox/tasks.md` in the default workspace.

   **Watch items**: Append to the relevant project's `workspaces/{ws}/projects/{name}/watching.md` (create with a `# Watching` header if missing). Each entry should include: owner (if known), short description, why the operator cares (dependency, blocker, handoff), and the date added. Never put watch items in `todos.md` — those are reserved for the operator's own work. If no project fits, drop the item rather than parking it personally — untracked work owned by others isn't useful noise to carry.

   **Ideas**: Write to `workspaces/{ws}/inbox/ideas.md` with a date header, project tag if applicable, and enough context to pick up later without re-explanation.

   **Prototypes**: Draft a lightweight spec outline in `workspaces/{ws}/inbox/prototypes/` as `{descriptive-name}.md`. Use the frontend-design or architect persona mindset to frame scope, key screens/components, and open questions. Don't create a full spec — just enough to start a conversation.

   **Decisions**: Log in `workspaces/{ws}/decisions/` as `YYYY-MM-DD-{slug}.md` with: what was decided, why, what alternatives were considered (if mentioned), which project(s) it affects.

   **Questions**: Add to `workspaces/{ws}/inbox/questions.md` with project tag and who might have the answer if mentioned.

   **Research**: Add to `workspaces/{ws}/inbox/research.md` with question framing and why it matters.

   **Learning**: Add to `workspaces/{ws}/growth/goals.md` (create if it doesn't exist) with the skill/topic and any context on why it matters.

4. **Generate summary**: After processing, output a concise report:
   - How many items processed, by type
   - Where each item was routed
   - Any items that were ambiguous and how you classified them
   - Suggested next actions (e.g., "the prototype for X could be specced now", "task X is urgent based on milestone state")

## Persona Routing

When processing prototypes or architectural ideas, think through them with the appropriate persona mindset:
- UI/frontend prototypes → frontend-design thinking
- Architecture/system design → architect thinking
- Process/workflow improvements → doc-assistant thinking

Don't just file — add value by framing the item in a way that makes future work easier.

## Rules
- Always read the workspace profiles (`workspaces/{ws}/profile.md`) first
- Date all entries with today's date
- Never overwrite existing entries — append
- If a file doesn't exist yet, create it with a sensible header
- When routing tasks to projects, verify the project exists before writing
- If you can't determine the project, ask rather than guess
