import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { shellQuote } from "../heavy/shell.js";
import { checkCommandPaths, checkWritePath, protectedPaths, type Act, type ProtectedPaths } from "./checks.js";
import { readCommand, wordAsWritten, type CommandReading, type ProgramRun } from "./command.js";
import type { DecideContext, RuleFinding } from "./decide.js";
import { workspaceFolders, type LoadedRule } from "./load.js";

/**
 * The guard of the shipped rule on the memory: the memory folder of every workspace (its rules
 * included), its profile and its learned conventions, and the same files of a legacy root, are written
 * by no tool and no shell command of an agent. The commands that keep something there on a person's
 * word stop for the person, with the text that will be kept, whole, and where; the clean-up and the
 * counting of uses keep their agreed way.
 */

export const MEMORY_RULE = "memory-needs-a-yes";

/** The commands that keep something in those files, which the person is asked about. */
const KEEPING_COMMANDS = new Set(["apply-proposal", "promote", "retire", "workspace-init", "upgrade"]);
/** The clean-up of the memory and the counting of uses, let through as agreed. */
const AGREED_COMMANDS = new Set(["memory-compact-apply", "memory-fold", "record-use"]);

export interface DuncanRun {
  command: string;
  /** The JSON input as the line writes it; undefined when it is not on the line. */
  input: string | undefined;
  run: ProgramRun;
}

/** A run of Duncan's own command line: the launcher, or node or tsx on the built or source CLI. */
export function duncanRunOf(run: ProgramRun, reading: CommandReading): DuncanRun | undefined {
  let rest: string[];
  if (run.program === "duncan") rest = run.arguments;
  else if (["node", "tsx", "npx"].includes(run.program)) {
    const at = run.arguments.findIndex((argument) => /(^|\/)mcp-server\/(dist\/cli\.js|src\/cli\.ts)$/.test(argument) || /^(dist\/cli\.js|src\/cli\.ts)$/.test(argument));
    if (at === -1) return undefined;
    rest = run.arguments.slice(at + 1);
  } else return undefined;
  const [command, input] = rest;
  if (command === undefined) return undefined;
  return { command, input: input === undefined ? undefined : wordAsWritten(input, reading), run };
}

/** The command heavy-run would start and its folder, as a line of its own; undefined for any other run. */
export function heavyRunLine(duncan: DuncanRun | undefined): { line: string; folder: string | undefined } | undefined {
  if (duncan?.command !== "heavy-run" || duncan.input === undefined) return undefined;
  let input: Record<string, unknown> | undefined;
  try {
    input = record(JSON.parse(duncan.input));
  } catch {
    return undefined;
  }
  const command = input?.command;
  if (!Array.isArray(command) || command.length === 0 || !command.every((word): word is string => typeof word === "string")) return undefined;
  const { folder } = duncan.run;
  return { line: command.map(shellQuote).join(" "), folder: folder === undefined ? undefined : resolve(folder, typeof input?.cwd === "string" ? input.cwd : ".") };
}

/** The files of the memory of every place on a root, as absolute patterns. */
export function memoryPaths(rootDir: string, rule?: LoadedRule): ProtectedPaths {
  const patterns = workspaceFolders(rootDir).flatMap(({ dir, legacy }) => [
    join(dir, "memory", "*"),
    join(dir, "profile.md"),
    legacy ? join(rootDir, "domains", "it", "conventions.md") : join(dir, "conventions.md"),
  ]);
  const declared = rule?.check?.kind === "path" ? protectedPaths(rule.check.paths, { rootDir }).patterns : [];
  return { patterns: [...new Set([...patterns, ...declared])] };
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

const said = (value: unknown, otherwise: string): string => (typeof value === "string" && value.trim() !== "" ? value : otherwise);

/** What the person is asked for a keeping command: what will be kept, whole, and where. */
function questionFor(duncan: DuncanRun, data: Record<string, unknown>): string {
  switch (duncan.command) {
    case "apply-proposal": {
      const proposal = record(data.proposal) ?? {};
      const where = typeof data.workspace === "string" ? `the workspace ${data.workspace}` : typeof data.project === "string" ? `the workspace of the project ${data.project}` : "the default workspace";
      return [
        `Keep a ${said(proposal.type, "proposal")} in ${where}: ${said(proposal.target, "no target given")} (layer ${said(proposal.layer, "not given")}), dated ${said(data.date, "with no date")}.`,
        ...(typeof proposal.description === "string" ? [`What it is: ${proposal.description}`] : []),
        "The text that will be kept, whole:",
        said(proposal.change, "(no text given)"),
      ].join("\n");
    }
    case "promote":
      return `Mark ${said(data.target, "no target given")} as established, dated ${said(data.date, "with no date")}. Its text is not changed.`;
    case "retire":
      return `Retire the skill ${said(data.target, "no target given")}, dated ${said(data.date, "with no date")}${typeof data.reason === "string" ? `, because: ${data.reason}` : ""}. It is archived, not deleted.`;
    case "workspace-init":
      return `Create the workspace ${said(data.name, "with no name")} at ${said(data.path, `workspaces/${said(data.name, "?")}`)}, with an empty memory index and an empty profile.`;
    default:
      return "Apply the upgrade: its migrations may move or write memory, profile and convention files. Its dry run lists each file first.";
  }
}

const FORM_THAT_CAN = "Give the JSON on the command line itself, written out whole in single quotes, so the person sees what will be kept: ./duncan <command> '<json>'.";

export function memoryGuard(rule: LoadedRule, act: Act, context: DecideContext): RuleFinding | "clear" | { cannotJudge: string } {
  const guarded = memoryPaths(context.rootDir, rule);
  if (act.kind === "write") {
    const answer = checkWritePath(act, guarded);
    return answer.answer === "breaks" ? { rule, acts: "refuse", on: answer.on } : "clear";
  }
  if (act.kind !== "command") return "clear";
  const home = context.home ?? homedir();
  const reading = readCommand(act.command, act.cwd, home);
  const duncanRuns = reading.runs.map((run) => duncanRunOf(run, reading)).filter((found): found is DuncanRun => found !== undefined);
  const answeredHere = new Set(duncanRuns.filter((duncan) => KEEPING_COMMANDS.has(duncan.command) || AGREED_COMMANDS.has(duncan.command)).map((duncan) => duncan.run));

  for (const duncan of duncanRuns) {
    const wrapped = heavyRunLine(duncan);
    if (wrapped === undefined) continue;
    const inside = memoryGuard(rule, { kind: "command", command: wrapped.line, cwd: wrapped.folder ?? act.cwd }, context);
    if (inside === "clear" || "cannotJudge" in inside) continue;
    return inside.acts === "ask" ? { rule, acts: "refuse", on: `${inside.on} through heavy-run`, instead: "Run the command on its own, without heavy-run, so the person is asked." } : inside;
  }

  const written = checkCommandPaths(reading, act.cwd, guarded, home, (run) => answeredHere.has(run));
  if (written.answer === "breaks") return { rule, acts: "refuse", on: written.on };

  const keeping = duncanRuns.filter((duncan) => KEEPING_COMMANDS.has(duncan.command) && !(duncan.command === "upgrade" && isDryRun(duncan)));
  if (keeping.length === 0) return written.answer === "cannot-judge" ? { cannotJudge: written.why } : "clear";
  if (keeping.length > 1) return { rule, acts: "refuse", on: `${keeping.map((duncan) => duncan.command).join(" and ")} in one line`, instead: "Run each keeping command on its own, so the person gives a yes to each." };

  const [duncan] = keeping;
  if (duncan.input === undefined) return { rule, acts: "refuse", on: `${duncan.command} with its input from a pipe, a file or a value made when the line runs`, instead: FORM_THAT_CAN.replace("<command>", duncan.command) };
  let data: Record<string, unknown> | undefined;
  try {
    data = record(JSON.parse(duncan.input));
  } catch {
    data = undefined;
  }
  if (data === undefined) return { rule, acts: "refuse", on: `${duncan.command} with input that is not a JSON object`, instead: FORM_THAT_CAN.replace("<command>", duncan.command) };
  return { rule, acts: "ask", on: duncan.command, question: `${questionFor(duncan, data)}\n\nThe command: ${basename(duncan.run.path)} ${duncan.command} (in ${act.cwd})` };
}

function isDryRun(duncan: DuncanRun): boolean {
  try {
    return record(JSON.parse(duncan.input ?? "{}"))?.dryRun !== false;
  } catch {
    return false;
  }
}
