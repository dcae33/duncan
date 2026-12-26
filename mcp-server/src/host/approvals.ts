import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ApprovalServer } from "../models/claude-adapter.js";
import { engineFolder } from "../models/session.js";
import { ANSWERS_FOLDER_VARIABLE, APPROVE_TOOL, ASKED_FOLDER_VARIABLE } from "./approve-tool.js";
import { CHOICES_JOINER, QUESTION_TOOL, askingFoldersOf, questionsOf, isStepId, isTooLongToShow, readAnswer, readRequest, requestNames, writeAnswer, type AskedQuestion, type Decision, type StepAnswer } from "./asking.js";
import { whatOf } from "./recovery.js";
import { createEventKeeper, noSession, readSession, sessionFolder, updateSession, type EventKeeper, type HeldStep, type HostSessionRecord } from "./sessions.js";

/**
 * What a session asks the person, held on the host's records while its run goes. The approval tool of
 * Duncan's MCP server writes each request in the session's folder of requests; the host reads it, and
 * either refuses it at once, when it is too long to show or not of the form, or holds it in the session's
 * record for the person to answer. An answer, once written, takes the step off the record.
 */

/** The name the run's MCP configuration gives Duncan's server. */
export const APPROVAL_SERVER = "duncan";

export const TOO_LONG_TO_SHOW = "This request was too long to be shown to the person whole, so the host refused it rather than show it cut: a step is approved only as it was shown.";
export const notOfTheForm = (reason: string): string => `The host refused this request without showing it to the person: ${reason}.`;

const LOOK_EVERY_MS = 200;

/** The command that starts Duncan's MCP server from the engine in use, the one whose program runs a session inside the sandbox. */
export const engineApprovalProgram = (): string[] => [process.execPath, join(engineFolder() ?? join(dirname(String(process.argv[1])), ".."), "dist", "index.js")];

/** The command for a session that is not shown the install: a program that offers the approval tool alone and reads no configuration. */
export const askingProgram = (): string[] => [process.execPath, join(engineFolder() ?? join(dirname(String(process.argv[1])), ".."), "dist", "host", "asking-server.js")];

/** The server a run of the session asks, with the session's two folders named and the quiet limit of a run. */
export function approvalServerOf(program: readonly string[], folders: { asked: string; answers: string }, quietLimitMs: number): ApprovalServer {
  const [command, ...args] = program;
  return { name: APPROVAL_SERVER, entry: { type: "stdio", command, args, env: { [ASKED_FOLDER_VARIABLE]: folders.asked, [ANSWERS_FOLDER_VARIABLE]: folders.answers } }, tool: APPROVE_TOOL, quietLimitMs };
}

/** The session's two folders, made: the one for requests is laid writable inside the session's sandbox. */
export function makeAskingFolders(rootDir: string, id: string): { asked: string; answers: string } {
  const folders = askingFoldersOf(sessionFolder(rootDir, id));
  mkdirSync(folders.asked, { recursive: true, mode: 0o700 });
  mkdirSync(folders.answers, { recursive: true, mode: 0o700 });
  return folders;
}

export const askedLine = (step: HeldStep): string =>
  step.questions === undefined ? `The session waits for the person: it asks to use ${step.tool}: ${whatOf(step.input)}.` : `The session waits for the person to answer: ${step.questions.map((question) => `"${question.question}"`).join(", ")}.`;

export function answeredLine(step: HeldStep, answer: StepAnswer): string {
  if (answer.decision === "allow") return `The person allowed ${step.tool}: ${whatOf(step.input)}.`;
  if (answer.decision === "answer") return `The person answered: ${Object.entries(answer.answers).map(([question, given]) => `"${question}" with "${given}"`).join("; ")}.`;
  const words = answer.words === undefined ? "" : ` Their words: ${answer.words}`;
  return step.questions === undefined ? `The person refused ${step.tool}: ${whatOf(step.input)}.${words}` : `The person refused to answer.${words}`;
}

export const droppedLine = (step: HeldStep): string => `The run ended before the person answered: the request to use ${step.tool}: ${whatOf(step.input)} was dropped.`;

/** How an answer was given, in a few words for the person. */
const howAnswered = (answer: StepAnswer): string => (answer.decision === "allow" ? "it was allowed." : answer.decision === "answer" ? "it was answered." : answer.words === undefined ? "it was refused." : `it was refused, with the words: ${answer.words}`);

const answeredAlready = (stepId: string, answer: StepAnswer): AnswerResult => ({ refused: `The step ${stepId} was answered already, and the first answer counts: ${howAnswered(answer)}`, answeredAlready: answer });

/** The person's word on a step: allow it as it was shown, or refuse it, with words for the agent or without. */
export type StepWord = { decision: "allow" } | { decision: "refuse"; words?: string };

/** The answer written, with the session that waited and the step it waited for; or why nothing was written, with the answer already given when there is one. */
export type AnswerResult = { answered: StepAnswer; session: string; step: HeldStep } | { refused: string; answeredAlready?: StepAnswer };

export const NOT_A_STEP = "This request is a question: it is answered with the question's own answers, not allowed or refused as a step.";
export const NOT_A_QUESTION = "This request is a step, not a question: it is allowed or refused.";
export const runEndedFirst = (stepId: string): string => `The step ${stepId} can no longer be answered: its run ended before an answer came, since the session was interrupted or stopped, and the step was not taken.`;
export const NOT_QUESTIONS_OF_THE_FORM = "its questions are not of the form the person can answer";

/** For one question: the labels of the choices picked, or the person's own words. */
export type QuestionAnswer = { choices: string[] } | { words: string };

/** The person's answers to every question of the request, by each question's words; or a refusal, with words for the agent or without. */
export type QuestionWord = { decision: "answer"; answers: Record<string, QuestionAnswer> } | { decision: "refuse"; words?: string };

/** The answer the command line takes for each question, or the plain words of what is wrong with what was given. */
function answersFor(questions: AskedQuestion[], given: Record<string, QuestionAnswer>): { answers: Record<string, string> } | { refused: string } {
  const put = new Set(questions.map((question) => question.question));
  const unknown = Object.keys(given).find((asked) => !put.has(asked));
  if (unknown !== undefined) return { refused: `The question "${unknown}" was not put: nothing was answered.` };
  const answers: Record<string, string> = {};
  for (const question of questions) {
    const answer = given[question.question] as QuestionAnswer | undefined;
    const words = answer !== undefined && "words" in answer ? answer.words.trim() : "";
    const choices = answer !== undefined && "choices" in answer ? answer.choices : [];
    if (words === "" && choices.length === 0) return { refused: `The question "${question.question}" has no answer: give a choice or words of your own. Nothing was answered.` };
    if (words !== "") {
      answers[question.question] = words;
      continue;
    }
    const labels = new Set(question.options.map((option) => option.label));
    const wrong = choices.find((choice) => !labels.has(choice));
    if (wrong !== undefined) return { refused: `"${wrong}" is not a choice of the question "${question.question}": nothing was answered.` };
    if (choices.length > 1 && question.multiSelect !== true) return { refused: `The question "${question.question}" takes one choice, and ${choices.length} were given: nothing was answered.` };
    answers[question.question] = [...new Set(choices)].join(CHOICES_JOINER);
  }
  return { answers };
}

export interface HostApprovals {
  /** Watch the session's folder of requests for the length of one run; the answer ends the watch, drops what is still held and gives it back. */
  watch: (id: string, run: number) => () => HeldStep[];
  /** Take an answered step off the record, say how it was answered, and say running again once none is held. */
  settle: (id: string, answer: StepAnswer) => void;
  /** Allow a held step with the input the record holds, or refuse it; the first answer counts. There is no allowing always. */
  answerStep: (id: string, stepId: string, word: StepWord) => AnswerResult;
  /** Answer every question of a held request at once, or refuse it; a wrong answer writes nothing, so the person can answer again. */
  answerQuestion: (id: string, stepId: string, word: QuestionWord) => AnswerResult;
}

/** Told which steps of a session are held, each time one is held or answered. */
export type HeldTold = (id: string, held: string[]) => void;

export function createHostApprovals(rootDir: string, now: () => Date = () => new Date(), events: EventKeeper = createEventKeeper(rootDir), told: HeldTold = () => {}): HostApprovals {
  const at = (): string => now().toISOString();

  const tellHeld = (id: string, record: HostSessionRecord | undefined): void => told(id, (record?.held ?? []).map((step) => step.id));

  function settle(id: string, answer: StepAnswer): void {
    const step = readSession(rootDir, id)?.held?.find((held) => held.id === answer.id);
    if (step === undefined) return;
    const after = updateSession(
      rootDir,
      id,
      ({ held, ...record }) => {
        const left = (held ?? []).filter((other) => other.id !== answer.id);
        return { ...record, ...(left.length === 0 ? {} : { held: left }), state: left.length === 0 && record.state === "waiting-for-person" ? (record.running === undefined ? "done" : "running") : record.state };
      },
      now(),
    );
    events.note(id, { run: step.run, at: at(), host: answeredLine(step, answer) });
    tellHeld(id, after);
  }

  /** Refuse a request at once, without showing it, when its identifier can name an answer. */
  function refuseUnshown(folders: { answers: string }, id: string, stepId: string, run: number, words: string): void {
    if (isStepId(stepId)) writeAnswer(folders.answers, stepId, { decision: "refuse", words }, now());
    events.note(id, { run, at: at(), host: words });
  }

  function hold(id: string, step: HeldStep): void {
    const after = updateSession(rootDir, id, (record) => ({ ...record, held: [...(record.held ?? []), step], state: record.running === undefined ? record.state : "waiting-for-person" }), now());
    events.note(id, { run: step.run, at: at(), host: askedLine(step) });
    tellHeld(id, after);
  }

  function look(id: string, run: number, folders: { asked: string; answers: string }, seen: Set<string>): void {
    for (const name of requestNames(folders.asked)) {
      if (seen.has(name)) continue;
      const read = readRequest(folders.asked, name);
      if (read === undefined) continue;
      if ("refused" in read) refuseUnshown(folders, id, name, run, notOfTheForm(read.refused));
      else if (isTooLongToShow(read.request)) refuseUnshown(folders, id, name, run, TOO_LONG_TO_SHOW);
      else if (read.request.tool === QUESTION_TOOL && questionsOf(read.request) === undefined) refuseUnshown(folders, id, name, run, notOfTheForm(NOT_QUESTIONS_OF_THE_FORM));
      else {
        const questions = questionsOf(read.request);
        hold(id, { id: read.request.id, tool: read.request.tool, input: read.request.input, at: read.request.at, run, ...(questions === undefined ? {} : { questions }) });
      }
      // Seen only once it is held or refused: a request whose write failed is read again.
      seen.add(name);
    }
    for (const step of readSession(rootDir, id)?.held ?? []) {
      const answer = readAnswer(folders.answers, step.id);
      if (answer !== undefined) settle(id, answer);
    }
  }

  /** Write the person's answer to a held step, once, and take the step off the record. */
  function answerHeld(id: string, stepId: string, decide: (step: HeldStep) => Decision | { refused: string }): AnswerResult {
    const record = readSession(rootDir, id);
    if (record === undefined) return { refused: noSession(id) };
    const folders = askingFoldersOf(sessionFolder(rootDir, id));
    const step = record.held?.find((held) => held.id === stepId);
    if (step === undefined) {
      const given = readAnswer(folders.answers, stepId);
      if (given !== undefined) return answeredAlready(stepId, given);
      if (readRequest(folders.asked, stepId) !== undefined) return { refused: runEndedFirst(stepId) };
      return { refused: `The session ${id} holds no step ${stepId}: nothing was answered.` };
    }
    const decision = decide(step);
    if ("refused" in decision) return decision;
    const written = writeAnswer(folders.answers, stepId, decision, now());
    if ("answeredAlready" in written) {
      settle(id, written.answeredAlready);
      return answeredAlready(stepId, written.answeredAlready);
    }
    settle(id, written.written);
    return { answered: written.written, session: id, step };
  }

  return {
    answerStep: (id, stepId, word) =>
      answerHeld(id, stepId, (step) => {
        if (step.questions !== undefined) return { refused: NOT_A_STEP };
        // The input is the record's, the one the person was shown, whatever else the caller sent.
        if (word.decision === "allow") return { decision: "allow", input: step.input };
        return word.words === undefined || word.words.trim() === "" ? { decision: "refuse" } : { decision: "refuse", words: word.words };
      }),
    answerQuestion: (id, stepId, word) =>
      answerHeld(id, stepId, (step) => {
        if (step.questions === undefined) return { refused: NOT_A_QUESTION };
        if (word.decision === "refuse") return word.words === undefined || word.words.trim() === "" ? { decision: "refuse" } : { decision: "refuse", words: word.words };
        const read = answersFor(step.questions, word.answers);
        return "refused" in read ? read : { decision: "answer", questions: step.questions, answers: read.answers };
      }),
    watch: (id, run) => {
      const folders = askingFoldersOf(sessionFolder(rootDir, id));
      // Requests of earlier runs were answered or dropped with them.
      const seen = new Set(requestNames(folders.asked));
      let isSaid = false;
      const timer = setInterval(() => {
        try {
          look(id, run, folders, seen);
          isSaid = false;
        } catch (error) {
          if (!isSaid) console.error(`What a session asks could not be recorded: ${(error as Error).message}. The host goes on and tries again.`);
          isSaid = true;
        }
      }, LOOK_EVERY_MS);
      // Fails where the record cannot be written, and is then called again.
      return () => {
        clearInterval(timer);
        look(id, run, folders, seen);
        const left = readSession(rootDir, id)?.held ?? [];
        if (left.length === 0) return [];
        updateSession(rootDir, id, ({ held: _held, ...record }) => record, now());
        for (const step of left) events.note(id, { run: step.run, at: at(), host: droppedLine(step) });
        return left;
      };
    },
    settle,
  };
}
