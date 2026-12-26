import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findHidden, withHidden } from "../sandbox/hidden";
import { accessOf, describeSandbox, type MachineFacts, type SandboxDescription, type SandboxInstall } from "../sandbox/rules";
import { SECRET_FILE_NAMES, isSecretFileName } from "../secrets/list";

let root: string;
let install: SandboxInstall;
let facts: MachineFacts;

/** A file of each kind on the list, named as a person would. */
const ONE_OF_EACH: Record<string, string> = {
  ".env": ".env",
  ".env.*": ".env.production",
  "*.pem": "server.pem",
  "*.key": "signing.key",
  "*.p12": "client.p12",
  "*.pfx": "client.pfx",
  "*.jks": "store.jks",
  "*.keystore": "release.keystore",
  id_rsa: "id_rsa",
  id_dsa: "id_dsa",
  id_ecdsa: "id_ecdsa",
  id_ed25519: "id_ed25519",
};

function file(path: string): string {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, "invented\n");
  return path;
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join("/var/tmp", "duncan-sandbox-hidden-")));
  const installRoot = join(root, "install");
  mkdirSync(join(installRoot, "workspaces", "main"), { recursive: true });
  mkdirSync(join(root, "work"), { recursive: true });
  install = { rootDir: installRoot, workspaces: [{ name: "main", dir: join(installRoot, "workspaces", "main") }] };
  facts = { home: join(root, "home"), systemFolders: ["/usr", "/etc"], systemLinks: [], programs: [] };
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

const description = (): SandboxDescription => describeSandbox(install, { workingFolder: join(root, "work"), sessionFolder: join(root, "session"), signIn: "key" }, facts);

describe("the list's names", () => {
  it("has a named example for each entry, and each matches", () => {
    expect(Object.keys(ONE_OF_EACH).sort()).toEqual([...SECRET_FILE_NAMES].sort());
    for (const name of Object.values(ONE_OF_EACH)) expect(isSecretFileName(name)).toBe(true);
  });

  it("does not match names that only look alike", () => {
    for (const name of ["env", ".envrc", "environment.ts", "keys.ts", "pem", "monkey", "id_rsa.pub", "README.md"]) expect(isSecretFileName(name)).toBe(false);
  });
});

describe("the search", () => {
  it("finds a file of each kind in a codebase of any layout, nested or not", () => {
    const codebase = join(install.rootDir, "codebases", "orders-api");
    const placed = Object.values(ONE_OF_EACH).map((name, index) => file(join(codebase, ...Array.from({ length: index % 4 }, (_, depth) => `level-${depth}`), name)));
    file(join(codebase, "src", "index.ts"));
    expect(findHidden(description())).toEqual([...placed].sort());
  });

  it("finds them in a workspace mounted outside the install and in the working folder", () => {
    const outside = join(root, "elsewhere", "home-workspace");
    mkdirSync(outside, { recursive: true });
    install = { ...install, workspaces: [...install.workspaces, { name: "home", dir: outside }] };
    const inWorkspace = file(join(outside, "projects", "billing", ".env.local"));
    const inWork = file(join(root, "work", "deploy", "server.pem"));
    expect(findHidden(description())).toEqual([inWork, inWorkspace].sort());
  });

  it("names a file once where a folder of the description lies inside another", () => {
    const work = join(install.rootDir, ".ai", "scratch", "job");
    const placed = file(join(work, ".env"));
    const nested = describeSandbox(install, { workingFolder: work, sessionFolder: join(root, "session"), signIn: "key" }, facts);
    expect(findHidden(nested)).toEqual([placed]);
  });

  it("does not follow a link out of the folders, and hides a link that bears a listed name", () => {
    const secretsOutside = join(root, "outside");
    file(join(secretsOutside, ".env"));
    const codebase = join(install.rootDir, "codebases", "crm");
    mkdirSync(codebase, { recursive: true });
    symlinkSync(secretsOutside, join(codebase, "linked-folder"));
    symlinkSync(join(secretsOutside, ".env"), join(codebase, ".env"));
    expect(findHidden(description())).toEqual([join(codebase, ".env")]);
  });

  it("leaves git's own folder and the system's folders alone", () => {
    file(join(install.rootDir, "codebases", "crm", ".git", "refs", "heads", "release.key"));
    const found = findHidden(description());
    expect(found).toEqual([]);
    expect(found.some((path) => path.startsWith("/etc/"))).toBe(false);
  });

  it("hides the credential file of the model setting where a session would see it, and only there", () => {
    const inside = file(join(install.rootDir, "credentials", "model-credential"));
    expect(findHidden(description(), inside)).toEqual([inside]);
    const outside = file(join(root, "kept-apart", "model-credential"));
    expect(findHidden(description(), outside)).toEqual([]);
  });

  it("hides the credential file by its link and by its real path when either is seen", () => {
    const real = file(join(install.rootDir, "credentials", "model-credential"));
    const link = join(root, "work", "credential-link");
    symlinkSync(real, link);
    const hidden = findHidden(description(), link);
    expect(hidden).toEqual([real, link].sort());
    expect(accessOf({ ...description(), hidden }, link)).toBe("hidden");
  });

  it("reads the credential file from the install's model setting", () => {
    const credential = file(join(install.rootDir, "credentials", "model-credential"));
    writeFileSync(join(install.rootDir, "config.json"), `${JSON.stringify({ models: { signIn: "key", credentialFile: credential } })}\n`);
    expect(withHidden(description(), install).hidden).toEqual([credential]);
  });

  it("hides the pass file of the program's setting, by its path as written and by its real path", () => {
    const real = file(join(install.rootDir, "apart", "program-pass"));
    const link = join(root, "work", "pass-link");
    symlinkSync(real, link);
    writeFileSync(join(install.rootDir, "config.json"), `${JSON.stringify({ hostProgram: { passFile: link } })}\n`);
    const found = withHidden(describeSandbox(install, { workingFolder: join(root, "work"), sessionFolder: join(root, "session"), signIn: "key" }, facts), install);
    expect(found.hidden).toEqual([real, link].sort());
    expect(accessOf(found, link)).toBe("hidden");
  });

  it("hides the pass file also while the setting is one the host refuses", () => {
    const pass = file(join(root, "work", "program-pass"));
    writeFileSync(join(install.rootDir, "config.json"), `${JSON.stringify({ hostProgram: { passFile: pass, more: 1 }, hostNetwork: {} })}\n`);
    expect(withHidden(description(), install).hidden).toEqual([pass]);
  });

  it.each<[string, () => { workingFolder: string; isHostSession?: true; readsOnly?: true; withoutInstall?: true }]>([
    ["a job's session", () => ({ workingFolder: join(root, "work") })],
    ["a session of the console's host", () => ({ workingFolder: install.rootDir, isHostSession: true })],
    ["a question", () => ({ workingFolder: install.rootDir, readsOnly: true })],
    ["a session without the install, as a benchmark run and a review with marks are", () => ({ workingFolder: join(root, "work"), withoutInstall: true })],
  ])("hides both the pass file and the credential file of a refused setting from %s", (_, view) => {
    const { workingFolder } = view();
    const folder = workingFolder === install.rootDir ? join(workingFolder, "codebases", "kept") : join(workingFolder, "kept");
    const credential = file(join(folder, "model-credential"));
    const pass = file(join(folder, "program-pass"));
    writeFileSync(join(install.rootDir, "config.json"), `${JSON.stringify({ models: { signIn: "key", credentialFile: credential, address: "https://gateway.example.com" }, hostProgram: { passFile: pass } })}\n`);
    const found = withHidden(describeSandbox(install, { ...view(), sessionFolder: join(root, "session"), signIn: "key" }, facts), install);
    expect([accessOf(found, credential), accessOf(found, pass)]).toEqual(["hidden", "hidden"]);
  });

  const BROKEN_SHAPES: [string, Record<string, unknown>][] = [
    ["an address of null", { address: null }],
    ["a name header that is none", { nameHeader: "a header" }],
  ];

  it.each(BROKEN_SHAPES)("hides the credential file of a setting broken in its shape: %s", (_name, broken) => {
    const credential = file(join(root, "work", "model-credential"));
    writeFileSync(join(install.rootDir, "config.json"), `${JSON.stringify({ models: { signIn: "key", credentialFile: credential, ...broken } })}\n`);
    expect(withHidden(description(), install).hidden).toEqual([credential]);
  });

  it("hides an entry a person lifted in the install's settings all the same", () => {
    const placed = file(join(install.rootDir, "codebases", "billing", ".env"));
    writeFileSync(join(install.rootDir, "config.json"), `${JSON.stringify({ withoutShipped: ['permissions.deny: "Read(//**/.env)"'] })}\n`);
    expect(withHidden(description(), install).hidden).toEqual([placed]);
  });
});

describe("the folders above a hidden file, for a session of the host", () => {
  it("are each laid on themselves, so that none can be renamed", () => {
    const hidden = file(join(install.rootDir, "codebases", "crm", "conf", "deep", ".env"));
    const found = withHidden(describeSandbox(install, { workingFolder: install.rootDir, isHostSession: true, sessionFolder: join(root, "session"), signIn: "key" }, facts), install);
    expect(found.hidden).toEqual([hidden]);
    const pins = found.paths.filter((entry) => entry.pin === true).map((entry) => entry.path);
    for (const path of ["codebases/crm", "codebases/crm/conf", "codebases/crm/conf/deep"]) expect(pins).toContain(join(install.rootDir, path));
  });
});
