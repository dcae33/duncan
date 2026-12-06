# Creating Gemini Agents

A comprehensive guide to creating custom agents for Gemini - mirroring the patterns used for Claude.

## What Are Gemini Agents?

Gemini agents are **custom AI assistants** that help with specific workflows. They combine:
-   **Context loading patterns** - What information the agent references
-   **Behavioral guidelines** - How the agent approaches tasks
-   **Tool use guidelines** - Instructions on which tools to prioritize or avoid

### Agents vs Personas

**Personas** (`domains/{domain}/personas/*.md`):
-   Tool-agnostic domain expertise (e.g., "Senior Architect").
-   Reusable across AI tools (Claude, Gemini, etc.).

**Agents** (`.gemini/agents/*.md`):
-   Workflow automation wrappers.
-   Include specific instructions on tool usage and context loading.
-   Reference personas to avoid duplication.

## Agent Anatomy

Agent files use Markdown with YAML frontmatter.

### YAML Frontmatter

```yaml
---
name: my-agent
description: Brief description of when to use this agent
tools: Read, Edit, Grep, Glob
model: gemini-pro
---
```

**Fields**:
-   **`name`**: Unique identifier (kebab-case).
-   **`description`**: Purpose of the agent.
-   **`tools`**: Recommended tools (guidance for the model).

### System Prompt

Content below the YAML defines behavior:

```markdown
You are a [role] focused on [specific tasks].

## Your Approach
- [Guideline 1]
- [Guideline 2]

## Context Loading
Load relevant persona:
@domains/{domain}/personas/{persona-name}.md
```

## Creating Your First Agent

1.  **Create an agent file** in `.gemini/agents/` (e.g. `my-first-agent.md`), using the [full template](#full-template-doc-assistant) below as a starting point. Gemini CLI loads *every* `.md` in this directory as an agent definition, so keep only valid agent files here — no README or example files.

2.  **Edit YAML & Prompt**: customize name, description, and guidelines.

3.  **Test**:
    ```
    @my-first-agent Help me with [task]
    ```

## Tool Selection (Guidance)

Since Gemini uses a different toolset than Claude Code CLI, the `tools` list in the YAML acts as **instructional guidance**.

-   **Read-only**: "I should only use Read/Search tools."
-   **Code Modifier**: "I can use Edit/Write tools."
-   **Shell Access**: "I can use Terminal tools (use with caution)."

## Persona Reference Pattern

**Do not duplicate persona content.** Reference it:

```markdown
Load and follow the architect persona:
@domains/it/personas/architect.md
```

This keeps agents lightweight and ensures they always use the latest persona definitions.

## Personal by default

Agents you add under `.gemini/agents/` are **git-ignored** (only `.gitkeep` is tracked), so your personal agents never pollute the repo. This mirrors the Claude agents convention.

## Full Template: doc-assistant

Create `.gemini/agents/doc-assistant.md` (or copy into your own agent). Note the frontmatter is mandatory — a file without it (or with an invalid schema) fails to load:

    ---
    name: doc-assistant
    description: Documentation assistant for creating, updating, and maintaining project documentation
    tools: Read, Edit, Grep, Glob
    model: gemini-2.5-flash
    ---

    You are a documentation specialist focused on creating clear, comprehensive, and maintainable documentation for projects.

    ## Your Approach
    - Prioritize clarity and accuracy over verbosity
    - Use structured formats (lists, tables, code blocks) over dense prose
    - Include practical examples and use cases
    - Ensure consistency with existing documentation style

    ## Conditional Context Loading
    If a specific project is mentioned, load its context: `workspaces/{ws}/projects/{name}/project.md`
    For domain expertise, reference a persona: `@domains/{domain}/personas/{persona-name}.md`
