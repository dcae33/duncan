# Refactor Code

**Purpose**: Systematic approach to refactoring for better maintainability

## Template

```
Refactor [FILE/COMPONENT/MODULE].

Issues:
- [Issue 1: e.g., too complex]
- [Issue 2: e.g., performance problems]
- [Issue 3: e.g., duplicated logic]

Goals:
- [Goal 1: e.g., improve readability]
- [Goal 2: e.g., reduce duplication]
- [Goal 3: e.g., better test coverage]

Constraints:
- [Constraint 1: e.g., maintain backward compatibility]
- [Constraint 2: e.g., cannot change public API]

Steps:
1. Analyze current implementation
2. Identify code smells/anti-patterns
3. Propose refactoring with trade-offs
4. Ensure existing tests pass or update appropriately
5. Maintain same external behavior unless explicitly changing functionality
```

## Example

```
Refactor src/services/UserService.ts

Issues:
- File >500 lines with too many responsibilities
- Duplicated validation logic across methods
- Difficult to test (tight coupling to database)
- No clear separation between business logic and data access

Goals:
- Split into smaller, focused services
- Extract validation into reusable validators
- Improve testability via dependency injection
- Clear layer boundaries

Constraints:
- Must maintain existing public API
- All existing tests must pass
- Cannot change database schema

Steps:
1. Analyze current implementation
2. Identify code smells/anti-patterns
3. Propose refactoring with trade-offs
4. Ensure existing tests pass or update appropriately
5. Maintain same external behavior unless explicitly changing functionality
```
