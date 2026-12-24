import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { PROPOSALS_FOLDER } from "../rules/proposals";
import type { InstallFixture } from "./helpers/install-fixture";
import { DATE, FACT, commandOn, makeInstall, proposal, proposalFileOn } from "./helpers/rules-keep-fixture";

let install: InstallFixture;

/** Each kind with the command that takes the same input whole. */
const KINDS: [string, string, string, Record<string, unknown>][] = [
  ["a memory fact", "learned", "apply-proposal", FACT],
  ["a profile fact", "learned", "apply-proposal", { proposal: proposal({ type: "profile-fact", target: "profile.md", change: "Reads the bills on Fridays." }), date: DATE }],
  ["a convention", "learned", "apply-proposal", { proposal: proposal({ type: "convention-rule", target: "conventions.md", change: "Name a list by what it holds.", layer: "product" }), date: DATE, source: "a review" }],
  ["a skill", "learned", "apply-proposal", { proposal: proposal({ type: "skill-create", target: "skills/bills/SKILL.md", change: "# Bills\n\nAdd them up.", description: "Add up the bills", layer: "product" }), date: DATE }],
  ["a patch of a skill", "learned", "apply-proposal", { proposal: proposal({ type: "skill-patch", target: "skills/orders/SKILL.md", change: "Leave out the paid ones.", layer: "product" }), date: DATE }],
  ["a promotion", "established", "promote", { target: "workspaces/main/memory/orders.md", date: DATE }],
  ["a retired skill", "retired-skill", "retire", { target: "skills/orders/SKILL.md", date: DATE, reason: "nobody uses it" }],
  ["a change of the settings", "rules-settings", "rules-set", { action: "off", rule: "git-is-the-persons" }],
];

const command = (name: string, input: unknown, on = install) => commandOn(on, name, input);
const proposalFile = (name: string): string => proposalFileOn(install, name);

/** Every file outside the engine and the machine data, with its text. */
function filesOf({ root, engineDir }: InstallFixture): Record<string, string> {
  const found: Record<string, string> = {};
  const look = (folder: string): void => {
    for (const name of readdirSync(folder)) {
      const path = join(folder, name);
      if (path === dirname(engineDir) || path === join(root, "assistant") || name === ".git") continue;
      if (statSync(path).isDirectory()) look(path);
      else found[relative(root, path)] = readFileSync(path, "utf-8");
    }
  };
  look(root);
  return found;
}

beforeEach(async () => {
  install = await makeInstall();
});
afterEach(() => install.cleanup());

describe("saved, then kept", () => {
  it.each(KINDS)("%s: the same files as its own command writes", async (_name, kind, old, input) => {
    const before = filesOf(install);
    const saved = command("proposal-save", { kind, input });
    expect(saved).toMatchObject({ status: 0, answer: { name: expect.any(String), mark: expect.stringMatching(/^[0-9a-f]{32}$/), text: expect.any(String) } });
    expect(filesOf(install)).toEqual(before);
    const { name, mark } = saved.answer;
    expect(saved.answer.keep).toBe(`./duncan keep '{"name":"${name}","mark":"${mark}","approved":true}'`);
    expect(command("keep", { name, mark, approved: true })).toMatchObject({ status: 0, answer: { kept: name, kind } });
    expect(filesOf(install)).not.toEqual(before);

    const other = await makeInstall();
    try {
      expect(command(old, { ...input, ...(old === "rules-set" ? {} : { approved: true }) }, other).status).toBe(0);
      expect(filesOf(install)).toEqual(filesOf(other));
    } finally {
      await other.cleanup();
    }
  });
});

describe("the hook of a repository", () => {
  it("is put there only by the keeping, and what cannot be done is refused at the saving", () => {
    const repository = join(install.root, "codebases", "billing");
    mkdirSync(repository, { recursive: true });
    const refused = command("proposal-save", { kind: "repository-hook", input: { repository, action: "put" } });
    expect(refused).toMatchObject({ status: 1, answer: { error: expect.stringContaining("is no repository") } });
    spawnSync("git", ["init"], { cwd: repository });
    const hook = join(repository, ".git", "hooks", "commit-msg");
    const saved = command("proposal-save", { kind: "repository-hook", input: { repository: "codebases/billing", action: "put" } }).answer;
    expect(saved).toMatchObject({ name: "repository-hook-billing-put", text: expect.stringContaining(hook) });
    expect(command("keep", { name: saved.name, mark: saved.mark }).status).toBe(1);
    expect(existsSync(hook)).toBe(false);
    expect(command("keep", { name: saved.name, mark: saved.mark, approved: true })).toMatchObject({ status: 0, answer: { result: { file: hook, changed: true } } });
    expect(existsSync(hook)).toBe(true);
    expect(command("proposal-save", { kind: "repository-hook", input: { repository, action: "away" } }).answer.error).toContain("put or take-out");
  });
});

describe("what keep refuses, writing nothing", () => {
  let saved: Record<string, any>;
  let before: Record<string, string>;
  beforeEach(() => {
    saved = command("proposal-save", { kind: "learned", input: FACT }).answer;
    before = filesOf(install);
  });

  it("a proposal changed after it was shown", () => {
    writeFileSync(proposalFile(saved.name), readFileSync(proposalFile(saved.name), "utf-8").replace("per line", "per page"));
    const refused = command("keep", { name: saved.name, mark: saved.mark, approved: true });
    expect(refused.status).toBe(1);
    expect(refused.answer.error).toContain("it changed after it was shown. Save it again and show the person its new text.");
    expect(filesOf(install)).toEqual(before);
  });

  it("the same one twice, one that is not there, and one without the word or with more than it takes", () => {
    const short = { name: saved.name, mark: saved.mark };
    expect(command("keep", short).answer.error).toContain("keep needs approved:true");
    expect(command("keep", { ...short, approved: true, proposal: FACT.proposal }).answer.error).toBe("keep takes name, mark and approved:true, and nothing else.");
    expect(command("keep", { ...short, name: "not-there", approved: true }).answer.error).toBe("No proposal is saved under the name not-there.");
    expect(filesOf(install)).toEqual(before);
    expect(command("keep", { ...short, approved: true }).status).toBe(0);
    const once = filesOf(install);
    expect(command("keep", { ...short, approved: true }).answer.error).toContain("was kept already");
    expect(filesOf(install)).toEqual(once);
  });
});

describe("what its keeping would refuse is said at the saving, and nothing is saved", () => {
  it.each([
    ["a target the constitution protects", "learned", { ...FACT, proposal: proposal({ type: "skill-patch", target: "mcp-server/src/self-improving/constitution.ts", change: "x", layer: "product" }) }, "is a constitution file"],
    ["a layer that does not fit", "learned", { ...FACT, proposal: { ...FACT.proposal, layer: "product" } }, "layer leakage"],
    ["a workspace that is not there", "learned", { ...FACT, workspace: "acme" }, "acme"],
    ["a patch that would shrink a skill", "learned", { ...FACT, proposal: proposal({ type: "skill-patch", target: "skills/orders/SKILL.md", change: "Short.", layer: "product", patch: { mode: "replace" } }) }, "would shrink"],
    ["a skill with no description", "learned", { ...FACT, proposal: proposal({ type: "skill-create", target: "skills/bills/SKILL.md", change: "Add.", layer: "product" }) }, "needs a description"],
    ["a file that is not there", "established", { target: "workspaces/main/memory/none.md", date: DATE }, 'promote target "workspaces/main/memory/none.md" not found'],
    ["a skill that is not there", "retired-skill", { target: "skills/none/SKILL.md", date: DATE }, 'no skill "none" in this instance'],
    ["a rule name that fits none", "rules-settings", { action: "off", rule: "no-such-rule" }, "No rule is named no-such-rule"],
    ["the word approved, which is the person's", "learned", { ...FACT, approved: true }, "does not take approved"],
    ["a group of a move, which a checked plan makes", "rules-move", {}, "is saved with rules-move-save"],
  ])("%s", (_name, kind, input, words) => {
    const refused = command("proposal-save", { kind, input });
    expect(refused.status).toBe(1);
    expect(refused.answer.error).toContain(words);
    expect(existsSync(join(install.root, PROPOSALS_FOLDER))).toBe(false);
  });
});
