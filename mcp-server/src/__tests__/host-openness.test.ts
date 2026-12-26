import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { chmodSync, mkdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

let TEST_ROOT: string;
let mockWorkspaces: { name: string; dir: string }[] = [];
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, engineDir: TEST_ROOT, domain: "it", workspaces: mockWorkspaces, projectsDir: join(TEST_ROOT, "domains", "it", "projects"), codebasesDir: join(TEST_ROOT, "codebases") };
  },
}));

import { startServer, type ServeHandle } from "../dashboard/server";
import { devicesCommand } from "../host/devices-command";
import { closingLine, openSentence, partsOfAPerson, whoElseCanRead, type Account, type Group } from "../host/openness";
import { makeHostPass } from "../host/pass";
import { builtCommand } from "./helpers/built-command";
import { makeCertificate } from "./helpers/certificates";
import { sandboxTestRoot } from "./helpers/sandbox-fixture";
import { inPseudoTerminal } from "./helpers/terminal";

/**
 * A wall between two people's installs that is not there is said, not found out: the host names the
 * folder another account of the machine can read, and the line that closes it.
 */

const UID = process.getuid?.() ?? 0;
const GID = process.getgid?.() ?? 0;
const OTHER_GID = 45_000;

const account = (name: string, change: Partial<Account> = {}): Account => ({ name, uid: UID + 1, gid: OTHER_GID, listed: [], ...change });
const OWNER = account("me", { uid: UID, gid: GID, listed: [GID] });
const ROOT = account("root", { uid: 0, gid: 0, listed: [GID] });
/** A stranger to the folders' group. */
const STRANGER = account("stranger", { uid: UID + 2 });

let base: string;
let home: string;
let install: string;

function folder(path: string, mode: number): string {
  mkdirSync(path, { recursive: true });
  chmodSync(path, mode);
  return path;
}

const judged = (accounts: Account[], folders = [install]): ReturnType<typeof whoElseCanRead> => whoElseCanRead(folders, { accounts: () => accounts });

beforeEach(() => {
  base = sandboxTestRoot("openness");
  chmodSync(base, 0o755);
  home = folder(join(base, "home"), 0o700);
  install = folder(join(home, "install"), 0o755);
  mockWorkspaces = [];
});

describe("who else can read the install", () => {
  it("is nobody where one folder on the way is closed, whatever lies open inside it", () => {
    expect(judged([OWNER, STRANGER])).toEqual([]);
    chmodSync(home, 0o755);
    chmodSync(install, 0o700);
    expect(judged([OWNER, STRANGER])).toEqual([]);
  });

  it("is every other account where every folder lets the others pass", () => {
    chmodSync(home, 0o711);
    expect(judged([OWNER, STRANGER])).toEqual([{ folder: install, accounts: null }]);
    // Also with no other account known here: one that a directory service holds passes too.
    expect(judged([OWNER])).toEqual([{ folder: install, accounts: null }]);
  });

  it.each([
    ["by its list", account("grace", { listed: [GID] })],
    ["as its first group", account("grace", { gid: GID })],
  ])("is a member of a folder's group, named %s", (_case, member) => {
    chmodSync(home, 0o710);
    chmodSync(install, 0o750);
    expect(judged([OWNER, member, STRANGER])).toEqual([{ folder: install, accounts: ["grace"] }]);
  });

  it("is nobody through a group that has no member but the owner, or the administrator", () => {
    chmodSync(home, 0o710);
    chmodSync(install, 0o750);
    expect(judged([OWNER, STRANGER, ROOT])).toEqual([]);
  });

  it("is not a member of a group that the marks leave out while they let the others pass", () => {
    chmodSync(home, 0o701);
    chmodSync(install, 0o701);
    const member = account("grace", { listed: [GID] });
    expect(judged([OWNER, member, STRANGER])).toEqual([{ folder: install, accounts: ["stranger"] }]);
  });

  describe("where the members of a group are not all listed on this machine", () => {
    const groupOpen = (): void => {
      chmodSync(home, 0o710);
      chmodSync(install, 0o750);
    };
    const family = (members: string[]): Group[] => [{ gid: GID, name: "family", members }];
    const person = account("me", { uid: UID, gid: OTHER_GID, listed: [GID] });
    const listedIn = (accounts: Account[], groups: Group[]): ReturnType<typeof whoElseCanRead> => whoElseCanRead([install], { accounts: () => accounts, groups: () => groups });

    it.each([
      ["no account's first group", [person], family(["me"])],
      ["listing a name that has no account", [OWNER], family(["elsewhere"])],
    ])("is open to the group, never closed, where it is %s", (_case, accounts, groups) => {
      groupOpen();
      expect(listedIn(accounts, groups)).toEqual([{ folder: install, accounts: [], groups: ["family"] }]);
      expect(openSentence(listedIn(accounts, groups)[0])).toBe(`The folder ${install} is open to the group family, and this machine does not list who is in it. To close it, type: ${closingLine(install)}`);
    });

    it("names the members it knows beside the group", () => {
      groupOpen();
      const found = listedIn([person, account("grace", { listed: [GID] })], family(["me", "grace"]));
      expect(found).toEqual([{ folder: install, accounts: ["grace"], groups: ["family"] }]);
      expect(openSentence(found[0])).toContain("can be read by the account grace, and is open to the group family, of which this machine does not list every member.");
    });

    it("is nobody where another folder on the way is closed to them", () => {
      chmodSync(home, 0o700);
      chmodSync(install, 0o750);
      expect(listedIn([person], family(["me"]))).toEqual([]);
    });
  });

  describe("for a host that runs as another account than the folders' owner", () => {
    const second = account("ada", { uid: UID + 5 });
    const run = (accounts: Account[]): ReturnType<typeof whoElseCanRead> => whoElseCanRead([install], { uid: second.uid, accounts: () => accounts });

    it("names the owner and never the person, with no line that would fail for them", () => {
      chmodSync(home, 0o755);
      chmodSync(install, 0o700);
      const found = run([OWNER, second]);
      expect(found[0]).toEqual({ folder: install, accounts: ["me"], owner: "me" });
      // The owner of a folder above may move away what lies in it, which is said too.
      expect(found.slice(1)).toEqual([
        { folder: base, accounts: ["me"], owner: "me", replaceable: home },
        { folder: home, accounts: ["me"], owner: "me", replaceable: install },
      ]);
      expect(openSentence(found[0])).toBe(`The folder ${install} can be read by the account me. It belongs to the account me, not to the one this host runs as, so it cannot be closed from here: that takes me or the administrator.`);
    });

    it("gives the line for a folder of the person's own above it, which closes it all the same", () => {
      chmodSync(home, 0o755);
      chmodSync(install, 0o755);
      // A test cannot give a folder away, so the marks of the one asked about are told as another account's.
      const marks = (folder: string): { uid: number; gid: number; mode: number } => (folder === install ? { uid: second.uid, gid: GID, mode: 0o40755 } : statSync(folder));
      const [found] = whoElseCanRead([install], { accounts: () => [OWNER, second], marks });
      expect(found).toMatchObject({ folder: install, owner: "ada", above: home });
      expect(openSentence(found)).toBe(`The folder ${install} can be read by every other account of this machine. To close it, type: ${closingLine(home)}`);
    });

    it("names an owner that no file here lists by its number", () => {
      chmodSync(home, 0o755);
      chmodSync(install, 0o700);
      expect(run([second])[0]).toEqual({ folder: install, accounts: [`with the number ${UID}`], owner: `with the number ${UID}` });
    });

    it("counts the owner of a folder on the way, who passes it though it is closed to all others", () => {
      chmodSync(install, 0o755);
      expect(run([OWNER, second])[0]).toMatchObject({ folder: install, accounts: ["me"] });
    });
  });

  describe("a folder on the way that others may change", () => {
    beforeEach(() => chmodSync(install, 0o700));

    it("is said in words of its own, though nobody can read the install", () => {
      chmodSync(home, 0o777);
      const found = judged([OWNER, STRANGER]);
      expect(found).toEqual([{ folder: home, accounts: null, replaceable: install }]);
      expect(openSentence(found[0])).toBe(`The folder ${home} may be changed by every other account of this machine, so ${install} can be moved away and another put in its place. To close it, type: chmod go-w '${home}'`);
      execFileSync("sh", ["-c", `chmod go-w '${home}'`]);
      expect(judged([OWNER, STRANGER])).toEqual([]);
    });

    it("names who may, also through a group", () => {
      chmodSync(home, 0o770);
      expect(judged([OWNER, account("grace", { listed: [GID] }), STRANGER])).toEqual([{ folder: home, accounts: ["grace"], replaceable: install }]);
    });

    it("is not said where the folder keeps each account to its own, by the sticky mark", () => {
      chmodSync(home, 0o1777);
      expect(judged([OWNER, STRANGER])).toEqual([]);
    });

    it("is said of a folder with the sticky mark that is another account's, whose owner may still move what lies in it", () => {
      chmodSync(home, 0o1777);
      const found = whoElseCanRead([install], { uid: UID + 5, accounts: () => [OWNER] });
      expect(found).toContainEqual({ folder: home, accounts: ["me"], owner: "me", replaceable: install });
    });

    it("is not said of a folder that others cannot reach", () => {
      const inner = folder(join(home, "shared"), 0o777);
      expect(judged([OWNER, STRANGER], [folder(join(inner, "install"), 0o700)])).toEqual([]);
    });
  });

  describe("a part of the install that is a link to another place", () => {
    const judgedParts = (): ReturnType<typeof whoElseCanRead> => judged([OWNER, STRANGER], partsOfAPerson(install, []));

    beforeEach(() => {
      chmodSync(base, 0o755);
      chmodSync(install, 0o700);
    });

    it.each([["assistant"], ["assistant/host/sessions"], ["workspaces/main"], ["codebases"], ["codebases/billing"]])("is judged where it lies: %s", (part) => {
      const open = folder(join(base, "open"), 0o755);
      mkdirSync(dirname(join(install, part)), { recursive: true });
      expect(judgedParts()).toEqual([]);
      symlinkSync(open, join(install, part));
      expect(judgedParts()).toEqual([{ folder: open, accounts: null }]);
    });

    it("looks at no file and no folder deeper in", () => {
      folder(join(install, "assistant", "notes", "open"), 0o777);
      expect(judgedParts()).toEqual([]);
    });
  });

  it("is judged on the real path, both ways round", () => {
    chmodSync(home, 0o755);
    const closed = folder(join(base, "closed"), 0o700);
    symlinkSync(install, join(closed, "link"));
    expect(judged([OWNER, STRANGER], [join(closed, "link")])).toEqual([{ folder: install, accounts: null }]);
    chmodSync(home, 0o700);
    symlinkSync(install, join(base, "link"));
    expect(judged([OWNER, STRANGER], [join(base, "link")])).toEqual([]);
  });

  it("names a workspace mounted from elsewhere that is open while the install is not, and one inside only with the install", () => {
    const elsewhere = folder(join(base, "elsewhere"), 0o755);
    const inside = folder(join(install, "workspaces", "main"), 0o755);
    expect(judged([OWNER, STRANGER], [install, inside, elsewhere])).toEqual([{ folder: elsewhere, accounts: null }]);
    chmodSync(home, 0o755);
    expect(judged([OWNER, STRANGER], [install, inside])).toEqual([{ folder: install, accounts: null }]);
  });

  it("does not call a folder readable that others can only pass", () => {
    chmodSync(home, 0o755);
    chmodSync(install, 0o711);
    expect(openSentence(judged([OWNER, STRANGER])[0])).toBe(`The folder ${install} can be entered by every other account of this machine, and what lies in it opened by name. To close it, type: ${closingLine(install)}`);
  });

  describe("on a Windows drive", () => {
    const drive = (options: string, type = "9p"): ReturnType<typeof whoElseCanRead> =>
      whoElseCanRead([install], { accounts: () => [OWNER, STRANGER], mounts: () => [{ place: "/", type: "ext4", options: "rw" }, { place: home, type, options }] });
    beforeEach(() => chmodSync(home, 0o755));

    it.each([
      ["as WSL mounts it", "rw,dirsync,aname=drvfs;path=C:\\;uid=1000", "9p"],
      ["as the older WSL does", "rw,uid=1000", "drvfs"],
    ])("says that the install has to move, and gives no line that changes nothing: %s", (_case, options, type) => {
      const found = drive(options, type);
      expect(found).toEqual([{ folder: install, accounts: null, onWindowsDrive: true }]);
      expect(openSentence(found[0])).toBe(`The folder ${install} can be read by every other account of this machine. It lies on a Windows drive, where this system cannot close a folder: what it holds has to move into your home.`);
    });

    it.each([
      ["a drive that keeps marks of its own", "rw,aname=drvfs;path=C:\\;metadata;uid=1000", "9p"],
      ["another file system of that kind", "rw,aname=shared", "9p"],
    ])("gives the line for %s", (_case, options, type) => {
      expect(openSentence(drive(options, type)[0])).toContain(closingLine(install));
    });

    it("reads the machine's own table of mounts, where a folder of this system is on none", () => {
      expect(whoElseCanRead([install], { accounts: () => [OWNER, STRANGER] })).toEqual([{ folder: install, accounts: null }]);
    });
  });

  it("says nothing on Windows, which has no such marks", () => {
    chmodSync(home, 0o755);
    expect(whoElseCanRead([install], { platform: "win32", accounts: () => [STRANGER] })).toEqual([]);
  });

  it("reads the machine's own accounts, and the line it gives closes the folder", () => {
    const awkward = folder(join(base, "it's here; really"), 0o755);
    expect(whoElseCanRead([awkward])).toEqual([{ folder: awkward, accounts: null }]);
    expect(openSentence({ folder: awkward, accounts: null })).toBe(`The folder ${awkward} can be read by every other account of this machine. To close it, type: ${closingLine(awkward)}`);
    execFileSync("sh", ["-c", closingLine(awkward)]);
    expect(statSync(awkward).mode & 0o777).toBe(0o700);
    expect(whoElseCanRead([awkward])).toEqual([]);
  });
});

describe("the page of devices", () => {
  let handle: ServeHandle | undefined;
  const devices = { list: () => ({ devices: [] }), newFor: () => [], refusals: { unseen: () => ({ count: 0, addresses: [] }), seen: () => {} } } as unknown as NonNullable<Parameters<typeof startServer>[1]>["devices"];

  afterEach(async () => {
    await handle?.close();
    handle = undefined;
  });

  const page = async (): Promise<string> => {
    handle ??= await startServer(0, { pass: makeHostPass(), devices });
    return (await fetch(`http://127.0.0.1:${handle.port}/devices`)).text();
  };

  it("says in a card above the list which folder is open and the line that closes it, for as long as it is", async () => {
    TEST_ROOT = install;
    expect(await page()).not.toContain("can be read by");
    chmodSync(home, 0o755);
    const open = await page();
    expect(open).toContain(`The folder <code class="address">${install}</code> can be read by every other account of this machine.`);
    expect(open).toContain(`<code class="address">chmod go-rwx '${install}'</code>`);
    expect(open.indexOf("can be read by")).toBeLessThan(open.indexOf("<h2>Paired</h2>"));
  });

  it("says of a folder that others may change what can be done with it", async () => {
    TEST_ROOT = install;
    chmodSync(home, 0o777);
    chmodSync(install, 0o700);
    const changed = await page();
    expect(changed).toContain(`The folder <code class="address">${home}</code> may be changed by every other account of this machine, so <code class="address">${install}</code> can be moved away`);
    expect(changed).toContain(`<code class="address">chmod go-w '${home}'</code>`);
  });

  it("says it of the assistant folder where that is a link to an open place", async () => {
    TEST_ROOT = install;
    chmodSync(base, 0o755);
    chmodSync(install, 0o700);
    const open = folder(join(base, "open"), 0o755);
    symlinkSync(open, join(install, "assistant"));
    expect(await page()).toContain(`<code class="address">${open}</code>`);
  });

  it("says the same of a workspace mounted from elsewhere", async () => {
    TEST_ROOT = install;
    const elsewhere = folder(join(base, "elsewhere"), 0o755);
    mockWorkspaces = [{ name: "main", dir: elsewhere }];
    expect(await page()).toContain(`<code class="address">${elsewhere}</code>`);
  });
});

const PAGES_OPEN = "Every account of this machine can read these pages at this address: nothing is asked for reading them.";

const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });

describe("what the host says at its start and after a shut", () => {
  const children: ChildProcess[] = [];

  afterEach(async () => {
    for (const child of children.splice(0)) {
      if (child.exitCode !== null || child.signalCode !== null) continue;
      const gone = new Promise((resolve) => child.once("exit", resolve));
      child.kill("SIGTERM");
      const killed = setTimeout(() => child.kill("SIGKILL"), 5_000);
      await gone;
      clearTimeout(killed);
    }
  });

  function follow(child: ChildProcess): () => string {
    children.push(child);
    let said = "";
    child.stdout?.on("data", (chunk: Buffer) => (said += chunk.toString()));
    child.stderr?.on("data", (chunk: Buffer) => (said += chunk.toString()));
    return () => said;
  }

  async function until(said: () => string, text: string): Promise<void> {
    const end = Date.now() + 8_000;
    while (!said().includes(text)) {
      if (Date.now() > end) throw new Error(`not said: ${text}\n${said()}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  const environment = (): NodeJS.ProcessEnv => ({ PATH: process.env.PATH, HOME: base, DUNCAN_ROOT: install });
  const settings = (value: object): void => writeFileSync(join(install, "config.json"), JSON.stringify(value));
  const serveArguments = async (): Promise<string[]> => [builtCommand(), "serve", JSON.stringify({ port: await freePort() })];

  /** Started as under a service manager, with no terminal. */
  async function started(): Promise<string> {
    const said = follow(spawn(process.execPath, await serveArguments(), { cwd: tmpdir(), env: environment(), stdio: ["ignore", "pipe", "pipe"] }));
    await until(said, "companion server");
    await new Promise((resolve) => setTimeout(resolve, 300));
    return said();
  }

  beforeEach(() => mkdirSync(join(install, "domains", "it", "projects"), { recursive: true }));

  it("an open folder, in its log, and that it asks nothing for reading where the install names its person", async () => {
    chmodSync(home, 0o755);
    settings({ hostPerson: "Ada" });
    const said = await started();
    expect(said).toContain(openSentence({ folder: install, accounts: null }));
    expect(said).toContain(PAGES_OPEN);
    // It says, and closes nothing itself.
    expect([home, install].map((path) => statSync(path).mode & 0o777)).toEqual([0o755, 0o755]);
  }, 20_000);

  it("a workspace of the install that lies elsewhere in an open folder", async () => {
    const open = folder(join(base, "open"), 0o755);
    folder(join(open, "projects"), 0o755);
    writeFileSync(join(open, "workspace.yaml"), "name: main\nsphere: life\nboundary: never-leaves\n");
    writeFileSync(join(install, "instance.yaml"), "version: 1\ndefault: main\nworkspaces:\n  - name: main\n    path: workspaces/main\n");
    mkdirSync(join(install, "workspaces"));
    symlinkSync(open, join(install, "workspaces", "main"));
    expect(await started()).toContain(openSentence({ folder: open, accounts: null }));
  }, 20_000);

  it("nothing of either for a closed install that names nobody", async () => {
    const said = await started();
    expect(said).not.toContain("can be read by");
    expect(said).not.toContain(PAGES_OPEN);
  }, 20_000);

  it("the pages open to the machine again when the way from the network is shut in a terminal, and nothing of it while it is open", async () => {
    const apart = folder(join(base, "apart"), 0o700);
    const certificate = makeCertificate(apart);
    const network = { name: "duncan.test", address: "127.0.0.1", port: await freePort(), ...certificate };
    settings({ hostPerson: "Ada", hostNetwork: network });
    const said = follow(inPseudoTerminal(process.execPath, await serveArguments(), { cwd: tmpdir(), env: environment() }));
    await until(said, "for paired devices");
    expect(said()).not.toContain(PAGES_OPEN);
    devicesCommand({ action: "shut" }, { rootDir: install, network: { setting: network }, closedBecause: () => undefined });
    await until(said, "goes on for this machine alone");
    await until(said, PAGES_OPEN);
  }, 30_000);
});
