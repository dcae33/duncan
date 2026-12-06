/**
 * Project template engine.
 * Renders project.md content and provides project directory structure.
 */

export interface ProjectData {
  /** Project name (kebab-case) */
  name: string;
  /** Vision statement */
  vision: string;
  /** Project location path (optional) */
  location?: string;
  /** Stack description */
  stack: string;
  /** Architecture description */
  architecture?: string;
  /** Conventions (key-value or free text) */
  conventions?: string;
  /** Common commands */
  commands?: string;
  /** Known gotchas */
  gotchas?: string[];
  /** Context hints for auto-loading resources */
  contextHints?: string;
  /** Focus areas */
  focusAreas?: string;
}

export function renderProjectMd(data: ProjectData): string {
  const lines: string[] = [];

  // Title: convert kebab-case to Title Case
  const title = data.name
    .split("-")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");

  lines.push(`# ${title}`);
  lines.push("");

  // Vision
  lines.push("## Vision");
  lines.push(data.vision);
  lines.push("");

  // Location
  if (data.location) {
    lines.push("## Location");
    lines.push(`\`${data.location}\``);
    lines.push("");
  }

  // Stack
  lines.push("## Stack");
  lines.push(data.stack);
  lines.push("");

  // Architecture
  if (data.architecture) {
    lines.push("## Architecture");
    lines.push(data.architecture);
    lines.push("");
  }

  // Conventions
  if (data.conventions) {
    lines.push("## Conventions");
    lines.push(data.conventions);
    lines.push("");
  }

  // Commands
  if (data.commands) {
    lines.push("## Commands");
    lines.push(data.commands);
    lines.push("");
  }

  // Gotchas
  if (data.gotchas && data.gotchas.length > 0) {
    lines.push("## Gotchas");
    for (const gotcha of data.gotchas) {
      lines.push(`- ${gotcha}`);
    }
    lines.push("");
  }

  // Context Hints
  if (data.contextHints) {
    lines.push("## Context Hints");
    lines.push(data.contextHints);
    lines.push("");
  }

  // Focus Areas
  {
    lines.push("## Focus Areas");
    if (data.focusAreas) {
      lines.push(data.focusAreas);
    }
    lines.push(
      "**Agent Escalation**: If a sub-agent needs context not provided in its brief, it should use SendMessage to request it from the parent rather than guessing.",
    );
    lines.push("");
  }

  return lines.join("\n");
}

/**
 * Returns the list of directories and files to create for a new project.
 * Directories end with "/", files do not.
 */
export function getProjectStructure(name: string): string[] {
  return [
    "project.md",
    `load-${name}.md`,
    "state/meta.yaml",
    "state/milestones/.gitkeep",
    "specs/",
    "plans/",
    "plan-groups/",
    "roadmap.md",
    "summary.md",
    "todos.md",
    "research/",
    "resources/",
  ];
}
