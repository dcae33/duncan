import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdir, readdir, writeFile } from "node:fs/promises";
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

import { handleRequest, routeForPath } from "../dashboard/server";
import * as driftModule from "../knowledge/drift";
import { slugForPath } from "../dashboard/watch";
import { PROJECT, commitFiles, makeKnowledgeFixture, renderPage, writeKnowledgeFile, type KnowledgeFixture } from "./helpers/knowledge-fixture";

/** The knowledge routes through the request handler, without a socket, on a fixture root. */

let fx: KnowledgeFixture;

async function writeProject(slug: string, title = slug): Promise<void> {
  const dir = join(fx.projectsDir, slug);
  await mkdir(join(dir, "state", "milestones"), { recursive: true });
  await writeFile(join(dir, "project.md"), `# ${title}\n\nThe ${slug} project.\n`, "utf-8");
  await writeFile(join(dir, "state", "meta.yaml"), "version: 1\nlastUpdated: x\nactiveMilestones: []\n", "utf-8");
}

/** One GET through the handler, its status, content type and body captured. */
async function get(path: string): Promise<{ status: number; type: string; body: string }> {
  const req = { url: path, method: "GET" } as IncomingMessage;
  const captured = { status: 0, type: "", body: "" };
  const res = {
    writeHead(status: number, headers: Record<string, string>) {
      captured.status = status;
      captured.type = headers["content-type"];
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
  fx = await makeKnowledgeFixture({ git: true });
  TEST_ROOT = fx.root;
  await writeProject(PROJECT, "Demo Project");
  await writeProject("plain");
});
afterEach(async () => {
  await fx.cleanup();
});

describe("routing the knowledge paths", () => {
  it("maps the index and a page, a topic named search included, and refuses other characters", () => {
    expect(routeForPath("/knowledge/demo")).toEqual({ kind: "knowledge-index", slug: "demo" });
    expect(routeForPath("/knowledge/demo/roles")).toEqual({ kind: "knowledge-page", slug: "demo", topic: "roles" });
    expect(routeForPath("/knowledge/demo/search")).toEqual({ kind: "knowledge-page", slug: "demo", topic: "search" });
    expect(routeForPath("/knowledge/demo/roles/extra")).toEqual({ kind: "none" });
    expect(routeForPath("/knowledge/de mo")).toEqual({ kind: "none" });
    expect(routeForPath("/knowledge/")).toEqual({ kind: "none" });
  });
});

describe("the project label the knowledge views show", () => {
  it("is the project page's own label, not project.md's heading", async () => {
    const label = /<h1>([^<]*)<\/h1>/.exec((await get("/demo.html")).body)?.[1];
    expect(label).toBe("demo");
    const index = (await get("/knowledge/demo")).body;
    const page = (await get("/knowledge/demo/roles")).body;
    const search = (await get("/knowledge/demo?q=roles")).body;
    expect(index).toContain(`<a href="/demo.html">← ${label}</a>`);
    expect(index).toContain(`<h1>${label} knowledge base</h1>`);
    expect(page).toContain(`<title>Roles and permissions · ${label}</title>`);
    expect(search).toContain(`<h1>Search ${label} knowledge base</h1>`);
    for (const body of [index, page, search]) expect(body).not.toContain("Demo Project");
  });
});

describe("the knowledge index route", () => {
  it("lists every topic with its answer, verified date and status pill", async () => {
    const res = await get("/knowledge/demo");
    expect(res.status).toBe(200);
    expect(res.body).toContain("<h1>demo knowledge base</h1>");
    expect(res.body).toContain('<a href="/knowledge/demo/roles">Roles and permissions</a>');
    expect(res.body).toContain("One effective administrator role per organisation.");
    expect(res.body).toContain("2026-10-01");
    expect(res.body).toContain('<span class="pill done">Fresh</span>');
    expect(res.body).toContain('<span class="pill pend">Untracked</span>');
    expect(res.body).toContain("A fictional service used by the knowledge tests.");
    expect(res.body).toContain("TypeScript API, document store.");
  });

  it("shows the empty state, status 200, for a project without knowledge", async () => {
    const res = await get("/knowledge/plain");
    expect(res.status).toBe(200);
    expect(res.body).toContain("This project has no knowledge base yet. The steward's maintain mode builds one.");
  });

  it("404s an unknown project", async () => {
    expect((await get("/knowledge/ghost")).status).toBe(404);
  });

  it("says Freshness unknown rather than failing when drift cannot run", async () => {
    const spy = jest.spyOn(driftModule, "knowledgeDrift").mockRejectedValue(new Error("git is gone"));
    try {
      const index = await get("/knowledge/demo");
      expect(index.status).toBe(200);
      expect(index.body.match(/<span class="pill pend">Freshness unknown<\/span>/g)).toHaveLength(2);
      const page = await get("/knowledge/demo/roles");
      expect(page.status).toBe(200);
      expect(page.body).toContain('<span class="pill pend">Freshness unknown</span>');
      expect(page.body).not.toContain("Changed since verification");
    } finally {
      spy.mockRestore();
    }
  });

  it("marks a page whose repository is missing as Unverifiable", async () => {
    const { rm } = await import("node:fs/promises");
    await rm(fx.codebasesDir, { recursive: true, force: true });
    expect((await get("/knowledge/demo")).body).toContain('<span class="pill pend">Unverifiable</span>');
  });
});

describe("the knowledge page route", () => {
  it("renders the five sections and the verified stamp, with no stale card when fresh", async () => {
    const res = await get("/knowledge/demo/roles");
    expect(res.status).toBe(200);
    for (const heading of ["Current truth", "Where in code", "Why", "Common confusions", "Changes"]) {
      expect(res.body).toContain(`<h2>${heading}</h2>`);
    }
    expect(res.body).toContain(`demo/demo-api 2026-10-01 at <code>${fx.stampCommit.slice(0, 7)}</code>`);
    expect(res.body).toContain("Also called: org admin, orgRole");
    expect(res.body).not.toContain("Changed since verification");
  });

  it("serves a page whose topic is named search", async () => {
    await writeKnowledgeFile(fx.projectsDir, PROJECT, "search.md", renderPage({ topic: "search", title: "Search indexing", currentTruth: ["Records are indexed nightly."] }));
    const res = await get("/knowledge/demo/search");
    expect(res.status).toBe(200);
    expect(res.body).toContain("Search indexing");
    expect(res.body).toContain("Records are indexed nightly.");
  });

  it("shows the stale card naming the commit and file once the described code changes", async () => {
    const sha = await commitFiles(fx.repoDir, { "src/roles.ts": "export const ROLE_TABLE = ['admin'];\n" }, "Drop the member role");
    const res = await get("/knowledge/demo/roles");
    expect(res.status).toBe(200);
    expect(res.body).toContain("Changed since verification:");
    expect(res.body).toContain(`<code>${sha.slice(0, 7)}</code>`);
    expect(res.body).toContain("Drop the member role");
    expect(res.body).toContain("<code>src/roles.ts</code>");
    expect((await get("/knowledge/demo")).body).toContain('<span class="pill block">Stale</span>');
  });

  it("404s an unknown topic with plain text, and never serves the index or an underscore file as a page", async () => {
    await writeFile(join(fx.projectsDir, PROJECT, "knowledge", "_template.md"), "---\ntopic: x\n---\n", "utf-8");
    for (const topic of ["ghost", "INDEX", "_template"]) {
      const res = await get(`/knowledge/demo/${topic}`);
      expect(res).toEqual({ status: 404, type: "text/plain", body: "Topic not found" });
    }
  });
});

describe("the knowledge search route", () => {
  it("returns the knowledge-search hit for an alias", async () => {
    const res = await get("/knowledge/demo?q=" + encodeURIComponent("who is the org admin?"));
    expect(res.status).toBe(200);
    expect(res.body).toContain('value="who is the org admin?"');
    expect(res.body).toContain('<h3><a href="/knowledge/demo/roles">Roles and permissions</a></h3>');
    expect(res.body).toContain("Verified 2026-10-01");
  });

  it("shows the ask-the-steward state when nothing matches, and the bare form with no query", async () => {
    expect((await get("/knowledge/demo?q=coffee")).body).toContain('No page answers "coffee".');
    const bare = await get("/knowledge/demo?q=");
    expect(bare.status).toBe(200);
    expect(bare.body).toContain('value=""');
    expect(bare.body).not.toContain("No page answers");
    expect(bare.body).not.toContain("<h2>Topics</h2>");
  });

  it("404s a search in an unknown project", async () => {
    expect(await get("/knowledge/ghost?q=roles")).toEqual({ status: 404, type: "text/plain", body: "Project not found" });
  });
});

describe("the project page link", () => {
  it("links the knowledge index only when the project has one", async () => {
    expect((await get("/demo.html")).body).toContain('<a href="/knowledge/demo">Knowledge base</a>');
    expect((await get("/plain.html")).body).not.toContain("Knowledge base");
  });

  it("invalidates the project's view when a file under its knowledge directory changes", () => {
    expect(slugForPath(fx.projectsDir, join(fx.projectsDir, PROJECT, "knowledge", "roles.md"))).toBe(PROJECT);
  });
});

describe("the stores", () => {
  it("writes nothing under the fixture's assistant tree", async () => {
    await get("/knowledge/demo?q=roles");
    await expect(readdir(join(fx.root, "assistant"))).rejects.toThrow();
  });
});
