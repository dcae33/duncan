# Custom Claude Code Agents

Custom agents are specialized AI assistants that help with specific workflows in Claude Code. They combine tool access control, context loading patterns, and behavioral guidelines into reusable, token-efficient wrappers.

## Getting Started

**New to agents?** Start here:

1. **Read the comprehensive guide**: [`docs/guides/creating-claude-agents.md`](../../docs/guides/creating-claude-agents.md)
   - Covers basics → advanced techniques
   - Tool selection strategies
   - Personalization patterns
   - Token optimization

2. **Copy the template**: `cp doc-assistant.example.md your-agent.md`
   - Edit YAML frontmatter (name, description, tools, model)
   - Customize system prompt for your workflow
   - Test with `@your-agent` in Claude Code

3. **Iterate and refine** based on actual usage

## Personal By Default

**Important**: All agents in this directory are **personal** (git-ignored) by default.

The repository tracks:
- ✅ `README.md` (this file)
- ✅ `*.example.md` (templates)
- ❌ Everything else (your personal agents)

This means:
- Your workflow agents stay local to your machine
- No git conflicts when team members create different agents
- You can freely experiment without affecting others
- Template provides starting point for new agents

Check `.gitignore` to see the pattern: `/.claude/agents/*` with exceptions.

## Template Files

### `doc-assistant.example.md`

Domain-agnostic template showing all agent patterns:
- YAML frontmatter structure
- System prompt with behavioral guidelines
- Conditional context loading
- Tool selection guidance
- Persona reference pattern
- Token optimization principles

**Why `.example.md` extension?**
- Claude Code only recognizes `.md` files as active agents
- Prevents template from being used directly
- Clear indicator: "This is for copying, not using"
- Copy to `.md` to activate

**To use**: `cp doc-assistant.example.md my-agent.md`

## How Agents Work

### Minimalistic Wrappers

Agent files are **deliberately minimal** (~70-120 words):
- Define metadata (name, description, tools, model)
- Provide behavioral guidelines or checklists
- Reference personas/contexts using `@` syntax
- Include conditional loading patterns

**Key principle**: Reference, don't duplicate.

### Context Reference Pattern

Agents reference (not duplicate) content from personas and project contexts:

```markdown
Load and follow the architect persona:
@domains/it/personas/architect.md

If a specific project is mentioned, also load its context:
`workspaces/{ws}/projects/{name}/project.md`
```

This pattern:
- Maintains token efficiency
- Avoids content duplication
- Makes updates propagate automatically
- Follows repository's incremental loading philosophy

### Agent Behavior

All agents should:
- Reference (don't duplicate) persona definitions when applicable
- Load contexts conditionally (only when needed)
- Respect project conventions from context files
- Provide structured, concise responses
- Use only the tools specified in their configuration

### Tool Access Control

Agents specify which tools they can use via YAML frontmatter:

```yaml
tools: Read, Edit, Grep, Glob  # File operations only
# OR
tools: Read, Grep, Glob  # Read-only access
# OR
tools: Read, Edit, Bash(git:*)  # Git operations allowed
```

This provides security boundaries - an agent can't use tools not granted to it.

## Example Usage

### Direct Reference
```
@my-architect Review the system architecture for scalability
```

### With Project Context
```
@api-reviewer Review the authentication endpoint in src/api/auth.ts
```

The agent will automatically load any referenced project context if mentioned.

### Interactive Selection
```
/agents
```
Then select the agent from the list.

## Creating Custom Agents

### Quick Start

1. **Copy template**:
   ```bash
   cp doc-assistant.example.md my-workflow.md
   ```

2. **Edit YAML frontmatter**:
   ```yaml
   ---
   name: my-workflow  # Used with @my-workflow
   description: Brief description of when to use this agent
   tools: Read, Edit, Grep, Glob  # Adjust as needed
   model: sonnet  # or opus, haiku
   ---
   ```

3. **Customize system prompt**:
   - Define agent's role and focus
   - Add checklists or guidelines
   - Include persona/context references
   - Add conditional loading patterns

4. **Test and iterate**:
   - Use `@my-workflow` in Claude Code
   - Refine based on actual behavior
   - Measure token usage (<1,000 target)

### Tool Selection by Agent Type

**Read-only reviewers** (security audits, analysis):
```yaml
tools: Read, Grep, Glob
```

**Documentation agents**:
```yaml
tools: Read, Edit, Grep, Glob
```

**Code modifiers** (feature builders):
```yaml
tools: Read, Edit, Grep, Glob, Write
```

**With git operations**:
```yaml
tools: Read, Edit, Bash(git:*)
```

**Task automators** (use cautiously):
```yaml
tools: Read, Edit, Bash  # Unrestricted shell access
```

**Security principle**: Grant minimum tools needed.

### When to Create Agents

**Create agents when**:
- ✅ You use this workflow repeatedly (>10x/month)
- ✅ Requires specific tool combination
- ✅ Needs consistent context loading pattern
- ✅ Team wants standardized approach

**Don't create agents when**:
- ❌ One-off tasks (just use persona directly)
- ❌ Simple persona reference (no wrapper needed)
- ❌ Still experimenting (iterate in chat first)
- ❌ No tool access needed (just @ mention persona)

## Agent Management

### Naming Conventions

Use kebab-case: `api-architect.md`, `security-auditor.md`, `pr-reviewer.md`

Be descriptive:
- ✅ Good: `backend-security-auditor.md`
- ❌ Too generic: `security.md`
- ❌ Too verbose: `backend-api-security-audit-and-review-agent.md`

### Organization Strategies

**By domain**:
- `it-architect.md`
- `finance-auditor.md`

**By workflow**:
- `pr-reviewer.md`
- `feature-planner.md`
- `deployment-checker.md`

**Keep it simple**: 5-10 agents max per person. If you have more, some might be redundant.

### Testing New Agents

1. Create agent file (`.md`)
2. Use in real scenarios (5-10 times)
3. Measure token usage (should be <1,000 per invocation)
4. Refine system prompt based on behavior
5. Adjust tool access if needed

### Sharing Agents With Team

Want to share an agent with your team?

**Option 1: Share the file directly**
- Send the `.md` file via Slack/email
- Team members copy to their `.claude/agents/`
- Everyone can customize independently

**Option 2: Document as team pattern**
- Add agent template to team wiki/docs
- Explain when to use it
- Let team members create their own versions

**Note**: Since agents are gitignored, there's no "official team agent" in this repo. This is intentional - encourages personalization and avoids conflicts.

## Token Optimization

Following the repository's CLAUDE.md philosophy:

### Token Budget Breakdown

```
Agent wrapper:          ~80-120 words   → ~110-165 tokens
+ Persona reference:    ~150-200 words  → ~200-270 tokens (when loaded)
+ Project context:      ~300-350 words  → ~400-470 tokens (when loaded)
────────────────────────────────────────────────────────────────────────
Total per invocation:                     310-905 tokens

Compare to loading entire repo:          ~22,000 tokens
Reduction:                                96-98.5%
```

### Design Principles

**Keep agent wrappers minimal**:
- Target: ~80-120 words (~110-165 tokens)
- Use lists instead of prose (30% token reduction)
- No redundant explanations
- Focus on behavioral guidelines

**Reference, don't duplicate**:
- Use `@domains/{domain}/personas/{name}.md` for personas
- Use backtick syntax for conditional context loading
- Never copy persona content into agent file

**Load conditionally**:
- Only load project context when project mentioned
- Only load personas when expertise needed
- Don't load everything upfront

**Measure and optimize**:
- Check token usage in Claude Code
- If >1,000 tokens regularly, agent is too verbose
- Simplify system prompt, increase references

### Quick Wins

- Lists > prose (30% fewer tokens)
- Abbreviations: auth/authz, docs, config
- No redundancy between agent and persona
- Conditional loading (if project mentioned...)

## Personas vs Agents

**When to use personas directly** (no agent needed):
- One-off architectural review: `@domains/it/personas/architect.md`
- Simple code review: `@domains/it/personas/code-reviewer.md`
- Quick security check: `@domains/it/personas/security-auditor.md`

**When to create an agent wrapper**:
- You use this persona repeatedly with same project context
- Need to restrict tool access (read-only reviewer)
- Want to enforce specific checklist or workflow
- Loading multiple contexts together (persona + project + conventions)

**Relationship**:
- Personas = reusable domain expertise (tool-agnostic)
- Agents = Claude Code-specific workflow automation + tool control
- Agents can (and should) reference personas to avoid duplication

## Advanced Patterns

### Multi-Context Agent

Load multiple contexts conditionally:

```markdown
If backend code mentioned, load: workspaces/main/projects/api/project.md
If frontend code mentioned, load: workspaces/main/projects/web-app/project.md

Always follow: @domains/it/personas/architect.md
```

### Project-Specific Agent

Auto-load project context:

```yaml
name: my-app-architect
description: Architecture review tailored to your specific app
---

Load architect persona: @domains/it/personas/architect.md
Load my-app project context: workspaces/main/projects/my-app/project.md

Focus on project-specific patterns and conventions.
```

### Restricted Agent

Read-only agent that can't modify code:

```yaml
tools: Read, Grep, Glob  # No Edit, Write, or Bash
---

Explore code and provide insights. Never suggest modifications - only explain.
```

### Domain-Crossing Agent

Combine expertise from multiple domains:

```markdown
For technical architecture: @domains/it/personas/architect.md
For financial compliance: @domains/finance/personas/auditor.md

Ensure technical decisions respect financial regulations.
```

## Troubleshooting

### Agent doesn't appear in Claude Code

**Check**:
- File has `.md` extension (not `.example.md`)
- File is in `.claude/agents/` directory
- YAML frontmatter has `name` and `description`

**Fix**: Restart Claude Code after adding agent

### Persona reference not working

**Check**:
- Path is correct: `@domains/{domain}/personas/{name}.md`
- Persona file exists at that path
- Using `@` for file references (not variables)

### Token usage still high

**Check**:
- Is agent system prompt too long? (target <120 words)
- Are you duplicating persona content in agent?
- Loading multiple agents simultaneously?

**Fix**: Use persona references, minimize agent prompt

### Tools not accessible

**Check**:
- YAML frontmatter lists tools: `tools: Read, Edit, Grep`
- Tool names are case-sensitive
- `Bash(git:*)` requires parentheses for restriction

## Further Reading

- **[docs/guides/creating-claude-agents.md](../../docs/guides/creating-claude-agents.md)** - Comprehensive guide (basics → advanced)
- **[CLAUDE.md](../../CLAUDE.md)** - Claude Code guidance for this repository
- **[.ai/README.md](../../.ai/README.md)** - Token optimization strategies
- **[domains/it/personas/](../../domains/it/personas/)** - Available IT personas
- **[domains/finance/personas/](../../domains/finance/personas/)** - Available Finance personas

---

**Ready to get started?**

1. Read `docs/guides/creating-claude-agents.md` for comprehensive guidance
2. Copy template: `cp doc-assistant.example.md your-agent.md`
3. Customize and test with `@your-agent`
4. Iterate based on usage
