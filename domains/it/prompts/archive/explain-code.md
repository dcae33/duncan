# Explain Code

**Purpose**: Understanding complex or unfamiliar code

## Template

```
Explain this code:

[Code snippet or file path]

Need to understand:
- What it does (high-level purpose)
- How it works (step-by-step logic)
- Why written this way (design decisions)
- Dependencies and integrations
- Potential issues or gotchas
- How to modify safely

Audience: [Beginner/Intermediate/Expert in this area]

Provide:
1. High-level summary
2. Section-by-section explanation
3. Context about patterns/libraries used
4. Suggestions for improvements (if any)
```

## Example

```
Explain this code:

File: src/utils/debounce.ts

\`\`\`typescript
export function debounce<T extends (...args: any[]) => any>(
  func: T,
  wait: number
): (...args: Parameters<T>) => void {
  let timeout: NodeJS.Timeout | null = null;

  return function executedFunction(...args: Parameters<T>) {
    const later = () => {
      timeout = null;
      func(...args);
    };

    if (timeout !== null) {
      clearTimeout(timeout);
    }
    timeout = setTimeout(later, wait);
  };
}
\`\`\`

Need to understand:
- What it does (high-level purpose)
- How it works (step-by-step logic)
- Why written this way (design decisions)
- Dependencies and integrations
- Potential issues or gotchas
- How to modify safely

Audience: Intermediate - understand TypeScript basics but unfamiliar with advanced generic patterns

Provide:
1. High-level summary
2. Section-by-section explanation
3. Context about patterns/libraries used
4. Suggestions for improvements (if any)
```
