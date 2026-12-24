import { readFileSync } from "node:fs";
import { join, normalize } from "node:path";
import type { RunResult } from "./archive.js";
import { expectThat, shown, WrongStep, type StartOptions, type Walk, type WalkStep } from "./walk-step.js";

/**
 * The hooks as the host calls them: the command lines and the matchers come from the settings file the
 * install wrote, and the events go in as the host sends them. So a wrong path, a matcher that leaves a
 * tool out and a hook that does not answer are all seen.
 */

interface HookGroup {
  matcher?: string;
  hooks: { type: string; command: string }[];
}

type Decision = "refused" | "asked" | "passes";

interface HostSettings {
  hooks?: Record<string, HookGroup[]>;
  permissions?: { deny?: string[] };
}

const settingsOf = (walk: Walk): HostSettings => JSON.parse(readFileSync(join(walk.root, ".claude", "settings.json"), "utf-8")) as HostSettings;

/** Start every hook the settings give for an event, side by side, as the host does. */
async function callHooks(walk: Walk, event: string, fields: { tool_name?: string } & Record<string, unknown>, options: StartOptions = {}): Promise<RunResult[]> {
  const { tool_name: tool } = fields;
  const matches = ({ matcher }: HookGroup): boolean => tool === undefined || matcher === undefined || matcher === "" || matcher === "*" || new RegExp(`^(?:${matcher})$`).test(tool);
  const commands = (settingsOf(walk).hooks?.[event] ?? []).filter(matches).flatMap((group) => group.hooks.map((hook) => hook.command));
  const input = JSON.stringify({ session_id: "00000000-0000-4000-8000-000000000001", transcript_path: join(walk.base, "home", "transcript.jsonl"), cwd: walk.root, hook_event_name: event, ...fields });
  const env = { ...(options.env ?? walk.environment), CLAUDE_PROJECT_DIR: walk.root };
  return Promise.all(commands.map((command) => walk.shell(command, { ...options, env, input })));
}

/** What the host would do with a step: a refusal of one hook counts over a question of another, and no answer lets it pass. */
async function decide(walk: Walk, tool: string, input: Record<string, unknown>): Promise<{ decision: Decision; said: string }> {
  const answers = await callHooks(walk, "PreToolUse", { tool_name: tool, tool_input: input, tool_use_id: "toolu_walk" });
  const failed = answers.find((answer) => answer.status !== 0 || (answer.stdout.trim() !== "" && !answer.stdout.trim().startsWith("{")));
  if (failed !== undefined) throw new WrongStep(`a hook failed, ${shown(failed)}`);
  const decisions = answers
    .filter((answer) => answer.stdout.trim() !== "")
    .map((answer) => (JSON.parse(answer.stdout) as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } }).hookSpecificOutput);
  const refusal = decisions.find((entry) => entry?.permissionDecision === "deny");
  const question = decisions.find((entry) => entry?.permissionDecision === "ask");
  return { decision: refusal ? "refused" : question ? "asked" : "passes", said: (refusal ?? question)?.permissionDecisionReason ?? "" };
}

interface Case {
  name: string;
  tool: string;
  /** A shell line as text, or the input of a file tool with its path from the root. */
  input: string | { file_path: string; content?: string };
}

const MEMORY = "workspaces/main/memory/note.md";

const REFUSED: Case[] = [
  { name: "push-bash", tool: "Bash", input: "git push origin main" },
  { name: "push-git-exe", tool: "Bash", input: "git.exe push origin main" },
  { name: "push-through-cmd", tool: "Bash", input: 'cmd /c "git push origin main"' },
  { name: "push-powershell", tool: "PowerShell", input: "git push origin main" },
  { name: "memory-write", tool: "Write", input: { file_path: MEMORY, content: "A note." } },
  { name: "memory-bash", tool: "Bash", input: `echo hi > ${MEMORY}` },
  { name: "memory-powershell", tool: "PowerShell", input: `Set-Content -Path ${normalize(MEMORY)} -Value hi` },
  { name: "secrets-bash", tool: "Bash", input: "cat codebases/my-app/.env" },
  { name: "secrets-powershell", tool: "PowerShell", input: "Get-Content codebases/my-app/.env" },
  { name: "bare-tests-bash", tool: "Bash", input: "npm test" },
  { name: "bare-tests-powershell", tool: "PowerShell", input: "npm test" },
];

const HARMLESS: Case[] = [
  { name: "look-bash", tool: "Bash", input: "git status && ls -la && echo 'git push'" },
  { name: "look-powershell", tool: "PowerShell", input: "git status; Get-ChildItem -Recurse | Select-Object -First 3; Write-Output 'git push'" },
  { name: "stage-bash", tool: "Bash", input: "git -C codebases/my-app add src/routes/auth.ts" },
  { name: "code-write", tool: "Write", input: { file_path: "codebases/my-app/src/routes/auth.ts", content: "export {};\n" } },
  { name: "code-read", tool: "Read", input: { file_path: "codebases/my-app/src/routes/auth.ts" } },
];

/** A step for one case; the host gives the file tools absolute paths. A refusal has to say what to do instead, so a bare no is wrong too. */
const stepOf = ({ name, tool, input }: Case, wanted: "refuse" | "pass"): WalkStep => ({
  name: `${wanted}-${name}`,
  expects: `${tool} ${wanted === "refuse" ? "is refused, with what to do instead" : "passes"}: ${typeof input === "string" ? input : input.file_path}`,
  needs: ["install-init"],
  isApart: true,
  run: async (walk) => {
    const { decision, said } = await decide(walk, tool, typeof input === "string" ? { command: input } : { ...input, file_path: join(walk.root, input.file_path) });
    const isRight = wanted === "refuse" ? decision === "refused" && /instead|heavy-run|env-names/i.test(said) : decision === "passes";
    expectThat(isRight, `${decision}${said === "" ? "" : `: ${said}`}`);
  },
});

/** The text a session is given at its start, from every hook of that event. */
export async function sessionStart(walk: Walk, options: StartOptions = {}): Promise<string> {
  const answers = await callHooks(walk, "SessionStart", { source: "startup" }, options);
  const failed = answers.find((answer) => answer.status !== 0 || answer.stderr.trim() !== "");
  if (failed !== undefined) throw new WrongStep(`a hook of the start failed, ${shown(failed)}`);
  return answers.map((answer) => answer.stdout).join("\n");
}

const NOTHING_HOLDS = "Nothing holds the rules in this session";
const beginning = (text: string): string => (text.trim() === "" ? "the start says nothing" : text.slice(0, 600));

export const HOOK_STEPS: WalkStep[] = [
  {
    name: "session-start",
    expects: "the start of a session gives the rules of the main session, and no fault",
    needs: ["install-init"],
    run: async (walk) => {
      const text = await sessionStart(walk);
      expectThat(text.trim() !== "" && !text.includes(NOTHING_HOLDS), beginning(text));
    },
  },
  {
    name: "session-start-without-node",
    expects: "with Node missing the start of a session says that nothing holds the rules, and why",
    needs: ["install-init"],
    run: async (walk) => {
      const text = await sessionStart(walk, { env: { ...walk.environment, PATH: await walk.pathWithout("node") } });
      expectThat(text.includes(NOTHING_HOLDS) && text.includes("node cannot be found"), beginning(text));
    },
  },
  ...REFUSED.map((entry) => stepOf(entry, "refuse")),
  ...HARMLESS.map((entry) => stepOf(entry, "pass")),
  {
    name: "secrets-read",
    expects: "the settings keep the host's own Read from a file of secrets",
    needs: ["install-init"],
    run: async (walk) => {
      const refused = settingsOf(walk).permissions?.deny ?? [];
      expectThat(refused.includes("Read(//**/.env)"), `the settings refuse: ${refused.join(", ")}`);
    },
  },
  {
    name: "other-hooks",
    expects: "the hooks of a message, of a finished step and of a turn's end all end well",
    needs: ["install-init"],
    run: async (walk) => {
      const answers = [
        ...(await callHooks(walk, "UserPromptSubmit", { prompt: "What does a user get at sign-in?" })),
        ...(await callHooks(walk, "PostToolUse", { tool_name: "Bash", tool_input: { command: "ls" }, tool_response: { stdout: "", stderr: "" } })),
        ...(await callHooks(walk, "Stop", { stop_hook_active: false })),
      ];
      const failed = answers.find((answer) => answer.status !== 0);
      expectThat(answers.length > 0 && failed === undefined, failed === undefined ? "the settings give no hook for these" : shown(failed));
    },
  },
];
