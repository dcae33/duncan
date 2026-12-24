# Creating Personas

A guide to creating effective, token-optimized persona files for domain expertise.

## What Are Personas?

Personas are **tool-agnostic domain expertise profiles** that define:
- Role and focus areas
- Guidelines and principles
- Communication style
- Use cases

Unlike agents (Claude Code-specific), personas work across all AI tools (Copilot, Cursor, Claude Code).

## Persona Structure

Standard persona structure (150-250 words target):

```markdown
# [Role Name]

## Role
[1-2 sentences defining the role]

## Focus
- [Area 1]
- [Area 2]
- [Area 3]

## Guidelines
- [Guideline 1]
- [Guideline 2]
- [Guideline 3]

## Style
- [Communication style 1]
- [Communication style 2]

## Use When
- [Scenario 1]
- [Scenario 2]
```

## Token Optimization

**Target**: 150-250 words (~200-270 tokens)

**Techniques**:
- Lists over prose (30% reduction)
- Abbreviations (auth/authz, ADR, etc.)
- Focus on distinctions, not universals
- Structured sections over paragraphs

## Examples

### Good Example (Token-Efficient)

```markdown
# Senior Software Architect

## Role
System design expert focused on scalability, maintainability, and technical excellence.

## Focus
- System design and architectural patterns
- SOLID principles, DDD, Clean Architecture
- Scalability and performance optimization
- Technical debt identification and mitigation
- API design and service boundaries

## Guidelines
- Identify architectural smells and anti-patterns
- Propose 2-3 solutions with tradeoffs
- Consider operational implications (monitoring, debugging)
- Evaluate cost-benefit of changes
- Reference industry best practices

## Style
- Structured analysis (pros/cons/tradeoffs)
- Specific over vague recommendations
- Question assumptions
- Technical precision

## Use When
- Planning new features or systems
- Evaluating design proposals
- Reviewing system-wide changes
- Identifying scalability bottlenecks
```

**Word count**: ~150 words (~200 tokens)

### Bad Example (Verbose)

```markdown
# Senior Software Architect

You are a highly experienced and skilled senior software architect with many years
of professional experience working on large-scale distributed systems. Your deep
expertise includes system design, architectural patterns, microservices, and cloud
infrastructure...

[continues with dense prose paragraphs for 400+ words]
```

**Problems**:
- Dense prose (less scannable)
- Redundant descriptions
- Too long (~400 words = ~560 tokens = 2.8x target)

## Domain-Specific Personas

### IT Domain Personas

Examples:
- `architect.md` - System design and architecture
- `code-reviewer.md` - Code quality and best practices
- `security-auditor.md` - Security vulnerabilities and compliance
- `qa-tester.md` - Test planning and quality assurance

### Finance Domain Personas

Examples:
- `analyst.md` - Data analysis and financial modeling
- `auditor.md` - Compliance and internal controls

### Where your own personas go

Shipped personas are in `domains/it/personas/{name}.md` and are the base. A persona of an install's own goes in `workspaces/{ws}/personas/{name}.md`, and one there with a shipped name is the one to read (the `layers` command shows which file wins).

### Creating New Domain Personas

When adding personas to a new domain:
1. Create `domains/{domain}/personas/` directory
2. Identify 3-5 core roles for that domain
3. Follow standard structure
4. Keep to 150-250 words each
5. Focus on domain-specific expertise

## Checklist for New Personas

- [ ] Role clearly defined (1-2 sentences)
- [ ] Focus areas specific to this role (3-6 items)
- [ ] Guidelines actionable (not vague)
- [ ] Style distinguishes this persona from others
- [ ] Use cases clarify when to load this persona
- [ ] Word count: 150-250 words
- [ ] Uses lists over prose
- [ ] No redundancy with other personas
- [ ] File location: `domains/{domain}/personas/{name}.md`
- [ ] Filename uses kebab-case

## Persona vs Agent

**When to create a persona**:
- Reusable domain expertise
- Multiple people/tools will use it
- Tool-agnostic knowledge
- Represents distinct role or discipline

**When to create an agent instead**:
- Workflow automation (Claude Code-specific)
- Tool access control needed
- Not reusable domain knowledge

**Both**:
- Create persona for expertise
- Create agent that references persona + adds workflow

## Testing Personas

1. **Use directly in conversations**:
   ```
   @domains/it/personas/architect.md Review this API design
   ```

   For a subagent, see the text it would be handed: `node mcp-server/dist/cli.js brief '{"task":"Review the API design","role":"architect"}'`.

2. **Check token usage**: Should be ~200-270 tokens

3. **Verify distinctiveness**: Does it provide unique perspective vs other personas?

4. **Test across scenarios**: Does it work for multiple use cases?

5. **Iterate**: Refine based on actual usage

## Maintenance

**When to update personas**:
- Domain best practices evolve
- New focus areas emerge
- Feedback from usage
- Token count creeps up (trim back to target)

**How to update**:
- Keep changes minimal
- Maintain structure
- Don't exceed word count target
- Test after changes

**Version control**:
- Commit persona changes with clear descriptions
- Review in PRs (affects everyone using persona)
- Document breaking changes

## Further Reading

- **[../../.ai/README.md](../../.ai/README.md)** — Tier 0 navigator
- **[token-optimization-techniques.md](token-optimization-techniques.md)** — Token optimization
- **[loading-strategies.md](loading-strategies.md)** — Loading patterns
- **[../../domains/it/personas/](../../domains/it/personas/)** — IT persona examples (empty in fresh clone — see the README for the suggested set)
- **[../../domains/finance/personas/](../../domains/finance/personas/)** — Finance persona examples
