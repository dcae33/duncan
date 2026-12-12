import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { dirname, join } from "node:path";
import { connect as tlsConnect, createServer as createTlsServer, type Server as TlsServer } from "node:tls";
import { claudeAdapter } from "../models/claude-adapter";
import { bubblewrapCommand, makeEmptyFile } from "../sandbox/bubblewrap";
import { sandboxEnvironment } from "../sandbox/environment";
import { INSIDE_PROGRAM, insideArguments } from "../sandbox/inside";
import { describeSandbox, machineFacts, makeSandboxFolders } from "../sandbox/rules";
import { startVendorDoor, type VendorDoor } from "../sandbox/vendor-door";
import { assertBuildFresh } from "./helpers/built-command";
import { itInSandbox, machineCheck, runAsync, sandboxTestRoot } from "./helpers/sandbox-fixture";

let root: string;
let certificate: string;
let privateKeyPath: string;
let standIn: TlsServer;
let standInPort: number;
let seenNames: string[];
let routed: string[];
let toClose: (() => Promise<void> | void)[];

/** A stand-in for the vendor that speaks only encrypted, with a certificate made for the test, and sends back what it was sent. */
async function startStandIn(): Promise<void> {
  const folder = join(root, "stand-in");
  mkdirSync(folder);
  privateKeyPath = join(folder, "stand-in.key");
  const certificatePath = join(folder, "stand-in.crt");
  const made = spawnSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "1", "-subj", "/CN=stand-in", "-addext", `subjectAltName=${claudeAdapter.vendorHosts.map((host) => `DNS:${host}`).join(",")}`, "-keyout", privateKeyPath, "-out", certificatePath], { encoding: "utf-8" });
  if (made.status !== 0) throw new Error(`the test's certificate could not be made: ${made.stderr}`);
  certificate = readFileSync(certificatePath, "utf-8");
  standIn = createTlsServer({ key: readFileSync(privateKeyPath), cert: certificate }, (socket) => {
    seenNames.push(socket.servername || "");
    socket.on("data", (chunk) => socket.write(chunk));
  });
  await new Promise<void>((resolve) => standIn.listen(0, "127.0.0.1", resolve));
  standInPort = (standIn.address() as { port: number }).port;
  toClose.push(() => void standIn.close());
}

async function doorOf(): Promise<VendorDoor> {
  const door = await startVendorDoor({
    hosts: claudeAdapter.vendorHosts,
    port: 4200,
    parent: root,
    route: (host, port) => {
      routed.push(`${host}:${port}`);
      return { host: "127.0.0.1", port: standInPort };
    },
  });
  toClose.push(() => door.close());
  return door;
}

beforeEach(async () => {
  root = sandboxTestRoot("sandbox-vendor-door");
  seenNames = [];
  routed = [];
  toClose = [];
  await startStandIn();
});

afterEach(async () => {
  for (const close of toClose.reverse()) await close();
  rmSync(root, { recursive: true, force: true });
});

/** What the door answers to a request's first lines, and the connection, still open. */
function ask(socketPath: string, head: string): Promise<{ status: string; socket: Socket }> {
  return new Promise((resolve, reject) => {
    const socket = connect(socketPath, () => socket.write(head));
    let received = Buffer.alloc(0);
    const onData = (chunk: Buffer): void => {
      received = Buffer.concat([received, chunk]);
      const end = received.indexOf("\r\n\r\n");
      if (end < 0) return;
      socket.off("data", onData);
      resolve({ status: received.subarray(0, received.indexOf("\r\n")).toString(), socket });
    };
    socket.on("data", onData);
    socket.on("error", reject);
  });
}

const connectTo = (target: string): string => `CONNECT ${target} HTTP/1.1\r\nhost: ${target}\r\n\r\n`;

/** Bytes sent over the encrypted connection the door opened, and what came back. */
function overEncrypted(socket: Socket, host: string, payload: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const encrypted = tlsConnect({ socket, servername: host, ca: certificate }, () => encrypted.write(payload));
    let received = Buffer.alloc(0);
    encrypted.on("data", (chunk: Buffer) => {
      received = Buffer.concat([received, chunk]);
      if (received.length >= payload.length) {
        encrypted.end();
        resolve(received);
      }
    });
    encrypted.on("error", reject);
  });
}

describe("the door on the subscription", () => {
  it("passes a listed host's encrypted connection on, its traffic unchanged", async () => {
    const door = await doorOf();
    const payload = Buffer.from(Array.from({ length: 70_000 }, (_, index) => index % 251));
    for (const host of claudeAdapter.vendorHosts) {
      const { status, socket } = await ask(door.door.socket, connectTo(`${host}:443`));
      expect(status).toBe("HTTP/1.1 200 Connection Established");
      expect((await overEncrypted(socket, host, payload)).equals(payload)).toBe(true);
    }
    expect(seenNames).toEqual([...claudeAdapter.vendorHosts]);
    expect(routed).toEqual(claudeAdapter.vendorHosts.map((host) => `${host}:443`));
    expect(door.refused()).toEqual([]);
  });

  it("refuses another host and names it", async () => {
    const door = await doorOf();
    const { status } = await ask(door.door.socket, connectTo("files.example.com:443"));
    expect(status).toBe("HTTP/1.1 403 Forbidden");
    expect(door.refused()).toEqual(["files.example.com:443"]);
    expect(routed).toEqual([]);
  });

  it("refuses a plain request, even to a listed host", async () => {
    const door = await doorOf();
    const { status } = await ask(door.door.socket, "POST http://api.anthropic.com/v1/messages HTTP/1.1\r\nhost: api.anthropic.com\r\ncontent-length: 2\r\n\r\n{}");
    expect(status).toMatch(/^HTTP\/1\.1 405/);
    expect(door.refused()).toEqual(["api.anthropic.com"]);
    expect(routed).toEqual([]);
  });

  it("refuses a listed host at another port", async () => {
    const door = await doorOf();
    const { status } = await ask(door.door.socket, connectTo("api.anthropic.com:80"));
    expect(status).toBe("HTTP/1.1 403 Forbidden");
    expect(door.refused()).toEqual(["api.anthropic.com:80"]);
  });

  it("listens in a folder only the starter's user can enter, and takes it away when it closes", async () => {
    const door = await doorOf();
    expect(door.address).toBe("http://127.0.0.1:4200");
    expect(statSync(dirname(door.door.socket)).mode & 0o777).toBe(0o700);
    await door.close();
    expect(existsSync(dirname(door.door.socket))).toBe(false);
  });

  itInSandbox("is the only way out of a sandbox: a session reaches a listed host through it and nothing else", async () => {
    const mcpRoot = join(__dirname, "..", "..");
    assertBuildFresh(join(mcpRoot, "src"), join(mcpRoot, INSIDE_PROGRAM));
    const door = await doorOf();
    const installRoot = join(root, "install");
    const work = join(root, "work");
    mkdirSync(work, { recursive: true });
    const program = join(installRoot, "mcp-server", INSIDE_PROGRAM);
    mkdirSync(dirname(program), { recursive: true });
    writeFileSync(program, readFileSync(join(mcpRoot, INSIDE_PROGRAM)));
    writeFileSync(join(installRoot, "mcp-server", "package.json"), `${JSON.stringify({ type: "module" })}\n`);
    writeFileSync(join(work, "stand-in.crt"), certificate);

    const environment = sandboxEnvironment({ starter: { PATH: process.env.PATH }, adapter: claudeAdapter.doorVariables(door.address) });
    const description = describeSandbox({ rootDir: installRoot, workspaces: [] }, { workingFolder: work, sessionFolder: join(root, "session"), signIn: "subscription", environment, doors: [door.door] }, machineFacts({ PATH: process.env.PATH }, join(root, "home"), claudeAdapter.files));
    await makeSandboxFolders(description);
    const script = `
      const net = require("net"), tls = require("tls"), fs = require("fs");
      const proxy = new URL(process.env.HTTPS_PROXY);
      const through = (target) => new Promise((resolve) => {
        const socket = net.connect(Number(proxy.port), proxy.hostname, () => socket.write("CONNECT " + target + " HTTP/1.1\\r\\nhost: " + target + "\\r\\n\\r\\n"));
        socket.once("data", (chunk) => {
          const status = chunk.toString().split("\\r\\n")[0];
          if (!status.includes(" 200 ")) { socket.destroy(); return resolve(status); }
          const encrypted = tls.connect({ socket, servername: target.split(":")[0], ca: fs.readFileSync("stand-in.crt") }, () => encrypted.write("hello"));
          encrypted.once("data", (reply) => { encrypted.destroy(); resolve(status + " / " + reply); });
          encrypted.on("error", (error) => resolve(error.code));
        });
        socket.on("error", (error) => resolve(error.code));
      });
      const direct = () => new Promise((resolve) => { const socket = net.connect(443, "1.1.1.1"); socket.on("connect", () => resolve("open")); socket.on("error", (error) => resolve(error.code)); });
      (async () => { console.log(await through("api.anthropic.com:443")); console.log(await through("files.example.com:443")); console.log(await direct()); })();`;
    const command = bubblewrapCommand(description, [process.execPath, ...insideArguments(program, description.doors, ["node", "-e", script])], { program: machineCheck.program ?? "bwrap", emptyFile: makeEmptyFile(join(root, "session")) });
    const ran = await runAsync(command.argv, command.environment);
    expect(ran.stdout.trim().split("\n")).toEqual(["HTTP/1.1 200 Connection Established / hello", "HTTP/1.1 403 Forbidden", expect.stringMatching(/ENETUNREACH|EHOSTUNREACH/)]);
    expect(door.refused()).toEqual(["files.example.com:443"]);
  });
});
