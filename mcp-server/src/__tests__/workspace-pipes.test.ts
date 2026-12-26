import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** A session writes the workspaces, and the console reads them: a pipe laid there must not hold the console still. */

const PACKAGE = join(__dirname, "..", "..");

let base: string;
let projects: string;

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "workspace-pipes-")));
  projects = join(base, "workspaces", "main", "projects");
  mkdirSync(join(projects, "one", "knowledge"), { recursive: true });
});

afterEach(() => rmSync(base, { recursive: true, force: true }));

function pipe(...parts: string[]): string {
  const path = join(base, ...parts);
  mkdirSync(dirname(path), { recursive: true });
  execFileSync("mkfifo", [path]);
  return path;
}

/** A read that waits on a pipe would hold this test's process too, so it runs in one of its own, ended at a limit. */
function inOwnProcess(module: string, expression: string, env: NodeJS.ProcessEnv = {}): unknown {
  const script = `const read = await import("./src/${module}.ts"); const said = await (async () => ${expression})().catch((error) => ({ refused: error.code ?? error.message })); console.log(JSON.stringify(said ?? null)); process.exit(0);`;
  const done = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], { cwd: PACKAGE, env: { ...process.env, ...env }, encoding: "utf-8", timeout: 10_000, killSignal: "SIGKILL" });
  if (done.status !== 0) throw new Error(done.signal === "SIGKILL" ? "the reading did not come back" : done.stderr);
  return JSON.parse(done.stdout.trim().split("\n").at(-1) ?? "null");
}

const quoted = (path: string): string => JSON.stringify(path);

it.each(["readMarkdown", "readYaml"])("%s refuses a pipe at once", (name) => {
  const path = pipe("workspaces", "main", "projects", "one", "project.md");
  expect(inOwnProcess("utils/files", `read.${name}(${quoted(path)})`)).toEqual({ refused: "NOTPLAIN" });
}, 30_000);

it("readMarkdown follows a link of the person's to a file, and none to a pipe", () => {
  writeFileSync(join(base, "elsewhere.md"), "# Kept elsewhere\n");
  symlinkSync(join(base, "elsewhere.md"), join(projects, "one", "project.md"));
  symlinkSync(pipe("pipe"), join(projects, "one", "todos.md"));
  expect(inOwnProcess("utils/files", `read.readMarkdown(${quoted(join(projects, "one", "project.md"))})`)).toBe("# Kept elsewhere\n");
  expect(inOwnProcess("utils/files", `read.readMarkdown(${quoted(join(projects, "one", "todos.md"))})`)).toEqual({ refused: "NOTPLAIN" });
}, 30_000);

it("a knowledge base with a pipe as its index and as a page is read without them", () => {
  pipe("workspaces", "main", "projects", "one", "knowledge", "INDEX.md");
  pipe("workspaces", "main", "projects", "one", "knowledge", "uploads.md");
  expect(inOwnProcess("knowledge/layout", `read.readKnowledgeBase(${quoted(projects)}, "one")`)).toEqual({ pages: [], index: null });
}, 30_000);

it("a workspace whose own file is a pipe has no boundary, and the install says that the file cannot be read", () => {
  writeFileSync(join(base, "instance.yaml"), "version: 1\ndefault: main\nworkspaces:\n  - name: main\n    path: workspaces/main\n");
  pipe("workspaces", "main", "workspace.yaml");
  expect(inOwnProcess("workspaces/folders", `read.boundaryOf(${quoted(join(base, "workspaces", "main"))})`)).toBeNull();
  expect(JSON.stringify(inOwnProcess("workspaces/instance", `read.loadInstance(${quoted(base)})`))).toMatch(/workspace\.yaml: cannot be read/);
}, 30_000);

function put(path: string, text: string): string {
  const full = join(base, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text);
  return full;
}

const WORKSPACE = "workspaces/main";
const ONE = `${WORKSPACE}/projects/one`;
const INSTANCE = "version: 1\ndefault: main\nworkspaces:\n  - name: main\n    path: workspaces/main\n";
const CARD = 'v: 1\ncards:\n  - id: C1\n    taskRef: P1.1\n    class: pattern\n    context: c\n    options: [{label: a, tradeoff: x}, {label: b, tradeoff: y}]\n    recommendation: {option: a, why: w}\n    default: a\n    status: open\n    ts: "2026-01-01T00:00:00Z"\n';
const REFUSED = { refused: "NOTPLAIN" };
const at = (...parts: string[]): string => quoted(join(base, ...parts));
const repositories = (): string => at("codebases");

/** Each lays its pipe and gives the module, what it is asked, and what it answers where the file cannot be read. */
const READINGS: [string, () => [string, string, unknown]][] = [
  ["the cards of a milestone", () => (pipe("cards.yaml"), ["posture/cards", `read.loadCards(${at("cards.yaml")})`, { cards: [], invalid: [] }])],
  ["the card file at an answer", () => (pipe("cards.yaml"), ["posture/cards", `read.answerInFile(${at("cards.yaml")}, "C1", "a", "me")`, REFUSED])],
  ["a card's premise", () => (pipe("premise.txt"), ["posture/staleness", `(await read.checkCardStaleness({ premises: [{ path: "premise.txt", hash: "x" }] }, ${quoted(base)})).premises`, [{ path: "premise.txt", state: "missing" }]])],
  ["an append-only store", () => (pipe("events.jsonl"), ["utils/jsonl-store", `read.readJsonLines(${at("events.jsonl")}, () => true)`, { records: [], skipped: 0 }])],
  ["a lock's owner", () => (pipe("file.lock", "owner"), ["heavy/registry", `read.tryLock(${at("file.lock")}, 0)`, { refused: expect.stringContaining("Gave up waiting") }])],
  [
    "a worktree git lists",
    () => {
      put("codebases/web/.git/HEAD", "ref: refs/heads/main\n");
      pipe("codebases", "web", ".git", "worktrees", "w", "gitdir");
      return ["rules/reach", `read.codebasesOf(${quoted(base)})`, [join(base, "codebases", "web")]];
    },
  ],
  ["a saved proposal", () => (pipe("assistant", "rules", "proposals", "one.json"), ["rules/proposals", `read.readProposal(${quoted(base)}, "one")`, { refused: expect.stringContaining("cannot be read") }])],
  [
    "a workspace's boundary and core rules for the sheet",
    () => {
      put("instance.yaml", INSTANCE);
      pipe("workspaces", "main", "workspace.yaml");
      pipe("workspaces", "main", "memory", "CORE.md");
      return ["rules/sheet", `read.sheetOf({ rootDir: ${quoted(base)}, engineDir: ${at("engine")} }).count`, 0];
    },
  ],
  ["a record that find searches", () => (pipe(ONE, "decisions", "d.md"), ["find/passages", `[...read.recordsAt(${quoted(base)}, [{ path: ${at(ONE, "decisions")}, kind: "decision" }])]`, []])],
  [
    "a design system's tokens at a claim",
    () => {
      pipe("domains", "it", "design-systems", "x", "tokens.json");
      return ["design/claim", `read.loadDesignSystemForClaim("one", "x")`, null];
    },
  ],
  [
    "a repository's head at the look at knowledge",
    () => {
      put(`${ONE}/knowledge/uploads.md`, "---\ntopic: uploads\nsources:\n  web: [gone.ts]\n---\n");
      pipe("codebases", "web", ".git", "HEAD");
      return ["knowledge/checks", `(await read.checkKnowledge({ rootDir: ${quoted(base)}, projectsDir: ${quoted(projects)}, codebasesDir: ${repositories()} }, "one")).filter((one) => one.identifier === "web:gone.ts").length`, 1];
    },
  ],
  ["a spec that a finished plan names", () => (pipe(ONE, "specs", "a.md"), ["knowledge/topics", `read.lackingTopics({ rootDir: ${quoted(base)}, projectsDir: ${quoted(projects)}, codebasesDir: ${repositories()} }, "one", { plan: "specs/a.md", files: [] })`, []])],
  [
    "a project's limits",
    () => {
      put("instance.yaml", INSTANCE);
      put(`${ONE}/now.md`, "# now\n");
      pipe(ONE, "state", "meta.yaml");
      return ["room/limits", `read.limitedFile(${at(ONE, "todos.md")}, ${quoted(base)}).characters`, 12000];
    },
  ],
  ["a text whose size is counted", () => (pipe(ONE, "todos.md"), ["room/limits", `read.textAt(${at(ONE, "todos.md")})`, ""])],
  ["the file a move takes from", () => (pipe(ONE, "todos.md"), ["room/history", `read.historyMove({ rootDir: ${quoted(base)}, projectDir: ${at(ONE)}, project: "one", file: "todos.md" })`, REFUSED])],
  [
    "the month a move adds to",
    () => {
      put(`${ONE}/todos.md`, "- [x] done on 2026-01-02\n");
      pipe(ONE, "history", "2026-01.md");
      return ["room/history", `read.historyMove({ rootDir: ${quoted(base)}, projectDir: ${at(ONE)}, project: "one", file: "todos.md", take: ["- [x] done on 2026-01-02"] })`, REFUSED];
    },
  ],
  ["a project's page at a measure", () => (pipe(ONE, "project.md"), ["metrics/capture", `(await read.captureSnapshot({ rootDir: ${quoted(base)}, projectsDir: ${quoted(projects)}, trigger: "manual", ts: "2026-12-01T00:00:00Z" })).trigger`, "manual"])],
  ["a plan at the count of who did what", () => (pipe(ONE, "plans", "m1.md"), ["metrics/attribution", `(await read.loadAttributionSources(${quoted(base)}, ${quoted(projects)})).plans`, { one: {} }])],
  ["a row of the tests of the skills", () => (pipe("rows", "r.yaml"), ["evals/rows", `read.loadRows(${at("rows")})`, REFUSED])],
  [
    "a workspace's memory index at recall",
    () => {
      pipe("workspaces", "main", "memory", "MEMORY.md");
      return ["commands/read-only", `String(await read.runReadOnly("recall", { rootDir: ${quoted(base)}, workspaces: [{ name: "main", projectsDir: ${quoted(projects)} }] }, {})).includes("main")`, true];
    },
  ],
  ["a plan at its review", () => (pipe(ONE, "plans", "m1.md"), put(`${ONE}/project.md`, "# one\n"), ["commands/read-only", `read.runReadOnly("review-plan", { rootDir: ${quoted(base)}, projectsDir: ${quoted(projects)} }, { project: "one", plan: "m1.md" })`, REFUSED])],
  [
    "the plan beside an approved review",
    () => {
      execFileSync("git", ["init", "-q", join(base, "codebases", "web")]);
      const record = { format: 2, at: "2026-12-01T00:00:00Z", project: "one", repository: "web", folder: "codebases/web", work: { milestone: "m1" }, round: 1, startCommit: "a", confirmedStart: "a", mainPoint: null, currentCommit: "a", state: {}, documents: [], model: "m", size: { files: 0, linesAdded: 0, linesRemoved: 0 }, disputes: [], checks: { passed: [], failed: [], notTried: [] }, status: "read", findings: [] };
      put("assistant/reviews/one/r.json", JSON.stringify(record));
      put("assistant/reviews/one/r.answer", JSON.stringify({ answer: "approve", day: "2026-12-01", model: "m", verdict: true, mustClose: false, state: {} }));
      pipe("plan.md");
      return ["review/reply", `read.reviewOfPlan(${quoted(base)}, "one", "m1", ${at("plan.md")})`, REFUSED];
    },
  ],
  ["a file of a codebase that the rules' reach is told from", () => (pipe("codebases", "web", "CLAUDE.local.md"), ["rules/repository", `read.textAt(${at("codebases", "web", "CLAUDE.local.md")})`, REFUSED])],
  [
    "a design system's tokens at a scan",
    () => {
      put("domains/it/projects/one/project.md", "Design system: x\n");
      pipe("domains", "it", "design-systems", "x", "tokens.json");
      return ["design/scan", `read.scanDeclaredDesignSystem("one", [])`, REFUSED];
    },
  ],
  [
    "a design system's description at a scan",
    () => {
      put("domains/it/projects/one/project.md", "Design system: x\n");
      put("domains/it/projects/one/plans/m1.md", "- task: P1.1\n  uiWork: explore\n");
      put("domains/it/design-systems/x/tokens.json", '{"designSystem":{"version":"1"},"tokens":[]}');
      pipe("domains", "it", "design-systems", "x", "design-system.yaml");
      return ["design/scan", `read.scanDeclaredDesignSystem("one", [], { milestone: "m1", task: "P1.1" })`, REFUSED];
    },
  ],
  ["a test map", () => (pipe(ONE, "test-map.yaml"), ["tests-for/map", `read.readTestMap(${at(ONE)}).catch((error) => error.message.includes("cannot be read"))`, true])],
];

it.each(READINGS)("%s behind a pipe does not wait", (_name, lay) => {
  const [module, expression, answer] = lay();
  expect(inOwnProcess(module, expression, { DUNCAN_ROOT: base })).toEqual(answer);
}, 30_000);

it("a store past the size of other texts is still read whole", () => {
  put("events.jsonl", `{"a":1}\n${"\n".repeat(65 * 1024 * 1024)}{"a":2}\n`);
  expect(inOwnProcess("utils/jsonl-store", `read.readJsonLines(${at("events.jsonl")}, () => true)`)).toEqual({ records: [{ a: 1 }, { a: 2 }], skipped: 0 });
}, 30_000);

const SERVER = `const { startServer } = await import("./src/dashboard/server.ts"); const { handedIn } = await import("./src/handed-in.ts"); const { core, pages } = handedIn(); const me = { id: "t", name: "t" };
const host = await startServer(0, { currentVersion: "1.0.28", core, pages, who: { everyAddress: false, asks: () => me, mayChange: () => me, ownAddress: () => false, stranger: { status: 401, headers: {}, body: "" }, refusal: "no", hold: () => ({ stillHeld: () => true, release() {} }) } }); console.log(host.port);`;

/** One console for every case: a pipe that held it would fail the cases after it too, so the first failure is the one to read. */
describe("a console with a pipe where a session can lay one", () => {
  let root: string;
  let console_: ChildProcess;
  let port: number;

  const PLAN = "# m1\n\n## Spec\nspecs/x.md\n\n- task: P1.1\n  name: a\n  files: [x]\n  owner: lead\n  parallel: false\n  blockedBy: []\n  implements: [FR-001]\n  action: do\n  verify: npm test\n  done: ok\n";
  const projectFile = (project: string, path: string): string => join(root, WORKSPACE, "projects", project, path);
  const write = (path: string, text: string): void => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };

  beforeAll(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "console-pipes-")));
    write("instance.yaml", INSTANCE);
    write(`${WORKSPACE}/workspace.yaml`, "name: main\nsphere: main\nboundary: never-leaves\n");
    for (const project of ["demo", "locked", "todos", "past", "beside"]) {
      const folder = `${WORKSPACE}/projects/${project}`;
      write(`${folder}/project.md`, `# ${project}\n\nA project.\n`);
      write(`${folder}/plans/20260101-m1.md`, PLAN);
      write(`${folder}/specs/x.md`, "# x\n");
      write(`${folder}/state/meta.yaml`, "version: 2\nlastUpdated: x\nactiveMilestones: []\n");
      write(`${folder}/history/2026-01.md`, "# h\n");
      write(`${folder}/todos.md`, "# todos\n");
      write(`${folder}/now.md`, "# now\n");
    }
    write("assistant/activity/events.jsonl", "");
    write("codebases/web/premise.txt", "p\n");
    execFileSync("git", ["init", "-q", join(root, "codebases/web")]);
    write("codebases/web/.git/worktrees/w/gitdir", `${join(root, "codebases/w/.git")}\n`);
    write("home/x", "");
    console_ = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", SERVER], { cwd: PACKAGE, env: { PATH: process.env.PATH, HOME: join(root, "home"), DUNCAN_ROOT: root } });
    port = await new Promise<number>((resolve, reject) => {
      let errors = "";
      console_.stderr!.on("data", (data) => (errors += data));
      console_.stdout!.once("data", (data) => resolve(Number(data)));
      console_.once("exit", () => reject(new Error(errors)));
    });
  }, 60_000);

  afterAll(() => {
    console_?.kill("SIGKILL");
    rmSync(root, { recursive: true, force: true });
  });

  async function ask(path: string, body?: object): Promise<{ status: number; text: string }> {
    const answer = await fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(8_000), ...(body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
    return { status: answer.status, text: await answer.text() };
  }

  /** The pipe is taken away again, so that the next case meets its own alone. */
  async function withPipe(path: string, asked: () => Promise<{ status: number; text: string }>): Promise<{ status: number; text: string }> {
    mkdirSync(dirname(path), { recursive: true });
    rmSync(path, { force: true });
    execFileSync("mkfifo", [path]);
    try {
      const answer = await asked();
      expect((await ask("/knowledge/demo")).status).toBeLessThan(500);
      return answer;
    } finally {
      rmSync(path, { force: true });
    }
  }

  const claim = async (project: string) => ask("/api/claim-task", { project, milestone: "m1", taskId: "P1.1", plan: "20260101-m1.md" });
  const close = async (project: string) => ask("/api/complete", { project, milestone: "m1", outcome: "superseded", reason: "tried" });

  it("shows the timeline", async () => {
    expect((await withPipe(join(root, "assistant/activity/events.jsonl"), () => ask("/timeline/demo/m1"))).status).toBe(200);
  }, 30_000);

  it("shows the cards", async () => {
    expect((await withPipe(projectFile("demo", "state/cards/m1.yaml"), () => ask("/cards/demo/m1"))).status).toBe(200);
  }, 30_000);

  it("shows a card whose premise is a pipe", async () => {
    write(`${WORKSPACE}/projects/demo/state/cards/m2.yaml`, `${CARD}    premises: [{path: codebases/web/premise.txt, hash: x}]\n`);
    const answer = await withPipe(join(root, "codebases/web/premise.txt"), () => ask("/cards/demo/m2"));
    expect([answer.status, answer.text.includes("premise.txt")]).toEqual([200, true]);
  }, 30_000);

  it("shows the rules beside a worktree git lists", async () => {
    expect((await withPipe(join(root, "codebases/web/.git/worktrees/w/gitdir"), () => ask("/rules"))).status).toBe(200);
  }, 30_000);

  it("claims a task whose lock has a pipe as its owner", async () => {
    const lock = projectFile("locked", "state/milestones/m1.yaml.lock");
    const answer = await withPipe(join(lock, "owner"), () => {
      // Older than any holder takes, so the claim takes the lock over instead of waiting for it.
      const past = new Date(Date.now() - 120_000);
      utimesSync(lock, past, past);
      return claim("locked");
    });
    expect(answer.status).toBe(200);
  }, 30_000);

  it.each([".claude/settings.json", "CLAUDE.local.md"])("answers for the rules beside a pipe as a codebase's %s", async (file) => {
    expect((await withPipe(join(root, "codebases/web", file), () => ask("/rules"))).status).toBe(200);
  }, 30_000);

  const ROUND = "round-20261001T090000-aaaaaa";

  it.each([
    ["a benchmark plan", `${WORKSPACE}/benchmarks/plans/${ROUND}.json`],
    // Where placesOf puts the records of an install with an instance file.
    ["a benchmark record", `assistant/benchmarks/runs/${ROUND}/t1--full--1.json`],
  ])("lists the rounds beside a pipe as %s", async (_name, file) => {
    expect((await withPipe(join(root, file), () => ask("/benchmarks"))).status).toBe(200);
  }, 30_000);

  it.each([
    ["the todos", "todos", "todos", "todos.md", 200],
    ["a month of the history", "past", "past", "history/2026-01.md", 500],
    ["another project's page", "beside", "other", "project.md", 200],
  ])("closes a plan beside a pipe as %s", async (_name, project, holder, file, status) => {
    expect((await claim(project)).status).toBe(200);
    const answer = await withPipe(projectFile(holder, file), () => close(project));
    // A history that cannot be read refuses the close, as it did for any other reason.
    expect(answer.status).toBe(status);
  }, 30_000);
});
