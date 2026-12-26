import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir, type NetworkInterfaceInfo } from "node:os";
import { join } from "node:path";
import { checkNetwork, listenedAddress, networkOf, NetworkProblem, ownNameOf, warnsFrom, type Interfaces } from "../host/network";
import { createRefusalLog } from "../host/refusals";
import { resolveHostNetwork, type NetworkSetting } from "../workspaces/part-settings";
import { makeCertificate } from "./helpers/certificates";

let folder: string;
let install: string;
let setting: NetworkSetting;
const NOW = (): Date => new Date();

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "host-network-"));
  install = join(folder, "install");
  mkdirSync(install);
  setting = { name: "duncan.test", address: "127.0.0.1", port: 7443, ...makeCertificate(folder) };
});
afterAll(() => rm(folder, { recursive: true, force: true }));

const faultOf = (changed: Partial<NetworkSetting>, now = NOW): string => {
  try {
    checkNetwork({ ...setting, ...changed }, [install], now);
  } catch (error) {
    return (error as Error).message;
  }
  return "none";
};
const copyOf = (path: string, name: string): string => {
  const copy = join(folder, name);
  rmSync(copy, { force: true });
  copyFileSync(path, copy);
  chmodSync(copy, 0o600);
  return copy;
};

describe("the setting", () => {
  const given = { name: "duncan.test", address: "192.168.7.20", port: 7443, certificateFile: "/etc/x/host.cert", keyFile: "/etc/x/host.secret" };

  it("absent is the host of today", () => {
    expect(resolveHostNetwork(undefined)).toEqual({});
  });

  it("is read when it names all five", () => {
    expect(resolveHostNetwork(given)).toEqual({ setting: given });
  });

  it.each([
    ["is not an object", "yes"],
    ["lacks the name", { ...given, name: undefined }],
    ["has a name with a path in it", { ...given, name: "duncan.test/x" }],
    ["names a host instead of an address to listen on", { ...given, address: "duncan.test" }],
    ["has no port", { ...given, port: 0 }],
    ["has a port in words", { ...given, port: "7443" }],
    ["gives a path that is not from the root", { ...given, keyFile: "host.secret" }],
    ["has an entry nobody reads", { ...given, adress: "x" }],
  ])("that %s is a problem, never a host of today", (_why, value) => {
    expect(resolveHostNetwork(value)).toEqual({ problem: expect.stringContaining("hostNetwork") });
  });
});

describe("the certificate, its key and the address", () => {
  it("are taken when all is in order", () => {
    expect(faultOf({})).toBe("none");
  });

  it.each(["0.0.0.0", "::", "8.8.8.8", "100.64.0.1", "2001:db8::1", "fe80::1"])("refuse to listen on %s, which is not one private address of a network", (address) => {
    expect(faultOf({ address })).toContain("not a private address");
  });

  it("say which file is missing", () => {
    expect(faultOf({ certificateFile: join(folder, "none.cert") })).toContain("none.cert does not exist");
    expect(faultOf({ keyFile: join(folder, "none.secret") })).toContain("none.secret does not exist");
  });

  it("refuse a certificate or a key that others may read, also through a link", () => {
    for (const entry of ["certificateFile", "keyFile"] as const) {
      const copy = copyOf(setting[entry], `open-${entry}`);
      chmodSync(copy, 0o644);
      expect(faultOf({ [entry]: copy })).toContain("another user of this machine");
      const link = join(folder, `link-${entry}`);
      symlinkSync(copy, link);
      expect(faultOf({ [entry]: link })).toContain("another user of this machine");
    }
  });

  it("refuse files that lie inside the install or a workspace", () => {
    const inside = join(install, "host.cert");
    copyFileSync(setting.certificateFile, inside);
    chmodSync(inside, 0o600);
    expect(faultOf({ certificateFile: inside })).toContain("inside the install or a workspace");
  });

  it("say when the certificate has expired or does not hold yet", () => {
    expect(faultOf({}, () => new Date(Date.now() + 91 * 86_400_000))).toContain("expired");
    expect(faultOf({}, () => new Date(Date.now() - 86_400_000))).toContain("not valid before");
  });

  it("say when the certificate is not for the name", () => {
    expect(faultOf({ name: "other.test" })).toContain("not for other.test");
    expect(faultOf({ name: "192.168.7.20" })).toContain("not for 192.168.7.20");
    expect(faultOf({ name: "127.0.0.1" })).toBe("none");
  });

  it("say when the key is another certificate's, or no key, or the certificate no certificate", () => {
    expect(faultOf({ keyFile: makeCertificate(folder, "other").keyFile })).toContain("does not belong to the certificate");
    const rubbish = join(folder, "rubbish");
    writeFileSync(rubbish, "not a certificate\n", { mode: 0o600 });
    expect(faultOf({ keyFile: rubbish })).toContain("cannot be read as a key");
    expect(faultOf({ certificateFile: rubbish })).toContain("cannot be read as a certificate");
  });

  it("never put any part of the key into what they say", () => {
    const line = readFileSync(setting.keyFile, "utf-8").split("\n")[1];
    for (const said of [faultOf({ certificateFile: setting.keyFile }), faultOf({ keyFile: setting.certificateFile })]) expect(said).not.toContain(line);
  });
});

describe("an address a machine gave itself", () => {
  const on = (address: string): NetworkInterfaceInfo => ({ address, netmask: "255.255.0.0", family: "IPv4", mac: "00:00:00:00:00:00", internal: false, cidr: null });
  const given = (address: string, interfaces: Interfaces): string | NetworkProblem => {
    try {
      return listenedAddress({ ...setting, address }, interfaces);
    } catch (error) {
      return error as NetworkProblem;
    }
  };

  it("counts as no address on a named interface, so it is waited for", () => {
    expect(given("lan0", { lan0: [on("169.254.7.7")] })).toMatchObject({ message: expect.stringContaining("no address"), mayPass: true });
  });

  it("is passed over beside a real one, whichever comes first", () => {
    expect(given("lan0", { lan0: [on("169.254.7.7"), on("192.168.7.20")] })).toBe("192.168.7.20");
    expect(given("lan0", { lan0: [on("192.168.7.20"), on("169.254.7.7")] })).toBe("192.168.7.20");
  });

  it.each(["169.254.7.7", "::ffff:169.254.7.7"])("is refused when the setting gives it in numbers, %s, a fault that will not pass", (address) => {
    expect(given(address, { lan0: [on(address)] })).toMatchObject({ message: expect.stringContaining("gave itself"), mayPass: false });
  });
});

describe("the named interface", () => {
  const on = (address: string, netmask: string): NetworkInterfaceInfo => ({ address, netmask, family: "IPv4", mac: "00:00:00:00:00:00", internal: false, cidr: null });
  const faultOfName = (address: string, interfaces: Interfaces): string => {
    try {
      listenedAddress({ ...setting, address }, interfaces);
    } catch (error) {
      expect(error).toBeInstanceOf(NetworkProblem);
      return (error as Error).message;
    }
    return "";
  };

  it("gives the mask by which the senders are judged, also where another interface has the same address", () => {
    const interfaces: Interfaces = { eth0: [on("10.8.0.1", "255.0.0.0")], wg0: [on("10.8.0.1", "255.255.255.0")] };
    const checked = checkNetwork({ ...setting, address: "wg0" }, [], NOW, interfaces);
    expect(checked.netmask).toBe("255.255.255.0");
    expect([checked.isOfNetwork("10.8.0.9"), checked.isOfNetwork("10.99.1.1")]).toEqual([true, false]);
  });

  it.each(["localhost", "constructor", "toString"])("that is not there is said to be missing, with the interfaces there are: %s", (name) => {
    const sentence = faultOfName(name, { lo: [on("127.0.0.1", "255.0.0.0")], eth0: [on("192.168.7.20", "255.255.255.0")] });
    expect(sentence).toContain(`The interface ${name} of the setting has no address`);
    expect(sentence).toContain("eth0, lo");
  });
});

describe("the warning before the certificate ends", () => {
  const day = 86_400_000;
  const from = new Date("2026-01-01T00:00:00Z");

  it("starts thirty days before the end", () => {
    expect(warnsFrom(from, new Date(from.getTime() + 365 * day)).getTime()).toBe(from.getTime() + 335 * day);
  });

  it("starts a third of its life before the end where that is shorter", () => {
    expect(warnsFrom(from, new Date(from.getTime() + 30 * day)).getTime()).toBe(from.getTime() + 20 * day);
  });
});

describe("who is of the network", () => {
  const entry = (address: string, netmask: string, family: "IPv4" | "IPv6"): NetworkInterfaceInfo => ({ address, netmask, family, mac: "00:00:00:00:00:00", internal: false, cidr: null, scopeid: 0 }) as NetworkInterfaceInfo;
  const interfaces: Interfaces = { eth0: [entry("192.168.7.20", "255.255.255.0", "IPv4"), entry("fd00::20", "ffff:ffff:ffff:ffff::", "IPv6")], lo: [entry("127.0.0.1", "255.0.0.0", "IPv4")] };
  const isOfNetwork = networkOf("192.168.7.20", interfaces);

  it.each(["192.168.7.21", "::ffff:192.168.7.99", "127.0.0.1"])("takes %s", (address) => {
    expect(isOfNetwork(address)).toBe(true);
  });

  it.each(["192.168.8.21", "10.0.0.4", "8.8.8.8", "2001:db8::4", "", undefined])("drops %s, also when a router let it in", (address) => {
    expect(isOfNetwork(address)).toBe(false);
  });

  it("takes the network of an address of the other family, and nobody beyond it", () => {
    expect(networkOf("fd00::20", interfaces)("fd00::99")).toBe(true);
    expect(networkOf("fd00::20", interfaces)("fd01::99")).toBe(false);
    expect(networkOf("127.0.0.1", interfaces)("127.0.0.2")).toBe(true);
    expect(networkOf("127.0.0.1", interfaces)("192.168.7.21")).toBe(false);
  });

  it("refuses an address no interface of this machine has", () => {
    expect(() => networkOf("192.168.9.9", interfaces)).toThrow("no network interface");
  });
});

describe("the host's own name", () => {
  it("is the setting's name with its port, under https", () => {
    expect(ownNameOf("Duncan.Test", 7443)).toEqual({ hosts: ["duncan.test:7443"], origin: "https://duncan.test:7443" });
    expect(ownNameOf("duncan.test", 443)).toEqual({ hosts: ["duncan.test", "duncan.test:443"], origin: "https://duncan.test" });
    expect(ownNameOf("fd00::20", 7443)).toEqual({ hosts: ["[fd00::20]:7443"], origin: "https://[fd00::20]:7443" });
  });
});

describe("the count of refused tries", () => {
  it("holds the hour, the address and the number, and nothing of what was tried", () => {
    let clock = Date.parse("2026-03-01T10:15:00Z");
    const log = createRefusalLog(install, () => new Date(clock));
    log.note("192.168.7.66");
    log.note("192.168.7.66");
    clock += 3_600_000;
    log.note("192.168.7.67");
    expect(log.unseen()).toEqual({ count: 3, addresses: ["192.168.7.66", "192.168.7.67"] });
    log.close();
    const path = join(install, "assistant", "host", "refusals.json");
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(path, "utf-8"))).toEqual({ version: 1, hours: { "2026-03-01T10": { "192.168.7.66": 2 }, "2026-03-01T11": { "192.168.7.67": 1 } }, unseen: { count: 3, addresses: ["192.168.7.66", "192.168.7.67"] } });
    const again = createRefusalLog(install, () => new Date(clock));
    again.seen();
    expect(again.unseen()).toEqual({ count: 0, addresses: [] });
    again.close();
  });

  it("stays small however many addresses try", () => {
    const log = createRefusalLog(join(folder, "flooded"), NOW);
    for (let index = 0; index < 5000; index += 1) log.note(`10.0.${Math.floor(index / 250)}.${index % 250}`);
    log.close();
    expect(statSync(join(folder, "flooded", "assistant", "host", "refusals.json")).size).toBeLessThan(5000);
    expect(log.unseen().count).toBe(5000);
  });
});
