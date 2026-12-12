import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stringify } from "yaml";
import { writeHold } from "../models/hold";
import { writeSpendingLimit } from "../models/limit";
import { createSpendingChecker, spendingFile } from "../models/spending";
import { INSTALL_LINE } from "../sandbox/bubblewrap";
import { machineCheck } from "./helpers/sandbox-fixture";
import { modelsStatus, modelsStatusChecked, type ModelsStatus, type SpendingStatus } from "../models/status";
import { startModelStandIn, type ModelStandIn, type StandInOptions } from "./helpers/model-stand-in";
import type { WorkspaceFolder } from "../models/setting";

const SECRET = "invented-credential";
const ADDRESS = "https://gateway.example.com";

let base: string;
let root: string;
let credentialFile: string;
let workspaces: WorkspaceFolder[];

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "models-status-"));
  root = join(base, "install");
  workspaces = [{ name: "work", dir: join(root, "workspaces", "work") }];
  mkdirSync(workspaces[0].dir, { recursive: true });
  credentialFile = join(base, "credential");
  writeFileSync(credentialFile, SECRET, { mode: 0o600 });
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const set = (models: unknown): void => writeFileSync(join(root, "config.json"), JSON.stringify({ models }));

function status(environment: NodeJS.ProcessEnv = {}): ModelsStatus {
  const before = readdirSync(root, { recursive: true });
  const result = modelsStatus(root, workspaces, { PATH: "/bin", ...environment });
  expect(readdirSync(root, { recursive: true })).toEqual(before);
  expect(JSON.stringify(result)).not.toContain(SECRET);
  return result;
}

describe("the status of the models", () => {
  it("reports the subscription with today's models where nothing is set", () => {
    expect(status()).toEqual({
      signIn: "subscription, as nothing is set",
      address: "none set: the vendor's own",
      credential: "none needed: the subscription's own sign-in, which Duncan does not read",
      models: ["light: haiku", "standard: sonnet", "frontier: opus"],
      hold: "none",
      environment: "nothing set here would interfere",
      sandbox: expect.objectContaining({ machine: expect.any(String), setting: "sandboxed, as nothing is set (session-sandbox.yaml is not there)" }),
      problems: [],
    });
    set({ signIn: "subscription" });
    expect(status().signIn).toBe("subscription, set on this machine");
  });

  it("reports a key by the path of its file, and whether the file is fit", () => {
    set({ signIn: "key", credentialFile });
    expect(status()).toMatchObject({ signIn: "key, set on this machine", credential: `in place, in ${credentialFile}`, problems: [] });
    rmSync(credentialFile);
    expect(status().credential).toBe(`not usable: The credential file ${credentialFile} does not exist.`);
  });

  it("reports a gateway with its address, where that comes from, and the names", () => {
    writeFileSync(join(workspaces[0].dir, "modules.yaml"), stringify({ models: { address: ADDRESS, credentialKind: "bearer", names: { light: "small" } } }));
    set({ signIn: "gateway", credentialFile, workspace: "work", confirmedAddress: ADDRESS });
    expect(status()).toMatchObject({ signIn: "gateway, set on this machine", address: `${ADDRESS}, from workspace work`, models: ["light: small (set)", "standard: sonnet", "frontier: opus"] });
  });

  it("shows a problem as such, with an address that is not confirmed", () => {
    set({ signIn: "gateway", credentialFile, credentialKind: "bearer", address: ADDRESS });
    const result = status();
    expect(result).toMatchObject({ signIn: expect.stringContaining("no session starts"), address: `${ADDRESS}, from this machine, not confirmed on this machine`, models: [] });
    expect(result.problems).toEqual([expect.stringContaining("models.address")]);
  });

  it("shows a hold with what was expected and found", () => {
    writeHold(root, { at: "2026-01-02T03:04:05Z", expected: "the key", found: "apiKeyHelper", run: "/some/run" });
    expect(status().hold).toContain("the session /some/run used apiKeyHelper where the key was expected");
    expect(existsSync(join(root, "assistant", "models", "hold.json"))).toBe(true);
  });

  it("names the variables a session would not get, and never their values", () => {
    const { environment } = status({ ANTHROPIC_API_KEY: SECRET, ANTHROPIC_BASE_URL: SECRET, CLAUDE_CODE_OAUTH_TOKEN: SECRET });
    expect(environment).toBe("taken away from every session: ANTHROPIC_API_KEY, ANTHROPIC_BASE_URL");
    set({ signIn: "key", credentialFile });
    expect(status({ CLAUDE_CODE_OAUTH_TOKEN: SECRET }).environment).toContain("CLAUDE_CODE_OAUTH_TOKEN");
  });
});

describe("the lines on money", () => {
  const NOW = new Date(2026, 10, 11, 10, 0, 0);
  const amounts = { month: 80, day: 8, session: 3, warnShare: 0.75 };
  const asKey = (): void => set({ signIn: "key", credentialFile });
  const spend = async (costUsd?: number, capUsd = 3): Promise<void> => {
    const answer = await createSpendingChecker(root, { now: () => NOW })({ signIn: "key", capUsd, purpose: "a test" });
    if (!answer.allowed) throw new Error(answer.reason);
    if (costUsd !== undefined) await answer.ended({ costUsd });
  };
  const money = (environment: NodeJS.ProcessEnv = {}): SpendingStatus => {
    const result = modelsStatus(root, workspaces, { PATH: "/bin", ...environment }, NOW);
    if (result.spending === undefined) throw new Error("no lines on money");
    return result.spending;
  };

  it("are not there on the subscription, whatever else is in the install", () => {
    writeSpendingLimit(root, amounts);
    expect(modelsStatus(root, workspaces, {}, NOW)).not.toHaveProperty("spending");
    set({ signIn: "subscription" });
    expect(modelsStatus(root, workspaces, {}, NOW)).not.toHaveProperty("spending");
  });

  it("say that a key with no amounts starts no session, and give the line that sets them", () => {
    asKey();
    const { amounts: line } = money();
    expect(line).toContain("no session will start");
    expect(line).toContain("models-limit");
  });

  it("give the amounts, what is spent and left today and this month, and what sessions with no end hold", async () => {
    asKey();
    writeSpendingLimit(root, amounts);
    await spend(1.25);
    await spend(undefined, 2);
    expect(money()).toEqual({
      amounts: "month 80.00 dollars, day 8.00 dollars, session 3.00 dollars, warning at 75%",
      today: "3.25 dollars counted of 8.00 dollars, 4.75 dollars left",
      month: "3.25 dollars counted of 80.00 dollars, 76.75 dollars left",
      setAside: "2.00 dollars by 1 session with no end yet, counted at their caps",
      warning: "none: the share is not reached",
    });
  });

  it("agree with what the starter's check would answer", async () => {
    asKey();
    writeSpendingLimit(root, amounts);
    await spend(2.5);
    await spend(2.5);
    expect(money().today).toBe("5.00 dollars counted of 8.00 dollars, 3.00 dollars left");
    const answer = await createSpendingChecker(root, { now: () => NOW })({ signIn: "key", purpose: "the next" });
    expect(answer).toMatchObject({ allowed: true, capUsd: 3 });
    expect(money().today).toBe("8.00 dollars counted of 8.00 dollars, 0.00 dollars left");
  });

  it("give the warning when the share is passed", async () => {
    asKey();
    writeSpendingLimit(root, amounts);
    await spend(3);
    await spend(3);
    expect(money().warning).toContain("past the warning at 75%");
  });

  it("say that a count that cannot be read starts no session", async () => {
    asKey();
    writeSpendingLimit(root, amounts);
    await spend(1);
    appendFileSync(spendingFile(root, NOW), "garbage\n");
    expect(money().today).toContain("the count cannot be read, so no session starts");
    expect(money().today).toContain(spendingFile(root, NOW));
  });

  it("say that a gateway with no amounts goes on its budget alone", () => {
    set({ signIn: "gateway", credentialFile, credentialKind: "bearer", address: ADDRESS, confirmedAddress: ADDRESS });
    expect(money().amounts).toContain("on the gateway's budget alone");
    expect(money().budget).toContain("not asked");
  });

  describe("and a gateway's budget, asked only with check", () => {
    let standIn: ModelStandIn | undefined;
    afterEach(async () => {
      await standIn?.close();
      standIn = undefined;
    });
    const gateway = async (options: StandInOptions): Promise<void> => {
      standIn = await startModelStandIn({ credential: SECRET, ...options });
      set({ signIn: "gateway", credentialFile, credentialKind: "bearer", address: standIn.address, confirmedAddress: standIn.address });
    };

    it("sends nothing without it, and reads the key's budget with it", async () => {
      await gateway({ budget: { spend: 1, max_budget: 5 } });
      writeSpendingLimit(root, amounts);
      expect(money().budget).toContain("not asked");
      expect(standIn?.received).toEqual([]);
      const checked = await modelsStatusChecked(root, workspaces, {}, NOW);
      expect(checked.spending?.budget).toBe("1.00 dollars spent of 5.00 dollars, 4.00 dollars left at the gateway");
      expect(standIn?.received.map((request) => request.path)).toEqual(["/key/info"]);
      expect(JSON.stringify(checked)).not.toContain(SECRET);
    });

    it("says when it is not known, with the reason", async () => {
      await gateway({});
      expect((await modelsStatusChecked(root, workspaces, {}, NOW)).spending?.budget).toContain("not known: ");
    });

    it("asks nothing of a key or the subscription", async () => {
      asKey();
      expect((await modelsStatusChecked(root, workspaces, {}, NOW)).spending).not.toHaveProperty("budget");
      set(undefined);
      expect(await modelsStatusChecked(root, workspaces, {}, NOW)).not.toHaveProperty("spending");
    });
  });
});

describe("the sandbox part of the status", () => {
  const bubblewrapDir = (): string => join(base, "bin-with");
  const noBubblewrapDir = (): string => join(base, "bin-without");
  const withPath = (path: string): ReturnType<typeof status> => status({ PATH: path });

  it("says a machine with bubblewrap can build the sandbox, with its version, and that the next session is sandboxed", () => {
    if (!machineCheck.available) return;
    const result = status({ PATH: process.env.PATH });
    expect(result.sandbox).toEqual({
      machine: `can build the sandbox: bubblewrap ${machineCheck.version}`,
      setting: "sandboxed, as nothing is set (session-sandbox.yaml is not there)",
      sessions: "sandboxed",
    });
    writeFileSync(join(root, "session-sandbox.yaml"), "sessions: sandboxed\n");
    expect(status({ PATH: process.env.PATH }).sandbox.setting).toBe(`sandboxed, set in ${join(root, "session-sandbox.yaml")}`);
  });

  it("says a machine without it cannot, why, and the line that installs it, and that the next session would be refused in the words of the refusal", () => {
    mkdirSync(noBubblewrapDir());
    const { sandbox, problems } = withPath(noBubblewrapDir());
    expect(sandbox.machine).toBe(`cannot build the sandbox: bubblewrap is not installed: there is no bwrap on the path. Install bubblewrap with: ${INSTALL_LINE}`);
    expect(sandbox.sessions).toBe(`would be refused: sessions run in the sandbox and this machine cannot build one: bubblewrap is not installed: there is no bwrap on the path. Install bubblewrap with: ${INSTALL_LINE}`);
    expect(problems).toEqual([]);
  });

  it("says an open setting makes the next session open, with or without bubblewrap", () => {
    writeFileSync(join(root, "session-sandbox.yaml"), "sessions: open\n");
    mkdirSync(noBubblewrapDir());
    for (const path of [noBubblewrapDir(), process.env.PATH ?? ""]) {
      const { sandbox, problems } = withPath(path);
      expect(sandbox.setting).toBe(`open, set in ${join(root, "session-sandbox.yaml")}: sessions run outside the sandbox`);
      expect(sandbox.sessions).toBe("open, outside the sandbox, by this install's setting");
      expect(problems).toEqual([]);
    }
  });

  it("lists a wrong value of the setting among the problems, never repeats the value, and says no session would start", () => {
    writeFileSync(join(root, "session-sandbox.yaml"), "sessions: pasted-secret-like-value\n");
    const { sandbox, problems } = status({ PATH: process.env.PATH });
    expect(problems).toEqual([`${join(root, "session-sandbox.yaml")}: sessions: must be sandboxed or open`]);
    expect(sandbox.setting).toContain("wrong, so no session starts until it is mended");
    expect(sandbox.sessions).toBe("would be refused: the setting that says whether sessions run in the sandbox is wrong");
    expect(JSON.stringify(sandbox)).not.toContain("pasted-secret");
  });

  it("leaves the install as it found it", () => {
    mkdirSync(noBubblewrapDir());
    withPath(noBubblewrapDir());
    expect(existsSync(bubblewrapDir())).toBe(false);
  });
});
