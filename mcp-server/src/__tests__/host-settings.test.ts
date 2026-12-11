import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// host-settings -> utils/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { LIMIT_DENIALS } from "../models/limit";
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

describe("a file as the release before generated it", () => {
  const RETIRED = ["Bash(curl:*)", "Bash(wget:*)"];
  const shipped = { ...TEMPLATE, permissions: { ...TEMPLATE.permissions, allow: [...TEMPLATE.permissions.allow, ...RETIRED] } };
  const oldEngine = (): string => join(root, "engine", "1.0.7");

  async function writeOldFile(extraAllow: string[] = []): Promise<void> {
    await mkdir(join(oldEngine(), "mcp-server", "templates", "product"), { recursive: true });
    await writeFile(join(oldEngine(), HOST_SETTINGS_TEMPLATE), text(shipped), "utf-8");
    await generateHostSettings(root, oldEngine());
    if (extraAllow.length > 0) {
      const generated = JSON.parse(await readFile(settingsFile(), "utf-8"));
      generated.permissions.allow.push(...extraAllow);
      await writeFile(settingsFile(), text(generated), "utf-8");
    }
    await engineWithTemplate(engineDir);
  }

  it("is rewritten for the new version, in a dry run and for real, and the retired entries go", async () => {
    await writeOldFile();
    expect(await readFile(settingsFile(), "utf-8")).toContain("/engine/1.0.7/.claude/hooks/");
    expect(await generateHostSettings(root, engineDir, { dryRun: true })).toEqual({ file: settingsFile(), written: false, wouldWrite: true });
    expect(await readFile(settingsFile(), "utf-8")).toContain("/engine/1.0.7/");
    expect(await generateHostSettings(root, engineDir)).toEqual({ file: settingsFile(), written: true });
    const rewritten = await readFile(settingsFile(), "utf-8");
    expect(rewritten).toContain("/engine/1.0.0/.claude/hooks/");
    expect(rewritten).not.toContain("1.0.7");
    expect(rewritten).not.toContain("curl");
    expect(rewritten).not.toContain("wget");
  });

  it("is left as it is when it holds an entry of the person's own, and only that entry is reported", async () => {
    await writeOldFile(["Bash(mine:*)"]);
    const before = await readFile(settingsFile(), "utf-8");
    const result = await generateHostSettings(root, engineDir);
    expect(result).toEqual({ file: settingsFile(), written: false, waitingForMigration: ['permissions.allow: "Bash(mine:*)"'] });
    expect(await readFile(settingsFile(), "utf-8")).toBe(before);
  });

  it("still counts a person's own curl rule with another address as their own", async () => {
    await writeOldFile(["Bash(curl https://example.org:*)"]);
    const result = await generateHostSettings(root, engineDir);
    expect(result.waitingForMigration).toEqual(['permissions.allow: "Bash(curl https://example.org:*)"']);
  });
});

describe("the shipped settings", () => {
  it("allow neither curl nor wget unchecked", async () => {
    const shippedText = await readFile(join(__dirname, "..", "..", "templates", "product", "settings.json"), "utf-8");
    const allow = JSON.parse(shippedText).permissions.allow as string[];
    expect(allow).not.toContain("Bash(curl:*)");
    expect(allow).not.toContain("Bash(wget:*)");
    const own = await readFile(join(__dirname, "..", "..", "..", ".claude", "settings.json"), "utf-8");
    expect(JSON.parse(own).permissions.allow).not.toContain("Bash(curl:*)");
    expect(JSON.parse(own).permissions.allow).not.toContain("Bash(wget:*)");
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

describe("the denials of the spending limit", () => {
  const read = async (path: string): Promise<{ permissions: { deny: string[]; allow: string[] } }> => JSON.parse(await readFile(path, "utf-8"));

  it("are in the shipped settings and in the checkout's own, whole, with no rule that allows the command", async () => {
    for (const path of [join(__dirname, "..", "..", "templates", "product", "settings.json"), join(__dirname, "..", "..", "..", ".claude", "settings.json")]) {
      const settings = await read(path);
      expect(settings.permissions.deny).toEqual(expect.arrayContaining([...LIMIT_DENIALS]));
      expect(settings.permissions.allow.filter((rule) => rule.includes("models-limit") || rule.includes("spending-limit"))).toEqual([]);
    }
  });

  it("deny the command wherever it appears in a command line, and edits and writes to the file", () => {
    expect(LIMIT_DENIALS).toEqual(["Bash(*models-limit*)", "Edit(**/spending-limit.yaml)", "Write(**/spending-limit.yaml)", "Edit(**/assistant/models/**)", "Write(**/assistant/models/**)"]);
  });

  describe("reach an install", () => {
    const withDenials = { ...TEMPLATE, permissions: { ...TEMPLATE.permissions, deny: [...TEMPLATE.permissions.deny, ...LIMIT_DENIALS] } };
    const oldEngine = (): string => join(root, "engine", "1.0.8");

    async function writeOldFile(extraDeny: string[] = []): Promise<void> {
      await engineWithTemplate(oldEngine());
      await generateHostSettings(root, oldEngine());
      if (extraDeny.length > 0) {
        const generated = JSON.parse(await readFile(settingsFile(), "utf-8"));
        generated.permissions.deny.push(...extraDeny);
        await writeFile(settingsFile(), text(generated), "utf-8");
      }
      await mkdir(join(engineDir, "mcp-server", "templates", "product"), { recursive: true });
      await writeFile(join(engineDir, HOST_SETTINGS_TEMPLATE), text(withDenials), "utf-8");
    }

    it("by rewriting a file as the release before generated it, in a dry run and for real", async () => {
      await writeOldFile();
      expect(await generateHostSettings(root, engineDir, { dryRun: true })).toEqual({ file: settingsFile(), written: false, wouldWrite: true });
      expect(await generateHostSettings(root, engineDir)).toEqual({ file: settingsFile(), written: true });
      expect((await read(settingsFile())).permissions.deny).toEqual(expect.arrayContaining([...LIMIT_DENIALS]));
    });

    it("by leaving a file with an entry of the person's own as it is, and reporting only that entry", async () => {
      await writeOldFile(["Bash(mine:*)"]);
      const before = await readFile(settingsFile(), "utf-8");
      expect(await generateHostSettings(root, engineDir)).toEqual({ file: settingsFile(), written: false, waitingForMigration: ['permissions.deny: "Bash(mine:*)"'] });
      expect(await readFile(settingsFile(), "utf-8")).toBe(before);
    });
  });
});
