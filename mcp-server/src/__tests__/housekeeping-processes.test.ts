import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DOCKER_TIMEOUT_MS, listContainers, listServers, processesUnder, type DockerRunner } from "../housekeeping/processes";
import { listTestData, parseTestData } from "../housekeeping/test-data";
import { NOTES_END, NOTES_START } from "../notes/working-notes";

let base: string;
let proc: string;
let project: string;
let elsewhere: string;

const BOOT_SECONDS = 1_800_000_000;
const TCP_HEADER = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode";
const socketLine = (port: number, state: string, inode: number): string =>
  `   0: 0100007F:${port.toString(16).toUpperCase().padStart(4, "0")} 00000000:0000 ${state} 00000000:00000000 00:00000000 00000000  1000        0 ${inode} 1 0000000000000000 100 0 0 10 0`;

/** A fake process: its cwd, command line, start (in clock ticks after boot) and socket inodes. */
async function fakeProcess(pid: number, cwd: string, argv: string[], startTicks: number, inodes: number[]): Promise<void> {
  const directory = join(proc, String(pid));
  await mkdir(join(directory, "fd"), { recursive: true });
  await symlink(cwd, join(directory, "cwd"));
  await writeFile(join(directory, "cmdline"), `${argv.join("\u0000")}\u0000`);
  const fields = Array.from({ length: 50 }, () => "0");
  fields[18] = String(startTicks);
  await writeFile(join(directory, "stat"), `${pid} (${argv[0]} x) S ${fields.join(" ")}\n`);
  await symlink("/dev/null", join(directory, "fd", "0"));
  for (const [index, inode] of inodes.entries()) await symlink(`socket:[${inode}]`, join(directory, "fd", String(index + 3)));
}

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "housekeeping-processes-"));
  proc = join(base, "proc");
  project = join(base, "codebases", "shop");
  elsewhere = join(base, "codebases", "other");
  await mkdir(join(proc, "net"), { recursive: true });
  await mkdir(join(project, ".worktrees", "fix", "app"), { recursive: true });
  await mkdir(elsewhere, { recursive: true });
  await writeFile(join(proc, "stat"), `cpu  1 2 3\nbtime ${BOOT_SECONDS}\nprocesses 9\n`);
  await writeFile(join(proc, "net", "tcp"), [TCP_HEADER, socketLine(4200, "0A", 111), socketLine(5984, "0A", 222), socketLine(4300, "01", 333)].join("\n") + "\n");
  await writeFile(join(proc, "net", "tcp6"), [TCP_HEADER, socketLine(4200, "0A", 444)].join("\n") + "\n");
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe("servers", () => {
  it("lists a listening port whose process works under the project, with pid, command, cwd, start and stop command", async () => {
    const cwd = join(project, ".worktrees", "fix", "app");
    await fakeProcess(4321, cwd, ["node", "ng", "serve", "--port", "4200"], 1500, [111, 444, 333]);
    await fakeProcess(999, elsewhere, ["couchdb"], 10, [222]);
    expect(await listServers(project, proc)).toEqual([
      {
        pid: 4321,
        command: "node ng serve --port 4200",
        port: 4200,
        cwd,
        startedAt: new Date((BOOT_SECONDS + 15) * 1000).toISOString(),
        stopCommand: "kill 4321",
      },
    ]);
  });

  it("lists every process working under the project for the worktree check, listening or not", async () => {
    await fakeProcess(10, project, ["bash"], 1, []);
    await fakeProcess(11, elsewhere, ["bash"], 1, []);
    expect((await processesUnder(project, proc)).map((process) => process.pid)).toEqual([10]);
  });

  it("lists nothing where there is no socket table", async () => {
    expect(await listServers(project, join(base, "no-proc"))).toEqual([]);
  });
});

describe("containers", () => {
  const inspect = [
    {
      Id: "a1b2c3d4e5f6a7b8c9d0",
      Name: "/shop-db",
      Config: { Image: "couchdb:3", WorkingDir: "/opt", Labels: { "com.docker.compose.project.working_dir": "" } },
      Mounts: [{ Source: "" }, { Source: "" }],
    },
    { Id: "ffeeddccbbaa99887766", Name: "/unrelated", Config: { Image: "redis", WorkingDir: "/data", Labels: null }, Mounts: [{ Source: "/var/lib/redis" }] },
  ];

  it("lists a container that mounts a path under the project, with its stop command", async () => {
    inspect[0].Mounts = [{ Source: join(project, "data") }, { Source: "/var/lib/other" }];
    inspect[0].Config.Labels = { "com.docker.compose.project.working_dir": project };
    const calls: string[][] = [];
    const docker: DockerRunner = async (args, timeoutMs) => {
      calls.push(args);
      expect(timeoutMs).toBe(DOCKER_TIMEOUT_MS);
      return args[0] === "ps" ? "a1b2c3d4e5f6a7b8c9d0\nffeeddccbbaa99887766\n" : JSON.stringify(inspect);
    };
    expect(await listContainers(project, docker)).toEqual({
      containers: [{ id: "a1b2c3d4e5f6", name: "shop-db", image: "couchdb:3", mounts: [join(project, "data"), project], stopCommand: "docker stop shop-db" }],
      unavailable: null,
    });
    expect(calls[0]).toEqual(["ps", "-q", "--no-trunc"]);
  });

  it("says why when docker cannot be reached, instead of failing", async () => {
    const docker: DockerRunner = async () => {
      throw new Error("docker did not answer within 3 s");
    };
    expect(await listContainers(project, docker)).toEqual({ containers: [], unavailable: "docker did not answer within 3 s" });
  });

  it("lists nothing when no container runs", async () => {
    expect(await listContainers(project, async () => "\n")).toEqual({ containers: [], unavailable: null });
  });
});

describe("test data", () => {
  const notes = (agentPart: string): string => `# m: working notes\n\n${NOTES_START}\n## Test data\n- generated, not read\n${NOTES_END}\n\n## Agent notes\n${agentPart}`;

  it("reads the lines under the Test data heading of the agent part, with the store each names", () => {
    const parsed = parseTestData(
      notes(
        [
          "### Decisions",
          "- not test data",
          "### Test data",
          "- store: shop (CouchDB at http://127.0.0.1:5984); records: draft-1, draft-2, draft-3; by: P2.1 walk-through; at: 2026-10-27 14:00",
          "- three accounts named e2e-hk-*, made by hand",
          "",
          "#### Notes on it",
          "- store: `shop-test`; records: prefix hk-; by: seed; at: 2026-10-27",
          "## Later section",
          "- not test data either",
        ].join("\n"),
      ),
    );
    expect(parsed).toEqual([
      { line: "store: shop (CouchDB at http://127.0.0.1:5984); records: draft-1, draft-2, draft-3; by: P2.1 walk-through; at: 2026-10-27 14:00", store: "shop (CouchDB at http://127.0.0.1:5984)" },
      { line: "three accounts named e2e-hk-*, made by hand", store: null },
      { line: "store: `shop-test`; records: prefix hk-; by: seed; at: 2026-10-27", store: "shop-test" },
    ]);
  });

  it("lists the entries of active milestones only, under each milestone with its notes path", async () => {
    const root = join(base, "root");
    const projectDir = join(root, "domains", "it", "projects", "shop");
    await mkdir(join(projectDir, "state", "notes"), { recursive: true });
    await writeFile(join(projectDir, "state", "meta.yaml"), "version: 1\nactiveMilestones:\n  - checkout\n  - quiet\n  - missing-notes\n");
    const three = ["- store: shop; records: order-1; by: walk-through; at: 2026-10-27", "- store: shop; records: order-2; by: walk-through; at: 2026-10-27", "- store: shop; records: order-3; by: walk-through; at: 2026-10-27"];
    await writeFile(join(projectDir, "state", "notes", "checkout.md"), notes(["### Test data", ...three].join("\n")));
    await writeFile(join(projectDir, "state", "notes", "quiet.md"), notes("### Decisions\n- none\n"));
    await writeFile(join(projectDir, "state", "notes", "done-already.md"), notes(["### Test data", ...three].join("\n")));
    const reports = await listTestData(root, projectDir);
    expect(reports).toHaveLength(1);
    expect(reports[0].milestone).toBe("checkout");
    expect(reports[0].notesPath).toBe("domains/it/projects/shop/state/notes/checkout.md");
    expect(reports[0].entries.map((entry) => entry.store)).toEqual(["shop", "shop", "shop"]);
    expect(reports[0].entries).toHaveLength(3);
  });

  it("lists nothing for a project without meta.yaml", async () => {
    expect(await listTestData(base, join(base, "nowhere"))).toEqual([]);
  });
});
