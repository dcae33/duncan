import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { makeInstallFixture, type InstallFixture } from "./helpers/install-fixture";

/** engine-paths through its command: each mention with the line it stands on, a bare folder name left, and the files the person leaves. */

const RULE = "workspaces/main/memory/rule.md";
const LONG = "workspaces/main/memory/long.md";
const BARE = "workspaces/main/memory/bare.md";
const OTHER = "workspaces/main/memory/other.md";
const PROFILE = "workspaces/main/profile.md";

let install: InstallFixture;
const path = (file: string): string => join(install.root, file);
const read = (file: string): Promise<string> => readFile(path(file), "utf-8");
async function put(file: string, text: string): Promise<void> {
  await mkdir(dirname(path(file)), { recursive: true });
  await writeFile(path(file), text, "utf-8");
}

const RULE_TEXT = "- Read engine/1.0.0/domains/it/agent-rules.md before acting.\n";
const LONG_LINE = `${"a".repeat(180)} see engine/1.0.0/domains/it/writing.md for the words ${"b".repeat(180)}`;
const BARE_TEXT = "The engine folders engine/1.0.0 and engine/0.9.0 are in no use.\n";
const OTHER_TEXT = "- The guide engine/1.0.0/domains/it/conventions.md, as it stood.\n";

beforeEach(async () => {
  install = await makeInstallFixture("engine-paths-cli-");
  await put(RULE, RULE_TEXT);
  await put(LONG, `${LONG_LINE}\n`);
  await put(BARE, BARE_TEXT);
  await put(OTHER, OTHER_TEXT);
  await put(PROFILE, "No pointer here.\n");
});
afterEach(() => install.cleanup());

const inUse = (): string => `engine/${basename(install.engineDir)}`;

describe("engine-paths, the line of each mention, a bare folder name and the files left", () => {
  it("gives every mention of a dry run the text of its line, and cuts a long line around the mention", () => {
    const report = install.run("engine-paths", {});
    const mentions = [...report.files.flatMap((live: any) => live.mentions), ...report.left];
    expect(mentions.length).toBeGreaterThan(0);
    for (const mention of mentions) {
      expect(typeof mention.text).toBe("string");
      expect(mention.text).toContain(mention.mention);
    }
    expect(report.files.find((live: any) => live.file === RULE).mentions[0].text).toBe(RULE_TEXT.trimEnd());
    const long = report.files.find((live: any) => live.file === LONG).mentions[0].text;
    expect(LONG_LINE.length).toBeGreaterThan(200);
    expect(long.length).toBeLessThanOrEqual(200);
    expect(LONG_LINE).toContain(long);
    expect(long).toContain("engine/1.0.0/domains/it/writing.md");
  });

  it("leaves a line that names two engine folders and no file under them as it is, with both mentions under left", async () => {
    const report = install.run("engine-paths", { dryRun: false });
    expect(await read(BARE)).toBe(BARE_TEXT);
    const reason = "it names the engine folder and not a file in it";
    expect(report.left.filter((entry: any) => entry.file === BARE)).toEqual([
      { file: BARE, line: 1, mention: "engine/1.0.0", text: BARE_TEXT.trimEnd(), reason },
      { file: BARE, line: 1, mention: "engine/0.9.0", text: BARE_TEXT.trimEnd(), reason },
    ]);
  });

  it("holds the bytes of a file named in leave after an applied run, rewrites another, and names the left mentions", async () => {
    const report = install.run("engine-paths", { dryRun: false, leave: [OTHER] });
    expect(await read(OTHER)).toBe(OTHER_TEXT);
    expect(await read(RULE)).toBe(RULE_TEXT.replace("engine/1.0.0", inUse()));
    expect(report.left).toContainEqual({ file: OTHER, line: 1, mention: "engine/1.0.0/domains/it/conventions.md", text: OTHER_TEXT.trimEnd(), reason: "the person left it" });
  });

  it("refuses leave with a name that has no mention, naming it, and writes no file", async () => {
    for (const leave of [[PROFILE], ["workspaces/main/memory/missing.md"]]) {
      const result = install.runRaw("engine-paths", { dryRun: false, leave });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(leave[0]);
    }
    expect(install.runRaw("engine-paths", { leave: "everything" }).status).toBe(1);
    for (const [file, text] of [[RULE, RULE_TEXT], [OTHER, OTHER_TEXT], [LONG, `${LONG_LINE}\n`], [BARE, BARE_TEXT]]) expect(await read(file)).toBe(text);
  });

  it("writes without leave what it writes today, apart from the bare folder names", async () => {
    install.run("engine-paths", { dryRun: false });
    expect(await read(RULE)).toBe(RULE_TEXT.replace("engine/1.0.0", inUse()));
    expect(await read(OTHER)).toBe(OTHER_TEXT.replace("engine/1.0.0", inUse()));
    expect(await read(LONG)).toBe(`${LONG_LINE.replace("engine/1.0.0", inUse())}\n`);
    expect(await read(BARE)).toBe(BARE_TEXT);
  });

  it("says text, leave and the bare folder name in the line of its help", () => {
    const help = install.runRaw("--help").stdout;
    const line = help.split("\n").find((helpLine) => helpLine.trim().startsWith("engine-paths")) ?? "";
    for (const word of ["text", "leave", "names the folder"]) expect(line).toContain(word);
  });
});
