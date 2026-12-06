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

Node looks for a package in the folders above a script, so both tools find `sample-kit` by its name alone. A tool is as small as this:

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

## Behind a network that blocks the download

Some networks let the package registry through and block the browser's download. Then `browser-install` fails and says so in the installer's own words, and `browser-check` keeps reporting the driver's own builds as missing.

The driver can start a browser that is already installed on the machine when the tool names it, by the path of its program, in the call that launches the browser. The commands do not manage that browser and do not check it. If you take this way, the tool carries the path, and `browser-check` stays at not ready because it only looks at the builds the driver asks for.

## A tool written for the old rule

Before 1.0.5 a tool took its packages from the engine's own package file, through a path into the engine folder. In an install that path does not exist after an upgrade, so the tool stops. To change it:

1. Declare the package: add it with `tools-install` and `add`, so it is in the workspace's package file.
2. Install it: apply `tools-install` with `dryRun` false.
3. Load it by name: replace the loading through the engine's path with a plain `require` or `import` of the package name.
4. Drop the engine path: no folder of the engine and no version stays in the tool.

A tool that drove a browser through the engine's copy of the driver also needs `browser-install`, since the engine no longer carries the driver.
