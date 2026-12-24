# Testing what you changed

`tests-for` runs the tests that exercise a change and not the whole suite. It picks them, says why, runs them through the heavy-job runner and remembers what passed, so a second call with nothing changed runs none. This guide says what it does, how to read its answer, how to write the map of a project, when the whole suite runs anyway, what a miss is and what the command does not do.

## What it does

One command, for one project of a workspace:

```
node mcp-server/dist/cli.js tests-for '{"project":"shop"}'
```

It reads git in the project's codebase and changes nothing there. For each package of the codebase it works out which files changed, picks the tests that call for, and answers. With `"run":true` it then runs them. The tests are Jest's: a package that runs another test runner is named in the answer and nothing is picked, so name its tests by hand.

The change is what differs from the files as they were when their tests last passed through this command: staged, unstaged and new files, whatever commits lie in between. The first time, it is what differs from the last commit. Files that git ignores do not count, and neither do a new time of change or what is staged; the executable bit does. A call may name the files instead (`"files":["api/src/orders.ts"]`, from the project's codebases folder) or a commit (`"since":"<commit>"`, the files that differ from it now).

## How a test is picked

Each pick has its reasons, and a test picked for several is listed once:

| Reason | Meaning |
|---|---|
| `changed` | The test file itself changed. |
| `imports <file>` | The test reaches a changed file through imports, as Jest's own listing of related tests tells. |
| `names <file>` | The test's text names a changed file that nothing imports, such as a document or a template, by its path or by its file name. A name as common as `index` or `README` counts only with its folder. |
| `map line <n>` | A line of the project's map says so (below). |

A removed file is looked for as it was, by name.

## Reading an answer

```
{ "package": "shop/api", "status": "picked", "message": "3 of 120 test files",
  "picks": [ { "test": "src/__tests__/orders.test.ts", "reasons": ["imports src/orders.ts"] }, ... ],
  "noTestFound": ["docs/orders.md"],
  "command": "node .../cli.js heavy-run '{...}'" }
```

- `message` is how many of how many test files were picked.
- `noTestFound` lists the changed files no test was found for. They are named and never passed over, so look at each: a document may need no test, a source file may.
- `versionOnly` lists `package.json` or the lock file when only the version changed in it. That alone does not call for the whole suite.
- `command` is the heavy-run line that runs the picks, which is what `run` does for you.
- `status` is `picked`, `whole` (the whole suite, with its cause), `nothing-to-run` (a change no test was found for), `nothing-changed` (it says when the tests last passed), `unsupported` (another runner) or `again`.

With `run` the output of the runner passes through as heavy-run prints it, and the exit code is the tests'. A pass keeps the state of the files as they were read before the run, so a file you changed while the tests ran is tested the next time. A failure keeps the earlier state, so the same tests stay picked until they pass. The jobs run without the variables a host's hook and Duncan's own hooks add (`CLAUDE_PROJECT_DIR`, `DUNCAN_ROOT` and `DUNCAN_STARTED_SESSION`), whether a person, a close or a hook started them. A test that starts a hook entry or the built command therefore gets the same result from every door, and one that needs such a variable sets it itself. `"again":true` runs the picks of the last change once more. A call that names files or a commit never says that the change passed, because it did not test all of it.

## Writing a map

Imports are not all that connects a change to a test: a test may run a built command, read a document, or read a fixture by path. What no import shows is said once, in `test-map.yaml` in the project's folder of its workspace, which adds nothing to the project's own repository. Without a map the other sources still work.

An invented example for a project `shop` whose package is `codebases/shop/api`:

```yaml
repositories:
  - path: shop/api            # the package, below the codebases folder
    build: [npm, run, build]  # the command that builds, as a list of words
    from: ["src/**"]          # the files it builds from; the build runs before the tests when one is newer than the last build made here
    shared: ["src/config.ts"] # a change here calls for the whole suite
    lines:                    # when files like these change, run tests like those
      - changed: ["src/cli.ts"]
        tests: ["src/__tests__/*-cli.test.ts"]
      - changed: ["../docs/**", "templates/**"]
        tests: ["src/__tests__/docs.test.ts"]
```

Patterns are written from the package's folder, with `*` inside a folder, `**` across folders and `?` for one character. A file of the same repository outside the package is written with its path climbing out of it, as `../docs/**`. A wrong line is refused with its line number and field, and so is a package that does not exist or a `tests` pattern that matches no test file. Keep the map short and by folder, since test files are usually named after their area.

## When the whole suite runs

The command picks the whole suite when the map marks a changed file as `shared`, when the configuration of the tests or the packages changed (the Jest configuration, `package.json`, the lock file, `tsconfig`; a version changed alone does not count), when more than half of the test files are picked, or when you ask with `"all":true`. The answer says which. The whole suite also runs once when a plan that changes code closes, after every task is done, and every night, and a whole run is not repeated on files that have not changed since it passed, unless `again` is given too. Where the project's map says so, a plan's close leaves it to the night and the release (below).

Whichever way the whole suite ran, one pass is enough. A pass by `tests-for`, by `heavy-run` of the package's test script, by the hook at a turn's end or by the close of a task or a plan is written into one record, and `tests-for`, the hook and the closes read it. None of them runs the suite again on the same tree. The tree is the same when git lists the same files, each with the same content, the same target for a link and the same executable bit. When one byte differs, the tests run.

A whole run in which a test failed is not written, also when the failure is judged not to be the change's. The turn or the task may then end well, and the next close still runs the suite.

A task whose work changed nothing in the repositories since its claim closes on its verify, without tests. Git settings that turn line ends or hide the executable bit take this away, since git then cannot tell that nothing changed.

### Two lines of the map that say what runs when

Both are optional, and both stand beside `path` in a repository's entry:

```yaml
repositories:
  - path: shop/api
    wholeSuite: at-night-and-release   # a plan's end runs the tests of its change, not the whole suite
    secondProof: every-task            # every task's proof is run a second time on the code from before
```

With `wholeSuite`, closing a plan runs the tests of everything changed since its first claim, then the commands of its Done When and its invariants, and says when the whole suite last passed and whether that was on these files. What you give up: a test that only the whole suite would fail is found the next night or at the release, not at the plan's end. Set it only where one of the two really runs. Without the line the plan's end runs the whole suite. A plan claimed before the line was there runs it too, and says why.

A release built with `release-build` runs the whole suite always.

### Working copies

A git worktree of a repository under `codebases/{project}` is that project's work too, wherever it lies. A close, the state kept at a claim and the hook at a turn's end read the worktree that the plan's tasks name in their files. `tests-for` reads those of the tasks in progress, or the one you give as `folder`. A pass belongs to the content of the files, so it stands in every copy with the same content; what was built is remembered for each folder.

### The night

A night job that runs `tests-for` with `all` and `run` takes the checkout and every worktree whose files have no remembered whole pass, the newest work first, inside the job's time. Its report says which it tested and which it left; a worktree with no installed modules is left. Where the package has a script `test:types`, it runs too. A failed run is named at the start of each session until a whole run there passes, or you say it is seen: `tests-for` with `"seen":true`.

## The gate

Before you hand work over, run the whole suite once, with one command:

```
node mcp-server/dist/cli.js tests-for '{"project":"shop","all":true,"run":true}'
```

Then change nothing. The close of the plan reads the pass and does not run the suite again, and the same command without `run` answers `nothing-changed`.

`heavy-run` of the test script writes the same record when it can be sure of what passed, and prints a line that says so or why not. Still prefer `tests-for` here: it builds first where the build is due, while `heavy-run` runs the tests on the build that is there and then does not remember them; and it does not run again what already stands, while `heavy-run` always runs what it is given.

## A miss

A miss is a test that fails in a whole run and that no pick since the last whole run that passed had chosen. The command names it in its answer with the files that had changed, and the night's morning report shows it under the tests job. Read it as a missing line: add one to the map for what changed, where the line is right in general and not only for that day, and the next change of that kind picks the test.

## What it does not do

- It does not start a model, and does not change a file of the project.
- It does not replace the whole suite at night, nor when a plan closes unless the map says the night and the release run it.
- It does not know a test that only a runtime fact connects to a change, such as a test that depends on the date or on another test's data: a miss shows those.
- It does not run another runner than Jest.
- It does not decide that a document or a template needs a test; it says that none was found.
