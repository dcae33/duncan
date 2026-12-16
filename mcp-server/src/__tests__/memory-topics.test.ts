import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Mock config: dedup.ts -> metadata.ts -> utils/files.ts -> config.ts (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { parseMemoryPointers, renderTitleBlocks } from "../recall";
import { classifyAgainstSubstrate } from "../self-improving/dedup";
import { scanMemory } from "../memory/scan";
import { mkdirSync } from "node:fs";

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

describe("a topic with a trigger, beside a core rule", () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "memory-topics-core-"));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("names the core rule as one a moment could hold, by the topic's rule or its heading", async () => {
    const dir = join(root, "workspaces", "work");
    mkdirSync(join(dir, "memory"), { recursive: true });
    await writeFile(join(root, "instance.yaml"), "version: 1\ndefault: work\nworkspaces:\n  - name: work\n    path: workspaces/work\n");
    await writeFile(join(dir, "memory", "CORE.md"), "## Commits\n- A message is one short line.\n\n## Answers\n- Keep each answer plain and short.\n");
    await writeFile(join(dir, "memory", "topic_commits.md"), "---\nname: topic-commits\ndescription: Commits.\nmetadata:\n  type: feedback\n  triggers:\n    prompts: [commit]\n  rule: One short line, no body.\n---\n\nBody.\n");
    await writeFile(join(dir, "memory", "topic_plain.md"), "---\nname: topic-plain\ndescription: Plain words.\nmetadata:\n  type: feedback\n  rule: Keep each answer plain.\n---\n\nBody.\n");
    const workspace = { name: "work", sphere: "work", boundary: "never-leaves" as const, path: "workspaces/work", dir, projectsDir: join(dir, "projects"), personalDir: dir };
    const scan = scanMemory({ mode: "instance", rootDir: root, default: "work", workspaces: [workspace] }, workspace, new Date("2026-12-16T10:00:00Z"));
    expect(scan.always.candidates).toEqual([{ line: "- A message is one short line.", file: "workspaces/work/memory/CORE.md", could: "moment", why: "its topic, topic_commits, carries a trigger already" }]);
  });
});
