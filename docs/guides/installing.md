# Installing from a release archive

A release is one file, `duncan-{version}.tar.gz`, with a checksum file beside it. It carries the built command and the packages it runs on. You need Node and, on Windows, Git for Windows: no checkout, no package feed and no network. The lowest Node version the release runs on is written in `release.yaml`, at the top of the archive. Node 20 is enough for most of Duncan. The knowledge graph, and proposing, trying and keeping a rule or a note of the memory, need Node 22.13 or later; an older one says so when you run such a command. The published releases are on the project's releases page, https://github.com/dcae33/duncan/releases, and each release has the archive and its checksum file.

Taking a newer release into an install you already have is a separate step, described in [`upgrading.md`](upgrading.md). This guide makes a new install.

## On Windows

Install [Git for Windows](https://gitforwindows.org) and run every command of this guide in Git Bash. Duncan's hooks and its launcher are bash scripts, and Claude Code runs them with the bash of Git for Windows. Where Duncan starts bash itself it takes the same one: the path in `CLAUDE_CODE_GIT_BASH_PATH`, else the one beside the `git` on your PATH, else the one in the usual folders of Git for Windows.

Such an install is a trial, since the sandbox builds on Linux only. [The sandbox guide](sandbox.md#a-trial) says what a trial has and what it lacks. For a full install, use WSL and install bubblewrap in it.

## 1. Check the archive

Put the archive and its checksum file in one folder and check them:

```bash
sha256sum -c duncan-1.0.0.tar.gz.sha256
```

It prints `duncan-1.0.0.tar.gz: OK`. If it does not, download the files again. Do not unpack an archive that fails the check.

## 2. Unpack it into the engine folder of an empty folder

An install keeps the engine in its own folder, `engine/{version}/`, so a new version can sit beside the old one. Make the install folder, and unpack into that path:

```bash
mkdir -p my-install/engine/1.0.0
tar -xzf duncan-1.0.0.tar.gz -C my-install/engine/1.0.0
cd my-install
```

The archive has no wrapping folder, so its files land straight in `engine/1.0.0/`. The folder name must be the version the archive carries.

## 3. Run install-init

Run the command from inside the engine folder. It makes the folder two levels above it an install:

```bash
node engine/1.0.0/mcp-server/dist/cli.js install-init '{"name":"main","sphere":"main","boundary":"never-leaves"}'
```

`name` and `boundary` are required. `boundary` is `never-leaves` (the workspace stays on this machine) or `may-sync` (it may be copied to another one). `sphere` is a free label such as work or life, and defaults to the name. `description` is optional.

The command refuses a folder that already holds an `instance.yaml` or an `mcp-server` folder, and a command that does not sit in `engine/{version}/`. It writes nothing inside the engine folder and runs no git.

## What the folder holds afterwards

- `engine/1.0.0/`: the engine, as unpacked. Nothing ever writes there.
- `instance.yaml`: the engine version and every migration of that version, recorded.
- `workspaces/main/`: your first workspace, with its projects, memory, decisions, journal and reports folders.
- `config.json`: your settings. An install keeps them here, at its root. The `mcp-server/config.json` file counts only where the engine is the root.
- `.gitignore`: it ignores the engine folder, the workspaces, the codebases, the generated host files and the scratch folder. `instance.yaml`, `config.json` and the night shift's standing jobs file are not ignored. The night shift's dated records, the folder `assistant/night-shift/nights/`, are ignored, so a night leaves the root clean.
- `.ai/setup-state.yaml`: marked incomplete, so the first-run steps apply.
- `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.cursorrules`, `.github/copilot-instructions.md`, `.claude/settings.json`, and the skill wrappers for each host. They are generated, with their paths into the engine folder.
- `duncan`: the launcher, described below.
- A few empty folders the product ships, such as `assistant/memory/`.

## 4. First run

The setup gate holds back the project commands (`init`, `create-spec`, `create-plan`, `claim-task`, `update-status` and `complete`) until setup is done. In Claude Code run `/start-here`. With any other tool, ask it to read `engine/1.0.0/domains/it/playbooks/start-here/SKILL.md` and follow it. To see the state, run:

```bash
./duncan setup '{"action":"status"}'
```

Its answer also says, in `install`, whether this install is full or a trial: a trial is an install on a machine that cannot build the sandbox, which has the workflow and none of the sessions Duncan starts by itself. The first act of the setup tells you once, and [the sandbox guide](sandbox.md) says what makes a trial full.

## The launcher

`duncan` at the root starts the command of the engine version `instance.yaml` names, and passes its arguments and exit code through:

```bash
./duncan workspaces '{}'
```

It reads the version each time it runs, so a path to it does not go stale when a new version is unpacked. A second word, `mcp` alone, hands over to the MCP server of that version: it is the line a host is told to start, so one registration holds across upgrades (see [`setup.md`](setup.md), section 4). With any further argument the word goes to the command like any other. Use it in standing jobs of the night shift, in notes, and when you type. `night-shift-install` prints a scheduled-task action that names it. The host files keep naming the engine folder directly, and the upgrade to a later version writes them again itself, as [`upgrading.md`](upgrading.md) describes under Taking a release in an install. In a folder where the engine is the root, no launcher is written.

## Check the engine folder

```bash
./duncan engine-verify '{}'
```

It compares the engine folder with `release.yaml` and names every missing, changed or added file. It exits 0 when the folder is exactly the archive it came from, and 1 when it is not. It writes nothing. `./duncan workspaces '{}'` also shows which release and commit the engine folder names.

## Make the folder a repository, or not

That choice is yours. `install-init` prints the git command and does not run it. A repository keeps the history of `instance.yaml`, `config.json` and the night shift's standing jobs file. The night's dated records are ignored and are not part of it:

```bash
git init
git add -A
git commit -m "A new install"
```

Each workspace is its own repository and is ignored by the install's. Start one with `git -C workspaces/main init`.

# Installing from an organisation's repository

An organisation can keep a release in its own repository as one commit and one tag, as [`releasing.md`](releasing.md) describes in part 5. If that repository is all you have, this is the route to an install. It ends where the archive route does: an engine folder that `install-init` turns into an install.

What you need: read access to the repository, `git` and `tar`, and Node. The tag is `v` plus the version, for example `v1.0.1`.

## 1. Get the tagged release into the engine folder of an empty folder

Clone the tag, then export its files into `engine/{version}/`. Exporting writes the files and no git folder, so the engine folder does not become a repository:

```bash
git clone --quiet --branch v1.0.1 --depth 1 {url of the organisation's repository} mirror
mkdir -p my-install/engine/1.0.1
git -C mirror archive v1.0.1 | tar -x -C my-install/engine/1.0.1
```

The `mirror` folder is only a way to read the tag. Keep it or delete it, but keep it out of `my-install`. The folder name under `engine/` must be the version the release carries.

## 2. Check it against the release record

The release carries `release.yaml` at its top, which lists every file with its checksum. First check that no git folder came along, then compare the folder with the record:

```bash
test ! -e my-install/engine/1.0.1/.git
node my-install/engine/1.0.1/mcp-server/dist/cli.js engine-verify '{}'
```

`engine-verify` prints `"equal": true` and exits 0 when the folder is exactly the release. It names every missing, changed or added file when it is not.

## 3. Run install-init

This is the third step of the archive route, with the same input and the same result. Run it from inside the engine folder, from the folder that holds `engine/`:

```bash
cd my-install
node engine/1.0.1/mcp-server/dist/cli.js install-init '{"name":"main","sphere":"main","boundary":"never-leaves"}'
```

Then follow the first run and the launcher as above, and check the folder again with `./duncan engine-verify '{}'`.

## The engine folder is not a clone

Nothing in `engine/{version}/` is pulled, merged or committed into. A later version is a new engine folder beside the old one, taken from the repository the same way, with step 1 and the new tag. Then do not run `install-init`: the folder is an install already. Check the later folder from its own command, which compares that folder with its release record and says it is not the folder in use yet:

```bash
node engine/1.0.2/mcp-server/dist/cli.js engine-verify '{}'
```

[`upgrading.md`](upgrading.md) takes it from there, under Taking a release in an install: the dry run and the apply are run from the same folder. A clone of the mirror used directly as a root, and not as an engine folder, has no init files since 1.0.1, so the install is the supported route.
