import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Mock config: dedup.ts -> metadata.ts -> utils/files.ts -> config.ts (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { classifyAgainstSubstrate } from "../self-improving/dedup";

describe("dedup classifier", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "si-dedup-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  async function writeEntry(name: string, dedupKey: string, body: string): Promise<string> {
    const file = join(dir, name);
    await writeFile(
      file,
      ["---", `dedup-key: ${dedupKey}`, "source: operator", "---", body].join("\n"),
      "utf-8",
    );
    return file;
  }

  it("classifies an absent key as new", async () => {
    const existing = await writeEntry("a.md", "pref:tabs", "uses tabs");
    const result = await classifyAgainstSubstrate(
      { dedupKey: "pref:spaces", change: "uses spaces" },
      [existing],
    );
    expect(result.classification).toBe("new");
    expect(result.match).toBeUndefined();
  });

  it("classifies a matching key with differing body as patch", async () => {
    const existing = await writeEntry("a.md", "pref:names", "use short names");
    const result = await classifyAgainstSubstrate(
      { dedupKey: "pref:names", change: "use descriptive names, including loop iterators" },
      [existing],
    );
    expect(result.classification).toBe("patch");
    expect(result.match).toBe(existing);
  });

  it("classifies a matching key with the same body as duplicate", async () => {
    const body = "use descriptive variable names";
    const existing = await writeEntry("a.md", "pref:names", body);
    const result = await classifyAgainstSubstrate(
      { dedupKey: "pref:names", change: `  ${body}\n` },
      [existing],
    );
    expect(result.classification).toBe("duplicate");
    expect(result.match).toBe(existing);
  });

  it("ignores unreadable/missing substrate files", async () => {
    const result = await classifyAgainstSubstrate(
      { dedupKey: "pref:x", change: "x" },
      [join(dir, "does-not-exist.md")],
    );
    expect(result.classification).toBe("new");
  });
});
