import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";

let TEST_ROOT = "/nonexistent";
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, engineDir: TEST_ROOT, domain: "it", projectsDir: join(TEST_ROOT, "domains", "it", "projects"), codebasesDir: join(TEST_ROOT, "codebases") };
  },
}));

import { completeCore } from "./helpers/handed-in";
import { AGENT_EVENTS_DIR } from "../metrics/agent-event-store";
import { keep } from "../rules/keep";
import type { CloseChecked, CloseChecks } from "../tasks/close-checks";
import { legacyInstance } from "../workspaces/instance";
import { at, bash, message, prompt, result, sessionPath, toolUse, usage, writeLines, writeSubagent, type Line } from "./helpers/claude-transcript";

/** The close of a plan says when the session that names the reader is one that built the plan, and closes all the same. */

const PROJECT = "shop";
const MILESTONE = "orders";
const SIX = ["P1.1", "P1.2", "P1.3", "P1.4", "P1.5", "P1.6"];
const READER = { by: "the session that ordered the work", found: "nothing" };
const LOOK = "- the order page reads well (meets: SC-002)\n  - open: docs/orders.md\n  - see: one order a line\n";
const task = (id: string): string => `- task: ${id}\n  name: part ${id}\n  files: [docs/orders.md]\n  owner: lead\n  parallel: false\n  blockedBy: []\n  implements: [FR-001]\n  action: do\n  verify: npm test\n  done: ok\n`;
const PLAN = `# orders\n\n## Done When\n- every order is counted once (meets: SC-001)\n  - command: npm test -- orders\n\n## Phase 1: One\n\n${SIX.map(task).join("\n")}`;

const passing: CloseChecked = { closes: true, message: "", checks: { ran: [], passed: [], failed: [], outside: [] } };
const checks: CloseChecks = { task: async () => passing, milestone: async () => passing };
const projectDir = (): string => join(TEST_ROOT, "domains", "it", "projects", PROJECT);
const records = (): string => join(TEST_ROOT, "records");
const summary = (): Promise<string> => readFile(join(projectDir(), "summary.md"), "utf-8");
const state = async (): Promise<any> => parse(await readFile(join(projectDir(), "state", "milestones", `${MILESTONE}.yaml`), "utf-8"));

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "reader-builder-"));
  await mkdir(join(projectDir(), "state", "milestones"), { recursive: true });
  await mkdir(join(projectDir(), "plans"), { recursive: true });
  await writeFile(join(projectDir(), "project.md"), `# ${PROJECT}\n`);
  await writeFile(join(projectDir(), "state", "meta.yaml"), `version: 2\nlastUpdated: ''\nactiveMilestones: [${MILESTONE}]\n`);
  await writeFile(join(projectDir(), "plans", `20261201-${MILESTONE}.md`), PLAN);
  const done = SIX.map((id) => `  ${id}:\n    status: done\n`).join("");
  await writeFile(join(projectDir(), "state", "milestones", `${MILESTONE}.yaml`), `milestone: ${MILESTONE}\nplan: 20261201-${MILESTONE}.md\ntasks:\n${done}`);
});
afterEach(() => rm(TEST_ROOT, { recursive: true, force: true }));

const DIR = "-work-shop";
const MAIN = { sessionId: "session-main" };
const AGENT = { sessionId: "session-main", agentId: "agent-builder" };
let clock = 0;
let ids = 0;
const workflow = (command: string, fields: Record<string, unknown>): string => `./duncan ${command} '${JSON.stringify({ project: PROJECT, milestone: MILESTONE, ...fields })}'`;
function call(anchors: { sessionId: string; agentId?: string }, block: (id: string) => Record<string, unknown>, running = false): Line[] {
  const id = `tu_${++ids}`;
  const lines: Line[] = [...message(anchors, at(++clock), `msg_${ids}`, usage(1, 0, 100, 10), [block(id)])];
  if (!running) lines.push(result(anchors, at(++clock), id));
  return lines;
}
const claims = (anchors: typeof MAIN | typeof AGENT, tasks: string[]): Line[] =>
  tasks.flatMap((id) => [...call(anchors, (use) => bash(use, workflow("claim-task", { taskId: id }))), ...call(anchors, (use) => bash(use, workflow("update-status", { taskId: id, status: "done" })))]);
const close = (anchors: typeof MAIN | typeof AGENT): Line[] => call(anchors, (use) => bash(use, workflow("complete", { reader: READER })), true);
const spawn = (running: boolean): Line[] => call(MAIN, (use) => toolUse(use, "Agent", { subagent_type: "general-purpose", prompt: "build" }), running);
const subagent = (lines: Line[]): Promise<string> => writeSubagent(records(), DIR, MAIN.sessionId, AGENT.agentId, [prompt(AGENT, at(++clock)), ...lines], { toolUseId: "tu_spawn" });
const mainSession = (lines: Line[]): Promise<string> => writeLines(sessionPath(records(), DIR, MAIN.sessionId), [prompt(MAIN, at(0)), ...lines]);
const closeWithReader = (): Promise<any> => completeCore({ project: PROJECT, milestone: MILESTONE, reader: READER }, { checks, transcriptRoot: records() });

describe("the close compares the session that names the reader with the sessions that built the plan", () => {
  it("says the reader is the builder when one session claimed every task and closes, and closes", async () => {
    await mainSession([...claims(MAIN, SIX), ...close(MAIN)]);
    const answer = await closeWithReader();
    const sentence = "The session that names the reader claimed 6 of the plan's 6 tasks, so the reader is the builder.";
    expect(answer).toMatchObject({ outcome: "completed", reader: READER, readerComparison: { finding: "builder", claimed: 6, tasks: 6, sentence } });
    expect(await summary()).toContain(`**Proofs read by**: ${READER.by}. Found: nothing. ${sentence}`);
    expect((await readFile(join(projectDir(), "state", "meta.yaml"), "utf-8"))).not.toContain(MILESTONE);
  });

  it("says the reader claimed none when a subagent built the plan and the session that started it closes", async () => {
    await subagent(claims(AGENT, SIX));
    await mainSession([...spawn(false), ...close(MAIN)]);
    const answer = await closeWithReader();
    expect(answer).toMatchObject({ outcome: "completed", readerComparison: { finding: "other", claimed: 0, tasks: 6, sentence: "The session that names the reader claimed none of the plan's 6 tasks." } });
  });

  it("says the reader is the builder when a subagent claims and closes, naming another as reader", async () => {
    await subagent([...claims(AGENT, SIX), ...close(AGENT)]);
    await mainSession(spawn(true));
    expect((await closeWithReader()).readerComparison).toMatchObject({ finding: "builder", claimed: 6, tasks: 6 });
  });

  it("says two of six when the closing session claimed two and a subagent the rest", async () => {
    await subagent(claims(AGENT, SIX.slice(2)));
    await mainSession([...claims(MAIN, SIX.slice(0, 2)), ...spawn(false), ...close(MAIN)]);
    expect((await closeWithReader()).readerComparison).toEqual({
      finding: "builder",
      claimed: 2,
      tasks: 6,
      sentence: "The session that names the reader claimed 2 of the plan's 6 tasks, so the reader is one of the builders.",
    });
  });

  it("says it was not compared when no claim of the plan's tasks can be read from the records", async () => {
    const unread = (anchors: typeof MAIN): Line[] => SIX.flatMap(() => call(anchors, (use) => bash(use, './duncan claim-task "$(cat claim.json)"')));
    await mainSession([...unread(MAIN), ...close(MAIN)]);
    expect((await closeWithReader()).readerComparison).toMatchObject({ finding: "not-compared", reason: "no claim of the plan's tasks was found in the records" });
  });

  it("says it was not compared, with the reason, when the root of the records is missing, and closes", async () => {
    const answer = await closeWithReader();
    const sentence = "The reader was not compared with the builders: there is no record of this host's sessions.";
    expect(answer).toMatchObject({ outcome: "completed", readerComparison: { finding: "not-compared", reason: "there is no record of this host's sessions", sentence } });
    expect(await summary()).toContain(sentence);
  });

  it("gives the answer of today, key for key, to a close without a reader, and imports nothing", async () => {
    await mainSession([...claims(MAIN, SIX), ...close(MAIN)]);
    const answer = await completeCore({ project: PROJECT, milestone: MILESTONE }, { checks, transcriptRoot: records() });
    expect(Object.keys(answer)).toEqual(["project", "milestone", "outcome", "tasksCompleted", "ledger", "summaryDecay", "checks", "detect", "proofs", "reader", "doneWhen"]);
    expect(answer.reader).toEqual({ nobody: expect.any(String) });
    expect(existsSync(join(TEST_ROOT, AGENT_EVENTS_DIR))).toBe(false);
  });

  it("compares a reader given to a built plan then, and the close the person's yes makes repeats the sentence", async () => {
    await writeFile(join(projectDir(), "plans", `20261201-${MILESTONE}.md`), PLAN.replace("\n\n## Phase", `\n${LOOK}\n## Phase`));
    const built = await completeCore({ project: PROJECT, milestone: MILESTONE }, { checks, transcriptRoot: records() });
    expect(built.outcome).toBe("built");
    await mainSession([...claims(MAIN, SIX), ...close(MAIN)]);
    const read = await closeWithReader();
    const sentence = "The session that names the reader claimed 6 of the plan's 6 tasks, so the reader is the builder.";
    expect(read).toMatchObject({ outcome: "built", reader: READER, readerComparison: { finding: "builder", sentence } });
    expect((await state()).built.readerComparison).toMatchObject({ finding: "builder", sentence });

    await rm(records(), { recursive: true, force: true });
    const yes = JSON.parse(/'(.*)'$/.exec(built.looks.keep)?.[1] ?? "{}");
    const places = { rootDir: TEST_ROOT, engineDir: TEST_ROOT, instance: legacyInstance(TEST_ROOT, "it", join(TEST_ROOT, "domains", "it", "projects")) };
    const kept: any = await keep(yes, places);
    expect(kept.result).toMatchObject({ outcome: "completed", reader: READER, readerComparison: { finding: "builder", sentence } });
    expect(await summary()).toContain(sentence);
  });
});
