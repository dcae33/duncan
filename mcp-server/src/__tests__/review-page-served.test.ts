import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

let mockRoot = "/nonexistent";
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: mockRoot, engineDir: mockRoot, domain: "it", projectsDir: join(mockRoot, "domains", "it", "projects"), codebasesDir: join(mockRoot, "codebases") };
  },
}));

import { handleRequest, type ServeContext } from "../dashboard/server";
import { handedIn } from "../handed-in";
import { writeReviewRecord, type MarksRecord } from "../review/record";
import { makeInstallFixture } from "./helpers/install-fixture";

/** The page of a review under its own address in the console, handed in with the review. */

const record: MarksRecord = {
  format: 2,
  at: "2026-12-26T10:20:30.456Z",
  project: "demo",
  repository: "demo",
  folder: "codebases/demo",
  work: { spec: "<b>feature</b>.md" },
  round: 1,
  startCommit: "a",
  confirmedStart: "a",
  mainPoint: null,
  currentCommit: "b",
  state: {},
  documents: [],
  model: "sonnet",
  size: { files: 1, linesAdded: 1, linesRemoved: 0 },
  disputes: [],
  checks: { passed: [], failed: [], notTried: [] },
  status: "ended-early",
  reason: "stopped",
  findings: [],
  outcome: { next: "stopped", reasons: ["the review ended early: stopped"] },
};

async function ask(path: string, context: ServeContext): Promise<{ status: number; body: string }> {
  const answer = { status: 0, body: "" };
  const response = {
    writeHead(status: number) {
      answer.status = status;
      return this;
    },
    end(body: string) {
      answer.body = body;
    },
  } as unknown as ServerResponse;
  await handleRequest({ url: path, method: "GET" } as IncomingMessage, response, context);
  return answer;
}

let address: string;
beforeEach(async () => {
  mockRoot = await mkdtemp(join(tmpdir(), "review-served-"));
  const { name } = await writeReviewRecord(mockRoot, record);
  address = `/reviews/demo/${name.replace(/\.json$/, "")}`;
});
afterEach(() => rm(mockRoot, { recursive: true, force: true }));

const served = (): ServeContext => ({ pages: handedIn().pages });

describe("the page of a review in the console", () => {
  it("is drawn under its own address, in the console's style, light and dark", async () => {
    const answer = await ask(address, served());
    expect(answer.status).toBe(200);
    expect(answer.body).toContain("prefers-color-scheme: dark");
    expect(answer.body).toContain('name="viewport"');
    expect(answer.body).toContain("Stopped. This needs your decision.");
    expect(answer.body).toContain("Review of &lt;b&gt;feature&lt;/b&gt;");
    expect(answer.body).not.toContain("<b>feature");
    // Long commands and paths break inside the column.
    expect(answer.body).toContain("overflow-wrap: anywhere");
    expect(answer.body).toContain("white-space: pre-wrap");
  });

  it("is listed with the other pages that wait", async () => {
    const answer = await ask("/reviews", served());
    expect(answer.status).toBe(200);
    expect(answer.body).toContain(`href="${address}"`);
  });

  it.each(["/reviews/demo", "/reviews/demo/none", "/reviews/none/none", "/reviews/../demo", "/reviews/demo/..%2F..%2Fx", "/reviews/demo/a/b"])("answers 404 for %s", async (path) => {
    expect((await ask(path, served())).status).toBe(404);
  });

  it("is not there in an engine without the review", async () => {
    expect((await ask(address, { pages: handedIn((part) => part !== "review").pages })).status).toBe(404);
  });
});

describe("through the built command", () => {
  it("names a waiting page at the start of a session, and gives the page of a record when asked", async () => {
    const fixture = await makeInstallFixture("review-page-cli-");
    try {
      await fixture.addBuiltCommand();
      const { name } = await writeReviewRecord(fixture.root, record);
      const address = `/reviews/demo/${name.replace(/\.json$/, "")}`;

      const start = fixture.runBuiltRaw(fixture.engineDir, "looks", { startLines: true, limit: 1500 });
      expect([start.status, start.stderr]).toEqual([0, ""]);
      expect(start.stdout).toContain(`- a spec (project demo): stopped, reviewed 2026-12-26, ${address}`);

      const asked = fixture.runBuiltRaw(fixture.engineDir, "review-change", { project: "demo", page: true });
      expect(JSON.parse(asked.stdout)).toMatchObject({ project: "demo", record: name, address, page: expect.arrayContaining(["Stopped. This needs your decision."]) });
      expect(fixture.runBuiltRaw(fixture.engineDir, "review-change", { project: "demo", page: true, from: "v1" }).status).not.toBe(0);
    } finally {
      await fixture.cleanup();
    }
  }, 120_000);
});
