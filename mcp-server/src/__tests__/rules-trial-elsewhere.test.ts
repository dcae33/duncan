import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Rule } from "../rules/record";
import { countAskedSigns, trialText, tryRule, type TrialOptions } from "../rules/trial";
import { bash, message, sessionPath, toolUse, usage, writeLines } from "./helpers/claude-transcript";

/** A rule tried where the install has no session of its own yet. */

const NOW = new Date("2026-12-16T12:00:00.000Z");
const RECENT = "2026-12-15T09:00:00.000Z";
const LONG_AGO = "2026-08-01T09:00:00.000Z";
const RULE: Rule = { name: "tried", rule: "The line of the rule.", level: "checked", acts: "refuse", check: { kind: "command", program: "git", subcommands: ["push"] }, letsThrough: [], givenBy: "operator", givenOn: "2026-12-16", reason: "Why." };

let root: string;
let records: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "trial-elsewhere-"));
  records = await mkdtemp(join(tmpdir(), "trial-elsewhere-records-"));
});
afterEach(async () => {
  for (const folder of [root, records]) await rm(folder, { recursive: true, force: true });
});

const block = (id: string, command: string, tool = "Bash") => (tool === "Bash" ? bash(id, command) : toolUse(id, tool, { command }));

async function session(id: string, folder: string, command: string, at = RECENT, tool = "Bash"): Promise<void> {
  await writeLines(sessionPath(records, folder.replace(/[^A-Za-z0-9]/g, "-"), id), message({ sessionId: id, cwd: folder }, at, `m-${id}`, usage(1, 0, 0, 1), [block(`t-${id}`, command, tool)]));
}
const options = (): TrialOptions => ({ rootDir: root, engineDir: root, transcriptRoot: records, now: NOW, environment: {} });
const words = async (rule: Rule = RULE): Promise<string> => trialText(await tryRule(rule, options()));

it("is tried on the sessions of the machine's other folders, and the text says so in place of the usual sentence", async () => {
  await session("one", "/work/orders", "git push origin main");
  await session("two", "/work/billing", "git status");
  const text = await words();
  expect(text.split("\n")[0]).toBe("This install has no session of its own from the past 4 weeks, so it was tried on the sessions of this machine's other folders, since 2026-11-18: 2 sessions, 2 steps, reads and prompts counted.");
  expect(text).toContain("It would have refused 1 step, in 1 session");
  expect(text).not.toContain("Tried on this machine's sessions");
});

it("counts a folder whose name only begins like the install's as another", async () => {
  await session("near", `${root}-other`, "git push");
  expect(await words()).toMatch(/^This install has no session of its own/);
});

it("reads only the install's own where there is one", async () => {
  await session("own", join(root, "codebases", "api"), "git status");
  await session("other", "/work/orders", "git push origin main");
  const text = await words();
  expect(text.split("\n")[0]).toBe("Tried on this machine's sessions of the past 4 weeks, since 2026-11-18: 1 session, 1 step, reads and prompts counted.");
  expect(text).toContain("It would have refused 0 steps.");
});

it("says that none is recorded where there is none at all", async () => {
  expect(await words()).toBe("Not tried on past sessions: no session of the past 4 weeks is recorded here.");
});

it("compares a changed rule on the same sessions, and keeps nothing of them", async () => {
  await session("one", "/work/orders", "git push --force");
  const text = trialText(await tryRule({ before: RULE, after: { ...RULE, check: { kind: "command", program: "git", subcommands: ["push"], options: ["--force"] } } }, options()));
  expect(text).toMatch(/^This install has no session of its own[^]*As the rule is now:[^]*As it would be:/);
  expect(await readdir(root)).toEqual([]);
});

it("counts a PowerShell step of a past session as a Bash step", async () => {
  await session("own", root, "if ($ready) { git.exe push }", RECENT, "PowerShell");
  expect(await words()).toContain("It would have refused 1 step, in 1 session");
});

it("leaves the counting of signs with the install's own sessions", async () => {
  await session("one", "/work/orders", "git push");
  await session("old", "/work/orders-old", "git push", LONG_AGO);
  expect(await countAskedSigns({ words: ["whilst"] }, options())).toMatchObject({ person: { messages: 0 }, agent: { messages: 0 } });
});
