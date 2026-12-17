import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readEvents } from "../rules/events";
import { readSlips } from "../rules/slips";
import { hasBuild, installEngineFolder, installHooks } from "./helpers/hook-fixture";
import { at, message, prompt, text, usage, writeLines } from "./helpers/claude-transcript";

/** The look at a turn's end, started as the host starts it: bash on the adapter, the input on standard input. */

const mcpRoot = join(__dirname, "..", "..");
const treeRoot = join(mcpRoot, "..");
const S = { sessionId: "session-1" };
const ruleFile = (check: string): string => `---\nname: plain-messages\nrule: A message holds no dash of that kind.\nlevel: checked\ncheck: ${check}\nacts: refuse\ninstead: Use a comma.\ngiven-by: operator\ngiven-on: 2026-12-16\n---\n\nWhy.\n`;
const ON_MESSAGES = ruleFile('{ kind: text, conversation: true, signs: ["—"] }');

let root: string;
let hooks: string;
let transcript: string;

function runHook(script = join(hooks, "rules-turn.sh"), environment: NodeJS.ProcessEnv = {}, input?: string) {
  const given = input ?? JSON.stringify({ hook_event_name: "Stop", session_id: "session-1", transcript_path: transcript, cwd: root, stop_hook_active: false });
  return spawnSync("bash", [script], { input: given, encoding: "utf-8", env: { ...process.env, CLAUDE_PROJECT_DIR: root, ...environment } });
}
const isQuiet = (ran: ReturnType<typeof runHook>): void => expect([ran.status, ran.stdout, ran.stderr]).toEqual([0, "", ""]);
const broken = (): string[] => readEvents(root).events.map((event) => `${event.kind} ${event.rule}`);
const turnSays = (value: string): Promise<string> => writeLines(transcript, [prompt(S, at(0)), ...message(S, at(1), "m1", usage(1, 0, 0, 1), [text(value)])]);

/** A workspace of the instance with this rule file. */
function putRule(folder: string, content: string): void {
  writeFileSync(join(root, "instance.yaml"), `version: 1\ndefault: home\nworkspaces:\n  - name: home\n    path: ${folder}\n`);
  mkdirSync(join(root, folder, "memory", "rules"), { recursive: true });
  writeFileSync(join(root, folder, "memory", "rules", "plain-messages.md"), content);
}

(hasBuild ? describe : describe.skip)("the look at a turn's end, started as the host starts it", () => {
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "rules-turn-hook-"));
    hooks = installEngineFolder(root);
    transcript = join(root, "records", "session-1.jsonl");
    putRule("workspaces/home", ON_MESSAGES);
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("records a slip without a word, and nothing of a clean turn", async () => {
    await turnSays("It works.");
    isQuiet(runHook());
    expect(broken()).toEqual([]);
    await turnSays("It works — mostly.");
    isQuiet(runHook());
    expect(broken()).toEqual(["broken plain-messages"]);
    expect(readSlips(root, "session-1")?.slips).toHaveLength(1);
  });

  it("finds the rule of a workspace that lies elsewhere than its usual folder", async () => {
    rmSync(join(root, "workspaces"), { recursive: true });
    putRule("spheres/home", ON_MESSAGES);
    await turnSays("It works — mostly.");
    isQuiet(runHook());
    expect(broken()).toEqual(["broken plain-messages"]);
  });

  it("does not start node where no rule file names the conversation", async () => {
    // The word in a rule's reason is none, as the shipped rule on writing has it.
    putRule("workspaces/home", `${ruleFile('{ kind: text, files: ["*.md"], signs: ["—"] }')}\nNot looked at: the conversation.\n`);
    cpSync(join(treeRoot, "domains", "it", "rules"), join(hooks, "..", "..", "domains", "it", "rules"), { recursive: true });
    await turnSays("It works — mostly.");
    const called = join(root, "called");
    const programs = join(root, "programs");
    mkdirSync(programs);
    writeFileSync(join(programs, "node"), `#!/bin/sh\ntouch "${called}"\n`, { mode: 0o755 });
    const seen = (): number | null => spawnSync("test", ["-e", called]).status;
    isQuiet(runHook(undefined, { PATH: `${programs}:${process.env.PATH}` }));
    expect(seen()).toBe(1);
    putRule("workspaces/home", ON_MESSAGES);
    isQuiet(runHook(undefined, { PATH: `${programs}:${process.env.PATH}` }));
    expect(seen()).toBe(0);
  });

  it("lets the turn end on input it cannot read", () => {
    for (const input of ["", "not json", "[]", "null"]) isQuiet(runHook(undefined, {}, input));
    expect(broken()).toEqual([]);
  });

  it("lets the turn end with no node, no build and no entry", async () => {
    await turnSays("It works — mostly.");
    const programs = join(root, "programs");
    mkdirSync(programs);
    for (const program of ["bash", "dirname", "sed", "grep"]) symlinkSync(spawnSync("which", [program], { encoding: "utf-8" }).stdout.trim(), join(programs, program));
    isQuiet(runHook(undefined, { PATH: programs }));
    const unbuilt = join(root, "unbuilt");
    const unbuiltHooks = installHooks(unbuilt);
    isQuiet(runHook(join(unbuiltHooks, "rules-turn.sh")));
    mkdirSync(join(unbuilt, "mcp-server"), { recursive: true });
    symlinkSync(join(mcpRoot, "dist-hooks"), join(unbuilt, "mcp-server", "dist-hooks"));
    isQuiet(runHook(join(unbuiltHooks, "rules-turn.sh")));
  });
});
