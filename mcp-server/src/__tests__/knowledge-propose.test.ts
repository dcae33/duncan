import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { INDEX_FILE } from "../knowledge/layout";
import { parseIndex, parsePage } from "../knowledge/page";
import { PROPOSALS_FOLDER } from "../rules/proposals";
import { commitFiles, git } from "./helpers/knowledge-fixture";
import { makeInstallFixture, type InstallFixture } from "./helpers/install-fixture";

/** Pages a session wrote, kept by one yes, on an invented bakery with a repository of its own. */

let install: InstallFixture;
let repository: string;
const PROJECT = "bakery-shop";
const FOLDER = `workspaces/main/projects/${PROJECT}`;
const REPOSITORY = "bakery/shop-api";

const SLOTS = { topic: "pickup-slots", answer: "Ten minutes each.", facts: [{ says: "A pickup slot lasts ten minutes.", source: `${REPOSITORY}:src/slots.ts SLOT_MINUTES` }] };
const MONEY = { topic: "payment", title: "How people pay", answer: "Only at the counter.", facts: [{ says: "Orders are paid at the counter.", source: "decisions/2026-03-04-counter.md" }], confusions: [{ says: "The web shop shows prices and takes no money.", source: "decisions/2026-03-04-counter.md" }] };
const OVENS = { topic: "ovens", answer: "Started by the baker.", facts: [{ says: "The baker starts the ovens by hand.", source: `${REPOSITORY}:src/ovens/` }] };

const at = (path: string): string => join(install.root, FOLDER, path);
const read = (path: string): string => readFileSync(at(path), "utf-8");
const put = (path: string, text: string): void => {
  mkdirSync(dirname(at(path)), { recursive: true });
  writeFileSync(at(path), text, "utf-8");
};
const run = (command: string, input: unknown) => {
  const { status, stdout, stderr } = install.runBuiltRaw(install.engineDir, command, input);
  return { status, answer: JSON.parse(status === 0 ? stdout : stderr) as Record<string, any> };
};
const propose = (pages: unknown[], more: Record<string, unknown> = {}) => run("knowledge-propose", { project: PROJECT, pages, ...more });
const refusal = (page: unknown): string => {
  const { status, answer } = propose([page]);
  expect(status).toBe(1);
  expect(existsSync(at("knowledge"))).toBe(false);
  expect(existsSync(join(install.root, PROPOSALS_FOLDER))).toBe(false);
  return String(answer.error);
};
const keepIt = ({ name, mark }: Record<string, any>) => run("keep", { name, mark, approved: true });
const findFirst = (question: string): Record<string, any> => run("find", { question }).answer.passages[0];

beforeEach(async () => {
  install = await makeInstallFixture("knowledge-propose-");
  await install.addBuiltCommand();
  put("project.md", "# bakery-shop\n\n## Vision\n\nBread before eight.\n");
  put("decisions/2026-03-04-counter.md", "# Money at the counter\n\n**Date**: 2026-03-04\n\nNobody pays on the web.\n");
  repository = join(install.root, "codebases", REPOSITORY);
  mkdirSync(repository, { recursive: true });
  git(repository, ["init", "-q", "-b", "main"]);
  await commitFiles(repository, { "src/slots.ts": "export const SLOT_MINUTES = 10;\n", "src/ovens/start.ts": "export const start = 'by hand';\n" }, "First");
});
afterEach(() => install.cleanup());

describe("one proposal, one yes", () => {
  it("shows three pages whole, keeps them all with one yes, and find gives a fact from each", () => {
    const { status, answer } = propose([SLOTS, MONEY, OVENS], { about: "A bakery that sells bread by order." });
    expect({ status, error: answer.error }).toEqual({ status: 0, error: undefined });
    expect(existsSync(at("knowledge"))).toBe(false);
    for (const shown of ["the workspace main (never-leaves)", "3 new pages", "A pickup slot lasts ten minutes.", "Orders are paid at the counter.", "The web shop shows prices", "The baker starts the ovens by hand.", "Only at the counter."]) expect(answer.text).toContain(shown);

    expect(keepIt(answer)).toMatchObject({ status: 0, answer: { kind: "knowledge", result: { project: PROJECT } } });
    expect(parseIndex(read(`knowledge/${INDEX_FILE}`)).entries.map(({ topic, answer: line }) => [topic, line])).toEqual([["pickup-slots", "Ten minutes each."], ["payment", "Only at the counter."], ["ovens", "Started by the baker."]]);
    expect(read(`knowledge/${INDEX_FILE}`)).toContain("A bakery that sells bread by order.");
    const sha = git(repository, ["rev-parse", "HEAD"]);
    const slots = parsePage(read("knowledge/pickup-slots.md"), "pickup-slots");
    expect(slots.problems).toEqual([]);
    expect(slots.page.sources).toEqual({ [REPOSITORY]: ["src/slots.ts"] });
    expect(slots.page.whereInCode).toEqual([`${REPOSITORY} src/slots.ts SLOT_MINUTES`]);
    expect(sha.startsWith(slots.page.verified[REPOSITORY].commit)).toBe(true);
    expect(slots.page.verified[REPOSITORY].date).toBe(new Date().toISOString().slice(0, 10));
    expect(parsePage(read("knowledge/payment.md"), "payment").page.why).toEqual([{ text: "Money at the counter", target: "../decisions/2026-03-04-counter.md" }]);

    expect(findFirst("how long does a pickup slot last?")).toMatchObject({ kind: "knowledge", file: `${FOLDER}/knowledge/pickup-slots.md` });
    expect(findFirst("does the web shop take money?").file).toContain("knowledge/payment.md");
    expect(findFirst("who starts the ovens by hand?").file).toContain("knowledge/ovens.md");
    expect(run("validate", { project: PROJECT }).answer.violations ?? []).toEqual([]);
    expect(run("knowledge-drift", { project: PROJECT }).answer.pages.map((page: { status: string }) => page.status)).toEqual(expect.arrayContaining(["fresh"]));
  });

  it("leaves a page out by its name, and refuses a name that is not there", () => {
    const { answer } = propose([SLOTS, MONEY], { leaveOut: ["payment"] });
    expect(answer.text).not.toContain("counter");
    keepIt(answer);
    expect([existsSync(at("knowledge/pickup-slots.md")), existsSync(at("knowledge/payment.md"))]).toEqual([true, false]);
    expect(propose([MONEY], { leaveOut: ["paymint"] }).answer.error).toContain("paymint");
  });

  it("leaves nothing behind in the knowledge base after a no", () => {
    expect(propose([SLOTS]).status).toBe(0);
    expect(existsSync(at("knowledge"))).toBe(false);
  });

  it("changes a page that is there: a statement for another, one gone, the stamp and the log new", async () => {
    keepIt(propose([SLOTS, OVENS]).answer);
    await commitFiles(repository, { "src/slots.ts": "export const SLOT_MINUTES = 15;\n" }, "Longer slots");
    const { status, answer } = propose([{ topic: "pickup-slots", answer: "Fifteen minutes each.", facts: [{ says: "A pickup slot lasts fifteen minutes.", source: `${REPOSITORY}:src/slots.ts`, replaces: "A pickup slot lasts ten minutes." }], changed: "Slots are longer." }]);
    expect({ status, error: answer.error }).toEqual({ status: 0, error: undefined });
    expect(answer.text).toMatch(/no longer:\n- A pickup slot lasts ten minutes\..*\n.*from now on:\n- A pickup slot lasts fifteen minutes\./);
    const ovens = read("knowledge/ovens.md");
    keepIt(answer);
    const { page } = parsePage(read("knowledge/pickup-slots.md"), "pickup-slots");
    expect(page.currentTruth).toEqual([expect.stringContaining("fifteen minutes")]);
    expect(page.changes.map(({ text }) => text)).toEqual(["Page written.", "Slots are longer."]);
    expect(git(repository, ["rev-parse", "HEAD"]).startsWith(page.verified[REPOSITORY].commit)).toBe(true);
    expect(read(`knowledge/${INDEX_FILE}`)).toContain("Fifteen minutes each.");
    expect(read("knowledge/ovens.md")).toBe(ovens);
  });

  it("takes a path that is gone off the page, once no statement rests on it", async () => {
    keepIt(propose([SLOTS]).answer);
    git(repository, ["mv", "src/slots.ts", "src/pickup.ts"]);
    git(repository, ["commit", "-q", "-m", "Move"]);
    expect(propose([{ topic: "pickup-slots" }]).answer.error).toContain("a statement rests on src/slots.ts of bakery/shop-api, which is gone");
    keepIt(propose([{ topic: "pickup-slots", facts: [{ ...SLOTS.facts[0], source: `${REPOSITORY}:src/pickup.ts`, replaces: SLOTS.facts[0].says }] }]).answer);
    const { page } = parsePage(read("knowledge/pickup-slots.md"), "pickup-slots");
    expect([page.sources[REPOSITORY], page.whereInCode]).toEqual([["src/pickup.ts"], [`${REPOSITORY} src/pickup.ts`]]);
    expect(run("knowledge-drift", { project: PROJECT }).answer.pages[0].status).toBe("fresh");
  });

  it("refuses to keep what changed after it was shown", () => {
    const { answer } = propose([SLOTS]);
    put("knowledge/pickup-slots.md", "written by somebody else\n");
    expect(keepIt(answer)).toMatchObject({ status: 1, answer: { error: expect.stringContaining("is there already") } });
    expect(existsSync(at(`knowledge/${INDEX_FILE}`))).toBe(false);
  });
});

describe("refused, with the page's name", () => {
  const LONG = "A".repeat(20);
  it.each([
    ["a statement without a source", { ...SLOTS, facts: [{ says: "Slots are short." }] }, "pickup-slots: each of its facts needs says and source"],
    ["a source that is not there", { ...SLOTS, facts: [{ says: "Slots are short.", source: `${REPOSITORY}:src/none.ts` }] }, 'pickup-slots: the source "src/none.ts" does not exist'],
    ["a symbol that is not there", { ...SLOTS, facts: [{ says: "Slots are short.", source: `${REPOSITORY}:src/slots.ts NOTHING` }] }, "does not hold NOTHING"],
    ["a record that is not there", { ...SLOTS, facts: [{ says: "Slots are short.", source: "decisions/none.md" }] }, "is no record of the project"],
    ["a source outside the project", { ...SLOTS, facts: [{ says: "Slots are short.", source: "../../profile.md" }] }, "lies outside the project's records"],
    ["a secret's form", { ...SLOTS, facts: [{ says: `The key is ghp_${LONG}${LONG}.`, source: "decisions/2026-03-04-counter.md" }] }, "pickup-slots: a statement has the form of a secret"],
    ["a topic that is no name", { ...SLOTS, topic: "Pickup Slots" }, "the topic is a name in lower case"],
    ["a new page without its one line", { ...SLOTS, answer: undefined }, "a new page needs its answer"],
    ["a field nobody reads", { ...SLOTS, notes: "x" }, "takes only"],
  ])("%s", (_what, page, reason) => {
    expect(refusal(page)).toContain(reason);
  });

  it("a statement that stands twice, in the proposal or on a page that is there", () => {
    const again = { ...OVENS, facts: [...OVENS.facts, { says: "a pickup slot lasts ten minutes", source: `${REPOSITORY}:src/slots.ts` }] };
    expect(propose([SLOTS, again]).answer.error).toMatch(/ovens: the statement .* stands on the page pickup-slots already/);
    keepIt(propose([SLOTS]).answer);
    expect(propose([again]).answer.error).toMatch(/ovens: the statement .* stands on the page pickup-slots already/);
  });

  it("the same pages handed to proposal-save, which would skip the checks", () => {
    const { status, answer } = run("proposal-save", { kind: "knowledge", input: {} });
    expect(status).toBe(1);
    expect(answer.error).toContain("knowledge-propose");
  });
});

describe("where it starts", () => {
  it("names the topics a project lacks, from its newest decisions, and writes nothing", () => {
    for (const day of ["01", "02", "03", "05", "06", "07"]) put(`decisions/2026-04-${day}-choice-${day}.md`, `# Choice ${day}\n`);
    const { answer } = run("knowledge-propose", { project: PROJECT });
    expect(answer.lacks).toHaveLength(5);
    expect(answer.lacks[0]).toEqual({ topic: "choice-07", from: [`${FOLDER}/decisions/2026-04-07-choice-07.md`] });
    expect(existsSync(at("knowledge"))).toBe(false);
  });

  it("asks the person at the hook with the whole text, as for every saved proposal", () => {
    const { answer } = propose([SLOTS, MONEY]);
    const input = JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s1", tool_name: "Bash", cwd: install.root, tool_input: { command: answer.keep } });
    const output = execFileSync("bash", [join(install.engineDir, ".claude/hooks/rules-guard.sh")], { input, encoding: "utf-8", cwd: install.root, env: { ...install.environment(), CLAUDE_PROJECT_DIR: install.root } });
    const { permissionDecision, updatedInput, permissionDecisionReason } = JSON.parse(output).hookSpecificOutput;
    expect(permissionDecision).toBe("ask");
    expect(updatedInput.description).toContain(answer.text);
    expect(permissionDecisionReason).toContain("knowledge");
  });
});
