import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

let TEST_ROOT: string;
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, domain: "it", projectsDir: join(TEST_ROOT, "domains", "it", "projects"), codebasesDir: join(TEST_ROOT, "codebases"), workspaces: [{ name: "main", dir: join(TEST_ROOT, "workspaces", "main") }] };
  },
}));

// A full install, so the first page draws the form.
jest.mock("../sandbox/bubblewrap", () => ({
  ...jest.requireActual<typeof import("../sandbox/bubblewrap")>("../sandbox/bubblewrap"),
  checkSandbox: () => ({ available: true, program: "/usr/bin/bwrap", version: "0.9.0", installLine: "sudo apt install bubblewrap" }),
}));

import { startServer, type ServeHandle } from "../dashboard/server";
import { classOnProject, startBody } from "../dashboard/sessions-view";
import { makeHostPass, type HostPass } from "../host/pass";
import { createHostRuns, type HostRuns, type HostRunsContext } from "../host/runs";
import { readSession } from "../host/sessions";
import { makeFakeClaude, type FakeClaude } from "./helpers/fake-claude";
import { openLink, type PassHeaders } from "./helpers/open-link";
import { OUTSIDE_SANDBOX } from "./helpers/open-sessions";

/** The choice of the class in the form that starts a session, and the start address that takes it. */

let handle: ServeHandle | undefined;
let runs: HostRuns | undefined;
let fake: FakeClaude;
let pass: HostPass;
let browser: PassHeaders;

function writeProject(slug: string): void {
  const dir = join(TEST_ROOT, "domains", "it", "projects", slug);
  mkdirSync(join(dir, "state", "milestones"), { recursive: true });
  writeFileSync(join(dir, "project.md"), `# ${slug}\n\nThe ${slug} project.\n`);
  writeFileSync(join(dir, "state", "meta.yaml"), "version: 1\nlastUpdated: x\nactiveMilestones: []\n");
  mkdirSync(join(TEST_ROOT, "workspaces", "main", "projects", slug), { recursive: true });
}

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "serve-session-class-"));
  writeProject("alpha");
  writeProject("billing");
  // The install names its standard model itself; the others keep their default names.
  writeFileSync(join(TEST_ROOT, "config.json"), JSON.stringify({ models: { signIn: "subscription", names: { standard: "sonnet-4-5" } } }));
  fake = makeFakeClaude(TEST_ROOT);
  runs = undefined;
  handle = undefined;
});

afterEach(async () => {
  await runs?.idle();
  await handle?.close();
  await rm(TEST_ROOT, { recursive: true, force: true });
});

/** The host with the defaults and the fixed class given, and the console that serves it. */
async function host(given: Pick<HostRunsContext, "classes" | "fixedClassOf"> = {}): Promise<void> {
  runs = createHostRuns({ install: { rootDir: TEST_ROOT, workspaces: [{ name: "main", dir: join(TEST_ROOT, "workspaces", "main") }], checkSpending: () => undefined, ...OUTSIDE_SANDBOX }, program: [fake.program], ...given });
  handle = await startServer(0, { pass: (pass = makeHostPass()), runs });
  browser = await openLink(pass.link(`http://127.0.0.1:${handle.port}`));
}

async function form(): Promise<string> {
  const body = await (await fetch(`http://127.0.0.1:${handle?.port}/`)).text();
  return body.slice(body.indexOf('<form id="start-form"'), body.indexOf("</form>"));
}

async function start(body: Record<string, unknown>): Promise<{ status: number; answer: Record<string, unknown> }> {
  const sent = await fetch(`http://127.0.0.1:${handle?.port}/api/session-start`, { method: "POST", headers: { ...browser, "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: sent.status, answer: (await sent.json()) as Record<string, unknown> };
}

/** The class kept in the record of the session started, and the model its run was given. */
async function startedOn(body: Record<string, unknown>): Promise<{ modelClass: unknown; model: string }> {
  const { status, answer } = await start(body);
  expect(status).toBe(200);
  await runs?.idle();
  const calls = fake.calls();
  const argv = calls[calls.length - 1].argv;
  return { modelClass: readSession(TEST_ROOT, (answer.session as { id: string }).id)?.modelClass, model: argv[argv.indexOf("--model") + 1] };
}

const billingFrontier: HostRunsContext["fixedClassOf"] = (project) => (project === "billing" ? "frontier" : undefined);

describe("the choice of the class in the form", () => {
  it("stands between the project and the words, with a label tied to it, one entry per class in the setting's order with the install's name, standard selected", async () => {
    await host();
    const drawn = await form();
    expect(drawn).toContain('<label for="start-class">Model</label>');
    expect(drawn).toContain('<select id="start-class" name="modelClass"><option value="light">Light (haiku)</option><option value="standard" selected>Standard (sonnet-4-5)</option><option value="frontier">Frontier (opus)</option></select>');
    const order = ['<label for="start-project">', '<label for="start-class">', '<label for="start-words">'].map((label) => drawn.indexOf(label));
    expect(order.every((at, index) => at > 0 && (index === 0 || at > order[index - 1]))).toBe(true);
    expect(drawn).toMatch(/<div class="class-choice" id="start-class-choice">/);
  });

  it("selects the install's default in the first drawing", async () => {
    await host({ classes: { classes: { install: "frontier", projects: {} } } });
    expect(await form()).toContain('<option value="light">Light (haiku)</option><option value="standard">Standard (sonnet-4-5)</option><option value="frontier" selected>Frontier (opus)</option>');
  });

  it("carries for the script each project's default and whether its class is fixed, and the same for no project", async () => {
    await host({ classes: { classes: { install: "light", projects: { alpha: "frontier" } } }, fixedClassOf: billingFrontier });
    const drawn = await form();
    expect(drawn).toContain('<option value="" data-class="light">No project</option><option value="alpha" data-class="frontier">alpha</option><option value="billing" data-class="frontier" data-fixed>billing</option>');
    expect(drawn).toMatch(/<div class="class-choice" id="start-class-choice">/);
  });

  it("is not drawn at all when the class is fixed for no project, the form's first selection", async () => {
    await host({ fixedClassOf: (project) => (project === null ? "light" : undefined) });
    const drawn = await form();
    expect(drawn).toMatch(/<div class="class-choice" id="start-class-choice" hidden>/);
    expect(drawn).toContain('<option value="" data-class="light" data-fixed>No project</option><option value="alpha" data-class="standard">alpha</option>');
  });

  it("is in the console that runs no sessions too, standard selected", async () => {
    handle = await startServer(0, { pass: makeHostPass() });
    const drawn = await form();
    expect(drawn).toContain('<option value="standard" selected>Standard (sonnet-4-5)</option>');
    expect(drawn).toContain('<option value="" data-class="standard">No project</option>');
  });
});

describe("the script's decision on the choice", () => {
  it("selects the project's default once it is picked, and keeps a class the person picked themself", () => {
    expect(classOnProject({ modelClass: "frontier", fixed: false }, undefined)).toEqual({ shown: true, selected: "frontier" });
    expect(classOnProject({ modelClass: "frontier", fixed: false }, "light")).toEqual({ shown: true, selected: "light" });
  });

  it("shows no choice for a project whose class is fixed, and shows it again for another", () => {
    expect(classOnProject({ modelClass: "frontier", fixed: true }, "light")).toMatchObject({ shown: false });
    expect(classOnProject({ modelClass: "standard", fixed: false }, "light")).toEqual({ shown: true, selected: "light" });
  });

  it("sends the class only while the choice is shown", () => {
    expect(startBody("alpha", "Fix it.", "light")).toEqual({ project: "alpha", words: "Fix it.", modelClass: "light" });
    expect(startBody("", "Fix it.", undefined)).toEqual({ project: null, words: "Fix it." });
  });

  it("is served as it is in the page's one script, which reads it in a scope of its own", async () => {
    await host();
    const script = await (await fetch(`http://127.0.0.1:${handle?.port}/scripts/first-page.js`)).text();
    for (const name of ["classOnProject", "startBody"]) expect(script).toContain(`function ${name}(`);
    expect(() => new Function(script)).not.toThrow();
    const decide = new Function(`${script.split("\n(function () {")[0]}\nreturn { classOnProject: classOnProject, startBody: startBody };`)() as { classOnProject: typeof classOnProject; startBody: typeof startBody };
    expect(decide.classOnProject({ modelClass: "light", fixed: false }, undefined)).toEqual({ shown: true, selected: "light" });
    expect(decide.startBody("", "Hello.", "frontier")).toEqual({ project: null, words: "Hello.", modelClass: "frontier" });
  });
});

describe("the start address with a class", () => {
  it("starts on the class sent, in the record and in the run", async () => {
    await host();
    expect(await startedOn({ project: "alpha", words: "Fix it.", modelClass: "light" })).toEqual({ modelClass: "light", model: "haiku" });
  });

  it("decides by the defaults when the field is left out: the project's own, else the install's, else standard", async () => {
    await host({ classes: { classes: { projects: { alpha: "frontier" } } } });
    expect(await startedOn({ project: "alpha", words: "Fix it." })).toEqual({ modelClass: "frontier", model: "opus" });
    expect(await startedOn({ project: "billing", words: "Fix it." })).toEqual({ modelClass: "standard", model: "sonnet-4-5" });
  });

  it("refuses a value that is none of the classes in words that name them, and makes nothing", async () => {
    await host();
    const { status, answer } = await start({ project: "alpha", words: "Fix it.", modelClass: "huge" });
    expect(status).toBe(400);
    expect(answer.error).toBe('"huge" is not a class of model: the classes are light, standard, frontier. No session was started.');
    expect(fake.calls()).toEqual([]);
  });

  it("sets aside a class sent for a project whose class is fixed, and runs it on the fixed class", async () => {
    await host({ fixedClassOf: billingFrontier });
    expect(await startedOn({ project: "billing", words: "Fix it.", modelClass: "light" })).toEqual({ modelClass: "frontier", model: "opus" });
    expect(await startedOn({ project: "alpha", words: "Fix it.", modelClass: "light" })).toEqual({ modelClass: "light", model: "haiku" });
  });
});
