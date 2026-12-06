import {
  RegistryError,
  compareVersions,
  notesBetween,
  parseUpgradeNotes,
  pendingMigrations,
  planMigrations,
  runMigrations,
  validateRegistry,
  type Migration,
  type MigrationContext,
} from "../upgrade/registry";

const context: MigrationContext = { rootDir: "/nowhere", domain: "it" };

/** A migration that records what it did into `log`, and fails when told to. */
function migration(id: string, version: string, log: string[], options: { fail?: boolean } = {}): Migration {
  return {
    id,
    version,
    description: `does ${id}`,
    async plan() {
      log.push(`plan ${id}`);
      return [{ kind: "create", path: `${id}.txt` }];
    },
    async apply() {
      log.push(`apply ${id}`);
      if (options.fail) throw new Error(`${id} broke`);
      return { changed: [`${id}.txt`], needsOperator: [] };
    },
  };
}

describe("compareVersions", () => {
  it("orders numerically, not as text", () => {
    expect(compareVersions("1.0.0", "1.10.0")).toBeLessThan(0);
    expect(compareVersions("2.0.0", "1.99.99")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
  });

  it("refuses text that is not x.y.z", () => {
    expect(() => compareVersions("1.2", "1.0.0")).toThrow(RegistryError);
  });
});

describe("validateRegistry", () => {
  it("accepts an ordered list and an empty one", () => {
    const log: string[] = [];
    expect(validateRegistry([migration("001-a", "1.0.0", log), migration("002-b", "1.0.0", log), migration("003-c", "1.1.0", log)])).toHaveLength(3);
    expect(validateRegistry([])).toEqual([]);
  });

  it("refuses a repeated id, an id out of order, a bad version and a version that goes down", () => {
    const log: string[] = [];
    expect(() => validateRegistry([migration("001-a", "1.0.0", log), migration("001-a", "1.0.0", log)])).toThrow(/registered twice/);
    expect(() => validateRegistry([migration("002-b", "1.0.0", log), migration("001-a", "1.0.0", log)])).toThrow(/does not sort after/);
    expect(() => validateRegistry([migration("001-a", "latest", log)])).toThrow(/not x\.y\.z/);
    expect(() => validateRegistry([migration("001-a", "1.1.0", log), migration("002-b", "1.0.0", log)])).toThrow(/older than/);
  });
});

describe("pendingMigrations", () => {
  const log: string[] = [];
  const list = [migration("001-a", "1.0.0", log), migration("002-b", "1.0.0", log), migration("003-c", "1.1.0", log)];

  it("is everything unrecorded when nothing is recorded", () => {
    expect(pendingMigrations(list, [], "1.1.0").map((item) => item.id)).toEqual(["001-a", "002-b", "003-c"]);
  });

  it("leaves out the recorded ids", () => {
    expect(pendingMigrations(list, ["001-a"], "1.1.0").map((item) => item.id)).toEqual(["002-b", "003-c"]);
  });

  it("leaves out migrations a later engine version introduces", () => {
    expect(pendingMigrations(list, [], "1.0.0").map((item) => item.id)).toEqual(["001-a", "002-b"]);
    expect(pendingMigrations(list, [], "0.9.0")).toEqual([]);
  });

  it("is empty when everything is recorded, and ignores a recorded id it does not know", () => {
    expect(pendingMigrations(list, ["001-a", "002-b", "003-c", "009-from-the-future"], "1.1.0")).toEqual([]);
  });
});

describe("planMigrations (dry run)", () => {
  it("returns each pending migration's operations and applies nothing", async () => {
    const log: string[] = [];
    const planned = await planMigrations([migration("001-a", "1.0.0", log), migration("002-b", "1.0.0", log)], context, ["001-a"], "1.0.0");
    expect(planned).toEqual([
      { id: "002-b", version: "1.0.0", description: "does 002-b", operations: [{ kind: "create", path: "002-b.txt" }] },
    ]);
    expect(log).toEqual(["plan 002-b"]);
  });
});

describe("runMigrations", () => {
  it("applies in order and records each id after its apply", async () => {
    const log: string[] = [];
    const list = [migration("001-a", "1.0.0", log), migration("002-b", "1.0.0", log)];
    const result = await runMigrations(list, context, { applied: [], engineVersion: "1.0.0", record: (id) => log.push(`record ${id}`) });
    expect(log).toEqual(["apply 001-a", "record 001-a", "apply 002-b", "record 002-b"]);
    expect(result.applied.map((item) => item.id)).toEqual(["001-a", "002-b"]);
    expect(result.applied[0].outcome).toEqual({ changed: ["001-a.txt"], needsOperator: [] });
    expect(result.failed).toBeUndefined();
    expect(result.skipped).toEqual([]);
  });

  it("applies a migration once: a re-run skips the recorded id", async () => {
    const log: string[] = [];
    const list = [migration("001-a", "1.0.0", log)];
    const recorded: string[] = [];
    await runMigrations(list, context, { applied: recorded, engineVersion: "1.0.0", record: (id) => recorded.push(id) });
    const again = await runMigrations(list, context, { applied: recorded, engineVersion: "1.0.0", record: (id) => recorded.push(id) });
    expect(log).toEqual(["apply 001-a"]);
    expect(recorded).toEqual(["001-a"]);
    expect(again.applied).toEqual([]);
    expect(again.skipped).toEqual(["001-a"]);
  });

  it("stops at the first failure, leaves that id unrecorded and does not run the later ones", async () => {
    const log: string[] = [];
    const list = [migration("001-a", "1.0.0", log), migration("002-b", "1.0.0", log, { fail: true }), migration("003-c", "1.0.0", log)];
    const recorded: string[] = [];
    const result = await runMigrations(list, context, { applied: [], engineVersion: "1.0.0", record: (id) => recorded.push(id) });
    expect(recorded).toEqual(["001-a"]);
    expect(result.failed).toEqual({ id: "002-b", message: "002-b broke", finishedButNotRecorded: false });
    expect(result.notRun).toEqual(["003-c"]);
    expect(result.applied.map((item) => item.id)).toEqual(["001-a"]);
    expect(log).not.toContain("apply 003-c");
  });

  it("picks up at the failed migration on the next run", async () => {
    const log: string[] = [];
    const recorded: string[] = [];
    const broken = [migration("001-a", "1.0.0", log), migration("002-b", "1.0.0", log, { fail: true })];
    await runMigrations(broken, context, { applied: recorded, engineVersion: "1.0.0", record: (id) => recorded.push(id) });
    const fixed = [migration("001-a", "1.0.0", log), migration("002-b", "1.0.0", log)];
    const result = await runMigrations(fixed, context, { applied: recorded, engineVersion: "1.0.0", record: (id) => recorded.push(id) });
    expect(result.applied.map((item) => item.id)).toEqual(["002-b"]);
    expect(recorded).toEqual(["001-a", "002-b"]);
  });

  it("reports a migration that finished but could not be recorded", async () => {
    const log: string[] = [];
    const result = await runMigrations([migration("001-a", "1.0.0", log)], context, {
      applied: [],
      engineVersion: "1.0.0",
      record: () => {
        throw new Error("disk full");
      },
    });
    expect(result.applied).toEqual([]);
    expect(result.failed).toMatchObject({ id: "001-a", finishedButNotRecorded: true });
    expect(result.failed?.message).toMatch(/disk full/);
  });
});

describe("upgrade notes", () => {
  const text = [
    "# Upgrade notes",
    "",
    "Intro text.",
    "",
    "## 1.1.0 (2026-12-01)",
    "",
    "Check the config.",
    "",
    "### Detail",
    "",
    "Sub heading text stays in the section.",
    "",
    "## 1.0.0",
    "",
    "Commit the move.",
    "",
    "## Not a version",
    "",
    "Ignored.",
    "",
  ].join("\n");

  it("reads one section per version heading and keeps sub-headings inside it", () => {
    const notes = parseUpgradeNotes(text);
    expect(notes.map((note) => note.version)).toEqual(["1.1.0", "1.0.0"]);
    expect(notes[0].text).toContain("### Detail");
    expect(notes[1].text).toBe("Commit the move.");
  });

  it("returns the versions after the recorded one up to the engine's, oldest first", () => {
    const notes = parseUpgradeNotes(text);
    expect(notesBetween(notes, "0.9.0", "1.1.0").map((note) => note.version)).toEqual(["1.0.0", "1.1.0"]);
    expect(notesBetween(notes, "1.0.0", "1.1.0").map((note) => note.version)).toEqual(["1.1.0"]);
    expect(notesBetween(notes, "0.9.0", "1.0.0").map((note) => note.version)).toEqual(["1.0.0"]);
    expect(notesBetween(notes, "1.1.0", "1.1.0")).toEqual([]);
  });

  it("reads an empty file as no notes", () => {
    expect(parseUpgradeNotes("")).toEqual([]);
  });
});
