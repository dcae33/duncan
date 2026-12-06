# Act 2 — Wire up your LLM(s) of choice

**Goal:** the user's tool(s) configured — init files generated, skills reachable, the MCP server registered if wanted.
**Teaches:** LLM-neutral storage, generated adapters, and that skills are **playbooks first, commands second**.
**Zero-state guarantee:** generation reads only the neutral source; no project state.

## Beats

1. **Generate the init files for their tools:**
   ```
   node mcp-server/dist/cli.js gen-init-files '{}'
   ```
   This composes CLAUDE.md, AGENTS.md, GEMINI.md, `.cursorrules`, and `.github/copilot-instructions.md` from one neutral source (`domains/it/init-source.md`) plus per-tool overrides. Show them that every supported LLM gets the same rules from one place — that's the swappable-loader thesis in a command.
2. **Wire the skills for their tool.** For Claude Code, generate the native slash-command wrappers:
   ```
   node mcp-server/dist/cli.js sync-wrappers '{}'
   ```
   For a tool with no wrapper generator yet, teach the **universal fallback explicitly** — say it out loud because it always works: *"Ask your LLM to read `domains/it/playbooks/{name}/SKILL.md` and follow it."* Every skill runs on every LLM, natively where a generator exists or by pointer everywhere else.
3. **Offer the MCP server, which is optional.** The command line does the whole job. Registered, the server only adds two tools, `get_next_tasks` and `sync_conventions`, which give the answers of the commands `next-tasks` and `sync-conv`. If they want it, give the registration for the layout at hand, using the absolute path of the root. In an install (an `engine/` folder and the launcher `duncan` at the root) the line names the launcher with the word `mcp`, and it holds across upgrades because the launcher reads the recorded version:
   ```
   claude mcp add duncan -- /absolute/path/to/root/duncan mcp
   ```
   Where the engine is the root (`mcp-server/` at the top), the line names the server entry, whose path holds no version:
   ```
   claude mcp add duncan -- node /absolute/path/to/root/mcp-server/dist/index.js
   ```
   The line that removes it is `claude mcp remove duncan`. Either takes effect in a new session. For the other hosts, and for the host's own form, point them to the setup guide (`docs/guides/setup.md`) and the host pages in `mcp-server/configs/`. If the client also has a session-start hook mechanism (Claude Code's SessionStart hook is one — it injects each workspace's memory index each session), wire that up so memory loads ambiently. If their client has no MCP or no hooks, nothing breaks — the CLI is the whole engine.
4. **Prove the thesis — the swappable-loader demo.** If they have a second LLM, open it against this same repo and ask it what it knows. It already has the profile from Act 1, because the memory lives in the repo, not in any one assistant. Two minutes, thesis proven.

## Push back

Ask which tools they actually use and configure only those — don't generate ceremony they won't touch. If they disagree with a default in the generated rules, note it; that's Act 3 material too.

## Stamp

```
node mcp-server/dist/cli.js setup '{"action":"stamp","act":"act-2"}'
```

Then move to `act-3-steered-memory.md`.
