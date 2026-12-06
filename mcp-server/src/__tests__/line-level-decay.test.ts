// retire -> utils/files -> config (import.meta); mocked so the suite can load.
jest.mock("../config.js", () => ({ config: {} }));

import { parseLineItems, detectStaleLines } from "../self-improving/line-items";
import { archiveLine } from "../self-improving/retire";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CONVENTIONS_MD = `# Conventions

## Standards
- Human IT standard with no provenance that must never be parsed. <!-- added: 2020-01-01 -->

## Learned Conventions

Accreted by the self-improving loop (operator-approved).

- Name the dimension, not the value. <!-- source: self-improving-loop; added: 2026-06-15; dedup-key: convention:name-the-axis -->
- Comments explain the non-obvious why. <!-- source: self-improving-loop; added: 2026-06-15; complemented: 2026-06-19; dedup-key: convention:shared-code-comments -->
- A convention with no provenance date at all should be skipped.
`;

const PROFILE_MD = `# Profile

## Identity
- **Name**: Alex Rivera
- **Role**: Information Systems Assistant
`;

describe("parseLineItems (FR-001)", () => {
  test("one item per dated Learned-Conventions bullet, with stable id and max(added, complemented) freshness", () => {
    const items = parseLineItems(CONVENTIONS_MD, "domains/it/conventions.md", "Learned Conventions");
    expect(items).toHaveLength(2); // the dateless third bullet is skipped

    const byAxis = items.find((item) => item.id === "convention:name-the-axis");
    expect(byAxis?.freshness).toBe("2026-06-15");
    expect(byAxis?.text).not.toMatch(/<!--/); // provenance stripped

    const byComments = items.find((item) => item.id === "convention:shared-code-comments");
    expect(byComments?.freshness).toBe("2026-06-19"); // complemented beats added
  });

  test("only the Learned Conventions section is read — the human Standards above it is ignored", () => {
    const items = parseLineItems(CONVENTIONS_MD, "domains/it/conventions.md", "Learned Conventions");
    expect(items.some((item) => /Human IT standard/.test(item.text))).toBe(false);
    expect(items.some((item) => item.freshness === "2020-01-01")).toBe(false);
  });

  test("a dateless bullet yields no item (never a fabricated date)", () => {
    const items = parseLineItems(CONVENTIONS_MD, "domains/it/conventions.md", "Learned Conventions");
    expect(items.some((item) => /no provenance date/.test(item.text))).toBe(false);
  });

  test("profile bullets without provenance dates yield no items", () => {
    expect(parseLineItems(PROFILE_MD, "assistant/profile.md")).toEqual([]);
  });

  test("a missing file or section yields an empty list and no error", () => {
    expect(parseLineItems("", "assistant/profile.md")).toEqual([]);
    expect(parseLineItems("# Only standards\n\n## Standards\n- x\n", "domains/it/conventions.md", "Learned Conventions")).toEqual([]);
  });

  test("dedup-key absent → a content slug is used as the stable id", () => {
    const md = `## Learned Conventions\n- Prefer composition over inheritance. <!-- added: 2026-01-01 -->\n`;
    const items = parseLineItems(md, "domains/it/conventions.md", "Learned Conventions");
    expect(items).toHaveLength(1);
    expect(items[0].id).toBe("prefer-composition-over-inheritance");
  });
});

describe("detectStaleLines (FR-002)", () => {
  const items = [
    { file: "domains/it/conventions.md", id: "convention:old", freshness: "2026-01-01", text: "Old convention." },
    { file: "domains/it/conventions.md", id: "convention:fresh", freshness: "2026-06-20", text: "Fresh convention." },
  ];

  test("a line older than the staleness window is flagged with a line-appropriate reason", () => {
    const candidates = detectStaleLines(items, { now: "2026-06-30", stalenessDays: 90 });
    expect(candidates).toHaveLength(1); // only the old one
    const flagged = candidates[0];
    expect(flagged.path).toBe("domains/it/conventions.md#convention:old");
    expect(flagged.reason).toMatch(/never reinforced — still relevant\?/);
    expect(flagged.reason).not.toMatch(/unused for/); // not the use-based file-staleness phrasing
    expect(flagged.idleDays).toBeGreaterThan(90);
  });

  test("a recently added or reinforced line is not flagged", () => {
    const candidates = detectStaleLines(items, { now: "2026-06-30", stalenessDays: 90 });
    expect(candidates.some((candidate) => candidate.path.endsWith("convention:fresh"))).toBe(false);
  });

  test("most-idle-first ordering is preserved", () => {
    const many = [
      { file: "f", id: "a", freshness: "2026-05-01", text: "a" },
      { file: "f", id: "b", freshness: "2026-01-01", text: "b" },
      { file: "f", id: "c", freshness: "2026-03-01", text: "c" },
    ];
    const candidates = detectStaleLines(many, { now: "2026-12-31", stalenessDays: 30 });
    const idle = candidates.map((candidate) => candidate.idleDays);
    expect(idle).toEqual([...idle].sort((left, right) => right - left));
  });
});

describe("archiveLine (FR-004)", () => {
  async function setup() {
    const dir = await mkdtemp(join(tmpdir(), "line-decay-"));
    const file = join(dir, "conventions.md");
    await writeFile(
      file,
      "# C\n\n## Learned Conventions\n- Old rule. <!-- added: 2026-01-01; dedup-key: convention:old -->\n- Keep rule. <!-- added: 2026-06-28; dedup-key: convention:keep -->\n",
    );
    return { file };
  }

  test("removes exactly the target line, archives it, leaves the rest intact and parseable", async () => {
    const { file } = await setup();
    const result = await archiveLine(`${file}#convention:old`, {
      approved: true,
      date: "2026-06-30",
      reason: "added/reinforced 180d ago",
    });

    const remaining = await readFile(file, "utf8");
    expect(remaining).not.toMatch(/Old rule/);
    expect(remaining).toMatch(/Keep rule/); // sibling untouched
    expect(remaining).toMatch(/## Learned Conventions/); // section intact
    expect(parseLineItems(remaining, file, "Learned Conventions").map((item) => item.id)).toEqual([
      "convention:keep",
    ]);

    const archived = await readFile(result.archivedTo, "utf8");
    expect(archived).toMatch(/Old rule/);
    expect(archived).toMatch(/decayed 2026-06-30/);
  });

  test("refuses without approval and on an unknown line, never deleting", async () => {
    const { file } = await setup();
    await expect(
      archiveLine(`${file}#convention:old`, { approved: false, date: "2026-06-30" }),
    ).rejects.toThrow(/not approved/);
    await expect(
      archiveLine(`${file}#convention:nope`, { approved: true, date: "2026-06-30" }),
    ).rejects.toThrow(/not found/);
    expect(await readFile(file, "utf8")).toMatch(/Old rule/); // untouched after refusals
  });

  test("a re-scan no longer flags the archived line", async () => {
    const { file } = await setup();
    await archiveLine(`${file}#convention:old`, { approved: true, date: "2026-06-30", reason: "stale" });
    const remaining = await readFile(file, "utf8");
    const candidates = detectStaleLines(parseLineItems(remaining, file, "Learned Conventions"), {
      now: "2026-12-31",
      stalenessDays: 30,
    });
    expect(candidates.some((candidate) => candidate.path.endsWith("convention:old"))).toBe(false);
  });
});
