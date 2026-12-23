import { cp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileExists } from "../utils/files.js";
import { setFrontmatterField } from "../utils/frontmatter.js";
import { contentHash } from "../utils/hash.js";
import type { LoadedInstance } from "../workspaces/instance.js";
import { SKILL_FILE, checkNameFree, layerWriteTarget, type LayerClash } from "../workspaces/layers.js";
import type { WriteReason, WriteScope } from "../workspaces/personal.js";
import { playbooksHome } from "./paths.js";

/**
 * The one step that makes a per-install change to an engine skill possible: the skill's whole folder
 * is copied from the engine into a workspace's skills folder, and the copy is changed instead. The
 * copy records the engine version and a fingerprint of the engine's SKILL.md it was taken from, so a
 * later update can tell that the copy's base has moved. The engine folder is only read.
 *
 * In legacy mode the write place is the root's own playbooks folder, which already holds the skill,
 * so the playbook itself is returned and nothing is copied.
 */

/** The frontmatter field holding the engine version a copy was taken from. */
export const COPIED_FROM_VERSION = "engine-version";
/** The frontmatter field holding the fingerprint of the engine's SKILL.md a copy was taken from. */
export const COPIED_FROM_FINGERPRINT = "engine-fingerprint";

export interface SkillCopy {
  /** Absolute SKILL.md to change. */
  file: string;
  /** The workspace holding it; absent in legacy mode. */
  workspace?: string;
  reason?: WriteReason;
  /** False when the write place already held the skill. */
  copied: boolean;
  /** Present when replace:true accepted a name another workspace holds. */
  clash?: LayerClash;
}

export interface SkillCopyOptions {
  scope?: WriteScope;
  replace?: boolean;
}

/** The workspace copy of an engine skill, made on first use. Another workspace holding the name follows the clash rule. */
export async function copyEngineSkill(instance: LoadedInstance, engineDir: string, name: string, options: SkillCopyOptions = {}): Promise<SkillCopy> {
  const target = layerWriteTarget(instance, "skills", options.scope);
  const placed = { ...(target.workspace === undefined ? {} : { workspace: target.workspace, reason: target.reason }) };
  const copyDir = join(target.path, name);
  const copyFile = join(copyDir, SKILL_FILE);
  if (await fileExists(copyFile)) return { file: copyFile, ...placed, copied: false };

  const clash = target.workspace === undefined ? undefined : checkNameFree(instance, "skills", name, target.workspace, options.replace === true);
  const sourceDir = join(playbooksHome(engineDir), name);
  const sourceText = await readFile(join(sourceDir, SKILL_FILE), "utf-8").catch(() => {
    throw new Error(`No engine skill "${name}" at ${sourceDir}`);
  });

  await cp(sourceDir, copyDir, { recursive: true });
  const versioned = setFrontmatterField(sourceText, COPIED_FROM_VERSION, instance.engine?.version ?? "unrecorded").text;
  await writeFile(copyFile, setFrontmatterField(versioned, COPIED_FROM_FINGERPRINT, contentHash(sourceText)).text, "utf-8");
  return { file: copyFile, ...placed, copied: true, ...(clash === undefined ? {} : { clash }) };
}
