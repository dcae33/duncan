import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
// keep -> skill-wrappers -> metadata/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { noteText } from "../rules/keep";
import { makeInstallFixture, type InstallFixture } from "./helpers/install-fixture";

/** What is kept in the memory names a file of the engine without the version in use, and the person is shown it so. */

let install: InstallFixture;
beforeEach(async () => {
  install = await makeInstallFixture("notes-version-free-");
  await install.addBuiltCommand();
  for (const folder of [install.engineDir, join(dirname(install.engineDir), "1.0.0")]) {
    mkdirSync(join(folder, "docs"), { recursive: true });
    writeFileSync(join(folder, "docs", "billing.md"), "Billing\n");
  }
});
afterEach(() => install.cleanup());

const DATE = "2026-12-23";
const inUse = (): string => `engine/${basename(install.engineDir)}/docs/billing.md`;
const FREE = "engine/docs/billing.md";
const OLDER = "engine/1.0.0/docs/billing.md";
const text = (path: string): string => `Rounding is told in \`${path}\`; until then ${OLDER} said otherwise.`;
const proposal = (fields: Record<string, unknown>): Record<string, unknown> => ({ evidence: [{ kind: "operator-correction", ref: "session-1" }], dedupKey: "key:billing", confidence: 0.9, layer: "personal", ...fields });

function command(name: string, input: unknown): Record<string, any> {
  const { status, stdout, stderr } = install.runBuiltRaw(install.engineDir, name, input);
  expect({ name, status, stderr: status === 0 ? "" : stderr }).toEqual({ name, status: 0, stderr: "" });
  return JSON.parse(stdout) as Record<string, any>;
}
const read = (...path: string[]): string => readFileSync(join(install.root, "workspaces", "main", ...path), "utf-8");
const keep = ({ name, mark }: Record<string, any>): unknown => command("keep", { name, mark, approved: true });

describe("a new note that names a file of the engine in use", () => {
  it.each([
    ["memory-fact", "billing.md", ["memory", "billing.md"], "personal"],
    ["profile-fact", "profile.md", ["profile.md"], "personal"],
    ["convention-rule", "conventions.md", ["conventions.md"], "product"],
  ])("a %s is shown and kept without the version", (type, target, file, layer) => {
    const saved = command("proposal-save", { kind: "learned", input: { proposal: proposal({ type, target, layer, change: text(inUse()) }), date: DATE } });
    expect(saved.text).toContain(text(FREE));
    expect(saved.text).not.toContain(inUse());
    keep(saved);
    expect(read(...file)).toContain(text(FREE));
  });

  it("a fact kept from its whole input is written so too", () => {
    command("apply-proposal", { proposal: proposal({ type: "memory-fact", target: "billing.md", change: text(inUse()) }), date: DATE, approved: true });
    expect(read("memory", "billing.md")).toContain(text(FREE));
  });

  it("a rule is shown and kept so, and what its check looks for stays", () => {
    const rule = { name: "billing-guide-first", level: "checked", rule: `Read ${inUse()} before a bill.`, check: { kind: "text", files: ["*.md"], words: [inUse()] }, acts: "refuse", instead: `Open ${inUse()}.`, reason: `It stands in ${inUse()}.`, "given-by": "operator", "given-on": DATE };
    const saved = command("rules-propose", rule);
    expect(saved.text).toContain(`Read ${FREE} before a bill.`);
    expect(saved.text).toContain(`It stands in ${FREE}.`);
    keep(saved);
    const kept = read("memory", "rules", "billing-guide-first.md");
    expect(kept).toContain(`Open ${FREE}.`);
    expect(kept.split(inUse())).toHaveLength(2);
  });

  it("a skill stays as it was given", () => {
    keep(command("proposal-save", { kind: "learned", input: { proposal: proposal({ type: "skill-create", target: "skills/bills/SKILL.md", change: `# Bills\n\nRead ${inUse()}.`, description: "Add up the bills", layer: "product" }), date: DATE } }));
    expect(read("skills", "bills", "SKILL.md")).toContain(inUse());
  });
});

describe("where the engine is the root", () => {
  it("leaves the text as it is where the root names no engine, which the configuration answers with an error", () => {
    const places = { rootDir: install.root, get engineDir(): string { throw new Error("Could not find the engine"); } };
    expect(noteText(text(inUse()), places)).toBe(text(inUse()));
  });

  it("leaves the text as it is", () => {
    expect(existsSync(install.engineDir)).toBe(true);
    expect(noteText(text(inUse()), { rootDir: install.root, engineDir: install.root })).toBe(text(inUse()));
    expect(noteText(text(inUse()), { rootDir: install.root, engineDir: install.engineDir })).toBe(text(FREE));
  });
});
