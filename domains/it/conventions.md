# IT Domain Conventions

Shared coding standards and conventions for all IT projects.

## Code Comments

**Philosophy**: Code should be self-documenting. Comments explain *why*, not *what*.

**Guidelines**:
- Keep comments minimal and simple
- Avoid obvious/descriptive comments that restate what code does
- Only comment what isn't easily understood from the code itself
- Complex methods: Use structured comments for multiple steps/complex conditions, but keep minimalistic
- Prefer self-documenting code (clear naming, small functions) over comments
- A lone comment inside an otherwise-empty block/function (`catch { // ignore }`, no-op method bodies) is a **functional marker, not prose** — it satisfies eslint `no-empty` / `no-empty-function`. Treat it like `eslint-disable`: keep it (tighten the text if needed), never delete it, or the build breaks.

**Examples**:

❌ **Bad** (obvious, redundant):
```typescript
// Set the user name
user.name = 'John';

// Loop through all items
for (const item of items) {
  // Process the item
  processItem(item);
}

// Filter to only include public endpoints
const publicDocument = {
  paths: Object.keys(fullDocument.paths)
    .filter((path) => publicEndpoints.includes(path))
    .reduce((obj, key) => {
      obj[key] = fullDocument.paths[key];
      return obj;
    }, {}),
};
```

✅ **Good** (explains non-obvious intent):
```typescript
// Normalize to UTC to avoid timezone inconsistencies in CouchDB queries
const timestamp = new Date().toISOString();

// Fallback to email if DIDComm fails (external companies may not support DIDComm)
if (!didCommResult.success) {
  await this.emailService.sendNotification(user.email);
}

// Filter Swagger doc to public endpoints only
const publicDocument = {
  paths: Object.keys(fullDocument.paths)
    .filter((path) => publicEndpoints.includes(path))
    .reduce((obj, key) => {
      obj[key] = fullDocument.paths[key];
      return obj;
    }, {}),
};
```

✅ **Good** (complex method with structured comments):
```typescript
async approveCompany(companyId: string) {
  const company = await this.getCompany(companyId);

  // Issue Digital Identity credential first (required before status change)
  const credential = await this.veramoService.issueCredential(company);

  const approvedCompany = await this.companiesService.approve(companyId, credential);

  // Notify via DIDComm with email fallback
  if (company.did) {
    try {
      await this.didCommService.sendMessage(company.did, credential);
    } catch {
      await this.emailService.send(company.email, credential);
    }
  }

  return approvedCompany;
}
```

## Design System & Styling

**Philosophy**: Use centralized design tokens, never hardcode values.

**Guidelines**:
- **CSS variables**: Always use existing variables from the design system (colors, spacing, typography)
- **New values**: If a value doesn't exist, add it to the variables file first, then use the variable
- **No magic numbers**: Hardcoded colors, sizes, or values create maintenance debt
- **Check existing patterns**: Before creating new styles, search for similar components
- **Note every design-system deviation** (operator directive 2026-07-22): whenever visual-component work needs something the design system doesn't provide (a missing primitive, an affordance handled consumer-side, a local utility class), record the deviation in the project's todos as a design-system improvement candidate — in the same session, not later. Deviating is fine; silent deviating is not.

**Example**:
```scss
// ❌ Bad - hardcoded color
.error-text {
  color: #ef4444;
}

// ✅ Good - uses design system variable
.error-text {
  color: var(--error-color);
}
```

## Pattern Reuse

**Philosophy**: Search before creating. The codebase likely has what you need.

**Guidelines**:
- Before implementing, search for similar functionality in the codebase
- Reuse existing components, utilities, and patterns
- If modifying a shared component, consider impact on all usages
- Extend existing abstractions rather than creating parallel ones

## Naming Conventions

**Philosophy**: Names should be descriptive and consistent.

**Guidelines**:
- **Files**: kebab-case (`user-profile.component.ts`)
- **Classes/Interfaces**: PascalCase (`UserProfile`, `CompanyDto`)
- **Functions/Methods**: camelCase, verb-first (`getUserById`, `validateInput`)
- **Variables**: camelCase, descriptive (`isLoading`, `selectedCompany`)
- **Constants**: UPPER_SNAKE_CASE for true constants (`MAX_RETRY_COUNT`)
- **Booleans**: Prefix with `is`, `has`, `can`, `should` (`isActive`, `hasPermission`)

## Error Handling

**Philosophy**: Handle errors at appropriate boundaries, fail gracefully.

**Guidelines**:
- Validate at system boundaries (user input, external APIs)
- Trust internal code - don't over-validate between internal layers
- Provide meaningful error messages for users
- Log detailed errors for debugging, sanitized messages for users
- Use try/catch at integration points, let errors bubble up internally

## Keep It Simple

**Philosophy**: The right amount of code is the minimum needed for current requirements.

**Guidelines**:
- Don't add features beyond what was requested
- Don't create abstractions for single-use cases
- Don't add configurability "just in case"
- Three similar lines is better than a premature abstraction
- Delete unused code completely - no commented-out blocks or `_unused` variables

## Tracked vs Gitignored

Boundary between shared (committed) and personal (local-only) artifacts.

### Tracked (committed to git)

| Artifact | Rationale |
|----------|-----------|
| `project.md` | Shared project context needed by all agents and contributors |
| `specs/` | Requirements are the source of truth for what gets built |
| `plans/`, `plan-groups/` | Execution plans trace to specs; shared so any agent can pick up work |
| `roadmap.md`, `summary.md` | High-level project overview for onboarding and planning |
| `prompts/`, `personas/` | Reusable AI workflow templates and role definitions |
| `state/meta.yaml` | Lightweight coordination: version, active milestones, completed milestones |
| `codebases/README.md` | Documents the codebase directory convention |

### Gitignored (local only)

| Artifact | Rationale |
|----------|-----------|
| `state/milestones/*.yaml` | Per-agent working state; changes frequently, causes merge conflicts |
| `codebases/*` | Cloned repositories; large, already tracked in their own repos |
| `.personal/` | Personal notes within any directory |
| `*.personal.md` | Personal markdown files anywhere in the repo |
| `todos.md` | Personal scratchpads per project; not shared context |
| `node_modules/` | Package dependencies; reproducible from lock files |
