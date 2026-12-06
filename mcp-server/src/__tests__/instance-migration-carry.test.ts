import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { carryConventions, carrySettings } from "../instance-migration/carry";
import { fingerprint } from "./helpers/install-fixture";
import { LEARNED_SECTION, OTHER_SECTION, makeOldInstance, type OldInstanceFixture } from "./helpers/old-instance-fixture";

describe("what the instance learned and set is carried", () => {
  let fixture: OldInstanceFixture;
  const target = "workspaces/work/conventions.md";

  beforeEach(async () => {
    fixture = await makeOldInstance();
  });
  afterEach(() => fixture.cleanup());

  it("appends each learned section once and leaves the engine's base untouched", async () => {
    const before = fingerprint(fixture.engineDir);
    const carry = await carryConventions(fixture.oldRoot, target);
    expect(carry.added).toEqual(["Learned Conventions", "Floating panels vs stacking contexts (fixture)"]);
    expect(carry.text).toBe(`${LEARNED_SECTION.trimEnd()}\n\n${OTHER_SECTION.trimEnd()}\n`);
    expect(carry.text).not.toContain("Shared standards");
    expect(fingerprint(fixture.engineDir)).toEqual(before);
  });

  it("adds nothing a second time and skips a section already there with the same text", async () => {
    const first = await carryConventions(fixture.oldRoot, target);
    await fixture.put(target, first.text!);
    const second = await carryConventions(fixture.oldRoot, target);
    expect(second).toMatchObject({ added: [], skipped: ["Learned Conventions", "Floating panels vs stacking contexts (fixture)"], conflicts: [] });
    expect(second.text).toBeUndefined();
  });

  it("appends after what the workspace file already holds", async () => {
    await fixture.put(target, "# Work conventions\n\n- Existing.\n");
    const carry = await carryConventions(fixture.oldRoot, target);
    expect(carry.text?.startsWith("# Work conventions\n\n- Existing.\n\n## Learned Conventions")).toBe(true);
  });

  it("reports a section of the same heading and another text as a conflict", async () => {
    await fixture.put(target, "## Learned Conventions\n\n- A different rule.\n");
    const carry = await carryConventions(fixture.oldRoot, target);
    expect(carry.conflicts).toEqual(["Learned Conventions"]);
    expect(carry.added).toEqual(["Floating panels vs stacking contexts (fixture)"]);
  });

  it("carries only the keys that differ from the template and never the root key", async () => {
    const carry = await carrySettings(fixture.oldRoot, fixture.engineDir);
    expect(carry.keys).toEqual(["contextSoftCap"]);
    expect(JSON.parse(carry.text!)).toEqual({ domain: "it", contextSoftCap: 500000 });
    expect(carry.text).not.toContain("rootDir");
  });

  it("carries nothing when the old files equal the shipped ones", async () => {
    await writeFile(join(fixture.oldRoot, "mcp-server/config.json"), await readFile(join(fixture.engineDir, "mcp-server/templates/product/config.json"), "utf-8"));
    await rm(join(fixture.oldRoot, "domains/it/conventions.md"));
    expect(await carrySettings(fixture.oldRoot, fixture.engineDir)).toEqual({ path: "config.json", keys: [] });
    expect(await carryConventions(fixture.oldRoot, target)).toEqual({ path: target, added: [], skipped: [], conflicts: [] });
  });
});
