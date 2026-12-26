import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeAdapter } from "../models/claude-adapter";
import { bubblewrapCommand, makeEmptyFile } from "../sandbox/bubblewrap";
import { sandboxEnvironment } from "../sandbox/environment";
import { findHidden } from "../sandbox/hidden";
import { reachedTables } from "../rules/hand-over-guard";
import { secretFolderReached } from "../secrets/install-folders";
import { describeSandbox, machineFacts, makeSandboxFolders, removePlacedFolders } from "../sandbox/rules";
import { secretListDenials } from "../secrets/list";
import { deleteTable, readTable, tidyTables, writeTable, TABLES_FOLDER, type HandOverTable } from "../hand-over/table";
import { builtCommand } from "./helpers/built-command";
import { installEngineFolder } from "./helpers/hook-fixture";
import { itInSandbox, machineCheck, runAsync, sandboxTestRoot } from "./helpers/sandbox-fixture";

const PLANTED = ["Ada Example", "ada.example@example.com", "+44 7700 900123"];
const DAY = 24 * 60 * 60 * 1000;
const start = Date.parse("2026-03-01T08:00:00Z");

const table = (more: Partial<HandOverTable> = {}): HandOverTable => ({
  values: { PERSON_1: PLANTED[0], EMAIL_1: PLANTED[1], PHONE_1: PLANTED[2] },
  ownShapes: [],
  receiver: "Grace",
  madeOn: new Date(start).toISOString(),
  ...more,
});

const fileOf = (root: string, id: string): string => join(root, TABLES_FOLDER, id);
const everything = (folder: string): string[] =>
  readdirSync(folder, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? everything(join(folder, entry.name)) : entry.isFile() ? [join(folder, entry.name)] : []));

let root: string;
beforeEach(() => (root = mkdtempSync(join(tmpdir(), "hand-over-table-"))));
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("the table", () => {
  it("is read back, is the owner's alone and holds no value that a search would show", () => {
    writeTable(root, "a1", table());
    expect(readTable(root, "a1")).toEqual(table());
    expect(statSync(fileOf(root, "a1")).mode & 0o777).toBe(0o600);
    const bytes = readFileSync(fileOf(root, "a1")).toString("latin1");
    for (const value of PLANTED) expect(bytes).not.toContain(value);
    expect(readdirSync(join(root, TABLES_FOLDER))).toEqual(["a1"]);
    const found = spawnSync("grep", ["-r", "-a", "-e", "PERSON_1", "-e", "Ada", root], { encoding: "utf-8" });
    for (const value of PLANTED) expect(found.stdout).not.toContain(value);
  });

  it("is written over as one file and is gone after the close", () => {
    writeTable(root, "a1", table());
    writeTable(root, "a1", table({ handedOn: new Date(start).toISOString() }));
    expect(readTable(root, "a1")?.handedOn).toBeDefined();
    deleteTable(root, "a1");
    expect(readTable(root, "a1")).toBeUndefined();
    expect(existsSync(fileOf(root, "a1"))).toBe(false);
  });

  it("is refused under a name that is no id", () => {
    expect(() => writeTable(root, "../a", table())).toThrow();
    expect(readTable(root, "../a")).toBeUndefined();
  });

  it("is deleted after fourteen days when it was never handed over, and named after thirty when it was", () => {
    writeTable(root, "never", table());
    writeTable(root, "handed", table({ handedOn: new Date(start).toISOString() }));
    expect(tidyTables(root, start + 13 * DAY)).toEqual({ deleted: [], past: [] });
    expect(tidyTables(root, start + 15 * DAY)).toEqual({ deleted: ["never"], past: [] });
    expect(tidyTables(root, start + 29 * DAY)).toEqual({ deleted: [], past: [] });
    expect(tidyTables(root, start + 31 * DAY)).toEqual({ deleted: [], past: ["handed"] });
    expect(readTable(root, "handed")).toBeDefined();
  });

  it("stands in a folder that git does not list where the install's ignore file knows nothing of it, also after the folder was made empty", () => {
    execFileSync("git", ["init", "-q"], { cwd: root });
    mkdirSync(join(root, "assistant", "hand-over"), { recursive: true });
    writeTable(root, "a1", table());
    expect(execFileSync("git", ["status", "--porcelain", "-uall"], { cwd: root, encoding: "utf-8" })).toBe("");
  });
});

describe("no session reads it", () => {
  it("is denied to the file tools in the vendor's form, at any depth", () => {
    expect(secretListDenials()).toContain("Read(//**/assistant/hand-over/**)");
    const templates = join(__dirname, "..", "..", "templates", "product");
    expect(JSON.parse(readFileSync(join(templates, "settings.json"), "utf-8")).permissions.deny).toContain("Edit(**/assistant/hand-over/**)");
    expect(readFileSync(join(templates, "gitignore"), "utf-8")).toContain("/assistant/hand-over/");
  });

  describe("the hooks, started as the host starts them", () => {
    let hooks: string;
    let state: string;
    beforeEach(() => {
      hooks = installEngineFolder(root);
      state = mkdtempSync(join(tmpdir(), "hand-over-table-state-"));
      writeTable(root, "a1", table());
      writeFileSync(join(root, "assistant", "beside.md"), "readable\n");
    });
    afterEach(() => rmSync(state, { recursive: true, force: true }));

    const run = (script: string, tool: string, input: Record<string, unknown>): string => {
      const ran = spawnSync("bash", [join(hooks, script)], {
        input: JSON.stringify({ session_id: "session-1", cwd: root, hook_event_name: "PreToolUse", tool_name: tool, tool_input: input, tool_use_id: "toolu_1" }),
        encoding: "utf-8",
        env: { ...process.env, CLAUDE_PROJECT_DIR: root, TMPDIR: state },
      });
      expect(ran.status).toBe(0);
      return ran.stdout;
    };

    it.each([
      ["its path", () => "head -c 100 assistant/hand-over/tables/a1"],
      ["its whole path", () => `head -c 100 ${fileOf(root, "a1")}`],
      ["the folder with a star", () => "cat assistant/hand-over/tables/*"],
      ["cat of the folder", () => "cat ./assistant/hand-over"],
      ["grep", () => "grep -r PERSON assistant/hand-over/"],
      ["cp", () => `cp ${fileOf(root, "a1")} /tmp/copy`],
      ["an inline script", () => `node -e 'require("fs").readFileSync("assistant/hand-over/tables/a1")'`],
    ])("refuse a shell line that reads a table by %s", (_case, command) => {
      expect(run("secrets-guard.sh", "Bash", { command: command() })).toMatch(/"permissionDecision":"deny".*hand-over/);
    });

    it("let a shell line beside the folder through", () => {
      expect(run("secrets-guard.sh", "Bash", { command: "cat assistant/beside.md assistant/hand-over-notes.md" })).toBe("");
    });

    it.each(["cp -r assistant /tmp/copy", "tar czf backup.tgz assistant", "zcat -r assistant", "find assistant -type f | xargs cat"])("refuse, by the guard on the rules, a shell line that carries the tables off whole: %s", (command) => {
      expect(run("rules-guard.sh", "Bash", { command })).toMatch(/"permissionDecision":"deny".*hand-over-tables/);
    });

    const CARRIED = ["cp -r assistant /tmp/copy", "tar czf backup.tgz assistant", "zip -r backup.zip assistant", "rsync -a assistant /tmp/copy", "scp -r assistant host:/backup", "find assistant -type f | xargs wc -c", "ls assistant | xargs echo"];
    const LEFT_OUT = [
      "tar czf backup.tgz --exclude=hand-over assistant",
      "tar --exclude hand-over -czf backup.tgz assistant",
      "cd assistant && tar czf ../backup.tgz --exclude=./hand-over .",
      "rsync -a assistant /tmp/copy --exclude=hand-over",
      "zip -r backup.zip assistant -x '*hand-over*'",
      "7z a backup.7z assistant '-xr!hand-over'",
      "find assistant -path '*/hand-over' -prune -o -type f -print | xargs wc -c",
      "find assistant -type f -not -path '*/hand-over/*' -exec wc -c {} +",
    ];
    const bothGuards = (command: string): string => run("rules-guard.sh", "Bash", { command }) + run("secrets-guard.sh", "Bash", { command });

    it.each(CARRIED)("let a line that carries assistant through where no table is: %s", (command) => {
      rmSync(join(root, "assistant", "hand-over"), { recursive: true });
      expect(bothGuards(command)).not.toContain('"deny"');
      mkdirSync(join(root, "assistant", "hand-over", "tables"), { recursive: true });
      expect(bothGuards(command)).not.toContain('"deny"');
    });

    it.each(CARRIED)("refuse it where a table is, and say how to leave the folder out: %s", (command) => {
      expect(run("rules-guard.sh", "Bash", { command })).toMatch(/"permissionDecision":"deny".*--exclude=hand-over/);
    });

    it.each(LEFT_OUT)("let a line through that leaves the folder out by its program's own option: %s", (command) => {
      expect(bothGuards(command)).not.toContain('"deny"');
    });

    it.each(["tar czf backup.tgz --exclude=hand-over-notes assistant", "tar czf backup.tgz --exclude=hand-over assistant/hand-over/tables", "find assistant -path '*/hand-over' -type f -exec cat {} +"])("refuse a line whose option leaves it not out: %s", (command) => {
      expect(run("rules-guard.sh", "Bash", { command })).toContain('"permissionDecision":"deny"');
    });

    const wide = (tail: string): string => `echo ${"{a,b,c,d,e,f,g,h,i,j,k,l,m,n,o,p,q,r,s,t}".repeat(4)} ${tail}`;

    it("open no pattern of hundreds of words: refused where the line names what is guarded, else let through", () => {
      const before = Date.now();
      expect(run("rules-guard.sh", "Bash", { command: wide("") })).not.toContain('"deny"');
      for (const tail of ["assistant", "workspaces/work/workspace.yaml"]) expect(run("rules-guard.sh", "Bash", { command: wide(tail) })).toContain('"permissionDecision":"deny"');
      expect(Date.now() - before).toBeLessThan(4000);
    });

    it.each([
      ["Read", {}],
      ["Write", { content: "x" }],
      ["Edit", { old_string: "a", new_string: "b" }],
    ])("refuse %s of a table, by its path from the root, whole and through a link", (tool, more) => {
      symlinkSync(join(root, "assistant", "hand-over"), join(root, "shortcut"));
      for (const path of ["assistant/hand-over/tables/a1", fileOf(root, "a1"), join(root, "shortcut", "tables", "a1"), join(root, "assistant", "hand-over", "tables", "new")]) {
        expect([path, run("rules-guard.sh", tool, { file_path: path, ...more })]).toEqual([path, expect.stringContaining('"permissionDecision":"deny"')]);
      }
    });

    it("let a Read of a file beside the folder through", () => {
      expect(run("rules-guard.sh", "Read", { file_path: join(root, "assistant", "beside.md") })).not.toContain("deny");
    });
  });

  it("gives find no passage of a table for a planted name", () => {
    mkdirSync(join(root, ".ai"), { recursive: true });
    mkdirSync(join(root, "domains", "it", "projects", "orders"), { recursive: true });
    writeFileSync(join(root, "CLAUDE.md"), "# Root\n");
    writeTable(root, "a1", table());
    const answer = execFileSync("node", [builtCommand(), "find", JSON.stringify({ question: PLANTED[0] })], { cwd: root, encoding: "utf-8", env: { ...process.env, DUNCAN_ROOT: root } });
    expect(answer).not.toContain("assistant/hand-over");
    expect(answer).not.toContain(PLANTED[1]);
  });

  itInSandbox("is not there in a sandbox, neither one made before the start nor one made while it runs", async () => {
    const outside = sandboxTestRoot("hand-over-table");
    const install = join(outside, "install");
    const work = join(install, ".ai", "scratch", "job");
    mkdirSync(join(install, "workspaces", "main"), { recursive: true });
    mkdirSync(work, { recursive: true });
    const describedFor = (session: string) =>
      describeSandbox(
        { rootDir: install, workspaces: [{ name: "main", dir: join(install, "workspaces", "main") }] },
        { workingFolder: work, sessionFolder: join(outside, session), signIn: "key", environment: sandboxEnvironment({ starter: { PATH: process.env.PATH, LANG: "C.UTF-8" } }) },
        machineFacts({ PATH: process.env.PATH }, join(outside, "home"), claudeAdapter.files),
      );
    mkdirSync(join(outside, "home"), { recursive: true });

    // No assistant folder yet: the place is made, with the one above it, and stays.
    const placed = await makeSandboxFolders(describedFor("first"));
    await removePlacedFolders(placed);
    expect(readdirSync(join(install, "assistant", "hand-over"))).toEqual([]);

    writeTable(install, "before", table());
    const description = describedFor("second");
    await makeSandboxFolders(description);
    const script = `touch ${work}/ready; for i in $(seq 100); do [ -e ${work}/go ] && break; sleep 0.1; done; ls -A ${install}/assistant/hand-over ${install}/assistant/hand-over/tables; cat ${install}/${TABLES_FOLDER}/before ${install}/${TABLES_FOLDER}/during`;
    const command = bubblewrapCommand({ ...description, hidden: findHidden(description) }, ["/bin/bash", "-c", script], { program: machineCheck.program ?? "bwrap", emptyFile: makeEmptyFile(join(outside, "second")) });
    const running = runAsync(command.argv, command.environment);
    for (let at = 0; at < 100 && !existsSync(join(work, "ready")); at++) await new Promise((resolve) => setTimeout(resolve, 100));
    writeTable(install, "during", table());
    writeFileSync(join(work, "go"), "");
    const ran = await running;
    expect(ran.stdout).toBe(`${install}/assistant/hand-over:\n`);
    expect(ran.stderr.match(/No such file or directory/g)).toHaveLength(3);
  }, 30_000);
});

describe("a shell line that reaches the tables by another way of writing", () => {
  let root: string;
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "hand-over-reach-")));
    mkdirSync(join(root, TABLES_FOLDER), { recursive: true });
    writeFileSync(join(root, TABLES_FOLDER, "a1"), "x");
    mkdirSync(join(root, "docs"), { recursive: true });
    symlinkSync(join(root, "assistant"), join(root, "a-link"));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const reached = (command: string): string | undefined => reachedTables({ kind: "command", command, cwd: root }, root, root);

  it.each([
    "cd assistant && cat hand-over/tables/* | zcat",
    "zcat assistant/hand*/tables/*",
    "zcat assistant/*/tables/a1",
    "zcat assistant/{hand-over,x}/tables/a1",
    "zcat assistant/'hand-over'/tables/a1",
    "zcat assistant/hand\\-over/tables/a1",
    "zcat assistant/x/../hand-over/tables/a1",
    "zcat a-link/hand-over/tables/a1",
    "D=assistant; zcat $D/hand*/tables/a1",
    "gunzip < assistant/hand*/tables/a1",
    "cp -r assistant docs/copy",
    "cd assistant && tar czf ../a.tgz .",
    "mv assistant assistant2",
    "ln -s \"$PWD/assistant\" docs/z",
    "grep -rl . assistant | xargs zcat -f",
    "find assistant -type f -exec zcat {} +",
    "zcat -r assistant",
    "zgrep -r . assistant",
    "rg -z . assistant",
  ])("is found: %s", (command) => {
    expect(reached(command)).toBeDefined();
  });

  it.each(["ls assistant", "cp docs/x.md assistant/", "cat assistant/notes.md", "tar czf a.tgz docs", "rm -rf docs", "cp -r . /tmp/elsewhere"])("is none: %s", (command) => {
    expect(reached(command)).toBeUndefined();
  });

  it("is found for a file read that names the folder through the process", () => {
    expect(secretFolderReached(`/proc/self/cwd/${TABLES_FOLDER}/a1`, root, root, root)).toBeDefined();
    expect(secretFolderReached(`/proc/self/root${root}/${TABLES_FOLDER}/a1`, root, root, root)).toBeDefined();
  });
});
