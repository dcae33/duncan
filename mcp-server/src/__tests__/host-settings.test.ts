import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// host-settings -> utils/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { HOST_SETTINGS_FILE, HOST_SETTINGS_TEMPLATE, generateHostSettings } from "../self-improving/host-settings";

/** The host's settings file generated from the engine's template, on a single root and on an install. */

const TEMPLATE = {
  env: { FLAG: "1" },
  permissions: { allow: ["Read(../**)", "Bash(ls:*)"], deny: ["Bash(git push:*)"] },
  hooks: {
    SessionStart: [{ hooks: [{ type: "command", command: 'BASH_ENV= bash "${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/load-memory.sh"' }] }],
    PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: 'BASH_ENV= bash "${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/heavy-guard.sh"', timeout: 5 }] }],
  },
  statusLine: { type: "command", command: 'BASH_ENV= bash "${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/statusline.sh"', padding: 0 },
};
const text = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

let root: string;
let engineDir: string;

async function engineWithTemplate(dir: string): Promise<void> {
  await mkdir(join(dir, "mcp-server", "templates", "product"), { recursive: true });
  await writeFile(join(dir, HOST_SETTINGS_TEMPLATE), text(TEMPLATE), "utf-8");
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "host-settings-"));
  engineDir = join(root, "engine", "1.0.0");
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const settingsFile = (): string => join(root, HOST_SETTINGS_FILE);

describe("in an install", () => {
  it("names hook commands and the status line inside the engine folder, and a second run is byte for byte the same", async () => {
    await engineWithTemplate(engineDir);
    const result = await generateHostSettings(root, engineDir);
    expect(result).toEqual({ file: settingsFile(), written: true });
    const first = await readFile(settingsFile(), "utf-8");
    const settings = JSON.parse(first);
    expect(settings.hooks.SessionStart[0].hooks[0].command).toBe('BASH_ENV= bash "${CLAUDE_PROJECT_DIR:-.}/engine/1.0.0/.claude/hooks/load-memory.sh"');
    expect(settings.statusLine.command).toContain("/engine/1.0.0/.claude/hooks/statusline.sh");
    expect(settings.permissions).toEqual(TEMPLATE.permissions);
    expect(await generateHostSettings(root, engineDir)).toEqual({ file: settingsFile(), written: false });
    expect(await readFile(settingsFile(), "utf-8")).toBe(first);
  });

  it("rewires the hooks when the engine version changes, since the old ones are generated", async () => {
    await engineWithTemplate(engineDir);
    await generateHostSettings(root, engineDir);
    const next = join(root, "engine", "1.1.0");
    await engineWithTemplate(next);
    expect((await generateHostSettings(root, next)).written).toBe(true);
    expect(await readFile(settingsFile(), "utf-8")).toContain("/engine/1.1.0/.claude/hooks/heavy-guard.sh");
    expect(await readFile(settingsFile(), "utf-8")).not.toContain("1.0.0");
  });

  it("leaves the host's local settings file untouched", async () => {
    await engineWithTemplate(engineDir);
    await mkdir(join(root, ".claude"), { recursive: true });
    const local = '{"permissions":{"allow":["Read(/mine/**)"]}}\n';
    await writeFile(join(root, ".claude", "settings.local.json"), local, "utf-8");
    await generateHostSettings(root, engineDir);
    expect(await readFile(join(root, ".claude", "settings.local.json"), "utf-8")).toBe(local);
  });

  it("leaves a file with entries of its own as it is and lists them as waiting for the migration", async () => {
    await engineWithTemplate(engineDir);
    await mkdir(join(root, ".claude"), { recursive: true });
    const own = text({ ...TEMPLATE, permissions: { allow: [...TEMPLATE.permissions.allow, "Read(/mine/**)"], deny: TEMPLATE.permissions.deny }, model: "x" });
    await writeFile(settingsFile(), own, "utf-8");
    const result = await generateHostSettings(root, engineDir);
    expect(result.written).toBe(false);
    expect(result.waitingForMigration).toEqual(['permissions.allow: "Read(/mine/**)"', 'model: "x"']);
    expect(await readFile(settingsFile(), "utf-8")).toBe(own);
  });

  it("leaves a file that is not valid JSON as it is", async () => {
    await engineWithTemplate(engineDir);
    await mkdir(join(root, ".claude"), { recursive: true });
    await writeFile(settingsFile(), "{oops", "utf-8");
    expect(await generateHostSettings(root, engineDir)).toEqual({ file: settingsFile(), written: false, waitingForMigration: ["the file is not valid JSON"] });
    expect(await readFile(settingsFile(), "utf-8")).toBe("{oops");
  });

  it("generates nothing when the engine ships no template", async () => {
    const result = await generateHostSettings(root, engineDir);
    expect(result.written).toBe(false);
    expect(result.skipped).toContain("ships no");
    expect(existsSync(settingsFile())).toBe(false);
  });
});

describe("in the single-root layout", () => {
  it("gets the template's paths unchanged when the file holds nothing of its own", async () => {
    await engineWithTemplate(root);
    await mkdir(join(root, ".claude"), { recursive: true });
    await writeFile(settingsFile(), text({ ...TEMPLATE, hooks: { SessionStart: TEMPLATE.hooks.SessionStart } }), "utf-8");
    expect(await generateHostSettings(root, root)).toEqual({ file: settingsFile(), written: true });
    expect(await readFile(settingsFile(), "utf-8")).toBe(text(TEMPLATE));
  });

  it("writes nothing for a file that already equals the template", async () => {
    await engineWithTemplate(root);
    await mkdir(join(root, ".claude"), { recursive: true });
    await writeFile(settingsFile(), text(TEMPLATE), "utf-8");
    expect(await generateHostSettings(root)).toEqual({ file: settingsFile(), written: false });
  });
});

describe("asked without writing", () => {
  it("gives the waiting list a real run gives for a file with entries of its own, and leaves it byte for byte unchanged", async () => {
    await engineWithTemplate(engineDir);
    await mkdir(join(root, ".claude"), { recursive: true });
    const own = text({ ...TEMPLATE, permissions: { allow: ["Read(/mine/**)"] } });
    await writeFile(settingsFile(), own, "utf-8");
    const asked = await generateHostSettings(root, engineDir, { dryRun: true });
    expect(await readFile(settingsFile(), "utf-8")).toBe(own);
    const real = await generateHostSettings(root, engineDir);
    expect(asked).toEqual(real);
    expect(asked.waitingForMigration).toEqual(['permissions.allow: "Read(/mine/**)"']);
  });

  it("reports a file that would be generated fresh or rewritten, and writes nothing", async () => {
    await engineWithTemplate(engineDir);
    expect(await generateHostSettings(root, engineDir, { dryRun: true })).toEqual({ file: settingsFile(), written: false, wouldWrite: true });
    expect(existsSync(settingsFile())).toBe(false);

    await generateHostSettings(root, engineDir);
    const next = join(root, "engine", "1.1.0");
    await engineWithTemplate(next);
    const before = await readFile(settingsFile(), "utf-8");
    expect(await generateHostSettings(root, next, { dryRun: true })).toEqual({ file: settingsFile(), written: false, wouldWrite: true });
    expect(await readFile(settingsFile(), "utf-8")).toBe(before);
  });
});
