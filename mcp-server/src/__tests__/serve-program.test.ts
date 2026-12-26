import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { request } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

let TEST_ROOT: string;
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, engineDir: TEST_ROOT, domain: "it", projectsDir: join(TEST_ROOT, "domains", "it", "projects"), codebasesDir: join(TEST_ROOT, "codebases") };
  },
}));

import { hostAddresses } from "../dashboard/server";
import { shutWay } from "../host/devices";
import { endHost, hostRecordPath, readHostRecord, startHost, type HostStart } from "../host/instance";
import { ProgramProblem } from "../host/program";
import { readSession } from "../host/sessions";
import { makeFakeClaude } from "./helpers/fake-claude";
import { makeInstallFixture, mcpRoot, type InstallFixture } from "./helpers/install-fixture";
import { OUTSIDE_SANDBOX } from "./helpers/open-sessions";
import { AS_IN_A_TERMINAL } from "./helpers/terminal";
import { makeCertificate } from "./helpers/certificates";

/** The host that a program runs: every address of the server's own list, and each kind of start. */

const PASS = "Kq7#vZ2m!Rt9xLp4Wd8sHf3nGb6cJy1aUe5o";

let folder: string;
let passFile: string;
const started: HostStart[] = [];

const passIn = (path: string): string => {
  writeFileSync(path, `${PASS}\n`);
  chmodSync(path, 0o600);
  return path;
};

interface Answer {
  status: number;
  headers: Record<string, unknown>;
  body: string;
}

function ask(port: number, method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const sent = request({ host: "127.0.0.1", port, path, method, headers, agent: false }, (response) => {
      let text = "";
      const done = (): void => {
        const { date: _date, ...others } = response.headers;
        resolve({ status: response.statusCode ?? 0, headers: others, body: text });
      };
      // A stream is known by its head.
      if (String(response.headers["content-type"]).startsWith("text/event-stream")) {
        done();
        response.destroy();
        return;
      }
      response.on("data", (chunk: Buffer) => (text += chunk.toString()));
      response.on("end", done);
    });
    sent.on("error", reject);
    sent.end(body);
  });
}

const withPass = { authorization: `Bearer ${PASS}` };

const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });

describe("in the process", () => {
  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), "serve-program-"));
    TEST_ROOT = join(folder, "install");
    mkdirSync(join(TEST_ROOT, "domains", "it", "projects"), { recursive: true });
    passFile = passIn(join(folder, "pass"));
  });
  afterEach(async () => {
    for (const host of started.splice(0)) if (host.started) await endHost(TEST_ROOT, host);
    await rm(folder, { recursive: true, force: true });
  });

  async function start(): Promise<Extract<HostStart, { started: true }>> {
    const host = await startHost(TEST_ROOT, 0, { program: { passFile }, runs: { program: [makeFakeClaude(folder).program], install: { workspaces: [], checkSpending: () => undefined, ...OUTSIDE_SANDBOX } } });
    started.push(host);
    if (!host.started) throw new Error(host.sentence);
    return host;
  }

  it("answers every address of the server's list only to the pass in its header", async () => {
    const { handle, link, record } = await start();
    expect(link).toBe("");
    expect(record).toMatchObject({ address: `http://127.0.0.1:${handle.port}`, program: true });
    const addresses = [...hostAddresses("0123456789abcdef"), { method: "GET" as const, path: "/nowhere" }, { method: "POST" as const, path: "/nowhere" }];
    const reference = await ask(handle.port, "GET", "/");
    expect(reference).toMatchObject({ status: 401, body: '{"error":"refused"}' });
    for (const { method, path } of addresses) {
      const tried: [string, string, Record<string, string>][] = [
        ["without it", path, {}],
        ["with a wrong one", path, { authorization: "Bearer wrong" }],
        ["with it in the address", `${path}?pass=${encodeURIComponent(PASS)}&authorization=Bearer%20${encodeURIComponent(PASS)}`, {}],
        ["with it in a cookie", path, { cookie: `authorization=Bearer ${PASS}; duncan-host-pass=${PASS}` }],
      ];
      for (const [how, asked, headers] of tried) {
        expect({ method, path, how, answer: await ask(handle.port, method, asked, headers) }).toEqual({ method, path, how, answer: reference });
      }
      const answered = await ask(handle.port, method, path, { ...withPass, "content-type": "application/json" }, method === "POST" ? "{}" : undefined);
      expect({ method, path, status: answered.status }).not.toEqual({ method, path, status: 401 });
      expect({ method, path, status: answered.status }).not.toEqual({ method, path, status: 403 });
    }
  }, 60_000);

  it("names the program as no device in the record of a session or a question", async () => {
    const { handle, runs } = await start();
    const write = (command: string, body: unknown): Promise<Answer> => ask(handle.port, "POST", `/api/${command}`, { ...withPass, "content-type": "application/json" }, JSON.stringify(body));
    for (const [command, body] of [["session-start", { project: null, words: "Hello." }], ["session-ask", { words: "What is this?" }]] as const) {
      const answer = JSON.parse((await write(command, body)).body) as { session?: { id: string } };
      expect(answer.session).toBeDefined();
      expect(readSession(TEST_ROOT, String(answer.session?.id))).not.toHaveProperty("device");
    }
    await runs.idle();
  });

  it("runs no watch for the way from the network, so a way recorded as shut changes nothing", async () => {
    shutWay(TEST_ROOT, new Date());
    const host = await start();
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect(host.link).toBe("");
    expect((await ask(host.handle.port, "GET", "/host/sessions", withPass)).status).toBe(200);
    expect((await ask(host.handle.port, "GET", "/host/sessions")).status).toBe(401);
  });

  it("has a try made just before its end among those the log of refusals keeps", async () => {
    const host = await start();
    await ask(host.handle.port, "GET", "/");
    await endHost(TEST_ROOT, host);
    started.length = 0;
    const kept = JSON.parse(readFileSync(join(TEST_ROOT, "assistant", "host", "refusals.json"), "utf-8")) as { hours: Record<string, Record<string, number>> };
    expect(Object.values(kept.hours)).toEqual([{ "127.0.0.1": 1 }]);
  });

  it("says to a second start that a program runs it", async () => {
    await start();
    const second = await startHost(TEST_ROOT, 0);
    expect(second.started).toBe(false);
    expect(!second.started && second.sentence).toMatch(/^A host of this install is running at http:\/\/127\.0\.0\.1:\d+, started \S+ as process \d+: a program runs it, /);
    expect(!second.started && second.sentence).not.toMatch(/link|terminal/);
  });

  it.each([
    ["the pass file is missing", () => ({ program: { passFile: join(folder, "none") } })],
    ["the network is set beside it", () => ({ program: { passFile }, network: { name: "duncan.test", address: "127.0.0.1", port: 7443, ...makeCertificate(folder) } })],
  ])("does not start when %s, and leaves no record", async (_what, options) => {
    await expect(startHost(TEST_ROOT, 0, options())).rejects.toThrow(ProgramProblem);
    expect(existsSync(hostRecordPath(TEST_ROOT))).toBe(false);
  });
});

describe("the command serve", () => {
  let fixture: InstallFixture;
  const children: ChildProcessWithoutNullStreams[] = [];
  const tsxLoader = pathToFileURL(join(mcpRoot, "node_modules", "tsx", "dist", "loader.mjs")).href;

  beforeEach(async () => {
    fixture = await makeInstallFixture("serve-program-");
    passFile = passIn(join(fixture.base, "pass"));
  });
  afterEach(async () => {
    for (const child of children.splice(0)) if (child.exitCode === null) child.kill("SIGKILL");
    await fixture.cleanup();
  });

  const settings = (value: unknown): void => writeFileSync(join(fixture.root, "config.json"), JSON.stringify(value));

  function serve(inTerminal: boolean, port = 0): { child: ChildProcessWithoutNullStreams; output: () => string; ended: Promise<number | null> } {
    const child = spawn(process.execPath, ["--import", tsxLoader, ...(inTerminal ? AS_IN_A_TERMINAL : []), join(mcpRoot, "src", "cli.ts"), "serve", JSON.stringify({ port })], { cwd: tmpdir(), env: { ...fixture.environment(), DUNCAN_ROOT: fixture.root } });
    children.push(child);
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk: Buffer) => (output += chunk.toString()));
    return { child, output: () => output, ended: new Promise((resolve) => child.on("close", (code) => resolve(code))) };
  }

  async function until(condition: () => boolean, host: ReturnType<typeof serve>): Promise<void> {
    const deadline = Date.now() + 30_000;
    while (!condition()) {
      if (host.child.exitCode !== null || Date.now() > deadline) throw new Error(`serve wrote: ${host.output()}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  /** Every file under a folder that holds the text. */
  const holding = (path: string, text: string): string[] =>
    readdirSync(path, { withFileTypes: true, recursive: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .filter((file) => readFileSync(file, "utf-8").includes(text));

  it("without either setting prints the link, as before", async () => {
    const host = serve(true);
    await until(() => /secret=/.test(host.output()), host);
    const address = /http:\/\/127\.0\.0\.1:\d+/.exec(host.output())?.[0] as string;
    expect((await fetch(`${address}/`)).status).toBe(200);
    expect(readHostRecord(fixture.root)).not.toHaveProperty("program");
    host.child.kill("SIGINT");
    expect(await host.ended).toBe(0);
  }, 90_000);

  it("with the network setting serves paired devices, and no pass of a program", async () => {
    const port = await freePort();
    settings({ hostNetwork: { name: "duncan.test", address: "127.0.0.1", port, ...makeCertificate(fixture.base) } });
    const host = serve(true);
    await until(() => host.output().includes("paired devices"), host);
    expect(readHostRecord(fixture.root)).not.toHaveProperty("program");
    host.child.kill("SIGINT");
    expect(await host.ended).toBe(0);
  }, 90_000);

  it.each([
    ["in a terminal", true],
    ["with no terminal", false],
  ])("with the program setting, %s, prints its address and no link, and writes the pass nowhere", async (_how, inTerminal) => {
    settings({ hostProgram: { passFile }, hostPerson: "Ada" });
    const host = serve(inTerminal);
    await until(() => host.output().includes("Ctrl-C"), host);
    const address = /http:\/\/127\.0\.0\.1:\d+/.exec(host.output())?.[0] as string;
    expect(host.output()).toContain("run by a program");
    expect(host.output()).not.toMatch(/secret=|\/open\?|Every account of this machine|in your browser/);
    expect((await fetch(`${address}/`)).status).toBe(401);
    expect((await fetch(`${address}/`, { headers: withPass })).status).toBe(200);
    expect(readHostRecord(fixture.root)).toMatchObject({ address, program: true });

    const second = serve(inTerminal, Number(new URL(address).port) + 1);
    expect(await second.ended).toBe(78);
    expect(second.output()).toContain("a program runs it");

    host.child.kill("SIGINT");
    expect(await host.ended).toBe(0);
    expect(host.output()).toContain("without the pass");
    expect(host.output()).not.toContain(PASS);
    expect(holding(fixture.root, PASS)).toEqual([]);
  }, 90_000);

  it.each([
    ["the setting is wrong", () => ({ hostProgram: { passFile: "pass" } }), "needs the pass file by its full path"],
    ["the pass file is missing", () => ({ hostProgram: { passFile: join(fixture.base, "none") } }), "none does not exist"],
    ["the network is set beside it", () => ({ hostProgram: { passFile }, hostNetwork: { name: "duncan.test", address: "127.0.0.1", port: 7443, ...makeCertificate(fixture.base) } }), "take one of the two out"],
  ])("does not start when %s, says why, and will not by being started again", async (_what, value, said) => {
    settings(value());
    const host = serve(true);
    expect(await host.ended).toBe(78);
    expect(host.output()).toContain(said);
    expect(existsSync(hostRecordPath(fixture.root))).toBe(false);
  }, 60_000);

  it("leaves the commands of devices and of the service saying what holds for a host a program runs", async () => {
    settings({ hostProgram: { passFile } });
    const listed = fixture.run("devices", {});
    expect(listed.toPair).toContain("hostProgram");
    expect(listed.toPair).not.toContain("hostNetwork");
    const service = fixture.runRaw("host-service", {});
    expect(service.stderr).not.toContain("hostNetwork");
  }, 60_000);
});
