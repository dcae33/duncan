import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { request } from "node:https";
import { createServer, type AddressInfo, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { hasPersonsTerminal } from "../host/devices-command";
import { SERVE_ENDS, STOP_LIMIT_MS, endOfFault, endWithin } from "../host/ends";
import { endHost, hostRecordPath, startHost } from "../host/instance";
import { checkNetwork, NetworkProblem } from "../host/network";
import { CODE_LENGTH, openTerminalCode, spacedCode } from "../host/pairing";
import { PASS_HEADER } from "../host/pass";
import { readSession } from "../host/sessions";
import { isGroupAlive, trackGroup } from "../utils/process-group";
import { currentPidSpace } from "../heavy/registry";
import { startTimeOf } from "../models/session";
import { makeCertificate } from "./helpers/certificates";
import { makeInstallFixture, mcpRoot, type InstallFixture } from "./helpers/install-fixture";
import { OUTSIDE_SANDBOX } from "./helpers/open-sessions";
import { inPseudoTerminal } from "./helpers/terminal";

let mockRoot = "";
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: mockRoot, domain: "it", projectsDir: mockRoot, codebasesDir: mockRoot };
  },
}));

/** serve with no terminal, as a service runs it: what it writes is kept in a log, so it may hold nothing that lets anybody act. */

let fixture: InstallFixture;
const children: ChildProcess[] = [];
const servers: Server[] = [];
const tsxLoader = pathToFileURL(join(mcpRoot, "node_modules", "tsx", "dist", "loader.mjs")).href;
const serveArguments = (port = 0, preload: string[] = []): string[] => ["--import", tsxLoader, ...preload.flatMap((program) => ["--import", `data:text/javascript,${encodeURIComponent(program)}`]), join(mcpRoot, "src", "cli.ts"), "serve", JSON.stringify({ port })];

/** Shuts the way at the moment the host takes its record: after serve's look for a shut, before the host's own. */
const shutAtTheClaim = (): string => `
  import fs from "node:fs";
  import { syncBuiltinESMExports } from "node:module";
  const link = fs.linkSync;
  fs.linkSync = (from, to) => {
    link(from, to);
    if (String(to).endsWith("host.json")) fs.writeFileSync(${JSON.stringify(join(fixture.root, "assistant", "host", "network-shut.json"))}, ${JSON.stringify('{"version":1,"shutAt":"2026-12-25T00:00:00.000Z"}')}, { mode: 0o600 });
  };
  syncBuiltinESMExports();
`;

/** A server whose close is never over, as an end that hangs. */
const CLOSE_THAT_HANGS = `
  import http from "node:http";
  http.Server.prototype.close = function () { return this; };
`;

/** Holds a port of this machine, as another program would. */
async function takenPort(): Promise<number> {
  const holder = createServer();
  servers.push(holder);
  await new Promise<void>((resolve) => holder.listen(0, "127.0.0.1", () => resolve()));
  return (holder.address() as AddressInfo).port;
}

/** The exit code, or "still up" where the process has not ended in the time. */
const endedWithin = (host: Serve, ms: number): Promise<number | null | string> => Promise.race([host.ended, new Promise<string>((resolve) => setTimeout(() => resolve("still up"), ms).unref())]);

beforeEach(async () => {
  fixture = await makeInstallFixture("serve-no-terminal-");
  mockRoot = fixture.root;
});
afterEach(async () => {
  for (const child of children.splice(0)) if (child.exitCode === null) child.kill("SIGKILL");
  for (const server of servers.splice(0)) server.close();
  await fixture.cleanup();
});

interface Serve {
  child: ChildProcess;
  /** Everything it printed, on both outputs. */
  output: () => string;
  ended: Promise<number | null>;
}

function follow(child: ChildProcess): Serve {
  children.push(child);
  let printed = "";
  child.stdout?.on("data", (chunk: Buffer) => (printed += chunk.toString()));
  child.stderr?.on("data", (chunk: Buffer) => (printed += chunk.toString()));
  return { child, output: () => printed, ended: new Promise((resolve) => child.on("close", (code) => resolve(code))) };
}

/** As a service starts it: no terminal on either side. */
const serve = (port = 0, preload: string[] = []): Serve => follow(spawn(process.execPath, serveArguments(port, preload), { cwd: tmpdir(), env: { ...fixture.environment(), DUNCAN_ROOT: fixture.root }, stdio: ["ignore", "pipe", "pipe"] }));

async function until(condition: () => boolean, what: () => string): Promise<void> {
  const deadline = Date.now() + 40_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`waited for ${what()}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });

const isListening = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(true));
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(false)));
  });

const settings = (value: Record<string, unknown>): Promise<void> => writeFile(join(fixture.root, "config.json"), JSON.stringify(value));

async function withNetwork(more: Record<string, unknown> = {}): Promise<{ port: number; certificateFile: string; keyFile: string }> {
  const files = makeCertificate(fixture.base);
  const port = await freePort();
  await settings({ hostNetwork: { name: "duncan.test", address: "127.0.0.1", port, ...files, ...more } });
  return { port, ...files };
}

/** No link of the host's pass, no value of 32 random bytes, whatever it belongs to. */
function expectNoSecret(output: string, ...values: string[]): void {
  expect(output).not.toMatch(/secret=|\/open\?|(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/);
  for (const value of values) expect(output).not.toContain(value);
}

const pairOver = (port: number, certificateFile: string, code: string): Promise<{ token: string; second: string }> =>
  new Promise((resolve, reject) => {
    const body = JSON.stringify({ code, name: "phone" });
    const sent = request(
      { host: "127.0.0.1", port, path: "/pair", method: "POST", servername: "duncan.test", ca: readFileSync(certificateFile, "utf-8"), agent: false, headers: { host: `duncan.test:${port}`, origin: `https://duncan.test:${port}`, "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) } },
      (response) => {
        let answer = "";
        response.on("data", (chunk: Buffer) => (answer += chunk.toString()));
        response.on("end", () => resolve({ token: String(response.headers["set-cookie"]).split(";")[0].split("=")[1], second: (JSON.parse(answer) as { second: string }).second }));
      },
    );
    sent.on("error", reject);
    sent.end(body);
  });

describe("without a terminal", () => {
  it.each([
    ["on a first start", false],
    ["though a way once shut is recorded", true],
  ])("starts for this machine alone without the network setting, %s: no link, and one line that says what can be done", async (_case, isShut) => {
    if (isShut) fixture.run("devices", { action: "shut" });
    const host = serve();
    await until(() => host.output().includes("\n"), host.output);
    const lines = host.output().trim().split("\n");
    expect(lines).toHaveLength(1);
    const address = /http:\/\/127\.0\.0\.1:\d+/.exec(lines[0])?.[0] as string;
    expect(lines[0]).toContain("can be read");
    expect(lines[0]).toContain("in a terminal");
    expect((await fetch(`${address}/`)).status).toBe(200);
    expect((await fetch(`${address}/api/sessions`, { method: "POST", headers: { "content-type": "application/json", origin: address }, body: "{}" })).status).toBe(403);
    expectNoSecret(host.output());
    host.child.kill("SIGTERM");
    expect(await host.ended).toBe(SERVE_ENDS.orderly);
    expect(existsSync(hostRecordPath(fixture.root))).toBe(false);
  }, 60_000);

  it("starts with the setting, and from its start to the stop by the system writes no secret", async () => {
    const { port, certificateFile } = await withNetwork();
    const { code } = openTerminalCode(fixture.root, new Date());
    const host = serve();
    await until(() => host.output().includes("devices"), host.output);
    const device = await pairOver(port, certificateFile, code);
    expect(device.second).toHaveLength(43);
    const next = openTerminalCode(fixture.root, new Date()).code;
    host.child.kill("SIGTERM");
    expect(await host.ended).toBe(SERVE_ENDS.orderly);
    expect(code).toHaveLength(CODE_LENGTH);
    expectNoSecret(host.output(), code, spacedCode(code), next, spacedCode(next), device.token, device.second);
    expect(existsSync(hostRecordPath(fixture.root))).toBe(false);
    expect(await isListening(port)).toBe(false);
  }, 90_000);

  it("ends in order when the way is shut while it runs: no link, and the host for this machine is started by hand", async () => {
    const { port } = await withNetwork();
    const host = serve();
    await until(() => host.output().includes("devices"), host.output);
    fixture.run("devices", { action: "shut" });
    expect(await host.ended).toBe(SERVE_ENDS.orderly);
    expect(host.output()).toContain("by hand");
    expectNoSecret(host.output());
    expect(existsSync(hostRecordPath(fixture.root))).toBe(false);
    expect(await isListening(port)).toBe(false);

    const again = serve();
    expect(await again.ended).toBe(SERVE_ENDS.willNotPass);
    expect(again.output()).toContain("by hand");
    expectNoSecret(again.output());
  }, 120_000);

  it("starts no server for this machine at a shut: it ends in order though the port for that server is taken", async () => {
    const { port } = await withNetwork();
    const host = serve(await takenPort());
    await until(() => host.output().includes("devices"), host.output);
    fixture.run("devices", { action: "shut" });
    expect(await endedWithin(host, 30_000)).toBe(SERVE_ENDS.orderly);
    expect(host.output()).toContain("by hand");
    expect(host.output()).not.toContain("EADDRINUSE");
    expect(existsSync(hostRecordPath(fixture.root))).toBe(false);
    expect(await isListening(port)).toBe(false);
  }, 90_000);

  it("looks for a shut before it starts anything: one recorded ends it with 78, whatever holds the port for this machine", async () => {
    await withNetwork();
    fixture.run("devices", { action: "shut" });
    const host = serve(await takenPort());
    expect(await endedWithin(host, 40_000)).toBe(SERVE_ENDS.willNotPass);
    expect(host.output()).toContain("by hand");
  }, 60_000);

  it("ends with 78 and no link where the way is shut between its look and the start", async () => {
    await withNetwork();
    const host = serve(0, [shutAtTheClaim()]);
    expect(await endedWithin(host, 40_000)).toBe(SERVE_ENDS.willNotPass);
    expect(host.output()).toContain("by hand");
    expect(existsSync(hostRecordPath(fixture.root))).toBe(false);
    expectNoSecret(host.output());
  }, 60_000);

  it("ends all the same, after its own limit, where the end of the host is never over", async () => {
    const host = serve(0, [CLOSE_THAT_HANGS]);
    await until(() => host.output().includes("\n"), host.output);
    const before = Date.now();
    host.child.kill("SIGTERM");
    expect(await endedWithin(host, STOP_LIMIT_MS + 15_000)).toBe(SERVE_ENDS.orderly);
    expect(Date.now() - before).toBeGreaterThanOrEqual(STOP_LIMIT_MS - 1_000);
  }, 90_000);

  it.each([
    ["a brace is missing", '{ "hostNetwork": { "name": "duncan.test" }'],
    ["it holds no object", "[]"],
  ])("says that config.json cannot be read and does not try again, where %s", async (_case, text) => {
    await writeFile(join(fixture.root, "config.json"), text);
    const host = serve();
    expect(await endedWithin(host, 40_000)).toBe(SERVE_ENDS.willNotPass);
    expect(host.output()).toContain("config.json");
    expect(host.output()).toContain("cannot be read");
    expect(existsSync(hostRecordPath(fixture.root))).toBe(false);
  }, 60_000);

  it("finds another host of the install and does not try again", async () => {
    await withNetwork();
    await mkdir(join(fixture.root, "assistant", "host"), { recursive: true });
    await writeFile(hostRecordPath(fixture.root), JSON.stringify({ address: "https://duncan.test:9", pid: process.pid, processStarted: startTimeOf(process.pid), pidSpace: currentPidSpace(), root: fixture.root, startedAt: "2026-12-14T08:00:00.000Z" }));
    const host = serve();
    expect(await host.ended).toBe(SERVE_ENDS.willNotPass);
    expect(host.output()).toContain("https://duncan.test:9");
    expectNoSecret(host.output());
  }, 60_000);

  it.each([
    ["a certificate that is not there", { certificateFile: "/nowhere/none.cert" }, SERVE_ENDS.willNotPass, "does not exist"],
    ["a certificate for another name", { name: "other.test" }, SERVE_ENDS.willNotPass, "is not for other.test"],
    ["a public address", { address: "192.0.2.7" }, SERVE_ENDS.willNotPass, "not a private address"],
  ])("says by its exit code whether it is worth trying again: %s", async (_fault, changed, code, sentence) => {
    await withNetwork(changed);
    const host = serve();
    expect(await host.ended).toBe(code);
    expect(host.output()).toContain(sentence);
    expectNoSecret(host.output());
    expect(existsSync(hostRecordPath(fixture.root))).toBe(false);
  }, 60_000);

  it("waits by itself for an address no interface has yet, and ends in order at a stop", async () => {
    // A private address that no interface here has, looked at with `ip addr`: the host must not find it.
    await withNetwork({ address: "10.231.207.199" });
    const host = serve();
    await until(() => host.output().includes("devices"), host.output);
    expect(host.output()).toContain("closed");
    expect(host.output()).toContain("no network interface");
    expect(host.child.exitCode).toBeNull();
    expectNoSecret(host.output());
    host.child.kill("SIGTERM");
    expect(await host.ended).toBe(SERVE_ENDS.orderly);
    expect(existsSync(hostRecordPath(fixture.root))).toBe(false);
  }, 60_000);

  it("may try again when the port is still taken", async () => {
    const { port } = await withNetwork();
    const holder = createServer().listen(port, "127.0.0.1");
    servers.push(holder);
    await new Promise((resolve) => holder.once("listening", resolve));
    const host = serve();
    expect(await host.ended).toBe(SERVE_ENDS.mayPass);
    expectNoSecret(host.output());
  }, 60_000);

  it("does not try again on a wrong setting", async () => {
    await withNetwork();
    const written = JSON.parse(readFileSync(join(fixture.root, "config.json"), "utf-8")) as Record<string, unknown>;
    await settings({ ...written, hostSessionsAtOnce: 0 });
    const host = serve();
    expect(await host.ended).toBe(SERVE_ENDS.willNotPass);
    expect(host.output()).toContain("hostSessionsAtOnce");
    await settings({ hostNetwork: { name: "duncan.test" } });
    const second = serve();
    expect(await second.ended).toBe(SERVE_ENDS.willNotPass);
  }, 90_000);

  it("takes a certificate that is not valid yet for a fault that may pass, as with a clock that is not set yet", () => {
    const files = makeCertificate(fixture.base, "early");
    const setting = { name: "duncan.test", address: "127.0.0.1", port: 7443, ...files };
    const faultAt = (year: number): unknown => {
      try {
        checkNetwork(setting, [fixture.root], () => new Date(Date.UTC(year, 0, 1)));
      } catch (error) {
        return error;
      }
      return undefined;
    };
    expect(endOfFault(faultAt(2000))).toBe(SERVE_ENDS.mayPass);
    expect(endOfFault(faultAt(2100))).toBe(SERVE_ENDS.willNotPass);
    expect(faultAt(2000)).toBeInstanceOf(NetworkProblem);
  });
});

describe("whose terminal it is", () => {
  const none = { stdin: false, stdout: false, stderr: false };

  it.each(["linux", "darwin"] as const)("on %s no stream that is a terminal means a service, which is never given a link", (platform) => {
    expect(hasPersonsTerminal(platform, none, {})).toBe(false);
  });

  const gitBash = { MSYSTEM: "MINGW64" };

  it("on Windows takes streams that are no terminal for a person's where Git Bash says so", () => {
    expect(hasPersonsTerminal("win32", none, gitBash)).toBe(true);
  });

  it.each([{}, { MSYSTEM: "" }])("does not on Windows without that variable, as under a scheduled task: %j", (environment) => {
    expect(hasPersonsTerminal("win32", none, environment)).toBe(false);
  });

  it.each(["CLAUDE_CODE_CHILD_SESSION", "DUNCAN_STARTED_SESSION"])("does not on Windows where %s says an agent or a session runs it", (mark) => {
    expect(hasPersonsTerminal("win32", none, { ...gitBash, [mark]: "1" })).toBe(false);
  });

  it.each(["stdin", "stdout"] as const)("does not on Windows where %s is a terminal and the error output is not: it was sent to a file", (stream) => {
    expect(hasPersonsTerminal("win32", { ...none, [stream]: true }, gitBash)).toBe(false);
  });

  it.each(["linux", "win32"] as const)("on %s takes a terminal on the error output as before, whoever runs it", (platform) => {
    expect(hasPersonsTerminal(platform, { ...none, stderr: true }, { CLAUDE_CODE_CHILD_SESSION: "1" })).toBe(true);
  });
});

describe("on a terminal", () => {
  it("prints the link as before, on a real pseudo-terminal", async () => {
    const host = follow(inPseudoTerminal(process.execPath, serveArguments(), { cwd: tmpdir(), env: { ...fixture.environment(), DUNCAN_ROOT: fixture.root } }));
    await until(() => /\/open\?secret=\S+/.test(host.output()), host.output);
    const record = JSON.parse(readFileSync(hostRecordPath(fixture.root), "utf-8")) as { pid: number };
    process.kill(record.pid, "SIGINT");
    expect(await host.ended).toBe(0);
  }, 60_000);

  it("ends in order, with the reason and an exit code, where the way is shut and the server for this machine cannot start", async () => {
    await withNetwork();
    const taken = await takenPort();
    const host = follow(inPseudoTerminal(process.execPath, serveArguments(taken), { cwd: tmpdir(), env: { ...fixture.environment(), DUNCAN_ROOT: fixture.root } }));
    await until(() => host.output().includes("devices"), host.output);
    fixture.run("devices", { action: "shut" });
    expect(await endedWithin(host, 30_000)).toBe(SERVE_ENDS.mayPass);
    expect(host.output()).toContain("could not be started");
    expect(host.output()).toContain("EADDRINUSE");
    expect(existsSync(hostRecordPath(fixture.root))).toBe(false);
  }, 90_000);
});

describe("a stop by the system", () => {
  it("is over within its limit also when the host's own end never answers, and takes the runs' groups with it", async () => {
    const stubborn = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
    children.push(stubborn);
    await new Promise((resolve) => setTimeout(resolve, 200));
    await trackGroup(stubborn.pid as number);
    expect(await endWithin(() => new Promise<void>(() => {}), 200)).toBe(false);
    expect(isGroupAlive(stubborn.pid as number)).toBe(false);
  }, 20_000);

  it("ends a run that does not want to end, and records its session as interrupted", async () => {
    const program = join(fixture.base, "stubborn.mjs");
    await writeFile(program, 'process.on("SIGTERM", () => {});\nconsole.log(JSON.stringify({ type: "system", subtype: "init", apiKeySource: "none", session_id: "stubborn" }));\nsetInterval(() => {}, 1000);\n');
    const started = await startHost(fixture.root, 0, { runs: { program: [process.execPath, program], install: { workspaces: [], checkSpending: () => undefined, ...OUTSIDE_SANDBOX } } });
    if (!started.started) throw new Error(started.sentence);
    const answer = started.runs.start({ project: null, words: "Work." });
    if (!("session" in answer)) throw new Error(answer.refused);
    await until(() => readSession(fixture.root, answer.session.id)?.running?.group !== undefined, () => JSON.stringify(readSession(fixture.root, answer.session.id)));
    const group = readSession(fixture.root, answer.session.id)?.running?.group?.pid as number;
    const before = Date.now();
    expect(await endWithin(() => endHost(fixture.root, started))).toBe(true);
    expect(Date.now() - before).toBeLessThan(15_000);
    expect(isGroupAlive(group)).toBe(false);
    expect(readSession(fixture.root, answer.session.id)?.state).toBe("interrupted");
  }, 40_000);

  it.each([
    ["with no terminal", false],
    ["in a terminal", true],
  ])("ends the run at work too when the way is shut and the port for this machine is taken, %s", async (_case, hasTerminal) => {
    const program = join(fixture.base, "at-work.mjs");
    await writeFile(program, 'console.log(JSON.stringify({ type: "system", subtype: "init", apiKeySource: "none", session_id: "at-work" }));\nsetInterval(() => {}, 1000);\n');
    const files = makeCertificate(fixture.base);
    const network = { name: "duncan.test", address: "127.0.0.1", port: await freePort(), ...files };
    let ended: Promise<boolean> | undefined;
    let fault: unknown;
    const end = (): void => void (ended = endWithin(() => endHost(fixture.root, started as never)));
    const started = await startHost(fixture.root, await takenPort(), {
      network,
      hasTerminal,
      onShut: () => end(),
      onShutFailed: (given) => {
        fault = given;
        end();
      },
      runs: { program: [process.execPath, program], install: { workspaces: [], checkSpending: () => undefined, ...OUTSIDE_SANDBOX } },
    });
    if (!started.started) throw new Error(started.sentence);
    const answer = started.runs.start({ project: null, words: "Work." });
    if (!("session" in answer)) throw new Error(answer.refused);
    await until(() => readSession(fixture.root, answer.session.id)?.running?.group !== undefined, () => "a run at work");
    const group = readSession(fixture.root, answer.session.id)?.running?.group?.pid as number;
    try {
      fixture.run("devices", { action: "shut" });
      await until(() => ended !== undefined, () => "the host told of the shut");
      expect(await ended).toBe(true);
      expect(isGroupAlive(group)).toBe(false);
      expect(readSession(fixture.root, answer.session.id)?.state).toBe("interrupted");
      expect(existsSync(hostRecordPath(fixture.root))).toBe(false);
      expect(String(fault)).toContain(hasTerminal ? "EADDRINUSE" : "undefined");
    } finally {
      if (ended === undefined) await endHost(fixture.root, started);
    }
  }, 120_000);
});
