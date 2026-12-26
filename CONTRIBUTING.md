# Contributing

Thank you for looking. Duncan is maintained by one person, beside other work. So answers can take a while, and a small change with a clear reason has a better chance than a large one that arrives finished.

## Before you write code

- **A fault:** open an issue with the version (`mcp-server/package.json`), what you ran, what came back and what you expected. Leave out names, keys and anything from your own projects.
- **A flaw in a protection:** do not open an issue. [`SECURITY.md`](SECURITY.md) says how to report it in private.
- **A new feature, or a change of how something works:** open an issue first and say what you could not do. It saves you the work when the answer is no.
- **A mistake in a text, or a test that was missing:** send the pull request.

## Set it up

You need Node 20 or later and git, and Node 22.13 or later for the commands that use the built-in database, such as those of the knowledge graph. On Linux, bubblewrap 0.8 or later lets the tests of the sandbox run. The checks of a pull request run on Ubuntu alone, so on a Windows machine work in WSL. A test of what Duncan does on Windows is given the system as an argument and runs on every system.

```bash
git clone https://github.com/dcae33/duncan.git
cd duncan/mcp-server
npm ci
npm run build
npm test
```

Build before you test: some tests run the built command line, and refuse a build older than the source.

To try a change as a user would meet it, copy your checkout into an install of its own. The folder under `engine/` has the version of `mcp-server/package.json` as its name:

```bash
mkdir -p /tmp/duncan-try/engine
cp -r /path/to/duncan /tmp/duncan-try/engine/1.0.28
cd /tmp/duncan-try
node engine/1.0.28/mcp-server/dist/cli.js install-init '{"name":"main","sphere":"main","boundary":"never-leaves"}'
```

From there `./duncan <command> '<json>'` runs your build. Start your assistant in that folder and run `/start-here`, which opens the commands of the workflow.

## Where things are

| You want to change | Look in |
|---|---|
| A command | `mcp-server/src/cli.ts` for its entry, and the folder of its subject for what it does |
| What an agent is told | `domains/it/agent-rules.md` and `domains/it/init-source.md` |
| A rule held by code | `domains/it/rules/` for its text, `mcp-server/src/rules/` for its check |
| A skill | `domains/it/playbooks/{name}/SKILL.md` |
| A hook | `.claude/hooks/` |
| A guide | `docs/guides/` |

`CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `.cursorrules` and `.github/copilot-instructions.md` are generated. Change `domains/it/init-source.md` and run `gen-init-files`. The commands under `.claude/skills/`, `.cursor/` and `.gemini/` come from the playbooks through `sync-wrappers`.

[`docs/repo-mental-map.md`](docs/repo-mental-map.md) shows the whole, and [`docs/quick-reference.md`](docs/quick-reference.md) the commands used most. [`docs/guides/layers.md`](docs/guides/layers.md) says which folder may import from which, and where a new command, add-on or helper goes; a test holds it.

## What a change needs

- **A test that fails without it.** For work that should change no behaviour, the tests from before passing as they are.
- **It was used, and not only tested.** [`mcp-server/.claude/skills/verify/SKILL.md`](mcp-server/.claude/skills/verify/SKILL.md) says how to use your change as a person would, try to break it and have an archive walked. Claude Code offers it as a skill; with any other assistant, or none, read the file.
- **The text that goes with it:** `mcp-server/TOOLS.md` when a command changes, the guide when a person would notice.
- **Nothing personal.** No names, addresses or paths of your machine, in the code, the tests or the examples.
- **No new package without asking.** The product runs on three, and each one more is something every user has to trust.
- **Plain words.** [`domains/it/writing.md`](domains/it/writing.md) says how the texts are written, [`domains/it/conventions.md`](domains/it/conventions.md) how the code is.

Leave the version, `CHANGELOG.md` and `UPGRADE.md` alone; the release writes them.

## Send it

Branch from `next` and open the pull request against `next`. Say what was wrong or missing, what you changed and how you saw that it works. The checks build the product and run its tests. The maintainer reads every change and merges it, or says why not.

If an agent wrote part of it, that is fine. You have read it, you can explain it, and you answer for it.

What you send is under the [Apache License 2.0](LICENSE), as section 5 of the licence says. Send only what is yours to give: work done for an employer may belong to them.
