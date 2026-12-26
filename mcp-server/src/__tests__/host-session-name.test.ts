import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import type { IncomingHttpHeaders } from "node:http";
import { request } from "node:https";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

let TEST_ROOT: string;
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, engineDir: TEST_ROOT, domain: "it", projectsDir: join(TEST_ROOT, "domains", "it", "projects"), codebasesDir: join(TEST_ROOT, "codebases") };
  },
}));

import { askingFoldersOf, writeRequest } from "../host/asking";
import { endHost, startHost, type HostOptions, type HostStart } from "../host/instance";
import { openTerminalCode } from "../host/pairing";
import { PASS_HEADER } from "../host/pass";
import { recoverSessions } from "../host/recovery";
import { createHostRuns, type HostRuns, type HostRunsContext } from "../host/runs";
import { listSessions, readEvents, readSession, sessionFolder, updateSession, type HostSessionRecord } from "../host/sessions";
import { makeCertificate } from "./helpers/certificates";
import { makeFakeClaude, type FakeClaude } from "./helpers/fake-claude";
import { openLink } from "./helpers/open-link";
import { OUTSIDE_SANDBOX } from "./helpers/open-sessions";
import { releasedRecordSchema } from "./helpers/released-session-record";

/** A session started for a name: every act on it asks for that name, and tells nothing of it to another's. */

jest.setTimeout(20_000);

const PASS = "Kq7#vZ2m!Rt9xLp4Wd8sHf3nGb6cJy1aUe5o";
const NOWHERE = "f".repeat(32);

let base: string;
let root: string;
let hold: string;
let fake: FakeClaude;
let started: HostRuns[];

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "host-session-name-")));
  root = join(base, "install");
  TEST_ROOT = root;
  hold = join(base, "hold");
  mkdirSync(join(root, "workspaces", "main", "projects", "billing"), { recursive: true });
  mkdirSync(hold);
  fake = makeFakeClaude(base);
  started = [];
});

/** Nothing here waits without an end, so a case that fails frees the machine at once. */
function within<T>(waited: Promise<T>, what: string): Promise<T> {
  let timer: NodeJS.Timeout;
  const late = new Promise<never>((_resolve, reject) => (timer = setTimeout(() => reject(new Error(`waited too long for ${what}`)), 8_000)));
  return Promise.race([waited, late]).finally(() => clearTimeout(timer));
}

afterEach(async () => {
  // Ended and not waited for: a run a failed case left held would never end by itself.
  await within(Promise.all(started.map((runs) => runs.endAll())), "the runs' end");
  rmSync(base, { recursive: true, force: true });
});

const install = (): HostRunsContext["install"] => ({ rootDir: root, workspaces: [{ name: "main", dir: join(root, "workspaces", "main") }], checkSpending: () => undefined, ...OUTSIDE_SANDBOX });

function hostRuns(given: Partial<HostRunsContext> = { runBy: "program" }): HostRuns {
  const runs = createHostRuns({ install: install(), program: [fake.program], environment: { FAKE_HOLD: hold }, approvalProgram: ["/usr/bin/node", "/engine/index.js"], ...given });
  started.push(runs);
  return runs;
}

async function until(condition: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 10_000;
  while (!condition()) {
    if (Date.now() > end) throw new Error(`waited too long for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const heldPids = (): number[] => readdirSync(hold).filter((name) => name.endsWith(".held")).map((name) => Number(name.split(".")[0]));
function releaseAll(): void {
  for (const pid of heldPids()) writeFileSync(join(hold, `${pid}.release`), "");
}

const record = (id: string): HostSessionRecord => readSession(root, id) as HostSessionRecord;

/** Every file of the session's folder with its bytes. */
const bytesOf = (id: string): Record<string, string> =>
  Object.fromEntries(
    readdirSync(sessionFolder(root, id), { withFileTypes: true, recursive: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .map((file) => [relative(sessionFolder(root, id), file), readFileSync(file, "base64")]),
  );

function sessionIn(answer: ReturnType<HostRuns["start"]>): string {
  if (!("session" in answer)) throw new Error(answer.refused);
  return answer.session.id;
}

interface Asking {
  id: string;
  message: string;
}

/** A session whose run is held, with a step and a question that wait for the person and one message that waits. */
async function busySession(runs: HostRuns, name: string | undefined): Promise<Asking> {
  const before = heldPids().length;
  const id = sessionIn(runs.start({ project: "billing", words: "Do the work.", ...(name === undefined ? {} : { name }) }));
  await until(() => heldPids().length > before && record(id).running?.group !== undefined, "the run");
  const { asked } = askingFoldersOf(sessionFolder(root, id));
  writeRequest(asked, { id: "toolu_step", tool: "Bash", input: { command: "touch a" } });
  writeRequest(asked, { id: "toolu_question", tool: "AskUserQuestion", input: { questions: [{ question: "Which format?", header: "Format", options: [{ label: "Summary", description: "Short" }, { label: "Full", description: "Long" }] }] } });
  await until(() => record(id).held?.length === 2, "both held");
  const sent = runs.send(id, "One more thing.", name);
  if (!("message" in sent)) throw new Error(sent.refused);
  return { id, message: sent.message.id };
}

type Act = (runs: HostRuns, session: Asking, name?: string) => unknown;

/** In an order in which each can still be done after those before it. */
const ACTS: [string, Act][] = [
  ["the answer to a step", (runs, { id }, name) => runs.approvals.answerStep(id, "toolu_step", { decision: "allow" }, name)],
  ["the answer to a question", (runs, { id }, name) => runs.approvals.answerQuestion(id, "toolu_question", { decision: "answer", answers: { "Which format?": { choices: ["Summary"] } } }, name)],
  ["a message", (runs, { id }, name) => runs.send(id, "More.", name)],
  ["a message taken back", (runs, { id, message }, name) => runs.takeBack(id, message, name)],
  ["a stop", (runs, { id }, name) => runs.stop(id, name)],
  ["going on", (runs, { id }, name) => runs.goOn(id, name)],
];

const needsName = (id: string, kind: "session" | "question" = "session"): string => `The ${kind} ${id} was started for a name: the act must give it. Nothing was done.`;
const noSession = (id: string): string => `There is no session ${id} in this host.`;

/** What the act says of a session, whichever way its answer carries a sentence. */
const sentenceOf = (answer: unknown): unknown => {
  const given = answer as { refused?: string; sentence?: string; stopped?: boolean };
  return given.refused ?? (given.stopped === false ? given.sentence : answer);
};

/** The answer for another's session, and for an identifier that does not exist, with that identifier put in the other's place. */
async function asNowhere(act: Act, runs: HostRuns, session: Asking, name: string | undefined, nowhere = NOWHERE): Promise<[string, string]> {
  const theirs = JSON.stringify(await act(runs, session, name));
  const none = JSON.stringify(await act(runs, { ...session, id: nowhere }, name)).replaceAll(nowhere, session.id);
  return [theirs, none];
}

async function refusedAll(act: Act, runs: HostRuns, session: Asking): Promise<void> {
  for (const name of ["Bea", "ada", "Ada ", ""]) {
    const [theirs, none] = await asNowhere(act, runs, session, name);
    expect({ name, answer: theirs }).toEqual({ name, answer: none });
    expect(sentenceOf(JSON.parse(theirs))).toBe(noSession(session.id));
  }
  expect((await asNowhere(act, runs, session, "Bea", "../x"))[0]).toContain(noSession(session.id));
  expect(sentenceOf(await act(runs, { ...session, id: "../x" }, "Ada"))).toBe(noSession("../x"));
  expect(sentenceOf(await act(runs, session, undefined))).toBe(needsName(session.id));
}

describe("each act on a session that has a name", () => {
  it("is refused with another name, with other capitals and with none, changes no byte and ends nothing; with the name it is done", async () => {
    const runs = hostRuns();
    const session = await busySession(runs, "Ada");
    const before = bytesOf(session.id);
    for (const [what, act] of ACTS) {
      await refusedAll(act, runs, session);
      expect({ what, bytes: bytesOf(session.id) }).toEqual({ what, bytes: before });
    }
    expect(record(session.id).running).toBeDefined();
    const [step, question, send, takeBack, stop] = ACTS.map(([, act]) => act);
    expect(step(runs, session, "Ada")).toMatchObject({ answered: { decision: "allow" } });
    expect(question(runs, session, "Ada")).toMatchObject({ answered: { decision: "answer" } });
    expect(send(runs, session, "Ada")).toMatchObject({ waits: true });
    expect(takeBack(runs, session, "Ada")).toEqual({ takenBack: session.message });
    expect(await within(Promise.resolve(stop(runs, session, "Ada")), "the stop")).toMatchObject({ stopped: true });
  }, 60_000);

  it("is refused in the same way for going on, before anything of the session's state is told, and done with the name", async () => {
    const runs = hostRuns();
    const id = sessionIn(runs.start({ project: null, words: "Hello.", name: "Ada" }));
    await until(() => heldPids().length === 1, "the run");
    releaseAll();
    await within(runs.idle(), "the runs");
    const goOn = ACTS[5][1];
    // Not interrupted: another's is still not told so.
    await refusedAll(goOn, runs, { id, message: "" });
    updateSession(root, id, (present) => ({ ...present, state: "interrupted" }));
    const before = bytesOf(id);
    await refusedAll(goOn, runs, { id, message: "" });
    expect(bytesOf(id)).toEqual(before);
    expect(goOn(runs, { id, message: "" }, "Ada")).toHaveProperty("message");
    await until(() => heldPids().length === 2, "the second run");
  }, 60_000);

  it("leaves another's session in the line where it is when its stop is asked", async () => {
    const runs = hostRuns({ runBy: "program", atOnce: { count: 1 } });
    sessionIn(runs.start({ project: null, words: "First.", name: "Ada" }));
    const second = sessionIn(runs.start({ project: null, words: "Second.", name: "Ada" }));
    const before = bytesOf(second);
    expect(await runs.stop(second, "Bea")).toEqual({ stopped: false, sentence: noSession(second) });
    expect(await runs.stop(second)).toEqual({ stopped: false, sentence: needsName(second) });
    expect(bytesOf(second)).toEqual(before);
    expect(await runs.stop(second, "Ada")).toMatchObject({ stopped: true });
  }, 60_000);

  it("says question of a question", async () => {
    const runs = hostRuns();
    const id = sessionIn(runs.ask({ words: "What is this?", name: "Ada" }));
    expect(record(id)).toMatchObject({ format: 3, kind: "question", name: "Ada" });
    expect(runs.send(id, "And?")).toEqual({ refused: needsName(id, "question") });
    expect(runs.send(id, "And?", "Bea")).toEqual({ refused: noSession(id) });
  });
});

describe("a session that has no name", () => {
  it("is refused for every act given one, as a session that does not exist, and is written as before", async () => {
    const runs = hostRuns();
    const session = await busySession(runs, undefined);
    expect(record(session.id).format).toBe(1);
    expect(record(session.id)).not.toHaveProperty("name");
    const before = bytesOf(session.id);
    for (const [, act] of ACTS) {
      const [theirs, none] = await asNowhere(act, runs, session, "Ada");
      expect(theirs).toBe(none);
      expect(sentenceOf(JSON.parse(theirs))).toBe(noSession(session.id));
    }
    expect(bytesOf(session.id)).toEqual(before);
    expect(ACTS[0][1](runs, session, undefined)).toMatchObject({ answered: { decision: "allow" } });
  }, 60_000);
});

describe("which host it is", () => {
  const startedNothing = (answer: unknown, sentence: RegExp): void => {
    expect(answer).toEqual({ refused: expect.stringMatching(sentence) as string });
    expect(listSessions(root)).toEqual({ sessions: [], hidden: [] });
  };

  it.each([
    ["the person's", { runBy: "person" as const }],
    ["one nobody said the kind of", {}],
  ])("%s takes no name at a start", (_which, given) => {
    const runs = hostRuns(given);
    startedNothing(runs.start({ project: null, words: "Hello.", name: "Ada" }), /^This host takes no name/);
    startedNothing(runs.ask({ words: "What?", name: "Ada" }), /^This host takes no name/);
  });

  it("is strict where nobody said, and lets the person act without a name on their own, where a wrong one is still refused", async () => {
    const id = sessionIn(hostRuns().start({ project: null, words: "Hello.", name: "Ada" }));
    await until(() => heldPids().length === 1, "the run");
    releaseAll();
    await within(started[0].idle(), "the runs");
    expect(hostRuns({}).send(id, "Again.")).toEqual({ refused: needsName(id) });
    const persons = hostRuns({ runBy: "person" });
    expect(persons.send(id, "Again.", "Bea")).toEqual({ refused: noSession(id) });
    expect(persons.send(id, "Again.")).toHaveProperty("message");
    expect(record(id).name).toBe("Ada");
  });

  it.each<[unknown, string]>([["", "nothing"], [" Ada", "a space before"], ["Ada ", "a space after"], ["A\u0000da", "a zero sign"], ["Ada\n", "a line's end"], ["Ad\tda", "a tab"], ["Adá", "a sign outside plain ASCII"], ["x".repeat(201), "201 signs"], [null, "null"], [["Ada"], "a list"], [7, "a number"]])("starts nothing for the name %j, which is %s", (name) => {
    const runs = hostRuns();
    startedNothing(runs.start({ project: null, words: "Hello.", name: name as string }), /^That is not a name/);
    startedNothing(runs.ask({ words: "What?", name: name as string }), /^That is not a name/);
  });

  it.each(["x", "x".repeat(200), "Ada Lovelace", "a@b.c/~!"])("takes the name %j", (name) => {
    expect(record(sessionIn(hostRuns().start({ project: null, words: "Hello.", name }))).name).toBe(name);
  });
});

describe("the name in the record", () => {
  it("is there after an interruption and after the host was started again", async () => {
    const runs = hostRuns();
    const id = sessionIn(runs.start({ project: null, words: "Hello.", name: "Ada" }));
    await until(() => heldPids().length === 1, "the run");
    await within(runs.endAll(), "the end");
    expect(record(id)).toMatchObject({ format: 3, name: "Ada", state: "interrupted" });
    await recoverSessions(root);
    const later = hostRuns();
    expect(record(id)).toMatchObject({ format: 3, name: "Ada" });
    expect(later.goOn(id)).toEqual({ refused: needsName(id) });
    expect(later.goOn(id, "Ada")).toHaveProperty("message");
    await until(() => heldPids().length === 2, "the second run");
    releaseAll();
    await within(later.idle(), "the runs");
    expect(record(id)).toMatchObject({ format: 3, name: "Ada", state: "done" });
  }, 60_000);

  it("hides the record from a reader of the released format, a session's and a question's", () => {
    const runs = hostRuns();
    const ids = [sessionIn(runs.start({ project: null, words: "Hello.", name: "Ada" })), sessionIn(runs.ask({ words: "What?", name: "Ada" }))];
    for (const id of ids) {
      expect(releasedRecordSchema.safeParse(record(id)).success).toBe(false);
      // Not even without the name: the format alone hides it.
      const { name: _name, ...unnamed } = record(id);
      expect(releasedRecordSchema.safeParse(unnamed).success).toBe(false);
    }
    const unnamed = sessionIn(runs.start({ project: null, words: "Hello." }));
    expect(releasedRecordSchema.safeParse(record(unnamed)).success).toBe(true);
  });
});

/** The setting was taken out: the sessions a program started are now in the person's own host. */
describe("after the setting was taken out", () => {
  const hosts: HostStart[] = [];
  let folder: string;

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), "host-session-name-host-"));
  });
  afterEach(async () => {
    for (const host of hosts.splice(0)) if (host.started) await within(endHost(root, host), "the host's end");
    await rm(folder, { recursive: true, force: true });
  });

  async function start(options: HostOptions): Promise<Extract<HostStart, { started: true }>> {
    const { rootDir: _root, ...given } = install();
    const host = await startHost(root, 0, { ...options, runs: { program: [fake.program], install: given } });
    hosts.push(host);
    if (!host.started) throw new Error(host.sentence);
    return host;
  }

  /** A session and a question a program's host left, done. */
  async function leftByProgram(): Promise<string> {
    const passFile = join(folder, "pass");
    writeFileSync(passFile, `${PASS}\n`, { mode: 0o600 });
    const host = await start({ program: { passFile } });
    const id = sessionIn(host.runs.start({ project: null, words: "Hello.", name: "Ada" }));
    await within(host.runs.idle(), "the runs");
    await within(endHost(root, host), "the host's end");
    hosts.length = 0;
    return id;
  }

  it("the person's acts need no name by the link, and a wrong one is refused", async () => {
    const id = await leftByProgram();
    const host = await start({});
    const address = `http://127.0.0.1:${host.handle.port}`;
    const headers = { ...(await within(openLink(host.link), "the link")), "content-type": "application/json", origin: address };
    const sent = await fetch(`${address}/api/session-send`, { method: "POST", headers, body: JSON.stringify({ session: id, text: "Again." }), signal: AbortSignal.timeout(5_000) });
    expect(sent.status).toBe(200);
    expect(host.runs.send(id, "And.", "Bea")).toEqual({ refused: noSession(id) });
    expect(host.runs.start({ project: null, words: "Hello.", name: "Ada" })).toHaveProperty("refused");
    await within(host.runs.idle(), "the runs");
    expect(readEvents(root, id).length).toBeGreaterThan(0);
    expect(record(id)).toMatchObject({ name: "Ada", runs: 2 });
  }, 60_000);

  it("the person's acts need no name from a paired device", async () => {
    const id = await leftByProgram();
    const port = await new Promise<number>((resolve) => {
      const probe = createServer().listen(0, "127.0.0.1", () => {
        const { port: free } = probe.address() as AddressInfo;
        probe.close(() => resolve(free));
      });
    });
    const files = makeCertificate(folder);
    const host = await start({ network: { name: "duncan.test", address: "127.0.0.1", port, ...files } });
    const post = (path: string, headers: Record<string, string>, body: unknown): Promise<{ status: number; headers: IncomingHttpHeaders; body: string }> =>
      new Promise((resolve, reject) => {
        const text = JSON.stringify(body);
        const sent = request(
          { host: "127.0.0.1", port, path, method: "POST", servername: "duncan.test", ca: readFileSync(files.certificateFile, "utf-8"), agent: false, headers: { host: `duncan.test:${port}`, origin: `https://duncan.test:${port}`, "content-type": "application/json", "content-length": String(Buffer.byteLength(text)), ...headers } },
          (response) => {
            let answer = "";
            response.on("data", (chunk: Buffer) => (answer += chunk.toString()));
            response.on("end", () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: answer }));
          },
        );
        sent.setTimeout(5_000, () => sent.destroy(new Error(`no answer from ${path}`)));
        sent.on("error", reject);
        sent.end(text);
      });
    const paired = await post("/pair", {}, { code: openTerminalCode(root, new Date()).code, name: "a phone" });
    expect(paired.status).toBe(200);
    const device = { cookie: String(paired.headers["set-cookie"]).split(";")[0], [PASS_HEADER]: (JSON.parse(paired.body) as { second: string }).second };
    expect((await post("/api/session-send", device, { session: id, text: "Again." })).status).toBe(200);
    await within(host.runs.idle(), "the runs");
    expect(record(id)).toMatchObject({ name: "Ada", runs: 2 });
  }, 60_000);
});
