import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { walkArchive } from "../release/walk";
import { HOOK_STEPS } from "../release/walk-hooks";
import { INSTALL_STEPS } from "../release/walk-newcomer";
import type { WalkStep } from "../release/walk-step";
import { stageCheckout } from "./helpers/archive-fixture";

/** The hooks' steps start what the install's settings name, so a fault in the settings alone is seen. */

interface Settings {
  hooks: Record<string, { matcher?: string; hooks: { command: string }[] }[]>;
}

it("names the steps a matcher leaves out and a hook that is not there, and finds the others right", async () => {
  const checkout = await stageCheckout("release-walk-hooks-");
  const planted: WalkStep = {
    name: "planted",
    expects: "the rules' guard no longer listens to PowerShell, and a hook of a turn's end has a wrong path",
    run: async (walk) => {
      const path = join(walk.root, ".claude", "settings.json");
      const settings = JSON.parse(await readFile(path, "utf-8")) as Settings;
      const groupOf = (event: string, script: string) => settings.hooks[event].find((group) => group.hooks.some((hook) => hook.command.includes(script)))!;
      const guard = groupOf("PreToolUse", "rules-guard.sh");
      guard.matcher = guard.matcher!.replace("PowerShell|", "");
      const turn = groupOf("Stop", "rules-turn.sh").hooks.find((hook) => hook.command.includes("rules-turn.sh"))!;
      turn.command = turn.command.replace("rules-turn.sh", "not-there.sh");
      await writeFile(path, JSON.stringify(settings), "utf-8");
    },
  };
  try {
    const report = await walkArchive({ archivePath: await checkout.pack(), steps: [INSTALL_STEPS[0], planted, ...HOOK_STEPS] });
    expect(report.wrong).toEqual(["refuse-push-powershell", "refuse-memory-powershell", "other-hooks"]);
    expect(report.notTried).toEqual([]);
    expect(report.steps.at(-1)).toMatchObject({ came: expect.stringContaining("not-there.sh") });
  } finally {
    await checkout.cleanup();
  }
}, 180_000);
