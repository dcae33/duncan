import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeResult } from "../hand-over/forms";
import { TABLES_FOLDER } from "../hand-over/table";
import { builtCommand } from "./helpers/built-command";
import { duncan, filesUnder, handOverRoot, makeInstall, put, sharedFolder } from "./helpers/hand-over-fixture";
import { installEngineFolder } from "./helpers/hook-fixture";

/** Two installs side by side, each with its own home, a shared folder and invented people, numbers and addresses. */

const PLANTED = ["Quorvane Tillbrook", "Quorvane", "Tillbrook", "Brombacher", "quorvane@example.com", "+44 7700 900123", "DE89 3704 0044 0532 0130 00"];
const WORDS = `Ask Quorvane Tillbrook at quorvane@example.com or +44 7700 900123.\nThe account is DE89 3704 0044 0532 0130 00, and BROMBACHER knows.`;

let base: string;
let remove: () => void;
let state: string;
let asker: string;
let receiver: string;
let toGrace: string;
let toOther: string;
const homeOf = (root: string): string => `${root}-home`;

beforeEach(() => {
  ({ root: base, remove } = handOverRoot());
  state = mkdtempSync(join(tmpdir(), "hand-over-between-state-"));
  [asker, receiver, toGrace, toOther] = ["asker", "receiver", "to-grace", "to-other"].map((name) => join(base, name));
  sharedFolder(toGrace);
  sharedFolder(toOther);
  makeInstall(asker, {
    setting: { name: "Sam", receivers: [{ name: "Grace", folder: toGrace }, { name: "Robin", folder: toOther }] },
    names: "names:\n  - name: Quorvane Tillbrook\n    parts: true\n  - Brombacher\n",
  });
  makeInstall(receiver, { setting: { name: "Grace", takesFrom: [{ name: "Sam", folder: toGrace }] } });
  for (const root of [asker, receiver]) {
    mkdirSync(homeOf(root), { recursive: true });
    installEngineFolder(root);
    cpSync(join(__dirname, "..", "..", "..", "domains", "it", "rules"), join(root, "engine", "1.0.0", "domains", "it", "rules"), { recursive: true });
  }
});
afterEach(() => {
  remove();
  rmSync(state, { recursive: true, force: true });
});

const environment = (root: string): NodeJS.ProcessEnv => ({ HOME: homeOf(root) });

function run(root: string, command: string, input?: unknown): any {
  const ran = duncan(root, command, input, environment(root));
  expect([command, ran.status, ran.stderr]).toEqual([command, 0, ""]);
  return JSON.parse(ran.stdout);
}

function hook(root: string, command: string): { decision: string; said: string } {
  const ran = spawnSync("bash", [join(root, "engine", "1.0.0", ".claude", "hooks", "rules-guard.sh")], {
    input: JSON.stringify({ session_id: "session-1", cwd: root, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, tool_use_id: "toolu_1" }),
    encoding: "utf-8",
    env: { ...process.env, HOME: homeOf(root), CLAUDE_PROJECT_DIR: root, TMPDIR: state },
    timeout: 30_000,
  });
  expect(ran.status).toBe(0);
  if (ran.stdout === "") return { decision: "allow", said: "" };
  const answer = (JSON.parse(ran.stdout) as { hookSpecificOutput: { permissionDecision?: string; permissionDecisionReason?: string } }).hookSpecificOutput;
  return { decision: answer.permissionDecision ?? "allow", said: answer.permissionDecisionReason ?? "" };
}

/** The command at a terminal that the program script makes. */
function atTerminal(root: string, command: string, input: unknown, more: NodeJS.ProcessEnv = {}): { status: number | null; output: string } {
  const line = `'${process.execPath}' '${builtCommand()}' ${command} '${JSON.stringify(input)}'`;
  const ran = spawnSync("script", ["-qec", line, "/dev/null"], { cwd: root, encoding: "utf-8", input: "", env: { ...process.env, CLAUDE_CODE_CHILD_SESSION: "", DUNCAN_STARTED_SESSION: "", ...more, HOME: homeOf(root), DUNCAN_ROOT: root }, timeout: 60_000, killSignal: "SIGKILL" });
  return { status: ran.status, output: ran.stdout.replace(/\r\n/g, "\n") };
}

/** A request that went out through the question, by its id. */
function handedOver(): string {
  const made = run(asker, "hand-over", { receiver: "Grace", project: "orders", wanted: WORDS, done: "A reason from Tillbrook.", pieces: [{ text: "it failed", source: "mail of Quorvane", writtenBy: "other" }], allowed: "answer-only" });
  expect(hook(asker, made.keep).decision).toBe("ask");
  expect(existsSync(join(toGrace, "requests"))).toBe(false);
  run(asker, "keep", { name: made.name, mark: made.mark, approved: true });
  return readdirSync(join(toGrace, "requests"))[0].replace(".json", "");
}

/** A result for the request that uses the stand-ins the receiver was given, and one nobody gave. */
function answered(id: string): void {
  const { request } = run(receiver, "hand-over-in", { from: "Sam", id });
  const standIns = [...new Set(`${request.wanted} ${request.done}`.match(/(?:PERSON|EMAIL|PHONE|ACCOUNT)_\d+/g))];
  const made = run(receiver, "hand-over-answer", { from: "Sam", id, project: "orders", outcome: "done", text: `Spoke with ${standIns.join(", ")} and PERSON_99.` });
  const asked = hook(receiver, made.keep);
  expect(asked.decision).toBe("ask");
  expect(existsSync(join(toGrace, "results"))).toBe(false);
  run(receiver, "keep", { name: made.name, mark: made.mark, approved: true });
  expect(asked.said).toContain(readFileSync(join(toGrace, "results", `${id}.json`), "utf-8"));
}

/** A text as it is looked for: without capitals, spaces or JSON's way of writing a sign. */
const flat = (text: string): string =>
  text
    .replace(/\\u([0-9a-fA-F]{4})/g, (_all, code: string) => String.fromCharCode(parseInt(code, 16)))
    .replace(/\\[nrt]/g, " ")
    .toLowerCase()
    .replace(/\s+/g, "");

function search(): { read: string[]; found: string[] } {
  const read = [receiver, homeOf(receiver), toGrace].flatMap(filesUnder);
  const contents = read.map((path) => flat(readFileSync(path, "utf-8")));
  return { read, found: PLANTED.filter((value) => contents.some((content) => content.includes(flat(value)))) };
}

describe("two installs", () => {
  it("give the real values to the asker's terminal and to nobody else", () => {
    const id = handedOver();
    answered(id);

    const back = run(asker, "hand-over-back");
    expect(back.results).toEqual([expect.objectContaining({ from: "Grace", id, outcome: "done", text: expect.stringContaining("PERSON_99") })]);
    for (const value of PLANTED) expect(JSON.stringify(back)).not.toContain(value);

    const without = duncan(asker, "hand-over-open", { id }, { ...environment(asker), CLAUDE_CODE_CHILD_SESSION: "" });
    expect([without.status, without.stderr]).toEqual([1, expect.stringContaining("only at a terminal")]);
    for (const value of PLANTED) expect(without.stdout + without.stderr).not.toContain(value);

    const open = atTerminal(asker, "hand-over-open", { id });
    expect(open.status).toBe(0);
    for (const value of ["Quorvane Tillbrook", "quorvane@example.com", "+44 7700 900123", "DE89 3704 0044 0532 0130 00", "BROMBACHER"]) expect(open.output).toContain(value);
    expect(open.output).toContain("does not know, left as they are: PERSON_99");

    const closed = atTerminal(asker, "hand-over-open", { id, close: true });
    expect(closed.output).toContain("table deleted");
    expect(existsSync(join(asker, TABLES_FOLDER, id))).toBe(false);
  });

  it.each(["CLAUDE_CODE_CHILD_SESSION", "DUNCAN_STARTED_SESSION"])("give no name to a terminal that %s says an agent made", (variable) => {
    const id = handedOver();
    answered(id);
    const open = atTerminal(asker, "hand-over-open", { id }, { [variable]: "1" });
    expect([open.status, open.output]).toEqual([1, expect.stringContaining(variable)]);
    expect(open.output).not.toContain("Quorvane");
  });

  it("leave no planted value anywhere on the receiver's side, by a search that finds what is planted there", () => {
    const id = handedOver();
    answered(id);
    const planted = join(receiver, "planted.json");
    put(planted, JSON.stringify({ words: WORDS }));
    expect(search().found).toEqual(PLANTED);
    rmSync(planted);
    const { read, found } = search();
    expect(read).toContain(join(toGrace, "requests", `${id}.json`));
    expect(found).toEqual([]);
  });

  it("refuse an agent the command that prints the names, however the line runs it", () => {
    for (const line of [
      `./duncan hand-over-open '{"id":"a1"}'`,
      `./duncan heavy-run '{"command":["./duncan","hand-over-open","{}"]}'`,
      `script -qec "./duncan hand-over-open x" /dev/null`,
    ]) {
      expect([line, hook(asker, line)]).toEqual([line, { decision: "deny", said: expect.stringContaining("hand-over-open") }]);
    }
    expect(hook(asker, "./duncan hand-over-back").decision).toBe("allow");
  });

  it("name one bad file without hiding the others", () => {
    const id = handedOver();
    const requests = join(toGrace, "requests");
    const good = readFileSync(join(requests, `${id}.json`), "utf-8");
    writeFileSync(join(base, "outside.json"), good.replace(id, "aaaa"));
    symlinkSync(join(base, "outside.json"), join(requests, "aaaa.json"));
    copyFileSync(join(requests, `${id}.json`), join(requests, "bbbb.json"));
    writeFileSync(join(requests, "cccc.json"), good.replace('"version": 1', '"version": 2').replace(id, "cccc"));
    const [place] = run(receiver, "hand-over-in").places;
    expect(place.requests.map((request: { id: string }) => request.id)).toEqual([id]);
    expect(place.bad).toEqual([
      { file: "requests/aaaa.json", fault: expect.stringContaining("a link") },
      { file: "requests/bbbb.json", fault: expect.stringContaining("not the name of its file") },
      { file: "requests/cccc.json", fault: expect.stringContaining("newer than version 1") },
    ]);
  });

  it("take a result only from the folder its request went to, and show what steers a terminal by its number", () => {
    const id = handedOver();
    const result = writeResult({ version: 1, id, outcome: "done", text: "see \u001b[2J here", files: [] });
    sharedFolder(join(toOther, "results"));
    put(join(toOther, "results", `${id}.json`), result);
    const elsewhere = run(asker, "hand-over-back");
    expect(elsewhere.results).toEqual([]);
    expect(elsewhere.bad).toEqual([{ from: "Robin", file: `results/${id}.json`, fault: expect.stringContaining("answers no request") }]);

    sharedFolder(join(toGrace, "results"));
    put(join(toGrace, "results", `${id}.json`), result);
    expect(run(asker, "hand-over-back").results[0].text).toBe("see \u27e8U+001B\u27e9[2J here");
    const open = atTerminal(asker, "hand-over-open", { id });
    expect(open.output).toContain("see \u27e8U+001B\u27e9[2J here");
  });

  it("each list nothing of the other's side", () => {
    handedOver();
    expect(run(asker, "hand-over-in").places).toEqual([]);
    expect(run(receiver, "hand-over-back")).toEqual({ results: [], bad: [], past: [] });
  });
});
