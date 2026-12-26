import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stringify } from "yaml";
import { holdPath, writeHold } from "../models/hold";
import { readModelSetting } from "../workspaces/model-setting";
import { setUpModels, type SetupContext } from "../models/setup";
import { startModelStandIn, type ModelStandIn, type StandInOptions } from "./helpers/model-stand-in";

const SECRET = "invented-credential";
const SETTINGS = { domain: "it", contextSoftCap: 400000, nested: { kept: ["as", "it", "was"] } };

let base: string;
let root: string;
let credentialFile: string;
let context: SetupContext;
let standIn: ModelStandIn;

beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), "models-setup-"));
  root = join(base, "install");
  mkdirSync(join(root, "workspaces", "work"), { recursive: true });
  writeFileSync(join(root, "config.json"), JSON.stringify(SETTINGS));
  credentialFile = join(base, "credential");
  writeFileSync(credentialFile, `${SECRET}\n`, { mode: 0o600 });
  await serve({ credential: SECRET, models: ["small", "medium"] });
});
afterEach(async () => {
  await standIn.close();
  rmSync(base, { recursive: true, force: true });
});

async function serve(options: StandInOptions): Promise<void> {
  if (standIn !== undefined) await standIn.close();
  standIn = await startModelStandIn(options);
  context = { rootDir: root, workspaces: [{ name: "work", dir: join(root, "workspaces", "work") }], vendorAddress: standIn.address, timeoutMs: 3000 };
}

const settings = (): Record<string, unknown> => JSON.parse(readFileSync(join(root, "config.json"), "utf-8"));
const key = (extra: Record<string, unknown> = {}) => ({ signIn: "key", credentialFile, ...extra });
const gateway = (extra: Record<string, unknown> = {}) => ({ signIn: "gateway", credentialFile, credentialKind: "bearer", address: standIn.address, confirm: standIn.address, ...extra });

/** The refusal of a set-up, which must have written nothing and shown no credential. */
async function refusalOf(input: Record<string, unknown>, given: SetupContext = context): Promise<string> {
  writeHold(root, { at: "2026-01-01", expected: "a", found: "b", run: "c" });
  const before = readFileSync(join(root, "config.json"), "utf-8");
  const message = await setUpModels(input, given).then(
    () => {
      throw new Error("the set-up was not refused");
    },
    (error: Error) => error.message,
  );
  expect(readFileSync(join(root, "config.json"), "utf-8")).toBe(before);
  expect(readdirSync(root)).not.toContain("config.json.tmp");
  expect(existsSync(holdPath(root))).toBe(true);
  expect(message).not.toContain(SECRET);
  return message;
}

describe("a set-up with an entry of a gateway beside another sign-in", () => {
  it.each(["address", "confirm", "credentialKind"])("is refused before anything leaves the machine: %s", async (field) => {
    const gatewayStandIn = await startModelStandIn({ credential: SECRET, models: [] });
    try {
      const entry = { [field]: field === "credentialKind" ? "bearer" : gatewayStandIn.address };
      for (const input of [key(entry), { signIn: "subscription", ...entry }]) {
        const refusal = await refusalOf(input);
        expect(refusal).toContain("does not count with the sign-in");
        if (field === "confirm") expect(refusal).toContain("models.confirmedAddress (your confirm)");
      }
      expect(standIn.received).toEqual([]);
      expect(gatewayStandIn.received).toEqual([]);
    } finally {
      await gatewayStandIn.close();
    }
  });

  it("puts a leftover entry of the file right, since it writes the machine's part anew", async () => {
    writeFileSync(join(root, "config.json"), JSON.stringify({ ...SETTINGS, models: key({ address: standIn.address }) }));
    expect(await setUpModels(key(), context)).toMatchObject({ configured: true });
    expect(settings().models).toEqual({ signIn: "key", credentialFile });
  });
});

describe("a set-up that passes", () => {
  it("sets a key, with the header a key needs, and keeps every other key of the settings file", async () => {
    const result = await setUpModels(key(), context);
    expect(result).toMatchObject({ configured: true, signIn: "key", holdLifted: false, notes: [`${standIn.address} accepted the credential.`] });
    expect(settings()).toEqual({ ...SETTINGS, models: { signIn: "key", credentialFile } });
    expect(standIn.received).toMatchObject([{ method: "GET", path: "/v1/models?limit=1000", headers: { "x-api-key": SECRET } }]);
    expect(JSON.stringify(result)).not.toContain(SECRET);
    expect(readModelSetting(root, context.workspaces).setting?.signIn).toBe("key");
  });

  it("sets a gateway whose address is confirmed, checks its names, and a later read finds it confirmed", async () => {
    const names = { light: "small", standard: "medium" };
    const result = await setUpModels(gateway({ names, address: `${standIn.address}/` }), context);
    expect(result).toMatchObject({ configured: true, notes: [expect.stringContaining("has every model named")] });
    expect(standIn.received[0].headers).toMatchObject({ authorization: `Bearer ${SECRET}` });
    expect(settings().models).toMatchObject({ signIn: "gateway", confirmedAddress: standIn.address, names });
    expect(settings().models).not.toHaveProperty("confirm");
    expect(readModelSetting(root, context.workspaces)).toMatchObject({ problems: [], setting: { address: standIn.address, names } });
  });

  it("tests nothing for the subscription and says that the first session is the test", async () => {
    expect(await setUpModels({ signIn: "subscription" }, context)).toMatchObject({ configured: true, notes: [expect.stringContaining("the first session is the test")] });
    expect(settings()).toEqual({ ...SETTINGS, models: { signIn: "subscription" } });
    expect(standIn.received).toEqual([]);
  });

  it("makes the settings file where there is none", async () => {
    rmSync(join(root, "config.json"));
    await setUpModels(key(), context);
    expect(settings()).toEqual({ models: { signIn: "key", credentialFile } });
  });

  it("passes with a note when the service has no list of models", async () => {
    await serve({ hasModelList: false });
    const result = await setUpModels(gateway({ names: { light: "anything" } }), context);
    expect(result).toMatchObject({ configured: true, notes: [expect.stringContaining("neither the credential nor the names were checked")] });
  });

  it("lifts a hold", async () => {
    writeHold(root, { at: "2026-01-01", expected: "a", found: "b", run: "c" });
    expect(await setUpModels(key(), context)).toMatchObject({ holdLifted: true });
    expect(existsSync(holdPath(root))).toBe(false);
  });
});

describe("the address of a gateway", () => {
  it("is shown with where it comes from and the line to run, and nothing is sent or written", async () => {
    writeFileSync(join(root, "workspaces", "work", "modules.yaml"), stringify({ models: { address: standIn.address, credentialKind: "api-key" } }));
    const input = { signIn: "gateway", credentialFile, workspace: "work" };
    const result = await setUpModels(input, context);
    expect(result).toMatchObject({ configured: false, address: standIn.address, from: "workspace work" });
    expect(result.configured === false && result.confirm).toContain(`models-setup '${JSON.stringify({ ...input, confirm: standIn.address })}'`);
    expect(standIn.received).toEqual([]);
    expect(settings()).toEqual(SETTINGS);

    expect(await setUpModels({ ...input, confirm: standIn.address }, context)).toMatchObject({ configured: true });
    expect(standIn.received).toHaveLength(1);
  });

  it("is refused when it is another than the one confirmed, with nothing sent", async () => {
    const message = await refusalOf(gateway({ confirm: "https://another.example.com" }));
    expect(message).toContain("https://another.example.com");
    expect(message).toContain(standIn.address);
    expect(standIn.received).toEqual([]);
  });
});

describe("a set-up that does not pass", () => {
  it("names a credential the service refuses", async () => {
    writeFileSync(credentialFile, "another-credential", { mode: 0o600 });
    const message = await refusalOf(key());
    expect(message).toBe(`${standIn.address} refused the credential (status 401). Nothing was written.`);
  });

  it("names an address that does not answer", async () => {
    const { address } = standIn;
    await standIn.close();
    expect(await refusalOf(gateway({ address, confirm: address }))).toBe(`${address} did not answer (ECONNREFUSED). Nothing was written.`);
  });

  it("names a model the service lacks", async () => {
    expect(await refusalOf(gateway({ names: { light: "small", frontier: "large" } }))).toContain('does not have "large" (frontier) in its list of models');
  });

  it("follows no redirect, and names any other answer", async () => {
    for (const status of [307, 500]) {
      const server: Server = createServer((_request, response) => response.writeHead(status, { location: standIn.address }).end());
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      try {
        expect(await refusalOf(gateway({ address, confirm: address }))).toContain(`answered with status ${status}`);
      } finally {
        server.closeAllConnections();
        server.close();
      }
    }
    expect(standIn.received).toEqual([]);
  });

  it("shows no credential that cannot be sent", async () => {
    writeFileSync(credentialFile, `${SECRET}☃`, { mode: 0o600 });
    expect(await refusalOf(key())).toContain("did not answer");
  });

  it("names a credential file that is not fit, and a field that is wrong, with nothing sent", async () => {
    expect(await refusalOf(key({ credentialFile: join(base, "nowhere") }))).toContain("does not exist");
    expect(await refusalOf({ signIn: "other" })).toContain("models.signIn");
    expect(await refusalOf(key({ key: "x" }))).toContain("Unknown field: key");
    expect(await refusalOf(key({ confirmedAddress: standIn.address }))).toContain("Unknown field: confirmedAddress");
    expect(standIn.received).toEqual([]);
  });

  it("leaves a settings file that cannot be read as it is", async () => {
    writeFileSync(join(root, "config.json"), "{ not JSON");
    expect(await refusalOf(key())).toContain("cannot be read as JSON");
  });
});
