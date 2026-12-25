import { spawn } from "node:child_process";
import { classifyTree } from "./classify.js";
import { compileManifest, type Manifest } from "./manifest.js";
import { ownGit, prepareGit } from "../utils/own-git.js";

/**
 * Engine drift: where an instance's engine files differ from the product version it last merged.
 *
 * The product is a git remote (named product, branch next by default) of the instance. This module
 * compares every path the engine manifest classes as engine, in the instance's working tree, with the
 * same path in a product ref, by git blob id (`git hash-object`, which applies the same line-ending
 * rules a commit would). An engine file that differs is a personal edit to the engine: it can become
 * an override or an upstream change instead of a silent fork. Files the manifest calls neutralized
 * are reported on their own as expected divergence, since the instance keeps its own version of them.
 *
 * Read-only: it runs rev-parse, ls-tree and hash-object, which write nothing (hash-object runs
 * without -w). A product ref that does not exist is reported as unknown, never as a failure. Config
 * free: the root and the manifest arrive as arguments.
 */

export const DEFAULT_REMOTE = "product";
export const DEFAULT_BRANCH = "next";

export interface DriftInput {
  rootDir: string;
  manifest: Manifest;
  /** Any ref the repository can resolve. Default: the product remote's next branch. */
  ref?: string;
  remote?: string;
  branch?: string;
}

export type ExpectedState = "differs" | "same" | "missing-here" | "absent-in-product";

export interface DriftReport {
  /** The ref compared against, as given or as defaulted (product/next). */
  ref: string;
  /** "known" when the ref resolved, "unknown" when it did not. */
  status: "known" | "unknown";
  /** For unknown: what is missing and how to get it. */
  reason?: string;
  /** The commit the ref resolved to (short). */
  commit?: string;
  engine: {
    /** Engine paths present in both. */
    compared: number;
    /** Same content as the product. */
    same: number;
    /** Present in both with different content: a personal edit of an engine file. */
    changed: string[];
    /** In the product but not in this instance's working tree. */
    missing: string[];
    /** Engine paths in this instance that the product ref does not have. */
    localOnly: string[];
  };
  /** Neutralized files, every one: the instance keeps its own version, so a difference is expected. */
  expected: Array<{ path: string; state: ExpectedState }>;
  /** True when an engine file changed or is missing. Expected divergence never counts. */
  drift: boolean;
  summary: string;
}

async function git(cwd: string, args: string[]): Promise<string> {
  return ownGit(cwd, args, { maxBuffer: 256 * 1024 * 1024 });
}

/** The blob ids git would store for these working-tree files, in order. */
async function hashFiles(cwd: string, paths: string[]): Promise<string[]> {
  if (paths.length === 0) return [];
  const prepared = await prepareGit(cwd, ["hash-object", "--stdin-paths"]);
  return new Promise((resolve, reject) => {
    const child = spawn("git", prepared.args, { cwd, env: prepared.env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) return reject(new Error(`git hash-object failed: ${err.trim().split("\n")[0]}`));
      const ids = out.split("\n").filter((line) => line.length > 0);
      if (ids.length !== paths.length) return reject(new Error(`git hash-object returned ${ids.length} ids for ${paths.length} files`));
      resolve(ids);
    });
    child.stdin.end(paths.join("\n") + "\n");
  });
}

/** The tree of a commit: path to blob id, regular files and symlinks only. */
async function treeOf(cwd: string, commit: string): Promise<Map<string, string>> {
  const listing = await git(cwd, ["ls-tree", "-r", "-z", commit]);
  const entries = new Map<string, string>();
  for (const record of listing.split("\0")) {
    const tab = record.indexOf("\t");
    if (tab < 0) continue;
    const [, type, id] = record.slice(0, tab).split(" ");
    if (type === "blob") entries.set(record.slice(tab + 1), id);
  }
  return entries;
}

function unknown(ref: string, reason: string, summary?: string): DriftReport {
  return {
    ref,
    status: "unknown",
    reason,
    engine: { compared: 0, same: 0, changed: [], missing: [], localOnly: [] },
    expected: [],
    drift: false,
    summary: summary ?? `Drift is unknown: ${reason}`,
  };
}

/** Resolve a ref to a commit, or null. A name that starts with a dash is refused so it can never be read as an option. */
async function resolveCommit(cwd: string, ref: string): Promise<string | null> {
  if (ref.startsWith("-")) return null;
  try {
    return (await git(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])).trim() || null;
  } catch {
    return null;
  }
}

export async function engineDrift(input: DriftInput): Promise<DriftReport> {
  const remote = input.remote ?? DEFAULT_REMOTE;
  const branch = input.branch ?? DEFAULT_BRANCH;
  const named = input.ref !== undefined;
  const display = input.ref ?? `${remote}/${branch}`;
  const lookup = input.ref ?? `refs/remotes/${remote}/${branch}`;

  try {
    await git(input.rootDir, ["rev-parse", "--git-dir"]);
  } catch {
    return unknown(display, "this folder is not a git repository, so there is no product version to compare with");
  }
  const commit = await resolveCommit(input.rootDir, lookup);
  if (commit === null) {
    return unknown(
      display,
      named
        ? `the ref "${display}" does not exist in this repository`
        : `there is no remote branch ${display} here. Add the product as a remote and fetch it (git remote add ${remote} {url}, then git fetch ${remote}), or name a ref`,
    );
  }

  const classify = compileManifest(input.manifest);
  const product = await treeOf(input.rootDir, commit);
  const { files } = await classifyTree(input.rootDir, input.manifest);
  const here = new Map(files.map((file) => [file.path, file.class] as const));

  const productEngine = new Map<string, string>();
  const productNeutralized = new Map<string, string>();
  for (const [path, id] of product) {
    const kind = classify(path).class;
    if (kind === "engine") productEngine.set(path, id);
    else if (kind === "neutralized") productNeutralized.set(path, id);
  }

  const hereEngine = files.filter((file) => file.class === "engine").map((file) => file.path);
  const hereNeutralized = files.filter((file) => file.class === "neutralized").map((file) => file.path);
  const toHash = [...hereEngine.filter((path) => productEngine.has(path)), ...hereNeutralized.filter((path) => productNeutralized.has(path))];
  const ids = await hashFiles(input.rootDir, toHash);
  const hashOf = new Map(toHash.map((path, index) => [path, ids[index]] as const));

  const changed: string[] = [];
  let same = 0;
  for (const path of hereEngine) {
    const wanted = productEngine.get(path);
    if (wanted === undefined) continue;
    if (hashOf.get(path) === wanted) same += 1;
    else changed.push(path);
  }
  const missing = [...productEngine.keys()].filter((path) => here.get(path) !== "engine").sort();
  const localOnly = hereEngine.filter((path) => !productEngine.has(path)).sort();

  const expected: DriftReport["expected"] = [];
  const neutralizedPaths = new Set([...hereNeutralized, ...productNeutralized.keys()]);
  for (const path of [...neutralizedPaths].sort()) {
    const inHere = hereNeutralized.includes(path);
    const wanted = productNeutralized.get(path);
    let state: ExpectedState;
    if (!inHere) state = "missing-here";
    else if (wanted === undefined) state = "absent-in-product";
    else state = hashOf.get(path) === wanted ? "same" : "differs";
    expected.push({ path, state });
  }

  const drift = changed.length > 0 || missing.length > 0;
  const diverging = expected.filter((item) => item.state === "differs").length;
  const summary =
    `Compared with ${display} (${commit.slice(0, 7)}): ${changed.length} engine file${changed.length === 1 ? "" : "s"} changed, ` +
    `${missing.length} missing, ${localOnly.length} only here; ${diverging} neutralized file${diverging === 1 ? " differs" : "s differ"} as expected.`;

  return {
    ref: display,
    status: "known",
    commit: commit.slice(0, 7),
    engine: { compared: changed.length + same, same, changed: changed.sort(), missing, localOnly },
    expected,
    drift,
    summary,
  };
}
