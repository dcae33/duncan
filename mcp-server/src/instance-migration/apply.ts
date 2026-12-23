import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { chmod, lstat, mkdir, readFile, readdir, readlink, rename, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { stringify as stringifyYaml } from "yaml";
import { layInstall } from "../workspaces/install-init.js";
import { RECEIPT_FILE } from "../workspaces/instance.js";
import { hashFile } from "./inventory.js";
import { MigrationRefusal, type MigrationPlan } from "./plan.js";
import { pointerRewrites } from "./worktrees.js";

/**
 * Carrying out a plan. Everything is written inside the new folder and nothing inside its engine
 * folder; the old root is only read. Files are copied one at a time as streams, each checked against
 * the hash of its source, so memory stays flat on trees of several gigabytes. The install is laid
 * down last. A run that stopped can be started again: what is in place with the same content is
 * skipped.
 */

export interface ApplyOptions {
  /** One line per tree and step, not per file. */
  progress?: (message: string) => void;
  /** Called before each step with its name; a throw stops the run there. */
  beforeStep?: (step: string) => void | Promise<void>;
}

export interface ApplyResult {
  copied: number;
  skipped: number;
  written: string[];
}

async function copyFileChecked(source: string, target: string): Promise<void> {
  const stats = await lstat(source);
  const partial = `${target}.duncan-partial`;
  const hash = createHash("sha256");
  const counting = new Transform({
    transform(chunk, _encoding, done) {
      hash.update(chunk as Buffer);
      done(null, chunk);
    },
  });
  await pipeline(createReadStream(source), counting, createWriteStream(partial));
  if ((await hashFile(partial)) !== hash.digest("hex")) {
    await rm(partial, { force: true });
    throw new Error(`The copy of ${source} does not match its source.`);
  }
  await chmod(partial, stats.mode & 0o7777);
  await utimes(partial, stats.atime, stats.mtime);
  await rename(partial, target);
}

async function sameFile(source: string, target: string): Promise<boolean> {
  try {
    const [from, to] = [await lstat(source), await lstat(target)];
    if (from.isSymbolicLink() || to.isSymbolicLink()) return from.isSymbolicLink() && to.isSymbolicLink() && (await readlink(source)) === (await readlink(target));
    return to.isFile() && from.size === to.size && (await hashFile(source)) === (await hashFile(target));
  } catch {
    return false;
  }
}

/** Copy one file or link, or skip it when the same is already in place. Returns whether it was copied. */
async function copyOne(source: string, target: string): Promise<boolean> {
  if (await sameFile(source, target)) return false;
  await mkdir(dirname(target), { recursive: true });
  const stats = await lstat(source);
  if (stats.isSymbolicLink()) await symlink(await readlink(source), target);
  else if (stats.isFile()) await copyFileChecked(source, target);
  else throw new Error(`${source} is neither a file, a link nor a folder, so it cannot be copied.`);
  return true;
}

async function copyTree(source: string, target: string, skipped: (path: string) => boolean, prefix: string, count: ApplyResult): Promise<void> {
  await mkdir(target, { recursive: true });
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (skipped(path)) continue;
    if (entry.isDirectory()) {
      await copyTree(join(source, entry.name), join(target, entry.name), skipped, path, count);
      await chmod(join(target, entry.name), (await lstat(join(source, entry.name))).mode & 0o7777);
    } else if (await copyOne(join(source, entry.name), join(target, entry.name))) count.copied += 1;
    else count.skipped += 1;
  }
}

export async function applyMigration(plan: MigrationPlan, options: ApplyOptions = {}): Promise<ApplyResult> {
  if (plan.conflicts.length > 0) throw new MigrationRefusal(`${plan.conflicts.length} conflicts stop the run before the first write: ${plan.conflicts.map((conflict) => conflict.path).slice(0, 5).join(", ")}`);
  // The only place a path of the new folder is made absolute, so nothing can be written outside it or inside the engine folder.
  const target = (path: string): string => {
    const absolute = resolve(plan.newRoot, path);
    if (!absolute.startsWith(plan.newRoot + sep)) throw new Error(`${path} lies outside the new folder, which is the only place the migration writes.`);
    if (absolute === plan.engineDir || absolute.startsWith(plan.engineDir + sep)) throw new Error(`${path} lies inside the engine folder, which is never written.`);
    return absolute;
  };
  const result: ApplyResult = { copied: 0, skipped: 0, written: [] };
  const step = async (name: string): Promise<void> => {
    await options.beforeStep?.(name);
  };

  await mkdir(plan.newRoot, { recursive: true });
  await writeFile(target(RECEIPT_FILE), stringifyYaml({ status: "unfinished", from: plan.oldRoot }), "utf-8");

  // A pointer file already rewritten by a run that stopped is left as it is, not copied over.
  const rewrites = pointerRewrites(plan.worktrees, plan.newRoot);
  const rewritten = new Set<string>();
  for (const [path, rewrite] of rewrites) if (existsSync(target(path)) && (await readFile(target(path), "utf-8")) === rewrite.text) rewritten.add(path);

  for (const item of plan.table.filter((entry) => entry.kind !== "carried")) {
    await step(`copy:${item.from}`);
    const source = join(plan.oldRoot, item.from);
    const destination = target(item.to);
    const exclude = item.exclude ?? [];
    const isSkipped = (path: string): boolean => rewritten.has(`${item.from}/${path}`) || exclude.some((left) => left === `${item.from}/${path}` || `${item.from}/${path}`.startsWith(`${left}/`));
    const before = result.copied + result.skipped;
    if ((await lstat(source)).isDirectory()) await copyTree(source, destination, isSkipped, "", result);
    else if (await copyOne(source, destination)) result.copied += 1;
    else result.skipped += 1;
    options.progress?.(`${item.from}: ${result.copied + result.skipped - before} files`);
  }

  for (const [path, rewrite] of rewrites) {
    if (rewritten.has(path)) continue;
    await step(`pointer:${path}`);
    await writeFile(target(path), rewrite.text, "utf-8");
  }

  for (const write of plan.writes) {
    await step(`write:${write.to}`);
    const destination = target(write.to);
    await mkdir(dirname(destination), { recursive: true });
    if (!existsSync(destination) || (await readFile(destination, "utf-8")) !== write.text) await writeFile(destination, write.text, "utf-8");
    result.written.push(write.to);
  }

  await step("install");
  // The old instance's setup state was copied if it had one; with none it is grandfathered, so no fresh one is written.
  await layInstall(plan.newRoot, plan.engineDir, plan.version, plan.inventory.instance.workspaces.map(({ name, path }) => ({ name, path })), plan.inventory.instance.default, false);

  await writeFile(target(RECEIPT_FILE), stringifyYaml({ status: "finished", from: plan.oldRoot }), "utf-8");
  return result;
}
