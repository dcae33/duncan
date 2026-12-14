import { readFileSync } from "node:fs";
import { join } from "node:path";
import { shellQuote } from "../heavy/shell.js";

/** Where the engine ships the reviewer's instructions, from the engine's folder. */
export const BRIEF_PATH = join("domains", "it", "review", "brief.md");

export function readBrief(engineDir: string): string {
  return readFileSync(join(engineDir, BRIEF_PATH), "utf-8").trimEnd();
}

export interface ReviewRequestParts {
  brief: string;
  /** The file holding the text of the change. */
  changeFile: string;
  /** The spec and the plan that were named, by path. */
  documents: readonly string[];
  /** The built command whose heavy-run starts a test or a build. */
  cliPath: string;
  /** The reviewer's working folder, which heavy jobs run in by default. */
  workingFolder: string;
}

/** The line that runs a test or a build through the heavy-job runner, with the program and its arguments left for the reviewer to fill. */
export const heavyRunLine = (cliPath: string, workingFolder: string): string =>
  `node ${shellQuote(cliPath)} heavy-run ${shellQuote(JSON.stringify({ command: ["<program>", "<argument>"], cwd: workingFolder }))}`;

/** What a session is asked: the brief, then the change, the documents and the line for heavy jobs, and nothing else of the project. */
export function buildReviewRequest(parts: ReviewRequestParts): string {
  const lines = [parts.brief, "", "## This review", "", `The text of the change: ${parts.changeFile}`];
  if (parts.documents.length > 0) lines.push("The documents named:", ...parts.documents.map((path) => `- ${path}`));
  lines.push("To run a test or a build, use this line with the program and its arguments filled in as a list, one run at a time:", heavyRunLine(parts.cliPath, parts.workingFolder));
  return lines.join("\n");
}
