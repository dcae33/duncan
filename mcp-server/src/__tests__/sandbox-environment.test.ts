import { claudeAdapter } from "../models/claude-adapter";
import { sandboxEnvironment } from "../sandbox/environment";
import { STARTED_SESSION_VARIABLE, WRITES_NOTHING_VARIABLE } from "../tests-for/send-back";

const STARTER: NodeJS.ProcessEnv = {
  PATH: "/opt/node/bin:/usr/bin:/bin",
  HOME: "/home/person",
  LANG: "en_GB.UTF-8",
  LANGUAGE: "en_GB:en",
  LC_ALL: "en_GB.UTF-8",
  LC_TIME: "en_GB.UTF-8",
  TZ: "Europe/Lisbon",
  TERM: "xterm-256color",
  EDITOR: "vim",
  SSH_AUTH_SOCK: "/run/user/1000/agent.sock",
  GITHUB_TOKEN: "invented-token",
  AWS_SECRET_ACCESS_KEY: "invented-secret",
  NPM_TOKEN: "invented-npm",
  ANTHROPIC_API_KEY: "invented-key",
  HTTPS_PROXY: "http://proxy.example.com:3128",
  DUNCAN_ROOT: "/elsewhere",
  UNSET_BY_NOBODY: undefined,
};

describe("a sandboxed session's environment", () => {
  it("takes the path, the home, the language, the time zone and the terminal from the starter", () => {
    expect(sandboxEnvironment({ starter: STARTER })).toEqual({
      PATH: "/opt/node/bin:/usr/bin:/bin",
      HOME: "/home/person",
      LANG: "en_GB.UTF-8",
      LANGUAGE: "en_GB:en",
      LC_ALL: "en_GB.UTF-8",
      LC_TIME: "en_GB.UTF-8",
      TZ: "Europe/Lisbon",
      TERM: "xterm-256color",
      NPM_CONFIG_UPDATE_NOTIFIER: "false",
      [STARTED_SESSION_VARIABLE]: "1",
    });
  });

  it("leaves out a variable that is not on the list, a token of another tool and a key of the vendor's", () => {
    const environment = sandboxEnvironment({ starter: STARTER });
    for (const name of ["EDITOR", "SSH_AUTH_SOCK", "GITHUB_TOKEN", "AWS_SECRET_ACCESS_KEY", "NPM_TOKEN", "ANTHROPIC_API_KEY", "HTTPS_PROXY", "DUNCAN_ROOT"]) expect(environment).not.toHaveProperty(name);
  });

  it("gives the adapter's and the job's, the job's winning over the list's", () => {
    const adapter = claudeAdapter.signInVariables({ signIn: "key", namesSet: { light: "small-model" } }, { address: "http://127.0.0.1:4100", pass: "invented-pass" });
    const environment = sandboxEnvironment({ starter: STARTER, job: { TERM: "dumb", NIGHT_JOB: "probe" }, adapter });
    expect(environment).toMatchObject({ TERM: "dumb", NIGHT_JOB: "probe", ANTHROPIC_BASE_URL: "http://127.0.0.1:4100", ANTHROPIC_API_KEY: "invented-pass", ANTHROPIC_DEFAULT_HAIKU_MODEL: "small-model" });
  });

  it("tells npm not to ask its registry for a newer version, which a job may still change", () => {
    expect(sandboxEnvironment({ starter: {} }).NPM_CONFIG_UPDATE_NOTIFIER).toBe("false");
    expect(sandboxEnvironment({ starter: { NPM_CONFIG_UPDATE_NOTIFIER: "true" } }).NPM_CONFIG_UPDATE_NOTIFIER).toBe("false");
    expect(sandboxEnvironment({ starter: {}, job: { NPM_CONFIG_UPDATE_NOTIFIER: "true" } }).NPM_CONFIG_UPDATE_NOTIFIER).toBe("true");
  });

  it("lets nothing override the adapter's sign-in", () => {
    const environment = sandboxEnvironment({ starter: STARTER, job: { ANTHROPIC_BASE_URL: "http://elsewhere.example.com" }, adapter: { ANTHROPIC_BASE_URL: "http://127.0.0.1:4100" } });
    expect(environment.ANTHROPIC_BASE_URL).toBe("http://127.0.0.1:4100");
  });

  it("leaves out what the adapter takes away, even when the job gives it", () => {
    const job = { ANTHROPIC_AUTH_TOKEN: "invented-token", CLAUDE_CODE_USE_BEDROCK: "1", NIGHT_JOB: "probe" };
    const environment = sandboxEnvironment({ starter: STARTER, job, takenAway: claudeAdapter.interferingVariables(job, "subscription") });
    expect(environment).not.toHaveProperty("ANTHROPIC_AUTH_TOKEN");
    expect(environment).not.toHaveProperty("CLAUDE_CODE_USE_BEDROCK");
    expect(environment.NIGHT_JOB).toBe("probe");
  });

  it("drops a variable of the list the job unsets, and keeps the marker of a session Duncan started", () => {
    const environment = sandboxEnvironment({ starter: STARTER, job: { TZ: undefined, [STARTED_SESSION_VARIABLE]: "0" } });
    expect(environment).not.toHaveProperty("TZ");
    expect(environment[STARTED_SESSION_VARIABLE]).toBe("1");
  });

  it("says beside the marker that a session writes nothing, and adds nothing else", () => {
    const writing = sandboxEnvironment({ starter: STARTER });
    const reading = sandboxEnvironment({ starter: STARTER, writesNothing: true });
    expect(reading).toEqual({ ...writing, [WRITES_NOTHING_VARIABLE]: "1" });
    expect(sandboxEnvironment({ starter: STARTER, writesNothing: false })).toEqual(writing);
    expect(writing).not.toHaveProperty(WRITES_NOTHING_VARIABLE);
  });

  it("does not take the variable from the starter's environment", () => {
    expect(sandboxEnvironment({ starter: { ...STARTER, [WRITES_NOTHING_VARIABLE]: "1" } })).not.toHaveProperty(WRITES_NOTHING_VARIABLE);
  });
});
