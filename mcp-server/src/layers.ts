import { existsSync } from "node:fs";
import { join } from "node:path";

/**
 * The three layers of the source, as data. The core works alone, the runner starts agent sessions,
 * and an add-on can be left out of an engine. A folder, or a file at the top of the source, belongs
 * to the layer its line names, and moves to another by moving that line; layers.test.ts refuses an
 * import that goes up. cli.ts, index.ts and what they hand in stand above the layers and put them together.
 */

export type Layer = "core" | "runner" | "add-on" | "above";

export interface SourcePart {
  layer: Layer;
  /** The part in the words of a person. The core and what stands above it are always there and need none. */
  name?: string;
  /** The add-ons this add-on imports. */
  uses?: readonly string[];
}

export type LayerMap = Readonly<Record<string, SourcePart>>;

const core: SourcePart = { layer: "core" };
const above: SourcePart = { layer: "above" };

export const LAYERS: LayerMap = {
  "cli.ts": above,
  "handed-in.ts": above,
  "index.ts": above,

  "config-root.ts": core,
  "config.ts": core,
  "layers.ts": core,
  "recall.ts": core,
  activity: core,
  brief: core,
  commands: core,
  find: core,
  governor: core,
  "hand-over": core,
  heavy: core,
  knowledge: core,
  memory: core,
  notes: core,
  posture: core,
  product: core,
  release: core,
  room: core,
  rules: core,
  scratchpad: core,
  secrets: core,
  "self-improving": core,
  setup: core,
  tasks: core,
  templates: core,
  "tests-for": core,
  tools: core,
  upgrade: core,
  utils: core,
  validation: core,
  workspaces: core,

  dashboard: { layer: "runner", name: "the console" },
  host: { layer: "runner", name: "the sessions of the console" },
  models: { layer: "runner", name: "the model sessions" },
  review: { layer: "runner", name: "the review of a change" },
  sandbox: { layer: "runner", name: "the sandbox" },

  annotate: { layer: "add-on", name: "the annotate mode", uses: [] },
  benchmark: { layer: "add-on", name: "the benchmark", uses: ["evals", "metrics"] },
  design: { layer: "add-on", name: "the design systems", uses: [] },
  evals: { layer: "add-on", name: "the evals", uses: ["graph"] },
  graph: { layer: "add-on", name: "the knowledge graph", uses: [] },
  housekeeping: { layer: "add-on", name: "the housekeeping", uses: [] },
  "instance-migration": { layer: "add-on", name: "the migration of an instance", uses: ["night"] },
  metrics: { layer: "add-on", name: "the metrics", uses: ["annotate", "evals", "graph"] },
  night: { layer: "add-on", name: "the night shift", uses: ["benchmark"] },
  "what-changed": { layer: "add-on", name: "the page of what changed", uses: [] },
};

/** The part each command of the command line is of. A command of the core is there in every engine. */
export const COMMANDS: Readonly<Record<string, readonly string[]>> = {
  core: [
    "activity",
    "apply-proposal",
    "boundary-check",
    "brief",
    "browser-check",
    "browser-install",
    "checkpoint",
    "claim-task",
    "complete",
    "correct",
    "create-plan",
    "create-spec",
    "effort-month",
    "engine-drift",
    "engine-paths",
    "engine-verify",
    "env-names",
    "export-product",
    "find",
    "flag-similar",
    "gen-init-files",
    "gen-stats",
    "hand-over",
    "hand-over-answer",
    "hand-over-back",
    "hand-over-in",
    "hand-over-open",
    "heavy-run",
    "history-move",
    "init",
    "install-init",
    "keep",
    "knowledge-drift",
    "knowledge-gaps",
    "knowledge-place",
    "knowledge-propose",
    "knowledge-scaffold",
    "knowledge-search",
    "layers",
    "log-activity",
    "looks",
    "loop-metrics",
    "memory-compact-apply",
    "memory-compact-check",
    "memory-fold",
    "memory-scan",
    "milestones",
    "next-tasks",
    "product-classify",
    "project-move",
    "promote",
    "proposal-save",
    "propose",
    "quality-gate",
    "recall",
    "record-funnel",
    "record-question",
    "record-use",
    "release-build",
    "resume",
    "retire",
    "revert-milestone",
    "review-plan",
    "room-start",
    "rules-called",
    "rules-move-back",
    "rules-move-check",
    "rules-move-save",
    "rules-note",
    "rules-propose",
    "rules-set",
    "rules-signs",
    "rules-status",
    "scan-personal",
    "scan-stale",
    "settle-clash",
    "setup",
    "skills-map",
    "sync-conv",
    "sync-history",
    "sync-wrappers",
    "tests-for",
    "timeline",
    "tools-install",
    "unblacklist",
    "update-status",
    "upgrade",
    "validate",
    "where",
    "workspace-init",
    "workspace-mount",
    "workspace-unmount",
    "workspaces",
  ],

  dashboard: ["gen-dashboard", "serve", "devices", "devices-code", "host-service"],
  models: ["models-limit", "models-setup", "models-status"],
  review: ["review-change", "review-answer"],

  annotate: ["annotate-proxy", "launch-ui", "marks"],
  benchmark: ["benchmark-report", "benchmark-run", "benchmark-status", "benchmark-stop", "benchmark-task-check", "benchmark-task-scaffold"],
  design: ["refresh-tokens"],
  evals: ["eval-baseline", "eval-delta", "eval-mine", "eval-run", "memory-recall-eval", "routing-report", "set-model-tier"],
  graph: ["query-graph", "refresh-graph"],
  housekeeping: ["housekeeping"],
  "instance-migration": ["migrate-instance"],
  metrics: ["found-later", "import-transcripts", "review-data-point", "snapshot-metrics", "usage-report"],
  night: ["night-queue", "night-report", "night-shift-install", "night-shift-run", "night-skip", "night-status", "night-stop", "night-weekly-override"],
  "what-changed": ["what-changed"],
};

/** The runner or add-on a command is of, or undefined for one of the core. */
export const partOf = (command: string): string | undefined => Object.keys(COMMANDS).find((part) => part !== "core" && COMMANDS[part].includes(command));

/** The folders a part cannot run without: its own, those its line names, and the runner, which holds together and which every add-on may use. */
export function neededParts(part: string): string[] {
  const needed = new Set([part]);
  for (const name of needed) for (const used of LAYERS[name].uses ?? []) needed.add(used);
  for (const [name, { layer }] of Object.entries(LAYERS)) if (layer === "runner") needed.add(name);
  return [...needed];
}

/** The first folder a part needs that the engine does not hold, asked of the folder its command line lies in; undefined when all are there. */
export const missingFrom = (engineSource: string, part: string): string | undefined => neededParts(part).find((name) => !existsSync(join(engineSource, name)));

/** Names the folder that is gone. */
export const missingPart = (part: string): string => `this install does not have ${LAYERS[part].name}`;

/** Said wherever an answer would have come from a part that is not used here: it is gone, or something it needs is. */
export const partNotUsed = (part: string): string => `${missingPart(part)}, or lacks another part needed for that`;
