---
name: verify
description: "Use after changing Duncan, before you call the change finished: use it as a person would and try to break it"
---

# Verify a change of Duncan

The tests show what somebody thought of. Now use the change.

1. Build (`npm run build` in `mcp-server`, through `heavy-run`) and make an install of your build outside this repository, as `CONTRIBUTING.md` shows under Set it up.
2. Do there what a person would do with your change, with the commands as the guides write them. Read each answer as somebody who does not know the code: does it say what happened and what to do next?
3. Try to break it: the wrong order, the same step twice, a name misspelled or in capitals, a stop halfway, a folder with a space in its name, a program that is missing. Nothing recorded before may be lost.
4. Have the archive walked. It goes a newcomer's way to a finished task, does wrong things on the way and calls the hooks, and starts no model:

   ```bash
   node mcp-server/dist/cli.js release-build '{"walk":"/path/to/duncan-{version}.tar.gz"}'
   ```

   `release-build` with `"trial":true` and `"dryRun":false` makes that archive from a tree that is not tagged. It runs the whole suite on the way and walks the archive itself, so do it once, at the end.

When you find a fault that the walk passes over, make it a step of the walk before you mend it, and see that step go wrong. The steps are in `mcp-server/src/release/walk-*.ts`.

A script cannot show what a model does with Duncan. When a hook, the start page or a command that agents use has changed, the release deserves one real session: a fresh install, one small task in plain words, and its record read afterwards. It costs usage, so ask the person first, with the model and the task named, and start it only on their yes.

Report what you ran, what it showed, and what you did not try and why. A step not tried is not a step that went right.
