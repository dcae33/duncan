import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { join } from "node:path";
import { builtCommand } from "./helpers/built-command";
import { installHooks } from "./helpers/hook-fixture";
import { lookAfter, noteBefore, runAfterLook } from "../rules/after";
import { decide } from "../rules/decide";
import { charactersOf, limitedFile, openItemsOf, overLines } from "../room/limits";

/** The three files of a project with the page keep within their size; a project without the page is as before. */

let root: string;
const projectDir = (name = "bakery"): string => join(root, "workspaces", "home", "projects", name);
const file = (name: string, project = "bakery"): string => join(projectDir(project), name);
const put = (name: string, content: string, project = "bakery"): void => writeFileSync(file(name, project), content);
const text = (length: number): string => "a".repeat(length);
const items = (count: number): string => Array.from({ length: count }, (_, at) => `- [ ] Order ${at}\n`).join("");

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "room-limits-"));
  writeFileSync(join(root, "instance.yaml"), "version: 1\ndefault: home\nworkspaces:\n  - name: home\n    path: workspaces/home\n");
  for (const name of ["bakery", "forge"]) mkdirSync(join(projectDir(name), "state"), { recursive: true });
  writeFileSync(join(root, "workspaces", "home", "workspace.yaml"), "name: home\nsphere: home\nboundary: never-leaves\n");
  put("now.md", "# Now\n");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const save = (tool: string, input: Record<string, unknown>) => decide({ tool, input, cwd: root, session: "session-1" }, [], { rootDir: root, settings: { off: [] } as never }).decision;
const write = (path: string, content: string) => save("Write", { file_path: path, content });

describe("the size of the three files", () => {
  it.each([
    ["now.md", 6000],
    ["todos.md", 12000],
    ["summary.md", 20000],
  ])("lets %s be exactly %i characters and refuses one more", (name, limit) => {
    expect(write(file(name), text(limit)).decision).toBe("allow");
    expect(write(file(name), text(limit - 1)).decision).toBe("allow");
    expect(write(file(name), text(limit + 1)).decision).toBe("deny");
  });

  it("refuses with the file, the size, the limit, the two ways out and what to do with the save", () => {
    const decision = write(file("todos.md"), text(12003));
    const reason = decision.decision === "deny" ? decision.reason : "";
    for (const word of ["workspaces/home/projects/bakery/todos.md", "12003 characters", "12000", "not bytes", "history-move", "later.md", "read the file again and write it without what was moved", "Nothing was written"]) expect(reason).toContain(word);
  });

  it("says of an edit that the same save can be made again", () => {
    put("todos.md", "start\n");
    const decision = save("Edit", { file_path: file("todos.md"), old_string: "start", new_string: text(12001) });
    expect(decision.decision === "deny" && decision.reason).toContain("make the same save again");
  });

  it("counts what an edit adds though its old text is not found", () => {
    put("now.md", text(5999));
    expect(save("Edit", { file_path: file("now.md"), old_string: "b", new_string: "bbbbb" }).decision).toBe("deny");
  });

  it("takes the signs of a replacement in an edit's new text as they stand", () => {
    put("now.md", `${text(3000)}MARK`);
    expect(save("Edit", { file_path: file("now.md"), old_string: text(3000), new_string: "$&$&" }).decision).toBe("allow");
  });

  it("knows a project reached through a link", () => {
    symlinkSync(projectDir(), join(root, "short"));
    expect(write(join(root, "short", "todos.md"), text(12001)).decision).toBe("deny");
  });

  it("compares names without their case where the system is Windows", () => {
    const system = process.platform;
    const other = join(root, "workspaces", "Home", "projects", "bakery");
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, "now.md"), "x");
    Object.defineProperty(process, "platform", { value: "win32" });
    try {
      expect(write(file("Todos.md"), text(12001)).decision).toBe("deny");
      expect(write(join(other, "todos.md"), text(12001)).decision).toBe("deny");
    } finally {
      Object.defineProperty(process, "platform", { value: system });
    }
    expect(write(file("Todos.md"), text(12001)).decision).toBe("allow");
  });

  it("does not take a line with backticks on both sides for a fence", () => {
    expect(openItemsOf("```npm x```\n- [ ] a\n- [ ] b\n````\n- [ ] in fence\n````\n")).toBe(2);
  });

  it("allows fifty open items and refuses the one after, whatever the length", () => {
    expect(write(file("todos.md"), items(50)).decision).toBe("allow");
    const decision = write(file("todos.md"), items(51));
    expect(decision.decision === "deny" && decision.reason).toContain("51 open items");
  });

  it("lets a save that makes the file smaller pass, though it is still too large", () => {
    put("todos.md", text(30000));
    expect(write(file("todos.md"), text(29999)).decision).toBe("allow");
    expect(save("Edit", { file_path: file("todos.md"), old_string: "aaaa", new_string: "a" }).decision).toBe("allow");
    expect(write(file("todos.md"), text(30000)).decision).toBe("allow");
    expect(write(file("todos.md"), text(30001)).decision).toBe("deny");
    put("todos.md", items(60));
    expect(save("Edit", { file_path: file("todos.md"), old_string: "- [ ] Order 3\n", new_string: "- [x] Order 3\n" }).decision).toBe("allow");
    expect(write(file("todos.md"), `${items(60)}- [ ] One more\n`).decision).toBe("deny");
  });

  it("lets a shorter save pass though it holds more open items than before", () => {
    put("todos.md", `${items(55)}${text(2000)}`);
    expect(write(file("todos.md"), items(56)).decision).toBe("allow");
  });

  it("measures an edit and several edits on the file as they would leave it", () => {
    put("now.md", `start ${text(5990)}`);
    expect(save("Edit", { file_path: file("now.md"), old_string: "start", new_string: "start and then more words" }).decision).toBe("deny");
    expect(save("Edit", { file_path: file("now.md"), old_string: "start", new_string: "begin" }).decision).toBe("allow");
    expect(save("Edit", { file_path: file("now.md"), old_string: "a", new_string: "aa", replace_all: true }).decision).toBe("deny");
    expect(save("MultiEdit", { file_path: file("now.md"), edits: [{ old_string: "start", new_string: "s" }, { old_string: "s ", new_string: `s ${text(20)}` }] }).decision).toBe("deny");
  });

  it("counts characters as a person does: an accent, an emoji and a line end of two signs count once", () => {
    expect(charactersOf("é\u{1F35E}\r\nb")).toBe(4);
    expect(charactersOf("é")).toBe(1);
    expect(write(file("now.md"), "é".repeat(6000)).decision).toBe("allow");
  });

  it("counts open items of each list form and none inside a fence or ticked", () => {
    expect(openItemsOf("- [ ] a\r\n  * [ ] b\r+ [ ] c\n1. [ ] d\n- [x] e\n```\n- [ ] f\n```\n")).toBe(4);
  });

  it("leaves alone a project without the page, the three names elsewhere and another project's page", () => {
    expect(write(file("todos.md", "forge"), text(90000)).decision).toBe("allow");
    expect(write(file("summary.md", "forge"), text(90000)).decision).toBe("allow");
    mkdirSync(join(projectDir(), "state", "notes"), { recursive: true });
    writeFileSync(join(projectDir(), "state", "now.md"), "x");
    expect(write(join(projectDir(), "state", "todos.md"), text(90000)).decision).toBe("allow");
    writeFileSync(join(root, "now.md"), "x");
    expect(write(join(root, "todos.md"), text(90000)).decision).toBe("allow");
    expect(write(file("later.md"), text(90000)).decision).toBe("allow");
  });

  it("holds the page itself from its first save", () => {
    expect(write(file("now.md", "forge"), text(6001)).decision).toBe("deny");
  });

  it("finds a relative path from the step's folder", () => {
    expect(save("Write", { file_path: "workspaces/home/projects/bakery/todos.md", content: text(12001) }).decision).toBe("deny");
  });

  it("takes a project's own limits from its state file, none above twice the usual", () => {
    put("state/meta.yaml", "version: 2\nlimits:\n  now: 100\n  todos: 99999\n  openItems: 3\n");
    expect(write(file("now.md"), text(101)).decision).toBe("deny");
    expect(write(file("todos.md"), text(24000)).decision).toBe("allow");
    expect(write(file("todos.md"), text(24001)).decision).toBe("deny");
    expect(write(file("todos.md"), items(4)).decision).toBe("deny");
    put("state/meta.yaml", "limits: [broken");
    expect(write(file("now.md"), text(6000)).decision).toBe("allow");
  });

  it("names each file that is over for the start of a session, and nothing where no project has the page", () => {
    expect(overLines(root)).toEqual([]);
    put("todos.md", text(12001));
    put("summary.md", text(100));
    put("todos.md", text(12001), "forge");
    expect(overLines(root)).toEqual([expect.stringContaining("workspaces/home/projects/bakery/todos.md is 12001 characters, over its limit of 12000")]);
    expect(limitedFile(file("todos.md", "forge"), root)).toBeUndefined();
  });
});

describe("what a shell line wrote", () => {
  const before = (command: string) => noteBefore({ command, cwd: projectDir(), session: "session-1", toolUseId: "toolu_1" }, [], { rootDir: root, now: 1_000 });
  const after = (): string => runAfterLook(JSON.stringify({ tool_use_id: "toolu_1" }), root, 2_000);

  it("is measured after the step and told", () => {
    put("todos.md", "- [ ] a\n");
    before("cat more >> todos.md");
    put("todos.md", text(12005));
    expect(after()).toContain("workspaces/home/projects/bakery/todos.md is 12005 characters, over its limit of 12000");
  });

  it.each([
    "python3 make.py",
    "cp -r /tmp/drafts/. .",
    "for f in *.md; do echo x >> $f; done",
  ])("is measured though the line does not name the file: %s", (command) => {
    put("todos.md", "- [ ] a\n");
    before(command);
    put("todos.md", text(12005));
    expect(after()).toContain("workspaces/home/projects/bakery/todos.md is 12005 characters");
  });

  it("leaves no stat beside the note of a file changed a moment ago, whose time the next change may repeat", async () => {
    const beside = join(root, "assistant", "rules", "after", "toolu_1.sized");
    put("todos.md", "- [ ] a\n");
    before("python3 make.py");
    expect(existsSync(beside)).toBe(false);
    await new Promise((wake) => setTimeout(wake, 60));
    before("python3 make.py");
    expect(existsSync(beside)).toBe(true);
  });

  it("notes nothing for a line that only reads", () => {
    before("cat todos.md | grep a");
    expect(existsSync(join(root, "assistant", "rules", "after"))).toBe(false);
  });

  it("says nothing of a file that got smaller, one within its limit or one of a project without the page", () => {
    put("todos.md", text(20000));
    before("cp short todos.md");
    put("todos.md", text(15000));
    expect(after()).toBe("");
    put("todos.md", "a");
    before("echo b >> todos.md");
    put("todos.md", "ab");
    expect(after()).toBe("");
    before("cat more >> ../forge/todos.md");
    put("todos.md", text(90000), "forge");
    expect(after()).toBe("");
    expect(lookAfter(root, "toolu_1", 3_000)).toEqual({ breaches: [], weak: [] });
  });
});

const mcpRoot = join(__dirname, "..", "..");
const hasBuild = spawnSync("test", ["-f", join(mcpRoot, "dist", "room", "limits.js")]).status === 0;

(hasBuild ? describe : describe.skip)("the hook as the host starts it", () => {
  it("refuses a save over the limit and prints nothing for one elsewhere", () => {
    const run = (path: string) =>
      spawnSync("bash", [join(mcpRoot, "..", ".claude", "hooks", "rules-guard.sh")], {
        input: JSON.stringify({ session_id: "s", cwd: root, tool_name: "Write", tool_input: { file_path: path, content: text(13000) } }),
        encoding: "utf-8",
        env: { ...process.env, CLAUDE_PROJECT_DIR: root },
      }).stdout;
    expect(run(file("todos.md"))).toContain('"permissionDecision":"deny"');
    expect(run(join(root, "elsewhere.md"))).toBe("");
  });
});

(hasBuild ? describe : describe.skip)("the look after a shell step, as the host starts it", () => {
  /** A folder of commands that stand before the system's own: a node that says it was started. */
  const standIns = (more: Record<string, string> = {}): string => {
    const folder = join(root, "stand-ins");
    mkdirSync(folder, { recursive: true });
    for (const [name, body] of Object.entries({ node: `touch "${join(root, "node-started")}"\nexec "${process.execPath}" "$@"`, ...more })) {
      writeFileSync(join(folder, name), `#!/usr/bin/env bash\n${body}\n`);
      chmodSync(join(folder, name), 0o755);
    }
    return folder;
  };
  const hook = (script: string, more: Record<string, unknown>, path = process.env.PATH): string =>
    spawnSync("bash", [join(mcpRoot, "..", ".claude", "hooks", script)], {
      input: JSON.stringify({ session_id: "s", cwd: root, tool_name: "Bash", tool_input: { command: "python3 make.py" }, tool_use_id: "toolu_1", ...more }),
      encoding: "utf-8",
      env: { ...process.env, PATH: path, CLAUDE_PROJECT_DIR: root },
    }).stdout;
  const step = (act: () => void, stands: Record<string, string> = {}): { said: string; isStarted: boolean } => {
    hook("rules-guard.sh", {});
    act();
    const said = hook("rules-after.sh", { tool_response: { stdout: "" } }, `${standIns(stands)}:${process.env.PATH}`);
    return { said, isStarted: existsSync(join(root, "node-started")) };
  };
  const left = (): string[] => readdirSync(join(root, "assistant", "rules", "after"));

  it("starts no node where none of the files changed, and takes its note away", () => {
    put("todos.md", "- [ ] a\n");
    expect(step(() => undefined)).toEqual({ said: "", isStarted: false });
    expect(left()).toEqual([]);
  });

  const full = `${items(50)}- [x] b\n`;
  const reopened = full.replace("- [x] b", "- [ ] b");
  const oldTimes = (path: string, act: () => void): void => {
    const { atime, mtime } = statSync(path);
    act();
    utimesSync(path, atime, mtime);
  };
  it.each<[string, string, () => void]>([
    ["a file grown", text(11999), () => put("todos.md", text(13000))],
    ["a ticked box opened again, in as many bytes", full, () => put("todos.md", reopened)],
    ["two letters for one of two bytes", `\u00e9${text(11999)}`, () => put("todos.md", `ee${text(11999)}`)],
    ["an old time put back", full, () => oldTimes(file("todos.md"), () => put("todos.md", reopened))],
    [
      "another file renamed into its place",
      full,
      () => {
        put("other.md", reopened);
        const { atime, mtime } = statSync(file("todos.md"));
        utimesSync(file("other.md"), atime, mtime);
        renameSync(file("other.md"), file("todos.md"));
      },
    ],
  ])("tells %s", (_name, start, act) => {
    put("todos.md", start);
    expect(step(act).said).toContain("todos.md is");
    expect(left()).toEqual([]);
  });

  it("tells a file that was not there before the step", () => {
    expect(step(() => put("summary.md", text(20001))).said).toContain("summary.md is 20001 characters");
  });

  it.each([
    ["fails", "exit 1"],
    ["prints another form", "echo 12 34 56"],
  ])("starts node where stat %s", (_name, body) => {
    put("todos.md", "- [ ] a\n");
    expect(step(() => undefined, { stat: body }).isStarted).toBe(true);
    expect(left()).toEqual([]);
  });

  it("starts node where a rule on texts has something to count, though no sized file changed", () => {
    mkdirSync(join(root, "workspaces", "home", "memory", "rules"), { recursive: true });
    writeFileSync(join(root, "workspaces", "home", "memory", "rules", "plain.md"), '---\nname: plain\nrule: No stock words.\nlevel: checked\ncheck: { kind: text, files: ["*.md"], words: [leverage] }\nacts: refuse\ngiven-by: operator\ngiven-on: 2026-12-16\n---\n\nWhy.\n');
    put("todos.md", "- [ ] a\n");
    hook("rules-guard.sh", { tool_input: { command: `echo b >> ${file("later.md")}` } });
    hook("rules-after.sh", {}, `${standIns()}:${process.env.PATH}`);
    expect(existsSync(join(root, "node-started"))).toBe(true);
  });

  it("gives the page where sed knows no alternation in a plain pattern, as that of macOS", () => {
    const hooks = installHooks(root);
    mkdirSync(join(root, "mcp-server", "dist"), { recursive: true });
    writeFileSync(join(root, "mcp-server", "package.json"), '{"type":"module"}');
    writeFileSync(join(root, "mcp-server", "dist", "cli.js"), 'const [command, input] = process.argv.slice(2);\nif (command === "room-start") console.log(`ROOM [${JSON.parse(input).cwd}]`);\n');
    const sed = `for argument in "$@"; do case "$argument" in -E | -nE) exec /usr/bin/env -i /bin/sed "$@" ;; esac; done\ncase "$*" in *'\\|'*) cat >/dev/null; exit 0 ;; esac\nexec /bin/sed "$@"`;
    const said = spawnSync("bash", [join(hooks, "load-memory.sh")], { input: JSON.stringify({ source: "startup", cwd: "/somewhere/bakery" }), encoding: "utf-8", env: { ...process.env, PATH: `${standIns({ sed })}:${process.env.PATH}`, CLAUDE_PROJECT_DIR: root, DUNCAN_ROOT: root } }).stdout;
    expect(said).toContain("ROOM [/somewhere/bakery]");
  });
});

(hasBuild ? describe : describe.skip)("the start of a session", () => {
  const start = (cwd = root): string => {
    const hooks = installHooks(root);
    mkdirSync(join(root, "mcp-server", "dist"), { recursive: true });
    writeFileSync(join(root, "mcp-server", "dist", "cli.js"), `import(${JSON.stringify(pathToFileURL(builtCommand()).href)});\n`);
    writeFileSync(join(root, "mcp-server", "package.json"), '{"type":"module"}');
    return spawnSync("bash", [join(hooks, "load-memory.sh")], { input: JSON.stringify({ source: "startup", cwd }), encoding: "utf-8", env: { ...process.env, CLAUDE_PROJECT_DIR: root, DUNCAN_ROOT: root } }).stdout;
  };

  it("gives the page of the project the session was started in, else names the projects with one", () => {
    put("now.md", "# Now\n\nThe dough is proving.\n");
    expect(start(join(projectDir(), "state"))).toContain("The dough is proving.");
    expect(start()).toContain("bakery (workspaces/home/projects/bakery/now.md)");
    expect(start()).not.toContain("The dough is proving.");
  });

  it("gives the page the room a start has, and passes the folder of a Windows path on", () => {
    const hooks = installHooks(root);
    mkdirSync(join(root, "mcp-server", "dist"), { recursive: true });
    writeFileSync(join(root, "mcp-server", "package.json"), '{"type":"module"}');
    writeFileSync(join(root, "mcp-server", "dist", "cli.js"), 'const [command, input] = process.argv.slice(2);\nif (command === "looks") console.log("w".repeat(1500));\nif (command === "room-start") { const { cwd, limit } = JSON.parse(input); console.log(`ROOM ${limit >= 6000} ${cwd}`); }\n');
    const said = spawnSync("bash", [join(hooks, "load-memory.sh")], { input: JSON.stringify({ source: "startup", cwd: "C:\\work\\duncan" }), encoding: "utf-8", env: { ...process.env, CLAUDE_PROJECT_DIR: root, DUNCAN_ROOT: root } }).stdout;
    expect(said).toContain("ROOM true C:\\work\\duncan");
  });

  it("names a file that is over, and is to the byte the same where no project has the page", () => {
    put("todos.md", text(12001));
    expect(start()).toContain("workspaces/home/projects/bakery/todos.md is 12001 characters");
    rmSync(file("now.md"));
    const without = start();
    put("todos.md", "short");
    expect(start()).toBe(without);
    expect(without).not.toContain("todos.md");
  });
});
