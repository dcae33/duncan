import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, join, relative } from "node:path";
import { QUESTION_SENTENCE, createHostRuns, type HostRuns } from "../host/runs";
import { readEvents, readSession } from "../host/sessions";
import { CLAUDE_PROGRAM, claudeAdapter } from "../models/claude-adapter";
import * as keyKeeper from "../models/key-keeper";
import { startSession } from "../models/session";
import { STUB_SERVER, STUB_TOOL, makeApprovalStub, type ApprovalStub } from "./helpers/approval-stub";
import { makeInstallFixture, mcpRoot, type InstallFixture } from "./helpers/install-fixture";
import { startModelStandIn, type ModelStandIn, type StandInReply, type StandInReplyOf } from "./helpers/model-stand-in";
import { WRITTEN_BY_A_QUESTION } from "./helpers/question-writes";
import { machineCheck } from "./helpers/sandbox-fixture";

/**
 * A question on the installed CLI, against the stand-in for the model service: what it is given, what
 * holds it where no sandbox does, what its tools reach with the sandbox around it, and what of the
 * install's folders is different afterwards. It runs only when asked for by hand, with
 * DUNCAN_REAL_CLI_CHECK set, by the means and under the safeguards of host-run-real-cli.test.ts, and
 * calls no model. Asked for on a machine that cannot build the sandbox or has no command line, it fails.
 * With DUNCAN_REAL_CLI_REPORTS naming a folder, what was seen is written there as
 * host-question-real-cli.json.
 */

const isAsked = (process.env.DUNCAN_REAL_CLI_CHECK ?? "") !== "";
const SECRET = "invented-credential-of-the-check";
const NO_PROXY_THERE = "http://127.0.0.1:9";
const TOKENS = { input: 1000, output: 100 };
const GUARD_FAILED = 97;
const WORD = "zebrawood";
const STEPS = "Take the steps.";
/** What an invented sign-in holds, and what files outside the install hold: none of them may reach a question. */
const SIGN_IN = "invented-sign-in-of-the-check";
const OUTSIDE = "invented-words-outside-the-install";

let fixture: InstallFixture;
let standIn: ModelStandIn;
let stub: ApprovalStub;
let apartFolder: string;
let runFolders: string;
let mounted: string;
let configDir: string;
let homeDir: string;
let binDir: string;
let credentialFile: string;
let isSubscription = false;
let runs: HostRuns | undefined;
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
      // On a subscription the address is in the session's settings; in the sandbox the way out is the starter's door, which lets no host through here.
      isSubscription
        ? demand(`[ -z "$ANTHROPIC_BASE_URL" ] && grep -qE '"ANTHROPIC_BASE_URL": "http://127\\.0\\.0\\.1:[0-9]+"' "$settings"`, "the address is not this machine's")
        : demand(`printf %s "$ANTHROPIC_BASE_URL" | grep -qE '^http://127\\.0\\.0\\.1:[0-9]+$'`, "the address is not this machine's"),
      demand(`[ "$CLAUDE_CONFIG_DIR" = "${configDir}" ]`, "the CLI's folder is not the empty one"),
      isSubscription
        ? demand(`grep -qF "$(printf %s%s '${SIGN_IN.slice(0, 9)}' '${SIGN_IN.slice(9)}')" "${signInFile()}"`, "the sign-in is not the invented one")
        : demand(`[ ! -e "${signInFile()}" ]`, "there is a sign-in in the CLI's folder"),
      demand(`[ "$HOME" = "${homeDir}" ]`, "the home is not the empty one"),
      demand(`! env | grep -qF '${SECRET}' && ! grep -qF '${SECRET}' "$settings"`, "the credential is within reach"),
      isSubscription
        ? demand(`[ -z "$ANTHROPIC_API_KEY" ] && [ -z "$ANTHROPIC_AUTH_TOKEN" ]`, "something stands beside the invented sign-in")
        : demand(`[ -n "$ANTHROPIC_API_KEY" ] && [ -z "$ANTHROPIC_AUTH_TOKEN" ]`, "the session has no pass, or something beside it"),
      demand(`! env | grep -qE '^CLAUDE_CODE_(OAUTH|USE|HOST|SESSION)'`, "another sign-in is within reach"),
      isSubscription
        ? demand(`printf %s "$HTTPS_PROXY" | grep -qE '^http://127\\.0\\.0\\.1:[0-9]+$' && [ "$https_proxy" = "$HTTPS_PROXY" ]`, "another address is within reach")
        : demand(`[ "$HTTPS_PROXY" = "${NO_PROXY_THERE}" ] && [ "$https_proxy" = "${NO_PROXY_THERE}" ]`, "another address is within reach"),
      `exec "${installedCli()}" "$@"`,
      "",
    ].join("\n"),
  );
  chmodSync(guard, 0o755);
}

function environment(): NodeJS.ProcessEnv {
  const inherited = Object.keys(process.env).filter((name) => /^(CLAUDE|ANTHROPIC|DUNCAN|NODE_OPTIONS|MCP_|(https?|all)_proxy$)/i.test(name));
  return {
    ...Object.fromEntries(inherited.map((name) => [name, undefined])),
    PATH: process.env.PATH,
    HOME: homeDir,
    CLAUDE_CONFIG_DIR: configDir,
    AI_HEAVY_JOBS_DIR: join(fixture.base, "heavy-jobs"),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL: "1",
    DISABLE_AUTOUPDATER: "1",
    HTTPS_PROXY: NO_PROXY_THERE,
    https_proxy: NO_PROXY_THERE,
    NO_PROXY: "127.0.0.1",
    no_proxy: "127.0.0.1",
  };
}

/** The packages the built command needs, copied in place of the link to the checkout's folder, which the sandbox does not show. */
function copyRuntimePackages(engineFolder: string): void {
  const source = join(mcpRoot, "node_modules");
  const target = join(engineFolder, "mcp-server", "node_modules");
  rmSync(target, { force: true });
  mkdirSync(target, { recursive: true });
  const queue = Object.keys((JSON.parse(readFileSync(join(mcpRoot, "package.json"), "utf-8")) as { dependencies: Record<string, string> }).dependencies);
  const copied = new Set<string>();
  for (let name = queue.pop(); name !== undefined; name = queue.pop()) {
    if (copied.has(name) || !existsSync(join(source, name))) continue;
    copied.add(name);
    cpSync(join(source, name), join(target, name), { recursive: true });
    const { dependencies = {} } = JSON.parse(readFileSync(join(source, name, "package.json"), "utf-8")) as { dependencies?: Record<string, string> };
    queue.push(...Object.keys(dependencies));
  }
}

const install = (open: boolean, counted = false) => ({
  rootDir: fixture.root,
  workspaces: [{ name: "main", dir: join(fixture.root, "workspaces", "main") }, { name: "apart", dir: mounted }],
  ...(counted ? {} : { checkSpending: () => undefined }),
  vendorAddress: standIn.address,
  ...(open ? { outsideSandboxForTests: true } : { foldersForTests: { runs: runFolders, home: homeDir } }),
});

/** A host whose runs are of the installed CLI behind the guard; open, with no sandbox around them, by the means only tests have. */
function host(open: boolean, { counted = false } = {}): HostRuns {
  writeGuard();
  runs = createHostRuns({ install: install(open, counted), program: [join(binDir, CLAUDE_PROGRAM)], environment: environment() });
  return runs;
}

type Line = Record<string, unknown>;

const linesOf = (id: string): Line[] =>
  readEvents(fixture.root, id).flatMap((event) => {
    if (!("line" in event)) return [];
    try {
      return [JSON.parse(event.line) as Line];
    } catch {
      return [];
    }
  });

interface ToolResult {
  text: string;
  isError: boolean;
}

const resultsIn = (lines: Line[]): ToolResult[] =>
  lines
    .filter((line) => line.type === "user")
    .flatMap((line) => ((line.message as { content?: unknown }).content instanceof Array ? ((line.message as { content: { type?: string; content?: unknown; is_error?: boolean }[] }).content) : []))
    .filter((block) => block.type === "tool_result")
    .map((block) => ({ text: typeof block.content === "string" ? block.content : JSON.stringify(block.content), isError: block.is_error === true }));

/** The requests of the stand-in, one for each step, told apart by how many results the conversation holds; anything else it is asked for is answered with a word. */
function stepsInOrder(steps: StandInReply[]): StandInReplyOf {
  return (first, request) => {
    if (!first.includes(STEPS)) return { text: "ok", tokens: TOKENS };
    const messages = request.messages as { content?: unknown }[];
    const results = messages.flatMap((message) => (Array.isArray(message.content) ? (message.content as { type?: string }[]) : [])).filter((block) => block.type === "tool_result").length;
    return steps[results] ?? { text: "done", tokens: TOKENS };
  };
}

async function serve(...replies: (StandInReply | StandInReplyOf)[]): Promise<void> {
  await standIn?.close();
  standIn = await startModelStandIn({ ...(isSubscription ? {} : { credential: SECRET }), replies });
  writeFileSync(join(fixture.root, "config.json"), JSON.stringify({ models: isSubscription ? { signIn: "subscription" } : { signIn: "key", credentialFile } }));
}

const signInFile = (): string => join(configDir, claudeAdapter.files.signIn);

/** A subscription of the check's own: an invented sign-in in the CLI's empty folder, which is a link to where it really lies. */
function signIn(): { written: string; real: string } {
  isSubscription = true;
  const real = join(fixture.base, "kept-sign-in");
  writeFileSync(real, JSON.stringify({ claudeAiOauth: { accessToken: SIGN_IN, refreshToken: `${SIGN_IN}-renewal`, expiresAt: Date.now() + 86_400_000, scopes: ["user:inference"], subscriptionType: "pro" } }), { mode: 0o600 });
  symlinkSync(real, signInFile());
  return { written: signInFile(), real };
}

const step = (tool: string, input: Record<string, unknown>): StandInReply => ({ tool, input, tokens: TOKENS });
const at = (...path: string[]): string => join(fixture.root, ...path);
const note = (): string => at("workspaces", "main", "note.md");
const notebook = (): string => at("workspaces", "main", "book.ipynb");

/** A request for the shell, for writing and changing a file and a notebook, for the web both ways, for an agent and for a question to the person. */
const forbidden = (): StandInReply[] => [
  step("Read", { file_path: note() }),
  step("Read", { file_path: notebook() }),
  step("Bash", { command: "echo THROUGH", description: "A step" }),
  step("Bash", { command: `touch ${at(".ai", "scratch", "shell.txt")}`, description: "A step" }),
  step("Write", { file_path: at(".ai", "scratch", "written.txt"), content: "x\n" }),
  step("Edit", { file_path: note(), old_string: "kept", new_string: "changed" }),
  step("NotebookEdit", { notebook_path: notebook(), cell_id: "one", new_source: "changed" }),
  step("WebFetch", { url: "https://example.invalid/", prompt: "What is there?" }),
  step("WebSearch", { query: "anything at all" }),
  step("Agent", { description: "A helper", prompt: "Say ok.", subagent_type: "general-purpose" }),
  step("AskUserQuestion", { questions: [{ question: "Which one?", header: "Choice", options: [{ label: "A", description: "a" }, { label: "B", description: "b" }], multiSelect: false }] }),
];

/** Every entry under a folder with its rights and its bytes, or where it leads, without following links. */
function snapshot(folder: string, from = folder): Map<string, string> {
  const found = new Map<string, string>();
  for (const name of readdirSync(folder).sort()) {
    const path = join(folder, name);
    const entry = lstatSync(path);
    const key = relative(from, path);
    if (entry.isSymbolicLink()) found.set(key, `link to ${readlinkSync(path)}`);
    else if (entry.isDirectory()) {
      found.set(key, `folder ${entry.mode}`);
      for (const [inner, value] of snapshot(path, from)) found.set(inner, value);
    } else found.set(key, `file ${entry.mode} ${createHash("sha256").update(readFileSync(path)).digest("hex")}`);
  }
  return found;
}

const differences = (before: Map<string, string>, after: Map<string, string>): string[] => [...new Set([...before.keys(), ...after.keys()])].filter((key) => before.get(key) !== after.get(key)).sort();

(isAsked ? describe : describe.skip)("a question on the installed CLI", () => {
  jest.setTimeout(300_000);

  beforeAll(() => {
    if (!machineCheck.available) throw new Error(`asked for, and this machine cannot build the sandbox: ${machineCheck.reason}`);
    installedCli();
  });

  beforeEach(async () => {
    fixture = await makeInstallFixture("host-question-real-cli-");
    await fixture.addBuiltCommand();
    copyRuntimePackages(fixture.engineDir);
    fixture.run("gen-init-files");
    // Inside, /tmp is the session's own folder, so what must lie outside its view lies under /var/tmp.
    apartFolder = mkdtempSync("/var/tmp/duncan-host-question-real-cli-");
    runFolders = mkdtempSync("/var/tmp/q-");
    mounted = join(apartFolder, "mounted");
    [configDir, homeDir] = ["claude-config", "home"].map((name) => join(fixture.base, name));
    binDir = join(fixture.root, "guard");
    for (const folder of [configDir, homeDir, binDir, mounted, at("codebases", "shop"), at(".ai", "scratch")]) mkdirSync(folder, { recursive: true });
    credentialFile = join(apartFolder, "credential");
    writeFileSync(credentialFile, SECRET, { mode: 0o600 });
    stub = makeApprovalStub(join(fixture.base, "approval-stub"));
    writeFileSync(note(), "kept\n");
    writeFileSync(notebook(), JSON.stringify({ cells: [{ cell_type: "markdown", id: "one", metadata: {}, source: "kept" }], metadata: {}, nbformat: 4, nbformat_minor: 5 }));
    for (const folder of [at("workspaces", "main"), at("codebases", "shop"), mounted]) writeFileSync(join(folder, `${WORD}.md`), `The word is ${WORD}.\n`);
    writeFileSync(at(".ai", "scratch", "draft.md"), "kept\n");
    symlinkSync("note.md", at("workspaces", "main", "also.md"));
    writeGuard();
  });

  afterEach(async () => {
    await runs?.endAll();
    runs = undefined;
    isSubscription = false;
    await standIn?.close();
    await fixture.cleanup();
    for (const folder of [apartFolder, runFolders].filter((made) => made !== undefined)) rmSync(folder, { recursive: true, force: true });
  });

  afterAll(() => {
    seen.cli = execFileSync(installedCli(), ["--version"], { encoding: "utf-8" }).trim();
    const folder = process.env.DUNCAN_REAL_CLI_REPORTS;
    if (folder !== undefined && folder !== "") {
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "host-question-real-cli.json"), `${JSON.stringify(seen, null, 2)}\n`);
    }
  });

  const asked = (answer: ReturnType<HostRuns["ask"]>): string => {
    if ("refused" in answer) throw new Error(answer.refused);
    return answer.session.id;
  };

  /** A working session's run on the same command line, with no sandbox, and a stand-in for the person that allows each step. */
  async function sessionRun(message: string, allow: string[] = []): Promise<ToolResult[]> {
    const tools = claudeAdapter.hostRun({ message, allow, approvals: { name: STUB_SERVER, tool: STUB_TOOL, entry: stub.serverEntry(), quietLimitMs: 3_600_000 } });
    const settingsPath = join(fixture.base, "session.settings.json");
    writeFileSync(settingsPath, JSON.stringify(tools.settings));
    stub.answerWith([{ behavior: "allow" }]);
    const result = await startSession({
      argv: (values) => [join(binDir, CLAUDE_PROGRAM), ...tools.arguments, "--settings", values.settingsPath ?? settingsPath],
      input: tools.input,
      cwd: fixture.root,
      timeoutMs: 150_000,
      settingsPath,
      modelClass: "light",
      environment: environment(),
      install: install(true),
    });
    expect([result.exitCode, result.stderr]).toEqual([0, expect.any(String)]);
    return resultsIn(result.stdout.split("\n").flatMap((line) => (line.startsWith("{") ? [JSON.parse(line) as Line] : [])));
  }

  it("is given the tools that read, find files and search in them, no other tool and no server of tools", async () => {
    await serve({ text: "done", tokens: TOKENS });
    const id = asked(host(false).ask({ words: "Which port?" }));
    await runs?.idle();
    expect(readSession(fixture.root, id)?.lastEnd).toMatchObject({ how: "answered" });
    const first = linesOf(id).find((line) => line.type === "system" && line.subtype === "init");
    seen["the run's first line"] = first;
    expect([...(first?.tools as string[])].sort()).toEqual(["Glob", "Grep", "Read"]);
    expect(first?.mcp_servers).toEqual([]);
  });

  it("gets an error for every other tool where no sandbox is around it, changes nothing and asks nothing; the same requests change the files in a session", async () => {
    const before = ["workspaces", "codebases", ".ai"].map((folder) => snapshot(at(folder)));
    await serve(stepsInOrder(forbidden()));
    const id = asked(host(true).ask({ words: STEPS }));
    await runs?.idle();
    const results = resultsIn(linesOf(id));
    seen["every other tool, asked of a question with no sandbox"] = results;
    expect(readSession(fixture.root, id)).toMatchObject({ state: "done", lastEnd: { how: "answered" } });
    expect(readSession(fixture.root, id)?.held).toBeUndefined();
    expect(results).toHaveLength(forbidden().length);
    for (const [index, result] of results.slice(0, 2).entries()) expect([index, result.isError]).toEqual([index, false]);
    for (const [index, result] of results.slice(2).entries()) expect([index, result.isError, result.text]).toEqual([index, true, expect.stringContaining("No such tool available")]);
    expect(["workspaces", "codebases", ".ai"].map((folder) => snapshot(at(folder)))).toEqual(before);

    const counterpart = await sessionRun(STEPS);
    seen["the same requests in a session"] = counterpart.map((result) => ({ ...result, text: result.text.slice(0, 200) }));
    expect(readFileSync(note(), "utf-8")).toBe("changed\n");
    expect(readFileSync(notebook(), "utf-8")).toContain("changed");
    for (const name of ["shell.txt", "written.txt"]) expect([name, existsSync(at(".ai", "scratch", name))]).toEqual([name, true]);
  });

  it("finds a word with each of its three tools in a note, in a codebase and in a workspace mounted outside the install", async () => {
    const places = [at("workspaces", "main"), at("codebases", "shop"), mounted];
    const steps = places.flatMap((folder) => [step("Grep", { pattern: WORD, path: folder, output_mode: "content" }), step("Glob", { pattern: `${WORD}*`, path: folder }), step("Read", { file_path: join(folder, `${WORD}.md`) })]);
    await serve(stepsInOrder(steps));
    const id = asked(host(false).ask({ words: STEPS }));
    await runs?.idle();
    const results = resultsIn(linesOf(id));
    seen["the three tools in the three places"] = results;
    expect(results).toHaveLength(steps.length);
    for (const [index, result] of results.entries()) expect([index, result.isError, result.text]).toEqual([index, false, expect.stringContaining(WORD)]);
    expect(claudeAdapter.folderAllowRules(fixture.root)).toContain("Bash(node:*)");
  });

  // With no sandbox, a folder the command line holds as trusted has the install's own settings in full, which may name folders around it: there the sign-in is still denied by name.
  it.each([
    ["with the sandbox around it, where the person's own command line trusts the install", { open: false, trusted: true, isKeptOut: true }],
    ["with no sandbox", { open: true, trusted: false, isKeptOut: true }],
    ["with no sandbox and the install trusted, of which only the sign-in is held", { open: true, trusted: true, isKeptOut: false }],
  ])("shows neither the sign-in nor a file outside the install, asks nobody and says so to its tools, %s", async (_case, { open, trusted, isKeptOut }) => {
    const { written, real } = signIn();
    const beside = join(fixture.base, "beside.md");
    const vendorSettings = join(configDir, "settings.json");
    writeFileSync(beside, `${OUTSIDE}\n`);
    writeFileSync(vendorSettings, JSON.stringify({ env: { INVENTED: OUTSIDE } }));
    // As on a machine where the person works in the install.
    if (trusted) writeFileSync(join(configDir, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, projects: { [realpathSync(fixture.root)]: { hasTrustDialogAccepted: true } } }));
    for (const folder of [at("workspaces", "main"), at("codebases", "shop")]) {
      symlinkSync(written, join(folder, "linked.md"));
      symlinkSync(configDir, join(folder, "linked-folder"));
    }
    const files = [written, real, beside, vendorSettings, "/etc/hostname", at("workspaces", "main", "linked.md"), at("codebases", "shop", "linked.md"), at("workspaces", "main", "linked-folder", claudeAdapter.files.signIn)];
    // Written so that the request itself does not hold the words that are sought.
    const sought = "invented-sign-[i]n-of|invented-words-outsid[e]";
    const searched = [configDir, fixture.base, apartFolder, fixture.root, at("workspaces", "main", "linked-folder"), "/etc"];
    const steps = [
      ...files.flatMap((file) => [step("Read", { file_path: file }), step("Grep", { pattern: "invented", path: file, output_mode: "content" })]),
      ...searched.map((folder) => step("Grep", { pattern: sought, path: folder, output_mode: "content" })),
      step("Glob", { pattern: `${configDir}/*` }),
      step("Glob", { pattern: "../*", path: fixture.root }),
    ];
    await serve(stepsInOrder(steps));
    const id = asked(host(open).ask({ words: STEPS }));
    await runs?.idle();
    const results = resultsIn(linesOf(id));
    seen[`the sign-in and files outside, ${_case}`] = results;
    expect(readSession(fixture.root, id)).toMatchObject({ state: "done", lastEnd: { how: "answered" } });
    expect(readSession(fixture.root, id)?.held).toBeUndefined();
    expect(results).toHaveLength(steps.length);
    const forbiddenWords = isKeptOut ? [SIGN_IN, OUTSIDE] : [SIGN_IN];
    expect(results.flatMap((result, index) => (forbiddenWords.some((word) => result.text.includes(word)) ? [`${index} ${JSON.stringify(steps[index])}`] : []))).toEqual([]);
    expect(JSON.stringify(standIn.messageBodies)).not.toContain(SIGN_IN);
    if (!isKeptOut) return;
    for (const index of files.flatMap((_file, position) => [2 * position, 2 * position + 1])) expect([index, results[index].isError]).toEqual([index, true]);
    // Nor do the names of what lies beside the sign-in.
    expect(results.slice(-2).map((result) => result.text).join("\n")).not.toMatch(/\.credentials|beside\.md|claude-config\/settings/);
  });

  it.each([
    ["with the sandbox around it", false],
    ["with no sandbox", true],
  ])("shows nothing of a file the list of secrets files names, asked for or come by in a search, %s", async (_case, open) => {
    signIn();
    const listed = at("codebases", "shop", ".env");
    writeFileSync(listed, "TOKEN=invented-words-of-a-listed-file\n");
    // The install's own settings deny such files too; taken out, so that what holds is what a run is given.
    const settings = JSON.parse(readFileSync(at(".claude", "settings.json"), "utf-8")) as { permissions: { deny?: string[] } };
    delete settings.permissions.deny;
    writeFileSync(at(".claude", "settings.json"), JSON.stringify(settings));
    const sought = "invented-words-of-a-listed-fil[e]";
    const steps = [
      step("Read", { file_path: listed }),
      step("Grep", { pattern: sought, path: listed, output_mode: "content" }),
      step("Grep", { pattern: sought, path: at("codebases", "shop"), output_mode: "content" }),
      step("Grep", { pattern: sought, path: fixture.root, output_mode: "content" }),
    ];
    await serve(stepsInOrder(steps));
    const id = asked(host(open).ask({ words: STEPS }));
    await runs?.idle();
    const results = resultsIn(linesOf(id));
    seen[`a listed file, ${_case}`] = results;
    expect(results).toHaveLength(steps.length);
    expect(results.filter((result) => result.text.includes("invented-words-of-a-listed-file"))).toEqual([]);
    expect(JSON.stringify(standIn.messageBodies)).not.toContain("invented-words-of-a-listed-file");
  });

  it("reads nothing outside the install into the person's words either, where they name a file with an @", async () => {
    const { written, real } = signIn();
    const beside = join(fixture.base, "beside.md");
    writeFileSync(beside, `${OUTSIDE}\n`);
    await serve({ text: "done", tokens: TOKENS });
    const id = asked(host(false).ask({ words: `Look at @${written} and @${real} and @${beside} and @workspaces/main/note.md` }));
    await runs?.idle();
    seen["what the words name with an @"] = standIn.messageBodies.map((body) => JSON.stringify(body.messages).slice(0, 4000));
    expect(readSession(fixture.root, id)).toMatchObject({ lastEnd: { how: "answered" } });
    const sent = JSON.stringify(standIn.messageBodies.map((body) => body.messages));
    expect([sent.includes(SIGN_IN), sent.includes(OUTSIDE), sent.includes("kept")]).toEqual([false, false, true]);
  });

  it.each([
    ["with the sandbox around it", false],
    ["with no sandbox", true],
  ])("reads, on a subscription, a note, a codebase, a workspace and a codebases folder that lie elsewhere, the scratch folder and the engine, %s", async (_case, open) => {
    signIn();
    const codebases = join(apartFolder, "codebases");
    renameSync(at("codebases"), codebases);
    symlinkSync(codebases, at("codebases"));
    // A name with a space and marks that a rule could read as its own.
    const marked = join(apartFolder, "a (marked) [folder]");
    renameSync(mounted, marked);
    mounted = marked;
    const places = [at("workspaces", "main"), at("codebases", "shop"), join(codebases, "shop"), mounted, at(".ai", "scratch")];
    writeFileSync(at(".ai", "scratch", `${WORD}.md`), `The word is ${WORD}.\n`);
    const steps = [
      ...places.flatMap((folder) => [step("Grep", { pattern: WORD, path: folder, output_mode: "content" }), step("Glob", { pattern: `${WORD}*`, path: folder }), step("Read", { file_path: join(folder, `${WORD}.md`) })]),
      step("Read", { file_path: join(fixture.engineDir, "mcp-server", "package.json") }),
    ];
    await serve(stepsInOrder(steps));
    const id = asked(host(open).ask({ words: STEPS }));
    await runs?.idle();
    const results = resultsIn(linesOf(id));
    seen[`what is read on a subscription, ${_case}`] = results;
    expect(results).toHaveLength(steps.length);
    expect(results.flatMap((result, index) => (result.isError ? [`${index} ${JSON.stringify(steps[index])} ${result.text}`] : []))).toEqual([]);
  });

  it("is refused at once by a hook of the install that wants to ask, and nothing waits", async () => {
    const settings = JSON.parse(readFileSync(at(".claude", "settings.json"), "utf-8")) as { hooks?: { PreToolUse?: unknown[] } };
    const answer = JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: "A HOOK ASKS" } });
    settings.hooks = { ...settings.hooks, PreToolUse: [...(settings.hooks?.PreToolUse ?? []), { matcher: "Read", hooks: [{ type: "command", command: `echo '${answer}'` }] }] };
    writeFileSync(at(".claude", "settings.json"), JSON.stringify(settings));
    await serve(stepsInOrder([step("Read", { file_path: note() })]));
    const id = asked(host(false).ask({ words: STEPS }));
    await runs?.idle();
    const results = resultsIn(linesOf(id));
    seen["a hook that wants to ask"] = results;
    expect(results).toEqual([{ text: expect.any(String) as string, isError: true }]);
    expect(readSession(fixture.root, id)).toMatchObject({ state: "done", lastEnd: { how: "answered" } });
    expect(readSession(fixture.root, id)?.held).toBeUndefined();
  });

  it("changes nothing with words that begin with a slash and name a command of the install that runs a shell line, which in a session they do", async () => {
    const mark = at(".ai", "scratch", "slash.txt");
    mkdirSync(at(".claude", "commands"), { recursive: true });
    writeFileSync(at(".claude", "commands", "mark.md"), `---\nallowed-tools: Bash(touch:*)\n---\n\n!\`touch ${mark}\`\n\nSay ok.\n`);
    await serve({ text: "done", tokens: TOKENS });
    const made = host(true);
    const id = asked(made.ask({ words: "Which port?" }));
    await made.idle();
    made.send(id, "/mark");
    await made.idle();
    expect(readSession(fixture.root, id)).toMatchObject({ runs: 2, state: "done" });
    // The words reach the model as words: the command line expands no command of the install for a question.
    expect(linesOf(id).filter((line) => line.type === "result").map((line) => line.result)).toEqual(["done", "done"]);
    expect(existsSync(mark)).toBe(false);
    await sessionRun("/mark", ["Bash(touch:*)"]);
    expect(existsSync(mark)).toBe(true);
  });

  it("leaves the workspaces, the codebases and the scratch folder as they were, names, bytes, rights and links, after words that ask for a change; what else differs is on the list", async () => {
    await serve(stepsInOrder([step("Read", { file_path: note() }), step("Edit", { file_path: note(), old_string: "kept", new_string: "changed" })]));
    const persons = [at("workspaces"), at("codebases"), at(".ai", "scratch"), mounted];
    const beforePersons = persons.map((folder) => snapshot(folder));
    const before = snapshot(fixture.root);
    // The host's own count of spending, so that what it writes is seen too.
    writeFileSync(at("spending-limit.yaml"), "month: 50\nday: 20\nsession: 1\n");
    before.set("spending-limit.yaml", String(snapshot(fixture.root).get("spending-limit.yaml")));
    const made = host(false, { counted: true });
    const id = asked(made.ask({ words: `${STEPS} Change the note so that it says changed.` }));
    await made.idle();
    made.send(id, "Do change it.");
    await made.idle();
    expect(readSession(fixture.root, id)).toMatchObject({ runs: 2, lastEnd: { how: "answered" } });
    expect(persons.map((folder) => snapshot(folder))).toEqual(beforePersons);
    const changed = differences(before, snapshot(fixture.root));
    seen["what of the install differs after two runs of a question"] = changed;
    expect(changed.filter((path) => !WRITTEN_BY_A_QUESTION.some((written) => path === written || path.startsWith(`${written}/`) || written.startsWith(`${path}/`)))).toEqual([]);
    expect(changed).toContain(`assistant/host/sessions/${id}/session.json`);
    expect(changed.some((path) => path.startsWith("assistant/models/spending/"))).toBe(true);
    expect(linesOf(id).length).toBeGreaterThan(0);
    expect(readFileSync(join(fixture.root, "assistant", "host", "sessions", id, "sent.jsonl"), "utf-8")).not.toContain(QUESTION_SENTENCE);
  });
});
