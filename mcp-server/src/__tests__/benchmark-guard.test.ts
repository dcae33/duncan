import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

/**
 * A benchmark round spends model tokens, so nothing automatic may start one. This scans everything
 * that runs without the operator typing a command (hooks, settings, scheduled triggers) and every
 * playbook, and fails if any of it names the runner other than the benchmark playbook and its wrappers.
 */

const repoRoot = join(__dirname, "..", "..", "..");

const COMMAND = "benchmark-run";

const SCANNED_ROOTS = [
  ".claude/hooks",
  ".claude/agents",
  ".github",
  ".gemini/agents",
  "mcp-server/dist-hooks",
  "mcp-server/src/hooks",
  "domains/it/playbooks",
  "domains/it/prompts",
  ".claude/skills",
  ".gemini/commands",
  ".cursor/commands",
];

const SCANNED_FILES = [".claude/settings.json", ".claude/settings.local.json", ".gemini/settings.json", ".cursor/hooks.json"];

/** The benchmark playbook and the wrappers generated from it. */
const ALLOWED = new Set([
  "domains/it/playbooks/benchmark/SKILL.md",
  ".claude/skills/benchmark/SKILL.md",
  ".gemini/commands/benchmark.toml",
  ".cursor/commands/benchmark.md",
]);

const IGNORED_DIRECTORIES = new Set(["node_modules", ".git"]);

function walk(directory: string): string[] {
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.flatMap((entry) => {
    if (IGNORED_DIRECTORIES.has(entry.name)) return [];
    const path = join(directory, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });
}

/** Files anywhere in the tree whose name says they define a schedule or a cron trigger. */
function scheduledTriggerFiles(root: string): string[] {
  return walk(root).filter((path) => /(?:^|[/._-])(?:schedule[sd]?|cron|crontab)(?:[/._-]|$)/i.test(relative(root, path)));
}

function scanForCommand(root: string, allowed: ReadonlySet<string> = ALLOWED): string[] {
  const files = [
    ...SCANNED_ROOTS.flatMap((scanned) => walk(join(root, scanned))),
    ...SCANNED_FILES.map((file) => join(root, file)),
    ...scheduledTriggerFiles(root),
  ];
  const offenders = new Set<string>();
  for (const path of files) {
    const name = relative(root, path).split("\\").join("/");
    if (allowed.has(name)) continue;
    try {
      if (readFileSync(path, "utf-8").includes(COMMAND)) offenders.add(name);
    } catch {
      // A settings file that does not exist cannot start a round.
    }
  }
  return [...offenders].sort();
}

describe("the never-automatic guard", () => {
  it("finds nothing but the benchmark playbook and its wrappers naming the runner", () => {
    expect(scanForCommand(repoRoot)).toEqual([]);
  });

  it("is not vacuous: the benchmark playbook and its three wrappers do name the runner or point at it", () => {
    expect(readFileSync(join(repoRoot, "domains/it/playbooks/benchmark/SKILL.md"), "utf-8")).toContain(COMMAND);
    expect(scanForCommand(repoRoot, new Set())).toContain("domains/it/playbooks/benchmark/SKILL.md");
    for (const wrapper of [...ALLOWED].filter((file) => !file.startsWith("domains/"))) {
      expect(readFileSync(join(repoRoot, wrapper), "utf-8")).toContain("domains/it/playbooks/benchmark/SKILL.md");
    }
  });

  describe("on a fixture tree", () => {
    let root: string;
    const put = (path: string, text: string): void => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    };

    beforeEach(() => {
      root = mkdtempSync(join(tmpdir(), "benchmark-guard-"));
    });
    afterEach(() => {
      rmSync(root, { recursive: true, force: true });
    });

    it.each([
      [".claude/hooks/start.sh", "node cli.js benchmark-run '{}'"],
      [".claude/settings.json", '{"hooks":{"Stop":[{"hooks":[{"command":"benchmark-run"}]}]}}'],
      [".github/workflows/nightly.yml", "run: benchmark-run"],
      ["ops/nightly-cron.txt", "0 3 * * * benchmark-run"],
      ["domains/it/playbooks/report/SKILL.md", "then call benchmark-run"],
    ])("fails when %s names the runner", (path, text) => {
      put(path, text);
      expect(scanForCommand(root)).toEqual([path]);
    });

    it("allows a night playbook and its wrappers to name night-queue, and fails the moment one names the runner", () => {
      const night = ["domains/it/playbooks/night/SKILL.md", ".claude/skills/night/SKILL.md", ".gemini/commands/night.toml", ".cursor/commands/night.md"];
      for (const path of night) put(path, "queue a plan with night-queue '{\"action\":\"add\"}'");
      expect(scanForCommand(root)).toEqual([]);
      put(night[0], "then call benchmark-run");
      expect(scanForCommand(root)).toEqual([night[0]]);
    });

    it("allows the benchmark playbook and its wrappers", () => {
      for (const path of ALLOWED) put(path, `uses ${COMMAND}`);
      expect(scanForCommand(root)).toEqual([]);
    });
  });
});
