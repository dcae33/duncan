import { asShown } from "../dashboard/templates.js";
import { extrasOf } from "./counts.js";
import { restsOn } from "./evidence.js";
import { type Evidence, type Mark, type MarksRecord, marksRecords, type OpenFinding, recordStem, roundsUpTo } from "./record.js";

/**
 * The page a person reads of a review with marks: one content from the record, which the conversation
 * gets as text and the console draws. Every text of the change, the reviewer or the builder is held on
 * one line and as it reads, so that neither form can take it for a part of the page.
 */

export const PARTS_NAMED: Record<number, string> = {
  1: "It does what was asked",
  2: "What worked before still works",
  3: "The proofs would notice if it broke",
  4: "It is safe: access, secrets, personal data, data that could be lost",
  5: "It stays within what was asked and fits the code around it",
};

export const MARK_WORDS: Record<Mark, string> = { good: "Good", "small-gaps": "Small gaps", "must-close": "Must be closed", "not-judged": "Not judged", "does-not-apply": "Does not apply" };

const CHECK_WORDS: Record<string, string> = {
  "done-when": "A command of the plan's Done When",
  invariant: "A command that must always pass",
  tests: "The tests of the change",
  suite: "The whole test suite",
  verify: "The command that proves a task",
};

export const LOOK_WORDS: Record<NonNullable<MarksRecord["outcome"]>["next"], string> = {
  stopped: "Stopped. This needs your decision.",
  back: "This work went back to its builder.",
  "full-look": "Take a full look.",
  "quick-look": "A quick look is enough.",
};

const WENT: Record<NonNullable<MarksRecord["outcome"]>["next"], string> = { stopped: "It stopped.", back: "It went back to the builder.", "full-look": "A full look.", "quick-look": "A quick look." };

export type Block = (
  | { kind: "text"; text: string }
  | { kind: "list"; items: Entry[] }
  /** The five parts, each with its evidence folded under it. */
  | { kind: "marks"; items: Entry[] }
  /** Lines that came back from a command, or were read in a file. */
  | { kind: "code"; lines: string[] }
) & { /** Words of the spec and the looks, which the limit before the marks does not count. */ uncounted?: true };

export interface Entry {
  text: string;
  under?: Block[];
}

export interface PageContent {
  title: string;
  /** The look and its reason. */
  lead: string[];
  top: Block[];
  sections: { heading: string; blocks: Block[] }[];
}

/** What stands on a page beside the record: how often the person's answer differed, and how to answer. */
export interface PageExtras {
  counts?: string;
  answer?: string[];
}

const WORDS_BEFORE_MARKS = 400;

const CUT = "(cut here; the whole text is further down)";

export const oneLine = (text: string): string => asShown(text.replace(/\s*[\r\n\u2028\u2029]+\s*/g, " ").trim());

const wordsIn = (text: string): string[] => text.split(/\s+/).filter(Boolean);

/** A text as the start of the page holds it: whole sentences while they fit, and the first words where one sentence is too long. */
function cutAt(text: string, limit: number): string | undefined {
  if (wordsIn(text).length <= limit) return undefined;
  let kept = "";
  for (const sentence of text.split(/(?<=[.!?])\s+/)) {
    const longer = kept === "" ? sentence : `${kept} ${sentence}`;
    if (wordsIn(longer).length > limit) break;
    kept = longer;
  }
  return kept === "" ? wordsIn(text).slice(0, limit).join(" ") : kept;
}

const asSentence = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

const counted = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`;

const list = (items: (string | Entry)[]): Block => ({ kind: "list", items: items.map((item) => (typeof item === "string" ? { text: item } : item)) });
const para = (text: string): Block => ({ kind: "text", text });

/** A sentence of the record with its ids said in words: a requirement by what it asks, a part by its name. */
function named(record: MarksRecord, sentence: string): string {
  const asked = new Map((record.asked ?? []).map((entry) => [entry.id, entry.text]));
  return oneLine(sentence)
    .replace(/\b(?:FR|done)-\d+\b/g, (id) => (asked.has(id) ? `"${oneLine(asked.get(id) as string)}"` : "a requirement"))
    .replace(/\bpart ([1-5])\b/g, (_all, part: string) => `the part "${PARTS_NAMED[Number(part)]}"`);
}

const failedLine = (check: MarksRecord["checks"]["failed"][number]): string =>
  `${CHECK_WORDS[check.check] ?? "A check"} failed (exit ${check.exitCode}${check.failing.length === 0 ? "" : `: ${check.failing.join(", ")}`}): ${check.command}`;

function evidenceBlocks(evidence: readonly Evidence[]): Block[] {
  return evidence.flatMap((piece): Block[] => {
    const struck = piece.struck === undefined ? "" : ` Struck out: ${oneLine(piece.struck)}`;
    const [head, quoted] =
      "ran" in piece
        ? [`Ran: ${oneLine(piece.ran)} (${piece.failed ? "it failed" : "it passed"})`, piece.lines]
        : [`Read: ${oneLine(piece.file)}, line ${piece.line}`, piece.text ?? ""];
    const lines = quoted.split(/\r?\n/).filter((line) => line.trim() !== "").map(asShown);
    return [para(`${head}${struck}`), ...(lines.length === 0 ? [] : [{ kind: "code" as const, lines }])];
  });
}

const findingText = (finding: OpenFinding): string => `${oneLine(finding.wrong)} (${oneLine(finding.file)}, line ${finding.line}${finding.certainty === "suspected" ? ", suspected" : ""})`;

function findingEntry(finding: OpenFinding): Entry {
  return {
    text: findingText(finding),
    under: [
      para(`The case: ${oneLine(finding.case)}`),
      ...(finding.certainty === "proven" ? [para(`Ran: ${oneLine(finding.ran ?? "")}`), { kind: "code" as const, lines: (finding.output ?? "").split(/\r?\n/).map(asShown) }] : []),
    ],
  };
}

/** The mark of each part in five lines, with what each rests on. */
function markSections(record: MarksRecord): Block[] {
  const { judged } = record;
  if (judged === undefined) return [];
  const asked = new Map((record.asked ?? []).map((entry) => [entry.id, entry.text]));
  const rests = judged.restsOn ?? restsOn(judged.requirements);
  const under = (part: (typeof judged.parts)[number]): Block[] => [
    ...(part.why === undefined || part.why.trim() === "" ? [] : [para(oneLine(part.why))]),
    ...(part.part !== 1
      ? []
      : [
          para(`${rests.run} of the requirements rest on something run, ${rests.read} on reading and ${rests.nothing} on nothing.`),
          list(judged.requirements.map((entry) => ({ text: `${oneLine(asked.get(entry.id) ?? "A requirement")}: ${entry.met ? "met" : "not met"}`, under: evidenceBlocks(entry.evidence) }))),
        ]),
    ...(part.part === 3 && judged.trial !== undefined
      ? [para(`Trial: the reviewer broke ${oneLine(judged.trial.broke)} in ${oneLine(judged.trial.file)}, then ran: ${oneLine(judged.trial.command)}`)]
      : []),
    ...evidenceBlocks(part.evidence),
  ];
  return [{ kind: "marks", items: judged.parts.map((part) => ({ text: `${MARK_WORDS[part.mark]}: ${PARTS_NAMED[part.part]}`, under: under(part) })) }];
}

/** What a page says of the checks where the tests of the change are not all there was to say, or were not run. */
function checkedSentence(record: MarksRecord): string | undefined {
  const ran = [...record.checks.passed, ...record.checks.failed];
  const isTests = ({ check }: { check: string }): boolean => check === "tests" || check === "suite";
  const testsRan = ran.some(isTests);
  if (record.work.plan === undefined) return `The tests of the change were ${testsRan ? "" : "not "}run, and nothing more was checked.`;
  if (testsRan) return undefined;
  const others = ran.filter((entry) => !isTests(entry)).map((entry) => oneLine(entry.command));
  return others.length === 0 ? "No tests were run, and nothing ran in their place." : `No tests were run. What ran in their place: ${others.join("; ")}.`;
}

/** Why no reviewer's words are on the page. */
function noReviewer(record: MarksRecord): string {
  const why =
    record.status === "check-failed"
      ? "a check failed, so no review was started"
      : record.status === "ended-early"
        ? `the review ended early, ${oneLine(record.reason ?? "no reason given")}`
        : "the answer of the review could not be read";
  return `No reviewer wrote anything here: ${why}.`;
}

/**
 * The page's content with each long text before the marks held to so many words and each list to so
 * many entries; what was cut or left out is added to the list given, to stand whole further down.
 */
function draft(record: MarksRecord, rounds: readonly MarksRecord[], extras: PageExtras, limit: number, entries: number, whole: { label: string; text: string }[]): PageContent {
  const fit = (label: string, text: string): string => {
    const cut = cutAt(text, limit);
    if (cut === undefined) return text;
    whole.push({ label, text });
    return `${cut} ${CUT}`;
  };
  const some = <T>(label: string, items: readonly T[], textOf: (item: T) => string): string[] => {
    const shown = items.slice(0, entries).map((item) => fit(label, textOf(item)));
    const rest = items.slice(entries);
    for (const item of rest) whole.push({ label, text: textOf(item) });
    return rest.length === 0 ? shown : [...shown, `And ${rest.length} more, further down.`];
  };

  const { judged, risk } = record;
  const next = record.outcome?.next ?? "full-look";
  const work = record.work.milestone ?? (record.work.plan ?? record.work.spec ?? "this work").replace(/\.md$/, "");
  const title = fit("The title", oneLine(judged?.title ?? `Review of ${work}`));

  // The sentences of the checks and of the risk are said from their own fields below.
  const checkSentences = new Set(record.checks.failed.map((check) => `${check.check} failed: ${check.command}`));
  const reasons = (record.outcome?.reasons ?? [])
    .filter((reason) => !reason.startsWith("the risk is high: "))
    .map((reason) => {
      const check = record.checks.failed.find((entry) => `${entry.check} failed: ${entry.command}` === reason);
      return check === undefined ? named(record, reason) : oneLine(failedLine(check));
    });
  const riskReasons = risk?.level === "high" ? risk.reasons.map((reason) => named(record, reason)) : judged === undefined ? [] : [oneLine(judged.risk.reason)];
  const riskHead = risk === undefined ? "The risk of shipping was not rated" : `The risk of shipping is ${risk.level}`;
  const isRiskTheReason = next === "quick-look" || (next === "full-look" && risk?.level === "high");

  let lead: string;
  let otherReasons = reasons;
  let otherRisk = riskReasons;
  if (isRiskTheReason) {
    lead = `${riskHead}${riskReasons.length === 0 ? "." : `: ${fit("The risk", riskReasons[0])}`}`;
    otherRisk = riskReasons.slice(1);
    if (next === "quick-look") otherReasons = [];
  } else {
    lead = `Why: ${reasons.length === 0 ? "no reason is on record" : fit("Why", reasons[0])}`;
    otherReasons = reasons.slice(1);
  }

  // The risk goes on from the line that gave its first reason, so its other reasons come before what else there is.
  const otherWhy: Block[] = otherReasons.length === 0 ? [] : [list(some("Why", otherReasons, asSentence))];
  const restOfRisk: Block[] = [
    ...(isRiskTheReason ? [] : [para(`${riskHead}${riskReasons.length === 0 ? "." : ":"}`)]),
    ...(otherRisk.length === 0 ? [] : [list(some("The risk", otherRisk, asSentence))]),
  ];
  const top: Block[] = isRiskTheReason ? [...restOfRisk, ...(otherWhy.length === 0 ? [] : [para("Also:"), ...otherWhy])] : [...otherWhy, ...restOfRisk];
  if (risk?.projectFile.changed !== undefined) top.push(para(`The project's full-look file changed: ${fit("The full-look file", oneLine(risk.projectFile.changed))}`));
  if (risk !== undefined && risk.notLooked.length > 0) top.push(list(some("Not looked at", risk.notLooked, oneLine)));
  if (next === "full-look" && risk?.level === "high") top.push(para("No second reviewer looked."));
  const checked = checkedSentence(record);
  if (checked !== undefined) top.push(para(fit("What was checked", checked)));

  const sections: PageContent["sections"] = [];
  const add = (heading: string, blocks: Block[]): void => {
    if (blocks.length > 0) sections.push({ heading, blocks });
  };

  add(
    "What was asked",
    (record.asked ?? []).length === 0
      ? [para("The record holds no words of the spec or plan.")]
      : [{ ...list((record.asked as NonNullable<MarksRecord["asked"]>).map((entry) => oneLine(entry.text))), uncounted: true }],
  );

  const toClose = record.findings.filter((finding) => finding.weight === "must-close");
  const earlierWrong = (id: string): string | undefined => [record, ...[...rounds].reverse()].flatMap((round) => round.findings).find((finding) => finding.id === id)?.wrong;
  const disputed = record.disputes.map((dispute) => `The builder disputed "${oneLine(earlierWrong(dispute.id) ?? "a finding")}". The builder's words: "${oneLine(dispute.reason)}"`);
  const openBlocks: Block[] = [
    ...(toClose.length === 0 ? [] : [para("Findings that must be closed:"), list(some("A finding", toClose, findingText))]),
    ...(disputed.length === 0 ? [] : [list(some("A dispute", disputed, (text) => text))]),
  ];
  const checkBlocks: Block[] = record.checks.failed.length === 0 ? [] : [list(some("A failed check", record.checks.failed, (check) => oneLine(failedLine(check))))];
  if (judged === undefined) {
    add("What the reviewer found", [para(fit("Why no reviewer wrote", noReviewer(record))), ...checkBlocks, ...openBlocks]);
  } else {
    add("What changed", [para(fit("What changed", oneLine(judged.changed)))]);
    add("What could go wrong", [
      para(fit("What could go wrong", oneLine(judged.couldGoWrong))),
      para(`The reviewer is unsure of: ${fit("Unsure of", oneLine(judged.unsure))}`),
      ...checkBlocks,
      ...openBlocks,
    ]);
  }

  const looks = record.looks ?? [];
  const tries = (judged?.tries ?? []).slice(0, Math.max(0, 3 - looks.length));
  const toTry: Block[] = [
    ...(looks.length === 0 ? [] : [{ ...list(looks.map((look) => `Open ${oneLine(look.open)}: ${oneLine(look.see)}`)), uncounted: true as const }]),
    ...(tries.length === 0 ? [] : [list(tries.map((entry) => fit("To try", oneLine(entry))))]),
  ];
  add("To try or open", toTry.length === 0 ? [para("Nothing was named to try.")] : toTry);

  add("Marks", markSections(record));
  // A heading of its own for what was cut, filled once every text above has been fitted.
  sections.push({ heading: "In full", blocks: [] });

  const small = record.findings.filter((finding) => finding.weight === "small");
  add("Small findings", small.length === 0 ? [] : [list(small.map(findingEntry))]);
  add("Findings in detail", toClose.length === 0 ? [] : [list(toClose.map(findingEntry))]);
  add("Rounds", [
    list(
      rounds.map((round, at) => `Review ${at + 1}, ${round.at.slice(0, 10)}: ${counted(round.size.linesAdded + round.size.linesRemoved, "line")} added or removed. ${round.outcome === undefined ? "" : WENT[round.outcome.next]}`),
    ),
  ]);

  const projectFile = risk?.projectFile;
  add("What was reviewed", [
    ...(risk === undefined ? [] : [para(risk.authors.length === 0 ? "The change holds no commit, so no author is named." : `Authors of the commits: ${risk.authors.map(oneLine).join(", ")}.`)]),
    ...(projectFile === undefined
      ? []
      : [
          para(
            projectFile.fingerprint === null
              ? "The project has no full-look file of its own."
              : `The project's full-look file holds ${counted(projectFile.paths, "path")} and ${counted(projectFile.people, "person", "people")}.`,
          ),
        ]),
    ...(record.startNote === undefined ? [] : [para(oneLine(record.startNote))]),
    ...(record.leftOut === undefined
      ? []
      : [
          para(`${counted(record.leftOut.commits, "commit")} since the plan's first claim ${record.leftOut.commits === 1 ? "is" : "are"} not in this review.`),
          list(record.leftOut.first.map(oneLine)),
        ]),
    para(`${counted(record.size.files, "file")}, ${record.size.linesAdded} lines added and ${record.size.linesRemoved} removed.`),
  ]);

  add("How often the answer differed", extras.counts === undefined ? [] : [para(extras.counts)]);
  add("Your answer", (extras.answer ?? []).map(para));
  add("If the files have changed", [para("If the files changed since this review, ask for a new review of this work. Its page takes the place of this one, which then counts as not answered.")]);

  return { title, lead: [LOOK_WORDS[next], lead], top, sections };
}

/** The words of the page before the marks, those of the spec and of the looks left out. */
function wordsBeforeMarks(content: PageContent): number {
  const ofBlocks = (blocks: readonly Block[]): number =>
    blocks.reduce((sum, block) => {
      if (block.uncounted) return sum;
      if (block.kind === "text") return sum + wordsIn(block.text).length;
      return block.kind === "code" ? sum : sum + block.items.reduce((inner, item) => inner + wordsIn(item.text).length, 0);
    }, 0);
  let words = wordsIn(content.title).length + content.lead.reduce((sum, line) => sum + wordsIn(line).length, 0) + ofBlocks(content.top);
  for (const section of content.sections) {
    if (section.heading === "Marks" || section.heading === "In full") break;
    words += wordsIn(section.heading).length + ofBlocks(section.blocks);
  }
  return words;
}

const LIMITS = [200, 150, 110, 80, 60, 45, 35, 25, 18, 12, 8];
const ENTRIES = [6, 3, 2, 1];

/** The content of the page of a record, with the rounds of its work up to it, that one last. */
export function pageContent(record: MarksRecord, rounds: readonly MarksRecord[], extras: PageExtras = {}): PageContent {
  // The longest texts that keep the start of the page within its limit.
  const tries = ENTRIES.flatMap((entries) => LIMITS.map((limit) => ({ limit, entries })));
  let content!: PageContent;
  let whole: { label: string; text: string }[] = [];
  for (const { limit, entries } of tries) {
    whole = [];
    content = draft(record, rounds, extras, limit, entries, whole);
    if (wordsBeforeMarks(content) <= WORDS_BEFORE_MARKS) break;
  }
  const full = whole.map((entry) => para(`${entry.label}: ${entry.text}`));
  return { ...content, sections: content.sections.flatMap((section) => (section.heading !== "In full" ? [section] : full.length === 0 ? [] : [{ heading: section.heading, blocks: full }])) };
}

const MARKUP = /[\\`*[\]|~]|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])|<(?=[A-Za-z/!?])|&(?=#?\w+;)|:(?=\/\/)|(?<=\bwww)\.|(?<=\w)@(?=\w)/gu;

/** A text as a conversation that renders markdown shows it unchanged: no link, emphasis, heading, fence or tag comes of it. */
const asText = (text: string): string =>
  text
    .replace(MARKUP, "\\$&")
    .replace(/^(\s*)([#>+=-])/, "$1\\$2")
    .replace(/^(\s*\d+)([.)])(?=\s|$)/, "$1\\$2");

function textOfBlock(block: Block, indent: string): string[] {
  if (block.kind === "text") return [`${indent}${asText(block.text)}`];
  if (block.kind === "code") return block.lines.map((line) => `${indent}| ${asText(line)}`);
  return block.items.flatMap((item) => [`${indent}- ${asText(item.text)}`, ...(item.under ?? []).flatMap((inner) => textOfBlock(inner, `${indent}  `))]);
}

/** The page as text for the conversation. */
export function pageText(content: PageContent): string[] {
  return [
    asText(content.title),
    ...content.lead.map(asText),
    ...content.top.flatMap((block) => textOfBlock(block, "")),
    ...content.sections.flatMap((section) => ["", section.heading, ...section.blocks.flatMap((block) => textOfBlock(block, ""))]),
  ];
}

export const pageAddress = (project: string, name: string): string => `/reviews/${encodeURIComponent(project)}/${encodeURIComponent(recordStem(name))}`;

/** The content of one record's page, or null when there is no such record with marks. */
export async function pageOf(rootDir: string, project: string, asked: true | string): Promise<{ name: string; content: PageContent } | null> {
  const records = await marksRecords(rootDir, project);
  const found = asked === true ? records.at(-1) : records.find((entry) => recordStem(entry.name) === recordStem(asked));
  if (found === undefined) return null;
  const rounds = await roundsUpTo(rootDir, project, found.name);
  return { name: found.name, content: pageContent(found.record, rounds.map((round) => round.record), await extrasOf(rootDir, project, found.name, found.record)) };
}

/** What a person who asks for a page is given: the text of it, and where the console shows it. */
export async function askedPage(rootDir: string, project: string, asked: true | string): Promise<{ record: string; page: string[]; address: string } | null> {
  const found = await pageOf(rootDir, project, asked);
  return found === null ? null : { record: found.name, page: pageText(found.content), address: pageAddress(project, found.name) };
}
