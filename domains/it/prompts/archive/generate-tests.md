# Generate Tests

**Purpose**: Comprehensive test case generation

## Template

```
Generate tests for [COMPONENT/FUNCTION/MODULE].

Code: [Include code or file path]

Coverage:
- Happy path scenarios
- Error/failure scenarios
- Edge cases & boundary conditions
- Integration points (if applicable)
- Performance/load (if applicable)

Framework: [Jest/Mocha/Pytest/etc.]
Type: [Unit/Integration/E2E]

Generate tests that:
1. Follow project testing conventions
2. Cover all main code paths
3. Use descriptive test names
4. Follow Arrange-Act-Assert pattern
5. Mock external dependencies appropriately
6. Include positive and negative cases
```

## Example

```
Generate tests for UserService.createUser() method.

Code: src/services/UserService.ts
Method: async createUser(userData: CreateUserInput): Promise<User>

Behavior:
- Validates user input
- Checks if email exists
- Hashes password
- Creates user in database
- Sends welcome email
- Returns created user

Coverage:
- Happy path: successful user creation
- Error: duplicate email
- Error: invalid email format
- Error: weak password
- Error: database failure
- Edge: email service fails (should still create user)

Framework: Jest
Type: Unit tests with mocked dependencies

Generate tests that:
1. Follow project testing conventions
2. Cover all main code paths
3. Use descriptive test names
4. Follow Arrange-Act-Assert pattern
5. Mock database and email service
6. Include positive and negative cases
```
