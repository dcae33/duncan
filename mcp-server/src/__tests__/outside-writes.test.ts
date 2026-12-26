import { execFile } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { promisify } from "node:util";
import { writeHiddenTests } from "../benchmark/grade-code";
import { writeSensorState } from "../governor/claude-sensor";
import { writeRequest } from "../host/asking";
import { historyMove } from "../room/history";
import { RULES_EVENTS_FILE, recordEvents } from "../rules/events";
import { appendJsonLine } from "../utils/jsonl-store";
import { NotPlainPlace, appendPlain, replacePlain, writePlain } from "../utils/plain-write";
import { git } from "./helpers/benchmark-fixture";
import { sandboxTestRoot } from "./helpers/sandbox-fixture";

/**
 * A program of the engine outside a session writes at a path a session can write without following a
 * link that stands there. The class is held over the source: every call that writes goes through the
 * helper, or its file is listed with why no session can write where it writes.
 */

let base: string;
let outside: string;
let inside: string;

beforeEach(() => {
  base = sandboxTestRoot("outside-writes");
  outside = join(base, "letter");
  inside = join(base, "record");
  writeFileSync(outside, "my letter\n");
  mkdirSync(inside);
});

afterEach(() => rmSync(base, { recursive: true, force: true }));

/** A link to the file outside, standing where a record is written. */
function linkAt(path: string): string {
  mkdirSync(join(path, ".."), { recursive: true });
  symlinkSync(outside, path);
  return path;
}

function expectWritten(path: string, content: RegExp | string): void {
  expect(readFileSync(outside, "utf-8")).toBe("my letter\n");
  expect(lstatSync(path).isFile()).toBe(true);
  expect(readFileSync(path, "utf-8")).toMatch(content);
}

describe("each writer, with a link where it writes", () => {
  it("a write, an append and a replacement leave the file the link leads to and write their own", () => {
    for (const [name, write] of [["one", writePlain], ["two", appendPlain], ["three", replacePlain]] as const) {
      const path = linkAt(join(inside, name));
      write(path, "record\n");
      expectWritten(path, "record\n");
    }
  });

  it("a pipe where a file is written is taken away as a link is, and stops nothing", async () => {
    const path = join(inside, "pipe");
    await promisify(execFile)("mkfifo", [path]);
    appendPlain(path, "line\n");
    expectWritten(path, "line\n");
  });

  it("the record of the rules, the log of activity and the sensor's state", async () => {
    const events = linkAt(join(base, RULES_EVENTS_FILE));
    expect(recordEvents(base, [{ at: "2026-01-01T00:00:00Z", kind: "said", rule: "short", place: "main", step: "Bash", session: null }])).toBe(true);
    expectWritten(events, /"rule":"short"/);
    const activity = linkAt(join(inside, "events.jsonl"));
    expect(await appendJsonLine(activity, { kind: "turn-start" })).toBe(true);
    expectWritten(activity, /turn-start/);
    const state = linkAt(join(inside, "context-budget.json"));
    expect(await writeSensorState(state, { sessions: {} }, new Date())).toBe(true);
    expectWritten(state, /sessions/);
  });

  it("what a session asks of the person, which keeps the name that is taken", () => {
    linkAt(join(inside, "toolu_01.json"));
    expect(writeRequest(inside, { id: "toolu_01", tool: "Bash", input: {} })).toBe(false);
    expect(writeRequest(inside, { id: "toolu_02", tool: "Bash", input: {} })).toBe(true);
    expect(readFileSync(outside, "utf-8")).toBe("my letter\n");
  });

  it("a move to the history, which reads and writes nothing a link leads to outside the project", async () => {
    const project = join(inside, "bakery");
    mkdirSync(join(project, "history"), { recursive: true });
    const move = () => historyMove({ rootDir: inside, projectDir: project, project: "bakery", file: "todos.md", today: "2026-12-24", take: ["## A"] });
    symlinkSync(outside, join(project, "todos.md"));
    await expect(move()).rejects.toThrow("leads out of the project");
    rmSync(join(project, "todos.md"));
    writeFileSync(join(project, "todos.md"), "## A\n\nwords\n## B\n");
    symlinkSync(outside, join(project, "history", "2026-12.md"));
    await expect(move()).rejects.toThrow("leads out of the project");
    expect(readFileSync(outside, "utf-8")).toBe("my letter\n");
    expect(readdirSync(join(project, "history"))).toEqual(["2026-12.md"]);
  });

  it("the hidden tests of a benchmark, put into a copy that keeps the run's links", async () => {
    const repository = join(base, "repository");
    mkdirSync(join(repository, "test"), { recursive: true });
    writeFileSync(join(repository, "test", "hidden.js"), "hidden\n");
    git(repository, ["init", "-q"]);
    git(repository, ["add", "-A"]);
    git(repository, ["commit", "-qm", "shipped"]);
    const atFile = join(base, "copy-one");
    linkAt(join(atFile, "test", "hidden.js"));
    await writeHiddenTests(repository, "HEAD", atFile, ["test/hidden.js"]);
    expectWritten(join(atFile, "test", "hidden.js"), "hidden\n");

    const elsewhere = join(base, "elsewhere");
    const atFolder = join(base, "copy-two");
    mkdirSync(elsewhere);
    mkdirSync(atFolder);
    symlinkSync(elsewhere, join(atFolder, "test"));
    await expect(writeHiddenTests(repository, "HEAD", atFolder, ["test/hidden.js"])).rejects.toThrow(NotPlainPlace);
    expect(readdirSync(elsewhere)).toEqual([]);
  });
});

describe("with no link there", () => {
  it("each writes as before, a log that is there is added to, and two at once lose no line", async () => {
    const log = join(inside, "log");
    writePlain(log, "first\n");
    appendPlain(log, "second\n");
    expect(readFileSync(log, "utf-8")).toBe("first\nsecond\n");
    replacePlain(log, "whole\n");
    expect(readFileSync(log, "utf-8")).toBe("whole\n");
    expect(readdirSync(inside)).toEqual(["log"]);
    writePlain(join(inside, "deep", "er", "file"), "made\n", { within: inside });
    expect(existsSync(join(inside, "deep", "er", "file"))).toBe(true);

    const many = join(inside, "many");
    await Promise.all(["a", "b"].map((who) => Promise.all(Array.from({ length: 100 }, async (_, index) => appendJsonLine(many, { who, index })))));
    expect(readFileSync(many, "utf-8").trim().split("\n")).toHaveLength(200);
  });
});

/** Calls that write, append, copy or open for writing. One that makes a new file, where nothing may stand, and one that opens to read, are safe by themselves. */
const WRITES = /(?<![.\w])(writeFile|writeFileSync|appendFile|appendFileSync|copyFile|copyFileSync|cp|cpSync|createWriteStream|open|openSync)\s*\(/;
const SAFE_BY_ITSELF = /flag: "wx"|"wx"\)|, "r"\)|O_RDONLY/;

const PERSON = "a command the person runs by hand, on files no session is writing";
const HOST_RECORDS = "the host's own records under assistant/host or assistant/models, which are read-only to every session";
const SESSION_FOLDER = "the starter's own session folder under /var/tmp, which no session is shown";
const NEW_FOLDER = "a folder made just before for this work, which no session has been in";
const RELEASE = "the release build, in a tree of its own that no session of the host writes";
const TEST_RECORDS = "assistant/tests, which is read-only to every session";

/** Each file that still writes by itself, with why no session can write where it does. */
const LISTED: Record<string, string> = {
  "benchmark/run-dir.ts": "a copy of a build into a run folder that is being made, before any session",
  "benchmark/copy-run.ts": "writes only into a new copy of the runner's own; what is written into it afterwards goes through the helper",
  "benchmark/side.ts": NEW_FOLDER,
  "evals/recall-eval.ts": "assistant/evals, which is read-only to every session",
  "hand-over/place.ts": "the folder two installs share, outside the install, which no session is shown; each file is made new under a name of its own and linked into place",
  "hand-over/table.ts": "assistant/hand-over, over which every sandbox lays an empty folder that cannot be written",
  "host/instance.ts": HOST_RECORDS,
  "host/runs.ts": HOST_RECORDS,
  "host/sessions.ts": HOST_RECORDS,
  "instance-migration/apply.ts": PERSON,
  "models/hold.ts": HOST_RECORDS,
  "models/limit.ts": "the spending limit at the install's root, which is read-only to every session",
  "models/session.ts": SESSION_FOLDER,
  "models/setup.ts": "config.json at the install's root, which is read-only to every session",
  "models/spending.ts": HOST_RECORDS,
  "product/export.ts": NEW_FOLDER,
  "release/archive.ts": RELEASE,
  "release/build.ts": RELEASE,
  "release/record.ts": RELEASE,
  "release/stage.ts": RELEASE,
  "release/walk-newcomer.ts": RELEASE,
  "release/walk-wrong-use.ts": RELEASE,
  "review/copy.ts": "the reviewer's copy, a new folder outside, and what is kept of it under assistant/reviews, which is read-only to every session",
  "sandbox/bubblewrap.ts": SESSION_FOLDER,
  "sandbox/rules.ts": "what is placed before the sandbox is built, each made new or in the session's own folder",
  "self-improving/launcher.ts": "the launcher at the install's root, which is read-only to every session",
  "self-improving/skill-copy.ts": PERSON,
  "tasks/claimed-state.ts": "a copy of an index in a temporary folder of its own",
  "tasks/proof-without.ts": "a copy of the code from before in a new temporary folder",
  "tests-for/known-failures.ts": TEST_RECORDS,
  "tests-for/night-failed.ts": TEST_RECORDS,
  "tests-for/passed.ts": TEST_RECORDS,
  "upgrade/engine-paths.ts": PERSON,
  "upgrade/migrations/001-legacy-to-main.ts": PERSON,
  "upgrade/state.ts": PERSON,
};

const sources = join(__dirname, "..");

function files(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? (entry.name === "__tests__" ? [] : files(join(folder, entry.name))) : entry.name.endsWith(".ts") ? [join(folder, entry.name)] : []));
}

/** The lines of a file that write by themselves; a comment and an import write nothing. */
const writing = (path: string): string[] =>
  readFileSync(path, "utf-8")
    .split("\n")
    .filter((line) => !/^\s*(\*|\/\/|\/\*|import )/.test(line) && WRITES.test(line) && !SAFE_BY_ITSELF.test(line));

describe("every writer of the engine", () => {
  const writers = files(sources)
    .filter((path) => writing(path).length > 0)
    .map((path) => relative(sources, path))
    .filter((path) => path !== join("utils", "plain-write.ts"));

  it("goes through the helper, or stands in the list with why no session can write there", () => {
    expect(writers.filter((path) => LISTED[path] === undefined)).toEqual([]);
  });

  it("lists no file that writes nothing by itself", () => {
    expect(Object.keys(LISTED).filter((path) => !writers.includes(path))).toEqual([]);
  });
});
