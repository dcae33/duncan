import { chmodSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync, renameSync, readdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addDevice, deviceHolds, devicesFile, readDevices, removeAllDevices, removeDevice, touchDevice, type NewDevice } from "../host/devices";

let root: string;
const AT = new Date("2026-03-01T10:00:00.000Z");
const given = (name: string): NewDevice => ({ name, tokenDigest: `token-of-${name}`, secondDigest: `second-of-${name}`, at: AT });
const devicesOf = () => {
  const read = readDevices(root);
  if ("problem" in read) throw new Error(read.problem);
  return read.devices;
};

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "host-devices-"));
});
afterEach(() => rm(root, { recursive: true, force: true }));

describe("the devices file", () => {
  it("is the owner's alone, written whole, with each device's id, name, times and digests", () => {
    const device = addDevice(root, given("phone"));
    expect(statSync(devicesFile(root)).mode & 0o777).toBe(0o600);
    expect(devicesOf()).toEqual([{ id: device.id, name: "phone", pairedAt: AT.toISOString(), lastUsedAt: AT.toISOString(), toldAt: AT.toISOString(), tokenDigest: "token-of-phone", secondDigest: "second-of-phone" }]);
    expect(readdirSync(join(root, "assistant", "host"))).toEqual(["devices.json"]);
  });

  it("holds several devices of one person, and takes one or all off", () => {
    const first = addDevice(root, given("phone"));
    const second = addDevice(root, given("laptop"));
    expect(devicesOf().map((device) => device.name)).toEqual(["phone", "laptop"]);
    expect(removeDevice(root, first.id)?.name).toBe("phone");
    expect(devicesOf().map((device) => device.id)).toEqual([second.id]);
    expect(removeDevice(root, "nothing")).toBeUndefined();
    expect(removeAllDevices(root)).toBe(1);
    expect(devicesOf()).toEqual([]);
  });

  it("keeps a name to plain text of a short length", () => {
    expect(addDevice(root, given("  my\u0000 phone\u202e\n ")).name).toBe("my phone");
    expect(addDevice(root, given("x".repeat(200))).name).toHaveLength(40);
    expect(addDevice(root, given(" \n ")).name).toBe("A device");
  });

  it("keeps a device that was not used for a year, and notes a use at most once a minute", () => {
    const device = addDevice(root, given("phone"));
    const later = new Date(AT.getTime() + 370 * 86_400_000);
    expect(devicesOf()).toHaveLength(1);
    touchDevice(root, device.id, later);
    expect(devicesOf()[0].lastUsedAt).toBe(later.toISOString());
    touchDevice(root, device.id, new Date(later.getTime() + 30_000));
    expect(devicesOf()[0].lastUsedAt).toBe(later.toISOString());
  });

  it.each([
    ["is damaged", () => writeFileSync(devicesFile(root), "{ half", { mode: 0o600 })],
    ["may be read by others", () => chmodSync(devicesFile(root), 0o640)],
    ["may be written by others", () => chmodSync(devicesFile(root), 0o606)],
    [
      "is a link to another file",
      () => {
        renameSync(devicesFile(root), join(root, "elsewhere.json"));
        symlinkSync(join(root, "elsewhere.json"), devicesFile(root));
      },
    ],
    ["holds entries of another shape", () => writeFileSync(devicesFile(root), JSON.stringify({ version: 1, devices: [{ id: "x" }] }), { mode: 0o600 })],
  ])("pairs nobody and says so when it %s", (_why, damage) => {
    addDevice(root, given("phone"));
    damage();
    expect(readDevices(root)).toEqual({ problem: expect.stringContaining(devicesFile(root)) });
    expect(() => addDevice(root, given("other"))).toThrow(devicesFile(root));
  });

  it("can still be emptied when it is damaged", () => {
    mkdirSync(join(root, "assistant", "host"), { recursive: true });
    writeFileSync(devicesFile(root), "{ half", { mode: 0o600 });
    removeAllDevices(root);
    expect(JSON.parse(readFileSync(devicesFile(root), "utf-8"))).toEqual({ version: 1, devices: [] });
  });
});

describe("what a device holds open", () => {
  it("is ended when the device is taken off, at once by the one who took it and within a moment when another process did", async () => {
    const holds = deviceHolds(root);
    const phone = addDevice(root, given("phone"));
    const laptop = addDevice(root, given("laptop"));
    const ended: string[] = [];
    const held = holds.hold(phone.id, () => ended.push("phone"));
    holds.hold(laptop.id, () => ended.push("laptop"));
    expect(held.stillHeld()).toBe(true);
    removeDevice(root, phone.id);
    expect(held.stillHeld()).toBe(false);
    holds.sweep();
    expect(ended).toEqual(["phone"]);
    removeDevice(root, laptop.id);
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(ended).toEqual(["phone", "laptop"]);
    holds.close();
  });

  it("is not ended for a hold that was released", () => {
    const holds = deviceHolds(root);
    const phone = addDevice(root, given("phone"));
    const ended: string[] = [];
    holds.hold(phone.id, () => ended.push("phone")).release();
    removeDevice(root, phone.id);
    holds.sweep();
    expect(ended).toEqual([]);
    holds.close();
  });
});
