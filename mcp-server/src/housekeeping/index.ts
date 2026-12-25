import { existsSync } from "node:fs";
import { join, relative } from "node:path";
import { z } from "zod";
import { issueLines } from "../utils/errors.js";
import { GitWithheld } from "../utils/own-git.js";
import { git } from "../utils/run-git.js";
import { listContainers, listServers, processesUnder, runDocker, type ContainerReport, type DockerRunner, type ServerReport } from "./processes.js";
import { listTestData, type TestDataReport } from "./test-data.js";
import { findProjectRepositories, inventoryWorktrees, type BranchReport, type EmptyFolderReport, type WorktreeReport } from "./worktrees.js";

/**
 * The housekeeping inventory of one project: its worktrees and merged branches with verdicts, the servers
 * and containers left running from its codebases, and the test data its active milestones recorded, each
 * with the command the operator would run to clean it up. Nothing here runs those commands.
 */

export const housekeepingInputSchema = z.strictObject({
  project: z.string().min(1),
  fetch: z.boolean().optional(),
  defaultBranch: z.string().min(1).optional(),
  format: z.enum(["json", "text"]).optional(),
});

export type HousekeepingInput = z.infer<typeof housekeepingInputSchema>;

export interface HousekeepingReport {
  project: string;
  /** The workspace holding the project. Workspace mode only; legacy reports carry no such field. */
  workspace?: string;
  generatedAt: string;
  worktrees: WorktreeReport[];
  branches: BranchReport[];
  /** Folders under codebases/{project}/.worktrees/ already empty, each with its rmdir. */
  emptyFolders: EmptyFolderReport[];
  servers: ServerReport[];
  containers: ContainerReport[];
  /** Why docker could not be asked, or null when it answered. */
  containersUnavailable: string | null;
  testData: TestDataReport[];
  /** Repositories a requested fetch failed for, with the reason; empty when no fetch was asked. */
  fetchFailures: { repository: string; reason: string }[];
}

export interface HousekeepingContext {
  rootDir: string;
  projectsDir: string;
  codebasesDir: string;
  /** The workspace holding the project, named in the report. Workspace mode only. */
  workspace?: string;
  now: Date;
  procRoot?: string;
  docker?: DockerRunner;
}

/** Validate the CLI's input; throws with every problem named. */
export function parseHousekeepingInput(data: unknown): Required<Pick<HousekeepingInput, "project" | "fetch" | "format">> & Pick<HousekeepingInput, "defaultBranch"> {
  const checked = housekeepingInputSchema.safeParse(data);
  if (!checked.success) throw new Error(`Invalid housekeeping input: ${issueLines(checked.error).join("; ")}`);
  return { project: checked.data.project, fetch: checked.data.fetch ?? false, format: checked.data.format ?? "json", defaultBranch: checked.data.defaultBranch };
}

export async function buildHousekeepingReport(input: { project: string; fetch?: boolean; defaultBranch?: string }, context: HousekeepingContext): Promise<HousekeepingReport> {
  const projectDir = join(context.projectsDir, input.project);
  const codebaseDir = join(context.codebasesDir, input.project);
  if (!existsSync(projectDir) && !existsSync(codebaseDir)) throw new Error(`Unknown project: ${input.project} (no ${relative(context.rootDir, projectDir)} and no ${relative(context.rootDir, codebaseDir)})`);
  const procRoot = context.procRoot ?? "/proc";
  const fetchFailures: HousekeepingReport["fetchFailures"] = [];
  if (input.fetch) {
    for (const [repository, directory] of Object.entries(await findProjectRepositories(codebaseDir))) {
      await git(directory, ["fetch", "--quiet"], {}, { fetch: true }).catch((error: Error) => fetchFailures.push({ repository, reason: error instanceof GitWithheld ? error.message : (error.message.trim().split("\n").pop() ?? error.message) }));
    }
  }
  const [inventory, servers, containerResult, testData] = await Promise.all([
    processesUnder("/", procRoot).then((processes) => inventoryWorktrees(codebaseDir, { now: context.now, processes, defaultBranch: input.defaultBranch })),
    listServers(codebaseDir, procRoot),
    listContainers(codebaseDir, context.docker ?? runDocker),
    listTestData(context.rootDir, projectDir),
  ]);
  return {
    project: input.project,
    ...(context.workspace === undefined ? {} : { workspace: context.workspace }),
    generatedAt: context.now.toISOString(),
    worktrees: inventory.worktrees,
    branches: inventory.branches,
    emptyFolders: inventory.emptyFolders,
    servers,
    containers: containerResult.containers,
    containersUnavailable: containerResult.unavailable,
    testData,
    fetchFailures,
  };
}

const pad = (value: number): string => String(value).padStart(2, "0");
const localTime = (iso: string): string => {
  const date = new Date(iso);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

/**
 * The cleanup list as the wrap-up shows it: worktrees and branches (safe first, then those needing a
 * decision, then those in use or unknown, which carry no command), servers, containers and test data.
 * Paths are shown from codebases/; the commands carry absolute paths so they run from anywhere.
 */
export function renderHousekeepingText(report: HousekeepingReport, codebasesDir: string): string {
  const shown = (path: string): string => {
    const inside = relative(codebasesDir, path);
    return inside.startsWith("..") ? path : inside;
  };
  const out: string[] = [`Housekeeping for ${report.project}${report.workspace === undefined ? "" : ` (workspace ${report.workspace})`}, ${localTime(report.generatedAt)}. Nothing below has been run.`, ""];
  const item = (head: string, commands: string[]): void => {
    out.push(`  - ${head}`);
    for (const command of commands) out.push(`      ${command}`);
  };
  const worktreeHead = (worktree: WorktreeReport): string =>
    `${shown(worktree.path)}${worktree.branch ? ` (${worktree.branch})` : ""}: ${worktree.verdict}, ${worktree.reason}`;

  out.push("Worktrees and branches");
  const safe = report.worktrees.filter((worktree) => worktree.verdict === "removable");
  const decide = [...report.worktrees.filter((worktree) => worktree.verdict === "contained"), ...report.worktrees.filter((worktree) => worktree.verdict === "unmerged-work")];
  const rest = report.worktrees.filter((worktree) => worktree.verdict === "in-use" || worktree.verdict === "unknown");
  if (safe.length + report.branches.length + report.emptyFolders.length > 0) {
    out.push(" Safe to clean up:");
    for (const worktree of safe) item(worktreeHead(worktree), worktree.commands);
    for (const branch of report.branches) item(`branch ${branch.branch} in ${branch.repository}: ${branch.reason}`, branch.commands);
    for (const folder of report.emptyFolders) item(`${shown(folder.path)}/: ${folder.reason}`, folder.commands);
  }
  if (decide.length > 0) {
    out.push(" Needs a decision:");
    for (const worktree of decide) item(worktreeHead(worktree), worktree.commands);
  }
  if (rest.length > 0) {
    out.push(" In use or unknown, no command:");
    for (const worktree of rest) item(worktreeHead(worktree), []);
  }
  if (report.worktrees.length + report.branches.length + report.emptyFolders.length === 0) out.push("  none");
  for (const failure of report.fetchFailures) out.push(`  (fetch failed for ${failure.repository}: ${failure.reason})`);

  out.push("", "Servers");
  if (report.servers.length === 0) out.push("  none");
  for (const server of report.servers) {
    item(`port ${server.port}, pid ${server.pid}, ${server.command} in ${shown(server.cwd)}${server.startedAt ? `, since ${localTime(server.startedAt)}` : ""}`, [server.stopCommand]);
  }

  out.push("", "Containers");
  if (report.containersUnavailable !== null) out.push(`  Docker was not reachable: ${report.containersUnavailable}`);
  else if (report.containers.length === 0) out.push("  none");
  for (const container of report.containers) {
    item(`${container.name} (${container.image}), from ${container.mounts.map(shown).join(", ")}`, [container.stopCommand]);
  }

  out.push("", "Test data");
  if (report.testData.length === 0) out.push("  none recorded");
  else out.push("  Cleaning a local database needs the operator's OK.");
  for (const milestone of report.testData) {
    out.push(`  - ${milestone.milestone} (${milestone.notesPath})`);
    for (const entry of milestone.entries) out.push(`      ${entry.line}`);
  }
  return out.join("\n");
}
