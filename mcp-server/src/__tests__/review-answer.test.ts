let mockRoot = "/nonexistent";
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: mockRoot, domain: "it", projectsDir: `${mockRoot}/domains/it/projects`, codebasesDir: `${mockRoot}/codebases`, heavyJobsDir: `${mockRoot}/heavy-jobs` };
  },
}));

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { decide } from "../rules/decide";
import { loadRules } from "../rules/load";
import { proposalSave } from "../rules/keep";
import { PROPOSALS_FOLDER } from "../rules/proposals";
import { askedPage } from "../review/page";
import { pageHtml } from "../review/page-html";
import { pageOf } from "../review/page";
import { keptAnswerFile } from "../review/record";
import { waitingPages } from "../review/waiting";
import { commitAll, git, Install, put, answered, PLAN_NAME } from "./helpers/review-marks-fixture";
import { answerPage, engineDir, goesBack, lastPage, places, save, sendBack, yes } from "./helpers/review-answer-fixture";

/** The person's answer to a page: saved for their yes, kept once, and what an approval gives. */

jest.setTimeout(180_000);

let install: Install;
beforeEach(() => {
  install = new Install("review-answer");
  install.make();
  mockRoot = install.root;
});
afterEach(() => install.remove());

const kept = (name = lastPage(install)): string => keptAnswerFile(install.root, "demo", `${name}.json`);
const linesOf = (result: { lines: string[] }): string => result.lines.join("\n");

describe("saving and keeping an answer", () => {
  it("shows the work, the answer, the words and what the yes does, and keeps nothing before the yes", async () => {
    await install.review();
    const saved = await save(install, { words: "Fine as it is." });
    for (const part of ["20261201-feat", "approve", "Fine as it is.", "A value changed", "The value is another one.", "A yes keeps"]) expect(saved.text).toContain(part);
    expect(saved.keep).toContain("./duncan keep");
    expect(existsSync(kept())).toBe(false);
    expect(await waitingPages(install.root)).toHaveLength(1);
  });

  it("keeps the answer on the yes with what was answered, and gives the message, the pull request text and the lines", async () => {
    await install.review();
    const result = await answerPage(install);
    const record = install.records()[0];
    expect(JSON.parse(readFileSync(kept(), "utf-8"))).toMatchObject({ answer: "approve", outcome: record.outcome.next, model: "sonnet", brief: record.brief, verdict: true, state: record.state });
    expect(result).toMatchObject({ answer: "approve", message: "A value changed", pullRequest: { title: "A value changed", text: "The value is another one." } });
    expect(result.lines.map((line: string) => line.split(" ")[3])).toEqual(["add", "commit", "push"]);
    expect(linesOf(result)).toContain(join(install.repository, "src", "a.js"));
    expect(await waitingPages(install.root)).toEqual([]);
  });

  it("refuses a second answer to one page, at the saving and at the yes", async () => {
    await install.review();
    const first = await save(install);
    const other = await save(install, sendBack);
    await yes(install, first.keep);
    await expect(yes(install, other.keep)).rejects.toThrow("answered already");
    await expect(save(install, sendBack)).rejects.toThrow("answered already");
  });

  it("is refused by the general command for saving", async () => {
    await expect(proposalSave({ kind: "review-answer", input: {} }, places(install))).rejects.toThrow("review-answer");
  });

  it("is put to the person under a rule of its own, and not asked through heavy-run", async () => {
    await install.review();
    const line = (await save(install)).keep;
    const decided = (command: string) => decide({ tool: "Bash", input: { command }, cwd: install.root, session: "s" }, loadRules({ rootDir: install.root, engineDir }).rules, { rootDir: install.root, home: install.root, settings: { off: ["memory-needs-a-yes"], faults: [] } }).decision;
    expect(decided(line)).toMatchObject({ decision: "ask", rules: ["review-answer"], question: expect.stringContaining("The value is another one.") });
    expect(decided(`./duncan heavy-run '${JSON.stringify({ command: ["./duncan", "keep", line.slice(line.indexOf("'") + 1, -1)], cwd: "." })}'`)).toMatchObject({ decision: "deny" });
    expect(existsSync(join(install.root, PROPOSALS_FOLDER))).toBe(true);
  });

  it("asks for the fields an answer needs and takes no other", async () => {
    await install.review();
    await expect(save(install, { answer: "maybe" })).rejects.toThrow("approve or send-back");
    await expect(save(install, { answer: "send-back", words: "No." })).rejects.toThrow("fault or changed-wish");
    await expect(save(install, { answer: "send-back", for: "fault" })).rejects.toThrow("words");
    await expect(save(install, { for: "fault" })).rejects.toThrow("send-back");
    await expect(save(install, { verdict: true })).rejects.toThrow("does not take verdict");
    await expect(save(install, { review: "absent" })).rejects.toThrow("No review with marks");
    await expect(save(install, { review: "../../x" })).rejects.toThrow("No review with marks");
  });

  it("answers only the latest round of the work", async () => {
    goesBack(install);
    await install.review();
    const first = lastPage(install);
    const early = await save(install);
    install.answer = (request) => answered(request);
    await install.review(install.input({ from: undefined }));
    await expect(save(install, { review: first })).rejects.toThrow("later review");
    await expect(yes(install, early.keep)).rejects.toThrow("later review");
    expect(existsSync(kept(first))).toBe(false);
    expect((await askedPage(install.root, "demo", first))!.page.join("\n")).toContain("A later review of this work took the place of this page");
  });
});

describe("the files of an approval", () => {
  it("refuses an approval on files that changed, at the saving", async () => {
    await install.review();
    put(join(install.repository, "src", "a.js"), 'module.exports = "other";\n');
    await expect(save(install)).rejects.toThrow("changed since this review: src/a.js");
    // A send-back holds for no files.
    expect((await save(install, sendBack)).text).toContain("send it back");
  });

  it("refuses it at the yes for a file changed since the saving", async () => {
    await install.review();
    const saved = await save(install);
    put(join(install.repository, "src", "new.js"), "1;\n");
    await expect(yes(install, saved.keep)).rejects.toThrow("changed since this review: src/new.js");
    expect(existsSync(kept())).toBe(false);
  });

  it("stands when the approved files were committed, and then gives only the push for work on a branch", async () => {
    await install.review();
    commitAll(install.repository, "the work");
    const result = await answerPage(install);
    expect(result.lines).toEqual([`git -C ${install.repository} push -u origin work`]);
  });
});

describe("the lines", () => {
  it("begin with a new branch on the main one, and stage a path with a blank and a quote so that it runs", async () => {
    git(install.repository, "switch", "-q", "main");
    put(join(install.repository, "src", "it's new.js"), "1;\n");
    await install.review();
    const result = await answerPage(install);
    expect(result.lines[0]).toBe(`git -C ${install.repository} switch -c a-value-changed`);
    const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
    for (const line of result.lines.slice(0, -1)) execFileSync("sh", ["-c", line], { env, cwd: install.copies, stdio: "pipe" });
    expect(result.lines.at(-1)).toContain(" push -u origin a-value-changed");
    expect(git(install.repository, "status", "--porcelain")).toBe("");
    expect(git(install.repository, "show", "--name-only", "--format=%s", "HEAD").split("\n").filter(Boolean)).toEqual(["A value changed", "src/a.js", "src/it's new.js"]);
    expect(git(install.repository, "branch", "--show-current")).toBe("a-value-changed");
  });

  it("stage a deleted file and nothing the repository ignores", async () => {
    execFileSync("rm", [join(install.repository, "src", "__tests__", "b.test.js")]);
    await install.review();
    const add = (await answerPage(install)).lines.find((line: string) => line.includes(" add "));
    expect(add).toContain("src/a.js");
    expect(add).toContain("src/__tests__/b.test.js");
    expect(add).not.toContain("node_modules");
  });
});

describe("the words of the commit and the pull request", () => {
  const reviewed = async (extra: Record<string, unknown>): Promise<void> => {
    install.answer = (request) => answered(request, extra);
    await install.review();
  };

  it("keeps the text of a long change within 4,000 characters", async () => {
    await reviewed({ changed: "The value is another one. ".repeat(400) });
    const { pullRequest } = await answerPage(install);
    expect(pullRequest.text.length).toBeLessThanOrEqual(4000);
    expect(pullRequest.text.endsWith(".")).toBe(true);
  });

  it.each([["an id", "Closes P1.1 of the work"], ["a requirement", "Meets FR-008"], ["a mark", "The part is must-close no more"], ["a model", "Reviewed by Sonnet"], ["the plan's name", "The work of 20261201-feat"]])(
    "has the session word them anew where the reviewer's hold %s",
    async (_what, title) => {
      await reviewed({ title });
      await expect(save(install)).rejects.toThrow("give title and text");
      await expect(save(install, { title, text: "A value is another one." })).rejects.toThrow("word them anew");
      const saved = await save(install, { title: "The export says changed", text: "A caller reads another value." });
      expect(saved.text).toContain("The export says changed");
      expect((await yes(install, saved.keep)).pullRequest).toEqual({ title: "The export says changed", text: "A caller reads another value." });
    },
  );

  it("takes none from the session where the reviewer's serve", async () => {
    await install.review();
    await expect(save(install, { title: "Mine", text: "Mine." })).rejects.toThrow("as the reviewer wrote");
  });

  it("has the session word them where no reviewer wrote", async () => {
    install.plan({ doneWhen: ["false"] });
    await install.review();
    await expect(save(install)).rejects.toThrow("give title and text");
    const result = await answerPage(install, { title: "A value is another one", text: "A caller reads another value." });
    expect(result.message).toBe("A value is another one");
  });
});

describe("a send-back and a returned round", () => {
  it("gives the builder the person's words with the open findings and no mark, and starts the count anew", async () => {
    goesBack(install);
    await install.review();
    const result = await answerPage(install, sendBack);
    const said = result.forTheBuilder.join("\n");
    for (const part of ["The value must stay the letter.", "The export is another string.", "A caller compares it.", '"from":"']) expect(said).toContain(part);
    expect(said).not.toMatch(/must-close|Good|risk/i);
    expect(result.lines).toBeUndefined();
    expect((await install.planOf()).round).toBe(1);
  });

  it("lets the person approve the page of a returned round as it is", async () => {
    goesBack(install);
    await install.review();
    const result = await answerPage(install);
    expect(result.answer).toBe("approve");
  });
});

describe("the page", () => {
  it("says how to answer and counts, and once answered says so", async () => {
    await install.review();
    const before = (await askedPage(install.root, "demo", true))!.page.join("\n");
    expect(before).toContain("review-answer");
    expect(before).toContain("How often the answer differed");
    expect(before).toContain("approve");
    const page = await pageOf(install.root, "demo", true);
    expect(pageHtml(page!.content)).toContain("review-answer");
    await answerPage(install);
    const after = (await askedPage(install.root, "demo", true))!.page.join("\n");
    expect(after).toContain("You approved this on");
    expect(after).toContain("1 agreed");
  });

  it("is printed by a run with the way to answer", async () => {
    const result = await install.review();
    expect(result.lines.join("\n")).toContain("review-answer");
    expect(result.lines.join("\n")).toContain("How often the answer differed");
    expect(PLAN_NAME).toContain("feat");
  });
});
