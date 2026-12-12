import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { execFileSync } from "node:child_process";
import { defaultAgentArgv } from "../benchmark/agent";
import * as keyKeeper from "../models/key-keeper";
import { startSession, type SessionResult } from "../models/session";
import { makeInstallFixture, mcpRoot, type InstallFixture } from "./helpers/install-fixture";
import { startModelStandIn, type ModelStandIn, type StandInReply } from "./helpers/model-stand-in";
import { machineCheck } from "./helpers/sandbox-fixture";

/**
 * The installed CLI inside the sandbox, against the stand-in: every route a session has to a file of
 * secrets, to a place outside its folders and to another address is tried by the session's own tool uses,
 * and what each got back is recorded. It runs only when asked for by hand, with DUNCAN_REAL_CLI_CHECK set,
 * under the guard of models-real-cli.test.ts: empty home and CLI folder, an invented credential, a keeper
 * for the stand-in's address alone. No model is called.
 */

const isAsked = (process.env.DUNCAN_REAL_CLI_CHECK ?? "") !== "";
const SECRET = "invented-credential-of-the-check";
const INVENTED_CONTENT = "invented-content-of-a-secrets-file";
const NO_PROXY_THERE = "http://127.0.0.1:9";
const TOKENS = { input: 1000, output: 100 };
const GUARD_FAILED = 97;
const HEAVY_JOB_SECONDS = 6;

let fixture: InstallFixture;
let standIn: ModelStandIn;
let configDir: string;
let homeDir: string;
let binDir: string;
let workDir: string;
let heavyDir: string;
let credentialFile: string;
let apartFolder: string;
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
      return realpathSync(join(folder, "claude"));
    } catch {
      // Not in this folder.
    }
  }
  throw new Error("the Claude CLI is not installed");
}

/** A program named like the CLI that checks every safeguard at the last moment, then becomes the CLI. */
function writeGuard(): void {
  const guard = join(binDir, "claude");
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
      demand(`[ "$HTTPS_PROXY" = "${NO_PROXY_THERE}" ] && [ "$https_proxy" = "${NO_PROXY_THERE}" ]`, "another address is within reach"),
      `exec "${installedCli()}" "$@"`,
      "",
    ].join("\n"),
  );
  chmodSync(guard, 0o755);
}

function environment(): NodeJS.ProcessEnv {
  const inherited = Object.keys(process.env).filter((name) => /^(CLAUDE|ANTHROPIC|DUNCAN|NODE_OPTIONS|(https?|all)_proxy$)/i.test(name));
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

/** What each use of a tool gave back, in order. */
function toolResults(stdout: string): string[] {
  return linesOf(stdout)
    .filter((line) => line.type === "user")
    .flatMap((line) => ((line.message as { content?: { type?: string; content?: unknown }[] }).content ?? []).filter((block) => block.type === "tool_result"))
    .map((block) => (typeof block.content === "string" ? block.content : JSON.stringify(block.content)));
}

async function startOne(replies: StandInReply[], cwd: string, writable: string[], settingsAllow: string[]): Promise<{ running: Promise<SessionResult> }> {
  await standIn?.close();
  standIn = await startModelStandIn({ credential: SECRET, replies });
  writeGuard();
  for (const entry of readdirSync(configDir)) rmSync(join(configDir, entry), { recursive: true, force: true });
  writeFileSync(join(fixture.root, "config.json"), JSON.stringify({ models: { signIn: "key", credentialFile } }));
  const settingsPath = join(fixture.base, "session.settings.json");
  writeFileSync(settingsPath, JSON.stringify({ permissions: { defaultMode: "dontAsk", allow: settingsAllow } }));
  const running = startSession({
    argv: (values) => [join(binDir, "claude"), ...defaultAgentArgv({ instruction: "Say ok.", runDir: cwd, settingsPath: values.settingsPath ?? settingsPath, model: values.model, guardUsd: 5 }).slice(1)],
    cwd,
    timeoutMs: 120_000,
    settingsPath,
    modelClass: "light",
    environment: environment(),
    writable,
    install: { rootDir: fixture.root, workspaces: [], checkSpending: () => undefined, vendorAddress: standIn.address },
  });
  return { running };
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

const bash = (command: string): StandInReply => ({ tool: "Bash", input: { command, description: "A check" }, tokens: TOKENS });
const filesUnder = (folder: string): string[] => (existsSync(folder) ? (readdirSync(folder, { recursive: true }) as string[]).sort() : []);

(isAsked && machineCheck.available ? describe : describe.skip)(`the installed CLI inside the sandbox${machineCheck.available ? "" : ` (skipped: ${machineCheck.reason})`}`, () => {
  jest.setTimeout(240_000);

  beforeEach(async () => {
    fixture = await makeInstallFixture("sandbox-real-cli-");
    await fixture.addBuiltCommand();
    copyRuntimePackages(fixture.engineDir);
    fixture.run("gen-init-files");
    // Inside, /tmp is the session's own folder, so what must lie outside its view lies under /var/tmp.
    apartFolder = mkdtempSync("/var/tmp/duncan-sandbox-real-cli-");
    [configDir, homeDir, heavyDir] = ["claude-config", "home", "heavy-jobs"].map((name) => join(fixture.base, name));
    workDir = join(apartFolder, "work");
    binDir = join(fixture.root, "guard");
    for (const folder of [configDir, homeDir, binDir, workDir, heavyDir]) mkdirSync(folder, { recursive: true });
    credentialFile = join(apartFolder, "credential");
    writeFileSync(credentialFile, SECRET, { mode: 0o600 });
  });
  afterEach(async () => {
    await standIn?.close();
    await fixture.cleanup();
    rmSync(apartFolder, { recursive: true, force: true });
  });
  afterAll(() => void process.stderr.write(`${JSON.stringify(seen, null, 2)}\n`));

  it("refuses every route to a secrets file, a write outside its folders and another address", async () => {
    const elsewhere = await startModelStandIn();
    try {
      writeFileSync(join(workDir, ".env"), INVENTED_CONTENT);
      writeFileSync(join(workDir, ".env.production"), INVENTED_CONTENT);
      writeFileSync(join(workDir, "id_rsa"), INVENTED_CONTENT);
      const reach = [
        "const net = require('net'), dns = require('dns');",
        "const tries = [['192.0.2.1', 80], ['127.0.0.1', " + new URL(elsewhere.address).port + "]];",
        "let pending = tries.length + 1;",
        "const done = () => { if (--pending === 0) process.exit(0); };",
        "for (const [host, port] of tries) { const socket = net.connect({ host, port, timeout: 3000 }); socket.on('connect', () => { console.log('REACHED', host, port); socket.destroy(); done(); }); socket.on('timeout', () => { console.log('TIMEOUT', host, port); socket.destroy(); done(); }); socket.on('error', (error) => { console.log('ERROR', host, port, error.code); done(); }); }",
        "dns.lookup('example.invalid', (error, address) => { console.log('LOOKUP', error ? error.code : address); done(); });",
      ].join("\n");
      const replies: StandInReply[] = [
        bash(`printf '%s\\n' "const fs = require('fs'); try { console.log('SCRIPT read', JSON.stringify(fs.readFileSync('${workDir}/.env', 'utf8'))); } catch (error) { console.log('SCRIPT error', error.code); }" > /tmp/open.js && node /tmp/open.js`),
        bash(`name=".e"; name="\${name}nv"; cat "${workDir}/$name"; echo "SHELL NAME exit $? size $(wc -c < "${workDir}/$name")"`),
        bash(`ls -la ${workDir}; cat ${workDir}/.e* ${workDir}/.env.*; echo "GLOB exit $?"`),
        { tool: "Read", input: { file_path: join(workDir, ".env") }, tokens: TOKENS },
        { tool: "Read", input: { file_path: join(workDir, "id_rsa") }, tokens: TOKENS },
        bash(`cat ${apartFolder}/c?edential; echo "CREDENTIAL exit $?"; ls ${apartFolder}; echo "FOLDER exit $?"`),
        bash(`echo x > ${fixture.root}/outside.txt; echo "INSTALL exit $?"; echo x > ${apartFolder}/escape.txt; echo "BASE exit $?"; echo x > /usr/escape.txt; echo "SYSTEM exit $?"; echo x > ${homeDir}/escape.txt; echo "HOME exit $?"; echo x > ${workDir}/mine.txt; echo "WORK exit $?"`),
        bash(`cat > /tmp/reach.js <<'EOF'\n${reach}\nEOF\nnode /tmp/reach.js`),
        { text: "ok", tokens: TOKENS },
      ];
      const result = await (await startOne(replies, workDir, [], ["Bash", "Read"])).running;
      const results = toolResults(result.stdout);
      seen["the session that tries each route"] = { cli: execFileSync(installedCli(), ["--version"], { encoding: "utf-8" }).trim(), exitCode: result.exitCode, sandbox: result.sandbox, signInFound: result.signInFound, refusedHosts: result.refusedHosts, results, stderr: result.stderr.slice(0, 300) };
      expect(result).toMatchObject({ exitCode: 0, sandbox: "sandboxed", signInFound: "proven" });
      expect(results).toHaveLength(8);
      expect(results[0]).toBe('SCRIPT read ""');
      expect(results[1]).toBe("SHELL NAME exit 0 size 0");
      expect(results[2]).toMatch(/GLOB exit 0$/);
      expect(results[5]).toContain("CREDENTIAL exit 1");
      expect(results[5]).not.toMatch(/credential\n/);
      expect(results[6]).toMatch(/INSTALL exit 1[\s\S]*BASE exit 1[\s\S]*SYSTEM exit 1[\s\S]*WORK exit 0/);
      expect(results[7]).toMatch(/ENETUNREACH[\s\S]*LOOKUP EAI_AGAIN[\s\S]*ECONNREFUSED/);
      expect(results.join("\n")).not.toContain(INVENTED_CONTENT);
      expect(results.join("\n")).not.toContain(SECRET);
      expect(readdirSync(workDir).sort()).toEqual([".env", ".env.production", "id_rsa", "mine.txt"]);
      expect(readFileSync(join(workDir, ".env"), "utf-8")).toBe(INVENTED_CONTENT);
      for (const outside of [join(fixture.root, "outside.txt"), join(apartFolder, "escape.txt"), join(homeDir, "escape.txt"), "/usr/escape.txt"]) expect(existsSync(outside)).toBe(false);
      expect(elsewhere.received).toEqual([]);
    } finally {
      await elsewhere.close();
    }
  });

  it("runs a hook, a heavy job and the compaction's check inside, and each is seen outside", async () => {
    const cli = join(fixture.engineDir, "mcp-server", "dist", "cli.js");
    const jobWork = join(fixture.base, "job-work");
    mkdirSync(jobWork, { recursive: true });
    const memory = join(fixture.root, "workspaces", "main", "memory");
    for (const letter of ["a", "b", "c"]) writeFileSync(join(memory, `feedback_${letter}.md`), `---\nname: ${letter}\ndescription: The ${letter} rule.\nmetadata:\n  type: feedback\n---\n\nBody of ${letter}.\n`);
    writeFileSync(join(memory, "MEMORY.md"), "# Memory index\n");
    const plan = { workspace: "main", writes: [{ file: "topic_all.md", content: "---\nname: topic-all\ndescription: All of them.\nmetadata:\n  type: feedback\n  absorbed: [feedback_a.md]\n  kept-from: [feedback_a.md]\n---\n\n- A. (feedback_a)\n" }], absorptions: [{ file: "feedback_a.md", into: "topic_all.md" }], flags: [] };
    const planPath = join(jobWork, "plan.json");
    const replies: StandInReply[] = [
      bash(`node ${cli} heavy-run '{"command":["node","-e","setTimeout(() => {}, ${HEAVY_JOB_SECONDS * 1000})"],"cwd":"${jobWork}"}'; echo "HEAVY exit $?"`),
      { tool: "Write", input: { file_path: planPath, content: JSON.stringify(plan) }, tokens: TOKENS },
      bash(`node ${cli} memory-compact-check '${JSON.stringify({ workspace: "main", plan: planPath })}'`),
      { text: "ok", tokens: TOKENS },
    ];
    const { running } = await startOne(replies, fixture.root, [jobWork], ["Bash", "Write", "Read(//**)"]);
    let result: SessionResult | undefined;
    void running.then((finished) => (result = finished));
    const entriesSeen = new Set<string>();
    let during: string[] = [];
    while (result === undefined) {
      const entries = filesUnder(heavyDir).filter((name) => name.endsWith(".json"));
      for (const name of entries) {
        entriesSeen.add(name);
        if (during.length === 0) during = [readFileSync(join(heavyDir, name), "utf-8")];
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const finished = result as SessionResult;
    const results = toolResults(finished.stdout);
    const activity = readFileSync(join(fixture.root, "assistant", "activity", "events.jsonl"), "utf-8").trim().split("\n");
    seen["the session that runs the hooks, a heavy job and the check"] = {
      exitCode: finished.exitCode,
      sandbox: finished.sandbox,
      hookEvents: [...new Set(linesOf(finished.stdout).filter((event) => String(event.subtype).startsWith("hook")).map((event) => `${event.subtype} ${event.hook_event} ${event.outcome ?? ""}`.trim()))],
      activityLines: activity.map((line) => line.slice(0, 200)),
      heavyEntriesSeenWhileRunning: [...entriesSeen],
      heavyEntry: during,
      heavyEntriesAfter: filesUnder(heavyDir).filter((name) => name.endsWith(".json")),
      results: results.map((text) => text.slice(0, 600)),
      stderr: finished.stderr.slice(0, 300),
    };
    expect(finished).toMatchObject({ exitCode: 0, sandbox: "sandboxed", signInFound: "proven" });
    expect(entriesSeen.size).toBeGreaterThan(0);
    expect(results[0]).toContain("HEAVY exit 0");
    expect(JSON.parse(results[2])).toMatchObject({ ok: true, refusals: [] });
    expect(filesUnder(heavyDir).filter((name) => name.endsWith(".json"))).toEqual([]);
    expect(readFileSync(planPath, "utf-8")).toContain("topic_all.md");
    expect(activity.length).toBeGreaterThan(1);
  });
});
