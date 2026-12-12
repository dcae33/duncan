import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { decideSecretsGuard, namedSecrets, runSecretsGuard } from "../secrets/guard";
import { SECRET_FILE_NAMES, SECRET_HOME_PATHS } from "../secrets/list";
import { hasBuild, installEngineFolder } from "./helpers/hook-fixture";

const HOME = "/home/operator";
const decide = (command: string) => decideSecretsGuard({ command, home: HOME });
const denied = (command: string): boolean => decide(command).decision === "deny";

describe("a command that names a file of the list is refused", () => {
  it.each([
    ["directly", "cat .env"],
    ["with options before the name", "head -n 3 .env.local"],
    ["an example file, which the list holds too", "less .env.example"],
    ["by a relative path", "cat ./app/.env"],
    ["by an absolute path", "cat /srv/shop/api/.env.production"],
    ["a private key by its name", "cat server.key"],
    ["a certificate bundle with a key", "openssl pkcs12 -in bundle.p12 -nodes"],
    ["a key by its default name", "cat id_ed25519"],
    ["a file of the SSH folder from the home", "cat ~/.ssh/config"],
    ["a file of the cloud folder from the variable of the home", "cat $HOME/.aws/credentials"],
    ["a file of the cloud folder from the braced variable", "cat ${HOME}/.config/gcloud/credentials.db"],
    ["a file of the home by its absolute path", "cat /home/operator/.ssh/id_rsa"],
    ["the folder itself", "ls ~/.ssh"],
    ["a git credentials file of the home", "cat ~/.git-credentials"],
    ["the remote-control token's folder", "ls ~/.claude/remote/"],
    ["behind a pipe", "echo start | cat .env"],
    ["before a pipe", "cat .env | grep KEY"],
    ["after an and", "cd app && cat .env"],
    ["as the source of a redirection", "grep KEY < .env"],
    ["as the target of a redirection", "echo KEY=1 > .env"],
    ["as a copy's source", "cp .env /tmp/copy"],
    ["as a program's argument", "python3 show.py .env"],
    ["as an option's value", "node server.js --env-file=.env"],
    ["inside a program's inline script", `python3 -c "print(open('.env').read())"`],
    ["inside an inline script of another quoting", `node -e 'console.log(require("fs").readFileSync(".env", "utf8"))'`],
    ["inside a command substitution", "cat $(echo .env)"],
    ["in a line the shell cannot be read from", "cat <<EOF\n.env\nEOF"],
  ])("%s", (_name, command) => {
    expect(denied(command)).toBe(true);
  });

  it("names the file and gives the command to use instead, and never the value", () => {
    const decision = decide("cat app/.env.local");
    expect(decision).toMatchObject({ decision: "deny", named: ["app/.env.local"] });
    if (decision.decision !== "deny") return;
    expect(decision.reason).toContain("app/.env.local");
    expect(decision.reason).toContain("env-names");
    expect(decision.reason).toContain("never a value");
  });

  it("gives the built command in the reason when the entry knows it", () => {
    const decision = decideSecretsGuard({ command: "cat .env", home: HOME, cliPath: "/opt/duncan/dist/cli.js" });
    expect(decision.decision === "deny" && decision.reason).toContain("node /opt/duncan/dist/cli.js env-names");
  });

  it("holds for every entry of the list", () => {
    for (const name of SECRET_FILE_NAMES) expect(denied(`cat ${name.replace("*", "sample")}`)).toBe(true);
    for (const path of SECRET_HOME_PATHS) expect(denied(`cat ~/${path}${path.endsWith("/") ? "inside" : ""}`)).toBe(true);
  });
});

describe("a command that names none passes", () => {
  it.each([
    ["an ordinary command", "ls -la src"],
    ["a source file named like the word", "cat src/env.ts"],
    ["a word that contains the name", "echo environment"],
    ["a file that only starts like an env file", "cat .envrc"],
    ["a file that only starts like an env file, longer", "cat .environment"],
    ["the host's variables read in code", `node -e "console.log(process.env.NODE_ENV)"`],
    ["a name that contains a key's extension in the middle", "cat notes.key.md"],
    ["a name that ends like a key but has none before the dot", "cat .key"],
    ["a file of the home that is not on the list", "cat ~/notes/todo.md"],
    ["a folder that only starts like one of the list", "ls ~/.ssh-notes"],
    ["a similar folder below another folder", "ls /srv/app/.ssh-config"],
    ["the printing of the environment", "printenv HOME"],
    ["a package script", "npm run env"],
    ["a git command with no such file", "git status --short"],
    ["a command with no words", ""],
  ])("%s", (_name, command) => {
    expect(denied(command)).toBe(false);
  });

  it("lets the names command through for a file it is asked about, and only that call", () => {
    expect(denied(`node /opt/duncan/dist/cli.js env-names '{"project":"shop","file":"api/.env"}'`)).toBe(false);
    expect(denied(`./duncan env-names '{"project":"shop","file":"api/.env.local"}'`)).toBe(false);
    expect(denied(`node /opt/duncan/dist/cli.js env-names '{"project":"shop","file":"api/.env"}' && cat .env`)).toBe(true);
    expect(denied(`./duncan env-names '{"project":"shop","file":"api/.env"}' .env`)).toBe(true);
    expect(denied("cat .env env-names")).toBe(true);
    expect(denied(`./duncan env-names '{"project":"shop","file":"api/.env"}' > .env`)).toBe(true);
  });

  it("takes the home folder it is given: a key is named wherever it is, and a file of another home is not one of this home's", () => {
    expect(namedSecrets("cat /home/someone-else/.ssh/id_rsa", HOME)).toEqual(["/home/someone-else/.ssh/id_rsa"]);
    expect(namedSecrets("cat /home/someone-else/.ssh/config", HOME)).toEqual([]);
  });
});

describe("the hook's answer", () => {
  const input = (command: unknown, tool = "Bash") => JSON.stringify({ tool_name: tool, tool_input: { command }, cwd: "/work" });

  it("is a deny decision for a command that names a file of the list", () => {
    const output = JSON.parse(runSecretsGuard(input("cat .env"), { home: HOME })) as { hookSpecificOutput: { hookEventName: string; permissionDecision: string; permissionDecisionReason: string } };
    expect(output.hookSpecificOutput).toMatchObject({ hookEventName: "PreToolUse", permissionDecision: "deny" });
    expect(output.hookSpecificOutput.permissionDecisionReason).toContain("env-names");
  });

  it("is nothing for a command that names none, another tool, and input it cannot read", () => {
    expect(runSecretsGuard(input("ls"), { home: HOME })).toBe("");
    expect(runSecretsGuard(input("cat .env", "Read"), { home: HOME })).toBe("");
    expect(runSecretsGuard(input(42), { home: HOME })).toBe("");
    expect(runSecretsGuard(JSON.stringify({ tool_name: "Bash" }), { home: HOME })).toBe("");
    expect(runSecretsGuard("null", { home: HOME })).toBe("");
    expect(runSecretsGuard("not json", { home: HOME })).toBe("");
    expect(runSecretsGuard("", { home: HOME })).toBe("");
  });

  it("answers fast on a long command", () => {
    const long = `echo ${"word ".repeat(20000)}`;
    const started = Date.now();
    expect(runSecretsGuard(input(long), { home: HOME })).toBe("");
    expect(Date.now() - started).toBeLessThan(200);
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
    root = await mkdtemp(join(tmpdir(), "secrets-guard-hook-"));
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  function install(built: boolean): string {
    const hooks = join(root, "mcp-server", "dist-hooks");
    mkdirSync(hooks, { recursive: true });
    const entry = join(hooks, "secrets-guard.mjs");
    copyFileSync(join(mcpRoot, "dist-hooks", "secrets-guard.mjs"), entry);
    if (built) {
      mkdirSync(join(root, "mcp-server", "dist", "secrets"), { recursive: true });
      writeFileSync(join(root, "mcp-server", "dist", "secrets", "guard.js"), `export * from ${JSON.stringify(join(mcpRoot, "src", "secrets", "guard.ts"))};\n`);
    }
    return entry;
  }

  const run = (entry: string, input: string): string => execFileSync("node", ["--import", tsxLoader, entry], { input, encoding: "utf-8", cwd: tmpdir(), env: { ...process.env, NODE_OPTIONS: "" } });
  const bash = (command: string): string => JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd: "/nowhere" });

  it("denies a command that names a file of the list, and names its own install's command for the names", () => {
    const reason = (JSON.parse(run(install(true), bash("cat app/.env"))) as { hookSpecificOutput: { permissionDecisionReason: string } }).hookSpecificOutput.permissionDecisionReason;
    expect(reason).toContain("app/.env");
    expect(reason).toContain(`node ${join(root, "mcp-server", "dist", "cli.js")} env-names`);
  });

  it("allows a command that names none", () => {
    expect(run(install(true), bash("ls -la"))).toBe("");
  });

  it("allows everything when the dist is missing, and input it cannot read", () => {
    expect(run(install(false), bash("cat .env"))).toBe("");
    expect(run(install(true), "not json")).toBe("");
  });
});

describe("the hook script of an install", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "secrets-guard-install-"));
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  (hasBuild ? it : it.skip)("denies from the engine folder of the install, and passes a harmless command with no output", () => {
    const script = join(installEngineFolder(root), "secrets-guard.sh");
    const ask = (command: string): string =>
      execFileSync("bash", [script], { input: JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd: "/nowhere" }), encoding: "utf-8", env: { ...process.env, CLAUDE_PROJECT_DIR: root } });
    expect(JSON.parse(ask("cat .env")).hookSpecificOutput.permissionDecision).toBe("deny");
    expect(ask("ls")).toBe("");
  });
});
