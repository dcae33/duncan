/**
 * A script that runs the console's sessions, as someone would write it from the guide for a program
 * alone: it imports nothing of the engine. It does each step the addresses offer for two names,
 * then counts what each name spent from the records and prints what it saw as one line of JSON.
 *
 * It is given DUNCAN_ADDRESS, DUNCAN_PASS_FILE, DUNCAN_READS (a folder a session may read) and
 * DUNCAN_WRITES (one it may write).
 */

import { readFileSync } from "node:fs";

const address = process.env.DUNCAN_ADDRESS;
const pass = readFileSync(process.env.DUNCAN_PASS_FILE, "utf-8").trim();
const reach = { read: [process.env.DUNCAN_READS], write: [process.env.DUNCAN_WRITES] };

const KNOWN_VERSION = 1;
const NEEDED_PARTS = ["names", "reach", "caps", "costs", "line"];
const PATIENCE_MS = 60_000;

const used = new Set();
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** One request of the surface, named by its method and its path, with {id} where an identifier goes. */
async function request(named, { id = "", query = {}, body, signal = AbortSignal.timeout(10_000) } = {}) {
  const [method, path] = named.split(" ");
  const search = new URLSearchParams(query).toString();
  const answer = await fetch(`${address}${path.replace("{id}", id)}${search === "" ? "" : `?${search}`}`, {
    method,
    headers: { authorization: `Bearer ${pass}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  used.add(named);
  if (!answer.ok) throw new Error(`${named} answered ${answer.status}: ${await answer.text()}`);
  return answer;
}

const read = async (named, asked) => (await request(named, asked)).json();
const write = async (command, body) => (await request(`POST /api/${command}`, { body })).json();

async function until(what, look) {
  const end = Date.now() + PATIENCE_MS;
  for (;;) {
    const found = await look().catch((error) => {
      // A host that is being started again takes no connection for a while.
      if (error.cause?.code === undefined) throw error;
      return undefined;
    });
    if (found !== undefined) return found;
    if (Date.now() > end) throw new Error(`waited too long for ${what}`);
    await pause(100);
  }
}

const sessionOf = (id, name) => read("GET /host/sessions/{id}", { id, query: { name } });
const inState = (id, name, state, runs) =>
  until(`${state} of ${id}`, async () => {
    const record = await sessionOf(id, name);
    return record.state === state && (runs === undefined || record.ended?.length === runs) ? record : undefined;
  });
const holding = (id, name, tool) =>
  until(`${tool} of ${id}`, async () => (await sessionOf(id, name)).held?.find((step) => step.tool === tool));

/**
 * Follow a session's stream from a place until what is looked for has come, then hang up. Each line is
 * kept with its place, so that whoever reads again asks for what comes after the last one.
 */
async function follow(id, name, lines, isEnough) {
  const hangUp = new AbortController();
  const late = setTimeout(() => hangUp.abort(new Error("the stream went quiet")), PATIENCE_MS);
  const after = lines.at(-1)?.place ?? 0;
  const answer = await request("GET /host/sessions/{id}/stream", { id, query: { name, after }, signal: hangUp.signal });
  const decoder = new TextDecoder();
  let text = "";
  try {
    for await (const chunk of answer.body) {
      const blocks = (text + decoder.decode(chunk, { stream: true })).split("\n\n");
      text = blocks.pop();
      for (const block of blocks) {
        const field = (key) => block.split("\n").find((line) => line.startsWith(`${key}: `))?.slice(key.length + 2);
        const event = field("event");
        const data = event === undefined ? undefined : JSON.parse(field("data"));
        if (event === "line") lines.push({ place: Number(field("id")), event: data });
        if (isEnough(event, data)) return;
      }
    }
    throw new Error("the stream ended before what was looked for");
  } finally {
    clearTimeout(late);
    hangUp.abort();
  }
}

const start = async (name, words, more = {}) => (await write("session-start", { project: null, words, name, reach, modelClass: "light", ...more })).session.id;

/** A step and a question answered, a message taken back and one that runs after, over a stream that is lost once. */
async function answering() {
  const name = "ada";
  const id = await start(name, "who=ada do:step do:question cost=25", { capUsd: 1 });
  const lines = [];
  await follow(id, name, lines, (event, data) => event === "state" && data.state === "waiting-for-person");
  const placeAtLoss = lines.at(-1)?.place ?? 0;
  const waiting = await read("GET /host/waiting", { query: { name } });
  const sent = await write("session-send", { session: id, text: "who=ada cost=10", capUsd: 0.5, name });
  const second = await write("session-send", { session: id, text: "who=ada cost=99", capUsd: 0.5, name });
  await write("session-take-back", { session: id, message: second.message.id, name });
  const step = await holding(id, name, "Bash");
  await write("session-answer-step", { session: id, step: step.id, decision: "allow", name });
  const question = await holding(id, name, "AskUserQuestion");
  const answers = Object.fromEntries(question.questions.map((asked) => [asked.question, { choices: [asked.options[0].label] }]));
  await write("session-answer-question", { session: id, step: question.id, decision: "answer", answers, name });
  await follow(id, name, lines, (event, data) => event === "state" && data.state === "done" && data.ended?.length === 2);
  await inState(id, name, "done", 2);
  // The state can reach a reader before the last lines do.
  const rest = await read("GET /host/sessions/{id}/events", { id, query: { name, after: lines.at(-1).place } });
  lines.push(...rest.events);
  const all = await read("GET /host/sessions/{id}/events", { id, query: { name, after: 0 } });
  return {
    waitingWhileHeld: waiting,
    id,
    messageWaited: sent.waits,
    placeAtLoss,
    followed: lines.map((line) => line.place),
    followedIsAll: JSON.stringify(lines) === JSON.stringify(all.events),
    said: all.events.flatMap((placed) => (placed.event.line === undefined ? [] : [placed.event.line])),
  };
}

async function asking() {
  const name = "brook";
  const { session } = await write("session-ask", { words: "who=brook cost=7", capUsd: 1, name });
  await inState(session.id, name, "done", 1);
}

async function stopping() {
  const name = "brook";
  const id = await start(name, "who=brook spend=12 do:hold", { capUsd: 0.3, modelClass: "standard" });
  await follow(id, name, [], (_event, data) => data?.line?.includes("Holding.") === true);
  const { sentence } = await write("session-stop", { session: id, name });
  await inState(id, name, "done", 1);
  return sentence;
}

async function withoutCost() {
  const name = "brook";
  const id = await start(name, "who=brook spend=9 do:nocost");
  await inState(id, name, "done", 1);
  await write("session-send", { session: id, text: "who=brook cost=2", name });
  await inState(id, name, "done", 2);
}

/** A session still going when the host is started again, and told to go on afterwards. */
async function goingOn() {
  const name = "ada";
  const id = await start(name, "who=ada spend=15 do:hold", { capUsd: 0.4 });
  await follow(id, name, [], (_event, data) => data?.line?.includes("Holding.") === true);
  console.log("The host can be started again now.");
  await inState(id, name, "interrupted");
  await write("session-go-on", { session: id, capUsd: 0.5, name });
  await inState(id, name, "done", 2);
}

const toTheCent = (usd) => Math.round(usd * 100) / 100;

/** What each name spent, from the entries of its records. A cost that is not known adds nothing and is counted apart. */
async function spent(name) {
  const { sessions } = await read("GET /host/sessions", { query: { name } });
  const runs = sessions.flatMap((session) => session.ended ?? []);
  return {
    usd: toTheCent(runs.reduce((sum, run) => sum + (run.costUsd ?? 0), 0)),
    notKnown: runs.filter((run) => run.costIs === "unknown").length,
    runs: runs.map((run) => [run.how, run.costIs, run.costUsd === undefined ? null : toTheCent(run.costUsd)]).sort(),
  };
}

const surface = await read("GET /host/surface");
const missing = NEEDED_PARTS.filter((part) => !surface.parts.includes(part));
if (surface.version !== KNOWN_VERSION || missing.length > 0) {
  console.error(`This script was written for number ${KNOWN_VERSION} with ${NEEDED_PARTS.join(", ")}; the host answers ${surface.version} with ${surface.parts.join(", ")}. Nothing was started.`);
  process.exit(2);
}

const answered = await answering();
await asking();
const stopped = await stopping();
await withoutCost();
await goingOn();
const names = { ada: await spent("ada"), brook: await spent("brook") };
console.log(JSON.stringify({ answered, stopped, names, used: [...used].sort() }));
