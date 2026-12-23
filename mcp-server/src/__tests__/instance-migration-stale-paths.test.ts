import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// plan -> host-files -> host-settings -> utils/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { findStalePaths } from "../instance-migration/stale-paths";
import { planMigration, summarizePlan, type MigrationPlan } from "../instance-migration/plan";
import { findMovedMentions } from "../workspaces/moved-mentions";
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

describe("mentions of the root the instance lived at, with a copy as the source", () => {
  const LIVED_AT = "/home/jane/instances/billing-home";
  const HOME = "/home/jane";
  let fixture: OldInstanceFixture;
  let plain: MigrationPlan;
  let keeping: MigrationPlan;
  const mentionsOf = (plan: MigrationPlan, file: string) => plan.stale.files.find((entry) => entry.file === file)?.mentions;

  beforeAll(async () => {
    fixture = await makeOldInstance();
    await fixture.put("workspaces/work/memory/absolute.md", `Run ${LIVED_AT}/domains/it/tools/convert.mjs now.\n`);
    await fixture.put("workspaces/work/memory/home.md", "Run ~/instances/billing-home/domains/it/tools/convert.mjs now.\n");
    await fixture.put("workspaces/work/memory/unmoved.md", `The repository is at ${LIVED_AT}/codebases/shop/index.js. See also ~/instances/billing-home/codebases/shop.\nThe root itself: ${LIVED_AT}.\n`);
    await fixture.put("workspaces/work/memory/elsewhere.md", "Another install at /home/jane/instances/billing-home-old/codebases/shop/index.js stays.\n");
    await fixture.put("workspaces/work/decisions/d2.md", `Decided in ${LIVED_AT}/codebases/shop/index.js.\n`);
    plain = await planMigration({ oldRoot: fixture.oldRoot, engineDir: fixture.engineDir, livedAt: LIVED_AT, homeFolder: HOME });
    keeping = await planMigration({ oldRoot: fixture.oldRoot, engineDir: fixture.engineDir, livedAt: LIVED_AT, homeFolder: HOME, keepName: true });
  });
  afterAll(() => fixture.cleanup());

  it("lists an absolute mention of a moved path under the lived-at root, with the path that resolves now", () => {
    expect(mentionsOf(plain, "workspaces/work/memory/absolute.md")).toEqual([{ line: 1, mention: "domains/it/tools/convert.mjs", now: "workspaces/work/tools/convert.mjs" }]);
  });

  it("lists the same mention written from the home folder", () => {
    expect(mentionsOf(plain, "workspaces/work/memory/home.md")).toEqual([{ line: 1, mention: "domains/it/tools/convert.mjs", now: "workspaces/work/tools/convert.mjs" }]);
  });

  it("does not list an unmoved path named absolutely or from the home folder without keepName, nor a folder that only starts with the same name", () => {
    expect(mentionsOf(plain, "workspaces/work/memory/unmoved.md")).toBeUndefined();
    expect(mentionsOf(plain, "workspaces/work/memory/elsewhere.md")).toBeUndefined();
    expect(mentionsOf(keeping, "workspaces/work/memory/elsewhere.md")).toBeUndefined();
  });

  it("lists with keepName every absolute and home mention of the lived-at root under the new folder, moved or not", () => {
    const { newRoot } = fixture;
    expect(mentionsOf(keeping, "workspaces/work/memory/unmoved.md")).toEqual([
      { line: 1, mention: "codebases/shop/index.js", now: `${newRoot}/codebases/shop/index.js` },
      { line: 1, mention: "codebases/shop", now: `${newRoot}/codebases/shop` },
      { line: 2, mention: LIVED_AT, now: newRoot },
    ]);
    expect(mentionsOf(keeping, "workspaces/work/memory/absolute.md")).toEqual([{ line: 1, mention: "domains/it/tools/convert.mjs", now: `${newRoot}/workspaces/work/tools/convert.mjs` }]);
    expect(mentionsOf(keeping, "workspaces/work/memory/home.md")?.[0].now).toBe(`${newRoot}/workspaces/work/tools/convert.mjs`);
  });

  it("counts a record that names the lived-at root and lists none of its lines", () => {
    expect(keeping.stale.files.some((file) => file.file.includes("/decisions/"))).toBe(false);
    expect(keeping.stale.records.find((record) => record.folder === "workspaces/work/decisions")).toEqual({ folder: "workspaces/work/decisions", files: 2, mentions: 2 });
    expect(plain.stale.records.find((record) => record.folder === "workspaces/work/decisions")).toEqual({ folder: "workspaces/work/decisions", files: 1, mentions: 1 });
  });

  it("still reads a path from the root and an old command as before", () => {
    expect(mentionsOf(plain, "workspaces/work/memory/note.md")).toEqual([
      { line: 1, mention: OLD_COMMAND, now: "./duncan" },
      { line: 1, mention: "domains/it/tools/convert.mjs", now: "workspaces/work/tools/convert.mjs" },
    ]);
  });
});

describe("what the stale list leaves out, counted by reason", () => {
  let fixture: OldInstanceFixture;
  let base: MigrationPlan;
  let plan: MigrationPlan;
  const GUIDE = "docs/guides/creating-a-feature-map.md";
  const delta = (reason: keyof MigrationPlan["stale"]["notListed"]): number => plan.stale.notListed[reason] - base.stale.notListed[reason];
  const mentionsOf = (file: string) => plan.stale.files.find((entry) => entry.file === file)?.mentions;

  beforeAll(async () => {
    fixture = await makeOldInstance();
    base = await planMigration({ oldRoot: fixture.oldRoot, engineDir: fixture.engineDir });
    // A project file that names a sibling by a path from its own folder, and its plan and its docs folder.
    await fixture.put("workspaces/work/projects/shop/guides/docs/guides/creating-a-feature-map.md", "sibling\n");
    await fixture.put("workspaces/work/projects/shop/guides/readme.md", `See ${GUIDE}.\n`);
    await fixture.put("workspaces/work/projects/shop/docs/guides/creating-a-feature-map.md", "the project's own\n");
    await fixture.put("workspaces/work/projects/shop/plans/20261101-docs.md", `Read ${GUIDE} first.\n`);
    await fixture.put("workspaces/work/memory/other.md", `The same ${GUIDE} from the root.\n`);
    await fixture.put("workspaces/work/memory/engine-source.md", "The entry point is mcp-server/src/index.ts.\n");
    await fixture.put("workspaces/work/memory/patterns.md", "Write domains/it/design-systems/acme/css/{date}.css and domains/it/design-systems/acme/YYYYMMDD-tokens.json and domains/it/templates/*.md.\n");
    await fixture.put("workspaces/work/projects/shop/tools/helper.js", "// run domains/it/tools/convert.mjs from here\n");
    await fixture.put("workspaces/work/memory/bold.md", "**domains/it/tools/convert.mjs** stays.\n");
    plan = await planMigration({ oldRoot: fixture.oldRoot, engineDir: fixture.engineDir });
  });
  afterAll(() => fixture.cleanup());

  it("leaves out a mention that resolves from the folder of its file or from its project's folder, and counts it", () => {
    expect(plan.stale.files.some((file) => file.file === "workspaces/work/projects/shop/guides/readme.md")).toBe(false);
    expect(plan.stale.records.some((record) => record.folder === "workspaces/work/projects/shop/plans")).toBe(false);
    expect(delta("resolvesInPlace")).toBe(2);
  });

  it("lists the same mention in a file outside the project, where it does not resolve in place", () => {
    expect(mentionsOf("workspaces/work/memory/other.md")).toEqual([{ line: 1, mention: GUIDE, now: `workspaces/work/guides/creating-a-feature-map.md` }]);
  });

  it("counts a mention of an engine file the release does not hold and lists no row for it", () => {
    expect(plan.stale.files.some((file) => file.file === "workspaces/work/memory/engine-source.md")).toBe(false);
    expect(delta("engineFileNotReleased")).toBe(1);
  });

  it("counts a mention with a placeholder as a pattern, and a bold path is no pattern", () => {
    expect(plan.stale.files.some((file) => file.file === "workspaces/work/memory/patterns.md")).toBe(false);
    expect(delta("pattern")).toBe(3);
    expect(mentionsOf("workspaces/work/memory/bold.md")).toEqual([{ line: 1, mention: "domains/it/tools/convert.mjs", now: "workspaces/work/tools/convert.mjs" }]);
  });

  it("reads a script ending in .js that names a moved path", () => {
    expect(mentionsOf("workspaces/work/projects/shop/tools/helper.js")).toEqual([{ line: 1, mention: "domains/it/tools/convert.mjs", now: "workspaces/work/tools/convert.mjs" }]);
  });

  it("gives the counts in the short answer under the stale summary", () => {
    expect(summarizePlan(plan).stale).toMatchObject({ notListed: { resolvesInPlace: base.stale.notListed.resolvesInPlace + 2, engineFileNotReleased: base.stale.notListed.engineFileNotReleased + 1, pattern: base.stale.notListed.pattern + 3 } });
  });
});

describe("a proposed path that would not exist", () => {
  it("is left out and counted when no destination of the plan covers it", async () => {
    const root = await mkdtemp(join(tmpdir(), "duncan-stale-"));
    try {
      await mkdir(join(root, "notes"), { recursive: true });
      await mkdir(join(root, "tools"), { recursive: true });
      await writeFile(join(root, "tools", "helper.mjs"), "// tool\n");
      await writeFile(join(root, "notes", "a.md"), "Run tools/helper.mjs, then tools/missing.mjs.\n");
      const stale = await findStalePaths({
        oldRoot: root,
        livedAt: root,
        keepName: false,
        newRoot: join(root, "..", "new"),
        version: "1.0.0",
        released: new Set(),
        files: [],
        trees: [{ path: "notes", kind: "workspace", fileCount: 1, bytes: 0, to: "notes" }],
        table: [{ from: "tools/helper.mjs", to: "workspaces/main/tools/helper.mjs", kind: "layer-home" }],
      });
      expect(stale.files).toEqual([{ file: "notes/a.md", mentions: [{ line: 1, mention: "tools/helper.mjs", now: "workspaces/main/tools/helper.mjs" }] }]);
      expect(stale.notListed).toEqual({ resolvesInPlace: 0, engineFileNotReleased: 0, pattern: 0, wouldNotExist: 1 });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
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

  it("reads a path a host imports behind an at sign, from the root and by its absolute path", () => {
    const options = { rootPrefix: "/srv/install" };
    expect(findMovedMentions("@workspaces/home/projects/orders-api/project.md\n@/srv/install/tools/convert.mjs", moved, options)).toEqual([
      { line: 1, mention: "workspaces/home/projects/orders-api/project.md", now: "workspaces/main/projects/orders-api/project.md" },
      { line: 2, mention: "tools/convert.mjs", now: "workspaces/main/tools/convert.mjs" },
    ]);
  });

  it("does not read a path that follows an at sign inside a longer word", () => {
    expect(findMovedMentions("jane@tools/convert.mjs and @scope/tools/convert.mjs", moved)).toEqual([]);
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

  it("reads a root in three spellings and ignores a tilde of another folder", () => {
    const lived = { root: "/home/jane/instances/billing-home", homeFolder: "/home/jane" };
    const now = "workspaces/main/tools/convert.mjs";
    for (const text of ["/home/jane/instances/billing-home/tools/convert.mjs", "~/instances/billing-home/tools/convert.mjs", "tools/convert.mjs"]) {
      expect(findMovedMentions(`see ${text}.`, moved, { lived })).toEqual([{ line: 1, mention: "tools/convert.mjs", now }]);
    }
    expect(findMovedMentions("see ~/other/billing-home/tools/convert.mjs", moved, { lived })).toEqual([]);
    expect(findMovedMentions("see /home/jane/instances/billing-home/tools/convert.mjs", moved, { lived: { root: lived.root } })).toHaveLength(1);
    expect(findMovedMentions("see ~/instances/billing-home/tools/convert.mjs", moved, { lived: { root: lived.root } })).toEqual([]);
  });

  it("strips a root prefix and skips reserved stretches when asked", () => {
    const line = "/old/root/workspaces/home/projects/orders-api/a.md";
    expect(findMovedMentions(line, moved, { rootPrefix: "/old/root" })[0].mention).toBe("workspaces/home/projects/orders-api/a.md");
    expect(findMovedMentions(line, moved, { rootPrefix: "/old/root", reserved: [{ start: 0, end: line.length }] })).toEqual([]);
  });
});
