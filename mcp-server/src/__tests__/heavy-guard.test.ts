import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { decideHeavyGuard, heavyRunCommandLine, runHeavyGuard } from "../heavy/guard";
import { parseShell } from "../heavy/shell";
import { hasBuild, installEngineFolder } from "./helpers/hook-fixture";

const CLI = "/repo/mcp-server/dist/cli.js";
const scripts: Record<string, Record<string, string>> = {
  "/api": { test: "jest", build: "nest build", lint: "eslint src", typecheck: "tsc --noEmit", check: "npm run lint && npm test", start: "nest start", e2e: "jest --config test/jest-e2e.json" },
};
const readPackage = (directory: string): Record<string, string> | null => scripts[directory] ?? null;
const decide = (command: string, cwd = "/api") => decideHeavyGuard({ command, cwd, cliPath: CLI, readPackage });

const wrappedFor = (argv: string[], cwd = "/api"): string => heavyRunCommandLine(CLI, argv, cwd);

describe("a bare heavy command", () => {
  it.each([
    ["npx jest", ["npx", "jest"]],
    ["npx jest heavy-run --runInBand", ["npx", "jest", "heavy-run", "--runInBand"]],
    ["npm test", ["npm", "test"]],
    ["npm run test -- --maxWorkers=4", ["npm", "run", "test", "--", "--maxWorkers=4"]],
    ["yarn test", ["yarn", "test"]],
    ["pnpm run build", ["pnpm", "run", "build"]],
    ["npm run build", ["npm", "run", "build"]],
    ["npm run lint", ["npm", "run", "lint"]],
    ["npm run typecheck", ["npm", "run", "typecheck"]],
    ["npm run check", ["npm", "run", "check"]],
    ["npm run e2e", ["npm", "run", "e2e"]],
    ["npx ng build --configuration production", ["npx", "ng", "build", "--configuration", "production"]],
    ["ng test", ["ng", "test"]],
    ["npx nest build", ["npx", "nest", "build"]],
    ["npx tsc --noEmit -p tsconfig.json", ["npx", "tsc", "--noEmit", "-p", "tsconfig.json"]],
    ["tsc", ["tsc"]],
    ["npx eslint src", ["npx", "eslint", "src"]],
    ["npx vitest run", ["npx", "vitest", "run"]],
  ])("%s is denied with the heavy-run form", (command, argv) => {
    const decision = decide(command);
    expect(decision.decision).toBe("deny");
    if (decision.decision !== "deny") return;
    expect(decision.wrapped).toBe(wrappedFor(argv));
    expect(decision.reason).toContain("heavy-run");
    expect(decision.reason).toContain(decision.wrapped);
  });

  it("wraps with the absolute CLI path and the absolute working directory", () => {
    const decision = decide("npx jest");
    expect(decision.decision === "deny" && decision.wrapped).toBe(
      `node /repo/mcp-server/dist/cli.js heavy-run '{"command":["npx","jest"],"cwd":"/api"}'`,
    );
  });
});

describe("a compound command", () => {
  it("is denied when any part is heavy, after &&, ; or a pipe, keeping the rest", () => {
    const decision = decide("git status && npx jest 2>&1 | tail -20; echo done");
    expect(decision.decision).toBe("deny");
    expect(decision.decision === "deny" && decision.wrapped).toBe(`git status && ${wrappedFor(["npx", "jest"])} 2>&1 | tail -20; echo done`);
  });

  it("follows a leading cd for the working directory", () => {
    const decision = decide("cd mcp-server && npm run build && npx jest night", "/repo");
    expect(decision.decision === "deny" && decision.wrapped).toBe(
      `cd mcp-server && ${wrappedFor(["npm", "run", "build"], "/repo/mcp-server")} && ${wrappedFor(["npx", "jest", "night"], "/repo/mcp-server")}`,
    );
  });

  it("follows cd to an absolute path and keeps environment prefixes in front", () => {
    const decision = decide("cd /api && CI=1 npm test");
    expect(decision.decision === "deny" && decision.wrapped).toBe(`cd /api && CI=1 ${wrappedFor(["npm", "test"])}`);
  });

  it("names every kind it found", () => {
    const decision = decide("npx tsc --noEmit && npx eslint src");
    expect(decision.decision === "deny" && decision.reason).toContain("typecheck, lint");
  });
});

describe("the command a refusal gives, run as it stands", () => {
  let folder: string;
  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), "heavy given-"));
    mkdirSync(join(folder, "api two"));
    writeFileSync(join(folder, "cli.mjs"), "console.log(JSON.stringify({ input: JSON.parse(process.argv[3]), folder: process.cwd(), ci: process.env.CI }));\n");
  });
  afterEach(() => rm(folder, { recursive: true, force: true }));
  const given = (command: string): { input: { command: string[]; cwd?: string }; folder: string; ci?: string } => {
    const decision = decideHeavyGuard({ command, cwd: folder, cliPath: join(folder, "cli.mjs"), readPackage: () => ({ test: "jest" }) });
    if (decision.decision !== "deny") throw new Error(`let through: ${command}`);
    return JSON.parse(execFileSync("bash", ["-c", decision.wrapped], { cwd: folder, encoding: "utf-8" }));
  };

  it("keeps quotes, spaces and the folder", () => {
    expect(given(`cd "api two" && CI=1 npx jest -t 'it'"'"'s "so"' src/a.ts`)).toEqual({ input: { command: ["npx", "jest", "-t", `it's "so"`, "src/a.ts"], cwd: join(folder, "api two") }, folder: join(folder, "api two"), ci: "1" });
  });

  it("lets the shell fill in a variable where the line did, and nowhere else", () => {
    expect(given(`NAME='two words'; npx jest "$NAME" "src/\${NAME}.ts" '$NAME'`).input.command).toEqual(["npx", "jest", "two words", "src/two words.ts", "$NAME"]);
  });

  it("leaves the folder to the line when a variable names it", () => {
    const { input, folder: where } = given(`DIR="api two"; cd "$DIR" && npx jest`);
    expect(input).toEqual({ command: ["npx", "jest"] });
    expect(where).toBe(join(folder, "api two"));
  });
});

describe("allowed commands", () => {
  it.each([
    ["git status"],
    ["ls -la"],
    ["cat package.json"],
    ["npm install"],
    ["npm run start"],
    ["npx ng serve"],
    ["npx prettier --check ."],
    ["npx jest --listTests"],
    ["grep -rn 'npx jest' src"],
    ["echo \"npm test\""],
  ])("%s is allowed", (command) => {
    expect(decide(command)).toEqual({ decision: "allow" });
  });

  it("allows the wrapped form, alone and in a compound command", () => {
    expect(decide(wrappedFor(["npx", "jest"]))).toEqual({ decision: "allow" });
    expect(decide(`cd /api && ${wrappedFor(["npm", "test"])} 2>&1 | tail -5`)).toEqual({ decision: "allow" });
  });

  it.each([
    ["npx jest $(cat files.txt)"],
    ["(cd /api && npm test)"],
    ["cat <<'EOF'\nnpm test\nEOF"],
    ["echo 'unterminated"],
  ])("allows %j, which it cannot parse", (command) => {
    expect(decide(command)).toEqual({ decision: "allow" });
  });
});

describe("the shell tokenizer", () => {
  it("keeps offsets that point at the words, quotes included", () => {
    const command = `cd 'a b' && npx  jest "x y" 2>/dev/null`;
    const segments = parseShell(command);
    const jest = segments?.[1].words ?? [];
    expect(jest.map((word) => word.text)).toEqual(["npx", "jest", "x y"]);
    expect(command.slice(jest[2].start, jest[2].end)).toBe(`"x y"`);
  });

  it("reads redirections as no part of the argv", () => {
    expect(parseShell("npm test > out.txt 2>&1 &>/dev/null")?.[0].words.map((word) => word.text)).toEqual(["npm", "test"]);
  });
});

describe("the hook input", () => {
  const input = (command: unknown, tool = "Bash", cwd: unknown = "/api") =>
    JSON.stringify({ tool_name: tool, tool_input: { command }, cwd, hook_event_name: "PreToolUse" });

  it("denies in the PreToolUse decision shape", () => {
    const output = JSON.parse(runHeavyGuard(input("npm test"), CLI, readPackage)) as {
      hookSpecificOutput: { hookEventName: string; permissionDecision: string; permissionDecisionReason: string };
    };
    expect(output.hookSpecificOutput.hookEventName).toBe("PreToolUse");
    expect(output.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(output.hookSpecificOutput.permissionDecisionReason).toContain(wrappedFor(["npm", "test"]));
  });

  it("prints nothing to allow, for other tools and for input it cannot read", () => {
    expect(runHeavyGuard(input("git status"), CLI, readPackage)).toBe("");
    expect(runHeavyGuard(input("npm test", "Read"), CLI, readPackage)).toBe("");
    expect(runHeavyGuard(input(42), CLI, readPackage)).toBe("");
    expect(runHeavyGuard("not json", CLI, readPackage)).toBe("");
    expect(runHeavyGuard("", CLI, readPackage)).toBe("");
  });
});

/**
 * The entry, driven the way the harness drives it, in a scratch install whose dist/ holds a shim onto
 * the TypeScript module under the tsx loader; an install without the shim is the unbuilt clone.
 */
describe("the hook entry", () => {
  const mcpRoot = join(__dirname, "..", "..");
  const tsxLoader = pathToFileURL(join(mcpRoot, "node_modules", "tsx", "dist", "loader.mjs")).href;
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "heavy-guard-hook-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  function install(built: boolean): string {
    const hooks = join(root, "mcp-server", "dist-hooks");
    mkdirSync(hooks, { recursive: true });
    const entry = join(hooks, "heavy-guard.mjs");
    copyFileSync(join(mcpRoot, "dist-hooks", "heavy-guard.mjs"), entry);
    if (built) {
      mkdirSync(join(root, "mcp-server", "dist", "heavy"), { recursive: true });
      writeFileSync(
        join(root, "mcp-server", "dist", "heavy", "guard.js"),
        `export * from ${JSON.stringify(join(mcpRoot, "src", "heavy", "guard.ts"))};\n`,
      );
    }
    return entry;
  }

  const run = (entry: string, input: string): string =>
    execFileSync("node", ["--import", tsxLoader, entry], { input, encoding: "utf-8", cwd: tmpdir(), env: { ...process.env, NODE_OPTIONS: "" } });

  const hookInput = (command: string) => JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd: "/nowhere" });

  it("denies a bare npx jest, naming its own install's CLI", () => {
    const output = run(install(true), hookInput("npx jest"));
    const reason = (JSON.parse(output) as { hookSpecificOutput: { permissionDecisionReason: string } }).hookSpecificOutput
      .permissionDecisionReason;
    expect(reason).toContain(`node ${join(root, "mcp-server", "dist", "cli.js")} heavy-run`);
    expect(reason).toContain(`"cwd":"/nowhere"`);
  });

  it("allows git status", () => {
    expect(run(install(true), hookInput("git status"))).toBe("");
  });

  it("allows everything when the dist is missing", () => {
    expect(run(install(false), hookInput("npx jest"))).toBe("");
  });
});

describe("the hook script of an install", () => {
  const withBuild = hasBuild ? it : it.skip;
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "heavy-guard-install-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const runFromEngine = (command: string): string =>
    execFileSync("bash", [join(installEngineFolder(root), "heavy-guard.sh")], {
      input: JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd: "/nowhere" }),
      encoding: "utf-8",
      env: { ...process.env, CLAUDE_PROJECT_DIR: root },
    });

  withBuild("denies a bare npx jest from the engine folder, as at the root", () => {
    const decision = JSON.parse(runFromEngine("npx jest")) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } };
    expect(decision.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(decision.hookSpecificOutput.permissionDecisionReason).toContain("heavy-run");
  });

  withBuild("allows git status from the engine folder", () => {
    expect(runFromEngine("git status")).toBe("");
  });
});

describe("the registration", () => {
  it("runs the adapter before every Bash call, with the prefix the other hooks use", () => {
    const settings = JSON.parse(readFileSync(join(__dirname, "..", "..", "..", ".claude", "settings.json"), "utf-8")) as {
      hooks: Record<string, { matcher?: string; hooks: { type: string; command: string; timeout?: number }[] }[]>;
    };
    expect(settings.hooks.PreToolUse).toContainEqual({
      matcher: "Bash|PowerShell",
      hooks: [{ type: "command", command: 'BASH_ENV= bash "${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/heavy-guard.sh"', timeout: 5 }],
    });
  });
});
