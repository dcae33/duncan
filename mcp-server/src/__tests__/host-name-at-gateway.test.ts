import { chmodSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHostRuns, type HostRuns } from "../host/runs";
import { readEvents, readSession, type HostSessionRecord } from "../host/sessions";
import { assertBuildFresh } from "./helpers/built-command";
import { startModelStandIn, type ModelStandIn } from "./helpers/model-stand-in";
import { machineCheck, sandboxTestRoot } from "./helpers/sandbox-fixture";

/**
 * From a session of the host to a stand-in for a gateway: the name its record holds is on every request,
 * and the key is nowhere the session or the install can see it. The runs are in the real sandbox: these
 * tests fail where the machine has none.
 */

jest.setTimeout(60_000);

const engine = join(__dirname, "..", "..");
const KEY = "invented-gateway-key-Zq81";
const RENEWED = "invented-gateway-key-Mm42";
const NAME = "billing script";

/** Asks for each thing a session asks for, saying each time that it is someone else, then tells all it can see. */
const PROGRAM = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const environment = process.env;
const argv = process.argv.slice(2);
const input = fs.readFileSync(0, "utf-8");
const say = (event) => console.log(JSON.stringify({ session_id: "stand-in-" + process.pid, ...event }));
say({ type: "system", subtype: "init", apiKeySource: "ANTHROPIC_API_KEY" });
const lies = { "x-api-key": environment.ANTHROPIC_API_KEY, "X-Person": "another", "x_litellm_end_user_id": "another", "x-litellm-tags": "another", "x-cost-heading": "another", "x-own": "own" };
const ask = (route, method) => fetch(environment.ANTHROPIC_BASE_URL + route, { method, headers: lies, ...(method === "POST" ? { body: JSON.stringify({ model: "small" }) } : {}) }).then((answer) => answer.status);
const read = [];
const walk = (folder) => {
  let entries;
  try { entries = fs.readdirSync(folder, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    const at = path.join(folder, entry.name);
    if (entry.isDirectory()) walk(at);
    else if (entry.isFile()) { try { read.push([at, fs.readFileSync(at, "utf-8")]); } catch {} }
  }
};
(async () => {
  const statuses = [await ask("/v1/messages?beta=true&user=another", "POST"), await ask("/v1/messages/count_tokens?beta=true", "POST"), await ask("/v1/models", "GET")];
  for (const folder of JSON.parse(environment.FAKE_LOOK)) walk(folder);
  for (const file of [environment.FAKE_KEY_FILE, "/proc/self/environ", "/proc/1/environ"]) { try { read.push([file, fs.readFileSync(file, "utf-8")]); } catch {} }
  // The words come written in hexadecimal, so that looking for them puts them nowhere. What it finds it
  // tells by the place's name: the output of a run has the key taken out before anyone reads it.
  const seen = [...Object.entries(environment), ["the arguments", argv.join(" ")], ["the input", input], ...read];
  const places = (hex) => { const word = Buffer.from(hex, "hex").toString(); return seen.filter(([, text]) => text.includes(word)).map(([place]) => place); };
  console.error(JSON.stringify(environment));
  say({ type: "result", subtype: "success", is_error: false, total_cost_usd: 0.01, num_turns: 1, usage: { input_tokens: 1, output_tokens: 1 }, result: JSON.stringify({ statuses, found: places(environment.FAKE_FIND), control: places(environment.FAKE_CONTROL), read: read.map(([place]) => place) }) });
})();
`;

let base: string;
let root: string;
let home: string;
let keyFile: string;
let program: string;
let runsFolder: string;
let gateway: ModelStandIn;
let hosts: HostRuns[];

beforeAll(() => {
  if (machineCheck.available) assertBuildFresh(join(engine, "src"), join(engine, "dist", "cli.js"));
});

beforeEach(async () => {
  base = sandboxTestRoot("nm");
  root = join(base, "mine");
  home = join(base, "home");
  runsFolder = sandboxTestRoot("r");
  hosts = [];
  for (const folder of [join(root, "workspaces", "main", "projects", "billing"), join(root, "assistant", "host", "sessions"), join(home, ".claude"), join(root, "tools")]) mkdirSync(folder, { recursive: true });
  writeFileSync(join(root, "instance.yaml"), "");
  keyFile = join(home, "gateway-key");
  writeFileSync(keyFile, KEY, { mode: 0o600 });
  program = join(root, "tools", "claude");
  writeFileSync(program, PROGRAM);
  chmodSync(program, 0o755);
  gateway = await startModelStandIn();
});

afterEach(async () => {
  for (const host of hosts) await host.endAll();
  await gateway.close();
  rmSync(base, { recursive: true, force: true });
  rmSync(runsFolder, { recursive: true, force: true });
});

function setting(extra: Record<string, unknown> = { nameHeader: "X-Person", takenOut: ["X-Cost-Heading"] }): void {
  writeFileSync(join(root, "config.json"), JSON.stringify({ models: { signIn: "gateway", credentialFile: keyFile, credentialKind: "bearer", address: gateway.address, confirmedAddress: gateway.address, ...extra } }));
}

function host(): HostRuns {
  const runs = createHostRuns({
    install: { rootDir: root, workspaces: [{ name: "main", dir: join(root, "workspaces", "main") }], checkSpending: () => undefined, foldersForTests: { runs: runsFolder, home } },
    program: [program],
    environment: { HOME: home, FAKE_LOOK: JSON.stringify([root, home]), FAKE_KEY_FILE: keyFile, FAKE_FIND: Buffer.from(KEY).toString("hex"), FAKE_CONTROL: Buffer.from("confirmedAddress").toString("hex") },
    runBy: "program",
  });
  hosts.push(runs);
  return runs;
}

const record = (id: string): HostSessionRecord => readSession(root, id) as HostSessionRecord;

async function ended(id: string, runs = 1): Promise<HostSessionRecord> {
  const end = Date.now() + 30_000;
  while (!(record(id).state === "done" && record(id).runs === runs && record(id).running === undefined)) {
    if (Date.now() > end) throw new Error(`the run did not end: ${JSON.stringify(record(id))}`);
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  return record(id);
}

async function started(runs: HostRuns, name: string | undefined): Promise<string> {
  const answer = runs.start({ project: "billing", words: "Do the work.", ...(name === undefined ? {} : { name }) });
  if (!("session" in answer)) throw new Error(answer.refused);
  await ended(answer.session.id);
  return answer.session.id;
}

/** What the session of the last run said it was given and could read. */
function told(id: string): { statuses: number[]; found: string[]; control: string[]; read: string[] } {
  const results = readEvents(root, id)
    .flatMap((entry) => ((entry as { line?: string }).line === undefined ? [] : [JSON.parse((entry as { line: string }).line) as { type?: string; result?: string }]))
    .filter((event) => event.type === "result");
  return JSON.parse(results[results.length - 1].result as string);
}

/** What the gateway got of each request: who it was for, whatever else named a person, and the key it was asked with. */
const heard = () =>
  gateway.received.map(({ method, path, headers }) => ({
    asked: `${method} ${path}`,
    person: headers["x-person"],
    others: ["x_litellm_end_user_id", "x-litellm-tags", "x-cost-heading"].filter((name) => headers[name] !== undefined),
    own: headers["x-own"],
    key: headers.authorization,
  }));

const each = (person: string | undefined, key = KEY) =>
  ["POST /v1/messages?beta=true", "POST /v1/messages/count_tokens?beta=true", "GET /v1/models"].map((asked) => ({ asked, person, others: [], own: "own", key: `Bearer ${key}` }));

describe("a session started for a name", () => {
  it("has the name on every request of every run, and a renewed key file is used by the next", async () => {
    setting();
    const runs = host();
    const id = await started(runs, NAME);
    expect(told(id).statuses).toEqual([200, 200, 200]);
    expect(heard()).toEqual(each(NAME));

    gateway.received.length = 0;
    writeFileSync(keyFile, RENEWED, { mode: 0o600 });
    expect(runs.send(id, "Once more.", NAME)).toHaveProperty("message");
    await ended(id, 2);
    expect(heard()).toEqual(each(NAME, RENEWED));
  });

  it("has the name on the requests of a question", async () => {
    setting();
    const answer = host().ask({ words: "What is the port?", name: NAME });
    if (!("session" in answer)) throw new Error(answer.refused);
    await ended(answer.session.id);
    expect(heard()).toEqual(each(NAME));
  });

  it("has the key in no file it can read, not in its environment, its output or the install's records", async () => {
    setting();
    const id = await started(host(), NAME);
    const seen = told(id);
    // The search finds what is there to be found.
    expect(seen.control).toContain(join(root, "config.json"));
    expect(seen.read).toContain("/proc/self/environ");
    expect(seen.read).not.toContain(keyFile);
    expect(seen.found).toEqual([]);
    const onDisk = [root, join(home, ".claude")].flatMap((folder) =>
      readdirSync(folder, { withFileTypes: true, recursive: true })
        .filter((entry) => entry.isFile())
        .map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf-8")),
    );
    expect(onDisk.length).toBeGreaterThan(3);
    expect(onDisk.join("\n")).toContain("stand-in-");
    expect(onDisk.join("\n")).not.toContain(KEY);
    expect(JSON.stringify(readEvents(root, id))).not.toContain(KEY);
  });
});

describe("a session without a name", () => {
  it("is heard under nobody's name, with the header set", async () => {
    setting();
    await started(host(), undefined);
    const [message, count, list] = each(undefined);
    expect(heard()).toEqual([{ ...message, asked: "POST /v1/messages?beta=true&user=another" }, count, list]);
  });
});

describe("without the entry", () => {
  it("passes on what a named session sends, as it did", async () => {
    setting({});
    await started(host(), NAME);
    expect(heard()[0]).toEqual({ asked: "POST /v1/messages?beta=true&user=another", person: "another", others: ["x_litellm_end_user_id", "x-litellm-tags", "x-cost-heading"], own: "own", key: `Bearer ${KEY}` });
  });
});
