---
name: upgrade
description: Take a product release into this instance. Tells a root that carries the engine from an install by what is on disk. For the first, checks the working tree is clean, shows the fetch and merge commands for the product remote and waits, reports engine drift, runs upgrade as a dry run, walks the upgrade notes, applies the migrations on the operator's word and ends with the commit message to use. For an install, gets the new version into its own engine folder, checks that folder, runs the dry run with the new version's command, walks the notes, applies on the operator's word, checks again and asks for a new session. Never commits, merges, pushes or removes an engine folder.
argument-hint: "[product ref, default product/next]"
classification: judgement
classification-reason: Reads the upgrade notes and the drift report with the operator and decides what a conflict, a personal engine edit or a migration plan means for this instance; the commands only report.
---

# Upgrade

You are walking the operator through taking a product release into their instance. The instance (projects, memory, configuration) stays theirs. `upgrade` handles what a copy or a merge cannot: the migrations that move or rewrite the instance's own files, and the version it records. How the engine (code, rules, playbooks, templates) arrives depends on the layout, which the first step finds out.

**You never commit, merge, push or rebase.** The operator runs every git command that changes history or the working tree (fetch is the one you may run yourself). You show each command, say what it does, and wait for the operator to say it is done. The checkpoint branch, the merge and the final commit are theirs. **In an install you also remove no engine folder**: the old one is left as it was, and removing it is the operator's.

## Input

`$ARGUMENTS` may name a product ref (a branch or tag). With none, the release is the `next` branch of the `product` remote.

## Process

### 0. Tell the two layouts apart

Look at what is on disk, not at what you were told:

- A folder named `mcp-server` at the root, beside `domains/`, means **a root that carries the engine**, as a checkout of the product does. The release arrives as a git merge. Follow the steps 1 to 9 below.
- No `mcp-server` at the root, an `instance.yaml` and a folder `engine/` that holds one folder per version (`engine/{version}/`), and a launcher `./duncan`, means **an install**. The release is a new engine folder and there is no merge. Follow the install route further down, from step I1, and none of the git steps.

If neither fits, say what you found and ask.

## Process for a root that carries the engine

The engine arrives as a git merge from the `product` remote.

### 1. Check the working tree is clean

Run `git status --porcelain` (read-only). If it prints anything, stop. Tell the operator what is uncommitted and ask them to commit or stash it first: an upgrade changes files, and a clean tree is what makes the checkpoint branch a full backup and the final diff readable. Do not continue until it is clean.

### 2. Check the product remote

Run `git remote -v`. If there is no remote named `product`, show the command and wait:

```bash
git remote add product {url of the product repository}
```

Ask for the url rather than guessing it.

### 3. Fetch and merge, by the operator

Show these and wait for the operator to run them and report the result:

```bash
git fetch product
git merge product/next
```

With a named ref in `$ARGUMENTS`, use it in the merge. If the merge stops on conflicts, help resolve them file by file with the operator, but they run the commit that ends the merge. How to choose:

- A file the engine manifest (`engine-manifest.yaml`) lists as **engine**: take the product's version. If the instance changed it on purpose, that is a drift question for step 5, not a reason to keep both.
- A file listed as **neutralized** (the product ships a neutral version, the instance keeps its own): keep the instance's version, then check whether the product added something new to it that the instance should copy by hand.
- Anything else: ask.

### 4. Rebuild

The merge brought new source. The commands run from `mcp-server/dist/`, so rebuild before using them, both steps through heavy-run (never bare):

```bash
node mcp-server/dist/cli.js heavy-run '{"command":["npm","ci"],"cwd":"mcp-server"}'
node mcp-server/dist/cli.js heavy-run '{"command":["npm","run","build"],"cwd":"mcp-server"}'
```

Skip `npm ci` when `mcp-server/package-lock.json` did not change in the merge.

### 5. Engine drift

```bash
node mcp-server/dist/cli.js engine-drift '{}'
```

Read `status` first. `unknown` means the product ref is not here (fetch step missed or no remote): say so and go back to step 2 or 3.

- `engine.changed`: engine files this instance edited. Right after a merge these are personal edits that survived it. For each, ask the operator which it is: an upstream change worth sending to the product (note it for them, do not push anything), a personal preference that should become an override in the instance's own files (the profile, the workspace rules, the init overrides under `domains/it/init-overrides/`), or an accident to undo. Do not undo anything without their word.
- `engine.missing`: engine files of the release this instance lacks. Usually a merge that was not finished.
- `expected`: neutralized files. A difference here is normal; list nothing to fix.

### 6. Dry run

```bash
node mcp-server/dist/cli.js upgrade '{}'
```

Read `status`:

- `current`: the version is recorded and nothing is pending. Report it and stop; skip to step 9.
- `refused`: the working tree is older than the recorded version. Quote the message and stop. The operator merges the newer release or switches branch.
- `pending`: show `recordedVersion` to `engineVersion`, then each pending migration with its `description` and its planned `operations` (group moves by folder; show every `conflict` and every `rewrite` count). A `conflict` blocks the apply: explain it and help the operator resolve it by hand, then run the dry run again.

A dry run writes nothing.

### 7. Walk the upgrade notes

`notes` holds the `UPGRADE.md` section of every version between the recorded one and the new one, oldest first. Go through them one version at a time, in plain words, and for each item that asks the operator to do or decide something, say what it is and ask whether it applies to this instance. Items a script cannot judge are the point of this step: do not skip any, and do not do them yourself without asking.

### 8. Keep a checkpoint, then apply

Show the `checkpoint` command from the report and wait for the operator to run it:

```bash
git branch checkpoint/before-upgrade-{version}
```

Then ask for their go-ahead to apply. Only on their clear yes:

```bash
node mcp-server/dist/cli.js upgrade '{"dryRun":false}'
```

Read the result:

- `applied`: list `changed` briefly (counts and folders, not every file) and go through `needsOperator` one item at a time. Those items are things only the operator can do, such as starting a repository for a new workspace or reviewing rewritten paths.
- `failed`: say which migration failed and why. Earlier migrations stay recorded and the version is not updated. Help fix the cause, then run the same command again: it continues at the failed migration. Never edit `instance.yaml` by hand to get past it.

### 9. Finish

Run the dry run once more. It should say `current`. Run `engine-drift` once more if step 5 found anything, and say what is left.

End with the commit for the operator to make, from the report's `commitMessage`:

```bash
git add -A
git commit -m "Upgrade to engine {version}"
```

Add the commits `needsOperator` asked for (for example the workspace repository's first commit). Remind them the checkpoint branch can be deleted once they are satisfied. Do not run any of it.

## Process for an install

The commands of an install run from the root. The upgrade is run with the command of the version being taken, from its own folder `engine/{version}/`, because the launcher starts the version `instance.yaml` records, which is still the old one. A root that is no repository has no checkpoint and no commit: the report names no git command, so you name none.

### I1. Get the new version into its own engine folder

The release is unpacked beside the one in use: from the release archive, or from the organisation's repository that mirrors it, as [`docs/guides/installing.md`](docs/guides/installing.md) describes. The folder must be named after the version it carries (`engine/{version}/`). Do not run `install-init`: the root is an install already. If the operator has not done this yet, show the steps of the guide and wait.

### I2. Check that folder

```bash
node engine/{version}/mcp-server/dist/cli.js engine-verify '{}'
```

Run from the new folder's own command, it checks the new folder against its release record and says `inUse: false`, since `instance.yaml` still records the old version. Read `equal`. Anything missing, changed or added: stop, name the files, and have the operator unpack the release again.

### I3. Dry run with the new version's command

```bash
node engine/{version}/mcp-server/dist/cli.js upgrade '{}'
```

Read `status`. `pending` shows the pending migrations with their planned operations. `refused` quotes a message: the command did not sit in `engine/{version}/` of this root or the folder is not named after its version, and nothing was written; have the operator put it right. `current` means the version is already recorded; if `newer` lists later versions unpacked, say so and give the command line it names. A dry run writes nothing.

### I4. Walk the notes and the lists with the operator

`notes` holds the section of every version between the recorded one and the new one: go through them one version at a time, as in step 7 above. `willWrite` says which root files the apply writes by itself: the init files and the launcher, the host settings and the command wrappers of each host. You run no `gen-init-files` and no `sync-wrappers`. `stale` lists the live files that still name an engine folder other than the one being taken, the old one and any older one, as `engine-paths` reads them: every file of the workspaces and the agent files of the operator's own, with the root's own files the engine reads, each with its lines and the path that resolves now, and `records` counts the mentions in plans, decisions and the like. Read the `stale` list with the operator, file by file. The upgrade lists them and writes none; where the list is not empty its answer gives `correctWith`, the command line of `engine-paths`, which you run after the apply (I6). Leave `records` as they are.

### I5. Apply on the operator's word

Ask for their go-ahead. Only on their clear yes:

```bash
node engine/{version}/mcp-server/dist/cli.js upgrade '{"dryRun":false}'
```

Read `status`. `applied`: the version is recorded and the root's files are written, so list `changed` briefly and `removedWrappers` if any, then go through `needsOperator`. `failed`: say which migration failed and why, as in step 8 above; no root file was written. Never edit `instance.yaml` by hand.

### I6. Check again through the launcher

```bash
./duncan engine-verify '{}'
./duncan upgrade '{}'
```

The launcher now starts the new version: `engine-verify` says `inUse: true` and `equal: true`, and `upgrade` says `current`.

If the apply listed `stale` files, run the dry run of `engine-paths` through the launcher and show it to the operator:

```bash
./duncan engine-paths '{}'
```

It lists each pointer with its file, line and the path it becomes, in a note one with no version, which the next release leaves right, names under `left` the ones whose target the new folder lacks, and writes nothing. Only on the operator's clear yes, apply it:

```bash
./duncan engine-paths '{"dryRun":false}'
```

It changes no record, no file of the root and no file of an engine folder. A second dry run lists nothing it can correct.

### I7. Tell the operator to start a new agent session

The host loads its hooks and init files when a session starts, so the current session still runs the old ones. Say that the old engine folder is left as it was and may be removed once `./duncan engine-paths '{}'` reports it free: its `folders` list names each engine folder that is not in use, and `free` is true when no live file names it. No command removes the folder, so the removal is theirs. Where the root is a repository, the report's git lines apply and the commit is theirs.

## Output

A short summary: the versions (recorded to new), what the merge brought, what drift remains, which migrations applied and what changed, what the operator still has to do, and the commit message to use.

## Rules

- Never commit, merge, push, rebase, reset or delete a branch. Show the command and wait. In an install, never remove an engine folder either.
- Never run `gen-init-files` or `sync-wrappers` after an upgrade of an install: the apply writes those files.
- Never run `upgrade` with `dryRun:false` without a clear yes in this conversation.
- Never print secrets. If a conflict touches a file that holds credentials, say so and leave the file to the operator.
- Heavy jobs (install, build, test) go through `heavy-run`.
