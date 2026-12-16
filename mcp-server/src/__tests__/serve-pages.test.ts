import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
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

import { startServer, routeForPath, type ServeHandle } from "../dashboard/server";

function projDir(slug: string): string {
  return join(TEST_ROOT, "domains", "it", "projects", slug);
}

async function writeProject(slug: string): Promise<void> {
  const dir = projDir(slug);
  await mkdir(join(dir, "state", "milestones"), { recursive: true });
  await writeFile(join(dir, "project.md"), `# ${slug}\n\nThe ${slug} project.\n`, "utf-8");
  await writeFile(join(dir, "state", "meta.yaml"), "version: 1\nlastUpdated: x\nactiveMilestones: []\n", "utf-8");
}

let handle: ServeHandle;

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "serve-pages-"));
  await writeProject("alpha");
  await writeProject("beta");
  // The desk sessions are looked for in a folder of the test's own, never in this machine's home.
  handle = await startServer(0, { vendorFolder: join(TEST_ROOT, "vendor") }); // ephemeral port
});
afterEach(async () => {
  await handle.close();
  await rm(TEST_ROOT, { recursive: true, force: true });
});

describe("routeForPath", () => {
  it("maps the portfolio and project paths, rejecting others", () => {
    expect(routeForPath("/")).toEqual({ kind: "portfolio" });
    expect(routeForPath("/index.html")).toEqual({ kind: "portfolio" });
    expect(routeForPath("/alpha.html")).toEqual({ kind: "project", slug: "alpha" });
    expect(routeForPath("/rules")).toEqual({ kind: "rules" });
    expect(routeForPath("/rules/deep")).toEqual({ kind: "none" });
    expect(routeForPath("/nope/deep")).toEqual({ kind: "none" });
  });
});

describe("the companion server", () => {
  const base = () => `http://127.0.0.1:${handle.port}`;

  it("serves the portfolio at /", async () => {
    const res = await fetch(base() + "/");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("Portfolio");
    expect(html).toContain('<a href="/rules">');
    expect(html).toContain("<h1>Sessions</h1>");
    expect(html).toContain("alpha.html");
    expect(html).toContain("beta.html");
    expect(html).not.toMatch(/https?:\/\/(?!127\.0\.0\.1)/); // self-contained (no external hosts)
  });

  it("serves a project page routed by slug", async () => {
    const res = await fetch(base() + "/alpha.html");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("The alpha project.");
  });

  it("404s an unknown project slug", async () => {
    const res = await fetch(base() + "/ghost.html");
    expect(res.status).toBe(404);
  });

  it("binds localhost only", () => {
    const address = handle.server.address();
    expect(typeof address === "object" && address && address.address).toBe("127.0.0.1");
  });
});
