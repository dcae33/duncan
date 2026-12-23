import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { makeRecord, writeRecord } from "../release/record";
import { hasBuiltCommand } from "./helpers/built-command";
import { fingerprint, makeInstallFixture, version, type InstallFixture } from "./helpers/install-fixture";

/**
 * The guide's route for an install, through the real command line: an older version recorded and in
 * use, the version under test unpacked beside it, and the upgrade run from the new folder's own command.
 */

const older = "1.0.0";
const details = {
  version,
  commit: "0123456789abcdef0123456789abcdef01234567",
  node: "20.0.0",
  trial: false,
  suite: { tests: 10, passed: 10, skipped: 0 },
  scan: { findings: 0 },
};
const INIT_FILES = ["CLAUDE.md", "AGENTS.md", "GEMINI.md", ".cursorrules", join(".github", "copilot-instructions.md")];
const WRAPPER_HOMES = [join(".claude", "skills"), join(".gemini", "commands"), join(".cursor", "commands")];
const MEMORY_RULE = `- Read engine/${older}/domains/it/agent-rules.md before acting.\n`;
const PLAN = `# Plan\n\nSee engine/${older}/domains/it/conventions.md first.\n`;
const LIVE_TEXT = `Read engine/${older}/domains/it/agent-rules.md first.\n`;
/** Live files of the install, by path from the root, that name the older folder. */
const LIVE_FILES = [
  join("workspaces", "main", "projects", "billing", "project.md"),
  join("workspaces", "main", "tools", "README.md"),
  join("workspaces", "main", "tools", "capture.mjs"),
  join("workspaces", "main", "tools", "helper.js"),
  join("workspaces", "main", "skills", "notes", "SKILL.md"),
  join(".claude", "agents", "reviewer.md"),
];
/** The agent file the product ships names the folder too and is not read. */
const SHIPPED_AGENT_FILE = join(".claude", "agents", "README.md");
/** Markdown in a workspace, where a path carries no version. */
const isNote = (file: string): boolean => file.startsWith("workspaces") && file.endsWith(".md");
const mentionNow = (to: string | undefined, from = older) => ({ line: 1, mention: `engine/${from}/domains/it/agent-rules.md`, now: `${to === undefined ? "engine" : `engine/${to}`}/domains/it/agent-rules.md` });
/** A memory rule that names an engine folder older than the one being left, which is no longer on disk. */
const OLDEST = "0.9.0";
const OLDEST_RULE_FILE = "workspaces/main/memory/oldest-rule.md";
const OLDEST_RULE = `- Read engine/${OLDEST}/domains/it/agent-rules.md as well.\n`;
/** What the upgrade lists with a path that resolves in the given version, in the order it lists: the same files engine-paths corrects. */
const listed = (to: string) =>
  [
    ...[...LIVE_FILES.map((file) => file.split(sep).join("/")), "workspaces/main/memory/rule.md"].map((file) => ({ file, mentions: [mentionNow(isNote(file) ? undefined : to)] })),
    { file: OLDEST_RULE_FILE, mentions: [mentionNow(undefined, OLDEST)] },
  ].sort((left, right) => (left.file < right.file ? -1 : 1));

function filesUnder(folder: string): string[] {
  if (!existsSync(folder)) return [];
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? filesUnder(join(folder, entry.name)) : [join(folder, entry.name)]));
}

/** Every generated file of the root that carries a path into an engine folder. */
function generatedFiles(root: string): string[] {
  return [
    ...INIT_FILES.map((file) => join(root, file)),
    join(root, ".claude", "settings.json"),
    join(root, "duncan"),
    ...WRAPPER_HOMES.flatMap((home) => filesUnder(join(root, home))),
  ].filter((path) => existsSync(path));
}

/** An install on the older version, its root files made by the older command, with a memory rule and a plan that name the older folder. */
async function makeRoute(prefix: string): Promise<InstallFixture> {
  const fixture = await makeInstallFixture(prefix, [{ name: "main" }], { older });
  await fixture.addBuiltCommand();
  const olderDir = fixture.olderDir as string;
  await mkdir(join(olderDir, "domains", "it", "playbooks", "retired-skill"), { recursive: true });
  await writeFile(join(olderDir, "domains", "it", "playbooks", "retired-skill", "SKILL.md"), "---\nname: retired-skill\ndescription: A skill only the older version has\n---\n\nSteps.\n", "utf-8");
  for (const command of ["gen-init-files", "sync-wrappers"]) {
    const result = fixture.runBuiltRaw(olderDir, command);
    expect({ command, status: result.status, stderr: result.stderr }).toEqual({ command, status: 0, stderr: "" });
  }
  await writeFile(join(fixture.root, "workspaces", "main", "memory", "rule.md"), MEMORY_RULE, "utf-8");
  await writeFile(join(fixture.root, OLDEST_RULE_FILE), OLDEST_RULE, "utf-8");
  await mkdir(join(fixture.root, "workspaces", "main", "projects", "billing", "plans"), { recursive: true });
  await writeFile(join(fixture.root, "workspaces", "main", "projects", "billing", "plans", "20260101-plan.md"), PLAN, "utf-8");
  for (const file of LIVE_FILES) {
    await mkdir(dirname(join(fixture.root, file)), { recursive: true });
    await writeFile(join(fixture.root, file), LIVE_TEXT, "utf-8");
  }
  await writeFile(join(fixture.root, SHIPPED_AGENT_FILE), LIVE_TEXT, "utf-8");
  writeRecord(fixture.engineDir, makeRecord(fixture.engineDir, details));
  return fixture;
}

const launcher = (fixture: InstallFixture, ...args: string[]) =>
  spawnSync(join(fixture.root, "duncan"), args, { cwd: tmpdir(), encoding: "utf-8", env: fixture.environment(), timeout: 90_000 });

/** What a host does with a registered line: start it, speak the opening of the protocol on its standard streams, read the two answers, and end the process. */
async function askServer(fixture: InstallFixture): Promise<{ serverVersion: string; toolNames: string[] }> {
  const child = spawn(join(fixture.root, "duncan"), ["mcp"], { cwd: tmpdir(), env: fixture.environment(), stdio: ["pipe", "pipe", "pipe"] });
  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
  const answers = new Map<number, any>();
  let pending = "";
  const reply = new Promise<void>((resolve) => {
    child.stdout.on("data", (chunk: Buffer) => {
      pending += chunk.toString("utf-8");
      let newline = pending.indexOf("\n");
      while (newline >= 0) {
        const message = JSON.parse(pending.slice(0, newline));
        pending = pending.slice(newline + 1);
        if (typeof message.id === "number") answers.set(message.id, message);
        if (answers.size === 2) resolve();
        newline = pending.indexOf("\n");
      }
    });
  });
  const timer = setTimeout(() => child.kill("SIGKILL"), 60_000);
  try {
    const send = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`);
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "host-stand-in", version: "1.0.0" } } });
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    await Promise.race([reply, closed]);
    return { serverVersion: answers.get(1).result.serverInfo.version, toolNames: answers.get(2).result.tools.map((tool: { name: string }) => tool.name) };
  } finally {
    clearTimeout(timer);
    child.kill("SIGTERM");
    await closed;
  }
}

// A checkout with no build has no built command to carry; a stale one is named by the way in.
const describeRoute = hasBuiltCommand() ? describe : describe.skip;

describeRoute("the route of an upgrade of an install with two engine folders", () => {
  let fixture: InstallFixture;
  let newDir: string;
  let instanceBefore: string;

  beforeAll(async () => {
    fixture = await makeRoute("upgrade-install-route-");
    newDir = fixture.engineDir;
    instanceBefore = await readFile(join(fixture.root, "instance.yaml"), "utf-8");
  }, 240_000);
  afterAll(() => fixture.cleanup());

  it("starts from files that name the older folder and an older launcher", () => {
    for (const path of generatedFiles(fixture.root).filter((file) => !file.endsWith("duncan"))) expect({ path, names: readFileSync(path, "utf-8").includes(`engine/${older}/`) }).toEqual({ path, names: true });
    const started = launcher(fixture, "upgrade", "{}");
    expect(JSON.parse(started.stdout)).toMatchObject({ engineVersion: older, status: "current" });
  }, 120_000);

  it("checks the new folder from its own command and says it is not in use", () => {
    const result = fixture.runBuiltRaw(newDir, "engine-verify");
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ engineDir: newDir, inUse: false, recorded: older, version, equal: true });
  }, 120_000);

  it("refuses an upgrade started from a command outside the root's engine folder, naming the folder it has to sit in", async () => {
    const result = fixture.runRaw("upgrade", { dryRun: false });
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stderr).error).toContain(join(fixture.root, "engine", version));
    expect(await readFile(join(fixture.root, "instance.yaml"), "utf-8")).toBe(instanceBefore);
  }, 120_000);

  it("refuses a folder that is not named after the version its command carries", async () => {
    const stray = join(fixture.root, "engine", "unpacked");
    await cp(newDir, stray, { recursive: true });
    try {
      const result = fixture.runBuiltRaw(stray, "upgrade", { dryRun: false });
      expect(result.status).toBe(1);
      expect(JSON.parse(result.stderr).error).toContain(join(fixture.root, "engine", version));
      expect(await readFile(join(fixture.root, "instance.yaml"), "utf-8")).toBe(instanceBefore);
    } finally {
      await rm(stray, { recursive: true, force: true });
    }
  }, 120_000);

  it("shows the older command the later version that is unpacked and the line that runs its upgrade", () => {
    const result = fixture.runBuiltRaw(fixture.olderDir as string, "upgrade");
    expect(result.status).toBe(0);
    const answer = JSON.parse(result.stdout);
    expect(answer).toMatchObject({ status: "current", engineVersion: older });
    expect(answer.newer).toEqual([{ version, command: `node engine/${version}/mcp-server/dist/cli.js upgrade '{}'` }]);
  }, 120_000);

  it("shows the notes of the new version, what the apply writes and the live files of every older folder, and writes nothing", () => {
    const before = fingerprint(fixture.root);
    const result = fixture.runBuiltRaw(newDir, "upgrade");
    expect(result.status).toBe(0);
    const answer = JSON.parse(result.stdout);
    expect(answer).toMatchObject({ status: "pending", dryRun: true, engineVersion: version, recordedVersion: older });
    expect(answer.notes.map((note: { version: string }) => note.version)).toContain(version);
    expect(answer.willWrite).toHaveLength(3);
    expect(answer.checkpoint).toBeUndefined();
    expect(answer.commitMessage).toBeUndefined();
    expect(`${answer.message}${answer.needsOperator.join("")}`).not.toMatch(/git|checkpoint|commit/i);
    expect(answer.stale).toEqual(listed(version));
    expect(answer.records).toEqual([{ folder: "workspaces/main/projects/billing/plans", files: 1, mentions: 1 }]);
    expect(answer.correctWith).toBe("./duncan engine-paths '{}'");
    expect(answer.needsOperator.join("\n")).toContain(answer.correctWith);
    expect(fingerprint(fixture.root)).toEqual(before);
  }, 120_000);

  it("applies from the new folder: the version is recorded and the root's files are written, with no further command", async () => {
    const result = fixture.runBuiltRaw(newDir, "upgrade", { dryRun: false });
    expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: "" });
    const answer = JSON.parse(result.stdout);
    expect(answer.status).toBe("applied");
    expect(answer.commitMessage).toBeUndefined();
    expect(answer.changed).toEqual(expect.arrayContaining(["CLAUDE.md", ".claude/settings.json", ".claude/skills/standup/SKILL.md"]));
    expect(answer.removedWrappers).toEqual(expect.arrayContaining([".claude/skills/retired-skill/SKILL.md"]));
    expect(answer.needsOperator).toEqual(
      expect.arrayContaining(["Start a new agent session, so that the host loads the new hooks and init files.", `The old engine folder engine/${older} is left as it was and may be removed once engine-paths reports it free: ./duncan engine-paths '{}'.`]),
    );
    expect(answer.needsOperator.join("\n")).not.toMatch(/may be removed\./);
    expect(answer.stale).toEqual(listed(version));
    expect(answer.stale.map((live: { file: string }) => live.file)).not.toContain(SHIPPED_AGENT_FILE.split(sep).join("/"));
    expect(answer.records).toEqual([{ folder: "workspaces/main/projects/billing/plans", files: 1, mentions: 1 }]);
    expect(answer.correctWith).toBe("./duncan engine-paths '{}'");
    expect(answer.needsOperator.join("\n")).toContain(answer.correctWith);
    expect(await readFile(join(fixture.root, "instance.yaml"), "utf-8")).toContain(`version: ${version}`);
    expect(await readFile(join(fixture.root, "workspaces", "main", "memory", "rule.md"), "utf-8")).toBe(MEMORY_RULE);
    expect(existsSync(join(fixture.root, ".claude", "skills", "retired-skill"))).toBe(false);
    expect(existsSync(join(fixture.root, "engine", older))).toBe(true);
  }, 120_000);

  it("leaves no root file naming the older folder: the five init files, the host settings, the launcher and the wrappers of the three hosts", () => {
    const files = generatedFiles(fixture.root);
    for (const path of [...INIT_FILES, join(".claude", "settings.json")]) expect(files).toContain(join(fixture.root, path));
    for (const home of WRAPPER_HOMES) expect(files.some((file) => file.startsWith(join(fixture.root, home)))).toBe(true);
    for (const path of files) {
      const text = readFileSync(path, "utf-8");
      expect({ path, older: text.includes(`engine/${older}`) }).toEqual({ path, older: false });
    }
    for (const path of [...INIT_FILES, join(".claude", "settings.json")]) expect(readFileSync(join(fixture.root, path), "utf-8")).toContain(`engine/${version}/`);
    for (const path of files.filter((file) => WRAPPER_HOMES.some((home) => file.startsWith(join(fixture.root, home))))) expect(readFileSync(path, "utf-8")).toContain(`engine/${version}/`);
  });

  it("starts the server of the new version through the registered line and lists its two tools, leaving no process", async () => {
    const answer = await askServer(fixture);
    expect(answer.serverVersion).toBe(version);
    expect(answer.toolNames.sort()).toEqual(["get_next_tasks", "sync_conventions"]);
  }, 120_000);

  it("starts the new version through the launcher, and a second upgrade answers current", () => {
    const started = launcher(fixture, "upgrade", "{}");
    expect(started.status).toBe(0);
    expect(JSON.parse(started.stdout)).toMatchObject({ status: "current", engineVersion: version, recordedVersion: version });
    const again = fixture.runBuiltRaw(newDir, "upgrade", { dryRun: false });
    expect(JSON.parse(again.stdout)).toMatchObject({ status: "current", changed: [] });
    const verified = launcher(fixture, "engine-verify");
    expect(JSON.parse(verified.stdout)).toMatchObject({ engineDir: newDir, inUse: true, recorded: version, equal: true });
  }, 120_000);

  it("corrects the live file the upgrade listed through the line it gave, touching no record, and a second run lists nothing", async () => {
    const planPath = join(fixture.root, "workspaces", "main", "projects", "billing", "plans", "20260101-plan.md");
    const before = fingerprint(fixture.root);
    const dry = JSON.parse(launcher(fixture, "engine-paths", "{}").stdout);
    expect(dry.status).toBe("pending");
    // engine-paths shows each line too; the upgrade's list names the same mentions without it.
    const withoutText = dry.files.map((live: any) => ({ ...live, mentions: live.mentions.map(({ text: _line, ...mention }: any) => mention) }));
    expect(withoutText).toEqual(listed(version));
    expect(dry.files.flatMap((live: any) => live.mentions).every((mention: any) => mention.text.includes(mention.mention))).toBe(true);
    expect(fingerprint(fixture.root)).toEqual(before);

    const applied = JSON.parse(launcher(fixture, "engine-paths", '{"dryRun":false}').stdout);
    expect(applied.status).toBe("applied");
    expect(await readFile(join(fixture.root, "workspaces", "main", "memory", "rule.md"), "utf-8")).toBe(MEMORY_RULE.replace(`engine/${older}/`, "engine/"));
    expect(await readFile(join(fixture.root, OLDEST_RULE_FILE), "utf-8")).toBe(OLDEST_RULE.replace(`engine/${OLDEST}/`, "engine/"));
    for (const file of LIVE_FILES) expect(await readFile(join(fixture.root, file), "utf-8")).toBe(LIVE_TEXT.replace(`engine/${older}/`, isNote(file) ? "engine/" : `engine/${version}/`));
    expect(await readFile(join(fixture.root, SHIPPED_AGENT_FILE), "utf-8")).toBe(LIVE_TEXT);
    expect(await readFile(planPath, "utf-8")).toBe(PLAN);
    expect(generatedFiles(fixture.root).map((path) => readFileSync(path, "utf-8")).join("")).not.toContain(`engine/${older}`);

    const again = JSON.parse(launcher(fixture, "engine-paths", "{}").stdout);
    expect(again).toMatchObject({ status: "nothing", files: [] });
  }, 120_000);
});

describeRoute("the route in an install whose root is a repository", () => {
  let fixture: InstallFixture;

  beforeAll(async () => {
    fixture = await makeRoute("upgrade-install-route-git-");
    await mkdir(join(fixture.root, ".git"));
  }, 240_000);
  afterAll(() => fixture.cleanup());

  it("keeps the checkpoint and the commit line, and still asks for a new session", () => {
    const dry = JSON.parse(fixture.runBuiltRaw(fixture.engineDir, "upgrade").stdout);
    expect(dry.checkpoint).toBe(`git branch checkpoint/before-upgrade-${version}`);
    const applied = JSON.parse(fixture.runBuiltRaw(fixture.engineDir, "upgrade", { dryRun: false }).stdout);
    expect(applied.status).toBe("applied");
    expect(applied.commitMessage).toBe(`Upgrade to engine ${version}`);
    expect(applied.needsOperator.join("\n")).toMatch(/git status and git diff/);
    expect(applied.needsOperator).toContain("Start a new agent session, so that the host loads the new hooks and init files.");
  }, 240_000);
});
