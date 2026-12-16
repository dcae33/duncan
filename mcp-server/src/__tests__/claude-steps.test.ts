import { appendFile, mkdtemp, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readPastActs, type PastAct, type PastOptions, type PastRead } from "../metrics/hosts/claude-transcripts";
import { at, bash, message, metadata, prompt, result, sessionPath, text, toolUse, usage, writeLines, writeSubagent, type Line } from "./helpers/claude-transcript";

const ROOT = "/work/repo";
const DIR = "-work-repo";
const S = { sessionId: "sess-1" };
const U = usage(1, 0, 0, 1);

let records: string;

beforeEach(async () => {
  records = await mkdtemp(join(tmpdir(), "claude-steps-"));
});

afterEach(async () => {
  await rm(records, { recursive: true, force: true });
});

const options = (more: Partial<PastOptions> = {}): PastOptions => ({ rootDir: ROOT, since: new Date("2026-09-01T00:00:00Z"), limitMs: 60_000, environment: {}, ...more });

async function read(more: Partial<PastOptions> = {}): Promise<PastRead> {
  const answer = await readPastActs(records, options(more));
  if ("unseen" in answer) throw new Error(answer.unseen);
  return answer;
}

/** An act in short: its kind, its tool or text, and the subagent that took it. */
const short = (act: PastAct): string => [act.kind, act.kind === "step" ? act.tool : act.text, ...(act.agent === undefined ? [] : [act.agent])].join(" ");

/** One session file last changed at a given time, so that the order of reading is known. */
async function session(id: string, lines: Line[], changed: string, dir = DIR): Promise<void> {
  const path = await writeLines(sessionPath(records, dir, id), lines);
  await utimes(path, new Date(changed), new Date(changed));
}

describe("what past sessions did, whole", () => {
  it("gives the steps with their input, the reads, the person's prompts and the messages to the person, in order", async () => {
    const order = { subagent_type: "general-purpose", prompt: "Look at the tests." };
    await writeLines(sessionPath(records, DIR, "sess-1"), [
      ...metadata("sess-1"),
      prompt(S, at(0), "mend the page"),
      ...message(S, at(1), "m1", U, [text("I read it first."), toolUse("t1", "Read", { file_path: "/work/repo/a.ts" })]),
      result(S, at(2), "t1"),
      ...message(S, at(3), "m2", U, [bash("t2", "git status --short && echo done")]),
      ...message(S, at(4), "m3", U, [toolUse("t3", "Write", { file_path: "/work/repo/a.ts", content: "whole text" })]),
      ...message(S, at(5), "m4", U, [toolUse("t4", "Agent", order)]),
      ...message(S, at(9), "m5", U, [text("It is mended.")]),
    ]);
    await writeSubagent(records, DIR, "sess-1", "a1", [prompt({ ...S, agentId: "a1" }, at(6), "Look at the tests."), ...message({ ...S, agentId: "a1" }, at(7), "s1", U, [bash("t5", "npm test")]), ...message({ ...S, agentId: "a1" }, at(8), "s2", U, [text("They pass.")])], { toolUseId: "t4" });

    const { acts, sessions, skipped, readBackTo } = await read();
    expect(acts.map(short)).toEqual(["prompt mend the page", "message I read it first.", "step Read", "step Bash", "step Write", "step Agent", "step Bash a1", "message It is mended."]);
    expect(acts[3]).toEqual({ kind: "step", ts: at(3), sessionId: "sess-1", cwd: ROOT, tool: "Bash", input: { command: "git status --short && echo done" } });
    expect(acts[4]).toMatchObject({ input: { content: "whole text" } });
    expect(acts[5]).toMatchObject({ input: order });
    expect(acts[6]).toMatchObject({ sessionId: "sess-1", agent: "a1", input: { command: "npm test" } });
    expect({ sessions, skipped, readBackTo }).toEqual({ sessions: 1, skipped: 0, readBackTo: undefined });
  });

  it("leaves out what the host or a hook wrote as a prompt", async () => {
    const host = { ...prompt(S, at(1), "The hook says this."), isMeta: true };
    const summary = { ...prompt(S, at(2), "This session goes on from another."), isCompactSummary: true };
    await writeLines(sessionPath(records, DIR, "sess-1"), [
      host,
      summary,
      prompt(S, at(3), "<task-notification>\n<task-id>a1</task-id>\n</task-notification>"),
      prompt(S, at(4), "<local-command-stdout>ok</local-command-stdout>"),
      prompt(S, at(5), "[Request interrupted by user]"),
      prompt(S, at(6), "<command-message>wrap-up</command-message>\n<command-name>/wrap-up</command-name>\n<command-args>and the notes</command-args>"),
      prompt(S, at(7), "go on"),
    ]);
    expect((await read()).acts.map(short)).toEqual(["prompt /wrap-up and the notes", "prompt go on"]);
  });

  it("takes the sessions started in the root or below it, and no other", async () => {
    const started = (sessionId: string, cwd: string): Line[] => [prompt({ sessionId, cwd }, at(0), `in ${cwd}`)];
    await writeLines(sessionPath(records, DIR, "here"), started("here", ROOT));
    await writeLines(sessionPath(records, "-work-repo-codebases-shop", "below"), started("below", "/work/repo/codebases/shop"));
    await writeLines(sessionPath(records, "-work-repo-two", "beside"), started("beside", "/work/repo-two"));
    await writeLines(sessionPath(records, "-work-other", "other"), started("other", "/work/other"));
    const { acts, sessions } = await read();
    expect(acts.map(short).sort()).toEqual(["prompt in /work/repo", "prompt in /work/repo/codebases/shop"]);
    expect(sessions).toBe(2);
  });

  it("starts at the day asked for, also within a session", async () => {
    await writeLines(sessionPath(records, DIR, "sess-1"), [prompt(S, at(0), "before"), prompt(S, at(60), "after")]);
    expect((await read({ since: new Date(at(30)) })).acts.map(short)).toEqual(["prompt after"]);
  });

  it("gives what a resumed session copied from another once", async () => {
    const lines = [prompt(S, at(0), "begin"), ...message(S, at(1), "m1", U, [bash("t1", "ls")])];
    await writeLines(sessionPath(records, DIR, "sess-1"), lines);
    await writeLines(sessionPath(records, DIR, "sess-2"), [...lines, prompt({ sessionId: "sess-2" }, at(9), "go on")]);
    expect((await read()).acts.map(short)).toEqual(["prompt begin", "step Bash", "prompt go on"]);
  });

  it("skips and counts a line that cannot be read", async () => {
    const path = await writeLines(sessionPath(records, DIR, "sess-1"), [prompt(S, at(0), "one"), "{ broken"]);
    await appendFile(path, '{"type":"user","cut');
    const { acts, skipped } = await read();
    expect(acts).toHaveLength(1);
    expect(skipped).toBe(2);
  });
});

describe("what could not be read is said", () => {
  it("stops when the time is up and says how far back it got", async () => {
    await session("old", [prompt({ sessionId: "old" }, "2026-10-01T09:00:00.000Z", "old")], "2026-10-01T10:00:00.000Z");
    await session("new", [prompt({ sessionId: "new" }, "2026-10-08T09:00:00.000Z", "new")], "2026-10-08T10:00:00.000Z");
    let now = 0;
    const { acts, sessions, readBackTo } = await read({ limitMs: 10, clock: () => (now += 6) });
    expect(acts.map(short)).toEqual(["prompt new"]);
    expect({ sessions, readBackTo }).toEqual({ sessions: 1, readBackTo: "2026-10-01T10:00:00.000Z" });
  });

  it("says that the records cannot be seen, which is not the same as none found", async () => {
    await expect(readPastActs(join(records, "missing"), options())).resolves.toEqual({ unseen: expect.stringContaining("cannot be read from here (ENOENT)") });
    await expect(readPastActs(records, options({ environment: { DUNCAN_STARTED_SESSION: "1" } }))).resolves.toEqual({ unseen: expect.stringContaining("started by Duncan") });
    expect(await read()).toEqual({ acts: [], sessions: 0, skipped: 0, unreadable: 0 });
  });
});
