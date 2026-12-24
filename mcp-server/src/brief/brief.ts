import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import type { FindPlaces } from "../find/find.js";
import { resolveTextWork } from "../tasks/plan-fields.js";
import { parsePlanTasks, type PlanTask } from "../tools/get-next-tasks.js";
import { projectNotFound, findProject } from "../workspaces/resolve.js";
import { layersOf, resolveNamedItems } from "../workspaces/layers.js";
import { rootRelative } from "../workspaces/personal.js";
import { bearsOn, factLine, findPlacesOf, skillLine, type BriefPlaces } from "./bearing.js";

/** The text to hand to a subagent, so that it searches for nothing it could have been given. */

export const BRIEF_LIMIT = 6000;
const ROLE_ROOM = 1500;
const TASK_ROOM = 1300;
const REQUIREMENT_ROOM = 700;
const FACT_ROOM = 420;
/** A conventions file longer than this is asked for its part, not read whole. */
const SHORT_ENOUGH = 9000;

const BUILDER = "implementer";
const WRITER = "doc-assistant";

/** Why no text can be made, in words for the agent. */
export class BriefFault extends Error {}

export interface BriefInput {
  task?: string;
  project?: string;
  plan?: string;
  taskId?: string;
  role?: string;
}

interface Asked {
  title: string;
  /** What is to be done, as the plan or the caller says it. */
  action: string;
  words: string;
  isText: boolean;
  project?: string;
  files?: string[];
  requirements?: string;
  proof?: string;
  done?: string;
  owner?: string;
  /** The records the text points to, from the root. */
  records: string[];
}

const cut = (text: string, room: number, rest: string): string => (text.length <= room ? text : `${text.slice(0, room - rest.length - 4).replace(/\s+\S*$/, "")} … ${rest}`);
const readIfThere = (path: string): string | undefined => (existsSync(path) ? readFileSync(path, "utf-8") : undefined);

/** A task in words writes a text when it says so of something people read. */
const WRITES_TEXT = /\b(?:write|draft|document|rewrite|edit)\b.*\b(?:guide|page|readme|report|mail|letter|docs?|documentation|text|article|announcement|notes?|changelog|copy)\b/i;

function planFile(folder: string, plan: string): string {
  const names = existsSync(folder) ? readdirSync(folder).filter((name) => name.endsWith(".md")) : [];
  const wanted = basename(plan).replace(/\.md$/, "");
  const found = names.find((name) => name === `${wanted}.md`) ?? names.find((name) => name.replace(/^\d{8}-/, "") === `${wanted}.md`);
  if (found === undefined) throw new BriefFault(`No plan "${plan}" in ${folder}`);
  return join(folder, found);
}

/** The requirements a task carries out, each with its heading, from the spec the plan names. */
function requirementsOf(spec: string | undefined, ids: readonly string[]): { heading: string; text: string }[] {
  return ids.flatMap((id) => {
    const found = new RegExp(`^###\\s+(${id}:[^\\n]*)\\n([\\s\\S]*?)(?=^##|$(?![\\s\\S]))`, "m").exec(spec ?? "");
    return found === null ? [] : [{ heading: found[1], text: found[2].trim() }];
  });
}

function fromPlan({ project, plan, taskId }: BriefInput, places: BriefPlaces): Asked {
  if (project === undefined || plan === undefined || taskId === undefined) throw new BriefFault("Missing required: task, or project, plan and taskId");
  const ref = findProject(places.instance, project);
  if (ref === null) throw new BriefFault(projectNotFound(project, places.instance.workspaces));
  const file = planFile(join(ref.dir, "plans"), plan);
  const content = readFileSync(file, "utf-8");
  const tasks = parsePlanTasks(content);
  const task: PlanTask | undefined = tasks.find((one) => one.task === taskId);
  if (task === undefined) throw new BriefFault(`The plan ${basename(file)} has no task "${taskId}" (it has ${tasks.map((one) => one.task).join(", ")})`);
  const specName = /\bspecs\/[\w.-]+\.md/.exec(content)?.[0];
  const spec = specName === undefined ? undefined : readIfThere(join(ref.dir, specName));
  const requirements = requirementsOf(spec, task.implements);
  const milestone = basename(file, ".md").replace(/^\d{8}-/, "");
  const notes = join(ref.dir, "state", "notes", `${milestone}.md`);
  const records = [file, ...(spec === undefined || specName === undefined ? [] : [join(ref.dir, specName)]), ...(existsSync(notes) ? [notes] : [])].map((path) => rootRelative(places.instance, path));
  return {
    title: `${task.task} ${task.name}`,
    action: task.action,
    words: [task.name, ...requirements.map(({ heading }) => heading.replace(/^FR-\d+:/, ""))].join(". "),
    isText: resolveTextWork(content, taskId) === "text",
    project: ref.project,
    files: task.files,
    ...(requirements.length === 0 ? {} : { requirements: requirements.map(({ heading, text }) => cut(`${heading}: ${text}`, Math.floor(REQUIREMENT_ROOM / requirements.length), "(the rest is in the spec)")).join("\n") }),
    proof: task.verify,
    done: task.done,
    owner: task.owner,
    records,
  };
}

/** A task's own share of what a claim gives. */
export const wordsOfTask = (task: PlanTask, spec: string | undefined): string => [task.name, ...requirementsOf(spec, task.implements).map(({ heading }) => heading.replace(/^FR-\d+:/, ""))].join(". ");

function askedOf(input: BriefInput, places: BriefPlaces): Asked {
  if (input.task === undefined) return fromPlan(input, places);
  if (typeof input.task !== "string" || input.task.trim() === "") throw new BriefFault("Missing required: task, or project, plan and taskId");
  const project = input.project === undefined ? undefined : findProject(places.instance, input.project)?.project;
  if (input.project !== undefined && project === undefined) throw new BriefFault(projectNotFound(input.project, places.instance.workspaces));
  return { title: "", action: input.task.trim(), words: input.task, isText: WRITES_TEXT.test(input.task), ...(project === undefined ? {} : { project }), records: [] };
}

/** The role's brief: the one asked for, else the task's owner when a role has that name, else the builder's or the writer's. */
function roleOf(asked: Asked, wanted: string | undefined, places: BriefPlaces): string[] {
  const { items } = resolveNamedItems(places.instance, places.engineDir, "personas");
  const named = (name: string | undefined) => items.find((item) => item.name === name);
  if (wanted !== undefined && named(wanted) === undefined) throw new BriefFault(`No role is named "${wanted}" (there are: ${items.map(({ name }) => name).join(", ")})`);
  const role = named(wanted) ?? named(asked.owner) ?? named(asked.isText ? WRITER : BUILDER);
  if (role === undefined) return [];
  const file = rootRelative(places.instance, role.file);
  // Its headings go one level down, under the heading of this text.
  const text = readFileSync(role.file, "utf-8").trim().replace(/^# .*\n+/, "").replace(/^##+ (.*)$/gm, "$1:").replace(/\n{2,}/g, "\n");
  return [`## Your role: ${role.name}`, "", cut(text, ROLE_ROOM, `(the rest: ${file})`), ""];
}

function conventionLines(asked: Asked, places: BriefPlaces): string[] {
  const own = asked.project === undefined ? undefined : findProject(places.instance, asked.project)?.workspace;
  const files = layersOf(places.instance, places.engineDir, "conventions").filter(({ workspace, path }) => existsSync(path) && (workspace === undefined || own === undefined || workspace === own));
  return files.map(({ path }) => {
    const file = rootRelative(places.instance, path);
    return statSync(path).size <= SHORT_ENOUGH ? `- Read \`${file}\` before you write code.` : `- \`${file}\` is long: ask \`find\` for its part on your work.`;
  });
}

/** The whole text for a subagent, at most so many characters. */
export async function briefFor(input: BriefInput, places: BriefPlaces, limit = BRIEF_LIMIT): Promise<string> {
  const unknown = Object.keys(input).filter((field) => !["task", "project", "plan", "taskId", "role"].includes(field));
  if (unknown.length > 0) throw new BriefFault(`brief does not take ${unknown.join(", ")} (allowed: task, project, plan, taskId, role)`);
  const asked = askedOf(input, places);
  const findPlaces: FindPlaces = await findPlacesOf(places);
  const { facts, skills } = await bearsOn(findPlaces, { words: asked.words, project: asked.project, known: asked.records });
  const command = `node ${rootRelative(places.instance, join(places.engineDir, "mcp-server", "dist", "cli.js"))}`;
  const guide = rootRelative(places.instance, join(places.engineDir, "domains", "it", "writing.md"));

  const start = [
    ...roleOf(asked, input.role, places),
    `## Your task${asked.title === "" ? "" : `: ${asked.title}`}`,
    "",
    ...(asked.project === undefined ? [] : [`Project: ${asked.project}.`]),
    cut(asked.action, TASK_ROOM, "(the rest is in the plan)"),
    ...(asked.files === undefined || asked.files.length === 0 ? [] : [`Files: ${cut(asked.files.join(", "), 500, "(all of them are in the plan)")}`]),
    ...(asked.requirements === undefined ? [] : [`It carries out ${asked.requirements}`]),
    ...(asked.records.length === 0 ? [] : [`Records of this work: ${asked.records.join(", ")}`]),
    "",
  ];
  const end = [
    "## How you work",
    "",
    "- Start no agents.",
    "- The rules in `AGENTS.md` and `.ai/rules.md` hold for you: act on each line. No commit, no push, nothing destructive.",
    `- What this text leaves open, ask first: \`${command} find '{"question":"..."${asked.project === undefined ? "" : `,"project":"${asked.project}"`}}'\``,
    ...conventionLines(asked, places),
    ...(asked.isText ? [`- You write a text for people: read \`${guide}\` before the first line, and your text against it at the end.`] : []),
    "",
    "## Done",
    "",
    ...(asked.done === undefined ? [] : [cut(asked.done, 600, "(the rest is in the plan)")]),
    asked.proof === undefined ? "Say at the end what you did, what shows that it works, with the command and its result, and what is left open." : `The proof, which you run before you say that it is done: ${asked.proof}\nSay at the end what you did, its result as printed, and what is left open.`,
  ];
  const skillLines = skills.length === 0 ? [] : ["## Skills that fit", "", ...skills.map((one) => `- ${skillLine(one)}`), "A skill is read and followed.", ""];
  const factLines: string[] = [];
  const whole = (): string => [...start, ...(factLines.length === 0 ? [] : ["## What is known and settled", "", ...factLines, ""]), ...skillLines, ...end].join("\n");
  for (const fact of facts) {
    factLines.push(`- ${factLine(fact, FACT_ROOM)}`);
    if (whole().length > limit) {
      factLines.pop();
      break;
    }
  }
  const text = whole();
  if (text.length > limit) throw new BriefFault(`The text for this task is ${text.length} characters without any fact, over the ${limit} a brief may have: its verify or its paths are too long. Hand over the plan and the task's id.`);
  return text;
}

/** The most a claim grows by what bears on its task. */
export const CLAIM_LIMIT = 1500;

export interface ClaimBearing {
  facts?: string[];
  skills?: string[];
}

/** The same facts and skills for the agent that does the task itself; undefined when none bears on it. */
export async function bearingForClaim(task: PlanTask, project: string, places: BriefPlaces, records: { spec?: string; known: readonly string[] }): Promise<ClaimBearing | undefined> {
  const { facts, skills } = await bearsOn(await findPlacesOf(places), { words: wordsOfTask(task, records.spec), project, known: records.known });
  const given: ClaimBearing = {};
  const size = (): number => JSON.stringify({ bearsOn: given }, null, 2).length + 60;
  const add = (field: "facts" | "skills", line: string): boolean => {
    const before = given[field];
    given[field] = [...(before ?? []), line];
    if (size() <= CLAIM_LIMIT) return true;
    if (before === undefined) delete given[field];
    else given[field] = before;
    return false;
  };
  for (const skill of skills) add("skills", skillLine(skill));
  for (const fact of facts) if (!add("facts", factLine(fact, 300))) break;
  return given.facts === undefined && given.skills === undefined ? undefined : given;
}
