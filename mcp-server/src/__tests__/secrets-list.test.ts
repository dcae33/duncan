import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// host-settings -> utils/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { buildRunSettings } from "../benchmark/run-dir";
import { buildCompactionSettings, buildNightSettings } from "../night/settings";
import { SECRET_FILE_NAMES, SECRET_HOME_PATHS, SECRET_INSTALL_FOLDERS, credentialFileDenials, secretDenials, secretListDenials } from "../secrets/list";
import { HOST_SETTINGS_FILE, HOST_SETTINGS_TEMPLATE, generateHostSettings, settingsNotes } from "../self-improving/host-settings";

/** The list of secrets files, and what it turns into in the settings Duncan generates for an install. */

let root: string;
let engineDir: string;

beforeEach(async () => {
  root = realpathSync(await mkdtemp(join(tmpdir(), "secrets-list-")));
  engineDir = join(root, "engine", "1.0.0");
  await mkdir(join(engineDir, "mcp-server", "templates", "product"), { recursive: true });
  await writeFile(join(engineDir, HOST_SETTINGS_TEMPLATE), await readFile(join(__dirname, "..", "..", HOST_SETTINGS_TEMPLATE.replace("mcp-server/", "")), "utf-8"), "utf-8");
});
afterEach(() => rm(root, { recursive: true, force: true }));

const generated = async (): Promise<{ permissions: { deny: string[] } }> => JSON.parse(await readFile(join(root, HOST_SETTINGS_FILE), "utf-8"));
const setConfig = (value: unknown): Promise<void> => writeFile(join(root, "config.json"), `${JSON.stringify(value)}\n`, "utf-8");

describe("the list", () => {
  it("names env files of every name, private keys and key stores, wherever they are", () => {
    expect(SECRET_FILE_NAMES).toEqual(expect.arrayContaining([".env", ".env.*", "*.pem", "*.key", "*.p12", "id_rsa", "id_ed25519"]));
  });

  it("names the SSH, cloud, container and git credential folders of the home, and the remote-control token", () => {
    expect(SECRET_HOME_PATHS).toEqual(expect.arrayContaining([".ssh/", ".aws/", ".azure/", ".config/gcloud/", ".docker/", ".kube/", ".git-credentials", ".config/git/credentials", ".claude/remote/"]));
  });

  it("is turned into the vendor's rule forms: a Read rule from the root's two slashes for a name at any depth, and from the tilde for the home", () => {
    const denials = secretListDenials();
    expect(denials).toHaveLength(SECRET_FILE_NAMES.length + SECRET_HOME_PATHS.length + SECRET_INSTALL_FOLDERS.length);
    expect(denials).toEqual(expect.arrayContaining(["Read(//**/.env)", "Read(//**/.env.*)", "Read(//**/*.pem)", "Read(~/.ssh/**)", "Read(~/.config/gcloud/**)", "Read(~/.git-credentials)", "Read(~/.claude/remote/**)"]));
    for (const denial of denials) expect(denial).toMatch(/^Read\((\/\/\*\*\/[^/]+|\/\/\*\*\/assistant\/[^ *]+\/\*\*|~\/[^ ]+)\)$/);
  });
});

describe("in the install's generated settings", () => {
  it("every entry of the list is denied, and the write to the known failures too", async () => {
    await generateHostSettings(root, engineDir);
    const { deny } = (await generated()).permissions;
    for (const denial of secretListDenials()) expect(deny).toContain(denial);
    expect(deny).toContain("Edit(**/assistant/tests/**/known-failures.json)");
    expect(deny).toEqual(expect.arrayContaining(["Read(//**/assistant/hand-over/**)", "Edit(**/assistant/hand-over/**)"]));
    expect(new Set(deny).size).toBe(deny.length);
  });

  it("denies the credential file the model setting names, by the path as written and by its real path", async () => {
    const real = join(root, "elsewhere", "credential");
    await mkdir(join(root, "elsewhere"), { recursive: true });
    await writeFile(real, "invented-value\n", { mode: 0o600 });
    const link = join(root, "link-to-credential");
    await symlink(real, link);
    await setConfig({ models: { signIn: "key", credentialFile: link } });
    await generateHostSettings(root, engineDir);
    const { deny } = (await generated()).permissions;
    for (const path of [link, real]) {
      expect(deny).toContain(`Read(/${path})`);
      expect(deny).toContain(`Bash(*${path}*)`);
    }
    expect(JSON.stringify(deny)).not.toContain("invented-value");
  });

  it.each([
    ["a subscription", { signIn: "subscription" }, false],
    ["a key", { signIn: "key", credentialFile: "CREDENTIAL" }, true],
    ["a gateway", { signIn: "gateway", credentialFile: "CREDENTIAL", credentialKind: "bearer", address: "https://gateway.example.com", confirmedAddress: "https://gateway.example.com" }, true],
  ])("denies the credential file of %s by its real path, and none for a sign-in without a file", async (_name, models, hasFile) => {
    const real = join(root, "credential");
    await writeFile(real, "invented-value\n", { mode: 0o600 });
    const setting = JSON.parse(JSON.stringify(models).replace("CREDENTIAL", real));
    await setConfig({ models: setting });
    expect(credentialFileDenials(root)).toEqual(hasFile ? [`Read(/${real})`, `Bash(*${real}*)`] : []);
    expect(secretDenials(root)).toHaveLength(secretListDenials().length + (hasFile ? 2 : 0));
  });

  it("still denies the credential file of a setting that is refused for an entry beside its sign-in", async () => {
    const real = join(root, "credential");
    await writeFile(real, "invented-value\n", { mode: 0o600 });
    await setConfig({ models: { signIn: "key", credentialFile: real, address: "https://gateway.example.com" } });
    expect(credentialFileDenials(root)).toEqual([`Read(/${real})`, `Bash(*${real}*)`]);
  });

  const BROKEN_SHAPES: [string, Record<string, unknown>][] = [
    ["an address of null", { address: null }],
    ["a name header that is none", { nameHeader: "a header" }],
  ];

  it.each(BROKEN_SHAPES)("still denies the credential file of a setting broken in its shape: %s", async (_name, broken) => {
    const real = join(root, "credential");
    await writeFile(real, "invented-value\n", { mode: 0o600 });
    await setConfig({ models: { signIn: "key", credentialFile: real, ...broken } });
    expect(credentialFileDenials(root)).toEqual([`Read(/${real})`, `Bash(*${real}*)`]);
  });

  it("denies the pass file the program's setting names, by the path as written and by its real path", async () => {
    const real = join(root, "program-pass");
    await writeFile(real, "invented-value\n", { mode: 0o600 });
    const link = join(root, "link-to-pass");
    await symlink(real, link);
    await setConfig({ hostProgram: { passFile: link } });
    await generateHostSettings(root, engineDir);
    const { deny } = (await generated()).permissions;
    for (const path of [link, real]) {
      expect(deny).toContain(`Read(/${path})`);
      expect(deny).toContain(`Bash(*${path}*)`);
    }
    expect(secretDenials(root)).toHaveLength(secretListDenials().length + 4);
    expect(JSON.stringify(deny)).not.toContain("invented-value");
  });

  it("denies nothing extra when the model setting cannot be read", async () => {
    await setConfig({ models: { signIn: "nonsense" } });
    expect(credentialFileDenials(root)).toEqual([]);
  });

  it("leaves a lifted entry out and names it in the notes, as it does for the other shipped denials", async () => {
    const lifted = 'permissions.deny: "Read(//**/.env.*)"';
    await setConfig({ withoutShipped: [lifted] });
    const result = await generateHostSettings(root, engineDir);
    expect(result).toMatchObject({ written: true, leftOut: [lifted], denialsLeftOut: [lifted] });
    const { deny } = (await generated()).permissions;
    expect(deny).not.toContain("Read(//**/.env.*)");
    expect(deny).toContain("Read(//**/.env)");
    expect(settingsNotes(result)[0]).toContain(`${lifted} is left out of ${HOST_SETTINGS_FILE}`);
  });

  it("is the same on a second run, byte for byte", async () => {
    await generateHostSettings(root, engineDir);
    const first = await readFile(join(root, HOST_SETTINGS_FILE), "utf-8");
    expect(await generateHostSettings(root, engineDir)).toMatchObject({ written: false });
    expect(await readFile(join(root, HOST_SETTINGS_FILE), "utf-8")).toBe(first);
  });
});

describe("in the settings of unattended sessions", () => {
  const COMPACTION = { workDir: "/abs/work", memoryDir: "/abs/memory", cliPath: "/abs/cli.js" };
  const deny = (settings: Record<string, unknown>): string[] => (settings.permissions as { deny: string[] }).deny;

  it.each([
    ["the night shift's model jobs", (installRoot?: string) => buildNightSettings({ workDir: "/abs/work", nightDir: "/abs/night", installRoot })],
    ["the night shift's compaction jobs", (installRoot?: string) => buildCompactionSettings({ ...COMPACTION, installRoot })],
    ["the benchmark's runs", (installRoot?: string) => buildRunSettings({}, "/abs/run", [], {}, [], installRoot) as Record<string, unknown>],
  ])("%s deny every entry of the list, beside the money denials", (_name, build) => {
    const denied = deny(build());
    for (const denial of secretListDenials()) expect(denied).toContain(denial);
    expect(denied).toContain("Bash(*models-limit*)");
  });

  it.each([
    ["the night shift's model jobs", (installRoot: string) => buildNightSettings({ workDir: "/abs/work", nightDir: "/abs/night", installRoot })],
    ["the night shift's compaction jobs", (installRoot: string) => buildCompactionSettings({ ...COMPACTION, installRoot })],
    ["the benchmark's runs", (installRoot: string) => buildRunSettings({}, "/abs/run", [], {}, [], installRoot) as Record<string, unknown>],
  ])("%s deny the install's credential file by its real path", async (_name, build) => {
    const real = join(root, "credential");
    await writeFile(real, "invented-value\n", { mode: 0o600 });
    await setConfig({ models: { signIn: "key", credentialFile: real } });
    const denied = deny(build(root));
    expect(denied).toContain(`Read(/${real})`);
    expect(denied).toContain(`Bash(*${real}*)`);
  });
});
