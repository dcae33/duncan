# Act 4 — The skills tour, zero-state-safe

**Goal:** the user meets the skills surface by using one, then sees where the rest live — and creates their first persona.
**Teaches:** skills are how work gets done here; the feature map is the catalog; personas are specialist voices *you* create from a sample, not a set you inherit.
**Zero-state guarantee:** `/inbox` works on a pasted brain dump, and a persona is authored from a template — neither needs a project.

## Beats

1. **`/inbox` on a real brain dump.** Everyone has a pile of half-formed to-dos. Ask the user to paste theirs, then run the inbox skill (read its playbook if your tool has no native command: `domains/it/playbooks/inbox/SKILL.md`). Turn their raw dump into organized, actionable items — from an empty repo. This is the payoff of a skill: structure with no setup.
2. **A guided glance at the feature map.** Point them at `docs/feature-map/` (open the HTML, or `node mcp-server/dist/cli.js gen-dashboard '{}'` for the live portfolio once they have projects). Name the tiers briefly: Tier 0 safety + init, Tier 1 the core loop, Tier 2 session skills, Tier 3 integrity, Tier 4 the self-improving loop, Tier 5 the personal-assistant layer. Tell them: *"You've now used Tiers 0, 2, and 4 — that's the shape of the whole thing."*
3. **Create your first persona from the sample.** Personas are specialist voices you summon for a task ("act as the security reviewer here"). The repo ships the *format*, not a fixed catalog — `domains/it/personas/README.md` holds the template and a suggested starting set, and a fresh clone's `personas/` is empty by design. Ask the user which one or two roles match the work they do most (reviewer? architect? QA?), then draft that persona *with* them from the sample into `domains/it/personas/{role}.md`, and — if their LLM supports agents — wire it in (`docs/guides/creating-personas.md`). One real persona they'll use beats a full catalog they won't.
4. **Where to go next.** Everything else is discoverable the same way: by natural prompt, or by asking your LLM to read the relevant `SKILL.md`. They don't need to memorize commands.

## Stamp

```
node mcp-server/dist/cli.js setup '{"action":"stamp","act":"act-4"}'
```

Then move to `intermission.md` — you're about to be set up.
