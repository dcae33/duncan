import { chmodSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

let TEST_ROOT: string;
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, engineDir: TEST_ROOT, domain: "it", projectsDir: join(TEST_ROOT, "domains", "it", "projects"), codebasesDir: join(TEST_ROOT, "codebases") };
  },
}));

import { SESSION_READS, hostAddresses, type SessionRead } from "../dashboard/server";
import { makeAskingFolders } from "../host/approvals";
import { endHost, startHost, type HostStart } from "../host/instance";
import type { HostRuns } from "../host/runs";
import { COST_KINDS, ENDED_HOW, RUN_ENDS, SESSION_STATES, appendEvent, createSession, readSession, sessionFolder, updateSession, type HostSessionRecord } from "../host/sessions";
import { READS, REFUSAL, SURFACE_PARTS, SURFACE_VERSION, WRITES, formSentence, type WriteCommand } from "../host/surface";
import { makeFakeClaude } from "./helpers/fake-claude";
import { MODEL_CLASSES } from "../utils/model-classes";
import { OUTSIDE_SANDBOX } from "./helpers/open-sessions";
import { ADDRESSES, standInProgram, type Asked, type StandInProgram } from "./helpers/stand-in-program";

/**
 * What is promised under the surface's number, held against a running host: every promised request is
 * sent and has to be taken, and every real answer has to be of the promised form and name nothing else.
 */

jest.setTimeout(60_000);

const PASS = "Kq7#vZ2m!Rt9xLp4Wd8sHf3nGb6cJy1aUe5o";
const NOWHERE = "f".repeat(32);

type Form = string | { [key: string]: unknown };
interface Promise1 {
  version: number;
  parts: string[];
  types: Record<string, Form>;
  refusals: Record<string, Form>;
  reads: Record<string, { query: string[]; answers?: Form; events?: Record<string, Form> }>;
  writes: Record<string, { takes: Record<string, Form>[]; answers: Form }>;
}
const promised = (): Promise1 => JSON.parse(readFileSync(join(__dirname, "data", `host-surface-${SURFACE_VERSION}.json`), "utf-8")) as Promise1;

const isOptional = (field: string): boolean => field.endsWith("?");
const bare = (field: string): string => field.replace(/\?$/, "");

/** How a value is not of a form, and which fields of the form the value holds, by the type or the place that names them. */
function judge(types: Promise1["types"], form: Form, value: unknown, place: string): { breaches: string[]; seen: string[] } {
  const wrong = (why: string): { breaches: string[]; seen: string[] } => ({ breaches: [`${place} ${why}: ${JSON.stringify(value)}`], seen: [] });
  const fine = { breaches: [], seen: [] };
  if (typeof form === "string") {
    if (form.includes("|")) return form.split("|").some((one) => judge(types, one, value, place).breaches.length === 0) ? fine : wrong(`is not ${form}`);
    if (form in types) return judge(types, types[form], value, form);
    if (form === "any") return value === undefined ? wrong("is missing") : fine;
    if (form === "null") return value === null ? fine : wrong("is not null");
    return typeof value === form ? fine : wrong(`is not a ${form}`);
  }
  if ("is" in form) return value === form.is ? fine : wrong(`is not ${JSON.stringify(form.is)}`);
  if ("values" in form) return (form.values as unknown[]).includes(value) ? fine : wrong(`is none of ${JSON.stringify(form.values)}`);
  if ("list" in form) {
    if (!Array.isArray(value)) return wrong("is not a list");
    const each = value.map((one) => judge(types, form.list as Form, one, place));
    return { breaches: each.flatMap((one) => one.breaches), seen: each.flatMap((one) => one.seen) };
  }
  if ("either" in form) {
    const tried = (form.either as Form[]).map((one, index) => judge(types, one, value, `${place}(${index})`));
    return tried.find((one) => one.breaches.length === 0) ?? wrong("is of none of the forms");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return wrong("is not an object");
  const given = value as Record<string, unknown>;
  const fields = Object.entries(form as Record<string, Form>);
  const breaches = Object.keys(given)
    .filter((field) => !fields.some(([named]) => bare(named) === field))
    .map((field) => `${place} holds ${field}, which is not written down`);
  const seen: string[] = [];
  for (const [field, expected] of fields) {
    const name = bare(field);
    if (!(name in given)) {
      if (!isOptional(field)) breaches.push(`${place} has no ${name}`);
      continue;
    }
    const inner = judge(types, expected, given[name], `${place}.${name}`);
    breaches.push(...inner.breaches);
    seen.push(`${place}.${name}`, ...inner.seen);
  }
  return { breaches, seen };
}

/** Every field a form names, by the same places. */
function fieldsOf(types: Promise1["types"], form: Form, place: string): string[] {
  if (typeof form === "string") return form in types ? fieldsOf(types, types[form], form) : [];
  if ("is" in form || "values" in form) return [];
  if ("list" in form) return fieldsOf(types, form.list as Form, place);
  if ("either" in form) return (form.either as Form[]).flatMap((one, index) => fieldsOf(types, one, `${place}(${index})`));
  return Object.entries(form as Record<string, Form>).flatMap(([field, expected]) => [`${place}.${bare(field)}`, ...fieldsOf(types, expected, `${place}.${bare(field)}`)]);
}

let folder: string;
let hold: string;
let host: Extract<HostStart, { started: true }> | undefined;
let program: StandInProgram;

function within<T>(waited: Promise<T>, what: string): Promise<T> {
  let timer: NodeJS.Timeout;
  const late = new Promise<never>((_resolve, reject) => (timer = setTimeout(() => reject(new Error(`waited too long for ${what}`)), 8_000)));
  return Promise.race([waited, late]).finally(() => clearTimeout(timer));
}

async function until(condition: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 8_000;
  while (!condition()) {
    if (Date.now() > end) throw new Error(`waited too long for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "host-surface-"));
  TEST_ROOT = join(folder, "install");
  hold = join(folder, "hold");
  mkdirSync(join(TEST_ROOT, "workspaces", "main", "projects", "billing"), { recursive: true });
  mkdirSync(hold);
  const passFile = join(folder, "pass");
  writeFileSync(passFile, `${PASS}\n`);
  chmodSync(passFile, 0o600);
  // A key pays, since no cap can be held on a subscription.
  const keyFile = join(folder, "key");
  writeFileSync(keyFile, "sk-a-key-of-the-test-only\n", { mode: 0o600 });
  writeFileSync(join(TEST_ROOT, "config.json"), JSON.stringify({ models: { signIn: "key", credentialFile: keyFile } }));
  const started = await within(
    startHost(TEST_ROOT, 0, {
      program: { passFile },
      pingMs: 50,
      runs: { program: [makeFakeClaude(folder).program], environment: { FAKE_HOLD: hold }, atOnce: { count: 40 }, approvalProgram: ["/usr/bin/node", "/engine/index.js"], install: { workspaces: [{ name: "main", dir: join(TEST_ROOT, "workspaces", "main") }], checkSpending: () => undefined, ...OUTSIDE_SANDBOX } },
    }),
    "the host's start",
  );
  if (!started.started) throw new Error(started.sentence);
  host = started;
  program = standInProgram(host.handle.port, PASS);
});
afterEach(async () => {
  if (host !== undefined) await within(endHost(TEST_ROOT, host), "the host's end");
  host = undefined;
  await rm(folder, { recursive: true, force: true });
});

const AT = "2026-12-20T10:00:00.000Z";
const QUESTION = { question: "Which format?", header: "Format", options: [{ label: "Summary", description: "Short" }, { label: "Full" }], multiSelect: false };
const STEP = { id: "toolu_step", tool: "Bash", input: { command: "touch a" }, at: AT, run: 1 };
const ASKED = { id: "toolu_question", tool: "AskUserQuestion", input: { questions: [QUESTION] }, at: AT, run: 1, questions: [QUESTION] };

/** A session as a host left it; with a name or without one. */
function left(name: string | undefined, change: Partial<HostSessionRecord> = {}): string {
  const { id } = createSession(TEST_ROOT, { project: null, firstWords: "the words", ...(name === undefined ? {} : { name }) });
  updateSession(TEST_ROOT, id, (record) => ({ ...record, ...change }));
  makeAskingFolders(TEST_ROOT, id);
  return id;
}

/** A session with every field a record can hold, and events of both kinds. */
function full(name: string | undefined): string {
  const { id } = createSession(TEST_ROOT, { kind: "question", project: null, firstWords: "the words", device: { id: "d1", name: "a phone" }, modelClass: "standard", ...(name === undefined ? {} : { name }) });
  updateSession(TEST_ROOT, id, (record) => ({
    ...record,
    state: "waiting-turn",
    conversationNote: "Started anew.",
    waiting: [{ id: "m0", text: "a message", at: AT, by: "host", capUsd: 2 }],
    ended: [
      { run: 1, startedAt: AT, endedAt: AT, how: "cut", reason: "its cap", atCap: true, capUsd: 2, costUsd: 2, costIs: "cap" },
      { run: 2, startedAt: AT, endedAt: AT, how: "interrupted", costIs: "unknown" },
    ],
    place: 2,
    behindName: true,
    conversationCostUsd: 0.5,
    uncountedUsd: 0.1,
    lastEnd: { how: "failed", at: AT, reason: "a fault" },
    lastLine: "a line",
    running: { number: 1, startedAt: AT, host: { pid: 1, processStarted: null, pidSpace: null, boot: null } },
    held: [STEP, ASKED],
    waited: ["toolu_step"],
    lostConnection: true,
  }));
  appendEvent(TEST_ROOT, id, { run: 1, at: AT, line: "{}" });
  appendEvent(TEST_ROOT, id, { run: 1, at: AT, host: "A line of the host." });
  return id;
}

const namedBody = (name: string | undefined): { name?: string } => (name === undefined ? {} : { name });

/** A session whose run is going. */
async function running(name: string | undefined): Promise<string> {
  const before = readdirSync(hold).length;
  const reply = await program.ask("POST /api/session-start", { body: { project: null, words: "Hello.", modelClass: "standard", ...namedBody(name) } });
  const { session } = JSON.parse(reply.text) as { session: { id: string } };
  await until(() => readdirSync(hold).length > before && readSession(TEST_ROOT, session.id)?.running?.group !== undefined, "the run");
  return session.id;
}

/** For each write, requests with only what has to be given and with all that may be, each on a session made for it. */
const REQUESTS: Record<string, (name: string | undefined) => Promise<Record<string, unknown>[]> | Record<string, unknown>[]> = {
  "/api/session-start": (name) => [
    { project: name === undefined ? null : "billing", words: "Hello.", ...(name === undefined ? {} : { name, modelClass: "light" }) },
    ...(name === undefined ? [] : [{ project: "billing", words: "Hello.", name, modelClass: "light", capUsd: 2, reach: { read: [], write: [] } }]),
    ...(name === undefined ? [] : [{ project: null, words: "Hello.", modelClass: "standard", name, reach: { read: [join(TEST_ROOT, "workspaces", "main", "projects", "billing")], write: [] } }]),
    ...MODEL_CLASSES.map((modelClass) => ({ project: null, words: "Hello.", modelClass, ...namedBody(name) })),
  ],
  "/api/session-ask": (name) => [{ words: "What is this?", ...namedBody(name) }, ...(name === undefined ? [] : [{ words: "And this?", name, capUsd: 2 }])],
  "/api/session-send": (name) => [{ session: left(name), text: "More.", ...namedBody(name) }, ...(name === undefined ? [] : [{ session: left(name), text: "More.", name, capUsd: 2 }])],
  "/api/session-take-back": (name) => [{ session: left(name, { waiting: [{ id: "m1", text: "one", at: AT }] }), message: "m1", ...namedBody(name) }],
  "/api/session-stop": async (name) => [{ session: await running(name), ...namedBody(name) }],
  "/api/session-go-on": (name) => [{ session: left(name, { state: "interrupted" }), ...namedBody(name) }, ...(name === undefined ? [] : [{ session: left(name, { state: "interrupted" }), name, capUsd: 2 }])],
  "/api/session-answer-step": (name) => {
    const waiting = (): string => left(name, { state: "waiting-for-person", held: [STEP] });
    return [
      { session: waiting(), step: STEP.id, decision: "allow", ...namedBody(name) },
      { session: waiting(), step: STEP.id, decision: "refuse", ...(name === undefined ? {} : { words: "Not now.", name }) },
    ];
  },
  "/api/session-answer-question": (name) => {
    const waiting = (): string => left(name, { state: "waiting-for-person", held: [ASKED] });
    return [
      { session: waiting(), step: ASKED.id, decision: "answer", answers: { [QUESTION.question]: { choices: ["Full"] } }, ...namedBody(name) },
      { session: waiting(), step: ASKED.id, decision: "refuse", ...(name === undefined ? {} : { words: "Choose yourself.", name }) },
    ];
  },
};

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
};

/** Everything a running host does otherwise than promised. */
async function breachesOf(promise: Promise1): Promise<string[]> {
  const breaches: string[] = [];
  const seen = new Set<string>();
  const hold1 = (form: Form, value: unknown, place: string): void => {
    const judged = judge(promise.types, form, value, place);
    breaches.push(...judged.breaches);
    for (const field of judged.seen) seen.add(field);
  };
  const statedBy = (path: string): { safeParse: (value: unknown) => { success: boolean } } | undefined => Object.values(READS).find((read) => read.path === path)?.answers;
  const isStated = (statement: { safeParse: (value: unknown) => { success: boolean } } | undefined, value: unknown, place: string): void => {
    if (statement !== undefined && !statement.safeParse(value).success) breaches.push(`${place} is not of the form the surface states`);
  };

  const listed = hostAddresses("{id}")
    .filter((entry) => (entry.method === "GET" ? SESSION_READS.some((read) => read.isSurface && read.address("{id}") === entry.path) : entry.path.startsWith("/api/session-")))
    .map((entry) => `${entry.method} ${entry.path}`);
  const written = [...Object.keys(promise.reads).map((path) => `GET ${path}`), ...Object.keys(promise.writes).map((path) => `POST ${path}`)];
  breaches.push(...listed.filter((address) => !written.includes(address)).map((address) => `${address} is answered and not written down`));
  breaches.push(...written.filter((address) => !listed.includes(address)).map((address) => `${address} is written down and not listed`));

  const reach = { read: [], write: [join(TEST_ROOT, "workspaces", "main")] };
  createSession(TEST_ROOT, { project: null, firstWords: "with a reach", reach });
  const unnamed = full(undefined);
  const named = full("Ada");
  left(undefined, { state: "waiting-for-person", held: [STEP] });
  const damaged = createSession(TEST_ROOT, { project: null, firstWords: "damaged" }).id;
  writeFileSync(join(sessionFolder(TEST_ROOT, damaged), "session.json"), "{");

  for (const [path, read] of Object.entries(promise.reads)) {
    const mayBeGiven = read.query.map(bare);
    const variants: Asked[] = [
      { id: unnamed, query: {} },
      { id: named, query: Object.fromEntries(mayBeGiven.map((entry) => [entry, entry === "name" ? "Ada" : "0"])) },
    ];
    for (const asked of variants) {
      const place = `GET ${path}${Object.keys(asked.query ?? {}).length === 0 ? "" : " with its query"}`;
      if (read.events !== undefined) {
        const events = await program.follow(asked, Object.keys(read.events));
        breaches.push(...Object.keys(read.events).filter((kind) => !events.some((found) => found.event === kind)).map((kind) => `${place} sent no event ${kind}`));
        const stated = (READS.stream.answers as unknown as { shape: Record<string, { safeParse: (value: unknown) => { success: boolean } }> }).shape;
        for (const { event, id, data } of events) {
          const value = id === undefined ? data : { id, data };
          if (!(event in read.events)) breaches.push(`${place} sends the event ${event}, which is not written down`);
          else {
            hold1(read.events[event], value, `${path} ${event}`);
            isStated(stated[event], value, `${place} ${event}`);
          }
        }
        continue;
      }
      const reply = await program.ask(`GET ${path}`, asked);
      if (reply.status !== 200) breaches.push(`${place} was refused: ${reply.status} ${reply.text}`);
      else {
        hold1(read.answers as Form, parsed(reply.text), path);
        isStated(statedBy(path), parsed(reply.text), place);
      }
    }
  }

  for (const [path, write] of Object.entries(promise.writes)) {
    const make = REQUESTS[path];
    if (make === undefined) continue;
    const bodies = [...(await make(undefined)), ...(await make("Ada"))];
    for (const form of write.takes) {
      const all = Object.keys(form).map(bare).sort().join();
      const needed = Object.keys(form).filter((field) => !isOptional(field)).sort().join();
      for (const keys of [all, needed]) {
        if (!bodies.some((body) => Object.keys(body).sort().join() === keys)) breaches.push(`POST ${path} was not tried with exactly ${keys}`);
      }
    }
    for (const form of write.takes) {
      for (const [field, expected] of Object.entries(form)) {
        if (typeof expected !== "object" || !("values" in expected)) continue;
        for (const value of expected.values as unknown[]) {
          if (!bodies.some((body) => body[bare(field)] === value)) breaches.push(`POST ${path} was not tried with ${bare(field)} ${String(value)}`);
        }
      }
    }
    for (const body of bodies) {
      if (!write.takes.some((form) => judge(promise.types, form, body, path).breaches.length === 0)) breaches.push(`POST ${path} is sent what it is not said to take: ${JSON.stringify(body)}`);
      const place = `POST ${path} with ${Object.keys(body).sort().join()}`;
      const reply = await program.ask(`POST ${path}`, { body });
      if (reply.status !== 200) {
        breaches.push(`${place} was refused: ${reply.status} ${reply.text}`);
        continue;
      }
      const answer = parsed(reply.text) as { session?: { device?: unknown } };
      if (typeof answer.session === "object" && answer.session.device !== undefined) breaches.push(`${place} names a device for a program`);
      hold1(write.answers, answer, path);
      isStated(WRITES[path.replace("/api/", "") as WriteCommand]?.answers, answer, place);
    }
  }

  const refused: [string, string, Asked][] = [
    ["401", "GET /host/sessions", { headers: {} }],
    ["400", "POST /api/session-send", { body: {} }],
    ["403", "POST /api/session-send", { body: {}, headers: { authorization: `Bearer ${PASS}`, "content-type": "text/plain" } }],
    ["404", "GET /host/sessions/{id}", { id: NOWHERE }],
    ["413", "POST /api/session-send", { body: { text: "x".repeat(10) }, headers: { authorization: `Bearer ${PASS}`, "content-length": String(2 * 1024 * 1024) } }],
  ];
  for (const [status, address, asked] of refused) {
    const reply = await program.ask(address, asked);
    if (String(reply.status) !== status) breaches.push(`${address} answered ${reply.status} where ${status} is promised`);
    else {
      hold1(promise.refusals[status], parsed(reply.text), `refusal ${status}`);
      if (status !== "404") isStated(REFUSAL, parsed(reply.text), `refusal ${status}`);
    }
  }

  const answers = [
    ...Object.entries(promise.reads).flatMap(([path, read]) => (read.events === undefined ? [fieldsOf(promise.types, read.answers as Form, path)] : Object.entries(read.events).map(([kind, form]) => fieldsOf(promise.types, form, `${path} ${kind}`)))),
    ...Object.entries(promise.writes).map(([path, write]) => fieldsOf(promise.types, write.answers, path)),
  ].flat();
  breaches.push(...[...new Set(answers)].filter((field) => !seen.has(field)).map((field) => `no answer held ${field}`));
  return breaches;
}

describe("the surface under its number", () => {
  it("is what a running host does: every promised request is taken and every answer is of the promised form", async () => {
    expect(await breachesOf(promised())).toEqual([]);
    const reply = await program.ask("GET /host/surface");
    expect(JSON.parse(reply.text)).toEqual({ version: promised().version, parts: promised().parts });
    expect({ version: SURFACE_VERSION, parts: SURFACE_PARTS }).toEqual({ version: promised().version, parts: promised().parts });
  });

  it("lists the values a program depends on, as the engine's own lists have them", () => {
    const { types, writes } = promised();
    const session = types.session as Record<string, Form>;
    expect(session.state).toEqual({ values: [...SESSION_STATES] });
    expect(session["modelClass?"]).toEqual({ values: [...MODEL_CLASSES] });
    expect((session["lastEnd?"] as Record<string, Form>).how).toEqual({ values: [...RUN_ENDS] });
    const run = types.run as Record<string, Form>;
    expect(run.how).toEqual({ values: [...ENDED_HOW] });
    expect(run.costIs).toEqual({ values: [...COST_KINDS] });
    expect(writes["/api/session-start"].takes[0]["modelClass?"]).toEqual({ values: [...MODEL_CLASSES] });
    const { shape } = WRITES["session-answer-step"].body as unknown as { shape: { decision: { options: string[] } } };
    expect(writes["/api/session-answer-step"].takes[0].decision).toEqual({ values: shape.decision.options });
  });

  it("is what the stand-in program knows", () => {
    const { reads, writes } = promised();
    expect([...ADDRESSES].sort()).toEqual([...Object.keys(reads).map((path) => `GET ${path}`), ...Object.keys(writes).map((path) => `POST ${path}`)].sort());
  });

  it("is stated once, with the same entries of a query and the same fields of a body as are promised", () => {
    const { reads, writes } = promised();
    const stated = Object.values(READS).map((read) => [read.path, [...(read.takesName ? ["name?"] : []), ...read.query.map((entry) => `${entry}?`)]] as const);
    expect(Object.fromEntries(stated)).toEqual(Object.fromEntries(Object.entries(reads).map(([path, read]) => [path, read.query])));
    type Shape = Record<string, { safeParse: (value: unknown) => { success: boolean } }>;
    const fields = (shape: Shape): string[] => Object.entries(shape).map(([field, form]) => (form.safeParse(undefined).success ? `${field}?` : field)).sort();
    for (const [command, { body }] of Object.entries(WRITES)) {
      const forms = body as unknown as { shape?: Shape; options?: { shape: Shape }[] };
      const options = forms.options ?? [forms as { shape: Shape }];
      expect({ command, takes: options.map((option) => fields(option.shape)) }).toEqual({ command, takes: writes[`/api/${command}`]?.takes.map((form) => Object.keys(form).sort()) });
    }
    expect(Object.keys(writes)).toEqual(Object.keys(WRITES).map((command) => `/api/${command}`));
  });
});

describe("the number is wrong to keep when what the server does is changed", () => {
  const reads = SESSION_READS as SessionRead[];
  let kept: SessionRead[];
  beforeEach(() => (kept = [...reads]));
  afterEach(() => reads.splice(0, reads.length, ...kept));

  /** The host's own function, changed in what it does. */
  function change<K extends keyof HostRuns>(name: K, made: (original: NonNullable<HostRuns[K]>) => HostRuns[K]): void {
    const runs = host!.runs;
    runs[name] = made(runs[name] as NonNullable<HostRuns[K]>);
  }
  const extra: SessionRead = {
    address: () => "/host/extra",
    of: (path) => (path === "/host/extra" ? "" : undefined),
    takesName: false,
    isSurface: true,
    entries: [],
    answer: ({ res }) => void res.writeHead(200, { "content-type": "application/json" }).end('{"more":1}'),
  };

  it("fails for an address taken away", async () => {
    reads.splice(reads.findIndex((read) => read.address("") === "/host/waiting"), 1);
    const breaches = await breachesOf(promised());
    expect(breaches).toContain("GET /host/waiting is written down and not listed");
    expect(breaches.some((breach) => breach.startsWith("GET /host/waiting was refused: 404"))).toBe(true);
  });

  it("fails for a field renamed", async () => {
    change("send", (send) => (id, text, name) => {
      const answer = send(id, text, name);
      if (!("message" in answer)) return answer;
      const { waits, ...others } = answer;
      return { ...others, queued: waits } as unknown as typeof answer;
    });
    const breaches = await breachesOf(promised());
    expect(breaches).toEqual(expect.arrayContaining(["/api/session-send holds queued, which is not written down", "/api/session-send has no waits"]));
  });

  it("fails for a field newly required, which the promise says may be left out", async () => {
    change("start", (start) => (given) => (given.modelClass === undefined ? { refused: "Say which class of model." } : start(given)));
    const breaches = await breachesOf(promised());
    expect(breaches.some((breach) => breach.startsWith("POST /api/session-start with project,words was refused: 400"))).toBe(true);
  });

  it("fails for an answer without a field", async () => {
    change("asItStands", (asItStands) => (record) => {
      const { costUsd: _costUsd, ...others } = asItStands(record);
      return others as HostSessionRecord;
    });
    expect(await breachesOf(promised())).toContain("session has no costUsd");
  });

  it("fails for a field that is not written down", async () => {
    change("asItStands", (asItStands) => (record) => ({ ...asItStands(record), owner: "somebody" }) as HostSessionRecord);
    expect(await breachesOf(promised())).toContain("session holds owner, which is not written down");
  });

  it("fails for a state the promise does not list", async () => {
    change("asItStands", (asItStands) => (record) => ({ ...asItStands(record), state: "paused" }) as unknown as HostSessionRecord);
    expect((await breachesOf(promised())).filter((breach) => breach.startsWith("session.state is none of"))).not.toEqual([]);
  });

  it("fails for an address added and not written down", async () => {
    reads.push(extra);
    expect(await breachesOf(promised())).toEqual(["GET /host/extra is answered and not written down"]);
  });

  it("passes for an address added and written down", async () => {
    reads.push(extra);
    const promise = promised();
    promise.reads["/host/extra"] = { query: [], answers: { more: "number" } };
    expect(await breachesOf(promise)).toEqual([]);
  });
});

describe("the sentence that says a write's form", () => {
  it("names the name on a program's host, and is as before on a person's", async () => {
    for (const command of Object.keys(WRITES) as WriteCommand[]) {
      expect(formSentence(command, false)).not.toContain('"name"');
      expect(formSentence(command, true)).toContain('"name": ');
    }
    const reply = await program.ask("POST /api/session-send", { body: {} });
    expect(JSON.parse(reply.text)).toEqual({ error: `The request is not of the form this address takes: send ${formSentence("session-send", true)}.` });
    expect(formSentence("session-send", false)).toBe('{"session": its identifier, "text": the message}');
  });
});
