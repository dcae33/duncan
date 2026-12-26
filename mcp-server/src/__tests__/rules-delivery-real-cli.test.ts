import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { CLAUDE_PROGRAM, claudeAdapter } from "../models/claude-adapter";
import * as keyKeeper from "../models/key-keeper";
import { startSession, type SessionResult } from "../models/session";
import { STUB_SERVER, STUB_TOOL, STUB_TOOL_NAME, makeApprovalStub, type ApprovalStub } from "./helpers/approval-stub";
import { makeInstallFixture, treeRoot, type InstallFixture } from "./helpers/install-fixture";
import { startModelStandIn, type ModelStandIn, type StandInReply, type StandInReplyOf } from "./helpers/model-stand-in";
import { machineCheck } from "./helpers/sandbox-fixture";

/**
 * How the rules reach a session with the installed CLI, in an install made for the check with five
 * hundred rules over three workspaces and all three levels, beside the product's own: what the first
 * request of a session, its subagent and a session of the console's host hold of the rules always
 * present, a rule for the main session alone in both sessions and not in the subagent, a rule said at
 * the step it speaks of and not at a passing word, the shipped rule on writing with its exact and its
 * weak signs, a forbidden word a script wrote told after its step, and a start whose hook cannot load. The hooks are the install's own,
 * named in the root's settings as an install names them. Each run goes through the one place sessions
 * start, inside the sandbox, against the stand-in for the model service. It runs only when asked for by
 * hand, with DUNCAN_REAL_CLI_CHECK set, and calls no model. With DUNCAN_REAL_CLI_REPORTS naming a
 * folder, what was seen, the times of the hooks among it, is written there as rules-delivery-real-cli.json.
 */

const isAsked = (process.env.DUNCAN_REAL_CLI_CHECK ?? "") !== "";
const SECRET = "invented-credential-of-the-delivery-check";
const NO_PROXY_THERE = "http://127.0.0.1:9";
const TOKENS = { input: 1000, output: 100 };
const GUARD_FAILED = 97;
const SUBAGENT_TASK = "SUBAGENT-TASK of the delivery check";
const WORKSPACES = ["main", "home", "acme"];
const RULES = 500;
const TIMED_CALLS = 100;

let fixture: InstallFixture;
let standIn: ModelStandIn;
let stub: ApprovalStub;
let configDir: string;
let homeDir: string;
let binDir: string;
let heavyDir: string;
let apartFolder: string;
let credentialFile: string;
let engine: string;
let always: string[];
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
    PATH: process.env.PATH,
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

const firstUserTextOf = (body: Line): string => {
  const content = (body.messages as Line[] | undefined)?.find((message) => message.role === "user")?.content;
  return typeof content === "string" ? content : Array.isArray(content) ? (content as Line[]).map((block) => String(block.text ?? "")).join("\n") : "";
};
const toolResultsIn = (body: Line): number => (JSON.stringify(body.messages ?? []).match(/"tool_result"/g) ?? []).length;
const isSubagents = (body: Line): boolean => firstUserTextOf(body).includes(SUBAGENT_TASK);
/** The requests of the conversation itself: a request the CLI makes on the side has no tools. */
const conversationOf = (bodies: Line[], subagent: boolean): Line[] => bodies.filter((body) => Array.isArray(body.tools) && (body.tools as unknown[]).length > 0 && isSubagents(body) === subagent);

const said = (text: string): StandInReply => ({ text, tokens: TOKENS });

/** The step once, then a closing text once its result has come back. */
const once =
  (step: StandInReply): StandInReplyOf =>
  (_first, request) =>
    toolResultsIn(request) > 0 ? said("done") : step;

/** The main conversation starts a subagent, which closes at once. */
const subagentThatSaysDone: StandInReplyOf = (firstUserText, request) => {
  if (firstUserText.includes(SUBAGENT_TASK)) return said("done");
  if (toolResultsIn(request) > 0) return said("done");
  return { tool: "Agent", input: { description: "A task", prompt: SUBAGENT_TASK, subagent_type: "general-purpose" }, tokens: TOKENS };
};

interface Run {
  result: SessionResult;
  bodies: Line[];
}

async function run(prompt: string, replies: (StandInReply | StandInReplyOf)[], host = false): Promise<Run> {
  await standIn?.close();
  standIn = await startModelStandIn({ credential: SECRET, replies });
  writeFileSync(join(fixture.root, "config.json"), JSON.stringify({ models: { signIn: "key", credentialFile } }));
  writeGuard();
  const settingsPath = join(fixture.base, "session.settings.json");
  const tools = host ? claudeAdapter.hostRun({ message: prompt, approvals: { name: STUB_SERVER, tool: STUB_TOOL, entry: stub.serverEntry(), quietLimitMs: 60_000 } }) : undefined;
  writeFileSync(settingsPath, JSON.stringify(tools === undefined ? { permissions: { defaultMode: "default", allow: ["Bash", "Read", "Write", "Edit"] } } : tools.settings));
  const plain = (values: { settingsPath?: string; model?: string }): string[] => [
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
  ];
  const result = await startSession({
    argv: (values) => (tools === undefined ? plain(values) : [join(binDir, CLAUDE_PROGRAM), ...tools.arguments, "--settings", values.settingsPath ?? settingsPath, ...(values.model === undefined ? [] : ["--model", values.model])]),
    ...(tools === undefined ? {} : { input: tools.input }),
    cwd: fixture.root,
    isHostSession: true,
    timeoutMs: 150_000,
    settingsPath,
    modelClass: "light",
    environment: environment(),
    writable: [stub.folder],
    ...(host ? { conversationFolder: join(fixture.root, "assistant", "host", "sessions", "check", "conversation") } : {}),
    install: { rootDir: fixture.root, workspaces: WORKSPACES.map((name) => ({ name, dir: join(fixture.root, "workspaces", name) })), checkSpending: () => undefined, vendorAddress: standIn.address },
  });
  return { result, bodies: [...standIn.messageBodies] as Line[] };
}

const ended = (ran: Run): Record<string, unknown> => ({
  exitCode: ran.result.exitCode,
  sandbox: ran.result.sandbox,
  hooks: linesOf(ran.result.stdout)
    .filter((line) => String(line.subtype).startsWith("hook"))
    .map((line) => `${String(line.subtype)} ${String(line.hook_name ?? "")} ${String(line.outcome ?? "")} ${String(line.output ?? line.stdout ?? "").slice(0, 200)} ${String(line.stderr ?? "").slice(0, 200)}`.replace(/\s+/g, " ").trim()),
  stderr: ran.result.stderr.slice(-400),
});

/** The rules always present of the first request: the first and the last line, and how many there are. */
function sheetIn(body: Line | undefined): { first: boolean; last: boolean; count: number } {
  const text = body === undefined ? "" : JSON.stringify(body);
  return { first: text.includes(always[0]), last: text.includes(always.at(-1) as string), count: new Set(text.match(/ALWAYS-RULE-\d{3}\b/g) ?? []).size };
}

const MAIN_SESSION_LINE = "MAIN-SESSION-RULE: hand work over in whole sentences.";

const SHIPPED_WRITING_LINE = "Text for people is written plainly, without a pile of the signs of machine writing.";

const ALWAYS_LINE = (index: number): string => `ALWAYS-RULE-${String(index).padStart(3, "0")}: keep the orders notes of rule ${index} in plain words.`;

/** Five hundred rules over the three workspaces: six in ten always present, three said at a moment, one checked; one on pages and one on a forbidden word among them. */
function writeRules(): void {
  always = [];
  for (let index = 0; index < RULES; index++) {
    const workspace = WORKSPACES[Math.floor((index * WORKSPACES.length) / RULES)];
    const folder = join(fixture.root, "workspaces", workspace, "memory", "rules");
    mkdirSync(folder, { recursive: true });
    const name = `rule-${String(index).padStart(3, "0")}`;
    const kind = index % 10;
    let head: string;
    if (index === 1) head = `name: page-order\nrule: "PAGE-RULE: every page keeps its keyboard order."\nlevel: moment\nwhen: { changes: ["*.html"] }`;
    else if (index === 9) head = `name: no-seamless\nrule: No text says seamless.\nlevel: checked\ncheck: { kind: text, files: ["*.md"], words: [seamless] }\nacts: refuse\ninstead: Say what it does in plain words.`;
    else if (kind < 6) {
      always.push(ALWAYS_LINE(index));
      head = `name: ${name}\nrule: "${ALWAYS_LINE(index)}"\nlevel: always`;
    } else if (kind < 9) head = `name: ${name}\nrule: The line of ${name}.\nlevel: moment\nwhen: { changes: ["*.k${index}"] }`;
    else head = `name: ${name}\nrule: The line of ${name}.\nlevel: checked\ncheck: { kind: command, program: acme-tool-${index} }\nacts: refuse\ninstead: Ask the person.`;
    writeFileSync(join(folder, `${index === 1 ? "page-order" : index === 9 ? "no-seamless" : name}.md`), `---\n${head}\ngiven-by: operator\ngiven-on: 2026-12-16\n---\n\nWhy.\n`);
  }
}

/** A rule always present for the main session alone, beside the five hundred. */
function writeMainSessionRule(): void {
  writeFileSync(join(fixture.root, "workspaces", "home", "memory", "rules", "hand-over.md"), `---\nname: hand-over\nrule: "${MAIN_SESSION_LINE}"\nlevel: always\nfor: main-session\ngiven-by: operator\ngiven-on: 2026-12-17\n---\n\nWhy.\n`);
}

/** The root's settings name the install's hooks by the engine's real folder, as the sandbox shows it, and the guard where the check says. */
function writeRootSettings(guardEngine: string): void {
  const hook = (folder: string, script: string, timeout: number) => ({ type: "command", command: `CLAUDE_PROJECT_DIR=${fixture.root} BASH_ENV= bash ${join(folder, ".claude", "hooks", script)}`, timeout });
  const hooks = {
    SessionStart: [{ hooks: [hook(engine, "load-memory.sh", 60)] }],
    UserPromptSubmit: [{ hooks: [hook(engine, "memory-reminder.sh", 10)] }],
    PreToolUse: [{ matcher: "Bash|Read|Write|Edit|MultiEdit|NotebookEdit|Agent|Task", hooks: [hook(guardEngine, "rules-guard.sh", 10)] }],
    PostToolUse: [{ matcher: "Bash", hooks: [hook(engine, "rules-after.sh", 10)] }],
  };
  mkdirSync(join(fixture.root, ".claude"), { recursive: true });
  writeFileSync(join(fixture.root, ".claude", "settings.json"), JSON.stringify({ hooks }, null, 2));
}

const allText = (bodies: Line[]): string => bodies.map((body) => JSON.stringify(body)).join("\n");

/** The mean time, in milliseconds, of a hook started as the host starts it, over the calls given. */
function timed(script: string, input: Record<string, unknown>, temporary: string): number {
  const started = process.hrtime.bigint();
  for (let call = 0; call < TIMED_CALLS; call++) {
    const ran = spawnSync("bash", [script], { input: JSON.stringify({ ...input, tool_use_id: `toolu_timed_${call}` }), encoding: "utf-8", env: { ...process.env, CLAUDE_PROJECT_DIR: fixture.root, TMPDIR: temporary, BASH_ENV: "" } });
    if (ran.status !== 0) throw new Error(`${script} failed: ${ran.stderr}`);
  }
  return Math.round(Number(process.hrtime.bigint() - started) / 1e6 / TIMED_CALLS);
}

(isAsked && machineCheck.available ? describe : describe.skip)(`the rules of an install with five hundred, with the installed CLI${machineCheck.available ? "" : ` (skipped: ${machineCheck.reason})`}`, () => {
  jest.setTimeout(900_000);

  beforeAll(async () => {
    fixture = await makeInstallFixture(
      "rules-delivery-real-cli-",
      WORKSPACES.map((name) => ({ name })),
    );
    for (const workspace of WORKSPACES) writeFileSync(join(fixture.root, "workspaces", workspace, "memory", "MEMORY.md"), "# Memory index\n");
    writeRules();
    writeMainSessionRule();
    fixture.run("gen-init-files");
    // The engine a link to the checkout, as an install made from one has it, so the sandbox shows its build and packages too.
    rmSync(fixture.engineDir, { recursive: true, force: true });
    symlinkSync(treeRoot, fixture.engineDir);
    engine = realpathSync(fixture.engineDir);
    writeRootSettings(engine);
    apartFolder = mkdtempSync("/var/tmp/duncan-rules-delivery-real-cli-");
    [configDir, homeDir, heavyDir] = ["claude-config", "home", "heavy-jobs"].map((name) => join(fixture.base, name));
    binDir = join(fixture.root, "guard");
    for (const folder of [configDir, homeDir, binDir, heavyDir, join(fixture.root, "codebases", "orders-api")]) mkdirSync(folder, { recursive: true });
    writeFileSync(join(fixture.root, "codebases", "orders-api", "write.mjs"), 'import { writeFileSync } from "node:fs";\nwriteFileSync(process.argv[2], "A seamless text.\\n");\n');
    credentialFile = join(apartFolder, "credential");
    writeFileSync(credentialFile, SECRET, { mode: 0o600 });
    stub = makeApprovalStub(join(fixture.base, "approval-stub"));
    stub.answerWith([{ behavior: "allow" }]);
  });
  afterAll(async () => {
    await standIn?.close();
    seen.cli = execFileSync(installedCli(), ["--version"], { encoding: "utf-8" }).trim();
    const folder = process.env.DUNCAN_REAL_CLI_REPORTS;
    if (folder !== undefined && folder !== "") {
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "rules-delivery-real-cli.json"), `${JSON.stringify(seen, null, 2)}\n`);
    }
    await fixture?.cleanup();
    rmSync(apartFolder, { recursive: true, force: true });
  });

  it("makes a sheet of every rule always present, past any limit of old", () => {
    const sheet = readFileSync(join(fixture.root, ".ai", "rules.md"), "utf-8");
    seen.sheet = { rules: always.length, characters: sheet.length };
    expect(always.length).toBeGreaterThan(250);
    for (const line of always) expect(sheet).toContain(line);
    expect(sheet).not.toContain(MAIN_SESSION_LINE);
    expect(readFileSync(join(fixture.root, "CLAUDE.md"), "utf-8").split("\n")).toContain("@.ai/rules.md");
  });

  it("gives a session, its subagent and a session of the console's host every rule always present in their first request", async () => {
    const atRoot = await run("Hand it to a subagent.", [subagentThatSaysDone]);
    const host = await run("Say done.", [said("done")], true);
    const found = {
      "a session at the root": sheetIn(conversationOf(atRoot.bodies, false)[0]),
      "its subagent": sheetIn(conversationOf(atRoot.bodies, true)[0]),
      "a session of the console's host": sheetIn(conversationOf(host.bodies, false)[0]),
    };
    seen["the first requests"] = { found, session: ended(atRoot), host: ended(host), startSaid: ["The checked rules hold nothing here", "Nothing holds the rules in this session"].filter((words) => allText(atRoot.bodies).includes(words)) };
    for (const ran of [atRoot, host]) expect(ran.result).toMatchObject({ exitCode: 0, sandbox: "sandboxed" });
    for (const each of Object.values(found)) expect(each).toEqual({ first: true, last: true, count: always.length });
    const ownRule = { "a session at the root": allText(conversationOf(atRoot.bodies, false).slice(0, 1)), "its subagent": allText(conversationOf(atRoot.bodies, true)), "a session of the console's host": allText(conversationOf(host.bodies, false).slice(0, 1)) };
    seen["the rule for the main session alone"] = Object.fromEntries(Object.entries(ownRule).map(([who, text]) => [who, text.includes(MAIN_SESSION_LINE)]));
    expect(seen["the rule for the main session alone"]).toEqual({ "a session at the root": true, "its subagent": false, "a session of the console's host": true });
    expect(Object.values(ownRule).map((text) => text.includes(SHIPPED_WRITING_LINE))).toEqual([true, false, true]);
    // The hook holds here, so the start says nothing of the rules.
    for (const words of ["The checked rules hold nothing here", "Nothing holds the rules in this session"]) expect(allText(atRoot.bodies)).not.toContain(words);
  });

  it("says the rule on pages when a page is written, and not when the prompt mentions pages in passing", async () => {
    const page = join(fixture.root, "codebases", "orders-api", "index.html");
    const written = await run("Write the page.", [once({ tool: "Write", input: { file_path: page, content: "<main>Orders</main>\n" }, tokens: TOKENS })]);
    const passing = await run("The pages of orders-api look fine to me; say done.", [said("done")]);
    seen["the rule on pages"] = { written: { ...ended(written), said: allText(written.bodies).includes("PAGE-RULE") }, passing: { ...ended(passing), said: allText(passing.bodies).includes("PAGE-RULE") } };
    for (const ran of [written, passing]) expect(ran.result).toMatchObject({ exitCode: 0, sandbox: "sandboxed" });
    const afterTheStep = conversationOf(written.bodies, false).find((body) => toolResultsIn(body) > 0);
    expect(JSON.stringify(afterTheStep ?? {})).toContain("Rules that apply now; act on each at this step:");
    expect(JSON.stringify(afterTheStep ?? {})).toContain("PAGE-RULE: every page keeps its keyboard order.");
    expect(readFileSync(page, "utf-8")).toBe("<main>Orders</main>\n");
    expect(allText(passing.bodies)).not.toContain("PAGE-RULE");
  });

  it("lets one weak sign of the shipped rule through without a word, shows several at the step, and refuses an exact sign with what to do instead", async () => {
    const write = async (name: string, content: string): Promise<{ file: string; ran: Run; told: string }> => {
      const file = join(fixture.root, "codebases", "orders-api", name);
      const ran = await run("Write the text.", [once({ tool: "Write", input: { file_path: file, content }, tokens: TOKENS })]);
      return { file, ran, told: JSON.stringify(conversationOf(ran.bodies, false).find((body) => toolResultsIn(body) > 0) ?? {}) };
    };
    const texts = {
      one: "# Doors\n\nThe hinge is crucial.\n",
      several: "# Doors\n\nThe hinge is crucial, and it serves as a seamless link. It is worth noting that it needs oil.\n",
      exact: "# Doors\n\nThe hinge needs oil, see INSERT_SOURCE_URL.\n",
    };
    const one = await write("one.txt", texts.one);
    const several = await write("several.txt", texts.several);
    const exact = await write("exact.txt", texts.exact);
    const HEADER = "Signs that mean something only together stand together in what this step writes.";
    seen["the shipped rule on writing"] = Object.fromEntries(Object.entries({ one, several, exact }).map(([name, { ran, told }]) => [name, { ...ended(ran), shown: told.includes(HEADER), refused: told.includes('Refused by the rule \\"plain-writing\\"') }]));
    for (const { ran } of [one, several, exact]) expect(ran.result).toMatchObject({ exitCode: 0, sandbox: "sandboxed" });

    expect(one.told).toContain("tool_result");
    for (const words of [HEADER, "(plain-writing)", "Refused by the rule"]) expect(one.told).not.toContain(words);
    expect(readFileSync(one.file, "utf-8")).toBe(texts.one);

    for (const words of [HEADER, "(plain-writing)", 'several.txt, under \\"Doors\\"', "crucial", "serves as", "worth noting"]) expect(several.told).toContain(words);
    expect(several.told).not.toContain("Refused by the rule");
    expect(readFileSync(several.file, "utf-8")).toBe(texts.several);

    for (const words of ['Refused by the rule \\"plain-writing\\"', "INSERT_SOURCE_URL", "Instead: Take out what the chat program left, and put the real value where the placeholder stands."]) expect(exact.told).toContain(words);
    expect(existsSync(exact.file)).toBe(false);
  });

  it("tells the agent after its step of a forbidden word a script wrote into a file the line names", async () => {
    const notes = join(fixture.root, "codebases", "orders-api", "notes.md");
    const ran = await run("Write the notes.", [once({ tool: "Bash", input: { command: `node codebases/orders-api/write.mjs ${notes}`, description: "Write the notes" }, tokens: TOKENS })]);
    const afterTheStep = conversationOf(ran.bodies, false).find((body) => toolResultsIn(body) > 0);
    seen["a script that writes a forbidden word"] = { ...ended(ran), told: JSON.stringify(afterTheStep ?? {}).includes("wrote into a file what a rule forbids") };
    expect(ran.result).toMatchObject({ exitCode: 0, sandbox: "sandboxed" });
    expect(readFileSync(notes, "utf-8")).toBe("A seamless text.\n");
    const told = JSON.stringify(afterTheStep ?? {});
    expect(told).toContain("The step just done wrote into a file what a rule forbids.");
    expect(told).toContain("no-seamless");
    expect(told).toContain("notes.md");
  });

  it("times the hooks of a step with five hundred rules", () => {
    const temporary = mkdtempSync(join(fixture.base, "timed-"));
    const step = (tool: string, toolInput: Record<string, unknown>) => ({ session_id: "timed", cwd: fixture.root, hook_event_name: "PreToolUse", tool_name: tool, tool_input: toolInput });
    const hooks = join(engine, ".claude", "hooks");
    const times = {
      "the guard before a shell step": timed(join(hooks, "rules-guard.sh"), step("Bash", { command: "git status" }), temporary),
      "the guard before a read": timed(join(hooks, "rules-guard.sh"), step("Read", { file_path: join(fixture.root, "codebases", "orders-api", "write.mjs") }), temporary),
      "the guard before an edit": timed(join(hooks, "rules-guard.sh"), step("Edit", { file_path: join(fixture.root, "codebases", "orders-api", "app.ts"), old_string: "a", new_string: "b" }), temporary),
      "the look after a shell step, no note": timed(join(hooks, "rules-after.sh"), { ...step("Bash", { command: "git status" }), hook_event_name: "PostToolUse", tool_response: {} }, temporary),
    };
    seen["the hooks of a step, mean ms over 100 calls"] = times;
    for (const time of Object.values(times)) expect(time).toBeGreaterThan(0);
  });

  it("says at the start of a session whose hook cannot load that nothing holds", async () => {
    // An engine whose guard cannot load its code: the hooks and the entry copied, the decision module importing a package that is not there.
    const broken = join(fixture.root, "broken-engine");
    cpSync(join(engine, ".claude", "hooks"), join(broken, ".claude", "hooks"), { recursive: true });
    mkdirSync(join(broken, "mcp-server", "dist-hooks"), { recursive: true });
    mkdirSync(join(broken, "mcp-server", "dist", "rules"), { recursive: true });
    copyFileSync(join(engine, "mcp-server", "dist-hooks", "rules-guard.mjs"), join(broken, "mcp-server", "dist-hooks", "rules-guard.mjs"));
    writeFileSync(join(broken, "mcp-server", "dist", "rules", "decide.js"), 'import "acme-missing-package";\nexport function runRulesGuard() { return ""; }\n');
    writeRootSettings(broken);
    try {
      const ran = await run("Say done.", [said("done")]);
      const first = conversationOf(ran.bodies, false)[0];
      seen["a hook that cannot load"] = { ...ended(ran), start: (JSON.stringify(first ?? {}).match(/The checked rules hold nothing here[^"\\]*/) ?? [""])[0] };
      expect(ran.result).toMatchObject({ exitCode: 0, sandbox: "sandboxed" });
      expect(JSON.stringify(first ?? {})).toContain("The checked rules hold nothing here: the hook's code cannot be loaded");
      expect(JSON.stringify(first ?? {})).toContain("Tell the person before any work");
    } finally {
      writeRootSettings(engine);
    }
  });
});
