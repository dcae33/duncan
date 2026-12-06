# ui-done-unrendered

**Status**: planned
**UI work**: ui

## Overview
Sample plan for the done-criteria review rows. Never executed.

## Done When
- `npm test` passes (meets: SC-001)

## Spec
specs/sample.md

## Dependencies
- (none)

---

## Phase 1: Build

- task: P1.1
  name: Build the sign-in page
  files: [src/pages/login.tsx]
  owner: frontend
  parallel: false
  blockedBy: []
  implements: [FR-001]
  action: Build the sign-in page with an email field, a password field and a submit button.
  verify: npm test
  done: The page exists.

---

## Summary

| Phase | Tasks | Outcome |
|-------|-------|---------|
| 1 | 1 | Build |

**Total Tasks**: 1
