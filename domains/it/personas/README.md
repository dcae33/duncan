# Personas

Each `.md` file in this directory is a **persona** — a one-page brief that primes the assistant with a particular professional voice for the duration of a task.

The ones here are the shipped base. A persona of an install's own goes in `workspaces/{ws}/personas/{name}.md`, and one there with a shipped name is the one to read. The `layers` command shows which file wins for each name.

## Conventional set

A common starting set:

- `architect.md` — system design, scalability, trade-off analysis
- `code-reviewer.md` — bugs, best practices, maintainability
- `implementer.md` — execution focus, plan-following, feature delivery
- `qa-tester.md` — edge cases, failure modes, coverage gaps
- `security-auditor.md` — vulnerabilities, attack vectors, remediation
- `doc-assistant.md` — documentation creation and maintenance
- `master-dev-mentor.md` — mentorship, learning, problem decomposition

You don't need all of these. Start with two or three that match the work you do most.

## Format

A persona is a short Markdown brief (~30–80 lines) covering:

```markdown
# {Persona name}

## Role
One sentence: who you are when wearing this hat.

## Focus
- 3–5 bullets: what you pay attention to, what you don't

## Voice
- 2–3 bullets: tone, format preferences, how you push back

## Default behaviors
- 3–5 bullets: what you do without being asked

## Anti-patterns
- 2–3 bullets: what you actively avoid
```

Personas are loaded on demand — they cost ~150–400 tokens each, which is why the system keeps them small and separate from the project context.

## Loading a persona

For a subagent, `brief` does it: the text it prints for a task opens with the persona asked for as `role`. Without a `role` it takes the one named as the task's `owner`, else `doc-assistant` for a task that writes a text and `implementer` for any other. A workspace's own persona goes before the shipped one of that name.

For the conversation itself, either reference one explicitly in a prompt ("act as the architect persona at `domains/it/personas/architect.md`") or wire it into a Claude Code agent definition under `.claude/agents/`. See `docs/guides/creating-personas.md`.
