import { spawnSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkNetwork } from "../host/network";
import { CODE_LIFE_MS, CODE_TRIES, PAUSE_AFTER_TRIES } from "../host/pairing";
import { DEFAULT_SESSIONS_AT_ONCE, resolveHostNetwork, resolveHostPerson } from "../workspaces/part-settings";
import { SERVE_ENDS } from "../host/ends";
import { claudeAdapter } from "../models/claude-adapter";
import { isTakenFromStarter } from "../sandbox/environment";
import { DEFAULT_SERVE_PORT } from "../dashboard/port";

const repoRoot = join(__dirname, "..", "..", "..");
const read = (...segments: string[]): string => readFileSync(join(repoRoot, ...segments), "utf-8");
const guide = read("docs", "guides", "home-network.md");

describe("the guide to the console from a phone", () => {
  it("shows a setting the host takes, and names each of its entries", () => {
    const given = (JSON.parse(String(/```json\n([\s\S]*?)```/.exec(guide)?.[1])) as { hostNetwork: Record<string, unknown> }).hostNetwork;
    expect(resolveHostNetwork(given)).toEqual({ setting: given });
    for (const entry of Object.keys(given)) expect(guide).toContain(`\`${entry}\``);
  });

  it("names only commands and actions that exist", () => {
    const cli = read("mcp-server", "src", "cli.ts");
    const commands = [...guide.matchAll(/\.\/duncan ([a-z-]+)/g)].map((match) => match[1]);
    expect(new Set(commands)).toEqual(new Set(["serve", "devices-code", "devices", "host-service", "engine-verify", "models-status"]));
    for (const command of [...commands, "install-init"]) expect(cli).toContain(`"${command}": `);
    const actions = [...guide.matchAll(/"action":"([a-z-]+)"/g)].map((match) => match[1]);
    const known = read("mcp-server", "src", "host", "devices-command.ts");
    expect(actions.length).toBeGreaterThan(0);
    for (const action of [...actions, "shut"]) expect(known).toContain(`"${action}"`);
  });

  it("makes, by its commands as they are written, a certificate the host takes and the authority cannot stretch", () => {
    const folder = mkdtempSync(join(tmpdir(), "home-network-guide-"));
    // Without a terminal of its own openssl asks for the passphrase on its input.
    const run = (command: string): { status: number | null; said: string } => {
      const ran = spawnSync("setsid", ["-w", "bash", "-c", `umask 077; ${command}`], { cwd: folder, input: "an invented passphrase\n".repeat(2), encoding: "utf-8" });
      return { status: ran.status, said: `${command}\n${ran.stderr}` };
    };
    try {
      const blocks = [...guide.slice(guide.indexOf("## 1."), guide.indexOf("## 2.")).matchAll(/```sh\n([\s\S]*?)```/g)].map((match) => match[1]);
      const commands = blocks.join("").replace(/\\\n\s*/g, "").split("\n").filter((line) => /^(openssl|printf) /.test(line));
      expect(commands.length).toBeGreaterThan(4);
      for (const command of commands) expect(run(command)).toMatchObject({ status: 0 });

      const written = (option: string, nth: number): string => join(folder, [...commands.join("\n").matchAll(new RegExp(` ${option} (\\S+)`, "g"))].map((match) => match[1])[nth]);
      const certificateFile = written("-out", -1 + [...commands.join("\n").matchAll(/ -out /g)].length);
      const authorityFile = written("-CA", 0);
      const keyFile = written("-key", 1);
      expect([certificateFile, keyFile].map((path) => statSync(path).mode & 0o777)).toEqual([0o600, 0o600]);
      expect(() => checkNetwork({ name: "host.home.arpa", address: "127.0.0.1", port: 7443, certificateFile, keyFile }, [repoRoot])).not.toThrow();
      const authority = new X509Certificate(readFileSync(authorityFile));
      const host = new X509Certificate(readFileSync(certificateFile));
      expect([authority.ca, host.ca, host.verify(authority.publicKey)]).toEqual([true, false, true]);
      expect((Date.parse(host.validTo) - Date.parse(host.validFrom)) / 86_400_000).toBeLessThanOrEqual(825);
      expect(readFileSync(written("-CAkey", 0), "utf-8")).toContain("ENCRYPTED");
      // A device refuses a certificate that holds one extension twice.
      for (const path of [authorityFile, certificateFile]) {
        const named = [...spawnSync("openssl", ["x509", "-noout", "-text", "-in", path], { encoding: "utf-8" }).stdout.matchAll(/^ {12}(X509v3 [^:]+):/gm)].map((match) => match[1]);
        expect(named.length).toBeGreaterThan(2);
        expect(named).toEqual([...new Set(named)]);
      }
      const verify = (path: string): number | null => run(`openssl verify -CAfile '${authorityFile}' -purpose sslserver '${path}'`).status;
      expect(verify(certificateFile)).toBe(0);

      // The same commands for another name or for an address: the authority signs, and nobody who checks believes it.
      for (const other of ["DNS:bank.example", "IP:192.168.1.50"]) {
        for (const command of commands.slice(commands.findIndex((line) => / req -new -key /.test(line)))) expect(run(command.replace(/DNS:host\.home\.arpa/g, other).replace(/CN=host\.home\.arpa/g, "CN=other"))).toMatchObject({ status: 0 });
        expect({ other, believed: verify(certificateFile) === 0 }).toEqual({ other, believed: false });
      }
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }, 30_000);

  it("types for the service what the printed description says to type, and names its ends", () => {
    const service = read("mcp-server", "src", "host", "service.ts");
    const typed = [...guide.matchAll(/^((?:systemctl|journalctl|loginctl) .*)$/gm)].map((match) => match[1].replace(/ +#.*$/, ""));
    for (const verb of ["daemon-reload", "enable --now", "enable-linger", "journalctl --user -u", "stop", "disable --now", "restart"]) expect(typed.join("\n")).toContain(verb);
    for (const line of typed) {
      for (const part of line.split(" && ").filter((command) => /^(systemctl|journalctl|loginctl) /.test(command))) {
        expect(service).toContain(part.replace(/duncan-host-\{id\}\.service/g, "${name}"));
      }
    }
    expect([SERVE_ENDS.orderly, SERVE_ENDS.mayPass, SERVE_ENDS.willNotPass]).toEqual([0, 75, 78]);
    for (const end of Object.values(SERVE_ENDS)) expect(guide).toContain(`\`${end}\``);
  });

  it("says in the firewall part of the tunnel that a rule by interface keeps the WiFi out, also where the ranges overlap", () => {
    const firewall = guide.slice(guide.indexOf("### The firewall"), guide.indexOf("### From outside"));
    for (const said of ["rule by interface", "keeps the WiFi out", "overlaps"]) expect(firewall).toContain(said);
  });

  it("prints the service again only over a print that succeeded", () => {
    const printed = [...guide.matchAll(/^.*host-service > .*$/gm)].map((match) => match[0]);
    expect(printed.length).toBeGreaterThan(0);
    for (const line of printed) expect(line).toMatch(/host-service > (\S+)\.new && mv \1\.new \1$/);
  });

  it("shows the setting with an interface in place of an address, and what the host does when the address goes", () => {
    const address = String(/"address": "([a-z][a-z0-9]*)"/.exec(guide)?.[1]);
    expect(resolveHostNetwork({ name: "host.home.arpa", address, port: 7443, certificateFile: "/a", keyFile: "/b" })).toHaveProperty("setting");
    for (const said of ["one private IPv4 address", "waits", "nothing listens", "any network", "sleeping laptop", "Windows starts", "stays awake"]) expect(guide).toContain(said);
  });

  it("says the limits of a code, how long a browser keeps the cookie, what it does not hold against and what is not tried", () => {
    expect([CODE_LIFE_MS, CODE_TRIES, PAUSE_AFTER_TRIES]).toEqual([300_000, 5, 10]);
    for (const said of ["five minutes", "five wrong tries", "ten wrong tries in an hour", "at most 400 days", "itself taken over", "A hole in Node or in the system", "Keep both up to date", "not tried", "take the authority's key off the machine", "## WSL", "private"]) expect(guide).toContain(said);
  });

  it("says of the tunnel what was tried, and what a tunnel that ends inside WSL needs", () => {
    const tunnel = guide.slice(guide.indexOf("## Reaching it from anywhere"), guide.indexOf("## What a sleeping or moving machine does"));
    for (const said of ["It was tried once", "PersistentKeepalive = 25", "New-NetFirewallHyperVRule -Name HomeTunnel", "Remove-NetFirewallHyperVRule -Name HomeTunnel", "-Protocol UDP -LocalPorts 51820 -RemoteAddresses LocalSubnet", "The cause is not proven"]) expect(tunnel).toContain(said);
    // It is typed by an administrator, so it loads no module from the folder it is typed in.
    expect(tunnel).not.toMatch(/python3 (?!-I )/);
    // Of the host's own port nothing is opened on the way of the tunnel but inside it.
    for (const line of tunnel.split("\n").filter((entry) => entry.includes("7443") && /allow|Allow/.test(entry))) expect(line).toContain("in on wg0");
    expect(guide).not.toContain("Not tried on a real phone yet");
  });

  const between = (from: string, to: string): string => {
    const start = guide.indexOf(from);
    const end = guide.indexOf(to, start + from.length);
    expect({ from, to, found: start >= 0 && end > start }).toEqual({ from, to, found: true });
    return guide.slice(start, end);
  };
  const forTwo = (): string => between("\n## Two people on one machine", "\n## WSL");
  const source = (...parts: string[]): string => read("mcp-server", "src", ...parts);

  it("tells two people, early, what the administrator and every account can see, and what was not tried", () => {
    const early = between("\n## Two people on one machine", "\n### Two accounts, closed to each other");
    for (const said of ["Not tried: two accounts, two tunnels", "Whoever administers this machine can open any folder on it", "Everybody with an account here can see the command lines of running programs", "What a person writes to a session is not on a command line", "a search for your words"]) expect(early).toContain(said);
    for (const said of ["Whoever administers the machine", "Another account of the machine, which can see the command lines"]) expect(guide.slice(guide.indexOf("It does not hold against:"))).toContain(said);
  });

  it("goes through two people in the order it is done", () => {
    const headings = [...forTwo().matchAll(/^### (.*)$/gm)].map((match) => match[1]);
    expect(headings).toEqual(["Tell the second person first", "Two accounts, closed to each other", "Programs and an install for each", "A name and a sign-in", "An address and a certificate for each", "Pair, and let both run", "What a host says of its folders and its sign-in", "What holds the two apart", "Taking the second person's install out"]);
    for (const said of ["sends a cookie by name and not by port", "an authority of its own", "two private addresses stays closed", "does not answer `systemctl --user`", "every account of this machine can read its pages", "counts its sessions for itself", "one person's own, by the vendor's terms", "A sign-in that has run out is not seen", "Access lists beside them are not seen"]) expect(forTwo()).toContain(said);
  });

  it("names for two people only commands of the system, settings and files that the steps need and the code has", () => {
    const typed = [...forTwo().matchAll(/```sh\n([\s\S]*?)```/g)].flatMap((match) => match[1].split("\n")).filter((line) => line !== "");
    for (const line of typed) expect(line).toMatch(/^(sudo (adduser second|chmod 700|loginctl (enable-linger|disable-linger|terminate-user) second|find \/var\/tmp -mindepth 1 -maxdepth 1 -user second -exec rm -rf \{\} \+$|deluser --remove-home second|wg-quick down wg1|rm \/etc\/wireguard\/wg1\.conf)|ls -ld|rm -r \/var\/tmp\/duncan-release$|mkdir |cp |chmod 644|cd |tar -xzf|node engine\/|\.\/duncan )/);
    // The steps of an install are those of its own guide, with the folders of this one.
    const installing = read("docs", "guides", "installing.md");
    const initInput = String(/install-init ('[^']+')/.exec(forTwo())?.[1]);
    expect(installing).toContain(initInput);
    for (const step of ["sha256sum -c", "tar -xzf", "release.yaml"]) expect(installing).toContain(step);

    expect(resolveHostPerson(JSON.parse(`{${String(/```json\n("hostPerson"[^\n]*)\n```/.exec(forTwo())?.[1])}}`).hostPerson)).toEqual({ name: "Sam" });
    const second = JSON.parse(`{${String(/```json\n("name"[\s\S]*?)```/.exec(forTwo())?.[1])}}`) as { name: string; address: string };
    expect(resolveHostNetwork({ ...second, port: 7443, certificateFile: "/a", keyFile: "/b" })).toHaveProperty("setting");
    for (const setting of ["hostPerson", "hostSessionsAtOnce", "hostNetwork"]) expect(source("workspaces", "part-settings.ts") + source("config.ts")).toContain(setting);
    expect(forTwo()).toContain(`\`hostSessionsAtOnce\` at ${DEFAULT_SESSIONS_AT_ONCE} in both`);
    expect(source("cli.ts")).toContain(`DEFAULT_SERVE_PORT`);
    expect(forTwo()).toContain(`port ${DEFAULT_SERVE_PORT} there`);
    expect(source("sandbox", "bubblewrap.ts")).toContain('INSTALL_LINE = "sudo apt install bubblewrap"');
    expect(forTwo()).toContain("`sudo apt install bubblewrap`");
    expect(forTwo()).toContain(`\`${claudeAdapter.files.program}\``);
  });

  it("says of open folders, of a sign-in that is missing and of the pages what the host says", () => {
    const openness = source("host", "openness.ts");
    for (const [inGuide, inCode] of [["can be read by", "can be read by"], ["is open to a group", "is open to ${groups}"], ["may be changed by", "may be changed by"], ["belongs to", "It belongs to"], ["`chmod go-rwx`", "chmod go-rwx"], ["`chmod go-w`", "chmod go-w"], ["Access lists", "access lists"]]) {
      expect(forTwo()).toContain(inGuide);
      expect(openness).toContain(inCode);
    }
    expect(source("dashboard", "sessions-view.ts")).toContain("<h2>No session can start yet</h2>");
    expect(forTwo()).toContain('"No session can start yet"');
    expect(source("dashboard", "devices-view.ts")).toContain("<h1>Your devices</h1>");
    expect(source("dashboard", "sessions-view.ts")).toContain('word: "Failed"');
    expect(forTwo()).toContain("`Host of`");
    for (const missing of ["sign-in", "credential", "spending", "model setting cannot be used", "on hold", "not on the path"]) expect(source("models", "readiness.ts").toLowerCase()).toContain(missing === "spending" ? "limitproblem" : missing);
    expect(forTwo()).toContain("`CLAUDE_CODE_OAUTH_TOKEN`");
    expect(isTakenFromStarter("CLAUDE_CODE_OAUTH_TOKEN")).toBe(false);
  });

  it("takes away what the second account leaves outside its home, while its name is still known, and the folder of the release", () => {
    const out = forTwo().slice(forTwo().indexOf("### Taking the second person's install out"));
    const leftovers = "sudo find /var/tmp -mindepth 1 -maxdepth 1 -user second -exec rm -rf {} +";
    expect(out).toContain(leftovers);
    expect(out.indexOf("terminate-user second")).toBeLessThan(out.indexOf(leftovers));
    expect(out.indexOf(leftovers)).toBeLessThan(out.indexOf("deluser --remove-home second"));
    expect(out).toContain("rm -r /var/tmp/duncan-release");
  });

  it("says that no way to sign in to the second account was tried on WSL, and that the sockets for windows and sound are open there", () => {
    expect(forTwo()).toContain("No way to sign in to the second account was tried on WSL yet");
    const wsl = between("\n### Two accounts on WSL", "\n## What it holds against");
    expect(wsl).toContain("The sockets for windows and sound under `/mnt/wslg` are open to every account too");
    expect(wsl).toContain("seen by their marks, not tried");
  });

  it("says of two accounts on WSL how weak they are, how Windows is switched off and that this was not tried", () => {
    const wsl = between("\n### Two accounts on WSL", "\n## What it holds against");
    for (const said of ["`wsl.exe -u root` (not tried)", "against mistakes, and not against a person with a terminal", "To switch both off (not tried)", "`/etc/wsl.conf`", "[interop]\nenabled=false", "[automount]\nenabled=false", "no longer under `/mnt`"]) expect(wsl).toContain(said);
  });

  it("is what the older texts point to, which say what holds with and without the setting", () => {
    for (const path of [["docs", "guides", "host-sessions.md"], ["docs", "guides", "model-setting.md"], ["SECURITY.md"]]) {
      expect({ path, points: read(...path).includes("home-network.md#two-people-on-one-machine") }).toEqual({ path, points: true });
    }
    for (const path of [["docs", "guides", "host-sessions.md"], ["docs", "guides", "sandbox.md"], ["SECURITY.md"], ["README.md"]]) {
      expect({ path, points: read(...path).includes("home-network.md") }).toEqual({ path, points: true });
    }
    expect(read("docs", "guides", "host-sessions.md")).not.toContain("The phone and other devices: the console listens on this machine only.");
  });
});
