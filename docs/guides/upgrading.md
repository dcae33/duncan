# Upgrading

This repository is two things at once, and upgrading depends on telling them apart.

- **The engine** is the product: the command-line tool and its tests, the rules, the playbooks, the templates, the docs. It ships, and a new release replaces it.
- **The instance** is your own data and configuration: your workspaces and projects, your memory and profile, the operational data under `assistant/`, your settings and deny-list. It never ships, and a release never overwrites it.

`engine-manifest.yaml` at the repository root is the list. Every path in the repository is classified there as engine, instance or neutralized. `node mcp-server/dist/cli.js product-classify '{}'` shows the counts and any path the manifest does not cover.

A release reaches you in two steps. A git merge brings the new engine files. Then `upgrade` runs the **migrations** of the versions in between: small, ordered, repeatable changes to your own files (moving a folder, rewriting a path) that a merge cannot make. Each release can also carry **upgrade notes** in `UPGRADE.md` for the things a script cannot judge.

## The product remote

The product lives in its own repository. Your instance follows it as a git remote named `product`, on the branch `next`:

```bash
git remote add product {url of the product repository}
git fetch product
```

The first time, if your repository does not share history with the product yet, `git merge product/next` stops with `refusing to merge unrelated histories`. Merge once with `--allow-unrelated-histories` and keep your own version of every neutralized file (below). After that, merges are ordinary.

## Taking a release

The `/upgrade` skill walks an agent through these steps and stops for you at each git command. Done by hand:

1. **Start from a clean working tree.** `git status` prints nothing. Commit or stash anything else first, so the checkpoint in step 5 holds everything an upgrade can touch.
2. **Fetch and merge.** `git fetch product`, then `git merge product/next`. Settle conflicts: for an engine file take the product's version; for a neutralized file keep yours and copy over anything new by hand.
3. **Rebuild.** `npm ci` in `mcp-server/` when the lockfile changed, then `npm run build`. Both through `heavy-run` when an agent runs them.
4. **Look at drift and at the plan.**
   - `node mcp-server/dist/cli.js engine-drift '{}'` lists engine files you changed.
   - `node mcp-server/dist/cli.js upgrade '{}'` is a dry run: it shows the version you are on, the version you are moving to, every pending migration with the exact files it would move or rewrite, and the upgrade notes for each version in between. It writes nothing.
5. **Keep a checkpoint.** The dry run prints the command, for example `git branch checkpoint/before-upgrade-1.1.0`. Run it.
6. **Apply.** `node mcp-server/dist/cli.js upgrade '{"dryRun":false}'`. Migrations run in order. Each one is recorded in `instance.yaml` when it finishes, and the new version is recorded when all of them did. If one fails, the earlier ones stay recorded, the version stays as it was, and running the command again continues at the one that failed.
7. **Do what the report asks.** `needsOperator` lists what only you can do. Read the upgrade notes for your versions.
8. **Commit.** `git status` and `git diff`, then commit with a message such as `Upgrade to engine 1.1.0`. `upgrade` never commits, merges or pushes.

Running `upgrade` again afterwards says `current`.

### What is recorded, and where

`instance.yaml` has an optional `engine` block:

```yaml
engine:
  version: 1.0.0
  migrations:
    - 001-legacy-to-main
```

It sits in the instance file on purpose: an engine release replaces engine files and never touches this one. An instance with no `engine` block, and a legacy install with no `instance.yaml`, reads as version 0.9.0 with nothing applied. That is why the first upgrade of an old install works: it looks like 0.9.0, so the migrations of 1.0.0 are pending.

An upgrade only moves forward. If the working tree is older than the recorded version (a checkout of an old branch, say), `upgrade` refuses and changes nothing. An instance that recorded a number from before the first release, such as 1.2.0, is not upgraded in place either: it moves into a new install, as the instance migration describes.

## Taking a release in an install

An install keeps each engine version in its own folder, `engine/{version}/`, so a release does not reach it by a merge. The new version is unpacked beside the one in use, and the upgrade is run from it.

1. **Get the new version into its own engine folder.** From the archive, by steps 1 and 2 of [`installing.md`](installing.md), or from an organisation's repository, by the last section of the same guide. The folder is named after the version it carries, `engine/{version}/`. Do not run `install-init` again: the folder is an install already.

2. **Check that folder from its own command.** Before the upgrade, the new folder is compared with its release record by the command that sits in it:

   ```bash
   node engine/{version}/mcp-server/dist/cli.js engine-verify '{}'
   ```

   The answer names that folder and its version, says `"equal": true` when it is exactly the release, and says `"inUse": false`: `instance.yaml` still records the old version, so the old folder is the one in use and `recorded` names it. A file that is missing, changed or added is named and the exit code is 1; unpack the release again.

3. **Run the dry run with the new version's own command.** The launcher `./duncan` starts the version `instance.yaml` records, which is still the old one, so the upgrade is run from the new folder:

   ```bash
   node engine/{version}/mcp-server/dist/cli.js upgrade '{}'
   ```

   The dry run writes nothing. It lists the pending migrations, the upgrade notes of every version between the recorded one and the new one (`notes`), the kinds of root file the apply will write (`willWrite`), and the live files that still name an engine folder other than the one being taken (`stale`, each with its lines and the path that resolves now, and `records`, the mentions in plans, decisions and the like, counted). That is the old engine folder and any older one a file still names, the same scope `engine-paths` reads, so the two lists agree. `stale` covers every live file of the workspaces, scripts and project descriptions among them, and the agent files of your own under `.claude/agents` and `.gemini/agents`; the files the product ships there are not read. A path a host imports behind an at sign, such as `@engine/{version}/...` in an agent file, is read like any other. Read the notes. Where the root is no repository the answer names no checkpoint and no commit.

4. **Apply.**

   ```bash
   node engine/{version}/mcp-server/dist/cli.js upgrade '{"dryRun":false}'
   ```

   The migrations run in order, the version is recorded in `instance.yaml`, and then the upgrade writes the root's files itself from the new folder: the five init files, the launcher, the host settings with their hooks and the command wrappers of the three hosts. `changed` lists them. A wrapper of a skill the new version no longer has is removed and listed under `removedWrappers`. A failed migration stops before any of these are written. `needsOperator` lists what is left to you, and `stale` is the list of live files that still name the old folder. The upgrade rewrites none of them. Where the list is not empty the answer carries `correctWith`, the command line of `engine-paths`, and `needsOperator` names it. A dry run of that command (`./duncan engine-paths '{}'`) shows each pointer with its file, line and the path it becomes, and writes nothing. Apply it on your word with `./duncan engine-paths '{"dryRun":false}'`: it rewrites the pointers in those same live files whose target exists in the new folder, your own agent files included. In your notes it takes the version out: `engine/domains/it/agent-rules.md` means the file in the engine folder in use, so the next release leaves the note right. Agent files, scripts, links and code blocks keep a version, since a host or a program has to find the file. The command names the ones it leaves, and changes no record, no file of the root and no file of an engine folder. Records keep what they said. Where the root is a repository the answer also carries the checkpoint branch to keep before the apply and the commit message to use after it. The checkpoint branch and the commit of an install's root cover one tracked line, the recorded version in `instance.yaml`, because the engine folder, the workspaces and the generated host files are ignored by the root's repository; each workspace is a repository of its own and is committed there. The apply never looks for the checkpoint branch, since the upgrade runs no git: keeping it is a step of yours.

5. **Check through the launcher, and start a new session.** `./duncan engine-verify '{}'` now says `"inUse": true` and `"equal": true`, and `./duncan upgrade '{}'` says `current`. Start a new agent session, so the host loads the new hooks and init files. Installed tool packages live in the workspace, in `workspaces/{ws}/node_modules`, and an upgrade does not touch them.

The old engine folder is left as it was. It may be removed once `./duncan engine-paths '{}'` reports it free: its `folders` list names each engine folder that is not in use, with `free` true when no live file names it. A mention in a record never holds a folder back; a pointer that cannot be corrected does, and is listed. No command removes the folder, so the removal is yours.

`gen-init-files` and `sync-wrappers` stay available. Run them yourself when you change a skill or an init override by hand, when a host file was deleted, or when the answer says the host settings were left as they are because they hold entries of your own; the upgrade does not write them again for any other reason.

### Going back to the version before

The old engine folder is left as it was, so an install can go back to it while the folder is there.

1. From 1.0.16 to an earlier version, take every moved group of rules back first, the last one kept first ([`rules.md`](rules.md), "Moving the rules you have"). An engine before 1.0.16 reads no rule file, so a rule you keep only there holds nothing under it.
2. In `instance.yaml`, under `engine:`, set `version` to the old version. The launcher starts that one from then on.
3. Write the root's files again with the old version: `./duncan gen-init-files '{}'`, then `./duncan sync-wrappers '{}'`. If its answer says that the settings file waits for an entry of your own, move that entry to `.claude/settings.local.json` and run it again.
4. `./duncan engine-paths '{}'` shows the live files that name the newer folder, and `./duncan engine-paths '{"dryRun":false}'` corrects them.
5. `./duncan engine-verify '{}'` says `"inUse": true` with the old version. Start a new agent session.

Going back this way undoes no migration: look in the upgrade notes whether the newer version had one. The two files that 1.0.16 lays into each codebase stay, and their hooks are those of the newer folder, so keep that folder, or take Duncan's entries out of the two files.

### Two refusals, and the old command

An upgrade of an install is refused, with nothing written and exit code 1, in two cases, because afterwards the launcher looks for `engine/{recorded version}/`:

- The command does not sit in the root's engine folder, for example the command of a checkout pointed at the install through `DUNCAN_ROOT`.
- The command sits in a folder that is not named after the version it carries, for example an archive unpacked into `engine/unpacked/`.

Both name the folder the command would have to sit in, `engine/{version}/` of the root. Put the release there and run its command.

The opposite mistake is to run the upgrade through the launcher or from the old folder, which starts the old version. It answers that nothing is pending. When a later version is unpacked beside it, the same answer adds `newer`: each later version with the command line that runs its upgrade.

## Moving an instance with the engine at its root into an install

This is for an instance whose root is also the engine, as a checkout of the product is. Such an instance is not upgraded in place. `migrate-instance` turns it into an install in a new folder: the engine comes from a release archive, everything your instance built up is copied, and the old folder is read and never changed. It stays as the archive of your instance. An instance that is already an install (an `engine/` folder beside `instance.yaml`) does not need this. A root that has neither `instance.yaml` nor `engine-manifest.yaml` is older still: [Moving an instance from before workspaces](#moving-an-instance-from-before-workspaces) below has the route for it.

What you need: the release archive and its checksum file, and the old folder's path. The command never runs git.

### 1. Prepare the new folder

Make an empty folder and unpack the archive into `engine/{version}/` inside it, after checking the checksum (`sha256sum -c`). The folder holds no `instance.yaml` yet. The engine can instead come from an organisation's repository that mirrors the release: [`installing.md`](installing.md) has that route, in the section on installing from an organisation's repository, and it ends in the same engine folder. Do not run `install-init`: the migration lays the install down itself. The new folder must not lie inside the old one, and the old one must not lie inside the new one.

Two inputs tell the command about the folders. `livedAt` is the absolute path the instance lived at, which its files name. Give it when `from` is a staging copy of the old folder and not the old folder itself; without it the lived-at folder is `from`. `keepName` is `true` when the new folder keeps its own name at the switch; without it, or with `false`, the new folder takes the lived-at folder's name. Give both inputs alike to the dry run, the apply and the check. The answer and the report name them beside `from` and `into`. A `livedAt` that is not an absolute path, that lies inside the new folder or that holds it is refused, and so is a `keepName` that is not `true` or `false`.

### 2. Read the dry run

From the command inside the new folder's engine folder, run the dry run. It is the default and writes nothing in either folder:

```bash
node engine/{version}/mcp-server/dist/cli.js migrate-instance '{"from":"/path/to/old","report":"/path/to/new/.ai/scratch/plan.json"}'
```

Write the report under `.ai/scratch` of the new folder, as above, or outside the new folder. A report inside the new folder and outside its scratch folder is taken by the first commit of the new folder, which the switch prints as an add of everything, and the answer then carries a `reportNote` that says so. A report inside the old folder is refused.

The short answer counts every file of the old folder by what happens to it:

- **engine**: the archive ships the same file, so it is left behind and the archive stands in for it.
- **changed engine**: it is an engine file that differs from the archive's or is not in it. It is listed by folder, with the full list in the report file, and it is left behind unless you place it. A folder on an older engine shows many of these.
- **left by the release's rule**: the source with its tests and the build settings, which the archive leaves out.
- **generated**: host files and derived indexes that the install writes again.
- **copy** and **carried**: instance files, with their destination. A workspace, the `codebases/` folder, `assistant/`, the scratch folder and the host's project memory are copied whole with their git folders and ignored files, and are one line each with their file count and size. A workspace that is a link to a folder outside the old folder is not copied: the link stays and the folder stays where it is.
- **left**: the old folder's own git folder, the built command and the packages, each with its reason. Python's compiled cache is left too: a folder named `__pycache__` and a file ending in `.pyc`, among the instance files of the engine tree and inside a workspace, because the interpreter writes it again. A workspace's entry says how many files were left for that reason. Under `codebases/`, `assistant/`, the scratch folder and the host's project memory it is copied like any other file.

An environment file at the root, `.env` or that name followed by a dot and more (`.env.local`), is an instance file and is copied to the same path, because the install's ignore file keeps it out of the repository.

The short answer also holds:

- **worktrees**: the count of git worktrees under `codebases/` and of their pointer files, with the root the pointers name. A worktree holds two small files with absolute paths, the `.git` file at its top and the `gitdir` file in the repository's folder for it, and a copied worktree still names the folder the instance lived at. Pointers that name neither the lived-at folder nor the source are listed by path and left as they are. The answer adds one sentence. With `keepName` it says that the apply rewrites the pointers inside the new folder so that they name the new folder. Without it nothing is rewritten: the pointers resolve again after the new folder is renamed, and until then a git command in a copied worktree acts on the old folder, so run no git command in a worktree of the new folder before the rename.
- **ignoreLines**: the lines of the old folder's `.gitignore` that the install's `.gitignore` does not hold, comments and blank lines left out. The install's file replaces the old one, so carry the lines you want by hand after the apply.
- **settingsEntriesFlagged**: each own settings entry that is kept and names a path the plan moves, or the lived-at folder when `keepName` is true, with the path that resolves now. The entry is carried into `.claude/settings.local.json` unchanged, so correct it there if it should name the new path.

Instance files that sat inside the engine tree and have no home of their own (templates, tools, guides you wrote) go to the default workspace under the same folder names. A playbook, a design system, benchmark tasks and plans go to the homes the layers listing names; benchmark runs, task check records, calibration configurations and the launch registry go under `assistant/`.

Two files hold both the engine's content and yours, and only yours moves. The sections of `domains/it/conventions.md` that the manifest lists for removal at export are appended to the default workspace's `conventions.md`, once each. The keys of `mcp-server/config.json` that differ from the shipped template go to `config.json` at the root, without the key that names the root. In the same way the entries of `.claude/settings.json` that the template does not hold go into `.claude/settings.local.json`, joined with what that file holds, each entry once. The generated settings file is written new.

The report also lists the standing night jobs: each command that started the engine by its old path is rewritten to the launcher, and a job that ran the engine's own test suite is left out and listed, because an install has no suite. Replace it with a job you want, or run the suite from a checkout.

A conflict is a file already in the new folder whose content differs from what the plan would write there. A plan with a conflict stops before the first write and names the file. So does a file that matches no rule and has no placement: the message names the first five files and the count, the report holds the full list, and the next step says how to settle each.

### 3. Place or leave a path by hand

Add `placements` to the input to overrule a rule for single paths. A placement is a path of the old folder with either a destination in the new folder or `leave` with a reason:

```json
{"from":"/path/to/old","placements":[
  {"path":"domains/it/templates/deck.md","destination":"workspaces/work/decks/deck.md"},
  {"path":"domains/it/tools","leave":"not needed here"},
  {"settingsEntry":"permissions.allow: \"Bash(example:*)\"","leave":"names another machine"}
]}
```

A placement on a folder covers what is under it. This is how a changed engine file is kept and how an instance file gets another home. A placement also settles a file that matches no rule, such as a file in a folder of your own under the domain folder: name the file or a folder above it, with a destination or with `leave` and a reason, and the plan holds it as placed or as left. The apply and the check read the same placements, so a placed file is copied and checked and a left one is reported as left. An own settings entry is left by its text, as the dry run prints it. A destination inside the engine folder or outside the new folder is refused, and so is a destination in a `may-sync` workspace for a file that comes from a `never-leaves` workspace. Each accepted placement is listed apart, and each one into a `may-sync` workspace is flagged. Give the same placements to the apply and to the check.

### 4. Apply

Run the apply from a plain terminal, with no agent session open on the old folder and no night run due. A session writes its activity and usage records into the old folder as it works, so an apply started from inside one fails the fingerprint, and its copy is out of date at once.

```bash
node engine/{version}/mcp-server/dist/cli.js migrate-instance '{"from":"/path/to/old","dryRun":false}'
```

It writes only inside the new folder and never inside its engine folder. Files are copied one at a time with their modes and times, each checked against its source. Progress is printed per tree. The install is laid down last (the instance file, `config.json`, the `.gitignore` of an install, the launcher, the generated host files). A receipt file in the new folder says the run is unfinished until it ends, so a run that stopped can be started again: what is in place with the same content is skipped, and the run ends in the same tree.

The apply takes a fingerprint of the old folder (every file's path and content hash) before its first write and after its last, prints both and fails when they differ. It then runs the check.

### 5. Check

```bash
node engine/{version}/mcp-server/dist/cli.js migrate-instance '{"from":"/path/to/old","check":true}'
```

The check writes nothing. For each file of the old folder it says that the same content is at its destination, or that its content was carried into a named file (each learned convention section, each own settings entry, each settings key, each standing job), or that it was left behind with its reason. Anything else is a loss: the check names the file and what is missing and exits 1. Run `layers '{}'` and `engine-verify '{}'` from the new folder as well: nothing should be waiting and the engine folder should equal its record.

### 6. Stale paths

Plans, decisions, todos, summaries and journals are copied unchanged, and nothing else is rewritten: only the standing night jobs are, because the night would not run otherwise. A copied file can still name a path that resolved from the old folder and does not from the new one, such as the engine's command, a design system, template or tool that moved into a workspace, or a guide that now sits in the engine folder. The report lists those mentions line by line for the live files (memory, project files, own skills, the profile, the local instruction file), each with the path that resolves now, and only counts them by folder for records. Use the list to correct the live files in a session. Leave the records as they are.

The scan reads a mention of the old root in three spellings: its absolute path, its path from the home folder when the old root lies under it, and its path from the root. The absolute and home spellings are matched against the lived-at folder, so they are found also when `from` is a staging copy. When the new folder keeps its own name (`keepName`), every line of a live file that names the lived-at folder by its absolute or home path is listed, with the same path under the new folder or with the moved path when it moved, and the lines in records are counted with the others. Without `keepName` only paths that moved are listed. The scan reads files ending in `.md`, `.yaml`, `.yml`, `.json`, `.txt`, `.toml`, `.sh`, `.mjs`, `.cjs`, `.js`, `.ts`, `.py` and `.html`, so scripts are read too.

A mention is listed only when a session can act on it. The answer counts the others under `stale.notListed`, with four reasons: `resolvesInPlace` (the path resolves from the folder of the file that holds it or from the folder of its project, so it is not stale), `engineFileNotReleased` (it names an engine file the release does not hold), `pattern` (it holds a placeholder such as a brace pair or a star, so it is no path) and `wouldNotExist` (the path proposed would not exist after the apply). Nothing is listed with a proposal that would not exist.

### 7. The switch, in one sitting

The new folder is a copy taken at one moment. Run the apply and the switch in one sitting, with nothing written in the old folder in between. If the old folder did change, the check names the files, and the way forward is a new run into another empty folder, never an overwrite.

The apply ends with the switch as exact commands in order, which you run yourself: make the new folder a repository and commit it for the first time (if you want its history), rename the lived-at folder and give the new folder its name, create the scheduled task again from the output of `night-shift-install`, which now names the launcher, and commit in each workspace the files the migration added there. A workspace that is no repository gets `git init` before its add and commit. The command runs none of them.

The switch fits the two cases. When `from` is a staging copy, the renames and the later paths name the lived-at folder and never the copy, and the switch says that you may remove the copy once the check has passed. With `keepName` there is no rename: the scheduled task and the commits name the new folder, and the lines for going back say that nothing was renamed.

After the renames the switch has a step in words about an old registration of the MCP server. A host can keep a registration for the folder it was made in. If a host registered the server for the folder the instance lived in, remove that registration from inside that folder, then register the launcher of the install as the command reference describes. Registering and removing change the host's own configuration, so you run them, not an agent session.

### 8. Going back

Rename the two folders again, as the last lines of the switch say; with `keepName` nothing was renamed, so stop using the new folder. The old folder was never changed, so it works as it did. It stays as the archive of your instance, and the migration never cleans it.

## Moving an instance from before workspaces

An instance from before workspaces has neither `instance.yaml` nor `engine-manifest.yaml` at its root, and `migrate-instance` refuses such a root because it reads both files. The route is to bring the instance forward in a copy first and then move that copy. One command for the whole route does not exist yet, so each step is run by hand.

The old folder is never written by any step. The copy is yours to remove once the check of the last step has passed. A build needs the package registry, so step 3 needs the network.

1. **Copy the old folder in full, outside it.** `cp -a /path/to/old /path/to/copy` keeps the git folder and the files git ignores. Work only in the copy from here on.
2. **Lay the product at the release tag over the copy.** From a checkout of the product, `git archive {tag} | tar -x -C /path/to/copy`, with one `--exclude` for each file the manifest calls neutralized, so that the copy keeps its own content in them: `.claude/settings.json`, `.gitignore`, `domains/it/playbooks/SKILLS.md`, `mcp-server/config.json` and `domains/it/conventions.md`. Add `--exclude=.ai/setup-state.yaml` too: the setup state belongs to one install and is not taken. The files you keep carry what you added, and the product's new entries in them are copied over by hand afterwards.
3. **Install the packages and build the command in the copy.** `npm ci`, then `npm run build`, in `mcp-server/` of the copy. An agent runs both through `heavy-run`.
4. **Run the upgrade in the copy.** From the copy, `node mcp-server/dist/cli.js upgrade '{}'` shows the plan, and `upgrade '{"dryRun":false}'` applies it on your word. The upgrade runs the workspace migration, which turns the projects and the personal files into the workspace `main` (see the section on the first migration below). It leaves a note of what is left to you.
5. **Move the copy.** Prepare the new folder as step 1 of the section above says, then run `migrate-instance` from its engine folder with the copy as `from` and the old folder's path as `livedAt`:

```bash
node engine/{version}/mcp-server/dist/cli.js migrate-instance '{"from":"/path/to/copy","livedAt":"/path/to/old","report":"/path/to/report.json"}'
```

`livedAt` is the path the instance lived at, which is what its files name. The command reads the copy, never writes it, and uses `livedAt` to read mentions of the old folder in the files and to name the real folders in the switch. Read the dry run, place or leave paths, apply, check and switch as the steps of the section above say, giving `livedAt` to every run.

## The first migration: one workspace called main

Version 1.0.0 carries workspaces. An older install keeps its projects under `domains/it/projects/` and its personal files (profile, memory, decisions, growth, tasks, inbox, journal, reports) under `assistant/`. Migration `001-legacy-to-main` turns that into one workspace:

- It creates `workspaces/main` (boundary `never-leaves`, the default) with the same skeleton `workspace-init` writes, and creates `instance.yaml`.
- It moves every project and every personal file into it. A file in your legacy folder replaces the empty skeleton file of the same name; it never replaces a file you edited. Anything that would clash is listed as a conflict in the dry run, and the apply refuses before changing a single file.
- It rewrites root-relative mentions of the old paths (`domains/it/projects/...`, `assistant/memory/...` and the rest) inside the markdown and YAML files it moved, so the notes keep pointing at real files.
- It leaves operational data (activity log, metrics, graph index, night shift, annotations, dashboard) under `assistant/`.
- It does nothing in an instance that already has workspaces.

It never runs git. Each workspace is its own repository, and the instance repository ignores `/workspaces/`. After the migration:

```bash
git -C workspaces/main init
git -C workspaces/main add -A
git -C workspaces/main commit -m "Move projects and personal files here (upgrade 001)"
git add -A
git commit -m "Move projects and personal files into workspace main (upgrade 001)"
```

The second commit records the removal of the old locations and the new `instance.yaml` in the instance repository. Its history keeps the old copies. Check that `/workspaces/` is in `.gitignore` before the second `git add -A`; if it is not, the whole workspace lands in the instance repository.

If you want two spheres (say work and life) instead of one `main`, that is a one-off step of your own, not a migration: see the workspaces section of `docs/repo-mental-map.md`.

## Neutralized files: expected divergence

Some files hold both kinds of content. `.claude/settings.json` has the hooks every install needs and the allow paths of one person. `.gitignore`, `mcp-server/config.json` (the settings file only where the engine is the root) and `domains/it/conventions.md` (the Learned Conventions section) are the same. The manifest lists these as **neutralized**: the product ships a neutral version, and you keep your own.

So a merge can conflict on them, and `engine-drift` lists them under `expected` instead of counting them as drift. A difference there is normal. When a release changes a neutralized file, copy the change into your version by hand.

## Keep personal changes out of engine files

An edit to an engine file looks harmless and costs you later. The next merge conflicts on it, or silently takes the product's version, and `engine-drift` shows the edit as a fork. Put personal changes where the instance owns them:

- Your preferences and instructions for the agent: `CLAUDE.local.md` (ignored by git, loaded beside the rules), the profile and memory of your workspaces.
- What you learn from corrections: `workspaces/{ws}/conventions.md`, written by the self-improving loop. The engine's `domains/it/conventions.md` is the base and stays as shipped.
- Machine settings: `config.json` at the root, beside `instance.yaml`, which also records the name you chose where two workspaces hold the same skill, and `.claude/settings.local.json`. `gen-init-files` generates `.claude/settings.json` from the engine's template, so its hooks follow the engine version; it leaves a file that holds entries of your own as it is and lists them as waiting for the migration.
- Names and patterns the personal-data scan should refuse: `.ai/deny-list.yaml`.
- Where each frontend runs: `domains/it/.personal/launch-registry.yaml`.

When you do change an engine file, `engine-drift` will keep listing it. Each entry has three outcomes: send it upstream as a change to the product (best for a fix), move it into one of the places above (best for a preference), or undo it.

## Writing a migration

Engine developers add a migration under `mcp-server/src/upgrade/migrations/` with the next number (`002-...`) and list it in `index.ts` after the existing ones. It has an id, the version that introduces it, a description, a `plan` step that returns the file operations it would perform without writing, and an `apply` step. Rules: it must be safe to run twice, it must not use git, and it must refuse before writing when it would overwrite something it did not create. Add the notes for the version to `UPGRADE.md`, one `## x.y.z` section per version, and bump the version in `mcp-server/package.json`.
