import { mkdir, readFile, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { ROOT_OVERRIDE_ENV } from "../config-root.js";
import { apiKeyVariablesSet } from "../secrets/key-variables.js";
import { parseAgentOutput } from "../utils/claude-output.js";
import { adapterFor, claudeAdapter, CLAUDE_PROGRAM } from "../models/claude-adapter.js";
import { type SessionRequest, type SessionResult, startSession } from "../models/session.js";
import { WRITES_NOTHING_VARIABLE } from "../tests-for/send-back.js";
import { transcriptFolderName, claudeTranscriptRoot } from "../utils/claude-transcripts.js";
import { askedOf, type Asked, readMarksAnswer, stillOpen } from "./answer.js";
import { type PageContent, pageOf, pageText } from "./page.js";
import { parseDoneWhen } from "../templates/plan.js";
import { type Look, looksOf } from "../tasks/waiting.js";
import { briefFingerprint, buildReviewRequest, readBrief, readMarksBrief } from "./brief.js";
import type { CloseChecksDeps } from "../tasks/close-checks.js";
import { runReviewChecks } from "./checks.js";
import { checkEvidence } from "./evidence.js";
import { riskOfChange, withReviewer } from "./risk.js";
import { hasProgramCode, outcomeOf } from "./outcome.js";
import { releaseLock, tryLock } from "../heavy/registry.js";
import { holdWork, numbered, printMarksRecord } from "./rounds.js";
import { clearAbandonedCopies, COPY_FOLDER_PREFIX, engineFiles, installedPackages, RUNNING_LOCK, keepWrittenAndClear, makeGivenFolder, makeReviewerCopy, type ReviewerCopy } from "./copy.js";
import { modelSettingOf, prepareReview, ReviewChangeError, type PreparedReview, type ReviewChangeContext } from "./plan.js";
import { asSessionReview, MARKS_RECORD_FORMAT, type Judged, type MarkedFinding, type MarksRecord, nextRecordName, printReviewRecord, readAnswer, reviewsFolder, workRounds, writeReviewRecord, type OpenFinding, type ReviewChecks, type ReviewRecord, type Risk } from "./record.js";
import { writePlain } from "../utils/plain-write.js";

/**
 * Run a confirmed plan: one session through the starter, in a copy of the repository, and the record
 * of what it found. The starter brings the sandbox, the spending limit, the key keeper and the report
 * of how the session ran, so nothing of them is done here. Never a second session.
 */

/** Generous for a large change and a few test runs, which the reviewer starts one at a time. */
const SESSION_TIME_LIMIT_MS = 60 * 60 * 1000;

const STDERR_EXCERPT_CHARS = 300;

const SCRATCH_FOLDER = join(".ai", "scratch", "review-change");

/** Outside every install: the host reads instruction files up the folders from its working folder, and the reviewer is given none of the install's. */
const COPY_PARENT = "/var/tmp";

export { COPY_FOLDER_PREFIX };

export interface ReviewRunContext extends ReviewChangeContext {
  /** The engine's folder, which holds the brief and the hook scripts. */
  engineDir: string;
  /** The built command whose heavy-run the reviewer runs tests and builds through. */
  cliPath: string;
  /** Replaces the host's command: the tests give a stub. */
  agentCommand?: string[];
  transcriptRoot?: string;
  /** Replaces the folder the reviewer's copy is made under: the tests give their own. */
  copyParent?: string;
  now: Date;
  /** Replaces the starter: the tests that look at what it is given. */
  start?: (request: SessionRequest) => Promise<SessionResult>;
  progress?: (line: string) => void;
  /** What runs the checks before a session; a review with marks needs it. */
  checks?: CloseChecksDeps;
}

export interface ReviewRunResult {
  /** The record's path. */
  record: string;
  outcome: ReviewRecord["outcome"] | "check-failed";
  reason?: string;
  /** With marks: what happens next, a full and a quick look told apart on the page alone. */
  next?: "stopped" | "back" | "person";
  /** With marks: what was run before the session. */
  checks?: ReviewChecks;
  /** The findings as the record's module prints them, or the page of a work that reaches the person. */
  lines: string[];
  findings: number;
  tokens: ReviewRecord["tokens"];
  session: ReviewRecord["session"];
  /** The folder with the text of the change, which is left in place. */
  changeFolder: string;
  keptFiles: string[];
}

export const CONFIRM_MISMATCH = "Refusing to run: the confirm value does not match this plan (the change, the documents or the model changed). Plan again.";

function tokensOf(data: Record<string, unknown>): ReviewRecord["tokens"] {
  const usage = (data.usage ?? {}) as Record<string, number>;
  return { input: (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0), output: usage.output_tokens ?? 0 };
}

/** Why a session has no answer to read, or undefined when it has one. */
function endedEarlyReason(session: SessionResult, data: Record<string, unknown> | null): string | undefined {
  if (session.notStarted !== undefined) return `the session was not started: ${session.notStarted.reason}`;
  if (session.timedOut) return `the time limit of ${SESSION_TIME_LIMIT_MS / 60_000} minutes was reached`;
  if (session.endedEarly !== undefined) return session.endedEarly;
  if (data === null) return `the session printed no result${session.stderr.trim() === "" ? "" : `: ${session.stderr.trim().slice(0, STDERR_EXCERPT_CHARS)}`}`;
  if (data.is_error === true) return `the session ended with an error: ${typeof data.result === "string" ? data.result : "no words given"}`;
  return undefined;
}

/** What a record with marks holds whether or not a session ran. */
function marksFields(prepared: PreparedReview, checks: ReviewChecks, at: string) {
  const { plan, marks } = prepared as PreparedReview & { marks: NonNullable<PreparedReview["marks"]> };
  return {
    format: MARKS_RECORD_FORMAT,
    at,
    project: plan.project,
    repository: plan.repository,
    folder: plan.folder as string,
    work: marks.work,
    round: marks.round,
    startCommit: plan.startCommit,
    confirmedStart: marks.confirmedStart,
    mainPoint: marks.mainPoint,
    currentCommit: plan.currentCommit,
    documents: plan.documents,
    model: plan.model,
    size: { files: plan.files, linesAdded: plan.linesAdded, linesRemoved: plan.linesRemoved },
    disputes: marks.disputes,
    checks,
    programCode: hasProgramCode(prepared.files.map((file) => file.path)),
  } as const;
}

const SURENESS = { suspected: 0, shown: 1, proven: 2 } as const;

/** An open finding that was found again: its own id and words, with the heavier weight and the surer certainty of the two. */
function stronger(earlier: OpenFinding, again: MarkedFinding): OpenFinding {
  const isSurer = SURENESS[again.certainty] > SURENESS[earlier.certainty];
  return {
    ...earlier,
    weight: again.weight === "must-close" ? "must-close" : earlier.weight,
    ...(isSurer ? { certainty: again.certainty, ...(again.ran === undefined ? {} : { ran: again.ran }), ...(again.output === undefined ? {} : { output: again.output }) } : {}),
  };
}

/** The findings open as this round begins, from the last round of the work. */
const openBefore = (prepared: PreparedReview): OpenFinding[] => prepared.marks?.rounds.at(-1)?.record.findings ?? [];

/** The record with what happens next worked out from the rest of it. */
const decided = (record: MarksRecord, prepared: PreparedReview): MarksRecord => ({ ...record, outcome: outcomeOf(record, (prepared.marks?.rounds ?? []).map((round) => round.record)) });

const nextShown = ({ outcome }: MarksRecord): ReviewRunResult["next"] => (outcome?.next === "back" || outcome?.next === "stopped" ? outcome.next : "person");

/** What part 1 is answered for, from the documents the reviewer is given. */
async function askedFor(prepared: PreparedReview): Promise<Asked[]> {
  return askedOf(await documentIn(prepared, "plans"), await documentIn(prepared, "specs"));
}

async function documentIn(prepared: PreparedReview, folder: string): Promise<string | null> {
  const found = prepared.plan.documents.find((path) => basename(dirname(path)) === folder);
  return found === undefined ? null : readFile(found, "utf-8");
}

/** What the page is made from beside the judgement, kept on the record so that it says what was reviewed. */
async function forThePage(prepared: PreparedReview): Promise<{ looks: Look[]; startNote?: string; leftOut?: MarksRecord["leftOut"] }> {
  const planned = await documentIn(prepared, "plans");
  const { startNote, leftOut } = prepared.plan;
  return { looks: planned === null ? [] : looksOf(parseDoneWhen(planned)), ...(startNote === undefined ? {} : { startNote }), ...(leftOut === undefined ? {} : { leftOut }) };
}

/** What a run prints of a record: the builder's list for work that goes back, else the page. */
async function printedOf(record: MarksRecord, name: string, context: ReviewRunContext): Promise<string[]> {
  if (record.outcome?.next === "back") return printMarksRecord(record);
  return pageText((await pageOf(context.install.rootDir, record.project, name))?.content as PageContent);
}

/** What code sees in the change, read before the session, on the files the reviewer is given. */
function riskFor(prepared: PreparedReview, context: ReviewRunContext): Promise<Risk> {
  const { plan, marks } = prepared;
  return riskOfChange({ folder: prepared.repositoryDir, start: plan.startCommit, files: prepared.files, projectDir: context.projectDir(plan.project) as string, first: marks?.firstProjectFile, state: prepared.state, isMovedLocally: marks?.isMovedLocally, pages: prepared.pages?.spoken });
}

/** A round a failed check ends: no session, and the record that counts it. */
async function stoppedByCheck(prepared: PreparedReview, checks: ReviewChecks, context: ReviewRunContext): Promise<ReviewRunResult> {
  const record = decided({ ...marksFields(prepared, checks, context.now.toISOString()), state: prepared.state, status: "check-failed", reason: "a check failed", brief: briefFingerprint(readMarksBrief(context.engineDir)), findings: openBefore(prepared), asked: await askedFor(prepared), ...(await forThePage(prepared)), risk: await riskFor(prepared, context) }, prepared);
  const written = await writeReviewRecord(context.install.rootDir, record);
  return {
    record: written.file,
    outcome: "check-failed",
    reason: record.reason,
    checks,
    next: nextShown(record),
    lines: await printedOf(record, written.name, context),
    findings: record.findings.length,
    tokens: { input: 0, output: 0 },
    session: { refusedHosts: [] },
    changeFolder: "",
    keptFiles: [],
  };
}

export async function runReviewChange(input: unknown, confirm: string, context: ReviewRunContext): Promise<ReviewRunResult> {
  // The plan is made again, which also asks the sandbox again: a setting changed since the plan refuses here, before any copy.
  const prepared: PreparedReview = await prepareReview(input, context);
  const { plan } = prepared;
  if (confirm !== plan.confirm) throw new ReviewChangeError(CONFIRM_MISMATCH);
  // The starter takes away every key but the install's own, so only the subscription has one to fear.
  const keys = modelSettingOf(context.install).signIn === "subscription" ? apiKeyVariablesSet(context.environment) : [];
  if (keys.length > 0) throw new ReviewChangeError(`Refusing to run: ${keys.join(", ")} is set, and an API key would turn this into money.`);
  if (prepared.marks === undefined) return runPrepared(input, confirm, context, prepared);

  const { work, rounds } = prepared.marks;
  const release = holdWork(context.install.rootDir, plan.project, work, plan.repository);
  try {
    // A review that ended since the plan was made above is a round this run would not know of.
    if ((await workRounds(context.install.rootDir, plan.project, work, plan.repository)).length !== rounds.length) throw new ReviewChangeError(CONFIRM_MISMATCH);
    return await runPrepared(input, confirm, context, prepared);
  } finally {
    release();
  }
}

async function runPrepared(input: unknown, confirm: string, context: ReviewRunContext, prepared: PreparedReview): Promise<ReviewRunResult> {
  const { plan } = prepared;
  let checks: ReviewChecks | undefined;
  if (prepared.marks !== undefined) {
    if (context.checks === undefined) throw new ReviewChangeError("Refusing to run: nothing was handed in to run the checks with");
    context.progress?.("the checks run before the reviewer starts");
    checks = await runReviewChecks(prepared, plan.project, context.codebasesDir, context.checks);
    if (checks.failed.length > 0) return stoppedByCheck(prepared, checks, context);
    // The checks take their time, and the reviewer is to read what the yes was given for.
    if ((await prepareReview(input, context)).plan.confirm !== confirm) throw new ReviewChangeError(`${CONFIRM_MISMATCH} The files changed while the checks ran.`);
  }

  const risk = checks === undefined ? undefined : await riskFor(prepared, context);
  const reviewName = `${context.now.toISOString().replace(/[:.]/g, "-")}-${process.pid}`;
  const reviewFolder = join(context.install.rootDir, SCRATCH_FOLDER, reviewName);
  await mkdir(reviewFolder, { recursive: true });
  const changeFile = join(reviewFolder, "change.diff");
  writePlain(changeFile, prepared.changeText, { within: context.install.rootDir });

  const running = join(reviewFolder, RUNNING_LOCK);
  tryLock(running, Number.POSITIVE_INFINITY);
  await clearAbandonedCopies(dirname(reviewFolder), context.copyParent ?? COPY_PARENT);
  const copy: ReviewerCopy = await makeReviewerCopy(prepared.repositoryDir, join(context.copyParent ?? COPY_PARENT, `${COPY_FOLDER_PREFIX}${reviewName}`));
  const recordName = nextRecordName(context.install.rootDir, plan.project, context.now.toISOString());
  const keepFolder = join(reviewsFolder(context.install.rootDir, plan.project), recordName.replace(/\.json$/, ".kept"));

  let session: SessionResult;
  let keptFiles: string[] = [];
  const notKept: string[] = [];
  let keepFailed: string | undefined;
  const startedAt = Date.now();
  const withMarks = checks !== undefined;
  const brief = withMarks ? readMarksBrief(context.engineDir) : readBrief(context.engineDir);
  const asked = withMarks ? await askedFor(prepared) : undefined;
  const givenFolder = `${copy.folder}-given`;
  let data: Record<string, unknown> | null;
  let reason: string | undefined;
  let read: ReturnType<typeof readAnswer> | ReturnType<typeof readMarksAnswer> | undefined;
  let judged: Judged | undefined;
  try {
    const program = context.agentCommand ?? [CLAUDE_PROGRAM];
    const tools = (adapterFor(program[0]) ?? claudeAdapter).sessionTools(join(context.engineDir, ".claude", "hooks", "heavy-guard.sh"));
    const settingsPath = join(reviewFolder, "session-settings.json");
    writePlain(settingsPath, `${JSON.stringify(tools.settings, null, 2)}\n`, { within: context.install.rootDir });
    // With marks the install is out of view, so what the reviewer reads lies in folders of its own.
    // A page that is not in the copy is given as the documents are.
    const named = prepared.pages?.named ?? [];
    const outside = named.flatMap((page) => page.outside?.file ?? []);
    const given = withMarks ? await makeGivenFolder(givenFolder, prepared.changeText, [...plan.documents, ...outside]) : { changeFile, documents: [...plan.documents, ...outside] };
    const documents = given.documents.slice(0, plan.documents.length);
    let copied = plan.documents.length;
    const pages = named.map(({ page, mark, isUnread, outside: held }) => ({ path: held === undefined ? page : given.documents[copied++], mark, isUnread, ...(held === undefined ? {} : { outside: held.repository }) }));
    const view = withMarks ? { withoutInstall: true, readable: [givenFolder, ...(await installedPackages(copy, context.install.rootDir)), ...engineFiles(context.engineDir, context.cliPath)] } : {};
    const earlier = openBefore(prepared).map((finding) => ({ ...finding, dispute: prepared.marks?.disputes.find((dispute) => dispute.id === finding.id)?.reason }));
    const request = buildReviewRequest({ brief, changeFile: given.changeFile, documents, pages, cliPath: context.cliPath, workingFolder: copy.folder, ...(asked === undefined ? {} : { asked, earlier }) });
    context.progress?.(`the reviewer starts on ${plan.files} files with ${plan.model}`);
    session = await (context.start ?? startSession)({
      argv: () => [...program, "-p", request, "--model", plan.model, ...tools.arguments, "--output-format", "stream-json", "--verbose"],
      cwd: copy.folder,
      timeoutMs: SESSION_TIME_LIMIT_MS,
      // The copy is a copy, and nothing of any project's codebase changes, so the send-back hook has nothing to check. The rest of the starter's environment stays out: the reviewer has a shell.
      // Without the install in view the line for heavy jobs finds no root of its own, so the given folder stands for one.
      environment: { [WRITES_NOTHING_VARIABLE]: "1", ...(withMarks ? { [ROOT_OVERRIDE_ENV]: givenFolder } : {}) },
      settingsPath,
      purpose: "the review of a change",
      install: context.install,
      ...view,
    });
    data = parseAgentOutput(session.stdout, context.now.toISOString()).result;
    reason = session.sandbox === "open" ? "the session ran outside the sandbox, which a review never does" : endedEarlyReason(session, data);
    const answer = reason === undefined && data !== null ? (typeof data.result === "string" ? data.result : "") : undefined;
    const marked = answer === undefined || asked === undefined ? undefined : readMarksAnswer(answer, prepared.repositoryDir, asked);
    read = answer === undefined ? undefined : (marked ?? readAnswer(answer, prepared.repositoryDir));
    // Here, since the lines the evidence names are read while the copy is there.
    if (marked?.outcome === "read") {
      judged = await checkEvidence({ judged: marked.judged, findings: marked.findings, open: openBefore(prepared), events: session.stdout, folder: copy.folder, copy: copy.folder, state: copy.state, repository: prepared.repositoryDir, cliPath: context.cliPath });
    }
  } finally {
    await rm(givenFolder, { recursive: true, force: true });
    // A session that was spent leaves a record, whatever becomes of its files.
    keptFiles = await keepWrittenAndClear(copy, keepFolder, notKept).catch((error: Error) => {
      keepFailed = error.message;
      return [];
    });
    releaseLock(running);
  }

  const sessionId = String(data?.session_id ?? "").replace(/[^A-Za-z0-9-]/g, "");
  if (sessionId !== "") await rm(join(context.transcriptRoot ?? claudeTranscriptRoot(homedir()), transcriptFolderName(copy.folder), `${sessionId}.jsonl`), { force: true });

  const ranOpen = session.sandbox === "open";
  const ran = {
    session: {
      ...(session.sandbox === undefined ? {} : { sandbox: session.sandbox }),
      signInFound: session.signInFound,
      refusedHosts: session.refusedHosts ?? [],
    },
    changeFolder: reviewFolder,
    keptFiles: { folder: keepFolder, files: keptFiles, ...(notKept.length === 0 ? {} : { notKept }), ...(keepFailed === undefined ? {} : { failed: keepFailed }) },
    tokens: data === null ? { input: 0, output: 0 } : tokensOf(data),
    durationMs: Date.now() - startedAt,
    ...(reason === undefined ? {} : { reason }),
    findings: read === undefined ? [] : read.findings,
    ...(read?.outcome === "unread" ? { answer: read.answer } : {}),
  };
  const outcome: ReviewRecord["outcome"] = read === undefined ? "ended-early" : read.outcome;
  /** The new findings and, before them, the earlier ones the answer does not settle. */
  const allOpen = (): OpenFinding[] => {
    const carried = stillOpen(openBefore(prepared), judged?.earlier ?? []);
    const isSame = (first: MarkedFinding, second: MarkedFinding): boolean => first.file === second.file && first.wrong === second.wrong;
    const found = ran.findings as MarkedFinding[];
    const strengthened = carried.map((earlier) => found.filter((finding) => isSame(earlier, finding)).reduce(stronger, earlier));
    const added = found.filter((finding) => !carried.some((earlier) => isSame(earlier, finding)));
    return [...strengthened, ...numbered(added, prepared.marks?.rounds ?? [])];
  };
  const paged = checks === undefined ? undefined : await forThePage(prepared);
  const kept: ReviewRecord | MarksRecord =
    checks === undefined
      ? {
          format: 1,
          at: context.now.toISOString(),
          project: plan.project,
          repository: plan.repository,
          startCommit: plan.startCommit,
          currentCommit: plan.currentCommit,
          state: copy.state,
          documents: plan.documents,
          model: plan.model,
          outcome,
          ...ran,
        }
      : decided(
          {
            ...marksFields(prepared, checks, context.now.toISOString()),
            state: copy.state,
            status: outcome,
            ...ran,
            findings: allOpen(),
            brief: briefFingerprint(brief),
            asked,
            ...paged,
            ...(judged === undefined ? {} : { judged }),
            risk: withReviewer(risk as Risk, judged?.risk),
          },
          prepared,
        );
  const record = kept.format === MARKS_RECORD_FORMAT ? (asSessionReview(kept) as ReviewRecord) : kept;
  const written = await writeReviewRecord(context.install.rootDir, kept, recordName);
  if (ranOpen) throw new ReviewChangeError(`The session ran open, outside the sandbox, and the answer was not read: the record is ${written.file}`);
  return {
    record: written.file,
    outcome: record.outcome,
    ...(reason === undefined ? {} : { reason }),
    ...(kept.format === MARKS_RECORD_FORMAT ? { checks, next: nextShown(kept) } : {}),
    lines: kept.format === MARKS_RECORD_FORMAT ? await printedOf(kept, written.name, context) : printReviewRecord(record),
    findings: record.findings.length,
    tokens: record.tokens,
    session: record.session,
    changeFolder: reviewFolder,
    keptFiles,
  };
}
