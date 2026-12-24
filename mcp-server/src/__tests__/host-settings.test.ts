import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// host-settings -> utils/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { LIMIT_DENIALS } from "../models/limit";
import { DEVICE_DENIALS } from "../host/devices";
import { secretListDenials } from "../secrets/list";
import { SANDBOX_SETTING_DENIALS, SANDBOX_SETTING_FILE } from "../secrets/vendor-files";
import { hasBuiltCommand } from "./helpers/built-command";
import { makeInstallFixture, type InstallFixture } from "./helpers/install-fixture";
import { HOST_SETTINGS_FILE, HOST_SETTINGS_TEMPLATE, generateHostSettings, settingsNotes } from "../self-improving/host-settings";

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

/** The template as an install's file holds it: the denials of the list of secrets files are added to its own. */
const GENERATED = { ...TEMPLATE, permissions: { ...TEMPLATE.permissions, deny: [...TEMPLATE.permissions.deny, ...secretListDenials()] } };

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
    expect(settings.permissions).toEqual(GENERATED.permissions);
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

  it("let nothing of Duncan's launcher through, so the host still asks for it in a session that asks for each step", async () => {
    const shippedText = await readFile(join(__dirname, "..", "..", "templates", "product", "settings.json"), "utf-8");
    const own = await readFile(join(__dirname, "..", "..", "..", ".claude", "settings.json"), "utf-8");
    /** Whether an allowed entry covers a shell line: its words with a star for anything, or their beginning with ":*". */
    const covers = (entry: string, line: string): boolean => {
      const words = /^Bash(?:\((.*)\))?$/.exec(entry);
      if (words === null) return false;
      const pattern = (words[1] ?? "*").replace(/:\*$/, "*").replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
      return new RegExp(`^${pattern}$`).test(line);
    };
    const lines = ["./duncan proposal-save '{}'", "./duncan rules-propose '{}'", "./duncan keep '{}'", "./duncan heavy-run '{}'"];
    expect(covers("Bash(./duncan:*)", lines[0])).toBe(true);
    for (const allow of [shippedText, own].map((each) => JSON.parse(each).permissions.allow as string[])) {
      expect(allow.filter((entry) => lines.some((line) => covers(entry, line)))).toEqual([]);
    }
  });

  it("leave a person's own entry for the launcher in their local file as it is when they are made again", async () => {
    await engineWithTemplate(engineDir);
    const localFile = join(root, ".claude", "settings.local.json");
    await mkdir(join(root, ".claude"), { recursive: true });
    const local = text({ permissions: { allow: ["Bash(./duncan:*)"] } });
    await writeFile(localFile, local, "utf-8");
    expect(await generateHostSettings(root, engineDir)).toEqual({ file: settingsFile(), written: true });
    expect(await generateHostSettings(root, engineDir)).toEqual({ file: settingsFile(), written: false });
    expect(await readFile(localFile, "utf-8")).toBe(local);
    expect(await readFile(settingsFile(), "utf-8")).not.toContain("./duncan");
  });
});

describe("in the single-root layout", () => {
  it("gets the template's paths unchanged when the file holds nothing of its own", async () => {
    await engineWithTemplate(root);
    await mkdir(join(root, ".claude"), { recursive: true });
    await writeFile(settingsFile(), text({ ...TEMPLATE, hooks: { SessionStart: TEMPLATE.hooks.SessionStart } }), "utf-8");
    expect(await generateHostSettings(root, root)).toEqual({ file: settingsFile(), written: true });
    expect(await readFile(settingsFile(), "utf-8")).toBe(text(GENERATED));
  });

  it("writes nothing for a file that already equals the template", async () => {
    await engineWithTemplate(root);
    await mkdir(join(root, ".claude"), { recursive: true });
    await writeFile(settingsFile(), text(GENERATED), "utf-8");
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

  it("shipped with the engine, deny the command that shows a pairing code wherever it appears in a command line", async () => {
    for (const file of [join(__dirname, "..", "..", "templates", "product", "settings.json"), join(__dirname, "..", "..", "..", ".claude", "settings.json")]) {
      const { permissions } = JSON.parse(await readFile(file, "utf-8")) as { permissions: { deny: string[] } };
      expect(permissions.deny).toEqual(expect.arrayContaining([...DEVICE_DENIALS]));
    }
    expect(DEVICE_DENIALS).toEqual(["Bash(*devices-code*)"]);
  });

  it("deny the command wherever it appears in a command line, and edits of the file in the one form the host reads", () => {
    expect(LIMIT_DENIALS).toEqual(["Bash(*models-limit*)", "Edit(**/spending-limit.yaml)", "Edit(**/assistant/models/**)"]);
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

describe("the lines that guarded the old file that ran sessions open", () => {
  const shippedPath = join(__dirname, "..", "..", "templates", "product", "settings.json");
  const checkoutPath = join(__dirname, "..", "..", "..", ".claude", "settings.json");
  const read = async (path: string): Promise<{ permissions: { deny: string[]; allow: string[] } }> => JSON.parse(await readFile(path, "utf-8"));
  const naming = (rules: string[]): string[] => rules.filter((rule) => rule.includes(SANDBOX_SETTING_FILE));
  /** The template of the release before, which shipped the three lines after the spending limit's. */
  const previousTemplate = async (): Promise<string> => {
    const shipped = JSON.parse(await readFile(shippedPath, "utf-8")) as { permissions: { deny: string[] } };
    const at = shipped.permissions.deny.indexOf(LIMIT_DENIALS[LIMIT_DENIALS.length - 1]) + 1;
    return text({ ...shipped, permissions: { ...shipped.permissions, deny: [...shipped.permissions.deny.slice(0, at), ...SANDBOX_SETTING_DENIALS, ...shipped.permissions.deny.slice(at)] } });
  };
  const generatedBy = async (template: string, engine: string): Promise<void> => {
    await mkdir(join(engine, "mcp-server", "templates", "product"), { recursive: true });
    await writeFile(join(engine, HOST_SETTINGS_TEMPLATE), template, "utf-8");
  };

  it("are gone from the shipped settings, and nothing there names the file", async () => {
    const { permissions } = await read(shippedPath);
    expect(naming([...permissions.deny, ...permissions.allow])).toEqual([]);
  });

  it("are gone from the tree's own settings, which are what the generator makes of the template and no more", async () => {
    await generatedBy(await readFile(shippedPath, "utf-8"), root);
    expect(await generateHostSettings(root)).toEqual({ file: settingsFile(), written: true });
    // A checkout tracks what the generator makes; an exported tree carries the template itself in that place.
    expect([await readFile(settingsFile(), "utf-8"), await readFile(shippedPath, "utf-8")]).toContain(await readFile(checkoutPath, "utf-8"));
    expect(naming((await read(checkoutPath)).permissions.deny)).toEqual([]);
  });

  it("leave a file of the release before when it is generated again, in a dry run and for real", async () => {
    const oldEngine = join(root, "engine", "1.0.14");
    await generatedBy(await previousTemplate(), oldEngine);
    await generateHostSettings(root, oldEngine);
    expect((await read(settingsFile())).permissions.deny).toEqual(expect.arrayContaining([...SANDBOX_SETTING_DENIALS]));

    await generatedBy(await readFile(shippedPath, "utf-8"), engineDir);
    expect(await generateHostSettings(root, engineDir, { dryRun: true })).toEqual({ file: settingsFile(), written: false, wouldWrite: true });
    expect(await generateHostSettings(root, engineDir)).toEqual({ file: settingsFile(), written: true });
    expect(naming((await read(settingsFile())).permissions.deny)).toEqual([]);
  });

  it("are not taken for the person's own: a file with an entry of the person's names only that entry and is left as it is until the person moves it", async () => {
    const oldEngine = join(root, "engine", "1.0.14");
    await generatedBy(await previousTemplate(), oldEngine);
    await generateHostSettings(root, oldEngine);
    const generated = await read(settingsFile());
    generated.permissions.allow.push("Read(/mine/**)");
    await writeFile(settingsFile(), text(generated), "utf-8");

    await generatedBy(await readFile(shippedPath, "utf-8"), engineDir);
    expect(await generateHostSettings(root, engineDir)).toEqual({ file: settingsFile(), written: false, waitingForMigration: ['permissions.allow: "Read(/mine/**)"'] });
    expect((await read(settingsFile())).permissions.deny).toEqual(expect.arrayContaining([...SANDBOX_SETTING_DENIALS]));
  });
});

describe("the denials of the edit of a review's record", () => {
  const shippedPath = join(__dirname, "..", "..", "templates", "product", "settings.json");
  const checkoutPath = join(__dirname, "..", "..", "..", ".claude", "settings.json");
  const REVIEW_DENIALS = ["Edit(**/assistant/reviews/**)"];
  const read = async (path: string): Promise<{ permissions: { deny: string[]; allow: string[] } }> => JSON.parse(await readFile(path, "utf-8"));

  /** The shipped settings as the version before this one generated them: without the two denials. */
  async function installWithPreviousSettings(): Promise<void> {
    const shipped = await read(shippedPath);
    const previous = { ...shipped, permissions: { ...shipped.permissions, deny: shipped.permissions.deny.filter((rule) => !REVIEW_DENIALS.includes(rule)) } };
    const oldEngine = join(root, "engine", "1.0.12");
    await mkdir(join(oldEngine, "mcp-server", "templates", "product"), { recursive: true });
    await writeFile(join(oldEngine, HOST_SETTINGS_TEMPLATE), text(previous), "utf-8");
    await generateHostSettings(root, oldEngine);
    expect((await read(settingsFile())).permissions.deny).not.toContain(REVIEW_DENIALS[0]);
    await mkdir(join(engineDir, "mcp-server", "templates", "product"), { recursive: true });
    await writeFile(join(engineDir, HOST_SETTINGS_TEMPLATE), await readFile(shippedPath, "utf-8"), "utf-8");
  }

  it("are in the shipped settings and in the tree's own, after the known failures' denial, and nothing allows the folder", async () => {
    for (const path of [shippedPath, checkoutPath]) {
      const { permissions } = await read(path);
      const at = permissions.deny.indexOf("Edit(**/assistant/tests/**/known-failures.json)");
      expect(permissions.deny.slice(at + 1, at + 2)).toEqual(REVIEW_DENIALS);
      expect(permissions.allow.filter((rule) => rule.includes("assistant/reviews"))).toEqual([]);
    }
  });

  it("reach an install whose file is what the version before generated, in a dry run and for real", async () => {
    await installWithPreviousSettings();
    expect(await generateHostSettings(root, engineDir, { dryRun: true })).toEqual({ file: settingsFile(), written: false, wouldWrite: true });
    expect(await generateHostSettings(root, engineDir)).toEqual({ file: settingsFile(), written: true });
    expect((await read(settingsFile())).permissions.deny).toEqual(expect.arrayContaining(REVIEW_DENIALS));
  });

  it("keep an entry of the person's own, which holds the file as it is until the person moves it, and then arrive", async () => {
    await installWithPreviousSettings();
    const generated = await read(settingsFile());
    generated.permissions.allow.push("Read(/mine/**)");
    await writeFile(settingsFile(), text(generated), "utf-8");
    expect(await generateHostSettings(root, engineDir)).toEqual({ file: settingsFile(), written: false, waitingForMigration: ['permissions.allow: "Read(/mine/**)"'] });
    const held = await read(settingsFile());
    expect(held.permissions.allow).toContain("Read(/mine/**)");
    expect(held.permissions.deny).not.toContain(REVIEW_DENIALS[0]);

    // The person moves the entry to the host's local settings, which this generator never reads.
    held.permissions.allow = held.permissions.allow.filter((rule) => rule !== "Read(/mine/**)");
    await writeFile(settingsFile(), text(held), "utf-8");
    expect(await generateHostSettings(root, engineDir)).toEqual({ file: settingsFile(), written: true });
    expect((await read(settingsFile())).permissions.deny).toEqual(expect.arrayContaining(REVIEW_DENIALS));
  });
});

describe("the denials of the edit of the host's records", () => {
  const shippedPath = join(__dirname, "..", "..", "templates", "product", "settings.json");
  const checkoutPath = join(__dirname, "..", "..", "..", ".claude", "settings.json");
  const HOST_DENIALS = ["Edit(**/assistant/host/**)"];
  const read = async (path: string): Promise<{ permissions: { deny: string[]; allow: string[] } }> => JSON.parse(await readFile(path, "utf-8"));

  /** The settings file as the release before this one generated it, without the two denials. */
  async function installWithPreviousSettings(): Promise<void> {
    const shipped = await read(shippedPath);
    const previous = { ...shipped, permissions: { ...shipped.permissions, deny: shipped.permissions.deny.filter((rule) => !HOST_DENIALS.includes(rule)) } };
    const oldEngine = join(root, "engine", "1.0.13");
    await mkdir(join(oldEngine, "mcp-server", "templates", "product"), { recursive: true });
    await writeFile(join(oldEngine, HOST_SETTINGS_TEMPLATE), text(previous), "utf-8");
    await generateHostSettings(root, oldEngine);
    expect((await read(settingsFile())).permissions.deny).not.toContain(HOST_DENIALS[0]);
    await mkdir(join(engineDir, "mcp-server", "templates", "product"), { recursive: true });
    await writeFile(join(engineDir, HOST_SETTINGS_TEMPLATE), await readFile(shippedPath, "utf-8"), "utf-8");
  }

  it("are in the shipped settings and in the tree's own, after the reviews' denials, and nothing allows the folder", async () => {
    for (const path of [shippedPath, checkoutPath]) {
      const { permissions } = await read(path);
      const at = permissions.deny.indexOf("Edit(**/assistant/reviews/**)");
      expect(permissions.deny.slice(at + 1, at + 2)).toEqual(HOST_DENIALS);
      expect(permissions.allow.filter((rule) => rule.includes("assistant/host"))).toEqual([]);
    }
  });

  it("are gained by a file that is the previous release's generated text, in a dry run and for real", async () => {
    await installWithPreviousSettings();
    expect(await generateHostSettings(root, engineDir, { dryRun: true })).toEqual({ file: settingsFile(), written: false, wouldWrite: true });
    expect(await generateHostSettings(root, engineDir)).toEqual({ file: settingsFile(), written: true });
    expect((await read(settingsFile())).permissions.deny).toEqual(expect.arrayContaining(HOST_DENIALS));
  });

  it("keep a person's own entry: the file is held as it is and names the entry, and gains them once the person moves it", async () => {
    await installWithPreviousSettings();
    const generated = await read(settingsFile());
    generated.permissions.allow.push("Read(/mine/**)");
    await writeFile(settingsFile(), text(generated), "utf-8");
    expect(await generateHostSettings(root, engineDir)).toEqual({ file: settingsFile(), written: false, waitingForMigration: ['permissions.allow: "Read(/mine/**)"'] });
    const held = await read(settingsFile());
    expect(held.permissions.allow).toContain("Read(/mine/**)");
    expect(held.permissions.deny).not.toContain(HOST_DENIALS[0]);

    held.permissions.allow = held.permissions.allow.filter((rule) => rule !== "Read(/mine/**)");
    await writeFile(settingsFile(), text(held), "utf-8");
    expect(await generateHostSettings(root, engineDir)).toEqual({ file: settingsFile(), written: true });
    expect((await read(settingsFile())).permissions.deny).toEqual(expect.arrayContaining(HOST_DENIALS));
  });
});

describe("the file rules in the form the host never read", () => {
  const shippedPath = join(__dirname, "..", "..", "templates", "product", "settings.json");
  const checkoutPath = join(__dirname, "..", "..", "..", ".claude", "settings.json");
  const WRITE_DENIALS = ["Write(**/spending-limit.yaml)", "Write(**/assistant/models/**)", "Write(**/assistant/reviews/**)", "Write(**/assistant/host/**)"];
  const read = async (path: string): Promise<{ permissions: { deny: string[]; allow: string[] } }> => JSON.parse(await readFile(path, "utf-8"));
  /** The template of the release before, which shipped each of the four after its Edit form. */
  const previousTemplate = async (): Promise<string> => {
    const shipped = await read(shippedPath);
    const withWriteForm = (rule: string): string[] => (WRITE_DENIALS.includes(rule.replace(/^Edit\(/, "Write(")) ? [rule, rule.replace(/^Edit\(/, "Write(")] : [rule]);
    return text({ ...shipped, permissions: { ...shipped.permissions, deny: shipped.permissions.deny.flatMap(withWriteForm) } });
  };
  const generatedBy = async (template: string, engine: string): Promise<void> => {
    await mkdir(join(engine, "mcp-server", "templates", "product"), { recursive: true });
    await writeFile(join(engine, HOST_SETTINGS_TEMPLATE), template, "utf-8");
  };
  const installOfTheReleaseBefore = async (): Promise<void> => {
    const oldEngine = join(root, "engine", "1.0.18");
    await generatedBy(await previousTemplate(), oldEngine);
    await generateHostSettings(root, oldEngine);
    expect((await read(settingsFile())).permissions.deny).toEqual(expect.arrayContaining(WRITE_DENIALS));
    await generatedBy(await readFile(shippedPath, "utf-8"), engineDir);
  };

  it("are gone from the shipped settings and the tree's own, where each file keeps its Edit form", async () => {
    for (const path of [shippedPath, checkoutPath]) {
      const { deny } = (await read(path)).permissions;
      expect(deny.filter((rule) => rule.startsWith("Write("))).toEqual([]);
      expect(deny).toEqual(expect.arrayContaining(WRITE_DENIALS.map((rule) => rule.replace(/^Write\(/, "Edit("))));
    }
  });

  it("leave a file of the release before when it is generated again, in a dry run and for real", async () => {
    await installOfTheReleaseBefore();
    expect(await generateHostSettings(root, engineDir, { dryRun: true })).toEqual({ file: settingsFile(), written: false, wouldWrite: true });
    expect(await generateHostSettings(root, engineDir)).toEqual({ file: settingsFile(), written: true });
    const { deny } = (await read(settingsFile())).permissions;
    expect(deny.filter((rule) => rule.startsWith("Write("))).toEqual([]);
    expect(deny).toEqual(expect.arrayContaining(WRITE_DENIALS.map((rule) => rule.replace(/^Write\(/, "Edit("))));
  });

  it("are not taken for the person's own: a file with an entry of the person's names only that entry", async () => {
    await installOfTheReleaseBefore();
    const generated = await read(settingsFile());
    generated.permissions.allow.push("Read(/mine/**)");
    await writeFile(settingsFile(), text(generated), "utf-8");
    expect(await generateHostSettings(root, engineDir)).toEqual({ file: settingsFile(), written: false, waitingForMigration: ['permissions.allow: "Read(/mine/**)"'] });
  });
});

describe("shipped entries a person leaves out", () => {
  const ALLOWED = 'permissions.allow: "Bash(ls:*)"';
  const DENIAL = 'permissions.deny: "Bash(git push:*)"';
  const setWithout = (value: unknown): Promise<void> => writeFile(join(root, "config.json"), `${JSON.stringify({ withoutShipped: value })}\n`, "utf-8");
  const read = async (): Promise<{ permissions: { allow: string[]; deny: string[] } }> => JSON.parse(await readFile(settingsFile(), "utf-8"));

  it("leaves an allowed entry and a denial out of a generation, and says which denial", async () => {
    await engineWithTemplate(engineDir);
    await setWithout([ALLOWED, DENIAL]);
    const result = await generateHostSettings(root, engineDir);
    expect(result).toEqual({ file: settingsFile(), written: true, leftOut: [ALLOWED, DENIAL], denialsLeftOut: [DENIAL] });
    const settings = await read();
    expect(settings.permissions.allow).toEqual(["Read(../**)"]);
    expect(settings.permissions.deny).toEqual(secretListDenials());
    expect(settingsNotes(result)).toEqual([expect.stringContaining(`${DENIAL} is left out of ${HOST_SETTINGS_FILE}`)]);
    expect(settingsNotes(result)[0]).toContain("stays off");
  });

  it("changes nothing else in what it generates", async () => {
    await engineWithTemplate(engineDir);
    await generateHostSettings(root, engineDir);
    const whole = JSON.parse(await readFile(settingsFile(), "utf-8"));
    await rm(settingsFile());
    await setWithout([ALLOWED, DENIAL]);
    await generateHostSettings(root, engineDir);
    const left = await read();
    expect(left).toEqual({ ...whole, permissions: { allow: ["Read(../**)"], deny: secretListDenials() } });
  });

  it("leaves a shipped leaf value out too", async () => {
    await engineWithTemplate(engineDir);
    await setWithout(['env.FLAG: "1"']);
    await generateHostSettings(root, engineDir);
    expect(JSON.parse(await readFile(settingsFile(), "utf-8")).env).toEqual({});
  });

  it("keeps them out through an upgrade from the release before, in a dry run and for real, and again at the next", async () => {
    const before = join(root, "engine", "1.0.9");
    await engineWithTemplate(before);
    await generateHostSettings(root, before);
    expect((await read()).permissions.allow).toContain("Bash(ls:*)");
    await engineWithTemplate(engineDir);
    await setWithout([ALLOWED, DENIAL]);

    const dry = await generateHostSettings(root, engineDir, { dryRun: true });
    expect(dry).toEqual({ file: settingsFile(), written: false, wouldWrite: true, leftOut: [ALLOWED, DENIAL], denialsLeftOut: [DENIAL] });
    expect((await read()).permissions.allow).toContain("Bash(ls:*)");

    expect(await generateHostSettings(root, engineDir)).toMatchObject({ written: true, denialsLeftOut: [DENIAL] });
    expect((await read()).permissions).toEqual({ allow: ["Read(../**)"], deny: secretListDenials() });
    expect(await readFile(settingsFile(), "utf-8")).toContain("/engine/1.0.0/");

    const next = join(root, "engine", "1.0.1");
    await engineWithTemplate(next);
    expect(await generateHostSettings(root, next)).toMatchObject({ written: true });
    expect((await read()).permissions).toEqual({ allow: ["Read(../**)"], deny: secretListDenials() });
    expect(await generateHostSettings(root, next)).toMatchObject({ written: false });
  });

  it("still leaves a file with an entry of the person's own as it is, and does not count a left-out entry as theirs", async () => {
    const before = join(root, "engine", "1.0.9");
    await engineWithTemplate(before);
    await generateHostSettings(root, before);
    const generated = await read();
    generated.permissions.allow.push("Bash(mine:*)");
    await writeFile(settingsFile(), text(generated), "utf-8");
    await engineWithTemplate(engineDir);
    await setWithout([ALLOWED]);
    const result = await generateHostSettings(root, engineDir);
    expect(result).toMatchObject({ written: false, waitingForMigration: ['permissions.allow: "Bash(mine:*)"'], leftOut: [ALLOWED] });
  });

  it("reports an entry that is not shipped by name, and changes nothing else", async () => {
    await engineWithTemplate(engineDir);
    await setWithout(['permissions.allow: "Bash(nothing:*)"', DENIAL]);
    const result = await generateHostSettings(root, engineDir);
    expect(result).toEqual({ file: settingsFile(), written: true, leftOut: [DENIAL], denialsLeftOut: [DENIAL], notShipped: ['permissions.allow: "Bash(nothing:*)"'] });
    expect((await read()).permissions.allow).toEqual(["Read(../**)", "Bash(ls:*)"]);
    expect(settingsNotes(result)).toEqual([expect.stringContaining("is left out"), 'withoutShipped in config.json names permissions.allow: "Bash(nothing:*)", which Duncan does not ship: nothing was left out for it.']);
  });

  it.each([["a string", "permissions.allow"], ["an object", { a: 1 }], ["a list holding a number", [ALLOWED, 3]], ["a list holding an empty entry", [""]]])("leaves out nothing for %s, and says so", async (_name, value) => {
    await engineWithTemplate(engineDir);
    await setWithout(value);
    const result = await generateHostSettings(root, engineDir);
    expect(result.withoutShippedProblem).toContain("withoutShipped in config.json must be a list of entries");
    expect(result.leftOut).toBeUndefined();
    expect((await read()).permissions.allow).toEqual(["Read(../**)", "Bash(ls:*)"]);
    expect(settingsNotes(result)).toEqual([result.withoutShippedProblem]);
  });

  it("adds nothing to a result when no list is set", async () => {
    await engineWithTemplate(engineDir);
    expect(await generateHostSettings(root, engineDir)).toEqual({ file: settingsFile(), written: true });
  });
});

// A checkout with no build has no built command to run; a stale one is named by the way in.
const describeBuilt = hasBuiltCommand() ? describe : describe.skip;

describeBuilt("the answers of the command line", () => {
  const DENIAL_LEFT_OUT = 'permissions.deny: "Bash(git push:*)"';
  let fixture: InstallFixture;

  beforeAll(async () => {
    fixture = await makeInstallFixture("host-settings-answers-", [{ name: "main" }], { older: "1.0.0" });
    await fixture.addBuiltCommand();
    const first = fixture.runBuiltRaw(fixture.olderDir as string, "gen-init-files");
    expect({ status: first.status, stderr: first.stderr }).toEqual({ status: 0, stderr: "" });
    await writeFile(join(fixture.root, "config.json"), `${JSON.stringify({ withoutShipped: [DENIAL_LEFT_OUT, 'permissions.allow: "Bash(nothing:*)"'] })}\n`, "utf-8");
  }, 240_000);
  afterAll(() => fixture.cleanup());

  const settingsOfRoot = async (): Promise<{ permissions: { deny: string[] } }> => JSON.parse(await readFile(join(fixture.root, ".claude", "settings.json"), "utf-8"));

  it("names the denial left out, and the entry that is not shipped, in an upgrade's dry run, which writes nothing", async () => {
    const result = fixture.runBuiltRaw(fixture.engineDir, "upgrade");
    expect(result.status).toBe(0);
    const answer = JSON.parse(result.stdout);
    expect(answer.willWrite.join("\n")).toContain(`${DENIAL_LEFT_OUT} is left out of ${HOST_SETTINGS_FILE}`);
    expect(answer.willWrite.join("\n")).toContain('names permissions.allow: "Bash(nothing:*)", which Duncan does not ship');
    expect((await settingsOfRoot()).permissions.deny).toContain("Bash(git push:*)");
  }, 120_000);

  it("names them in the answer of a real upgrade, which leaves the denial out of the file", async () => {
    const result = fixture.runBuiltRaw(fixture.engineDir, "upgrade", { dryRun: false });
    expect(result.status).toBe(0);
    const answer = JSON.parse(result.stdout);
    expect(answer.needsOperator.join("\n")).toContain(`${DENIAL_LEFT_OUT} is left out of ${HOST_SETTINGS_FILE}`);
    expect((await settingsOfRoot()).permissions.deny).not.toContain("Bash(git push:*)");
  }, 120_000);

  it("names them in the answer of gen-init-files, and leaves the file as it is the second time", async () => {
    const result = fixture.runBuiltRaw(fixture.engineDir, "gen-init-files");
    expect(result.status).toBe(0);
    const answer = JSON.parse(result.stdout);
    expect(answer.hostSettings).toMatchObject({ written: false, denialsLeftOut: [DENIAL_LEFT_OUT], notShipped: ['permissions.allow: "Bash(nothing:*)"'] });
    expect(answer.notes).toHaveLength(2);
    expect(answer.notes[0]).toContain(`${DENIAL_LEFT_OUT} is left out`);
  }, 120_000);
});

describe("the send-back hook in the shipped template", () => {
  it("ends the turn of a sub-agent and of a session through the hook, with a timeout that holds a run of the suites", async () => {
    await mkdir(join(engineDir, "mcp-server", "templates", "product"), { recursive: true });
    await writeFile(join(engineDir, HOST_SETTINGS_TEMPLATE), await readFile(join(__dirname, "..", "..", HOST_SETTINGS_TEMPLATE.replace("mcp-server/", "")), "utf-8"), "utf-8");
    await generateHostSettings(root, engineDir);
    const settings = JSON.parse(await readFile(settingsFile(), "utf-8")) as { hooks: Record<string, { hooks: { command: string; timeout?: number }[] }[]> };
    const sendBack = { type: "command", command: 'BASH_ENV= bash "${CLAUDE_PROJECT_DIR:-.}/engine/1.0.0/.claude/hooks/send-back.sh"', timeout: 420 };
    expect(settings.hooks.SubagentStop).toEqual([{ hooks: [sendBack] }]);
    expect(settings.hooks.Stop[0].hooks).toContainEqual(sendBack);
    expect(settings.hooks.Stop[0].hooks[0].command).toContain("turn-marker.sh");
  });
});

describe("the secrets guard in the shipped template", () => {
  it("runs before every shell command, beside the heavy and scratchpad guards, in the template and in the checkout's own settings", async () => {
    const guard = { type: "command", command: 'BASH_ENV= bash "${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/secrets-guard.sh"', timeout: 5 };
    for (const path of [join(__dirname, "..", "..", HOST_SETTINGS_TEMPLATE.replace("mcp-server/", "")), join(__dirname, "..", "..", "..", ".claude", "settings.json")]) {
      const settings = JSON.parse(await readFile(path, "utf-8")) as { hooks: { PreToolUse: { matcher: string; hooks: { command: string }[] }[] } };
      const groups = settings.hooks.PreToolUse;
      expect(groups).toContainEqual({ matcher: "Bash|PowerShell", hooks: [guard] });
      const commands = groups.filter((group) => group.matcher.split("|").includes("Bash")).flatMap((group) => group.hooks.map((hook) => hook.command));
      expect(commands).toEqual(expect.arrayContaining([expect.stringContaining("heavy-guard.sh"), expect.stringContaining("scratchpad-guard.sh"), guard.command]));
    }
  });

  it("is named inside the engine folder of an install", async () => {
    await mkdir(join(engineDir, "mcp-server", "templates", "product"), { recursive: true });
    await writeFile(join(engineDir, HOST_SETTINGS_TEMPLATE), await readFile(join(__dirname, "..", "..", HOST_SETTINGS_TEMPLATE.replace("mcp-server/", "")), "utf-8"), "utf-8");
    await generateHostSettings(root, engineDir);
    expect(await readFile(settingsFile(), "utf-8")).toContain('/engine/1.0.0/.claude/hooks/secrets-guard.sh');
  });
});

describe("the rules guard in the shipped template", () => {
  const shippedPath = join(__dirname, "..", "..", "templates", "product", "settings.json");
  const checkoutPath = join(__dirname, "..", "..", "..", ".claude", "settings.json");
  const MATCHER = "Bash|PowerShell|Read|Write|Edit|MultiEdit|NotebookEdit|Agent|Task";
  const guard = { type: "command", command: 'BASH_ENV= bash "${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/rules-guard.sh"', timeout: 5 };
  type Settings = { permissions: { allow: string[] }; hooks: { PreToolUse: { matcher: string; hooks: { command: string }[] }[] } };
  const read = async (path: string): Promise<Settings> => JSON.parse(await readFile(path, "utf-8"));
  const namesTheGuard = (settings: Settings): boolean => settings.hooks.PreToolUse.some((group) => group.hooks.some((hook) => hook.command.includes("rules-guard.sh")));

  async function engineWithShippedTemplate(): Promise<void> {
    await mkdir(join(engineDir, "mcp-server", "templates", "product"), { recursive: true });
    await writeFile(join(engineDir, HOST_SETTINGS_TEMPLATE), await readFile(shippedPath, "utf-8"), "utf-8");
  }

  /** The settings file as 1.0.15 generated it, without the rules guard. */
  async function installWithPreviousSettings(): Promise<void> {
    const shipped = await read(shippedPath);
    const previous = { ...shipped, hooks: { ...shipped.hooks, PreToolUse: shipped.hooks.PreToolUse.filter((group) => group.matcher !== MATCHER) } };
    const oldEngine = join(root, "engine", "1.0.15");
    await mkdir(join(oldEngine, "mcp-server", "templates", "product"), { recursive: true });
    await writeFile(join(oldEngine, HOST_SETTINGS_TEMPLATE), text(previous), "utf-8");
    await generateHostSettings(root, oldEngine);
    expect(namesTheGuard(await read(settingsFile()))).toBe(false);
    await engineWithShippedTemplate();
  }

  it("runs before the shell, a read, the write tools and the start of an agent, in the template and in the checkout's own settings", async () => {
    for (const path of [shippedPath, checkoutPath]) {
      expect((await read(path)).hooks.PreToolUse).toContainEqual({ matcher: MATCHER, hooks: [guard] });
    }
  });

  it("is in the settings made for a fresh install, inside its engine folder", async () => {
    await engineWithShippedTemplate();
    expect(await generateHostSettings(root, engineDir)).toEqual({ file: settingsFile(), written: true });
    const written = await read(settingsFile());
    expect(written.hooks.PreToolUse).toContainEqual({ matcher: MATCHER, hooks: [{ ...guard, command: 'BASH_ENV= bash "${CLAUDE_PROJECT_DIR:-.}/engine/1.0.0/.claude/hooks/rules-guard.sh"' }] });
  });

  it("is gained by an install whose settings 1.0.15 made, in a dry run and for real", async () => {
    await installWithPreviousSettings();
    expect(await generateHostSettings(root, engineDir, { dryRun: true })).toEqual({ file: settingsFile(), written: false, wouldWrite: true });
    expect(namesTheGuard(await read(settingsFile()))).toBe(false);
    expect(await generateHostSettings(root, engineDir)).toEqual({ file: settingsFile(), written: true });
    expect(namesTheGuard(await read(settingsFile()))).toBe(true);
  });

  it("keeps a person's own entry: the file is held as it is and names the entry, and gains the guard once the person moves it", async () => {
    await installWithPreviousSettings();
    const generated = await read(settingsFile());
    generated.permissions.allow.push("Read(/mine/**)");
    await writeFile(settingsFile(), text(generated), "utf-8");
    expect(await generateHostSettings(root, engineDir)).toEqual({ file: settingsFile(), written: false, waitingForMigration: ['permissions.allow: "Read(/mine/**)"'] });
    const held = await read(settingsFile());
    expect(held.permissions.allow).toContain("Read(/mine/**)");
    expect(namesTheGuard(held)).toBe(false);

    held.permissions.allow = held.permissions.allow.filter((rule) => rule !== "Read(/mine/**)");
    await writeFile(settingsFile(), text(held), "utf-8");
    expect(await generateHostSettings(root, engineDir)).toEqual({ file: settingsFile(), written: true });
    expect(namesTheGuard(await read(settingsFile()))).toBe(true);
  });
});

describe("one hook before a step in place of two", () => {
  const shippedPath = join(__dirname, "..", "..", "templates", "product", "settings.json");
  const checkoutPath = join(__dirname, "..", "..", "..", ".claude", "settings.json");
  type Group = { matcher?: string; hooks: { command: string }[] };
  type Hooks = { hooks: Record<string, Group[]>; permissions: { allow: string[] } };
  const read = async (path: string): Promise<Hooks> => JSON.parse(await readFile(path, "utf-8"));
  const naming = (groups: Group[], script: string): Group[] => groups.filter((group) => group.hooks.some((entry) => entry.command.includes(script)));
  const REMINDER_BEFORE_SHELL: Group = { matcher: "Bash", hooks: [{ command: 'BASH_ENV= bash "${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/memory-reminder.sh"' }] };

  /** The shipped settings as the version before generated them: the reminder before each shell step, and the guard without the reading of a file. */
  async function installWithPreviousSettings(): Promise<void> {
    const shipped = await read(shippedPath);
    const before = shipped.hooks.PreToolUse.map((group) => (naming([group], "rules-guard.sh").length > 0 ? { ...group, matcher: "Bash|Write|Edit|MultiEdit|NotebookEdit|Agent|Task" } : group));
    const at = before.findIndex((group) => naming([group], "rules-guard.sh").length > 0);
    const previous = { ...shipped, hooks: { ...shipped.hooks, PreToolUse: [...before.slice(0, at), { ...REMINDER_BEFORE_SHELL, hooks: [{ type: "command", ...REMINDER_BEFORE_SHELL.hooks[0], timeout: 5 }] }, ...before.slice(at)] } };
    const oldEngine = join(root, "engine", "1.0.15");
    await mkdir(join(oldEngine, "mcp-server", "templates", "product"), { recursive: true });
    await writeFile(join(oldEngine, HOST_SETTINGS_TEMPLATE), text(previous), "utf-8");
    await generateHostSettings(root, oldEngine);
    expect(naming((await read(settingsFile())).hooks.PreToolUse, "memory-reminder.sh")).toHaveLength(1);
    await mkdir(join(engineDir, "mcp-server", "templates", "product"), { recursive: true });
    await writeFile(join(engineDir, HOST_SETTINGS_TEMPLATE), await readFile(shippedPath, "utf-8"), "utf-8");
  }

  it("the shipped settings and the tree's own run the reminder at the prompt only, and the rules guard before a read too", async () => {
    for (const path of [shippedPath, checkoutPath]) {
      const { hooks } = await read(path);
      expect(naming(hooks.PreToolUse, "memory-reminder.sh")).toEqual([]);
      expect(naming(hooks.UserPromptSubmit, "memory-reminder.sh")).toHaveLength(1);
      expect(naming(hooks.PreToolUse, "rules-guard.sh").map((group) => group.matcher)).toEqual(["Bash|PowerShell|Read|Write|Edit|MultiEdit|NotebookEdit|Agent|Task"]);
    }
  });

  it("a fresh install gets them so", async () => {
    await mkdir(join(engineDir, "mcp-server", "templates", "product"), { recursive: true });
    await writeFile(join(engineDir, HOST_SETTINGS_TEMPLATE), await readFile(shippedPath, "utf-8"), "utf-8");
    expect(await generateHostSettings(root, engineDir)).toEqual({ file: settingsFile(), written: true });
    const { hooks } = await read(settingsFile());
    expect(naming(hooks.PreToolUse, "memory-reminder.sh")).toEqual([]);
    expect(naming(hooks.UserPromptSubmit, "engine/1.0.0/.claude/hooks/memory-reminder.sh")).toHaveLength(1);
    expect(naming(hooks.PreToolUse, "engine/1.0.0/.claude/hooks/rules-guard.sh")[0].matcher).toContain("Read");
  });

  it("an install that had the version before loses the old entry when its settings are made again", async () => {
    await installWithPreviousSettings();
    expect(await generateHostSettings(root, engineDir)).toEqual({ file: settingsFile(), written: true });
    const { hooks } = await read(settingsFile());
    expect(naming(hooks.PreToolUse, "memory-reminder.sh")).toEqual([]);
    expect(naming(hooks.UserPromptSubmit, "memory-reminder.sh")).toHaveLength(1);
    expect(naming(hooks.PreToolUse, "rules-guard.sh")[0].matcher).toContain("Read");
  });

  it("an entry of the person's own stays, and holds the file as it is until the person moves it", async () => {
    await installWithPreviousSettings();
    const generated = await read(settingsFile());
    generated.permissions.allow.push("Read(/mine/**)");
    await writeFile(settingsFile(), text(generated), "utf-8");
    expect(await generateHostSettings(root, engineDir)).toEqual({ file: settingsFile(), written: false, waitingForMigration: ['permissions.allow: "Read(/mine/**)"'] });
    const held = await read(settingsFile());
    expect(held.permissions.allow).toContain("Read(/mine/**)");
    expect(naming(held.hooks.PreToolUse, "memory-reminder.sh")).toHaveLength(1);
  });
});

describe("the look after a shell step", () => {
  const shippedPath = join(__dirname, "..", "..", "templates", "product", "settings.json");
  const checkoutPath = join(__dirname, "..", "..", "..", ".claude", "settings.json");
  type Group = { matcher?: string; hooks: { type?: string; command: string; timeout?: number }[] };
  type Settings = { hooks: Record<string, Group[]>; permissions: { allow: string[] } };
  const read = async (path: string): Promise<Settings> => JSON.parse(await readFile(path, "utf-8"));
  const look = (settings: Settings): Group[] => settings.hooks.PostToolUse.filter((group) => group.hooks.some((entry) => entry.command.includes("rules-after.sh")));

  async function engineWithShippedTemplate(): Promise<void> {
    await mkdir(join(engineDir, "mcp-server", "templates", "product"), { recursive: true });
    await writeFile(join(engineDir, HOST_SETTINGS_TEMPLATE), await readFile(shippedPath, "utf-8"), "utf-8");
  }

  it("runs after each shell step, in the shipped settings and the tree's own, as the hooks beside it are named", async () => {
    for (const path of [shippedPath, checkoutPath]) {
      expect(look(await read(path))).toEqual([{ matcher: "Bash|PowerShell", hooks: [{ type: "command", command: 'BASH_ENV= bash "${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/rules-after.sh"', timeout: 5 }] }]);
    }
  });

  it("is in the settings made for a fresh install, inside its engine folder", async () => {
    await engineWithShippedTemplate();
    expect(await generateHostSettings(root, engineDir)).toEqual({ file: settingsFile(), written: true });
    expect(look(await read(settingsFile()))[0].hooks[0].command).toBe('BASH_ENV= bash "${CLAUDE_PROJECT_DIR:-.}/engine/1.0.0/.claude/hooks/rules-after.sh"');
  });

  it("is gained by an install whose settings the version before made", async () => {
    const shipped = await read(shippedPath);
    const previous = { ...shipped, hooks: { ...shipped.hooks, PostToolUse: shipped.hooks.PostToolUse.filter((group) => look({ ...shipped, hooks: { PostToolUse: [group] } }).length === 0) } };
    const oldEngine = join(root, "engine", "1.0.15");
    await mkdir(join(oldEngine, "mcp-server", "templates", "product"), { recursive: true });
    await writeFile(join(oldEngine, HOST_SETTINGS_TEMPLATE), text(previous), "utf-8");
    await generateHostSettings(root, oldEngine);
    expect(look(await read(settingsFile()))).toEqual([]);
    await engineWithShippedTemplate();
    expect(await generateHostSettings(root, engineDir, { dryRun: true })).toEqual({ file: settingsFile(), written: false, wouldWrite: true });
    expect(await generateHostSettings(root, engineDir)).toEqual({ file: settingsFile(), written: true });
    expect(look(await read(settingsFile()))).toHaveLength(1);
  });
});

describe("the look at a turn's end", () => {
  const shippedPath = join(__dirname, "..", "..", "templates", "product", "settings.json");
  const checkoutPath = join(__dirname, "..", "..", "..", ".claude", "settings.json");
  type Entry = { type: string; command: string; timeout: number };
  type Settings = { hooks: Record<string, { hooks: Entry[] }[]>; permissions: { allow: string[] } };
  const read = async (path: string): Promise<Settings> => JSON.parse(await readFile(path, "utf-8"));
  const look = (settings: Settings): Entry[] => settings.hooks.Stop.flatMap((group) => group.hooks).filter((entry) => entry.command.includes("rules-turn.sh"));

  async function engineWith(folder: string, template: string): Promise<string> {
    await mkdir(join(folder, "mcp-server", "templates", "product"), { recursive: true });
    await writeFile(join(folder, HOST_SETTINGS_TEMPLATE), template, "utf-8");
    return folder;
  }
  const shippedEngine = async (): Promise<string> => engineWith(engineDir, await readFile(shippedPath, "utf-8"));

  it("runs when a turn ends and not when a subagent does, in the shipped settings and the tree's own", async () => {
    for (const path of [shippedPath, checkoutPath]) {
      const settings = await read(path);
      expect(look(settings)).toEqual([{ type: "command", command: 'BASH_ENV= bash "${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/rules-turn.sh"', timeout: 5 }]);
      expect(JSON.stringify(settings.hooks.SubagentStop)).not.toContain("rules-turn.sh");
    }
  });

  it("is in the settings made for a fresh install, inside its engine folder", async () => {
    await generateHostSettings(root, await shippedEngine());
    expect(look(await read(settingsFile()))[0].command).toBe('BASH_ENV= bash "${CLAUDE_PROJECT_DIR:-.}/engine/1.0.0/.claude/hooks/rules-turn.sh"');
  });

  describe("in an install whose settings the version before made", () => {
    beforeEach(async () => {
      const previous = await read(shippedPath);
      for (const group of previous.hooks.Stop) group.hooks = group.hooks.filter((entry) => !entry.command.includes("rules-turn.sh"));
      await generateHostSettings(root, await engineWith(join(root, "engine", "1.0.15"), text(previous)));
      expect(look(await read(settingsFile()))).toEqual([]);
    });

    it("is gained when they are made again, and only named by a dry run", async () => {
      await shippedEngine();
      expect(await generateHostSettings(root, engineDir, { dryRun: true })).toEqual({ file: settingsFile(), written: false, wouldWrite: true });
      expect(await generateHostSettings(root, engineDir)).toEqual({ file: settingsFile(), written: true });
      expect(look(await read(settingsFile()))).toHaveLength(1);
    });

    it("waits where the person has an entry of their own, which is named", async () => {
      const own = await read(settingsFile());
      own.permissions.allow.push("Bash(make orders:*)");
      await writeFile(settingsFile(), text(own), "utf-8");
      expect(await generateHostSettings(root, await shippedEngine())).toMatchObject({ written: false, waitingForMigration: [expect.stringContaining("make orders")] });
      expect(look(await read(settingsFile()))).toEqual([]);
    });
  });
});

// On Windows with Git Bash the host turns its PowerShell tool off beside a denial of a Bash command, and any permission entry for PowerShell turns it on again.
describe("PowerShell in the shipped settings", () => {
  type Group = { matcher?: string; hooks: { command: string }[] };
  type Settings = { permissions: Record<string, unknown>; hooks: Record<string, Group[]> };
  const shippedPath = join(__dirname, "..", "..", "templates", "product", "settings.json");
  const paths = [shippedPath, join(__dirname, "..", "..", "..", ".claude", "settings.json")];
  const matchersOf = (settings: Settings): string[] => Object.values(settings.hooks).flat().flatMap((group) => (group.matcher === undefined ? [] : [group.matcher]));
  const read = async (path: string): Promise<Settings> => JSON.parse(await readFile(path, "utf-8")) as Settings;

  it("stands beside Bash in each matcher, before and after a step, and in no permission", async () => {
    for (const path of paths) {
      const settings = await read(path);
      const shell = matchersOf(settings).filter((matcher) => matcher.split("|").includes("Bash"));
      expect(shell).toHaveLength(5);
      for (const matcher of shell) expect(matcher.split("|")).toContain("PowerShell");
      expect(JSON.stringify(settings.permissions)).not.toContain("PowerShell");
      expect(JSON.stringify(settings.permissions)).toContain("Bash(git push:*)");
    }
  });

  it("is gained by an install whose settings an earlier release made", async () => {
    const shipped = await readFile(shippedPath, "utf-8");
    const oldEngine = join(root, "engine", "1.0.21");
    for (const [engine, template] of [[oldEngine, shipped.replaceAll("|PowerShell", "")], [engineDir, shipped]]) {
      await mkdir(join(engine, "mcp-server", "templates", "product"), { recursive: true });
      await writeFile(join(engine, HOST_SETTINGS_TEMPLATE), template, "utf-8");
    }
    await generateHostSettings(root, oldEngine);
    expect(matchersOf(await read(settingsFile())).join()).not.toContain("PowerShell");
    expect(await generateHostSettings(root, engineDir)).toEqual({ file: settingsFile(), written: true });
    expect(matchersOf(await read(settingsFile())).filter((matcher) => matcher.includes("PowerShell"))).toHaveLength(5);
  });
});
