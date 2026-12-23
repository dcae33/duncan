import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadSettings } from "../config-root";
import { createHostRuns, HostSettingError, type HostRuns, type HostRunsContext } from "../host/runs";
import { decideSessionClass } from "../host/setting";
import { resolveSessionClasses } from "../workspaces/part-settings";
import { makeFakeClaude, type FakeClaude } from "./helpers/fake-claude";
import { OUTSIDE_SANDBOX } from "./helpers/open-sessions";

/** The install's default class and a project's, in the install's settings, and the one function that decides a new session's class. */

let base: string;
let root: string;
let fake: FakeClaude;
let runs: HostRuns | undefined;
let started: HostRuns[];

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "host-class-setting-")));
  root = join(base, "install");
  mkdirSync(join(root, "workspaces", "main", "projects", "billing"), { recursive: true });
  mkdirSync(join(root, "workspaces", "main", "projects", "atlas"), { recursive: true });
  fake = makeFakeClaude(base);
  runs = undefined;
  started = [];
});

afterEach(async () => {
  // Each start makes its own host; every one must finish writing before the folder goes.
  await Promise.all(started.map((host) => host.idle()));
  rmSync(base, { recursive: true, force: true });
});

const hostRuns = (classes: HostRunsContext["classes"]): HostRuns =>
  createHostRuns({ install: { rootDir: root, workspaces: [{ name: "main", dir: join(root, "workspaces", "main") }], checkSpending: () => undefined, ...OUTSIDE_SANDBOX }, program: [fake.program], ...(classes === undefined ? {} : { classes }) });

/** The class a session started with these settings is given, as its record keeps it. */
function classOfStart(classes: HostRunsContext["classes"], project: string | null, modelClass?: string): string | undefined {
  runs = hostRuns(classes);
  started.push(runs);
  const answer = runs.start({ project, words: "Work.", ...(modelClass === undefined ? {} : { modelClass }) });
  if (!("session" in answer)) throw new Error(answer.refused);
  return answer.session.modelClass;
}

describe("the one order", () => {
  const classes = { install: "light" as const, projects: { billing: "frontier" as const } };

  it("takes the fixed class first, then the class asked for, the project's default, the install's default and standard", () => {
    expect(decideSessionClass({ project: "billing", asked: "light", classes, fixed: "standard" })).toBe("standard");
    expect(decideSessionClass({ project: "billing", asked: "standard", classes })).toBe("standard");
    expect(decideSessionClass({ project: "billing", classes })).toBe("frontier");
    expect(decideSessionClass({ project: "atlas", classes })).toBe("light");
    expect(decideSessionClass({ project: null, classes })).toBe("light");
    expect(decideSessionClass({ project: "atlas", classes: { projects: {} } })).toBe("standard");
  });

  it("is the one a start uses, for a project with a default, a project without, and no project", () => {
    const setting = { classes: { install: "light" as const, projects: { billing: "frontier" as const } } };
    expect(classOfStart(setting, "billing")).toBe("frontier");
    expect(classOfStart(setting, "atlas")).toBe("light");
    expect(classOfStart(setting, null)).toBe("light");
    expect(classOfStart(setting, "billing", "standard")).toBe("standard");
  });

  it("gives standard to an install that sets nothing", () => {
    expect(classOfStart(undefined, "billing")).toBe("standard");
    expect(classOfStart(resolveSessionClasses(undefined, undefined), "billing")).toBe("standard");
  });

  it("names the class of the project's default in the run", async () => {
    classOfStart({ classes: { projects: { billing: "frontier" } } }, "billing");
    await runs?.idle();
    expect(fake.calls()[0].argv).toEqual(expect.arrayContaining(["--model", "opus"]));
  });
});

describe("the settings as read", () => {
  it("reads the two entries from the install's config.json", () => {
    writeFileSync(join(root, "config.json"), JSON.stringify({ hostSessionClass: "frontier", hostProjectClasses: { billing: "light" } }));
    const settings = loadSettings(root);
    expect(resolveSessionClasses(settings.hostSessionClass, settings.hostProjectClasses)).toEqual({ classes: { install: "frontier", projects: { billing: "light" } } });
  });

  it("finds a value that is none of the classes a problem, named by its entry and, for a project's, by the project, without stopping the command that reads it", () => {
    expect(resolveSessionClasses("huge", undefined)).toEqual({ problem: 'hostSessionClass in config.json is "huge": it must be one of light, standard, frontier, the class of the console\'s sessions of every project (standard when it is not set).' });
    expect(resolveSessionClasses(undefined, { billing: "opus" })).toEqual({ problem: 'hostProjectClasses in config.json gives the project billing "opus": it must be one of light, standard, frontier.' });
    expect(resolveSessionClasses(undefined, ["light"])).toEqual({ problem: 'hostProjectClasses in config.json is ["light"]: it must name, for each project, one of light, standard, frontier.' });
  });

  it("stops the host's start on a problem, with its sentence", () => {
    const setting = resolveSessionClasses(undefined, { billing: "opus" });
    expect(() => hostRuns(setting)).toThrow(HostSettingError);
    expect(() => hostRuns(setting)).toThrow("hostProjectClasses in config.json gives the project billing");
  });

  it("leaves alone an entry for a project the install does not hold", () => {
    const setting = resolveSessionClasses(undefined, { gone: "light" });
    expect(setting).toEqual({ classes: { projects: { gone: "light" } } });
    expect(classOfStart(setting, "billing")).toBe("standard");
  });
});
