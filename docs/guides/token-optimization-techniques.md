# Token Optimization Techniques

A comprehensive guide to minimizing token usage while maximizing context quality.

## Why Token Optimization Matters

**Cost savings**:
- Tokens cost money (input + output)
- 1,000 tokens ≈ 750 words
- Reducing 10,000 tokens/session = significant savings at scale

**Performance**:
- Fewer tokens = faster processing
- Less context = more focused responses
- Better signal-to-noise ratio

**Effectiveness**:
- Concise context is clearer context
- Lists are more scannable than prose
- Structure aids comprehension

## Core Principles

### 1. Lists Over Prose

**Prose** (inefficient):
```markdown
When reviewing code, you should carefully check for security vulnerabilities,
look at performance implications, ensure that tests exist and cover the
important paths, verify that error handling is comprehensive, and make sure
the code follows the project's style guide and conventions.
```

**Tokens**: ~50

**Lists** (efficient):
```markdown
When reviewing code:
- Check security vulnerabilities
- Assess performance implications
- Verify test coverage
- Review error handling
- Ensure style compliance
```

**Tokens**: ~35 (30% reduction)

### 2. Use Abbreviations

**Common abbreviations**:
- auth/authz (authentication/authorization)
- config (configuration)
- docs (documentation)
- repo (repository)
- env (environment)
- ADR (Architectural Decision Record)
- PR (Pull Request)
- CI/CD (Continuous Integration/Delivery)
- CRUD (Create, Read, Update, Delete)
- DB (Database)
- API (Application Programming Interface)

**Example**:
```markdown
# ❌ Verbose (25 tokens)
Authentication and authorization are handled by the auth service.

# ✅ Concise (15 tokens)
Auth handled by auth service.
```

**Savings**: 40%

### 3. Reference, Don't Repeat

**Bad** (duplication):
```markdown
# In persona file
You are a senior architect focused on system design, scalability...
[200 words]

# In agent file
You are a senior architect focused on system design, scalability...
[200 words - same content]
```

**Total**: ~560 tokens (duplicated)

**Good** (reference):
```markdown
# In persona file
You are a senior architect focused on system design, scalability...
[200 words]

# In agent file
Load architect persona: @domains/it/personas/architect.md
Focus on project-specific patterns.
```

**Total**: ~290 tokens (270 persona + 20 agent)

**Savings**: ~270 tokens per agent invocation

### 4. Conditional Loading

**Bad** (always load everything):
```markdown
Load backend context: workspaces/main/projects/api/project.md
Load frontend context: workspaces/main/projects/web/project.md
Load mobile context: workspaces/main/projects/mobile/project.md
```

**Tokens loaded**: ~1,400 (always)

**Good** (conditional):
```markdown
If backend code mentioned: Load workspaces/main/projects/api/project.md
If frontend code mentioned: Load workspaces/main/projects/web/project.md
If mobile code mentioned: Load workspaces/main/projects/mobile/project.md
```

**Tokens loaded**: ~470 (only what's needed)

**Savings**: ~930 tokens when working on single context

### 5. Structure Over Explanation

**Prose** (explanatory):
```markdown
This project uses TypeScript because it provides type safety, and we've chosen
React as our framework due to its component model. For state management, we're
using Redux because it provides predictable state updates. Testing is done with
Jest since it's the industry standard.
```

**Tokens**: ~60

**Structure** (factual):
```markdown
Stack:
- TypeScript (type safety)
- React (components)
- Redux (state management)
- Jest (testing)
```

**Tokens**: ~25

**Savings**: 58%

## Token Budget Examples

### Persona Budget

**Target**: 150-250 words (~200-340 tokens)

**Breakdown**:
- Role: ~15 words (~20 tokens)
- Focus: ~30 words (~40 tokens)
- Guidelines: ~60 words (~80 tokens)
- Style: ~25 words (~35 tokens)
- Use When: ~30 words (~40 tokens)

**Total**: ~160 words (~215 tokens) ✅

### Prompt Budget (Three Tiers)

**Task prompts** (150-250 words): Simple, focused templates — live in `domains/it/prompts/archive/`
- Examples: `implement-feature.md`, `review-pr.md`, `explain-code.md`, `generate-tests.md`

**Lifecycle prompts** (300-600 words): File generation and state management — `domains/it/prompts/archive/`
- Examples: `update-roadmap.md`, `create-research.md`, `generate-task-report.md`

**Orchestration prompts** (800-1500 words): Multi-step workflows — `domains/it/prompts/archive/`
- Examples: `execute-plan.md`, `execute-parallel.md`, `review-project.md`

> **Note**: The spec/plan/task lifecycle (`init`, `create-spec`, `create-plan`, `claim-task`, `update-status`, `complete`) was migrated from prompt files to CLI commands in `mcp-server/`. The token-budget targets above still apply to anything you write yourself — but the canonical entry points for those operations are CLI commands, not prompts.

### Project Context Budget

**Target**: 300-350 words (~400-470 tokens)

**Breakdown**:
- Overview: ~20 words (~25 tokens)
- Stack: ~40 words (~55 tokens)
- Architecture: ~60 words (~80 tokens)
- Conventions: ~70 words (~95 tokens)
- Commands: ~60 words (~80 tokens)
- Gotchas: ~50 words (~65 tokens)

**Total**: ~300 words (~400 tokens) ✅

### Agent Budget

**Target**: 80-120 words (~110-165 tokens)

**Breakdown**:
- YAML frontmatter: ~20 tokens
- Role definition: ~20 words (~25 tokens)
- Guidelines: ~40 words (~55 tokens)
- Context references: ~15 words (~20 tokens)

**Total**: ~95 words (~120 tokens) ✅

## Measurement Techniques

### Word Count to Token Ratio

**General rule**: 1 word ≈ 1.35 tokens (English)

**Examples**:
- 100 words ≈ 135 tokens
- 200 words ≈ 270 tokens
- 300 words ≈ 405 tokens

**Variations**:
- Code: ~1.5 tokens/word
- Technical terms: ~1.4 tokens/word
- Common words: ~1.2 tokens/word

### Measuring Token Usage

**In Claude Code**:
- Check token counter during conversation
- Note: input tokens + output tokens

**Manual calculation**:
```bash
# Count words
wc -w file.md

# Estimate tokens
words=$(wc -w < file.md)
tokens=$((words * 135 / 100))
echo "$tokens tokens estimated"
```

**Online tools**:
- OpenAI tokenizer: platform.openai.com/tokenizer
- Anthropic console (for Claude)

## Optimization Strategies by File Type

### Personas

**Target**: 150-250 words

**Strategies**:
1. Use section headers (Role, Focus, Guidelines, Style, Use When)
2. Bullet lists under each section
3. Abbreviations where clear
4. No prose paragraphs
5. Remove universally applicable advice

**Example reduction**:
```markdown
# ❌ Before (250 words)
You are a senior software architect with extensive experience in building
large-scale distributed systems. When working with teams, you bring a wealth
of knowledge about system design, architectural patterns, scalability
considerations, performance optimization...

[continues with explanatory prose]

# ✅ After (160 words)
# Senior Software Architect

## Role
System design expert focused on scalability and maintainability.

## Focus
- System design and architectural patterns
- SOLID principles, DDD, Clean Architecture
- Scalability and performance optimization

[structured sections continue]
```

**Reduction**: 90 words (36%)

### Project Contexts

**Target**: 300-350 words

**Strategies**:
1. Overview: 1-2 sentences max
2. Stack: Bullet list (no explanations)
3. Architecture: Key patterns only
4. Conventions: Project-specific only (no universal patterns)
5. Commands: Inline with comments, no explanations
6. Gotchas: Facts, not stories

**Example reduction**:
```markdown
# ❌ Before (500 words)
This project started as a monolith but we migrated to microservices because
we needed better scalability. The architecture now consists of several
services that communicate via REST APIs...

[continues with historical context and explanations]

# ✅ After (320 words)
# My-App API

## Overview
GraphQL API for My-App app handling auth, data sync, and real-time updates.

## Stack
- TypeScript (Node 20)
- Apollo Server 4
- PostgreSQL 15 + Redis

[structured sections continue]
```

**Reduction**: 180 words (36%)

### Agents

**Target**: 80-120 words

**Strategies**:
1. Reference personas (don't embed)
2. Guidelines as bullets
3. Conditional loading (if/when patterns)
4. No meta-commentary
5. Focus on workflow specifics

**Example reduction**:
```markdown
# ❌ Before (200 words)
You are an architect for this project. You should review code and designs
with a focus on scalability, performance, and maintainability. When reviewing,
check for architectural patterns, SOLID principles...

[duplicates persona content]

# ✅ After (90 words)
Load architect persona: @domains/it/personas/architect.md

If project mentioned: Load workspaces/main/projects/my-app/project.md

Focus on:
- Project-specific patterns
- Scalability bottlenecks
- Integration points
```

**Reduction**: 110 words (55%)

## Advanced Techniques

### 1. Inline Code Examples

**Verbose**:
```markdown
To start the dev server, run the following command: npm run dev
To run tests, use: npm test
To build for production: npm run build
```

**Tokens**: ~35

**Concise**:
```bash
npm run dev    # Dev server
npm test       # Run tests
npm run build  # Production build
```

**Tokens**: ~22

**Savings**: 37%

### 2. Table Format for Comparisons

**Prose** (inefficient):
```markdown
For read-only reviews, use Read, Grep, and Glob tools. For documentation work,
use Read, Edit, Grep, and Glob. For code modification, use Read, Edit, Grep,
Glob, and Write. For git operations, add Bash(git:*).
```

**Tokens**: ~50

**Table** (efficient):
```markdown
| Agent Type | Tools |
|------------|-------|
| Read-only | Read, Grep, Glob |
| Documentation | Read, Edit, Grep, Glob |
| Code modifier | Read, Edit, Grep, Glob, Write |
| With git | + Bash(git:*) |
```

**Tokens**: ~35

**Savings**: 30%

### 3. Remove Meta-Commentary

**Verbose**:
```markdown
# Important Note
It's really important that you follow these guidelines carefully. These
guidelines exist because they help ensure quality. Please make sure you
read them thoroughly.

## Guidelines
- [actual guidelines]
```

**Tokens**: ~35 (meta) + guidelines

**Concise**:
```markdown
## Guidelines
- [actual guidelines]
```

**Tokens**: guidelines only

**Savings**: ~35 tokens

### 4. Assume Context

**Verbose** (over-explaining):
```markdown
When using git, which is a version control system, you should make sure to
create commits, which are snapshots of your code, with clear messages that
explain what changes you made.
```

**Tokens**: ~40

**Concise** (assume knowledge):
```markdown
Create commits with clear messages.
```

**Tokens**: ~7

**Savings**: 82%

### 5. Consistent Abbreviations

Create abbreviation dictionary in project:

```markdown
# Common Abbreviations
- auth/authz: authentication/authorization
- config: configuration
- repo: repository
- env: environment
- docs: documentation
```

Use consistently throughout all files.

**Impact**: 10-15% reduction across all files

## Repository-Level Optimization

### Tiered Loading Strategy

**Tier 0** (always loaded): `.ai/README.md` (~300 tokens)
- Loading guide
- Available resources
- Basic patterns

**Tier 1** (load on demand):
- Personas: ~270 tokens each
- Project contexts: ~470 tokens each
- Agents: ~120 tokens each

**Tier 2** (never auto-load): `docs/` folder
- Extended guides
- Historical context
- Tutorial content

**Total per session**:
- Minimal: 300 tokens (Tier 0 only)
- Typical: 600-1,000 tokens (Tier 0 + 1-2 Tier 1 files)
- Maximum: 1,500-2,000 tokens (Tier 0 + multiple Tier 1)

**vs loading everything**: ~22,000 tokens

**Reduction**: 93-98.6%

### Avoiding Duplication

**Check for duplication**:
1. Personas vs agents (agents should reference, not duplicate)
2. Project contexts vs documentation (contexts extract, not copy)
3. Multiple personas (ensure each is distinct)
4. Agent files (ensure each serves different purpose)

**Audit command**:
```bash
# Find potentially duplicate content
grep -r "authentication and authorization" . --include="*.md"
```

If same phrase appears in multiple files, consider:
- Move to shared persona
- Reference from other files
- Abbreviate

## Cost-Benefit Analysis

### Example Session Comparison

**Without optimization** (loading full docs):
```
Repository README: ~3,000 tokens
Architecture docs: ~5,000 tokens
API documentation: ~8,000 tokens
Testing guide: ~4,000 tokens
Style guide: ~2,000 tokens
────────────────────────────────
Total: ~22,000 tokens input
```

**With optimization** (tiered loading):
```
.ai/README.md: ~300 tokens
architect persona: ~270 tokens
My App project context: ~470 tokens
───────────────────────────────
Total: ~1,040 tokens input
```

**Reduction**: 20,960 tokens (95.3%)

**At scale** (100 sessions/month):
- Unoptimized: 2.2M tokens/month
- Optimized: 104K tokens/month
- **Savings**: 2.096M tokens/month

**Cost impact** (example rates):
- Input tokens: $3 per 1M tokens
- Savings: ~$6.30/month per developer
- Team of 10: ~$63/month
- Per year: ~$756

**Plus**: Faster responses, better focus, easier maintenance

## Checklist for Optimization Review

### File-Level Checklist

- [ ] Uses lists instead of prose where possible
- [ ] Abbreviations used consistently
- [ ] No duplication with other files
- [ ] References external content vs embedding
- [ ] Conditional loading where applicable
- [ ] Section headers provide structure
- [ ] Code examples are inline (not separate files)
- [ ] No meta-commentary or explanatory text
- [ ] Within word count target for file type
- [ ] Measured token usage meets target

### Repository-Level Checklist

- [ ] Tiered loading strategy implemented
- [ ] .ai/README.md covers all Tier 1 resources
- [ ] docs/ folder never auto-loaded
- [ ] No content duplication across tiers
- [ ] Personas are distinct from each other
- [ ] Agents reference personas (not duplicate)
- [ ] Project contexts extract (not copy docs)
- [ ] Abbreviation dictionary established
- [ ] Token usage measured per file type
- [ ] Regular audits scheduled (quarterly)

## Tools and Resources

### Token Counting

**Online**:
- OpenAI Tokenizer: https://platform.openai.com/tokenizer
- Anthropic Console

**CLI**:
```bash
# Word count (proxy for tokens)
wc -w file.md

# Estimate tokens
words=$(wc -w < file.md)
echo "$(($words * 135 / 100)) estimated tokens"
```

### Optimization Tools

**Find duplicate content**:
```bash
# Look for repeated phrases
fdupes -r domains/
```

**Check file sizes**:
```bash
# Find large files
find . -name "*.md" -exec wc -w {} \; | sort -n
```

**Measure total**:
```bash
# Total word count
find . -name "*.md" | xargs wc -w | tail -1
```

## Further Reading

- **[../../.ai/README.md](../../.ai/README.md)** — Tier 0 navigator
- **[../../CLAUDE.md](../../CLAUDE.md)** — Claude Code guidance
- **[creating-personas.md](creating-personas.md)** — Persona creation
- **[writing-project-contexts.md](writing-project-contexts.md)** — Project contexts
- **[creating-claude-agents.md](creating-claude-agents.md)** — Agent creation
- **[loading-strategies.md](loading-strategies.md)** — Loading patterns
- **[../../mcp-server/TOOLS.md](../../mcp-server/TOOLS.md)** — Workflow CLI + MCP reference
