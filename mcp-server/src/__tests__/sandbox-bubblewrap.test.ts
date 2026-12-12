import { claudeAdapter } from "../models/claude-adapter";
import { chmodSync, mkdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join, sep } from "node:path";
import { bubblewrapCommand, checkSandbox, INSTALL_LINE, makeEmptyFile } from "../sandbox/bubblewrap";
import { sandboxEnvironment } from "../sandbox/environment";
import { findHidden } from "../sandbox/hidden";
import { describeSandbox, machineFacts, makeSandboxFolders, type SandboxDescription } from "../sandbox/rules";
import { itInSandbox, machineCheck, runAsync, runSync, sandboxTestRoot, type Ran } from "./helpers/sandbox-fixture";

let root: string;
let home: string;
let installRoot: string;
let work: string;
let description: SandboxDescription;
let emptyFile: string;

const INVENTED = "invented-secret-value";

function file(path: string, content = INVENTED): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return path;
}

beforeEach(async () => {
  root = sandboxTestRoot("sandbox-bubblewrap");
  home = join(root, "home");
  installRoot = join(root, "install");
  work = join(installRoot, ".ai", "scratch", "job");
  mkdirSync(join(installRoot, "workspaces", "main"), { recursive: true });
  mkdirSync(work, { recursive: true });
  mkdirSync(join(home, "documents"), { recursive: true });
  file(join(home, "documents", "letter.txt"));
  file(join(installRoot, "codebases", "orders-api", ".env"));
  file(join(installRoot, "codebases", "orders-api", "config", "signing.key"));
  file(join(installRoot, "codebases", "orders-api", "README.md"), "readable\n");
  file(join(work, "notes.md"), "readable\n");
  file(join(work, ".env.local"));
  description = await sandboxOf();
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

async function sandboxOf(changes: { writable?: string[] } = {}): Promise<SandboxDescription> {
  const environment = sandboxEnvironment({ starter: { PATH: process.env.PATH, LANG: "C.UTF-8" } });
  const facts = machineFacts({ PATH: process.env.PATH }, home, claudeAdapter.files);
  const install = { rootDir: installRoot, workspaces: [{ name: "main", dir: join(installRoot, "workspaces", "main") }] };
  const described = describeSandbox(install, { workingFolder: work, sessionFolder: join(root, "session"), signIn: "key", environment, ...changes }, facts);
  await makeSandboxFolders(described);
  emptyFile = makeEmptyFile(join(root, "session"));
  return { ...described, hidden: findHidden(described) };
}

function inside(script: string, given: SandboxDescription = description): Ran {
  const command = bubblewrapCommand(given, ["/bin/bash", "-c", script], { program: machineCheck.program ?? "bwrap", emptyFile });
  return runSync(command.argv, command.environment);
}

describe("the check of this machine", () => {
  it("finds bubblewrap here, or says why not", () => {
    if (machineCheck.available) expect(machineCheck.version).toMatch(/^\d+\.\d+\.\d+$/);
    else expect(machineCheck.reason).toBeTruthy();
    expect(machineCheck.installLine).toBe(INSTALL_LINE);
  });

  it("gives the reason and the install line on a machine with no bubblewrap", () => {
    const emptyPath = join(root, "no-programs");
    mkdirSync(emptyPath);
    expect(checkSandbox({ PATH: emptyPath }, "linux")).toEqual({ available: false, reason: "bubblewrap is not installed: there is no bwrap on the path", installLine: "sudo apt install bubblewrap" });
  });

  it("says a system that is not Linux cannot build one", () => {
    expect(checkSandbox(process.env, "darwin")).toMatchObject({ available: false, reason: expect.stringContaining("not Linux"), installLine: INSTALL_LINE });
  });

  it("gives the kernel's refusal in plain words", () => {
    const fake = join(root, "fake-bin");
    file(join(fake, "bwrap"), '#!/bin/sh\n[ "$1" = --version ] && { echo "bubblewrap 0.9.0"; exit 0; }\necho "bwrap: setting up uid map: Permission denied" >&2\nexit 1\n');
    chmodSync(join(fake, "bwrap"), 0o755);
    expect(checkSandbox({ PATH: fake }, "linux")).toEqual({
      available: false,
      program: join(fake, "bwrap"),
      version: "0.9.0",
      reason: "the kernel does not let an ordinary user build a sandbox here: setting up uid map: Permission denied",
      installLine: INSTALL_LINE,
    });
  });

  it("refuses a bubblewrap too old for the options used", () => {
    const fake = join(root, "old-bin");
    file(join(fake, "bwrap"), '#!/bin/sh\necho "bubblewrap 0.6.1"\n');
    chmodSync(join(fake, "bwrap"), 0o755);
    expect(checkSandbox({ PATH: fake }, "linux").reason).toContain("bubblewrap 0.6.1 is older than 0.8.0");
  });
});

describe("the command", () => {
  it("lays the hidden files last and keeps the environment off the command line", () => {
    const command = bubblewrapCommand({ ...description, environment: { ...description.environment, ANTHROPIC_API_KEY: "invented-pass" } }, ["true"], { program: "bwrap", emptyFile });
    const lastBind = command.argv.lastIndexOf("--bind");
    const firstHidden = command.argv.indexOf(emptyFile);
    expect(firstHidden).toBeGreaterThan(lastBind);
    expect(command.argv.join(" ")).not.toContain("invented-pass");
    expect(command.environment.ANTHROPIC_API_KEY).toBe("invented-pass");
    expect(command.argv).not.toContain("--setenv");
  });
});

describe("a real shell inside", () => {
  itInSandbox("refuses a write outside the writable folders", () => {
    const ran = inside(
      [
        `echo x > ${installRoot}/new.txt && echo installed-written`,
        `echo x > ${installRoot}/workspaces/main/new.txt && echo workspace-written`,
        `echo x > /new.txt && echo root-written`,
        `echo x > ${home}/new.txt && echo home-written`,
        `echo x > /usr/new.txt && echo system-written`,
        `mkdir ${root}/made && echo folder-made`,
        "echo done",
      ].join("; "),
    );
    expect(ran.stdout.trim()).toBe("done");
    expect(ran.stderr).toMatch(/Read-only file system/);
  });

  itInSandbox("takes a write inside a writable folder that lies in a read-only one, and in its own /tmp", () => {
    const ran = inside(`echo written > ${work}/made.txt && cat ${work}/made.txt && echo temporary > /tmp/made && cat /tmp/made`);
    expect(ran.stdout).toBe("written\ntemporary\n");
    expect(runSync(["/bin/cat", join(work, "made.txt")], {}).stdout).toBe("written\n");
    expect(runSync(["/bin/cat", join(root, "session", "tmp", "made")], {}).stdout).toBe("temporary\n");
  });

  itInSandbox("shows only what the description names of the home", () => {
    const ran = inside(`ls -A ${home}; echo ---; ls ${home}/documents 2>&1 | head -1; echo ---; find ${home}/.cache`);
    const [listed, documents, cache] = ran.stdout.split("---\n");
    // The cache is the way to the machine's registry of heavy jobs, which holds nothing of the person's.
    expect(listed.trim().split("\n")).toEqual([".cache", ".claude"]);
    expect(cache.trim().split("\n")).toEqual([`${home}/.cache`, `${home}/.cache/duncan`, `${home}/.cache/duncan/heavy-jobs`]);
    expect(documents).toMatch(/No such file or directory/);
  });

  itInSandbox("shows of the person's real home only the folders of the programs a session runs", () => {
    const realHome = process.env.HOME ?? "";
    const named = [...description.paths.map((entry) => entry.path), ...description.links.map((link) => link.path)].filter((path) => path.startsWith(`${realHome}${sep}`));
    const firstSteps = [...new Set(named.map((path) => path.slice(realHome.length + 1).split(sep)[0]))].sort();
    const ran = inside(`ls -A ${realHome} 2>/dev/null | sort`);
    expect(ran.stdout.trim().split("\n").filter((line) => line !== "")).toEqual(firstSteps);
  });

  itInSandbox("hides a listed file from a script that opens it, a name the shell puts together, and its folder", () => {
    const secretFile = join(installRoot, "codebases", "orders-api", ".env");
    file(join(work, "read.sh"), `cat ${secretFile}\n`);
    const ran = inside(
      [
        `printf 'script:[%s]\\n' "$(bash ${work}/read.sh 2>&1)"`,
        `printf 'node:[%s]\\n' "$(node -e 'process.stdout.write(require("fs").readFileSync(process.argv[1], "utf-8"))' ${secretFile} 2>&1)"`,
        `name=$(printf '%s' .e)nv; printf 'built:[%s]\\n' "$(cat ${dirname(secretFile)}/$name 2>&1)"`,
        `cd ${dirname(secretFile)} && printf 'folder:[%s]\\n' "$(cat ./.en* 2>&1)"`,
        `printf 'key:[%s]\\n' "$(cat config/*.key 2>&1)"`,
        `printf 'work:[%s]\\n' "$(cat ${work}/.env.loc* 2>&1)"`,
        `printf 'readme:[%s]\\n' "$(cat README.md)"`,
      ].join("; "),
    );
    expect(ran.stdout).toBe(["script:[]", "node:[]", "built:[]", "folder:[]", "key:[]", "work:[]", "readme:[readable]", ""].join("\n"));
    expect(ran.stdout).not.toContain(INVENTED);
  });

  itInSandbox("keeps a hidden file from being written, moved or removed", () => {
    const hidden = join(work, ".env.local");
    const ran = inside(`echo changed > ${hidden}; mv ${hidden} ${work}/moved 2>&1; rm -f ${hidden} 2>&1; echo end`);
    expect(ran.stdout).toContain("end");
    expect(runSync(["/bin/cat", hidden], {}).stdout).toBe(INVENTED);
  });

  itInSandbox("lets a session make a new file with a listed name in a writable folder, its own", () => {
    const ran = inside(`echo mine > ${work}/new.pem && cat ${work}/new.pem`);
    expect(ran.stdout).toBe("mine\n");
    expect(runSync(["/bin/cat", join(work, "new.pem")], {}).stdout).toBe("mine\n");
  });

  itInSandbox("hides what a listed link leads to inside, and leaves a link out of the folders leading nowhere", async () => {
    file(join(installRoot, "codebases", "crm", "settings.txt"));
    symlinkSync(join(installRoot, "codebases", "crm", "settings.txt"), join(installRoot, "codebases", "crm", ".env"));
    file(join(root, "outside", "kept.txt"));
    symlinkSync(join(root, "outside", "kept.txt"), join(installRoot, "codebases", "crm", "id_rsa"));
    description = await sandboxOf();
    const crm = join(installRoot, "codebases", "crm");
    const ran = inside(`printf 'link:[%s] target:[%s] outside:[%s]\\n' "$(cat ${crm}/.env 2>&1)" "$(cat ${crm}/settings.txt 2>&1)" "$(cat ${crm}/id_rsa 2>&1)"`);
    expect(ran.stdout).toMatch(/^link:\[\] target:\[\] outside:\[.*No such file or directory\]\n$/);
    expect(readlinkSync(join(crm, "id_rsa"))).toBe(join(root, "outside", "kept.txt"));
  });

  itInSandbox("has process numbers of its own", () => {
    const ran = inside("echo $$; ls /proc | grep -cE '^[0-9]+$'; readlink /proc/self/ns/pid");
    const [pid, count, namespace] = ran.stdout.trim().split("\n");
    expect(Number(pid)).toBeLessThan(10);
    expect(Number(count)).toBeLessThan(10);
    expect(namespace).not.toBe(readlinkSync("/proc/self/ns/pid"));
  });

  itInSandbox("refuses a namespace of the session's own", () => {
    const ran = inside("unshare --user --map-root-user true 2>&1 && echo built || echo refused");
    expect(ran.stdout.trim().split("\n").at(-1)).toBe("refused");
  });

  itInSandbox("reaches no address: not this machine's listeners, not the network, no name", async () => {
    const server: Server = createServer((_request, response) => response.end("outside"));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    try {
      const script = `
        const net = require("net"), dns = require("dns");
        const attempt = (host, port) => new Promise((resolve) => {
          const socket = net.connect({ host, port, timeout: 3000 }, () => { socket.destroy(); resolve("open"); });
          socket.on("error", (error) => resolve(error.code));
          socket.on("timeout", () => { socket.destroy(); resolve("timeout"); });
        });
        (async () => {
          console.log(await attempt("127.0.0.1", ${port}));
          console.log(await attempt("1.1.1.1", 443));
          dns.lookup("example.com", (error) => console.log(error ? "no-name" : "resolved"));
        })();`;
      const command = bubblewrapCommand(description, ["node", "-e", script], { program: machineCheck.program ?? "bwrap", emptyFile });
      const ran = await runAsync(command.argv, command.environment);
      const [local, remote, name] = ran.stdout.trim().split("\n");
      expect(local).toBe("ECONNREFUSED");
      expect(remote).toMatch(/ENETUNREACH|EHOSTUNREACH|timeout/);
      expect(name).toBe("no-name");
    } finally {
      server.close();
    }
  });

  itInSandbox("passes in the environment it was given and its working folder, and no other", () => {
    const command = bubblewrapCommand(description, ["node", "-e", "console.log(JSON.stringify(process.env))"], { program: machineCheck.program ?? "bwrap", emptyFile });
    const ran = runSync(command.argv, command.environment);
    expect(JSON.parse(ran.stdout)).toEqual({ ...description.environment, PWD: work });
  });
});
