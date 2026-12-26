import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SERVE_ENDS, STOP_LIMIT_MS } from "../host/ends";
import { describeService, serviceFinding, serviceName, servicePath, ServiceError, type ServiceContext } from "../host/service";
import { makeInstallFixture, version } from "./helpers/install-fixture";

/** The description of the host's service: printed for a person to put in, never installed by the product. */

let base: string;
let root: string;
let home: string;
let engine: string;
let programs: string;

const program = (name: string): string => {
  const path = join(programs, name);
  writeFileSync(path, "#!/bin/sh\n", "utf-8");
  chmodSync(path, 0o755);
  return path;
};

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "host-service-"));
  root = join(base, "my install 100%");
  home = join(base, "home");
  engine = join(root, "engine", "9.9.9");
  programs = join(base, "bin");
  for (const folder of [join(engine, "mcp-server", "dist"), home, programs]) mkdirSync(folder, { recursive: true });
  writeFileSync(join(engine, "mcp-server", "dist", "cli.js"), "", "utf-8");
  program("claude");
  program("bwrap");
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const context = (changed: Partial<ServiceContext> = {}): ServiceContext => ({ rootDir: root, engineDir: engine, environment: { PATH: programs, ANTHROPIC_API_KEY: "sk-not-to-be-named" }, home, hasSystemd: true, ...changed });

const escaped = (path: string): string => path.replace(/%/g, "%%");

/** The printed line, run by a shell with its command in place of one that fails: the description in place stays as it was. */
function expectKeptThroughFailure(typed: string, name: string): void {
  const folder = join(home, ".config", "systemd", "user");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, name), "the one in place\n", "utf-8");
  const fails = typed.replace(/^.* host-service > /, "false > ");
  const succeeds = typed.replace(/^.* host-service > /, "echo new > ");
  const run = (line: string): number | null => spawnSync("sh", ["-c", line], { env: { ...process.env, HOME: home } }).status;
  expect(run(fails)).not.toBe(0);
  expect(readFileSync(join(folder, name), "utf-8")).toBe("the one in place\n");
  expect(run(succeeds)).toBe(0);
  expect(readFileSync(join(folder, name), "utf-8")).toBe("new\n");
}

describe("the description of the service", () => {
  it("names this install, its engine and every program by its full path, and starts serve", () => {
    const text = describeService(context());
    expect(text).toContain(`ExecStart="${process.execPath}" "${escaped(join(engine, "mcp-server", "dist", "cli.js"))}" serve`);
    expect(text).toContain(`WorkingDirectory=${escaped(root)}\n`);
    expect(text).toContain(`Environment="DUNCAN_ROOT=${escaped(root)}"`);
    expect(text).toContain(join(programs, "claude"));
    expect(text).toContain(join(programs, "bwrap"));
    expect(text).toMatch(new RegExp(`Environment="PATH=[^"]*${programs.replace(/[/.]/g, "\\$&")}`));
    expect(text).not.toContain("sk-not-to-be-named");
    expect(text).not.toMatch(/secret=|devices-code/);
  });

  it("starts again after a fault that may pass, with a pause that grows, gives up, and never after one that will not pass", () => {
    const text = describeService(context());
    for (const line of ["Restart=on-failure", "RestartSec=10", "RestartSteps=5", "RestartMaxDelaySec=120", `RestartPreventExitStatus=${SERVE_ENDS.willNotPass}`, "StartLimitBurst=8", "StartLimitIntervalSec=1200", "KillMode=mixed", "WantedBy=default.target"]) expect(text).toContain(`\n${line}\n`);
  });

  it("takes away no right the sandbox of a session needs, and says in a line what that is", () => {
    const text = describeService(context());
    const directives = text.split("\n").filter((line) => !line.startsWith("#"));
    expect(directives.filter((line) => /^(RestrictNamespaces|PrivateUsers|NoNewPrivileges|SystemCallFilter|Protect|Private|Restrict|CapabilityBoundingSet)/.test(line))).toEqual([]);
    expect(text).toMatch(/^# .*bubblewrap.*namespaces/m);
  });

  it("holds the lines a person types, and says that nothing was installed", () => {
    const text = describeService(context());
    const name = serviceName(root);
    expect(name).toMatch(/^duncan-host-[0-9a-f]{8}\.service$/);
    expect(serviceName(join(base, "another"))).not.toBe(name);
    for (const line of [`host-service > ~/.config/systemd/user/${name}.new && mv ~/.config/systemd/user/${name}.new ~/.config/systemd/user/${name}\n`,`systemctl --user enable --now ${name}`, "loginctl enable-linger", `journalctl --user -u ${name}`, `systemctl --user disable --now ${name}`, "installs nothing"]) expect(text).toContain(line);
    expect(existsSync(join(home, ".config"))).toBe(false);
  });

  it("gives the service longer for its stop than the host gives its own end", () => {
    const seconds = Number(/^TimeoutStopSec=(\d+)$/m.exec(describeService(context()))?.[1]);
    expect(seconds * 1000).toBeGreaterThanOrEqual(2 * STOP_LIMIT_MS);
  });

  it.each(["a$b", "a\\b"])("is not made for a path that holds %s, which the service manager would not read back", (name) => {
    expect(() => describeService(context({ nodePath: join(base, name, "node") }))).toThrow(ServiceError);
    expect(() => describeService(context({ nodePath: join(base, name, "node") }))).toThrow(/dollar sign or a backslash/);
    expect(() => describeService(context({ rootDir: join(base, name) }))).toThrow(/dollar sign or a backslash/);
  });

  it("types a line for printing it again that leaves the one in place where the command fails", () => {
    const name = serviceName(root);
    const typed = /^# {3}(.* host-service > .*)$/m.exec(describeService(context()))?.[1] as string;
    expectKeptThroughFailure(typed, name);
  });

  it("is not made where the command line of the model is not found, nor for another service manager", () => {
    expect(() => describeService(context({ environment: { PATH: join(base, "empty") } }))).toThrow(ServiceError);
    expect(() => describeService(context({ environment: { PATH: join(base, "empty") } }))).toThrow("claude");
    expect(() => describeService(context({ hasSystemd: false }))).toThrow("systemd alone");
  });

  const hasChecker = spawnSync("systemd-analyze", ["--version"]).status === 0;
  (hasChecker ? it : it.skip)("passes systemd's own check", () => {
    const file = join(base, serviceName(root));
    writeFileSync(file, describeService(context()), "utf-8");
    const result = spawnSync("systemd-analyze", ["verify", "--user", "--man=no", file], { encoding: "utf-8", env: { ...process.env, XDG_RUNTIME_DIR: base } });
    expect(result.stderr.split("\n").filter((line) => line.includes("duncan-host"))).toEqual([]);
    expect(result.status).toBe(0);
  });
});

describe("the description that is in place", () => {
  const place = (text: string): void => {
    mkdirSync(join(home, ".config", "systemd", "user"), { recursive: true });
    writeFileSync(servicePath(root, home), text, "utf-8");
  };

  it("lies in the account's own folder of systemd", () => {
    expect(servicePath(root, home)).toBe(join(home, ".config", "systemd", "user", serviceName(root)));
  });

  it("is nothing to speak of when there is none or it is the one that would be printed", () => {
    expect(serviceFinding(context())).toBeUndefined();
    place(describeService(context()));
    expect(serviceFinding(context())).toBeUndefined();
  });

  it("is said to name an old engine after the engine moved", () => {
    place(describeService(context()));
    const finding = serviceFinding(context({ engineDir: join(root, "engine", "10.0.0") }));
    expect(finding).toContain("old engine");
    expect(finding).toContain("host-service");
    expect(finding).toContain("daemon-reload");
  });

  it("is to be printed again by a line that leaves it where the command fails", () => {
    place(describeService(context()));
    const finding = serviceFinding(context({ engineDir: join(root, "engine", "10.0.0") })) as string;
    const typed = /print it again with (.*?), then systemctl/.exec(finding)?.[1] as string;
    expectKeptThroughFailure(typed, serviceName(root));
  });

  it("is said to differ when a program moved, also where the terminal no longer finds it", () => {
    place(describeService(context()).replace("RestartSec=10", "RestartSec=1"));
    expect(serviceFinding(context())).toContain("not the one");
    expect(serviceFinding(context({ environment: { PATH: join(base, "empty") } }))).toBeUndefined();
  });
});

describe("the command host-service", () => {
  const runsSystemd = existsSync("/run/systemd/system");
  (runsSystemd ? it : it.skip)("prints the description of the engine in use and installs nothing", async () => {
    const fixture = await makeInstallFixture("host-service-command-");
    const path = process.env.PATH;
    process.env.PATH = `${programs}:${path}`;
    try {
      const result = fixture.runRaw("host-service");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain(join("engine", version, "mcp-server", "dist", "cli.js"));
      expect(result.stdout.startsWith("#")).toBe(true);
      expect(result.stdout).toContain("[Service]");
      // Without the network setting a service could not be opened by anybody, and the person is told beside the description.
      expect(result.stderr).toContain("hostNetwork");
      expect(existsSync(join(fixture.base, "home", ".config", "systemd"))).toBe(false);
    } finally {
      process.env.PATH = path;
      await fixture.cleanup();
    }
  }, 60_000);
});
