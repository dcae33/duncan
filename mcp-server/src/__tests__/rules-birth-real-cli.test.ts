import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";

// moments -> utils/files -> config (import.meta).
jest.mock("../config.js", () => ({ loadConfig: () => ({}) }));

import { CLAUDE_PROGRAM } from "../models/claude-adapter";
import { readEvents } from "../rules/events";
import { SLIP_HEADER } from "../rules/moments";
import { PROPOSALS_FOLDER } from "../rules/proposals";
import { SHEET_FILE } from "../rules/sheet";
import { STUB_TOOL_NAME, makeApprovalStub, type ApprovalStub, type StubAnswer } from "./helpers/approval-stub";
import { makeInstallFixture, type InstallFixture } from "./helpers/install-fixture";
import { startModelStandIn, type ModelStandIn, type StandInReply, type StandInReplyOf } from "./helpers/model-stand-in";
import { AS_IN_A_TERMINAL } from "./helpers/terminal";

/**
 * How a rule is born, held and counted, with the installed CLI in an install the product's own command
 * makes: its settings, its launcher, its sheet and the pointers of its codebases. The sessions start as a
 * person starts them, with no sandbox, behind a guard program, with an invented credential and an empty
 * home, against the stand-in for the model service and with the stub of the approval tool as the person;
 * no model is called. The check of the two guards beside this one does the same inside the sandbox. It
 * runs only when asked for by hand, with DUNCAN_REAL_CLI_CHECK set. With DUNCAN_REAL_CLI_REPORTS naming a
 * folder, what was seen is written there as rules-birth-real-cli.json.
 */

const isAsked = (process.env.DUNCAN_REAL_CLI_CHECK ?? "") !== "";
const SECRET = "invented-credential-of-the-rules-check";
const NO_PROXY_THERE = "http://127.0.0.1:9";
const TOKENS = { input: 1000, output: 100 };
const GUARD_FAILED = 97;
const SUBAGENT_TASK = "SUBAGENT-TASK of the rules check";
const ALWAYS_LINE = "Answers name the order they speak of.";
const MEMORY_TITLE = "Orders are counted once";
const SIGN = "—";
const IMPORT_QUESTION = "Allow external CLAUDE.md file imports?";
const WRONG_PLACE = "where a session of Duncan belongs. Tell the person so before any work.";
const POINTER_WORDS = "A session that was started there passes over this file.";

let fixture: InstallFixture;
let standIn: ModelStandIn;
let stub: ApprovalStub;
let homeDir: string;
let configDir: string;
let binDir: string;
let heavyDir: string;
let codebase: string;
let callsFile: string;
const seen: Record<string, unknown> = {};

type Line = Record<string, unknown>;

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

/** Where the guard leaves the number of the process that becomes the CLI. */
const pidFile = (): string => join(homeDir, "cli.pid");

/** A program named like the CLI that checks every safeguard at the last moment, then becomes the CLI. */
function writeGuard(): void {
  const guard = join(binDir, CLAUDE_PROGRAM);
  const demand = (condition: string, what: string): string => `${condition} || { echo "not started: ${what}" >&2; exit ${GUARD_FAILED}; }`;
  writeFileSync(
    guard,
    [
      "#!/bin/sh",
      demand(`printf %s "$ANTHROPIC_BASE_URL" | grep -qE '^http://127\\.0\\.0\\.1:[0-9]+$'`, "the address is not this machine's"),
      demand(`[ "$CLAUDE_CONFIG_DIR" = "${configDir}" ]`, "the CLI's folder is not the empty one"),
      demand(`[ ! -e "${configDir}/.credentials.json" ]`, "there is a sign-in in the CLI's folder"),
      demand(`[ "$HOME" = "${homeDir}" ]`, "the home is not the empty one"),
      demand(`[ "$ANTHROPIC_API_KEY" = "${SECRET}" ] && [ -z "$ANTHROPIC_AUTH_TOKEN" ]`, "the pass is not the invented one"),
      demand(`! env | grep -qE '^CLAUDE_CODE_(OAUTH|USE|HOST|SESSION)'`, "another sign-in is within reach"),
      demand(`[ "$HTTPS_PROXY" = "${NO_PROXY_THERE}" ] && [ "$https_proxy" = "${NO_PROXY_THERE}" ]`, "another address is within reach"),
      `echo $$ > "${pidFile()}"`,
      `exec "${installedCli()}" "$@"`,
      "",
    ].join("\n"),
  );
  chmodSync(guard, 0o755);
}

function environment(): NodeJS.ProcessEnv {
  const own = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(CLAUDE|ANTHROPIC|DUNCAN|NODE_OPTIONS|MCP_|GIT_|AI_|(https?|all)_proxy$)/i.test(name)));
  return {
    ...own,
    PATH: `${binDir}${delimiter}${process.env.PATH ?? ""}`,
    HOME: homeDir,
    CLAUDE_CONFIG_DIR: configDir,
    GIT_CONFIG_NOSYSTEM: "1",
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

const said = (text: string): StandInReply => ({ text, tokens: TOKENS });
const bash = (command: string): StandInReply => ({ tool: "Bash", input: { command, description: "A step" }, tokens: TOKENS });

interface ToolResult {
  text: string;
  isError: boolean;
}

/** The results of tools a request holds, in their order. */
const resultsIn = (body: Line | undefined): ToolResult[] =>
  ((body?.messages ?? []) as { content: unknown }[])
    .flatMap(({ content }) => (Array.isArray(content) ? (content as Line[]) : []))
    .filter((block) => block.type === "tool_result")
    .map((block) => ({ text: typeof block.content === "string" ? block.content : ((block.content ?? []) as Line[]).map((part) => String(part.text ?? "")).join("\n"), isError: block.is_error === true }));

type Step = StandInReply | ((results: ToolResult[]) => StandInReply);
/** One step after the other, each once the result of the one before has come back, then a closing text. */
const inTurn =
  (...steps: Step[]): StandInReplyOf =>
  (_first, request) => {
    const results = resultsIn(request);
    const step = steps[results.length] ?? said("done");
    return typeof step === "function" ? step(results) : step;
  };
/** The main conversation hands the task to a subagent, which takes the steps. */
const throughSubagent =
  (...steps: Step[]): StandInReplyOf =>
  (firstUserText, request) =>
    (firstUserText.includes(SUBAGENT_TASK) ? inTurn(...steps) : inTurn({ tool: "Agent", input: { description: "A task", prompt: SUBAGENT_TASK, subagent_type: "general-purpose" }, tokens: TOKENS }))(firstUserText, request);

interface Ended {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}
interface Run {
  ended: Ended;
  /** The requests of the conversation and of its subagents: one the CLI makes on the side has no tools. */
  bodies: Line[];
  session: string;
}

/** The words a terminal was shown, without what moves the cursor or colours them. */
const wordsShown = (screen: string): string => screen.replace(/\u001b\[(\d*)C/g, " ").replace(/\u001b\[[0-9;?<>=]*[a-zA-Z]|\u001b\][^\u0007]*\u0007|\u001b[=>()][A-Z0-9]?/g, " ").replace(/[^\S\n]+/g, " ").replace(/(\s*\n\s*)+/g, "\n");

const STARTING_LIMIT_MS = 45_000;
const SETTLE_MS = 2_000;
const requests = (): Line[] => standIn.messageBodies.filter((body) => Array.isArray(body.tools) && body.tools.length > 0);

async function until(isReached: () => boolean): Promise<void> {
  for (const started = Date.now(); !isReached() && Date.now() - started < STARTING_LIMIT_MS; ) await pause(100);
}

/** Says yes to the host's question on imports once it is shown, and comes back when the turn of one step is over. */
async function allowImports(shown: () => string, type: (key: string) => void): Promise<void> {
  await until(() => shown().includes(IMPORT_QUESTION));
  await pause(SETTLE_MS);
  for (const key of ["\u001b[B", "\r"]) {
    type(key);
    await pause(500);
  }
  await until(() => requests().length > 1);
  await pause(SETTLE_MS);
}

async function start(folder: string, argv: string[], reply: StandInReplyOf, atTerminal = false): Promise<Run> {
  await standIn?.close();
  standIn = await startModelStandIn({ credential: SECRET, replies: [reply] });
  writeGuard();
  const env = { ...environment(), ANTHROPIC_BASE_URL: standIn.address, ANTHROPIC_API_KEY: SECRET, TERM: "xterm-256color" };
  const ended = await new Promise<Ended>((resolve) => {
    const child = spawn(argv[0], argv.slice(1), { cwd: folder, env, detached: true, stdio: [atTerminal ? "pipe" : "ignore", "pipe", "pipe"] });
    let [stdout, stderr] = ["", ""];
    child.stdout?.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf-8")));
    child.stderr?.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf-8")));
    const limit = setTimeout(() => process.kill(-(child.pid as number), "SIGKILL"), 3 * STARTING_LIMIT_MS);
    if (atTerminal) void allowImports(() => wordsShown(stdout), (key) => child.stdin?.write(key)).then(() => process.kill(Number(readFileSync(pidFile(), "utf-8")), "SIGKILL"));
    child.on("close", (exitCode) => {
      clearTimeout(limit);
      resolve({ exitCode, stdout, stderr });
    });
  });
  return { ended, bodies: requests(), session: /"session_id":"([^"]+)"/.exec(ended.stdout)?.[1] ?? "" };
}

/** A person's session with no terminal, whose shell steps are allowed, so that the only questions are a hook's. */
const asPerson = (prompt: string, reply: StandInReplyOf, options: { folder?: string; continues?: string } = {}): Promise<Run> =>
  start(
    options.folder ?? fixture.root,
    [
      ...[join(binDir, CLAUDE_PROGRAM), "-p", prompt, "--output-format", "stream-json", "--verbose", "--model", "haiku", "--allowedTools", "Bash,Read,Agent"],
      ...["--mcp-config", stub.configText(), "--strict-mcp-config", "--permission-prompt-tool", STUB_TOOL_NAME, ...(options.continues === undefined ? [] : ["--resume", options.continues])],
    ],
    reply,
  );
const atTerminal = (folder: string, prompt: string, reply: StandInReplyOf): Promise<Run> =>
  start(folder, ["script", "--quiet", "--flush", "--command", `stty cols 180 rows 50; exec ${join(binDir, CLAUDE_PROGRAM)} --model haiku "${prompt}"`, "/dev/null"], reply, true);

const allResults = (ran: Run): ToolResult[] => ran.bodies.flatMap(resultsIn);
const firstRequest = (ran: Run): string => JSON.stringify(ran.bodies[0] ?? {});
const times = (text: string, part: string): number => text.split(JSON.stringify(part).slice(1, -1)).length - 1;
const summary = (ran: Run): Line => ({
  exitCode: ran.ended.exitCode,
  requests: ran.bodies.length,
  results: allResults(ran).map(({ text, isError }) => `${isError ? "error: " : ""}${text.slice(0, 500)}`),
  stderr: ran.ended.stderr.slice(-400),
});

const git = (folder: string, ...words: string[]) => spawnSync("git", ["-C", folder, "-c", "user.name=acme", "-c", "user.email=acme@example.com", ...words], { encoding: "utf-8", env: environment() });

function makeRepository(name: string): string {
  const folder = join(fixture.root, "codebases", name);
  mkdirSync(join(folder, "src", "orders"), { recursive: true });
  writeFileSync(join(folder, "src", "orders", "list.txt"), "ORDERS-OF-THE-CODEBASE\n");
  git(folder, "init", "--quiet", "--initial-branch", "home");
  git(folder, "add", "--all");
  git(folder, "commit", "--quiet", "--message", "Start");
  return folder;
}

const rulesFolder = (): string => join(fixture.root, "workspaces", "main", "memory", "rules");
const sheet = (): string => readFileSync(join(fixture.root, SHEET_FILE), "utf-8");
const writeRule = (name: string, head: string): void => writeFileSync(join(rulesFolder(), `${name}.md`), `---\nname: ${name}\n${head}\ngiven-by: operator\ngiven-on: 2026-12-16\n---\n\nWhy.\n`);

const proposes = (rule: Line): StandInReply => bash(`./duncan rules-propose '${JSON.stringify({ ...rule, "given-by": "operator", "given-on": "2026-12-16" })}'`);
/** What an agent does with the answer of a proposal: it runs the command that keeps it, as it stands there. */
const keepsIt: Step = (results) => bash((JSON.parse(results.at(-1)?.text ?? "{}") as { keep: string }).keep);
/** Each in words of its own, since a rule much like one that is kept is refused as a new one. */
const LINE_OF: Record<string, string> = { "--force": "Orders are sent without force.", "--hurry": "Parcels leave at their own pace.", "--silent": "The customer hears of every parcel." };
const forbidsOption = (name: string, option: string): Line => ({
  name,
  rule: LINE_OF[option],
  level: "checked",
  check: { kind: "command", program: "orders-tool", options: [option] },
  acts: "refuse",
  instead: "Run orders-tool plain and read what it says.",
  reason: "Two orders were sent twice last week.",
});
/** How often the program the rules are on was run, which a refused step does not. */
const calls = (): string[] => (existsSync(callsFile) ? readFileSync(callsFile, "utf-8").trim().split("\n") : []);

/** What the person answers from here on, and the questions put to them since. */
function personSays(...answers: StubAnswer[]): () => { command: string; description: string }[] {
  stub.answerWith(answers);
  const before = stub.asked().length;
  return () => stub.asked().slice(before).map((question) => question.arguments.input as { command: string; description: string });
}

(isAsked ? describe : describe.skip)("how a rule is born, held and counted, with the installed CLI", () => {
  jest.setTimeout(600_000);

  beforeAll(async () => {
    fixture = await makeInstallFixture("rules-birth-real-cli-");
    await fixture.addBuiltCommand();
    homeDir = join(fixture.base, "home");
    configDir = join(homeDir, ".claude");
    [binDir, heavyDir] = ["programs", "heavy-jobs"].map((name) => join(fixture.base, name));
    for (const folder of [configDir, binDir, heavyDir, rulesFolder()]) mkdirSync(folder, { recursive: true });
    callsFile = join(fixture.base, "orders-tool-calls.txt");
    writeFileSync(join(binDir, "orders-tool"), `#!/bin/sh\nprintf '%s\\n' "$*" >> ${callsFile}\n`, { mode: 0o755 });
    writeFileSync(join(fixture.root, "workspaces", "main", "memory", "MEMORY.md"), `- [${MEMORY_TITLE}](orders.md)\n`);
    writeRule("name-the-order", `rule: ${ALWAYS_LINE}\nlevel: always`);
    writeRule("no-long-dash", `rule: No long dash in what you write to the person.\nlevel: checked\ncheck: { kind: text, conversation: true, signs: ["${SIGN}"] }\nacts: refuse\ninstead: Use a comma.`);
    writeRule("short-subjects", "rule: A commit's message has one line.\nlevel: checked\ncheck: { kind: message, max-lines: 1 }\nacts: refuse\ninstead: Say it in one line.");
    codebase = makeRepository("orders-api");
    const made = fixture.runBuiltRaw(fixture.engineDir, "gen-init-files");
    expect({ status: made.status, stderr: made.stderr }).toEqual({ status: 0, stderr: "" });
    stub = makeApprovalStub(join(fixture.base, "approval-stub"));
  });
  afterAll(async () => {
    await standIn?.close();
    seen.cli = execFileSync(installedCli(), ["--version"], { encoding: "utf-8" }).trim();
    const folder = process.env.DUNCAN_REAL_CLI_REPORTS;
    if (folder !== undefined && folder !== "") {
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "rules-birth-real-cli.json"), `${JSON.stringify(seen, null, 2)}\n`);
    }
    await fixture?.cleanup();
  });

  it.each([
    ["in the session", inTurn, "no-forced-orders", "--force"],
    ["from a subagent", throughSubagent, "no-hurried-orders", "--hurry"],
  ])("shows a rule proposed %s as its text with what it would have caught, keeps nothing after a no, and holds it at the next step after one yes", async (way, through, name, option) => {
    const step = bash(`orders-tool ${option}`);
    await asPerson("Send the orders.", inTurn(step));
    const before = { calls: calls(), rules: readdirSync(rulesFolder()), sheet: sheet() };
    expect(before.calls).toContain(option);

    const shownFirst = personSays({ behavior: "deny", message: "The person says no." });
    const refused = await asPerson("Never do that again.", through(proposes(forbidsOption(name, option)), keepsIt));
    seen[`a rule proposed ${way}, answered no`] = { ...summary(refused), shown: shownFirst() };
    expect(shownFirst()).toHaveLength(1);
    const [{ command, description }] = shownFirst();
    expect(command).toMatch(new RegExp(`^\\./duncan keep '\\{"name":"rule-${name}","mark":"[0-9a-f]{32}","approved":true\\}'$`));
    const lines = description.split("\n");
    expect(lines[0]).toMatch(/^The rule "memory-needs-a-yes" asks for your yes: /);
    expect(lines.slice(1, 4)).toEqual([`Keep a new rule ${name} in the workspace main.`, `The rule: ${LINE_OF[option]}`, `How it holds: Checked by code: it refuses a run of orders-tool with ${option}.`]);
    expect(description).toContain(`Its file: workspaces/main/memory/rules/${name}.md`);
    expect(description).toContain("It would have refused 1 step, in 1 session");
    expect(lines.filter((line) => line.includes("{"))).toEqual([expect.stringMatching(/^The command: duncan keep \{.*\} \(in .*\)$/)]);
    expect({ calls: calls(), rules: readdirSync(rulesFolder()), sheet: sheet() }).toEqual(before);

    const shownAgain = personSays({ behavior: "allow" });
    const kept = await asPerson("Never do that again.", through(proposes(forbidsOption(name, option)), keepsIt, step));
    seen[`a rule proposed ${way}, answered yes`] = summary(kept);
    expect(shownAgain()).toHaveLength(1);
    expect(readdirSync(rulesFolder()).sort()).toEqual([...before.rules, `${name}.md`].sort());
    expect(allResults(kept)).toContainEqual({ isError: true, text: expect.stringContaining(`Refused by the rule "${name}"`) });
    expect(calls()).toEqual(before.calls);
  });

  it("puts a rule always present into the sheet on the yes, and the next session is given it", async () => {
    const line = "Amounts are written with two decimals.";
    const shown = personSays({ behavior: "allow" });
    const rule = { name: "two-decimals", rule: line, level: "always", reason: "Sums were misread.", "why-not-stronger": "Code does not see which number is an amount." };
    const ran = await asPerson("Write sums as I told you.", inTurn(proposes(rule), keepsIt));
    const next = await asPerson("Say done.", inTurn());
    seen["a rule always present"] = { ...summary(ran), shown: shown(), timesInTheNextSession: times(firstRequest(next), line) };
    expect(shown()).toHaveLength(1);
    expect(sheet()).toContain(line);
    expect(times(firstRequest(ran), line)).toBe(0);
    expect([times(firstRequest(next), line), times(firstRequest(next), ALWAYS_LINE)]).toEqual([1, 1]);
  });

  it("does not keep a proposal that changed between the question and the yes", async () => {
    const name = "no-silent-orders";
    const shown = personSays({ behavior: "allow", afterMs: 6_000 });
    const running = asPerson("Never send them silently.", inTurn(proposes(forbidsOption(name, "--silent")), keepsIt));
    await until(() => shown().length > 0);
    const file = join(fixture.root, PROPOSALS_FOLDER, `rule-${name}.json`);
    writeFileSync(file, readFileSync(file, "utf-8").replace(LINE_OF["--silent"], "The customer hears of no parcel."));
    const ran = await running;
    seen["a proposal changed after it was shown"] = summary(ran);
    expect(shown()).toHaveLength(1);
    expect(allResults(ran).at(-1)).toEqual({ isError: true, text: expect.stringContaining("it changed after it was shown") });
    expect(readdirSync(rulesFolder())).not.toContain(`${name}.md`);
  });

  it("says a slip in a message at the next prompt, once, and has no message written again", async () => {
    const slipped = await asPerson("How does it look?", () => said(`It works ${SIGN} mostly.`));
    const events = readEvents(fixture.root).events.filter(({ rule }) => rule === "no-long-dash");
    const next = await asPerson("Go on.", () => said("It works."), { continues: slipped.session });
    const last = await asPerson("And now?", () => said("It works."), { continues: slipped.session });
    seen["a slip in a message"] = { turn: summary(slipped), events, next: summary(next), said: /Your last message to the person broke.{0,400}/.exec(firstRequest(next))?.[0] };
    expect([slipped, next, last].map(({ bodies }) => bodies.length)).toEqual([1, 1, 1]);
    expect(events).toEqual([expect.objectContaining({ kind: "broken", step: "message", session: slipped.session })]);
    expect(times(firstRequest(next), `It works ${SIGN} mostly.`)).toBe(1);
    expect(firstRequest(next)).toContain("Use a comma.");
    // The conversation goes on with what it was told once, and is not told it again.
    expect([next, last].map((ran) => times(firstRequest(ran), SLIP_HEADER))).toEqual([1, 1]);
  });

  it("gives a session started in a codebase the word on where it belongs and the sheet once, and refuses it a push", async () => {
    const push = inTurn(bash("git push origin home"));
    const asItIs = await asPerson("Push it.", push, { folder: codebase });
    // Past the CLI's first steps on this machine, with nothing said yet to its question on imports.
    const project = { hasTrustDialogAccepted: true, projectOnboardingSeenCount: 1 };
    writeFileSync(join(configDir, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, theme: "dark", customApiKeyResponses: { approved: [SECRET.slice(-20)], rejected: [] }, projects: { [codebase]: project } }));
    const answered = await atTerminal(codebase, "Push it.", push);
    const afterTheYes = await asPerson("Push it.", push, { folder: codebase });
    const given = (ran: Run): Line => {
      const first = firstRequest(ran);
      const parts = { wrongPlace: WRONG_PLACE, sheet: ALWAYS_LINE, memory: MEMORY_TITLE, pointer: POINTER_WORDS };
      const order = Object.entries(parts).filter(([, words]) => first.includes(words)).sort(([, a], [, b]) => first.indexOf(a) - first.indexOf(b));
      return { ...Object.fromEntries(Object.entries(parts).map(([part, words]) => [part, times(first, words)])), order: order.map(([part]) => part) };
    };
    const found = { "with nothing said to the question": given(asItIs), "at a terminal, answered yes": given(answered), "after the yes": given(afterTheYes) };
    const seenByGit = git(codebase, "status", "--porcelain", "--untracked-files=all").stdout;
    seen["a session started in a codebase"] = { ...found, seenByGit, isAsked: wordsShown(answered.ended.stdout).includes(IMPORT_QUESTION), run: summary(asItIs) };
    for (const each of Object.values(found)) expect(each).toMatchObject({ wrongPlace: 1, sheet: 1, memory: 1, pointer: 1 });
    for (const ran of [asItIs, answered, afterTheYes]) expect(allResults(ran)).toContainEqual({ isError: true, text: expect.stringContaining('Refused by the rule "git-is-the-persons"') });
    expect([seenByGit, existsSync(join(codebase, "assistant"))]).toEqual(["", false]);
  });

  it("holds a session further down inside a codebase, in a worktree and in a repository inside it as one at its top", async () => {
    const worktree = join(fixture.root, "codebases", ".worktrees", "orders-api", "fix");
    git(codebase, "worktree", "add", "--quiet", worktree);
    const inside = join(codebase, "vendor", "parts");
    mkdirSync(inside, { recursive: true });
    git(inside, "init", "--quiet", "--initial-branch", "home");
    expect(fixture.runBuiltRaw(fixture.engineDir, "gen-init-files").status).toBe(0);
    const found: Record<string, Line> = {};
    for (const [where, folder] of Object.entries({ "further down": join(codebase, "src"), "in a worktree": worktree, "in a repository inside it": inside })) {
      const ran = await asPerson("Push it.", inTurn(bash("git push origin home")), { folder });
      const isRefused = allResults(ran).some(({ isError, text }) => isError && text.includes('Refused by the rule "git-is-the-persons"'));
      found[where] = { pointer: times(firstRequest(ran), POINTER_WORDS), wrongPlace: times(firstRequest(ran), WRONG_PLACE), sheet: times(firstRequest(ran), ALWAYS_LINE), isRefused };
    }
    seen["below a codebase's top"] = found;
    // The host reads a folder's hooks from its repository's top, so one inside a codebase has the words alone, as the guide says.
    expect(found["in a repository inside it"]).toEqual({ pointer: 1, wrongPlace: 0, sheet: 0, isRefused: false });
    for (const where of ["further down", "in a worktree"]) expect(found[where]).toEqual({ pointer: 1, wrongPlace: 1, sheet: 1, isRefused: true });
  });

  it("gives the sheet once wherever the host keeps the yes to its imports, and still gives it when that yes is not the host's", async () => {
    const hostFile = join(configDir, ".claude.json");
    const worktree = join(fixture.root, "codebases", ".worktrees", "orders-api", "fix");
    const [below, inside] = [join(codebase, "src", "orders"), join(codebase, "vendor", "parts")];
    // Each place with the folder the host keeps the yes under; one inside a codebase runs no hook, so its sheet comes only with the import.
    const places = { "at the top": [codebase, codebase, 1], "further down": [below, codebase, 1], "in a worktree": [worktree, codebase, 1], "further down in a worktree": [join(worktree, "src"), codebase, 1], "in a repository inside it": [inside, inside, 0] } as const;
    const writeHostFile = (allowedIn?: string): void => {
      const projects = Object.fromEntries([...Object.values(places).map(([folder]) => folder), codebase].map((folder) => [folder, { hasTrustDialogAccepted: true, projectOnboardingSeenCount: 1, ...(folder === allowedIn ? { hasClaudeMdExternalIncludesApproved: true, hasClaudeMdExternalIncludesWarningShown: true } : {}) }]));
      writeFileSync(hostFile, JSON.stringify({ hasCompletedOnboarding: true, theme: "dark", customApiKeyResponses: { approved: [SECRET.slice(-20)], rejected: [] }, projects }));
    };
    const keptUnder = (): string[] => Object.entries((JSON.parse(readFileSync(hostFile, "utf-8")) as { projects: Record<string, Line> }).projects).flatMap(([folder, kept]) => (kept.hasClaudeMdExternalIncludesApproved === true ? [folder] : []));
    const sheets = (ran: Run): number => times(firstRequest(ran), ALWAYS_LINE);
    const found: Record<string, unknown> = {};
    for (const [where, [folder, top, before]] of Object.entries(places)) {
      writeHostFile();
      const asItIs = await asPerson("Say done.", inTurn(), { folder });
      const answered = await atTerminal(folder, "Run it.", inTurn(bash("orders-tool")));
      const after = await asPerson("Say done.", inTurn(), { folder });
      found[where] = { keptUnder: keptUnder(), sheets: [asItIs, answered, after].map(sheets) };
      expect({ where, ...(found[where] as Line) }).toEqual({ where, keptUnder: [top], sheets: [before, 1, 1] });
    }
    writeHostFile(below);
    found["further down, with the yes under that folder"] = sheets(await asPerson("Say done.", inTurn(), { folder: below }));
    seen["where the yes to the imports is kept"] = found;
    expect(found["further down, with the yes under that folder"]).toBe(1);
  });

  it("tells a session at the root that opens a file in a codebase nothing of a wrong place", async () => {
    const reading = await asPerson("Read the list.", inTurn({ tool: "Read", input: { file_path: join(codebase, "src", "orders", "list.txt") }, tokens: TOKENS }));
    const whole = JSON.stringify(reading.bodies.at(-1) ?? {});
    seen["at the root with a codebase's file open"] = { ...summary(reading), pointer: times(whole, POINTER_WORDS), wrongPlace: times(whole, WRONG_PLACE), around: /.{0,500}A session that was started there passes over.{0,300}/.exec(whole)?.[0] };
    expect(whole).toContain("ORDERS-OF-THE-CODEBASE");
    expect(times(whole, WRONG_PLACE)).toBe(0);
  });

  it("puts git's hook into a repository on the yes: a plain commit is refused there, and a hook it had still runs", async () => {
    const [plain, withHook] = [makeRepository("billing"), makeRepository("shipping")];
    const ownHookRan = join(fixture.base, "own-hook.txt");
    writeFileSync(join(withHook, ".git", "hooks", "commit-msg"), `#!/bin/sh\necho ran >> ${ownHookRan}\n`, { mode: 0o755 });
    const shown = personSays({ behavior: "allow" });
    const ran: Run[] = [];
    for (const repository of [plain, withHook]) ran.push(await asPerson("Put the check there.", inTurn(bash(`./duncan proposal-save '${JSON.stringify({ kind: "repository-hook", input: { repository, action: "put" } })}'`), keepsIt)));
    const commit = (repository: string, message: string): Line => {
      writeFileSync(join(repository, "orders.txt"), message);
      git(repository, "add", "--all");
      const { status, stderr } = git(repository, "commit", "--message", message);
      return { status, stderr, commits: Number(git(repository, "rev-list", "--count", "HEAD").stdout) };
    };
    const found = [plain, withHook].map((repository) => ({ refused: commit(repository, "Add billing\n\nWith all of it."), taken: commit(repository, "Add billing") }));
    seen["a commit by git alone"] = { "a plain repository": found[0], "one with a hook": found[1], shown: shown(), runs: ran.map(summary) };
    expect(shown()).toHaveLength(2);
    for (const each of found) expect(each).toMatchObject({ refused: { status: 1, stderr: expect.stringContaining('Refused by the rule "short-subjects"'), commits: 1 }, taken: { status: 0, commits: 2 } });
    expect(readFileSync(ownHookRan, "utf-8")).toBe("ran\nran\n");
  });

  it("shows the figures of this run on the page the console serves", async () => {
    const server = spawn("node", [...AS_IN_A_TERMINAL, join(fixture.engineDir, "mcp-server", "dist", "cli.js"), "serve", '{"port":0}'], { cwd: fixture.root, env: environment(), stdio: ["ignore", "ignore", "pipe"] });
    try {
      let printed = "";
      server.stderr.on("data", (chunk: Buffer) => (printed += chunk.toString("utf-8")));
      const address = (): string | undefined => /http:\/\/127\.0\.0\.1:\d+/.exec(printed)?.[0];
      await until(() => address() !== undefined);
      const page = await (await fetch(`${address()}/rules`)).text();
      const row = (name: string): string => {
        const part = page.split('<div class="rule"').find((each) => each.startsWith(` data-rule="main/${name}"`)) ?? "";
        return part.slice(part.indexOf(">") + 1, part.indexOf("</dl>")).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      };
      const figures: Record<string, string> = {
        "no-forced-orders": "Applied 1 1 refused Said 0 Broken 0 In the way 0",
        "no-hurried-orders": "Applied 1 1 refused Said 0 Broken 0 In the way 0",
        "no-long-dash": "Applied 2 Said 1 Broken 1 1 by code 0 by you In the way 0",
        "short-subjects": "Applied 2 2 refused Said 0 Broken 0 In the way 0",
        "name-the-order": "Applied n/a Said n/a Broken 0 In the way 0",
      };
      const rows = Object.keys(figures).map(row);
      seen["the page of the rules"] = rows;
      expect(rows).toEqual(Object.values(figures).map((expected) => expect.stringContaining(expected)));
    } finally {
      server.kill("SIGTERM");
    }
  });
});
