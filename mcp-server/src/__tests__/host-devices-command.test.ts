import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addDevice, isWayShut, readDevices } from "../host/devices";
import { devicesCodeCommand, devicesCommand, type CodeContext, type DevicesContext } from "../host/devices-command";
import { createPairing, pendingCodeFile } from "../host/pairing";
import { decide } from "../rules/decide";
import type { HostRecord } from "../host/instance";
import { currentPidSpace } from "../heavy/registry";
import { startTimeOf } from "../models/session";
import { makeInstallFixture, type InstallFixture } from "./helpers/install-fixture";

const hostRecordPath = (rootDir: string): string => join(rootDir, "assistant", "host", "host.json");

let root: string;
let shown: string[];
const network = { setting: { name: "duncan.test", address: "192.168.7.20", port: 7443, certificateFile: "/x/c", keyFile: "/x/k" } };
const AT = new Date("2026-03-01T10:00:00Z");

const context = (changed: Partial<DevicesContext> = {}): DevicesContext => ({ rootDir: root, network, ...changed });
const codeContext = (changed: Partial<CodeContext> = {}): CodeContext => ({ ...context(), environment: {}, terminal: { isTerminal: true, show: (text) => shown.push(text) }, isHostRunning: () => true, now: () => AT, ...changed });
const add = (name: string) => addDevice(root, { name, tokenDigest: `t-${name}`, secondDigest: `s-${name}`, at: AT });
const names = (): string[] => {
  const read = readDevices(root);
  if ("problem" in read) throw new Error(read.problem);
  return read.devices.map((device) => device.name);
};

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "devices-command-"));
  mkdirSync(join(root, "assistant", "host"), { recursive: true });
  shown = [];
});
afterEach(() => rm(root, { recursive: true, force: true }));

describe("devices: what closes, which an agent may do on the person's word", () => {
  it("names the devices with their times and nothing they hold, and says where a code is shown", () => {
    const phone = add("phone");
    const answer = devicesCommand({}, context());
    expect(answer).toEqual({ way: "open", address: "https://duncan.test:7443", devices: [{ id: phone.id, name: "phone", pairedAt: AT.toISOString(), lastUsedAt: AT.toISOString() }], toPair: expect.stringContaining("https://duncan.test:7443/devices") });
    expect(JSON.stringify(answer)).not.toContain("t-phone");
  });

  it("takes one off by its id or its name, and all with one word", () => {
    const phone = add("phone");
    add("laptop");
    add("tablet");
    expect(devicesCommand({ action: "remove", device: phone.id }, context())).toMatchObject({ removed: ["phone"] });
    expect(devicesCommand({ action: "remove", device: "laptop" }, context())).toMatchObject({ removed: ["laptop"] });
    expect(names()).toEqual(["tablet"]);
    add("phone");
    expect(devicesCommand({ action: "remove-all" }, context())).toMatchObject({ removed: ["tablet", "phone"] });
    expect(names()).toEqual([]);
  });

  it("takes nothing off when a name is two devices' or nobody's, and says which ids there are", () => {
    const first = add("phone");
    const second = add("phone");
    expect(() => devicesCommand({ action: "remove", device: "phone" }, context())).toThrow(new RegExp(`${first.id}.*${second.id}`));
    expect(() => devicesCommand({ action: "remove", device: "watch" }, context())).toThrow("No device");
    expect(names()).toHaveLength(2);
  });

  it("shuts the way from the network and takes every device off, and ends a code that was open", () => {
    add("phone");
    devicesCodeCommand({}, codeContext());
    expect(devicesCommand({ action: "shut" }, context())).toMatchObject({ way: "shut", removed: ["phone"] });
    expect(isWayShut(root)).toBe(true);
    expect(existsSync(pendingCodeFile(root))).toBe(false);
    expect(devicesCommand({}, context())).toMatchObject({ way: "shut", devices: [] });
  });

  it("has no word that shows a code or opens a way", () => {
    for (const action of ["code", "pair", "reopen", "open"]) expect(() => devicesCommand({ action }, context())).toThrow("list, remove, remove-all, shut");
    expect(() => devicesCommand({ reopen: true }, context())).toThrow("Unknown");
  });
});

describe("devices-code: the person's alone", () => {
  it("shows a code on the terminal that pairs a device, and keeps it out of its answer", async () => {
    const answer = devicesCodeCommand({}, codeContext());
    const code = /([2-9A-Z]{5})-([2-9A-Z]{5})/.exec(shown.join("\n"));
    expect(code).not.toBeNull();
    expect(JSON.stringify(answer)).not.toMatch(new RegExp(`${code?.[1]}|${code?.[2]}`));
    expect(shown.join("\n")).toContain("https://duncan.test:7443");
    expect(await createPairing(root, () => AT).take(String(code?.[0]), "phone")).toHaveProperty("paired");
  });

  it("says where the code is typed and that it goes into no chat", () => {
    const shown: string[] = [];
    devicesCodeCommand({}, codeContext({ terminal: { isTerminal: true, show: (text) => shown.push(text) } }));
    expect(shown.join("\n")).toContain("Type it nowhere else, and never into a chat.");
  });

  it("says that a host is to be started when none runs", () => {
    devicesCodeCommand({}, codeContext({ isHostRunning: () => false }));
    expect(shown.join("\n")).toContain("serve");
  });

  it.each([
    ["without a terminal", { terminal: { isTerminal: false, show: () => {} } }],
    ["where an agent's host runs it", { environment: { CLAUDE_CODE_CHILD_SESSION: "1" } }],
    ["in a session Duncan started", { environment: { DUNCAN_STARTED_SESSION: "1" } }],
  ])("shows nothing and writes nothing %s, and says which page shows a code", (_where, changed) => {
    for (const input of [{}, { reopen: true }]) {
      devicesCommand({ action: "shut" }, context());
      expect(() => devicesCodeCommand(input, codeContext(changed as Partial<CodeContext>))).toThrow("https://duncan.test:7443/devices");
      expect(isWayShut(root)).toBe(true);
    }
    expect(shown).toEqual([]);
    expect(existsSync(pendingCodeFile(root))).toBe(false);
  });

  it("opens a shut way again only when asked to", () => {
    devicesCommand({ action: "shut" }, context());
    expect(() => devicesCodeCommand({}, codeContext())).toThrow("reopen");
    devicesCodeCommand({ reopen: true }, codeContext());
    expect(isWayShut(root)).toBe(false);
    expect(shown.join("\n")).toContain("Start the host again");
  });

  it("has nothing to pair without the setting", () => {
    expect(() => devicesCodeCommand({}, codeContext({ network: {} }))).toThrow("hostNetwork");
    expect(existsSync(pendingCodeFile(root))).toBe(false);
  });

  it("has nothing to pair on a host a program runs, also beside a way the network setting names", () => {
    for (const changed of [{ network: {} }, {}]) {
      expect(() => devicesCodeCommand({}, codeContext({ ...changed, isRunByProgram: true }))).toThrow("A program runs this host");
      expect(devicesCommand({}, context({ ...changed, isRunByProgram: true }))).toMatchObject({ toPair: expect.stringContaining("no device is paired") as string });
    }
    expect(devicesCommand({ action: "shut" }, context({ isRunByProgram: true }))).not.toHaveProperty("toOpenAgain");
    expect(shown).toEqual([]);
    expect(existsSync(pendingCodeFile(root))).toBe(false);
  });
});

describe("a way that is closed for now", () => {
  const why = "The interface lan0 of the setting has no address: it is not there, or it has none yet.";
  const closedBecause = (): string => why;

  it("is said by the list of devices, with why", () => {
    expect(devicesCommand({}, context({ closedBecause }))).toMatchObject({ way: "closed", why, address: "https://duncan.test:7443" });
  });

  it("is said by the command that shows a code, on the terminal and in its answer", () => {
    expect(devicesCodeCommand({}, codeContext({ closedBecause }))).toMatchObject({ way: "closed", why });
    expect(shown.join("\n")).toContain(`closed for now: ${why}`);
  });

  it("is not said of a way that is shut", () => {
    devicesCommand({ action: "shut" }, context({ closedBecause }));
    expect(devicesCommand({}, context({ closedBecause }))).toMatchObject({ way: "shut" });
    expect(devicesCommand({}, context({ closedBecause }))).not.toHaveProperty("why");
  });

  describe("as the command line reads it from the record of a host", () => {
    let fixture: InstallFixture;
    beforeEach(async () => {
      fixture = await makeInstallFixture("devices-closed-");
      await writeFile(join(fixture.root, "config.json"), JSON.stringify({ hostNetwork: network.setting }));
      mkdirSync(join(fixture.root, "assistant", "host"), { recursive: true });
    });
    afterEach(() => fixture.cleanup());

    const record = (changed: Partial<HostRecord> = {}): void =>
      writeFileSync(hostRecordPath(fixture.root), JSON.stringify({ address: "https://duncan.test:7443", pid: process.pid, processStarted: startTimeOf(process.pid) ?? null, pidSpace: currentPidSpace(), root: fixture.root, startedAt: AT.toISOString(), closed: why, ...changed }));

    it("says it for a host that runs", () => {
      record();
      expect(fixture.run("devices", {})).toMatchObject({ way: "closed", why });
    });

    it.each([
      ["is gone", { pid: 4_194_300 }],
      ["was of another install", { root: "/nowhere/else" }],
    ] as [string, Partial<HostRecord>][])("takes nothing from the record of a host that %s", (_case, changed) => {
      record(changed);
      const answer = fixture.run("devices", {});
      expect(answer).toMatchObject({ way: "open" });
      expect(answer).not.toHaveProperty("why");
    });
  });
});

describe("the rules guard", () => {
  const rulesGuard = (rootDir: string, command: string) => decide({ tool: "Bash", input: { command }, cwd: rootDir, session: null }, [], { rootDir }).decision as { decision: string; reason?: string };

  it.each([
    "./duncan devices-code",
    "node mcp-server/dist/cli.js devices-code '{\"reopen\":true}'",
    "cd /tmp && ./duncan devices-code | tee out",
    "bash -c './duncan devices-code'",
    "./duncan heavy-run '{\"command\":[\"./duncan\",\"devices-code\"],\"cwd\":\".\"}'",
  ])("refuses %s to an agent, with what to do in its place", (command) => {
    const answer = rulesGuard(root, command);
    expect(answer.decision).toBe("deny");
    expect(answer.reason).toContain("devices");
    expect(answer.reason).toContain("their own terminal");
  });

  it.each(["./duncan devices", "./duncan devices '{\"action\":\"remove-all\"}'", "./duncan devices '{\"action\":\"shut\"}'"])("lets %s through", (command) => {
    expect(rulesGuard(root, command).decision).not.toBe("deny");
  });
});
