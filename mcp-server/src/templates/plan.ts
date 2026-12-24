/**
 * Plan template engine.
 * Renders structured plan data into markdown with YAML task blocks
 * matching the create-plan.md format.
 */

export interface TaskData {
  /** Task ID: P{phase}.{task} (e.g. P1.1) */
  task: string;
  /** Short, action-oriented name */
  name: string;
  /** Array of files to create/modify */
  files: string[];
  /** Role: backend, frontend, research, lead */
  owner: string;
  /** Optional control-posture override for this task (autopilot|standard|review|driver) */
  posture?: string;
  /** Optional UI-work override for this task (none|mixed|ui|explore) */
  uiWork?: string;
  /** Optional text-work declaration for this task (none|text) */
  textWork?: string;
  /** What the task does to behaviour (new|fix|keeps|both); unsaid it is new */
  behaviour?: string;
  /** What work that keeps behaviour is for */
  aim?: string;
  /** How the aim is seen: a command that tells old from new, or "second reader" */
  aimSeen?: string;
  /** Optional design-system override for this task, when it is built against another system */
  designSystem?: string;
  /** Worktree-safe? */
  parallel: boolean;
  /** Task IDs that must complete first */
  blockedBy: string[];
  /** Array of FR-XXX from spec */
  implements: string[];
  /** Implementation instructions (multiline) */
  action: string;
  /** Machine-checkable command */
  verify: string;
  /** Expected outcome description */
  done: string;
}

export interface PhaseData {
  /** Phase name (e.g. "Server Scaffold + Project Discovery") */
  name: string;
  /** Phase number (1-based) */
  number: number;
  /** Tasks in this phase */
  tasks: TaskData[];
}

export interface PlanSummaryRow {
  phase: number;
  tasks: number;
  outcome: string;
}

/** One named contract declaration (a structure or an interface). */
export interface ContractEntry {
  name: string;
  description: string;
}

export interface ContractsData {
  /** Data shapes the plan will build */
  structures?: ContractEntry[];
  /** Boundaries and signatures between them */
  interfaces?: ContractEntry[];
}

/** What a person opens, and what they see there, to judge an outcome no command can. */
export interface DoneWhenLook {
  open: string;
  see: string;
}

/** One observable outcome that means this milestone is done, the spec criteria it meets, and how it is seen. */
export interface DoneWhenEntry {
  outcome: string;
  /** SC-XXX ids from the referenced spec */
  meets?: string[];
  /** The command whose exit code shows the outcome. */
  command?: string;
  /** A look by the person, for what only a person can judge. */
  look?: DoneWhenLook;
}

export interface PlanData {
  /** Plan title */
  name: string;
  /** Status: planned | in_progress | completed */
  status?: string;
  /** Optional plan-level control posture (autopilot|standard|review|driver) */
  posture?: string;
  /** Optional reason for the plan-level posture, one line, written only beside a posture */
  postureReason?: string;
  /** Optional plan-level UI-work declaration (none|mixed|ui|explore) */
  uiWork?: string;
  /** Optional plan-level text-work declaration (none|text) */
  textWork?: string;
  /** Optional plan-level design-system override, on top of the project's own declaration */
  designSystem?: string;
  /** 2-3 sentence overview */
  overview: string;
  /** Done When entries (optional: plans written before them have none, and render unchanged) */
  doneWhen?: DoneWhenEntry[];
  /** Reference to specs/ file */
  specRef: string;
  /** Snapshot of the spec at authoring time, for drift detection. */
  specSnapshot?: { hash: string; frIds: string[] };
  /** Dependencies or blockers */
  dependencies: string[];
  /** Optional contracts-first declaration (structures + interfaces) */
  contracts?: ContractsData;
  /** Optional runnable must-not-break commands */
  invariants?: string[];
  /** Phases with tasks */
  phases: PhaseData[];
  /** Summary rows for the table */
  summary?: PlanSummaryRow[];
}

const MEETS_SUFFIX = /\s+\(meets: ([^)]*)\)$/;

const HOW_SEEN_LINE = /^\s+- (command|open|see): (.*)$/;

function renderDoneWhenEntry(entry: DoneWhenEntry): string {
  const meets = entry.meets ?? [];
  const head = meets.length > 0 ? `- ${entry.outcome} (meets: ${meets.join(", ")})` : `- ${entry.outcome}`;
  const command = entry.command === undefined ? [] : [`  - command: ${entry.command}`];
  const look = entry.look === undefined ? [] : [`  - open: ${entry.look.open}`, `  - see: ${entry.look.see}`];
  return [head, ...command, ...look].join("\n");
}

/** Done When as complete prints it: boxes left unticked, since the operator judges each outcome, not the tool. */
export function renderDoneWhenChecklist(entries: DoneWhenEntry[]): string[] {
  return entries.map((entry) => renderDoneWhenEntry(entry).replace(/^- /, "- [ ] "));
}

/**
 * Parse a plan's `## Done When` section back into entries: the inverse of the rendering, so claim and
 * complete read what create-plan wrote. Returns an empty list for plans without the section.
 */
export function parseDoneWhen(planContent: string): DoneWhenEntry[] {
  const lines = planContent.split("\n");
  const start = lines.findIndex((line) => /^## Done When\s*$/.test(line));
  if (start === -1) return [];
  const entries: DoneWhenEntry[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,6}\s/.test(line) || line.trim() === "---") break;
    const howSeen = HOW_SEEN_LINE.exec(line);
    const last = entries[entries.length - 1];
    if (howSeen !== null && last !== undefined) {
      const [, field, value] = howSeen;
      if (field === "command") last.command = value.trim();
      else last.look = { open: "", see: "", ...last.look, [field]: value.trim() };
      continue;
    }
    if (!line.startsWith("- ")) continue;
    const text = line.slice(2).trim();
    const match = MEETS_SUFFIX.exec(text);
    if (!match) {
      entries.push({ outcome: text });
      continue;
    }
    const meets = match[1].split(",").map((id) => id.trim()).filter((id) => id.length > 0);
    entries.push({ outcome: text.slice(0, match.index), meets });
  }
  return entries;
}

function formatYamlValue(value: string, indent: number): string {
  const prefix = " ".repeat(indent);
  if (value.includes("\n")) {
    const lines = value.trimEnd().split("\n");
    return "|\n" + lines.map((line) => `${prefix}  ${line}`).join("\n");
  }
  return value;
}

function formatArray(items: string[]): string {
  if (items.length === 0) return "[]";
  return "[" + items.join(", ") + "]";
}

function renderTask(task: TaskData): string {
  const lines: string[] = [];

  lines.push(`- task: ${task.task}`);
  lines.push(`  name: ${task.name}`);
  lines.push(`  files: ${formatArray(task.files)}`);
  lines.push(`  owner: ${task.owner}`);
  if (task.posture) lines.push(`  posture: ${task.posture}`);
  if (task.uiWork) lines.push(`  uiWork: ${task.uiWork}`);
  if (task.textWork) lines.push(`  textWork: ${task.textWork}`);
  if (task.behaviour) lines.push(`  behaviour: ${task.behaviour}`);
  if (task.aim) lines.push(`  aim: ${task.aim}`);
  if (task.aimSeen) lines.push(`  aimSeen: ${task.aimSeen}`);
  if (task.designSystem) lines.push(`  designSystem: ${task.designSystem}`);
  lines.push(`  parallel: ${task.parallel}`);
  lines.push(`  blockedBy: ${formatArray(task.blockedBy)}`);
  lines.push(`  implements: ${formatArray(task.implements)}`);
  lines.push(`  action: ${formatYamlValue(task.action, 2)}`);
  lines.push(`  verify: ${formatYamlValue(task.verify, 2)}`);
  lines.push(`  done: ${task.done}`);

  return lines.join("\n");
}

export function renderPlan(data: PlanData): string {
  const lines: string[] = [];

  lines.push(`# ${data.name}`);
  lines.push("");
  lines.push(`**Status**: ${data.status ?? "planned"}`);
  if (data.posture) lines.push(`**Posture**: ${data.posture}`);
  if (data.posture && data.postureReason) lines.push(`**Posture reason**: ${data.postureReason}`);
  if (data.uiWork) lines.push(`**UI work**: ${data.uiWork}`);
  if (data.textWork) lines.push(`**Text work**: ${data.textWork}`);
  if (data.designSystem) lines.push(`**Design system override**: ${data.designSystem}`);
  lines.push("");

  // Overview
  lines.push("## Overview");
  lines.push(data.overview);
  lines.push("");

  // Done When renders only when present, so a plan without it renders exactly as before.
  const doneWhen = data.doneWhen ?? [];
  if (doneWhen.length > 0) {
    lines.push("## Done When");
    for (const entry of doneWhen) {
      lines.push(renderDoneWhenEntry(entry));
    }
    lines.push("");
  }

  // Spec
  lines.push("## Spec");
  lines.push(data.specRef);
  if (data.specSnapshot) {
    // Parseable drift baseline — validate compares the spec's current state to this.
    lines.push(
      `Spec snapshot: hash=${data.specSnapshot.hash} FRs=[${data.specSnapshot.frIds.join(", ")}]`,
    );
  }
  lines.push("");

  // Dependencies
  lines.push("## Dependencies");
  if (data.dependencies.length === 0) {
    lines.push("- (none)");
  } else {
    for (const dep of data.dependencies) {
      lines.push(`- ${dep}`);
    }
  }
  lines.push("");

  // Contracts and Invariants render only when they carry entries: absent or
  // empty produces today's output byte-for-byte. Both are YAML blocks like the
  // task blocks, so downstream readers parse rather than scrape them.
  const structures = data.contracts?.structures ?? [];
  const interfaces = data.contracts?.interfaces ?? [];
  if (structures.length > 0 || interfaces.length > 0) {
    lines.push("## Contracts");
    lines.push("");
    for (const [key, entries] of [["structures", structures], ["interfaces", interfaces]] as const) {
      if (entries.length === 0) continue;
      lines.push(`${key}:`);
      for (const entry of entries) {
        lines.push(`  - name: ${entry.name}`);
        lines.push(`    description: ${entry.description}`);
      }
    }
    lines.push("");
  }

  const invariants = data.invariants ?? [];
  if (invariants.length > 0) {
    lines.push("## Invariants");
    lines.push("");
    for (const invariant of invariants) {
      lines.push(`- ${invariant}`);
    }
    lines.push("");
  }

  lines.push("---");
  lines.push("");

  // Phases
  for (const phase of data.phases) {
    lines.push(`## Phase ${phase.number}: ${phase.name}`);
    lines.push("");

    for (let i = 0; i < phase.tasks.length; i++) {
      lines.push(renderTask(phase.tasks[i]));
      if (i < phase.tasks.length - 1) {
        lines.push("");
      }
    }

    lines.push("");
    lines.push("---");
    lines.push("");
  }

  // Summary
  const summaryRows = data.summary ?? data.phases.map((phase) => ({
    phase: phase.number,
    tasks: phase.tasks.length,
    outcome: phase.name,
  }));

  lines.push("## Summary");
  lines.push("");
  lines.push("| Phase | Tasks | Outcome |");
  lines.push("|-------|-------|---------|");
  for (const row of summaryRows) {
    lines.push(`| ${row.phase} | ${row.tasks} | ${row.outcome} |`);
  }
  lines.push("");

  const totalTasks = data.phases.reduce((sum, p) => sum + p.tasks.length, 0);
  lines.push(`**Total Tasks**: ${totalTasks}`);
  lines.push("");

  return lines.join("\n");
}
