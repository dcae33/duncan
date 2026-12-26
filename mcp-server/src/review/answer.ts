import { z } from "zod";
import { parseDoneWhen } from "../templates/plan.js";
import { parsePlanTasks } from "../tools/get-next-tasks.js";
import { balancedObject, evidenceSchema, type Judged, type MarkedFinding, type Mark, MARKS, PARTS, readFinding, riskSchema, WEIGHTS } from "./record.js";

/**
 * The answer of a review with marks: what part 1 is answered for, the reading of the reviewer's one
 * object, and the corrections code makes to its marks. An answer that is not whole is unread.
 */

export interface Asked {
  id: string;
  /** In the words of the spec or the plan. */
  text: string;
}

const REQUIREMENT_HEADING = /^###\s+(FR-\d+)\b:?[ \t]*(.*)$/gm;

/** Each requirement the plan's tasks name, or each of the spec where there is no plan, and each entry of the Done When. */
export function askedOf(planned: string | null, spec: string | null): Asked[] {
  const titles = new Map([...(spec ?? "").matchAll(REQUIREMENT_HEADING)].map((match) => [match[1], match[2].trim()]));
  const ids = planned === null ? [...titles.keys()] : [...new Set(parsePlanTasks(planned).flatMap((task) => task.implements))];
  const done = planned === null ? [] : parseDoneWhen(planned).map((entry, at) => ({ id: `done-${at + 1}`, text: entry.outcome }));
  return [...ids.map((id) => ({ id, text: titles.get(id) || id })), ...done];
}

const words = z.string().min(1);

const answerSchema = z.object({
  findings: z.array(z.unknown()),
  parts: z.array(z.object({ part: z.number().int().min(1).max(5), mark: z.enum(MARKS), why: z.string().optional(), evidence: z.array(evidenceSchema) })),
  requirements: z.array(z.object({ id: words, met: z.boolean(), evidence: z.array(evidenceSchema) })),
  trial: z.object({ file: words, broke: words, command: words }).optional(),
  risk: riskSchema,
  earlier: z.array(z.object({ id: words, state: z.enum(["gone", "still-there"]), evidence: z.array(evidenceSchema) })).default([]),
  title: words,
  changed: words,
  couldGoWrong: words,
  unsure: z.string(),
  tries: z.array(words),
});

const TRIES_AT_MOST = 3;

const ANSWER_KEY = /"(findings|parts)"\s*:/;

/** Every object of the text that holds findings or parts, so that one put before the real answer does not stand in for it. */
function answerObjects(text: string): { value: unknown; from: number; to: number }[] {
  const found: { value: unknown; from: number; to: number }[] = [];
  for (let start = text.indexOf("{"); start >= 0; ) {
    const candidate = balancedObject(text, start);
    let parsed: { findings?: unknown; parts?: unknown } | undefined;
    try {
      parsed = candidate === null ? undefined : (JSON.parse(candidate) as typeof parsed);
    } catch {
      parsed = undefined;
    }
    if (parsed !== undefined && (Array.isArray(parsed.findings) || Array.isArray(parsed.parts))) found.push({ value: parsed, from: start, to: start + (candidate as string).length });
    start = text.indexOf("{", parsed === undefined ? start + 1 : start + (candidate as string).length);
  }
  return found;
}

function markedFinding(raw: unknown, repositoryDir: string): MarkedFinding | null {
  const finding = readFinding(raw, repositoryDir);
  if (finding === null) return null;
  const given = raw as { part?: unknown; weight?: unknown };
  const part = PARTS.find((candidate) => candidate === given.part);
  const weight = WEIGHTS.find((candidate) => candidate === given.weight);
  return part === undefined || weight === undefined ? null : { ...finding, part, weight };
}

/** Whether a finding holds the work back: it must be closed, and was run or can be stated from the code. */
export const mustBeClosed = (finding: MarkedFinding): boolean => finding.weight === "must-close" && finding.certainty !== "suspected";

/**
 * Each part's mark as it stands: a part with an open finding that must be closed is marked so, and one
 * marked so with no such finding is not judged, since the builder would have nothing to mend. The first
 * part is not judged where something asked for is answered as not met and no such finding says so.
 */
export function correctParts<T extends { part: number; mark: Mark }>(parts: readonly T[], open: readonly MarkedFinding[], isUnmet = false): T[] {
  const held = new Set(open.filter(mustBeClosed).map((finding) => finding.part));
  return parts.map((part) => {
    if (held.has(part.part)) return { ...part, mark: "must-close" };
    return part.mark === "must-close" || (part.part === 1 && isUnmet) ? { ...part, mark: "not-judged" } : part;
  });
}

export type ReadMarksAnswer = { outcome: "read"; findings: MarkedFinding[]; judged: Judged } | { outcome: "unread"; findings: []; answer: string };

/** The findings open before a session that its answer does not settle as gone: one it does not name stays. */
export function stillOpen<T extends { id: string }>(open: readonly T[], answers: Judged["earlier"]): T[] {
  return open.filter(({ id }) => {
    const said = answers.filter((answer) => answer.id === id);
    return said.length === 0 || said.some((answer) => answer.state === "still-there");
  });
}

export const isAnyUnmet = (requirements: Judged["requirements"]): boolean => requirements.some((entry) => !entry.met);

/** The reviewer's final text read into findings and marks. */
export function readMarksAnswer(answer: string, repositoryDir: string, asked: readonly Asked[]): ReadMarksAnswer {
  const unread: ReadMarksAnswer = { outcome: "unread", findings: [], answer };
  const objects = answerObjects(answer);
  // An answer cut off or broken beside the one that reads may be the reviewer's own.
  const isAlone = objects.length === 1 && !ANSWER_KEY.test(`${answer.slice(0, objects[0].from)} ${answer.slice(objects[0].to)}`);
  const checked = isAlone ? answerSchema.safeParse(objects[0].value) : undefined;
  if (checked === undefined || !checked.success) return unread;
  const { findings: rawFindings, parts, requirements, tries, ...rest } = checked.data;
  const findings = rawFindings.map((raw) => markedFinding(raw, repositoryDir));
  const isWhole =
    findings.every((finding) => finding !== null) &&
    parts.length === PARTS.length &&
    PARTS.every((number) => parts.some((part) => part.part === number)) &&
    parts.every((part) => part.mark !== "does-not-apply" || (part.why ?? "").trim() !== "") &&
    asked.every(({ id }) => requirements.some((entry) => entry.id === id));
  if (!isWhole) return unread;
  const answeredFor = requirements.filter((entry) => asked.some(({ id }) => id === entry.id));
  const given = [...parts].sort((first, second) => first.part - second.part).map((part) => ({ ...part, given: part.mark }));
  return {
    outcome: "read",
    findings: findings as MarkedFinding[],
    judged: { ...rest, parts: correctParts(given, findings as MarkedFinding[], isAnyUnmet(answeredFor)), requirements: answeredFor, tries: tries.slice(0, TRIES_AT_MOST) },
  };
}
