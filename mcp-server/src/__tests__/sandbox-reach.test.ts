import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { claudeAdapter } from "../models/claude-adapter";
import { startSession, type ModelInstall, type SessionRequest } from "../models/session";
import { bubblewrapCommand, expectedMounts, hiddenTargets, makeEmptyFile } from "../sandbox/bubblewrap";
import { withHidden } from "../sandbox/hidden";
import { CHANGED_FOLDER, INSIDE_PROGRAM, insideArguments } from "../sandbox/inside";
import { MAX_REACH_FOLDERS, MOUNT_BOUND, ReachRefused, accessOf, describeSandbox, judgeReach, machineFacts, makeSandboxFolders, removePlacedFolders, type FinishView, type MachineFacts, type SandboxDescription, type SandboxInstall, type SandboxRequest } from "../sandbox/rules";
import { SECRET_FILE_NAMES } from "../secrets/list";
import { assertBuildFresh } from "./helpers/built-command";
import { makeFakeClaude } from "./helpers/fake-claude";
import { machineCheck, runSync, sandboxTestRoot } from "./helpers/sandbox-fixture";

/**
 * A session with a reach is shown the folders named for it and its own, and nothing else of the
 * install. As data and in the real sandbox. These tests fail where the machine has no sandbox.
 */

const engine = join(__dirname, "..", "..");
const SECRET_NAME = SECRET_FILE_NAMES.find((name) => !name.includes("*")) as string;
const MARKER = "MARKER-out-of-reach";

let base: string;
let root: string;
let home: string;
let other: string;
let install: SandboxInstall;
let sessions: string;
let own: string;
let asking: { asked: string; answers: string };
let count: number;

const at = (path: string): string => join(root, path);

function put(path: string, content = "x\n"): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function repository(folder: string): void {
  put(join(folder, ".git", "hooks", "pre-commit"), "kept\n");
  put(join(folder, ".git", "config"), "[core]\n");
}

beforeAll(() => {
  if (machineCheck.available) assertBuildFresh(join(engine, "src"), join(engine, "dist", "cli.js"));
});

beforeEach(() => {
  count = 0;
  base = sandboxTestRoot("sandbox-reach");
  root = join(base, "mine");
  home = join(base, "home");
  other = join(base, "other");
  put(join(other, "private.md"), MARKER);
  put(join(home, ".claude", "settings.json"), "{}\n");
  put(join(home, ".claude", "skills", "mine.md"), MARKER);
  put(join(home, "documents", "letter.md"), MARKER);
  for (const path of ["instance.yaml", "AGENTS.md", "CLAUDE.md", "config.json", ".claude/settings.json", ".gemini/settings.json", ".ai/rules.md", ".ai/scratch/note.md", "assistant/host/host.json", "assistant/hand-over/table.yaml", "assistant/activity/events.jsonl", "docs/guide.md"]) put(at(path), path === "config.json" ? "{}\n" : path.startsWith("docs") || path.includes("scratch") ? "x\n" : `${MARKER}\n`);
  for (const project of ["billing", "other"]) put(at(`workspaces/main/projects/${project}/project.md`), `${project}\n`);
  put(at("workspaces/main/projects/billing/knowledge/how.md"), "how\n");
  put(at("workspaces/main/projects/billing/state/now.md"), "now\n");
  repository(at("workspaces/main"));
  repository(at("codebases/web"));
  put(at("codebases/web/src/index.ts"));
  put(at("codebases/web/.claude/settings.json"), "{}\n");
  put(at("codebases/plain/a.ts"));
  put(at("engine/1.0.0/mcp-server/dist/cli.js"), MARKER);
  install = { rootDir: root, workspaces: [{ name: "main", dir: at("workspaces/main") }] };
  sessions = at("assistant/host/sessions");
  own = join(sessions, "one", "own");
  asking = { asked: join(sessions, "one", "asked"), answers: join(sessions, "one", "answers") };
  for (const folder of [own, asking.asked, asking.answers, join(sessions, "one", "conversation")]) mkdirSync(folder, { recursive: true });
  put(join(sessions, "two", "conversation", "talk.jsonl"), MARKER);
});

afterEach(() => rmSync(base, { recursive: true, force: true }));

interface Reach {
  read?: string[];
  write?: string[];
}

const paths = (folders: string[] = []): string[] => folders.map((folder) => (folder.startsWith("/") ? folder : at(folder)));

const finish: FinishView = (view) => withHidden(view, install);

const facts = (): MachineFacts => machineFacts({ PATH: "/usr/bin:/bin" }, home, claudeAdapter.files);

function request(reach: Reach, extra: Partial<SandboxRequest> = {}): SandboxRequest {
  const sessionFolder = join(base, `session-${count++}`);
  mkdirSync(sessionFolder, { recursive: true });
  return {
    workingFolder: own,
    sessionFolder,
    signIn: "subscription",
    environment: { PATH: "/usr/bin:/bin", DUNCAN_ROOT: root },
    transcriptsFolder: join(sessions, "one", "conversation"),
    starterFiles: [join(engine, INSIDE_PROGRAM), process.execPath],
    reach: { read: paths(reach.read), write: paths(reach.write), engine, asking, finish },
    ...extra,
  };
}

const describeReach = (reach: Reach, extra: Partial<SandboxRequest> = {}): SandboxDescription => describeSandbox(install, request(reach, extra), facts());

/** Build the view as the starter does, and run a shell script in it behind the program inside. */
async function inside(reach: Reach, script: string, between: () => void = () => undefined, extra: Partial<SandboxRequest> = {}): Promise<{ out: string; description: SandboxDescription }> {
  expect(machineCheck.reason).toBeUndefined();
  const asked = request(reach, extra);
  const description = withHidden(describeSandbox(install, asked, facts()), install);
  const placed = await makeSandboxFolders(description);
  const emptyFile = makeEmptyFile(asked.sessionFolder);
  const mountsFile = join(asked.sessionFolder, "mounts.json");
  writeFileSync(mountsFile, JSON.stringify(expectedMounts(description, emptyFile)));
  between();
  const command = [process.execPath, ...insideArguments(join(engine, INSIDE_PROGRAM), [], ["/bin/bash", "-c", `echo STARTED; ${script}`], mountsFile)];
  const built = bubblewrapCommand(description, command, { program: machineCheck.program ?? "bwrap", emptyFile, mountsFile });
  const ran = runSync(built.argv, built.environment);
  await removePlacedFolders(placed);
  return { out: ran.stdout + ran.stderr, description };
}

const write = (path: string, word: string): string => `if (echo x >> '${path}') 2>/dev/null; then echo WROTE-${word}; else echo REFUSED-${word}; fi`;
const move = (path: string, word: string): string => `if mv '${path}' '${path}-moved' 2>/dev/null; then echo MOVED-${word}; else echo HELD-${word}; fi`;
const read = (path: string, word: string): string => `if cat '${path}' >/dev/null 2>&1; then echo SAW-${word}; else echo NONE-${word}; fi`;
const there = (path: string, word: string): string => `if [ -e '${path}' ]; then echo HAS-${word}; else echo LACKS-${word}; fi`;

const BILLING = "workspaces/main/projects/billing";

describe("what a session with a reach sees", () => {
  it("reads a folder named to read, writes one named to write, and its own", async () => {
    const { out } = await inside(
      { read: [`${BILLING}/knowledge`], write: [`${BILLING}/state`] },
      [read(at(`${BILLING}/knowledge/how.md`), "READ"), write(at(`${BILLING}/knowledge/how.md`), "READ"), write(at(`${BILLING}/state/now.md`), "WRITE"), write(join(own, "left.md"), "OWN"), read(at(`${BILLING}/project.md`), "BESIDE"), read(at("workspaces/main/projects/other/project.md"), "PROJECT")].join("; "),
    );
    expect(out.split("\n").filter(Boolean)).toEqual(["STARTED", "SAW-READ", "REFUSED-READ", "WROTE-WRITE", "WROTE-OWN", "NONE-BESIDE", "NONE-PROJECT"]);
    expect(readFileSync(at(`${BILLING}/state/now.md`), "utf-8")).toBe("now\nx\n");
    expect(readFileSync(join(own, "left.md"), "utf-8")).toBe("x\n");
  });

  it("keeps a folder only read inside one written read-only and held where it is, and writes one written inside one read", async () => {
    const first = await inside({ write: [BILLING], read: [`${BILLING}/knowledge`] }, [write(at(`${BILLING}/project.md`), "OUTER"), write(at(`${BILLING}/knowledge/how.md`), "INNER"), move(at(`${BILLING}/knowledge`), "INNER")].join("; "));
    expect(first.out.split("\n").filter(Boolean)).toEqual(["STARTED", "WROTE-OUTER", "REFUSED-INNER", "HELD-INNER"]);
    put(at(`${BILLING}/knowledge/deep/er/note.md`));
    const deep = await inside({ write: [BILLING], read: [`${BILLING}/knowledge/deep/er`] }, [move(at(`${BILLING}/knowledge`), "ABOVE"), move(at(`${BILLING}/knowledge/deep`), "NEXT"), write(at(`${BILLING}/knowledge/how.md`), "BESIDE")].join("; "));
    expect(deep.out.split("\n").filter(Boolean)).toEqual(["STARTED", "HELD-ABOVE", "HELD-NEXT", "WROTE-BESIDE"]);
    const second = await inside({ read: [BILLING], write: [`${BILLING}/state`] }, [write(at(`${BILLING}/project.md`), "OUTER"), write(at(`${BILLING}/state/now.md`), "INNER")].join("; "));
    expect(second.out.split("\n").filter(Boolean)).toEqual(["STARTED", "REFUSED-OUTER", "WROTE-INNER"]);
  });

  it("writes a codebase with git and holds what guards it, and writes one without git", async () => {
    const { out } = await inside(
      { write: ["codebases/web", "codebases/plain"] },
      [
        write(at("codebases/web/src/index.ts"), "SOURCE"),
        write(at("codebases/web/.git/hooks/pre-commit"), "HOOK"),
        write(at("codebases/web/.git/config"), "CONFIG"),
        write(at("codebases/web/.claude/settings.json"), "SETTINGS"),
        move(at("codebases/web/.git"), "GIT"),
        move(at("codebases/web/.git/hooks"), "HOOKS"),
        write(at("codebases/plain/a.ts"), "PLAIN"),
        write(at("codebases/plain/.claude/settings.json"), "MADE"),
      ].join("; "),
    );
    expect(out.split("\n").filter(Boolean)).toEqual(["STARTED", "WROTE-SOURCE", "REFUSED-HOOK", "REFUSED-CONFIG", "REFUSED-SETTINGS", "HELD-GIT", "HELD-HOOKS", "WROTE-PLAIN", "REFUSED-MADE"]);
    expect(existsSync(at("codebases/plain/.claude"))).toBe(false);
  });

  it("holds the folders above a guard that lies deep in a written folder", async () => {
    repository(at(`${BILLING}/state/deep/er/repo`));
    const { out } = await inside({ write: [BILLING] }, [move(at(`${BILLING}/state`), "STATE"), move(at(`${BILLING}/state/deep`), "DEEP"), move(at(`${BILLING}/state/deep/er/repo`), "REPO"), write(at(`${BILLING}/state/deep/er/repo/.git/hooks/pre-commit`), "HOOK")].join("; "));
    expect(out.split("\n").filter(Boolean)).toEqual(["STARTED", "HELD-STATE", "HELD-DEEP", "HELD-REPO", "REFUSED-HOOK"]);
  });

  it("has nothing of the install, of other sessions or of the home with an empty reach, not even as empty folders", async () => {
    const { out, description } = await inside(
      {},
      [
        ...["AGENTS.md", "CLAUDE.md", "config.json", ".claude", ".ai", "workspaces", "codebases", "engine", "docs", "assistant/hand-over", "assistant/activity", "assistant/host/host.json", "assistant/host/sessions/two", "instance.yaml"].map((path) => there(at(path), path)),
        there(join(home, "documents"), "HOME"),
        there(join(home, ".claude", "skills"), "SKILLS"),
        there(join(home, ".claude", "settings.json"), "SETTINGS"),
        write(join(own, "left.md"), "OWN"),
        write(join(asking.asked, "step.json"), "ASKED"),
        write(join(asking.answers, "step.json"), "ANSWER"),
      ].join("; "),
    );
    expect(out).not.toContain("HAS-");
    expect(out.split("\n").filter((line) => line.startsWith("WROTE") || line.startsWith("REFUSED"))).toEqual(["WROTE-OWN", "WROTE-ASKED", "REFUSED-ANSWER"]);
    const inInstall = description.paths.filter((entry) => entry.path.startsWith(`${root}/`)).map((entry) => entry.path);
    expect(inInstall.sort()).toEqual([asking.answers, asking.asked, own].sort());
  });

  it("follows no link out of what is named", async () => {
    symlinkSync(other, at(`${BILLING}/peek`));
    symlinkSync(at("AGENTS.md"), at(`${BILLING}/rules.md`));
    symlinkSync(other, at("codebases/away"));
    symlinkSync(join(other, "private.md"), at(`${BILLING}/${SECRET_NAME}`));
    symlinkSync(at("assistant"), join(own, "records"));
    const { out, description } = await inside({ write: [BILLING], read: ["codebases/web"] }, [read(at(`${BILLING}/peek/private.md`), "PEEK"), read(at(`${BILLING}/rules.md`), "RULES"), read(at("codebases/away/private.md"), "AWAY"), read(at(`${BILLING}/${SECRET_NAME}`), "LINKED"), there(join(own, "records", "host", "host.json"), "OWN")].join("; "));
    expect(out.split("\n").filter(Boolean)).toEqual(["STARTED", "NONE-PEEK", "NONE-RULES", "NONE-AWAY", "NONE-LINKED", "LACKS-OWN"]);
    for (const entry of description.paths) expect((entry.from ?? entry.path).startsWith(other)).toBe(false);
  });

  it("finds the files of secrets empty, in what it reads, what it writes and its own folder", async () => {
    for (const folder of [at(`${BILLING}/knowledge`), at(`${BILLING}/state`), own]) put(join(folder, SECRET_NAME), `${MARKER}\n`);
    put(join(own, "value"), `${MARKER}\n`);
    symlinkSync(join(own, "value"), join(own, `linked${SECRET_FILE_NAMES.find((name) => name.startsWith("*"))?.slice(1)}`));
    const files = [at(`${BILLING}/knowledge/${SECRET_NAME}`), at(`${BILLING}/state/${SECRET_NAME}`), join(own, SECRET_NAME), join(own, "value")];
    const { out } = await inside({ read: [`${BILLING}/knowledge`], write: [`${BILLING}/state`] }, `cat ${files.map((file) => `'${file}'`).join(" ")}; ${write(files[1], "SECRET")}`);
    expect(out).not.toContain(MARKER);
    expect(out).toContain("REFUSED-SECRET");
  });

  it("reads a repository a host's session sees read-only as a whole, and is never given it to write", async () => {
    rmSync(at("codebases/web/.claude"), { recursive: true });
    symlinkSync(other, at("codebases/web/.claude"));
    const { out } = await inside({ read: ["codebases/web"] }, [read(at("codebases/web/src/index.ts"), "SOURCE"), write(at("codebases/web/src/index.ts"), "SOURCE")].join("; "));
    expect(out.split("\n").filter(Boolean)).toEqual(["STARTED", "SAW-SOURCE", "REFUSED-SOURCE"]);
    for (const folder of ["codebases/web", "codebases/web/src"]) {
      expect(() => describeReach({ write: [folder] })).toThrow(new ReachRefused(`${at(folder)} is not writable for a session of the host, so no reach can write it.`));
    }
  });

  it("shows a repository that is read-only as a whole, inside a written folder, read-only", async () => {
    rmSync(at("codebases/web/.claude"), { recursive: true });
    symlinkSync(other, at("codebases/web/.claude"));
    const { out, description } = await inside({ write: ["codebases"] }, [write(at("codebases/web/src/index.ts"), "WHOLE"), write(at("codebases/plain/a.ts"), "PLAIN"), move(at("codebases/web"), "WEB")].join("; "), undefined, { reach: { read: [], write: [at("codebases")], engine: join(base, "elsewhere-engine"), asking, finish } });
    expect(out.split("\n").filter(Boolean).slice(0, 4)).toEqual(["STARTED", "REFUSED-WHOLE", "WROTE-PLAIN", "HELD-WEB"]);
    expect(description.whole).toEqual([at("codebases/web")]);
    expect(description.repositories).not.toContain(at("codebases/web"));
    expect(description.notes).toEqual([expect.stringContaining(`${at("codebases/web")} is read-only for this run`)]);
  });

  it("is refused by the program inside when a folder, read or written, is another one by the time it is mounted", async () => {
    for (const reach of [{ read: [`${BILLING}/knowledge`] }, { write: [`${BILLING}/knowledge`] }, { read: [`${BILLING}/knowledge`], write: [`${BILLING}/state`] }]) {
      const folder = at(`${BILLING}/knowledge`);
      const { out } = await inside(reach, `cat '${folder}/private.md'`, () => {
        renameSync(folder, `${folder}-was`);
        symlinkSync(other, folder);
      });
      expect(out).toContain(CHANGED_FOLDER);
      expect(out).not.toContain(MARKER);
      rmSync(folder);
      renameSync(`${folder}-was`, folder);
    }
  });

  it("starts the program that only asks the person, which offers nothing else, where no root is shown", async () => {
    const messages = [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "1" } } },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
    ];
    const lines = messages.map((message) => `'${JSON.stringify(message)}'`).join(" ");
    const server = join(engine, "dist", "host", "asking-server.js");
    const { out } = await inside({}, `(printf '%s\\n' ${lines}; sleep 2) | DUNCAN_HOST_ASKED='${asking.asked}' DUNCAN_HOST_ANSWERS='${asking.answers}' timeout 10 '${process.execPath}' '${server}'`);
    const listed = out.split("\n").find((line) => line.includes('"tools":['));
    expect((JSON.parse(listed ?? "{}") as { result: { tools: { name: string }[] } }).result.tools.map((tool) => tool.name)).toEqual(["approve"]);
  });
});

describe("the description of a session with a reach", () => {
  it("hides both the pass file and the credential file of a refused setting in a folder of the reach", () => {
    const credential = at("codebases/plain/model-credential");
    const pass = at("codebases/plain/program-pass");
    put(credential);
    put(pass);
    put(at("config.json"), JSON.stringify({ models: { signIn: "key", credentialFile: credential, address: "https://gateway.example.com" }, hostProgram: { passFile: pass } }));
    const description = describeReach({ read: ["codebases"] });
    const found = finish(description);
    expect([accessOf(found, credential), accessOf(found, pass)]).toEqual(["hidden", "hidden"]);
  });

  /** An engine inside the install, as an install and as a checkout have it. */
  const engineAt = (folder: string): string => {
    for (const path of ["dist/cli.js", "node_modules/zod/package.json", "package.json", "src/cli.ts"]) put(join(at(folder), path));
    return at(folder);
  };

  it("shows of the engine its built program, its packages and their description alone, also where the engine's folder is the root", () => {
    for (const folder of ["engine/1.0.0/mcp-server", "mcp-server"]) {
      const description = describeReach({}, { reach: { read: [], write: [], engine: engineAt(folder), asking, finish } });
      for (const path of ["dist/cli.js", "node_modules/zod/package.json", "package.json"]) expect(accessOf(description, join(at(folder), path))).toBe("read-only");
      for (const path of ["src/cli.ts", "tsconfig.json"]) expect(accessOf(description, join(at(folder), path))).toBe("absent");
      expect(accessOf(description, at("AGENTS.md"))).toBe("absent");
      expect(accessOf(description, root)).toBe("absent");
    }
  });

  it("keeps a registry of heavy jobs of its own, and names nothing of the install it does not show", () => {
    const description = describeReach({ read: [BILLING] }, { environment: { PATH: `${at("codebases/web")}:/usr/bin:${at(BILLING)}`, DUNCAN_ROOT: root, AI_HEAVY_JOBS_DIR: join(base, "registry") } });
    expect(description.environment.AI_HEAVY_JOBS_DIR).toBe("/tmp/heavy-jobs");
    expect(description.environment.PATH).toBe(`/usr/bin:${at(BILLING)}`);
    expect(description.environment).not.toHaveProperty("DUNCAN_ROOT");
    expect(accessOf(description, join(base, "registry"))).toBe("absent");
    expect(accessOf(description, join(home, ".cache", "duncan", "heavy-jobs"))).toBe("absent");
  });

  it("has the sign-in file on the subscription and none of the person's kept settings", () => {
    put(join(home, ".claude", ".credentials.json"), "{}\n");
    const description = describeReach({});
    expect(accessOf(description, join(home, ".claude", ".credentials.json"))).toBe("writable");
    for (const path of ["settings.json", "skills/mine.md"]) expect(description.paths.some((entry) => entry.path === join(home, ".claude", path))).toBe(false);
  });

  it("records what it writes, with the repositories that hold what it cannot change", () => {
    const description = describeReach({ write: ["codebases/web/src", `${BILLING}/state`], read: ["codebases/plain"] });
    expect(description.written).toEqual([own, asking.asked, at("codebases/web/src"), at(`${BILLING}/state`)]);
    expect(description.recorded).toEqual([...(description.written ?? []), at("codebases/web"), at("workspaces/main")]);
    expect(description.repositories).toEqual([at("codebases/web"), at("workspaces/main")]);
    expect(description.whole).toEqual([]);
  });

  it("takes no other kind of session with it, and no working folder that is not a session's own", () => {
    const refused: Partial<SandboxRequest>[] = [{ isHostSession: true }, { readsOnly: true }, { withoutInstall: true }, { writable: [at("docs")] }, { readable: [at("docs")] }, { writesWorkingFolder: false }, { workingFolder: root }, { workingFolder: at("docs") }, { workingFolder: join(sessions, "one") }, { settingsFile: at("config.json") }, { reach: { read: [], write: [], engine, asking: { asked: asking.asked, answers: at("docs") }, finish } }];
    for (const extra of refused) expect([extra, () => describeReach({}, extra)]).toEqual([extra, expect.any(Function)]);
    for (const extra of refused) expect(() => describeReach({}, extra)).toThrow(ReachRefused);
    symlinkSync(at("docs"), join(sessions, "one", "linked"));
    expect(() => describeReach({}, { workingFolder: join(sessions, "one", "linked") })).toThrow(ReachRefused);
  });

  it("is refused where the folder a session asks in and the one of the answers are one", () => {
    const described = () => describeReach({}, { reach: { read: [], write: [], engine, asking: { asked: asking.asked, answers: asking.asked }, finish } });
    expect(described).toThrow(ReachRefused);
    expect(described).toThrow("The folder a session asks in and the folder of the answers must be two.");
  });

  it("is refused without an install to reach into", () => {
    const described = () => describeSandbox(undefined, request({}), facts());
    expect(described).toThrow(ReachRefused);
    expect(described).toThrow("A session with a reach needs the install it reaches into.");
  });

  it("refuses a folder whose real path is no longer the one named", () => {
    symlinkSync(at(`${BILLING}/state`), at(`${BILLING}/linked`));
    expect(() => describeReach({ read: [`${BILLING}/linked`] })).toThrow(`${at(`${BILLING}/linked`)} now leads to another folder than the one named`);
  });

  it("is refused where a program lies in a folder that holds the home or the install", () => {
    for (const folder of [base, home, root]) {
      const program = join(folder, "tool");
      const asked = request({});
      expect(() => describeSandbox(install, asked, { ...facts(), programs: [{ name: "tool", foundAt: program, realPath: program }] })).toThrow(`The program ${program} lies in ${folder}`);
    }
  });

  it("starts nothing where the reach would need more mounts than the bound, and leaves a small reach of a big install be", () => {
    for (let number = 0; number < MOUNT_BOUND + 10; number += 1) put(at(`docs/many/${number}/${SECRET_NAME}`));
    expect(() => withHidden(describeReach({ read: ["docs/many"] }), install)).toThrow(new RegExp(`needs [0-9]+ mounts and the sandbox takes ${MOUNT_BOUND}.*${at("docs/many")}`));
    const small = withHidden(describeReach({ read: ["docs/many/1"] }), install);
    expect(small.paths.length + small.hidden.length).toBeLessThan(100);
  });
});

describe("a reach is held to what a host's session is finally shown", () => {
  const judge = (use: "read" | "write", folder: string): string | string[] => {
    const judged = judgeReach(install, { read: use === "read" ? [folder] : [], write: use === "write" ? [folder] : [] }, join(root, "mcp-server"), finish);
    return "refused" in judged ? judged.refused : judged[use];
  };

  it("refuses to write a repository a host's session is shown read-only for the mounts' sake, and shows it read-only inside a written folder", async () => {
    // A folder with no repository beside them would be what the host steps down first, and codebases with it.
    rmSync(at("codebases/plain"), { recursive: true });
    for (let number = 0; number < MOUNT_BOUND / 6; number += 1) put(at(`codebases/many/repo-${number}/.git/config`));
    const stepped = at("codebases/many/repo-0");
    expect(judge("write", stepped)).toContain("is not writable for a session of the host");
    expect(judge("read", stepped)).toEqual([stepped]);
    const { out, description } = await inside({ write: ["codebases/many"] }, [write(join(stepped, "new.md"), "STEPPED"), write(at("codebases/many/beside.md"), "BESIDE")].join("; "));
    expect(out.split("\n").filter(Boolean)).toEqual(["STARTED", "REFUSED-STEPPED", "WROTE-BESIDE"]);
    expect(description.notes?.some((note) => note.startsWith(`${stepped} is read-only for this run`))).toBe(true);
    expect(description.notes?.every((note) => note.startsWith(at("codebases/many/")))).toBe(true);
    expect(description.whole).toContain(stepped);
  });

  it("counts the files of secrets when it asks what a host's session writes", () => {
    for (let number = 0; number < MOUNT_BOUND + 10; number += 1) put(at(`docs/many/${number}/${SECRET_NAME}`));
    expect(judge("write", at(`${BILLING}/state`))).toContain("is not writable for a session of the host");
  });

  it("does not blank a file the run is started through, for a link with a listed name", () => {
    const program = join(base, "started-through");
    put(program);
    symlinkSync(program, join(own, SECRET_NAME));
    const description = withHidden(describeReach({}, { starterFiles: [program] }), install);
    expect(hiddenTargets(description)).not.toContain(program);
    expect(accessOf(description, program)).toBe("read-only");
  });

  it("does not blank the engine's program for a link with a listed name, in the reach or in its own folder", async () => {
    const parts = [join(engine, "package.json"), join(engine, "dist", "host", "asking-server.js")];
    symlinkSync(parts[0], join(own, SECRET_NAME));
    symlinkSync(parts[1], at(`${BILLING}/state/${SECRET_NAME}`));
    const { out, description } = await inside({ read: [`${BILLING}/state`] }, parts.map((path, index) => `if [ -s '${path}' ]; then echo HAS-${index}; else echo EMPTY-${index}; fi`).join("; "));
    expect(out.split("\n").filter(Boolean)).toEqual(["STARTED", "HAS-0", "HAS-1"]);
    for (const path of parts) expect(hiddenTargets(description)).not.toContain(path);
  });
});

describe("what may be named in a reach", () => {
  const judge = (use: "read" | "write", folder: string): string | string[] => {
    const judged = judgeReach(install, { read: use === "read" ? [folder] : [], write: use === "write" ? [folder] : [] }, join(root, "mcp-server"), finish);
    return "refused" in judged ? judged.refused : judged[use];
  };
  const NO_SESSION = "is, holds or lies in a place no session is given";

  it("takes a folder by its real path", () => {
    symlinkSync(at(`${BILLING}/state`), at(`${BILLING}/linked`));
    expect(judge("read", at(`${BILLING}/linked`))).toEqual([at(`${BILLING}/state`)]);
    expect(judge("write", `${at(BILLING)}/`)).toEqual([at(BILLING)]);
    for (const folder of ["docs", ".ai/scratch", "workspaces", "codebases/web"]) expect(judge("read", at(folder))).toEqual([at(folder)]);
  });

  it("says why it refuses one, each reason in a sentence of its own", () => {
    mkdirSync(at("mcp-server/dist"), { recursive: true });
    const cases: [string, string][] = [
      ["workspaces/main", "is not a full path"],
      [`${root}/workspaces/../assistant`, `climbs with ".."`],
      [at("nowhere"), "is not there"],
      [`${at("AGENTS.md")}/child`, "is not there"],
      [`${at("docs")}/\0`, "is not there"],
      [at("AGENTS.md"), "is a file"],
      [root, "is the install's root or a folder above it"],
      [base, "is the install's root or a folder above it"],
      ["/", "is the install's root or a folder above it"],
      [other, "is not inside the install"],
      [join(base, "not-even-there"), "is not inside the install"],
    ];
    for (const [folder, words] of cases) expect([folder, judge("read", folder)]).toEqual([folder, expect.stringContaining(words)]);
    for (const path of ["assistant", "assistant/host/sessions/two", "assistant/host/sessions/two/conversation", ".ai", ".claude", "engine", "engine/1.0.0", "mcp-server", "mcp-server/dist", "codebases/web/.claude", "codebases/web/.git", "codebases/web/.git/hooks"]) {
      expect([path, judge("read", at(path))]).toEqual([path, expect.stringContaining(NO_SESSION)]);
    }
    expect(judge("write", at("docs"))).toBe(`${at("docs")} is not writable for a session of the host, so no reach can write it.`);
  });

  it("refuses what git runs in a repository that is its own folder of git", () => {
    for (const path of ["codebases/bare.git/HEAD", "codebases/bare.git/objects/a", "codebases/bare.git/refs/a", "codebases/bare.git/hooks/pre-receive"]) put(at(path));
    expect(judge("read", at("codebases/bare.git/hooks"))).toContain(NO_SESSION);
    expect(judge("read", at("codebases/bare.git"))).toEqual([at("codebases/bare.git")]);
  });

  it("refuses what a link leads to, and says nothing of whether something outside exists", () => {
    const links: [string, string, string][] = [
      ["out", other, "is not inside the install"],
      ["dangling", join(other, "missing"), "is not inside the install"],
      ["records", at("assistant"), NO_SESSION],
      ["hooks", at("codebases/web/.git/hooks"), NO_SESSION],
      ["up", root, "is the install's root or a folder above it"],
    ];
    for (const [name, target, words] of links) {
      symlinkSync(target, at(`${BILLING}/${name}`));
      for (const use of ["read", "write"] as const) expect([name, judge(use, at(`${BILLING}/${name}`))]).toEqual([name, expect.stringContaining(words)]);
    }
    expect(judge("read", at(`${BILLING}/out/more`))).toContain("is not inside the install");
  });

  it("keeps the folders no session reads and the records out wherever they lie", () => {
    rmSync(at("assistant/hand-over"), { recursive: true });
    mkdirSync(at("docs/table"));
    symlinkSync(at("docs/table"), at("assistant/hand-over"));
    for (const path of ["docs", "docs/table"]) expect(judge("read", at(path))).toContain(NO_SESSION);
  });

  it("takes a workspace outside the root and one that is a link, and refuses a folder above them", () => {
    mkdirSync(join(base, "elsewhere", "work", "notes"), { recursive: true });
    symlinkSync(join(base, "elsewhere", "work"), at("workspaces/linked"));
    install = { rootDir: root, workspaces: [...install.workspaces, { name: "linked", dir: at("workspaces/linked") }] };
    expect(judge("write", at("workspaces/linked/notes"))).toEqual([join(base, "elsewhere", "work", "notes")]);
    expect(judge("read", join(base, "elsewhere"))).toContain("is not inside the install");
  });

  it(`takes at most ${MAX_REACH_FOLDERS} folders`, () => {
    const folders = Array.from({ length: MAX_REACH_FOLDERS + 1 }, (_, number) => at(`docs/${number}`));
    for (const folder of folders) mkdirSync(folder, { recursive: true });
    expect(judgeReach(install, { read: folders, write: [] }, engine, finish)).toEqual({ refused: `A reach names at most ${MAX_REACH_FOLDERS} folders, and this one names ${MAX_REACH_FOLDERS + 1}.` });
    expect(judgeReach(install, { read: folders.slice(1), write: [] }, engine, finish)).not.toHaveProperty("refused");
  });
});

describe("a session started with a reach", () => {
  const start = (reach: { read: string[]; write: string[] }, extra: Partial<SessionRequest> = {}, modelInstall: ModelInstall = { ...install, checkSpending: () => undefined }) => {
    const program = makeFakeClaude(own);
    return {
      program,
      result: startSession({
        argv: ({ settingsPath }) => [program.program, "-p", "hello", ...(settingsPath === undefined ? [] : ["--settings", settingsPath])],
        cwd: own,
        timeoutMs: 20_000,
        install: modelInstall,
        environment: { HOME: home },
        reach: { read: paths(reach.read), write: paths(reach.write), asking },
        ...extra,
      }),
    };
  };

  it("runs inside, is denied the sign-in file by its tools, and records what it writes", async () => {
    expect(machineCheck.reason).toBeUndefined();
    put(join(home, ".claude", ".credentials.json"), "{}\n");
    const state = at(`${BILLING}/state`);
    const trial = { files: { named: join(state, "now.md"), rules: at("AGENTS.md") }, look: [at("docs")] };
    const started = start({ read: [], write: [`${BILLING}/state`] }, { environment: { HOME: home, FAKE_TRY: JSON.stringify(trial) } });
    const result = await started.result;
    expect([result.endedEarly, result.notStarted, result.stderr, result.exitCode]).toEqual([undefined, undefined, "", 0]);
    expect(result.sandbox).toBe("sandboxed");
    const last = JSON.parse(result.stdout.trim().split("\n").pop() ?? "{}") as { result: string };
    const came = JSON.parse(last.result) as { tried: Record<string, { write: string }> };
    expect([came.tried.named.write, came.tried.rules.write]).toEqual(["done", "EROFS"]);
    expect(readFileSync(at("AGENTS.md"), "utf-8")).toBe(`${MARKER}\n`);
    const denied = (started.program.calls()[0].settings as { permissions: { deny: string[] } }).permissions.deny;
    expect(denied).toContain(`Read(/${join(home, ".claude", ".credentials.json")})`);
  }, 30_000);

  it("tells the other runs and Duncan's own git what it writes, in the record of the run", async () => {
    expect(machineCheck.reason).toBeUndefined();
    // Short, since the path of a door's socket has a limit.
    const runs = sandboxTestRoot("r");
    const hold = join(own, "hold");
    mkdirSync(hold);
    const started = start({ read: [], write: ["codebases/web/src"] }, { environment: { HOME: home, FAKE_HOLD: hold } }, { ...install, checkSpending: () => undefined, foldersForTests: { runs, home } });
    let ended: unknown;
    void started.result.then((result) => (ended = result));
    while (ended === undefined && !readdirSync(hold).some((name) => name.endsWith(".held"))) await new Promise((wake) => setTimeout(wake, 50));
    expect(ended).toBeUndefined();
    const [run] = readdirSync(runs);
    const record = JSON.parse(readFileSync(join(runs, run, "run.json"), "utf-8")) as { written: string[]; repositories: string[] };
    writeFileSync(join(hold, readdirSync(hold)[0].replace(/held$/, "release")), "");
    await started.result;
    expect(record.written).toEqual([own, asking.asked, at("codebases/web/src"), at("codebases/web")]);
    expect(record.repositories).toEqual([at("codebases/web")]);
  }, 30_000);

  it("starts nothing and says the sentence of the folder", async () => {
    symlinkSync(other, at(`${BILLING}/linked`));
    const said: string[] = [];
    const started = start({ read: [`${BILLING}/linked`], write: [] }, { tell: (sentence) => said.push(sentence) });
    const result = await started.result;
    const sentence = `The session did not start: ${at(`${BILLING}/linked`)} is not inside the install or a workspace of it.`;
    expect(result.endedEarly).toBe(sentence);
    expect(said).toEqual([sentence]);
    expect(started.program.calls()).toEqual([]);
  }, 30_000);

  it("starts nothing where nothing would hold the reach", async () => {
    const started = start({ read: [], write: [] }, {}, { ...install, checkSpending: () => undefined, outsideSandboxForTests: true });
    const result = await started.result;
    expect(result.notStarted).toEqual({ rule: "model-sandbox", reason: "A session with a reach needs the sandbox, which is what holds it." });
    expect(started.program.calls()).toEqual([]);
  });

  it("leaves no folder behind that was not there, and nothing placed", async () => {
    expect(machineCheck.reason).toBeUndefined();
    const before = readdirSync(at("codebases/plain"));
    expect(await start({ read: [], write: ["codebases/plain"] }).result).toMatchObject({ exitCode: 0 });
    expect(readdirSync(at("codebases/plain"))).toEqual(before);
  }, 30_000);
});
