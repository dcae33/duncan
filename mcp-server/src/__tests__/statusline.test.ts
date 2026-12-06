import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installHooks } from "./helpers/hook-fixture";
import { pathToFileURL } from "node:url";
import { statusLineOf, tokensLabel } from "../governor/statusline";

/**
 * The status line: the pure rendering, then the entry and the wrapper driven the way the host
 * drives them (the entry copied into a scratch install whose dist/ shims onto the sources, under
 * the tsx loader, as in the context-budget hook test), then the setting that installs it.
 */

const mcpRoot = join(__dirname, "..", "..");
const repoRoot = join(mcpRoot, "..");
const entrySource = join(mcpRoot, "dist-hooks", "statusline.mjs");
const wrapper = join(repoRoot, ".claude", "hooks", "statusline.sh");
const tsxLoader = pathToFileURL(join(mcpRoot, "node_modules", "tsx", "dist", "loader.mjs")).href;

const cap = 300_000;
const plain = { cap, color: false, branchOf: () => "personal/main" };

/** The host's stdin for a session whose latest message was sent with the given context. */
const session = (context: number | null, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({
    context_window: {
      context_window_size: 1_000_000,
      ...(context === null
        ? {}
        : { current_usage: { input_tokens: 10, cache_read_input_tokens: context - 2_010, cache_creation_input_tokens: 2_000, output_tokens: 99 } }),
    },
    model: { display_name: "Opus 5.5" },
    rate_limits: { five_hour: { used_percentage: 34.4 } },
    workspace: { current_dir: "/repo" },
    ...extra,
  });

describe("the status line", () => {
  it("shows the context against the window and the soft cap, the model, the five-hour limit and the branch", () => {
    expect(statusLineOf(session(142_000), plain)).toBe("ctx 142k / 1M · 14% · cap 300k 47% · Opus 5.5 · 5h 34% · personal/main");
  });

  it("counts input, cache read and cache creation, not output, as the budget sensor does", () => {
    expect(statusLineOf(session(300_000), plain)).toContain("ctx 300k");
  });

  it("follows the cap it is given", () => {
    expect(statusLineOf(session(150_000), { ...plain, cap: 100_000 })).toContain("cap 100k 150%");
  });

  it("before the first message shows a dash for the context and keeps the rest", () => {
    expect(statusLineOf(session(null), plain)).toBe("ctx — · Opus 5.5 · 5h 34% · personal/main");
  });

  it("leaves out what the host does not send", () => {
    const bare = JSON.stringify({ context_window: { current_usage: { input_tokens: 50_000 } } });
    expect(statusLineOf(bare, { ...plain, branchOf: () => "" })).toBe("ctx 50k · cap 300k 17%");
  });

  it("looks the branch up for the workspace's current directory, else the cwd", () => {
    const seen: string[] = [];
    const branchOf = (dir: string): string => (seen.push(dir), "b");
    statusLineOf(session(1_000), { ...plain, branchOf });
    statusLineOf(session(1_000, { workspace: {}, cwd: "/elsewhere" }), { ...plain, branchOf });
    expect(seen).toEqual(["/repo", "/elsewhere"]);
  });

  it("colours the context and the limit green, yellow from 50% and red from 80% of their share", () => {
    const coloured = (context: number): string => statusLineOf(session(context), { ...plain, color: true });
    expect(coloured(100_000)).toContain("\x1b[32mctx 100k");
    expect(coloured(150_000)).toContain("\x1b[33mctx 150k");
    expect(coloured(240_000)).toContain("\x1b[31mctx 240k");
    expect(coloured(100_000)).toContain("\x1b[32m34%");
  });

  it("is one line whatever the input, and ctx ? for input that will not parse", () => {
    expect(statusLineOf("not json", plain)).toBe("ctx ?");
    expect(statusLineOf("[]", plain)).toBe("ctx ?");
    expect(statusLineOf(session(1_000, { model: { display_name: "two\nlines" } }), plain)).not.toContain("\n");
  });

  it("labels tokens in thousands below a million and in millions from there", () => {
    expect(tokensLabel(141_600)).toBe("142k");
    expect(tokensLabel(1_000_000)).toBe("1M");
    expect(tokensLabel(1_500_000)).toBe("1.5M");
  });
});

describe("the entry and the wrapper", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "statusline-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  function install(built: boolean): string {
    const hooks = join(root, "mcp-server", "dist-hooks");
    mkdirSync(hooks, { recursive: true });
    const entry = join(hooks, "statusline.mjs");
    copyFileSync(entrySource, entry);
    if (built) {
      const dist = join(root, "mcp-server", "dist");
      mkdirSync(join(dist, "governor"), { recursive: true });
      writeFileSync(join(dist, "config.js"), `export * from ${JSON.stringify(join(mcpRoot, "src", "config.ts"))};\n`);
      writeFileSync(
        join(dist, "governor", "statusline.js"),
        `export * from ${JSON.stringify(join(mcpRoot, "src", "governor", "statusline.ts"))};\n`,
      );
    }
    return entry;
  }

  const runEntry = (entry: string, input: string): string => {
    // The shim loads the real config, so the cap is pinned against an instance's own config.json.
    const env: NodeJS.ProcessEnv = { ...process.env, AI_CONTEXT_SOFT_CAP: String(cap), NODE_OPTIONS: "", NO_COLOR: "1" };
    return execFileSync("node", ["--import", tsxLoader, entry], { input, encoding: "utf-8", cwd: tmpdir(), env });
  };

  it("prints the line for the host's stdin, uncoloured under NO_COLOR", () => {
    const output = runEntry(install(true), session(142_000, { workspace: { current_dir: root } }));
    expect(output).toBe("ctx 142k / 1M · 14% · cap 300k 47% · Opus 5.5 · 5h 34%\n");
  });

  it("prints ctx ? with no dist present, at exit zero", () => {
    expect(runEntry(install(false), session(142_000))).toBe("ctx ?\n");
  });

  it("is a thin wrapper over the tested module", () => {
    const source = readFileSync(entrySource, "utf-8");
    expect(source).toContain('await import("../dist/governor/statusline.js")');
    expect(source).toContain("config.contextSoftCap");
    expect(source).toContain("process.exit(0)");
  });

  it("the shell wrapper is valid bash and prints ctx ? where there is no entry", () => {
    execFileSync("bash", ["-n", wrapper]);
    // The wrapper finds its entry from where it sits, so the root with no entry carries its own copy.
    const output = execFileSync("bash", [join(installHooks(root), "statusline.sh")], { input: session(1_000), encoding: "utf-8", env: { ...process.env, CLAUDE_PROJECT_DIR: root } });
    expect(output).toBe("ctx ?\n");
  });

  it("is installed as the Claude Code statusLine, through the wrapper, with BASH_ENV cleared", () => {
    const settings = JSON.parse(readFileSync(join(repoRoot, ".claude", "settings.json"), "utf-8")) as {
      statusLine?: { type: string; command: string };
    };
    expect(settings.statusLine?.type).toBe("command");
    expect(settings.statusLine?.command).toBe('BASH_ENV= bash "${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/statusline.sh"');
  });
});
