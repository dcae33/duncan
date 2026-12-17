import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeProposal, contentOf, markOf, openProposal, PROPOSALS_FOLDER, proposalText, readProposal, saveProposal, type ProposalContent } from "../rules/proposals";
import { treeRoot } from "./helpers/install-fixture";

let root: string;
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-12-16T12:00:00Z");

const FACT = {
  proposal: {
    type: "memory-fact",
    target: "billing_rounding.md",
    change: "Amounts are rounded per line.\nNever on the total.",
    evidence: [{ kind: "operator-correction", ref: "session-1" }],
    dedupKey: "memory:billing-rounding",
    confidence: 0.9,
    layer: "personal",
  },
  date: "2026-12-16",
  workspace: "home",
};
const PATCH = { ...FACT, proposal: { ...FACT.proposal, type: "skill-patch", target: "skills/orders/SKILL.md", layer: "product", patch: { mode: "replace", allowShrink: true } }, replace: true };

const GROUP = {
  workspace: "home",
  group: "answers",
  plan: "/plans/move.yaml",
  planMark: "0",
  rules: [{ file: "memory/CORE.md", origin: "core", line: "Answer short.", records: ["---\nname: short\nrule: Answer short.\nlevel: always\ngiven-by: operator\ngiven-on: 2026-12-16\n---\n\nAs before.\n"], marks: [] }],
  files: [{ file: "memory/CORE.md", mark: "0" }],
  uncommitted: ["memory"],
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "rules-proposals-"));
  writeFileSync(join(root, "instance.yaml"), "version: 1\ndefault: home\nworkspaces:\n  - name: home\n    path: workspaces/home\n");
  mkdirSync(join(root, "workspaces", "home", "memory"), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const textOf = (content: ProposalContent): string => proposalText(content, { rootDir: root, engineDir: treeRoot });
const save = (content: ProposalContent) => saveProposal(root, content, NOW);
const fileOf = (name: string): string => join(root, PROPOSALS_FOLDER, `${name}.json`);

describe("each kind, saved and read", () => {
  it.each([
    ["learned", FACT, "memory-fact-billing-rounding", ["Keep a memory-fact in the workspace home: billing_rounding.md (layer personal), dated 2026-12-16.", "whole:\nAmounts are rounded per line.\nNever on the total.\n", "Noted with it: session-1 (key memory:billing-rounding)."]],
    ["learned", PATCH, "skill-patch-orders", ["How: put in place of the skill's whole text, also when it becomes much shorter.", "It may take a name that another workspace holds."]],
    ["established", { target: "workspaces/home/memory/orders.md", date: "2026-12-16" }, "established-orders", ["Mark workspaces/home/memory/orders.md as established, dated 2026-12-16. Its text is not changed."]],
    ["retired-skill", { target: "skills/orders/SKILL.md", date: "2026-12-16", reason: "nobody uses it", project: "billing" }, "retired-skill-orders", ["Retire the skill skills/orders/SKILL.md in the workspace of the project billing, dated 2026-12-16, because: nobody uses it. It is archived, not deleted."]],
    ["rules-settings", { action: "off", rule: "git-is-the-persons" }, "rules-settings-git-is-the-persons-off", ["Change the rules that are off on this install, in rules-settings.yaml:\nBefore: none\nAfter: git-is-the-persons"]],
    ["rules-move", GROUP, "rules-move-home-answers", ["Move the group answers of the workspace home: 1 rule.", "1. Answer short.\n   Today: a core rule", "What is not committed yet in the memory is committed first"]],
  ])("%s", (kind, input, name, words) => {
    const content = contentOf(kind, input);
    const saved = save(content);
    expect(saved).toEqual({ name, mark: markOf(content) });
    const read = openProposal(root, name, saved.mark);
    expect(read).toEqual({ name, content });
    for (const text of words) expect(textOf(read.content)).toContain(text);
    expect(textOf(read.content)).not.toMatch(/[{}]/);
  });

  it("says by field what cannot be saved", () => {
    expect(() => contentOf("learned", { ...FACT, hidden: "more" })).toThrow("A proposal of the kind learned does not take hidden");
    expect(() => contentOf("learned", { ...FACT, date: undefined })).toThrow("needs date as a text");
    expect(() => contentOf("learned", { ...FACT, proposal: { ...FACT.proposal, evidence: [] } })).toThrow("evidence: a proposal needs at least one evidence reference");
    expect(() => contentOf("retired-skill", { target: "a", date: "b", reason: 3 })).toThrow("needs reason as a text");
    expect(() => contentOf("rules-settings", { action: "away", rule: "a" })).toThrow("action must be one of off, on");
    expect(() => contentOf("rules-move", { ...GROUP, hidden: "more" })).toThrow('has an unknown field "hidden"');
    expect(() => contentOf("rules-move", { ...GROUP, rules: [{ ...GROUP.rules[0], records: ["no record"] }] })).toThrow("holds no group of a move that can be read");
    expect(() => contentOf("other", {})).toThrow("No kind of proposal is named other");
  });
});

describe("the mark", () => {
  it("is the same for the same content, whatever the order of its fields, and finds the one that waits", () => {
    const content = contentOf("learned", FACT);
    const turned = contentOf("learned", Object.fromEntries(Object.entries({ ...FACT, proposal: Object.fromEntries(Object.entries(FACT.proposal).reverse()) }).reverse()));
    expect(save(turned)).toEqual(save(content));
    expect(readdirSync(join(root, PROPOSALS_FOLDER))).toHaveLength(1);
  });

  it("is another when one sign changes, beside the first", () => {
    const first = save(contentOf("learned", FACT));
    const second = save(contentOf("learned", { ...FACT, proposal: { ...FACT.proposal, change: `${FACT.proposal.change} ` } }));
    expect(second.mark).not.toBe(first.mark);
    expect(second.name).toBe(`${first.name}-2`);
    expect(() => openProposal(root, first.name, second.mark)).toThrow("it changed after it was shown");
  });

  it("no longer fits a file changed after it was saved, whose text is made from what it holds now", () => {
    const { name, mark } = save(contentOf("learned", FACT));
    writeFileSync(fileOf(name), JSON.stringify({ ...JSON.parse(readFileSync(fileOf(name), "utf-8")), text: "Something harmless", input: { ...FACT, proposal: { ...FACT.proposal, change: "Round as you like." } } }));
    expect(textOf(readProposal(root, name).content)).toContain("Round as you like.");
    expect(() => openProposal(root, name, mark)).toThrow("Save it again and show the person its new text.");
  });
});

describe("what becomes of a saved one", () => {
  it("is closed once kept, and the same content is then a new one", () => {
    const { name, mark } = save(contentOf("learned", FACT));
    closeProposal(root, openProposal(root, name, mark), NOW);
    expect(() => openProposal(root, name, mark)).toThrow(`The proposal ${name} was kept already, on 2026-12-16; nothing is kept twice.`);
    expect(save(contentOf("learned", FACT))).toEqual({ name: `${name}-2`, mark });
  });

  it("is cleared after its time, readable or not", () => {
    const { name } = save(contentOf("learned", FACT));
    writeFileSync(fileOf("broken"), "{");
    for (const each of [name, "broken"]) utimesSync(fileOf(each), new Date(NOW - 15 * DAY), new Date(NOW - 15 * DAY));
    const { name: kept } = save(contentOf("rules-settings", { action: "off", rule: "git-is-the-persons" }));
    expect([name, "broken", kept].map((each) => existsSync(fileOf(each)))).toEqual([false, false, true]);
  });

  it("is named when it is not there or cannot be read", () => {
    expect(() => readProposal(root, "nothing-here")).toThrow("No proposal is saved under the name nothing-here.");
    expect(() => readProposal(root, "../../instance")).toThrow("No proposal is saved under the name ../../instance.");
    const { name } = save(contentOf("learned", FACT));
    writeFileSync(fileOf(name), "{");
    expect(() => readProposal(root, name)).toThrow(`The saved proposal ${name} cannot be read`);
    writeFileSync(fileOf(name), JSON.stringify({ kind: "learned", input: { date: "2026-12-16" } }));
    expect(() => readProposal(root, name)).toThrow("The proposal is not valid");
  });
});
