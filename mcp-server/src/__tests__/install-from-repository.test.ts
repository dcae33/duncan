import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unpackArchive } from "../release/archive";
import { stageCheckout } from "./helpers/archive-fixture";
import { AMBIENT_VARIABLES, treeRoot, version } from "./helpers/install-fixture";

/**
 * The route of the installing guide's section on an organisation's repository, run as the guide prints
 * it: a repository made from an archive of this checkout the way part 5 of the releasing guide mirrors
 * one (one commit, one tag, the built files added by force), the tag exported into an engine folder
 * with the guide's own commands, then engine-verify and install-init. A change of the guide that breaks
 * the route breaks this test.
 */

const SECTION = "# Installing from an organisation's repository";

let base: string;
let environment: NodeJS.ProcessEnv;

/** The bash blocks of the guide's section, with the placeholders of the guide filled in for this run. */
function guideCommands(url: string): string[] {
  const guide = readFileSync(join(treeRoot, "docs", "guides", "installing.md"), "utf-8");
  const section = guide.slice(guide.indexOf(SECTION));
  expect(section.startsWith(SECTION)).toBe(true);
  return [...section.matchAll(/```bash\n([\s\S]*?)```/g)].map((block) =>
    block[1].replaceAll("{url of the organisation's repository}", url).replace(/(?<![\d.])\d+\.\d+\.\d+(?![\d.])/g, version),
  );
}

function run(command: string, args: string[], cwd: string) {
  const result = spawnSync(command, args, { cwd, encoding: "utf-8", env: environment, timeout: 170_000 });
  if (result.status !== 0) throw new Error(`${[command, ...args].join(" ").slice(0, 300)} exited ${result.status}: ${result.stderr.slice(-500)}`);
  return result;
}

const git = (cwd: string, ...args: string[]) => run("git", ["-c", "user.name=Releaser", "-c", "user.email=releaser@example.test", "-c", "init.defaultBranch=main", ...args], cwd);

/** Every folder or file named .git under a folder. */
function gitEntries(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.name === ".git") return [path];
    return entry.isDirectory() && entry.name !== "node_modules" ? gitEntries(path) : [];
  });
}

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "install-from-repository-"));
  mkdirSync(join(base, "home"), { recursive: true });
  environment = { ...process.env, HOME: join(base, "home"), XDG_CACHE_HOME: join(base, "cache"), NODE_OPTIONS: "", GIT_CONFIG_NOSYSTEM: "1" };
  for (const name of AMBIENT_VARIABLES) delete environment[name];
}, 30_000);
afterAll(() => rmSync(base, { recursive: true, force: true }));

describe("an install made from an organisation's repository", () => {
  const origin = () => join(base, "origin.git");
  const work = () => join(base, "work");

  beforeAll(async () => {
    // The organisation's repository: one commit and one tag with the release as it stands, as part 5 mirrors it.
    const checkout = await stageCheckout("install-from-repository-stage-");
    try {
      const release = join(base, "release");
      await unpackArchive(await checkout.pack(), release);
      git(base, "init", "--quiet", "--bare", origin());
      git(base, "clone", "--quiet", origin(), "mirror-source");
      const mirror = join(base, "mirror-source");
      cpSync(release, mirror, { recursive: true, verbatimSymlinks: true });
      git(mirror, "add", "--force", "--all", ".");
      git(mirror, "commit", "--quiet", "-m", `Release ${version}`);
      git(mirror, "tag", `v${version}`);
      git(mirror, "push", "--quiet", "origin", "HEAD", `v${version}`);
    } finally {
      await checkout.cleanup();
    }
    mkdirSync(work(), { recursive: true });
  }, 170_000);

  it("is made by the guide's commands: no git folder in the engine folder, engine-verify equal, install-init working", () => {
    const [export_, check, install] = guideCommands(origin());
    expect([export_, check, install].every((block) => block !== undefined)).toBe(true);
    const engineDir = join(work(), "my-install", "engine", version);

    run("bash", ["-e", "-c", export_], work());
    expect(existsSync(join(engineDir, "release.yaml"))).toBe(true);
    expect(gitEntries(join(work(), "my-install"))).toEqual([]);

    const verified = run("bash", ["-e", "-c", check], work());
    expect(JSON.parse(verified.stdout)).toMatchObject({ compared: true, equal: true, missing: [], changed: [], added: [] });

    run("bash", ["-e", "-c", install], work());
    const root = join(work(), "my-install");
    expect(statSync(join(root, "duncan")).mode & 0o111).not.toBe(0);
    expect(existsSync(join(root, "instance.yaml"))).toBe(true);
    for (const path of ["CLAUDE.md", "AGENTS.md", ".claude/settings.json"]) expect(existsSync(join(root, path))).toBe(true);
    const workspaces = JSON.parse(run(join(root, "duncan"), ["workspaces", "{}"], root).stdout);
    expect(workspaces.engine).toMatchObject({ layout: "own-folder", version });
    expect(JSON.parse(run(join(root, "duncan"), ["engine-verify", "{}"], root).stdout)).toMatchObject({ equal: true });
  }, 170_000);
});
