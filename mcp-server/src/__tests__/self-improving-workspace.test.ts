import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// apply -> metadata/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { applyInInstance, staleScanFiles } from "../self-improving/workspace-apply";
import { applyProposal } from "../self-improving/apply";
import type { Proposal } from "../self-improving/proposal";
import { initWorkspace } from "../workspaces/init";
import { loadInstance, type LoadedInstance } from "../workspaces/instance";
import { UnknownWorkspaceError } from "../workspaces/resolve";

/**
 * The self-improving loop over workspaces: a memory fact or a profile fact lands in the write target
 * (the scoped project's workspace, else the instance default, which is the one that never leaves), the
 * stale scan covers every workspace's profile unless given one, and legacy mode writes and reads where
 * it always did.
 */

let root: string;
const opts = { approved: true, date: "2026-11-02" };

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "si-workspace-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function fact(type: "memory-fact" | "profile-fact", target: string, overrides: Partial<Proposal> = {}): Proposal {
  return {
    type,
    target,
    change: "operator prefers short replies",
    evidence: [{ kind: "operator-correction", ref: "session:a#1" }],
    dedupKey: "pref:short-replies",
    confidence: 0.9,
    layer: "personal",
    ...overrides,
  };
}

async function twoWorkspaces(): Promise<LoadedInstance> {
  await initWorkspace(root, { name: "work", sphere: "work", boundary: "never-leaves" });
  await initWorkspace(root, { name: "life", sphere: "life", boundary: "may-sync" });
  await mkdir(join(root, "workspaces", "work", "projects", "acme-portal"), { recursive: true });
  await mkdir(join(root, "workspaces", "life", "projects", "garden"), { recursive: true });
  return loadInstance(root, "it");
}

const workFiles = () => join(root, "workspaces", "work", "memory");
const lifeFiles = () => join(root, "workspaces", "life", "memory");

describe("memory facts in workspace mode", () => {
  it("lands in the workspace of the project it is scoped to", async () => {
    const instance = await twoWorkspaces();
    const result = await applyInInstance(instance, fact("memory-fact", join(root, "x", "fact.md")), { ...opts, rootDir: root }, { project: "garden" });
    expect(result).toMatchObject({ workspace: "life", reason: "project" });
    expect(result.written).toEqual([join(lifeFiles(), "fact.md"), join(lifeFiles(), "MEMORY.md")]);
    expect(await readFile(join(lifeFiles(), "MEMORY.md"), "utf-8")).toContain("pref:short-replies");
    expect(existsSync(join(workFiles(), "fact.md"))).toBe(false);
    expect(existsSync(join(root, "assistant", "memory"))).toBe(false);
  });

  it("lands in the default workspace when it is scoped to nothing", async () => {
    const instance = await twoWorkspaces();
    const result = await applyInInstance(instance, fact("memory-fact", join(root, "x", "fact.md")), { ...opts, rootDir: root });
    expect(result).toMatchObject({ workspace: "work", reason: "default-unscoped" });
    expect(existsSync(join(workFiles(), "fact.md"))).toBe(true);
    expect(existsSync(join(lifeFiles(), "fact.md"))).toBe(false);
  });

  it("goes to the default workspace for a project nobody holds, and says why", async () => {
    const instance = await twoWorkspaces();
    const result = await applyInInstance(instance, fact("memory-fact", join(root, "fact.md")), { ...opts, rootDir: root }, { project: "ghost" });
    expect(result).toMatchObject({ workspace: "work", reason: "default-unresolved" });
    expect(existsSync(join(lifeFiles(), "fact.md"))).toBe(false);
  });

  it("scopes a file name that carries a project slug the way recall does", async () => {
    const instance = await twoWorkspaces();
    const named = await applyInInstance(instance, fact("memory-fact", join(root, "feedback_garden_watering.md")), { ...opts, rootDir: root });
    expect(named).toMatchObject({ workspace: "life", reason: "project" });
    const plain = await applyInInstance(instance, fact("memory-fact", join(root, "feedback_short_replies.md")), { ...opts, rootDir: root });
    expect(plain).toMatchObject({ workspace: "work", reason: "default-unscoped" });
  });

  it("honours a workspace the caller names", async () => {
    const instance = await twoWorkspaces();
    const result = await applyInInstance(instance, fact("memory-fact", join(root, "fact.md")), { ...opts, rootDir: root }, { workspace: "life" });
    expect(result).toMatchObject({ workspace: "life", reason: "workspace" });
    await expect(
      applyInInstance(instance, fact("memory-fact", join(root, "fact.md")), { ...opts, rootDir: root }, { workspace: "nowhere" }),
    ).rejects.toThrow(UnknownWorkspaceError);
  });

  it("still refuses an unapproved proposal", async () => {
    const instance = await twoWorkspaces();
    await expect(applyInInstance(instance, fact("memory-fact", join(root, "fact.md")), { approved: false, date: "2026-11-02", rootDir: root })).rejects.toThrow(/not approved/);
    expect(existsSync(join(workFiles(), "fact.md"))).toBe(false);
  });
});

describe("profile facts in workspace mode", () => {
  it("are appended to the profile of the write target, whatever target the producer named", async () => {
    const instance = await twoWorkspaces();
    await applyInInstance(instance, fact("profile-fact", join(root, "assistant", "profile.md")), { ...opts, rootDir: root }, { project: "garden" });
    expect(await readFile(join(root, "workspaces", "life", "profile.md"), "utf-8")).toContain("operator prefers short replies");
    expect(await readFile(join(root, "workspaces", "work", "profile.md"), "utf-8")).not.toContain("short replies");
    expect(existsSync(join(root, "assistant", "profile.md"))).toBe(false);

    const unscoped = await applyInInstance(instance, fact("profile-fact", join(root, "assistant", "profile.md")), { ...opts, rootDir: root });
    expect(unscoped).toMatchObject({ workspace: "work", reason: "default-unscoped", written: [join(root, "workspaces", "work", "profile.md")] });
    expect(await readFile(join(root, "workspaces", "work", "profile.md"), "utf-8")).toContain("## Self-Improving (auto-added)");
  });
});

describe("convention rules in workspace mode", () => {
  const rule = (target: string): Proposal => ({ ...fact("memory-fact", target), type: "convention-rule", layer: "product", change: "prefer early returns" });

  it("are appended to the conventions.md of the project's workspace, leaving the base unchanged", async () => {
    const instance = await twoWorkspaces();
    const basePath = join(root, "domains", "it", "conventions.md");
    await mkdir(join(root, "domains", "it"), { recursive: true });
    await writeFile(basePath, "# Conventions\n\n## Learned Conventions\n- older rule\n", "utf-8");
    const result = await applyInInstance(instance, rule(basePath), { ...opts, rootDir: root }, { project: "garden" });
    const file = join(root, "workspaces", "life", "conventions.md");
    expect(result).toEqual({ written: [file], workspace: "life", reason: "project" });
    const text = await readFile(file, "utf-8");
    expect(text).toContain("## Learned Conventions\n- prefer early returns <!-- source: self-improving-loop; added: 2026-11-02; dedup-key: pref:short-replies -->\n");
    expect(await readFile(basePath, "utf-8")).toBe("# Conventions\n\n## Learned Conventions\n- older rule\n");
    expect(existsSync(join(root, "workspaces", "work", "conventions.md"))).toBe(false);
  });

  it("go to the default workspace when scoped to nothing, appending under the existing heading", async () => {
    const instance = await twoWorkspaces();
    await applyInInstance(instance, rule(join(root, "x.md")), { ...opts, rootDir: root });
    const second = await applyInInstance(instance, { ...rule(join(root, "x.md")), change: "second rule" }, { ...opts, rootDir: root });
    expect(second).toMatchObject({ workspace: "work", reason: "default-unscoped" });
    const text = await readFile(join(root, "workspaces", "work", "conventions.md"), "utf-8");
    expect(text.match(/## Learned Conventions/g)).toHaveLength(1);
    expect(text).toMatch(/- prefer early returns .*\n- second rule /);
  });

  it("go to the root's conventions file in legacy mode, as before", async () => {
    const instance = loadInstance(root, "it");
    const result = await applyInInstance(instance, rule(join(root, "anywhere.md")), { ...opts, rootDir: root }, { project: "garden" });
    expect(result).toEqual({ written: [join(root, "domains", "it", "conventions.md")] });
  });
});

describe("legacy mode", () => {
  it("applies a memory fact into assistant/memory and a profile fact where the proposal says, exactly as applyProposal does", async () => {
    const instance = loadInstance(root, "it");
    expect(instance.mode).toBe("legacy");
    const viaInstance = await applyInInstance(instance, fact("memory-fact", join(root, "x", "fact.md")), { ...opts, rootDir: root }, { project: "garden", workspace: "life" });
    expect(viaInstance).toEqual({ written: [join(root, "assistant", "memory", "fact.md"), join(root, "assistant", "memory", "MEMORY.md")] });

    const other = await mkdtemp(join(tmpdir(), "si-workspace-direct-"));
    try {
      const direct = await applyProposal(fact("memory-fact", join(other, "x", "fact.md")), { ...opts, rootDir: other });
      expect(direct.written.map((path) => path.replace(other, ""))).toEqual(viaInstance.written.map((path) => path.replace(root, "")));
    } finally {
      await rm(other, { recursive: true, force: true });
    }

    const profile = join(root, "custom", "me.md");
    await mkdir(join(root, "custom"), { recursive: true });
    const result = await applyInInstance(instance, fact("profile-fact", profile), { ...opts, rootDir: root });
    expect(result).toEqual({ written: [profile] });
  });
});

describe("which files the stale scan reads", () => {
  it("covers every workspace's profile when none is named", async () => {
    const instance = await twoWorkspaces();
    expect(staleScanFiles(instance)).toEqual({ profiles: ["workspaces/work/profile.md", "workspaces/life/profile.md"], memoryDirs: [] });
  });

  it("covers the named workspace only", async () => {
    const instance = await twoWorkspaces();
    expect(staleScanFiles(instance, { workspace: "life", memoryDir: "assistant/memory" })).toEqual({
      profiles: ["workspaces/life/profile.md"],
      memoryDirs: ["workspaces/life/memory"],
    });
    expect(() => staleScanFiles(instance, { workspace: "nowhere" })).toThrow(UnknownWorkspaceError);
  });

  it("scans every workspace's memory folder when the memory scan is asked for with the legacy default", async () => {
    const instance = await twoWorkspaces();
    expect(staleScanFiles(instance, { memoryDir: "assistant/memory/" }).memoryDirs).toEqual(["workspaces/work/memory", "workspaces/life/memory"]);
  });

  it("uses an explicit profile file or memory folder as given", async () => {
    const instance = await twoWorkspaces();
    expect(staleScanFiles(instance, { profileFile: "somewhere/profile.md", memoryDir: "somewhere/memory" })).toEqual({
      profiles: ["somewhere/profile.md"],
      memoryDirs: ["somewhere/memory"],
    });
  });

  it("is the one profile under assistant/ in legacy mode", () => {
    const instance = loadInstance(root, "it");
    expect(staleScanFiles(instance)).toEqual({ profiles: ["assistant/profile.md"], memoryDirs: [] });
    expect(staleScanFiles(instance, { memoryDir: "assistant/memory", profileFile: "p.md" })).toEqual({ profiles: ["p.md"], memoryDirs: ["assistant/memory"] });
  });
});
