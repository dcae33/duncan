import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { runProcess } from "../benchmark/run-process";
import { claudeAdapter } from "../models/claude-adapter";
import { KEEPER_DOOR_PORT } from "../models/key-keeper";
import { bubblewrapCommand, makeEmptyFile } from "../sandbox/bubblewrap";
import { sandboxEnvironment } from "../sandbox/environment";
import { withHidden } from "../sandbox/hidden";
import { INSIDE_PROGRAM, insideArguments } from "../sandbox/inside";
import { describeSandbox, machineFacts, makeSandboxFolders } from "../sandbox/rules";
import { startVendorDoor, type VendorDoor } from "../sandbox/vendor-door";
import { assertBuildFresh } from "./helpers/built-command";
import { startModelStandIn, type ModelStandIn } from "./helpers/model-stand-in";
import { machineCheck, sandboxTestRoot } from "./helpers/sandbox-fixture";

/**
 * Whether the installed CLI can renew a subscription's sign-in that has run out, inside the sandbox,
 * where its sign-in file is the one file of its folder it may write, laid alone. It runs only when asked
 * for by hand, with DUNCAN_REAL_CLI_CHECK set, and calls no model and nothing of the vendor's: the home
 * and the CLI's folder are empty ones, the sign-in is invented, and the door leads both of the vendor's
 * hosts to a stand-in on this machine that speaks encrypted with a certificate made for the test.
 */

const isAsked = (process.env.DUNCAN_REAL_CLI_CHECK ?? "") !== "";
const RUN_OUT = { accessToken: "invented-access-that-ran-out", refreshToken: "invented-refresh", scopes: ["user:inference", "user:profile", "user:sessions:claude_code"], subscriptionType: "pro" };
const RENEWED = { access_token: "invented-access-renewed", refresh_token: "invented-refresh-renewed", expires_in: 28_800, token_type: "Bearer", scope: RUN_OUT.scopes.join(" ") };

let root: string;
let toClose: (() => Promise<void> | void)[];

/** The installed CLI's real file, found before anything changes the path. */
function installedCli(): string {
  for (const folder of (process.env.PATH ?? "").split(delimiter)) {
    try {
      return realpathSync(join(folder, claudeAdapter.files.program));
    } catch {
      // Not in this folder.
    }
  }
  throw new Error("the Claude CLI is not installed");
}

/** A key and a certificate for the vendor's hosts, signed by nobody but the test. */
function certificateFor(folder: string): { key: Buffer; cert: Buffer; path: string } {
  const key = join(folder, "stand-in.key");
  const path = join(folder, "stand-in.crt");
  const made = spawnSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "1", "-subj", "/CN=stand-in", "-addext", `subjectAltName=${claudeAdapter.vendorHosts.map((host) => `DNS:${host}`).join(",")}`, "-keyout", key, "-out", path], { encoding: "utf-8" });
  if (made.status !== 0) throw new Error(`the test's certificate could not be made: ${made.stderr}`);
  return { key: readFileSync(key), cert: readFileSync(path), path };
}

beforeEach(() => {
  root = sandboxTestRoot("sandbox-sign-in-renewal");
  toClose = [];
});
afterEach(async () => {
  for (const close of toClose.reverse()) await close();
  rmSync(root, { recursive: true, force: true });
});

(isAsked && machineCheck.available ? describe : describe.skip)(`the installed CLI renewing its sign-in inside${machineCheck.available ? "" : ` (skipped: ${machineCheck.reason})`}`, () => {
  jest.setTimeout(120_000);

  it("writes the renewed sign-in to the file laid alone, and the session goes on with it", async () => {
    const mcpRoot = join(__dirname, "..", "..");
    assertBuildFresh(join(mcpRoot, "src", "sandbox"), join(mcpRoot, INSIDE_PROGRAM));
    const cli = installedCli();
    const [home, cliFolder, work, session, ca] = ["home", "claude-config", "work", "session", "ca"].map((name) => join(root, name));
    for (const folder of [home, cliFolder, work, session, ca]) mkdirSync(folder, { recursive: true });
    const signInFile = join(cliFolder, claudeAdapter.files.signIn);
    writeFileSync(signInFile, JSON.stringify({ claudeAiOauth: { ...RUN_OUT, expiresAt: Date.now() - 3_600_000 } }), { mode: 0o600 });
    const before = readFileSync(signInFile, "utf-8");

    const certificate = certificateFor(ca);
    // The certificate the CLI is told to trust lies in its working folder, which it sees.
    writeFileSync(join(work, "stand-in.crt"), certificate.cert);
    const standIn: ModelStandIn = await startModelStandIn({ encrypted: { key: certificate.key, cert: certificate.cert }, renewal: RENEWED, replies: [{ text: "ok" }] });
    toClose.push(() => standIn.close());
    const standInPort = Number(new URL(standIn.address).port);
    const routed: string[] = [];
    const door: VendorDoor = await startVendorDoor({
      hosts: claudeAdapter.vendorHosts,
      port: KEEPER_DOOR_PORT + 1,
      parent: session,
      route: (host, port) => (routed.push(`${host}:${port}`), { host: "127.0.0.1", port: standInPort }),
    });
    toClose.push(() => door.close());

    const job = { NODE_EXTRA_CA_CERTS: join(work, "stand-in.crt"), HOME: home };
    const environment = sandboxEnvironment({ starter: { PATH: process.env.PATH }, job, adapter: claudeAdapter.doorVariables(door.address) });
    const facts = machineFacts({ PATH: process.env.PATH, [claudeAdapter.files.folderVariable]: cliFolder }, home, claudeAdapter.files);
    const program = join(mcpRoot, INSIDE_PROGRAM);
    const description = describeSandbox(undefined, { workingFolder: work, sessionFolder: session, signIn: "subscription", environment, doors: [door.door], starterFiles: [program, join(mcpRoot, "package.json"), process.execPath] }, facts);
    await makeSandboxFolders(description);
    const argv = [cli, "-p", "Say ok.", "--output-format", "stream-json", "--verbose", "--setting-sources", "project,local", "--permission-mode", "dontAsk"];
    const command = bubblewrapCommand(withHidden(description, undefined), [process.execPath, ...insideArguments(program, description.doors, argv)], { program: machineCheck.program ?? "bwrap", emptyFile: makeEmptyFile(session) });
    const result = await runProcess(command.argv, work, 90_000, command.environment, undefined, undefined, undefined, { environmentAlone: true });

    const after = readFileSync(signInFile, "utf-8");
    const asked = standIn.received.map((request) => `${request.method} ${request.path.split("?")[0]} ${request.headers.authorization ?? ""}`.trim());
    process.stderr.write(`${JSON.stringify({ exitCode: result.exitCode, timedOut: result.timedOut, routed, refused: door.refused(), asked, renewed: after !== before, stderr: result.stderr.slice(0, 600), last: result.stdout.trim().split("\n").pop()?.slice(0, 400) }, null, 2)}\n`);

    expect(asked).toContain("POST /v1/oauth/token");
    expect(JSON.parse(after).claudeAiOauth).toMatchObject({ accessToken: RENEWED.access_token, refreshToken: RENEWED.refresh_token });
    expect(asked).toContain(`POST /v1/messages Bearer ${RENEWED.access_token}`);
    expect(result).toMatchObject({ exitCode: 0, timedOut: false });
    expect(door.refused()).toEqual([]);
  });
});
