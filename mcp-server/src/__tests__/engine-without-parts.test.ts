import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COMMANDS, LAYERS, missingFrom, neededParts, partOf } from "../layers";
import { makeInstallFixture, type InstallFixture } from "./helpers/install-fixture";
import { commandImports, topOf } from "./helpers/layer-check";
import { AS_IN_A_TERMINAL } from "./helpers/terminal";

/**
 * The built engine with folders taken out of a copy of it: the workflow goes from a spec to a closed
 * plan, the memory, the rules and the console work, and a command whose part is gone says so. The
 * copies are worked on side by side, a few processes at a time, and every process is awaited.
 */

const AT_ONCE = 4;
const LIMIT_MS = 60_000;

const partsOf = (layer: string): string[] => Object.keys(LAYERS).filter((name) => LAYERS[name].layer === layer);
const ADD_ONS = partsOf("add-on");
const RUNNER = partsOf("runner");
const withThoseThatUseIt = (part: string): string[] => ADD_ONS.filter((other) => neededParts(other).includes(part));

/** The folders taken out, by the name of the engine that is left. */
const ENGINES: Record<string, string[]> = {
  whole: [],
  "without the add-ons": ADD_ONS,
  "without the runner": [...ADD_ONS, ...RUNNER],
  ...Object.fromEntries(ADD_ONS.map((part) => [`without ${part}`, withThoseThatUseIt(part)])),
};
const NAMES = Object.keys(ENGINES);
const STRIPPED = NAMES.filter((name) => name !== "whole");

interface Ended {
  code: number | null;
  stdout: string;
  stderr: string;
}

let running = 0;
const waiting: (() => void)[] = [];

/** A place among the few processes that run at once, given back when the work ends. */
async function inTurn<T>(work: () => Promise<T>): Promise<T> {
  while (running >= AT_ONCE) await new Promise<void>((resolve) => waiting.push(resolve));
  running += 1;
  try {
    return await work();
  } finally {
    running -= 1;
    waiting.shift()?.();
  }
}

const ended = (child: ChildProcess): Promise<number | null> => new Promise((resolve) => child.once("close", (code) => resolve(code)));

function start(program: string, args: string[], environment: NodeJS.ProcessEnv, input = ""): Promise<Ended> {
  return inTurn(async () => {
    const child = spawn(program, args, { cwd: tmpdir(), env: environment, timeout: LIMIT_MS, killSignal: "SIGKILL" });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    // A program that ends without reading its input closes the pipe first.
    child.stdin.on("error", () => undefined);
    child.stdin.end(input);
    const code = await ended(child);
    return { code, stdout, stderr };
  });
}

interface Engine {
  fixture: InstallFixture;
  built: string;
}

const command = ({ fixture, built }: Engine, name: string, input: unknown = {}): Promise<Ended> =>
  start("node", [join(built, "cli.js"), name, JSON.stringify(input)], fixture.environment());

async function makeEngine(gone: string[]): Promise<Engine> {
  const fixture = await makeInstallFixture("engine-without-parts-");
  await fixture.addBuiltCommand();
  const built = join(fixture.engineDir, "mcp-server", "dist");
  for (const part of gone) rmSync(join(built, part), { recursive: true });
  return { fixture, built };
}

const PROJECT = "garden";
const TASK = { project: PROJECT, milestone: "spring", taskId: "P1.1" };
const READER = { by: "a second session", found: "nothing" };
const PASSES = 'node -e "process.exit(0)"';

/** From a workspace to a closed plan, each command after the one it needs. */
const WORKFLOW: [string, unknown][] = [
  ["workspace-init", { name: "yard", sphere: "yard", boundary: "never-leaves" }],
  ["init", { name: PROJECT, vision: "Grow things.", stack: "soil", workspace: "yard" }],
  [
    "create-spec",
    {
      project: PROJECT,
      name: "beds",
      objective: "Grow things.",
      successCriteria: [{ id: "SC-001", outcome: "Beds are planted", observedBy: "the check" }],
      actors: [{ name: "Gardener", description: "Plants." }],
      requirements: [{ id: "FR-001", name: "Beds", description: "Raised beds exist.", acceptance: "the check" }],
      constraints: ["None."],
      interfaces: { provides: "beds", consumes: "soil" },
    },
  ],
  [
    "create-plan",
    {
      project: PROJECT,
      name: "spring",
      specRef: "beds",
      overview: "Plant the beds.",
      doneWhen: [{ outcome: "the check passes", meets: ["SC-001"], command: PASSES }],
      phases: [
        {
          name: "Plant",
          tasks: [{ task: "P1.1", name: "Dig", files: ["beds.css"], owner: "lead", uiWork: "ui", implements: ["FR-001"], action: "Dig.", verify: PASSES, done: "Dug." }],
        },
      ],
    },
  ],
  ["claim-task", TASK],
  ["update-status", { ...TASK, status: "done" }],
  ["complete", { project: PROJECT, milestone: "spring", reader: READER }],
];

/** What reads the install afterwards, in no order. */
const READS: [string, unknown][] = [
  ["rules-status", {}],
  ["recall", { project: PROJECT }],
  ["memory-scan", {}],
  ["validate", { project: PROJECT }],
  ["quality-gate", { project: PROJECT, files: [] }],
  ["setup", { action: "status" }],
  ["upgrade", { dryRun: true }],
];

/** What a host hands a hook; the command is one the guard of heavy jobs refuses. */
const HOOK_INPUT = JSON.stringify({
  session_id: "s1",
  hook_event_name: "PreToolUse",
  source: "startup",
  prompt: "what do the beds need?",
  tool_name: "Bash",
  tool_input: { command: "npm test" },
});

/** Each hook of the engine but the piece they share, run as the host runs it. */
async function runHooks({ fixture }: Engine): Promise<Record<string, Ended>> {
  const folder = join(fixture.engineDir, ".claude", "hooks");
  // The hook that refreshes the graph calls its command only where an index stands.
  mkdirSync(join(fixture.root, "assistant", "graph"), { recursive: true });
  writeFileSync(join(fixture.root, "assistant", "graph", "graph.db"), "");
  const plain = (text: string): string => text.split(fixture.base).join("BASE");
  const results: Record<string, Ended> = {};
  for (const hook of readdirSync(folder).filter((name) => name.endsWith(".sh") && name !== "engine-dir.sh")) {
    const { code, stdout, stderr } = await start("bash", [join(folder, hook)], { ...fixture.environment(), CLAUDE_PROJECT_DIR: fixture.root }, HOOK_INPUT);
    results[hook] = { code, stdout: plain(stdout), stderr: plain(stderr) };
  }
  return results;
}

/** The console of an engine: started, a few pages read, stopped and awaited. */
async function readConsole({ fixture, built }: Engine, pages: string[]): Promise<Record<string, number>> {
  return inTurn(async () => {
    const child = spawn("node", [...AS_IN_A_TERMINAL, join(built, "cli.js"), "serve", '{"port":0}'], { cwd: tmpdir(), env: fixture.environment(), timeout: LIMIT_MS, killSignal: "SIGKILL" });
    const end = ended(child);
    let said = "";
    try {
      const address = await new Promise<string>((resolve, reject) => {
        child.stderr.on("data", (chunk) => {
          said += chunk;
          const found = /companion server on (http:\/\/127\.0\.0\.1:\d+)/.exec(said);
          if (found) resolve(found[1]);
        });
        void end.then(() => reject(new Error(`The console ended: ${said}`)));
      });
      const statuses: Record<string, number> = {};
      for (const page of pages) {
        const answer = await fetch(`${address}${page}`);
        await answer.text();
        statuses[page] = answer.status;
      }
      return statuses;
    } finally {
      child.kill("SIGTERM");
      await end;
    }
  });
}

/** The tools the MCP server of an engine offers. */
async function offeredTools({ fixture, built }: Engine, environment: NodeJS.ProcessEnv = {}): Promise<string[]> {
  return inTurn(async () => {
    const child = spawn("node", [join(built, "index.js")], { cwd: tmpdir(), env: { ...fixture.environment(), ...environment }, timeout: LIMIT_MS, killSignal: "SIGKILL" });
    const end = ended(child);
    let answered = "";
    let failed = "";
    child.stderr.on("data", (chunk) => (failed += chunk));
    child.stdin.on("error", () => undefined);
    const send = (message: object): boolean => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    try {
      return await new Promise<string[]>((resolve, reject) => {
        child.stdout.on("data", (chunk) => {
          answered += chunk;
          const complete = answered.split("\n").slice(0, -1);
          const list = complete.map((line) => JSON.parse(line)).find((message) => message.id === 2);
          if (list) resolve(list.result.tools.map((tool: { name: string }) => tool.name).sort());
        });
        void end.then(() => reject(new Error(`The server ended: ${failed}`)));
        send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "a test", version: "1" } } });
        send({ method: "notifications/initialized" });
        send({ id: 2, method: "tools/list" });
      });
    } finally {
      child.kill("SIGTERM");
      await end;
    }
  });
}

interface Seen {
  answers: Record<string, Ended>;
  leftOut: Record<string, Ended>;
  usage: string;
  console?: Record<string, number>;
  hooks?: Record<string, Ended>;
  tools?: string[];
}

const leftOutOf = (gone: string[]): string[] => gone.flatMap((part) => COMMANDS[part] ?? []);

const LOOKED_AT_CLOSELY = ["whole", "without the add-ons", "without the runner"];

async function look(name: string, engine: Engine): Promise<Seen> {
  const answers: Record<string, Ended> = {};
  for (const [step, input] of WORKFLOW) answers[step] = await command(engine, step, input);
  const gone = ENGINES[name];
  const leftOut: Record<string, Ended> = {};
  const [help] = await Promise.all([
    command(engine, "--help"),
    ...READS.map(async ([step, input]) => {
      answers[step] = await command(engine, step, input);
    }),
    ...leftOutOf(gone).map(async (step) => {
      leftOut[step] = await command(engine, step);
    }),
  ]);
  const found: Seen = { answers, leftOut, usage: help.stdout };
  if (!gone.includes("dashboard")) found.console = await readConsole(engine, ["/", `/${PROJECT}.html`, "/rules", "/benchmarks"]);
  if (LOOKED_AT_CLOSELY.includes(name)) {
    found.hooks = await runHooks(engine);
    found.tools = await offeredTools(engine);
  }
  return found;
}

const engines = new Map<string, Engine>();
const seen = new Map<string, Seen>();
const engineOf = (name: string): Engine => engines.get(name) as Engine;
const seenOf = (name: string): Seen => seen.get(name) as Seen;

beforeAll(async () => {
  for (const name of NAMES) engines.set(name, await makeEngine(ENGINES[name]));
  await Promise.all(NAMES.map(async (name) => seen.set(name, await look(name, engineOf(name)))));
}, 300_000);
afterAll(async () => {
  await Promise.all([...engines.values()].map((engine) => engine.fixture.cleanup()));
}, 60_000);

describe("the map of the commands", () => {
  const imports = commandImports(join(__dirname, "..", "cli.ts"));

  it("holds every command of the command line, each once", () => {
    const mapped = Object.values(COMMANDS).flat();
    expect([...mapped].sort()).toEqual([...imports.keys()].sort());
    expect(new Set(mapped).size).toBe(mapped.length);
    expect(Object.keys(COMMANDS).filter((part) => part !== "core" && !["runner", "add-on"].includes(LAYERS[part]?.layer))).toEqual([]);
  });

  it("holds a command to what its part may use, so that one of the core loads nothing of a higher layer", () => {
    const beyond = [...imports].flatMap(([name, files]) => {
      const part = partOf(name);
      const allowed = part === undefined ? [] : neededParts(part);
      return [...files]
        .filter((file) => ["runner", "add-on"].includes(LAYERS[topOf(file)].layer) && !allowed.includes(topOf(file)))
        .map((file) => `${name} -> ${file}`);
    });
    expect(beyond).toEqual([]);
  });
});

describe("what an engine is missing", () => {
  it("is asked of the folder it runs from, with what the part needs", () => {
    const { built } = engineOf("without benchmark");
    expect(missingFrom(built, "graph")).toBeUndefined();
    expect(missingFrom(built, "benchmark")).toBe("benchmark");
    mkdirSync(join(built, "night"));
    expect(missingFrom(built, "night")).toBe("benchmark");
  });
});

describe.each(NAMES)("the engine %s", (name) => {
  it("goes from a workspace and a project to a closed plan", () => {
    const failed = WORKFLOW.map(([step]) => ({ step, ...seenOf(name).answers[step] })).filter(({ code, stderr }) => code !== 0 || /\n\s+at /.test(stderr));
    expect(failed).toEqual([]);
  });

  it("reads the rules, the memory and the state", () => {
    const failed = READS.map(([step]) => ({ step, ...seenOf(name).answers[step] })).filter(({ code }) => code !== 0);
    expect(failed).toEqual([]);
  });

  it("lists its own commands and no other", () => {
    const listed = (usage: string): string[] => [...usage.matchAll(/^ {2}([a-z][a-z-]+) /gm)].map((match) => match[1]);
    const gone = leftOutOf(ENGINES[name]);
    expect(listed(seenOf(name).usage)).toEqual(listed(seenOf("whole").usage).filter((entry) => !gone.includes(entry)));
  });
});

describe.each(STRIPPED)("a command left out of the engine %s", (name) => {
  it("says so in one sentence with exit 1, and names itself and the part", () => {
    const answers = Object.entries(seenOf(name).leftOut);
    expect(answers.map(([step]) => step).sort()).toEqual(leftOutOf(ENGINES[name]).sort());
    for (const [step, { code, stdout, stderr }] of answers) {
      expect({ step, code, stdout, answer: JSON.parse(stderr) }).toEqual({
        step,
        code: 1,
        stdout: "",
        answer: { error: `The command ${step} cannot run: this install does not have ${LAYERS[partOf(step) as string].name}.` },
      });
    }
  });
});

describe("the console", () => {
  it.each(NAMES.filter((name) => !ENGINES[name].includes("dashboard")))("shows its pages in the engine %s", (name) => {
    expect(seenOf(name).console).toEqual({ "/": 200, [`/${PROJECT}.html`]: 200, "/rules": 200, "/benchmarks": ENGINES[name].includes("benchmark") ? 404 : 200 });
  });
});

describe("what was not looked at is said", () => {
  it.each(NAMES)("in the engine %s", (name) => {
    const says = (step: string, part: string, words: string): void => {
      const { stdout } = seenOf(name).answers[step];
      if (ENGINES[name].includes(part)) expect(stdout).toContain(words);
      else expect(stdout).not.toContain("this install does not have");
    };
    says("claim-task", "design", "The design system of this task was not looked at: this install does not have the design systems, or lacks another part needed for that.");
    says("quality-gate", "design", "The design system was not looked at: this install does not have the design systems, or lacks another part needed for that.");
    says("complete", "metrics", "this install does not have the metrics, or lacks another part needed for that");
    says("setup", "models", "this install does not have the model sessions, or lacks another part needed for that");
    says("upgrade", "models", "this install does not have the model sessions, or lacks another part needed for that");
  });
});

describe("the hooks of an install", () => {
  it.each(["without the add-ons", "without the runner"])("end in the engine %s as they do with every part", (name) => {
    expect(seenOf(name).hooks).toEqual(seenOf("whole").hooks);
  });

  it("end well, and the guard of heavy jobs still refuses", () => {
    const hooks = seenOf("without the runner").hooks ?? {};
    expect(Object.entries(hooks).filter(([, { code }]) => code !== 0)).toEqual([]);
    expect(hooks["heavy-guard.sh"].stdout).toContain('"deny"');
  });
});

describe("the MCP server", () => {
  const TOOLS = ["get_next_tasks", "sync_conventions"];

  it.each(LOOKED_AT_CLOSELY)("starts and offers its two tools in the engine %s", (name) => {
    expect(seenOf(name).tools).toEqual(TOOLS);
  });

  it("offers the asking of the person only where the sessions of the console are", async () => {
    const asking = { DUNCAN_HOST_ASKED: tmpdir(), DUNCAN_HOST_ANSWERS: tmpdir() };
    expect(await offeredTools(engineOf("whole"), asking)).toEqual(["approve", ...TOOLS]);
    expect(await offeredTools(engineOf("without the runner"), asking)).toEqual(TOOLS);
  }, 60_000);
});
