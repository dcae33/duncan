import { existsSync } from "node:fs";
import { join } from "node:path";
import { DENY_LIST_FILE, loadDenyList, scanTree, type DenyList, type DenyPattern } from "../product/scan.js";
import type { LoadedInstance } from "./instance.js";
import { listProjects, workspaceByName } from "./resolve.js";

/**
 * The boundary check: scan a workspace that may leave the machine for work data.
 *
 * A may-sync workspace may be copied to another machine, so nothing in it may name or describe what
 * stays behind. Two things are looked for: the names of the projects of never-leaves workspaces
 * (whole words, any capitalisation), and the patterns of the instance's deny-list at
 * .ai/deny-list.yaml (organisation domains, work email, internal hostnames), read with the personal
 * data scan's own reader and matcher so the pattern format is shared, not copied. The built-in secret
 * checks of that scan are left out: this is about work data, and a secret is a different finding.
 *
 * Each finding is a file, a line and the name of the pattern, never the matched text. Read-only. A
 * never-leaves workspace is refused as input: it stays on this machine, so there is nothing to gate.
 * Without a deny-list only the project names are checked, and the report says so.
 */

export class BoundaryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BoundaryError";
  }
}

export type BoundaryFindingKind = "project-name" | "deny-list";

export interface BoundaryFinding {
  /** Relative to the workspace folder. */
  file: string;
  /** 1-based; 0 when the pattern matched the file's path rather than its content. */
  line: number;
  /** A deny-list pattern's name, or project:{name} for a project of a never-leaves workspace. */
  pattern: string;
  kind: BoundaryFindingKind;
}

export interface BoundaryReport {
  workspace: string;
  /** Names of the projects (of never-leaves workspaces) looked for. */
  projectNames: string[];
  /** Whether the instance's deny-list was read; false means only project names were checked. */
  denyList: "read" | "missing";
  filesScanned: number;
  findings: BoundaryFinding[];
  ok: boolean;
  /** One line: what was checked and how many findings. */
  summary: string;
  /** Things the reader should know, such as a missing deny-list. */
  notes: string[];
}

const PROJECT_PREFIX = "project:";

function projectPattern(name: string): DenyPattern {
  return { name: `${PROJECT_PREFIX}${name}`, pattern: name, caseSensitive: false, wholeWord: true };
}

/** What must not appear in a workspace that may leave the machine: the deny-list and the never-leaves project names. */
export async function boundaryPatterns(instance: LoadedInstance): Promise<DenyPattern[]> {
  const projectNames = [...new Set(listProjects(instance).filter((ref) => ref.boundary === "never-leaves").map((ref) => ref.project))].sort();
  const denyList = existsSync(join(instance.rootDir, DENY_LIST_FILE)) ? await loadDenyList(instance.rootDir) : { patterns: [] };
  return [...denyList.patterns, ...projectNames.map(projectPattern)];
}

/**
 * Check one may-sync workspace of the instance. Throws BoundaryError for a never-leaves workspace
 * and UnknownWorkspaceError for a name that is not mounted.
 */
export async function checkBoundary(instance: LoadedInstance, workspaceName: string): Promise<BoundaryReport> {
  const workspace = workspaceByName(instance, workspaceName);
  if (workspace.boundary === "never-leaves") {
    throw new BoundaryError(
      `Workspace "${workspace.name}" is never-leaves: the boundary check is for workspaces that may leave the machine ` +
        `(boundary may-sync), so there is nothing to check here.`,
    );
  }

  const projectNames = [...new Set(listProjects(instance).filter((ref) => ref.boundary === "never-leaves").map((ref) => ref.project))].sort();

  const notes: string[] = [];
  let denyList: DenyList = { patterns: [] };
  let denyListState: BoundaryReport["denyList"] = "missing";
  if (existsSync(join(instance.rootDir, DENY_LIST_FILE))) {
    // An unreadable or invalid deny-list is an error, not a pass: a gate that cannot read its rules must not open.
    denyList = await loadDenyList(instance.rootDir);
    denyListState = "read";
  } else {
    notes.push(`No ${DENY_LIST_FILE} in this instance: only the project names of never-leaves workspaces were checked.`);
  }

  const report = await scanTree({
    root: workspace.dir,
    denyList: { patterns: [...denyList.patterns, ...projectNames.map(projectPattern)] },
  });

  const findings: BoundaryFinding[] = report.findings
    .filter((finding) => finding.kind === "deny-list")
    .map((finding) => ({
      file: finding.file,
      line: finding.line,
      pattern: finding.pattern,
      kind: finding.pattern.startsWith(PROJECT_PREFIX) ? ("project-name" as const) : ("deny-list" as const),
    }))
    .sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line || (a.pattern < b.pattern ? -1 : 1)));

  const checked =
    denyListState === "read"
      ? `${projectNames.length} project name(s) and ${denyList.patterns.length} deny-list pattern(s)`
      : `${projectNames.length} project name(s), no deny-list`;
  return {
    workspace: workspace.name,
    projectNames,
    denyList: denyListState,
    filesScanned: report.filesScanned,
    findings,
    ok: findings.length === 0,
    summary: `boundary-check ${workspace.name}: ${report.filesScanned} files scanned for ${checked}, ${findings.length} findings`,
    notes,
  };
}
