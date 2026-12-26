import { spawnSync } from "node:child_process";
import { closeSync, ftruncateSync, mkdirSync, openSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { neverLeavesAmong } from "../hand-over/allowed";
import { writeRequest, writeResult, type Request, type Result } from "../hand-over/forms";
import { maskTexts } from "../hand-over/mask";
import { FILE_STEPS, writeForm } from "../hand-over/place";
import { writeTable } from "../hand-over/table";
import * as proposals from "../rules/proposals";
import { decide } from "../rules/decide";
import { loadRules } from "../rules/load";
import type { LoadedInstance } from "../workspaces/instance";
import { builtCommand } from "./helpers/built-command";
import { allow, duncan, handOverRoot, makeInstall, put, sharedFolder } from "./helpers/hand-over-fixture";
import { treeRoot } from "./helpers/install-fixture";

/** One case for each protection that no other test saw go. */

const PROPOSALS = "assistant/rules/proposals";
const KEY = `ghp_${"A1b2".repeat(9)}`;

let root: string;
let remove: () => void;
let grace: string;
let ada: string;

const request: Request = { version: 1, id: "a1", asker: "Ada", at: "2026-03-04T10:00:00Z", wanted: "Why?", done: "A reason.", pieces: [], allowed: "answer-only" };

function setting(more: { receivers?: object[]; takesFrom?: object[] } = {}): void {
  put(join(root, "config.json"), JSON.stringify({ handOver: { name: "Sam", receivers: [{ name: "Grace", folder: grace }, { name: "Robin", folder: grace }], takesFrom: [{ name: "Ada", folder: ada }], ...more } }));
}

beforeEach(() => {
  ({ root, remove } = handOverRoot());
  grace = sharedFolder(join(root, "shared", "grace"));
  ada = sharedFolder(join(root, "shared", "ada"));
  makeInstall(root, { setting: {}, names: "names: [Brombacher]\n" });
  setting();
  sharedFolder(join(ada, "requests"));
  put(join(ada, "requests", "a1.json"), writeRequest(request));
});
afterEach(() => remove());

const answer = (more: Record<string, unknown> = {}) => duncan(root, "hand-over-answer", { from: "Ada", id: "a1", project: "orders", outcome: "done", text: "A reason.", ...more });
const made = (more: Record<string, unknown> = {}): { name: string; mark: string; text: string } => {
  const ran = duncan(root, "hand-over", { receiver: "Grace", project: "orders", wanted: "Why?", done: "A reason.", allowed: "answer-only", ...more });
  expect([ran.status, ran.stderr]).toEqual([0, ""]);
  return JSON.parse(ran.stdout);
};
const answered = (more: Record<string, unknown> = {}): { name: string; mark: string; text: string } => {
  const ran = answer(more);
  expect([ran.status, ran.stderr]).toEqual([0, ""]);
  return JSON.parse(ran.stdout);
};
const keep = (saved: { name: string; mark: string }) => duncan(root, "keep", { name: saved.name, mark: saved.mark, approved: true });
const forged = (saved: { name: string }, change: (input: any) => any) => {
  const { input } = JSON.parse(readFileSync(join(root, PROPOSALS, `${saved.name}.json`), "utf-8"));
  return proposals.saveProposal(root, proposals.contentOf("hand-over", change(input)));
};
const failed = (ran: { status: number | null; stderr: string }, reason: RegExp): void => expect([ran.status, ran.stderr]).toEqual([1, expect.stringMatching(reason)]);

describe("a result at the making", () => {
  it.each<[string, Record<string, unknown>, RegExp]>([
    ["a secret", { text: KEY }, /secret-token/],
    ["a sign nobody sees", { text: "A rea\u200bson." }, /nobody sees/],
    ["a text too long for one question", { text: "x ".repeat(60_000) }, /would be \d+ characters/],
  ])("is refused with %s", (_what, more, reason) => {
    failed(answer(more), reason);
  });

  it("says that it is not masked, and names the listed name that stands in it", () => {
    const { text } = answered({ text: "Brombacher did it." });
    expect(text).toContain("A result is not masked");
    expect(text).toContain("stand in it: Brombacher.");
  });
});

it("a result's question says where no list of names was found", () => {
  rmSync(join(root, "workspaces", "work", "masking.yaml"));
  expect(answered().text).toContain("No list of names was found");
});

it.each(["receivers", "takesFrom"])("a folder of more than one line is no folder of %s", (list) => {
  setting({ [list]: [{ name: "Grace", folder: `${grace}\nand more` }] });
  failed(duncan(root, "hand-over-in"), /one line, with no sign nobody sees/);
});

describe("a result at the keeping", () => {
  it.each<[string, (input: any) => any, RegExp]>([
    ["a secret", (input) => ({ ...input, text: input.text.replace("A reason.", KEY) }), /secret-token/],
    ["a sign nobody sees", (input) => ({ ...input, text: input.text.replace("A reason.", "A rea\u200bson.") }), /nobody sees/],
    ["a file name that is not its id", (input) => ({ ...input, file: "results/b2.json" }), /do not agree/],
    ["bytes the product does not write", (input) => ({ ...input, text: JSON.stringify(JSON.parse(input.text)) }), /not as the product writes a result/],
    ["counts, though nothing is masked", (input) => ({ ...input, counts: { ...input.counts, PERSON: 1 } }), /counts do not agree/],
  ])("is refused with %s", (_what, change, reason) => {
    failed(keep(forged(answered(), change)), reason);
  });

  it("is refused when the folder changed after the question", () => {
    const saved = answered();
    setting({ takesFrom: [{ name: "Ada", folder: sharedFolder(join(root, "shared", "other")) }] });
    failed(keep(saved), /is now .*other/);
  });

  it("is refused when the workspace was marked never-leaves after the question", () => {
    const saved = answered();
    put(join(root, "workspaces", "work", "workspace.yaml"), "name: work\nsphere: work\nboundary: never-leaves\n");
    failed(keep(saved), /Ada is not allowed/);
  });
});

describe("a request at the keeping", () => {
  it("is refused with a file name that is not its id", () => {
    failed(keep(forged(made(), (input) => ({ ...input, file: "requests/b2.json" }))), /do not agree/);
  });

  it("is refused for another receiver than the table's, though the folder is the same", () => {
    failed(keep(forged(made(), (input) => ({ ...input, receiver: "Robin" }))), /another receiver's/);
  });
});

describe("the lists", () => {
  beforeEach(() => {
    put(join(root, "instance.yaml"), "version: 1\ndefault: work\nworkspaces:\n  - name: work\n    path: workspaces/work\n  - name: life\n    path: workspaces/life\n");
    put(join(root, "workspaces", "life", "workspace.yaml"), "name: life\nsphere: life\nboundary: may-sync\n");
    put(join(root, "workspaces", "life", "masking.yaml"), "names: [Quorvane]\nstay: [Brombacher]\n");
  });

  it("count the names of every workspace, and the words that stay only of the project's own", () => {
    const { text } = made({ wanted: "Ask Quorvane and Brombacher." });
    expect(text).toContain("Ask PERSON_");
    expect(text).not.toContain("Quorvane");
    expect(text).not.toContain("Brombacher");
  });
});

describe("the allowance", () => {
  const marked = (lines: string): void => put(join(root, "workspaces", "work", "workspace.yaml"), `name: work\nsphere: work\n${lines}`);
  const propose = () => JSON.parse(duncan(root, "proposal-save", { kind: "hand-over-allowance", input: { action: "allow", workspace: "work", receiver: "Grace" } }).stdout);

  it("is asked for a source that reaches a never-leaves workspace through a link", () => {
    put(join(root, "instance.yaml"), "version: 1\ndefault: work\nworkspaces:\n  - name: work\n    path: workspaces/work\n  - name: open\n    path: workspaces/open\n");
    put(join(root, "workspaces", "open", "workspace.yaml"), "name: open\nsphere: open\nboundary: may-sync\n");
    put(join(root, "workspaces", "open", "projects", "shop", "project.md"), "# shop\n");
    marked("boundary: never-leaves\n");
    symlinkSync(join(root, "workspaces", "work"), join(root, "shortcut"));
    failed(duncan(root, "hand-over", { receiver: "Grace", project: "shop", wanted: "Why?", done: "A reason.", allowed: "answer-only", pieces: [{ text: "x", source: "shortcut/a.md", writtenBy: "asker" }] }), /work is marked never-leaves/);
  });

  it("is for the receiver it names, though another shares the folder", () => {
    marked("boundary: never-leaves\n");
    allow(root, "Grace", grace);
    failed(duncan(root, "hand-over", { receiver: "Robin", project: "orders", wanted: "Why?", done: "A reason.", allowed: "answer-only" }), /Robin is not allowed/);
  });

  it("is not kept with another folder than the one shown", () => {
    const saved = propose();
    setting({ receivers: [{ name: "Grace", folder: sharedFolder(join(root, "shared", "other")) }] });
    failed(keep(saved), /not the one shown/);
  });

  it("is needed where the mark cannot be read", () => {
    const instance = { rootDir: root, workspaces: [{ name: "bare", dir: join(root, "nowhere") }] } as unknown as LoadedInstance;
    expect(neverLeavesAmong(instance, ["bare", "unknown"])).toEqual(["bare", "unknown"]);
  });
});

describe("a question that cannot be made", () => {
  it("refuses the keep", () => {
    const saved = made();
    const fault = jest.spyOn(proposals, "proposalText").mockImplementation(() => {
      throw new Error("invented fault");
    });
    const step = { tool: "Bash", input: { command: `./duncan keep '${JSON.stringify({ name: saved.name, mark: saved.mark, approved: true })}'` }, cwd: root, session: "s" };
    const { decision } = decide(step, loadRules({ rootDir: root, engineDir: treeRoot }).rules, { rootDir: root });
    fault.mockRestore();
    expect(decision).toMatchObject({ decision: "deny", reason: expect.stringContaining("cannot be made") });
  });
});

describe("the names at a terminal", () => {
  it("are not printed where the output goes elsewhere", () => {
    const output = join(root, "printed.txt");
    const line = `'${process.execPath}' '${builtCommand()}' hand-over-open '{"id":"a1"}' > '${output}' 2>&1`;
    spawnSync("script", ["-qec", line, "/dev/null"], { cwd: root, input: "", env: { ...process.env, CLAUDE_CODE_CHILD_SESSION: "", DUNCAN_STARTED_SESSION: "", DUNCAN_ROOT: root }, timeout: 60_000, killSignal: "SIGKILL" });
    expect(readFileSync(output, "utf-8")).toContain("only at a terminal");
  });
});

describe("reading what another wrote", () => {
  const listed = () => JSON.stringify(JSON.parse(duncan(root, "hand-over-in").stdout));

  it("measures a file before it reads it", () => {
    const file = openSync(join(ada, "requests", "b2.json"), "w");
    ftruncateSync(file, 3 * 1024 ** 3);
    closeSync(file);
    expect(listed()).toContain("the file is over");
  });

  it("does not wait on a pipe in a file's place", () => {
    expect(spawnSync("mkfifo", [join(ada, "requests", "b2.json")]).status).toBe(0);
    expect(listed()).toContain("it is no ordinary file");
  });

  it("shows a request's signs by their number", () => {
    put(join(ada, "requests", "a1.json"), writeRequest({ ...request, wanted: "Wh\u200by?" }));
    expect(listed()).toContain("U+200B");
  });

  const result: Result = { version: 1, id: "c3", outcome: "done", text: "A reason.", files: [] };
  const came = (folder: string, receiver: string): string => {
    mkdirSync(join(root, "assistant"), { recursive: true });
    writeTable(root, "c3", { values: {}, ownShapes: [], receiver, madeOn: "2026-03-04T10:00:00Z", handedOn: "2026-03-04T10:00:00Z", folder });
    writeForm(grace, "results", "c3", writeResult(result));
    return duncan(root, "hand-over-back").stdout;
  };

  it("takes a result only from the folder its request went to", () => {
    expect(came(join(root, "shared", "former"), "Grace")).not.toContain('"text"');
  });

  it("takes a result only from the receiver its request went to", () => {
    setting({ receivers: [{ name: "Grace", folder: grace }] });
    expect(came(grace, "Robin")).not.toContain('"text"');
    rmSync(join(grace, "results", "c3.json"));
    expect(came(grace, "Grace")).toContain('"text"');
  });
});

describe("a form that is written", () => {
  it("is flushed to the disk before it gets its name", () => {
    const steps: string[] = [];
    writeForm(grace, "requests", "a1", writeRequest(request), {
      ...FILE_STEPS,
      flush: (file) => (steps.push("flush"), FILE_STEPS.flush(file)),
      link: (from, to) => (steps.push("link"), FILE_STEPS.link(from, to)),
    });
    expect(steps).toEqual(["flush", "link"]);
  });
});

it("an address that holds a UUID is masked", () => {
  const masked = maskTexts(["see https://example.com/d/550e8400-e29b-41d4-a716-446655440000"], { names: [], stay: [] }, () => 0);
  expect(masked.texts[0]).toBe("see LINK_1");
});

it("the groups of digits that were left are said in the question of a request", () => {
  expect(made({ wanted: "Order 12345678." }).text).toContain("Other groups of six digits or more, left as they are: 12345678.");
});
