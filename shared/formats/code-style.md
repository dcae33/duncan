# Code Style Guidelines

General code style preferences. Project-specific overrides go in project contexts.

## Principles
- Readability first (code is read more than written)
- Consistency (follow existing patterns)
- Simplicity (prefer straightforward solutions)
- Self-documenting (clear names > comments)

## Naming
**Variables**: Descriptive purpose, not type
- Good: `userEmail`, `maxRetryAttempts`
- Bad: `str1`, `x`, `temp`

**Functions**: Verb phrases describing action
- Good: `calculateTotal()`, `fetchUserData()`
- Bad: `process()`, `doStuff()`

**Classes**: Noun phrases describing what it represents
- Good: `UserRepository`, `PaymentProcessor`
- Bad: `Manager`, `Helper`

## Organization
- One primary export per file
- Functions focused and <50 lines when possible
- Business logic separate from presentation
- Handle errors at appropriate levels

## Comments
**When to comment**:
- Complex algorithms not immediately obvious
- Business logic decisions and reasoning
- Workarounds for dependency bugs
- Public API documentation

**When NOT to comment**:
- What code does (should be self-explanatory)
- Obvious operations
- Commented-out code (use version control)

## Error Handling
- Use specific error types
- Provide meaningful messages
- Clean up resources (finally blocks/using statements)
- Log with appropriate context

## Testing
- Test files alongside source or in `__tests__`
- Test names describe scenario
- Follow Arrange-Act-Assert
- Mock external dependencies
