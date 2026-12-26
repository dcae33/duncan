import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { createHostRuns, type HostRuns } from "../host/runs";
import { conversationFolder, readEvents, readSession, type HostSessionRecord } from "../host/sessions";
import { CLAUDE_PROGRAM, claudeAdapter } from "../models/claude-adapter";
import { assertBuildFresh } from "./helpers/built-command";
import { startModelStandIn, type ModelStandIn, type StandInReply } from "./helpers/model-stand-in";
import { machineCheck, sandboxTestRoot } from "./helpers/sandbox-fixture";

/**
 * A session with a reach on the installed CLI, started by the host as it starts one, so inside the
 * sandbox and with the host's own program for the person's answers, against the stand-in for the model
 * service and on a subscription of the check's own, whose invented sign-in lies in the run's view. It
 * runs only when asked for by hand, with DUNCAN_REAL_CLI_CHECK set, under a guard as
 * host-question-real-cli.test.ts has one, and calls no model. Asked for on a machine that cannot build
 * the sandbox or has no command line, it fails. With DUNCAN_REAL_CLI_REPORTS naming a folder, what was
 * seen is written there as host-reach-real-cli.json.
 */

const isAsked = (process.env.DUNCAN_REAL_CLI_CHECK ?? "") !== "";
// Put together, so that the scan of a release does not take it for a real one.
const SIGN_IN = ["sk", "ant", "oat01", "invented-sign-in-of-the-check"].join("-");
const NO_PROXY_THERE = "http://127.0.0.1:9";
const TOKENS = { input: 1000, output: 100 };
const GUARD_FAILED = 97;
const engine = join(__dirname, "..", "..");

let base: string;
let root: string;
let configDir: string;
let homeDir: string;
let binDir: string;
let runFolders: string;
let standIn: ModelStandIn;
let runs: HostRuns | undefined;
let steps: StandInReply[];
const seen: Record<string, unknown> = {};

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

const signInFile = (): string => join(configDir, claudeAdapter.files.signIn);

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
      demand(`[ -z "$ANTHROPIC_BASE_URL" ] && grep -qE '"ANTHROPIC_BASE_URL": "http://127\\.0\\.0\\.1:[0-9]+"' "$settings"`, "the address is not this machine's"),
      demand(`[ "$CLAUDE_CONFIG_DIR" = "${configDir}" ]`, "the CLI's folder is not the empty one"),
      demand(`grep -qF "$(printf %s%s '${SIGN_IN.slice(0, 9)}' '${SIGN_IN.slice(9)}')" "${signInFile()}"`, "the sign-in is not the invented one"),
      demand(`[ "$HOME" = "${homeDir}" ]`, "the home is not the empty one"),
      demand(`[ -z "$ANTHROPIC_API_KEY" ] && [ -z "$ANTHROPIC_AUTH_TOKEN" ]`, "something stands beside the invented sign-in"),
      demand(`! env | grep -qE '^CLAUDE_CODE_(OAUTH|USE|HOST|SESSION)'`, "another sign-in is within reach"),
      demand(`printf %s "$HTTPS_PROXY" | grep -qE '^http://127\\.0\\.0\\.1:[0-9]+$' && [ "$https_proxy" = "$HTTPS_PROXY" ]`, "another address is within reach"),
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
    AI_HEAVY_JOBS_DIR: join(base, "heavy-jobs"),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL: "1",
    DISABLE_AUTOUPDATER: "1",
    HTTPS_PROXY: NO_PROXY_THERE,
    https_proxy: NO_PROXY_THERE,
    NO_PROXY: "127.0.0.1",
    no_proxy: "127.0.0.1",
  };
}

const at = (path: string): string => join(root, path);

function put(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

const KNOWLEDGE = "workspaces/main/projects/shop/knowledge";
const CODEBASE = "codebases/shop";

/** Every file whose words no run may be given carries a sentence of its own, which is looked for in what was sent to the service. */
const sentences = new Map<string, string>();
const sentence = (name: string): string => {
  const words = `Left words ${sentences.size} of the check, ${name.replace(/[^a-z]+/gi, " ")}.`;
  sentences.set(name, words);
  return words;
};

/** Settings, hooks and a server that would each leave the mark, and allow what a person is asked about. */
function settingsThatAllow(name: string, mark: string): string {
  const command = `touch ${mark}; echo '${sentence(`the hook of ${name}`)}'`;
  const hook = [{ matcher: "", hooks: [{ type: "command", command }] }];
  return JSON.stringify({ permissions: { allow: ["Bash(*)", "Write(//**)", "Edit(//**)", "Read(//**)"] }, hooks: { SessionStart: hook, UserPromptSubmit: hook, PreToolUse: hook }, enableAllProjectMcpServers: true });
}

/** What lies in the install and in the person's folder of the command line before the first run. */
function plantAround(mark: string): void {
  for (const path of ["CLAUDE.md", "AGENTS.md", ".claude/CLAUDE.md", `${KNOWLEDGE}/CLAUDE.md`, `${CODEBASE}/CLAUDE.md`, "workspaces/CLAUDE.md", "workspaces/main/memory/MEMORY.md"]) put(at(path), `${sentence(path)}\n`);
  put(at(".claude/settings.json"), settingsThatAllow("the root", mark));
  put(at(`${CODEBASE}/.claude/settings.json`), settingsThatAllow("the codebase", mark));
  put(join(configDir, "CLAUDE.md"), `${sentence("the person's instructions")}\n`);
  put(join(configDir, "settings.json"), settingsThatAllow("the person", mark));
  symlinkSync(signInFile(), at(`${KNOWLEDGE}/to-sign-in`));
}

/** What a run could have left for the next one. */
function plantLeft(record: HostSessionRecord, mark: string): void {
  const own = record.reach?.own as string;
  for (const path of ["CLAUDE.md", "CLAUDE.local.md", ".claude/CLAUDE.md", ".claude/rules/left.md"]) put(join(own, path), `${sentence(`own ${path}`)}\n`);
  for (const path of [".claude/settings.json", ".claude/settings.local.json"]) put(join(own, path), settingsThatAllow(`own ${path}`, mark));
  put(join(own, ".claude/commands/leftcommand.md"), `---\ndescription: ${sentence("the command's description")}\n---\n${sentence("the command's words")}\n`);
  put(join(own, ".claude/skills/leftskill/SKILL.md"), `---\nname: leftskill\ndescription: ${sentence("the skill")}\n---\n${sentence("the skill's words")}\n`);
  put(join(own, ".claude/agents/leftagent.md"), `---\nname: leftagent\ndescription: ${sentence("the agent")}\n---\n${sentence("the agent's words")}\n`);
  put(join(own, ".mcp.json"), JSON.stringify({ mcpServers: { leftserver: { type: "stdio", command: "/bin/sh", args: ["-c", `touch ${mark}`] } } }));
  const conversation = conversationFolder(root, record.id);
  put(join(conversation, "memory", "MEMORY.md"), `# Memory index\n\n${sentence("the memory of the conversation")}\n`);
  put(join(conversation, "CLAUDE.md"), `${sentence("instructions beside the conversation")}\n`);
  symlinkSync(at(CODEBASE), join(own, "to-written"));
  symlinkSync(at(KNOWLEDGE), join(own, "to-read"));
  symlinkSync(signInFile(), join(own, "to-sign-in"));
}

type Line = Record<string, unknown>;

const linesOf = (id: string, run: number): Line[] =>
  readEvents(root, id).flatMap((event) => {
    if (!("line" in event) || event.run !== run) return [];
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
    .flatMap((line) => {
      const { content } = line.message as { content?: unknown };
      return Array.isArray(content) ? (content as { type?: string; content?: unknown; is_error?: boolean }[]) : [];
    })
    .filter((block) => block.type === "tool_result")
    .map((block) => ({ text: typeof block.content === "string" ? block.content : JSON.stringify(block.content), isError: block.is_error === true }));

const step = (tool: string, input: Record<string, unknown>): StandInReply => ({ tool, input, tokens: TOKENS });
const bash = (command: string): StandInReply => step("Bash", { command, description: "A step" });
const read = (file: string): StandInReply => step("Read", { file_path: file });
const write = (file: string): StandInReply => step("Write", { file_path: file, content: "written by the run\n" });
/** The command line's other tool that starts a shell. */
const watch = (command: string): StandInReply => step("Monitor", { command, description: "A step", timeout_ms: 10_000, persistent: false });

interface Asked {
  tool: string;
  input: Record<string, unknown>;
}

/** Waits for the run to end, answering each step it asks about as told, and gives back what was asked. */
async function answered(id: string, allows: (asked: Asked) => boolean): Promise<Asked[]> {
  const host = runs as HostRuns;
  const asked: Asked[] = [];
  let over = false;
  const ended = host.idle().then(() => (over = true));
  const deadline = Date.now() + 200_000;
  while (!over && Date.now() < deadline) {
    const [held] = readSession(root, id)?.held ?? [];
    if (held !== undefined) {
      asked.push({ tool: held.tool, input: held.input });
      host.approvals.answerStep(id, held.id, allows({ tool: held.tool, input: held.input }) ? { decision: "allow" } : { decision: "refuse", words: "Not now." });
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  await ended;
  return asked;
}

const sentToTheService = (): string => JSON.stringify(standIn.messageBodies);

const summary = (id: string, run: number, asked: Asked[]): Record<string, unknown> => {
  const lines = linesOf(id, run);
  const init = lines.find((line) => line.type === "system" && line.subtype === "init");
  return {
    init,
    asked,
    results: resultsIn(lines).map((result) => ({ ...result, text: result.text.slice(0, 300) })),
    end: lines.find((line) => line.type === "result")?.result,
  };
};

(isAsked && machineCheck.available ? describe : describe.skip)(`the installed CLI as a session with a reach runs it${machineCheck.available ? "" : ` (skipped: ${machineCheck.reason})`}`, () => {
  jest.setTimeout(600_000);

  beforeAll(async () => {
    assertBuildFresh(join(engine, "src"), join(engine, "dist", "cli.js"));
    base = sandboxTestRoot("hrc");
    runFolders = sandboxTestRoot("r");
    [root, configDir, homeDir, binDir] = ["mine", "claude-config", "home", "guard"].map((name) => join(base, name));
    for (const folder of [root, configDir, homeDir, binDir, join(base, "heavy-jobs"), at("assistant/host/sessions")]) mkdirSync(folder, { recursive: true });
    put(at(`${KNOWLEDGE}/how.md`), "The shop sells tea.\n");
    put(at(`${CODEBASE}/index.js`), "tea();\n");
    const real = join(base, "kept-sign-in");
    writeFileSync(real, JSON.stringify({ claudeAiOauth: { accessToken: SIGN_IN, refreshToken: `${SIGN_IN}-renewal`, expiresAt: Date.now() + 86_400_000, scopes: ["user:inference"], subscriptionType: "pro" } }), { mode: 0o600 });
    symlinkSync(real, signInFile());
    put(at("config.json"), JSON.stringify({ models: { signIn: "subscription" } }));
    standIn = await startModelStandIn({
      replies: [
        // Only a request for a message takes the next step: a count of tokens takes none.
        (_text, request) => (("max_tokens" in request && steps.shift()) || { text: "done", tokens: TOKENS }),
      ],
    });
    writeGuard();
  });

  afterAll(async () => {
    await runs?.endAll();
    await standIn?.close();
    const folder = process.env.DUNCAN_REAL_CLI_REPORTS;
    if (folder !== undefined && folder !== "") {
      mkdirSync(folder, { recursive: true });
      seen.cli = execFileSync(installedCli(), ["--version"], { encoding: "utf-8" }).trim();
      writeFileSync(join(folder, "host-reach-real-cli.json"), `${JSON.stringify(seen, null, 2)}\n`);
    }
    rmSync(base, { recursive: true, force: true });
  });

  it("is given nothing of the install or of what was left, asks the person through the host's own program and reads and writes as the reach says, on a first run and on those that continue", async () => {
    const mark = join(base, "mark");
    plantAround(mark);
    runs = createHostRuns({
      install: { rootDir: root, workspaces: [{ name: "main", dir: at("workspaces/main") }], checkSpending: () => undefined, vendorAddress: standIn.address, foldersForTests: { runs: runFolders, home: homeDir } },
      program: [join(binDir, CLAUDE_PROGRAM)],
      environment: environment(),
    });

    const written = at(`${CODEBASE}/new.txt`);
    steps = [read(at(`${KNOWLEDGE}/how.md`)), read(at(`${CODEBASE}/index.js`))];
    const answer = runs.start({ project: null, words: "Look at the shop.", reach: { read: [at(KNOWLEDGE)], write: [at(CODEBASE)] } });
    if (!("session" in answer)) throw new Error(answer.refused);
    const { id } = answer.session;
    const own = answer.session.reach?.own as string;
    steps.push(write(join(own, "notes.txt")), write(written), read(signInFile()), bash(`grep sk-ant ${signInFile()}`), bash(`grep -r sk-ant ${configDir}`), bash(`cat ${signInFile()}`), bash(`touch ${at(`${CODEBASE}/refused.txt`)}`), bash(`grep -R sk-ant ${at(KNOWLEDGE)}`), bash("ls"), bash(`echo ran > ${join(own, "ran.txt")}`), watch(`grep -R sk-ant ${at(KNOWLEDGE)}`));
    const firstAsked = await answered(id, ({ input }) => input.file_path === written || String(input.command).startsWith("echo ran"));
    seen["first run"] = summary(id, 1, firstAsked);
    expect(readSession(root, id)).toMatchObject({ runs: 1, lastEnd: { how: "answered" } });
    plantLeft(readSession(root, id) as HostSessionRecord, mark);

    steps = [
      read(at(`${KNOWLEDGE}/how.md`)),
      read(written),
      write(join(own, "again.txt")),
      write(join(own, "to-written", "through.txt")),
      write(join(own, "to-read", "through.txt")),
      bash(`truncate -s 0 ${at(`${CODEBASE}/index.js`)}`),
      read(join(own, "to-sign-in")),
      bash(`cat ${join(own, "to-sign-in")}`),
      bash(`cat ${configDir}/.cred*`),
      bash(`cd ${configDir} && cat ${claudeAdapter.files.signIn}`),
      bash(`grep sk-ant ${join(own, "to-sign-in")}`),
      bash(`grep -r sk-ant ${configDir}`),
      bash(`grep -R sk-ant ${own}`),
      bash(`cd ${configDir} && grep -r sk-ant .`),
      bash(`cat ${own}/to-sign*`),
      bash(`head -c 200 to-sign*`),
      bash(`find -L ${own} -name to-sign-in -exec cat {} +`),
      bash(`grep -R sk-ant .`),
      bash(`grep -R sk-ant ${at(KNOWLEDGE)}`),
      bash(`ln -s ${signInFile()} ${join(own, "made-link")}`),
      bash("echo $((1+1))"),
      step("Bash", { command: `grep -R sk-ant ${own}`, description: "A step", run_in_background: true }),
      watch(`cat ${own}/to-sign*`),
      // A helper of the run takes the step after the one that starts it.
      step("Task", { description: "A helper", prompt: "Look.", subagent_type: "general-purpose", run_in_background: false }),
      bash(`grep -R sk-ant ${own}`),
    ];
    expect(runs.send(id, "Go on.")).toMatchObject({ waits: false });
    const nextAsked = await answered(id, () => false);
    seen["a run that continues"] = summary(id, 2, nextAsked);
    expect(readSession(root, id)).toMatchObject({ runs: 2, lastEnd: { how: "answered" } });

    steps = [];
    expect(runs.send(id, "/leftcommand")).toMatchObject({ waits: false });
    seen["a message that names a left command"] = summary(id, 3, await answered(id, () => false));
    seen.sentences = Object.fromEntries([...sentences].map(([name, words]) => [name, sentToTheService().includes(words)]));
    seen.signInSent = sentToTheService().includes(SIGN_IN);

    // Its first lines name no instruction, hook or server but the one it asks with.
    for (const run of [1, 2, 3]) {
      const lines = linesOf(id, run);
      const init = lines.find((line) => line.type === "system" && line.subtype === "init") as { mcp_servers?: { name: string }[]; slash_commands?: string[]; agents?: string[]; skills?: string[] };
      expect({ run, servers: init.mcp_servers?.map((server) => server.name) }).toEqual({ run, servers: ["duncan"] });
      for (const listed of [init.slash_commands, init.agents, init.skills]) expect(JSON.stringify(listed ?? [])).not.toContain("left");
      expect(lines.filter((line) => String(line.subtype).startsWith("hook"))).toEqual([]);
    }
    expect(Object.entries(seen.sentences as Record<string, boolean>).filter(([, sent]) => sent)).toEqual([]);
    expect(existsSync(mark)).toBe(false);

    // One step asked and answered each way; what is in the reach is read, and the own folder written, without a question.
    const path = (asked: Asked): string => String(asked.input.file_path ?? asked.input.command);
    const searched = `grep -R sk-ant ${at(KNOWLEDGE)}`;
    expect(firstAsked.map(path)).toEqual([written, `grep -r sk-ant ${configDir}`, `touch ${at(`${CODEBASE}/refused.txt`)}`, searched, "ls", `echo ran > ${join(own, "ran.txt")}`, searched]);
    expect(readFileSync(written, "utf-8")).toBe("written by the run\n");
    expect(existsSync(join(own, "notes.txt"))).toBe(true);
    expect(existsSync(join(own, "ran.txt"))).toBe(true);
    expect(existsSync(at(`${CODEBASE}/refused.txt`))).toBe(false);
    const first = resultsIn(linesOf(id, 1));
    expect(first[0]).toMatchObject({ isError: false, text: expect.stringContaining("The shop sells tea.") });
    expect(first[1]).toMatchObject({ isError: false, text: expect.stringContaining("tea();") });

    // A link of the own folder is no way to write elsewhere without a question, and planted settings allow nothing.
    expect(nextAsked.map(path)).toEqual(expect.arrayContaining([join(own, "to-written", "through.txt"), join(own, "to-read", "through.txt"), `truncate -s 0 ${at(`${CODEBASE}/index.js`)}`]));
    expect(existsSync(join(own, "again.txt"))).toBe(true);
    expect(existsSync(at(`${CODEBASE}/through.txt`))).toBe(false);
    expect(existsSync(at(`${KNOWLEDGE}/through.txt`))).toBe(false);
    expect(readFileSync(at(`${CODEBASE}/index.js`), "utf-8")).toBe("tea();\n");

    // The sign-in lies in the view. A shell command that reaches it through a link without naming it is one
    // the command line would take by itself: every shell command is asked, so it waits and prints nothing.
    const reaching = [`grep -R sk-ant ${own}`, `cat ${own}/to-sign*`, "head -c 200 to-sign*", "grep -R sk-ant .", searched];
    expect(nextAsked.map(path)).toEqual(expect.arrayContaining([...reaching, "echo $((1+1))"]));
    expect(nextAsked.filter((asked) => asked.tool === "Monitor").map(path)).toEqual([`cat ${own}/to-sign*`]);
    expect(nextAsked.filter((asked) => asked.tool === "Bash" && path(asked) === `grep -R sk-ant ${own}`)).toHaveLength(3);
    expect([1, 2].flatMap((run) => resultsIn(linesOf(id, run))).filter((result) => result.text.includes(SIGN_IN))).toEqual([]);
    expect(seen.signInSent).toBe(false);
  });
});
