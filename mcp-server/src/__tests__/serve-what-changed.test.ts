import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The config module reads import.meta and cannot load under the test transform, so the fixture root
// arrives the way the other serve tests point the server at theirs.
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

import { renderDashboard, renderProjectPage } from "../dashboard/templates";
import { buildDashboardModel } from "../dashboard/model";
import { handleRequest, routeForPath } from "../dashboard/server";

const POLICY = "default-src 'none'; style-src 'sha256-abc='; script-src 'none'";

async function writeProject(slug: string): Promise<void> {
  const dir = join(TEST_ROOT, "domains", "it", "projects", slug);
  await mkdir(join(dir, "state", "milestones"), { recursive: true });
  await writeFile(join(dir, "project.md"), `# ${slug}\n\nThe ${slug} project.\n`, "utf-8");
  await writeFile(join(dir, "state", "meta.yaml"), "version: 1\nlastUpdated: x\nactiveMilestones: []\n", "utf-8");
}

async function writePage(slug: string, name: string, title: string, madeAt: string, files = 3): Promise<void> {
  const dir = join(TEST_ROOT, "assistant", "what-changed", slug, name);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "index.html"), `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${POLICY}"></head><body>${title}</body></html>`, "utf-8");
  await writeFile(join(dir, "record.json"), JSON.stringify({ format: 1, madeAt, given: { title }, files: Array.from({ length: files }, () => ({})) }), "utf-8");
}

async function get(path: string) {
  const req = { url: path, method: "GET" } as IncomingMessage;
  const captured = { status: 0, headers: {} as Record<string, string>, body: "" };
  const res = {
    writeHead(status: number, headers: Record<string, string>) {
      captured.status = status;
      captured.headers = headers;
      return this;
    },
    end(body: string) {
      captured.body = body;
    },
  } as unknown as ServerResponse;
  await handleRequest(req, res);
  return captured;
}

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "serve-what-changed-"));
  await writeProject("demo");
  await writeProject("empty");
});
afterEach(async () => {
  await rm(TEST_ROOT, { recursive: true, force: true });
});

describe("what-changed pages in serve", () => {
  it("lists two pages newest first on the project's page and serves one with its policy", async () => {
    await writePage("demo", "older-one", "The older change", "2026-12-01T10:00:00.000Z", 1);
    await writePage("demo", "newer-one", "The newer change", "2026-12-09T10:00:00.000Z", 4);
    const project = await get("/demo.html");
    expect(project.status).toBe(200);
    expect(project.body).toContain("<h2>What changed</h2>");
    expect(project.body.indexOf("The newer change")).toBeLessThan(project.body.indexOf("The older change"));
    expect(project.body).toContain('<a href="/what-changed/demo/newer-one">The newer change</a>');
    expect(project.body).toContain("2026-12-09");
    expect(project.body).toContain("4 files");
    expect(project.body).toContain("1 file<");

    const served = await get("/what-changed/demo/newer-one");
    expect(served.status).toBe(200);
    expect(served.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(served.headers["content-security-policy"]).toBe(POLICY);
    expect(served.body).toContain(`content="${POLICY}"`);
    expect(served.body).toContain("The newer change");
  });

  it("answers 404 for an unknown name and an unknown project", async () => {
    await writePage("demo", "only-one", "One", "2026-12-09T10:00:00.000Z");
    expect((await get("/what-changed/demo/other-one")).status).toBe(404);
    expect((await get("/what-changed/ghost/only-one")).status).toBe(404);
    expect((await get("/what-changed/demo")).status).toBe(404);
  });

  it("reaches no file outside the folder", async () => {
    await writePage("demo", "only-one", "One", "2026-12-09T10:00:00.000Z");
    await writeFile(join(TEST_ROOT, "secret.html"), "secret", "utf-8");
    for (const path of ["/what-changed/demo/..", "/what-changed/../secret", "/what-changed/demo/%2e%2e%2f..%2fsecret", "/what-changed/%2e%2e/only-one", "/what-changed/demo/only-one%2findex.html"]) {
      const response = await get(path);
      expect(response.status).toBe(404);
      expect(response.body).not.toContain("secret");
    }
    expect(routeForPath("/what-changed/demo/..")).toEqual({ kind: "none" });
    expect(routeForPath("/what-changed/demo/Upper")).toEqual({ kind: "none" });
  });

  it("leaves out a record that cannot be read and breaks nothing", async () => {
    await writePage("demo", "good-one", "A good one", "2026-12-09T10:00:00.000Z");
    const broken = join(TEST_ROOT, "assistant", "what-changed", "demo", "broken-one");
    await mkdir(broken, { recursive: true });
    await writeFile(join(broken, "record.json"), "{ not json", "utf-8");
    await mkdir(join(TEST_ROOT, "assistant", "what-changed", "demo", "no-record"), { recursive: true });
    await writePage("demo", "odd-date", "Odd date", "not a date");
    const project = await get("/demo.html");
    expect(project.status).toBe(200);
    expect(project.body).toContain("A good one");
    expect(project.body).not.toContain("broken-one");
    expect(project.body).not.toContain("Odd date");
  });

  it("shows no heading for a project with none", async () => {
    const project = await get("/empty.html");
    expect(project.status).toBe(200);
    expect(project.body).not.toContain("What changed");
  });

  it("shows no list in the static dashboard, which has no route to the pages", async () => {
    await writePage("demo", "only-one", "One", "2026-12-09T10:00:00.000Z");
    const model = await buildDashboardModel();
    expect(model.projects.find((project) => project.slug === "demo")?.whatChanged).toHaveLength(1);
    const pages = renderDashboard(model);
    expect(pages["demo.html"]).not.toContain("What changed");
    expect(renderProjectPage(model.projects[0])).toBeDefined();
  });
});
