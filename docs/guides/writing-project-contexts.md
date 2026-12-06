# Writing Project Contexts

A guide to creating effective project context files that capture essential information in minimal tokens.

## What Are Project Contexts?

Project contexts are **token-optimized project summaries** containing:
- Tech stack and dependencies
- Architecture patterns and conventions
- Common commands and workflows
- Project-specific gotchas

**Target**: 300-350 words (~400-470 tokens)

## Project Context Structure

Standard structure for project contexts:

```markdown
# [Project Name]

## Overview
[1-2 sentences: what this project is]

## Stack
- **Language**: [Primary language(s)]
- **Framework**: [Main framework]
- **Database**: [Database type/name]
- **Key Dependencies**: [3-5 critical deps]

## Architecture
- [Pattern used: monolith/microservices/etc.]
- [Key architectural decisions]
- [Module/folder structure]

## Conventions

**See also**: `domains/{domain}/conventions.md` for shared domain standards

- [Naming conventions]
- [Code organization patterns]
- [Testing approach]

## Common Commands
```bash
# [Command description]
[command]

# [Command description]
[command]
```

## Gotchas
- [Common pitfall 1]
- [Common pitfall 2]

## Related
- Docs: [Link to full docs]
- Repo: [Repository URL if applicable]
```

## Token Optimization for Contexts

**Target**: 300-350 words (~400-470 tokens)

**Why this size?**
- Large enough to capture essential info
- Small enough to load frequently
- 10-20x smaller than loading full docs

**Techniques**:
- Lists over paragraphs
- Inline code examples (not full files)
- Abbreviations and shorthand
- Focus on distinctions, not universals
- Commands over explanations

## Examples

### Good Example (Token-Efficient)

```markdown
# My-App API (GraphQL Backend)

## Overview
GraphQL API for My-App app handling user auth, data sync, and real-time updates.

## Stack
- **Language**: TypeScript (Node.js 20)
- **Framework**: Apollo Server 4
- **Database**: PostgreSQL 15 + Redis (cache)
- **Key Dependencies**: Prisma ORM, DataLoader, graphql-scalars

## Architecture
- Schema-first GraphQL design
- Resolvers in `src/resolvers/{domain}/`
- Services layer (`src/services/`) for business logic
- Prisma models in `prisma/schema.prisma`
- Redis for DataLoader caching

## Conventions

**See also**: `domains/it/conventions.md` for shared IT standards

- Resolver files: `{Entity}Resolver.ts`
- Service files: `{Entity}Service.ts`
- Tests colocated: `{name}.test.ts`
- GraphQL types match Prisma models (single source of truth)
- Use DataLoader for N+1 prevention

## Common Commands
```bash
# Development
npm run dev  # Starts server on :4000

# Database
npm run db:migrate  # Run migrations
npm run db:seed     # Seed data

# Testing
npm test            # Run all tests
npm run test:watch  # Watch mode

# GraphQL
npm run codegen     # Generate types from schema
```

## Gotchas
- Always use DataLoader for related entities (N+1 problem)
- Auth context set in `src/context.ts` - don't bypass
- Migrations must be backwards-compatible (zero-downtime deploys)
- Redis cache TTL: 5 minutes (tune per query if needed)

## Related
- Docs: `docs/api-design.md`
- Schema: `src/schema.graphql`
- Repo: `git@github.com:company/my-app-api.git`
```

**Word count**: ~330 words (~450 tokens)

### Bad Example (Too Verbose)

```markdown
# My-App API

## Introduction

The My-App API is a comprehensive GraphQL-based backend system that we developed to
handle all of the data operations for the My-App application. It was built using
TypeScript because of the type safety benefits and developer experience...

[continues with dense explanatory prose for 800+ words]
```

**Problems**:
- Too much explanation vs facts
- 800+ words = ~1,100 tokens (2.5x target)
- Historical context not needed for AI
- Prose instead of scannable lists

## When to Create Project Contexts

**Create when**:
- Active development project
- Used regularly (>5x/month)
- Has specific conventions AI should know
- Complexity warrants dedicated context

**Don't create when**:
- One-off project
- Rarely referenced
- No special conventions (uses standard patterns)
- Too simple to warrant context

## What to Include

### ✅ Include

**Tech stack details**:
- Language and version
- Framework and key libraries
- Database and caching
- Critical dependencies

**Architecture patterns**:
- Monolith vs microservices
- Layering (MVC, service layer, etc.)
- Folder structure (if non-standard)

**Project-specific conventions**:
- Naming patterns
- File organization
- Testing approach
- Code style specifics

**Common commands**:
- Dev server
- Database operations
- Test commands
- Build/deploy

**Gotchas**:
- Known pitfalls
- Performance considerations
- Security concerns
- Deployment quirks

### ❌ Don't Include

**Historical context**:
- Why we chose this tech
- Previous architecture
- Migration stories
- Team history

**Tutorial content**:
- How GraphQL works
- How React works
- Framework basics
- Language fundamentals

**Exhaustive lists**:
- All dependencies (just key ones)
- All commands (just common ones)
- All conventions (just important ones)

**Temporary information**:
- Current bugs
- In-progress features
- WIP branches
- Current team assignments

**Redundant information**:
- Info available in code
- Standard framework patterns
- Universal best practices

## Conventions Reference Pattern

**All project contexts should reference domain-wide conventions** to avoid duplication and maintain consistency.

### Structure

```
domains/
├── it/
│   ├── conventions.md          # Shared IT standards
│   └── projects/
│       ├── project-a/
│       │   └── project.md      # References ../conventions.md
│       └── project-b/
│           └── project.md      # References ../conventions.md
└── finance/
    ├── conventions.md          # Shared Finance standards
    └── projects/
        └── reporting/
            └── project.md      # References ../conventions.md
```

### In Project Context

Always include in the Conventions section:

```markdown
## Conventions

**See also**: `domains/{domain}/conventions.md` for shared domain standards

[Project-specific conventions only]
```

### Benefits

- **No duplication**: Comment rules, naming conventions live in one place
- **Consistency**: All projects in domain inherit same standards
- **Maintainability**: Update standards once, applies to all projects
- **Token efficiency**: Projects don't repeat shared conventions

### Domain Conventions File

Create `domains/{domain}/conventions.md` for:
- Code commenting guidelines
- Naming conventions (files, variables, classes)
- Code organization patterns
- Testing standards
- Security practices
- Shared gotchas

See `domains/it/conventions.md` for an example.

## Organizing Project Contexts

### File Location

```
domains/
└── {domain}/
    └── projects/
        ├── project-a/
        │   └── project.md
        ├── project-b/
        │   └── project.md
        └── project-c/
            └── project.md
```

### Multi-codebase Projects

When a project spans multiple repositories or sub-projects, keep a **single `project.md`** as the entry point and document the path-based attribution there. The supporting layout is:

```
workspaces/main/projects/my-app/
├── project.md          # Single entry — vision, stack, codebase mapping
├── load-my-app.md      # Tier-1 loader
├── specs/  plans/  state/  ...
└── (no per-codebase context files)

codebases/my-app/
├── api/                # one sub-repo
└── web/                # another sub-repo
```

In `project.md`, use a "Codebases" section to map paths → concerns:

```markdown
## Codebases
- `codebases/my-app/api/` — GraphQL backend (Apollo, Prisma)
- `codebases/my-app/web/` — React frontend (Next.js, TanStack Query)

## Path-based attribution
- `api/**` — backend conventions apply
- `web/**` — frontend conventions apply
```

This preserves the "one project = one project.md" rule while still supporting multiple sub-repos. Conditional loading then happens within the same file rather than across separate context files.

## Maintaining Project Contexts

**When to update**:
- Major dependency upgrades
- Architecture changes
- New conventions adopted
- Common commands change
- New gotchas discovered

**Update frequency**:
- Active projects: Monthly review
- Stable projects: Quarterly review
- Legacy projects: As needed

**How to update**:
1. Check word count (still <350?)
2. Remove outdated information
3. Add new critical information
4. Maintain structure
5. Test token usage

**Red flags** (time to trim):
- Context >400 words
- Including tutorial content
- Historical explanations
- Redundant information

## Integration with Personas and Agents

### Loading Pattern

**In conversation**:
```
Load architect persona: @domains/it/personas/architect.md
Load My App project: workspaces/main/projects/my-app/project.md

Review the authentication flow
```

**In agent**:
```yaml
---
name: my-app-architect
---

Load persona: @domains/it/personas/architect.md

If project mentioned, load: workspaces/main/projects/my-app/project.md
```

### Token Budget

```
Persona:         ~270 tokens
+ Project context: ~450 tokens
─────────────────────────────
Total:           ~720 tokens

vs loading entire repo: ~22,000 tokens
Reduction: 96.7%
```

## Checklist for New Contexts

- [ ] Overview: 1-2 sentences explaining project
- [ ] Stack: Language, framework, database, key deps
- [ ] Architecture: Pattern and structure
- [ ] Conventions: References `domains/{domain}/conventions.md` + project-specific only
- [ ] Commands: 5-8 most common commands
- [ ] Gotchas: 3-5 important pitfalls
- [ ] Word count: 300-350 words
- [ ] Uses lists and code blocks (not prose)
- [ ] No historical context or tutorials
- [ ] No duplication of domain-wide conventions
- [ ] File location: `workspaces/{ws}/projects/{name}/project.md`
- [ ] Tested token usage: ~400-470 tokens

## Example Projects by Domain

### IT Domain Projects

- `workspaces/main/projects/api-backend/project.md` - Backend API
- `workspaces/main/projects/web-frontend/project.md` - Web application
- `workspaces/main/projects/mobile-app/project.md` - Mobile app
- `workspaces/main/projects/infrastructure/project.md` - Infrastructure/DevOps

### Finance Domain Projects

- `domains/finance/projects/reporting-system/project.md` - Financial reports
- `domains/finance/projects/data-pipeline/project.md` - ETL pipeline
- `domains/finance/projects/compliance-tools/project.md` - Compliance automation

## Further Reading

- **[mcp-server/TOOLS.md](../../mcp-server/TOOLS.md)** — `init` CLI command that scaffolds a new project context for you
- **[domains/it/conventions.md](../../domains/it/conventions.md)** — Example domain conventions file
- **[.ai/README.md](../../.ai/README.md)** — Tier 0 navigator and loading strategy
- **[token-optimization-techniques.md](token-optimization-techniques.md)** — Token optimization
- **[creating-personas.md](creating-personas.md)** — Creating personas
- **[../repo-mental-map.md](../repo-mental-map.md)** — Architecture reference
- **[../../CLAUDE.md](../../CLAUDE.md)** — Claude Code guidance
