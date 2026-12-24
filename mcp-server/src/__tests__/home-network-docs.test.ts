import { spawnSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkNetwork } from "../host/network";
import { CODE_LIFE_MS, CODE_TRIES, PAUSE_AFTER_TRIES } from "../host/pairing";
import { resolveHostNetwork } from "../workspaces/part-settings";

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
    expect(new Set(commands)).toEqual(new Set(["serve", "devices-code", "devices"]));
    for (const command of commands) expect(cli).toContain(`"${command}": `);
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

  it("says the limits of a code, how long a browser keeps the cookie, what it does not hold against and what is not tried", () => {
    expect([CODE_LIFE_MS, CODE_TRIES, PAUSE_AFTER_TRIES]).toEqual([300_000, 5, 10]);
    for (const said of ["five minutes", "five wrong tries", "ten wrong tries in an hour", "at most 400 days", "itself taken over", "A hole in Node or in the system", "Keep both up to date", "not tried", "take the authority's key off the machine", "## WSL", "private"]) expect(guide).toContain(said);
  });

  it("is what the older texts point to, which say what holds with and without the setting", () => {
    for (const path of [["docs", "guides", "host-sessions.md"], ["docs", "guides", "sandbox.md"], ["SECURITY.md"], ["README.md"]]) {
      expect({ path, points: read(...path).includes("home-network.md") }).toEqual({ path, points: true });
    }
    expect(read("docs", "guides", "host-sessions.md")).not.toContain("The phone and other devices: the console listens on this machine only.");
  });
});
