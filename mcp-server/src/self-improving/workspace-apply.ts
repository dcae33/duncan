import { basename, dirname, join, relative, sep } from "node:path";
import type { LoadedInstance } from "../workspaces/instance.js";
import { SKILL_FILE, checkNameFree, layerWriteTarget, layersOf, resolveNamedItems, type LayerClash } from "../workspaces/layers.js";
import { memoryScopeOf, personalLocations, writeTarget, type PersonalLocations, type WriteReason, type WriteScope } from "../workspaces/personal.js";
import { workspaceByName } from "../workspaces/resolve.js";
import { applyProposal, type ApplyOptions, type ApplyResult } from "./apply.js";
import type { Proposal } from "./proposal.js";
import { copyEngineSkill } from "./skill-copy.js";

/**
 * Where the self-improving loop writes, and what it scans, once the personal layer is per workspace.
 *
 * Memory facts and profile facts are personal files, so in workspace mode they go to the write target
 * (the workspace of the project the fact is scoped to, else the instance default; see
 * workspaces/personal.ts), and the stale scan covers every workspace's profile unless it is given one.
 * A learned convention goes to the same workspace's conventions.md and a created skill to its skills
 * folder (workspaces/layers.ts); a patch to an engine skill changes the workspace's copy of it.
 * Proposals and telemetry stay instance-level under assistant/, so nothing here touches them.
 *
 * Legacy mode takes none of this: apply writes where the proposal says (a memory fact into
 * assistant/memory, a convention into the root's conventions file, a skill into the playbooks) and
 * the scan reads assistant/profile.md, as before.
 *
 * Config-free: the loaded instance arrives as an argument.
 */

export interface PlacedApply extends ApplyResult {
  /** The workspace the write landed in. Absent in legacy mode and for proposal types not routed to a workspace. */
  workspace?: string;
  /** Why that workspace. Absent whenever `workspace` is. */
  reason?: WriteReason;
  /** A name another workspace also holds, accepted with replace:true. */
  clash?: LayerClash;
}

export interface ApplyScope extends WriteScope {
  /** Accept creating a skill whose name another workspace already holds. */
  replace?: boolean;
}

const ROUTED_TYPES = ["memory-fact", "profile-fact", "convention-rule", "skill-create", "skill-patch"];

/**
 * Apply one approved proposal. In workspace mode a memory-fact lands in its write target's memory
 * folder, a profile-fact is appended to its write target's profile.md, a convention-rule to its write
 * target's conventions.md, and a skill-create into its write target's skills folder after the clash
 * check. A skill-patch changes the skill where a workspace holds it, else the write target's copy of
 * the engine's. A skill proposal may name the engine's playbook path as its target: only the skill's
 * name is read from it. Every other type, and every proposal in legacy mode, goes through
 * applyProposal untouched.
 *
 * A memory fact with no project given is scoped the way recall scopes it, by the project slug in its
 * file name, so the fact is written where recall will look for it. Anything with no clear workspace
 * goes to the instance default.
 */
export async function applyInInstance(
  instance: LoadedInstance,
  proposal: Proposal,
  options: ApplyOptions,
  scope: ApplyScope = {},
): Promise<PlacedApply> {
  if (instance.mode === "legacy") return applyProposal(proposal, options);

  // Retiring a skill is a decay with a SKILL.md target; apply takes the instance's route for it.
  if (proposal.type === "decay" && proposal.target.endsWith("SKILL.md")) {
    return applyProposal(proposal, { ...options, instance, engineDir: options.engineDir ?? instance.rootDir, writeScope: scope });
  }
  if (!ROUTED_TYPES.includes(proposal.type)) return applyProposal(proposal, options);

  if (proposal.type === "skill-create" || proposal.type === "skill-patch") {
    const name = basename(dirname(proposal.target));
    const engineDir = options.engineDir ?? instance.rootDir;
    const skillOptions = { ...options, instance, engineDir };
    if (proposal.type === "skill-create") {
      const target = layerWriteTarget(instance, "skills", scope);
      const clash = checkNameFree(instance, "skills", name, target.workspace ?? instance.default, scope.replace === true);
      const result = await applyProposal({ ...proposal, target: join(target.path, name, SKILL_FILE) }, skillOptions);
      return { ...result, workspace: target.workspace, reason: target.reason, ...(clash === undefined ? {} : { clash }) };
    }
    const held = resolveNamedItems(instance, engineDir, "skills").items.find((item) => item.name === name);
    if (held?.workspace !== undefined) {
      const result = await applyProposal({ ...proposal, target: held.file }, skillOptions);
      return { ...result, workspace: held.workspace, reason: "held" };
    }
    const copy = await copyEngineSkill(instance, engineDir, name, { scope, replace: scope.replace === true });
    const result = await applyProposal({ ...proposal, target: copy.file }, skillOptions);
    return { ...result, workspace: copy.workspace, reason: copy.reason, ...(copy.clash === undefined ? {} : { clash: copy.clash }) };
  }

  if (proposal.type === "convention-rule") {
    const target = layerWriteTarget(instance, "conventions", scope);
    const result = await applyProposal(proposal, { ...options, conventionsFile: target.path });
    return { ...result, workspace: target.workspace, reason: target.reason };
  }

  if (proposal.type === "memory-fact") {
    const project = scope.project ?? memoryScopeOf(instance, basename(proposal.target));
    const target = writeTarget(instance, { ...scope, ...(project === undefined ? {} : { project }) });
    const result = await applyProposal(proposal, { ...options, memoryHome: target.locations.memoryDir });
    return { ...result, workspace: target.locations.workspace, reason: target.reason };
  }

  const target = writeTarget(instance, scope);
  const result = await applyProposal({ ...proposal, target: target.locations.profile }, options);
  return { ...result, workspace: target.locations.workspace, reason: target.reason };
}

export interface StaleScanFiles {
  /** The profile files to read for line decay, as paths relative to the root unless the caller gave an absolute one. */
  profiles: string[];
  /** The memory folders to scan for stale items, same convention. Empty when memory is not being scanned. */
  memoryDirs: string[];
}

export interface StaleScanRequest {
  /** Restrict the scan to one workspace's profile and memory. Workspace mode only. */
  workspace?: string;
  /** An explicit profile file. Wins over the workspaces' profiles. */
  profileFile?: string;
  /** Asks for the memory scan. In workspace mode the legacy default (assistant/memory) means each selected workspace's memory folder. */
  memoryDir?: string;
}

const LEGACY_PROFILE = "assistant/profile.md";
const LEGACY_MEMORY = "assistant/memory";

function posixRelative(instance: LoadedInstance, path: string): string {
  return relative(instance.rootDir, path).split(sep).join("/");
}

/**
 * The profile files and memory folders the stale scan reads. Legacy mode answers with the one
 * profile and, when asked, the one memory folder, exactly as the scan always read them. Workspace
 * mode answers with the selected workspace's files, or every workspace's when none is named; an
 * unlisted workspace throws UnknownWorkspaceError.
 */
export function staleScanFiles(instance: LoadedInstance, request: StaleScanRequest = {}): StaleScanFiles {
  if (instance.mode === "legacy") {
    return {
      profiles: [request.profileFile ?? LEGACY_PROFILE],
      memoryDirs: request.memoryDir ? [request.memoryDir] : [],
    };
  }

  const selected: PersonalLocations[] =
    request.workspace === undefined || request.workspace === ""
      ? instance.workspaces.map((workspace) => personalLocations(workspace))
      : [personalLocations(workspaceByName(instance, request.workspace))];

  const memoryDirs = !request.memoryDir
    ? []
    : request.memoryDir.replace(/\/+$/, "") === LEGACY_MEMORY
      ? selected.map((entry) => posixRelative(instance, entry.memoryDir))
      : [request.memoryDir];

  return {
    profiles: request.profileFile ? [request.profileFile] : selected.map((entry) => posixRelative(instance, entry.profile)),
    memoryDirs,
  };
}

/** The files of the instance's skills, each the one that wins by name, as absolute paths; the stale scan reads their lifecycle fields. */
export function staleScanSkills(instance: LoadedInstance, engineDir: string): string[] {
  return resolveNamedItems(instance, engineDir, "skills").items.map((item) => item.file);
}

/**
 * The conventions files whose Learned Conventions lines the stale scan reads, relative to the root:
 * each workspace's, and the base only where the engine is the root (legacy mode included), since a
 * decay proposal on an engine folder of its own could never be applied.
 */
export function staleScanConventions(instance: LoadedInstance, engineDir: string): string[] {
  return layersOf(instance, engineDir, "conventions")
    .filter((layer) => layer.workspace !== undefined || instance.mode === "legacy" || engineDir === instance.rootDir)
    .map((layer) => posixRelative(instance, layer.path));
}
