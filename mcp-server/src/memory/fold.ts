/**
 * Counting logged rule uses into their files with no model. It is not a compaction run: no run is added
 * to the archive map, and each file keeps its fingerprint (counts are left out of it) and its
 * modification time, so counting uses never makes a workspace due.
 */
import { mkdirSync, readFileSync, statSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { git } from "../utils/run-git.js";
import type { LoadedInstance, LoadedWorkspace } from "../workspaces/instance.js";
import { commitPaths, countUses, foldLog, refuseUnsafeRepository, statusOf, withUseCounts } from "./compact.js";
import { ARCHIVE_DIR, MAP_FILE, memoryFileNames, readArchiveMap, readUseLog } from "./scan.js";
import { writePlain } from "../utils/plain-write.js";

export interface FoldResult {
  workspace: string;
  usesCounted: number;
  filesTouched: string[];
  usesDropped: number;
  /** The commit this made, or null when nothing was committed. */
  commit: string | null;
  note?: string;
}

export async function foldUses(instance: LoadedInstance, workspace: LoadedWorkspace, now: Date): Promise<FoldResult> {
  const directory = workspace.personalDir;
  const memoryDir = join(directory, "memory");
  const date = now.toISOString().slice(0, 10);

  await refuseUnsafeRepository(directory);

  const uses = readUseLog(instance.rootDir, memoryDir);
  if (uses.length === 0) return { workspace: workspace.name, usesCounted: 0, filesTouched: [], usesDropped: 0, commit: null, note: "no uses waiting" };

  if ((await statusOf(directory, "memory")) !== "") await commitPaths(directory, ["memory"], "Snapshot memory before counting uses");

  const kept = new Set(memoryFileNames(memoryDir));
  const counts = countUses(uses);
  const filesTouched = [...counts.keys()].filter((file) => kept.has(file)).sort();
  const usesDropped = [...counts.entries()].filter(([file]) => !kept.has(file)).reduce((total, [, entry]) => total + entry.uses, 0);

  let commit: string | null = null;
  try {
    for (const file of filesTouched) {
      const path = join(memoryDir, file);
      const before = statSync(path);
      const entry = counts.get(file) as { uses: number; date: string };
      writePlain(path, withUseCounts(readFileSync(path, "utf-8"), entry.uses, entry.date));
      utimesSync(path, before.atime, before.mtime);
    }
    const archiveDir = join(memoryDir, ARCHIVE_DIR);
    mkdirSync(archiveDir, { recursive: true });
    const map = readArchiveMap(memoryDir);
    writePlain(join(archiveDir, MAP_FILE), `${JSON.stringify({ ...map, lastFold: date }, null, 1)}\n`);

    // Uses that all named missing files on a day already recorded leave nothing to commit.
    if ((await statusOf(directory, "memory")) !== "") {
      await commitPaths(directory, ["memory"], "Count rule uses in memory");
      commit = (await git(directory, ["rev-parse", "HEAD"])).trim();
    }
  } catch (error) {
    // Everything under memory was committed before this began, so going back loses nothing of the operator's.
    await git(directory, ["reset", "-q", "HEAD", "--", "memory"]).catch(() => undefined);
    await git(directory, ["checkout", "-q", "HEAD", "--", "memory"]).catch(() => undefined);
    await git(directory, ["clean", "-fdq", "--", "memory"]).catch(() => undefined);
    throw error;
  }

  // Only now that the counts are committed do their lines leave the log; a line added meanwhile stays.
  foldLog(instance.rootDir, new Set(uses.map((use) => use.index)));

  return { workspace: workspace.name, usesCounted: uses.length - usesDropped, filesTouched, usesDropped, commit };
}
