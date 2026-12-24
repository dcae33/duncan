import { existsSync, readdirSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sessionStart } from "./walk-hooks.js";
import { codebaseOf, doTheWork, guideInput, recordsOf, STOPPED_AT, WAIT_HERE } from "./walk-newcomer.js";
import { answerOf, expectPlainRefusal, expectThat, lacksProgram, shown, type Walk, type WalkStep } from "./walk-step.js";

/** What people do wrongly. Right is a plain sentence that says what to do, and the records from before unchanged. */

const projectName = (walk: Walk): string => guideInput(walk, "init").name;

/** Do something wrongly and look at the records before and after it. */
async function keepsRecords(walk: Walk, wrongly: () => Promise<void>): Promise<void> {
  const before = recordsOf(walk);
  await wrongly();
  const after = recordsOf(walk);
  if (after === before) return;
  const lines = new Set(before.split("\n"));
  expectThat(false, `the records changed, now with: ${after.split("\n").filter((line) => !lines.has(line)).slice(0, 12).join(" / ") || "lines twice or lines gone"}`);
}

export const BEFORE_SETUP_STEPS: WalkStep[] = [
  {
    name: "install-init-twice",
    expects: "a second install-init is refused and says that the folder is an install already",
    needs: ["install-init"],
    run: async (walk) => expectPlainRefusal(await walk.engineCommand("install-init", { name: "main", sphere: "main", boundary: "never-leaves" }), "already"),
  },
  {
    name: "command-before-setup",
    expects: "a project before the setup is refused, and the first run named",
    needs: ["install-init"],
    run: async (walk) => expectPlainRefusal(await walk.duncan("init", guideInput(walk, "init")), "/start-here"),
  },
];

export const NAME_STEPS: WalkStep[] = [
  {
    name: "init-twice",
    expects: "a second project of the same name is refused, and the first one kept",
    needs: ["init"],
    run: (walk) => keepsRecords(walk, async () => expectPlainRefusal(await walk.duncan("init", guideInput(walk, "init")), "already exists")),
  },
  {
    name: "project-in-capitals",
    expects: "the project's name in capitals reaches the project, and makes no second folder",
    needs: ["init"],
    uses: ["milestones", "claim-task"],
    run: async (walk) => {
      const project = projectName(walk).toUpperCase();
      const folders = (): string => readdirSync(join(walk.root, "workspaces", "main", "projects")).sort().join(", ");
      const before = folders();
      await walk.duncan("claim-task", { project, milestone: "no-such-plan", taskId: "P1.1" });
      expectThat(folders() === before, `the projects folder now holds ${folders()}`);
      const listed = await walk.duncan("milestones", { project });
      expectThat(answerOf(listed).project === projectName(walk), shown(listed));
    },
  },
  {
    name: "project-with-a-letter-missing",
    expects: "a misspelled project is refused with the nearest name",
    needs: ["init"],
    uses: ["milestones"],
    run: async (walk) => expectPlainRefusal(await walk.duncan("milestones", { project: projectName(walk).slice(0, -1) }), `: ${projectName(walk)}`),
  },
  {
    name: "input-no-json",
    expects: "an input that is no JSON is refused, and says how to give it",
    needs: ["install-init"],
    run: async (walk) => expectPlainRefusal(await walk.duncan("workspaces", "name: main"), "JSON"),
  },
  {
    name: "unknown-command",
    expects: "a misspelled command is refused with the nearest one, and without the whole list",
    needs: ["install-init"],
    run: async (walk) => expectPlainRefusal(await walk.duncan("create-spce", {}), "create-spec"),
  },
  {
    name: "help",
    expects: "the plain word help lists the commands, as --help does",
    needs: ["install-init"],
    run: async (walk) => {
      const result = await walk.duncan("help", {});
      expectThat(result.status === 0 && /^ {2}create-spec /m.test(result.stdout), shown(result));
    },
  },
];

export const BEFORE_THE_CLOSE_STEPS: WalkStep[] = [
  {
    name: "plan-misspelled",
    expects: "the claim of a task in a plan that is not there is refused, and says so",
    needs: ["claim-task"],
    run: (walk) => keepsRecords(walk, async () => expectPlainRefusal(await walk.duncan("claim-task", { ...guideInput(walk, "claim-task"), milestone: "no-such-plan" }), "no-such-plan")),
  },
  {
    name: "task-not-in-plan",
    expects: "the claim of a task the plan does not hold is refused, and names the tasks it holds",
    needs: ["claim-task"],
    run: (walk) => keepsRecords(walk, async () => expectPlainRefusal(await walk.duncan("claim-task", { ...guideInput(walk, "claim-task"), taskId: "P9.1" }), guideInput(walk, "claim-task").taskId)),
  },
  {
    name: "claim-twice",
    expects: "a second claim of the same task changes nothing",
    needs: ["claim-task"],
    run: (walk) => keepsRecords(walk, async () => void answerOf(await walk.duncan("claim-task", guideInput(walk, "claim-task")))),
  },
  {
    name: "close-without-work",
    expects: "a close with the work not done is refused by the task's own proof, and the task stays open",
    needs: ["codebase", "claim-task"],
    run: (walk) =>
      keepsRecords(walk, async () => {
        const result = await walk.duncan("update-status", guideInput(walk, "update-status"));
        expectThat(`${result.stdout}${result.stderr}`.includes("sign-in: 1 failed"), `the proof did not run, ${shown(result)}`);
        expectPlainRefusal(result, "stays open");
      }),
  },
  {
    name: "complete-too-early",
    expects: "the end of a plan with an open task is refused, and names the task",
    needs: ["claim-task"],
    run: (walk) =>
      keepsRecords(walk, async () => {
        const { project, milestone, taskId } = guideInput(walk, "claim-task");
        expectPlainRefusal(await walk.duncan("complete", { project, milestone }), taskId);
      }),
  },
  {
    name: "close-stopped-halfway",
    expects: "a close killed while its proof runs leaves the records as they were",
    needs: ["codebase", "claim-task"],
    run: async (walk) => {
      await doTheWork(walk);
      const folder = codebaseOf(walk);
      await writeFile(join(folder, WAIT_HERE), "", "utf-8");
      const isRunning = (): boolean => existsSync(join(folder, STOPPED_AT));
      try {
        await keepsRecords(walk, async () => {
          // Not through the launcher: on Windows its bash has no tie to what it starts, so only bash would be stopped.
          const stopped = await walk.engineCommand("update-status", guideInput(walk, "update-status"), { killWhen: isRunning });
          expectThat(isRunning(), `the close ended before it could be stopped, ${shown(stopped)}`);
        });
      } finally {
        await rm(join(folder, WAIT_HERE), { force: true });
        await rm(join(folder, STOPPED_AT), { force: true });
      }
    },
  },
];

export const AFTER_THE_END_STEPS: WalkStep[] = [
  {
    name: "close-twice",
    expects: "a second close of a finished task changes nothing",
    needs: ["complete"],
    run: (walk) => keepsRecords(walk, async () => void (await walk.duncan("update-status", guideInput(walk, "update-status")))),
  },
  {
    name: "complete-twice",
    expects: "a second end of a finished plan changes nothing",
    needs: ["complete"],
    run: (walk) =>
      keepsRecords(walk, async () => {
        const { project, milestone } = guideInput(walk, "update-status");
        await walk.duncan("complete", { project, milestone });
      }),
  },
];

/** A machine that lacks a program; the start of a session without Node is among the hooks' steps. */
export const MISSING_PROGRAM_STEPS: WalkStep[] = [
  {
    name: "git-missing",
    expects: "without git a session starts, and the claim of a task works or says that git is missing",
    needs: ["create-plan"],
    lacking: (walk) => (walk.system === "win32" ? "Git Bash, which Duncan needs on Windows, brings a git of its own" : lacksProgram("git")),
    run: async (walk) => {
      const env = { ...walk.environment, PATH: await walk.pathWithout("git") };
      await sessionStart(walk, { env });
      const claimed = await walk.duncan("claim-task", guideInput(walk, "claim-task"), { env });
      if (claimed.status !== 0) expectPlainRefusal(claimed, "git");
    },
  },
  {
    name: "bubblewrap-missing",
    expects: "without bubblewrap the setup says that this is a trial, and why",
    needs: ["install-init"],
    lacking: () => lacksProgram("bwrap"),
    run: async (walk) => {
      const result = await walk.duncan("setup", { action: "status" }, { env: { ...walk.environment, PATH: await walk.pathWithout("bwrap") } });
      const { install } = answerOf(result) as { install?: string };
      expectThat(install?.startsWith("trial") === true && /bubblewrap|bwrap/.test(install), shown(result));
    },
  },
];
