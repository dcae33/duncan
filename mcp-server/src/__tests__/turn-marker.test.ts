import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ACTIVITY_EVENTS_PATH, readActivityEvents, type ActivityEvent } from "../activity/store";
import { MARKER_PROJECT, emitTurnMarker, sessionOf } from "../activity/turn-marker";
import {
  mergeIntervals,
  sessionize,
  waitingIntervals,
  waitingWithinWindows,
} from "../activity/derive";
import { hasBuild, installEngineFolder } from "./helpers/hook-fixture";

let home: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "turn-marker-"));
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

const logPath = (): string => join(home, ACTIVITY_EVENTS_PATH);

describe("the emitter", () => {
  it("appends a marker carrying the session as ref", async () => {
    const ok = await emitTurnMarker("turn-end", JSON.stringify({ session_id: "sess-1" }), {
      rootDir: home,
      ts: "2026-08-20T10:00:00.000Z",
    });
    expect(ok).toBe(true);

    const { events } = await readActivityEvents(logPath());
    expect(events).toEqual([
      {
        v: 1,
        ts: "2026-08-20T10:00:00.000Z",
        kind: "turn-end",
        project: MARKER_PROJECT,
        ref: "sess-1",
      },
    ]);
  });

  it("appends without a ref when stdin is garbage or offers no session", async () => {
    await emitTurnMarker("turn-start", "not json at all", { rootDir: home, ts: "2026-08-20T10:01:00.000Z" });
    await emitTurnMarker("turn-start", JSON.stringify({ other: 1 }), { rootDir: home, ts: "2026-08-20T10:02:00.000Z" });

    const { events } = await readActivityEvents(logPath());
    expect(events).toHaveLength(2);
    expect(events.every((event) => event.ref === undefined)).toBe(true);
    expect(events.every((event) => event.project === MARKER_PROJECT)).toBe(true);
  });

  it("shrugs at an unwritable store, never throwing", async () => {
    const blocked = join(home, "assistant");
    await mkdir(home, { recursive: true });
    await writeFile(blocked, "occupied", "utf-8");
    await expect(
      emitTurnMarker("turn-end", "{}", { rootDir: home }),
    ).resolves.toBe(false);
  });

  it("reads a session id only from the shape the harness sends", () => {
    expect(sessionOf(JSON.stringify({ session_id: "abc" }))).toBe("abc");
    expect(sessionOf(JSON.stringify({ session_id: 42 }))).toBe("");
    expect(sessionOf("")).toBe("");
    expect(sessionOf("[1,2]")).toBe("");
  });
});

// ---------------------------------------------------------------------------
// The waiting clock's arithmetic
// ---------------------------------------------------------------------------

function marker(kind: "turn-start" | "turn-end", ts: string, session = "s1"): ActivityEvent {
  return { v: 1, ts, kind, project: MARKER_PROJECT, ref: session };
}

function work(ts: string, project = "demo"): ActivityEvent {
  return { v: 1, ts, kind: "task-status", project };
}

describe("waiting intervals", () => {
  it("pairs an end to the next start within a session", () => {
    expect(
      waitingIntervals([
        marker("turn-end", "2026-08-20T10:00:00.000Z"),
        marker("turn-start", "2026-08-20T10:05:00.000Z"),
      ]),
    ).toEqual([
      { start: "2026-08-20T10:00:00.000Z", end: "2026-08-20T10:05:00.000Z", durationMs: 300_000 },
    ]);
  });

  it("lets a later stop overwrite an earlier one — waiting begins when the agent finally goes quiet", () => {
    const [interval] = waitingIntervals([
      marker("turn-end", "2026-08-20T10:00:00.000Z"),
      marker("turn-end", "2026-08-20T10:02:00.000Z"),
      marker("turn-start", "2026-08-20T10:05:00.000Z"),
    ]);
    expect(interval.start).toBe("2026-08-20T10:02:00.000Z");
    expect(interval.durationMs).toBe(180_000);
  });

  it("ignores a trailing open wait — only closed waits have a duration", () => {
    expect(waitingIntervals([marker("turn-end", "2026-08-20T10:00:00.000Z")])).toEqual([]);
  });

  it("pairs per session, so parallel sessions never close each other's waits", () => {
    const intervals = waitingIntervals([
      marker("turn-end", "2026-08-20T10:00:00.000Z", "a"),
      marker("turn-start", "2026-08-20T10:01:00.000Z", "b"),
      marker("turn-start", "2026-08-20T10:10:00.000Z", "a"),
    ]);
    expect(intervals).toEqual([
      { start: "2026-08-20T10:00:00.000Z", end: "2026-08-20T10:10:00.000Z", durationMs: 600_000 },
    ]);
  });

  it("merges overlapping waits into a union — the same minute waited twice is one minute", () => {
    const union = mergeIntervals([
      { start: "2026-08-20T10:00:00.000Z", end: "2026-08-20T10:06:00.000Z", durationMs: 360_000 },
      { start: "2026-08-20T10:04:00.000Z", end: "2026-08-20T10:08:00.000Z", durationMs: 240_000 },
    ]);
    expect(union).toEqual([
      { start: "2026-08-20T10:00:00.000Z", end: "2026-08-20T10:08:00.000Z", durationMs: 480_000 },
    ]);
  });
});

describe("markers and windows", () => {
  it("never lets markers form or join windows", () => {
    const windows = sessionize([
      marker("turn-end", "2026-08-20T10:00:00.000Z"),
      work("2026-08-20T10:01:00.000Z"),
      marker("turn-start", "2026-08-20T10:02:00.000Z"),
      work("2026-08-20T10:03:00.000Z"),
    ]);
    expect(windows).toHaveLength(1);
    expect(windows[0].project).toBe("demo");
    expect(windows[0].events.every((event) => event.kind === "task-status")).toBe(true);
  });

  it("counts as dead a quiet wait's overlap with a window", () => {
    // The operator's exact scenario: a ten-minute window, the agent quiet from 10:05, the answer
    // arriving 10:09, nothing running in between — four minutes of the window were not work.
    const log = [
      work("2026-08-20T10:00:00.000Z"),
      work("2026-08-20T10:04:00.000Z"),
      work("2026-08-20T10:10:00.000Z"),
    ];
    const covered = waitingWithinWindows(
      sessionize(log),
      [{ start: "2026-08-20T10:05:00.000Z", end: "2026-08-20T10:09:00.000Z", durationMs: 240_000 }],
      log,
    );
    expect(covered).toBe(240_000);
  });

  it("keeps a delegated implementer's stretch counted through the operator's wait", () => {
    // The operator answers nothing between 10:00 and 10:30, but the implementer keeps emitting:
    // the wait has events strictly inside it, so something was running and it subtracts nothing —
    // conservative on purpose, misclassified work being the costlier mistake.
    const log = [
      work("2026-08-20T10:00:00.000Z"),
      work("2026-08-20T10:10:00.000Z"),
      work("2026-08-20T10:20:00.000Z"),
      work("2026-08-20T10:30:00.000Z"),
    ];
    const wait = [{ start: "2026-08-20T10:00:00.000Z", end: "2026-08-20T10:30:00.000Z", durationMs: 1_800_000 }];
    expect(waitingWithinWindows(sessionize(log), wait, log)).toBe(0);
  });

  it("never subtracts the absence after a window's last signal", () => {
    // Two boundary facts the rule guarantees. A quiet wait beginning exactly at the window's last
    // event subtracts nothing: the time after that event was never counted as active. And a wait
    // that crosses the last event contains it, so it is not quiet and subtracts nothing either.
    const log = [work("2026-08-20T10:00:00.000Z"), work("2026-08-20T10:06:00.000Z")];
    const after = waitingWithinWindows(
      sessionize(log),
      [{ start: "2026-08-20T10:06:00.000Z", end: "2026-08-20T10:30:00.000Z", durationMs: 1_440_000 }],
      log,
    );
    expect(after).toBe(0);

    const crossing = waitingWithinWindows(
      sessionize(log),
      [{ start: "2026-08-20T10:03:00.000Z", end: "2026-08-20T10:30:00.000Z", durationMs: 1_620_000 }],
      log,
    );
    expect(crossing).toBe(0);
  });
});

describe("the hook script of an install", () => {
  (hasBuild ? it : it.skip)("writes its marker under the root, not under the engine folder", async () => {
    execFileSync("bash", [join(installEngineFolder(home), "turn-marker.sh"), "start"], {
      input: JSON.stringify({ session_id: "sess-install" }),
      env: { ...process.env, CLAUDE_PROJECT_DIR: home },
    });
    const { events } = await readActivityEvents(logPath());
    expect(events.map((event) => [event.kind, event.ref])).toEqual([["turn-start", "sess-install"]]);
    expect(existsSync(join(home, "engine", "1.0.0", ACTIVITY_EVENTS_PATH))).toBe(false);
  });
});
