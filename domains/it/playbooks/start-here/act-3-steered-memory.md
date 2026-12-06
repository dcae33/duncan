# Act 3 — Steered memory, experienced

**Goal:** the user exercises the full memory contract on their **own** signals — approve, edit, reject — and sees a rejection stay rejected.
**Teaches:** confirm-before-persist, steering, provenance, as actions taken rather than principles read.
**Zero-state guarantee:** proposals come from this session's push-backs and Act 1 preferences; no prior repo history.

## The rule that makes this honest

Propose memory **only** from what the user actually said — the corrections they made in Acts 0–2 and the preferences they stated in Act 1. **Never fabricate a signal to have something to demo.** If they pushed back on nothing, their Act 1 preferences alone still yield two or three honest proposals. If there is genuinely nothing, say so — a thin but true Act 3 beats a staged one.

## Beats

1. **Mini wrap-up.** Run the proposal step exactly as `/wrap-up` does (§ "surface proposals") over the session so far: turn the user's real corrections and preferences into candidate memories. Don't duplicate the wrap-up logic — reuse it.
2. **Exercise the three moves on their signals:**
   - **Approve one** — a preference they clearly hold. It's persisted with dated provenance, in the default workspace's `memory/` folder (these preferences name no project).
   - **Edit one before approving** — reword a proposal to match what they *actually* meant, then save the edit. This is steering: the memory records their version, not your first draft.
   - **Reject one** — something that isn't worth keeping. Confirm it's suppressed, not just skipped: it won't come back to nag them.
3. **Show the result.** Run:
   ```
   node mcp-server/dist/cli.js recall '{"project":"any"}'
   ```
   and point at what their assistant now durably knows — authored by them, minutes ago. (The loop commands are exempt from the setup gate, so this runs before setup completes.)

## Name it

This is the whole repo in miniature: the assistant proposes, the human decides, the repo remembers, and a "no" is respected. Every project session runs this same contract.

## Stamp

```
node mcp-server/dist/cli.js setup '{"action":"stamp","act":"act-3"}'
```

Then move to `act-4-skills-tour.md`.
