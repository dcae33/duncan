import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { RELEASE_FILE, listFolder, makeRecord, writeRecord, type ReleaseDetails, type ReleaseRecord } from "./record.js";

/**
 * Writing the archive: the release record into the staged folder, the folder packed with the system's
 * tar, and a checksum file beside the archive. The archive's entries sit at the top level with no
 * wrapping folder, so it unpacks straight into engine/{version}/.
 */

export interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Starts an outside program. Every one the release code uses goes through this, so a test can replace it. */
export type Runner = (command: string, args: string[], options?: { cwd?: string; input?: string; env?: NodeJS.ProcessEnv }) => RunResult;

export const runProgram: Runner = (command, args, options = {}) => {
  const result = spawnSync(command, args, { cwd: options.cwd, input: options.input, env: options.env, encoding: "utf-8", maxBuffer: 256 * 1024 * 1024 });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.error === undefined ? (result.stderr ?? "") : `${result.error.message}\n${result.stderr ?? ""}` };
};

export interface ArchiveResult {
  archivePath: string;
  checksumPath: string;
  record: ReleaseRecord;
}

/** duncan-{version}.tar.gz, or duncan-{version}-trial.tar.gz for a trial. */
export function archiveName(version: string, trial: boolean): string {
  return `duncan-${version}${trial ? "-trial" : ""}.tar.gz`;
}

export function sha256OfFile(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** Write the record into the staged folder, pack it into the target folder and write the checksum file beside the archive. */
export async function packArchive(stageDir: string, targetDir: string, details: ReleaseDetails, run: Runner = runProgram): Promise<ArchiveResult> {
  const record = makeRecord(stageDir, details);
  writeRecord(stageDir, record);

  await mkdir(targetDir, { recursive: true });
  const archivePath = join(targetDir, archiveName(details.version, details.trial));
  // Entries are named one by one in path order, so none carries a wrapping folder.
  const entries = [RELEASE_FILE, ...listFolder(stageDir).map((entry) => entry.path)].sort();
  const packed = run("tar", ["--create", "--gzip", "--file", archivePath, "--directory", stageDir, "--no-recursion", "--null", "--files-from", "-", "--owner=0", "--group=0", "--numeric-owner", "--mtime=@0"], {
    input: entries.join("\0"),
  });
  if (packed.status !== 0) throw new Error(`tar failed packing ${archivePath}: ${packed.stderr.trim()}`);

  const checksumPath = `${archivePath}.sha256`;
  await writeFile(checksumPath, `${sha256OfFile(archivePath)}  ${archiveName(details.version, details.trial)}\n`, "utf-8");
  return { archivePath, checksumPath, record };
}

/** On Windows the system's own tar, since the one of Git Bash takes the letter of a drive for another machine. */
const TAR = process.platform === "win32" ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";

/** Lay an archive down into a folder that is empty or does not exist yet. */
export async function unpackArchive(archivePath: string, folder: string, run: Runner = runProgram): Promise<void> {
  if (existsSync(folder) && readdirSync(folder).length > 0) throw new Error(`${folder} is not empty, so the archive is not unpacked into it.`);
  await mkdir(folder, { recursive: true });
  const unpacked = run(TAR, ["--extract", "--gzip", "--file", archivePath, "--directory", folder]);
  if (unpacked.status !== 0) throw new Error(`tar failed unpacking ${archivePath}: ${unpacked.stderr.trim()}`);
}
