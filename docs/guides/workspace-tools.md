# Workspace tools

A workspace tool is a small script you or an agent keeps to capture, check or automate something: a screenshot of a page, a report built from a file, a check before a release. This guide says where such a tool lives, how it gets the packages it needs, how a browser is made ready, what to do when a network blocks the browser's download, and how to change a tool written for the old rule.

## Where a tool lives

A tool lives in a workspace and never in a codebase.

- A tool shared by the projects of a workspace goes under `workspaces/{ws}/tools/`.
- A tool of one project goes under `workspaces/{ws}/projects/{project}/tools/`.
- A codebase gains no script, no npm script and no dependency for a tool. A tool reaches the codebase by path.

An upgrade replaces the engine folder and nothing in a workspace, so a tool and its packages survive every upgrade.

## How a tool gets a package

The workspace has a package file of its own at its top, `workspaces/{ws}/package.json`. It is yours and it is tracked by the workspace's repository. Its `dependencies` list is what the tools of the workspace need. The packages are installed beside it, in `workspaces/{ws}/node_modules`, which the workspace's repository ignores.

```
workspaces/main/
  package.json            declares the packages
  package-lock.json       the versions installed, tracked
  .gitignore              holds the rule node_modules/
  node_modules/           installed by tools-install, never tracked
    sample-kit/
  tools/
    show-kit.js           a shared tool
  projects/
    billing/
      tools/
        check-orders.js   a tool of one project
```

Node looks for a package in the folders above a script, so any script in the workspace finds `sample-kit` by its name alone, wherever it sits. The two tools folders are the convention for where to keep them, not a requirement for loading. A tool is as small as this:

```js
const kit = require("sample-kit");
console.log(kit.greet());
```

Installing is one deliberate step, and its default is a dry run. First look at what it would do:

```
./duncan tools-install '{"workspace":"main","add":["sample-kit"]}'
```

The answer names the package file it would make, the packages it would add, the package manager's command line and the folder it runs in, and whether the ignore rule is in place. Nothing is written and nothing runs. When it is what you want, apply it:

```
./duncan tools-install '{"workspace":"main","add":["sample-kit"],"dryRun":false}'
```

The command makes the package file when there is none, makes sure of the ignore rule, runs the package manager once in the workspace and lists each declared package with its installed version. With no `add` it installs what the package file already declares, which is how a fresh machine gets its packages back. It needs the package registry the machine is set up for, and it is only ever run on your word: no hook, upgrade or night job starts it.

The package manager also writes a lock file beside the package file, `workspaces/{ws}/package-lock.json`. Track it with the package file. It is what makes `tools-install` with no package named bring back the same versions on another machine, and the browser builds follow the driver's exact version, so a different driver version means a different fetch. The dry run and the applied answer name the lock file and say whether it exists; the command never writes or removes it, the package manager does.

A tool built to be handed over alone may keep a package file of its own in its folder. Node takes the nearest installed copy of a package, so inside the workspace, where nothing is installed in the tool's folder, the tool runs on the workspace's copy. Outside it, the tool's own file is what installs its packages. `tools-install` does not manage that file: it reads and installs only the workspace's package file.

## A browser

The one supported browser driver is `playwright-core`. A tool that drives a browser declares it like any other package, and fetching its browser is a second step:

```
./duncan tools-install '{"workspace":"main","add":["playwright-core"],"dryRun":false}'
./duncan browser-install '{"workspace":"main"}'
./duncan browser-install '{"workspace":"main","dryRun":false}'
```

The first line installs the driver. The second is the dry run of the browser's install: it lists the builds and where they go. The third fetches them, by the driver's own installer, into the driver's own cache on the machine. The driver and its browser are fetched as a pair because each version of the driver asks for its own builds: a browser fetched for another version does not start, and a driver updated later wants a new fetch.

To ask whether a browser will start, without changing anything:

```
./duncan browser-check '{"workspace":"main"}'
```

It says whether the driver is installed and in which version, which builds that version needs and which of them are present, whether the driver is ready, and the command lines that make it ready.

The one supported driver is the one these commands manage. A tool on another driver keeps working and is not managed: the commands neither install nor check it. Such a tool may load a package that a codebase already declares for itself, by a path from the tool to that codebase's packages and never by an absolute path, which would break on another machine. It moves to the supported driver when it is next changed.

A page that fades its content in is captured half transparent when the capture runs while the fade is still going. Have the tool wait for the fade to end, or switch the page's animations off, before it captures.

## Behind a network that blocks the download

Some networks let the package registry through and block the browser's download. Then `browser-install` fails and says so in the installer's own words, and `browser-check` keeps reporting the driver's own builds as missing.

The driver can start a browser that is already installed on the machine when the tool names it, by the path of its program, in the call that launches the browser. The commands do not manage that browser and do not check it. If you take this way, the tool carries the path, and `browser-check` stays at not ready because it only looks at the builds the driver asks for. A tool may also start a browser already on the machine on purpose, with no network block at all. `browser-check` speaks only for the driver's own builds, so its answer says nothing about such a browser.

## A tool written for the old rule

Before 1.0.5 a tool took its packages from the engine's own package file, through a path into the engine folder. In an install that path does not exist after an upgrade, so the tool stops. To change it:

1. Declare the package: add it with `tools-install` and `add`, so it is in the workspace's package file.
2. Install it: apply `tools-install` with `dryRun` false.
3. Load it by name: replace the loading through the engine's path with a plain `require` or `import` of the package name.
4. Drop the engine path: no folder of the engine and no version stays in the tool.

Four more points come up when a workspace holds many tools:

- Search for the package's name as well as for the engine's path. Tools can reach the engine through one shared module, so only the module names the path and the tools that use it name nothing.
- A tool that used the engine's loader for a second load, a package it loads after the first, needs a loader of its own, since the engine's loader no longer serves it.
- Comments and notes for tool authors that describe the old rule are corrected too, so the next author does not copy the rule that ended.
- Finish with a search for readers of whatever the old rule needed, and remove it once nothing reads it.

A script kept as a record beside milestone notes is left as it is. It is changed like a tool only if someone wants to run it again.

A tool that drove a browser through the engine's copy of the driver also needs `browser-install`, since the engine no longer carries the driver.
