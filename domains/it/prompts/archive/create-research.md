# Create Research File Prompt

**Purpose**: Generate research files via guided Q&A - processed knowledge from exploring resources, ecosystem, and stack.

---

## Target Output

**File**: `workspaces/{ws}/projects/{project-name}/research/{topic}.md`

**Token Budget**: Variable (200-500 words typical)

**Nature**: Reference material, loaded on-demand when topic is relevant

---

## Q&A Flow Instructions

Guide the user through creating a research file by asking questions **one at a time**.

### Step 1: Introduction

Explain to the user:
> "I'll help you create a research file - this captures what you've learned about a specific topic (technology, architecture pattern, external service, etc.). Unlike raw resources, research files contain processed knowledge: summaries, key findings, pitfalls discovered, and practical guidance."

### Step 2: Gather Information

Ask these questions **one at a time**, waiting for answers:

1. **Topic**
   > "What topic is this research about? (e.g., 'veramo-architecture', 'couchdb-views', 'w3c-vcdm2-spec')"

2. **Sources**
   > "What sources did you use? (docs, articles, resources/ files, experimentation)"

3. **Key findings**
   > "What are the key findings or insights? (the important things to know)"

4. **Practical guidance**
   > "What practical guidance emerged? (how to use this, patterns to follow)"

5. **Pitfalls**
   > "Any pitfalls or things to avoid? (mistakes made, gotchas discovered)"

6. **Open questions**
   > "Any unresolved questions or areas needing more research?"

### Step 3: Confirm

Summarize gathered information:
> "Here's what I have:
> - Topic: {topic}
> - Sources: {sources}
> - Key findings: {findings}
> - Guidance: {guidance}
> - Pitfalls: {pitfalls}
> - Open questions: {questions}
>
> Ready to create the research file?"

### Step 4: Generate

Create the file using the template below.

### Step 5: Review

Present the generated file:
> "Here's your research file. Any adjustments needed?"

---

## Template Structure

```markdown
# {Topic} Research

## Overview
[1-2 sentences: what this research covers and why it matters]

---

## Sources
- [Source 1]: [brief description]
- [Source 2]: [brief description]
- resources/[file]: [what it contains]

---

## Key Findings

### [Finding Category 1]
- [Finding with context]
- [Finding with context]

### [Finding Category 2]
- [Finding with context]

---

## Practical Guidance

### When to Use
- [Scenario 1]
- [Scenario 2]

### How to Implement
```[language]
[Code example if applicable]
```

### Patterns to Follow
- [Pattern 1]
- [Pattern 2]

---

## Pitfalls
- **[Pitfall 1]**: [What goes wrong and how to avoid]
- **[Pitfall 2]**: [What goes wrong and how to avoid]

---

## Open Questions
- [ ] [Question needing more research]
- [ ] [Question needing more research]

---

**Researched**: [Date]
**Last Updated**: [Date]
```

---

## Research Types

**Technology Research**:
- Framework capabilities and limitations
- Library APIs and patterns
- Integration approaches

**Architecture Research**:
- Design patterns applicable to project
- Scalability considerations
- Trade-offs analysis

**Specification Research**:
- Standards compliance (W3C, OAuth, etc.)
- Protocol details
- Interoperability requirements

**Ecosystem Research**:
- Third-party services
- External dependencies
- Integration options

---

## Quality Checks

- [ ] Topic name is descriptive (kebab-case)
- [ ] Sources are listed and accessible
- [ ] Key findings are actionable, not just facts
- [ ] Practical guidance is specific to this project
- [ ] Pitfalls help avoid real mistakes
- [ ] Open questions are tracked
- [ ] File saved to: `workspaces/{ws}/projects/{name}/research/{topic}.md`

---

**Version**: 1.0
**Created**: 2026-01-25
