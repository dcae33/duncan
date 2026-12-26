import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

let TEST_ROOT: string;
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, engineDir: TEST_ROOT, domain: "it", projectsDir: join(TEST_ROOT, "domains", "it", "projects"), codebasesDir: join(TEST_ROOT, "codebases") };
  },
}));

// The machine's check: full where these tests draw the form, a trial where they say so.
let mockTrial = false;
jest.mock("../sandbox/bubblewrap", () => ({
  ...jest.requireActual<typeof import("../sandbox/bubblewrap")>("../sandbox/bubblewrap"),
  checkSandbox: () =>
    mockTrial
      ? { available: false, reason: "bubblewrap is not installed", installLine: "sudo apt install bubblewrap" }
      : { available: true, program: "/usr/bin/bwrap", version: "0.9.0", installLine: "sudo apt install bubblewrap" },
}));

import { startServer, type ServeHandle } from "../dashboard/server";
import { endHost, startHost, type HostStart } from "../host/instance";
import type { HostRuns } from "../host/runs";
import { createSession, listSessions } from "../host/sessions";
import { claudeAdapter } from "../models/claude-adapter";
import { holdPath, writeHold } from "../models/hold";
import { missingForASession } from "../models/readiness";
import { machineFacts } from "../sandbox/rules";
import { builtCommand } from "./helpers/built-command";
import { makeFakeClaude } from "./helpers/fake-claude";
import { OUTSIDE_SANDBOX } from "./helpers/open-sessions";

/**
 * A host with no sign-in says what is missing where a session would be started. The vendor's file of the
 * sign-in is looked at and never opened.
 */

let base: string;
let vendor: string;
let apart: string;

beforeEach(async () => {
  mockTrial = false;
  base = await mkdtemp(join(tmpdir(), "host-sign-in-"));
  TEST_ROOT = join(base, "install");
  vendor = join(base, "vendor");
  apart = join(base, "apart");
  for (const folder of [vendor, apart, programs(), join(TEST_ROOT, "domains", "it", "projects")]) mkdirSync(folder, { recursive: true });
  writeFileSync(join(programs(), "claude"), "#!/bin/sh\n", { mode: 0o755 });
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

const install = (): { rootDir: string; workspaces: [] } => ({ rootDir: TEST_ROOT, workspaces: [] });
const programs = (): string => join(base, "programs");
const environment = (): NodeJS.ProcessEnv => ({ HOME: base, CLAUDE_CONFIG_DIR: vendor, PATH: programs() });
const look = (extra: NodeJS.ProcessEnv = {}, platform: NodeJS.Platform = "linux"): ReturnType<typeof missingForASession> => missingForASession(install(), { ...environment(), ...extra }, platform);
const settings = (models: object): void => writeFileSync(join(TEST_ROOT, "config.json"), JSON.stringify({ models }));
const signInFile = (): string => join(vendor, ".credentials.json");

const NO_SIGN_IN = {
  missing: "This install's account has no sign-in of the vendor's command line.",
  todo: "In this install's account, start the vendor's command line in a terminal and sign in there, or name a key of your own.",
};

describe("on the subscription", () => {
  it("misses the sign-in where the vendor's file is not there, is empty or is no file", () => {
    expect(look()).toEqual(NO_SIGN_IN);
    writeFileSync(signInFile(), "");
    expect(look()).toEqual(NO_SIGN_IN);
    rmSync(signInFile());
    mkdirSync(signInFile());
    expect(look()).toEqual(NO_SIGN_IN);
  });

  it("misses nothing where the file holds something, which it does not open: one that nobody can open will do", () => {
    writeFileSync(signInFile(), "invented");
    chmodSync(signInFile(), 0o000);
    expect(look()).toBeUndefined();
  });

  it("looks in the folder the vendor's variable names, and else in the home", () => {
    mkdirSync(join(base, ".claude"));
    writeFileSync(join(base, ".claude", ".credentials.json"), "invented");
    expect(look()).toEqual(NO_SIGN_IN);
    expect(missingForASession(install(), { HOME: base, PATH: programs() }, "linux")).toBeUndefined();
  });

  it("takes the home, as the sandbox does, where the variable names a folder by a relative path", () => {
    writeFileSync(signInFile(), "invented");
    const relativePath = relative(process.cwd(), vendor);
    expect(look({ CLAUDE_CONFIG_DIR: relativePath })).toEqual(NO_SIGN_IN);
    expect(machineFacts({ ...environment(), CLAUDE_CONFIG_DIR: relativePath }, base, claudeAdapter.files).host?.folder).toBe(join(base, ".claude"));
  });

  it("says nothing on macOS, where it cannot know", () => {
    expect(look({}, "darwin")).toBeUndefined();
  });
});

describe("on a key and a gateway", () => {
  const credential = (): string => join(apart, "credential");
  const limit = (): void => writeFileSync(join(TEST_ROOT, "spending-limit.yaml"), "month: 50\nday: 20\nsession: 2\n");

  it.each([
    ["is not there", () => {}, "The credential file does not exist."],
    ["may be read by others", () => (writeFileSync(credential(), "invented-key"), chmodSync(credential(), 0o644)), "The credential file may be read or written by another user of this machine; make it yours alone with chmod 600."],
    ["is empty", () => writeFileSync(credential(), "", { mode: 0o600 }), "The credential file is empty."],
  ])("gives the reader's sentence without the path when the file %s", (_case, make, said) => {
    for (const signIn of ["key", "gateway"]) {
      rmSync(credential(), { force: true });
      make();
      limit();
      settings({ signIn, credentialFile: credential(), ...(signIn === "gateway" ? { address: "https://gateway.test", confirmedAddress: "https://gateway.test", credentialKind: "bearer" } : {}) });
      expect(look()).toEqual({ missing: said, todo: expect.any(String) as string });
      expect(JSON.stringify(look())).not.toContain(apart);
    }
  });

  it("misses the spending limit where a key has none or it cannot be read, and nothing where the key and the limit are there", () => {
    writeFileSync(credential(), "invented-key", { mode: 0o600 });
    settings({ signIn: "key", credentialFile: credential() });
    expect(look()?.missing).toMatch(/^A key pays for every session and no amounts are set in .*spending-limit\.yaml, so no session starts\./);
    writeFileSync(join(TEST_ROOT, "spending-limit.yaml"), "month: nothing\n");
    expect(look()?.missing).toMatch(/^The spending limit cannot be read, so no session on a key starts: /);
    limit();
    expect(look()).toBeUndefined();
  });

  it("asks a gateway for no amounts, which has its own", () => {
    writeFileSync(credential(), "invented-key", { mode: 0o600 });
    settings({ signIn: "gateway", address: "https://gateway.test", confirmedAddress: "https://gateway.test", credentialKind: "bearer", credentialFile: credential() });
    expect(look()).toBeUndefined();
  });

  it("says what is wrong with a model setting that cannot be used", () => {
    settings({ signIn: "key" });
    expect(look()?.missing).toMatch(/^The model setting cannot be used: .*credentialFile/);
  });
});

describe("what stops every session, whatever signs in", () => {
  const NO_PROGRAM = { missing: "The vendor's command line is not on the path of this host.", todo: expect.stringContaining("install it") as string };

  beforeEach(() => writeFileSync(signInFile(), "invented"));

  it("misses the vendor's program where the path has none that can be run, on every system", () => {
    for (const platform of ["linux", "darwin"] as const) {
      expect(look({ PATH: apart }, platform)).toEqual(NO_PROGRAM);
      expect(look({}, platform)).toBeUndefined();
    }
    chmodSync(join(programs(), "claude"), 0o644);
    expect(look()).toEqual(NO_PROGRAM);
  });

  it("looks for the program the host starts, also one named by its path, which the card leaves out", () => {
    const named = join(apart, "claude");
    expect(missingForASession(install(), environment(), "linux", named)).toEqual(NO_PROGRAM);
    writeFileSync(named, "#!/bin/sh\n", { mode: 0o755 });
    expect(missingForASession(install(), { ...environment(), PATH: "" }, "linux", named)).toBeUndefined();
  });

  it("says that sessions are on hold, without the path of the record", () => {
    writeHold(TEST_ROOT, { at: "2026-12-25T10:00:00.000Z", expected: "a subscription", found: "a key", run: "run-1" });
    expect(look()).toEqual({ missing: "Model sessions are on hold: on 2026-12-25T10:00:00.000Z the session run-1 used a key where a subscription was expected.", todo: "Look at it, then run models-setup again in this install's account to lift the hold, and load this page again." });
    writeFileSync(holdPath(TEST_ROOT), "no record");
    expect(look()?.missing).toBe("Model sessions are on hold: a session was found with the wrong sign-in, and the record of it cannot be read.");
    expect(JSON.stringify(look())).not.toContain(TEST_ROOT);
  });
});

const LACKING = { missing: "This install's <account> has no sign-in.", todo: "Sign in there." };

describe("the pages of a host that is asked for a sign-in", () => {
  let handle: ServeHandle | undefined;

  afterEach(async () => {
    await handle?.close();
    handle = undefined;
  });

  const runs = (notReady?: () => typeof LACKING | undefined): HostRuns => ({ newSessionClass: () => ({ modelClass: "standard", fixed: false }), ...(notReady === undefined ? {} : { notReady }) }) as unknown as HostRuns;
  const get = async (path: string, given: HostRuns): Promise<string> => {
    await handle?.close();
    handle = await startServer(0, { runs: given });
    return (await fetch(`http://127.0.0.1:${handle.port}${path}`)).text();
  };

  it("has a card in place of the form, with the sessions still listed and each with its box", async () => {
    const { id } = createSession(TEST_ROOT, { project: null, firstWords: "An earlier one." });
    const first = await get("/", runs(() => LACKING));
    expect(first).toContain("<h2>No session can start yet</h2>\n      <p>This install's &lt;account&gt; has no sign-in.</p>");
    expect(first).toContain("Sign in there.");
    expect(first).not.toContain('id="start-form"');
    expect(first).toContain(`href="/sessions/${id}"`);
    expect(await get(`/sessions/${id}`, runs(() => LACKING))).toContain('id="message-form"');
  });

  it("does not say there is one to start below", async () => {
    expect(await get("/", runs(() => LACKING))).toContain('<p class="muted">No session yet.</p>');
  });

  it("shows the form where nothing is missing, and to a server that is given no answer", async () => {
    expect(await get("/", runs(() => undefined))).toContain('id="start-form"');
    expect(await get("/", runs())).toContain('id="start-form"');
  });

  it("shows the card of a trial before it", async () => {
    mockTrial = true;
    const first = await get("/", runs(() => LACKING));
    expect(first).toContain("This install is a trial");
    expect(first).not.toContain("No session can start yet");
  });
});

describe("a host that looks for the sign-in", () => {
  let host: Extract<HostStart, { started: true }> | undefined;
  const kept = process.env.CLAUDE_CONFIG_DIR;

  beforeEach(() => (process.env.CLAUDE_CONFIG_DIR = vendor));
  afterEach(async () => {
    if (host !== undefined) await endHost(TEST_ROOT, host);
    host = undefined;
    if (kept === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = kept;
  });

  async function started(looksForSignIn: boolean): Promise<Extract<HostStart, { started: true }>> {
    const fake = makeFakeClaude(base);
    const start = await startHost(TEST_ROOT, 0, { ...(looksForSignIn ? { looksForSignIn } : {}), runs: { program: [fake.program], install: { workspaces: [], ...OUTSIDE_SANDBOX } } });
    if (!start.started) throw new Error(start.sentence);
    return (host = start);
  }
  const first = async (): Promise<string> => (await fetch(`http://127.0.0.1:${(host as NonNullable<typeof host>).handle.port}/`)).text();

  it("refuses a start with the card's sentence and leaves no session, and takes one as soon as the sign-in is made", async () => {
    const { runs } = await started(true);
    expect(await first()).toContain("No session can start yet");
    expect(runs.start({ project: null, words: "Look." })).toEqual({ refused: `${NO_SIGN_IN.missing} ${NO_SIGN_IN.todo}` });
    expect(listSessions(TEST_ROOT).sessions).toEqual([]);

    writeFileSync(signInFile(), "invented");
    expect(await first()).toContain('id="start-form"');
    expect(runs.start({ project: null, words: "Look." })).toHaveProperty("session");
    await runs.idle();
  });

  it("does not count the vendor's variable for a long-lived sign-in, which no session is given: the card, and a start refused with its sentence", async () => {
    const kept = process.env.CLAUDE_CODE_OAUTH_TOKEN;
    process.env.CLAUDE_CODE_OAUTH_TOKEN = "invented";
    try {
      const { runs } = await started(true);
      expect(await first()).toContain("No session can start yet");
      expect(runs.start({ project: null, words: "Look." })).toEqual({ refused: `${NO_SIGN_IN.missing} ${NO_SIGN_IN.todo}` });
      expect(listSessions(TEST_ROOT).sessions).toEqual([]);
    } finally {
      if (kept === undefined) delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
      else process.env.CLAUDE_CODE_OAUTH_TOKEN = kept;
    }
  });

  it.each([
    ["sessions are on hold", () => writeHold(TEST_ROOT, { at: "2026-12-25T10:00:00.000Z", expected: "a subscription", found: "a key", run: "run-1" }), "Model sessions are on hold"],
    ["the vendor's program is not there", (program: string) => rmSync(program), "is not on the path of this host"],
  ])("shows the card with the reason where %s, and refuses a start with its sentence, leaving no session", async (_case, make, reason) => {
    writeFileSync(signInFile(), "invented");
    const fake = makeFakeClaude(base);
    const start = await startHost(TEST_ROOT, 0, { looksForSignIn: true, runs: { program: [fake.program], install: { workspaces: [], ...OUTSIDE_SANDBOX } } });
    if (!start.started) throw new Error(start.sentence);
    host = start;
    make(fake.program);
    const page = await first();
    expect(page).toContain("No session can start yet");
    expect(page).toContain(reason);
    const refused = start.runs.start({ project: null, words: "Look." }) as { refused: string };
    expect(refused.refused).toContain(reason);
    const lacking = start.runs.notReady?.();
    expect(refused.refused).toBe(`${lacking?.missing} ${lacking?.todo}`);
    expect(listSessions(TEST_ROOT).sessions).toEqual([]);
    await start.runs.idle();
  });

  it("looks for nothing unless whoever starts it says so", async () => {
    const { runs } = await started(false);
    expect(await first()).toContain('id="start-form"');
    expect(runs.start({ project: null, words: "Look." })).toHaveProperty("session");
    await runs.idle();
  });
});

describe("the serve command", () => {
  let child: ChildProcess | undefined;

  afterEach(async () => {
    if (child === undefined || child.exitCode !== null) return;
    const gone = new Promise((resolve) => child?.once("exit", resolve));
    child.kill("SIGTERM");
    const killed = setTimeout(() => child?.kill("SIGKILL"), 5_000);
    await gone;
    clearTimeout(killed);
  });

  it("starts a host that looks, with the environment it was started with", async () => {
    const port = await new Promise<number>((resolve) => {
      const probe = createServer().listen(0, "127.0.0.1", () => {
        const { port: free } = probe.address() as AddressInfo;
        probe.close(() => resolve(free));
      });
    });
    let said = "";
    child = spawn(process.execPath, [builtCommand(), "serve", JSON.stringify({ port })], { cwd: tmpdir(), env: { ...environment(), PATH: `${programs()}:${process.env.PATH}`, DUNCAN_ROOT: TEST_ROOT }, stdio: ["ignore", "pipe", "pipe"] });
    child.stderr?.on("data", (chunk: Buffer) => (said += chunk.toString()));
    const end = Date.now() + 8_000;
    while (!said.includes("companion server")) {
      if (Date.now() > end) throw new Error(`no host: ${said}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const page = async (): Promise<string> => (await fetch(`http://127.0.0.1:${port}/`)).text();
    expect(await page()).toContain("No session can start yet");
    writeFileSync(signInFile(), "invented");
    expect(await page()).toContain('id="start-form"');
    expect(existsSync(join(TEST_ROOT, "assistant", "host", "sessions"))).toBe(false);
  }, 20_000);
});
