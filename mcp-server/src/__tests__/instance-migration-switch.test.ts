


// switch -> night/install and plan -> host-settings -> utils/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { rm } from "node:fs/promises";
import { join } from "node:path";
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
    expect(guide.steps.map((step) => step.what.split(" ")[0])).toEqual(["Make", "Rename", "If", "Create", "Commit", "To"]);
    const commands = guide.steps.flatMap((step) => step.commands);
    expect(commands.slice(0, 3)).toEqual([`git -C '${newRoot}' init`, `git -C '${newRoot}' add -A`, expect.stringContaining(`git -C '${newRoot}' commit`)]);
    expect(commands.slice(3, 5)).toEqual([`mv '${oldRoot}' '${kept}'`, `mv '${newRoot}' '${oldRoot}'`]);
    expect(commands[5]).toBe(`'${oldRoot}/duncan' night-shift-install '{}'`);
    expect(commands.slice(-2)).toEqual([`mv '${oldRoot}' '${newRoot}'`, `mv '${kept}' '${oldRoot}'`]);
  });

  it("puts the step on an old registration of the MCP server after the renames, in words, naming the lived-at folder", () => {
    const steps = switchGuide(plan).steps;
    const index = steps.findIndex((step) => step.what.includes("registered the MCP server"));
    expect(index).toBe(steps.findIndex((step) => step.what.startsWith("Rename")) + 1);
    expect(steps[index].commands).toEqual([]);
    expect(steps[index].what).toContain(`for the folder the instance lived in, ${fixture.oldRoot},`);
    expect(steps[index].what).toContain("from inside that folder");
    expect(steps[index].what).toContain(`${fixture.oldRoot}/duncan`);
    expect(steps[index].what).toContain("not an agent session");
  });

  describe("with a staging copy as the source", () => {
    let copyFixture: OldInstanceFixture;
    let copyPlan: MigrationPlan;
    const livedAt = "/home/jane/instances/billing-home";
    beforeAll(async () => {
      copyFixture = await makeOldInstance();
      copyPlan = await planMigration({ oldRoot: copyFixture.oldRoot, engineDir: copyFixture.engineDir, livedAt });
    });
    afterAll(() => copyFixture.cleanup());

    it("renames the lived-at folder and never the copy, and names every later path under the lived-at folder", () => {
      const guide = switchGuide(copyPlan);
      const commands = guide.steps.flatMap((step) => step.commands);
      expect(commands).toContain(`mv '${livedAt}' '${keptName(livedAt)}'`);
      expect(commands).toContain(`mv '${copyFixture.newRoot}' '${livedAt}'`);
      expect(commands).toContain(`'${livedAt}/duncan' night-shift-install '{}'`);
      expect(commands.slice(-2)).toEqual([`mv '${livedAt}' '${copyFixture.newRoot}'`, `mv '${keptName(livedAt)}' '${livedAt}'`]);
      expect(commands.filter((command) => command.includes(copyFixture.oldRoot))).toEqual([]);
      expect(guide.steps.find((step) => step.what.includes("registered the MCP server"))!.what).toContain(livedAt);
    });

    it("says the copy may be removed once the check has passed, and says nothing of it when the source is the lived-at folder", () => {
      expect(switchGuide(copyPlan).before.join("\n")).toContain(`The source ${copyFixture.oldRoot} is a copy`);
      expect(switchGuide(copyPlan).before.join("\n")).toContain("once the check has passed");
      expect(switchGuide(plan).before).toHaveLength(2);
    });
  });

  describe("with the new folder keeping its own name", () => {
    let keepFixture: OldInstanceFixture;
    let keepPlan: MigrationPlan;
    beforeAll(async () => {
      keepFixture = await makeOldInstance();
      keepPlan = await planMigration({ oldRoot: keepFixture.oldRoot, engineDir: keepFixture.engineDir, keepName: true });
    });
    afterAll(() => keepFixture.cleanup());

    it("renames nothing and names only paths under the new folder", () => {
      const guide = switchGuide(keepPlan);
      const commands = guide.steps.flatMap((step) => step.commands);
      expect(commands.filter((command) => command.startsWith("mv "))).toEqual([]);
      expect(guide.steps.some((step) => step.what.startsWith("Rename"))).toBe(false);
      expect(commands).toContain(`'${keepFixture.newRoot}/duncan' night-shift-install '{}'`);
      expect(commands.filter((command) => command.includes("git -C") && !command.includes(`git -C '${keepFixture.newRoot}`))).toEqual([]);
      expect(commands.some((command) => command.includes(keepFixture.oldRoot))).toBe(false);
    });

    it("has the registration step, names the lived-at folder there and says in the way back that nothing was renamed", () => {
      const steps = switchGuide(keepPlan).steps;
      const registration = steps.find((step) => step.what.includes("registered the MCP server"))!;
      expect(registration.what).toContain(`${keepFixture.oldRoot},`);
      expect(registration.what).toContain(`${keepFixture.newRoot}/duncan`);
      const back = steps[steps.length - 1];
      expect(back.what).toContain("nothing was renamed");
      expect(back.commands).toEqual([]);
    });
  });

  it("puts an init line before add and commit for a workspace with no git folder in the source, and none for one with it", async () => {
    const bare = await makeOldInstance();
    try {
      await rm(join(bare.oldRoot, "workspaces/work/.git"), { recursive: true });
      const bareGuide = switchGuide(await planMigration({ oldRoot: bare.oldRoot, engineDir: bare.engineDir }));
      const workspaceCommands = bareGuide.steps.find((step) => step.what.includes("workspace work"))!.commands;
      expect(workspaceCommands[0]).toBe(`git -C '${bare.oldRoot}/workspaces/work' init`);
      expect(workspaceCommands[1]).toContain(" add -- ");
      expect(workspaceCommands[2]).toContain(" commit -m ");
    } finally {
      await bare.cleanup();
    }
    const held = switchGuide(plan).steps.find((step) => step.what.includes("workspace work"))!.commands;
    expect(held).toHaveLength(2);
    expect(held[0]).toContain(" add -- ");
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
