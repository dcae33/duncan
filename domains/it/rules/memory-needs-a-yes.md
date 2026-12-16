---
name: memory-needs-a-yes
rule: The memory of a workspace, its rules among it, its profile and its learned conventions change only through a command that asks the person.
level: checked
check: { kind: path, paths: [workspaces/*/memory/*, workspaces/*/profile.md, workspaces/*/conventions.md, assistant/memory/*, assistant/profile.md, domains/it/conventions.md] }
acts: refuse
instead: Propose it, a rule with rules-propose and the rest with proposal-save, show the person the text it answers and run the keep command it gives, which asks for their yes.
lets-through: [memory-compact-apply, the clean-up of the memory, memory-fold and record-use, which count uses, a person's own editor]
given-by: product
given-on: 2026-12-16
---

What a session is given at its start comes from these files, so a change to them changes every session after it. An agent that writes them directly keeps what nobody read. What is to be kept here is saved first, by rules-propose or proposal-save, and the command that keeps it stops for the person through the hook and shows the text that will be kept, whole, and where; where the host runs no hooks, their own demand that the person said yes stays.

The paths above are the usual places; the guard also reads the instance's list of workspaces, so a workspace mounted elsewhere is held the same way. A legacy root, with no instance file, keeps its memory and profile under assistant/ and its learned conventions in domains/it/conventions.md.

## History

- 2026-12-16: shipped with the product, on for every install.
- 2026-12-16: what to do instead names the two commands that save a proposal.
