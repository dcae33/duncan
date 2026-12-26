import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stringify } from "yaml";
import { setUpModels, type SetupContext } from "../models/setup";
import { modelsStatus } from "../models/status";
import { readModelSetting } from "../workspaces/model-setting";
import { startModelStandIn, type ModelStandIn } from "./helpers/model-stand-in";

/** The two entries that say how a gateway is told a session's name. */

const SECRET = "invented-credential";

let base: string;
let root: string;
let credentialFile: string;
let context: SetupContext;
let standIn: ModelStandIn;

beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), "models-name-"));
  root = join(base, "install");
  mkdirSync(join(root, "workspaces", "work"), { recursive: true });
  writeFileSync(join(root, "config.json"), "{}");
  credentialFile = join(base, "credential");
  writeFileSync(credentialFile, SECRET, { mode: 0o600 });
  standIn = await startModelStandIn({ credential: SECRET });
  context = { rootDir: root, workspaces: [{ name: "work", dir: join(root, "workspaces", "work") }], vendorAddress: standIn.address, timeoutMs: 3000 };
});
afterEach(async () => {
  await standIn.close();
  rmSync(base, { recursive: true, force: true });
});

const gateway = (extra: Record<string, unknown> = {}) => ({ signIn: "gateway", credentialFile, credentialKind: "bearer", address: standIn.address, confirm: standIn.address, ...extra });
const file = (): string => readFileSync(join(root, "config.json"), "utf-8");
const models = (): Record<string, unknown> => JSON.parse(file()).models;
const reading = () => readModelSetting(root, context.workspaces);
const NAMING = { nameHeader: "x-litellm-customer-id", takenOut: ["x-cost-heading"] };

describe("the two entries of the setting", () => {
  it("are read for a gateway", async () => {
    await setUpModels(gateway(NAMING), context);
    expect(models()).toMatchObject(NAMING);
    expect(reading()).toMatchObject({ problems: [], setting: NAMING });
  });

  it("are left out for a key and the subscription", () => {
    for (const part of [{ signIn: "key", credentialFile }, { signIn: "subscription" }]) {
      writeFileSync(join(root, "config.json"), JSON.stringify({ models: { ...part, ...NAMING } }));
      expect(reading().problems).toEqual([]);
      expect(reading().setting).not.toHaveProperty("nameHeader");
      expect(reading().setting).not.toHaveProperty("takenOut");
    }
  });

  it.each(["nameHeader", "takenOut"])("do not belong in a workspace's shared part: %s", async (entry) => {
    writeFileSync(join(root, "workspaces", "work", "modules.yaml"), stringify({ models: { [entry]: NAMING[entry as keyof typeof NAMING] } }));
    writeFileSync(join(root, "config.json"), JSON.stringify({ models: { signIn: "subscription", workspace: "work" } }));
    expect(reading()).toMatchObject({ setting: null, problems: [expect.stringContaining(`models.${entry}: does not belong here`)] });
    await expect(setUpModels(gateway({ workspace: "work" }), context)).rejects.toThrow("does not belong here");
  });

  const spokenFor = [
    "Authorization", "x-api-key", "X_API_KEY", "cookie",
    "connection", "Host", "keep-alive", "proxy-authorization", "proxy-connection", "proxy_authenticate", "te", "trailer", "Transfer_Encoding", "upgrade", "expect",
    "content-length", "Content-Type", "content_encoding",
    "anthropic-version", "Anthropic_Beta",
  ];
  const noHeader = ["", "x person", "x-person:", "x-person\r\nx-api-key", "x-person\n", "naïve", "x/person"];

  it.each(spokenFor)("refuse %s, which carries something a request needs", async (header) => {
    for (const [entry, value] of [["nameHeader", header], ["takenOut", ["x-fine", header]]] as const) {
      await expect(setUpModels(gateway({ [entry]: value }), context)).rejects.toThrow(`models.${entry}${entry === "takenOut" ? ".1" : ""}: must not be a header that carries the credential`);
    }
    expect(file()).toBe("{}");
    expect(standIn.received).toEqual([]);
  });

  it.each(noHeader)("refuse %j, which is no header's name", async (header) => {
    for (const [entry, value] of [["nameHeader", header], ["takenOut", [header]]] as const) {
      await expect(setUpModels(gateway({ [entry]: value }), context)).rejects.toThrow("must be the name of a header");
    }
    expect(file()).toBe("{}");
    expect(standIn.received).toEqual([]);
  });

  it("refuse what is no text and no list", async () => {
    await expect(setUpModels(gateway({ nameHeader: 3 }), context)).rejects.toThrow("models.nameHeader");
    await expect(setUpModels(gateway({ takenOut: "x-fine" }), context)).rejects.toThrow("models.takenOut");
  });
});

describe("a set-up run again", () => {
  it("keeps both entries it is not given, and takes the ones it is given", async () => {
    await setUpModels(gateway(NAMING), context);
    await setUpModels(gateway(), context);
    expect(models()).toMatchObject(NAMING);
    await setUpModels(gateway({ nameHeader: "x-person" }), context);
    expect(models()).toMatchObject({ nameHeader: "x-person", takenOut: NAMING.takenOut });
    await setUpModels(gateway({ takenOut: [] }), context);
    expect(models()).toMatchObject({ nameHeader: "x-person", takenOut: [] });
    await setUpModels({ signIn: "subscription" }, context);
    expect(models()).toMatchObject({ signIn: "subscription", nameHeader: "x-person" });
  });

  it.each(Object.entries(NAMING))("refuses %s given beside a key or a subscription, and writes nothing", async (entry, value) => {
    for (const part of [{ signIn: "key", credentialFile }, { signIn: "subscription" }]) {
      await expect(setUpModels({ ...part, [entry]: value }, context)).rejects.toThrow(`models.${entry}: does not count with the sign-in "${part.signIn}"`);
    }
    expect(file()).toBe("{}");
    expect(standIn.received).toEqual([]);
  });

  it("does not put what it keeps into the line that confirms an address", async () => {
    await setUpModels(gateway(NAMING), context);
    const { confirm: _confirm, ...unconfirmed } = gateway({ address: "https://another.example.com" });
    const result = await setUpModels(unconfirmed, context);
    expect(result.configured === false && result.confirm).not.toContain("nameHeader");
  });
});

describe("the status", () => {
  const program = { hostProgram: { passFile: "/somewhere/pass" } };
  const statusOf = (settings: Record<string, unknown>) => {
    writeFileSync(join(root, "config.json"), JSON.stringify(settings));
    return modelsStatus(root, context.workspaces, {});
  };
  const onGateway = (extra: Record<string, unknown> = {}) => ({ signIn: "gateway", credentialFile, credentialKind: "bearer", address: standIn.address, confirmedAddress: standIn.address, ...extra });

  it("says that requests carry no name where a program runs the host and no header is in effect", () => {
    for (const part of [onGateway(), { signIn: "key", credentialFile, nameHeader: "x-person" }]) {
      expect(statusOf({ ...program, models: part }).names).toContain("no request carries a name");
    }
    expect(statusOf(program).names).toContain("no request carries a name");
  });

  it("says nothing where the header is in effect, or no program runs the host", () => {
    expect(statusOf({ ...program, models: onGateway({ nameHeader: "x-person" }) })).not.toHaveProperty("names");
    expect(statusOf({ models: onGateway() })).not.toHaveProperty("names");
  });
});
