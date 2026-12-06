import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { legacyInstance, loadInstance, type LoadedInstance } from "../workspaces/instance";
import { checkNameFree, resolveNamedItems } from "../workspaces/layers";
import { settleClash } from "../workspaces/settle";

/** Settling a name two workspaces hold, on a temporary install with work listed before life. */

let root: string;
let engineDir: string;
let instance: LoadedInstance;

async function skill(workspace: string, name: string): Promise<void> {
  const dir = join(root, "workspaces", workspace, "skills", name);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "SKILL.md"), `---\nname: ${name}\n---\n\n${name} body.\n`, "utf-8");
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "workspace-settle-"));
  engineDir = join(root, "engine", "1.0.0");
  for (const name of ["work", "life", "travel"]) {
    await mkdir(join(root, "workspaces", name), { recursive: true });
    await writeFile(join(root, "workspaces", name, "workspace.yaml"), `name: ${name}\nsphere: ${name}\nboundary: never-leaves\n`, "utf-8");
  }
  await writeFile(
    join(root, "instance.yaml"),
    "version: 1\ndefault: work\nworkspaces:\n  - name: work\n    path: workspaces/work\n  - name: life\n    path: workspaces/life\n  - name: travel\n    path: workspaces/travel\n",
    "utf-8",
  );
  await skill("work", "garden");
  await skill("life", "garden");
  await skill("travel", "solo");
  instance = loadInstance(root, "it");
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const settingsPath = (): string => join(root, "config.json");
const request = { kind: "skills", name: "garden", winner: "work", approved: true };

describe("settling a clash", () => {
  it("writes the record, and a fresh load of the instance resolves it as settled", async () => {
    const result = settleClash(instance, engineDir, request);
    expect(result.record).toEqual({ kind: "skills", name: "garden", winner: "work" });
    expect(result.clash).toEqual({ name: "garden", workspaces: ["work", "life"], winner: "work", settled: true });
    const reloaded = resolveNamedItems(loadInstance(root, "it"), engineDir, "skills");
    expect(reloaded.items[0]).toMatchObject({ name: "garden", layer: "work" });
    expect(reloaded.clashes).toEqual([{ name: "garden", workspaces: ["work", "life"], winner: "work", settled: true }]);
    expect(JSON.parse(await readFile(settingsPath(), "utf-8"))).toEqual({ settledClashes: [{ kind: "skills", name: "garden", winner: "work" }] });
  });

  it("refuses without approved:true, for a name held by one workspace or none, for a winner that does not hold it, and for another kind", () => {
    expect(() => settleClash(instance, engineDir, { ...request, approved: undefined })).toThrow("approved:true");
    expect(() => settleClash(instance, engineDir, { ...request, name: "solo", winner: "travel" })).toThrow('held by one workspace, "travel"');
    expect(() => settleClash(instance, engineDir, { ...request, name: "missing" })).toThrow('held by no workspace');
    expect(() => settleClash(instance, engineDir, { ...request, winner: "travel" })).toThrow('Workspace "travel" does not hold the skills item "garden"; the workspaces holding it are "work", "life"');
    expect(() => settleClash(instance, engineDir, { ...request, kind: "conventions" })).toThrow('"conventions" is not made of named items');
    expect(() => settleClash(legacyInstance(root, "it"), engineDir, request)).toThrow("nothing to settle");
  });

  it("replaces the record when a name is settled again", async () => {
    settleClash(instance, engineDir, request);
    const second = settleClash(loadInstance(root, "it"), engineDir, { ...request, winner: "life" });
    expect(second.clash).toMatchObject({ winner: "life", settled: true });
    expect(JSON.parse(await readFile(settingsPath(), "utf-8")).settledClashes).toEqual([{ kind: "skills", name: "garden", winner: "life" }]);
  });

  it("keeps every other key and the file's formatting style", async () => {
    await writeFile(settingsPath(), '{\n\t"contextSoftCap": 123,\n\t"settledClashes": [{ "kind": "skills", "name": "other", "winner": "life" }]\n}\n', "utf-8");
    settleClash(loadInstance(root, "it"), engineDir, request);
    expect(await readFile(settingsPath(), "utf-8")).toBe(
      '{\n\t"contextSoftCap": 123,\n\t"settledClashes": [\n\t\t{\n\t\t\t"kind": "skills",\n\t\t\t"name": "other",\n\t\t\t"winner": "life"\n\t\t},\n\t\t{\n\t\t\t"kind": "skills",\n\t\t\t"name": "garden",\n\t\t\t"winner": "work"\n\t\t}\n\t]\n}\n',
    );
  });

  it("does not touch a settings file that is not valid JSON", async () => {
    await writeFile(settingsPath(), "{not json", "utf-8");
    expect(() => settleClash(instance, engineDir, request)).toThrow("is not valid JSON");
    expect(await readFile(settingsPath(), "utf-8")).toBe("{not json");
  });

  it("lets a skill be created on a settled name", () => {
    settleClash(instance, engineDir, request);
    expect(checkNameFree(loadInstance(root, "it"), "skills", "garden", "travel")).toMatchObject({ winner: "work", settled: true });
  });
});
