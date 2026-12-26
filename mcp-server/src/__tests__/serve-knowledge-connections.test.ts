import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { LoadedInstance } from "../workspaces/instance";

let TEST_ROOT: string;
let TEST_INSTANCE: LoadedInstance | undefined;
jest.mock("../config.js", () => ({
  get config() {
    return {
      rootDir: TEST_ROOT,
      domain: "it",
      projectsDir: TEST_INSTANCE?.workspaces[0].projectsDir ?? join(TEST_ROOT, "domains", "it", "projects"),
      codebasesDir: join(TEST_ROOT, "codebases"),
      instance: TEST_INSTANCE,
    };
  },
}));

import { handleRequest } from "../dashboard/server";
import { loadInstance } from "../workspaces/instance";
import { makeWorkspacesFixture, writeKnowledgeBase, type PageSpec, type WorkspacesFixture } from "./helpers/knowledge-fixture";

/** The connected projects on the console's page of a topic. Fictional content only. */

let fixture: WorkspacesFixture;

const page = (connects: unknown): PageSpec => ({ topic: "billing", title: "Billing", currentTruth: ["Invoices are written once a month."], connects });
const link = (project: string, how = "Shares the sign-in.") => ({ project, how });
const write = (projectsDir: string, project: string, connects: unknown) => writeKnowledgeBase(projectsDir, project, [page(connects)]);

async function shownPage(project: string, path = `/knowledge/${project}/billing`): Promise<string> {
  let body = "";
  const res = {
    writeHead() {
      return this;
    },
    end(text: string) {
      body = text;
    },
  } as unknown as ServerResponse;
  await handleRequest({ url: path, method: "GET" } as IncomingMessage, res);
  return body;
}

beforeEach(async () => {
  fixture = await makeWorkspacesFixture({ work: ["acme-portal", "acme-ledger"], life: ["garden", "kitchen"] });
  TEST_ROOT = fixture.root;
  TEST_INSTANCE = loadInstance(fixture.root, "it");
});
afterEach(async () => {
  await fixture.cleanup();
});

describe("the connected projects on a topic's page", () => {
  it("lists each one with its words, linking only to a project the install holds", async () => {
    await write(fixture.work, "acme-portal", [link("garden", "Feeds it."), link("nowhere")]);
    const html = await shownPage("acme-portal");
    expect(html).toContain("<h2>Connected projects</h2>");
    expect(html).toContain('<li><a href="/garden.html">garden</a>: Feeds it.</li>');
    expect(html).toContain("<li>nowhere: Shares the sign-in.</li>");
  });

  it("shows the words and the name as text and never as markup", async () => {
    await write(fixture.work, "acme-portal", [link('<img src=x onerror="a">', "<script>alert(1)</script> **bold** [go](https://example.com) `code`")]);
    const html = await shownPage("acme-portal");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt; **bold** [go](https://example.com) `code`");
    expect(html).not.toContain("<script>alert");
    expect(html).not.toContain("<img");
    expect(html).not.toContain('href="https://example.com"');
  });

  it("is, on a page that may be synced, as if a connection held back were not written", async () => {
    await write(fixture.life, "garden", undefined);
    const plain = await shownPage("garden");
    expect(plain).not.toContain("Connected projects");
    await write(fixture.life, "garden", [link("acme-portal"), link("not-mounted")]);
    expect(await shownPage("garden")).toBe(plain);
    await write(fixture.life, "garden", [link("acme-portal"), link("kitchen")]);
    const html = await shownPage("garden");
    expect(html).toContain('<a href="/kitchen.html">kitchen</a>');
    expect(html).not.toContain("acme");
  });

  it("tells all in an install without workspaces", async () => {
    const projectsDir = join(fixture.root, "domains", "it", "projects");
    await mkdir(join(projectsDir, "other"), { recursive: true });
    await writeFile(join(projectsDir, "other", "project.md"), "# other\n", "utf-8");
    TEST_INSTANCE = undefined;
    await write(projectsDir, "demo", [link("other"), link("nowhere")]);
    const html = await shownPage("demo");
    expect(html).toContain('<a href="/other.html">other</a>');
    expect(html).toContain("<li>nowhere: ");
  });
});

describe("the connected projects in the console's search", () => {
  const found = (project: string) => shownPage(project, `/knowledge/${project}?q=invoices`);

  it("shows them in the hit, as text and with no link", async () => {
    await write(fixture.work, "acme-portal", [link("garden", "<b>Feeds</b> [go](https://example.com)"), link("nowhere")]);
    const html = await found("acme-portal");
    expect(html).toContain('<p class="muted">Connected projects: garden: &lt;b&gt;Feeds&lt;/b&gt; [go](https://example.com) · nowhere: Shares the sign-in.</p>');
    expect(html).not.toContain('href="/garden.html"');
    expect(html).not.toContain('href="https://example.com"');
  });

  it("shows none that is held back, and no line where there is none", async () => {
    await write(fixture.life, "garden", [link("acme-portal")]);
    const html = await found("garden");
    expect(html).toContain("Invoices are written once a month.");
    expect(html).not.toMatch(/Connected projects|acme/);
  });
});
