


// switch -> night/install and plan -> host-settings -> utils/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { planMigration, type MigrationPlan } from "../instance-migration/plan";
import { keptName, switchGuide } from "../instance-migration/switch";
import { fingerprint } from "./helpers/install-fixture";
import { makeOldInstance, type OldInstanceFixture } from "./helpers/old-instance-fixture";

describe("the operator's switch commands", () => {
  let fixture: OldInstanceFixture;
  let plan: MigrationPlan;
  beforeAll(async () => {
    fixture = await makeOldInstance();
    plan = await planMigration({ oldRoot: fixture.oldRoot, engineDir: fixture.engineDir });
  });
  afterAll(() => fixture.cleanup());

  it("carries the fixture's paths in the stated order", () => {
    const guide = switchGuide(plan);
    const { oldRoot, newRoot } = fixture;
    const kept = keptName(oldRoot);
    expect(guide.steps.map((step) => step.what.split(" ")[0])).toEqual(["Make", "Rename", "Create", "Commit", "To"]);
    const commands = guide.steps.flatMap((step) => step.commands);
    expect(commands.slice(0, 3)).toEqual([`git -C '${newRoot}' init`, `git -C '${newRoot}' add -A`, expect.stringContaining(`git -C '${newRoot}' commit`)]);
    expect(commands.slice(3, 5)).toEqual([`mv '${oldRoot}' '${kept}'`, `mv '${newRoot}' '${oldRoot}'`]);
    expect(commands[5]).toBe(`'${oldRoot}/duncan' night-shift-install '{}'`);
    expect(commands.slice(-2)).toEqual([`mv '${oldRoot}' '${newRoot}'`, `mv '${kept}' '${oldRoot}'`]);
  });

  it("says the folder is a copy taken at one moment and what to do if the old folder changed", () => {
    const [moment, changed] = switchGuide(plan).before;
    expect(moment).toContain("copy taken at one moment");
    expect(moment).toContain("same sitting");
    expect(changed).toContain("another empty folder");
    expect(changed).toContain("never an overwrite");
  });

  it("names in the workspace commit lines only files the migration added there", () => {
    const step = switchGuide(plan).steps.find((candidate) => candidate.what.includes("workspace work"))!;
    const added = step.commands[0];
    for (const path of ["conventions.md", "skills/stage-test-guide/SKILL.md", "design-systems/acme/tokens.json", "templates/deck.md", "tools/convert.mjs", "benchmarks/tasks/task-one.yaml"]) expect(added).toContain(`'${path}'`);
    expect(added).not.toContain("secret.md");
    expect(added).not.toContain("projects/");
    expect(switchGuide(plan).steps.some((candidate) => candidate.what.includes("workspace pub"))).toBe(false);
  });

  it("executes nothing and writes nothing", () => {
    const before = [...fingerprint(fixture.oldRoot), ...fingerprint(fixture.newRoot)];
    switchGuide(plan);
    expect([...fingerprint(fixture.oldRoot), ...fingerprint(fixture.newRoot)]).toEqual(before);
  });
});
