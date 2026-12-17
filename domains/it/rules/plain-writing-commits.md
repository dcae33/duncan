---
name: plain-writing-commits
rule: A commit message holds nothing a chat program left behind and no placeholder never filled in.
level: checked
check: { kind: message, patterns: [chat-markup, unfilled-placeholder] }
acts: refuse
instead: Take out what the chat program left, and put the real value where the placeholder stands.
sources:
  refused: ["Signs of AI writing, English Wikipedia, https://en.wikipedia.org/wiki/Wikipedia:Signs_of_AI_writing"]
given-by: product
given-on: 2026-12-17
---

The refused signs of the rule plain-writing, for the message of a commit, which stays in the history for good. The weak signs are not counted there: a message is too short for several to stand together.

## History

- 2026-12-17: shipped with the product, on for every install.
