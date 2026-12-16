import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SHEET_FILE } from "../rules/sheet";
import { makeInstallFixture, type InstallFixture } from "./helpers/install-fixture";

/** The commands that make, mount and unmount a workspace, through the built command, and the sheet after each. */

let fixture: InstallFixture;

const rule = (name: string, line: string): string => `---\nname: ${name}\nrule: ${line}\nlevel: always\ngiven-by: operator\ngiven-on: 2026-12-16\n---\n\nWhy ${name} exists.\n`;
const sheet = (): string => readFileSync(join(fixture.root, SHEET_FILE), "utf-8");

function run(command: string, input: unknown): Record<string, unknown> {
  const ran = fixture.runBuiltRaw(fixture.engineDir, command, input);
  if (ran.status !== 0) throw new Error(`${command} failed: ${ran.stderr}`);
  return JSON.parse(ran.stdout) as Record<string, unknown>;
}

function putRules(workspace: string): void {
  const folder = join(fixture.root, "workspaces", workspace, "memory", "rules");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "billing-notes.md"), rule("billing-notes", "Keep the billing notes in the orders folder."));
  writeFileSync(join(folder, "short-answers.md"), rule("short-answers", "Keep answers short."));
}

beforeEach(async () => {
  fixture = await makeInstallFixture("rules-sheet-commands-");
  await fixture.addBuiltCommand();
});
afterEach(async () => {
  await fixture.cleanup();
});

describe("a workspace that comes or goes changes the sheet", () => {
  it("made, unmounted and mounted again, with the sheet after each and the count in the answer", () => {
    const made = run("workspace-init", { name: "team", sphere: "team", boundary: "may-sync" });
    expect(made.sheet).toEqual({ file: SHEET_FILE, came: 0, went: 0, changed: 0, said: ".ai/rules.md was made again: 0 rules came and 0 rules went." });
    expect(existsSync(join(fixture.root, SHEET_FILE))).toBe(true);

    putRules("team");
    const unmounted = run("workspace-unmount", { name: "team" });
    expect(unmounted.sheet).toMatchObject({ came: 0, went: 0, said: ".ai/rules.md stays as it was: no rule always present came or went." });

    const mounted = run("workspace-mount", { path: "workspaces/team" });
    expect(mounted.sheet).toMatchObject({ came: 2, went: 0, said: ".ai/rules.md was made again: 2 rules came and 0 rules went." });
    expect(sheet()).toContain("## workspace team (boundary: may-sync)\n\n- Keep the billing notes in the orders folder.\n- Keep answers short.\n");

    const unmountedAgain = run("workspace-unmount", { name: "team" });
    expect(unmountedAgain.sheet).toMatchObject({ came: 0, went: 2, said: ".ai/rules.md was made again: 0 rules came and 2 rules went." });
    expect(sheet()).not.toContain("workspace team");
  });

  it("says a sheet that cannot be written, and the workspace is mounted all the same", () => {
    putRules("main");
    run("workspace-init", { name: "team", sphere: "team", boundary: "may-sync" });
    run("workspace-unmount", { name: "team" });
    putRules("team");
    chmodSync(join(fixture.root, ".ai"), 0o500);
    try {
      const mounted = run("workspace-mount", { path: "workspaces/team" });
      expect(mounted).toMatchObject({ name: "team" });
      expect(mounted.sheet).toMatchObject({ came: 2, went: 0, fault: expect.stringContaining("could not be made again (EACCES)"), said: expect.stringContaining("2 rules would have come and 0 rules gone.") });
    } finally {
      chmodSync(join(fixture.root, ".ai"), 0o700);
    }
    expect(readFileSync(join(fixture.root, "instance.yaml"), "utf-8")).toContain("name: team");
  });
});
