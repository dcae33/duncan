import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { MESSAGE_LIMIT, runMessageHook } from "../find/message";
import { initWorkspace } from "../workspaces/init";
import { hasBuild, installEngineFolder } from "./helpers/hook-fixture";

// init -> utils/files -> config (import.meta); mock config so the suite loads.
jest.mock("../config.js", () => ({ config: {} }));

/** What a message of the person's brings from the records, on an invented bakery. */

let root: string;
let stateDir: string;
const SHOP = "workspaces/work/projects/bakery-shop";
const TELLER = "Payment is taken at the counter";

const FILES: Record<string, string> = {
  [`${SHOP}/project.md`]: "# bakery-shop\n\n## Vision\n\nPeople order bread before eight.\n",
  [`${SHOP}/decisions/2026-03-04-shop.md`]: [
    "# The shop",
    "",
    "**Date**: 2026-03-04",
    "",
    "## Money",
    "",
    `1. **${TELLER}** (owner, 2026-03-04). Nobody pays in the web shop, because the card fees eat the margin. ${"The till is counted each evening. ".repeat(40)}`,
    "2. **Vouchers are printed on yellow paper** (owner, 2026-03-05). A yellow voucher is seen at once.",
    "3. **Refunds are paid at the counter in coins** (owner, 2026-03-06). Coins are always there for refunds.",
    "",
  ].join("\n"),
  [`${SHOP}/knowledge/oven-heat.md`]: "---\ntopic: oven-heat\ntitle: Oven heat\naliases: []\nsources: {}\nverified: {}\n---\n\n# Oven heat\n\n## Current truth\n\n- The oven heat is read by the baker from the dial.\n",
};

async function install(at: string): Promise<void> {
  await initWorkspace(at, { name: "work", sphere: "work", boundary: "never-leaves" });
  for (const [path, text] of Object.entries(FILES)) {
    await mkdir(dirname(join(at, path)), { recursive: true });
    await writeFile(join(at, path), text, "utf-8");
  }
}

const input = (prompt: unknown, session = "s1"): string => JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: session, prompt });
const said = (output: string): string => (JSON.parse(output) as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput.additionalContext;
const ask = async (prompt: unknown, session?: string): Promise<string> => said(await runMessageHook(input(prompt, session), { rootDir: root, stateDir }));

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "find-message-"));
  stateDir = await mkdtemp(join(tmpdir(), "find-message-state-"));
  await install(root);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
});

describe("a message brings what bears on it", () => {
  it("gives a question the passage that answers it, with its place, kind, date and workspace, within the limit", async () => {
    const text = await ask("Is payment taken at the counter or in the web shop?");
    expect(text).toContain(TELLER);
    expect(text).toContain(`${SHOP}/decisions/2026-03-04-shop.md:7 (decision, 2026-03-04, work, never-leaves)`);
    expect(text.length).toBeLessThanOrEqual(MESSAGE_LIMIT);
    expect(text.split("\n").filter((line) => line.startsWith("- ")).length).toBeLessThanOrEqual(2);
  });

  it("gives nothing for a question that only shares an everyday word with the records", async () => {
    expect(await ask("Could you write a poem about the counter of a railway museum in winter?")).toBe("");
  });

  it("gives nothing for a remark that asks nothing and names no project or topic", async () => {
    expect(await ask("Yellow vouchers, printed on paper.")).toBe("");
    expect(await ask("ok, go on")).toBe("");
  });

  it("looks for a message that names a project or a topic, without a question in it", async () => {
    expect(await ask("bakery shop: yellow vouchers printed on paper")).toContain("Vouchers are printed on yellow paper");
    expect(await ask("Look at the oven heat on the dial.")).toContain("read by the baker");
  });

  it("gives no record of work done or under way, which find still gives", async () => {
    await mkdir(join(root, SHOP, "state/notes"), { recursive: true });
    await writeFile(join(root, SHOP, "state/notes/scanner.md"), "# Scanner\n\n## Scanner trial\n\nThe scanner misreads wet bags.\n", "utf-8");
    expect(await ask("Which bags does the scanner misread?")).toBe("");
  });

  it("reads the question out of a long message", async () => {
    const long = `${"Yesterday was a long day with many guests and the rain never stopped. ".repeat(20)}\n\nAre vouchers printed on yellow paper?\n`;
    expect(await ask(long)).toContain("Vouchers are printed on yellow paper");
  });
});

describe("sure rather than often", () => {
  const add = async (path: string, text: string): Promise<void> => {
    await mkdir(dirname(join(root, SHOP, path)), { recursive: true });
    await writeFile(join(root, SHOP, path), text, "utf-8");
  };
  const decisions = (...texts: string[]): string => ["# Rules of the house", "", "**Date**: 2026-05-01", "", ...texts.map((text, index) => `${index + 1}. ${text}`), ""].join("\n");

  it.each(["did the build pass?", "do the tests pass now?", "why did the test fail?", "how long will the build take?", "is everything committed?"])("is silent for a question about the work in hand: %s", async (question) => {
    await add("decisions/2026-05-01-house.md", decisions("**The build passes when every test passes, and a test may not fail long** (owner). Everything is committed after it."));
    expect(await ask(question)).toBe("");
  });

  it("answers a question about what is allowed in that same work", async () => {
    await add("decisions/2026-05-01-house.md", decisions("**The owner approves each commit** (owner). Nobody else does."));
    expect(await ask("who has to approve a commit?")).toContain("The owner approves each commit");
  });

  it.each(["can you show me the yellow vouchers on paper?", "did you print the yellow vouchers?", "what does this yellow voucher paper mean?"])("is silent for what is asked of the assistant or points into the conversation: %s", async (question) => {
    expect(await ask(question)).toBe("");
  });

  it("gives no spec, which says what was to be built", async () => {
    await add("specs/ovens.md", "# Ovens\n\n## Oven alarm\n\nThe oven alarm rings in the cellar.\n");
    expect(await ask("where does the oven alarm ring?")).toBe("");
  });

  it("is silent when the title holds only the lesser part of what was asked", async () => {
    await add("decisions/2026-05-01-house.md", decisions("**The cellar is painted white** (owner). The flour delivery comes by the ramp on Tuesday."));
    expect(await ask("when does the flour delivery come to the cellar?")).toBe("");
  });

  it("is silent when another passage bears on the question about as much and is not sure itself", async () => {
    const sure = "**Flour delivery by the ramp** (owner). The flour comes on the ramp.";
    await add("decisions/2026-05-01-house.md", decisions(sure));
    expect(await ask("where is the flour delivery ramp?")).toContain("by the ramp");
    await add("decisions/2026-05-02-gate.md", decisions("**The gate on market days** (owner). The flour delivery uses the ramp; the ramp is for the flour delivery, and no other delivery of flour takes the ramp."));
    expect(await ask("where is the flour delivery ramp?")).toBe("");
  });

  it("counts a short name with a capital or a digit as a word of the question", async () => {
    await add("decisions/2026-05-01-house.md", decisions("**The Pi stands in the cellar** (owner). It keeps the temperature.", "**The cellar has a lock** (owner). The key is with the baker."));
    expect(await ask("is the Pi in the cellar?")).toContain("The Pi stands in the cellar");
  });
});

describe("silence", () => {
  const QUESTION = "Is payment taken at the counter?";
  it.each([
    ["the notice of a finished job", `<task-notification>\n<summary>${QUESTION}</summary>\n</task-notification>`],
    ["a notice in words", `[SYSTEM NOTIFICATION - NOT USER INPUT]\n${QUESTION}`],
    ["an answer to a permission", `The user approved the step. ${QUESTION}`],
    ["a command of the host", `/ask ${QUESTION}`],
    ["a shell line", `!echo "${QUESTION}"`],
    ["the output of a command", `<local-command-stdout>${QUESTION}</local-command-stdout>`],
    ["a message of another session", `Another Claude session sent a message: ${QUESTION}`],
    ["a conversation taken up after a compaction", `This session is being continued from a previous conversation. ${QUESTION}`],
    ["a question inside pasted text", `Thanks.\n<pasted_content>${QUESTION}</pasted_content>`],
    ["an empty message", "  "],
    ["a message that is no text", { text: QUESTION }],
  ])("for %s", async (_what, prompt) => {
    expect(await ask(prompt)).toBe("");
  });

  it.each(["", "not json", "null", "[1]", "{}"])("for an input it cannot read: %j", async (raw) => {
    expect(said(await runMessageHook(raw, { rootDir: root, stateDir }))).toBe("");
  });

  it("where there are no records, or an instance it cannot read", async () => {
    const bare = await mkdtemp(join(tmpdir(), "find-message-bare-"));
    expect(said(await runMessageHook(input(QUESTION), { rootDir: bare, stateDir }))).toBe("");
    await writeFile(join(bare, "instance.yaml"), "workspaces: [", "utf-8");
    expect(said(await runMessageHook(input(QUESTION), { rootDir: bare, stateDir }))).toBe("");
    await rm(bare, { recursive: true, force: true });
  });
});

describe("once in a conversation", () => {
  const QUESTION = "Are vouchers printed on yellow paper?";

  it("does not give a passage again, but gives it to another conversation", async () => {
    expect(await ask(QUESTION)).toContain("yellow voucher");
    expect(await ask(QUESTION)).toBe("");
    expect(await ask(QUESTION, "s2")).toContain("yellow voucher");
  });

  it("gives it again after a compaction, of which the start of the session tells", async () => {
    const { forgetSaid } = await import("../rules/moments");
    expect(await ask(QUESTION)).not.toBe("");
    expect(await ask(QUESTION, "s2")).not.toBe("");
    forgetSaid("s1", stateDir);
    expect(await ask(QUESTION)).toContain("yellow voucher");
    expect(await ask(QUESTION, "s2")).toBe("");
  });

  it("writes nothing into the records", async () => {
    const before = readdirSync(root, { recursive: true }).length;
    await ask(QUESTION);
    expect(readdirSync(root, { recursive: true })).toHaveLength(before);
  });
});

(hasBuild ? describe : describe.skip)("through the hook files an install names", () => {
  const run = (hooks: string, hook: string, text: string, state: string) =>
    spawnSync("bash", [join(hooks, hook)], { input: text, encoding: "utf-8", cwd: root, env: { ...process.env, CLAUDE_PROJECT_DIR: root, TMPDIR: state } });

  it("gives a passage, is silent the second time, and gives it again after the start that follows a compaction", () => {
    const hooks = installEngineFolder(root);
    const question = input("Are vouchers printed on yellow paper?");
    const first = run(hooks, "recall-graph.sh", question, stateDir);
    expect({ status: first.status, stderr: first.stderr }).toEqual({ status: 0, stderr: "" });
    expect(said(first.stdout)).toContain("yellow voucher");
    expect(said(run(hooks, "recall-graph.sh", question, stateDir).stdout)).toBe("");
    const start = (source: string): string => JSON.stringify({ hook_event_name: "SessionStart", session_id: "s1", source, cwd: root });
    run(hooks, "load-memory.sh", start("startup"), stateDir);
    expect(said(run(hooks, "recall-graph.sh", question, stateDir).stdout)).toBe("");
    run(hooks, "load-memory.sh", start("compact"), stateDir);
    expect(said(run(hooks, "recall-graph.sh", question, stateDir).stdout)).toContain("yellow voucher");
    expect(existsSync(join(root, "assistant", "graph"))).toBe(false);
  });
});
