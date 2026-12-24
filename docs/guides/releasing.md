# Releasing

A maintainer turns a tagged commit of the product into a release archive, publishes it, and, where an organisation keeps its own repositories, mirrors it there. The build never tags, pushes or uploads. Every outward step is yours.

## 1. Set the version

The version lives in one place, `mcp-server/package.json`, and in the two version fields at the top of `mcp-server/package-lock.json`. Set it in both. Add the version's section to `CHANGELOG.md` and, when an install must do something at that version, to `UPGRADE.md`. A release that ends a rule names in its upgrade note the kind of memory to review, because a memory file that still states the ended rule reads as current. Commit.

## 2. Tag the commit

Put the tag `v` plus the version on that commit, for example `v1.0.0`. `release-build` refuses a commit that does not carry the tag of the version in `mcp-server/package.json`. It never creates the tag.

## 3. Build

`release-build` takes the product tree, a git checkout, and a target folder outside it. It reads the personal data deny list of the instance it runs in (`.ai/deny-list.yaml`), so run it from your instance and name the checkout with `tree`:

```bash
node mcp-server/dist/cli.js release-build '{"tree":"/path/to/product-checkout","target":"/path/to/release-folder"}'
```

When your instance is an install, its own engine is the release before this one, and the archive is laid out by the command that runs the build. So run the command built in the checkout, and point it at your instance, whose deny list it reads. Build the checkout first (`npm run build` in `mcp-server`), so that the command is the one being released:

```bash
DUNCAN_ROOT=/path/to/your-instance node /path/to/product-checkout/mcp-server/dist/cli.js release-build '{"tree":"/path/to/product-checkout","target":"/path/to/release-folder"}'
```

That is a dry run, the default. It lists the steps and what each would write, says whether the tree would be refused, and writes nothing. To build, add `"dryRun":false`.

To try the build on a tree that is not tagged or not clean, add `"trial":true` as well. The checks of the tag and the clean tree are skipped, the archive is named `duncan-{version}-trial.tar.gz`, and `release.yaml` says it is a trial. A trial is never published.

The build needs the package registry. Nothing it produces does.

### What each gate checks

Each step is a gate. A failure stops the build and names the step. The working folder the build made and the temporary install of the walk are removed however the run ends; a working folder you gave with `workDir` stays as it was.

- **tree**: no uncommitted change, and the current commit carries the tag of the version.
- **export**: the product tree is exported with `export-product`, which ends with the personal data scan. Any finding fails the build, naming the files and patterns.
- **install** and **build**: `npm ci` and `npm run build` in the working folder.
- **suite**: the exported tree's tests run as one heavy job through `heavy-run`, with capped workers. A failing test fails the build.
- **stage**: the built command and the production packages go in. The source with its tests, the compiler and test settings, and the development packages stay out. The production packages are read from the lock file.
- **archive**: `release.yaml` is written with the version, the commit, the lowest Node version, the suite's figures, the scan's result and the SHA-256 of every other file. The folder is packed with the system's `tar`, and a checksum file is written beside the archive. It holds no build time, so two builds of one commit list the same files with the same checksums.
- **walk**: the archive is used once as a newcomer would, in a temporary install with the network off where the system allows. It goes from `install-init` to a finished plan with the examples of the archive's own guide, does on the way what people do wrongly, and calls the hooks as the host does. Then `engine-verify` must find the engine folder unchanged. It starts no model. One wrong step stops the build, and so does a step that was not tried although this machine could have tried it. The answer names every one of them. Only a passing archive is copied into the target.

### Walk an archive by hand

```bash
node mcp-server/dist/cli.js release-build '{"walk":"/path/to/duncan-1.0.0.tar.gz"}'
```

This builds nothing. It walks that one archive, of this version or an older one, and gives each step with what was expected and what came. The exit code is 1 when a step is wrong. A step that this machine cannot try is named as not tried, and never as right.

Before you publish, walk the archive on Windows too where you have a machine at hand: the same command, with the Node of Windows and Git for Windows. The build does not wait for it, since it runs on one system only.

A fault that somebody finds in use becomes a step of the walk, so that the next release is asked about it.

### What a build leaves

A clean run leaves two files in the target, `duncan-{version}.tar.gz` and `duncan-{version}.tar.gz.sha256`, and changes nothing in the product tree. Its report ends with the commands to publish them.

The answer holds the version and the commit, the steps, the archive and its checksum file, the suite's figures, the scan's findings, what the walk found, the commands to publish and a review field. The review field says that no review is on record, or the time and model of the last review of the project whose codebase holds the tree, how many findings it had, how many of them were proven and how many shown, and whether the files of the tree are the ones it read; when they are not, it gives how many differ and the first five names. It is there in a dry run too. It never stops a build, and the record inside the archive does not hold it. How a review is asked for and what it leaves is in [`review.md`](review.md).

## 4. Publish on GitHub

The report prints these, for the real version and paths. Run them yourself:

```bash
git push origin v1.0.0
gh release create v1.0.0 duncan-1.0.0.tar.gz duncan-1.0.0.tar.gz.sha256 --title "Duncan 1.0.0" --generate-notes
```

The second command needs GitHub's `gh` tool. Without it, do the same on the website: push the tag, open the repository's Releases page, draft a new release on that tag, attach the two files and publish.

Always publish the checksum file with the archive. People installing check it first: see [`installing.md`](installing.md).

## 5. Mirror a release into an organisation's repository

An organisation that keeps its own repositories can hold a release as one commit and one tag. The person who does it needs the right to push to that repository, and a machine with `git`, `tar` and a checksum tool. The engine does not have to be installed there.

1. Download the archive and its checksum file from the release page into one folder, and check them:

   ```bash
   sha256sum -c duncan-1.0.0.tar.gz.sha256
   ```

2. Unpack the archive into a new folder:

   ```bash
   mkdir release
   tar -xzf duncan-1.0.0.tar.gz -C release
   ```

3. Clone the organisation's repository, and replace its content with the release. Keep only the `.git` folder:

   ```bash
   git clone {url of the organisation's repository} mirror
   find mirror -mindepth 1 -maxdepth 1 -not -name .git -exec rm -rf {} +
   cp -a release/. mirror/
   ```

4. Make one commit and one tag, and push both. The release carries built files that its own `.gitignore` ignores, so the add is forced. `release.yaml` names the commit the release was built from.

   ```bash
   cd mirror
   git add --force --all .
   git commit -m "Release 1.0.0"
   git tag v1.0.0
   git push origin HEAD v1.0.0
   ```

The mirror then holds exactly the release, one commit per version, and its tags match the tags of the product. People who install from the mirror follow the section on installing from an organisation's repository in [`installing.md`](installing.md). Who may mirror is the push right on that repository. Anything specific to one organisation, such as the name of its repository or its pipeline, belongs in that organisation's own notes, not here.
