import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LoadedInstance } from "../workspaces/instance";

const ROOT = mkdtempSync(join(tmpdir(), "design-locate-"));
const engineDir = join(ROOT, "engine", "1.0.0");

const workspace = (name: string) => {
  const dir = join(ROOT, "workspaces", name);
  return { name, sphere: name, boundary: "never-leaves" as const, path: `workspaces/${name}`, dir, projectsDir: join(dir, "projects"), personalDir: dir };
};
const instance: LoadedInstance = { mode: "instance", rootDir: ROOT, default: "main", workspaces: [workspace("main"), workspace("second")] };
let current: Record<string, unknown> = {};

jest.mock("../config.js", () => ({
  get config() {
    return current;
  },
}));

import { locateDesignSystem } from "../design/locate";
import { scanDeclaredDesignSystem } from "../design/scan";

const PROJECT = "shop-app";
const CARD = [{ path: "card.css", content: ".card { color: #123456; }" }];

function system(parent: string, name: string, hex: string): void {
  const dir = join(parent, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "tokens.json"),
    JSON.stringify({
      source: { path: "x.css", hash: "aaaaaaaaaaaa", takenOn: "2026-08-11" },
      designSystem: { name, version: "0.1.0" },
      tokens: [{ name: "--primary-50", raw: hex, resolved: hex, scope: "root" }],
    }),
  );
}

function project(): void {
  const dir = join(ROOT, "workspaces", "main", "projects", PROJECT);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "project.md"), `# ${PROJECT}\n\nDesign system: acme\n`);
}

beforeEach(() => {
  current = { rootDir: ROOT, domain: "it", instance, get engineDir() { return engineDir; }, projectsDir: join(ROOT, "workspaces", "main", "projects") };
});
afterEach(() => rmSync(join(ROOT, "workspaces"), { recursive: true, force: true }));
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

describe("locating a design system", () => {
  it("finds one in a workspace and names the places searched", () => {
    system(join(ROOT, "workspaces", "second", "design-systems"), "acme", "#111111");
    expect(locateDesignSystem(current as never, "acme")).toEqual({
      dir: join(ROOT, "workspaces", "second", "design-systems", "acme"),
      searched: ["domains/it/design-systems", "workspaces/main/design-systems", "workspaces/second/design-systems"],
    });
  });

  it("finds one in the old location, and prefers a workspace one of the same name", () => {
    system(join(ROOT, "domains", "it", "design-systems"), "acme", "#111111");
    expect(locateDesignSystem(current as never, "acme").dir).toBe(join(ROOT, "domains", "it", "design-systems", "acme"));
    system(join(ROOT, "workspaces", "main", "design-systems"), "acme", "#222222");
    expect(locateDesignSystem(current as never, "acme").dir).toBe(join(ROOT, "workspaces", "main", "design-systems", "acme"));
    rmSync(join(ROOT, "domains"), { recursive: true, force: true });
  });

  it("reads the domain's folder in legacy mode, and finds nothing for an unknown name", () => {
    system(join(ROOT, "domains", "it", "design-systems"), "acme", "#111111");
    const legacy = { rootDir: ROOT, domain: "it" };
    expect(locateDesignSystem(legacy, "acme")).toEqual({ dir: join(ROOT, "domains", "it", "design-systems", "acme"), searched: ["domains/it/design-systems"] });
    expect(locateDesignSystem(legacy, "nowhere").dir).toBeUndefined();
    rmSync(join(ROOT, "domains"), { recursive: true, force: true });
  });
});

describe("the adherence scan through the locator", () => {
  it("resolves a system held by a workspace", async () => {
    project();
    system(join(ROOT, "workspaces", "second", "design-systems"), "acme", "#123456");
    const result = await scanDeclaredDesignSystem(PROJECT, CARD);
    expect(result.designSystem).toBe("acme");
    expect(result.findings.length).toBeGreaterThan(0);
  });

  it("resolves a system still in the old location", async () => {
    project();
    system(join(ROOT, "domains", "it", "design-systems"), "acme", "#abcdef");
    expect((await scanDeclaredDesignSystem(PROJECT, CARD)).designSystem).toBe("acme");
    rmSync(join(ROOT, "domains"), { recursive: true, force: true });
  });

  it("checks against the workspace one when both exist", async () => {
    project();
    system(join(ROOT, "domains", "it", "design-systems"), "acme", "#abcdef");
    system(join(ROOT, "workspaces", "main", "design-systems"), "acme", "#123456");
    expect((await scanDeclaredDesignSystem(PROJECT, CARD)).findings.length).toBeGreaterThan(0);
    rmSync(join(ROOT, "domains"), { recursive: true, force: true });
  });

  it("gives the same note for an override naming a system that exists nowhere", async () => {
    project();
    const plan = join(ROOT, "workspaces", "main", "projects", PROJECT, "plans");
    mkdirSync(plan, { recursive: true });
    writeFileSync(join(plan, "20260811-ui-demo.md"), "# ui-demo\n\n**UI work**: ui\n**Design system override**: ghost\n\n- task: P1.1\n  name: x\n");
    const result = await scanDeclaredDesignSystem(PROJECT, CARD, { milestone: "ui-demo", task: "P1.1" });
    expect(result.note).toBe('This task names design system "ghost", which has no tokens.json. Nothing was checked against it.');
  });
});
