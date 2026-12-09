import { mkdir, symlink } from "node:fs/promises";
import { join } from "node:path";

// plan -> host-files -> host-settings -> utils/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { planMigration, summarizePlan } from "../instance-migration/plan";
import { scanWorktrees } from "../instance-migration/worktrees";
import { makeOldInstance, type OldInstanceFixture } from "./helpers/old-instance-fixture";

const LIVED_AT = "/home/jane/instances/billing-home";

/** A repository and one worktree under codebases, the pointer files written as text so no test runs git. */
async function addWorktree(fixture: OldInstanceFixture, worktreeNames: string, repositoryNames: string = worktreeNames): Promise<void> {
  await fixture.put("codebases/orders-api/.git/HEAD", "ref: refs/heads/main\n");
  await fixture.put("codebases/orders-api-fix/.git", `gitdir: ${repositoryNames}/codebases/orders-api/.git/worktrees/fix\n`);
  await fixture.put("codebases/orders-api/.git/worktrees/fix/gitdir", `${worktreeNames}/codebases/orders-api-fix/.git\n`);
}

describe("the worktrees under codebases", () => {
  let fixture: OldInstanceFixture;
  beforeEach(async () => {
    fixture = await makeOldInstance();
  });
  afterEach(() => fixture.cleanup());

  it("finds none in a tree without a worktree and says so", async () => {
    const scan = await scanWorktrees(fixture.oldRoot, fixture.oldRoot, false);
    expect(scan).toMatchObject({ worktrees: [], pointerFiles: 0, namedRoots: {}, namingNeither: [], rewritten: false });
    expect(scan.sentence).toContain("No worktree");
  });

  it("counts one worktree and two pointer files with the lived-at folder they name", async () => {
    await addWorktree(fixture, LIVED_AT);
    const scan = await scanWorktrees(fixture.oldRoot, LIVED_AT, false);
    expect(scan.worktrees.map((worktree) => worktree.path)).toEqual(["codebases/orders-api-fix"]);
    expect(scan.worktrees[0].pointers.map((pointer) => pointer.path)).toEqual(["codebases/orders-api-fix/.git", "codebases/orders-api/.git/worktrees/fix/gitdir"]);
    expect(scan).toMatchObject({ pointerFiles: 2, namedRoots: { [LIVED_AT]: 2 }, namingNeither: [], rewritten: false });
  });

  it("names the source when the pointers name the copy", async () => {
    await addWorktree(fixture, fixture.oldRoot);
    const scan = await scanWorktrees(fixture.oldRoot, LIVED_AT, false);
    expect(scan.namedRoots).toEqual({ [fixture.oldRoot]: 2 });
    expect(scan.worktrees[0].pointers.every((pointer) => pointer.names === "source")).toBe(true);
    expect(scan.sentence).toContain(`except those that name the copy ${fixture.oldRoot}`);
  });

  it("lists a pointer that names neither root by its path and leaves its second file out", async () => {
    await addWorktree(fixture, "/elsewhere/billing");
    const scan = await scanWorktrees(fixture.oldRoot, LIVED_AT, true);
    expect(scan).toMatchObject({ pointerFiles: 1, namedRoots: {}, namingNeither: ["codebases/orders-api-fix/.git"] });
  });

  it("takes a folder named .git as no worktree", async () => {
    await fixture.put("codebases/orders-api/.git/HEAD", "ref: refs/heads/main\n");
    await fixture.put("codebases/orders-api/.git/worktrees/fix/gitdir", `${LIVED_AT}/codebases/orders-api-fix/.git\n`);
    expect((await scanWorktrees(fixture.oldRoot, LIVED_AT, false)).worktrees).toEqual([]);
  });

  it("takes no .git file that names something other than a worktrees folder, and skips installed packages", async () => {
    await fixture.put("codebases/billing-crm/.git", `gitdir: ${LIVED_AT}/codebases/billing-crm-main/.git/modules/lib\n`);
    await fixture.put("codebases/shop/node_modules/pkg/.git", `gitdir: ${LIVED_AT}/codebases/x/.git/worktrees/pkg\n`);
    expect((await scanWorktrees(fixture.oldRoot, LIVED_AT, false)).worktrees).toEqual([]);
  });

  it("does not follow a link", async () => {
    await addWorktree(fixture, LIVED_AT);
    const outside = join(fixture.base, "outside");
    await mkdir(join(outside, "tree"), { recursive: true });
    await fixture.put("../outside/tree/.git", `gitdir: ${LIVED_AT}/codebases/orders-api/.git/worktrees/fix\n`);
    await symlink(outside, join(fixture.oldRoot, "codebases", "linked"));
    expect((await scanWorktrees(fixture.oldRoot, LIVED_AT, false)).worktrees).toHaveLength(1);
  });

  it("gives the sentence for each case: the apply rewrites with keepName, and without it the pointers resolve after the rename", async () => {
    await addWorktree(fixture, LIVED_AT);
    expect((await scanWorktrees(fixture.oldRoot, LIVED_AT, true)).sentence).toContain("The apply rewrites the pointers");
    const plain = (await scanWorktrees(fixture.oldRoot, LIVED_AT, false)).sentence;
    expect(plain).toContain("rewrites no pointer");
    expect(plain).toContain(`renamed to ${LIVED_AT} the pointers resolve again`);
    expect(plain).toContain("until then a git command in a copied worktree acts on the old folder");
  });

  it("is in the plan, in the short answer without the pointer texts and in the report with them", async () => {
    await addWorktree(fixture, LIVED_AT);
    const plan = await planMigration({ oldRoot: fixture.oldRoot, engineDir: fixture.engineDir, livedAt: LIVED_AT });
    expect(summarizePlan(plan)).toMatchObject({ worktrees: { count: 1, pointerFiles: 2, namedRoots: { [LIVED_AT]: 2 }, namingNeither: [], rewritten: false, sentence: expect.stringContaining("rewrites no pointer") } });
    expect(JSON.stringify(summarizePlan(plan).worktrees)).not.toContain("gitdir:");
    expect(plan.worktrees.worktrees[0].pointers[0].text).toContain("gitdir:");
  });
});
