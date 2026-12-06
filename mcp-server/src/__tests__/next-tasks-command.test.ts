import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { builtCommand } from "./helpers/built-command";

let TEST_ROOT: string;

jest.mock("../config.js", () => ({
  get config() {
    return {
      rootDir: TEST_ROOT,
      domain: "it",
      projectsDir: join(TEST_ROOT, "domains", "it", "projects"),
      codebasesDir: join(TEST_ROOT, "codebases"),
    };
  },
}));

import { registerGetNextTasksTool } from "../tools/get-next-tasks";

const PROJECT = "orders-api";
const MILESTONE = "release-one";

const PLAN = `# release-one

**Status**: planned

---

- task: P1.1
  name: Finished work
  files: [src/finished.ts]
  owner: backend
  parallel: false
  blockedBy: []
  implements: [FR-001]
  action: Already done.
  verify: npm test
  done: Done.

- task: P1.2
  name: Held back by hand
  files: [src/held.ts]
  owner: backend
  parallel: false
  blockedBy: []
  implements: [FR-001]
  action: Marked blocked.
  verify: npm test
  done: Done.

- task: P1.3
  name: Closed without being run
  files: [src/closed.ts]
  owner: backend
  parallel: false
  blockedBy: []
  implements: [FR-001]
  action: Superseded.
  verify: npm test
  done: Done.

- task: P1.4
  name: Waits on another task
  files: [src/waiting.ts]
  owner: backend
  parallel: false
  blockedBy: [P1.5]
  implements: [FR-002]
  action: Needs the free task first.
  verify: npm test
  done: Done.

- task: P1.5
  name: Free task
  files: [src/api/free.ts]
  owner: backend
  parallel: true
  blockedBy: [P1.1]
  implements: [FR-002]
  action: Can start now.
  verify: npm test
  done: Done.

- task: P1.6
  name: Second free task
  files: [src/web/second.ts]
  owner: frontend
  parallel: true
  blockedBy: []
  implements: [FR-002]
  action: Can start now too.
  verify: npm test
  done: Done.
`;

const PROJECT_MD = `# Orders API

## Context Hints
- \`src/api/**\` -> docs/api.md | confidence: certain | reason: the api notes come first
`;

const STATE = `milestone: ${MILESTONE}
plan: 20261205-release-one.md
tasks:
  P1.1:
    status: done
  P1.2:
    status: blocked
  P1.3:
    status: superseded
  P1.6:
    status: in_progress
`;

function projectDir(): string {
  return join(TEST_ROOT, "domains", "it", "projects", PROJECT);
}

async function writeProject(plan: string): Promise<void> {
  await mkdir(join(projectDir(), "plans"), { recursive: true });
  await mkdir(join(projectDir(), "state", "milestones"), { recursive: true });
  await writeFile(join(projectDir(), "project.md"), PROJECT_MD, "utf-8");
  await writeFile(join(projectDir(), "plans", "20261205-release-one.md"), plan, "utf-8");
  await writeFile(join(projectDir(), "state", "milestones", `${MILESTONE}.yaml`), STATE, "utf-8");
}

async function snapshot(folder: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const entry of await readdir(folder, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files[path] = await readFile(path, "utf-8");
  }
  return files;
}

async function askTool(args: { project: string; milestone: string }): Promise<Record<string, any>> {
  let handler: ((input: typeof args) => Promise<{ content: { text: string }[] }>) | undefined;
  const server = {
    tool: (_name: string, _description: string, _schema: unknown, callback: typeof handler) => {
      handler = callback;
    },
  } as unknown as McpServer;
  registerGetNextTasksTool(server);
  const reply = await handler!(args);
  return JSON.parse(reply.content[0].text);
}

function askCommand(data: Record<string, unknown>) {
  const result = spawnSync("node", [builtCommand(), "next-tasks", JSON.stringify(data)], {
    cwd: tmpdir(),
    env: { ...process.env, DUNCAN_ROOT: TEST_ROOT, NODE_OPTIONS: "" },
    encoding: "utf-8",
    timeout: 60_000,
  });
  return result;
}

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "next-tasks-command-"));
  await mkdir(join(TEST_ROOT, "domains", "it", "projects"), { recursive: true });
});
afterEach(async () => {
  await rm(TEST_ROOT, { recursive: true, force: true });
});

describe("next-tasks gives the answer of the tool get_next_tasks", () => {
  it("holds every field and value for done, blocked, superseded, waiting and free tasks", async () => {
    await writeProject(PLAN);

    const tool = await askTool({ project: PROJECT, milestone: MILESTONE });
    const command = askCommand({ project: PROJECT, milestone: MILESTONE });

    expect(command.status).toBe(0);
    const answer = JSON.parse(command.stdout);
    expect(answer).toEqual(tool);
    expect(answer.totalTasks).toBe(6);
    expect(answer.doneTasks).toBe(1);
    expect(answer.allComplete).toBe(false);
    expect(answer.availableTasks.map((task: { taskId: string }) => task.taskId)).toEqual(["P1.5", "P1.6"]);
    expect(answer.availableTasks[0].contextHints).toHaveLength(1);
    expect(answer.availableTasks[1].contextHints).toEqual([]);
    expect(answer.availableTasks[1].status).toBe("in_progress");
    expect(Object.keys(answer).sort()).toEqual(
      ["allComplete", "availableTasks", "doneTasks", "hints", "milestone", "project", "success", "totalTasks"],
    );
  });

  it("writes nothing", async () => {
    await writeProject(PLAN);
    const before = await snapshot(TEST_ROOT);

    expect(askCommand({ project: PROJECT, milestone: MILESTONE }).status).toBe(0);

    expect(await snapshot(TEST_ROOT)).toEqual(before);
  });

  it("refuses a missing project or milestone with exit 1 like any required field", async () => {
    await writeProject(PLAN);

    const noProject = askCommand({ milestone: MILESTONE });
    const noMilestone = askCommand({ project: PROJECT });

    expect(noProject.status).toBe(1);
    expect(JSON.parse(noProject.stderr).error).toBe("Missing required: project");
    expect(noMilestone.status).toBe(1);
    expect(JSON.parse(noMilestone.stderr).error).toBe("Missing required: milestone");
  });

  describe("each refusal of the tool is a refusal of the command", () => {
    async function expectSameRefusal(milestone: string) {
      const tool = await askTool({ project: PROJECT, milestone });
      const command = askCommand({ project: PROJECT, milestone });

      expect(tool.success).toBe(false);
      expect(command.status).toBe(1);
      expect(command.stdout).toBe("");
      const refusal = JSON.parse(command.stderr);
      expect(refusal.error).toBe(tool.error.message);
      expect(refusal.details.code).toBe(tool.error.code);
      expect(refusal.details.suggestion).toBe(tool.error.suggestion);
      return refusal;
    }

    it("a plan in the old format", async () => {
      await writeProject("# release-one\n\n<task>Do something</task>\n");

      const refusal = await expectSameRefusal(MILESTONE);

      expect(refusal.details.code).toBe("LEGACY_FORMAT");
    });

    it("no plan for the milestone", async () => {
      await writeProject(PLAN);

      const refusal = await expectSameRefusal("unplanned-milestone");

      expect(refusal.error).toContain("Could not find plan file");
    });

    it("a plan with no tasks", async () => {
      await writeProject("# release-one\n\nNothing planned yet.\n");

      const refusal = await expectSameRefusal(MILESTONE);

      expect(refusal.error).toBe("No tasks found in plan file");
    });
  });
});
