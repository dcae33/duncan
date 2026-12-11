import { adapterFor, claudeAdapter, type SignInFinding, type SignInSetting } from "../models/claude-adapter";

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
