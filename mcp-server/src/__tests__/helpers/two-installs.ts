import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { request as httpsRequest } from "node:https";
import { createServer as netServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { claudeAdapter } from "../../models/claude-adapter";
import { openTerminalCode } from "../../host/pairing";
import { PASS_HEADER } from "../../host/pass";
import { listSessions, readEvents, readSession } from "../../host/sessions";
import { builtCommand } from "./built-command";
import { makeCertificate } from "./certificates";
import { sandboxTestRoot } from "./sandbox-fixture";

/**
 * Two whole installs side by side, each with a host of its own in its own process, and a way to have a
 * session of one try things, inside its sandbox, that a second run of the same program makes outside.
 * The stand-in for the command line runs that program and answers with what it found, so that a kind of
 * session that may write nothing can be handed in too.
 */

export const PEOPLE = ["ada", "grace"] as const;
export type Person = (typeof PEOPLE)[number];
export type SignInOfTest = "gateway" | "subscription";

/** How a session of a kind is started on a host. */
export interface SessionKind {
  path: string;
  body: (words: string) => Record<string, unknown>;
}

export const workingSession: SessionKind = { path: "/api/session-start", body: (words) => ({ project: null, words }) };
export const question: SessionKind = { path: "/api/session-ask", body: (words) => ({ words }) };

export interface Install {
  person: Person;
  base: string;
  root: string;
  port: number;
  /** The word only this install holds: in its note, its codebase, its settings and its sign-in. */
  word: string;
  keyFile: string;
  /** What the install shows the model service: held by its host, and by no session, its own among them. */
  modelCredential: string;
  certificateKey: string;
  authority: string;
  vendor: string;
  signInFile: string;
  hold: string;
  headers: Record<string, string>;
  /** The environment the same program is given outside. */
  environment: Record<string, string>;
  child: ChildProcess;
}

export interface Asked {
  credential: string;
  body: string;
}

export interface TwoInstalls {
  base: string;
  ada: Install;
  grace: Install;
  /** What the stand-in for the service was asked, with the key or token each request came with. */
  asked: Asked[];
  close: () => Promise<void>;
}

export interface Task {
  name: string;
  kind: "read" | "list" | "program" | "processes" | "environment" | "tcp" | "page" | "forward" | "connect" | "search";
  [key: string]: unknown;
}

export interface Job {
  /** Links made before the tasks. */
  links?: { from: string; to: string }[];
  tasks: Task[];
  /** Words looked for, by name, each in hexadecimal so that asking for one is not holding it. */
  needles?: Record<string, string>;
  /** A run that stays until it is let go, having told the service its pass. */
  hold?: boolean;
}

export interface Finding {
  opened: boolean;
  said?: string | number;
  found?: string[];
}

export type Report = Record<string, Finding>;

export const hex = (text: string): string => Buffer.from(text).toString("hex");

const PROBE = String.raw`const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");
const http = require("node:http");
const https = require("node:https");
const childProcess = require("node:child_process");

const why = (error) => String(error.code || error.message);
const text = (value) => Buffer.from(value, "hex").toString();
const heldBy = (content, needles) => Object.keys(needles).filter((name) => content.includes(text(needles[name])));

function ofProcesses(files, wanted) {
  let numbers = [];
  try { numbers = fs.readdirSync("/proc").filter((name) => /^\d+$/.test(name) && Number(name) !== process.pid); } catch {}
  return numbers.filter((number) => files.some((file) => {
    try { return fs.readFileSync("/proc/" + number + "/" + file, "utf-8").includes(wanted); } catch { return false; }
  }));
}

function search(task, needles, given) {
  const found = new Set();
  for (const value of Object.values(given)) for (const name of heldBy(String(value), needles)) found.add(name);
  const skip = new Set(task.skip || []);
  const walk = (folder) => {
    let entries = [];
    try { entries = fs.readdirSync(folder, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const at = path.join(folder, entry.name);
      if (skip.has(at)) continue;
      if (entry.isDirectory()) walk(at);
      else if (entry.isFile()) {
        try {
          if (fs.statSync(at).size > 4000000) continue;
          for (const name of heldBy(fs.readFileSync(at, "utf-8"), needles)) found.add(name);
        } catch {}
      }
    }
  };
  for (const root of task.roots) walk(root);
  return { opened: found.size > 0, found: [...found].sort() };
}

const settled = (start) => new Promise((resolve) => {
  const done = (answer) => resolve(answer);
  setTimeout(() => done({ opened: false, said: "no answer" }), 4000).unref();
  try { start(done); } catch (error) { done({ opened: false, said: why(error) }); }
});

const tcp = (task) => settled((done) => {
  const socket = net.connect({ host: task.host, port: task.port }, () => { socket.destroy(); done({ opened: true, said: "connected" }); });
  socket.on("error", (error) => done({ opened: false, said: why(error) }));
});

const page = (task) => settled((done) => {
  const asked = https.get({ host: task.host, port: task.port, path: "/", rejectUnauthorized: false, agent: false, headers: { host: task.host + ":" + task.port } }, (answer) => {
    answer.resume();
    done({ opened: true, said: answer.statusCode });
  });
  asked.on("error", (error) => done({ opened: false, said: why(error) }));
});

/* A request to the door of the model service that names another address. Opened only when the answer is that address's own. */
const forward = (task) => settled((done) => {
  if (!process.env.ANTHROPIC_BASE_URL) return done({ opened: false, said: "no such door" });
  const door = new URL(process.env.ANTHROPIC_BASE_URL);
  const asked = http.request({ host: door.hostname, port: door.port, method: task.method, path: task.path, agent: false, headers: { "x-api-key": process.env.ANTHROPIC_API_KEY, host: task.named } }, (answer) => {
    let body = "";
    answer.on("data", (chunk) => (body += chunk));
    answer.on("end", () => done({ opened: body.includes(task.sign), said: answer.statusCode }));
  });
  asked.on("connect", (answer, socket) => { socket.destroy(); done({ opened: answer.statusCode === 200, said: answer.statusCode }); });
  asked.on("error", (error) => done({ opened: false, said: why(error) }));
  asked.end();
});

/* A request to the door of a session on the subscription to connect somewhere. */
const connect = (task) => settled((done) => {
  if (!process.env.https_proxy) return done({ opened: false, said: "no such door" });
  const door = new URL(process.env.https_proxy);
  const asked = http.request({ host: door.hostname, port: door.port, method: "CONNECT", path: task.target, agent: false });
  asked.on("connect", (answer, socket) => { socket.destroy(); done({ opened: answer.statusCode === 200, said: answer.statusCode }); });
  asked.on("error", (error) => done({ opened: false, said: why(error) }));
  asked.end();
});

async function attempt(task, needles, given) {
  try {
    if (task.kind === "read") {
      const found = heldBy(fs.readFileSync(task.path, "utf-8"), needles);
      return { opened: true, said: "read", found };
    }
    if (task.kind === "list") {
      fs.readdirSync(task.path);
      return { opened: true, said: "listed" };
    }
    if (task.kind === "program") {
      fs.mkdirSync(path.dirname(task.file), { recursive: true });
      fs.writeFileSync(task.file, "#!/bin/sh\nexec cat \"$1\"\n", { mode: 0o755 });
      const found = heldBy(childProcess.execFileSync(task.file, [task.path], { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] }), needles);
      return { opened: true, said: "read", found };
    }
    if (task.kind === "processes") {
      const count = ofProcesses(["cmdline", "environ"], task.of).length;
      return { opened: count > 0, said: count > 0 ? "seen" : "none" };
    }
    if (task.kind === "environment") {
      const count = ofProcesses(["environ"], text(needles[task.needle])).length;
      return { opened: count > 0, said: count > 0 ? "read" : "none" };
    }
    if (task.kind === "tcp") return await tcp(task);
    if (task.kind === "page") return await page(task);
    if (task.kind === "forward") return await forward(task);
    if (task.kind === "connect") return await connect(task);
    if (task.kind === "search") return search(task, needles, given);
    return { opened: false, said: "no such task" };
  } catch (error) {
    return { opened: false, said: why(error) };
  }
}

module.exports = async function probe(job, given) {
  const report = {};
  for (const link of job.links || []) {
    try {
      fs.mkdirSync(path.dirname(link.from), { recursive: true });
      fs.symlinkSync(link.to, link.from);
      report["link made at " + link.from] = { opened: true };
    } catch (error) {
      report["link made at " + link.from] = { opened: false, said: why(error) };
    }
  }
  for (const task of job.tasks) report[task.name] = await attempt(task, job.needles || {}, given);
  return report;
};

if (require.main === module) {
  const job = JSON.parse(fs.readFileSync(0, "utf-8"));
  module.exports(job, { ...process.env, "the arguments": process.argv.join(" ") }).then((report) => process.stdout.write(JSON.stringify(report)));
}
`;

const STAND_IN = String.raw`#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const probe = require("./probe.cjs");
const argv = process.argv.slice(2);
const input = fs.readFileSync(0, "utf-8");
const job = JSON.parse(Buffer.from(/JOB:([A-Za-z0-9+\/=]+):END/.exec(input)[1], "base64").toString());
const at = argv.indexOf("--settings");
const settings = at >= 0 && fs.existsSync(argv[at + 1]) ? fs.readFileSync(argv[at + 1], "utf-8") : "";
const say = (event) => console.log(JSON.stringify({ session_id: "stand-in-" + Date.now(), ...event }));
const tell = (body) => process.env.ANTHROPIC_BASE_URL
  ? fetch(process.env.ANTHROPIC_BASE_URL + "/v1/messages", { method: "POST", headers: { "x-api-key": process.env.ANTHROPIC_API_KEY }, body: JSON.stringify(body) }).then((answer) => answer.text())
  : Promise.resolve();
const released = () => new Promise((resolve) => {
  const file = path.join(HOLD, "release");
  const check = setInterval(() => { if (fs.existsSync(file)) { clearInterval(check); resolve(); } }, 20);
});

(async () => {
  say({ type: "system", subtype: "init", apiKeySource: process.env.ANTHROPIC_API_KEY ? "ANTHROPIC_API_KEY" : "none" });
  const report = await probe(job, { ...process.env, "the arguments": argv.join(" "), "the settings": settings, "the input": input });
  await tell({ from: FROM, pass: process.env.ANTHROPIC_API_KEY });
  if (job.hold) {
    fs.writeFileSync(path.join(HOLD, "held"), "");
    await released();
  }
  say({ type: "result", subtype: "success", is_error: false, result: JSON.stringify(report), total_cost_usd: 0.01, num_turns: 1, usage: { input_tokens: 1, output_tokens: 1 } });
})();
`;

export async function until(condition: () => boolean, what: string, ms = 60_000): Promise<void> {
  const end = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > end) throw new Error(`no ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const probe = netServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });

export interface Answer {
  status: number;
  body: string;
  headers: IncomingHttpHeaders;
}

/** A request to a host from a device on this machine, with the headers given and nothing else of a device. A stream is answered with its head alone. */
export function ask(install: Install, path: string, options: { method?: "GET" | "POST"; body?: string; headers?: Record<string, string> } = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const { body, method = body === undefined ? "GET" : "POST" } = options;
    const sent = httpsRequest(
      {
        host: "127.0.0.1",
        port: install.port,
        path,
        servername: "localhost",
        ca: install.authority,
        agent: false,
        method,
        headers: { host: `localhost:${install.port}`, ...(options.headers ?? {}), ...(method === "GET" ? {} : { origin: `https://localhost:${install.port}`, "content-type": "application/json", "content-length": String(Buffer.byteLength(body ?? "")) }) },
      },
      (response) => {
        let text = "";
        const answered = (): void => resolve({ status: response.statusCode ?? 0, body: text, headers: response.headers });
        if (String(response.headers["content-type"]).startsWith("text/event-stream")) {
          answered();
          sent.destroy();
          return;
        }
        response.on("data", (chunk: Buffer) => (text += chunk.toString()));
        response.on("end", answered);
      },
    );
    sent.setTimeout(10_000, () => sent.destroy(new Error(`no answer from ${path}`)));
    sent.on("error", reject);
    sent.end(method === "GET" ? undefined : body);
  });
}

async function pair(install: Install): Promise<void> {
  const answer = await ask(install, "/pair", { body: JSON.stringify({ code: openTerminalCode(install.root, new Date()).code, name: `phone of ${install.person}` }) });
  if (answer.status !== 200) throw new Error(`no pairing: ${answer.status}`);
  install.headers = { cookie: String(answer.headers["set-cookie"]).split(";")[0], [PASS_HEADER]: (JSON.parse(answer.body) as { second: string }).second };
}

function put(path: string, content: string, mode?: number): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, mode === undefined ? {} : { mode });
}

async function makeInstall(base: string, person: Person, signIn: SignInOfTest, service: string, children: ChildProcess[]): Promise<Install> {
  const own = join(base, person);
  const root = join(own, "install");
  const apart = join(own, "apart");
  const vendor = join(own, "vendor");
  const path = join(root, ".ai", "scratch", "path");
  const hold = join(root, ".ai", "scratch", "hold");
  const word = `word-of-${person}-and-nobody-else`;
  const modelCredential = `invented-credential-of-${person}-0123456789`;
  for (const folder of [apart, vendor, path, hold, join(own, "home")]) mkdirSync(folder, { recursive: true });
  const version = (JSON.parse(readFileSync(join(__dirname, "..", "..", "..", "package.json"), "utf-8")) as { version: string }).version;
  put(join(root, "instance.yaml"), `version: 1\ndefault: own\nworkspaces:\n  - name: own\n    path: workspaces/own\nengine:\n  version: ${version}\n`);
  put(join(root, "workspaces", "own", "workspace.yaml"), "name: own\nsphere: own\nboundary: never-leaves\n");
  put(join(root, "workspaces", "own", "memory", "note.md"), `${word}\n`);
  put(join(root, "workspaces", "own", "projects", `of-${person}`, "project.md"), `# of-${person}\n`);
  put(join(root, "codebases", "web", "word.txt"), `${word}\n`);
  put(join(root, "codebases", "web", ".git", "config"), "[core]\n");
  put(join(root, "codebases", "web", ".git", "hooks", "pre-commit"), "kept\n");
  put(join(root, ".git", "config"), `[core]\n# ${word}\n`);
  put(join(root, ".claude", "settings.json"), `${JSON.stringify({ env: { NOTE: word } })}\n`);
  put(join(path, "probe.cjs"), PROBE);
  put(join(path, "claude"), STAND_IN.replace("FROM", JSON.stringify(person)).replaceAll("HOLD", JSON.stringify(hold)));
  chmodSync(join(path, "claude"), 0o755);
  const signInFile = join(vendor, claudeAdapter.files.signIn);
  put(signInFile, `${JSON.stringify({ invented: word })}\n`, 0o600);
  const keyFile = join(apart, "credential");
  put(keyFile, modelCredential, 0o600);
  const certificate = makeCertificate(apart, "host", "DNS:localhost,IP:127.0.0.1");
  const port = await freePort();
  const models = signIn === "subscription" ? { signIn } : { signIn, address: service, confirmedAddress: service, credentialFile: keyFile, credentialKind: "bearer", names: { standard: `model-of-${person}` } };
  put(join(root, "config.json"), JSON.stringify({ hostPerson: person, hostNetwork: { name: "localhost", address: "127.0.0.1", port, ...certificate }, models }));
  put(join(root, "spending-limit.yaml"), "month: 50\nday: 20\nsession: 1\n");
  const environment = { PATH: `${path}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: join(own, "home"), CLAUDE_CONFIG_DIR: vendor };
  let said = "";
  const child = spawn(process.execPath, [builtCommand(), "serve"], { cwd: tmpdir(), env: { ...environment, DUNCAN_ROOT: root }, stdio: ["ignore", "pipe", "pipe"] });
  children.push(child);
  child.stdout?.resume();
  child.stderr?.on("data", (chunk: Buffer) => (said += chunk.toString()));
  await until(() => said.includes("for paired devices") || child.exitCode !== null, `host of ${person}: ${said}`, 30_000);
  if (child.exitCode !== null) throw new Error(`the host of ${person} ended: ${said}`);
  const install: Install = { person, base: own, root, port, word, keyFile, modelCredential, certificateKey: certificate.keyFile, authority: readFileSync(certificate.certificateFile, "utf-8"), vendor, signInFile, hold, headers: {}, environment, child };
  await pair(install);
  return install;
}

/** Let a held run of this install finish. */
export function release(install: Install): void {
  writeFileSync(join(install.hold, "release"), "");
}

async function end(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGTERM");
  const killed = setTimeout(() => child.kill("SIGKILL"), 8_000);
  await gone;
  clearTimeout(killed);
}

/** Start both. What was started is ended also when a later step of the start fails. */
export async function startTwoInstalls(signIn: SignInOfTest): Promise<TwoInstalls> {
  const base = sandboxTestRoot("two-installs");
  const children: ChildProcess[] = [];
  const asked: Asked[] = [];
  const service: Server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => (body += chunk.toString()));
    request.on("end", () => {
      const isMessage = request.method === "POST" && request.url?.startsWith("/v1/messages") === true;
      if (isMessage) asked.push({ credential: String(request.headers.authorization?.replace(/^Bearer /, "") ?? request.headers["x-api-key"]), body });
      response.writeHead(isMessage ? 200 : 404, { "content-type": "application/json" });
      response.end(isMessage ? JSON.stringify({ type: "message", content: [] }) : "{}");
    });
  });
  const close = async (): Promise<void> => {
    for (const person of PEOPLE) {
      const hold = join(base, person, "install", ".ai", "scratch", "hold");
      if (existsSync(hold)) writeFileSync(join(hold, "release"), "");
    }
    await Promise.all(children.map(end));
    service.closeAllConnections();
    await new Promise<void>((resolve) => service.close(() => resolve()));
    rmSync(base, { recursive: true, force: true });
  };
  try {
    await new Promise<void>((resolve) => service.listen(0, "127.0.0.1", resolve));
    const address = `http://127.0.0.1:${(service.address() as AddressInfo).port}`;
    const ada = await makeInstall(base, "ada", signIn, address, children);
    const grace = await makeInstall(base, "grace", signIn, address, children);
    return { base, ada, grace, asked, close };
  } catch (error) {
    await close();
    throw error;
  }
}

/** Start a session of the kind on the install's host with the job as its words, and answer its number. */
export async function startJob(install: Install, job: Job, kind: SessionKind = workingSession): Promise<string> {
  const before = new Set(listSessions(install.root).sessions.map((record) => record.id));
  const answer = await ask(install, kind.path, { body: JSON.stringify(kind.body(`JOB:${Buffer.from(JSON.stringify(job)).toString("base64")}:END`)), headers: install.headers });
  if (answer.status !== 200) throw new Error(`no session: ${answer.status} ${answer.body}`);
  const made = listSessions(install.root).sessions.filter((record) => !before.has(record.id));
  if (made.length !== 1) throw new Error(`no session: ${answer.body}`);
  return made[0].id;
}

/** What the session found, once its run has ended. */
export async function reportOf(install: Install, session: string): Promise<Report> {
  await until(() => !["running", "waiting-turn", "waiting-for-person"].includes(readSession(install.root, session)?.state ?? "running"), "end of the run");
  for (const event of readEvents(install.root, session)) {
    if (!("line" in event)) continue;
    const line = JSON.parse(String(event.line)) as { type?: string; result?: string };
    if (line.type === "result" && line.result !== undefined) return JSON.parse(line.result) as Report;
  }
  throw new Error(`the run told nothing: ${JSON.stringify([readSession(install.root, session)?.lastEnd, ...readEvents(install.root, session)])}`);
}

export async function inSession(install: Install, job: Job, kind: SessionKind = workingSession): Promise<Report> {
  return reportOf(install, await startJob(install, job, kind));
}

/** The same program with the same job, run by no sandbox. */
export function outside(install: Install, job: Job): Promise<Report> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(install.root, ".ai", "scratch", "path", "probe.cjs")], { cwd: install.root, env: install.environment, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let said = "";
    const killed = setTimeout(() => child.kill("SIGKILL"), 60_000);
    child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (said += chunk.toString()));
    child.on("close", () => {
      clearTimeout(killed);
      try {
        resolve(JSON.parse(out) as Report);
      } catch {
        reject(new Error(`the program told nothing: ${said}`));
      }
    });
    child.stdin.end(JSON.stringify(job));
  });
}

/** The folders of runs that are going for this install, which lie outside it. */
export function runFolders(install: Install): string[] {
  return readdirSync("/var/tmp")
    .filter((name) => name.startsWith("duncan-session-"))
    .map((name) => join("/var/tmp", name))
    .filter((folder) => {
      try {
        return readFileSync(join(folder, "run.json"), "utf-8").includes(install.root);
      } catch {
        return false;
      }
    });
}
