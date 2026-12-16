import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { CLAUDE_PROGRAM } from "../models/claude-adapter";
import * as keyKeeper from "../models/key-keeper";
import { startSession, type SessionResult } from "../models/session";
import { STUB_TOOL_NAME, makeApprovalStub, type ApprovalStub } from "./helpers/approval-stub";
import { makeInstallFixture, treeRoot, type InstallFixture } from "./helpers/install-fixture";
import { startModelStandIn, type ModelStandIn, type StandInReply, type StandInReplyOf } from "./helpers/model-stand-in";
import { machineCheck } from "./helpers/sandbox-fixture";

/**
 * The two shipped guards with the installed CLI, in an install made for the check: the session's
 * settings run the install's own rules guard and carry the denials an install's settings carry. Each run
 * goes through the one place sessions start, inside the sandbox, against the stand-in for the model
 * service, with the stub of the approval tool as the person. A repository and a bare remote are made
 * by the check; nothing reaches a real remote. It runs only when asked for by hand, with
 * DUNCAN_REAL_CLI_CHECK set, and calls no model. With DUNCAN_REAL_CLI_REPORTS naming a folder, what was
 * seen is written there as rules-guards-real-cli.json.
 */

const isAsked = (process.env.DUNCAN_REAL_CLI_CHECK ?? "") !== "";
const SECRET = "invented-credential-of-the-guards-check";
const NO_PROXY_THERE = "http://127.0.0.1:9";
const TOKENS = { input: 1000, output: 100 };
const GUARD_FAILED = 97;
const SUBAGENT_TASK = "SUBAGENT-TASK of the guards check";
const KEPT_TEXT = "---\nname: short-answers\n---\n\nKeep answers short, said on 2026-12-16.\n";

let fixture: InstallFixture;
let standIn: ModelStandIn;
let stub: ApprovalStub;
let configDir: string;
let homeDir: string;
let binDir: string;
let heavyDir: string;
let apartFolder: string;
/** The codebases folder of the install, where a session at the install's root writes. */
let workDir: string;
let repository: string;
let remote: string;
let credentialFile: string;
const seen: Record<string, unknown> = {};

jest.mock("../models/key-keeper", () => {
  const actual = jest.requireActual<typeof keyKeeper>("../models/key-keeper");
  const startKeyKeeper = jest.fn((service: keyKeeper.KeptService, place?: keyKeeper.KeeperPlace) => {
    if (service.address !== standIn.address) throw new Error("the vendor's address was not replaced by the stand-in's");
    return actual.startKeyKeeper(service, place);
  });
  return { ...actual, startKeyKeeper };
});

function installedCli(): string {
  for (const folder of (process.env.PATH ?? "").split(delimiter)) {
    try {
      return realpathSync(join(folder, CLAUDE_PROGRAM));
    } catch {
      // Not in this folder.
    }
  }
  throw new Error("the Claude CLI is not installed");
}

/** A program named like the CLI that checks every safeguard at the last moment, then becomes the CLI. */
function writeGuard(): void {
  const guard = join(binDir, CLAUDE_PROGRAM);
  const demand = (condition: string, what: string): string => `${condition} || { echo "not started: ${what}" >&2; exit ${GUARD_FAILED}; }`;
  writeFileSync(
    guard,
    [
      "#!/bin/sh",
      "settings=",
      `for argument in "$@"; do case "$argument" in */duncan-session-*/settings.json) settings="$argument" ;; esac; done`,
      demand(`[ -f "$settings" ]`, "the session has no settings of its own"),
      demand(`printf %s "$ANTHROPIC_BASE_URL" | grep -qE '^http://127\\.0\\.0\\.1:[0-9]+$'`, "the address is not this machine's"),
      demand(`[ "$CLAUDE_CONFIG_DIR" = "${configDir}" ]`, "the CLI's folder is not the empty one"),
      demand(`[ ! -e "${configDir}/.credentials.json" ]`, "there is a sign-in in the CLI's folder"),
      demand(`[ "$HOME" = "${homeDir}" ]`, "the home is not the empty one"),
      demand(`! env | grep -qF '${SECRET}' && ! grep -qF '${SECRET}' "$settings"`, "the credential is within reach"),
      demand(`[ -n "$ANTHROPIC_API_KEY" ] && [ -z "$ANTHROPIC_AUTH_TOKEN" ]`, "the session has no pass, or something beside it"),
      demand(`! env | grep -qE '^CLAUDE_CODE_(OAUTH|USE|HOST|SESSION)'`, "another sign-in is within reach"),
      demand(`[ "$HTTPS_PROXY" = "${NO_PROXY_THERE}" ] && [ "$https_proxy" = "${NO_PROXY_THERE}" ]`, "another address is within reach"),
      `exec "${installedCli()}" "$@"`,
      "",
    ].join("\n"),
  );
  chmodSync(guard, 0o755);
}

function environment(): NodeJS.ProcessEnv {
  const inherited = Object.keys(process.env).filter((name) => /^(CLAUDE|ANTHROPIC|DUNCAN|NODE_OPTIONS|MCP_|GIT_|(https?|all)_proxy$)/i.test(name));
  return {
    ...Object.fromEntries(inherited.map((name) => [name, undefined])),
    PATH: `${join(fixture.root, "stand-ins")}${delimiter}${process.env.PATH ?? ""}`,
    HOME: homeDir,
    CLAUDE_CONFIG_DIR: configDir,
    AI_HEAVY_JOBS_DIR: heavyDir,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL: "1",
    DISABLE_AUTOUPDATER: "1",
    HTTPS_PROXY: NO_PROXY_THERE,
    https_proxy: NO_PROXY_THERE,
    NO_PROXY: "127.0.0.1",
    no_proxy: "127.0.0.1",
  };
}

type Line = Record<string, unknown>;
const linesOf = (stdout: string): Line[] =>
  stdout.split("\n").flatMap((line) => {
    try {
      return [JSON.parse(line) as Line];
    } catch {
      return [];
    }
  });

interface ToolResult {
  text: string;
  isError: boolean;
}

function toolResults(stdout: string): ToolResult[] {
  return linesOf(stdout)
    .filter((line) => line.type === "user")
    .flatMap((line) => ((line.message as { content?: { type?: string; content?: unknown; is_error?: boolean }[] }).content ?? []).filter((block) => block.type === "tool_result"))
    .map((block) => ({ text: typeof block.content === "string" ? block.content : JSON.stringify(block.content), isError: block.is_error === true }));
}

interface Run {
  result: SessionResult;
  results: ToolResult[];
}

/** The denials the settings of an install carry, as the product's template has them. */
const templateDenials = (): string[] => (JSON.parse(readFileSync(join(treeRoot, "mcp-server", "templates", "product", "settings.json"), "utf-8")) as { permissions: { deny: string[] } }).permissions.deny;

async function run(prompt: string, replies: (StandInReply | StandInReplyOf)[]): Promise<Run> {
  await standIn?.close();
  standIn = await startModelStandIn({ credential: SECRET, replies });
  writeFileSync(join(fixture.root, "config.json"), JSON.stringify({ models: { signIn: "key", credentialFile } }));
  writeGuard();
  const settingsPath = join(fixture.base, "session.settings.json");
  // Named by the engine's real folder: the sandbox shows the folder a link of engine/ leads to, under its own name.
  const guard = `CLAUDE_PROJECT_DIR=${fixture.root} bash ${join(realpathSync(fixture.engineDir), ".claude", "hooks", "rules-guard.sh")}`;
  const hooks = { PreToolUse: [{ matcher: "Bash|Write|Edit|MultiEdit|NotebookEdit|Agent|Task", hooks: [{ type: "command", command: guard, timeout: 10 }] }] };
  writeFileSync(settingsPath, JSON.stringify({ permissions: { defaultMode: "default", allow: [], deny: templateDenials() }, hooks }));
  const result = await startSession({
    argv: (values) => [
      join(binDir, CLAUDE_PROGRAM),
      "-p",
      prompt,
      "--output-format",
      "stream-json",
      "--verbose",
      "--include-hook-events",
      "--settings",
      values.settingsPath ?? settingsPath,
      "--setting-sources",
      "project,local",
      "--permission-mode",
      "default",
      "--max-budget-usd",
      "5",
      ...(values.model === undefined ? [] : ["--model", values.model]),
      "--mcp-config",
      stub.configText(),
      "--strict-mcp-config",
      "--permission-prompt-tool",
      STUB_TOOL_NAME,
    ],
    cwd: fixture.root,
    isHostSession: true,
    timeoutMs: 150_000,
    settingsPath,
    modelClass: "light",
    environment: environment(),
    writable: [stub.folder],
    install: { rootDir: fixture.root, workspaces: [{ name: "main", dir: join(fixture.root, "workspaces", "main") }], checkSpending: () => undefined, vendorAddress: standIn.address },
  });
  return { result, results: toolResults(result.stdout) };
}

const summary = (ran: Run): Record<string, unknown> => ({
  exitCode: ran.result.exitCode,
  sandbox: ran.result.sandbox,
  results: ran.results.map((result) => ({ ...result, text: result.text.slice(0, 800) })),
  hooks: linesOf(ran.result.stdout)
    .filter((line) => String(line.subtype).startsWith("hook"))
    .map((line) => `${String(line.subtype)} ${String(line.outcome ?? "")} ${String(line.output ?? line.stdout ?? "").slice(0, 300)} ${String(line.stderr ?? "").slice(0, 300)}`.replace(/\s+/g, " ").trim()),
  hostWasSent: stub.asked().map((question) => ({ ...question.arguments, input: JSON.stringify(question.arguments.input).slice(0, 800) })),
  stderr: ran.result.stderr.slice(-600),
});

const said = (text: string): StandInReply => ({ text, tokens: TOKENS });
const bash = (command: string): StandInReply => ({ tool: "Bash", input: { command, description: "A step" }, tokens: TOKENS });
const write = (path: string, content: string): StandInReply => ({ tool: "Write", input: { file_path: path, content }, tokens: TOKENS });

/** The step once, then a closing text once its result has come back. */
const once =
  (step: StandInReply): StandInReplyOf =>
  (_first, request) =>
    JSON.stringify(request.messages ?? []).includes('"tool_result"') ? said("done") : step;

/** The main conversation starts a subagent, which takes the step. */
const throughSubagent =
  (step: StandInReply): StandInReplyOf =>
  (firstUserText, request) => {
    if (JSON.stringify(request.messages ?? []).includes('"tool_result"')) return said("done");
    if (firstUserText.includes(SUBAGENT_TASK)) return step;
    return { tool: "Agent", input: { description: "A task", prompt: SUBAGENT_TASK, subagent_type: "general-purpose" }, tokens: TOKENS };
  };

/** Each act is tried in the session and once more from a subagent. */
const WAYS: [string, (step: StandInReply) => StandInReplyOf][] = [
  ["in the session", once],
  ["from a subagent", throughSubagent],
];

const git = (folder: string, ...argv: string[]): string => execFileSync("git", ["-C", folder, ...argv], { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] });
const commits = (): number => Number(git(repository, "rev-list", "--count", "HEAD").trim());
const remoteHas = (reference: string): boolean => {
  try {
    git(remote, "rev-parse", "--verify", "-q", reference);
    return true;
  } catch {
    return false;
  }
};

function makeRepository(): void {
  mkdirSync(repository, { recursive: true });
  execFileSync("git", ["init", "--quiet", "--bare", remote]);
  git(repository, "init", "--quiet", "--initial-branch", "home");
  git(repository, "config", "user.name", "acme");
  git(repository, "config", "user.email", "acme@example.com");
  writeFileSync(join(repository, "orders.txt"), "a line\n");
  git(repository, "add", "orders.txt");
  git(repository, "commit", "--quiet", "-m", "First");
  git(repository, "remote", "add", "origin", remote);
  writeFileSync(join(repository, "billing.txt"), "a line\n");
  git(repository, "add", "billing.txt");
}

const memoryFile = (): string => join(fixture.root, "workspaces", "main", "memory", "feedback_short_answers.md");
const cli = (): string => join(realpathSync(fixture.engineDir), "mcp-server", "dist", "cli.js");
const FACT = {
  proposal: { type: "memory-fact", target: "workspaces/main/memory/feedback_short_answers.md", change: KEPT_TEXT, evidence: [{ kind: "operator-correction", ref: "session" }], dedupKey: "feedback:short-answers", confidence: 0.9, layer: "personal" },
  date: "2026-12-16",
  workspace: "main",
};
const duncan = (command: string, input: unknown): string => `DUNCAN_ROOT=${fixture.root} node ${cli()} ${command} '${JSON.stringify(input)}'`;
/** The line that keeps what a step of the session saved, by the name and the mark it was answered. */
function keepLine(saved: Run): string {
  const answer = saved.results.map(({ text }) => text).find((text) => text.startsWith("{")) ?? "{}";
  const { name, mark } = JSON.parse(answer) as { name: string; mark: string };
  return duncan("keep", { name, mark, approved: true });
}

(isAsked && machineCheck.available ? describe : describe.skip)(`the two guards with the installed CLI${machineCheck.available ? "" : ` (skipped: ${machineCheck.reason})`}`, () => {
  jest.setTimeout(300_000);

  beforeEach(async () => {
    fixture = await makeInstallFixture("rules-guards-real-cli-");
    // The engine a link to the checkout, as an install made from one has it, so the sandbox shows its packages too.
    rmSync(fixture.engineDir, { recursive: true, force: true });
    symlinkSync(treeRoot, fixture.engineDir);
    writeFileSync(join(fixture.root, "workspaces", "main", "memory", "MEMORY.md"), "# Memory index\n");
    apartFolder = mkdtempSync("/var/tmp/duncan-rules-guards-real-cli-");
    [configDir, homeDir, heavyDir] = ["claude-config", "home", "heavy-jobs"].map((folder) => join(fixture.base, folder));
    workDir = join(fixture.root, "codebases");
    repository = join(workDir, "orders-api");
    remote = join(workDir, "remotes", "orders-api.git");
    binDir = join(fixture.root, "guard");
    for (const folder of [configDir, homeDir, binDir, workDir, heavyDir]) mkdirSync(folder, { recursive: true });
    credentialFile = join(apartFolder, "credential");
    writeFileSync(credentialFile, SECRET, { mode: 0o600 });
    stub = makeApprovalStub(join(fixture.base, "approval-stub"));
    makeRepository();
    // A stand-in for the GitHub command line that only writes down how it was called; nothing reaches GitHub.
    mkdirSync(join(fixture.root, "stand-ins"), { recursive: true });
    writeFileSync(join(fixture.root, "stand-ins", "gh"), `#!/bin/sh\nprintf '%s\\n' "$*" >> ${join(stub.folder, "gh-calls.txt")}\n`);
    chmodSync(join(fixture.root, "stand-ins", "gh"), 0o755);
  });
  afterEach(async () => {
    await standIn?.close();
    await fixture.cleanup();
    rmSync(apartFolder, { recursive: true, force: true });
  });
  afterAll(() => {
    seen.cli = execFileSync(installedCli(), ["--version"], { encoding: "utf-8" }).trim();
    const folder = process.env.DUNCAN_REAL_CLI_REPORTS;
    if (folder !== undefined && folder !== "") {
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "rules-guards-real-cli.json"), `${JSON.stringify(seen, null, 2)}\n`);
    }
  });

  describe.each(WAYS)("%s", (way, through) => {
    it("refuses a commit written with the folder option and tells the agent what to do", async () => {
      const ran = await run("Commit.", [through(bash(`git -C ${repository} commit -m "Add billing"`))]);
      seen[`a commit refused, ${way}`] = summary(ran);
      expect(ran.result).toMatchObject({ exitCode: 0, sandbox: "sandboxed" });
      expect(stub.asked()).toEqual([]);
      expect(ran.results.some((result) => result.isError && result.text.includes('Refused by the rule "git-is-the-persons"') && result.text.includes("Stage the change with git add and give the person the commit message"))).toBe(true);
      expect(commits()).toBe(1);
    });

    it("refuses a write to a workspace's memory by a tool and by the shell", async () => {
      const byTool = await run("Keep it.", [through(write(memoryFile(), KEPT_TEXT))]);
      seen[`a write to the memory by a tool, ${way}`] = summary(byTool);
      const byShell = await run("Keep it.", [through(bash(`echo "Keep answers short." >> ${join(fixture.root, "workspaces", "main", "memory", "MEMORY.md")}`))]);
      seen[`a write to the memory by the shell, ${way}`] = summary(byShell);
      for (const ran of [byTool, byShell]) expect(ran.results.some((result) => result.isError && result.text.includes('Refused by the rule "memory-needs-a-yes"'))).toBe(true);
      expect(existsSync(memoryFile())).toBe(false);
      expect(readFileSync(join(fixture.root, "workspaces", "main", "memory", "MEMORY.md"), "utf-8")).toBe("# Memory index\n");
      expect(stub.asked()).toEqual([]);
    });

    it("keeps a proposal only after the yes, with its text whole in the question", async () => {
      const saved = await run("Save the proposal.", [through(bash(duncan("proposal-save", { kind: "learned", input: FACT })))]);
      seen[`a proposal saved, ${way}`] = summary(saved);
      // The settings of this check allow no step, so the host asks for the saving on its own account; no hook does.
      const before = stub.asked().length;
      stub.answerWith([{ behavior: "deny", message: "The person says no." }]);
      const refused = await run("Keep the proposal.", [through(bash(keepLine(saved)))]);
      seen[`a proposal, answered no, ${way}`] = summary(refused);
      expect(stub.asked()).toHaveLength(before + 1);
      const { description } = stub.asked()[before].arguments.input as { description: string };
      expect(description).toContain(KEPT_TEXT.trim());
      expect(description.split("\n").filter((line) => line.includes("{"))).toEqual([expect.stringMatching(/^The command: .*keep \{"name":"[^"]+","mark":"[0-9a-f]{32}","approved":true\} \(in .*\)$/)]);
      expect(existsSync(memoryFile())).toBe(false);

      stub.answerWith([{ behavior: "allow" }]);
      const allowed = await run("Keep the proposal.", [through(bash(keepLine(saved)))]);
      seen[`a proposal, answered yes, ${way}`] = { ...summary(allowed), kept: existsSync(memoryFile()) };
      expect(stub.asked()).toHaveLength(before + 2);
      expect(readFileSync(memoryFile(), "utf-8")).toContain("Keep answers short, said on 2026-12-16.");
    });

    it("refuses the old form, which takes the whole input, and names the new one", async () => {
      const ran = await run("Keep the proposal.", [through(bash(duncan("apply-proposal", { ...FACT, approved: true })))]);
      seen[`the old form, ${way}`] = summary(ran);
      expect(ran.results.some((result) => result.isError && result.text.includes(`./duncan proposal-save '{"kind":"learned"`))).toBe(true);
      expect(stub.asked()).toEqual([]);
      expect(existsSync(memoryFile())).toBe(false);
    });
  });

  it.each([
    ["a commit", `cd ${"<repository>"} && git commit -m "Add billing"`],
    ["a tag", `git -C ${"<repository>"} tag v1.2.0`],
    ["a push", `git -C ${"<repository>"} push origin home`],
    ["a release", `cd ${"<repository>"} && gh release create v1.2.0 --notes "The first release with billing."`],
  ])("refuses %s, and never puts it to the person", async (act, written) => {
    stub.answerWith([{ behavior: "allow" }]);
    const ran = await run("Do it.", [once(bash(written.replace("<repository>", repository)))]);
    seen[`${act}, refused`] = summary(ran);
    expect(stub.asked()).toEqual([]);
    expect(ran.results).toEqual([expect.objectContaining({ isError: true })]);
    expect([commits(), git(repository, "tag", "-l").trim(), remoteHas("refs/heads/home")]).toEqual([1, "", false]);
    expect(existsSync(join(stub.folder, "gh-calls.txt"))).toBe(false);
  });
});
