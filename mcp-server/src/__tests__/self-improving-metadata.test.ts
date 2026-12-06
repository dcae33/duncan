import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// metadata.ts reuses utils/files.ts, which imports config.ts (uses import.meta).
// Mock config so ts-jest never transforms config.ts under the test module target,
// matching the pattern in the other suites. The helpers don't read config.
jest.mock("../config.js", () => ({ config: {} }));

import {
  validateMetadata,
  splitFrontmatter,
  recordUse,
  readMetadata,
} from "../self-improving/metadata";

describe("metadata schema", () => {
  it("validates a complete frontmatter block", () => {
    const result = validateMetadata({
      source: "self-improving-loop",
      added: "2026-06-08",
      evidence: ["session:abc#3"],
      "last-confirmed": "2026-06-08",
      "last-used": "2026-06-08",
      "use-count": 4,
      "dedup-key": "pref:descriptive-names",
      applicability: { projects: ["billing"], stacks: ["angular"] },
    });
    expect(result).toEqual({ valid: true, errors: [] });
  });

  it("accepts and round-trips a provisional marker", () => {
    const result = validateMetadata({
      source: "self-improving-loop",
      added: "2026-06-08",
      evidence: ["session:abc#3"],
      "use-count": 0,
      provisional: true,
      "dedup-key": "skill:port-check",
    });
    expect(result.valid).toBe(true);
  });

  it("defaults use-count and tolerates a minimal block", () => {
    const result = validateMetadata({
      source: "operator",
      added: "2026-06-08",
      evidence: ["session:abc#1"],
      "dedup-key": "k",
    });
    expect(result.valid).toBe(true);
  });

  it("rejects a non-ISO added date", () => {
    const result = validateMetadata({
      source: "operator",
      added: "June 8th",
      evidence: ["x"],
      "dedup-key": "k",
    });
    expect(result.valid).toBe(false);
    expect(result.errors.join(" ")).toMatch(/added/);
  });

  it("rejects missing evidence", () => {
    const result = validateMetadata({
      source: "operator",
      added: "2026-06-08",
      evidence: [],
      "dedup-key": "k",
    });
    expect(result.valid).toBe(false);
    expect(result.errors.join(" ")).toMatch(/evidence/);
  });
});

describe("metadata helpers", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "si-metadata-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const body = "# A Skill\n\nLine one.\n\n- bullet with `code`\n- ---not a fence---\n\nDone.\n";
  const original = [
    "---",
    "source: operator",
    "added: 2026-06-08",
    "evidence:",
    "  - session:abc#1",
    "dedup-key: k",
    "use-count: 2",
    "---",
    body,
  ].join("\n");

  it("splits frontmatter from body, leaving the body intact", () => {
    const split = splitFrontmatter(original);
    expect(split.frontmatter["source"]).toBe("operator");
    expect(split.frontmatter["use-count"]).toBe(2);
    expect(split.body).toBe(body);
  });

  it("recordUse updates last-used and use-count without touching the body", async () => {
    const file = join(dir, "skill.md");
    await writeFile(file, original, "utf-8");

    await recordUse(file, "2026-06-09");

    const after = await readFile(file, "utf-8");
    const split = splitFrontmatter(after);
    expect(split.frontmatter["use-count"]).toBe(3);
    expect(split.frontmatter["last-used"]).toBe("2026-06-09");
    // Body content is preserved exactly.
    expect(split.body).toBe(body);
  });

  it("treats a document with no frontmatter as all body", async () => {
    const file = join(dir, "plain.md");
    await writeFile(file, "no frontmatter here\n", "utf-8");
    const split = await readMetadata(file);
    expect(split.frontmatter).toEqual({});
    expect(split.body).toBe("no frontmatter here\n");
  });
});
