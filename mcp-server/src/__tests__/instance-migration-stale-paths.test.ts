import { readFile } from "node:fs/promises";
import { join } from "node:path";

// plan -> host-files -> host-settings -> utils/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { findMovedMentions } from "../instance-migration/stale-paths";
import { planMigration, summarizePlan, type MigrationPlan } from "../instance-migration/plan";
import { fingerprint } from "./helpers/install-fixture";
import { OLD_COMMAND, makeOldInstance, type OldInstanceFixture } from "./helpers/old-instance-fixture";

describe("mentions of paths that no longer resolve", () => {
  let fixture: OldInstanceFixture;
  let plan: MigrationPlan;
  let before: string[];

  beforeAll(async () => {
    fixture = await makeOldInstance();
    await fixture.put("workspaces/work/memory/guide.md", "Read domains/it/design-systems/acme/tokens.json and the hook .claude/hooks/load-memory.sh.\n");
    await fixture.put("workspaces/work/memory/usage.md", 'Usage: node tool.mjs "domains/it/design-systems/acme/css/theme/dark.css" --check\n');
    await fixture.put("workspaces/work/projects/shop/plans/20261101-plan.md", `Plan step: run ${OLD_COMMAND} validate and domains/it/tools/convert.mjs.\n`);
    before = [...fingerprint(fixture.oldRoot), ...fingerprint(fixture.newRoot)];
    plan = await planMigration({ oldRoot: fixture.oldRoot, engineDir: fixture.engineDir });
  });
  afterAll(() => fixture.cleanup());

  it("lists the old command and a moved tool of a memory file, each with the path that resolves now", () => {
    const note = plan.stale.files.find((file) => file.file === "workspaces/work/memory/note.md");
    expect(note?.mentions).toEqual([
      { line: 1, mention: OLD_COMMAND, now: "./duncan" },
      { line: 1, mention: "domains/it/tools/convert.mjs", now: "workspaces/work/tools/convert.mjs" },
    ]);
    expect(plan.stale.files.find((file) => file.file === "workspaces/work/memory/MEMORY.md")?.mentions[0]).toMatchObject({ now: "./duncan" });
  });

  it("lists a moved design system and an engine file that now sits in the engine folder", () => {
    const guide = plan.stale.files.find((file) => file.file === "workspaces/work/memory/guide.md");
    expect(guide?.mentions.map((mention) => mention.now)).toEqual(["workspaces/work/design-systems/acme/tokens.json", `engine/${plan.version}/.claude/hooks/load-memory.sh`]);
  });

  it("lists a file under a moved folder with the rest of its path kept", () => {
    const usage = plan.stale.files.find((file) => file.file === "workspaces/work/memory/usage.md");
    expect(usage?.mentions).toEqual([{ line: 1, mention: "domains/it/design-systems/acme/css/theme/dark.css", now: "workspaces/work/design-systems/acme/css/theme/dark.css" }]);
  });

  it("only counts records by folder and lists none line by line", () => {
    expect(plan.stale.files.some((file) => file.file.includes("/decisions/") || file.file.includes("/plans/"))).toBe(false);
    expect(plan.stale.records).toEqual([
      { folder: "workspaces/work/decisions", files: 1, mentions: 1 },
      { folder: "workspaces/work/projects/shop/plans", files: 1, mentions: 2 },
    ]);
    expect(summarizePlan(plan).stale).toMatchObject({ files: expect.any(Number), records: plan.stale.records });
  });

  it("rewrites nothing in either folder", async () => {
    expect([...fingerprint(fixture.oldRoot), ...fingerprint(fixture.newRoot)]).toEqual(before);
    expect(await readFile(join(fixture.oldRoot, "workspaces/work/memory/note.md"), "utf-8")).toContain(OLD_COMMAND);
  });
});

describe("matching a text against a table of moved paths", () => {
  const moved = new Map([
    ["workspaces/home/projects", "workspaces/main/projects"],
    ["workspaces/home/projects/billing", "workspaces/crm/projects/billing"],
    ["tools/convert.mjs", "workspaces/main/tools/convert.mjs"],
  ]);

  it("matches a file three folders under a moved folder inside a quoted string", () => {
    expect(findMovedMentions('const file = "workspaces/home/projects/orders-api/state/notes/plan.md";', moved)).toEqual([
      { line: 1, mention: "workspaces/home/projects/orders-api/state/notes/plan.md", now: "workspaces/main/projects/orders-api/state/notes/plan.md" },
    ]);
  });

  it("matches the same after other text on the line, and on each line", () => {
    expect(findMovedMentions("Usage: cli open --from ./workspaces/home/projects/orders-api/plans/a.md, then\nsee workspaces/home/projects/orders-api/b.md.", moved)).toEqual([
      { line: 1, mention: "workspaces/home/projects/orders-api/plans/a.md", now: "workspaces/main/projects/orders-api/plans/a.md" },
      { line: 2, mention: "workspaces/home/projects/orders-api/b.md", now: "workspaces/main/projects/orders-api/b.md" },
    ]);
  });

  it("takes the longest moved prefix", () => {
    expect(findMovedMentions("workspaces/home/projects/billing/state/meta.yaml", moved)[0].now).toBe("workspaces/crm/projects/billing/state/meta.yaml");
  });

  it("does not match a sibling folder whose name only starts the same way", () => {
    expect(findMovedMentions("workspaces/home/projects-archive/orders-api/a.md and tools/convert.mjs.bak/x", moved)).toEqual([]);
  });

  it("keeps an exact match as it was", () => {
    expect(findMovedMentions("run tools/convert.mjs now", moved)).toEqual([{ line: 1, mention: "tools/convert.mjs", now: "workspaces/main/tools/convert.mjs" }]);
  });

  it("strips a root prefix and skips reserved stretches when asked", () => {
    const line = "/old/root/workspaces/home/projects/orders-api/a.md";
    expect(findMovedMentions(line, moved, { rootPrefix: "/old/root" })[0].mention).toBe("workspaces/home/projects/orders-api/a.md");
    expect(findMovedMentions(line, moved, { rootPrefix: "/old/root", reserved: [{ start: 0, end: line.length }] })).toEqual([]);
  });
});
