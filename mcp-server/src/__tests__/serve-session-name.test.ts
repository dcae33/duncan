import { chmodSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { request, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

let TEST_ROOT: string;
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, engineDir: TEST_ROOT, domain: "it", projectsDir: join(TEST_ROOT, "domains", "it", "projects"), codebasesDir: join(TEST_ROOT, "codebases") };
  },
}));

import { SESSION_READS, hostAddresses } from "../dashboard/server";
import { endHost, startHost, type HostStart } from "../host/instance";
import { appendEvent, createSession, listSessions, readSession, sessionFolder, sessionsFolder, updateSession, type HostSessionRecord } from "../host/sessions";
import { makeFakeClaude } from "./helpers/fake-claude";
import { openLink } from "./helpers/open-link";
import { OUTSIDE_SANDBOX } from "./helpers/open-sessions";

/** The addresses of sessions asked for one name: each shows and does only what is that name's, and tells nothing of another's. */

jest.setTimeout(20_000);

const PASS = "Kq7#vZ2m!Rt9xLp4Wd8sHf3nGb6cJy1aUe5o";
const NOWHERE = "f".repeat(32);
/** A name no session can carry, and how each reads in an address. */
const WRONG_NAMES = ["", "%20Ada", "Ada%20", "Ada+", "A%00da", "Ada%0A", "Ad%C3%A1", "x".repeat(201)];

let folder: string;
let host: Extract<HostStart, { started: true }> | undefined;
let headers: Record<string, string>;

/** Nothing here waits without an end, so a case that fails frees the machine at once. */
function within<T>(waited: Promise<T>, what: string): Promise<T> {
  let timer: NodeJS.Timeout;
  const late = new Promise<never>((_resolve, reject) => (timer = setTimeout(() => reject(new Error(`waited too long for ${what}`)), 8_000)));
  return Promise.race([waited, late]).finally(() => clearTimeout(timer));
}

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "serve-session-name-"));
  TEST_ROOT = join(folder, "install");
  mkdirSync(join(TEST_ROOT, "domains", "it", "projects"), { recursive: true });
});
afterEach(async () => {
  if (host !== undefined) await within(endHost(TEST_ROOT, host), "the host's end");
  host = undefined;
  await rm(folder, { recursive: true, force: true });
});

async function start(kind: "program" | "person", atOnce?: number): Promise<void> {
  const passFile = join(folder, "pass");
  writeFileSync(passFile, `${PASS}\n`);
  chmodSync(passFile, 0o600);
  const started = await within(
    startHost(TEST_ROOT, 0, { ...(kind === "program" ? { program: { passFile } } : {}), runs: { program: [makeFakeClaude(folder).program], ...(atOnce === undefined ? {} : { atOnce: { count: atOnce }, environment: { FAKE_HOLD: folder } }), install: { workspaces: [], checkSpending: () => undefined, ...OUTSIDE_SANDBOX } } }),
    "the host's start",
  );
  if (!started.started) throw new Error(started.sentence);
  host = started;
  headers = kind === "program" ? { authorization: `Bearer ${PASS}` } : { ...(await within(openLink(started.link), "the link")), origin: `http://127.0.0.1:${started.handle.port}` };
}

interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

/** A stream is known by its head and its first words. */
function ask(path: string, method = "GET", body?: unknown, more: Record<string, string> = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const text = body === undefined ? undefined : JSON.stringify(body);
    const sent = request({ host: "127.0.0.1", port: host?.handle.port, path, method, agent: false, headers: { ...headers, ...(text === undefined ? {} : { "content-type": "application/json", "content-length": String(Buffer.byteLength(text)) }), ...more } }, (response) => {
      let read = "";
      const done = (): void => {
        const { date: _date, ...others } = response.headers;
        resolve({ status: response.statusCode ?? 0, headers: others, body: read });
      };
      const isStream = String(response.headers["content-type"]).startsWith("text/event-stream");
      response.on("data", (chunk: Buffer) => {
        read += chunk.toString();
        if (isStream && read.includes("event: state")) {
          done();
          response.destroy();
        }
      });
      response.on("end", done);
    });
    sent.setTimeout(5_000, () => sent.destroy(new Error(`no answer from ${path}`)));
    sent.on("error", reject);
    sent.end(text);
  });
}

const data = async (path: string): Promise<unknown> => JSON.parse((await ask(path)).body);

/** A session as a host left it, waiting for its person since the minute given. */
function left(name: string | undefined, change: Partial<HostSessionRecord> = {}): string {
  const { id } = createSession(TEST_ROOT, { project: null, firstWords: `the words of ${name ?? "nobody"}`, ...(name === undefined ? {} : { name }) });
  updateSession(TEST_ROOT, id, (record) => ({ ...record, ...change }));
  appendEvent(TEST_ROOT, id, { run: 1, at: "2026-12-20T10:00:00.000Z", host: `A line of ${name ?? "nobody"}.` });
  return id;
}

const waitingSince = (minute: number): Partial<HostSessionRecord> => ({ state: "waiting-for-person", held: [{ id: "toolu_1", tool: "Bash", input: { command: "touch a" }, at: `2026-12-20T10:0${minute}:00.000Z`, run: 1 }] });

interface Sessions {
  ada: string;
  adaWaiting: string;
  bea: string;
  nobody: string;
}

function sessions(): Sessions {
  const ada = left("Ada", { state: "waiting-turn", place: 3 });
  const adaWaiting = left("Ada", waitingSince(2));
  const bea = left("Bea", waitingSince(3));
  const nobody = left(undefined, waitingSince(1));
  return { ada, adaWaiting, bea, nobody };
}

const listed = async (query: string): Promise<{ sessions: HostSessionRecord[]; hidden?: unknown }> => (await data(`/host/sessions${query}`)) as { sessions: HostSessionRecord[]; hidden?: unknown };
const idsOf = async (query: string): Promise<string[]> => (await listed(query)).sessions.map((record) => record.id).sort();

describe("the table of the reads of sessions", () => {
  it("says of every read whether it takes a name and whether it is part of what a program is promised, and makes the list of addresses", () => {
    const addresses = hostAddresses(NOWHERE).filter((entry) => entry.method === "GET").map((entry) => entry.path);
    for (const read of SESSION_READS) {
      const address = read.address(NOWHERE);
      expect({ address, takesName: typeof read.takesName, isSurface: typeof read.isSurface }).toEqual({ address, takesName: "boolean", isSurface: "boolean" });
      expect(addresses).toContain(address);
      expect(read.of(address)).toBeDefined();
    }
    const ofSessions = addresses.filter((path) => /^\/(host|sessions|desk)(\/|$)/.test(path));
    expect(ofSessions.filter((path) => !SESSION_READS.some((read) => read.of(path) !== undefined))).toEqual([]);
    expect(SESSION_READS.filter((read) => read.isSurface).map((read) => read.address("{id}"))).toEqual(["/host/sessions", "/host/sessions/{id}", "/host/sessions/{id}/events", "/host/sessions/{id}/stream", "/host/waiting", "/host/surface"]);
    // The number of the surface is the one read of it that tells of no session.
    expect(SESSION_READS.filter((read) => read.takesName)).toEqual(SESSION_READS.filter((read) => read.isSurface && read.address("") !== "/host/surface"));
  });

  it("refuses at every read that takes a name a name of a wrong form, and one given twice, whether the session is there or not", async () => {
    await start("program");
    const { ada } = sessions();
    for (const read of SESSION_READS.filter((entry) => entry.takesName)) {
      const queries = [...WRONG_NAMES.map((name) => `name=${name}`), "name", "name=Ada&name=Ada", "name=Bea&name=Ada"];
      for (const query of queries) {
        const answer = await ask(`${read.address(ada)}?${query}`);
        expect({ query, address: read.address(ada), status: answer.status }).toEqual({ query, address: read.address(ada), status: 400 });
        expect(answer).toEqual(await ask(`${read.address(NOWHERE)}?${query}`));
        expect(answer.body).not.toContain("the words of");
      }
    }
  });
});

describe("a read given a name", () => {
  it("lists that name's sessions alone, with no place in the line and nothing of what could not be read", async () => {
    await start("program");
    const { ada, adaWaiting, bea, nobody } = sessions();
    const damaged = createSession(TEST_ROOT, { project: null, firstWords: "damaged", name: "Bea" }).id;
    writeFileSync(join(sessionFolder(TEST_ROOT, damaged), "session.json"), "{");
    const all = await listed("");
    expect(await idsOf("")).toEqual([ada, adaWaiting, bea, nobody].sort());
    expect(all.hidden).toEqual([{ folder: damaged, reason: "its record cannot be read" }]);
    expect(all.sessions.find((record) => record.id === ada)?.place).toBe(3);

    expect(await idsOf("?name=Ada")).toEqual([ada, adaWaiting].sort());
    expect(await idsOf("?name=Bea")).toEqual([bea]);
    for (const query of ["?name=ada", "?name=Cy", "?name=Ada%20Lovelace"]) expect(await data(`/host/sessions${query}`)).toEqual({ sessions: [] });
    const theirs = await listed("?name=Ada");
    expect(Object.keys(theirs)).toEqual(["sessions"]);
    expect(theirs.sessions.filter((record) => "place" in record)).toEqual([]);
    expect(readdirSync(sessionsFolder(TEST_ROOT))).toContain(damaged);
  });

  it("shows one session, its events and its stream to its own name, with no place in the line, and all of it with no name", async () => {
    await start("program");
    const { ada } = sessions();
    const { place: _place, ...record } = readSession(TEST_ROOT, ada) as HostSessionRecord;
    expect(await data(`/host/sessions/${ada}?name=Ada`)).toEqual(record);
    expect(await data(`/host/sessions/${ada}`)).toEqual({ ...record, place: 3 });
    expect(await data(`/host/sessions/${ada}/events?name=Ada`)).toEqual(await data(`/host/sessions/${ada}/events`));
    expect((await ask(`/host/sessions/${ada}/events?name=Ada&after=x`)).status).toBe(400);
    const stateOf = async (query: string): Promise<unknown> => JSON.parse(/event: state\ndata: (.*)\n/.exec((await ask(`/host/sessions/${ada}/stream${query}`)).body)?.[1] ?? "null");
    expect(await stateOf("?name=Ada")).toEqual(record);
    expect(await stateOf("")).toEqual({ ...record, place: 3 });
  });

  it("answers another's session byte for byte as one that does not exist, before anything else is judged", async () => {
    await start("program");
    const { ada, nobody } = sessions();
    const asked: [string, Record<string, string>][] = [
      ["?name=Bea", {}],
      ["/events?name=Bea", {}],
      ["/stream?name=Bea", {}],
      ["/events?name=Bea&after=x", {}],
      ["/stream?after=x&name=Bea", {}],
      ["/stream?name=Bea", { "last-event-id": "x" }],
      ["?name=ada", {}],
    ];
    for (const [rest, more] of asked) {
      const none = await ask(`/host/sessions/${NOWHERE}${rest}`, "GET", undefined, more);
      expect(none).toMatchObject({ status: 404, body: "Session not found" });
      for (const id of [ada, nobody, "..%2Fx", "zz"]) expect({ rest, id, answer: await ask(`/host/sessions/${id}${rest}`, "GET", undefined, more) }).toEqual({ rest, id, answer: none });
    }
  });

  it("counts the sessions of the name that wait for their person, and says which has waited longest; with no name, of all", async () => {
    await start("program");
    const { adaWaiting, bea, nobody } = sessions();
    expect(await data("/host/waiting")).toEqual({ count: 3, oldest: nobody });
    expect(await data("/host/waiting?name=Ada")).toEqual({ count: 1, oldest: adaWaiting });
    expect(await data("/host/waiting?name=Bea")).toEqual({ count: 1, oldest: bea });
    expect(await data("/host/waiting?name=Cy")).toEqual({ count: 0, oldest: null });
    const earlier = left("Bea", waitingSince(0));
    expect(await data("/host/waiting?name=Bea")).toEqual({ count: 2, oldest: earlier });
  });

  it("on a program's host is refused with a query entry the read does not know, so a misspelt name never answers for all", async () => {
    await start("program");
    const { ada } = sessions();
    for (const read of SESSION_READS.filter((entry) => entry.isSurface)) {
      for (const query of ["Name=Ada", "names=Ada", "NAME=Ada", "name=Ada&x=1", "%20name=Ada"]) {
        const answer = await ask(`${read.address(ada)}?${query}`);
        expect({ query, address: read.address(ada), status: answer.status }).toEqual({ query, address: read.address(ada), status: 400 });
        expect(answer.body).not.toContain("the words of");
      }
    }
    // The console's own pages take no name, and none is passed over there.
    for (const read of SESSION_READS.filter((entry) => !entry.takesName)) expect({ address: read.address(ada), status: (await ask(`${read.address(ada)}?name=Bea`)).status }).toEqual({ address: read.address(ada), status: 400 });
    expect((await ask(`/sessions/${ada}`)).status).toBe(200);
    expect((await ask(`/sessions/${ada}/items?after=0`)).status).toBe(200);
  });
});

/** Each act on a session by its address, with a body of its form. */
const ACTS: Record<string, (session: string) => Record<string, unknown>> = {
  "session-send": (session) => ({ session, text: "More." }),
  "session-take-back": (session) => ({ session, message: "m1" }),
  "session-stop": (session) => ({ session }),
  "session-go-on": (session) => ({ session }),
  "session-answer-step": (session) => ({ session, step: "toolu_9", decision: "allow" }),
  "session-answer-question": (session) => ({ session, step: "toolu_9", decision: "refuse" }),
};
const STARTS: Record<string, Record<string, unknown>> = { "session-start": { project: null, words: "Hello." }, "session-ask": { words: "What is this?" } };

const write = (command: string, body: unknown, query = ""): Promise<Answer> => ask(`/api/${command}${query}`, "POST", body);
const errorOf = (answer: Answer): string => (JSON.parse(answer.body) as { error: string }).error;

describe("a write given a name", () => {
  it("is walked here for every write of a session the host answers", () => {
    const writes = hostAddresses(NOWHERE).map((entry) => entry.path).filter((path) => path.startsWith("/api/session-"));
    expect(writes.sort()).toEqual([...Object.keys(ACTS), ...Object.keys(STARTS)].map((command) => `/api/${command}`).sort());
  });

  it("starts a session and a question with it, and nothing with a name of a wrong form", async () => {
    await start("program");
    for (const [command, body] of Object.entries(STARTS)) {
      for (const name of [null, ["Ada"], 7, "", " Ada", "Ada ", "A\u0000da", "x".repeat(201), {}]) {
        const answer = await write(command, { ...body, name });
        expect({ command, name, status: answer.status }).toEqual({ command, name, status: 400 });
        expect(errorOf(answer)).toMatch(/^That is not a name/);
      }
    }
    expect(listSessions(TEST_ROOT)).toEqual({ sessions: [], hidden: [] });
    for (const [command, body] of Object.entries(STARTS)) {
      const answer = await write(command, { ...body, name: "Ada" });
      expect(answer.status).toBe(200);
      const { session } = JSON.parse(answer.body) as { session: { id: string } };
      expect(readSession(TEST_ROOT, session.id)?.name).toBe("Ada");
    }
    await within(host!.runs.idle(), "the runs");
  });

  it("acts on its own session, and answers another's byte for byte as one that does not exist", async () => {
    await start("program");
    const { ada, nobody } = sessions();
    for (const [command, body] of Object.entries(ACTS)) {
      for (const id of [ada, nobody]) {
        const theirs = await write(command, { ...body(id), name: "Bea" });
        const none = await write(command, { ...body(NOWHERE), name: "Bea" });
        expect({ command, ...theirs, body: theirs.body }).toEqual({ command, ...none, body: none.body.replaceAll(NOWHERE, id) });
        expect(errorOf(theirs)).toBe(`There is no session ${id} in this host.`);
      }
      expect({ command, error: errorOf(await write(command, body(ada))) }).toEqual({ command, error: `The session ${ada} was started for a name: the act must give it. Nothing was done.` });
    }
    expect((await write("session-send", { session: ada, text: "More.", name: "Ada" })).status).toBe(200);
    expect(errorOf(await write("session-answer-step", { ...ACTS["session-answer-step"](ada), name: "Ada" }))).toContain("holds no step");
    await within(host!.runs.idle(), "the runs");
  });

  it("refuses a name of a wrong form as such before the session is looked for, and a body of a wrong form by its form", async () => {
    await start("program");
    const { ada } = sessions();
    for (const [command, body] of Object.entries(ACTS)) {
      for (const name of [null, ["Ada"], 7, "Ada "]) {
        const theirs = await write(command, { ...body(ada), name });
        expect({ command, name, answer: theirs }).toEqual({ command, name, answer: await write(command, { ...body(NOWHERE), name }) });
        expect(errorOf(theirs)).toMatch(/^That is not a name/);
      }
      expect(errorOf(await write(command, { ...body(ada), name: null, more: 1 }))).toMatch(/^The request is not of the form/);
    }
  });

  it("takes its name in the body alone: one in the address is refused and nothing is done", async () => {
    await start("program");
    const { ada, nobody } = sessions();
    const before = readFileSync(join(sessionFolder(TEST_ROOT, nobody), "session.json"), "utf-8");
    for (const query of ["?name=Ada", "?name=Ada&name=Ada", "?Name=Ada", "?x=1"]) {
      for (const [command, body] of Object.entries({ ...STARTS, ...Object.fromEntries(Object.entries(ACTS).map(([command, body]) => [command, body(nobody)])) })) {
        for (const given of [body, { ...body, name: "Ada" }]) {
          const answer = await write(command, given, query);
          expect({ command, query, status: answer.status, error: errorOf(answer) }).toEqual({ command, query, status: 400, error: expect.stringContaining("in the body") as string });
        }
      }
    }
    expect(readFileSync(join(sessionFolder(TEST_ROOT, nobody), "session.json"), "utf-8")).toBe(before);
    expect(listSessions(TEST_ROOT).sessions).toHaveLength(4);
    expect(readSession(TEST_ROOT, ada)?.waiting).toEqual([]);
  });
});

describe("the person's own host", () => {
  it("answers its pages and reads as before, on a session that has a name too, and judges a name where one is given", async () => {
    await start("person");
    const { ada, adaWaiting, bea, nobody } = sessions();
    expect(await idsOf("")).toEqual([ada, adaWaiting, bea, nobody].sort());
    expect(await idsOf("?Name=Ada")).toEqual(await idsOf(""));
    expect(await idsOf("?name=Ada")).toEqual([ada, adaWaiting].sort());
    for (const path of ["/", `/sessions/${ada}`, `/sessions/${ada}?name=Bea`, `/sessions/${ada}/items?after=0`, `/host/sessions/${ada}`, `/host/sessions/${ada}/events`]) expect({ path, status: (await ask(path)).status }).toEqual({ path, status: 200 });
    expect((await ask(`/host/sessions/${ada}?name=Bea`)).status).toBe(404);
    expect((await ask(`/host/sessions?name=Ada%20`)).status).toBe(400);
  });

  it("takes the person's acts with no name, refuses a wrong one, and starts nothing for a name", async () => {
    await start("person");
    const { ada } = sessions();
    expect(errorOf(await write("session-send", { session: ada, text: "More.", name: "Bea" }))).toBe(`There is no session ${ada} in this host.`);
    expect(errorOf(await write("session-start", { ...STARTS["session-start"], name: "Ada" }))).toMatch(/^This host takes no name/);
    expect((await write("session-send", { session: ada, text: "More." })).status).toBe(200);
    expect((await write("session-send", { session: ada, text: "And.", name: "Ada" })).status).toBe(200);
    await within(host!.runs.idle(), "the runs");
  });
});

describe("the answer to a start or a question given a name", () => {
  it.each(["session-start", "session-ask"])("tells no place in the line, from %s", async (command) => {
    await start("program", 1);
    const body = command === "session-start" ? { project: null, words: "Hello." } : { words: "What is this?" };
    // The one place is taken, so what comes after waits in the line.
    await ask("/api/session-start", "POST", { project: null, words: "Hold the place.", name: "Bea" });
    const named = JSON.parse((await ask(`/api/${command}`, "POST", { ...body, name: "Ada" })).body) as { session: Record<string, unknown> };
    expect(named.session.state).toBe("waiting-turn");
    expect(named.session).not.toHaveProperty("place");
    const unnamed = JSON.parse((await ask(`/api/${command}`, "POST", body)).body) as { session: Record<string, unknown> };
    expect(unnamed.session.place).toBe(2);
  });
});
