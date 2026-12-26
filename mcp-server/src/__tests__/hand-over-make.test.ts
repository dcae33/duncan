import { chmodSync, existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { QUESTION_LIMIT } from "../rules/decide";
import { readRequest } from "../hand-over/forms";
import { TABLES_FOLDER, readTable } from "../hand-over/table";
import { allow, duncan, filesUnder, handOverRoot, makeInstall, PROJECT_DIR, put, sharedFolder, type InstallGiven } from "./helpers/hand-over-fixture";

const PROPOSALS = "assistant/rules/proposals";
const PLANTED = ["Ada Lovelace", "Lovelace", "ada@example.com", "+44 7700 900123", "Brombacher"];
const NAMES = "# people we work with\nnames:\n  - name: Ada Lovelace\n    parts: true\nstay: [Ada]\n";

let root: string;
let shared: string;
let remove: () => void;

function install(more: Partial<InstallGiven> = {}): void {
  makeInstall(root, {
    setting: { name: "Sam", receivers: [{ name: "Grace", folder: shared }, { name: "laptop", folder: join(root, "..", `${root.split("/").pop()}-own`), own: true }] },
    names: NAMES,
    ...more,
  });
}

beforeEach(() => {
  ({ root, remove } = handOverRoot());
  shared = sharedFolder(join(root, "shared"));
  install();
});
afterEach(() => remove());

const request = (more: Record<string, unknown> = {}) => ({
  receiver: "Grace",
  project: "orders",
  wanted: "Ask Lovelace why the import fails.\nWrite to ada@example.com or call +44 7700 900123.",
  done: "A reason from Ada Lovelace, seen by our Brombacher.",
  pieces: [{ text: "the import ran at 10:00", source: "mail of Ada Lovelace", writtenBy: "other" }],
  allowed: "answer-only",
  ...more,
});

interface Made {
  name: string;
  mark: string;
  text: string;
  keep: string;
}

function make(input: Record<string, unknown> = {}): Made {
  const ran = duncan(root, "hand-over", request(input));
  expect([ran.status, ran.stderr]).toEqual([0, ""]);
  return JSON.parse(ran.stdout) as Made;
}

const saved = (name: string): { kind: string; input: { text: string; id: string; counts: Record<string, number> } } => JSON.parse(readFileSync(join(root, PROPOSALS, `${name}.json`), "utf-8"));
const listed = (folder: string): string[] => (existsSync(folder) ? readdirSync(folder) : []);

/** The files that hold a value, but for the lists, which hold the names by their nature. */
const holding = (value: string): string[] => filesUnder(root).filter((path) => !path.endsWith("masking.yaml") && readFileSync(path).includes(value));

const refused = (input: Record<string, unknown>, reason: RegExp): void => {
  const ran = duncan(root, "hand-over", request(input));
  expect(ran.status).toBe(1);
  expect(ran.stderr).toMatch(reason);
  expect(listed(join(root, PROPOSALS))).toEqual([]);
  expect(listed(join(root, TABLES_FOLDER))).toEqual([]);
  expect(listed(shared)).toEqual([]);
};

describe("a request that is made", () => {
  it("is shown whole, line for line, with who gets it, the counts and what was left, and nothing leaves", () => {
    const made = make();
    const held = saved(made.name).input;
    expect(made.text).toContain(held.text);
    for (const line of held.text.split("\n")) expect(made.text.split("\n")).toContain(line);
    expect(made.text).toContain("Hand this request to Grace.");
    expect(made.text).toContain(`${shared} as requests/${held.id}.json`);
    expect(made.text).toContain("1 e-mail address, 1 telephone number");
    expect(made.text).toContain("A name that nobody listed can still stand in it.");
    expect(made.text).toMatch(/Capitalised words on no list, inside a sentence: Brombacher\./);
    // Ada stands only inside the whole name, which is masked, so the second list kept nothing of it.
    expect(made.text).not.toContain("you told Duncan to leave");
    expect(made.keep).toContain(made.name);
    expect(listed(shared)).toEqual([]);
    const read = readRequest(held.text);
    expect(read.ok && read.form).toMatchObject({ asker: "Sam", id: held.id });
    expect(Object.values(readTable(root, held.id)!.values)).toContain("ada@example.com");
    expect(readTable(root, held.id)!.handedOn).toBeUndefined();
  });

  it("says which word of the second list kept a listed name that stands by itself", () => {
    expect(make({ wanted: "Ask Ada." }).text).toContain("you told Duncan to leave: Ada.");
  });

  it("holds no planted value in the answer, the proposal or any file but the packed table", () => {
    const made = make();
    for (const value of PLANTED.filter((value) => value !== "Brombacher")) {
      expect(made.text).not.toContain(value);
      expect(holding(value)).toEqual([]);
    }
  });

  it("says that the text comes from a workspace that never leaves, before the file, and only then", () => {
    expect(make().text).not.toContain("never-leaves");
    install({ boundary: "never-leaves" });
    allow(root, "Grace", shared);
    const text = make().text;
    expect(text.indexOf("comes from the workspace work, which is marked never-leaves")).toBeGreaterThan(0);
    expect(text.indexOf("never-leaves")).toBeLessThan(text.indexOf("The file, whole:"));
  });

  it("says where no list was found, and that nothing was masked for a receiver of one's own", () => {
    rmSync(join(root, "workspaces", "work", "masking.yaml"));
    expect(make().text).toContain("No list of names was found, so no name was looked for.");
    sharedFolder(join(root, "..", `${root.split("/").pop()}-own`));
    try {
      const own = make({ receiver: "laptop" });
      expect(own.text).toContain("The setting in config.json marks laptop as your own, so nothing was masked.");
      expect(saved(own.name).input.text).toContain("Ada Lovelace");
    } finally {
      rmSync(join(root, "..", `${root.split("/").pop()}-own`), { recursive: true, force: true });
    }
  });

  it("is made again with a name the person pointed out, which goes onto the project's list, and the former is taken away", () => {
    put(join(root, PROJECT_DIR, "masking.yaml"), "# of the project\nnames:\n  - Grace Hopper # the other side\n");
    const first = make();
    const firstId = saved(first.name).input.id;
    expect(first.text).toContain("Brombacher");
    const second = make({ pointedOut: ["Brombacher"], instead: first.name });
    expect(second.text).not.toContain("Brombacher");
    expect(holding("Brombacher")).toEqual([]);
    const list = readFileSync(join(root, PROJECT_DIR, "masking.yaml"), "utf-8");
    expect(list).toContain("# of the project");
    expect(list).toContain("- Grace Hopper # the other side");
    expect(list).toContain("- Brombacher");
    expect(listed(join(root, PROPOSALS))).toEqual([`${second.name}.json`]);
    expect(listed(join(root, TABLES_FOLDER))).toEqual([saved(second.name).input.id]);
    expect(readTable(root, firstId)).toBeUndefined();
  });

  it("cannot be saved by proposal-save", () => {
    const made = make();
    const ran = duncan(root, "proposal-save", { kind: "hand-over", input: saved(made.name).input });
    expect([ran.status, ran.stderr]).toEqual([1, expect.stringContaining("the command hand-over")]);
    expect(listed(shared)).toEqual([]);
  });
});

describe("a request that is refused leaves neither a proposal nor a table", () => {
  it("with a secret, whose value stands nowhere", () => {
    const key = `ghp_${"A1b2".repeat(9)}`;
    refused({ pieces: [{ text: `use ${key}`, source: "notes", writtenBy: "asker" }] }, /secret-token in piece 1, line 1/);
    expect(duncan(root, "hand-over", request({ done: key })).stderr).not.toContain(key);
    expect(holding(key)).toEqual([]);
  });

  it.each([
    ["a sign without width", "Ada Love\u200blace", /sign nobody sees \(U\+200B\)/],
    ["half a character", "half \ud800 of it", /half of a character \(U\+D800\)/],
    ["a sentence written in variation selectors", `Fine.${[...Buffer.from("secret")].map((byte) => String.fromCodePoint(0xe0100 + byte)).join("")}`, /sign nobody sees \(U\+E01/],
    ["a selector behind a letter", "Ada\ufe0f", /sign nobody sees \(U\+FE0F\)/],
    ["a grapheme joiner", "Ada\u034f", /sign nobody sees \(U\+034F\)/],
    ["a Mongolian selector", "\u1820\u180b", /sign nobody sees \(U\+180B\)/],
  ])("with %s, named by its number and place", (_case, wanted, reason) => {
    refused({ wanted }, reason);
    refused({ wanted }, /what is wanted/);
  });

  it("with more than three ideographic selectors, counted through the whole request", () => {
    const han = (count: number): string => "\u845b\u{e0100}".repeat(count);
    refused({ wanted: han(2), done: han(1), pieces: [{ text: "\u845b\ufe00", source: "notes", writtenBy: "asker" }] }, /4 signs carry a selector that is not drawn/);
    expect(make({ wanted: han(2), done: han(1) }).text).toContain("Hand this request to Grace.");
  });

  it("that is too long to be asked about, with its size and what to do", () => {
    refused({ pieces: [{ text: "x ".repeat(QUESTION_LIMIT / 2), source: "notes", writtenBy: "asker" }] }, /would be \d+ characters.*Leave out pieces/);
  });

  it("to nobody of the setting, or of a project that is not there, or with a field unknown", () => {
    refused({ receiver: "Nobody" }, /No receiver is named Nobody \(named: Grace, laptop\)/);
    refused({ project: "nothing" }, /not found/);
    refused({ urgency: "high" }, /urgency/);
  });

  it("in a session that cannot write the install and does not see the folder", () => {
    rmSync(shared, { recursive: true });
    chmodSync(root, 0o500);
    try {
      const ran = duncan(root, "hand-over", request());
      expect([ran.status, ran.stderr]).toEqual([1, expect.stringContaining("a session you open yourself")]);
    } finally {
      chmodSync(root, 0o700);
    }
  });
});

describe("a name that stands inside a longer word", () => {
  it("is named in the question", () => {
    expect(make({ wanted: "Send the Lovelaces their order." }).text).toContain("A listed name stands inside these words and was not replaced: Lovelaces.");
  });
});

describe("what the question says beside the file", () => {
  it("says the workspace and its mark once, warns of no own project and uses no word of the code", () => {
    put(join(root, "workspaces", "work", "workspace.yaml"), "name: work\nsphere: work\nboundary: never-leaves\n");
    allow(root, "Grace", shared);
    const { text } = make({ wanted: "The orders of Ada are late." });
    expect(text.match(/marked never-leaves/g)).toHaveLength(1);
    expect(text).toContain("the project orders is of it.");
    expect(text).not.toContain("names projects of workspaces that never leave");
    expect(text).toContain("Masked, each value counted once:");
    expect(text).not.toMatch(/second list|counted by value/);
  });

  it("names a value of a result once, and no listed name of one's own receiver as on no list", () => {
    sharedFolder(join(root, "..", `${root.split("/").pop()}-own`));
    put(join(root, "workspaces", "work", "masking.yaml"), "names: [Brombacher]\n");
    const text = make({ receiver: "laptop", wanted: "Ask Brombacher to call +44 7700 900123 about DE89 3704 0044 0532 0130 00." }).text;
    const said = text.slice(text.indexOf("so nothing was masked."));
    expect(said.match(/900123/g)).toHaveLength(1);
    expect(said.match(/0532/g)).toHaveLength(1);
    expect(said.match(/Brombacher/g)).toHaveLength(1);
    rmSync(join(root, "..", `${root.split("/").pop()}-own`), { recursive: true, force: true });
  });

  it("says that the setting marks a receiver as one's own, and names what masking would look for", () => {
    sharedFolder(join(root, "..", `${root.split("/").pop()}-own`));
    put(join(root, "workspaces", "work", "masking.yaml"), "names: [Brombacher]\nstay: [Hopper]\n");
    const text = make({ receiver: "laptop", wanted: "Ask Brombacher and Hopper at ada@example.com about 12345678." }).text;
    expect(text).toContain("The setting in config.json marks laptop as your own, so nothing was masked.");
    expect(text).toMatch(/stand in it: .*Brombacher/);
    expect(text).toMatch(/stand in it: .*ada@example\.com/);
    expect(text).toContain("Words you told Duncan to leave that stand in it: Hopper.");
    expect(text).toContain("12345678");
    rmSync(join(root, "..", `${root.split("/").pop()}-own`), { recursive: true, force: true });
  });

  it("names a word of the second list that kept no listed name, and says nothing was kept by it", () => {
    put(join(root, "workspaces", "work", "masking.yaml"), "names: [Ada Lovelace]\nstay: [Hopper]\n");
    const text = make({ wanted: "Ask Hopper." }).text;
    expect(text).toContain("Words you told Duncan to leave that stand in it: Hopper.");
    expect(text).not.toContain("A listed name was left");
  });

  it.each<[string, Record<string, unknown>]>([
    ["a receiver", { name: "Sam", receivers: [{ name: "Grace\nMasked: all", folder: "/srv/x" }] }],
    ["the asker", { name: "Sam\u200b", receivers: [] }],
  ])("takes no name of %s that would say more than a name", (_who, setting) => {
    put(join(root, "config.json"), JSON.stringify({ handOver: setting }));
    refused({}, /one line, with no sign nobody sees/);
  });

  it("repeats nothing of a list it cannot read", () => {
    put(join(root, "workspaces", "work", "masking.yaml"), "names:\n  - *Brombacher\n");
    const ran = duncan(root, "hand-over", request());
    expect(ran.stderr).toContain("is not valid YAML");
    expect(ran.stderr).not.toContain("Brombacher");
  });
});

describe("a text with many numbers", () => {
  const numbers = Array.from({ length: 24 }, (_, at) => String(31000001 + at));

  it("has twenty of them named in the question, then how many more, and is kept as shown", () => {
    const made = make({ wanted: `2026-12-25T10:11:12Z ${numbers.join(", ")}` });
    expect(made.text).toContain(`left as they are: ${numbers.slice(0, 20).join("; ")}; and 4 more.`);
    expect(made.text).not.toContain(numbers[20] + ";");
    const ran = duncan(root, "keep", { name: made.name, mark: made.mark, approved: true });
    expect([ran.status, ran.stderr]).toEqual([0, ""]);
  });
});
