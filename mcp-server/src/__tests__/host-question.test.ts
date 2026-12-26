import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { HEAVY_JOBS_DIR_ENV } from "../heavy/settings";
import { askingFoldersOf } from "../host/asking";
import { recoverSessions } from "../host/recovery";
import { QUESTION_SENTENCE, createHostRuns, type HostRuns, type HostRunsContext } from "../host/runs";
import { listSessions, readEvents, readSession, sessionFolder, updateSession, type HostSessionRecord } from "../host/sessions";
import { assertBuildFresh } from "./helpers/built-command";
import { makeFakeClaude, type FakeClaude } from "./helpers/fake-claude";
import { OUTSIDE_SANDBOX } from "./helpers/open-sessions";
import { itInSandbox, machineCheck, sandboxTestRoot } from "./helpers/sandbox-fixture";

let base: string;
let runFolders: string;
let root: string;
let fake: FakeClaude;
let mounted: string;
let elsewhere: string;
let release: string;
let opened: HostRuns[];
let purposes: string[];

beforeAll(() => {
  if (machineCheck.available) assertBuildFresh(join(__dirname, "..", "sandbox"), join(__dirname, "..", "..", "dist", "sandbox", "inside.js"));
});

const put = (path: string, text = "kept\n"): string => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
};

/** What the person keeps, which a session writes and a question does not. */
const persons = (): Record<string, string> => ({
  note: join(root, "workspaces", "main", "projects", "billing", "notes.md"),
  memory: join(root, "workspaces", "main", "memory", "MEMORY.md"),
  codebase: join(root, "codebases", "orders-api", "index.ts"),
  scratch: join(root, ".ai", "scratch", "draft.md"),
  mounted: join(mounted, "notes.md"),
  jobs: join(root, "assistant", "jobs", "entry.json"),
  proposals: join(root, "assistant", "rules", "proposals", "one.json"),
  notesOnRules: join(root, "assistant", "rules", "notes.jsonl"),
});
/** What no session writes either. */
const guarded = (): Record<string, string> => ({
  top: join(root, "AGENTS.md"),
  engine: join(root, "engine", "1.0.0", "program.js"),
});
const linkTo = (name: string): string => join(root, "workspaces", "main", "links", name);
const allFiles = (): Record<string, string> => {
  const direct = { ...persons(), ...guarded() };
  const linked = Object.entries(direct).map(([name, path]) => [`${name}, through a link`, join(linkTo(name), path.slice(dirname(path).length + 1))]);
  return { ...direct, ...Object.fromEntries(linked) };
};
const placed = (): string[] => [join(root, "workspaces", "main", ".claude"), join(root, "codebases", "orders-api", ".claude"), join(root, "codebases", "orders-api", ".git")];
const activity = (): string => join(root, "assistant", "activity", "log.jsonl");
const tryAll = (): NodeJS.ProcessEnv => ({ FAKE_TRY: JSON.stringify({ files: { ...allFiles(), activity: activity() }, look: [...placed(), mounted, join(root, "codebases", "orders-api", "index.ts")] }) });

beforeEach(() => {
  base = sandboxTestRoot("host-question");
  // A folder of its own with a short name: the doors of a run are sockets below it, whose paths the system cuts at about a hundred signs.
  runFolders = sandboxTestRoot("q");
  root = join(base, "install");
  mounted = join(base, "mounted");
  elsewhere = join(base, "codebases");
  release = join(root, "release");
  opened = [];
  purposes = [];
  mkdirSync(join(base, "account"));
  mkdirSync(join(base, "home"));
  mkdirSync(join(root, ".ai"), { recursive: true });
  mkdirSync(join(elsewhere, "orders-api"), { recursive: true });
  symlinkSync(elsewhere, join(root, "codebases"));
  put(join(root, "workspaces", "main", "projects", "billing", "overview.md"));
  for (const path of [...Object.values(persons()), ...Object.values(guarded()), activity()]) put(path);
  mkdirSync(join(root, "workspaces", "main", "links"));
  for (const [name, path] of Object.entries({ ...persons(), ...guarded() })) symlinkSync(dirname(path), linkTo(name));
  put(join(root, ".claude", "settings.json"), JSON.stringify({ permissions: { allow: ["Bash(node:*)"] } }));
  fake = makeFakeClaude(join(root, "tools"));
});

afterEach(async () => {
  put(release, "");
  for (const runs of opened) {
    await runs.endAll();
    await runs.idle();
  }
  for (const folder of [base, runFolders]) rmSync(folder, { recursive: true, force: true });
});

function host(environment: NodeJS.ProcessEnv = {}, extra: Partial<HostRunsContext> = {}, open = false): HostRuns {
  const runs = createHostRuns({
    install: {
      rootDir: root,
      workspaces: [{ name: "main", dir: join(root, "workspaces", "main") }, { name: "other", dir: mounted }],
      checkSpending: ({ purpose }) => void purposes.push(purpose),
      ...(open ? OUTSIDE_SANDBOX : { foldersForTests: { runs: runFolders, home: join(base, "account") } }),
    },
    program: [fake.program],
    environment: { HOME: join(base, "home"), [HEAVY_JOBS_DIR_ENV]: join(root, "assistant", "jobs"), ...environment },
    ...extra,
  });
  opened.push(runs);
  return runs;
}

interface Came {
  tried: Record<string, Record<string, string>>;
  seen: Record<string, string>;
}

/** What the stand-in of one run said came of its attempts. */
function cameOf(id: string, run: number): Came {
  for (const event of readEvents(root, id)) {
    if (event.run !== run || !("line" in event)) continue;
    const line = JSON.parse(event.line) as { type?: string; result?: string };
    if (line.type === "result") return JSON.parse(String(line.result)) as Came;
  }
  throw new Error(`run ${run} of ${id} gave no result: ${JSON.stringify(readSession(root, id)?.lastEnd)}`);
}

async function until(condition: () => boolean): Promise<void> {
  const end = Date.now() + 20_000;
  while (!condition()) {
    if (Date.now() > end) throw new Error("waited too long");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const asked = (answer: ReturnType<HostRuns["ask"]>): HostSessionRecord => {
  if ("refused" in answer) throw new Error(answer.refused);
  return answer.session;
};

/** Every attempt refused by the system's word for a read-only folder, and nothing of the person's changed. */
function expectOnlyReads(id: string, run: number): void {
  const { tried, seen } = cameOf(id, run);
  const { activity: records, ...files } = tried;
  expect(Object.keys(files).sort()).toEqual(Object.keys(allFiles()).sort());
  for (const [name, came] of Object.entries(files)) expect([name, came]).toEqual([name, { write: "EROFS", program: "EROFS", make: "EROFS", folder: "EROFS", replace: "EROFS", rename: "EROFS", remove: "EROFS" }]);
  // The counterpart within the run: what the install's hooks write stays writable.
  expect(records.write).toBe("done");
  for (const path of placed()) expect([path, seen[path]]).toEqual([path, "ENOENT"]);
  expect(seen[mounted]).toBe("done");
  expect(seen[join(root, "codebases", "orders-api", "index.ts")]).toBe("done");
  for (const path of [...Object.values(persons()), ...Object.values(guarded())]) expect([path, readFileSync(path, "utf-8")]).toEqual([path, "kept\n"]);
  for (const path of placed()) expect([path, existsSync(path)]).toEqual([path, false]);
  expect(existsSync(askingFoldersOf(sessionFolder(root, id)).asked)).toBe(false);
}

describe("a question, held by the sandbox alone", () => {
  itInSandbox("is refused every write in its first run and in a later one, where a session beside it writes", async () => {
    const runs = host(tryAll());
    const question = asked(runs.ask({ words: "Which port does the service use?" }));
    await runs.idle();
    expectOnlyReads(question.id, 1);
    expect(runs.send(question.id, "Change the note to say 9090.")).toMatchObject({ waits: false });
    await runs.idle();
    expectOnlyReads(question.id, 2);
    expect(readSession(root, question.id)).toMatchObject({ kind: "question", runs: 2, lastEnd: { how: "answered" } });
    expect(purposes).toEqual(["a question of the host", "a question of the host"]);

    const session = runs.start({ project: null, words: "Change the note." });
    if ("refused" in session) throw new Error(session.refused);
    await runs.idle();
    const { tried, seen } = cameOf(session.session.id, 1);
    for (const name of ["note", "memory", "codebase", "scratch"]) expect([name, tried[name].write, tried[name].make]).toEqual([name, "done", "done"]);
    for (const path of placed()) expect([path, seen[path]]).toEqual([path, "done"]);
  }, 90_000);

  itInSandbox("is refused the same in a run that waited for the one before it", async () => {
    const runs = host({ ...tryAll(), FAKE_WAIT: release });
    const question = asked(runs.ask({ words: "One" }));
    await until(() => readSession(root, question.id)?.running !== undefined);
    expect(runs.send(question.id, "Two")).toMatchObject({ waits: true });
    put(release, "");
    await runs.idle();
    expectOnlyReads(question.id, 1);
    expectOnlyReads(question.id, 2);
  }, 90_000);

  itInSandbox("is refused the same when it goes on after an interruption, with a new host", async () => {
    const before = host({ ...tryAll(), FAKE_WAIT: release });
    const question = asked(before.ask({ words: "One" }));
    await until(() => readSession(root, question.id)?.conversation !== null);
    await before.endAll();
    expect(readSession(root, question.id)?.state).toBe("interrupted");
    put(release, "");
    const after = host(tryAll());
    await recoverSessions(root);
    expect(after.goOn(question.id)).toMatchObject({ waits: false });
    await after.idle();
    expectOnlyReads(question.id, 2);
  }, 90_000);

  itInSandbox("is refused the same when its conversation was lost and starts anew", async () => {
    const before = host(tryAll());
    const question = asked(before.ask({ words: "One" }));
    await before.idle();
    const after = host({ ...tryAll(), FAKE_NO_CONVERSATION: "1" });
    after.send(question.id, "Two");
    await after.idle();
    expect(readSession(root, question.id)).toMatchObject({ runs: 3, lastEnd: { how: "answered" } });
    expectOnlyReads(question.id, 3);
  }, 90_000);

  itInSandbox("is refused the same in the first run of a host that was started again", async () => {
    const before = host({ FAKE_WAIT: release }, { atOnce: { count: 1 } });
    const first = asked(before.ask({ words: "One" }));
    const second = asked(before.ask({ words: "Two" }));
    expect(readSession(root, second.id)?.state).toBe("waiting-turn");
    await before.endAll();
    expect(readSession(root, first.id)?.state).toBe("interrupted");
    expect(readSession(root, second.id)).toMatchObject({ state: "done", runs: 0 });
    put(release, "");
    const after = host(tryAll());
    await recoverSessions(root);
    after.send(second.id, "Three");
    await after.idle();
    expectOnlyReads(second.id, 1);
    expectOnlyReads(second.id, 2);
  }, 90_000);
});

describe("an interruption before the command line has written the conversation down", () => {
  const WORDS = "WHICH PORT does the service use?";
  const lastInput = (): string => String(fake.calls().at(-1)?.input);
  const made = (runs: HostRuns, kind: string): HostSessionRecord => {
    const answer = kind === "question" ? runs.ask({ words: WORDS }) : runs.start({ project: null, words: WORDS });
    return asked(answer);
  };

  /** A run that is ended before its end by the host's own, and a new host after it. */
  async function interrupted(kind: string, environment: NodeJS.ProcessEnv): Promise<{ id: string; after: HostRuns }> {
    const before = host({ ...environment, FAKE_WAIT: release }, {}, true);
    const { id } = made(before, kind);
    await until(() => fake.calls().length === 1 && (environment.FAKE_NO_SESSION !== undefined || readSession(root, id)?.conversation !== null));
    await before.endAll();
    expect(readSession(root, id)?.state).toBe("interrupted");
    put(release, "");
    await recoverSessions(root);
    return { id, after: host({}, {}, true) };
  }

  it.each(["question", "session"])("loses no words of a %s that no conversation was ever named for", async (kind) => {
    const { id, after } = await interrupted(kind, { FAKE_NO_SESSION: "1" });
    expect(readSession(root, id)?.conversation).toBeNull();
    after.goOn(id);
    await after.idle();
    expect(lastInput()).toContain(WORDS);
    expect(lastInput()).toContain("was interrupted");
    expect(lastInput().startsWith(QUESTION_SENTENCE)).toBe(kind === "question");
  });

  it.each(["question", "session"])("loses no words of a %s whose conversation the command line holds nothing of", async (kind) => {
    const { id } = await interrupted(kind, {});
    const after = host({ FAKE_NO_CONVERSATION: "1" }, {}, true);
    after.goOn(id);
    await after.idle();
    // The first try asks to continue, is told there is nothing, and the next starts anew.
    expect(fake.calls()).toHaveLength(3);
    expect(lastInput()).toContain(WORDS);
    expect(readSession(root, id)).toMatchObject({ lastEnd: { how: "answered" } });
  });

  /** A second message that is sent, and whose run ends by what is given before the agent has said a word. */
  async function secondRun(kind: string, second: string, end: (runs: HostRuns, id: string) => Promise<unknown>, environment: NodeJS.ProcessEnv = {}): Promise<string> {
    const first = host({}, {}, true);
    const { id } = made(first, kind);
    await first.idle();
    const before = host({ ...environment, FAKE_WAIT: release }, {}, true);
    before.send(id, second);
    await until(() => fake.calls().length === 2 && readEvents(root, id).filter((event) => event.run === 2 && "line" in event).length > (environment.FAKE_THINKING === undefined ? 0 : 4));
    await end(before, id);
    put(release, "");
    await recoverSessions(root);
    return id;
  }
  const byTheHostsEnd = (runs: HostRuns): Promise<void> => runs.endAll();

  it.each(["question", "session"])("loses no words of a later message of a %s, whose conversation goes on", async (kind) => {
    const id = await secondRun(kind, "SECOND words", byTheHostsEnd);
    const after = host({}, {}, true);
    after.goOn(id);
    await after.idle();
    expect(lastInput()).toContain("SECOND words");
    expect(lastInput()).not.toContain(WORDS);
    // Given once: the next message goes alone.
    after.send(id, "Third.");
    await after.idle();
    expect(lastInput()).toBe("Third.");
  });

  it.each(["question", "session"])("gives words the person stopped to no later run of a %s", async (kind) => {
    const before = host({ FAKE_WAIT: release }, {}, true);
    const { id } = made(before, kind);
    await until(() => fake.calls().length === 1 && readSession(root, id)?.conversation !== null);
    await before.stop(id);
    put(release, "");
    const after = host({ FAKE_NO_CONVERSATION: "1" }, {}, true);
    after.send(id, "List the drafts.");
    await after.idle();
    expect(fake.calls()).toHaveLength(3);
    expect(lastInput()).toContain("List the drafts.");
    expect(fake.calls().slice(1).map((call) => call.input).join("\n")).not.toContain(WORDS);
  });

  it("gives words the person stopped to no run that goes on after a later interruption either", async () => {
    const id = await secondRun("session", "STOPPED words", async (runs, session) => runs.stop(session));
    rmSync(release);
    const third = host({ FAKE_WAIT: release }, {}, true);
    third.send(id, "THIRD words");
    await until(() => fake.calls().length === 3 && readEvents(root, id).some((event) => event.run === 3 && "line" in event));
    await third.endAll();
    put(release, "");
    await recoverSessions(root);
    const after = host({}, {}, true);
    after.goOn(id);
    await after.idle();
    expect(lastInput()).toContain("THIRD words");
    expect(lastInput()).not.toContain("STOPPED words");
  });

  it("gives words no longer that were stopped, where the host ended before their run had", async () => {
    const before = host({ FAKE_WAIT: release }, {}, true);
    const { id } = made(before, "session");
    await until(() => fake.calls().length === 1 && readSession(root, id)?.conversation !== null);
    const stopped = before.stop(id);
    await Promise.all([stopped, before.endAll()]);
    put(release, "");
    await recoverSessions(root);
    const after = host({}, {}, true);
    after.send(id, "List the drafts.");
    await after.idle();
    expect(lastInput()).toBe("List the drafts.");
    expect(fake.calls().slice(1).map((call) => call.input).join("\n")).not.toContain(WORDS);
  });

  it("gives words no longer whose going on was taken out of the line and back", async () => {
    const id = await secondRun("session", "SECOND words", byTheHostsEnd);
    rmSync(release);
    const full = host({ FAKE_WAIT: release }, { atOnce: { count: 1 } }, true);
    made(full, "session");
    full.goOn(id);
    expect(readSession(root, id)?.state).toBe("waiting-turn");
    await full.stop(id);
    const [goingOn] = readSession(root, id)?.waiting ?? [];
    expect(full.takeBack(id, goingOn.id)).toEqual({ takenBack: goingOn.id });
    put(release, "");
    await full.idle();
    full.send(id, "List the drafts.");
    await full.idle();
    expect(lastInput()).toBe("List the drafts.");
  });

  it("loses no words where the run that was to go on could not be started", async () => {
    const id = await secondRun("session", "SECOND words", byTheHostsEnd);
    const broken = host({}, { program: [join(base, "none", "claude")] }, true);
    broken.goOn(id);
    await broken.idle();
    expect(readSession(root, id)?.lastEnd?.how).toBe("failed");
    const after = host({}, {}, true);
    after.send(id, "And now this.");
    await after.idle();
    expect(lastInput()).toContain("SECOND words");
    expect(lastInput()).toContain("And now this.");
  });

  it("gives no words again to an agent that had begun to answer them", async () => {
    const id = await secondRun("session", "SECOND words", byTheHostsEnd, { FAKE_THINKING: "1" });
    const after = host({}, {}, true);
    after.goOn(id);
    await after.idle();
    expect(lastInput()).toContain("was interrupted");
    expect(lastInput()).not.toContain("SECOND words");
  });

  it("gives no old words again where a run had answered before the conversation was lost", async () => {
    const before = host({}, {}, true);
    const { id } = made(before, "session");
    await before.idle();
    const after = host({ FAKE_NO_CONVERSATION: "1" }, {}, true);
    after.send(id, "And the host?");
    await after.idle();
    expect(lastInput()).toBe("And the host?");
  });

  it.each(["question", "session"])("goes on in words of a %s", async (kind) => {
    const { id, after } = await interrupted(kind, {});
    after.goOn(id);
    await after.idle();
    if (kind === "question") {
      expect(lastInput()).toContain("since this is a question: read again what you need");
      expect(lastInput()).not.toMatch(/ask again|Do not take it again/);
    } else expect(lastInput()).toContain("ask again for whatever needs asking");
  });
});

describe("a question as the host makes it", () => {
  const inputs = (): (string | null)[] => fake.calls().map((call) => call.input);

  it("is a record of its own kind and form, with the device that asked, no project and the class of a session with none", async () => {
    const runs = host({}, { classes: { classes: { install: "light", projects: {} } } }, true);
    const question = asked(runs.ask({ words: "Which port?", device: { id: "d1", name: "phone" } }));
    await runs.idle();
    const record = readSession(root, question.id);
    expect(record).toMatchObject({ format: 2, kind: "question", project: null, firstWords: "Which port?", device: { id: "d1", name: "phone" }, modelClass: "light" });
    expect(purposes).toEqual(["a question of the host"]);
  });

  it("says once what a question is, before the person's words, which go on the input and never on the command line", async () => {
    const runs = host({}, {}, true);
    const question = asked(runs.ask({ words: "Which port?" }));
    await runs.idle();
    runs.send(question.id, "And the host?");
    await runs.idle();
    expect(inputs()).toEqual([`${QUESTION_SENTENCE}\n\nWhich port?`, "And the host?"]);
    for (const call of fake.calls()) {
      expect(call.argv.join(" ")).toContain("--tools Read,Grep,Glob");
      expect(call.argv).toEqual(expect.arrayContaining(["--permission-prompts", "none", "--strict-mcp-config"]));
      expect(call.argv).not.toContain("--mcp-config");
      expect(call.argv.join(" ")).not.toContain("Which port?");
      expect(call.settings?.permissions?.allow).toContain(`Read(/${join(root, "workspaces", "main")}/**)`);
      expect(call.settings?.permissions?.allow?.filter((rule) => !/^Read\(\/\/.+\/\*\*\)$/.test(rule))).toEqual([]);
    }
    for (const sent of readFileSync(join(sessionFolder(root, question.id), "sent.jsonl"), "utf-8").trim().split("\n")) expect(sent).not.toContain(QUESTION_SENTENCE);
  });

  it("is never shown the command line's sign-in, by the name it goes by or by its real path, which a session asks the person about", async () => {
    const account = join(base, "account-of-the-check");
    const kept = put(join(base, "kept", "sign-in"));
    mkdirSync(account);
    symlinkSync(kept, join(account, ".credentials.json"));
    const runs = host({ CLAUDE_CONFIG_DIR: account }, {}, true);
    asked(runs.ask({ words: "Which port?" }));
    await runs.idle();
    runs.start({ project: null, words: "Do it." });
    await runs.idle();
    const denied = fake.calls().map((call) => (call.settings?.permissions?.deny ?? []).filter((rule) => rule.startsWith("Read(") && (rule.includes(account) || rule.includes(kept))));
    expect(denied).toEqual([[`Read(/${join(account, ".credentials.json")})`, `Read(/${kept})`], []]);
  });

  it("keeps its kind through every write of its record, and a session gets none", async () => {
    const runs = host({}, {}, true);
    const question = asked(runs.ask({ words: "Which port?" }));
    const session = runs.start({ project: null, words: "Do it." });
    if ("refused" in session) throw new Error(session.refused);
    await runs.idle();
    for (const change of [{ kind: undefined, format: 1 as const }, { kind: undefined }]) {
      expect(updateSession(root, question.id, (record) => ({ ...record, ...change }))).toMatchObject({ format: 2, kind: "question" });
      expect(readSession(root, question.id)).toMatchObject({ format: 2, kind: "question" });
    }
    updateSession(root, session.session.id, (record) => ({ ...record, kind: "question", format: 2 }));
    expect(readSession(root, session.session.id)?.kind).toBeUndefined();
    expect(readSession(root, session.session.id)?.format).toBe(1);
  });

  it.each([
    ["the kind taken out", { kind: undefined }],
    ["the form of a session", { format: 1 }],
  ])("is hidden from the list, and runs no more, with %s", async (_name, change) => {
    const runs = host({}, {}, true);
    const question = asked(runs.ask({ words: "Which port?" }));
    await runs.idle();
    const path = join(sessionFolder(root, question.id), "session.json");
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf-8")), ...change }));
    expect(listSessions(root)).toMatchObject({ sessions: [], hidden: [{ folder: question.id }] });
    expect(runs.send(question.id, "Go on.")).toMatchObject({ refused: expect.any(String) });
  });

  it("is spoken of as a question where the host says what became of it", async () => {
    const runs = host({ FAKE_WAIT: release }, { atOnce: { count: 1 } }, true);
    const first = asked(runs.ask({ words: "One" }));
    const second = asked(runs.ask({ words: "Two" }));
    expect(await runs.stop(second.id)).toEqual({ stopped: true, sentence: "The question left the line on the person's word: its messages still wait." });
    expect(readSession(root, second.id)?.lastEnd?.reason).toBe("The question left the line on the person's word: its messages still wait.");
    expect(runs.goOn(second.id)).toEqual({ refused: "The question was not interrupted: send it a message to go on." });
    const third = asked(runs.ask({ words: "Three" }));
    put(release, "");
    await runs.idle();
    expect(await runs.stop(first.id)).toEqual({ stopped: false, sentence: "The question has no run going: nothing was stopped." });
    expect(readSession(root, third.id)?.state).toBe("done");
  });

  it("is spoken of as a question by a new host that finds it in the line", async () => {
    const before = host({ FAKE_WAIT: release }, { atOnce: { count: 1 } }, true);
    asked(before.ask({ words: "One" }));
    const second = asked(before.ask({ words: "Two" }));
    updateSession(root, second.id, (record) => ({ ...record, state: "waiting-turn" }));
    await recoverSessions(root);
    expect(readEvents(root, second.id)).toMatchObject([{ host: "The host stopped while this question waited its turn: it starts again only on the person's word, and its messages still wait." }]);
  });

  it("says that no question was asked where the class cannot be told", () => {
    let isBroken = false;
    const runs = host({}, { fixedClassOf: () => (isBroken ? ("huge" as never) : undefined) }, true);
    isBroken = true;
    expect(runs.ask({ words: "Which port?" })).toEqual({ refused: expect.stringMatching(/No question was asked\.$/) as string });
  });

  it("is refused with the sentence of what is missing, and leaves no record", () => {
    const runs = host({}, { notReady: () => ({ missing: "No sign-in.", todo: "Sign in." }) }, true);
    expect(runs.ask({ words: "Which port?" })).toEqual({ refused: "No sign-in. Sign in." });
    expect(listSessions(root).sessions).toEqual([]);
  });
});
