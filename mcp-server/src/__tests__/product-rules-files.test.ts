import { readFileSync } from "node:fs";
import { copyFile, cp, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// The export regenerates the skills map, which loads the file helpers and so the configuration.
jest.mock("../config.js", () => ({ config: {} }));

import { exportProduct } from "../product/export";
import { classifyPath, loadManifest, TEMPLATE_DIR } from "../product/manifest";
import { parseDenyList } from "../product/scan";

const repoRoot = join(__dirname, "..", "..", "..");
const SHIPPED_RULE = "domains/it/rules/memory-needs-a-yes.md";
const EVENTS = "assistant/rules/events.jsonl";
const SETTINGS = "rules-settings.yaml";
const PERSONAL_RULE = "workspaces/home/memory/rules/plain-words.md";

/** A source tree with the real manifest and the templates its neutralized entries name. */
async function sourceTree(source: string): Promise<void> {
  await mkdir(source, { recursive: true });
  await copyFile(join(repoRoot, "engine-manifest.yaml"), join(source, "engine-manifest.yaml"));
  await cp(join(repoRoot, TEMPLATE_DIR), join(source, TEMPLATE_DIR), { recursive: true });
  await mkdir(join(source, "domains", "it"), { recursive: true });
  await writeFile(join(source, "domains", "it", "conventions.md"), "# Conventions\n\n## Code\n\nKeep it simple.\n");
}

async function listAll(root: string, relative = ""): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(join(root, relative), { withFileTypes: true })) {
    const path = relative === "" ? entry.name : `${relative}/${entry.name}`;
    if (entry.isDirectory()) found.push(...(await listAll(root, path)));
    else found.push(path);
  }
  return found.sort();
}

describe("the files of the rules", () => {
  it("ships the product's rules and keeps the machine data and the owner's settings to the install", async () => {
    const manifest = await loadManifest(repoRoot);
    expect(classifyPath(manifest, SHIPPED_RULE).class).toBe("engine");
    expect(classifyPath(manifest, EVENTS).class).toBe("instance");
    expect(classifyPath(manifest, SETTINGS).class).toBe("instance");
    expect(classifyPath(manifest, PERSONAL_RULE).class).toBe("instance");
  });

  it("leaves the machine data out of git, in the checkout and in a new install", () => {
    for (const file of [".gitignore", join(TEMPLATE_DIR, "gitignore")]) {
      expect(readFileSync(join(repoRoot, file), "utf-8").split("\n")).toContain("/assistant/rules/");
    }
  });

  it("exports the shipped rules and none of the rest, and scans them", async () => {
    const work = await mkdtemp(join(tmpdir(), "product-rules-files-"));
    const source = join(work, "parent");
    const put = async (path: string, content: string): Promise<void> => {
      await mkdir(dirname(join(source, path)), { recursive: true });
      await writeFile(join(source, path), content);
    };
    await sourceTree(source);
    await put(SHIPPED_RULE, "---\nname: memory-needs-a-yes\n---\n\nWhy.\n");
    await put(EVENTS, '{"rule":"memory-needs-a-yes"}\n');
    await put(SETTINGS, "off: []\n");
    await put(PERSONAL_RULE, "---\nname: plain-words\n---\n\nWhy.\n");

    const report = await exportProduct({ sourceRoot: source, target: join(work, "child"), dryRun: false, denyList: parseDenyList("version: 1\npatterns: []\n") });
    const files = await listAll(join(work, "child"));
    expect(files).toContain(SHIPPED_RULE);
    for (const kept of [EVENTS, SETTINGS, PERSONAL_RULE]) expect(files).not.toContain(kept);
    expect(report.scan.filesScanned).toBeGreaterThan(0);
    await rm(work, { recursive: true, force: true });
  });

  it("fails the export when a shipped rule holds a personal identifier", async () => {
    const work = await mkdtemp(join(tmpdir(), "product-rules-files-"));
    const source = join(work, "parent");
    await sourceTree(source);
    await mkdir(join(source, "domains", "it", "rules"), { recursive: true });
    await writeFile(join(source, SHIPPED_RULE), "---\nname: memory-needs-a-yes\n---\n\nAsked for by Jane Roe.\n");
    const denyList = parseDenyList('version: 1\npatterns:\n  - name: operator-name\n    pattern: "Jane Roe"\n');
    await expect(exportProduct({ sourceRoot: source, target: join(work, "child"), dryRun: false, denyList })).rejects.toThrow(SHIPPED_RULE);
    await rm(work, { recursive: true, force: true });
  });
});
