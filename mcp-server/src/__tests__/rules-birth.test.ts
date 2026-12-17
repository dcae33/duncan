import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BirthRefusal, bornRule, changedRule, type BirthPlaces } from "../rules/birth";
import { readRule } from "../rules/record";
import { loadInstance } from "../workspaces/instance";
import { treeRoot } from "./helpers/install-fixture";

let root: string;
let places: BirthPlaces;

const GIVEN = { "given-by": "the operator", "given-on": "2026-12-16", reason: "Said after a bill went out twice." };
const CHECKED = { ...GIVEN, name: "no-force-install", rule: "Never install a package with npm by force.", level: "checked", check: { kind: "command", program: "npm", subcommands: ["install"], options: ["--force"] }, acts: "refuse", instead: "Mend the conflict it names." };
const MOMENT = { ...GIVEN, name: "pages-keep-focus", rule: "Keep a visible focus on every control of a *.html page.", level: "moment", when: { changes: ["*.html"] } };
const ALWAYS = { ...GIVEN, name: "say-what-is-unsure", rule: "Say what is not sure as not sure.", level: "always" };

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "rules-birth-"));
  writeFileSync(join(root, "instance.yaml"), "version: 1\ndefault: home\nworkspaces:\n  - name: home\n    path: workspaces/home\n  - name: acme\n    path: workspaces/acme\n");
  for (const name of ["home", "acme"]) {
    mkdirSync(join(root, "workspaces", name, "memory"), { recursive: true });
    writeFileSync(join(root, "workspaces", name, "workspace.yaml"), `name: ${name}\nsphere: work\nboundary: ${name === "acme" ? "may-sync" : "never-leaves"}\n`);
  }
  mkdirSync(join(root, "workspaces", "acme", "projects", "billing", "state"), { recursive: true });
  writeFileSync(join(root, "workspaces", "acme", "projects", "billing", "state", "meta.yaml"), "version: 1\n");
  places = { rootDir: root, engineDir: treeRoot, instance: loadInstance(root, "it") };
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function faultsOf(data: unknown, make: (data: unknown, places: BirthPlaces) => unknown = bornRule): { field: string; reason: string }[] {
  try {
    make(data, places);
  } catch (error) {
    if (error instanceof BirthRefusal) return error.faults;
    throw error;
  }
  return [];
}

describe("a proposal made into a record", () => {
  it.each([["checked", CHECKED], ["moment", MOMENT], ["always", ALWAYS]])("of the level %s, which the reader takes", (level, proposal) => {
    const born = bornRule(proposal, places);
    const reading = readRule(born.text);
    expect(reading).toEqual({ rule: born.rule });
    expect(born).toMatchObject({ rule: { name: proposal.name, level, rule: proposal.rule, givenBy: "the operator", givenOn: "2026-12-16" }, place: "home", file: `workspaces/home/memory/rules/${proposal.name}.md` });
    expect(born.text).toContain("---\n\nSaid after a bill went out twice.\n\n## History\n\n- 2026-12-16: given by the operator.\n");
    expect(readdirSync(join(root, "workspaces", "home", "memory"))).toEqual([]);
  });

  it("is the same text twice, whatever the order of its fields", () => {
    expect(bornRule(Object.fromEntries(Object.entries(CHECKED).reverse()), places).text).toBe(bornRule(CHECKED, places).text);
  });

  it.each([
    ["no name", { ...ALWAYS, name: undefined }, "name", "is missing"],
    ["no reason", { ...ALWAYS, reason: " " }, "reason", "is missing"],
    ["a level that is none", { ...ALWAYS, level: "strong" }, "level", "is not one of checked, moment, always"],
    ["a check that is none", { ...CHECKED, check: { kind: "script", run: "x" } }, "check.kind", "is an unknown check"],
    ["a value a check does not have", { ...CHECKED, check: { ...CHECKED.check, pattern: "x" } }, "check", "unknown field"],
    ["a refusal that says nothing to do instead", { ...CHECKED, instead: undefined }, "instead", "is missing"],
    ["a moment that names none", { ...MOMENT, when: {} }, "when", "names no moment"],
    ["a field a record does not have", { ...ALWAYS, script: "x" }, "frontmatter", 'unknown field "script"'],
    ["a project that is no text", { ...ALWAYS, project: 3 }, "project", "wrong kind"],
    ["a workspace that is not there", { ...ALWAYS, workspace: "orders" }, "workspace", "orders"],
    ["the engine as its place", { ...ALWAYS, workspace: "engine" }, "workspace", "is the engine, whose rules come with the product"],
  ])("is refused with %s, by its field", (_what, proposal, field, words) => {
    const fault = faultsOf(proposal).find((each) => each.field === field);
    expect(fault?.reason).toContain(words);
  });

  it("names every fault at once", () => {
    expect(faultsOf({ ...CHECKED, name: undefined, reason: undefined, workspace: "orders" }).map((fault) => fault.field)).toEqual(["name", "reason", "workspace"]);
    expect(() => bornRule("a rule", places)).toThrow("The rule cannot be proposed: proposal is not a JSON object with the fields of a rule.");
  });
});

describe("the strongest level", () => {
  it("refuses a rule on a command that is only always present, naming the level that looks possible", () => {
    const { when: _when, ...asAlways } = { ...MOMENT, rule: "Never install with npm by force.", level: "always" };
    expect(faultsOf(asAlways)).toEqual([{ field: "level", reason: expect.stringContaining("is always, and the level checked looks possible: it names the command npm") }]);
    expect(bornRule({ ...asAlways, "why-not-stronger": "No check reads why a package is installed." }, places)).toMatchObject({ rule: { level: "always" }, whyNotStronger: "No check reads why a package is installed." });
  });

  it("asks the same of a moment where a check looks possible, and nothing where the level is the one seen", () => {
    expect(faultsOf({ ...MOMENT, rule: "Write the subject of a git message in lower case." })[0].reason).toContain("the level checked looks possible");
    expect(faultsOf(MOMENT)).toEqual([]);
    expect(faultsOf(CHECKED)).toEqual([]);
  });
});

describe("the place", () => {
  it.each([
    ["the workspace it names", { workspace: "acme" }, "acme"],
    ["the workspace of the project in hand", { project: "billing" }, "acme"],
    ["the default for a project nobody holds", { project: "orders" }, "home"],
    ["the default", {}, "home"],
  ])("is %s", (_what, scope, place) => {
    expect(bornRule({ ...ALWAYS, ...scope }, places)).toMatchObject({ place, file: `workspaces/${place}/memory/rules/say-what-is-unsure.md` });
  });
});

/** Writes a rule's file as keeping it does, and gives its path from the root. */
function keep(proposal: Record<string, unknown>): string {
  const { file, text } = bornRule(proposal, places);
  mkdirSync(join(root, file, ".."), { recursive: true });
  writeFileSync(join(root, file), text);
  return file;
}

describe("a rule that says what is there already", () => {
  const AGAIN = { ...ALWAYS, name: "unsure-is-said", rule: "Say what is not sure, always, as not sure." };

  it("is refused as a new one, with the line and the file, and taken with its difference", () => {
    const file = keep(ALWAYS);
    expect(faultsOf(AGAIN)).toEqual([{ field: "rule", reason: expect.stringContaining(`say-what-is-unsure ("${ALWAYS.rule}", ${file})`) }]);
    expect(faultsOf(AGAIN)[0].reason).toContain('Propose a change of that rule with changes: "<its name>"');
    expect(bornRule({ ...AGAIN, "how-it-differs": "This one speaks of every message." }, places)).toMatchObject({ alike: [{ name: "say-what-is-unsure", line: ALWAYS.rule, place: "home", file }], howItDiffers: "This one speaks of every message." });
  });

  it("is found among the core rules a workspace still keeps", () => {
    writeFileSync(join(root, "workspaces", "home", "memory", "CORE.md"), "# Core rules\n\n- Say what is not sure as not sure, to everybody.\n");
    expect(faultsOf(AGAIN)[0].reason).toContain('a core rule ("Say what is not sure as not sure, to everybody.", workspaces/home/memory/CORE.md)');
  });

  it("is refused by its name too", () => {
    const file = keep(ALWAYS);
    expect(faultsOf({ ...ALWAYS, rule: "Read the numbers of a bill aloud." })).toEqual([{ field: "name", reason: expect.stringContaining(`is held by ${file}: propose a change`) }]);
  });

  it("of a workspace that never leaves the machine is not taken into one that may, whatever is said of its difference", () => {
    const file = keep(ALWAYS);
    expect(faultsOf({ ...AGAIN, workspace: "acme", "how-it-differs": "It is for others." })).toEqual([{ field: "workspace", reason: expect.stringContaining(`which never does (${file}): no such rule is copied over`) }]);
  });
});

describe("a change of a rule that is there", () => {
  const CHANGE = { "given-by": "the operator", "given-on": "2026-12-20", reason: "It was in the way." };
  const change = (fields: Record<string, unknown>) => changedRule({ ...CHANGE, ...fields }, places);

  it("gives both versions, field by field, and adds to the history", () => {
    const file = keep(ALWAYS);
    const before = readFileSync(join(root, file), "utf-8");
    const changed = change({ changes: ALWAYS.name, rule: "Say what is unsure as unsure." });
    expect(changed).toMatchObject({ file, place: "home", before: { rule: ALWAYS.rule }, after: { rule: "Say what is unsure as unsure.", givenOn: "2026-12-16" }, fields: [{ field: "rule", before: ALWAYS.rule, after: "Say what is unsure as unsure." }], loosens: [] });
    expect(changed.text).toContain("- 2026-12-16: given by the operator.\n- 2026-12-20: rule changed by the operator: It was in the way.\n");
    expect(readFileSync(join(root, file), "utf-8")).toBe(before);
  });

  it("says that a level going down loosens the rule, and leaves behind what belonged to the old one", () => {
    keep(CHECKED);
    const changed = change({ changes: CHECKED.name, level: "moment", when: { commands: ["npm install"] }, "why-not-stronger": "The check stopped what was right." });
    expect(changed.loosens).toEqual(["the level goes down from checked to moment"]);
    expect(changed.fields.map(({ field }) => field).sort()).toEqual(["acts", "check", "level", "when"]);
    expect(changed.after).toMatchObject({ level: "moment" });
    expect(faultsOf({ ...CHANGE, changes: CHECKED.name, level: "moment", when: { commands: ["npm install"] } }, changedRule)[0]).toMatchObject({ field: "level" });
  });

  it.each([
    ["more let through", { "lets-through": ["npm install --force in a test folder"] }, ["it lets more through: npm install --force in a test folder"]],
    ["a question in place of a refusal", { acts: "ask" }, ["what was refused is asked"]],
    ["another check", { check: { ...CHECKED.check, options: ["--force", "-f"] } }, []],
    ["a field that goes", { instead: null, acts: "ask" }, ["what was refused is asked"]],
  ])("with %s", (_what, fields, loosens) => {
    keep(CHECKED);
    const changed = change({ changes: CHECKED.name, ...fields });
    expect(changed.loosens).toEqual(loosens);
    expect(changed.fields.map(({ field }) => field).sort()).toEqual(Object.keys(fields).sort());
  });

  it("to the main session alone, which loosens it, and leaves that behind with the level", () => {
    keep(ALWAYS);
    const narrowed = change({ changes: ALWAYS.name, for: "main-session" });
    expect(narrowed.loosens).toEqual(["it no longer reaches a subagent"]);
    expect(narrowed.fields).toEqual([{ field: "for", after: "main-session" }]);
    writeFileSync(join(root, narrowed.file), narrowed.text as string);
    const moved = change({ changes: ALWAYS.name, level: "moment", when: { prompts: ["unsure"] } });
    expect(moved.after).not.toHaveProperty("for");
    expect(moved.loosens).toEqual([]);
  });

  it("takes a rule away, which loosens it", () => {
    const file = keep(CHECKED);
    const changed = change({ changes: CHECKED.name, "taken-away": true });
    expect(changed).toMatchObject({ file, before: { name: CHECKED.name }, loosens: ["the rule is taken away"], reason: "It was in the way." });
    expect(changed.after).toBeUndefined();
    expect(changed.text).toBeUndefined();
  });

  it.each([
    ["a rule of the product", { changes: "git-is-the-persons", acts: "ask" }, "changes", "the owner turns it off with a saved change of the settings"],
    ["a rule nobody holds", { changes: "not-there", acts: "ask" }, "changes", "no workspace holds a rule of that name"],
    ["nothing that differs", { changes: "no-force-install", acts: "refuse" }, "changes", "nothing given differs"],
    ["another name", { changes: "no-force-install", name: "other" }, "name", "does not change"],
    ["no reason", { changes: "no-force-install", acts: "ask", reason: "" }, "reason", "is missing"],
    ["a value the reader refuses", { changes: "no-force-install", acts: "never" }, "acts", "is not one of refuse, ask"],
    ["a rule taken away and changed", { changes: "no-force-install", "taken-away": true, acts: "ask" }, "taken-away", "goes with no other change"],
  ])("is refused with %s", (_what, fields, field, words) => {
    keep(CHECKED);
    expect(faultsOf({ ...CHANGE, ...fields }, changedRule)).toEqual([{ field, reason: expect.stringContaining(words) }]);
  });

  it("brings no line of a workspace that never leaves the machine into one that may", () => {
    keep(ALWAYS);
    keep({ ...ALWAYS, name: "bills-are-read-twice", rule: "Read every bill twice.", workspace: "acme" });
    expect(faultsOf({ ...CHANGE, changes: "bills-are-read-twice", rule: "Say what is not sure as unsure." }, changedRule)).toEqual([{ field: "workspace", reason: expect.stringContaining("no such rule is copied over") }]);
  });
});
