import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  classifyPath,
  compileManifest,
  globToRegExp,
  loadManifest,
  ManifestError,
  normalizePath,
  parseManifest,
  specificity,
  TEMPLATE_DIR,
} from "../product/manifest";

const repoRoot = join(__dirname, "..", "..", "..");

const FIXTURE = `
version: 1
# mechanism
engine:
  - "src/**"
  - "docs/**"
  - "assistant/README.md"
  - "playbooks/**"
# accreted data and personal files
instance:
  - "projects/**"
  - "assistant/**"
  - "playbooks/private/**"
  - "docs/notes/*.draft.md"
neutralized:
  - path: ".gitignore"
    template: gitignore
  - path: "conventions.md"
    removeSection: "Learned Conventions"
  - path: "guide.md"
    removeSection: ["First", "Second"]
  - path: "playbooks/SKILLS.md"
    regenerate: skills-map
shipsEmpty:
  - "projects"
`;

describe("parseManifest", () => {
  it("reads the three classes and the ships-empty folders", () => {
    const manifest = parseManifest(FIXTURE);
    expect(manifest.engine).toHaveLength(4);
    expect(manifest.instance).toHaveLength(4);
    expect(manifest.neutralized).toEqual([
      { path: ".gitignore", template: "gitignore" },
      { path: "conventions.md", removeSection: "Learned Conventions" },
      { path: "guide.md", removeSection: ["First", "Second"] },
      { path: "playbooks/SKILLS.md", regenerate: "skills-map" },
    ]);
    expect(manifest.shipsEmpty).toEqual(["projects"]);
  });

  it("treats shipsEmpty as optional", () => {
    expect(parseManifest("version: 1\nengine: []\ninstance: []\nneutralized: []\n").shipsEmpty).toEqual([]);
  });

  it("refuses an unknown top-level field, naming it", () => {
    expect(() => parseManifest("version: 1\nengine: []\ninstance: []\nneutralized: []\nshared: []\n")).toThrow(/Unrecognized key.*shared/);
  });

  it("refuses an unknown field in a neutralized entry, naming it", () => {
    const text = "version: 1\nengine: []\ninstance: []\nneutralized:\n  - path: a.md\n    template: a.md\n    replacement: b\n";
    expect(() => parseManifest(text)).toThrow(/neutralized\.0.*Unrecognized key.*replacement/);
  });

  it("refuses a neutralized entry that names neither or both ways of producing the product version", () => {
    expect(() => parseManifest("version: 1\nengine: []\ninstance: []\nneutralized:\n  - path: a.md\n")).toThrow(/"a.md" must name exactly one of template, removeSection or regenerate \(found 0\)/);
    expect(() => parseManifest("version: 1\nengine: []\ninstance: []\nneutralized:\n  - path: a.md\n    template: a\n    removeSection: B\n")).toThrow(/found 2/);
  });

  it("refuses a generator it does not know", () => {
    const text = "version: 1\nengine: []\ninstance: []\nneutralized:\n  - path: a.md\n    regenerate: nothing\n";
    expect(() => parseManifest(text)).toThrow(/neutralized\.0\.regenerate/);
  });

  it("refuses a neutralized path that is a pattern", () => {
    expect(() => parseManifest("version: 1\nengine: []\ninstance: []\nneutralized:\n  - path: docs/*.md\n    template: x\n")).toThrow(/must name one file or folder/);
  });

  it("refuses a missing section and a wrong version", () => {
    expect(() => parseManifest("version: 1\nengine: []\ninstance: []\n")).toThrow(/neutralized/);
    expect(() => parseManifest("version: 2\nengine: []\ninstance: []\nneutralized: []\n")).toThrow(/version/);
  });

  it.each([
    ["/abs/path", /relative/],
    ["a/../b", /\.\./],
    ["a/{b,c}", /not support/],
    ["a/**b", /whole segment/],
    ["a\\\\b", /not support/],
    ["", /non-empty/],
  ])("refuses the pattern %j", (pattern, message) => {
    const text = `version: 1\nengine:\n  - ${JSON.stringify(pattern)}\ninstance: []\nneutralized: []\n`;
    expect(() => parseManifest(text)).toThrow(message);
  });

  it("refuses the same pattern in two classes, and twice in one", () => {
    expect(() => parseManifest('version: 1\nengine: ["a/**"]\ninstance: ["a/**"]\nneutralized: []\n')).toThrow(/"a\/\*\*" is listed under both engine and instance/);
    expect(() => parseManifest('version: 1\nengine: ["a/**", "a/**"]\ninstance: []\nneutralized: []\n')).toThrow(/twice under engine/);
  });

  it("reports invalid YAML with the source name", () => {
    expect(() => parseManifest("engine: [", "x.yaml")).toThrow(/x.yaml is not valid YAML/);
  });
});

describe("globToRegExp", () => {
  it.each([
    ["src/**", "src/a.ts", true],
    ["src/**", "src/a/b/c.ts", true],
    ["src/**", "src", false],
    ["src/", "src/a/b.ts", true],
    ["src/*.ts", "src/a.ts", true],
    ["src/*.ts", "src/a/b.ts", false],
    ["**/README.md", "README.md", true],
    ["**/README.md", "a/b/README.md", true],
    ["a/**/z.md", "a/z.md", true],
    ["a/**/z.md", "a/b/c/z.md", true],
    ["a/**/z.md", "a/b/c/y.md", false],
    ["file?.md", "file1.md", true],
    ["file?.md", "file12.md", false],
    ["a.b", "axb", false],
    [".claude/hooks/**", ".claude/hooks/x.sh", true],
  ])("%s against %s is %s", (pattern, path, expected) => {
    expect(globToRegExp(pattern).test(path)).toBe(expected);
  });
});

describe("normalizePath", () => {
  it("accepts backslashes and leading ./", () => {
    expect(normalizePath(".\\src\\a.ts")).toBe("src/a.ts");
    expect(normalizePath("/src/a.ts")).toBe("src/a.ts");
  });
});

describe("classifyPath", () => {
  const manifest = parseManifest(FIXTURE);

  it("classifies an engine path", () => {
    expect(classifyPath(manifest, "src/deep/file.ts")).toMatchObject({ class: "engine", pattern: "src/**" });
  });

  it("classifies an instance path", () => {
    expect(classifyPath(manifest, "projects/shop/project.md")).toMatchObject({ class: "instance", pattern: "projects/**" });
  });

  it("classifies a neutralized path and carries its entry", () => {
    expect(classifyPath(manifest, ".gitignore")).toMatchObject({ class: "neutralized", neutralized: { template: "gitignore" } });
    expect(classifyPath(manifest, "conventions.md").neutralized).toEqual({ path: "conventions.md", removeSection: "Learned Conventions" });
  });

  it("classifies a path that matches nothing as unclassified, never guessing", () => {
    expect(classifyPath(manifest, "stray/file.txt")).toEqual({ path: "stray/file.txt", class: "unclassified" });
  });

  it("lets a file's own entry beat its folder's pattern", () => {
    expect(classifyPath(manifest, "assistant/README.md").class).toBe("engine");
    expect(classifyPath(manifest, "assistant/profile.md").class).toBe("instance");
  });

  it("lets a deeper folder beat its parent", () => {
    expect(classifyPath(manifest, "playbooks/start/SKILL.md").class).toBe("engine");
    expect(classifyPath(manifest, "playbooks/private/SKILL.md").class).toBe("instance");
  });

  it("lets a narrower wildcard beat a broader one in the same folder", () => {
    expect(classifyPath(manifest, "docs/guide.md").class).toBe("engine");
    expect(classifyPath(manifest, "docs/notes/a.draft.md").class).toBe("instance");
  });

  it("accepts a Windows-style path", () => {
    expect(classifyPath(manifest, "src\\a.ts").path).toBe("src/a.ts");
  });

  it("breaks an exact tie toward the class that ships less, and says so", () => {
    const tied = parseManifest('version: 1\nengine: ["a/*.md"]\ninstance: ["a/?.md"]\nneutralized: []\n');
    const result = classifyPath(tied, "a/x.md");
    expect(result.class).toBe("instance");
    expect(result.tie).toEqual(["instance", "engine"]);
  });

  it("compiles once for many paths", () => {
    const classify = compileManifest(manifest);
    expect(["src/a.ts", "projects/x", "zzz"].map((path) => classify(path).class)).toEqual(["engine", "instance", "unclassified"]);
  });
});

describe("specificity", () => {
  it("orders a file path above its folder pattern above a recursive wildcard", () => {
    const file = specificity("a/b/c.md");
    const folder = specificity("a/b/**");
    const root = specificity("a/**");
    expect(file[0]).toBeGreaterThan(folder[0]);
    expect(folder[0]).toBeGreaterThan(root[0]);
  });
});

describe("loadManifest", () => {
  it("reads engine-manifest.yaml from a root and reports a missing file", async () => {
    await expect(loadManifest(join(__dirname, "no-such-root"))).rejects.toBeInstanceOf(ManifestError);
  });

  it("loads and validates the repository's own manifest", async () => {
    const manifest = await loadManifest(repoRoot);
    expect(manifest.engine.length).toBeGreaterThan(0);
    // The manifest is itself engine.
    expect(classifyPath(manifest, "engine-manifest.yaml").class).toBe("engine");
  });

  it("classes the machine data homes under assistant/ as instance data", async () => {
    const manifest = await loadManifest(repoRoot);
    for (const path of [
      "assistant/benchmarks/runs/round-1/a.json",
      "assistant/benchmarks/checks/task.json",
      "assistant/benchmarks/configs/calibration-a.yaml",
      "assistant/launch-registry.yaml",
      "assistant/reviews/duncan/2026-12-14T10-20-30Z-01.json",
      "assistant/reviews/duncan/2026-12-14T10-20-30Z-01.kept/a.test.ts",
      "assistant/host/host.json",
    ]) {
      expect(classifyPath(manifest, path).class).toBe("instance");
    }
  });

  it("ships the reviewer's brief and keeps the reviews' records out of git", async () => {
    const manifest = await loadManifest(repoRoot);
    expect(classifyPath(manifest, "domains/it/review/brief.md").class).toBe("engine");
    for (const file of [".gitignore", join(TEMPLATE_DIR, "gitignore")]) {
      expect(readFileSync(join(repoRoot, file), "utf-8").split("\n")).toContain("/assistant/reviews/");
    }
  });

  it("keeps the host's records out of git, in the checkout and in an install", () => {
    for (const file of [".gitignore", join(TEMPLATE_DIR, "gitignore")]) {
      expect(readFileSync(join(repoRoot, file), "utf-8").split("\n")).toContain("/assistant/host/");
    }
  });

  it("has a product template for every neutralized entry that names one", async () => {
    const manifest = await loadManifest(repoRoot);
    const templates = manifest.neutralized.flatMap((entry) => (entry.template === undefined ? [] : [entry.template]));
    expect(templates.length).toBeGreaterThan(0);
    for (const template of templates) expect(existsSync(join(repoRoot, TEMPLATE_DIR, template))).toBe(true);
  });
});

describe("the shipped settings template", () => {
  interface HostSettings {
    hooks?: Record<string, { matcher?: string; hooks: unknown[] }[]>;
    statusLine?: unknown;
  }
  const read = (path: string): HostSettings => JSON.parse(readFileSync(join(repoRoot, path), "utf-8"));

  it("names every hook and the status line of the product's own host settings, and no more", () => {
    const own = read(join(".claude", "settings.json"));
    const shipped = read(join(TEMPLATE_DIR, "settings.json"));
    expect(shipped.hooks).toEqual(own.hooks);
    expect(shipped.statusLine).toEqual(own.statusLine);
  });
});
