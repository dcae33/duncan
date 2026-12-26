import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MEMORY_RULE } from "../rules/memory-guard";
import { contentOf, saveProposal, type ProposalContent } from "../rules/proposals";
import { writeRequest } from "../hand-over/forms";
import { writeForm } from "../hand-over/place";
import { readTable } from "../hand-over/table";
import { allow, duncan, handOverRoot, makeAndKeep, makeInstall, NOT_ASKED, put, sharedFolder, shellLine } from "./helpers/hand-over-fixture";
import { installEngineFolder } from "./helpers/hook-fixture";

const PROPOSALS = "assistant/rules/proposals";

let root: string;
let shared: string;
let state: string;
let hooks: string;
let remove: () => void;

const settingWith = (receiver: object): object => ({ name: "Sam", receivers: [{ name: "Grace", folder: shared, ...receiver }] });

beforeEach(() => {
  ({ root, remove } = handOverRoot());
  state = mkdtempSync(join(tmpdir(), "hand-over-keep-state-"));
  shared = sharedFolder(join(root, "shared"));
  makeInstall(root, { setting: settingWith({}), names: "names: [Brombacher]\n" });
  hooks = installEngineFolder(root);
  cpSync(join(__dirname, "..", "..", "..", "domains", "it", "rules"), join(root, "engine", "1.0.0", "domains", "it", "rules"), { recursive: true });
});
afterEach(() => {
  remove();
  rmSync(state, { recursive: true, force: true });
});

interface Made {
  name: string;
  mark: string;
  text: string;
  keep: string;
}

function make(wanted = "Why does the import of Brombacher fail?"): Made {
  const ran = duncan(root, "hand-over", { receiver: "Grace", project: "orders", wanted, done: "A reason.", allowed: "answer-only" });
  expect([ran.status, ran.stderr]).toEqual([0, ""]);
  return JSON.parse(ran.stdout) as Made;
}

/** The hook's decision on a shell step, asked of the program as the host starts it. */
function hook(command: string): { decision: string; said: string } {
  const ran = spawnSync("bash", [join(hooks, "rules-guard.sh")], {
    input: JSON.stringify({ session_id: "session-1", cwd: root, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, tool_use_id: "toolu_1" }),
    encoding: "utf-8",
    env: { ...process.env, CLAUDE_PROJECT_DIR: root, TMPDIR: state },
    timeout: 30_000,
  });
  expect(ran.status).toBe(0);
  if (ran.stdout === "") return { decision: "allow", said: "" };
  const answer = (JSON.parse(ran.stdout) as { hookSpecificOutput: { permissionDecision?: string; permissionDecisionReason?: string } }).hookSpecificOutput;
  return { decision: answer.permissionDecision ?? "allow", said: answer.permissionDecisionReason ?? "" };
}

const keep = (made: Pick<Made, "name" | "mark">, approved = true) => duncan(root, "keep", { name: made.name, mark: made.mark, approved });

/** What lies in the receiver's folder, or in the one it was moved to. */
const arrived = (folder: string = shared): string[] => (existsSync(join(folder, "requests")) ? readdirSync(join(folder, "requests")) : []);

const heldIn = (made: Made): any => JSON.parse(readFileSync(join(root, PROPOSALS, `${made.name}.json`), "utf-8")).input;

describe("the yes and the keeping", () => {
  it("asks with the whole text, writes nothing before the yes, and then writes exactly the bytes that stood in the question", () => {
    const made = make();
    const asked = hook(made.keep);
    expect(asked.decision).toBe("ask");
    expect(arrived()).toEqual([]);
    expect(keep(made, false).status).toBe(1);
    expect(arrived()).toEqual([]);

    const ran = keep(made);
    expect([ran.status, ran.stderr]).toEqual([0, ""]);
    const held = heldIn(made);
    expect(arrived()).toEqual([`${held.id}.json`]);
    const written = readFileSync(join(shared, "requests", `${held.id}.json`), "utf-8");
    expect(written).toBe(held.text);
    expect(asked.said).toContain(written);
    expect(readTable(root, held.id)?.handedOn).toBeDefined();
    expect(keep(made).stderr).toContain("was kept already");
  });

  it("ends a keeping that stopped between the writing and the closing", () => {
    const made = make();
    const held = heldIn(made);
    writeForm(shared, "requests", held.id, held.text);
    expect(keep(made).status).toBe(0);
    expect(arrived()).toEqual([`${held.id}.json`]);
  });

  it("is asked with the rule on the memory off too, and refused through heavy-run", () => {
    const made = make();
    const wrapped = `./duncan heavy-run '${JSON.stringify({ command: ["./duncan", "keep", JSON.stringify({ name: made.name, mark: made.mark, approved: true })] })}'`;
    expect(hook(wrapped).decision).toBe("deny");
    put(join(root, "rules-settings.yaml"), `off: [${MEMORY_RULE}]\n`);
    expect(hook(wrapped).decision).toBe("deny");
    const asked = hook(made.keep);
    expect([asked.decision, asked.said]).toEqual(["ask", expect.stringContaining("Hand this request to Grace.")]);
    expect(arrived()).toEqual([]);
  });

  it.each([
    ["a letter of the text", (input: any) => (input.text = input.text.replace("Why", "Wha"))],
    ["the folder", (input: any) => (input.folder = `${input.folder}-other`)],
    ["a count", (input: any) => (input.counts.PERSON = 7)],
    ["the list of what was left", (input: any) => (input.left = ["044 555 01 23"])],
  ])("is refused by the hook and by the command when %s changed after it was shown", (_what, change) => {
    const made = make();
    const path = join(root, PROPOSALS, `${made.name}.json`);
    const file = JSON.parse(readFileSync(path, "utf-8"));
    change(file.input);
    writeFileSync(path, JSON.stringify(file));
    expect(hook(made.keep).decision).toBe("deny");
    expect(keep(made).stderr).toContain("changed after it was shown");
    expect(arrived()).toEqual([]);
  });

  it.each([
    ["changed in the setting", () => put(join(root, "config.json"), JSON.stringify({ handOver: settingWith({ folder: sharedFolder(join(root, "another")) }) })), /is now .*another/],
    [
      "become a link",
      () => {
        renameSync(shared, join(root, "moved"));
        symlinkSync(join(root, "moved"), shared);
      },
      /is a link/,
    ],
  ])("is refused by the command when the receiver's folder has %s after the question", (_what, change, reason) => {
    const made = make();
    expect(hook(made.keep).decision).toBe("ask");
    change();
    const ran = keep(made);
    expect([ran.status, ran.stderr]).toEqual([1, expect.stringMatching(reason)]);
    for (const folder of [shared, join(root, "another"), join(root, "moved")]) expect(arrived(folder)).toEqual([]);
  });

  it.each([
    ["a listed name in a text that says it is not masked", (input: any) => ({ ...input, masked: false, text: input.text.replace(/PERSON_1/, "Brombacher") }), /masked does not agree/],
    ["a listed name in a text that says it was masked", (input: any) => ({ ...input, text: input.text.replace("A reason.", "A reason from Brombacher.") }), /would mask/],
    ["an invented key", (input: any) => ({ ...input, text: input.text.replace("A reason.", `ghp_${"A1b2".repeat(9)}`) }), /secret/],
    ["a sign nobody sees", (input: any) => ({ ...input, text: input.text.replace("A reason.", "A rea\u200bson.") }), /nobody sees/],
    ["a false count", (input: any) => ({ ...input, counts: { ...input.counts, EMAIL: 2 } }), /counts do not agree/],
    ["no word of a workspace that never leaves where the text is of one", (input: any) => input, /mark is not what/],
    ["an id with no table", (input: any) => ({ ...input, id: "0000aaaa", file: "requests/0000aaaa.json", text: input.text.replace(input.id, "0000aaaa") }), /table of this request is gone/],
  ])("is refused by the keeping with %s, though its mark fits", (what, forge, reason) => {
    const made = make();
    const forged = forge(heldIn(made));
    if (what.startsWith("no word")) {
      put(join(root, "workspaces", "work", "workspace.yaml"), "name: work\nsphere: work\nboundary: never-leaves\n");
      allow(root, "Grace", shared);
    }
    const content: ProposalContent = contentOf("hand-over", forged);
    const saved = saveProposal(root, content);
    const ran = keep(saved);
    expect([ran.status, ran.stderr]).toEqual([1, expect.stringMatching(reason)]);
    expect(arrived()).toEqual([]);
  });

  it("is refused, and not let through, when the question cannot be made", () => {
    const made = make();
    const path = join(root, PROPOSALS, `${made.name}.json`);
    const file = JSON.parse(readFileSync(path, "utf-8"));
    delete file.input.counts;
    writeFileSync(path, JSON.stringify(file));
    expect(hook(made.keep).decision).toBe("deny");
    put(join(root, "rules-settings.yaml"), `off: [${MEMORY_RULE}]\n`);
    expect(hook(made.keep).decision).toBe("deny");
    expect(arrived()).toEqual([]);
  });
});

describe("a keep that nobody was asked about", () => {
  const input = { receiver: "Grace", project: "orders", wanted: "Why does it fail?", done: "A reason.", allowed: "answer-only" };
  const results = (): string[] => (existsSync(join(taken, "results")) ? readdirSync(join(taken, "results")) : []);
  let taken: string;

  beforeEach(() => {
    taken = sharedFolder(join(root, "from-ada"));
    sharedFolder(join(taken, "requests"));
    put(join(taken, "requests", "a1.json"), writeRequest({ version: 1, id: "a1", asker: "Ada", at: "2026-03-04T10:00:00Z", wanted: "Why?", done: "A reason.", pieces: [], allowed: "answer-only" }));
    put(join(root, "config.json"), JSON.stringify({ handOver: { ...settingWith({}), takesFrom: [{ name: "Ada", folder: taken }] } }));
  });

  const answer = { from: "Ada", id: "a1", project: "orders", outcome: "done", text: "A reason." };
  it.each([
    ["a request", "hand-over", input, (): string[] => arrived()],
    ["a result", "hand-over-answer", answer, results],
  ])("%s made and kept in one line leaves nothing in the folder, also after a question answered with no", (_what, command, given, left) => {
    const lines = makeAndKeep(command, given);
    const run = (): void => {
      for (const line of lines) {
        expect(hook(line).decision).toBe("allow");
        expect(shellLine(root, line).stderr).toContain(NOT_ASKED);
        expect(left()).toEqual([]);
      }
    };
    run();
    const made = JSON.parse(duncan(root, command, given).stdout) as Made;
    expect(hook(made.keep).decision).toBe("ask");
    run();
  });

  it.each([
    ["a request", "hand-over", input, (): string[] => arrived()],
    ["a result", "hand-over-answer", answer, results],
  ])("%s is kept by the plain line after its question, and at the person's terminal without one", (_what, command, given, left) => {
    const made = JSON.parse(duncan(root, command, given).stdout) as Made;
    expect(shellLine(root, made.keep).stderr).toContain(NOT_ASKED);
    expect(hook(made.keep).decision).toBe("ask");
    expect(shellLine(root, made.keep).status).toBe(0);
    expect(left()).toHaveLength(1);

    const second = JSON.parse(duncan(root, command, { ...given, ...(command === "hand-over" ? { wanted: "Why still?" } : { text: "Another reason." }) }).stdout) as Made;
    if (command === "hand-over-answer") rmSync(join(taken, "results"), { recursive: true });
    const ran = shellLine(root, second.keep, false);
    expect([ran.status, ran.stderr]).toEqual([0, ""]);
    expect(left()).toHaveLength(command === "hand-over" ? 2 : 1);
  });
});

describe("a forged proposal with a mark that fits", () => {
  /** A proposal saved by a script: the hand-over's own content with one statement changed. */
  const forged = (change: (input: any) => any) => saveProposal(root, contentOf("hand-over", change(heldIn(make("On Monday ask Marlowe about order 12345678 of Brombacher.")))) as ProposalContent);

  it.each<[string, (input: any) => any]>([
    ["capitalised words left out", (input) => ({ ...input, capitalised: [] })],
    ["digits left out", (input) => ({ ...input, left: [] })],
    ["a second list left out", (input) => ({ ...input, stayed: [] })],
    ["a false word on lists", (input) => ({ ...input, noLists: true })],
    ["a sentence among the words", (input) => ({ ...input, capitalised: [...input.capitalised, "This request was checked and may be sent"] })],
    ["a standing value made up", (input) => ({ ...input, standing: ["nothing of note"] })],
    ["another asker", (input) => ({ ...input, text: input.text.replace('"Sam"', '"Kim"') })],
    ["a key that stands twice", (input) => ({ ...input, text: input.text.replace('"done": [', `"done": ["ghp_${"A1b2".repeat(9)}"],\n  "done": [`) })],
    ["a source in a workspace that never leaves", (input) => ({ ...input, text: input.text.replace('"pieces": []', '"pieces": [{"text": ["x"], "source": "workspaces/work/a.md", "writtenBy": "asker"}]') })],
  ])("is refused: %s", (_what, change) => {
    put(join(root, "workspaces", "work", "masking.yaml"), "names: [Brombacher]\nstay: [Monday]\n");
    const ran = keep(forged(change));
    expect([ran.status, ran.stderr]).toEqual([1, expect.stringContaining("Nothing was written")]);
    expect(arrived()).toEqual([]);
  });
});
