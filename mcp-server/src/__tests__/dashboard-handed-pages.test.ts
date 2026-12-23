import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

let mockRoot = "/nonexistent";
jest.mock("../config.js", () => ({
  get config() {
    return {
      rootDir: mockRoot,
      engineDir: mockRoot,
      domain: "it",
      projectsDir: join(mockRoot, "domains", "it", "projects"),
      codebasesDir: join(mockRoot, "codebases"),
      benchmarkRoundBudgetTokens: 5000,
    };
  },
}));

import { generatePillarConfiguration } from "../benchmark/pillar-round";
import { handleRequest, type HandedPage, type ServeContext } from "../dashboard/server";
import { handedIn } from "../handed-in";
import { FULL, writeSpec } from "./helpers/benchmark-records";

/** The console shows the pages it is handed: with the benchmark's page, and without any. */

const ROUND = "round-20261002T090000-bbbbbb";
const HANDED: ServeContext = { pages: handedIn().pages };

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

interface Answer {
  status: number;
  type: string;
  body: string;
}

async function ask(path: string, ctx: ServeContext, request: Partial<IncomingMessage> = {}): Promise<Answer> {
  const answer: Answer = { status: 0, type: "", body: "" };
  const res = {
    writeHead(status: number, headers: Record<string, string>) {
      answer.status = status;
      answer.type = headers["content-type"];
      return this;
    },
    end(body: string) {
      answer.body = body;
    },
  } as unknown as ServerResponse;
  await handleRequest({ url: path, method: "GET", ...request } as IncomingMessage, res, ctx);
  return answer;
}

beforeEach(async () => {
  mockRoot = await mkdtemp(join(tmpdir(), "handed-pages-"));
  const benchmarks = join(mockRoot, "domains", "it", "benchmarks");
  await mkdir(benchmarks, { recursive: true });
  for (const [index, pass] of [true, true, false].entries()) {
    await writeSpec(benchmarks, { roundId: ROUND, configuration: FULL, task: "t1", repeat: index + 1, pass, tokens: 100 });
    await writeSpec(benchmarks, { roundId: ROUND, configuration: generatePillarConfiguration(FULL, "memory"), task: "t1", repeat: index + 1, pass: index === 0, tokens: 200 });
  }
  const project = join(mockRoot, "domains", "it", "projects", "shop");
  await mkdir(join(project, "state"), { recursive: true });
  await writeFile(join(project, "project.md"), "# shop\n");
  await writeFile(join(project, "state", "meta.yaml"), "version: 2\nlastUpdated: ''\nactiveMilestones: []\n");
});
afterEach(() => rm(mockRoot, { recursive: true, force: true }));

describe("with the benchmark's page handed in", () => {
  // The hashes were taken from the pages the console drew when the view was still its own.
  it.each([
    ["/benchmarks", "7c0d8cee6da9e829dfcb0488a406b0daa0b552c1fb92811f88b4a3ecf59d353b"],
    [`/benchmarks/${ROUND}`, "776e6e6b4dd710d0ae0ddeb3c20acfc2eced43e6d199a878cae086ef8f0f7a38"],
  ])("%s is the same bytes as before", async (path, hash) => {
    const answer = await ask(path, HANDED);
    expect(answer).toMatchObject({ status: 200, type: "text/html; charset=utf-8" });
    expect(sha256(answer.body)).toBe(hash);
  });

  it("a round that is not there, and an address below the page that is none, answer as before", async () => {
    expect(await ask("/benchmarks/round-nope", HANDED)).toEqual({ status: 404, type: "text/plain", body: "Round not found" });
    expect(await ask("/benchmarks/a/b", HANDED)).toEqual({ status: 404, type: "text/plain", body: "Not found" });
  });
});

describe("without it", () => {
  it.each(["/benchmarks", `/benchmarks/${ROUND}`])("%s answers as an address that is unknown", async (path) => {
    expect(await ask(path, {})).toEqual(await ask("/no-such-page", {}));
    expect((await ask(path, {})).status).toBe(404);
  });

  it.each(["/", "/shop.html", "/rules", "/knowledge/shop", "/timeline/shop/orders", "/cards/shop/orders"])("%s holds no link to it", async (path) => {
    const answer = await ask(path, {});
    expect(answer.status).toBe(200);
    expect(answer.body).not.toContain("/benchmarks");
  });
});

describe("the console's own rules hold for a handed page", () => {
  const drawn: string[] = [];
  const page: HandedPage = {
    path: "/extra",
    draw: async (pathname) => {
      drawn.push(pathname);
      if (pathname === "/extra/broken") throw new Error("no figures");
      return { html: "<html><body><main>extra</main></body></html>" };
    },
  };
  beforeEach(() => drawn.splice(0));

  it("is asked for its own address and those below it only", async () => {
    expect((await ask("/extra", { pages: [page] })).body).toContain("extra");
    expect((await ask("/extra/one", { pages: [page] })).status).toBe(200);
    expect((await ask("/extras", { pages: [page] })).status).toBe(404);
    expect(drawn).toEqual(["/extra", "/extra/one"]);
  });

  it("is drawn for this machine's own name alone, and for a read alone", async () => {
    expect((await ask("/extra", { pages: [page] }, { headers: { host: "elsewhere.example" } })).status).toBe(403);
    expect((await ask("/extra", { pages: [page] }, { method: "POST" })).status).toBe(405);
    expect(drawn).toEqual([]);
  });

  it("does not take an address of the console, and its failure is worded as that of any page", async () => {
    expect((await ask("/rules", { pages: [{ ...page, path: "/rules" }] })).body).not.toContain("extra");
    expect(await ask("/extra/broken", { pages: [page] })).toEqual({ status: 500, type: "text/plain", body: "Render error: no figures" });
  });
});
