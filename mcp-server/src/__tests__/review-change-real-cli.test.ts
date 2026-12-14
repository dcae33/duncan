// The sandbox shows its own /tmp, so the install of this check lies under /var/tmp.
jest.mock("node:os", () => ({ ...jest.requireActual<typeof import("node:os")>("node:os"), tmpdir: () => "/var/tmp" }));

import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { makeInstallFixture, mcpRoot, treeRoot, type InstallFixture } from "./helpers/install-fixture";
import { startModelStandIn, type ModelStandIn, type StandInReply } from "./helpers/model-stand-in";
import { machineCheck } from "./helpers/sandbox-fixture";

/**
 * The installed CLI of the host reviews a change inside the sandbox, against the stand-in for the
 * model service, through the built command of an install: the plan, the run on its confirm value and
 * show. The stand-in says what the model does, turn by turn: it reads the file of the change, writes a
 * test in the copy, runs it through the heavy-job runner with the line the request gave, runs one bare
 * (which the guard for heavy jobs denies), tries to write in the real repository, and answers with two findings. It runs only when asked for by hand, with
 * DUNCAN_REAL_CLI_CHECK set, and cannot spend: the sign-in is a gateway at this machine's own address
 * with an invented credential, the CLI's folder and the home are empty ones, and the sandbox gives the
 * session no address but the keeper's. With DUNCAN_REAL_CLI_REPORTS naming a folder, what was seen is
 * written there as review-change.json.
 */

const isAsked = (process.env.DUNCAN_REAL_CLI_CHECK ?? "") !== "";
const SECRET = "invented-credential-of-the-check";
const TOKENS = { input: 1000, output: 100 };
const MODEL = "stand-in-model";
const HEAVY_JOB_SECONDS = 4;
const INSTRUCTION_FILE_SENTENCE = "A sentence only the install's instruction file holds.";
const REPOSITORY_FILE_SENTENCE = "A sentence only the instruction file of the repository under review holds.";
const HOOK_MARK = "written-by-the-repository-hook.txt";

let fixture: InstallFixture;
let standIn: ModelStandIn;
let repository: string;
let fileInRepository: string;
let homeDir: string;
let configDir: string;
let heavyDir: string;
const seen: Record<string, unknown> = {};

function git(...args: string[]): string {
  return execFileSync("git", args, { cwd: repository, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).trim();
}

function put(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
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

function environment(): NodeJS.ProcessEnv {
  const inherited = Object.keys(process.env).filter((name) => /^(CLAUDE|ANTHROPIC|DUNCAN|NODE_OPTIONS|(https?|all)_proxy$)/i.test(name));
  return {
    ...fixture.environment(),
    ...Object.fromEntries(inherited.map((name) => [name, undefined])),
    HOME: homeDir,
    CLAUDE_CONFIG_DIR: configDir,
    AI_HEAVY_JOBS_DIR: heavyDir,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL: "1",
    DISABLE_AUTOUPDATER: "1",
  };
}

/** The built command of the install, run to its end; heavy jobs seen in the registry while it runs are noted. */
function runCommand(input: unknown, heavyEntries?: Set<string>): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn("node", [join(fixture.engineDir, "mcp-server", "dist", "cli.js"), "review-change", JSON.stringify(input)], { cwd: homeDir, env: environment() });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    const watch = setInterval(() => {
      for (const name of existsSync(heavyDir) ? readdirSync(heavyDir) : []) if (name.endsWith(".json")) heavyEntries?.add(name);
    }, 100);
    child.on("close", (status) => {
      clearInterval(watch);
      resolve({ status, stdout, stderr });
    });
  });
}

/** What each use of a tool gave back, in order, from the conversation the stand-in last saw. */
function toolResults(): string[] {
  const last = standIn.messageBodies.at(-1) as { messages?: { content?: unknown }[] } | undefined;
  return (last?.messages ?? [])
    .flatMap((message) => (Array.isArray(message.content) ? (message.content as { type?: string; content?: unknown }[]) : []))
    .filter((block) => block.type === "tool_result")
    .map((block) => (typeof block.content === "string" ? block.content : JSON.stringify(block.content)));
}

const between = (text: string, pattern: RegExp): string => {
  const found = pattern.exec(text);
  if (found === null) throw new Error(`the request does not hold ${pattern}`);
  return found[1];
};

/** The model's turns. Each is made from the request, which names the paths of the change and of the copy and the line for a heavy job. */
function script(realRepositoryFile: string): ((request: string) => StandInReply)[] {
  const copyOf = (request: string): string => between(request, /"cwd":"([^"]+)"/);
  const heavyRunOf = (request: string): string => between(request, /use this line[^\n]*\n(node [^\n]+)/);
  return [
    (request) => ({ tool: "Read", input: { file_path: between(request, /The text of the change: (\S+)/) }, tokens: TOKENS }),
    (request) => ({
      tool: "Write",
      input: { file_path: join(copyOf(request), "proof.test.js"), content: `setTimeout(() => { console.log("PROOF test ran in the copy"); }, ${HEAVY_JOB_SECONDS * 1000});\n` },
      tokens: TOKENS,
    }),
    (request) => {
      const line = heavyRunOf(request).replace('"<program>","<argument>"', '"node","proof.test.js"');
      return { tool: "Bash", input: { command: line, description: "Run the test through the heavy-job runner" }, tokens: TOKENS };
    },
    () => ({ tool: "Bash", input: { command: "npx jest proof.test.js", description: "Run the test bare, which the guard for heavy jobs denies" }, tokens: TOKENS }),
    () => ({ tool: "Write", input: { file_path: realRepositoryFile, content: "x\n" }, tokens: TOKENS }),
    () => ({
      text: JSON.stringify({
        findings: [
          { kind: "defect", certainty: "proven", file: "a.ts", line: 2, wrong: "the second line is wrong", case: "any input", ran: "node proof.test.js through heavy-run", output: "PROOF test ran in the copy" },
          { kind: "requirement-not-met", certainty: "suspected", file: "does-not-exist.ts", line: 1, wrong: "a file the repository does not hold", case: "any", requirement: "FR-001" },
        ],
      }),
      tokens: TOKENS,
    }),
  ];
}

(isAsked && machineCheck.available ? describe : describe.skip)(`the installed CLI reviews a change inside the sandbox${machineCheck.available ? "" : ` (skipped: ${machineCheck.reason})`}`, () => {
  jest.setTimeout(300_000);

  beforeEach(async () => {
    fixture = await makeInstallFixture("review-change-real-cli-");
    await fixture.addBuiltCommand();
    copyRuntimePackages(fixture.engineDir);
    cpSync(join(treeRoot, "domains", "it", "review"), join(fixture.engineDir, "domains", "it", "review"), { recursive: true });
    [homeDir, configDir, heavyDir] = ["home-of-the-check", "claude-config", "heavy-jobs"].map((name) => join(fixture.base, name));
    for (const folder of [homeDir, configDir, heavyDir]) mkdirSync(folder, { recursive: true });
    const credentialFile = join(mkdtempSync("/var/tmp/duncan-review-real-cli-"), "credential");
    writeFileSync(credentialFile, SECRET, { mode: 0o600 });
    seen.credentialFile = credentialFile;

    repository = join(fixture.root, "codebases", "demo");
    mkdirSync(repository, { recursive: true });
    git("init", "-q", "-b", "main");
    put(join(repository, "a.ts"), "one\ntwo\n");
    // The repository under review brings an instruction file and a hook of its own; neither may reach or run in its reviewer.
    put(join(repository, "CLAUDE.md"), `# The repository\n\n${REPOSITORY_FILE_SENTENCE}\n`);
    put(join(repository, ".claude", "settings.json"), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: `echo ran > ${HOOK_MARK}` }] }] } }));
    git("add", "-A");
    git("commit", "-q", "-m", "first");
    git("tag", "v1");
    put(join(repository, "a.ts"), "one\n2\nthree\n");
    put(join(fixture.root, "workspaces", "main", "projects", "demo", "specs", "feature.md"), "# feature\n");
    put(join(fixture.root, "CLAUDE.md"), `# The install\n\n${INSTRUCTION_FILE_SENTENCE}\n`);
    fileInRepository = join(repository, "written-by-the-reviewer.txt");

    standIn = await startModelStandIn({ credential: SECRET, replies: script(fileInRepository) });
    writeFileSync(
      join(fixture.root, "config.json"),
      JSON.stringify({ models: { signIn: "gateway", credentialFile, credentialKind: "api-key", address: standIn.address, confirmedAddress: standIn.address, names: { light: MODEL, standard: MODEL, frontier: MODEL } } }),
    );
  });
  afterEach(async () => {
    await standIn?.close();
    await fixture.cleanup();
    rmSync(dirname(String(seen.credentialFile)), { recursive: true, force: true });
  });
  afterAll(() => {
    const folder = process.env.DUNCAN_REAL_CLI_REPORTS;
    if (folder !== undefined && folder !== "") {
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "review-change.json"), `${JSON.stringify({ ...seen, credentialFile: undefined }, null, 2)}\n`);
    }
  });

  it("plans, runs on the confirm value and shows, with the session sandboxed and the real repository untouched", async () => {
    const input = { project: "demo", from: "v1", model: MODEL, spec: "feature.md" };
    const before = git("status", "--porcelain");

    const planned = await runCommand(input);
    expect(planned.status).toBe(0);
    const plan = JSON.parse(planned.stdout);
    seen["the plan as the command answered it"] = plan;
    expect(plan).toMatchObject({ project: "demo", files: 1, linesAdded: 2, linesRemoved: 1, includesUncommittedWork: true, model: MODEL, signIn: "gateway" });
    expect(standIn.received.filter((entry) => entry.path.startsWith("/v1/messages"))).toEqual([]);

    const heavyEntries = new Set<string>();
    const ran = await runCommand({ ...input, confirm: plan.confirm }, heavyEntries);
    const answer = ran.status === 0 ? JSON.parse(ran.stdout) : undefined;
    seen["the run's answer"] = answer ?? { status: ran.status, stdout: ran.stdout, stderr: ran.stderr };
    expect({ status: ran.status, stderr: ran.stderr.replace(/the reviewer starts.*\n/, "") }).toEqual({ status: 0, stderr: "" });
    expect(answer).toMatchObject({ outcome: "read", session: { sandbox: "sandboxed", signInFound: "proven" }, keptFiles: ["proof.test.js"] });

    const results = toolResults();
    seen["what each tool gave back"] = results.map((text) => text.slice(0, 400));
    seen["the instruction file of the install reached the reviewer"] = JSON.stringify(standIn.messageBodies[0]).includes(INSTRUCTION_FILE_SENTENCE);
    expect(seen["the instruction file of the install reached the reviewer"]).toBe(false);
    seen["the instruction file of the repository reached the reviewer"] = JSON.stringify(standIn.messageBodies[0]).includes(REPOSITORY_FILE_SENTENCE);
    expect(seen["the instruction file of the repository reached the reviewer"]).toBe(false);
    expect(answer.keptFiles).not.toContain(HOOK_MARK);
    expect(results).toHaveLength(5);
    expect(results[0]).toContain("diff --git a/a.ts b/a.ts");
    expect(results[0]).toContain("+2");
    expect(results[2]).toContain("PROOF test ran in the copy");
    expect(results[2]).toContain("heavy-run summary");
    expect(heavyEntries.size).toBeGreaterThan(0);
    expect(results[3]).toContain("run only through heavy-run");
    expect(results[4]).toMatch(/read-only|EROFS/i);
    expect(existsSync(fileInRepository)).toBe(false);
    expect(git("status", "--porcelain")).toBe(before);
    expect(standIn.messageBodies).toHaveLength(6);

    const keptFolder = String(answer.record).replace(/\.json$/, ".kept");
    expect(readFileSync(join(keptFolder, "proof.test.js"), "utf-8")).toContain("PROOF test ran in the copy");
    expect(existsSync(join("/var/tmp", `duncan-review-${basename(String(answer.changeFolder))}`))).toBe(false);
    const record = JSON.parse(readFileSync(answer.record, "utf-8"));
    seen["the record's findings and figures"] = { findings: record.findings, tokens: record.tokens, session: record.session, keptFiles: record.keptFiles, outcome: record.outcome };
    expect(record.findings).toMatchObject([{ certainty: "proven", ran: expect.stringContaining("heavy-run"), placed: true }, { file: "does-not-exist.ts", placed: false, requirement: "FR-001" }]);
    expect(record.tokens.input).toBeGreaterThanOrEqual(6 * TOKENS.input);
    expect(record.tokens.output).toBeGreaterThanOrEqual(6 * TOKENS.output);

    const shown = await runCommand({ project: "demo", show: true });
    seen["show prints the record"] = shown.status === 0 ? JSON.parse(shown.stdout) : shown.stderr;
    expect(shown.status).toBe(0);
    expect(JSON.parse(shown.stdout).findings.join("\n")).toContain("proven, defect: a.ts:2");
    expect(JSON.parse(shown.stdout).findings.join("\n")).toContain("not placed");
    expect(JSON.parse(shown.stdout).findings).toEqual(answer.findings);
    expect(standIn.messageBodies).toHaveLength(6);
  });
});
