import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { adapterFor, claudeAdapter, type SignInFinding, type SignInSetting } from "../models/claude-adapter";
import { describeSandbox, machineFacts } from "../sandbox/rules";
import { transcriptFolderName } from "../utils/claude-transcripts";

const NAMES = { light: "small", standard: "medium", frontier: "large" };
const ADDRESS = "https://gateway.example.com";
const CREDENTIAL = "invented-credential";
const GIVEN = { address: "http://127.0.0.1:1234", pass: "invented-pass" };

const subscription: SignInSetting = { signIn: "subscription", namesSet: {} };
const key: SignInSetting = { signIn: "key", namesSet: {} };
const bearer: SignInSetting = { signIn: "gateway", address: ADDRESS, credentialKind: "bearer", namesSet: NAMES };
const apiKey: SignInSetting = { ...bearer, credentialKind: "api-key" };

/** Every variable that would lead a session elsewhere, by what it names. */
const COMPETING = [
  "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_AWS_API_KEY", "ANTHROPIC_FOUNDRY_API_KEY", "ANTHROPIC_PROFILE", "ANTHROPIC_IDENTITY_TOKEN",
  "AWS_BEARER_TOKEN_BEDROCK", "CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR", "CLAUDE_CODE_GATEWAY_TOKEN", "CLAUDE_CODE_SESSION_ACCESS_TOKEN", "CLAUDE_CODE_SESSIONS_OAUTH_TOKEN",
  "ANTHROPIC_BASE_URL", "ANTHROPIC_BEDROCK_BASE_URL", "ANTHROPIC_VERTEX_BASE_URL", "CLAUDE_CODE_API_BASE_URL", "CLAUDE_CODE_CUSTOM_OAUTH_URL", "ANTHROPIC_UNIX_SOCKET",
  "ANTHROPIC_CUSTOM_HEADERS", "CLAUDE_CODE_EXTRA_BODY",
  "ANTHROPIC_MODEL", "ANTHROPIC_DEFAULT_MODEL", "ANTHROPIC_DEFAULT_HAIKU_MODEL", "ANTHROPIC_DEFAULT_SONNET_MODEL", "ANTHROPIC_DEFAULT_OPUS_MODEL", "ANTHROPIC_DEFAULT_FABLE_MODEL", "ANTHROPIC_SMALL_FAST_MODEL", "CLAUDE_CODE_SUBAGENT_MODEL", "CLAUDE_CODE_SUBAGENT_MODEL_FORCE", "CLAUDE_CODE_AUTO_MODE_MODEL",
  "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY", "CLAUDE_CODE_USE_MANTLE", "CLAUDE_CODE_USE_GATEWAY", "CLAUDE_CODE_USE_ANTHROPIC_AWS", "CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD", "CLAUDE_CODE_SKIP_BEDROCK_AUTH", "CLAUDE_CODE_SKIP_VERTEX_AUTH",
  "CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST", "CLAUDE_CODE_HOST_CREDS_FILE", "CLAUDE_CODE_HOST_AUTH_ENV_VAR", "CLAUDE_CODE_SDK_HAS_HOST_AUTH_REFRESH", "CLAUDE_CODE_SDK_HAS_OAUTH_REFRESH",
];
const UNTOUCHED = ["PATH", "HOME", "CLAUDE_CONFIG_DIR", "CLAUDE_CODE_USE_POWERSHELL_TOOL", "CLAUDE_CODE_MAX_OUTPUT_TOKENS", "CLAUDE_CODE_MESSAGING_TOKEN", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "HTTPS_PROXY"];
const OWN_TOKEN = "CLAUDE_CODE_OAUTH_TOKEN";

const environment: NodeJS.ProcessEnv = Object.fromEntries([...COMPETING, ...UNTOUCHED, OWN_TOKEN].map((name) => [name, "from the shell"]));

/** What a session of the sign-in would be started with, over an environment with everything set. */
function sessionEnvironment(setting: SignInSetting): NodeJS.ProcessEnv {
  const taken = claudeAdapter.interferingVariables(environment, setting.signIn);
  const kept = Object.entries(environment).filter(([name]) => !taken.includes(name));
  return { ...Object.fromEntries(kept), ...claudeAdapter.signInVariables(setting, setting.signIn === "subscription" ? undefined : GIVEN) };
}

const ALIASES = { ANTHROPIC_DEFAULT_HAIKU_MODEL: "small", ANTHROPIC_SMALL_FAST_MODEL: "small", ANTHROPIC_DEFAULT_SONNET_MODEL: "medium", ANTHROPIC_DEFAULT_OPUS_MODEL: "large", ANTHROPIC_DEFAULT_FABLE_MODEL: "large" };
/** What a key and a gateway's session gets, whatever the kind of its credential. */
const PASS = { ANTHROPIC_BASE_URL: GIVEN.address, ANTHROPIC_API_KEY: GIVEN.pass };

const CASES: [string, SignInSetting, Record<string, string>][] = [
  ["the subscription", subscription, { [OWN_TOKEN]: "from the shell" }],
  ["a key", key, PASS],
  ["a key with names set", { ...key, namesSet: NAMES }, { ...PASS, ...ALIASES }],
  ["a gateway with a bearer token", bearer, { ...PASS, ...ALIASES }],
  ["a gateway with a key", apiKey, { ...PASS, ...ALIASES }],
  ["a gateway with one name set", { ...apiKey, namesSet: { standard: "medium" } }, { ...PASS, ANTHROPIC_DEFAULT_SONNET_MODEL: "medium" }],
];

describe("the environment of a session", () => {
  describe.each(CASES)("%s", (_name, setting, own) => {
    const session = sessionEnvironment(setting);

    it.each([...COMPETING, OWN_TOKEN])("gets only its own %s", (variable) => {
      expect(session[variable]).toBe(own[variable]);
    });

    it("gets every variable of its own and keeps what does not compete", () => {
      expect(session).toEqual({ ...Object.fromEntries(UNTOUCHED.map((name) => [name, "from the shell"])), ...own });
    });
  });

  it("names no variable that is absent", () => {
    expect(claudeAdapter.interferingVariables({ PATH: "/bin", ANTHROPIC_API_KEY: undefined }, "key")).toEqual([]);
  });
});

describe("the first event", () => {
  const init = (extra: Record<string, unknown>): string => JSON.stringify({ type: "system", subtype: "init", session_id: "s", ...extra });

  it("is told from any other line", () => {
    expect(claudeAdapter.credentialSourceOf(init({ apiKeySource: "none" }))).toBe("none");
    expect(claudeAdapter.credentialSourceOf(init({}))).toBeNull();
    expect(claudeAdapter.credentialSourceOf(JSON.stringify({ type: "system", subtype: "hook_started", apiKeySource: "none" }))).toBeUndefined();
    expect(claudeAdapter.credentialSourceOf(JSON.stringify({ type: "assistant", text: '"init"', apiKeySource: "none" }))).toBeUndefined();
    expect(claudeAdapter.credentialSourceOf('not JSON "init"')).toBeUndefined();
    expect(claudeAdapter.credentialSourceOf("")).toBeUndefined();
  });

  it.each<[string, SignInSetting, string | null, SignInFinding]>([
    ["the subscription", subscription, "none", "proven"],
    ["the subscription", subscription, "oauth", "proven"],
    ["the subscription", subscription, "ANTHROPIC_API_KEY", "wrong"],
    ["the subscription", subscription, "apiKeyHelper", "wrong"],
    ["the subscription", subscription, "/login managed key", "wrong"],
    ["the subscription", subscription, "a word of a later CLI", "wrong"],
    ["the subscription", subscription, null, "not-proven"],
    ["a key", key, "ANTHROPIC_API_KEY", "proven"],
    ["a key", key, "none", "wrong"],
    ["a key", key, "/login managed key", "wrong"],
    ["a key", key, null, "not-proven"],
    ["a gateway with a key", apiKey, "ANTHROPIC_API_KEY", "proven"],
    ["a gateway with a key", apiKey, "none", "wrong"],
    ["a gateway with a key", apiKey, null, "not-proven"],
    ["a gateway with a bearer token", bearer, "ANTHROPIC_API_KEY", "proven"],
    ["a gateway with a bearer token", bearer, "none", "wrong"],
    ["a gateway with a bearer token", bearer, "oauth", "wrong"],
    ["a gateway with a bearer token", bearer, null, "not-proven"],
  ])("of %s: %p with %p is %s", (_name, setting, source, finding) => {
    expect(claudeAdapter.signInFinding(setting, source)).toBe(finding);
  });
});

describe("what is asked of the CLI and the service", () => {
  it("denies reading the credential file, by the file tool and in a command", () => {
    expect(claudeAdapter.readDenials("/safe/credential")).toEqual(["Read(//safe/credential)", "Bash(*/safe/credential*)"]);
  });

  it("repeats the address in the session's own settings, where those of its folder cannot change it", () => {
    expect(claudeAdapter.settingsVariables(GIVEN)).toEqual({ ANTHROPIC_BASE_URL: GIVEN.address });
  });

  it("repeats the vendor's address for a subscription session, or the address it is given in its place", () => {
    expect(claudeAdapter.vendorSettingsVariables()).toEqual({ ANTHROPIC_BASE_URL: "https://api.anthropic.com" });
    expect(claudeAdapter.vendorSettingsVariables(GIVEN.address)).toEqual({ ANTHROPIC_BASE_URL: GIVEN.address });
  });

  it.each<[string, SignInSetting, string, Record<string, string>]>([
    ["a key", key, "https://api.anthropic.com", { "x-api-key": CREDENTIAL }],
    ["a gateway with a key", apiKey, ADDRESS, { "x-api-key": CREDENTIAL }],
    ["a gateway with a bearer token", bearer, ADDRESS, { authorization: `Bearer ${CREDENTIAL}` }],
  ])("has a keeper send the credential of %s to its address, in the header of its kind", (_name, setting, address, credentialHeader) => {
    expect(claudeAdapter.keptService(setting, CREDENTIAL)).toMatchObject({ address, credential: CREDENTIAL, credentialHeader });
  });

  it("has a keeper pass on what a session asks and nothing else, and refuse as the service does", () => {
    const { passedOn, errorBody } = claudeAdapter.keptService(key, CREDENTIAL);
    expect(passedOn).toEqual(["POST /v1/messages", "POST /v1/messages/count_tokens", "GET /v1/models"]);
    expect(errorBody(401, "why")).toEqual({ type: "error", error: { type: "authentication_error", message: "why" } });
    expect(errorBody(404, "why")).toMatchObject({ error: { type: "not_found_error" } });
    expect(errorBody(502, "why")).toMatchObject({ error: { type: "api_error" } });
  });

  it("asks for the list of models with the credential in the header its kind needs", () => {
    expect(claudeAdapter.modelListRequest(key, CREDENTIAL)).toMatchObject({ url: "https://api.anthropic.com/v1/models?limit=1000", headers: { "x-api-key": CREDENTIAL } });
    expect(claudeAdapter.modelListRequest(apiKey, CREDENTIAL)).toMatchObject({ url: `${ADDRESS}/v1/models?limit=1000`, headers: { "x-api-key": CREDENTIAL } });
    const { headers } = claudeAdapter.modelListRequest(bearer, CREDENTIAL);
    expect(headers.authorization).toBe(`Bearer ${CREDENTIAL}`);
    expect(headers).not.toHaveProperty("x-api-key");
  });

  it("knows the CLI by the name of the program", () => {
    expect(adapterFor("claude")).toBe(claudeAdapter);
    expect(adapterFor("/usr/local/bin/claude")).toBe(claudeAdapter);
    expect(adapterFor("node")).toBeUndefined();
    expect(adapterFor("/opt/claude/agent")).toBeUndefined();
  });
});

describe("the door on the subscription", () => {
  it("lists the service and where the CLI renews its sign-in, and nothing else", () => {
    expect(claudeAdapter.vendorHosts).toEqual(["api.anthropic.com", "platform.claude.com"]);
  });

  it("sends the CLI's connections to the door, in both spellings, and turns its optional traffic and the account's connectors off", () => {
    expect(claudeAdapter.doorVariables("http://127.0.0.1:4200")).toEqual({ https_proxy: "http://127.0.0.1:4200", HTTPS_PROXY: "http://127.0.0.1:4200", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", ENABLE_CLAUDEAI_MCP_SERVERS: "false" });
  });

  it("gives every sandboxed session of the CLI the variables that turn off its optional traffic and the account's connectors, which the door's variables repeat", () => {
    expect(claudeAdapter.sandboxVariables).toEqual({ CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", ENABLE_CLAUDEAI_MCP_SERVERS: "false" });
    expect(claudeAdapter.doorVariables("http://127.0.0.1:4200")).toMatchObject(claudeAdapter.sandboxVariables);
    expect(claudeAdapter.interferingVariables(claudeAdapter.sandboxVariables, "key")).toEqual([]);
  });

  it("does not take the door's variables away as interfering", () => {
    const given = claudeAdapter.doorVariables("http://127.0.0.1:4200");
    expect(claudeAdapter.interferingVariables(given, "subscription")).toEqual([]);
  });
});

describe("the CLI's own files", () => {
  it("names its folder in the home, the variable that moves it, and what of it a later session of the person's own runs or obeys", () => {
    expect(claudeAdapter.files).toMatchObject({ program: "claude", folderVariable: "CLAUDE_CONFIG_DIR", folderInHome: ".claude", kept: ["settings.json", "hooks", "plugins", "skills", "commands"], signIn: ".credentials.json" });
  });

  it("keeps a working folder's transcripts under projects, in a folder named by the path with every other character a dash", () => {
    expect(claudeAdapter.files.transcriptsOf("/home/someone/work/orders-api")).toBe("projects/-home-someone-work-orders-api");
    expect(transcriptFolderName("/var/tmp/a.b_c")).toBe("-var-tmp-a-b-c");
  });

  it("is what the rules lay for a session that runs the CLI, and a program with no adapter gets none of it", () => {
    const home = "/home/someone";
    const withHost = machineFacts({ PATH: "" }, home, claudeAdapter.files);
    expect(withHost.host).toEqual({ files: claudeAdapter.files, folder: join(home, ".claude") });
    expect(machineFacts({ PATH: "", CLAUDE_CONFIG_DIR: "/elsewhere/cli" }, home, claudeAdapter.files).host?.folder).toBe("/elsewhere/cli");
    expect(machineFacts({ PATH: "", CLAUDE_CONFIG_DIR: "relative/cli" }, home, claudeAdapter.files).host?.folder).toBe(join(home, ".claude"));

    const request = { workingFolder: "/var/tmp/job", sessionFolder: "/var/tmp/session", signIn: "subscription" as const };
    const install = { rootDir: "/var/tmp/install", workspaces: [] };
    const described = describeSandbox(install, request, withHost);
    expect(described.paths).toContainEqual(expect.objectContaining({ path: join(home, ".claude"), from: "/var/tmp/session/cli" }));
    expect(described.environment.CLAUDE_CONFIG_DIR).toBe(join(home, ".claude"));

    const without = describeSandbox(install, request, machineFacts({ PATH: "", CLAUDE_CONFIG_DIR: "/elsewhere/cli" }, home));
    expect(without.paths.filter((entry) => entry.path.startsWith(home) || entry.path.startsWith("/elsewhere")).map((entry) => entry.path)).toEqual([join(home, ".cache", "duncan", "heavy-jobs")]);
    expect(without.environment).not.toHaveProperty("CLAUDE_CONFIG_DIR");
  });
});

describe("the tools of a session that reviews", () => {
  const tools = claudeAdapter.sessionTools("/engine/.claude/hooks/heavy-guard.sh");

  it("names the tools that read and search files, the ones that write them and a shell, and answers for their use", () => {
    expect(tools.arguments).toEqual(["--tools", "Read,Grep,Glob,Write,Edit,Bash", "--permission-mode", "dontAsk", "--setting-sources", "user"]);
    expect(tools.settings).toMatchObject({ permissions: { defaultMode: "dontAsk", allow: ["Read", "Grep", "Glob", "Write", "Edit", "Bash"] } });
  });

  it("holds the shell to the guard against a heavy job started bare, by the script's path", () => {
    expect(tools.settings).toMatchObject({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: 'BASH_ENV= bash "/engine/.claude/hooks/heavy-guard.sh"' }] }] } });
  });
});

describe("a run of a session of the host", () => {
  const approvals = { name: "approvals", tool: "approve", entry: { type: "stdio", command: "/usr/bin/node", args: ["/engine/approvals.js"] }, quietLimitMs: 43_200_000 };
  const COMMON = ["-p", "--output-format", "stream-json", "--verbose", "--include-hook-events", "--permission-mode", "default", "--setting-sources", "project,local", "--strict-mcp-config"];

  it("runs with no terminal, its output as lines of events with the hooks', in the asking mode, the install's settings read as by hand", () => {
    const run = claudeAdapter.hostRun({ message: "Write the notes.", approvals });
    expect(run.arguments.slice(0, COMMON.length)).toEqual(COMMON);
    expect(run.input).toBe("Write the notes.");
    expect(run.arguments).not.toContain("dontAsk");
    expect(run.arguments).not.toContain("--resume");
    expect(run.settings).toEqual({ permissions: { defaultMode: "default", allow: [] } });
  });

  it("asks the approval server's tool, with the server's limit on staying quiet in its entry", () => {
    const run = claudeAdapter.hostRun({ message: "Write the notes.", approvals });
    expect(run.arguments.slice(COMMON.length)).toEqual(["--mcp-config", JSON.stringify({ mcpServers: { approvals: { ...approvals.entry, timeout: 43_200_000 } } }), "--permission-prompt-tool", "mcp__approvals__approve"]);
    expect(run.arguments).not.toContain("--permission-prompts");
  });

  it("has nobody answer without an approval server, so that a step that would be asked is refused", () => {
    const run = claudeAdapter.hostRun({ message: "Write the notes." });
    expect(run.arguments.slice(COMMON.length)).toEqual(["--permission-prompts", "none"]);
    expect(run.arguments).not.toContain("--mcp-config");
    expect(run.arguments).not.toContain("--permission-prompt-tool");
  });

  it("continues a conversation by its identifier", () => {
    const run = claudeAdapter.hostRun({ message: "And the summary.", conversation: "4f1c0a52-0000-4000-8000-000000000001", approvals });
    expect(run.arguments.slice(-2)).toEqual(["--resume", "4f1c0a52-0000-4000-8000-000000000001"]);
    expect(run.input).toBe("And the summary.");
    expect(run.arguments).not.toContain("And the summary.");
  });

  it("hands the install's allow rules in the session's own settings", () => {
    expect(claudeAdapter.hostRun({ message: "x", allow: ["Bash(ls:*)", "Read(../**)"] }).settings).toEqual({ permissions: { defaultMode: "default", allow: ["Bash(ls:*)", "Read(../**)"] } });
  });

  it("gives a run that only reads the three tools that read, find and search, nobody to ask, and none of the install's rules", () => {
    const run = claudeAdapter.hostRun({ message: "Which port?", readsOnly: true, approvals, allow: ["Bash(node:*)"], readable: ["/home/a/install", "/mnt/c/Files (x86)/notes [old]"] });
    expect(run.arguments.slice(COMMON.length)).toEqual(["--permission-prompts", "none", "--tools", "Read,Grep,Glob", "--disable-slash-commands"]);
    expect(run.settings).toEqual({ permissions: { defaultMode: "default", allow: ["Read(//home/a/install/**)", "Read(//mnt/c/Files \\(x86\\)/notes \\[old\\]/**)"] } });
    expect(claudeAdapter.hostRun({ message: "x", readsOnly: true }).settings).toEqual({ permissions: { defaultMode: "default", allow: [] } });
    expect(run.input).toBe("Which port?");
    expect(claudeAdapter.hostRun({ message: "x" }).arguments).not.toContain("--tools");
  });

  it("loads no folder's settings for a run with a reach, lets it read its folders and write its own, has every shell command asked, and has it remember nothing by itself", () => {
    const reach = { read: ["/mnt/c/Files (x86)"], write: ["/home/a/install/state"], own: "/home/a/install/assistant/host/sessions/1/own" };
    const run = claudeAdapter.hostRun({ message: "x", approvals, reach, allow: ["Bash(node:*)"] });
    expect(run.arguments.slice(0, COMMON.length)).toEqual(["-p", "--output-format", "stream-json", "--verbose", "--include-hook-events", "--permission-mode", "default", "--setting-sources", "", "--strict-mcp-config"]);
    expect(run.arguments.slice(COMMON.length)).toEqual(claudeAdapter.hostRun({ message: "x", approvals }).arguments.slice(COMMON.length));
    expect(run.settings).toEqual({
      permissions: {
        defaultMode: "default",
        allow: ["Read(//mnt/c/Files \\(x86\\)/**)", "Read(//home/a/install/state/**)", `Read(/${reach.own}/**)`, `Write(/${reach.own}/**)`, `Edit(/${reach.own}/**)`],
        ask: ["Bash"],
      },
    });
    expect(run.environment).toEqual({ CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" });
  });

  it("has no step of the other runs asked by rule", () => {
    for (const request of [{ message: "x" }, { message: "x", approvals, allow: ["Bash(ls:*)"] }, { message: "x", readsOnly: true }]) {
      expect(Object.keys(claudeAdapter.hostRun(request).settings.permissions as object)).toEqual(["defaultMode", "allow"]);
    }
  });

  it("gives the other runs no variable of their own", () => {
    for (const request of [{ message: "x" }, { message: "x", approvals, allow: ["Bash(ls:*)"] }, { message: "x", readsOnly: true }]) {
      expect(claudeAdapter.hostRun(request)).not.toHaveProperty("environment");
    }
  });

  describe("the allow rules of a folder", () => {
    let folder: string;
    beforeEach(() => {
      folder = mkdtempSync(join(tmpdir(), "adapter-allow-"));
      mkdirSync(join(folder, ".claude"));
    });
    afterEach(() => rmSync(folder, { recursive: true, force: true }));

    it("reads the shared settings and the local ones, once each rule, and nothing else of them", () => {
      writeFileSync(join(folder, ".claude", "settings.json"), JSON.stringify({ permissions: { allow: ["Bash(ls:*)", "Read(../**)"], deny: ["Bash(git push:*)"] }, hooks: {} }));
      writeFileSync(join(folder, ".claude", "settings.local.json"), JSON.stringify({ permissions: { allow: ["Bash(ls:*)", "Bash(make:*)", 3] } }));
      expect(claudeAdapter.folderAllowRules(folder)).toEqual(["Bash(ls:*)", "Read(../**)", "Bash(make:*)"]);
    });

    it("gives none for a folder with no settings or with settings that cannot be read", () => {
      expect(claudeAdapter.folderAllowRules(folder)).toEqual([]);
      writeFileSync(join(folder, ".claude", "settings.json"), "{ not json");
      expect(claudeAdapter.folderAllowRules(folder)).toEqual([]);
    });
  });
});
