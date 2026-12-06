import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync, readlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { z } from "zod";

/**
 * The release record: release.yaml at the top of an engine folder. It says which release the folder
 * is and lists every other file with its SHA-256, so the folder can be checked against it. It holds no
 * build time, because two builds of one commit must give the same record.
 */

export const RELEASE_FILE = "release.yaml";

export class ReleaseRecordError extends Error {}

const fileEntrySchema = z.union([
  z.object({ path: z.string().min(1), sha256: z.string().regex(/^[0-9a-f]{64}$/) }).strict(),
  z.object({ path: z.string().min(1), link: z.string() }).strict(),
]);

const recordSchema = z
  .object({
    version: z.string().min(1),
    commit: z.string().min(1),
    node: z.string().min(1),
    trial: z.boolean(),
    suite: z.object({ tests: z.number().int().min(0), passed: z.number().int().min(0), skipped: z.number().int().min(0) }).strict(),
    scan: z.object({ findings: z.number().int().min(0) }).strict(),
    files: z.array(fileEntrySchema),
  })
  .strict();

export type ReleaseRecord = z.infer<typeof recordSchema>;
export type ReleaseFileEntry = ReleaseRecord["files"][number];
export type ReleaseDetails = Omit<ReleaseRecord, "files">;

export interface FolderComparison {
  missing: string[];
  changed: string[];
  added: string[];
}

function collectFiles(folder: string, prefix: string, entries: ReleaseFileEntry[]): void {
  for (const name of readdirSync(join(folder, prefix))) {
    const path = prefix === "" ? name : `${prefix}/${name}`;
    const stat = lstatSync(join(folder, path));
    if (stat.isSymbolicLink()) entries.push({ path, link: readlinkSync(join(folder, path)) });
    else if (stat.isDirectory()) collectFiles(folder, path, entries);
    else if (path !== RELEASE_FILE) entries.push({ path, sha256: createHash("sha256").update(readFileSync(join(folder, path))).digest("hex") });
  }
}

/** Every file and link of the folder except the record itself, in path order. */
export function listFolder(folder: string): ReleaseFileEntry[] {
  const entries: ReleaseFileEntry[] = [];
  collectFiles(folder, "", entries);
  return entries.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
}

export function makeRecord(folder: string, details: ReleaseDetails): ReleaseRecord {
  return { ...details, files: listFolder(folder) };
}

export function writeRecord(folder: string, record: ReleaseRecord): void {
  writeFileSync(join(folder, RELEASE_FILE), stringifyYaml(recordSchema.parse(record)), "utf-8");
}

/** The record of the folder, or null when it has none. A record that does not fit its shape is an error naming the field. */
export function readRecord(folder: string): ReleaseRecord | null {
  const path = join(folder, RELEASE_FILE);
  if (!existsSync(path)) return null;
  let raw: unknown;
  try {
    raw = parseYaml(readFileSync(path, "utf-8"));
  } catch (error) {
    throw new ReleaseRecordError(`${RELEASE_FILE} is not valid YAML: ${(error as Error).message}`);
  }
  const parsed = recordSchema.safeParse(raw);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => `${issue.path.length > 0 ? issue.path.join(".") : "(record)"}: ${issue.message}`);
    throw new ReleaseRecordError(`${RELEASE_FILE} is malformed: ${problems.join("; ")}`);
  }
  return parsed.data;
}

const entryKey = (entry: ReleaseFileEntry): string => ("link" in entry ? `link ${entry.link}` : `file ${entry.sha256}`);

export function compareFolder(folder: string, record: ReleaseRecord): FolderComparison {
  const found = new Map(listFolder(folder).map((entry) => [entry.path, entryKey(entry)]));
  const recorded = new Map(record.files.map((entry) => [entry.path, entryKey(entry)]));
  return {
    missing: [...recorded.keys()].filter((path) => !found.has(path)),
    changed: [...recorded].filter(([path, key]) => found.has(path) && found.get(path) !== key).map(([path]) => path),
    added: [...found.keys()].filter((path) => !recorded.has(path)),
  };
}
