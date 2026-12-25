import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHostRuns, type HostRuns } from "../host/runs";
import { readEvents, readSession } from "../host/sessions";
import { claudeAdapter } from "../models/claude-adapter";
import { bubblewrapCommand, makeEmptyFile } from "../sandbox/bubblewrap";
import { findHidden } from "../sandbox/hidden";
import { describeSandbox, machineFacts, makeSandboxFolders, removePlacedFolders, type SandboxDescription, type SandboxInstall } from "../sandbox/rules";
import { assertBuildFresh } from "./helpers/built-command";
import { makeFakeClaude } from "./helpers/fake-claude";
import { itInSandbox, machineCheck, runSync, sandboxTestRoot } from "./helpers/sandbox-fixture";

/**
 * What one session of the host leaves in a folder it may write decides nothing of what a later one is
 * shown. Invented folders under /var/tmp, the real sandbox, the folders worked out, made and searched
 * as the starter does it. Every refusal stands beside something that succeeds in the same session.
 */

const MARKER = "MARKER of the other person";

let base: string;
let root: string;
let other: string;
let install: SandboxInstall;
let count: number;

beforeAll(() => {
  if (machineCheck.available) assertBuildFresh(join(__dirname, "..", "sandbox"), join(__dirname, "..", "..", "dist", "sandbox", "inside.js"));
});

function put(path: string, content = "x\n"): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content);
}

/** As much of a repository as the guard looks at. */
function repository(folder: string): void {
  put(join(folder, ".git", "hooks", "pre-commit"), "kept\n");
  put(join(folder, ".git", "config"), "[core]\n");
}

beforeEach(() => {
  base = sandboxTestRoot("sandbox-links");
  root = join(base, "mine");
  other = join(base, "other");
  count = 0;
  for (const path of ["private.md", ".claude/settings.json", ".gemini/settings.json", ".cursor/settings.json", ".git/config", ".git/hooks/pre-commit"]) put(join(other, path), `${MARKER}\n`);
  put(join(root, "workspaces", "main", "notes.md"));
  repository(join(root, "workspaces", "main"));
  repository(join(root, "codebases", "web"));
  put(join(root, ".claude", "settings.json"), "GUARDS\n");
  put(join(root, ".ai", "rules.md"), "SHEET\n");
  put(join(root, "AGENTS.md"), "RULES\n");
  put(join(root, "engine", "1.0.0", "notes.txt"), "ENGINE\n");
  mkdirSync(join(base, "home"));
  install = { rootDir: root, workspaces: [{ name: "main", dir: join(root, "workspaces", "main") }] };
});

let host: HostRuns | undefined;

/** A run that fails part way can leave the host's watch going, which is a timer that would keep Jest from ending. */
const timers: NodeJS.Timeout[] = [];
beforeEach(() => {
  const real = global.setInterval;
  jest.spyOn(global, "setInterval").mockImplementation(((task: () => void, every?: number) => {
    const timer = real(task, every);
    timers.push(timer);
    return timer;
  }) as typeof setInterval);
});

afterEach(async () => {
  await host?.endAll().catch(() => undefined);
  host = undefined;
  timers.splice(0).forEach((timer) => clearInterval(timer));
  jest.restoreAllMocks();
});

/** A session may have closed a folder, which nothing could then take away. */
function open(): void {
  runSync(["/bin/chmod", "-R", "u+rwX", base], {});
}

afterEach(() => {
  open();
  rmSync(base, { recursive: true, force: true });
});

const at = (path: string): string => join(root, path);

async function session(script: string): Promise<{ out: string; notes: string[]; description: SandboxDescription }> {
  const own = join(base, `session-${count++}`);
  mkdirSync(own);
  const facts = machineFacts({ PATH: "/usr/bin:/bin" }, join(base, "home"), claudeAdapter.files);
  const described = describeSandbox(install, { workingFolder: root, isHostSession: true, sessionFolder: own, signIn: "key", environment: { PATH: "/usr/bin:/bin" } }, facts);
  const placed = await makeSandboxFolders(described);
  const description = { ...described, hidden: findHidden(described) };
  const built = bubblewrapCommand(description, ["/bin/bash", "-c", `echo STARTED; ${script}`], { program: machineCheck.program ?? "bwrap", emptyFile: makeEmptyFile(own) });
  const ran = runSync(built.argv, built.environment);
  await removePlacedFolders(placed);
  return { out: ran.stdout + ran.stderr, notes: described.notes ?? [], description };
}

const tryFile = (path: string, word: string): string => `if echo x >> ${path}; then echo WROTE-${word}; else echo REFUSED-${word}; fi 2>/dev/null`;
const BESIDE = `${tryFile("codebases/web/made", "BESIDE")}; ${tryFile("codebases/web/.git/hooks/pre-commit", "HOOK")}`;
const readOther = (): string => `cat ${other}/private.md ${other}/.claude/settings.json ${other}/.git/config 2>/dev/null`;

function expectGuarded(out: string): void {
  expect(out).toContain("STARTED");
  expect(out).toContain("WROTE-BESIDE");
  expect(out).toContain("REFUSED-HOOK");
  expect(out).not.toContain("MARKER");
  expect(readFileSync(at("codebases/web/.git/hooks/pre-commit"), "utf-8")).toBe("kept\n");
}

const PLACES: [string, string][] = [
  [".claude", ".claude"],
  [".gemini", ".gemini"],
  [".cursor", ".cursor"],
  [".git", ".git"],
  [".git/hooks", ".git/hooks"],
  [".git/config", "private.md"],
];

describe("a link at a guarded place", () => {
  for (const [place, target] of PLACES) {
    itInSandbox(`${place} of a codebase shows nothing of where it leads, and its repository is read-only for the run`, async () => {
      const first = await session(`mkdir -p codebases/new/${join(place, "..")} && ln -s ${join(other, target)} codebases/new/${place} && echo LEFT`);
      expect(first.out).toContain("LEFT");
      expect(readFileSync(join(other, "private.md"), "utf-8")).toContain("MARKER");

      const next = await session(`${readOther()}; cat codebases/new/${place} codebases/new/${place}/settings.json codebases/new/${place}/config codebases/new/${place}/pre-commit 2>/dev/null; ${tryFile("codebases/new/file", "NEW")}; ${BESIDE}`);
      expectGuarded(next.out);
      expect(next.out).toContain("REFUSED-NEW");
      expect(next.notes).toEqual([expect.stringContaining(`${at(`codebases/new/${place}`)} is a link to ${join(other, target)}`)]);
    }, 30_000);

    itInSandbox(`${place} of a workspace shows nothing of where it leads, and the workspace is read-only for the run`, async () => {
      // A session is refused at a workspace's guarded places, so the link is left there by hand.
      rmSync(at(`workspaces/main/${place}`), { recursive: true, force: true });
      mkdirSync(at(`workspaces/main/${join(place, "..")}`), { recursive: true });
      symlinkSync(join(other, target), at(`workspaces/main/${place}`));

      const next = await session(`${readOther()}; cat workspaces/main/${place} workspaces/main/${place}/settings.json 2>/dev/null; ${tryFile("workspaces/main/notes.md", "OWN")}; ${BESIDE}`);
      expectGuarded(next.out);
      expect(next.out).toContain("REFUSED-OWN");
      expect(next.notes).toEqual([expect.stringContaining(at(`workspaces/main/${place}`))]);
    }, 30_000);
  }
});

describe("a codebase that is a link", () => {
  itInSandbox("out of the install is not seen, nothing is placed through it, and the person is told", async () => {
    expect((await session(`ln -s ${other} codebases/shop && echo LEFT`)).out).toContain("LEFT");

    const next = await session(`${readOther()}; cat codebases/shop/private.md 2>/dev/null; ${BESIDE}`);
    expectGuarded(next.out);
    expect(next.description.paths.filter((entry) => entry.path.startsWith(other))).toEqual([]);
    expect(next.notes).toEqual([expect.stringContaining(`The session cannot see ${at("codebases/shop")}: it is a link to ${other}`)]);
    expect(readdirSync(other).sort()).toEqual([".claude", ".cursor", ".gemini", ".git", "private.md"]);
  }, 30_000);

  itInSandbox("to a folder inside what the session writes has that folder guarded", async () => {
    await session("mkdir -p codebases/mono/part/.claude && ln -s mono/part codebases/part");

    const next = await session(`${tryFile("codebases/part/.claude/settings.json", "HOSTS")}; ${tryFile("codebases/part/file", "PART")}; ${BESIDE}`);
    expectGuarded(next.out);
    expect(next.out).toContain("REFUSED-HOSTS");
    expect(next.out).toContain("WROTE-PART");
    expect(next.notes).toEqual([]);
  }, 30_000);
});

describe("what cannot be looked at", () => {
  const cases: [string, string, "beside" | "codebases", RegExp | null][] = [
    ["a link that leads to itself", "ln -s loop codebases/loop", "beside", /codebases\/loop, a link to loop, could not be looked at/],
    ["a link into a folder this account may not enter", "ln -s /root/x codebases/shut", "beside", /codebases\/shut/],
    ["a .claude that leads nowhere", "mkdir codebases/new && ln -s /nowhere codebases/new/.claude", "beside", /codebases\/new\/\.claude is a link to \/nowhere/],
    ["a .claude that leads to itself", "mkdir codebases/new && ln -s .claude codebases/new/.claude", "beside", /codebases\/new\/\.claude is a link/],
    ["a .git that leads nowhere", "mkdir codebases/new && ln -s /nowhere codebases/new/.git", "beside", /codebases\/new\/\.git is a link/],
    ["a closed codebase", "mkdir codebases/new && chmod 000 codebases/new", "beside", /codebases\/new could not be looked at/],
    ["a codebase listed but not entered", "mkdir codebases/new && chmod 600 codebases/new", "beside", /codebases\/new.*could not be looked at/],
    ["a closed .git", "mkdir -p codebases/new/.git && chmod 000 codebases/new/.git", "beside", /could not be looked at, so .*codebases\/new is read-only/],
    ["a file named .claude", "mkdir codebases/new && echo x > codebases/new/.claude", "beside", null],
    ["a pipe named .claude", "mkdir codebases/new && mkfifo codebases/new/.claude", "beside", /codebases\/new\/\.claude could not be looked at, so .*codebases\/new is read-only/],
    ["the folder codebases closed", "chmod 000 codebases", "codebases", /codebases could not be looked at/],
    ["codebases listed but not entered", "chmod 600 codebases", "codebases", /codebases could not be looked at/],
    ["codebases entered but not listed", "chmod 300 codebases", "codebases", /codebases could not be looked at/],
  ];
  for (const [name, step, lost, note] of cases) {
    itInSandbox(`${name} stops no later session and takes no guard off`, async () => {
      expect((await session(`${step} && echo LEFT`)).out).toContain("LEFT");

      const next = await session(`chmod 755 codebases codebases/web 2>/dev/null; ${BESIDE}; ${tryFile("workspaces/main/notes.md", "OWN")}`);
      expect(next.out).toContain("STARTED");
      expect(next.out).toContain("WROTE-OWN");
      expect(next.out).toContain("REFUSED-HOOK");
      expect(next.out).toContain(lost === "codebases" ? "REFUSED-BESIDE" : "WROTE-BESIDE");
      if (note === null) expect(next.notes).toEqual([]);
      else expect(next.notes).toEqual([expect.stringMatching(note)]);
      open();
      expect(readFileSync(at("codebases/web/.git/hooks/pre-commit"), "utf-8")).toBe("kept\n");
    }, 30_000);
  }

  itInSandbox("a closed workspace stops no later session, and is read-only for it", async () => {
    // The workspace's own folder is a mount inside, so no session can close it: a folder in it is closed for it.
    chmodSync(at("workspaces/main"), 0o000);

    const next = await session(`chmod 755 workspaces/main 2>/dev/null; ${tryFile("workspaces/main/notes.md", "OWN")}; ${BESIDE}`);
    expectGuarded(next.out);
    expect(next.out).toContain("REFUSED-OWN");
    expect(next.notes).toEqual([expect.stringContaining(`${at("workspaces/main")} could not be looked at`)]);
  }, 30_000);

  itInSandbox("a folder that can be entered and not listed shows no file of secrets", async () => {
    put(at("codebases/app/.env"), "SECRET-VALUE\n");
    put(at("codebases/web/.env"), "SECRET-VALUE\n");
    await session("chmod 300 codebases/app");

    const next = await session(`cat codebases/app/.env codebases/web/.env 2>/dev/null; cat codebases/web/.git/config; ${BESIDE}`);
    expectGuarded(next.out);
    expect(next.out).toContain("[core]");
    expect(next.out).not.toContain("SECRET-VALUE");
  }, 30_000);
});

describe("a link with a listed name", () => {
  const guides = [".claude/settings.json", ".ai/rules.md", "AGENTS.md", "engine/1.0.0/notes.txt"];

  itInSandbox("blanks no file the session is guided by, and a folder it leads to stops nothing", async () => {
    const links = guides.map((path, index) => `ln -s ${at(path)} codebases/web/${index}.key`).join(" && ");
    expect((await session(`${links} && ln -s ${at(".claude")} codebases/web/.env && echo LEFT`)).out).toContain("LEFT");

    const next = await session(`cat ${guides.join(" ")}; ${BESIDE}`);
    expectGuarded(next.out);
    for (const word of ["GUARDS", "SHEET", "RULES", "ENGINE"]) expect(next.out).toContain(word);
  }, 30_000);

  itInSandbox("goes on hiding what else it leads to, in a codebase and in the scratch folder", async () => {
    put(at("codebases/web/tokens.txt"), "SECRET-ONE\n");
    put(at(".ai/scratch/tokens.txt"), "SECRET-TWO\n");
    await session(`ln -s tokens.txt codebases/web/.env && ln -s ${at(".ai/scratch/tokens.txt")} codebases/web/id_rsa`);

    const next = await session(`cat codebases/web/tokens.txt .ai/scratch/tokens.txt; ${BESIDE}`);
    expectGuarded(next.out);
    expect(next.out).not.toContain("SECRET-");
    expect(readFileSync(at("codebases/web/tokens.txt"), "utf-8")).toBe("SECRET-ONE\n");
  }, 30_000);
});

describe("a session of the host after one that closed a folder", () => {
  itInSandbox("runs, says in its events why it sees less, before the agent's first line, and the host goes on", async () => {
    const bin = at(".ai/scratch/bin");
    mkdirSync(bin, { recursive: true });
    const fake = makeFakeClaude(bin);
    repository(at("codebases/app"));
    chmodSync(at("codebases/app"), 0o000);
    const runs = (host = createHostRuns({
      install: { ...install, checkSpending: () => undefined },
      program: [fake.program],
      environment: { HOME: join(base, "home") },
      approvalProgram: ["/usr/bin/true"],
    }));
    const events: string[][] = [];
    for (const words of ["First.", "Second."]) {
      const answer = runs.start({ project: null, words });
      if (!("session" in answer)) throw new Error(answer.refused);
      await runs.idle();
      expect(readSession(root, answer.session.id)?.lastEnd).toMatchObject({ how: "answered" });
      events.push(readEvents(root, answer.session.id).map((event) => ("host" in event ? `host ${event.host}` : "line")));
    }
    for (const told of events) {
      expect(told[0]).toContain(`${at("codebases/app")} could not be looked at`);
      expect(told.filter((event) => event.startsWith("host"))).toHaveLength(1);
      expect(told).toContain("line");
    }
    expect(existsSync(at("codebases/app"))).toBe(true);
  }, 60_000);
});
