import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PROPOSALS_FOLDER } from "../../rules/proposals";
import { makeInstallFixture, type InstallFixture } from "./install-fixture";

/** An install with a memory fact and a skill, and the built command run on it, for the tests of keep. */

export const DATE = "2026-12-16";
export const proposal = (fields: Record<string, unknown>): Record<string, unknown> => ({ evidence: [{ kind: "operator-correction", ref: "session-1" }], dedupKey: "key:billing", confidence: 0.9, layer: "personal", ...fields });
export const SKILL_TEXT = "---\nname: orders\ndescription: Sort the orders\n---\n\n# Orders\n\nSort them by day, then by customer, and say which are late.\n";
export const FACT = { proposal: proposal({ type: "memory-fact", target: "billing_rounding.md", change: "Amounts are rounded per line." }), date: DATE };

export async function makeInstall(): Promise<InstallFixture> {
  const made = await makeInstallFixture("rules-keep-");
  await made.addBuiltCommand();
  const main = join(made.root, "workspaces", "main");
  for (const folder of [join(main, "memory"), join(main, "skills", "orders")]) mkdirSync(folder, { recursive: true });
  writeFileSync(join(main, "memory", "orders.md"), "---\nsource: self-improving-loop\nadded: '2026-12-01'\nprovisional: true\nuse-count: 1\n---\n\nOrders come in by day.\n");
  writeFileSync(join(main, "skills", "orders", "SKILL.md"), SKILL_TEXT);
  return made;
}

export const commandOn = (on: InstallFixture, name: string, input: unknown) => {
  const { status, stdout, stderr } = on.runBuiltRaw(on.engineDir, name, input);
  return { status, answer: JSON.parse(status === 0 ? stdout : stderr) as Record<string, any> };
};
export const proposalFileOn = (on: InstallFixture, name: string): string => join(on.root, PROPOSALS_FOLDER, `${name}.json`);
