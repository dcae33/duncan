import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { find, type FindAnswer } from "../find/find";
import { runMessageHook } from "../find/message";

/** find on the engine's own rules and guides, beside the records of an invented bakery. */

let root: string;
const ENGINE = "engine/9.0.0";
const RULES = `${ENGINE}/domains/it/agent-rules.md`;
const GUIDE = `${ENGINE}/docs/guides/sandbox.md`;
const DECISIONS = "domains/it/projects/bakery-shop/decisions/2026-03-04-shop.md";

const FILES: Record<string, string> = {
  [RULES]: "# Agent rules\n\n## Plan and task conventions\n\n- Run `claim-task` before starting a task.\n- A plan ends where a release does.\n\n## Agent economy\n\nA subagent costs tokens before any work, so small work stays in the main session.\n\n## Heavy jobs\n\nA heavy job such as a build runs alone.\n\n## Ovens\n\nThe example of a cooling oven is used in every playbook.\n",
  [GUIDE]: "# The sandbox\n\n## Where a session may write\n\nA session in the sandbox writes only the workspaces and the scratch folder.\n",
  [DECISIONS]: "# The shop\n\n**Date**: 2026-03-04\n\n## Baking\n\n1. **A cooling oven stays shut** (owner, 2026-03-04). The bread keeps its crust.\n2. **The sandbox for children stands beside the till** (owner, 2026-03-04). Parents see it, and a child may write on its walls.\n",
};

const ask = (question: string): Promise<FindAnswer> => find({ rootDir: root, engineDir: join(root, ENGINE), projectsDir: join(root, "domains/it/projects") }, { question });

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "find-guides-"));
  for (const [path, text] of Object.entries(FILES)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text, "utf-8");
  }
});
afterEach(() => rm(root, { recursive: true, force: true }));

it("gives a text of the engine to a question about other work where its title says what was asked", async () => {
  const guide = join(root, ENGINE, "docs/guides/sourdough.md");
  await writeFile(guide, "# Sourdough starters\n\nA starter is fed with rye each morning.\n");
  expect((await ask("how are sourdough starters fed?")).passages.map((passage) => passage.file)).toContain(`${ENGINE}/docs/guides/sourdough.md`);
});

describe("find gives the engine's rules and guides by section", () => {
  it("answers a question about Duncan's own working with the section of the rules, and names its place", async () => {
    const [first] = (await ask("what does a subagent cost in tokens?")).passages;
    expect(first).toMatchObject({ kind: "rule", file: RULES, heading: expect.stringContaining("Agent economy") });
    expect(first.text).not.toContain("claim-task");
    expect((await ask("when do I run claim-task?")).passages[0]).toMatchObject({ kind: "rule", file: RULES, line: 3 });
  });

  it("takes a question about heavy jobs as one about Duncan's own working", async () => {
    await writeFile(join(root, DECISIONS), `${FILES[DECISIONS]}3. **A heavy job of the bakery is the flour** (owner, 2026-03-04). Two run with it to the oven.\n`, "utf-8");
    const kinds = (await ask("which heavy jobs run alone?")).passages.map(({ kind }) => kind);
    expect(kinds[0]).toBe("rule");
  });

  it("gives a section of a guide", async () => {
    expect((await ask("where may a session in the sandbox write with a hook?")).passages[0]).toMatchObject({ kind: "guide", file: GUIDE, line: 3 });
  });

  it("puts a project's own records first when the question is not about Duncan's working", async () => {
    const kinds = (await ask("does a cooling oven stay shut?")).passages.map(({ kind }) => kind);
    expect(kinds[0]).toBe("decision");
    const sandbox = (await ask("where does the sandbox for children stand?")).passages;
    expect(sandbox[0].kind).toBe("decision");
  });

  it("still says that nothing bears on a question of which a guide only holds a word", async () => {
    expect((await ask("which session does the orchestra of the town rehearse in?")).passages).toEqual([]);
  });

  it("is quiet about them beside a message", async () => {
    const said = await runMessageHook(JSON.stringify({ prompt: "what does a subagent cost in tokens?", session_id: "s" }), { rootDir: root, stateDir: root });
    expect(JSON.parse(said).hookSpecificOutput.additionalContext).toBe("");
  });

  it("works where the engine has neither", async () => {
    await rm(join(root, ENGINE), { recursive: true });
    expect((await ask("when does a cooling oven stay shut?")).passages[0].kind).toBe("decision");
  });
});
