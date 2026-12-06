# Creating Claude Code Agents

A comprehensive guide to creating custom agents for Claude Code - from basic setup to advanced personalization techniques.

## Table of Contents

1. [What Are Claude Agents?](#what-are-claude-agents)
2. [Agent Anatomy](#agent-anatomy)
3. [Using the Template](#using-the-template)
4. [Tool Selection](#tool-selection)
5. [Persona Reference Pattern](#persona-reference-pattern)
6. [When to Personalize Agents](#when-to-personalize-agents)
7. [Personalization Examples](#personalization-examples)
8. [Agent Management](#agent-management)
9. [Token Optimization Principles](#token-optimization-principles)
10. [Troubleshooting & FAQ](#troubleshooting--faq)
11. [Quick Reference](#quick-reference)

---

## What Are Claude Agents?

Claude agents are **custom AI assistants** that help with specific workflows in Claude Code. They combine:

- **Tool access control** - Which operations the agent can perform
- **Context loading patterns** - What information the agent references
- **Behavioral guidelines** - How the agent approaches tasks

### Agents vs Personas

**Personas** (`domains/{domain}/personas/*.md`):
- Tool-agnostic domain expertise
- Reusable across AI tools (Claude Code, Copilot, Cursor)
- Define role, focus areas, guidelines, style
- Example: architect, code-reviewer, security-auditor

**Agents** (`.claude/agents/*.md`):
- Claude Code-specific workflow automation
- Include tool access restrictions
- Reference personas to avoid duplication
- Add workflow-specific patterns

**Key difference**: Personas define expertise, agents define workflows.

### When to Use Which

**Use personas directly** (no agent wrapper):
```
@domains/it/personas/architect.md Review this API design
```
- One-off tasks
- Simple expertise reference
- No tool restrictions needed

**Create an agent wrapper**:
```
@api-architect Review the authentication endpoint
```
- Repeated workflow (>10x/month)
- Needs specific tool combination
- Requires consistent context loading
- Team standardization wanted

---

## Agent Anatomy

Agent files have two parts: **YAML frontmatter** (metadata) and **system prompt** (behavior).

### YAML Frontmatter

```yaml
---
name: my-agent
description: Brief description of when to use this agent
tools: Read, Edit, Grep, Glob
model: sonnet
---
```

**Fields explained**:

- **`name`** (required): Agent identifier
  - Used with `@name` syntax in Claude Code
  - Use kebab-case: `api-architect`, `pr-reviewer`
  - Must be unique across your agents

- **`description`** (required): When to use this agent
  - Shown in Claude Code's agent list
  - Be specific: "API architecture review" not "architecture"
  - 1-2 sentences max

- **`tools`** (required): Which tools agent can access
  - Comma-separated list
  - Common: `Read, Edit, Grep, Glob, Write, Bash`
  - Restricted: `Bash(git:*)` for git-only shell access
  - See [Tool Selection](#tool-selection) for details

- **`model`** (optional): Which Claude model to use
  - `sonnet` (default) - Best balance of speed/capability
  - `opus` - Most capable, slower, more expensive
  - `haiku` - Fastest, less capable, cheapest
  - Only specify if different from default

### System Prompt

Content below the YAML frontmatter defines agent behavior:

```markdown
---
[YAML frontmatter above]
---

You are a [role] focused on [specific tasks].

## Your Approach

When working on [task type]:
- [Guideline 1]
- [Guideline 2]
- [Guideline 3]

## Checklist

For each [task]:
- [ ] [Step 1]
- [ ] [Step 2]
- [ ] [Step 3]

## Context Loading

If a specific project is mentioned, load its context:
`workspaces/{ws}/projects/{name}/project.md`

Load relevant persona:
@domains/{domain}/personas/{persona-name}.md
```

**Best practices**:
- Keep system prompt under 100-120 words
- Use lists (more token-efficient than prose)
- Include checklists for consistency
- Reference personas instead of duplicating
- Add conditional context loading patterns

### Token Considerations

- **Target size**: 80-120 words (~110-165 tokens)
- **Why small?**: Agent is loaded every invocation
- **How?**: Reference external content, use lists, avoid redundancy

---

## Using the Template

The repository includes `.claude/agents/doc-assistant.example.md` as a starting template.

### Why `.example.md` Extension?

- Claude Code only recognizes `.md` files as active agents
- `.example.md` prevents accidental use as an agent
- Clear indicator: "This is for copying"
- Copy to `.md` to activate

### Template Walkthrough

The template includes:

1. **YAML frontmatter example** - Shows all required fields
2. **Documentation specialist behavior** - Example system prompt
3. **Conditional context loading** - Shows pattern for loading project contexts
4. **Meta-instructions** - Teaching content about customization
5. **Tool selection guidance** - Embedded in template
6. **Persona reference pattern** - Shows @ syntax

### Step-by-Step: Template → Your First Agent

1. **Copy the template**:
   ```bash
   cd .claude/agents
   cp doc-assistant.example.md my-first-agent.md
   ```

2. **Edit YAML frontmatter**:
   ```yaml
   ---
   name: my-first-agent  # Change this
   description: My first custom agent for [purpose]  # Change this
   tools: Read, Edit, Grep, Glob  # Adjust as needed
   model: sonnet  # Usually keep as sonnet
   ---
   ```

3. **Customize system prompt**:
   - Replace documentation specialist content
   - Define your agent's role and focus
   - Add relevant checklists or guidelines
   - Keep under 100-120 words

4. **Test in Claude Code**:
   ```
   @my-first-agent Help me with [task]
   ```

5. **Iterate based on behavior**:
   - Too verbose? Simplify system prompt
   - Missing context? Add conditional loading
   - Wrong tools? Adjust tools list
   - Measure token usage (<1,000 target)

### What to Keep vs Customize

**Keep**:
- YAML frontmatter structure
- Conditional context loading pattern
- Persona reference pattern (if using personas)

**Customize**:
- Agent name and description
- Tool list
- Role definition
- Checklists/guidelines
- Specific domain focus

**Remove**:
- Meta-instructions (teaching content)
- Template markers
- Documentation assistant specifics

---

## Tool Selection

Agents specify which Claude Code tools they can access. This provides security boundaries.

### Available Tools

- **`Read`**: Read files and directories
- **`Write`**: Create new files (use sparingly - prefer Edit)
- **`Edit`**: Modify existing files
- **`Grep`**: Search file contents (regex support)
- **`Glob`**: Find files by pattern (e.g., `**/*.ts`)
- **`Bash`**: Run shell commands (git, npm, docker, etc.)
- **`Bash(git:*)`**: Restricted to only git commands

### Tool Selection by Agent Type

**Read-only reviewers** (security audits, architecture analysis):
```yaml
tools: Read, Grep, Glob
```
- ✅ Can read code and search
- ❌ Cannot modify anything
- **Use for**: Security audits, code reviews, architecture analysis

**Documentation agents**:
```yaml
tools: Read, Edit, Grep, Glob
```
- ✅ Can read, search, and edit existing files
- ❌ Cannot create new files or run commands
- **Use for**: Documentation updates, README maintenance

**Code modifiers** (feature builders, refactorers):
```yaml
tools: Read, Edit, Grep, Glob, Write
```
- ✅ Full file operations
- ❌ No shell commands
- **Use for**: Feature implementation, code refactoring

**With git operations**:
```yaml
tools: Read, Edit, Bash(git:*)
```
- ✅ Can make commits, create branches
- ❌ Restricted to git commands only
- **Use for**: PR reviewers that create commits, feature branches

**Task automators** (use cautiously):
```yaml
tools: Read, Edit, Bash
```
- ✅ Unrestricted shell access
- ⚠️ **Caution**: Can run any command
- **Use for**: Deployment scripts, test runners (with care)

### Security Considerations

**Principle of least privilege**: Grant minimum tools needed.

**Why restrict tools?**
- Prevents accidental modifications
- Limits blast radius of mistakes
- Documents agent's intended purpose
- Enforces workflow discipline

**Examples**:
- Architecture review agent: No Edit needed (read-only)
- Documentation agent: No Bash needed (file operations only)
- PR review agent: `Bash(git:*)` not unrestricted `Bash`

**When to use unrestricted `Bash`**:
- Deployment automation
- Test orchestration
- CI/CD workflows
- Only when truly necessary

### Token Implications

Tool selection has **minimal token impact** (~10-20 tokens total).

More important: Tool choice documents intent and enforces safety.

---

## Persona Reference Pattern

Personas contain domain expertise. Agents should **reference** personas, not duplicate them.

### Why NOT to Duplicate Persona Content

**Bad practice** (duplicating):
```yaml
---
name: my-architect
tools: Read, Edit, Grep, Glob
---

You are a Senior Software Architect with expertise in:
- System design and architecture patterns
- SOLID principles and Clean Architecture
- Scalability and performance optimization
[... 200 more words from persona ...]
```

**Problems**:
- ❌ Maintenance burden (update in two places)
- ❌ Token waste (duplicating ~270 tokens)
- ❌ Violates repository's token optimization philosophy
- ❌ Changes to persona don't propagate

### Using `@` Syntax for Personas

**Good practice** (referencing):
```yaml
---
name: my-architect
tools: Read, Edit, Grep, Glob
---

Load and follow the architect persona:
@domains/it/personas/architect.md

If a specific project is mentioned, also load its context:
`workspaces/{ws}/projects/{name}/project.md`

Focus on project-specific patterns and conventions.
```

**Benefits**:
- ✅ No duplication (~30-50 words in agent)
- ✅ Persona updates automatically propagate
- ✅ Token-efficient (~110 tokens agent + ~270 tokens persona = 380 total)
- ✅ Follows repository philosophy

### Token Calculation

**Referencing pattern**:
```
Agent wrapper:        ~30-50 words  → ~40-70 tokens
+ Persona reference:  ~150-200 words → ~200-270 tokens (when loaded)
────────────────────────────────────────────────────────
Total:                                 240-340 tokens
```

**Duplication pattern**:
```
Agent with embedded persona: ~180-250 words → ~250-350 tokens
+ Can't leverage persona updates
────────────────────────────────────────────────────────
Total:                                 250-350 tokens
+ Maintenance burden
```

**Verdict**: Referencing is better (token-neutral, much easier maintenance).

### When to Create New Persona vs New Agent

**Create new persona when**:
- Reusable domain expertise (multiple people/tools will use it)
- Tool-agnostic knowledge (works in Copilot, Cursor, Claude Code)
- Represents a distinct role or discipline
- Example: architect, security-auditor, financial-analyst

**Create new agent when**:
- Workflow automation for repeated task
- Needs tool access control
- Claude Code-specific pattern
- Example: pr-reviewer, deployment-checker, docs-updater

**Both**:
- Create persona for domain expertise
- Create agent that references persona + adds workflow patterns
- Example: `it-architect` persona + `my-app-architect` agent for specific project

---

## When to Personalize Agents

Not every task needs a custom agent. Use this decision framework.

### ✅ Create Custom Agents When

**You use this workflow repeatedly** (>10x/month):
- You find yourself doing the same type of review/analysis repeatedly
- Same context loading pattern each time
- Example: Weekly security audits, daily PR reviews

**Requires specific tool combination**:
- Need read-only access for safety (security audits)
- Need git operations but not full shell (PR reviewer)
- Tool access documents workflow intent

**Needs consistent context loading pattern**:
- Always loads same project context
- Combines multiple personas/contexts
- Example: Full-stack reviewer (backend + frontend contexts)

**Team wants standardized approach**:
- Shared checklist or review process
- Consistent quality standards
- Example: Pre-deployment validation checklist

### ❌ Don't Create Agents When

**One-off tasks**:
- Just use persona directly: `@domains/it/personas/architect.md`
- No need for permanent agent wrapper
- Example: Single architecture review for new project

**Simple persona reference**:
- No additional workflow needed
- No tool restrictions required
- Example: Quick code review with no special context

**Still experimenting**:
- Iterate in chat first, then codify
- Don't create agent until pattern is clear
- Example: Trying different review approaches

**No tool access control needed**:
- Just @ mention persona in conversation
- Agent adds no value beyond persona
- Example: Asking architectural questions

### Team vs Personal Agents

**Team agents** (shared, hypothetically):
- Workflow entire team uses
- Standardized checklist/approach
- **Note**: In this repo, agents are personal by default (gitignored)
- To share: Send file via Slack/email, team copies locally

**Personal agents** (local, not shared):
- Individual workflow preferences
- Personalized checklists
- Experimentation and iteration
- Git-ignored automatically

**Sharing pattern**:
- Agents are gitignored in this repo
- To share: Send `.md` file directly to teammates
- They copy to their `.claude/agents/` and customize
- No "official" team agents to avoid conflicts

### Decision Examples

**Scenario 1: Weekly security audits**
- ✅ Create agent - repeated workflow, consistent checklist, read-only tools

**Scenario 2: One-time architecture review**
- ❌ Don't create agent - use persona directly

**Scenario 3: Daily PR reviews with git operations**
- ✅ Create agent - repeated workflow, needs `Bash(git:*)`, consistent approach

**Scenario 4: Asking architectural questions**
- ❌ Don't create agent - simple persona reference sufficient

**Scenario 5: Project-specific full-stack reviews**
- ✅ Create agent - loads multiple contexts, repeated pattern

---

## Personalization Examples

Concrete examples of customizing agents for specific workflows.

### Example 1: Project-Specific Agent

**Scenario**: You work on a GraphQL API and review architecture frequently.

**Before** (generic):
```
@domains/it/personas/architect.md Review this API endpoint
[Claude asks which project]
[You provide context manually each time]
```

**After** (project-specific agent):
```yaml
---
name: api-architect
description: Architecture review for our GraphQL API project
tools: Read, Grep, Glob  # Read-only
model: sonnet
---

Load architect persona:
@domains/it/personas/architect.md

Auto-load project context:
workspaces/main/projects/our-graphql-api/project.md

Focus on:
- GraphQL schema design patterns
- Resolver performance and N+1 queries
- Error handling consistency
- Authentication/authorization at field level
```

**Usage**: `@api-architect Review the new user resolver`

**Benefits**:
- Context loaded automatically
- Focus areas pre-defined
- Read-only (safety for reviews)
- Saves time on repeated audits

### Example 2: Tool-Restricted Agent

**Scenario**: Junior developer wants exploration help without modification risk.

**Problem**: Full agent access might accidentally modify code.

**Solution** (read-only helper):
```yaml
---
name: code-explorer
description: Help understand codebase without modifications (read-only)
tools: Read, Grep, Glob  # NO Edit, Write, or Bash
model: sonnet
---

You are a code exploration assistant focused on helping understand existing code.

Your approach:
- Read and explain code structure and patterns
- Search for related implementations
- Identify where functionality is implemented
- Explain dependencies and relationships

**IMPORTANT**: You can only read and search code. Never suggest modifications.
If asked to change code, explain what needs to change and why, but don't edit files.
```

**Usage**: `@code-explorer Help me understand how authentication works`

**Benefits**:
- Safety boundary (can't modify anything)
- Learning-focused (explains, doesn't modify)
- Builds confidence for junior developers

### Example 3: Multi-Context Agent

**Scenario**: Full-stack reviews that touch both backend API and frontend app.

**Challenge**: Need different contexts depending on what's being reviewed.

**Solution** (conditional loading):
```yaml
---
name: fullstack-reviewer
description: Review code across backend and frontend
tools: Read, Edit, Grep, Glob, Bash(git:*)
model: sonnet
---

Load code reviewer persona:
@domains/it/personas/code-reviewer.md

If reviewing backend code (API, services, database):
- Load: workspaces/main/projects/api-backend/project.md
- Focus: API patterns, data validation, error handling

If reviewing frontend code (React, components, state):
- Load: workspaces/main/projects/web-frontend/project.md
- Focus: Component patterns, state management, accessibility

Can create review commits for suggested changes.
```

**Usage**:
```
@fullstack-reviewer Review src/api/users.ts
@fullstack-reviewer Review src/components/UserProfile.tsx
```

**Benefits**:
- Single agent for both contexts
- Loads appropriate context automatically
- Can create commits with `Bash(git:*)`

### Example 4: Personal Workflow Agent

**Scenario**: You generate daily standup updates from git commits.

**Pattern**: Personal agent (not shared with team).

**Solution** (standup helper):
```yaml
---
name: standup-helper
description: Generate my standup update from yesterday's commits
tools: Bash(git:*)
model: haiku  # Fast for daily use
---

You help generate standup updates from git commit history.

Process:
1. Run: `git log --author="[my-email]" --since="yesterday" --pretty=format:"%h %s"`
2. Analyze commits and group by theme/task
3. Summarize work done in bullet points
4. Identify blockers or follow-ups needed

Output format:
**Yesterday:**
- [Task 1]: [What was done]
- [Task 2]: [What was done]

**Today:**
- [Continue work on X]
- [Start work on Y]

**Blockers:** [None / List blockers]
```

**Usage**: `@standup-helper Generate my update`

**Benefits**:
- Personal workflow (not shared)
- Fast with haiku model
- Consistent standup format
- Git-only shell access (safe)

---

## Agent Management

Best practices for organizing, testing, and maintaining agents.

### Naming Conventions

**Use kebab-case**:
- ✅ Good: `api-architect`, `security-auditor`, `pr-reviewer`
- ❌ Bad: `ApiArchitect`, `security_auditor`, `PR Reviewer`

**Be specific, not generic**:
- ✅ Good: `backend-security-auditor`, `graphql-api-reviewer`
- ❌ Too generic: `security`, `reviewer`, `agent1`
- ❌ Too verbose: `backend-api-security-audit-and-compliance-review-agent`

**Include domain when relevant**:
- `it-architect` vs `finance-auditor`
- Helps when multiple domains have similar roles

### Organization Strategies

**By domain** (when working across multiple domains):
```
.claude/agents/
├── it-architect.md
├── it-code-reviewer.md
├── finance-auditor.md
├── finance-analyst.md
```

**By workflow** (when focused on one domain):
```
.claude/agents/
├── pr-reviewer.md
├── security-auditor.md
├── docs-updater.md
├── deployment-checker.md
```

**Keep it simple**: 5-10 agents max per person. More than that suggests:
- Agents might be redundant
- Workflows not well-defined
- Over-engineering

### Testing New Agents

1. **Create agent file** (`.md`):
   ```bash
   cp doc-assistant.example.md my-agent.md
   # Edit my-agent.md
   ```

2. **Use in real scenarios** (5-10 times):
   - Don't test with toy examples
   - Use on actual work
   - Observe behavior and token usage

3. **Measure token usage**:
   - Check Claude Code's token counter
   - Target: <1,000 tokens per invocation
   - If higher: Agent prompt too verbose, simplify

4. **Refine system prompt**:
   - Too verbose? Add "Be concise"
   - Missing context? Add conditional loading
   - Wrong focus? Adjust guidelines

5. **Adjust tool access if needed**:
   - Too restrictive? Add needed tools
   - Too permissive? Remove unnecessary tools

6. **Iterate until workflow feels natural**

### Version Control Considerations

**Current repo setup**: Agents are **gitignored by default**

`.gitignore` contains:
```gitignore
/.claude/agents/*
!/.claude/agents/README.md
!/.claude/agents/*.example.md
```

This means:
- Your agents stay local
- No git conflicts with teammates
- Free to experiment
- Share manually if desired

**Sharing agents with team**:

**Option 1: Direct file sharing**
- Send `.md` file via Slack/email
- Teammate copies to their `.claude/agents/`
- Everyone can customize independently

**Option 2: Document as pattern**
- Add to team wiki/docs
- Explain workflow and when to use
- Provide template code
- Team creates own versions

**Option 3: Commit to repo** (if team wants shared agent)
- Update `.gitignore` to allow specific agent
- Commit with clear description
- Team reviews agent like any code change

### Deprecating Agents

**When to remove**:
- Not used in 3+ months
- Workflow changed
- Agent became redundant
- Better approach discovered

**How**:
- Just delete the `.md` file (gitignored, no impact)
- Or rename to `.deprecated.md` for reference

**No ceremony needed** - agents are lightweight and personal.

---

## Token Optimization Principles

Follow repository's philosophy: maximize value per token.

### Keep Agent Wrapper Minimal

**Target**: ~80-120 words (~110-165 tokens)

**Why minimal?**
- Agent loaded every invocation
- Reducing 50 tokens saves 50 tokens per use
- Over 100 uses: 5,000 tokens saved

**How to minimize**:
- Use lists instead of prose (30% reduction)
- Reference personas (don't embed)
- Avoid redundant explanations
- Focus on behavioral guidelines only

**Example** (too verbose):
```markdown
You are a highly skilled and experienced senior software architect with deep
expertise in system design, scalability, performance optimization, and modern
architectural patterns. When reviewing code or designs, you should carefully
analyze all aspects of the architecture including...
[continues for 200 words]
```

**Example** (optimized):
```markdown
Load architect persona: @domains/it/personas/architect.md

Focus on:
- Scalability bottlenecks
- Error handling gaps
- Security vulnerabilities
```

### Reference Personas, Don't Duplicate

**Pattern to follow**:
```markdown
Load and follow the [role] persona:
@domains/{domain}/personas/{name}.md

[Add workflow-specific instructions]
```

**Token savings**:
- Embedding persona: ~270 tokens in agent
- Referencing persona: ~20 tokens in agent + ~270 loaded when used
- Difference: ~250 tokens saved in agent file (per invocation)

**Maintenance savings**:
- Persona updates automatically benefit agent
- No need to sync changes
- Single source of truth

### Load Context Conditionally

**Don't load everything upfront**:
```markdown
# ❌ BAD: Always loads both
Load backend context: workspaces/main/projects/api/project.md
Load frontend context: workspaces/main/projects/web-app/project.md
```

**Load based on what's mentioned**:
```markdown
# ✅ GOOD: Only loads what's needed
If reviewing backend code, load: workspaces/main/projects/api/project.md
If reviewing frontend code, load: workspaces/main/projects/web-app/project.md
```

**Savings**: ~400-800 tokens per invocation (only load needed context)

### Token Budget Breakdown

Typical well-optimized agent:

```
Agent wrapper:          ~80-120 words   → ~110-165 tokens
+ Persona reference:    ~150-200 words  → ~200-270 tokens (when loaded)
+ Project context:      ~300-350 words  → ~400-470 tokens (conditional)
────────────────────────────────────────────────────────────────────────
Total per invocation:                     310-905 tokens

Compare to loading entire repo:          ~22,000 tokens
Reduction:                                96-98.5%
```

### Quick Wins

**Lists instead of prose** (30% reduction):
```markdown
# ❌ Prose (50 tokens)
When reviewing code, you should carefully check for security vulnerabilities,
look at performance implications, and ensure tests exist.

# ✅ Lists (35 tokens)
When reviewing:
- Check security vulnerabilities
- Assess performance
- Verify test coverage
```

**Abbreviations**:
- auth/authz (authentication/authorization)
- docs (documentation)
- config (configuration)
- ADR (Architectural Decision Record)

**No redundancy**:
```markdown
# ❌ Redundant
Load architect persona: @domains/it/personas/architect.md
You are a senior architect focused on system design...
[duplicates persona content]

# ✅ Clean
Load architect persona: @domains/it/personas/architect.md
Focus on project-specific scalability patterns.
```

**Conditional patterns**:
```markdown
# Saves tokens when condition not met
If [condition], load: [context]
```

---

## Troubleshooting & FAQ

Common issues and solutions.

### Agent doesn't appear in Claude Code

**Symptoms**:
- Created agent file but it doesn't show in agent list
- Can't use `@agent-name` syntax

**Check**:
1. File has `.md` extension (not `.example.md`)
2. File is in `.claude/agents/` directory
3. YAML frontmatter has `name` and `description` fields
4. YAML syntax is correct (use `---` delimiters)

**Fix**:
- Restart Claude Code after adding new agent
- Check file extension: `ls -la .claude/agents/`
- Validate YAML syntax (no tabs, proper indentation)

### Persona reference not working

**Symptoms**:
- Agent doesn't follow persona behavior
- Seems like persona content not loaded

**Check**:
1. Path is correct: `@domains/{domain}/personas/{name}.md`
2. Persona file actually exists at that path
3. Using `@` prefix (not backticks or quotes)

**Example**:
```markdown
# ✅ Correct
@domains/it/personas/architect.md

# ❌ Wrong
domains/it/personas/architect.md
`domains/it/personas/architect.md`
"@domains/it/personas/architect.md"
```

### Token usage still high (>3,000 per session)

**Symptoms**:
- Token counter shows high usage
- Agent seems verbose

**Check**:
1. Is agent system prompt too long? (target <120 words)
2. Are you duplicating persona content in agent?
3. Loading multiple agents simultaneously?
4. Context always loaded vs conditionally loaded?

**Fix**:
1. Simplify agent prompt - use persona references
2. Remove embedded persona content
3. Use one agent at a time
4. Make context loading conditional

**Measure**: Check token usage before/after optimization

### Tools not accessible to agent

**Symptoms**:
- Agent says "I don't have access to that tool"
- Can't perform expected operations

**Check**:
1. YAML frontmatter lists the tool: `tools: Read, Edit, Grep`
2. Tool names are case-sensitive (`Edit` not `edit`)
3. `Bash(git:*)` requires parentheses for restriction

**Fix**:
```yaml
# ✅ Correct
tools: Read, Edit, Grep, Glob, Bash(git:*)

# ❌ Wrong
tools: read, edit, grep  # Wrong case
tools: Bash git  # Missing (git:*) syntax
```

### Git conflicts with agent files

**Symptoms**:
- Pull/merge shows conflicts in `.claude/agents/`
- Teammate created same-named agent

**Context**: In this repo, agents are gitignored by default

**Check**: `git status` - agents shouldn't appear

**If they do appear**:
- You may have modified `.gitignore`
- Restore original gitignore pattern

**Solution if conflict occurs**:
1. Keep local version (agents are personal)
2. Or rename to different name
3. Or share with teammate and agree on naming

**Prevention**: Use descriptive names, check `.gitignore` pattern

### Agent behavior inconsistent

**Symptoms**:
- Sometimes follows guidelines, sometimes doesn't
- Different results for same request

**Possible causes**:
1. System prompt too vague
2. Missing behavioral constraints
3. Tool access too permissive
4. Conflicting instructions

**Fix**:
1. Add specific checklists or guidelines
2. Use "Always" and "Never" for clear boundaries
3. Restrict tools to required subset
4. Test with multiple similar requests
5. Refine prompt based on edge cases

---

## Quick Reference

Copy-paste patterns for common scenarios.

### Basic Agent Template

```yaml
---
name: my-agent
description: Brief description of when to use this
tools: Read, Edit, Grep, Glob
model: sonnet
---

You are a [role] focused on [specific tasks].

## Approach

When working on [task type]:
- [Guideline 1]
- [Guideline 2]

## Context

If project mentioned, load: `workspaces/{ws}/projects/{name}/project.md`
```

### Persona Reference Pattern

```markdown
Load and follow the [role] persona:
@domains/{domain}/personas/{name}.md
```

### Conditional Context Loading

```markdown
If [condition], load: workspaces/main/projects/project-a/project.md
If [other condition], load: workspaces/main/projects/project-b/project.md
```

### Tool Access Patterns

```yaml
# Read-only
tools: Read, Grep, Glob

# Documentation
tools: Read, Edit, Grep, Glob

# Code modification
tools: Read, Edit, Grep, Glob, Write

# With git
tools: Read, Edit, Bash(git:*)

# Full access (use cautiously)
tools: Read, Edit, Bash
```

### Creating Agent from Template

```bash
# Navigate to agents directory
cd .claude/agents

# Copy template
cp doc-assistant.example.md my-workflow.md

# Edit the file
# Update YAML frontmatter
# Customize system prompt

# Test
# Use @my-workflow in Claude Code
```

### Token Budget Calculation

```
Your agent wrapper:         [word count] words → ~[count × 1.4] tokens
+ Persona (if referenced):  ~200 words        → ~270 tokens
+ Project context:          ~350 words        → ~470 tokens
────────────────────────────────────────────────────────────────────
Total estimate:                                ~[sum] tokens
```

Target: <1,000 tokens per invocation

---

## Additional Resources

- **[../../.claude/agents/README.md](../../.claude/agents/README.md)** — Agent directory overview
- **[../../.claude/agents/doc-assistant.example.md](../../.claude/agents/doc-assistant.example.md)** — Template file
- **[../../CLAUDE.md](../../CLAUDE.md)** — Claude Code guidance for this repository
- **[../../.ai/README.md](../../.ai/README.md)** — Tier 0 navigator
- **[loading-strategies.md](loading-strategies.md)** — Loading patterns and tool-specific notes
- **[../../shared/entry-point-template.md](../../shared/entry-point-template.md)** — Source-of-truth template for per-client entry-point files
- **[../../domains/it/personas/](../../domains/it/personas/)** — IT personas (empty in fresh clone — README lists the suggested set)
- **[../../domains/finance/personas/](../../domains/finance/personas/)** — Finance personas

---

**You're ready to create custom agents!**

1. Copy the template: `cp .claude/agents/doc-assistant.example.md .claude/agents/your-agent.md`
2. Edit YAML frontmatter and system prompt
3. Test with `@your-agent` in Claude Code
4. Iterate based on usage and token measurements
5. Share with team if useful to others
