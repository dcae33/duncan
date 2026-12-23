import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
// engine-paths -> mount -> skill-wrappers -> metadata/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { correctEnginePaths } from "../upgrade/engine-paths";
import { engineMentions, mentionsInNote, withoutVersionInUse } from "../workspaces/engine-mentions";

/** A note names a file of the engine without the version, so that a release leaves it right. */

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "engine-paths-version-free-"));
  await inUse("1.1.0");
  await put("workspaces/main/workspace.yaml", "name: main\nsphere: main\nboundary: never-leaves\n");
  for (const version of ["1.0.0", "1.1.0", "1.2.0"]) {
    for (const file of ["domains/it/agent-rules.md", "docs/guides/rules.md", "scripts/check.sh", "mcp-server/dist/cli.js", "UPGRADE.md"]) await put(`engine/${version}/${file}`, `${file} of ${version}\n`);
  }
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const NOTE = "workspaces/main/memory/rule.md";
const RULES = "domains/it/agent-rules.md";

async function put(path: string, text: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), text, "utf-8");
}
const read = (path: string): Promise<string> => readFile(join(root, path), "utf-8");
const inUse = (version: string): Promise<void> => put("instance.yaml", `version: 1\ndefault: main\nworkspaces:\n  - name: main\n    path: workspaces/main\nengine:\n  version: ${version}\n  migrations: []\n`);
const run = (dryRun: boolean, leave?: string[]) => correctEnginePaths({ rootDir: root, domain: "it", installed: true, dryRun, ...(leave === undefined ? {} : { leave }) });

async function corrected(text: string, file = NOTE): Promise<string> {
  await put(file, text);
  await run(false);
  return read(file);
}

describe("a path in a note", () => {
  it.each([
    ["of an older folder", `Read \`engine/1.0.0/${RULES}\`, Agent Economy.\n`, `Read \`engine/${RULES}\`, Agent Economy.\n`],
    ["of the folder in use", `Read engine/1.1.0/${RULES}.\n`, `Read engine/${RULES}.\n`],
    ["at the top of the engine folder", "See engine/1.0.0/UPGRADE.md.\n", "See engine/UPGRADE.md.\n"],
    ["that is a folder", "All of engine/1.0.0/docs/ and engine/1.0.0/docs/guides/*.md.\n", "All of engine/docs/ and engine/docs/guides/*.md.\n"],
    ["twice on a line, from two versions", `engine/1.0.0/${RULES}, engine/1.1.0/UPGRADE.md\n`, `engine/${RULES}, engine/UPGRADE.md\n`],
    ["in a command of the engine", "Run `node engine/1.0.0/mcp-server/dist/cli.js where '{}'` first.\n", "Run `./duncan where '{}'` first.\n"],
    ["in a command inside a block", "```bash\nnode engine/1.0.0/mcp-server/dist/cli.js where '{}'\n```\n", "```bash\n./duncan where '{}'\n```\n"],
  ])("%s loses its version", async (_, before, after) => {
    expect(await corrected(before)).toBe(after);
  });

  it.each([
    ["behind the at sign of an import", (version: string) => `@engine/${version}/${RULES}\n`],
    ["as the target of a link", (version: string) => `[the rules](engine/${version}/${RULES})\n`],
    ["as the target of a link given by reference", (version: string) => `[rules]: engine/${version}/${RULES}\n`],
    ["after a program", (version: string) => `Run bash engine/${version}/scripts/check.sh now.\n`],
    ["inside a block a person copies", (version: string) => `\`\`\`bash\ncp engine/${version}/UPGRADE.md .\n\`\`\`\n`],
    ["written from the machine's root", (version: string) => `See ${root}/engine/${version}/${RULES}.\n`],
  ])("%s keeps one, corrected to the folder in use", async (_, text) => {
    expect(await corrected(text("1.0.0"))).toBe(text("1.1.0"));
    expect((await run(true)).status).toBe("nothing");
  });

  it("takes each place on a line by itself", async () => {
    expect(await corrected(`[engine/1.0.0/${RULES}](engine/1.0.0/${RULES}) and engine/1.0.0/${RULES}\n`)).toBe(`[engine/${RULES}](engine/1.1.0/${RULES}) and engine/${RULES}\n`);
  });

  it.each([".claude/agents/reviewer.md", "workspaces/main/tools/read.mjs", "workspaces/main/tools/map.yaml"])("keeps a version in %s, which a program or a host resolves", async (file) => {
    expect(await corrected(`engine/1.0.0/${RULES}\n`, file)).toBe(`engine/1.1.0/${RULES}\n`);
    expect((await run(true)).status).toBe("nothing");
  });
});

describe("what stays as it was", () => {
  it("a record, a bare folder name, a path with no target and a file the person left", async () => {
    const texts: Record<string, string> = {
      "workspaces/main/projects/billing/plans/20260101-plan.md": `engine/1.0.0/${RULES} engine/1.1.0/${RULES}\n`,
      "workspaces/main/projects/billing/handover-2026-12-09.md": `engine/1.1.0/${RULES}\n`,
      "workspaces/main/memory/folder.md": "engine/1.0.0 and engine/1.1.0/ are folders.\n",
      "workspaces/main/memory/gone.md": "engine/1.0.0/domains/it/retired.md and engine/1.1.0/domains/it/retired.md\n",
      "workspaces/main/memory/left.md": `engine/1.1.0/${RULES}\n`,
    };
    for (const [file, text] of Object.entries(texts)) await put(file, text);
    await run(false, ["workspaces/main/memory/left.md"]);
    for (const [file, text] of Object.entries(texts)) expect({ file, text: await read(file) }).toEqual({ file, text });
  });

  it("the count of records, and an old folder is not held by a note that names the one in use", async () => {
    await put("workspaces/main/projects/billing/plans/20260101-plan.md", `engine/1.1.0/${RULES}\n`);
    await put(NOTE, `engine/1.1.0/${RULES}\n`);
    const report = await run(true);
    expect(report.records).toEqual([]);
    expect(report.folders.every(({ free }) => free)).toBe(true);
  });
});

describe("over releases", () => {
  it("shows in the dry run what each mention becomes and writes nothing", async () => {
    const text = `Read engine/1.0.0/${RULES}.\nAnd engine/1.1.0/UPGRADE.md.\n`;
    await put(NOTE, text);
    const report = await run(true);
    expect(report.status).toBe("pending");
    expect(report.files).toEqual([{ file: NOTE, mentions: [
      { line: 1, mention: `engine/1.0.0/${RULES}`, now: `engine/${RULES}`, text: `Read engine/1.0.0/${RULES}.` },
      { line: 2, mention: "engine/1.1.0/UPGRADE.md", now: "engine/UPGRADE.md", text: "And engine/1.1.0/UPGRADE.md." },
    ] }]);
    expect(await read(NOTE)).toBe(text);
  });

  it("leaves nothing to correct once a later version is in use", async () => {
    await put(NOTE, `Read engine/1.0.0/${RULES} and engine/1.1.0/UPGRADE.md; run node engine/1.1.0/mcp-server/dist/cli.js where.\n`);
    await run(false);
    const after = await read(NOTE);
    await inUse("1.2.0");
    expect(await run(true)).toMatchObject({ status: "nothing", files: [], left: [] });
    expect(await read(NOTE)).toBe(after);
  });
});

describe("the reading the upgrade's list and the saving of notes share", () => {
  const has = (inside: string): boolean => inside === RULES;

  it("gives the scan's mentions what they become, each place once, and one with no target as it was", () => {
    const text = `engine/1.0.0/${RULES} [r](engine/1.0.0/${RULES}) engine/1.0.0/gone.md engine/1.0.0`;
    const scanned = [RULES, RULES, "gone.md"].map((inside) => ({ line: 1, mention: `engine/1.0.0/${inside}`, now: `engine/1.1.0/${inside}` }));
    expect(mentionsInNote(text, scanned, "1.1.0", has).map(({ now }) => now)).toEqual([`engine/${RULES}`, `engine/1.1.0/${RULES}`, "engine/1.1.0/gone.md"]);
  });

  it("takes only the version in use out of a new note", () => {
    expect(withoutVersionInUse(`engine/1.1.0/${RULES} engine/1.0.0/${RULES} engine/1.1.0/gone.md`, "1.1.0", has)).toBe(`engine/${RULES} engine/1.0.0/${RULES} engine/1.1.0/gone.md`);
  });

  it("does not read a longer word or another project's folder as the engine's", () => {
    expect(engineMentions(`my-engine/1.0.0/${RULES} engine/domains/x.md engine/v2/x.md jane@engine/1.0.0/${RULES}`, "1.1.0")).toEqual([]);
  });
});
