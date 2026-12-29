import type { IncomingMessage, ServerResponse } from "node:http";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

// The config module reads import.meta and cannot load under the test transform, so the fixture root
// arrives the way the other serve tests point the server at theirs.
let TEST_ROOT: string;
jest.mock("../config.js", () => ({
  get config() {
    return {
      rootDir: TEST_ROOT,
      domain: "it",
      projectsDir: join(TEST_ROOT, "workspaces", "main", "projects"),
      codebasesDir: join(TEST_ROOT, "codebases"),
    };
  },
}));

import { handleRequest } from "../dashboard/server";
import { commitFiles } from "./helpers/knowledge-fixture";
import { DECISION, MONEY, PROJECT, REPOSITORY, SLOTS, makeSharedFixture, put, type SharedFixture } from "./helpers/shared-fixture";

/** The console on a project that keeps its pages in the repository of its code. */

let fx: SharedFixture;

async function get(path: string): Promise<{ status: number; body: string }> {
  const req = { url: path, method: "GET" } as IncomingMessage;
  const captured = { status: 0, body: "" };
  const res = {
    writeHead(status: number) {
      captured.status = status;
      return this;
    },
    end(body: string) {
      captured.body = body;
    },
  } as unknown as ServerResponse;
  await handleRequest(req, res);
  return captured;
}

const READERS = "Everybody who can read the repository reads";
const SHARED_DIR = `codebases/${REPOSITORY}/docs/project`;
const OWN_DECISION = "2026-04-01-flour.md";

const ownPage = (topic: string, title: string, fact: string): string =>
  `---\ntopic: ${topic}\ntitle: ${title}\naliases: []\nverified: {}\n---\n\n## Current truth\n\n${fact}\n\n## Key facts\n\n- ${fact}\n\n## Sources\n\n## Open points\n\n## History\n`;

beforeAll(async () => {
  fx = await makeSharedFixture("duncan-serve-shared-");
  TEST_ROOT = fx.install.root;
  fx.write([SLOTS, MONEY]);
  await commitFiles(fx.repository, { "src/slots.ts": "export const SLOT_MINUTES = 15;\n" }, "Longer slots");
  put(join(fx.own, "decisions", OWN_DECISION), "# Flour\n\n**Date**: 2026-04-01\n\nRye on Fridays.\n");
  put(
    join(fx.own, "knowledge", "ovens.md"),
    ownPage("ovens", "Ovens <by hand>", `Ovens start by hand, see [money](../decisions/2026-03-04-counter.md), [flour](../decisions/${OWN_DECISION}) and [slots](pickup-slots.md), or [plan](../specs/ovens.md).`),
  );
  put(join(fx.own, "knowledge", "INDEX.md"), "# Knowledge base\n\nMine.\n\n## Topics\n\n- [Ovens <by hand>](ovens.md): By hand.\n");
}, 120_000);

afterAll(async () => {
  await fx.cleanup();
});

describe("the knowledge index of a project with shared pages", () => {
  it("shows the line, the shared pages, and the person's own under a heading of their own", async () => {
    const { status, body } = await get(`/knowledge/${PROJECT}`);
    expect(status).toBe(200);
    expect(body).toContain(`codebases/${REPOSITORY}`);
    expect(body).toContain(READERS);
    const own = body.indexOf("<h2>Your own pages</h2>");
    expect(body.indexOf(READERS)).toBeLessThan(body.indexOf("<h2>Topics</h2>"));
    expect(own).toBeGreaterThan(body.indexOf("How people pay"));
    expect(own).toBeGreaterThan(body.indexOf(`/knowledge/${PROJECT}/pickup-slots"`));
    expect(body.indexOf("Ovens &lt;by hand&gt;")).toBeGreaterThan(own);
    expect(body).not.toContain("<by hand>");
    expect(body.slice(0, own)).not.toContain("Ovens");
  });

  it("lays each row out so that a phone shows its state, and explains the two words that need it", async () => {
    const { body } = await get(`/knowledge/${PROJECT}`);
    const phone = body.slice(body.indexOf("@media (max-width: 480px) {\n  .scroll table"));
    expect(phone).toContain(".scroll table { min-width: 0; }");
    expect(phone).toContain('.scroll .day::before { content: "Verified "; }');
    expect(body).toMatch(/<span class="day">\d{4}-\d{2}-\d{2}<\/span>/);
    expect(body).toContain("Untracked: the page names no code, so nothing says when it is outdated.");
    expect(body).toContain("Unverified: the page carries no date of a check.");
    const own = (await get(`/knowledge/${PROJECT}/ovens`)).body;
    expect(own).toContain("Untracked: the page names no code");
    expect(own).toContain("Unverified: the page carries no date");
    expect((await get(`/knowledge/${PROJECT}?q=ovens+start`)).body).toContain("Unverified: the page carries no date");
  });

  it("says on a search which hits are the person's own, and of a shared one that its code moved", async () => {
    const shared = (await get(`/knowledge/${PROJECT}?q=pickup+slot`)).body;
    expect(shared).toContain(READERS);
    expect(shared).toContain("The default branch has other code than this page was checked against");
    const own = (await get(`/knowledge/${PROJECT}?q=ovens+start`)).body;
    expect(own).toContain("Your own page");
  });
});

describe("a page of each place", () => {
  it("names on a stale shared page the sources that differ and the steps, and the line above", async () => {
    const { status, body } = await get(`/knowledge/${PROJECT}/pickup-slots`);
    expect(status).toBe(200);
    expect(body).toContain(READERS);
    expect(body).toContain("These sources are not as the page has them:");
    expect(body).toContain("<code>src/slots.ts</code>");
    expect(body).toContain("Longer slots");
  });

  it("shows a shared page's link to a shared decision where it lies", async () => {
    const { body } = await get(`/knowledge/${PROJECT}/payment`);
    expect(body).toContain(`${SHARED_DIR}/${DECISION}`);
  });

  it("says of an own page that it is the person's own, and leads its links to where each thing lies", async () => {
    const { status, body } = await get(`/knowledge/${PROJECT}/ovens`);
    expect(status).toBe(200);
    expect(body).toContain("This page is your own");
    expect(body).not.toContain(READERS);
    expect(body).toContain(`<code>${SHARED_DIR}/${DECISION}</code>`);
    expect(body).toContain(`<code>workspaces/main/projects/${PROJECT}/${"decisions"}/${OWN_DECISION}</code>`);
    expect(body).toContain(`<a href="/knowledge/${PROJECT}/pickup-slots">slots</a>`);
    expect(body).toContain(`<code>workspaces/main/projects/${PROJECT}/specs/ovens.md</code>`);
  });

  it("has no page for a topic in neither place", async () => {
    expect((await get(`/knowledge/${PROJECT}/nothing`)).status).toBe(404);
  });
});

describe("the project page", () => {
  it("has the line, the link to the pages, and marks the shared decisions", async () => {
    const { body } = await get(`/${PROJECT}.html`);
    expect(body).toContain(READERS);
    expect(body).toContain(`<a href="/knowledge/${PROJECT}">Knowledge base</a>`);
    expect(body).toMatch(/counter <span class="muted">shared<\/span>/);
    expect(body).toContain("flour</td>");
    // The line that switches the sharing on is no description of the project.
    expect(body).not.toContain("**Shared pages**");
  });

  it("links the pages also where the workspace has no index of its own", async () => {
    const index = join(fx.own, "knowledge", "INDEX.md");
    const before = readFileSync(index, "utf-8");
    rmSync(index);
    try {
      expect((await get(`/${PROJECT}.html`)).body).toContain(`<a href="/knowledge/${PROJECT}">Knowledge base</a>`);
    } finally {
      put(index, before);
    }
  });
});

describe("where the shared part cannot be shown", () => {
  const meanwhile = async (line: string, check: () => Promise<void>): Promise<void> => {
    const file = join(fx.own, "project.md");
    const before = readFileSync(file, "utf-8");
    put(file, before.replace(`**Shared pages**: ${REPOSITORY}`, line));
    try {
      await check();
    } finally {
      put(file, before);
    }
  };

  it("says that the repository is not here and still shows the person's own", async () => {
    await meanwhile("**Shared pages**: bakery/<gone>", async () => {
      const index = (await get(`/knowledge/${PROJECT}`)).body;
      expect(index).toContain("codebases/bakery/&lt;gone&gt; is not cloned");
      expect(index).toContain("Ovens &lt;by hand&gt;");
      expect(index).not.toContain("<gone>");
      expect((await get(`/${PROJECT}.html`)).body).toContain("is not cloned");
    });
  });

  it("says on the project page why the place cannot be told, and lists no decision from the workspace in its stead", async () => {
    await meanwhile("**Shared pages**: ../elsewhere", async () => {
      const { status, body } = await get(`/${PROJECT}.html`);
      expect(status).toBe(200);
      expect(body).toContain("no folder under codebases/");
      expect(body).not.toContain("<h2>Decisions</h2>");
    });
  });
});

describe("a project without the line", () => {
  it("renders the same to the byte as before the console knew of shared pages", async () => {
    const plain = join(TEST_ROOT, "workspaces", "main", "projects", "plain");
    put(join(plain, "project.md"), "# plain\n\nThe plain project.\n");
    put(join(plain, "state", "meta.yaml"), "version: 1\nlastUpdated: x\nactiveMilestones: []\n");
    put(join(plain, "decisions", OWN_DECISION), "# Flour\n");
    put(join(plain, "knowledge", "ovens.md"), ownPage("ovens", "Ovens", `Ovens start by hand, see [flour](../decisions/${OWN_DECISION}).`));
    put(join(plain, "knowledge", "INDEX.md"), "# Knowledge base\n\nMine.\n\n## Topics\n\n- [Ovens](ovens.md): By hand.\n");
    try {
      const bodies: Record<string, string> = {};
      for (const path of ["/plain.html", "/knowledge/plain", "/knowledge/plain/ovens", "/knowledge/plain?q=ovens"]) bodies[path] = (await get(path)).body;
      expect(bodies).toMatchSnapshot();
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });
});
