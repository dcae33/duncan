import { existsSync, readFileSync, readdirSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { answerOf, expectThat, lacksProgram, shown, WrongStep, type Walk, type WalkStep } from "./walk-step.js";

/**
 * The newcomer's way, from the first command to a finished task. The inputs of the workflow are the
 * ones the archive's own guide for a first cycle gives, so an example that does not work is a wrong step.
 */

const GUIDE = join("docs", "getting-started.md");

/** The input the guide gives for a command, as it stands there. */
export function guideInput(walk: Walk, command: string): any {
  const found = new RegExp(`cli\\.js ${command} '([^']*)'`).exec(readFileSync(join(walk.engineDir, GUIDE), "utf-8"));
  if (found === null) throw new WrongStep(`${GUIDE} gives no example of ${command}`);
  return JSON.parse(found[1]);
}

/** While the first file is there the small codebase's test writes the second and waits, so a close can be stopped in the middle. */
export const WAIT_HERE = "wait-here";
export const STOPPED_AT = "stopped-at";

const TEST = `const { existsSync, readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");

const until = Date.now() + 20000;
if (existsSync(join(__dirname, "${WAIT_HERE}"))) writeFileSync(join(__dirname, "${STOPPED_AT}"), "");
while (existsSync(join(__dirname, "${WAIT_HERE}")) && Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);

const source = readFileSync(join(__dirname, "src", "routes", "auth.ts"), "utf-8");
import("data:text/javascript," + encodeURIComponent(source)).then(({ signIn }) => {
  const answer = signIn("ada@example.com", "right");
  const isRight = answer.status === 200 && /^session=/.test(answer.cookie || "");
  console.log(isRight ? "sign-in: 1 passed" : "sign-in: 1 failed, a valid password got no session cookie");
  process.exitCode = isRight ? 0 : 1;
});
`;
const BEFORE = `export const signIn = (email, password) => ({ status: 501 });\n`;
const AFTER = `export const signIn = (email, password) => (password === "right" ? { status: 200, cookie: "session=1" } : { status: 401 });\n`;

export const codebaseOf = (walk: Walk): string => join(walk.root, "codebases", guideInput(walk, "init").name);

/** A small codebase whose one test fails until the work of the guide's task is done. */
export async function writeSmallCodebase(folder: string): Promise<void> {
  await mkdir(join(folder, "src", "routes"), { recursive: true });
  await writeFile(join(folder, "package.json"), `${JSON.stringify({ name: "small-codebase", version: "1.0.0", private: true, scripts: { test: "node test.js" } }, null, 2)}\n`, "utf-8");
  await writeFile(join(folder, "test.js"), TEST, "utf-8");
  await writeFile(join(folder, "src", "routes", "auth.ts"), BEFORE, "utf-8");
}

/** The work of the guide's task. */
export const doTheWork = (walk: Walk): Promise<void> => writeFile(join(codebaseOf(walk), "src", "routes", "auth.ts"), AFTER, "utf-8");

/** The project's records, all its files in one text without the time of the last write. */
export function recordsOf(walk: Walk): string {
  const folder = join(walk.root, "workspaces", "main", "projects", guideInput(walk, "init").name);
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort()
    .map((path) => `${path}\n${readFileSync(path, "utf-8").replace(/^lastUpdated:.*$/gm, "")}`)
    .join("\n");
}

const planFile = (walk: Walk): string => {
  const { project, name } = guideInput(walk, "create-plan");
  const plan = readdirSync(join(walk.root, "workspaces", "main", "projects", project, "plans")).find((file) => file.endsWith(`-${name}.md`));
  if (plan === undefined) throw new WrongStep(`no file of the plan ${name} is in the project's plans folder`);
  return plan;
};

/** A step that is right when a command of the guide ends well. */
const fromGuide = (command: string, expects: string, needs: string[]): WalkStep => ({
  name: command,
  expects,
  needs,
  uses: [command],
  run: async (walk) => void answerOf(await walk.duncan(command, guideInput(walk, command))),
});

/** From the unpacked archive to the first answer of an install that is not set up yet. */
export const INSTALL_STEPS: WalkStep[] = [
  {
    name: "install-init",
    expects: "the folder becomes an install with a workspace and a launcher",
    run: async (walk) => {
      answerOf(await walk.engineCommand("install-init", { name: "main", sphere: "main", boundary: "never-leaves" }));
      expectThat(existsSync(join(walk.root, "duncan")), "no launcher called duncan is in the install");
    },
  },
  {
    name: "workspaces",
    expects: "the command of the engine folder lists the workspace",
    needs: ["install-init"],
    run: async (walk) => {
      const answer = await walk.engineCommand("workspaces", {});
      answerOf(answer);
      expectThat(answer.stdout.includes('"main"'), shown(answer));
    },
  },
  {
    name: "launcher-workspaces",
    expects: "the launcher at the root gives the same command",
    needs: ["install-init"],
    run: async (walk) => void answerOf(await walk.duncan("workspaces", {})),
  },
  {
    name: "start-page",
    expects: "every file of the engine that the start pages and the first skill name is there",
    needs: ["install-init"],
    run: async (walk) => {
      const pages = ["AGENTS.md", "CLAUDE.md", join(".claude", "skills", "start-here", "SKILL.md")];
      const missing = pages.flatMap((page) => {
        if (!existsSync(join(walk.root, page))) return [page];
        const named = readFileSync(join(walk.root, page), "utf-8").match(/engine\/\d[\w./-]*\w/g) ?? [];
        return [...new Set(named)].filter((path) => !existsSync(join(walk.root, path))).map((path) => `${path}, which ${page} names`);
      });
      expectThat(missing.length === 0, `missing: ${missing.join("; ")}`);
    },
  },
];

/** The end of the setup and the first project. */
export const PROJECT_STEPS: WalkStep[] = [
  {
    name: "setup-complete",
    expects: "the end of the setup opens the commands of the workflow",
    needs: ["install-init"],
    run: async (walk) => {
      answerOf(await walk.duncan("setup", { action: "complete" }));
      const status = answerOf(await walk.duncan("setup", { action: "status" }));
      expectThat(status.gated === false, `the setup still holds the commands back: ${JSON.stringify(status)}`);
    },
  },
  fromGuide("init", "the guide's project is made", ["setup-complete"]),
];

/** The project's code, and what is wanted of it. */
export const PLAN_STEPS: WalkStep[] = [
  {
    name: "codebase",
    expects: "the project's code lies in git under codebases/",
    needs: ["init"],
    lacking: () => (lacksProgram("git")),
    run: async (walk) => {
      const folder = codebaseOf(walk);
      await writeSmallCodebase(folder);
      for (const args of [["init", "--quiet"], ["add", "--all"]]) {
        const result = await walk.start("git", args, { cwd: folder });
        expectThat(result.status === 0, shown(result));
      }
    },
  },
  fromGuide("create-spec", "the guide's spec is written", ["init"]),
  fromGuide("create-plan", "the guide's plan of one task is written", ["create-spec"]),
  {
    name: "review-plan",
    expects: "the review of the guide's plan says that it is ready",
    needs: ["create-plan"],
    uses: ["review-plan"],
    run: async (walk) => {
      const review = answerOf(await walk.duncan("review-plan", { project: guideInput(walk, "create-plan").project, plan: planFile(walk) }));
      expectThat(review.ready === true, JSON.stringify(review));
    },
  },
];

export const CLAIM_STEPS: WalkStep[] = [fromGuide("claim-task", "the task is claimed", ["create-plan"])];

/** From the finished work to the end of the plan, and an answer from its records. */
export const CLOSE_STEPS: WalkStep[] = [
  {
    name: "close-with-proof",
    expects: "with the work done the task closes on its own proof",
    needs: ["codebase", "claim-task"],
    uses: ["update-status"],
    run: async (walk) => {
      await doTheWork(walk);
      const input = guideInput(walk, "update-status");
      const result = await walk.duncan("update-status", input);
      expectThat(answerOf(result).status === "done" && `${result.stdout}${result.stderr}`.includes("sign-in: 1 passed"), shown(result));
    },
  },
  {
    name: "complete",
    expects: "the plan ends, with what done means run once more",
    needs: ["close-with-proof"],
    uses: ["complete"],
    run: async (walk) => {
      const { project, milestone } = guideInput(walk, "update-status");
      const result = await walk.duncan("complete", { project, milestone });
      expectThat(answerOf(result).outcome === "completed", shown(result));
    },
  },
  {
    name: "find",
    expects: "a question in plain words is answered from the spec",
    needs: ["create-spec"],
    uses: ["find"],
    run: async (walk) => {
      const { project, specRef } = guideInput(walk, "create-plan");
      const result = await walk.duncan("find", { question: "What does a user get at sign-in?", project });
      const { passages } = answerOf(result) as { passages: { file: string }[] };
      expectThat(passages.some((passage) => passage.file.endsWith(`specs/${specRef}`)), shown(result));
    },
  },
  {
    name: "heavy-run",
    expects: "a test job runs and gives the job's own end",
    needs: ["close-with-proof"],
    uses: ["heavy-run"],
    run: async (walk) => {
      const result = await walk.duncan("heavy-run", { command: ["npm", "test"], cwd: `codebases/${guideInput(walk, "init").name}` });
      expectThat(result.status === 0 && `${result.stdout}${result.stderr}`.includes("sign-in: 1 passed"), shown(result));
    },
  },
  {
    name: "heavy-run-of-a-failing-job",
    expects: "a job gets its arguments whole, and its own exit code comes back",
    needs: ["codebase"],
    uses: ["heavy-run"],
    run: async (walk) => {
      const words = ["two words", 'a "quoted" one', "$HOME", "*"];
      const program = "console.log(JSON.stringify(process.argv.slice(1))); process.exit(3)";
      const result = await walk.duncan("heavy-run", { command: ["node", "-e", program, ...words], cwd: `codebases/${guideInput(walk, "init").name}`, kind: "test" });
      expectThat(result.status === 3 && `${result.stdout}${result.stderr}`.includes(JSON.stringify(words)), shown(result));
    },
  },
];

/** The upkeep commands, and the engine folder unchanged by all of it. */
export const LAST_STEPS: WalkStep[] = [
  ...[
    { name: "gen-init-files", command: "gen-init-files", input: {}, expects: "the start pages are made again" },
    { name: "sync-wrappers", command: "sync-wrappers", input: {}, expects: "the skills' wrappers are made again" },
    { name: "night-shift-run-dry-run", command: "night-shift-run", input: { dryRun: true }, expects: "a night's plan is shown and nothing started" },
  ].map(({ name, command, input, expects }): WalkStep => ({ name, expects, needs: ["install-init"], uses: [command], run: async (walk) => void answerOf(await walk.duncan(command, input)) })),
  {
    name: "engine-verify",
    expects: "the engine folder is the one that was unpacked",
    needs: ["install-init"],
    run: async (walk) => void answerOf(await walk.engineCommand("engine-verify", {})),
  },
];
