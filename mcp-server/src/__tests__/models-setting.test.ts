import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stringify } from "yaml";
import { DEFAULT_MODEL_NAMES, readModelSetting, type WorkspaceFolder } from "../workspaces/model-setting";

let root: string;
let workspaces: WorkspaceFolder[];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "models-setting-"));
  workspaces = ["work", "home"].map((name) => ({ name, dir: join(root, "workspaces", name) }));
  for (const workspace of workspaces) mkdirSync(workspace.dir, { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const ADDRESS = "https://gateway.example.com";
const FILE = "/somewhere/else/credential";
const machine = (models: unknown): void => writeFileSync(join(root, "config.json"), JSON.stringify({ domain: "it", models }));
const share = (name: string, models: unknown): void => writeFileSync(join(root, "workspaces", name, "modules.yaml"), stringify({ models, other: { left: "alone" } }));
const read = () => readModelSetting(root, workspaces);
const gateway = { signIn: "gateway", credentialFile: FILE, credentialKind: "bearer", address: ADDRESS, confirmedAddress: ADDRESS };
const problemsOf = (models: unknown): string => {
  machine(models);
  const { setting, problems } = read();
  expect(setting).toBeNull();
  return problems.join("\n");
};

describe("each sign-in", () => {
  it("is the subscription with today's models when nothing is set", () => {
    const expected = { setting: { signIn: "subscription", signInFrom: "default", names: { light: "haiku", standard: "sonnet", frontier: "opus" }, namesSet: {} }, problems: [] };
    expect(read()).toEqual(expected);
    writeFileSync(join(root, "config.json"), "{}");
    expect(read()).toEqual(expected);
  });

  it("takes the subscription, a key and a gateway from the machine's part alone", () => {
    machine({ signIn: "subscription" });
    expect(read().setting).toMatchObject({ signIn: "subscription", signInFrom: "machine" });
    machine({ signIn: "key", credentialFile: FILE });
    expect(read().setting).toEqual({ signIn: "key", signInFrom: "machine", credentialFile: FILE, names: DEFAULT_MODEL_NAMES, namesSet: {} });
    machine({ ...gateway, address: `${ADDRESS}/` });
    expect(read().setting).toMatchObject({ signIn: "gateway", address: ADDRESS, credentialKind: "bearer", credentialFile: FILE });
  });
});

describe("the shared part", () => {
  it("applies from the workspace named, and one in another workspace is ignored", () => {
    share("work", { address: ADDRESS, credentialKind: "api-key", names: { light: "small" } });
    share("home", { address: "https://other.example.com", names: { light: "ignored" } });
    machine({ signIn: "gateway", credentialFile: FILE, workspace: "work", confirmedAddress: ADDRESS });
    const { setting, gateway: found } = read();
    expect(setting).toMatchObject({ address: ADDRESS, credentialKind: "api-key", names: { light: "small", standard: "sonnet", frontier: "opus" }, namesSet: { light: "small" } });
    expect(found).toEqual({ address: ADDRESS, from: "workspace work", confirmed: true });

    machine({ signIn: "key", credentialFile: FILE });
    expect(read().setting?.names).toEqual(DEFAULT_MODEL_NAMES);
  });

  it("gives way to the machine's part where both name the same thing", () => {
    share("work", { address: "https://other.example.com", credentialKind: "api-key", names: { light: "shared", standard: "shared-too" } });
    machine({ ...gateway, workspace: "work", names: { light: "mine" } });
    expect(read().setting).toMatchObject({ address: ADDRESS, credentialKind: "bearer", names: { light: "mine", standard: "shared-too", frontier: "opus" } });
  });

  it("may hold no credential and nothing of the machine's part, and the report does not repeat what it held", () => {
    for (const field of ["credential", "credentialFile", "signIn", "confirmedAddress", "workspace"]) {
      share("work", { address: ADDRESS, [field]: "invented-secret" });
      const problems = problemsOf({ ...gateway, workspace: "work" });
      expect(problems).toContain(`models.${field}: does not belong here`);
      expect(problems).not.toContain("invented-secret");
    }
  });

  it("is a problem when the workspace is not mounted, or the file is missing or does not parse", () => {
    expect(problemsOf({ ...gateway, workspace: "elsewhere" })).toContain('models.workspace: "elsewhere" is not a mounted workspace');
    expect(problemsOf({ ...gateway, workspace: "work" })).toContain("modules.yaml: does not exist");
    writeFileSync(join(root, "workspaces", "work", "modules.yaml"), "models: {address: invented-secret\n  x: [");
    const problems = problemsOf({ ...gateway, workspace: "work" });
    expect(problems).toContain("modules.yaml: cannot be read as YAML");
    expect(problems).not.toContain("invented-secret");
  });
});

describe("the address of a gateway", () => {
  it("must be the one confirmed here, whichever part it comes from, and a changed one names both", () => {
    const changed = problemsOf({ ...gateway, address: "https://new.example.com" });
    expect(changed).toContain("models.address");
    expect(changed).toContain(ADDRESS);
    expect(changed).toContain("https://new.example.com");

    share("work", { address: "https://new.example.com" });
    const { address: _address, ...fromWorkspace } = gateway;
    const shared = problemsOf({ ...fromWorkspace, workspace: "work" });
    expect(shared).toContain(ADDRESS);
    expect(shared).toContain("https://new.example.com, from workspace work");

    const { confirmedAddress: _confirmed, ...unconfirmed } = gateway;
    expect(problemsOf(unconfirmed)).toContain(`the address ${ADDRESS} from this machine is not confirmed`);
    expect(read().gateway).toEqual({ address: ADDRESS, from: "this machine", confirmed: false });
  });

  it("is https, or http for this machine alone", () => {
    for (const address of ["http://gateway.example.com", "http://localhost.example.com", "ftp://localhost"]) {
      expect(problemsOf({ ...gateway, address, confirmedAddress: address })).toContain("must start with https://");
    }
    for (const address of ["http://localhost:4000", "http://127.0.0.1:4000", "http://[::1]:4000"]) {
      machine({ ...gateway, address, confirmedAddress: address });
      expect(read().setting?.address).toBe(address);
    }
  });

  it("holds no credential, and a wrong one is not repeated", () => {
    const address = "https://someone:invented-secret@gateway.example.com";
    const problems = problemsOf({ ...gateway, address, confirmedAddress: address });
    expect(problems).toContain("must hold no user name, password");
    expect(problems).not.toContain("invented-secret");
    expect(problemsOf({ ...gateway, address: "no address" })).toContain("is not an address");
  });
});

describe("a malformed setting", () => {
  it.each<[string, unknown, string]>([
    ["no sign-in", {}, "models.signIn: must be one of: subscription, key, gateway"],
    ["an unknown sign-in", { signIn: "other" }, "models.signIn: must be one of"],
    ["a field of the wrong type", { signIn: "subscription", names: { light: 3 } }, "models.names.light: "],
    ["an unknown field", { signIn: "key", credentialFile: FILE, key: "invented-secret" }, "models.key: does not belong here"],
    ["a class that does not exist", { signIn: "subscription", names: { heavy: "x" } }, "models.names.heavy: does not belong here"],
    ["a path that is not absolute", { signIn: "key", credentialFile: "invented-secret" }, "models.credentialFile: must be an absolute path"],
    ["no credential file", { signIn: "key" }, "models.credentialFile: is required for a key"],
    ["no kind of credential", { ...gateway, credentialKind: undefined }, "models.credentialKind: is required for a gateway"],
    ["no address", { ...gateway, address: undefined }, "models.address: is required for a gateway"],
    ["not a list of fields", "gateway", "models: "],
  ])("names the field: %s", (_name, models, expected) => {
    const problems = problemsOf(models);
    expect(problems).toContain(expected);
    expect(problems).not.toContain("invented-secret");
  });

  it("is a problem, and not the subscription, when the settings file does not parse", () => {
    writeFileSync(join(root, "config.json"), '{"models": {"signIn": "key"');
    expect(read()).toEqual({ setting: null, problems: [`${join(root, "config.json")}: cannot be read as JSON`] });
  });
});
