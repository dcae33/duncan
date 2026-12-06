import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import * as fsp from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Wrapped rather than replaced, so the store really writes and the test can count how often it
// opened a file to do so.
jest.mock("node:fs/promises", () => {
  const actual = jest.requireActual("node:fs/promises");
  return { ...actual, appendFile: jest.fn(actual.appendFile) };
});

import type { AgentEvent } from "../metrics/agent-event";
import {
  appendAgentEvents,
  monthFilePath,
  readAgentEvents,
  storedMonths,
} from "../metrics/agent-event-store";

let storeDir: string;

beforeEach(async () => {
  storeDir = join(await mkdtemp(join(tmpdir(), "agent-events-")), "assistant", "metrics", "agent-events");
  (fsp.appendFile as unknown as jest.Mock).mockClear();
});

afterEach(async () => {
  await rm(join(storeDir, "..", "..", ".."), { recursive: true, force: true });
});

function call(ts: string, id: string): AgentEvent {
  return { v: 1, kind: "tool-call", host: "h", sessionId: "s1", ts, tool: "Read", toolUseId: id };
}

describe("appendAgentEvents", () => {
  it("files each event under the month of its own timestamp", async () => {
    const result = await appendAgentEvents(storeDir, [
      call("2026-09-30T23:59:59.000Z", "a"),
      call("2026-10-01T00:00:00.000Z", "b"),
      call("2026-10-13T09:00:00.000Z", "c"),
    ]);
    expect(result).toEqual({ written: 3, failedMonths: [] });
    expect(await storedMonths(storeDir)).toEqual(["2026-09", "2026-10"]);

    const october = (await readFile(monthFilePath(storeDir, "2026-10"), "utf-8")).trim().split("\n");
    expect(october.map((line) => JSON.parse(line).toolUseId)).toEqual(["b", "c"]);
  });

  it("appends a backfill-sized batch with one write per month, not one per event", async () => {
    const events: AgentEvent[] = [];
    for (let i = 0; i < 20000; i++) {
      const day = i < 12000 ? "2026-09-15" : "2026-10-02";
      events.push(call(`${day}T10:00:00.000Z`, `tu_${i}`));
    }
    const result = await appendAgentEvents(storeDir, events);
    expect(result.written).toBe(20000);
    expect(fsp.appendFile).toHaveBeenCalledTimes(2);

    const { events: read, skipped } = await readAgentEvents(storeDir);
    expect(skipped).toBe(0);
    expect(read).toHaveLength(20000);
  });

  it("reports a month it could not write instead of throwing", async () => {
    await mkdir(storeDir, { recursive: true });
    // A directory where the month file should be makes the append fail.
    await mkdir(monthFilePath(storeDir, "2026-08"));
    const result = await appendAgentEvents(storeDir, [
      call("2026-08-20T10:00:00.000Z", "a"),
      call("2026-09-01T10:00:00.000Z", "b"),
    ]);
    expect(result).toEqual({ written: 1, failedMonths: ["2026-08"] });
  });
});

describe("readAgentEvents", () => {
  it("skips and counts a bad line without losing the rest of the month", async () => {
    await mkdir(storeDir, { recursive: true });
    await writeFile(
      monthFilePath(storeDir, "2026-10"),
      [
        JSON.stringify(call("2026-10-01T10:00:00.000Z", "a")),
        "{not json",
        JSON.stringify({ v: 1, kind: "tool-call", host: "h", sessionId: "s1", ts: "2026-10-01T11:00:00.000Z" }),
        "",
        JSON.stringify(call("2026-10-02T10:00:00.000Z", "b")),
      ].join("\n"),
    );
    const { events, skipped } = await readAgentEvents(storeDir);
    expect(events.map((event) => event.toolUseId)).toEqual(["a", "b"]);
    expect(skipped).toBe(2);
  });

  it("opens only the months a since/until window reaches, and filters inside them", async () => {
    await appendAgentEvents(storeDir, [
      call("2026-08-20T10:00:00.000Z", "aug"),
      call("2026-09-10T10:00:00.000Z", "sep-early"),
      call("2026-09-25T10:00:00.000Z", "sep-late"),
      call("2026-10-05T10:00:00.000Z", "oct"),
    ]);
    const window = await readAgentEvents(storeDir, { since: "2026-09-20", until: "2026-10-01" });
    expect(window.monthsRead).toEqual(["2026-09"]);
    expect(window.events.map((event) => event.toolUseId)).toEqual(["sep-late"]);

    const months = await readAgentEvents(storeDir, { months: ["2026-08", "2026-10"] });
    expect(months.events.map((event) => event.toolUseId)).toEqual(["aug", "oct"]);
  });

  it("reads a store that does not exist yet as empty", async () => {
    expect(await readAgentEvents(join(storeDir, "nowhere"))).toEqual({ events: [], skipped: 0, monthsRead: [] });
  });
});
