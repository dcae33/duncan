# Act 5 (optional) — first project bridge

**Goal:** run the core loop once, end to end, with guardrails, on a throwaway project.
**Teaches:** spec → plan → `/plan-review` → execute → `complete`, and that the review gate catches real problems.
**Zero-state guarantee:** the test project is a **learn-log** — a "today I learned" tracker whose day-one content is what the user learned *during this tutorial*. It feeds itself; it needs nothing that doesn't already exist.

Optional and lighter than Acts 0–4 — setup is already complete. Run it only if the user wants to see the loop before their real work.

## Beats

1. **`init` a `learn-log` project** in the default workspace (add `"workspace":"{ws}"` to choose another). (This works now — setup completed at the intermission.) A TIL tracker: the human mirror of the repo's own memory.
2. **`create-spec`** for a tiny first feature — say, "record an entry with a date and a tag." One or two functional requirements; keep it small.
3. **`create-plan`**, and deliberately give **one task a proof that cannot fail**: a verify written as words, such as "check that it works", in place of a command. Watch `create-plan` refuse it and say why. This is the teachable stumble: the gate earns its keep in front of the user, not in the abstract. Write the verify as a command that fails when the work is missing, and make the plan.
4. **`/plan-review`**, until it says `ready`.
5. **Execute and `complete`** the first task or two — enough to feel the `claim-task` → `update-status` → `complete` rhythm.

## The now-page pointer (honest about its data dependency)

Close with: *"In a few weeks this repo holds real history — sessions, decisions, effort. A great second project is a page generated from that history (`gen-dashboard`, the timeline). It's the best second project precisely because it needs data you don't have yet — so it's a reason to come back, not a thing to build today."*

## Stamp

```
node mcp-server/dist/cli.js setup '{"action":"stamp","act":"act-5"}'
```

That's the journey. They have a configured environment, a memory that's theirs, and one full loop under their belt.
