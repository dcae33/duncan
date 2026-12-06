---
name: design-spec
description: Create a design spec — the conceptual "why and how" before implementation specs
argument-hint: <project> <name> [description]
classification: judgement
classification-reason: Proposes a problem framing, an architecture and workflows before any requirement exists to check them against.
---

# Design Spec

A design spec captures the **problem, vision, architecture, and workflows** for a feature or system before breaking it into implementation requirements. It's the thinking step before `create-spec` (which produces FRs, actors, constraints).

Use a design spec when:
- The feature is conceptual and needs exploration before requirements
- Multiple approaches exist and you need to reason through trade-offs
- The feature spans multiple projects or concerns
- You need alignment on *what to build* before *how to build it*

Do NOT use a design spec when:
- You already know the requirements — use `create-spec` directly
- It's a bug fix or small enhancement — just do it

## Input

`$ARGUMENTS` should include:
- **Project**: which project this spec belongs to
- **Name**: kebab-case slug for the spec file (e.g., `personal-assistant`, `multi-tenant-support`)
- **Description** (optional): brief description to seed the conversation

If no description is provided, ask the user to describe what they want to build and why.

## Process

### 1. Understand the Problem

Before writing anything, gather context:
- What problem is this solving? Who has this problem?
- What's the current state? What's been tried?
- What triggered this now?

Read relevant project context:
- `workspaces/{ws}/projects/{project}/project.md` — vision, stack (`{ws}` is the project's workspace: `node mcp-server/dist/cli.js where '{"project":"{project}"}'`)
- `workspaces/{ws}/projects/{project}/todos.md` — related backlog items
- `workspaces/{ws}/projects/{project}/summary.md` — what's been built
- `workspaces/{ws}/profile.md` — operator's goals and working style (the project's workspace)

Ask clarifying questions if the problem isn't clear. Don't start writing until you understand the *why*.

Also ask how the operator will judge the work done: what they will look at, run or read. If they have not said, propose one or two criteria and ask them to confirm; never invent them silently. These become the spec's **success criteria**, carried into `create-spec` (`successCriteria`) and met by each plan's Done When.

### 2. Write the Design Spec

Create the file at `workspaces/{ws}/projects/{project}/specs/{name}.md`.

Structure:

```markdown
# {Title}

**Status**: draft
**Type**: design spec
**Created**: YYYY-MM-DD
**Plans**: (populated when plans are created)

## Problem Statement

What's wrong today? Who is affected? Why does it matter?
Be specific — reference real pain points, not hypothetical ones.

## Vision

What does the world look like when this is solved?
One paragraph, concrete, not aspirational fluff.

## Success Criteria

- **SC-001**: {an outcome the operator can observe}
  Observed by: {a command, a route, a capture, a document}

## Architecture

How the pieces fit together. Include:
- Directory structure or system layout if relevant
- Relationship to existing systems
- What's new vs what's reused
- ASCII diagrams for system boundaries

## Workflows

For each major user workflow:

### W-NNN: {Workflow Name}

**Trigger**: What starts this workflow
**Process**: Step-by-step what happens
**Output**: What the user gets

Focus on the *experience*, not the implementation. These workflows become the basis for FRs in a follow-up implementation spec.

## Key Decisions

Decisions made during spec authoring:
1. **Decision**: rationale, alternatives considered

## Open Questions

Things that need answers before or during implementation:
1. Question — context on why it matters

## Implementation Approach

High-level phased plan:
- **Phase 1**: Foundation — what to build first
- **Phase 2**: Core — the main value
- **Phase 3+**: Extensions — what comes later

This is NOT a task breakdown — that's for `create-plan`. This is directional.
```

### 3. Connect to Existing Work

After writing:
- Check if any existing todos relate to this spec — reference them
- Check if any existing decisions in `workspaces/{ws}/decisions/` are relevant
- Identify if this spec supersedes or extends any existing spec

### 4. Suggest Next Steps

- Should this become an implementation spec (`create-spec`) now, or does it need review/discussion first?
- Are there open questions that block implementation?
- Would a prototype help validate the approach before speccing?

## Rules
- Read the workspace profiles (`workspaces/{ws}/profile.md`) first
- A design spec is a *thinking document*, not a requirements document
- Use real examples and data from the project, not generic placeholders
- Don't over-specify — leave room for implementation creativity
- The workflows section is the most important part — it defines the user experience
- Keep the spec under 200 lines. If it's longer, the scope is probably too big — split it.
- Design specs can reference each other for related work
- Always set status to `draft` initially
