import { mkdtemp, rm, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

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

import { startServer, type ServeHandle } from "../dashboard/server";

function projDir(slug: string): string {
  return join(TEST_ROOT, "domains", "it", "projects", slug);
}

async function seedProject(): Promise<void> {
  const dir = projDir("demo");
  await mkdir(join(dir, "state", "milestones"), { recursive: true });
  await mkdir(join(dir, "plans"), { recursive: true });
  await writeFile(join(dir, "project.md"), "# demo\n\nA project.\n", "utf-8");
  await writeFile(
    join(dir, "plans", "20260101-m1.md"),
    "# m1\n\n## Spec\nspecs/x.md\n\n- task: P1.1\n  name: a\n  files: [x]\n  owner: lead\n  parallel: false\n  blockedBy: []\n  implements: [FR-001]\n  action: do\n  verify: npm test\n  done: ok\n",
    "utf-8",
  );
  await writeFile(join(dir, "state", "meta.yaml"), "version: 2\nlastUpdated: x\nactiveMilestones: []\n", "utf-8");
}

let handle: ServeHandle;
const post = (command: string, body: unknown) =>
  fetch(`http://127.0.0.1:${handle.port}/api/${command}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "serve-writes-"));
  await seedProject();
  handle = await startServer(0);
});
afterEach(async () => {
  await handle.close();
  await rm(TEST_ROOT, { recursive: true, force: true });
});

describe("validated-write endpoints", () => {
  it("claims a task through the same core as the CLI and writes state", async () => {
    const res = await post("claim-task", { project: "demo", milestone: "m1", taskId: "P1.1", plan: "20260101-m1.md" });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ taskId: "P1.1", status: "in_progress" });

    const state = await readFile(join(projDir("demo"), "state", "milestones", "m1.yaml"), "utf-8");
    expect(state).toContain("in_progress");
  });

  it("updates status through the endpoint", async () => {
    await post("claim-task", { project: "demo", milestone: "m1", taskId: "P1.1", plan: "20260101-m1.md" });
    const res = await post("update-status", { project: "demo", milestone: "m1", taskId: "P1.1", status: "done" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ taskId: "P1.1", status: "done" });
  });

  it("returns the command-layer error (400) on invalid input", async () => {
    const res = await post("update-status", { project: "demo", milestone: "m1", taskId: "P1.1", status: "wat", plan: "20260101-m1.md" });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/Invalid status/);
  });

  it("400s a missing-fields claim with the command error", async () => {
    const res = await post("claim-task", { project: "demo" });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/Missing required/);
  });

  it("404s an unknown write command", async () => {
    const res = await post("delete-everything", {});
    expect(res.status).toBe(404);
  });

  it("405s a GET on a write endpoint", async () => {
    const res = await fetch(`http://127.0.0.1:${handle.port}/api/claim-task`);
    expect(res.status).toBe(405);
  });
});
