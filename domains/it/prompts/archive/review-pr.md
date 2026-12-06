# Review Pull Request

**Purpose**: Comprehensive code review checklist

## Template

```
Review this PR using Code Reviewer persona.

Context:
- Title: [PR Title]
- Purpose: [What this accomplishes]
- Files: [Changed files]

Focus:
- Code quality & maintainability
- Potential bugs & edge cases
- Test coverage
- Security concerns
- Performance implications
- Project conventions

Provide:
1. CRITICAL: Must fix before merge
2. IMPORTANT: Should consider
3. SUGGESTIONS: Nice-to-haves
4. POSITIVE: Well-done items

Reference specific files/lines and explain concerns.
```

## Example

```
Review this PR using Code Reviewer persona.

Context:
- Title: Add JWT authentication middleware
- Purpose: Implement JWT-based auth for all protected API endpoints
- Files: src/middleware/auth.ts (new), src/routes/users.ts (modified), src/routes/accounts.ts (modified), tests/middleware/auth.test.ts (new)

Focus:
- Code quality & maintainability
- Potential bugs & edge cases
- Test coverage
- Security concerns
- Performance implications
- Project conventions

Provide:
1. CRITICAL: Must fix before merge
2. IMPORTANT: Should consider
3. SUGGESTIONS: Nice-to-haves
4. POSITIVE: Well-done items

Reference specific files/lines and explain concerns.
```
