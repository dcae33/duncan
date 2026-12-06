import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Mock config: dedup.ts -> metadata.ts -> utils/files.ts -> config.ts (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { parseMemoryPointers, renderTitleBlocks } from "../recall";
import { classifyAgainstSubstrate } from "../self-improving/dedup";

/** A topic memory stands in for the rules it absorbed: as a rule at session start, and to dedup. */

describe("a topic at session start", () => {
  it("counts as a rule, so project notes give way first", () => {
    const pointers = parseMemoryPointers(
      [
        `- [${"A project note with a long enough title ".repeat(2)}](project_note.md) — detail`,
        `- [${"A topic with a long enough title ".repeat(2)}](topic_commits.md) — detail`,
      ].join("\n"),
    );
    const out = renderTitleBlocks([{ header: ["## Index"], pointers }], 120);
    expect(out).toContain("A topic with");
    expect(out).not.toContain("A project note");
  });
});

describe("a topic against dedup", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "memory-topics-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("answers for the keys of the rules it absorbed, as a patch, and not for others", async () => {
    const topic = join(dir, "topic_commits.md");
    await writeFile(
      topic,
      '---\nname: topic-commits\ndescription: commits\nmetadata:\n  type: feedback\n  dedup-keys: ["feedback:commit-messages-one-line"]\n---\n\nThe body.\n',
      "utf-8",
    );
    const known = await classifyAgainstSubstrate({ dedupKey: "feedback:commit-messages-one-line", change: "Another way to say it." }, [topic]);
    expect(known).toEqual({ classification: "patch", match: topic });
    const unknown = await classifyAgainstSubstrate({ dedupKey: "feedback:something-else", change: "x" }, [topic]);
    expect(unknown).toEqual({ classification: "new" });
  });
});
