import { homedir } from "node:os";
import { basename, join } from "node:path";
import { systemPaths } from "../utils/windows.js";
import { shellQuote } from "../heavy/shell.js";
import { PASSED_FOLDER } from "../tests-for/passed.js";
import { checkCommandPaths, checkWritePath, isProtected, protectedPaths, throughLinks, type Act, type ProtectedPaths } from "./checks.js";
import { readCommand, wordAsWritten, type CommandReading, type ProgramRun } from "./command.js";
import type { DecideContext, RuleFinding } from "./decide.js";
import { workspaceFolders, type LoadedRule } from "./load.js";
import { UNDERWAY_FILE } from "./move-changes.js";
import { ASKED_NOTE_ENDING, isOfMemory, MADE_KINDS, MEMORY_KINDS, openProposal, PROPOSAL_KINDS, PROPOSALS_FOLDER, proposalText, type SavedProposal } from "./proposals.js";

/**
 * The guard of the shipped rule on the memory: the memory folder of every workspace (its rules
 * included), its profile and its learned conventions, and the same files of a legacy root, are written
 * by no tool and no shell command of an agent. What is kept there on a person's word is saved first
 * and kept by its name and mark, and that command stops for the person, with the text that will be
 * kept, whole, and where; the clean-up and the counting of uses keep their agreed way.
 */

export const MEMORY_RULE = "memory-needs-a-yes";

/** The commands that keep something there from their whole input, which a person at a terminal uses and an agent does not. */
const WHOLE_INPUT_COMMANDS = new Set<string>(MEMORY_KINDS.filter((kind) => !MADE_KINDS.includes(kind)).map((kind) => PROPOSAL_KINDS[kind]));
/** The commands that keep something in those files, which the person is asked about. */
const KEEPING_COMMANDS = new Set(["keep", ...WHOLE_INPUT_COMMANDS, "workspace-init", "upgrade"]);
/** The clean-up of the memory and the counting of uses, let through as agreed. */
const AGREED_COMMANDS = new Set(["memory-compact-apply", "memory-fold", "record-use"]);
/** Saving a proposal writes no file of the memory, whatever file its input names. */
const ANSWERED_COMMANDS = new Set([...KEEPING_COMMANDS, ...AGREED_COMMANDS, "proposal-save", "rules-propose", "rules-move-save", "rules-move-back"]);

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
    const at = run.arguments.findIndex((argument) => /(^|[\\/])mcp-server[\\/](dist[\\/]cli\.js|src[\\/]cli\.ts)$/.test(argument) || /^(dist[\\/]cli\.js|src[\\/]cli\.ts)$/.test(argument));
    if (at === -1) return undefined;
    rest = run.arguments.slice(at + 1);
  } else return undefined;
  const [command, input] = rest;
  if (command === undefined) return undefined;
  return { command, input: input === undefined ? undefined : wordAsWritten(input, reading), run };
}

/** The command heavy-run would start and its folder, as a line of its own; undefined for any other run. */
export function heavyRunLine(duncan: DuncanRun | undefined, platform?: NodeJS.Platform): { line: string; folder: string | undefined } | undefined {
  if (duncan?.command !== "heavy-run" || duncan.input === undefined) return undefined;
  const input = fieldsIn(duncan.input);
  const command = input?.command;
  if (!Array.isArray(command) || command.length === 0 || !command.every((word): word is string => typeof word === "string")) return undefined;
  const { folder } = duncan.run;
  return { line: command.map(shellQuote).join(" "), folder: folder === undefined ? undefined : systemPaths(platform).resolve(folder, typeof input?.cwd === "string" ? input.cwd : ".") };
}

/** The files of the memory of every place on a root, as absolute patterns. */
export function memoryPaths(rootDir: string, rule?: LoadedRule, platform?: NodeJS.Platform): ProtectedPaths {
  const patterns = workspaceFolders(rootDir).flatMap(({ dir, legacy }) => [
    join(dir, "memory", "*"),
    join(dir, "profile.md"),
    legacy ? join(rootDir, "domains", "it", "conventions.md") : join(dir, "conventions.md"),
  ]);
  const declared = rule?.check?.kind === "path" ? protectedPaths(rule.check.paths, { rootDir, platform }).patterns : [];
  return { patterns: throughLinks(rootDir, [...new Set([...patterns, ...declared])]), byFolder: true, paths: systemPaths(platform) };
}

/** Machine data the keeping and the checks trust, each place with what to do in place of a write there. */
const MACHINE_DATA: { path: string; instead: string }[] = [
  { path: UNDERWAY_FILE, instead: "Leave it to the person: the person removes it once they have read it, and then the command is run again." },
  { path: `${PROPOSALS_FOLDER}/*`, instead: "To change a proposal, save it again with the command that saved it, which answers a new keep command." },
  { path: `${PASSED_FOLDER}/*`, instead: "To change what the record says, run the tests with tests-for or heavy-run, which write it." },
];

const MACHINE_DATA_RULE = "The note of a move under way, the saved proposals and the records of the tests are machine data that only Duncan's own commands write.";

/** The places of machine data on a root, as absolute patterns beside the memory's own. */
export function machineDataPaths(rootDir: string, platform?: NodeJS.Platform): ProtectedPaths {
  return { patterns: throughLinks(rootDir, MACHINE_DATA.map(({ path }) => join(rootDir, path))), byFolder: true, paths: systemPaths(platform) };
}

/** The Duncan commands that write to a path their input gives, with the fields that give it. */
const PATH_WRITING_COMMANDS = new Map<string, string[]>([
  ["export-product", ["target"]],
  ["release-build", ["target", "workDir"]],
  ["workspace-init", ["path"]],
  ["workspace-mount", ["path"]],
  ["migrate-instance", ["report"]],
]);

function machineDataRefusal(rule: LoadedRule, on: string, path: string, rootDir: string, platform?: NodeJS.Platform): RuleFinding {
  const places = MACHINE_DATA.filter((place) => isProtected(path, { patterns: throughLinks(rootDir, [join(rootDir, place.path)]), byFolder: true, paths: systemPaths(platform) }, true));
  return { rule: { ...rule, rule: MACHINE_DATA_RULE }, acts: "refuse", on: `${on}: ${path} is machine data that only Duncan's own commands write`, instead: places.map(({ instead }) => instead).join(" ") };
}

/** A heavy-run whose command cannot be read from the line, so that what it wraps was never judged as a line of its own. */
const isUnreadHeavyRun = (duncan: DuncanRun): boolean => duncan.command === "heavy-run" && heavyRunLine(duncan) === undefined;

/** Whether a line writes a place of machine data; Duncan's own runs are passed over, but for a heavy-run that cannot be read and for the fields that name where they write. */
function machineDataFinding(rule: LoadedRule, reading: CommandReading, duncanRuns: DuncanRun[], act: Extract<Act, { kind: "command" }>, rootDir: string, home: string, platform?: NodeJS.Platform): RuleFinding | undefined {
  const guarded = machineDataPaths(rootDir, platform);
  const { resolve } = systemPaths(platform);
  const written = checkCommandPaths(reading, act.cwd, guarded, home, (run) => duncanRuns.some((duncan) => duncan.run === run && !isUnreadHeavyRun(duncan)));
  if (written.answer === "breaks") return machineDataRefusal(rule, written.on, written.named ?? written.on, rootDir, platform);
  for (const duncan of duncanRuns) {
    const fields = PATH_WRITING_COMMANDS.get(duncan.command);
    const data = fields === undefined || duncan.input === undefined ? undefined : fieldsIn(duncan.input);
    if (fields === undefined || data === undefined) continue;
    for (const field of fields) {
      const value = data[field];
      if (typeof value !== "string") continue;
      const path = [resolve(duncan.run.folder ?? act.cwd, value), resolve(rootDir, value)].find((each) => isProtected(each, guarded, true));
      if (path !== undefined) return machineDataRefusal(rule, `${duncan.command} with ${field} ${value}`, path, rootDir, platform);
    }
  }
  return undefined;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

const said = (value: unknown, otherwise: string): string => (typeof value === "string" && value.trim() !== "" ? value : otherwise);

/** What the person is asked for the two commands that keep something without a saved proposal. */
function questionFor(command: string, data: Record<string, unknown>): string {
  if (command === "workspace-init") return `Create the workspace ${said(data.name, "with no name")} at ${said(data.path, `workspaces/${said(data.name, "?")}`)}, with an empty memory index and an empty profile.`;
  return "Apply the upgrade: its migrations may move or write memory, profile and convention files. Its dry run lists each file first.";
}

const FORM_THAT_CAN = "Give the JSON on the command line itself, written out whole in single quotes, so the person sees what will be kept: ./duncan <command> '<json>'.";
export const WITHOUT_HEAVY_RUN = "Run the command on its own, without heavy-run, so the person is asked.";
const formFor = (command: string): string => FORM_THAT_CAN.replace("<command>", command);

/** The two steps in the place of a command that takes its whole input. */
export const twoStepsFor = (command: string): string => {
  const kind = Object.entries(PROPOSAL_KINDS).find(([, old]) => old === command)?.[0] ?? "<kind>";
  return `Save it first and keep it by its name: ./duncan proposal-save '{"kind":"${kind}","input":<what ${command} takes, without approved>}', then show the person the text it answers and run the keep command it gives, which asks for their yes.`;
};

/** Every run of Duncan's command line on a line, those that heavy-run would start among them. */
export function duncanRunsOf(reading: CommandReading, home: string, platform?: NodeJS.Platform, depth = 0): (DuncanRun & { isWrapped: boolean })[] {
  return reading.runs.flatMap((run) => {
    const duncan = duncanRunOf(run, reading);
    if (duncan === undefined) return [];
    const wrapped = depth > 2 ? undefined : heavyRunLine(duncan, platform);
    return wrapped === undefined ? [{ ...duncan, isWrapped: depth > 0 }] : duncanRunsOf(readCommand(wrapped.line, wrapped.folder ?? "/", home, platform), home, platform, depth + 1);
  });
}

/** What a run of keep speaks of: the proposal as it was saved and shown, or why it cannot be asked about, with what to do. */
export type KeepAsked = { saved: SavedProposal } | { on: string; instead: string };

export function keepAsked(duncan: DuncanRun, rootDir: string): KeepAsked {
  if (duncan.input === undefined) return { on: "keep with its input from a pipe, a file or a value made when the line runs", instead: formFor("keep") };
  const data = fieldsIn(duncan.input);
  if (data === undefined || typeof data.name !== "string" || typeof data.mark !== "string") return { on: "keep with no name and mark to read", instead: "Run the keep command that proposal-save or rules-propose answered, as it stands." };
  try {
    return { saved: openProposal(rootDir, data.name, data.mark) };
  } catch (error) {
    return { on: `keep: ${(error as Error).message}`, instead: "Save the proposal with proposal-save, or with rules-propose for a rule, show the person the text it answers and run the keep command it gives." };
  }
}

/** The question for a saved proposal: its text whole, and the short command as the last line. */
export const keepQuestion = (text: string, duncan: DuncanRun, cwd: string): string => `${text}\n\nThe command: ${basename(duncan.run.path)} keep ${duncan.input ?? ""} (in ${cwd})`;

function fieldsIn(input: string): Record<string, unknown> | undefined {
  try {
    return record(JSON.parse(input));
  } catch {
    return undefined;
  }
}

/** A write of a note that the person was asked, for while the rule on the memory is off: that switch opens the saved proposals, and the question for the other kinds stands. */
export function askedNoteWritten(act: Act, context: DecideContext): string | undefined {
  const guarded = { ...machineDataPaths(context.rootDir, context.platform), patterns: throughLinks(context.rootDir, [join(context.rootDir, PROPOSALS_FOLDER, `*${ASKED_NOTE_ENDING}`)]) };
  if (act.kind === "agent") return undefined;
  const home = context.home ?? homedir();
  const reading = act.kind === "command" ? readCommand(act.command, act.cwd, home, context.platform) : undefined;
  const written = act.kind === "write" ? checkWritePath(act, guarded) : checkCommandPaths(reading as CommandReading, act.cwd, guarded, home, (run) => duncanRunOf(run, reading as CommandReading) !== undefined);
  return written.answer === "breaks" ? written.on : undefined;
}

export function memoryGuard(rule: LoadedRule, act: Act, context: DecideContext): RuleFinding | "clear" | { cannotJudge: string } {
  const guarded = memoryPaths(context.rootDir, rule, context.platform);
  if (act.kind === "write") {
    const machine = checkWritePath(act, machineDataPaths(context.rootDir, context.platform));
    if (machine.answer === "breaks") return machineDataRefusal(rule, act.tool, systemPaths(context.platform).resolve(act.cwd, act.path), context.rootDir, context.platform);
    const answer = checkWritePath(act, guarded);
    return answer.answer === "breaks" ? { rule, acts: "refuse", on: answer.on } : "clear";
  }
  if (act.kind !== "command") return "clear";
  const home = context.home ?? homedir();
  const reading = readCommand(act.command, act.cwd, home, context.platform);
  const duncanRuns = reading.runs.map((run) => duncanRunOf(run, reading)).filter((found): found is DuncanRun => found !== undefined);
  const answeredHere = new Set(duncanRuns.filter((duncan) => ANSWERED_COMMANDS.has(duncan.command)).map((duncan) => duncan.run));

  for (const duncan of duncanRuns) {
    const wrapped = heavyRunLine(duncan, context.platform);
    if (wrapped === undefined) continue;
    const inside = memoryGuard(rule, { kind: "command", command: wrapped.line, cwd: wrapped.folder ?? act.cwd }, context);
    if (inside === "clear" || "cannotJudge" in inside) continue;
    return inside.acts === "ask" ? { rule, acts: "refuse", on: `${inside.on} through heavy-run`, instead: WITHOUT_HEAVY_RUN } : inside;
  }

  const machine = machineDataFinding(rule, reading, duncanRuns, act, context.rootDir, home, context.platform);
  if (machine !== undefined) return machine;

  const written = checkCommandPaths(reading, act.cwd, guarded, home, (run) => answeredHere.has(run));
  if (written.answer === "breaks") return { rule, acts: "refuse", on: written.on };

  const keeping = duncanRuns.filter((duncan) => KEEPING_COMMANDS.has(duncan.command) && !(duncan.command === "upgrade" && isDryRun(duncan)));
  if (keeping.length === 0) return written.answer === "cannot-judge" ? { cannotJudge: written.why } : "clear";
  if (keeping.length > 1) return { rule, acts: "refuse", on: `${keeping.map((duncan) => duncan.command).join(" and ")} in one line`, instead: "Run each keeping command on its own, so the person gives a yes to each." };

  const [duncan] = keeping;
  if (WHOLE_INPUT_COMMANDS.has(duncan.command)) return { rule, acts: "refuse", on: `${duncan.command} with its whole input on the line`, instead: twoStepsFor(duncan.command) };
  if (duncan.command === "keep") {
    const asked = keepAsked(duncan, context.rootDir);
    if ("on" in asked) return { rule, acts: "refuse", ...asked };
    const { content } = asked.saved;
    if (!isOfMemory(content.kind)) return "clear";
    return { rule, acts: "ask", on: "keep", question: keepQuestion(proposalText(content, { rootDir: context.rootDir, engineDir: context.rootDir }), duncan, act.cwd) };
  }
  if (duncan.input === undefined) return { rule, acts: "refuse", on: `${duncan.command} with its input from a pipe, a file or a value made when the line runs`, instead: formFor(duncan.command) };
  const data = fieldsIn(duncan.input);
  if (data === undefined) return { rule, acts: "refuse", on: `${duncan.command} with input that is not a JSON object`, instead: formFor(duncan.command) };
  return { rule, acts: "ask", on: duncan.command, question: `${questionFor(duncan.command, data)}\n\nThe command: ${basename(duncan.run.path)} ${duncan.command} (in ${act.cwd})` };
}

function isDryRun(duncan: DuncanRun): boolean {
  const data = fieldsIn(duncan.input ?? "{}");
  return data !== undefined && data.dryRun !== false;
}
