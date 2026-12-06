import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Capture's module graph reaches config.ts, whose import.meta cannot load under the test transform. */
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: "/nonexistent", domain: "it", projectsDir: "/nonexistent/projects", codebasesDir: "/nonexistent/codebases" };
  },
}));

import { AGENT_EVENTS_DIR, monthFilePath, readAgentEvents } from "../metrics/agent-event-store";
import { captureSnapshot } from "../metrics/capture";
import { DATA_POINT_REVIEWS_PATH, appendDataPointReview } from "../metrics/data-point-reviews";
import { importTranscripts } from "../metrics/import";
import { type SectionBuilder, buildUsageReport } from "../metrics/report/index";
import { appendLines, at, bash, image, message, prompt, result, sessionPath, text, usage, writeLines } from "./helpers/claude-transcript";

/**
 * Dropping a data point: the importer stops writing it, the report stops computing it or says what
 * it can no longer measure, capture stops recording the usage block — and the events already
 * stored stay exactly as they were.
 */

let home: string;
let transcripts: string;
let storeDir: string;

const DIR = "-work-repo";
const START = "2026-10-10T09:00:00.000Z";
const CAPTURE = "2026-10-12T00:00:00.000Z";
const session = { sessionId: "s1" };

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "data-point-drop-"));
  transcripts = join(home, "transcripts");
  storeDir = join(home, AGENT_EVENTS_DIR);
  await writeLines(sessionPath(transcripts, DIR, "s1"), [
    prompt(session, at(0, START)),
    ...message(session, at(1, START), "m1", usage(1_000, 0, 99_000, 100), [bash("t1", "npm test")]),
    result(session, at(2, START), "t1", { content: [image()] }),
    ...message(session, at(3, START), "m2", usage(1_000, 0, 499_000, 100), [text("done")]),
  ]);
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

const drop = (name: string, reason?: string) =>
  appendDataPointReview(join(home, DATA_POINT_REVIEWS_PATH), {
    name,
    decision: "drop",
    date: "2026-10-01",
    ...(reason === undefined ? {} : { reason }),
  });

const importAll = () =>
  importTranscripts({ transcriptRoot: transcripts, storeDir, reviewsPath: join(home, DATA_POINT_REVIEWS_PATH) });

const report = (options: { sections?: Parameters<typeof buildUsageReport>[0]["sections"]; builders?: Record<string, SectionBuilder> } = {}) =>
  buildUsageReport({
    rootDir: home,
    projectsDir: join(home, "projects"),
    storeDir,
    noImport: true,
    sources: {},
    today: "2026-10-12",
    ...options,
  });

describe("the importer", () => {
  it("leaves a dropped field off new events and writes no event of a dropped kind", async () => {
    await drop("cwd");
    await drop("kind:session-start");
    await importAll();

    const { events } = await readAgentEvents(storeDir);
    expect(events.length).toBeGreaterThan(0);
    expect(events.some((event) => event.cwd !== undefined)).toBe(false);
    expect(events.some((event) => event.kind === "session-start")).toBe(false);
    expect(events.find((event) => event.kind === "tool-call")).toMatchObject({ tool: "Bash", contextSize: 100_000 });
  });

  it("never rewrites what is stored: older events keep the field, and read as before", async () => {
    await importAll();
    const path = monthFilePath(storeDir, "2026-10");
    const before = await readFile(path, "utf-8");

    await drop("cwd");
    await appendLines(sessionPath(transcripts, DIR, "s1"), [
      ...message(session, at(10, START), "m3", usage(1_000, 0, 9_000, 100), [bash("t2", "ls")]),
    ]);
    await importAll();
    await report();
    await captureSnapshot({ rootDir: home, projectsDir: join(home, "projects"), trigger: "on-demand", ts: CAPTURE });

    const after = await readFile(path, "utf-8");
    expect(after.startsWith(before)).toBe(true);
    const { events } = await readAgentEvents(storeDir);
    expect(events.filter((event) => event.cwd !== undefined).length).toBeGreaterThan(0);
    expect(events.find((event) => event.toolUseId === "t2")?.cwd).toBeUndefined();
  });

  it("leaves the stored file byte-identical when a drop is followed by a report and a capture", async () => {
    await importAll();
    const path = monthFilePath(storeDir, "2026-10");
    const before = await readFile(path);

    await drop("tokens");
    await drop("section:cost");
    await report();
    await captureSnapshot({ rootDir: home, projectsDir: join(home, "projects"), trigger: "on-demand", ts: CAPTURE });

    expect((await readFile(path)).equals(before)).toBe(true);
    expect(await readdir(storeDir)).toEqual(["2026-10.jsonl", "import-cursor.json"]);
  });
});

describe("the report", () => {
  beforeEach(async () => {
    await importAll();
  });

  it("does not compute a dropped section, and says it was dropped", async () => {
    await drop("section:cost", "nobody reads it");
    const cost = jest.fn<ReturnType<SectionBuilder>, Parameters<SectionBuilder>>(() => ({ rows: [{ x: 1 }], basis: "measured", notes: [] }));
    const built = await report({ sections: ["cost"], builders: { cost } });
    expect(cost).not.toHaveBeenCalled();
    expect(built.sections.cost).toEqual({ rows: [], cut: 0, basis: "unmeasured", notes: ["dropped on 2026-10-01: nobody reads it"] });
  });

  it("marks a section resting on a dropped field unmeasured, with a note naming it", async () => {
    await drop("tokens");
    const built = await report({ sections: ["cost", "hotspots"] });
    expect(built.sections.cost?.basis).toBe("unmeasured");
    expect(built.sections.cost?.notes).toContain("needs dropped tokens: its figures are unmeasured");
    expect(built.sections.hotspots?.basis).not.toBe("unmeasured");
  });

  it("marks only the context figures resting on a dropped field unmeasured", async () => {
    await drop("images");
    const built = await report({ sections: ["context"] });
    const rows = Object.fromEntries((built.sections.context?.rows ?? []).map((row) => [row.figure, row]));
    expect(rows.imageTokens).toMatchObject({ value: null, basis: "unmeasured" });
    expect(rows.meanContextPerTurn).toMatchObject({ value: 300_000, basis: "measured" });
    expect(built.sections.context?.notes).toContain("needs dropped images: the figures resting on them are unmeasured");
  });

  it("before any drop, the same image figure is measured", async () => {
    const built = await report({ sections: ["context"] });
    const images = built.sections.context?.rows.find((row) => row.figure === "imageTokens");
    expect(images?.basis).toBe("estimated");
    expect(images?.value).toBeGreaterThan(0);
  });
});

describe("capture", () => {
  it("records no usage block once it is dropped, and does not call it missing", async () => {
    await mkdir(storeDir, { recursive: true });
    const kept = await captureSnapshot({ rootDir: home, projectsDir: join(home, "projects"), trigger: "on-demand", ts: CAPTURE, transcriptRoot: transcripts });
    expect(kept.usage?.figures.turns).toBe(2);

    await drop("snapshot:usage");
    const dropped = await captureSnapshot({ rootDir: home, projectsDir: join(home, "projects"), trigger: "on-demand", ts: CAPTURE, transcriptRoot: transcripts });
    expect(dropped.usage).toBeUndefined();
    expect(dropped.missing).not.toContain("usage");
  });

  it("marks the usage figures resting on a dropped field unmeasured", async () => {
    await drop("contextSize");
    const record = await captureSnapshot({ rootDir: home, projectsDir: join(home, "projects"), trigger: "on-demand", ts: CAPTURE, transcriptRoot: transcripts });
    expect(record.usage?.figures.meanContextPerTurn).toEqual({ value: null, basis: "unmeasured" });
    expect(record.usage?.figures.firstTurn.basis).toBe("unmeasured");
    expect(record.usage?.figures.subagentMultiplier.basis).not.toBe("unmeasured");
  });
});
