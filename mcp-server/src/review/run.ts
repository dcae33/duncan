import { mkdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { apiKeyVariablesSet } from "../secrets/key-variables.js";
import { parseAgentOutput } from "../utils/claude-output.js";
import { adapterFor, claudeAdapter, CLAUDE_PROGRAM } from "../models/claude-adapter.js";
import { type SessionRequest, type SessionResult, startSession } from "../models/session.js";
import { WRITES_NOTHING_VARIABLE } from "../tests-for/send-back.js";
import { transcriptFolderName, claudeTranscriptRoot } from "../utils/claude-transcripts.js";
import { buildReviewRequest, readBrief } from "./brief.js";
import { keepWrittenAndClear, makeReviewerCopy, type ReviewerCopy } from "./copy.js";
import { modelSettingOf, prepareReview, ReviewChangeError, type PreparedReview, type ReviewChangeContext } from "./plan.js";
import { nextRecordName, printReviewRecord, readAnswer, reviewsFolder, writeReviewRecord, type ReviewRecord } from "./record.js";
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

export const COPY_FOLDER_PREFIX = "duncan-review-";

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
}

export interface ReviewRunResult {
  /** The record's path. */
  record: string;
  outcome: ReviewRecord["outcome"];
  reason?: string;
  /** The findings as the record's module prints them. */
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

export async function runReviewChange(input: unknown, confirm: string, context: ReviewRunContext): Promise<ReviewRunResult> {
  // The plan is made again, which also asks the sandbox again: a setting changed since the plan refuses here, before any copy.
  const prepared: PreparedReview = await prepareReview(input, context);
  const { plan } = prepared;
  if (confirm !== plan.confirm) throw new ReviewChangeError(CONFIRM_MISMATCH);
  // The starter takes away every key but the install's own, so only the subscription has one to fear.
  const keys = modelSettingOf(context.install).signIn === "subscription" ? apiKeyVariablesSet(context.environment) : [];
  if (keys.length > 0) throw new ReviewChangeError(`Refusing to run: ${keys.join(", ")} is set, and an API key would turn this into money.`);

  const reviewName = `${context.now.toISOString().replace(/[:.]/g, "-")}-${process.pid}`;
  const reviewFolder = join(context.install.rootDir, SCRATCH_FOLDER, reviewName);
  await mkdir(reviewFolder, { recursive: true });
  const changeFile = join(reviewFolder, "change.diff");
  writePlain(changeFile, prepared.changeText, { within: context.install.rootDir });

  const copy: ReviewerCopy = await makeReviewerCopy(prepared.repositoryDir, join(context.copyParent ?? COPY_PARENT, `${COPY_FOLDER_PREFIX}${reviewName}`));
  const recordName = nextRecordName(context.install.rootDir, plan.project, context.now.toISOString());
  const keepFolder = join(reviewsFolder(context.install.rootDir, plan.project), recordName.replace(/\.json$/, ".kept"));

  let session: SessionResult;
  let keptFiles: string[] = [];
  const startedAt = Date.now();
  try {
    const program = context.agentCommand ?? [CLAUDE_PROGRAM];
    const tools = (adapterFor(program[0]) ?? claudeAdapter).sessionTools(join(context.engineDir, ".claude", "hooks", "heavy-guard.sh"));
    const settingsPath = join(reviewFolder, "session-settings.json");
    writePlain(settingsPath, `${JSON.stringify(tools.settings, null, 2)}\n`, { within: context.install.rootDir });
    const request = buildReviewRequest({ brief: readBrief(context.engineDir), changeFile, documents: plan.documents, cliPath: context.cliPath, workingFolder: copy.folder });
    context.progress?.(`the reviewer starts on ${plan.files} files with ${plan.model}`);
    session = await (context.start ?? startSession)({
      argv: () => [...program, "-p", request, "--model", plan.model, ...tools.arguments, "--output-format", "stream-json", "--verbose"],
      cwd: copy.folder,
      timeoutMs: SESSION_TIME_LIMIT_MS,
      // The copy is a copy, and nothing of any project's codebase changes, so the send-back hook has nothing to check. The rest of the starter's environment stays out: the reviewer has a shell.
      environment: { [WRITES_NOTHING_VARIABLE]: "1" },
      settingsPath,
      purpose: "the review of a change",
      install: context.install,
    });
  } finally {
    keptFiles = await keepWrittenAndClear(copy, keepFolder);
  }

  const { result: data } = parseAgentOutput(session.stdout, context.now.toISOString());
  const sessionId = String(data?.session_id ?? "").replace(/[^A-Za-z0-9-]/g, "");
  if (sessionId !== "") await rm(join(context.transcriptRoot ?? claudeTranscriptRoot(homedir()), transcriptFolderName(copy.folder), `${sessionId}.jsonl`), { force: true });

  const ranOpen = session.sandbox === "open";
  const reason = ranOpen ? "the session ran outside the sandbox, which a review never does" : endedEarlyReason(session, data);
  const read = reason === undefined && data !== null ? readAnswer(typeof data.result === "string" ? data.result : "", prepared.repositoryDir) : undefined;
  const record: ReviewRecord = {
    format: 1,
    at: context.now.toISOString(),
    project: plan.project,
    repository: plan.repository,
    startCommit: plan.startCommit,
    currentCommit: plan.currentCommit,
    state: copy.state,
    documents: plan.documents,
    model: plan.model,
    session: {
      ...(session.sandbox === undefined ? {} : { sandbox: session.sandbox }),
      signInFound: session.signInFound,
      refusedHosts: session.refusedHosts ?? [],
    },
    changeFolder: reviewFolder,
    keptFiles: { folder: keepFolder, files: keptFiles },
    tokens: data === null ? { input: 0, output: 0 } : tokensOf(data),
    durationMs: Date.now() - startedAt,
    outcome: read === undefined ? "ended-early" : read.outcome,
    ...(reason === undefined ? {} : { reason }),
    findings: read === undefined ? [] : read.findings,
    ...(read?.outcome === "unread" ? { answer: read.answer } : {}),
  };
  const written = await writeReviewRecord(context.install.rootDir, record, recordName);
  if (ranOpen) throw new ReviewChangeError(`The session ran open, outside the sandbox, and the answer was not read: the record is ${written.file}`);
  return {
    record: written.file,
    outcome: record.outcome,
    ...(reason === undefined ? {} : { reason }),
    lines: printReviewRecord(record),
    findings: record.findings.length,
    tokens: record.tokens,
    session: record.session,
    changeFolder: reviewFolder,
    keptFiles,
  };
}
