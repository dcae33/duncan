import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const repoRoot = join(__dirname, "..", "..", "..");
const read = (...segments: string[]): string => readFileSync(join(repoRoot, ...segments), "utf-8");

const COMMANDS = ["release-build", "engine-verify", "install-init", "tools-install", "browser-check", "browser-install"];

describe("the release commands' documentation", () => {
  const tools = read("mcp-server", "TOOLS.md");
  const cli = read("mcp-server", "src", "cli.ts");
  const section = (name: string): string => {
    const start = tools.indexOf(`## ${name}\n`);
    return start === -1 ? "" : tools.slice(start, tools.indexOf("\n## ", start + 1));
  };
  const helpOf = (command: string): string => cli.match(new RegExp(`^ {2}${command} .*$`, "m"))?.[0] ?? "";

  it.each(COMMANDS)("%s is in the CLI help, in the handler table and in TOOLS.md", (command) => {
    expect(helpOf(command)).not.toBe("");
    expect(cli).toContain(`"${command}": `);
    expect(section(command).length).toBeGreaterThan(0);
  });

  it("documents what install-init writes, its refusals and that it writes nothing in the engine folder and runs no git", () => {
    const install = section("install-init");
    for (const phrase of ["`instance.yaml`", "`config.json`", "`.gitignore`", "`.ai/setup-state.yaml`", "the launcher `duncan`", "`kept`", "`gitInit`", "already holds an `instance.yaml` or an `mcp-server` folder", "nothing inside the engine folder", "runs no git"]) {
      expect(install).toContain(phrase);
    }
    for (const phrase of ["nothing inside the engine folder", "runs no git", "git command"]) expect(helpOf("install-init")).toContain(phrase);
  });

  it("documents engine-verify as read-only, with its exit codes and the case of a root that holds the engine", () => {
    const verify = section("engine-verify");
    for (const phrase of ["**Read-only.**", "`release.yaml`", "`missing`", "`changed`", "`added`", "nothing to compare with", "Exit 0", "1 when it does not"]) expect(verify).toContain(phrase);
    expect(helpOf("engine-verify")).toContain("read-only");
  });

  it("documents release-build's fields, every gate, that it never writes git and that it needs the registry", () => {
    const build = section("release-build");
    for (const field of ["`target`", "`tree`", "`dryRun`", "`trial`", "`workDir`", "`walk`", "`keep`"]) expect(build).toContain(field);
    for (const gate of ["**tree**", "**export**", "**scan**", "**install**", "**build**", "**suite**", "**stage**", "**archive**", "**walk**"]) expect(build).toContain(gate);
    const guide = read("docs", "guides", "releasing.md");
    for (const phrase of ["- **walk**:", "### Walk an archive by hand", "walk the archive on Windows too"]) expect(guide).toContain(phrase);
    expect(`${build}${guide}`).not.toMatch(/smoke/i);
    for (const phrase of ["no tag, no commit, no push, no upload", "package registry", "`heavy-run`", "`publish`"]) expect(build).toContain(phrase);
    for (const phrase of ["never tags", "dry run", "trial", "package registry"]) expect(helpOf("release-build")).toContain(phrase);
  });

  it("documents the default dry run of the two installing commands, that nothing else starts them, and that browser-check only reads", () => {
    for (const command of ["tools-install", "browser-install"]) {
      expect(section(command)).toContain("The default is a dry run, and nothing else starts this command");
      expect(helpOf(command)).toContain("nothing else ever starts it");
    }
    expect(section("browser-check")).toContain("**Read-only.**");
    expect(helpOf("browser-check")).toContain("reads only");
    for (const phrase of ["`workspace`", "`add`", "`dryRun`", "`packageFile`", "`installed`", "`ignore`"]) expect(section("tools-install")).toContain(phrase);
    for (const phrase of ["`builds`", "`ready`", "`next`"]) expect(section("browser-check")).toContain(phrase);
    expect(section("browser-install")).toContain("`tools-install` line");
  });

  it("documents allowIn and the two owner files in the section of scan-personal", () => {
    const scan = section("scan-personal");
    for (const phrase of ["allowIn", "`LICENSE`", "`NOTICE`"]) expect(scan).toContain(phrase);
  });

  it("documents the release lines of workspaces, the launcher of the night's task and the launcher of gen-init-files", () => {
    expect(section("workspaces")).toContain("`release`");
    expect(section("night-shift-install")).toContain("bash -l '<root>/duncan' night");
    expect(tools).toMatch(/\| `gen-init-files` \|.*launcher `duncan`/);
  });
});

describe("the reference and the help of the 1.0.3 commands", () => {
  const tools = read("mcp-server", "TOOLS.md");
  const cli = read("mcp-server", "src", "cli.ts");
  const section = (name: string): string => {
    const start = tools.indexOf(`## ${name}\n`);
    return start === -1 ? "" : tools.slice(start, tools.indexOf("\n## ", start + 1));
  };
  const helpOf = (command: string): string => cli.match(new RegExp(`^ {2}${command} .*$`, "m"))?.[0] ?? "";

  it("holds an entry for next-tasks and an entry for sync-conv that describes its answer and keeps the pointer to /wrap-up", () => {
    const next = section("next-tasks");
    for (const phrase of ["`project`", "`milestone`", "`get_next_tasks`", "availableTasks", "allComplete", "`LEGACY_FORMAT`", "no plan for the milestone", "no tasks", "writes nothing"]) expect(next).toContain(phrase);
    const sync = section("sync-conv");
    for (const phrase of ["`sync_conventions`", "codebaseFingerprint", "currentConventions", "no folder in `codebases/`", "/wrap-up", "writes nothing"]) expect(sync).toContain(phrase);
    expect(sync).not.toContain("no standalone behavior");
  });

  it("names the launcher's word mcp and says how to register the server", () => {
    expect(tools).toContain("`mcp` hands over to the MCP server of that version");
    const registering = section("Registering the MCP server");
    for (const phrase of ["claude mcp add duncan -- /absolute/path/to/root/duncan mcp", "claude mcp remove duncan", "docs/guides/setup.md", "mcp-server/configs/"]) expect(registering).toContain(phrase);
  });

  it("no longer says a step is offered by MCP alone", () => {
    expect(tools).not.toMatch(/not exposed via CLI|exists as a CLI alias|Why MCP, not CLI|has no standalone behavior/);
    expect(tools).not.toMatch(/\| (See what to work on next|Audit codebase vs stored conventions) \| \*\*MCP/);
    expect(tools).toContain("| See what to work on next | CLI `next-tasks`");
  });

  it("holds the entry of engine-paths and names its command line in the entry of the upgrade", () => {
    const paths = section("engine-paths");
    for (const phrase of ["`dryRun`", "`status`", "`files`", "`left`", "`records`", "no record", "no generated file of the root", "no file of an engine folder", "A second run finds nothing"]) expect(paths).toContain(phrase);
    const upgrade = section("upgrade");
    for (const phrase of ["`correctWith`", "./duncan engine-paths '{}'"]) expect(upgrade).toContain(phrase);
  });

  it("lists next-tasks and engine-paths in the help and describes sync-conv as what it does", () => {
    expect(helpOf("next-tasks")).toContain("get_next_tasks");
    expect(helpOf("engine-paths")).toContain("dryRun");
    expect(helpOf("sync-conv")).toContain("sync_conventions");
    expect(helpOf("sync-conv")).not.toMatch(/Sync conventions \(/);
    expect(cli).toContain('"next-tasks": cmdNextTasks');
    expect(cli).toContain('"engine-paths": cmdEnginePaths');
  });
});

describe("the two readme files", () => {
  const product = read("README.md");
  const server = read("mcp-server", "README.md");

  it("say the command line covers every step and the MCP server is an optional second surface", () => {
    expect(product).toContain("`/plan-review` (a mandatory gate on every plan) → `next-tasks` → `claim-task`");
    for (const phrase of ["covers every step", "optional second surface", "`get_next_tasks` and `sync_conventions`"]) expect(product).toContain(phrase);
    for (const phrase of ["optional **MCP server**", "second surface", "`next-tasks`", "`sync-conv`", "each is also a command with the same answer"]) expect(server).toContain(phrase);
    expect(product).not.toContain("The `get_next_tasks` MCP tool returns");
    expect(server).not.toMatch(/is CLI-only|registers the two tools whose output/);
  });
});

describe("the getting started page, the surface matrix and the loading strategies guide", () => {
  const gettingStarted = read("docs", "getting-started.md");
  const matrix = read("docs", "guides", "surface-matrix.md");
  const loading = read("docs", "guides", "loading-strategies.md");

  it("say the command line covers every step and the MCP server is an optional second surface", () => {
    for (const text of [gettingStarted, matrix, loading]) {
      expect(text).toContain("next-tasks");
      expect(text).toMatch(/optional (second )?surface|optional MCP server/);
    }
    expect(gettingStarted).toContain("covers every step");
    expect(matrix).toContain("`/plan-review` → `next-tasks` → `claim-task`");
    expect(loading).toContain("node mcp-server/dist/cli.js next-tasks");
  });

  it("offer no step through MCP alone, and the matrix keeps its column of hosts that can use the server", () => {
    expect(gettingStarted).not.toContain("are exposed over MCP");
    expect(matrix).not.toMatch(/are also exposed as \*\*MCP tools\*\*|`\/plan-review` → `get_next_tasks`/);
    expect(loading).not.toMatch(/get_next_tasks \(MCP\) or by reading|MCP only where it earns/);
    expect(matrix).toContain("yes — `get_next_tasks`, `sync_conventions`");
    expect(matrix).toContain("server connects; Copilot itself does not call tools");
  });
});

describe("the installing and releasing guides", () => {
  const cli = read("mcp-server", "src", "cli.ts");
  const guides = ["installing.md", "releasing.md"].map((name) => ({ name, text: read("docs", "guides", name) }));

  it.each(guides)("$name names only commands that exist", ({ text }) => {
    const named = [...text.matchAll(/(?:cli\.js|\.\/duncan) ([a-z][a-z-]*)/g)].map((match) => match[1]);
    expect(named.length).toBeGreaterThan(0);
    for (const command of named) {
      expect({ command, inTable: cli.includes(`"${command}": `) }).toEqual({ command, inTable: true });
      expect({ command, inHelp: new RegExp(`^ {2}${command} `, "m").test(cli) }).toEqual({ command, inHelp: true });
    }
  });

  it("have the installing guide name install-init and engine-verify, and the releasing guide release-build with its dry run and trial", () => {
    const [installing, releasing] = guides.map((guide) => guide.text);
    for (const phrase of ["install-init", "engine-verify", "sha256sum -c", "the launcher"]) expect(installing.toLowerCase()).toContain(phrase.toLowerCase());
    for (const phrase of ["release-build", "dry run", "\"trial\":true", "gh release create", "one commit and one tag", "`git`, `tar` and a checksum tool"]) expect(releasing).toContain(phrase);
  });

  it("carry no em dash", () => {
    for (const guide of guides) expect(guide.text).not.toContain("—");
  });
});

describe("the guides that name the settings file", () => {
  it("say an install keeps its settings in config.json at its root", () => {
    expect(read("docs", "guides", "installing.md")).toContain("`config.json`: your settings. An install keeps them here, at its root.");
    expect(read("docs", "guides", "upgrading.md")).toContain("`mcp-server/config.json` (the settings file only where the engine is the root)");
    expect(read("domains", "it", "agent-rules.md")).toContain("an install sets its own in `config.json` at its root");
  });
});

describe("the upgrade playbook", () => {
  const playbook = read("domains", "it", "playbooks", "upgrade", "SKILL.md");

  it("tells the two layouts apart by what is on disk and keeps the route of a root that carries the engine", () => {
    for (const phrase of ["Tell the two layouts apart", "a root that carries the engine", "an install", "`mcp-server`", "`engine/`", "git merge", "### 1. Check the working tree is clean", "### 8. Keep a checkpoint, then apply", "### 9. Finish"]) {
      expect(playbook).toContain(phrase);
    }
  });

  it("names the install route's steps in order, and that the agent runs no generator and removes no engine folder", () => {
    const steps = [
      "### I1. Get the new version into its own engine folder",
      "### I2. Check that folder",
      "### I3. Dry run with the new version's command",
      "### I4. Walk the notes and the lists with the operator",
      "### I5. Apply on the operator's word",
      "### I6. Check again through the launcher",
      "### I7. Tell the operator to start a new agent session",
    ];
    const positions = steps.map((step) => playbook.indexOf(step));
    expect(positions.every((position) => position !== -1)).toBe(true);
    expect([...positions].sort((left, right) => left - right)).toEqual(positions);
    expect(playbook.indexOf("### 9. Finish")).toBeLessThan(positions[0]);
    for (const phrase of ["engine/{version}/mcp-server/dist/cli.js engine-verify", "engine/{version}/mcp-server/dist/cli.js upgrade", "`willWrite`", "`stale`", "You run no `gen-init-files` and no `sync-wrappers`", "remove no engine folder"]) {
      expect(playbook).toContain(phrase);
    }
  });

  it("names engine-paths: the upgrade lists and writes none, the dry run is shown and the apply waits for the operator's yes", () => {
    const route = playbook.slice(playbook.indexOf("### I4."));
    for (const phrase of ["`correctWith`", "`engine-paths`", "./duncan engine-paths '{}'", "./duncan engine-paths '{\"dryRun\":false}'", "Only on the operator's clear yes", "writes none"]) expect(route).toContain(phrase);
    expect(route).not.toContain("are still the operator's to correct");
    expect(route.indexOf("engine-paths '{}'")).toBeLessThan(route.indexOf("engine-paths '{\"dryRun\":false}'"));
  });

  it("describes both routes in its front matter description", () => {
    const description = playbook.match(/^description: (.*)$/m)?.[1] ?? "";
    for (const phrase of ["install", "engine folder", "working tree", "Never commits"]) expect(description).toContain(phrase);
  });
});

describe("the agent rules and the plan review playbook", () => {
  const rules = read("domains", "it", "agent-rules.md");
  const planReview = read("domains", "it", "playbooks", "plan-review", "SKILL.md");

  it("name the command next-tasks in the cycle and the next step, and neither gives the tool as the only way", () => {
    expect(rules).toContain("`/plan-review` (gate) → `next-tasks` → `claim-task`");
    expect(rules).not.toMatch(/→ `get_next_tasks`/);
    expect(planReview).toContain("`next-tasks` (command; the MCP tool `get_next_tasks` gives the same answer)");
    expect(planReview).not.toContain("`get_next_tasks` (MCP)");
  });

  it("say once, in the section for clients that cannot call MCP, that the command line covers every step and the server offers two as tools", () => {
    const section = rules.slice(rules.indexOf("## Fallback for non-MCP clients"));
    for (const phrase of ["covers every step of the workflow", "optional", "once registered", "`next-tasks` as `get_next_tasks`", "`sync-conv` as `sync_conventions`"]) expect(section).toContain(phrase);
    expect(rules.split("covers every step of the workflow")).toHaveLength(2);
  });
});

describe("the first-run tutorial", () => {
  const wiring = read("domains", "it", "playbooks", "start-here", "act-2-wire-up.md");
  const foundation = read("domains", "it", "playbooks", "start-here", "act-0-foundation.md");

  it("names, in the wiring act, the launcher's registration with the word mcp, the registration where the engine is the root, the removal and the setup guide", () => {
    expect(wiring).toContain("claude mcp add duncan -- /absolute/path/to/root/duncan mcp");
    expect(wiring).toContain("claude mcp add duncan -- node /absolute/path/to/root/mcp-server/dist/index.js");
    expect(wiring).toContain("claude mcp remove duncan");
    expect(wiring).toContain("docs/guides/setup.md");
    expect(wiring).toContain("mcp-server/configs/");
    for (const phrase of ["optional", "`next-tasks`", "`sync-conv`", "new session", "SessionStart hook"]) expect(wiring).toContain(phrase);
    expect(wiring).not.toMatch(/engine\/\d/);
  });

  it("says, in the foundation act, that an install is not built by hand and keeps the smoke check", () => {
    expect(foundation).toContain("An install arrives built");
    expect(foundation).toContain("pass this step over");
    expect(foundation).toContain("milestones '{\"project\":\"any\"}'");
  });
});

describe("the setup guide's section on the MCP server", () => {
  const setup = read("docs", "guides", "setup.md");
  const section = setup.slice(setup.indexOf("## 4. (Optional) Wire up MCP"), setup.indexOf("## 5. Verify MCP is connected"));
  const installCase = section.slice(section.indexOf("### In an install"), section.indexOf("### Where the engine is the root"));
  const rootCase = section.slice(section.indexOf("### Where the engine is the root"), section.indexOf("### Other hosts"));

  it("holds a registration and a removal for an install and for a root that carries the engine", () => {
    expect(installCase).toContain("claude mcp add duncan -- /absolute/path/to/root/duncan mcp");
    expect(installCase).toContain("claude mcp remove duncan");
    expect(installCase).toContain("holds across upgrades");
    expect(rootCase).toContain("claude mcp add duncan -- node /absolute/path/to/root/mcp-server/dist/index.js");
    expect(rootCase).toContain("claude mcp remove duncan");
    for (const text of [installCase, rootCase]) expect(text).toContain("new session");
  });

  it("names no path of the form engine/{version}/ in a registration and no settings file form that the host does not document", () => {
    for (const line of section.split("\n").filter((text) => text.includes("mcp add"))) expect(line).not.toMatch(/engine\/[\d{]/);
    expect(section).not.toContain("mcpServers");
    expect(section).not.toContain("settings.json");
  });

  it("carries no em dash", () => {
    expect(section).not.toContain("\u2014");
  });

  it("is matched by the installing guide's launcher section, which names the word mcp", () => {
    const installing = read("docs", "guides", "installing.md");
    const launcher = installing.slice(installing.indexOf("## The launcher"), installing.indexOf("## Check the engine folder"));
    expect(launcher).toContain("`mcp` alone");
    expect(launcher).toContain("MCP server");
  });
});

describe("the four host pages", () => {
  const pages: Record<string, { installForms: string[]; rootForms: string[]; removal: RegExp }> = {
    "claude-code.md": { installForms: ["claude mcp add duncan -- /absolute/path/to/root/duncan mcp"], rootForms: ["claude mcp add duncan -- node /absolute/path/to/root/mcp-server/dist/index.js"], removal: /claude mcp remove duncan/ },
    "cursor.md": { installForms: ['"command": "/absolute/path/to/root/duncan"', '"args": ["mcp"]'], rootForms: ['"args": ["/absolute/path/to/root/mcp-server/dist/index.js"]'], removal: /delete the `duncan` entry/ },
    "vscode.md": { installForms: ['"command": "/absolute/path/to/root/duncan"', '"args": ["mcp"]'], rootForms: ['"args": ["/absolute/path/to/root/mcp-server/dist/index.js"]'], removal: /delete the `duncan` entry/ },
    "generic-stdio.md": { installForms: ["/absolute/path/to/root/duncan mcp"], rootForms: ["node /absolute/path/to/root/mcp-server/dist/index.js"], removal: /delete the entry for this command/ },
  };

  for (const [file, page] of Object.entries(pages)) {
    it(`${file} gives a registration and a removal for an install and for a root that carries the engine, and the note on a new session`, () => {
      const text = read("mcp-server", "configs", file);
      const install = text.slice(text.indexOf("## In an install"), text.indexOf("## Where the engine is the root"));
      const root = text.slice(text.indexOf("## Where the engine is the root"));
      for (const form of page.installForms) expect(install).toContain(form);
      for (const form of page.rootForms) expect(root).toContain(form);
      expect(install).toMatch(page.removal);
      expect(root).toMatch(page.removal);
      expect(text).toMatch(/new (Claude Code )?(session|chat)|Restart Cursor/);
      expect(text).not.toMatch(/engine\/[\d{]/);
      expect(text).not.toContain("\u2014");
    });
  }

  it("closes with the command for the layout it speaks of", () => {
    for (const file of ["claude-code.md", "cursor.md", "vscode.md"]) {
      const text = read("mcp-server", "configs", file);
      expect(text).toContain("`./duncan <cmd> '<json>'` in an install");
      expect(text).toContain("`node mcp-server/dist/cli.js <cmd> '<json>'` where the engine is the root");
    }
  });
});

describe("the guides' route for an install", () => {
  const upgrading = read("docs", "guides", "upgrading.md");
  const installing = read("docs", "guides", "installing.md");
  const route = upgrading.slice(upgrading.indexOf("## Taking a release in an install"), upgrading.indexOf("## Moving an instance with the engine at its root into an install"));

  it("keeps each step of the section in order, with no hand step for the root's files", () => {
    const steps = [
      "1. **Get the new version into its own engine folder.**",
      "2. **Check that folder from its own command.**",
      "engine/{version}/mcp-server/dist/cli.js engine-verify '{}'",
      "`\"inUse\": false`",
      "3. **Run the dry run with the new version's own command.**",
      "engine/{version}/mcp-server/dist/cli.js upgrade '{}'",
      "(`notes`)",
      "(`willWrite`)",
      "(`stale`",
      "4. **Apply.**",
      "upgrade '{\"dryRun\":false}'",
      "writes the root's files itself",
      "`removedWrappers`",
      "5. **Check through the launcher, and start a new session.**",
      "`\"inUse\": true`",
      "Start a new agent session",
    ];
    const positions = steps.map((step) => route.indexOf(step));
    expect(steps.filter((_, index) => positions[index] === -1)).toEqual([]);
    expect([...positions].sort((left, right) => left - right)).toEqual(positions);
    expect(route).not.toContain("3. **Write the root's files again.**");
    expect(route).not.toMatch(/```bash\n\.\/duncan gen-init-files/);
  });

  it("gives the way back to the version before, the moved rules first", () => {
    const back = route.slice(route.indexOf("### Going back to the version before"), route.indexOf("### Two refusals"));
    const steps = ["1. From 1.0.16 to an earlier version, take every moved group of rules back first", "2. In `instance.yaml`", "gen-init-files '{}'", "sync-wrappers '{}'", "engine-paths '{}'", "engine-verify '{}'", "Start a new agent session", "undoes no migration"];
    const positions = steps.map((step) => back.indexOf(step));
    expect(positions).not.toContain(-1);
    expect([...positions].sort((left, right) => left - right)).toEqual(positions);
  });

  it("names engine-paths and what it leaves alone, and tells no one to correct the pointers by hand", () => {
    for (const phrase of ["`correctWith`", "`engine-paths`", "./duncan engine-paths '{}'", "./duncan engine-paths '{\"dryRun\":false}'", "on your word", "no record", "Records keep what they said"]) expect(route).toContain(phrase);
    expect(route).not.toContain("open each one and change the old path");
  });

  it("says when gen-init-files and sync-wrappers are still run, what the two refusals mean and what the old command answers", () => {
    for (const phrase of ["`gen-init-files` and `sync-wrappers` stay available", "does not sit in the root's engine folder", "not named after the version it carries", "`newer`", "the command line that runs its upgrade", "names no checkpoint and no commit"]) {
      expect(route).toContain(phrase);
    }
  });

  it("sends a later version from an organisation's repository through the check of its folder and on to the upgrading guide", () => {
    const last = installing.slice(installing.indexOf("## The engine folder is not a clone"));
    for (const phrase of ["engine-verify '{}'", "not the folder in use yet", "upgrading.md", "Taking a release in an install", "do not run `install-init`"]) expect(last.toLowerCase()).toContain(phrase.toLowerCase());
    expect(last).not.toContain("with steps 1 and 2");
  });

  it("names the generators in the launcher section only as what the upgrade now does itself", () => {
    const launcher = installing.slice(installing.indexOf("## The launcher"), installing.indexOf("## Check the engine folder"));
    expect(launcher).toContain("the upgrade to a later version writes them again itself");
    expect(launcher).not.toContain("`gen-init-files` and `sync-wrappers`");
  });

  it("carries no em dash", () => {
    expect(upgrading).not.toContain("\u2014");
    expect(installing).not.toContain("\u2014");
  });
});

describe("the readme's licence and author", () => {
  const readme = read("README.md");
  const authorName = read("NOTICE").split("\n")[1].replace(/^Copyright \d{4} /, "");
  const titled = (heading: string): string => {
    const start = readme.indexOf(`\n## ${heading}\n`);
    if (start === -1) return "";
    const end = readme.indexOf("\n## ", start + 1);
    return readme.slice(start + 1, end === -1 ? undefined : end);
  };
  const licence = titled("Licence and author");

  it("has the section and links it from the table of contents", () => {
    expect(licence.length).toBeGreaterThan(0);
    expect(readme).toContain("- [Licence and author](#licence-and-author)");
  });

  it("names the licence, links both files and says under which terms a contribution is taken", () => {
    expect(licence).toContain("Apache License 2.0");
    expect(licence).toContain("[`LICENSE`](LICENSE)");
    expect(licence).toContain("[`NOTICE`](NOTICE)");
    expect(licence).toMatch(/change you send to the project is taken under the same licence/);
    expect(licence).toContain("fifth section");
  });

  it("names the author as the notice file does, with the profile and the three project addresses", () => {
    expect(authorName.length).toBeGreaterThan(0);
    expect(licence).toContain(authorName);
    for (const address of ["https://github.com/dcae33", "https://github.com/dcae33/duncan", "https://github.com/dcae33/duncan/releases", "https://github.com/dcae33/duncan/issues"]) expect(licence).toContain(address);
    expect(licence).not.toMatch(/@/);
  });

  it("clones the product from its own address in the quick start, with no placeholder for it", () => {
    expect(readme).toContain("git clone https://github.com/dcae33/duncan.git duncan");
    expect(readme).not.toContain("<this-repo>");
  });

  it("names no version number in the section Version", () => {
    const version = titled("Version");
    expect(version.length).toBeGreaterThan(0);
    expect(version).not.toMatch(/\d+\.\d+/);
  });
});

describe("the guides' addresses", () => {
  const CLONE_ADDRESS = "https://github.com/dcae33/duncan.git";

  it.each([
    ["docs/getting-started.md", ["docs", "getting-started.md"], "<your-app-repo>"],
    ["docs/guides/setup.md", ["docs", "guides", "setup.md"], "<project-repo-url>"],
  ])("%s clones the product from the project's address and keeps the placeholder of the reader's own application", (_name, segments, placeholder) => {
    const guide = read(...segments);
    expect(guide).toContain(`git clone ${CLONE_ADDRESS} duncan`);
    expect(guide).not.toMatch(/git clone <(this-repo|repo-url)>/);
    expect(guide).toContain(`git clone ${placeholder}`);
  });

  it("names the releases page in the installing guide before its first step", () => {
    const guide = read("docs", "guides", "installing.md");
    const mention = guide.indexOf("https://github.com/dcae33/duncan/releases");
    expect(mention).toBeGreaterThan(-1);
    expect(mention).toBeLessThan(guide.indexOf("## 1. Check the archive"));
  });
});

describe("the agent rules on estimates", () => {
  const rules = read("domains", "it", "agent-rules.md");
  const start = rules.indexOf("\n## Effort, Timeline, and Corrections\n");
  const section = rules.slice(start + 1, rules.indexOf("\n## ", start + 1));

  it("gives no estimate: a figure is measured and names its record, or it is unknown", () => {
    expect(start).toBeGreaterThan(-1);
    expect(section).toContain("No estimates");
    expect(section).toContain("`unknown`");
    expect(section).toMatch(/recorded run of comparable work, and name the record/);
  });

  it("records what a run that spends model usage consumed, with the work", () => {
    expect(section).toMatch(/read what it consumed \(tokens, tool uses, the model, the tasks done\) and record it with the work/);
  });
});

describe("the agent rule on working tools", () => {
  const rules = read("domains", "it", "agent-rules.md");
  const rule = rules.split("\n").find((line) => line.startsWith("- **Working tools live in this workspace")) ?? "";

  it("keeps its date and the codebase half, and names the workspace's tools folder, package file, install commands and driver", () => {
    expect(rule).toContain("(operator-directed 2026-09-22)");
    expect(rule).toContain("A codebase gains no npm script, dependency or `scripts/` file for such a tool.");
    for (const phrase of ["`workspaces/{ws}/tools/`", "`workspaces/{ws}/package.json`", "`tools-install`", "`browser-install`", "`browser-check`", "`playwright-core`", "never names the engine folder or a version", "the operator's word"]) {
      expect(rule).toContain(phrase);
    }
  });

  it("no longer names the engine's package file or createRequire as the source of a tool's packages, nor a shared folder in the engine", () => {
    expect(rule).not.toMatch(/createRequire|mcp-server\/package\.json|domains\/it\/tools/);
  });
});

describe("the guide on workspace tools", () => {
  const guide = read("docs", "guides", "workspace-tools.md");

  it("has its five subjects under their own headings", () => {
    const headings = guide.split("\n").filter((line) => line.startsWith("## "));
    expect(headings).toEqual([
      "## Where a tool lives",
      "## How a tool gets a package",
      "## A browser",
      "## Behind a network that blocks the download",
      "## A tool written for the old rule",
    ]);
  });

  it("names the commands, the package file, the one driver and the old rule's change, and uses no em dash", () => {
    for (const phrase of ["`workspaces/{ws}/tools/`", "`workspaces/{ws}/package.json`", "tools-install", "browser-install", "browser-check", "`playwright-core`", "Drop the engine path", "already installed on the machine"]) {
      expect(guide).toContain(phrase);
    }
    expect(guide).not.toContain("—");
  });

  it("says any script in the workspace resolves its packages and that the two tools folders are the convention", () => {
    expect(guide).toContain("any script in the workspace finds `sample-kit` by its name alone");
    expect(guide).toContain("The two tools folders are the convention");
  });

  it("shows the lock file in the picture of a workspace and says it is tracked and why", () => {
    expect(guide).toContain("package-lock.json       the versions installed, tracked");
    expect(guide).toContain("Track it with the package file");
    expect(guide).toContain("bring back the same versions on another machine");
    expect(guide).toContain("the browser builds follow the driver's exact version");
  });

  it("says a tool may start a browser already on the machine on purpose and that browser-check speaks only for the driver's own builds", () => {
    expect(guide).toContain("start a browser already on the machine on purpose");
    expect(guide).toContain("`browser-check` speaks only for the driver's own builds");
  });

  it("says a tool built to be handed over alone may keep a package file of its own and what follows", () => {
    expect(guide).toContain("built to be handed over alone may keep a package file of its own");
    expect(guide).toContain("Node takes the nearest installed copy");
    expect(guide).toContain("`tools-install` does not manage that file");
  });

  it("says what the one supported driver means for a tool on another driver and for loading from a codebase's packages", () => {
    expect(guide).toContain("The one supported driver is the one these commands manage");
    expect(guide).toContain("A tool on another driver keeps working and is not managed");
    expect(guide).toContain("by a path from the tool to that codebase's packages and never by an absolute path");
    expect(guide).toContain("moves to the supported driver when it is next changed");
  });

  it("says a page that fades its content in is captured half transparent unless the capture waits or switches animations off", () => {
    expect(guide).toContain("A page that fades its content in is captured half transparent");
    expect(guide).toContain("wait for the fade to end, or switch the page's animations off");
  });

  it("gives the points for a tool written for the old rule: the package's name, the second load, comments and notes, the closing step and kept scripts", () => {
    expect(guide).toContain("Search for the package's name as well as for the engine's path");
    expect(guide).toContain("used the engine's loader for a second load");
    expect(guide).toContain("needs a loader of its own");
    expect(guide).toContain("Comments and notes for tool authors that describe the old rule are corrected too");
    expect(guide).toContain("Finish with a search for readers of whatever the old rule needed, and remove it");
    expect(guide).toContain("A script kept as a record beside milestone notes is left as it is");
  });

  it("is linked from the documents index with a note on its line", () => {
    expect(read("docs", "README.md")).toMatch(/workspace-tools\.md\s+# \S/);
  });

  it("is named in the upgrading guide's step that ends with a new session, with the sentence that an upgrade leaves tool packages alone", () => {
    const step = read("docs", "guides", "upgrading.md")
      .split("\n")
      .find((line) => line.includes("Start a new agent session")) ?? "";
    expect(step).toContain("Installed tool packages live in the workspace");
    expect(step).toContain("an upgrade does not touch them");
  });
});

describe("the reference on the upgrade of an install, engine-paths, tools-install and the registration", () => {
  const tools = read("mcp-server", "TOOLS.md");
  const cli = read("mcp-server", "src", "cli.ts");
  const section = (name: string): string => {
    const start = tools.indexOf(`## ${name}\n`);
    return start === -1 ? "" : tools.slice(start, tools.indexOf("\n## ", start + 1));
  };

  it("says in the upgrade which live files the stale list covers and that the old engine folder is removed once engine-paths reports it free", () => {
    const upgrade = section("upgrade");
    for (const phrase of ["every file of each mounted workspace", "agent files of your own", "`.claude/agents`", "`.gemini/agents`", "may be removed once `engine-paths` reports it free", "No command removes an engine folder"]) {
      expect(upgrade).toContain(phrase);
    }
  });

  it("says in engine-paths what it reads and corrects, the folders part of its answer and what free means", () => {
    const paths = section("engine-paths");
    for (const phrase of ["every file of each mounted workspace", "agent files of your own", "`folders`", "`free`", "A record never holds a folder", "no command removes an engine folder", "no generated file of the root"]) {
      expect(paths).toContain(phrase);
    }
    expect(paths).not.toContain("memory and top files");
  });

  it("says in the help line of engine-paths what it reads now", () => {
    const help = cli.match(/^ {2}engine-paths .*$/m)?.[0] ?? "";
    expect(help).toContain("every file of each workspace");
    expect(help).toContain("agent files");
    expect(help).not.toContain("memory and top files");
  });

  it("names the lock file in the two answers of tools-install and says the command never writes it", () => {
    const install = section("tools-install");
    expect(install).toContain("`lockFile`");
    expect(install).toContain("never writes or removes");
  });

  it("says in the registration section where an old registration lives and that the operator runs the commands", () => {
    const registering = section("Registering the MCP server");
    for (const phrase of ["keep a registration for the folder it was made in", "private to one user and one project", "under the project's absolute folder", "removed from inside that folder", "the operator runs them and an agent session does not"]) {
      expect(registering).toContain(phrase);
    }
  });

  it("says the release build removes its working folder however the run ends and keeps one it was given", () => {
    const build = section("release-build");
    expect(build).toContain("removed however the run ends");
    expect(build).toContain("a folder you give is never removed");
  });

  it("carries no em dash in the sections it touches", () => {
    for (const name of ["upgrade", "engine-paths", "tools-install", "Registering the MCP server"]) expect(section(name)).not.toContain("—");
  });
});

describe("the upgrading, installing and releasing guides and the upgrade playbook on what an upgrade covers", () => {
  const upgrading = read("docs", "guides", "upgrading.md");
  const installingGuide = read("docs", "guides", "installing.md");
  const releasing = read("docs", "guides", "releasing.md");
  const playbook = read("domains", "it", "playbooks", "upgrade", "SKILL.md");
  const route = upgrading.slice(upgrading.indexOf("## Taking a release in an install"), upgrading.indexOf("## Moving an instance with the engine at its root"));

  it("says the stale list is every live file of the workspaces and the operator's own agent files", () => {
    expect(route).toContain("`stale` covers every live file of the workspaces");
    expect(route).toContain("the agent files of your own under `.claude/agents` and `.gemini/agents`");
    expect(route).toContain("those same live files");
    expect(route).not.toContain("memory and top files");
  });

  it("says the checkpoint and the commit of an install's root cover one tracked line and that the apply never looks for the branch", () => {
    expect(route).toContain("cover one tracked line, the recorded version");
    expect(route).toContain("the engine folder, the workspaces and the generated host files are ignored by the root's repository");
    expect(route).toContain("The apply never looks for the checkpoint branch, since the upgrade runs no git");
  });

  it("says the old engine folder may be removed once engine-paths reports it free, in place of a sentence that nothing reads it", () => {
    expect(route).toContain("may be removed once `./duncan engine-paths '{}'` reports it free");
    expect(route).toContain("No command removes the folder");
    expect(route).not.toContain("nothing reads it any more");
  });

  it("says in the installing guide, in both places, that the night's dated records are ignored and the standing jobs file is tracked", () => {
    expect(installingGuide).toContain("the night shift's standing jobs file are not ignored");
    expect(installingGuide).toContain("`assistant/night-shift/nights/`, are ignored");
    expect(installingGuide).toContain("A repository keeps the history of `instance.yaml`, `config.json` and the night shift's standing jobs file");
    expect(installingGuide).toContain("The night's dated records are ignored and are not part of it");
    expect(installingGuide).not.toContain("and the night shift's records");
  });

  it("says in the releasing guide that a release which ends a rule names the kind of memory to review in its upgrade note", () => {
    expect(releasing).toContain("A release that ends a rule names in its upgrade note the kind of memory to review");
    expect(releasing).toContain("are removed however the run ends");
    expect(releasing).not.toContain("keeps the working folder");
  });

  it("gives the upgrade playbook the same condition on the old engine folder with the command's line, and the wider list", () => {
    expect(playbook).toContain("may be removed once `./duncan engine-paths '{}'` reports it free");
    expect(playbook).toContain("No command removes the folder, so the removal is theirs");
    expect(playbook).toContain("every file of the workspaces and the agent files of the operator's own");
    expect(playbook).not.toContain("removing it is theirs");
  });

  it("uses no em dash in the four documents", () => {
    for (const text of [upgrading, installingGuide, releasing, playbook]) expect(text).not.toContain("—");
  });
});

describe("version 1.0.6 and its notes", () => {
  const changelog = read("CHANGELOG.md");
  const upgrade = read("UPGRADE.md");
  const entry = (text: string, version: string): string => {
    const start = text.indexOf(`## ${version} (`);
    return text.slice(start, text.indexOf("\n## ", start + 1));
  };

  it("has a changelog entry that names livedAt, keepName and engine-paths and says what the release gives", () => {
    const section = entry(changelog, "1.0.6");
    for (const phrase of ["`livedAt`", "`keepName`", "`engine-paths`", "`lockFile`", "`/assistant/night-shift/nights/`", "may be removed once `engine-paths` reports it free", "however the run ends", "`.personal`"]) {
      expect(section).toContain(phrase);
    }
    expect(changelog.indexOf("## 1.0.6 (")).toBeLessThan(changelog.indexOf("## 1.0.5 ("));
    expect(section).not.toContain("—");
  });

  it("has an upgrade section that says nothing migrates, names the lock file and gives the ignore line for the nights in full", () => {
    const section = entry(upgrade, "1.0.6");
    for (const phrase of ["**Nothing to migrate.**", "may list live files it did not list before", "on your word", "removed only after `engine-paths` reports it free", "`package-lock.json`", "is tracked", "/assistant/night-shift/nights/", "Nights tracked earlier stay tracked until you untrack them"]) {
      expect(section).toContain(phrase);
    }
    expect(section).not.toContain("—");
  });

  it("adds to the 1.0.5 section that tools on the engine's driver stop until tools-install is applied and that a memory rule on the engine's package file is rewritten by hand", () => {
    const section = entry(upgrade, "1.0.5");
    expect(section).toContain("Tools that took the browser driver from the engine stop until `tools-install` is applied");
    expect(section).toContain("A memory rule that sends tools to the engine's package file is out of date");
    expect(section).toContain("rewrite the rule by hand");
  });

  it("holds no email address in the two notes", () => {
    expect(changelog + upgrade).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}/i);
  });
});

describe("version 1.0.7 and its notes", () => {
  const changelog = read("CHANGELOG.md");
  const upgrade = read("UPGRADE.md");
  const entry = (text: string, version: string): string => {
    const start = text.indexOf(`## ${version} (`);
    return text.slice(start, text.indexOf("\n## ", start + 1));
  };

  it("has a changelog entry above 1.0.6 that names the at sign, the shared scope and the two ignore lines", () => {
    const section = entry(changelog, "1.0.7");
    for (const phrase of ["behind an at sign", "`engine-paths`", "every engine folder other than the one being taken", "`/assistant/metrics/snapshots.jsonl`", "`/assistant/self-improving/reminder-uses.jsonl`"]) expect(section).toContain(phrase);
    expect(changelog.indexOf("## 1.0.7 (")).toBeLessThan(changelog.indexOf("## 1.0.6 ("));
    expect(section).not.toContain("—");
  });

  it("has an upgrade section that says nothing migrates and gives both ignore lines in full", () => {
    const section = entry(upgrade, "1.0.7");
    for (const phrase of ["**Nothing to migrate.**", "on your word", "behind an `@`", "/assistant/metrics/snapshots.jsonl", "/assistant/self-improving/reminder-uses.jsonl", "git rm --cached"]) expect(section).toContain(phrase);
    expect(section).not.toContain("—");
  });
});

describe("version 1.0.8 and its notes", () => {
  const changelog = read("CHANGELOG.md");
  const upgrade = read("UPGRADE.md");
  const tools = read("mcp-server", "TOOLS.md");
  const cli = read("mcp-server", "src", "cli.ts");
  const entry = (text: string, version: string): string => {
    const start = text.indexOf(`## ${version} (`);
    return text.slice(start, text.indexOf("\n## ", start + 1));
  };

  it("has a changelog entry above 1.0.7 that names the command, the page, the setting, serve and the two rules", () => {
    const section = entry(changelog, "1.0.8");
    for (const phrase of ["`what-changed`", "`assistant/what-changed/{project}/{name}/`", "`whatChangedEditor`", "`serve`", "`curl` and `wget`", "`/wrap-up`", "`/assistant/what-changed/`"]) expect(section).toContain(phrase);
    expect(changelog.indexOf("## 1.0.8 (")).toBeLessThan(changelog.indexOf("## 1.0.7 ("));
    expect(section).not.toContain("\u2014");
  });

  it("has an upgrade section that says nothing migrates, how to allow the two back and the ignore line", () => {
    const section = entry(upgrade, "1.0.8");
    for (const phrase of ["**Nothing to migrate.**", "`curl` and `wget` are no longer allowed unchecked", ".claude/settings.local.json", '"Bash(curl:*)"', '"Bash(wget:*)"', "/assistant/what-changed/"]) expect(section).toContain(phrase);
    expect(section).not.toContain("\u2014");
    expect(changelog + upgrade).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}/i);
  });

  it("finds the command in the help, the handler table and the reference", () => {
    expect(cli.match(/^ {2}what-changed .*$/m)?.[0]).toContain("assistant/what-changed/{project}/{name}/");
    expect(cli).toContain('"what-changed": cmdWhatChanged');
    const start = tools.indexOf("## what-changed\n");
    const section = tools.slice(start, tools.indexOf("\n## ", start + 1));
    for (const phrase of ["`project`", "`name`", "`title`", "`lead`", "`repositories`", "`stops`", "`leftOut`", "`details.problems`", "`record.json`", "`whatChangedEditor`", "`warnings`", "never tracked"]) expect(section).toContain(phrase);
    expect(tools).toContain("`whatChangedEditor`, `domain`");
    expect(tools).toContain("GET /what-changed/{project}/{name}");
  });
});

describe("version 1.0.9 and its notes", () => {
  const changelog = read("CHANGELOG.md");
  const upgrade = read("UPGRADE.md");
  const entry = (text: string, version: string): string => {
    const start = text.indexOf(`## ${version} (`);
    return text.slice(start, text.indexOf("\n## ", start + 1));
  };

  it("has a changelog entry above 1.0.8 that names the three places, the limit, the keeper, the night and the ignore line", () => {
    const section = entry(changelog, "1.0.9");
    for (const phrase of ["`models-setup`", "`models-status`", "`models-limit`", "`spending-limit.yaml`", "key keeper", "hold", "night shift under each sign-in", "notional only on the subscription", "`/assistant/models/`", "`docs/guides/model-setting.md`", "denials"]) expect(section).toContain(phrase);
    expect(changelog.indexOf("## 1.0.9 (")).toBeLessThan(changelog.indexOf("## 1.0.8 ("));
    expect(section).not.toContain("\u2014");
  });

  it("has an upgrade section that says nothing migrates and the subscription has nothing to do, with the ignore line and the denials in full", () => {
    const section = entry(upgrade, "1.0.9");
    for (const phrase of ["**Nothing to migrate.**", "keeps the subscription has nothing to do", "holds only what a release shipped", "is your own", '"Bash(*models-limit*)"', '"Edit(**/spending-limit.yaml)"', '"Write(**/assistant/models/**)"', "/assistant/models/"]) expect(section).toContain(phrase);
    expect(section).not.toContain("\u2014");
    expect(changelog + upgrade).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}/i);
  });

  it("dates both entries the day of the build", () => {
    expect(entry(changelog, "1.0.9")).toMatch(/^## 1\.0\.9 \(\d{4}-\d{2}-\d{2}\)/);
    expect(upgrade).toMatch(/^## 1\.0\.9 \(\d{4}-\d{2}-\d{2}\)$/m);
  });
});

describe("the version of the release", () => {
  const newest = (text: string): string => /^## (\d+\.\d+\.\d+) \(/m.exec(text)?.[1] ?? "";

  it("is the same in the package file, the two version fields of the lock file and the newest entries of the changelog and the upgrade notes", () => {
    const { version } = JSON.parse(read("mcp-server", "package.json")) as { version: string };
    const lock = JSON.parse(read("mcp-server", "package-lock.json"));
    expect(version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(lock.version).toBe(version);
    expect(lock.packages[""].version).toBe(version);
    expect(newest(read("CHANGELOG.md"))).toBe(version);
    expect(newest(read("UPGRADE.md"))).toBe(version);
  });

  it("dates the newest entries the same day", () => {
    const dated = (text: string): string => /^## \d+\.\d+\.\d+ \((\d{4}-\d{2}-\d{2})\)/m.exec(text)?.[1] ?? "";
    expect(dated(read("CHANGELOG.md"))).toBe(dated(read("UPGRADE.md")));
    expect(dated(read("CHANGELOG.md"))).not.toBe("");
  });
});

describe("version 1.0.10 and its notes", () => {
  const changelog = read("CHANGELOG.md");
  const upgrade = read("UPGRADE.md");
  const cli = read("mcp-server", "src", "cli.ts");
  const entry = (text: string, version: string): string => {
    const start = text.indexOf(`## ${version} (`);
    return text.slice(start, text.indexOf("\n## ", start + 1));
  };

  it("has a changelog entry above 1.0.9 that names the command, the map, the guide, what is remembered, the misses, the rule, the setting, the subscription and the ignore line", () => {
    const section = entry(changelog, "1.0.10");
    for (const phrase of ["`tests-for`", "`test-map.yaml`", "`docs/guides/targeted-tests.md`", "remembers what passed", "missed", "agent rules", "`withoutShipped`", "subscription keeps to its address", "page of another site", "`/assistant/tests/`", "`night-report`"]) expect(section).toContain(phrase);
    expect(changelog.indexOf("## 1.0.10 (")).toBeLessThan(changelog.indexOf("## 1.0.9 ("));
    expect(section).not.toContain("\u2014");
  });

  it("has an upgrade section that says nothing migrates and nothing has to be done, with the ignore line and the standing job", () => {
    const section = entry(upgrade, "1.0.10");
    for (const phrase of ["**Nothing to migrate.**", "**Nothing has to be done.**", "/assistant/tests/", "standing.yaml", "`withoutShipped`"]) expect(section).toContain(phrase);
    expect(upgrade.indexOf("## 1.0.10 (")).toBeLessThan(upgrade.indexOf("## 1.0.9 ("));
    expect(section).not.toContain("\u2014");
    expect(changelog + upgrade).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}/i);
  });

  it("calls a cost notional in the help of night-report only on the subscription", () => {
    const line = cli.match(/^ {2}night-report .*$/m)?.[0] ?? "";
    expect(line).toContain("notional only on the subscription");
    expect(line).not.toContain("notional cost");
  });
});

describe("the guide on secrets and checks and the reference of version 1.0.11", () => {
  const guide = read("docs", "guides", "secrets-and-checks.md");
  const tools = read("mcp-server", "TOOLS.md");
  const cli = read("mcp-server", "src", "cli.ts");
  const section = (name: string): string => {
    const start = tools.indexOf(`## ${name}\n`);
    return start === -1 ? "" : tools.slice(start, tools.indexOf("\n## ", start + 1));
  };

  it.each([
    ["the checks at the close of a task", "## Checks when a task closes"],
    ["the failure the change did not cause", "### A failure the change did not cause"],
    ["the checks at the close of a plan", "## Checks when a plan closes"],
    ["the hook that sends an agent back", "## Sent back by the host"],
    ["the files that hold secrets", "## Files that hold secrets"],
    ["the guard on shell commands", "### The guard on shell commands"],
    ["what the sandbox closes and what stays open", "## What the sandbox closes, and what stays open"],
  ])("the guide holds %s", (_name, heading) => {
    expect(guide).toContain(heading);
  });

  it("says the three routes the sandbox closes, and shows env-names", () => {
    const open = guide.slice(guide.indexOf("## What the sandbox closes, and what stays open"));
    for (const phrase of ["A script file that opens the secret itself", "A name the shell puts together", "A file reached through its folder"]) expect(open).toContain(phrase);
    expect(guide).toContain("env-names '{\"project\":\"shop\",\"file\":\"api/.env\"}'");
    expect(guide).toContain("`withoutShipped`");
    expect(guide).not.toContain("\u2014");
  });

  it("is not made of invented values or addresses of a person", () => {
    expect(guide).not.toMatch(/(password|token|secret)\s*[:=]\s*\S+/i);
  });

  it("has env-names in the help, the handler table and the reference, with what it refuses", () => {
    expect(cli.match(/^ {2}env-names .*$/m)?.[0]).toBeDefined();
    expect(cli).toContain('"env-names": ');
    const text = section("env-names");
    for (const phrase of ["never a value", "outside the project's codebase", "does not parse", "line numbers and never its text"]) expect(text).toContain(phrase);
  });

  it("describes the checks of update-status and complete, the known failures, the hook and the list in the reference", () => {
    const status = section("update-status");
    for (const phrase of ["**The checks of a close.**", "`checks.notStarted`", "`flaky`", "`broken-before`", "**Known failures.**", "known-failures.json", "exit 75"]) expect(status).toContain(phrase);
    const complete = section("complete");
    for (const phrase of ["**The whole suite at the close.**", "under `missed`", "`outcome: \"superseded\"`"]) expect(complete).toContain(phrase);
    const hook = section("The send-back hook");
    for (const phrase of ["`stop_hook_active`", "DUNCAN_STARTED_SESSION=1", "exits 2", "420 seconds", "never touched"]) expect(hook).toContain(phrase);
    const list = section("The list of secrets files");
    for (const phrase of ["`//**/.env`", "`~/.ssh/**`", "`withoutShipped`", "secrets-guard.sh", "a script file that opens the file itself"]) expect(list).toContain(phrase);
    expect(tools).not.toContain("env-names \u2014");
  });

  it("holds the list of the file names in the reference that the engine holds", () => {
    const list = section("The list of secrets files");
    for (const name of ["`.env`", "`.env.*`", "`*.pem`", "`id_ed25519`", "`.netrc`", "`.claude/remote`"]) expect(list).toContain(name);
  });
});

describe("version 1.0.11 and its notes", () => {
  const changelog = read("CHANGELOG.md");
  const upgrade = read("UPGRADE.md");
  const entry = (text: string, version: string): string => {
    const start = text.indexOf(`## ${version} (`);
    return text.slice(start, text.indexOf("\n## ", start + 1));
  };

  it("has a changelog entry above 1.0.10 that names the checks, the failure not caused, the whole suite, the hook, the list, the guard, the command, the one copy and the plain rules", () => {
    const section = entry(changelog, "1.0.11");
    for (const phrase of ["A task closes only when its tests pass", "`update-status`", "`checks`", "flaky", "broken before the task", "known-failures.json", "A plan closes only when the whole suite passes", "`complete`", "sent back", "once", "never touched", "`withoutShipped`", "A guard on shell commands", "`env-names`", "never a value", "loads `AGENTS.md`", "plain words", "`docs/guides/secrets-and-checks.md`", "a script that opens the file itself"]) expect(section).toContain(phrase);
    expect(changelog.indexOf("## 1.0.11 (")).toBeLessThan(changelog.indexOf("## 1.0.10 ("));
    expect(section).not.toContain("\u2014");
  });

  it("has an upgrade section that says what refuses, what is denied, the new hooks and command, and the line for a file of your own that loads AGENTS.md", () => {
    const section = entry(upgrade, "1.0.11");
    for (const phrase of ["**Nothing to migrate.**", "can now refuse", "exit", "`checks`", "`withoutShipped`", "`env-names`", "Two new hooks", "now loads `AGENTS.md`", "also loads `AGENTS.md`", "`CLAUDE.local.md`", "loads twice", "**Otherwise nothing has to be done.**"]) expect(section).toContain(phrase);
    expect(upgrade.indexOf("## 1.0.11 (")).toBeLessThan(upgrade.indexOf("## 1.0.10 ("));
    expect(section).not.toContain("\u2014");
    expect(changelog + upgrade).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}/i);
  });
});

describe("version 1.0.12 and its notes", () => {
  const changelog = read("CHANGELOG.md");
  const upgrade = read("UPGRADE.md");
  const entry = (text: string, version: string): string => {
    const start = text.indexOf(`## ${version} (`);
    return text.slice(start, text.indexOf("\n## ", start + 1));
  };

  it("has a changelog entry above 1.0.11 that names the sandbox, its parts and the three small fixes", () => {
    const section = entry(changelog, "1.0.12");
    for (const phrase of [
      "Sessions run in a sandbox",
      "bubblewrap",
      "Files of secrets read as empty",
      "No network but one door",
      "the key keeper",
      "the vendor's two hosts alone",
      "A short environment",
      "Duncan's hooks and heavy jobs work inside",
      "A session that is cut ends outright",
      "`sudo apt install bubblewrap`",
      "`model-sandbox`",
      "`session-sandbox.yaml`",
      "`sessions: open`",
      "does not endorse",
      "`ran`",
      "`models-status`",
      "`sandbox`",
      "`housekeeping` no longer lists a branch the remote holds as safe to delete",
      "name `heavy-run` in one line",
      "The question before a raise of the spending limit is short",
      "on a line of its own",
      "`docs/guides/sandbox.md`",
    ]) {
      expect(section).toContain(phrase);
    }
    expect(changelog.indexOf("## 1.0.12 (")).toBeLessThan(changelog.indexOf("## 1.0.11 ("));
    expect(section).not.toContain("—");
  });

  it("has an upgrade section that says what to install, how to check, what happens until then, the settings file of your own, the heavy jobs and the leftover folders", () => {
    const section = entry(upgrade, "1.0.12");
    for (const phrase of [
      "**Nothing to migrate.**",
      "sudo apt install bubblewrap",
      "0.8.0 or later",
      "models-status '{}'",
      "`can build the sandbox: bubblewrap`",
      "**Until bubblewrap is installed, no session starts.**",
      "`model-sandbox`",
      "`sessions: open`",
      "does not endorse",
      "`Edit(**/session-sandbox.yaml)`",
      "`Write(**/session-sandbox.yaml)`",
      "`Bash(*session-sandbox.yaml*)`",
      "holds entries of your own",
      "`.claude/settings.local.json`",
      "`gen-init-files`",
      "Let heavy jobs end before the first sandboxed session",
      "may go uncounted by that session for as long as it runs",
      "`duncan-session-` with no numbers after the name",
      "under `/var/tmp`",
      "remove them by hand",
      "`assistant/activity`",
      "no longer refreshes the graph index",
      "**Otherwise nothing has to be done.**",
    ]) {
      expect(section).toContain(phrase);
    }
    expect(upgrade.indexOf("## 1.0.12 (")).toBeLessThan(upgrade.indexOf("## 1.0.11 ("));
    expect(section).not.toContain("—");
    expect(section).not.toMatch(/\bP\d\.\d\b|\bFR-\d|\bSC-\d|\/home\//);
    expect(changelog + upgrade).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}/i);
  });
});

describe("version 1.0.16 and its notes", () => {
  const changelog = read("CHANGELOG.md");
  const upgrade = read("UPGRADE.md");
  const cli = read("mcp-server", "src", "cli.ts");
  const entry = (text: string): string => {
    const start = text.indexOf("## 1.0.16 (");
    return text.slice(start, text.indexOf("\n## ", start + 1));
  };

  it("has a changelog entry above 1.0.15 with a date, a summary line and the new and changed parts", () => {
    const section = entry(changelog);
    expect(section).toMatch(/^## 1\.0\.16 \(\d{4}-\d{2}-\d{2}\)\n\nYour rules are held by code where code can hold them, said at the step they speak of, and given whole to every session\.\n/);
    for (const heading of ["### New", "### Changes", "### Guides and reference"]) expect(section).toContain(heading);
    expect(changelog.indexOf("## 1.0.16 (")).toBeLessThan(changelog.indexOf("## 1.0.15 ("));
    expect(section).not.toContain("\u2014");
  });

  it("names what the four parts of the rules bring", () => {
    for (const phrase of [
      "one file at one of three levels",
      "`git-is-the-persons`",
      "`memory-needs-a-yes`",
      "It has no limit of characters",
      "`for: main-session`",
      "said at their step",
      "in your own words",
      "at `/rules`",
      "A slip in the conversation",
      "Git can check a commit message",
      "Every codebase has the way to the rules",
      "Signs that count only together",
      "`plain-writing`",
      "`textWork: text`",
      "Move the rules you have",
      "`SECURITY.md`",
    ])
      expect(entry(changelog)).toContain(phrase);
  });

  it("names only commands that exist, and the shipped rules by their names", () => {
    const both = `${entry(changelog)}\n${entry(upgrade)}`;
    const named = new Set([...both.matchAll(/`(rules-[a-z-]+|proposal-save|keep|release-build|gen-init-files)(?: '[^`]*)?`/g)].map((match) => match[1]));
    expect(named.size).toBeGreaterThanOrEqual(10);
    for (const command of named) expect({ command, inTable: cli.includes(`"${command}": `) }).toEqual({ command, inTable: true });
    for (const [, rule] of both.matchAll(/"rule":"([a-z-]+)"/g)) expect(read("domains", "it", "rules", `${rule}.md`)).toContain(`name: ${rule}`);
  });

  it("has an upgrade section that says what changes for a person", () => {
    const section = entry(upgrade);
    for (const phrase of [
      "**Nothing to migrate.**",
      "keep working as they are",
      "holds an entry of your own is left as it is",
      "**nothing holds the rules**",
      "the old settings start the old version's hook",
      "are refused to an agent",
      "`CLAUDE.local.md` and `.claude/settings.local.json`",
      "Git is told to leave them out",
      "the look at a turn's end",
      "reaches the other sessions at the next start of a session outside the console",
      "only when you ask for it and say yes",
      "An agent is refused that command, so you run it yourself",
    ])
      expect(section).toContain(phrase);
    expect(section).not.toContain("\u2014");
  });

  it("gives the steps in the order to act in, the settings first and the move last", () => {
    const section = entry(upgrade);
    const steps = ["1. **Read in the upgrade's report whether the settings file waits.**", "2. **If the root of your install is a repository,**", "/.ai/rules.md", "/assistant/rules/", "3. **Start a new agent session,**", "4. **Turn off what does not fit you,**", '"rule":"plain-writing"', '"rule":"plain-writing-commits"', '"rule":"plain-writing-guide"', "5. **Move your rules when you choose,**", "take every moved group back first"];
    const positions = steps.map((step) => section.indexOf(step));
    expect(steps.filter((_, index) => positions[index] === -1)).toEqual([]);
    expect([...positions].sort((left, right) => left - right)).toEqual(positions);
  });
});

describe("version 1.0.13 and its notes", () => {
  const changelog = read("CHANGELOG.md");
  const upgrade = read("UPGRADE.md");
  const entry = (text: string, version: string): string => {
    const start = text.indexOf(`## ${version} (`);
    return text.slice(start, text.indexOf("\n## ", start + 1));
  };

  it("has a changelog entry above 1.0.12 with a date, a summary line and the new, fixed and changed parts", () => {
    const section = entry(changelog, "1.0.13");
    expect(section).toMatch(/^## 1\.0\.13 \(\d{4}-\d{2}-\d{2}\)\n\nA change can be reviewed by a fresh session before a release, and the judgement of failing tests no longer speaks when it cannot know\.\n/);
    for (const heading of ["### New", "### Fixed", "### Changes", "### Guides and reference"]) expect(section).toContain(heading);
    expect(changelog.indexOf("## 1.0.13 (")).toBeLessThan(changelog.indexOf("## 1.0.12 ("));
    expect(section).not.toContain("—");
  });

  it("names the review, its plan, confirm value and record, the copy, the playbook, the field of the build and the guide", () => {
    const section = entry(changelog, "1.0.13");
    for (const phrase of ["`review-change`", "confirm value", "`assistant/reviews/{project}/`", "works in a copy", "`heavy-run`", "`/review-change`", "`review` field", "never stops a build", "`docs/guides/review.md`"]) expect(section).toContain(phrase);
  });

  it("names each fix in a person's words, and the two changes", () => {
    const section = entry(changelog, "1.0.13");
    for (const phrase of [
      "called flaky when you took the change back while a close ran",
      "called broken before the task when a hook had started the check",
      "each time a sub-agent paused",
      "every session Duncan started that could change nothing",
      "Known failures stayed on the list for good",
      "A whole run that passes clears the package's known failures and names them",
      "A close stays open when a file changes while it runs",
    ]) {
      expect(section).toContain(phrase);
    }
  });

  it("says in one line each that the first page follows its list, shows a last line as words and says when there is no pass, that the host's message is its own and what a second start says", () => {
    const section = entry(changelog, "1.0.15");
    for (const phrase of ["**The first page follows its list.**", "**A session's last line is shown as its words**", "**The first page says when this browser holds no pass,**", "**The host's own message is shown as the host's.**", "\"Sent by the host\"", "**A second start says how the first is used:**"]) {
      expect(section).toContain(phrase);
    }
    expect(section).not.toContain("\u2014");
    expect(changelog.match(/^## 1\.0\.15 \(/gm)).toHaveLength(1);
  });

  it("has an upgrade section with no migration, the one rewrite of the settings, the entry of your own waiting and the first whole run", () => {
    const section = entry(upgrade, "1.0.13");
    for (const phrase of [
      "**Nothing to migrate.**",
      "rewrites the generated settings file once more",
      "`Edit(**/assistant/reviews/**)`",
      "`Write(**/assistant/reviews/**)`",
      "holds an entry of your own is left as it is and listed as waiting, as since 1.0.12",
      "`.claude/settings.local.json`",
      "/assistant/reviews/",
      "first whole run of a project's suite after the upgrade to clear entries from its known failures",
      "That is intended",
    ]) {
      expect(section).toContain(phrase);
    }
    expect(upgrade.indexOf("## 1.0.13 (")).toBeLessThan(upgrade.indexOf("## 1.0.12 ("));
    expect(section).not.toContain("—");
    expect(section).not.toMatch(/\bP\d\.\d\b|\bFR-\d|\bSC-\d|\/home\//);
    expect(changelog + upgrade).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}/i);
  });
});

describe("version 1.0.15 and its notes", () => {
  const changelog = read("CHANGELOG.md");
  const upgrade = read("UPGRADE.md");
  const entry = (text: string, version: string): string => {
    const start = text.indexOf(`## ${version} (`);
    return text.slice(start, text.indexOf("\n## ", start + 1));
  };

  it("has a changelog entry above 1.0.14 with a date, a summary line and the new and changed parts", () => {
    const section = entry(changelog, "1.0.15");
    expect(section).toMatch(/^## 1\.0\.15 \(2026-12-15\)\n\nAn install on a machine that cannot build the sandbox is a trial of Duncan, and no setting runs a session outside the sandbox\.\n/);
    for (const heading of ["### New", "### Changes", "### Guides and reference"]) expect(section).toContain(heading);
    expect(changelog.indexOf("## 1.0.15 (")).toBeLessThan(changelog.indexOf("## 1.0.14 ("));
    expect(section).not.toContain("—");
  });

  it("names the trial, what it has and lacks, its sentence and where the install says it", () => {
    const section = entry(changelog, "1.0.15");
    for (const phrase of ["**A trial.**", "The machine alone decides", "A trial has the workflow", "It lacks everything Duncan starts by itself", "`This install is a trial of Duncan, since this machine cannot build the sandbox: <reason>. ...`", "`sandbox.install`", "`finding`", "one card in place of the form that starts a session"]) {
      expect(section).toContain(phrase);
    }
  });

  it("names what changed: the setting removed and named while it is there, the three lines, the review, the night's report, the rules and the guides", () => {
    const section = entry(changelog, "1.0.15");
    for (const phrase of ["**The setting that ran sessions open is removed.**", "`session-sandbox.yaml` at the root is no longer read", "nothing removes it", "no longer has the line `setting`", "lose the three lines that guarded that file", "A review on a trial is refused with the trial's sentence", "`This night's sessions ran open, so no model job of tonight was sandboxed.`", "looks for no way round", "`docs/guides/sandbox.md`", "`mcp-server/TOOLS.md`"]) {
      expect(section).toContain(phrase);
    }
  });

  it("has an upgrade section with no migration, the file no longer read, the three lines and the entry of your own, the status's line and how to make a trial full", () => {
    const section = entry(upgrade, "1.0.15");
    for (const phrase of [
      "**Nothing to migrate.**",
      "`session-sandbox.yaml` is no longer read",
      "now starts the sessions Duncan starts inside the sandbox, or, where the machine cannot build one, refuses them",
      "It may be removed, and nothing removes it.",
      "`Edit(**/session-sandbox.yaml)`",
      "`Write(**/session-sandbox.yaml)`",
      "`Bash(*session-sandbox.yaml*)`",
      "holds an entry of your own is left as it is and listed as waiting, as since 1.0.12",
      "`.claude/settings.local.json`",
      "no longer has the line `setting`",
      "`sandbox.finding`",
      "`sudo apt install bubblewrap`",
      "`models-status '{}'`, which then says `full`",
    ]) {
      expect(section).toContain(phrase);
    }
    expect(upgrade.indexOf("## 1.0.15 (")).toBeLessThan(upgrade.indexOf("## 1.0.14 ("));
    expect(section).not.toContain("—");
    expect(section).not.toMatch(/\bP\d\.\d\b|\bFR-\d|\bSC-\d|\/home\//);
  });
});

describe("version 1.0.14 and its notes", () => {
  const changelog = read("CHANGELOG.md");
  const upgrade = read("UPGRADE.md");
  const entry = (text: string, version: string): string => {
    const start = text.indexOf(`## ${version} (`);
    return text.slice(start, text.indexOf("\n## ", start + 1));
  };

  it("has a changelog entry above 1.0.13 with a date, a summary line and the new, fixed and changed parts", () => {
    const section = entry(changelog, "1.0.14");
    expect(section).toMatch(/^## 1\.0\.14 \(2026-12-15\)\n\nThe console starts, follows, answers and stops agent sessions from your browser\.\n/);
    for (const heading of ["### New", "### Fixed", "### Changes", "### Guides and reference"]) expect(section).toContain(heading);
    expect(changelog.indexOf("## 1.0.14 (")).toBeLessThan(changelog.indexOf("## 1.0.13 ("));
    expect(section).not.toContain("—");
  });

  it("names the sessions, the host, the link and the pass, what a session may write, the buttons, the queue, the interrupted session, the desk sessions and the cost", () => {
    const section = entry(changelog, "1.0.14");
    for (const phrase of ["starts agent sessions", "One host per install", "A link and a pass make a browser yours", "What a session of the host may write", "Approvals and questions are buttons", "no button that allows always", "At most three sessions run at once", "interrupted", "Sessions opened elsewhere can be read", "What it costs is seen", "shown as text"]) {
      expect(section).toContain(phrase);
    }
  });

  it("names what changed: every write asks for the pass, the silent memory hook, the denials and the setting, and the one fix", () => {
    const section = entry(changelog, "1.0.14");
    for (const phrase of ["the link opens once", "every write of the console asks for both, so another server on the machine that is sent the cookie can do nothing with it", "does not start the host itself, since the link is for your eyes", "Every write of the console asks for the pass, the writes that existed before among them", "prints nothing when a conversation is continued", "`Edit(**/assistant/host/**)`", "`hostSessionsAtOnce`", "A name such as `constructor` is now an unknown command", "`docs/guides/host-sessions.md`"]) {
      expect(section).toContain(phrase);
    }
  });

  it("has an upgrade section with no migration, the settings denials and the entry of your own, a new session, the bookmark and the setting", () => {
    const section = entry(upgrade, "1.0.14");
    for (const phrase of [
      "**Nothing to migrate.**",
      "`Edit(**/assistant/host/**)`",
      "`Write(**/assistant/host/**)`",
      "holds an entry of your own is left as it is and listed as waiting, as since 1.0.12",
      "`.claude/settings.local.json`",
      "start a new session after the upgrade",
      "A page that sent a write from a bookmark is refused until you open the link",
      "The link opens once: a browser that lost its pass, or another browser, needs `serve` started again for a new link.",
      "start `serve` yourself in your own terminal",
      "`hostSessionsAtOnce`",
      "Without it the count is 3",
      "/assistant/host/",
    ]) {
      expect(section).toContain(phrase);
    }
    expect(upgrade.indexOf("## 1.0.14 (")).toBeLessThan(upgrade.indexOf("## 1.0.13 ("));
    expect(section).not.toContain("—");
    expect(section).not.toMatch(/\bP\d\.\d\b|\bFR-\d|\bSC-\d|\/home\//);
    expect(changelog + upgrade).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}/i);
  });
});

describe("version 1.0.19 and its notes", () => {
  const changelog = read("CHANGELOG.md");
  const upgrade = read("UPGRADE.md");
  const entry = (text: string): string => {
    const start = text.indexOf("## 1.0.19 (");
    return text.slice(start, text.indexOf("\n## ", start + 1));
  };
  const WRITE_LINES = ["`Write(**/spending-limit.yaml)`", "`Write(**/assistant/models/**)`", "`Write(**/assistant/reviews/**)`", "`Write(**/assistant/host/**)`"];

  it("has a changelog entry above 1.0.18 that names the command's new name and the four lines that went", () => {
    const section = entry(changelog);
    expect(section).toMatch(/^## 1\.0\.19 \(\d{4}-\d{2}-\d{2}\)\n\nA start of Claude Code without Duncan's two warnings\.\n/);
    for (const phrase of ["**`/steward` is now `/knowledge`.**", "`/knowledge {project} ask ...`", "`domains/it/playbooks/knowledge/SKILL.md`", "The steward keeps its name", "**The generated settings lose four denials that did nothing.**", "The `Edit` lines stay", ...WRITE_LINES]) {
      expect(section).toContain(phrase);
    }
    expect(changelog.indexOf("## 1.0.19 (")).toBeLessThan(changelog.indexOf("## 1.0.18 ("));
  });

  it("has an upgrade section: nothing to migrate, the command to say now, the settings written again, and the way back", () => {
    const section = entry(upgrade);
    for (const phrase of ["**Nothing to migrate.**", "**`/steward` became `/knowledge`.**", "is taken away", "**The upgrade rewrites the generated settings file once more.**", "**Start a new agent session,**", "**Say `/knowledge` where you said `/steward`,**", "**Going back to 1.0.18:**", ...WRITE_LINES]) {
      expect(section).toContain(phrase);
    }
    expect(upgrade.indexOf("## 1.0.19 (")).toBeLessThan(upgrade.indexOf("## 1.0.18 ("));
    expect(entry(changelog) + section).not.toContain("\u2014");
  });

  it("ships the command under its new name on every host and no longer under the old one", () => {
    for (const path of [[".claude", "skills", "knowledge", "SKILL.md"], [".gemini", "commands", "knowledge.toml"], [".cursor", "commands", "knowledge.md"], ["domains", "it", "playbooks", "knowledge", "SKILL.md"]]) {
      expect(existsSync(join(repoRoot, ...path))).toBe(true);
    }
    for (const path of [[".claude", "skills", "steward"], [".gemini", "commands", "steward.toml"], [".cursor", "commands", "steward.md"], ["domains", "it", "playbooks", "steward"]]) {
      expect(existsSync(join(repoRoot, ...path))).toBe(false);
    }
  });
});

describe("version 1.0.18 and its notes", () => {
  const changelog = read("CHANGELOG.md");
  const upgrade = read("UPGRADE.md");
  const entry = (text: string): string => {
    const start = text.indexOf("## 1.0.18 (");
    return text.slice(start, text.indexOf("\n## ", start + 1));
  };

  it("has a changelog entry above 1.0.17 with a summary line and the new and changed parts", () => {
    const section = entry(changelog);
    expect(section).toMatch(/^## 1\.0\.18 \(\d{4}-\d{2}-\d{2}\)\n\nWork is judged by its proof and not by its size\.\n/);
    for (const heading of ["### New", "### Changes", "### Guides and reference"]) expect(section).toContain(heading);
    expect(changelog.indexOf("## 1.0.18 (")).toBeLessThan(changelog.indexOf("## 1.0.17 ("));
  });

  it("says what a person notices: no hold for size, proofs refused, a longer close with its time, and the rules that went or changed", () => {
    const section = entry(changelog);
    for (const phrase of [
      "**A plan is no longer held back for its size.**",
      "**A proof that cannot fail is refused.**",
      "`npm test | tail -5`",
      "**A close takes longer.**",
      "8 to 9 seconds a task",
      "The rule that cut hard work into several plans is gone.",
      "now holds for work on screens",
      "`domains/it/control-posture.md`",
      "shows first, in a dry run, what it would change and where, and waits for your yes",
      "from 9,785 to 8,936 words",
      "`found-later`",
      "`reader`",
      "`docs/guides/working-by-proof.md`",
    ])
      expect(section).toContain(phrase);
  });

  it("has an upgrade section: nothing to migrate, plans from before need nothing, and the way back", () => {
    const section = entry(upgrade);
    for (const phrase of ["**Nothing to migrate.**", "Plans made before need nothing", "**A close takes longer:**", "**Start a new agent session,**", "**Going back to 1.0.17:**", "answer its looks first"]) {
      expect(section).toContain(phrase);
    }
    expect(upgrade.indexOf("## 1.0.18 (")).toBeLessThan(upgrade.indexOf("## 1.0.17 ("));
    expect(entry(changelog) + section).not.toContain("\u2014");
  });
});

describe("version 1.0.17 and its notes", () => {
  const changelog = read("CHANGELOG.md");
  const upgrade = read("UPGRADE.md");
  const entry = (text: string): string => {
    const start = text.indexOf("## 1.0.17 (");
    return text.slice(start, text.indexOf("\n## ", start + 1));
  };

  it("has a changelog entry above 1.0.16 that names what a rule can do now", () => {
    for (const phrase of ["`let-go`", "its words stay in the report", "`delete`", "`outside: true`", "stay free"]) expect(entry(changelog)).toContain(phrase);
    expect(changelog.indexOf("## 1.0.17 (")).toBeLessThan(changelog.indexOf("## 1.0.16 ("));
  });

  it("has an upgrade section that sends who skipped 1.0.16 to its notes, and says the way back", () => {
    for (const phrase of ["**Nothing to migrate.**", "read the notes of 1.0.16 below too", "**Start a new agent session,**", "**Going back to 1.0.16:**"]) expect(entry(upgrade)).toContain(phrase);
    expect(upgrade.indexOf("## 1.0.17 (")).toBeLessThan(upgrade.indexOf("## 1.0.16 ("));
    expect(entry(changelog) + entry(upgrade)).not.toContain("\u2014");
  });
});
