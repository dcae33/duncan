import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

jest.mock("../config.js", () => ({
  config: { rootDir: "/nonexistent", domain: "it", projectsDir: "/nonexistent/domains/it/projects", codebasesDir: "/nonexistent/codebases" },
}));

import { find, type FindAnswer } from "../find/find";
import { workspaceContext } from "../workspaces/commands";
import { initWorkspace } from "../workspaces/init";
import { loadInstance } from "../workspaces/instance";

/** Which of several passages holds now, on an invented workshop that mends boats. */

let root: string;
const YARD = "workspaces/work/projects/boat-yard";

async function write(files: Record<string, string>): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, YARD, path)), { recursive: true });
    await writeFile(join(root, YARD, path), text, "utf-8");
  }
}

function ask(question: string, budget?: number): Promise<FindAnswer> {
  const instance = loadInstance(root, "it");
  return find({ rootDir: root, projectsDir: instance.workspaces[0].projectsDir, ...workspaceContext(instance) }, { question, budget });
}

/** A decision file with one numbered decision a line, after eleven others that keep the usual words usual. */
const decided = (...decisions: string[]): string =>
  ["# The yard", "", "**Date**: 2026-01-01", "", "## Decisions", "", ...decisions, "", "## Others", "", ...Array.from({ length: 11 }, (_, at) => `${at + 60}. **Order ${at}** (owner, 2026-01-02). The rope, the paint and the tar of bay ${at} are counted by the crate.`), ""].join("\n");

const numbers = ({ passages }: FindAnswer): string[] => passages.map(({ text }) => text.split(".")[0]);

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "find-replaced-"));
  await initWorkspace(root, { name: "work", sphere: "work", boundary: "never-leaves" });
});
afterEach(() => rm(root, { recursive: true, force: true }));

describe("what holds now comes first", () => {
  it("gives the later of two that contradict each other first and marks the earlier with its place", async () => {
    await write({
      "decisions/yard.md": decided(
        "3. **Hulls are painted blue** (owner, 2026-02-01). Blue paint hides the scratches on a hull, and the hulls dry faster.",
        "9. **Hulls are painted white** (owner, 2026-05-01). Replaces decision 3.",
      ),
    });
    const answer = await ask("which paint do the hulls get?");
    expect(numbers(answer).slice(0, 2)).toEqual(["9", "3"]);
    expect(answer.passages[0].replacedBy).toBeUndefined();
    expect(answer.passages[1].replacedBy).toBe(`${YARD}/decisions/yard.md:8`);
  });

  it("follows a chain of three to the one that holds", async () => {
    await write({
      "decisions/yard.md": decided(
        "3. **The crane is rented** (owner, 2026-02-01). A crane costs less by the day.",
        "7. **The crane is bought** (owner, 2026-03-01). Supersedes decision 3: the crane is needed every week.",
        "12. **The crane is shared with the harbour** (owner, 2026-04-01). This replaces decision 7, since the crane stood idle.",
      ),
    });
    const answer = await ask("is the crane rented or bought?");
    expect(numbers(answer).slice(0, 3)).toEqual(["12", "7", "3"]);
    const holds = `${YARD}/decisions/yard.md:9`;
    expect(answer.passages.map((passage) => passage.replacedBy).slice(0, 3)).toEqual([undefined, holds, holds]);
  });

  it("brings the one that holds when only the replaced one matches", async () => {
    await write({
      "decisions/yard.md": decided(
        "3. **Barnacles are scraped by the apprentice** (owner, 2026-02-01). The apprentice scrapes barnacles on Mondays.",
        "14. **The diver does it under water** (owner, 2026-06-01). Replaces the order of decisions 3 and 61.",
      ),
    });
    const answer = await ask("who scrapes the barnacles?");
    expect(numbers(answer).slice(0, 2)).toEqual(["14", "3"]);
  });

  it("says where a decision was changed only in part, and still gives it", async () => {
    await write({
      "decisions/yard.md": decided(
        "3. **The slipway closes at dusk** (owner, 2026-02-01). The slipway is lit no longer than that, and dogs stay out.",
        "15. **Summer hours** (owner, 2026-06-01). This reverses the part of decision 3 that named the hour.",
      ),
    });
    const [newer, older] = (await ask("when does the slipway close?")).passages;
    expect(newer.text).toContain("Summer hours");
    expect(older.replacedBy).toBe(`${YARD}/decisions/yard.md:8 (in part)`);
  });

  it("reads a replacement across files, and one that the older text says of itself", async () => {
    await write({
      "decisions/2026-02-01-varnish.md": "# Varnish from the chandler\n\n**Date**: 2026-02-01\n\nVarnish comes from the chandler in tins.\n",
      "decisions/2026-07-01-barrel.md": "# By the barrel\n\n**Date**: 2026-07-01\n\nSupersedes `decisions/2026-02-01-varnish.md`. It comes by the barrel.\n",
      "decisions/2026-03-01-sails.md": "# Sails are sewn here\n\n**Date**: 2026-03-01\n**Status**: superseded by `2026-08-01-loft.md`\n\nSails are sewn on the upper floor.\n",
      "decisions/2026-08-01-loft.md": "# The loft\n\n**Date**: 2026-08-01\n\nA sailmaker in the next town takes the work.\n",
    });
    const varnish = (await ask("where does the varnish come from?")).passages;
    expect(varnish.map(({ file }) => file.split("/").pop())).toEqual(["2026-07-01-barrel.md", "2026-02-01-varnish.md"]);
    const sails = (await ask("where are sails sewn?")).passages;
    expect(sails.map(({ file }) => file.split("/").pop())).toEqual(["2026-08-01-loft.md", "2026-03-01-sails.md"]);
    expect(sails[1].replacedBy).toBe(`${YARD}/decisions/2026-08-01-loft.md:1`);
  });

  it("marks a decision that says of itself that it no longer holds", async () => {
    await write({ "decisions/2026-02-01-tar.md": "# Tar on Fridays\n\n**Date**: 2026-02-01\n\nTar is boiled on Fridays.\n\nThis decision no longer holds.\n" });
    expect((await ask("when is tar boiled?")).passages[0].replacedBy).toBe("nothing named; its own text says that it no longer holds");
  });

  it("puts a later decision first that says of the thing asked for that it no longer holds", async () => {
    await write({
      "decisions/yard.md": decided(
        "3. **The regatta is on 9 May 2026** (owner, 2026-02-01). Every regatta boat is dry by 9 May 2026.",
        "18. **The harbour is dredged first** (owner, 2026-04-01). The dredger comes in spring, and the regatta of 2026-05-09 no longer holds.",
      ),
    });
    expect(numbers(await ask("when is the regatta of 9 May 2026?")).slice(0, 2)).toEqual(["18", "3"]);
  });

  it.each([
    "As decision 3 says, the keel is checked twice.",
    "Decision 3 stands, and nothing replaces it.",
    "The lamp replaces the candle; see decision 3.",
    "It does not replace decision 3.",
  ])("lets a newer record that only mentions a number replace nothing: %s", async (mention) => {
    await write({ "decisions/yard.md": decided("3. **Keels are checked with a hammer** (owner, 2026-02-01). A keel that rings is sound.", `16. **Lamps** (owner, 2026-07-01). ${mention}`) });
    const answer = await ask("how are keels checked with a hammer?");
    expect(answer.passages[0].text).toContain("Keels are checked");
    expect(answer.passages.every((passage) => passage.replacedBy === undefined)).toBe(true);
  });

  it("never lets an earlier decision replace a later one, nor a note replace a decision", async () => {
    await write({
      "decisions/yard.md": decided("3. **Anchors are cast** (owner, 2026-02-01). Replaces decision 20.", "20. **Anchors are forged** (owner, 2026-08-01). A forged anchor holds."),
      "state/notes/anchors.md": "# Anchors\n\n## Talk of 2026-09-01\n\nReplaces decision 20: anchors by post.\n",
    });
    const answer = await ask("are anchors forged?");
    expect(answer.passages[0].text).toContain("Anchors are forged");
    expect(answer.passages[0].replacedBy).toBeUndefined();
  });

  it("leaves the replaced one out when the budget is short", async () => {
    await write({
      "decisions/yard.md": decided(
        `3. **Hulls are painted blue** (owner, 2026-02-01). ${"Blue hides the scratches on a hull. ".repeat(20)}`,
        `9. **Hulls are painted white** (owner, 2026-05-01). Replaces decision 3. ${"White hulls stay cool in the sun. ".repeat(20)}`,
      ),
    });
    expect(numbers(await ask("which paint do the hulls get?", 420))).toEqual(["9"]);
  });
});

describe("passages that bear about equally", () => {
  const SAME = "Masts are stored in the long shed under canvas.";

  it("puts a decision before a spec, a note and a summary", async () => {
    await write({
      "state/notes/masts.md": `# Masts\n\n## Talk\n\n${SAME}\n`,
      "specs/masts.md": `# Masts\n\n## Talk\n\n${SAME}\n`,
      "summary.md": `# Masts\n\n## Talk\n\n${SAME}\n`,
      "decisions/masts.md": `# Masts\n\n## Talk\n\n${SAME}\n`,
    });
    expect((await ask("where are masts stored under canvas?")).passages[0].kind).toBe("decision");
  });

  it("puts the newer before the older", async () => {
    await write({
      "decisions/2026-02-01-masts.md": `# Masts\n\n**Date**: 2026-02-01\n\n${SAME}\n`,
      "decisions/2026-06-01-masts.md": `# Masts\n\n**Date**: 2026-06-01\n\n${SAME} Now also in the short shed.\n`,
    });
    expect((await ask("where are masts stored under canvas?")).passages.map(({ date }) => date)).toEqual(["2026-06-01", "2026-02-01"]);
  });
});
