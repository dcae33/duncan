import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { LAYERS, type LayerMap } from "../layers.js";
import { checkLayers, type ImportPair } from "./helpers/layer-check.js";

const SOURCE = join(__dirname, "..");

const SAMPLE_MAP: LayerMap = {
  "cli.ts": { layer: "above" },
  base: { layer: "core" },
  engine: { layer: "runner", name: "the engine" },
  extra: { layer: "add-on", name: "the extra", uses: [] },
  other: { layer: "add-on", name: "the other", uses: ["extra"] },
};

const WELL_LAYERED: Record<string, string> = {
  "cli.ts": 'import { a } from "./base/a.js";\nconst b = await import("./extra/x.js");\n',
  "base/a.ts": 'import { readFileSync } from "node:fs";\nexport const a = 1;\n',
  "engine/run.ts": 'import { a } from "../base/a.js";\nexport const run = a;\n',
  "extra/x.ts": 'import { run } from "../engine/run.js";\nexport const x = run;\nexport type X = number;\n',
  "other/y.ts": 'import { x } from "../extra/x.js";\nexport const y = x;\n',
};

let folder: string;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "layers-"));
});

afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

function check(files: Record<string, string>, map: LayerMap = SAMPLE_MAP) {
  for (const [path, text] of Object.entries({ ...WELL_LAYERED, ...files })) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
  return checkLayers(folder, map);
}

const byPath = (pairs: ImportPair[]): string[] => pairs.map(({ from, to }) => `${from} -> ${to}`).sort();

describe("the check of the layers on a sample", () => {
  it("finds nothing in a source whose imports go down", () => {
    expect(check({})).toEqual({ upward: [], unnamed: [], unused: [], circles: [], unmapped: [], gone: [], unreadable: [] });
  });

  it.each([
    ["at the top", 'import { x } from "../extra/x.js";'],
    ["for its effect alone", 'import "../extra/x.js";'],
    ["over several lines", 'import {\n  x,\n} from "../extra/x.js";'],
    ["inside a function", 'export async function f() {\n  const { x } = await import("../extra/x.js");\n  return x;\n}'],
    ["of a type alone", 'import type { X } from "../extra/x.js";'],
    ["of a type among the names", 'import { type X } from "../extra/x.js";'],
    ["of a type where it is used", 'export let one: import("../extra/x.js").X;'],
    ["of a whole module as a type", 'export let one: typeof import("../extra/x.js");'],
    ["by require", 'import x = require("../extra/x.js");'],
    ["as an export of names", 'export { x } from "../extra/x.js";'],
    ["as an export of everything", 'export * from "../extra/x.js";'],
    ["as an export of a type", 'export type { X } from "../extra/x.js";'],
  ])("finds an import that goes up %s, with both files", (_form, text) => {
    expect(byPath(check({ "base/wrong.ts": `${text}\n` }).upward)).toEqual(["base/wrong.ts -> extra/x.ts"]);
  });

  it("finds an import from the core to the runner, from the runner to an add-on and of what stands above", () => {
    const { upward } = check({
      "base/one.ts": 'import { run } from "../engine/run.js";\n',
      "engine/two.ts": 'import { x } from "../extra/x.js";\n',
      "extra/three.ts": 'import "../cli.js";\n',
    });
    expect(byPath(upward)).toEqual(["base/one.ts -> engine/run.ts", "engine/two.ts -> extra/x.ts", "extra/three.ts -> cli.ts"]);
  });

  it("does not take a comment or a string for an import", () => {
    expect(check({ "base/words.ts": '// import { x } from "../extra/x.js";\nexport const s = \'import "../extra/x.js"\';\n' }).upward).toEqual([]);
  });

  it("names an import whose path is computed", () => {
    expect(check({ "base/late.ts": "export const load = (path: string) =>\n  import(path);\n" }).unreadable).toEqual(["base/late.ts:2"]);
  });

  it("finds an add-on that uses one its line does not name, and a line that names one it does not use", () => {
    const { unnamed, unused } = check(
      { "extra/back.ts": 'import { a } from "../base/a.js";\nimport { z } from "../third/z.js";\n', "third/z.ts": "export const z = 1;\n" },
      { ...SAMPLE_MAP, third: { layer: "add-on", name: "the third", uses: ["other"] } },
    );
    expect(byPath(unnamed)).toEqual(["extra/back.ts -> third/z.ts"]);
    expect(unused).toEqual(["third: other"]);
  });

  it("finds a circle of add-ons, also through a third one", () => {
    const addOn = (...uses: string[]) => ({ layer: "add-on" as const, name: "one", uses });
    expect(check({}, { extra: addOn("third"), other: addOn("extra"), third: addOn("other"), fourth: addOn("extra") }).circles).toEqual([
      ["extra", "other", "third"],
    ]);
  });

  it("names a folder and a file at the top the map does not hold, and a line for a folder that is gone", () => {
    const { unmapped, gone } = check({ "fresh/new.ts": "export {};\n", "loose.ts": "export {};\n" }, { ...SAMPLE_MAP, old: { layer: "core" } });
    expect(unmapped).toEqual(["fresh", "loose.ts"]);
    expect(gone).toEqual(["old"]);
  });
});

describe("the layers of the product", () => {
  const found = checkLayers(SOURCE, LAYERS);

  it("holds each folder and each file at the top", () => {
    expect(found.unmapped).toEqual([]);
    expect(found.gone).toEqual([]);
  });

  it("has no import whose path is computed", () => {
    expect(found.unreadable).toEqual([]);
  });

  it("names for each add-on the add-ons it uses, with no circle among them", () => {
    expect(byPath(found.unnamed)).toEqual([]);
    expect(found.unused).toEqual([]);
    expect(found.circles).toEqual([]);
  });

  it("gives every part that can be absent a name", () => {
    const nameless = Object.entries(LAYERS).filter(([, part]) => (part.layer === "runner" || part.layer === "add-on") && !part.name);
    expect(nameless).toEqual([]);
  });

  it("has no import that goes up, with no list of exceptions", () => {
    expect(byPath(found.upward)).toEqual([]);
  });

  it("is held by a test and a check that read no list of exceptions", () => {
    expect(readdirSync(__dirname).filter((name) => /^layer.*\.(json|ya?ml|txt)$/.test(name))).toEqual([]);
    for (const file of ["layers.test.ts", join("helpers", "layer-check.ts")]) expect(readFileSync(join(__dirname, file), "utf-8")).not.toMatch(/\.json["'`]/);
  });
});
