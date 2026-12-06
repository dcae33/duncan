import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The config module reads import.meta and cannot load under the test transform, so the fixture root
// arrives the way the other serve tests point the server at theirs.
let TEST_ROOT: string;
let mockInstance: Record<string, unknown> = {};
jest.mock("../config.js", () => ({
  get config() {
    return {
      ...mockInstance,
      rootDir: TEST_ROOT,
      domain: "it",
      projectsDir: join(TEST_ROOT, "domains", "it", "projects"),
      codebasesDir: join(TEST_ROOT, "codebases"),
      benchmarkRoundBudgetTokens: 5000,
    };
  },
}));

import { frontierOf } from "../dashboard/benchmark-view";
import { handleRequest, routeForPath } from "../dashboard/server";
import { generatePillarConfiguration } from "../benchmark/pillar-round";
import type { Configuration } from "../benchmark/schema";
import { FULL, baseFigures, writeSpec } from "./helpers/benchmark-records";

let benchmarksDir: string;

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "serve-benchmark-"));
  benchmarksDir = join(TEST_ROOT, "domains", "it", "benchmarks");
  await mkdir(benchmarksDir, { recursive: true });
});
afterEach(async () => {
  mockInstance = {};
  await rm(TEST_ROOT, { recursive: true, force: true });
});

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

const ROUND = "round-20261002T090000-bbbbbb";
const EARLIER = "round-20261001T090000-aaaaaa";

/** A configuration's runs over t1 and t2 for three repeats: a pass flag per [t1 r1..r3, t2 r1..r3]. */
async function writeConfiguration(roundId: string, configuration: Configuration, passes: boolean[], tokens: number, extra = {}): Promise<void> {
  for (const [index, pass] of passes.entries()) {
    await writeSpec(benchmarksDir, { roundId, configuration, task: index < 3 ? "t1" : "t2", repeat: (index % 3) + 1, pass, tokens, extra });
  }
}

async function writeRound(roundId = ROUND): Promise<void> {
  // full: 5 of 6 at 100 tokens. off-memory: 2 of 6 at 200, beaten by full on both. off-knowledge: 3 of 6 at 50, cheaper than full.
  await writeConfiguration(roundId, FULL, [true, true, true, true, false, true], 100);
  await writeConfiguration(roundId, generatePillarConfiguration(FULL, "memory"), [true, false, true, false, false, false], 200);
  await writeConfiguration(roundId, generatePillarConfiguration(FULL, "knowledge"), [true, true, true, false, false, false], 50);
  await writeConfiguration(roundId, generatePillarConfiguration(FULL, "playbooks"), [false, false, false, false, false, false], 300);
}

describe("routing the benchmark paths", () => {
  it("maps the list and a round, and refuses other characters and depths", () => {
    expect(routeForPath("/benchmarks")).toEqual({ kind: "benchmarks" });
    expect(routeForPath(`/benchmarks/${ROUND}`)).toEqual({ kind: "benchmark-round", round: ROUND });
    expect(routeForPath("/benchmarks/a/b")).toEqual({ kind: "none" });
    expect(routeForPath("/benchmarks/a b")).toEqual({ kind: "none" });
  });
});

describe("the list of rounds", () => {
  it("shows an empty state before any round", async () => {
    const response = await get("/benchmarks");
    expect(response.status).toBe(200);
    expect(response.body).toContain("No rounds yet");
  });

  it("lists rounds newest first with date, configurations, tasks, repeats and a link", async () => {
    await writeRound(EARLIER);
    await writeRound(ROUND);
    const { body } = await get("/benchmarks");
    expect(body.indexOf(ROUND)).toBeLessThan(body.indexOf(EARLIER));
    expect(body).toContain(`<a href="/benchmarks/${ROUND}">${ROUND}</a>`);
    expect(body).toContain("2026-10-01");
    expect(body).toContain("full, off-knowledge, off-memory, off-playbooks");
    expect(body).toContain("t1, t2");
  });
});

describe("a round's page", () => {
  beforeEach(writeRound);

  it("answers 404 for a round that does not exist", async () => {
    expect((await get("/benchmarks/round-nope")).status).toBe(404);
  });

  it("plots a labelled point per configuration with passing runs and draws the frontier through those nothing beats", async () => {
    const { status, body } = await get(`/benchmarks/${ROUND}`);
    expect(status).toBe(200);

    const circles = [...body.matchAll(/<circle class="point[^"]*" data-configuration="([^"]+)" data-on-frontier="(true|false)" cx="([\d.]+)" cy="([\d.]+)"/g)];
    const byName = Object.fromEntries(circles.map((match) => [match[1], { onFrontier: match[2] === "true", cx: Number(match[3]), cy: Number(match[4]) }]));
    expect(Object.keys(byName).sort()).toEqual(["full", "off-knowledge", "off-memory"]);
    expect(byName["full"].onFrontier).toBe(true);
    expect(byName["off-knowledge"].onFrontier).toBe(true);
    expect(byName["off-memory"].onFrontier).toBe(false);
    // More tokens sit further right, a higher success rate sits higher (a smaller y).
    expect(byName["off-knowledge"].cx).toBeLessThan(byName["full"].cx);
    expect(byName["full"].cx).toBeLessThan(byName["off-memory"].cx);
    expect(byName["full"].cy).toBeLessThan(byName["off-memory"].cy);

    const frontier = /<polyline class="frontier" points="([^"]+)"/.exec(body)?.[1].split(" ");
    expect(frontier).toEqual([`${byName["off-knowledge"].cx},${byName["off-knowledge"].cy}`, `${byName["full"].cx},${byName["full"].cy}`]);
    expect(body).toContain('<a href="#runs-full">full</a>');
    expect(body).toContain("Not plotted, with no passing run: off-playbooks");
    expect(body).toMatch(/<svg class="plot" viewBox="0 0 640 360" role="img"/);
  });

  it("shows the pillar delta table with spread and the not-separable mark, and the budget line", async () => {
    const { body } = await get(`/benchmarks/${ROUND}`);
    expect(body).toContain("<td>memory</td>");
    expect(body).toContain("Not separable");
    expect(body).toContain("Round tokens: 3,900 of a 5,000 budget (78% of it)");
    const playbooks = body.slice(body.indexOf("<td>playbooks</td>"));
    expect(playbooks.slice(0, playbooks.indexOf("</tr>"))).toContain("Separable");
    expect(body).toContain("min / median / max");
  });

  it("links each configuration to a list of its runs with outcome, pass, tokens, transcript and run directory", async () => {
    const { body } = await get(`/benchmarks/${ROUND}`);
    for (const name of ["full", "off-memory", "off-knowledge", "off-playbooks"]) {
      expect(body).toContain(`<a href="#runs-${name}">${name}</a>`);
      expect(body).toContain(`<h3 id="runs-${name}">${name}</h3>`);
    }
    expect(body).toContain(`<code>/runs/${ROUND}</code>`);
    expect(body).toContain("no transcript");
    expect(body).toContain('<span class="pill done">Pass</span>');
    expect(body).toContain('<span class="pill block">Fail</span>');
  });

  it("names a reused pillar's round and links to it", async () => {
    await writeRound(EARLIER);
    await mkdir(join(benchmarksDir, "plans"), { recursive: true });
    const roundTwo = "round-20261003T090000-cccccc";
    await writeConfiguration(roundTwo, FULL, [true, true, true, true, true, true], 100);
    await writeFile(join(benchmarksDir, "plans", `${roundTwo}.json`), JSON.stringify({ pillars: [{ pillar: "memory", status: "reused", reusedFrom: { roundId: EARLIER } }] }));
    const { body } = await get(`/benchmarks/${roundTwo}`);
    expect(body).toContain(`reused from <a href="/benchmarks/${EARLIER}">${EARLIER}</a>`);
  });
});

describe("escaping", () => {
  it("escapes every string read from a record", async () => {
    const evil = '<img src=x onerror=alert(1)>"><script>alert(2)</script>';
    const configuration: Configuration = { ...FULL, name: `evil${evil}` };
    await writeSpec(benchmarksDir, {
      roundId: ROUND,
      configuration,
      task: `task${evil}`,
      repeat: 1,
      pass: true,
      extra: { runId: "evil-run", runDir: `/runs/${evil}`, transcriptPath: `/transcripts/${evil}.jsonl`, harnessCommit: `${evil}` },
    });
    await writeSpec(benchmarksDir, {
      roundId: ROUND,
      configuration: FULL,
      task: "t1",
      repeat: 1,
      pass: false,
      extra: { figures: { ...(await baseFigures()), claimedSuccessOnFail: { basis: "measured", value: true } } as never },
    });
    for (const path of ["/benchmarks", `/benchmarks/${ROUND}`]) {
      const { body } = await get(path);
      expect(body).not.toContain("<script>alert");
      expect(body).not.toContain("<img src=x");
      expect(body).not.toContain('"><script');
    }
    expect((await get(`/benchmarks/${ROUND}`)).body).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });
});

describe("the plot labels", () => {
  it("do not overlap when two configurations sit at nearly the same point", async () => {
    await writeConfiguration(ROUND, FULL, [true, true, true, true, true, true], 100);
    await writeConfiguration(ROUND, generatePillarConfiguration(FULL, "playbooks"), [true, true, true, true, true, true], 103);
    const { body } = await get(`/benchmarks/${ROUND}`);
    const labels = [...body.matchAll(/<text x="([\d.]+)" y="([\d.-]+)" text-anchor="(?:start|end)"><a href="#runs-/g)].map((match) => ({ x: Number(match[1]), y: Number(match[2]) }));
    expect(labels).toHaveLength(2);
    expect(Math.abs(labels[0].y - labels[1].y)).toBeGreaterThanOrEqual(20);
  });
});

describe("the frontier", () => {
  it("keeps the points nothing beats on both success and cost, and drops duplicates' dominated ones", () => {
    const points = [
      { configuration: "a", rate: 0.9, tokens: 100 },
      { configuration: "b", rate: 0.5, tokens: 50 },
      { configuration: "c", rate: 0.5, tokens: 200 },
      { configuration: "d", rate: 0.9, tokens: 150 },
    ];
    expect(frontierOf(points).map((point) => point.configuration)).toEqual(["b", "a"]);
  });
});

describe("the benchmark pages of an install", () => {
  it("lists a round recorded under assistant/benchmarks together with one in the old folder", async () => {
    const dir = join(TEST_ROOT, "workspaces", "main");
    mockInstance = {
      engineDir: TEST_ROOT,
      instance: {
        mode: "instance",
        rootDir: TEST_ROOT,
        default: "main",
        workspaces: [{ name: "main", sphere: "main", boundary: "never-leaves", path: "workspaces/main", dir, projectsDir: join(dir, "projects"), personalDir: dir }],
      },
    };
    await writeSpec(benchmarksDir, { roundId: EARLIER, configuration: FULL, task: "t1", repeat: 1, pass: true, tokens: 100 });
    await writeSpec(join(TEST_ROOT, "assistant", "benchmarks"), { roundId: ROUND, configuration: FULL, task: "t1", repeat: 1, pass: true, tokens: 100 });
    const { body } = await get("/benchmarks");
    expect(body).toContain(`<a href="/benchmarks/${ROUND}">${ROUND}</a>`);
    expect(body).toContain(`<a href="/benchmarks/${EARLIER}">${EARLIER}</a>`);
    expect((await get(`/benchmarks/${ROUND}`)).status).toBe(200);
  });
});
