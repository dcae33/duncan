# Act 1 — Make it yours

**Goal:** the workspaces created, then `workspaces/{ws}/profile.md` written *with* the user, not for them.
**Teaches:** the repo is the memory; the LLM is a swappable loader that reads it; the user's files live in workspaces they choose.
**Zero-state guarantee:** the workspaces and the profile are authored from the conversation; no prior state needed.
**Seeds Act 3:** the preferences they state and at least one correction of your draft become steered-memory material.

## Beats

1. **Set up the workspaces.** Explain spheres in two sentences, in your own words: *"Your files live in workspaces, one for each sphere of your life or work. Each is its own folder and its own git repository, with a boundary: 'never leaves' stays on this machine, 'may sync' can be copied to another machine such as a home server."* Then offer the choice, and let them decide:
   - **One workspace named `main`** (the default, and the simple choice): boundary `never-leaves`.
   - **A split such as `work` and `life`**: `work` is `never-leaves`, `life` is `may-sync`. Ask what belongs where, in a sentence each, and say that anything uncertain goes to `work`.

   Create each one with the command (create the one that should be the default first; it becomes the default when `instance.yaml` does not exist yet):
   ```
   node mcp-server/dist/cli.js workspace-init '{"name":"main","sphere":"main","boundary":"never-leaves"}'
   ```
   For a split, run it once per workspace, with `"name":"work","sphere":"work","boundary":"never-leaves"` and `"name":"life","sphere":"life","boundary":"may-sync"`. The command never runs git. Show the `gitInit` line it prints for each workspace and ask the user to run it themselves. If the result carries a warning about projects it no longer reads, show it and stop there: those projects belong to the old layout and the upgrade moves them.
2. **Interview, don't form-fill.** Ask about their role, the projects they juggle, how they like to work, and their standing preferences (tools, review style, what they never want an assistant to do). Keep it a conversation.
3. **Draft the profile and show it before saving.** Write `workspaces/{ws}/profile.md` in the workspace they chose (the default workspace unless they name another; with a split, keep work details out of the `may-sync` workspace's profile) as plain markdown — who they are, what they work on, how they want you to behave — and put the draft in front of them: *"Here's what I'd save. Change anything — this is yours."*
4. **Take the correction.** They will adjust something; that's the point. Fold it in. Note (to yourself) the correction and any strong preference — Act 3 proposes these back.
5. **Save only once they approve** — confirm-before-persist, lived in the first act. This is the same contract the whole repo runs on: nothing durable is written without the user's yes.

## Push back, both ways

If they state a preference you think will bite them later, say so — briefly, with the reason, and let them decide. This is a co-op relationship, not order-taking; model it here.

## Stamp

```
node mcp-server/dist/cli.js setup '{"action":"stamp","act":"act-1"}'
```

Then move to `act-2-wire-up.md`.
