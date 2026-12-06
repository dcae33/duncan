import { rename } from "node:fs/promises";
import { dirname, basename, join } from "node:path";
import { writeMarkdown, readMarkdown, ensureDir, fileExists, writeYaml } from "../utils/files.js";
import type { LoadedInstance } from "../workspaces/instance.js";
import { RETIRED_MARKER, layerWriteTarget, resolveNamedItems } from "../workspaces/layers.js";
import type { WriteScope } from "../workspaces/personal.js";
import { readMetadata, joinFrontmatter } from "./metadata.js";
import { lineIdentifier } from "./line-items.js";
import { removeWrapper } from "./skill-wrappers.js";
import { syncInstanceSkillsMap } from "./skills-map.js";

/**
 * Non-destructive retire — the retire half of decay.
 *
 * Retiring a skill MOVES its directory to an archive location and marks the
 * archived copy `retired` in frontmatter. Nothing is deleted: the content (and
 * any resource files in the skill dir) is preserved and recoverable by moving it
 * back. Approval-gated: refuses without an explicit approval flag. The active
 * skills map drops the skill on the next sync, since its SKILL.md no longer lives
 * under the active skills directory.
 */

export const ARCHIVE_DIRNAME = "_archive";

export interface RetireOptions {
  /** Operator confirmation; without it nothing moves. */
  approved: boolean;
  /** ISO date stamped as retired-on. */
  date: string;
  /** Archive root; defaults to `<skillsDir>/_archive`. */
  archiveDir?: string;
  /** Optional reason recorded in frontmatter (e.g. "merged into skill:X"). */
  reason?: string;
}

export interface RetireResult {
  /** The archive directory the skill was moved to. */
  archivedTo: string;
}

/**
 * Retire a skill by archiving it. `skillFile` is the path to its SKILL.md.
 * Refuses without approval; never deletes.
 */
export async function retireSkill(skillFile: string, options: RetireOptions): Promise<RetireResult> {
  if (!options.approved) {
    throw new Error("retire refused: not approved (retire is confirm-before-persist)");
  }
  if (!(await fileExists(skillFile))) {
    throw new Error(`retire refused: "${skillFile}" not found`);
  }

  const skillDir = dirname(skillFile);
  const name = basename(skillDir);
  const skillsDir = dirname(skillDir);
  const archiveRoot = options.archiveDir ?? join(skillsDir, ARCHIVE_DIRNAME);
  const archiveSkillDir = join(archiveRoot, name);

  await ensureDir(archiveRoot);
  await rename(skillDir, archiveSkillDir); // move preserves everything in the dir

  // Mark the archived copy retired without disturbing the body.
  const archivedFile = join(archiveSkillDir, basename(skillFile));
  const { frontmatter, body } = await readMetadata(archivedFile);
  const merged: Record<string, unknown> = {
    ...frontmatter,
    retired: true,
    "retired-on": options.date,
    ...(options.reason ? { "retired-reason": options.reason } : {}),
  };
  await writeMarkdown(archivedFile, joinFrontmatter(merged, body));

  return { archivedTo: archiveSkillDir };
}

/** A workspace's skill is archived, and a name an earlier layer also holds gets a retired marker. Either way in `workspace`. */
export interface InstanceRetireResult {
  workspace: string;
  archivedTo?: string;
  marker?: string;
}

/**
 * Retire a skill of an instance with workspaces, by name. A skill a workspace holds is archived in
 * that workspace's skills folder like a playbook. A name an earlier layer holds gets a retired marker,
 * with the date and the reason, in that workspace's skills folder (the write place's for an engine
 * skill no workspace changed), so the skill underneath does not come back; nothing in the engine
 * moves. Either way its wrappers are removed and the instance's map is rebuilt.
 */
export async function retireSkillInInstance(
  instance: LoadedInstance,
  engineDir: string,
  name: string,
  options: RetireOptions,
  scope: WriteScope = {},
): Promise<InstanceRetireResult> {
  if (!options.approved) {
    throw new Error("retire refused: not approved (retire is confirm-before-persist)");
  }
  const held = resolveNamedItems(instance, engineDir, "skills").items.find((item) => item.name === name);
  if (held === undefined) throw new Error(`retire refused: no skill "${name}" in this instance`);

  const result: InstanceRetireResult = { workspace: held.workspace ?? instance.default };
  let skillsDir = dirname(held.dir);
  if (held.workspace !== undefined) {
    result.archivedTo = (await retireSkill(held.file, options)).archivedTo;
  } else {
    const target = layerWriteTarget(instance, "skills", scope);
    skillsDir = target.path;
    result.workspace = target.workspace ?? instance.default;
  }
  if (held.workspace === undefined || held.replaces.length > 0) {
    result.marker = join(skillsDir, name, RETIRED_MARKER);
    await ensureDir(dirname(result.marker));
    await writeYaml(result.marker, { "retired-on": options.date, reason: options.reason ?? "" });
  }
  await removeWrapper(instance.rootDir, name);
  await syncInstanceSkillsMap(instance.rootDir, resolveNamedItems(instance, engineDir, "skills"));
  return result;
}

export interface ArchiveFileResult {
  /** The path the file was archived to. */
  archivedTo: string;
}

/**
 * Archive a single file-based item (e.g. a memory file) non-destructively: move
 * it to an _archive sibling and mark it retired in frontmatter. Approval-gated;
 * never deletes. Used by decay for items that are files rather than skill dirs.
 */
export async function archiveFile(filePath: string, options: RetireOptions): Promise<ArchiveFileResult> {
  if (!options.approved) {
    throw new Error("archive refused: not approved (archive is confirm-before-persist)");
  }
  if (!(await fileExists(filePath))) {
    throw new Error(`archive refused: "${filePath}" not found`);
  }

  const dir = dirname(filePath);
  const name = basename(filePath);
  const archiveRoot = options.archiveDir ?? join(dir, ARCHIVE_DIRNAME);
  const archivedFile = join(archiveRoot, name);

  await ensureDir(archiveRoot);
  await rename(filePath, archivedFile);

  const { frontmatter, body } = await readMetadata(archivedFile);
  const merged: Record<string, unknown> = {
    ...frontmatter,
    retired: true,
    "retired-on": options.date,
    ...(options.reason ? { "retired-reason": options.reason } : {}),
  };
  await writeMarkdown(archivedFile, joinFrontmatter(merged, body));

  return { archivedTo: archivedFile };
}

export interface ArchiveLineResult {
  /** The file the line was removed from. */
  removedFrom: string;
  /** The archive file the line was appended to. */
  archivedTo: string;
  /** The archived line text. */
  line: string;
}

/**
 * Archive a single append-only LINE non-destructively — the line-level half of
 * decay (vs whole-file archiveFile). `target` is `file#id`: the line whose decay
 * identifier matches `id` is removed from the file and appended (with the decay
 * date + reason) to a sibling `_archive/<file>-lines.md`. The rest of the file —
 * including any `## Learned Conventions` section — is left intact. Approval-gated;
 * never deletes (the removed line lives on in the archive).
 */
export async function archiveLine(target: string, options: RetireOptions): Promise<ArchiveLineResult> {
  if (!options.approved) {
    throw new Error("archive refused: not approved (archive is confirm-before-persist)");
  }
  const hashIndex = target.lastIndexOf("#");
  if (hashIndex === -1) {
    throw new Error(`archiveLine refused: target "${target}" is not a file#id line reference`);
  }
  const filePath = target.slice(0, hashIndex);
  const id = target.slice(hashIndex + 1);
  if (!(await fileExists(filePath))) {
    throw new Error(`archive refused: "${filePath}" not found`);
  }

  const lines = (await readMarkdown(filePath)).split("\n");
  const matchIndex = lines.findIndex((line) => lineIdentifier(line) === id);
  if (matchIndex === -1) {
    throw new Error(`archive refused: line "${id}" not found in ${filePath}`);
  }

  const removed = lines[matchIndex].trim();
  lines.splice(matchIndex, 1); // drop just this bullet; the rest of the file stays intact
  await writeMarkdown(filePath, lines.join("\n"));

  const archiveRoot = options.archiveDir ?? join(dirname(filePath), ARCHIVE_DIRNAME);
  await ensureDir(archiveRoot);
  const archivedFile = join(archiveRoot, `${basename(filePath, ".md")}-lines.md`);
  const reasonNote = options.reason ? `: ${options.reason}` : "";
  const entry = `- [decayed ${options.date}${reasonNote}] ${removed}\n`;
  const existing = (await fileExists(archivedFile)) ? await readMarkdown(archivedFile) : "";
  await writeMarkdown(archivedFile, existing + entry);

  return { removedFrom: filePath, archivedTo: archivedFile, line: removed };
}
