import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHostRuns, HostSettingError, type HostRuns, type HostRunsContext } from "../host/runs";
import { readSession } from "../host/sessions";
import { makeFakeClaude, type FakeClaude } from "./helpers/fake-claude";
import { OUTSIDE_SANDBOX } from "./helpers/open-sessions";

/** A class fixed in code by whoever starts the host, for one project, with nothing fixed for another. */

let base: string;
let root: string;
let fake: FakeClaude;
let runs: HostRuns | undefined;

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "host-class-fixed-")));
  root = join(base, "install");
  mkdirSync(join(root, "workspaces", "main", "projects", "billing"), { recursive: true });
  mkdirSync(join(root, "workspaces", "main", "projects", "atlas"), { recursive: true });
  fake = makeFakeClaude(base);
  runs = undefined;
});

afterEach(async () => {
  await runs?.idle();
  rmSync(base, { recursive: true, force: true });
});

const hostRuns = (fixedClassOf: HostRunsContext["fixedClassOf"], classes: HostRunsContext["classes"] = { classes: { projects: { atlas: "light" } } }): HostRuns =>
  createHostRuns({ install: { rootDir: root, workspaces: [{ name: "main", dir: join(root, "workspaces", "main") }], checkSpending: () => undefined, ...OUTSIDE_SANDBOX }, program: [fake.program], classes, ...(fixedClassOf === undefined ? {} : { fixedClassOf }) });

const billingFrontier: HostRunsContext["fixedClassOf"] = (project) => (project === "billing" ? "frontier" : undefined);

function started(answer: ReturnType<HostRuns["start"]>): string {
  if (!("session" in answer)) throw new Error(answer.refused);
  return answer.session.id;
}

describe("a project whose class is fixed", () => {
  it("runs on the fixed class whatever is asked, a class sent set aside without a refusal, and its record keeps the class", async () => {
    runs = hostRuns(billingFrontier);
    const asked = ["light", "standard", undefined, "huge"].map((modelClass) => started((runs as HostRuns).start({ project: "billing", words: "Work.", ...(modelClass === undefined ? {} : { modelClass }) })));
    await runs.idle();
    expect(asked.map((id) => readSession(root, id)?.modelClass)).toEqual(["frontier", "frontier", "frontier", "frontier"]);
    expect(fake.calls().map((call) => call.argv[call.argv.indexOf("--model") + 1])).toEqual(["opus", "opus", "opus", "opus"]);
  });

  it("leaves another project of the same host its choice and its default", () => {
    runs = hostRuns(billingFrontier);
    expect(readSession(root, started(runs.start({ project: "atlas", words: "Work." })))?.modelClass).toBe("light");
    expect(readSession(root, started(runs.start({ project: "atlas", words: "Work.", modelClass: "standard" })))?.modelClass).toBe("standard");
    expect(readSession(root, started(runs.start({ project: null, words: "Work." })))?.modelClass).toBe("standard");
    expect(runs.start({ project: "atlas", words: "Work.", modelClass: "huge" })).toEqual({ refused: expect.stringContaining('"huge" is not a class of model') as string });
  });
});

describe("the host's start", () => {
  it("asks for every project the install holds and for no project", () => {
    const asked: (string | null)[] = [];
    runs = hostRuns((project) => {
      asked.push(project);
      return undefined;
    });
    expect(asked.sort((first, second) => String(first).localeCompare(String(second)))).toEqual(["atlas", "billing", null]);
  });

  it("refuses to start on an answer that is none of the classes, naming the project, and on a throw", () => {
    expect(() => hostRuns((project) => (project === "atlas" ? ("opus" as never) : undefined))).toThrow(HostSettingError);
    expect(() => hostRuns((project) => (project === "atlas" ? ("opus" as never) : undefined))).toThrow('The class fixed for the project atlas is "opus": it must be one of light, standard, frontier. The host does not start.');
    expect(() =>
      hostRuns(() => {
        throw new Error("no answer");
      }),
    ).toThrow("The class fixed for the project atlas could not be read: no answer. The host does not start.");
  });

  it("with nothing given, decides as the settings say", () => {
    runs = hostRuns(undefined);
    expect(readSession(root, started(runs.start({ project: "billing", words: "Work." })))?.modelClass).toBe("standard");
  });
});

describe("an answer that is wrong later", () => {
  it("starts no session and says so in plain words", () => {
    let answer: unknown;
    runs = hostRuns(() => answer as never);
    answer = "opus";
    expect(runs.start({ project: "billing", words: "Work.", modelClass: "light" })).toEqual({ refused: 'The class fixed for the project billing is "opus": it must be one of light, standard, frontier. No session was started.' });
  });
});
