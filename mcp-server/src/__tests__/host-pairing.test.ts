import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addDevice, readDevices, removeDevice } from "../host/devices";
import { CODE_ALPHABET, createPairing, openTerminalCode, pairedWhoAsks, pendingCodeFile, type Pairing, type PairingAnswer } from "../host/pairing";
import { PASS_HEADER } from "../host/pass";
import { strangerAnswer } from "../host/who-asks";

let root: string;
let clock: number;
let pairing: Pairing;
const now = (): Date => new Date(clock);
const minutes = (count: number): void => void (clock += count * 60_000);
const devicesOf = () => {
  const read = readDevices(root);
  if ("problem" in read) throw new Error(read.problem);
  return read.devices;
};
const openCode = (): string => {
  const opened = pairing.openCode();
  if ("pausedUntil" in opened) throw new Error("paused");
  return opened.code;
};
const paired = (answer: PairingAnswer) => {
  if (!("paired" in answer)) throw new Error("refused");
  return answer.paired;
};
const wrong = async (times: number): Promise<void> => {
  for (let index = 0; index < times; index += 1) expect(await pairing.take("2222222222", "guess")).toEqual({ refused: true });
};
/** Every file under the root, read whole. */
const everything = (folder: string): string =>
  readdirSync(folder, { withFileTypes: true })
    .map((entry) => (entry.isDirectory() ? everything(join(folder, entry.name)) : readFileSync(join(folder, entry.name), "utf-8")))
    .join("\n");

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "host-pairing-"));
  clock = Date.parse("2026-03-01T10:00:00.000Z");
  pairing = createPairing(root, now);
});
afterEach(() => rm(root, { recursive: true, force: true }));

describe("a code", () => {
  it("is ten signs of an alphabet without look-alikes, more than a million million in all, and new each time", () => {
    expect(CODE_ALPHABET).not.toMatch(/[01OIL]/);
    expect(new Set(CODE_ALPHABET).size).toBe(CODE_ALPHABET.length);
    expect(CODE_ALPHABET.length ** 10).toBeGreaterThan(1e12);
    const code = openCode();
    expect(code).toMatch(new RegExp(`^[${CODE_ALPHABET}]{10}$`));
    expect(openCode()).not.toBe(code);
  });

  it("pairs one device, however it is typed, and never a second", async () => {
    const code = openCode();
    const typed = `${code.slice(0, 5).toLowerCase()} - ${code.slice(5)}`;
    const device = paired(await pairing.take(typed, "my phone"));
    expect(device.device.name).toBe("my phone");
    expect(await pairing.take(code, "another")).toEqual({ refused: true });
    expect(devicesOf()).toHaveLength(1);
  });

  it("pairs only one of two that type it at the same moment", async () => {
    const code = openCode();
    const answers = await Promise.all([pairing.take(code, "one"), pairing.take(code, "two")]);
    expect(answers.filter((answer) => "paired" in answer)).toHaveLength(1);
    expect(devicesOf()).toHaveLength(1);
  });

  it("is refused after five minutes, by the time of day", async () => {
    const code = openCode();
    minutes(6);
    expect(await pairing.take(code, "late")).toEqual({ refused: true });
  });

  it("is ended by five wrong tries", async () => {
    const code = openCode();
    await wrong(5);
    expect(await pairing.take(code, "phone")).toEqual({ refused: true });
  });

  it("is still good on the fifth try", async () => {
    const code = openCode();
    await wrong(4);
    expect(paired(await pairing.take(code, "phone")).device.name).toBe("phone");
  });

  it("is checked at most five times however many tries arrive at once", async () => {
    const code = openCode();
    const answers = await Promise.all([...Array.from({ length: 50 }, () => pairing.take("2222222222", "guess")), pairing.take(code, "late")]);
    expect(answers.every((answer) => "refused" in answer)).toBe(true);
  });

  it("refuses every try while none is open", async () => {
    expect(await pairing.take("2222222222", "guess")).toEqual({ refused: true });
    expect(await pairing.take("", "guess")).toEqual({ refused: true });
  });
});

describe("the pause after wrong tries", () => {
  const tenWrong = async (): Promise<void> => {
    openCode();
    await wrong(5);
    openCode();
    await wrong(5);
  };

  it("takes no code of a page for an hour after ten wrong tries in an hour, counted together", async () => {
    await tenWrong();
    expect(pairing.openCode()).toEqual({ pausedUntil: new Date(clock + 60 * 60_000).toISOString() });
    minutes(61);
    expect(paired(await pairing.take(openCode(), "phone")).device.name).toBe("phone");
  });

  it("does not lock the person out: a code from the terminal works at once", async () => {
    await tenWrong();
    const { code } = openTerminalCode(root, now());
    expect(paired(await pairing.take(code, "phone")).device.name).toBe("phone");
    expect(pairing.openCode()).toHaveProperty("code");
  });

  it("forgets wrong tries older than an hour", async () => {
    openCode();
    await wrong(5);
    minutes(61);
    openCode();
    await wrong(5);
    expect(pairing.openCode()).toHaveProperty("code");
  });
});

describe("the terminal's code", () => {
  it("reaches a host as a slow digest in a file of the owner's alone, which is gone once the host has it", async () => {
    const { code } = openTerminalCode(root, now());
    expect(statSync(pendingCodeFile(root)).mode & 0o777).toBe(0o600);
    expect(readFileSync(pendingCodeFile(root), "utf-8")).not.toContain(code);
    expect(paired(await pairing.take(code, "first")).device.name).toBe("first");
    expect(() => statSync(pendingCodeFile(root))).toThrow();
  });

  it("is good for five minutes, also when the file claims more", async () => {
    const { code } = openTerminalCode(root, now());
    const held = JSON.parse(readFileSync(pendingCodeFile(root), "utf-8")) as { until: string };
    writeFileSync(pendingCodeFile(root), JSON.stringify({ ...held, until: "2030-01-01T00:00:00.000Z" }), { mode: 0o600 });
    minutes(6);
    expect(await pairing.take(code, "late")).toEqual({ refused: true });
  });

  it("is replaced by a code a page opens after it", async () => {
    const { code } = openTerminalCode(root, now());
    openCode();
    expect(await pairing.take(code, "phone")).toEqual({ refused: true });
  });
});

describe("what a paired device is given", () => {
  it("is random, different for each device, and kept nowhere but as a digest", async () => {
    const code = openCode();
    const first = paired(await pairing.take(code, "one"));
    const second = paired(await pairing.take(openCode(), "two"));
    const values = [first.token, first.second, second.token, second.second];
    expect(new Set(values).size).toBe(4);
    for (const value of values) expect(value).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const kept = everything(root);
    for (const value of [...values, code]) expect(kept).not.toContain(value);
  });
});

describe("who asks, by pairing", () => {
  let server: Server;
  let address: string;
  const stranger = strangerAnswer("<p>No.</p>", "", "");
  const who = () => pairedWhoAsks(root, { pairing, now, stranger, refusalOfWrite: () => null });
  let current: ReturnType<typeof who>;
  let seen: (request: IncomingMessage) => void = () => {};

  beforeEach(async () => {
    current = who();
    server = createServer((request, response) => {
      void (async () => {
        seen(request);
        current.renew?.(request, response);
        if (await current.ownAddress(request, response)) return;
        response.end(JSON.stringify({ asks: current.asks(request)?.name ?? null, changes: current.mayChange(request)?.name ?? null }));
      })();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    seen = () => {};
    current.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const pair = async (code: string, name = "phone") => {
    const response = await fetch(`${address}/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, name }) });
    const body = (await response.json()) as { second?: string; error?: string };
    const set = response.headers.get("set-cookie");
    return { status: response.status, body, set, cookie: String(set).split(";")[0] };
  };
  const ask = async (headers: Record<string, string>) => (await (await fetch(address, { headers })).json()) as { asks: string | null; changes: string | null };

  it("pairs at its own address, with a cookie only encrypted requests to this host carry and no script reads", async () => {
    const answer = await pair(openCode());
    expect(answer.status).toBe(200);
    expect(answer.set).toMatch(/^__Host-duncan-device-[0-9a-f]{8}=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=34560000; Secure; HttpOnly; SameSite=Strict$/);
    expect(await ask({ cookie: answer.cookie })).toEqual({ asks: "phone", changes: null });
    expect(await ask({ cookie: answer.cookie, [PASS_HEADER]: String(answer.body.second) })).toEqual({ asks: "phone", changes: "phone" });
    expect(await ask({ [PASS_HEADER]: String(answer.body.second) })).toEqual({ asks: null, changes: null });
  });

  it("renews what the device holds as it is used, and nothing for anybody else", async () => {
    const { cookie, set } = await pair(openCode());
    expect((await fetch(address, { headers: { cookie } })).headers.get("set-cookie")).toBe(set);
    expect((await fetch(address, { headers: { cookie: `${cookie}x` } })).headers.get("set-cookie")).toBeNull();
  });

  it("answers a wrong code with one sentence and no cookie", async () => {
    openCode();
    const answer = await pair("2222222222");
    expect(answer.status).toBe(403);
    expect(answer.set).toBeNull();
    const none = await pair("3333333333");
    expect(none.body).toEqual(answer.body);
  });

  it("takes no code from another site's page or in a body over the size", async () => {
    const code = openCode();
    current.close();
    current = pairedWhoAsks(root, { pairing, now, stranger, refusalOfWrite: () => "another site" });
    expect((await pair(code)).set).toBeNull();
    expect(devicesOf()).toEqual([]);
    current.close();
    current = who();
    const large = await fetch(`${address}/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, name: "x".repeat(5000) }) }).then(
      (response) => response.status,
      () => 0,
    );
    expect([0, 413]).toContain(large);
    expect((await pair(code)).status).toBe(200);
  });

  it("is paired still after the host started again, and not a moment after it is taken off", async () => {
    const { cookie } = await pair(openCode());
    current.close();
    pairing = createPairing(root, now);
    current = who();
    minutes(60 * 24 * 400);
    expect((await ask({ cookie })).asks).toBe("phone");
    removeDevice(root, devicesOf()[0].id);
    expect((await ask({ cookie })).asks).toBeNull();
  });

  it("does not know the device of another install, and each install's cookie has a name of its own", async () => {
    const other = await mkdtemp(join(tmpdir(), "host-pairing-other-"));
    try {
      const there = createPairing(other, now);
      const code = there.openCode();
      if ("pausedUntil" in code) throw new Error("paused");
      const elsewhere = paired(await there.take(code.code, "phone"));
      const here = await pair(openCode());
      const otherWho = pairedWhoAsks(other, { pairing: there, now, stranger, refusalOfWrite: () => null });
      expect(otherWho.cookieName).not.toBe(current.cookieName);
      expect((await ask({ cookie: `${current.cookieName}=${elsewhere.token}` })).asks).toBeNull();
      expect((await ask({ cookie: `${otherWho.cookieName}=${elsewhere.token}; ${here.cookie}` })).asks).toBe("phone");
    } finally {
      await rm(other, { recursive: true, force: true });
    }
  });

  it("notes the use of the device that asks", async () => {
    const { cookie } = await pair(openCode());
    minutes(90);
    await ask({ cookie });
    expect(devicesOf()[0].lastUsedAt).toBe(now().toISOString());
    addDevice(root, { name: "later", tokenDigest: "a", secondDigest: "b", at: now() });
  });
});
