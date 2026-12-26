import { readPlain } from "../utils/plain-read.js";
import { basename, join } from "node:path";
import type { HostFiles } from "../sandbox/rules.js";
import { readDenials } from "../secrets/vendor-files.js";
import { transcriptFolderName } from "../utils/claude-transcripts.js";
import type { KeptService, KeyKeeper } from "./key-keeper.js";
import type { ModelSetting, SignIn } from "../workspaces/model-setting.js";

/**
 * What is particular to the Claude CLI and the vendor's service: the variables of its environment, its
 * options, what its first event says of the credential it used, and what of the service a session needs.
 */

export type SignInFinding = "proven" | "not-proven" | "wrong";

export type SignInSetting = Pick<ModelSetting, "signIn" | "address" | "credentialKind" | "namesSet">;

/** What a session gets in place of a credential. */
export type SessionPass = Pick<KeyKeeper, "address" | "pass">;

/** What gives a session tools to read and search files, to write them and a shell. */
export interface SessionTools {
  /** The command-line options that name the tools and answer for their use where nobody can. */
  arguments: string[];
  /** The settings that allow their use and hold the shell to the guard against a heavy job started bare. */
  settings: Record<string, unknown>;
}

/** An MCP server that answers for the person when a step would be asked, as the plan of the approvals gives it. */
export interface ApprovalServer {
  name: string;
  /** The server's entry in the CLI's MCP configuration, without its limit. */
  entry: Record<string, unknown>;
  /** The tool the CLI asks. */
  tool: string;
  /** How long a call of the server may stay quiet, in milliseconds: the person may answer a night later. */
  quietLimitMs: number;
}

export interface HostRunCommand extends SessionTools {
  /** The person's words, which never stand on the command line: every account of the machine can read that. */
  input: string;
  /** Variables of this run alone. */
  environment?: Record<string, string>;
}

/** One run of a session of the host: one message of a conversation. */
export interface HostRunRequest {
  message: string;
  /** The conversation the run continues, as the CLI named it in the first run. */
  conversation?: string;
  /** Without it nobody answers: a step that would be asked is refused. */
  approvals?: ApprovalServer;
  /** The install's own allow rules, which the CLI ignores in a folder it does not hold as trusted. */
  allow?: readonly string[];
  /** A run that only reads: it is given the tools that read, find files and search in them and no other, with nobody to ask; the two fields above do not count for it. */
  readsOnly?: boolean;
  /** The folders a run that only reads may read, as absolute paths; without them it is allowed none by rule. */
  readable?: readonly string[];
  /** A run that sees only these folders and its own, by absolute paths: no folder's settings are loaded for it, and the rules above do not count. */
  reach?: { read: readonly string[]; write: readonly string[]; own: string };
}

export interface HostAdapter {
  /** Where its CLI keeps its own files, as the sandbox's rules ask. */
  files: HostFiles;
  /** The names in an environment that would point a session at another account, address or model. */
  interferingVariables: (environment: NodeJS.ProcessEnv, signIn: SignIn) => string[];
  /** The variables a session gets for the sign-in, and no others of its kind. */
  signInVariables: (setting: SignInSetting, given?: SessionPass) => Record<string, string>;
  settingsArguments: (settingsPath: string) => string[];
  /** The variables the session's own settings repeat, since those of its folder can set them anew. */
  settingsVariables: (given: SessionPass) => Record<string, string>;
  /** The variables the settings of a session on the subscription repeat, which hold it to the vendor's address. */
  vendorSettingsVariables: (address?: string) => Record<string, string>;
  /** The permission rules that keep a file from being read. */
  readDenials: (path: string) => string[];
  /** The credential source a line of output names: null for a first event that names none, undefined for any other line. */
  credentialSourceOf: (line: string) => string | null | undefined;
  signInFinding: (setting: SignInSetting, source: string | null) => SignInFinding;
  /** The service as a key keeper takes it. */
  keptService: (setting: SignInSetting, credential: string) => Omit<KeptService, "onCredentialRefused">;
  /** The request for the service's list of models. */
  modelListRequest: (setting: SignInSetting, credential: string) => { url: string; headers: Record<string, string> };
  /** The only hosts a sandboxed session on the subscription reaches, through the door, at the port of encrypted traffic. */
  vendorHosts: readonly string[];
  /** The variables every sandboxed session of the CLI gets, so that it asks for nothing the sandbox cannot give. */
  sandboxVariables: Readonly<Record<string, string>>;
  /** The variables that send every connection of the CLI to the door at its address inside the sandbox. */
  doorVariables: (doorAddress: string) => Record<string, string>;
  /** The tools of a session that reads and searches files, writes them and has a shell, given the script that guards the shell. */
  sessionTools: (guardScript: string) => SessionTools;
  /** The command-line options, the settings and the input of a run of a session of the host, without the program, the settings file and the model. */
  hostRun: (request: HostRunRequest) => HostRunCommand;
  /** The allow rules of a folder's own settings files, as a session opened there by hand would read them. */
  folderAllowRules: (folder: string) => string[];
  /** Whether a run that was to continue a conversation ended because the CLI holds no record of it. */
  conversationMissing: (errorOutput: string) => boolean;
}

export const CLAUDE_PROGRAM = "claude";

/** The options that continue a conversation, none for a session that starts one. */
export const continueArguments = (conversation: string | undefined): string[] => (conversation === undefined ? [] : ["--resume", conversation]);

const VENDOR_ADDRESS = "https://api.anthropic.com";
const VENDOR_API_VERSION = "2023-06-01";

/** The service, and where the CLI renews its sign-in on the subscription (its token address). */
const VENDOR_HOSTS = ["api.anthropic.com", "platform.claude.com"];

const ADDRESS_VARIABLE = "ANTHROPIC_BASE_URL";
const KEY_VARIABLE = "ANTHROPIC_API_KEY";

const MODEL_LIST = "/v1/models";
/** All that a session asks of the service: for a message, for a count of its tokens, and for the models. */
const ASKED_BY_SESSIONS = ["POST /v1/messages", "POST /v1/messages/count_tokens", `GET ${MODEL_LIST}`];
/** What the CLI puts in a query: of a message and a count of tokens, and of its own look for a gateway's models. */
const ASKED_WITH = ["beta=true", "limit=1000"];
const ERROR_TYPES: Record<number, string> = { 401: "authentication_error", 404: "not_found_error" };

/** Matched by pattern, so a variable a later CLI adds to a family is taken away with it. */
const INTERFERING = [
  /^ANTHROPIC_/,
  /^AWS_BEARER_TOKEN_BEDROCK$/,
  /^CLAUDE_CODE_USE_(BEDROCK|VERTEX|FOUNDRY|MANTLE|GATEWAY|ANTHROPIC_\w+)$/,
  /^CLAUDE_CODE_SKIP_\w+_AUTH$/,
  /^CLAUDE_CODE_\w*_MODEL(_FORCE)?$/,
  /^CLAUDE_CODE_(API|GATEWAY)_(KEY|TOKEN|BASE_URL)/,
  /^CLAUDE_CODE_SESSION(S_OAUTH|_ACCESS)_TOKEN$/,
  /^CLAUDE_CODE_(CUSTOM_OAUTH_URL|EXTRA_BODY|PROVIDER_MANAGED_BY_HOST)$/,
  /^CLAUDE_CODE_HOST_(AUTH_ENV_VAR|CREDS_FILE)$/,
  /^CLAUDE_CODE_SDK_HAS_\w*AUTH_REFRESH$/,
];

/** The subscription's own long-lived token, which stays where the subscription is the sign-in. */
const SUBSCRIPTION_OWN = /^CLAUDE_CODE_OAUTH_/;

/** The sources a session without an API key names; the second is an older CLI's. */
const SUBSCRIPTION_SOURCES = ["none", "oauth"];

/** The CLI's aliases for each class; the small model it uses in the background is the light one. */
const ALIAS_VARIABLES = {
  light: ["ANTHROPIC_DEFAULT_HAIKU_MODEL", "ANTHROPIC_SMALL_FAST_MODEL"],
  standard: ["ANTHROPIC_DEFAULT_SONNET_MODEL"],
  frontier: ["ANTHROPIC_DEFAULT_OPUS_MODEL", "ANTHROPIC_DEFAULT_FABLE_MODEL"],
} as const;

const serviceAddress = (setting: SignInSetting): string => setting.address ?? VENDOR_ADDRESS;

const credentialHeader = (setting: SignInSetting, credential: string): Record<string, string> =>
  setting.signIn === "gateway" && setting.credentialKind === "bearer" ? { authorization: `Bearer ${credential}` } : { "x-api-key": credential };

function aliasVariables(namesSet: SignInSetting["namesSet"]): Record<string, string> {
  const classes = Object.keys(ALIAS_VARIABLES) as (keyof typeof ALIAS_VARIABLES)[];
  return Object.fromEntries(
    classes.flatMap((modelClass) => {
      const name = namesSet[modelClass];
      return name === undefined ? [] : ALIAS_VARIABLES[modelClass].map((variable) => [variable, name]);
    }),
  );
}

/** In its absence the CLI's file of state is .claude.json in the home, beside the folder; with it, inside the folder. */
const CLAUDE_FILES: HostFiles = {
  program: CLAUDE_PROGRAM,
  folderVariable: "CLAUDE_CONFIG_DIR",
  folderInHome: ".claude",
  kept: ["settings.json", "hooks", "plugins", "skills", "commands"],
  signIn: ".credentials.json",
  transcriptsOf: (workingFolder) => join("projects", transcriptFolderName(workingFolder)),
};

// The CLI's optional traffic (telemetry, error reports, updates) and the account's connectors go to hosts no door lists.
const SANDBOXED_VARIABLES = { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", ENABLE_CLAUDEAI_MCP_SERVERS: "false" } as const;

const READING_TOOLS = ["Read", "Grep", "Glob"];
const WRITING_TOOLS = ["Write", "Edit"];
const SHELL_TOOL = "Bash";

/** What the CLI says when it is asked to continue a conversation it has not written down. */
const NO_CONVERSATION = "No conversation found with session ID";

/** The settings files of a folder that the project and local sources read, in the CLI's order. */
const FOLDER_SETTINGS = [join(".claude", "settings.json"), join(".claude", "settings.local.json")];

function allowRulesOf(path: string): string[] {
  try {
    const allow = (JSON.parse(readPlain(path, { follow: true })) as { permissions?: { allow?: unknown } }).permissions?.allow;
    return Array.isArray(allow) ? allow.filter((rule): rule is string => typeof rule === "string") : [];
  } catch {
    return [];
  }
}

/** A rule that allows a tool in a folder. A rule is read as a pattern, so what a folder's name holds of a pattern's marks is written as itself. */
const ruleOf = (tool: string, folder: string): string => `${tool}(/${folder.replace(/[\\()[\]*?{}]/g, "\\$&")}/**)`;

const readRuleOf = (folder: string): string => ruleOf("Read", folder);

/** A run with a reach reads what it is given and writes its own folder without a question; every other step is asked. */
const reachRules = (reach: NonNullable<HostRunRequest["reach"]>): string[] => [...[...new Set([...reach.read, ...reach.write, reach.own])].map(readRuleOf), ...WRITING_TOOLS.map((tool) => ruleOf(tool, reach.own))];

export const claudeAdapter: HostAdapter = {
  files: CLAUDE_FILES,

  interferingVariables: (environment, signIn) =>
    Object.keys(environment)
      .filter((name) => environment[name] !== undefined)
      .filter((name) => INTERFERING.some((pattern) => pattern.test(name)) || (signIn !== "subscription" && SUBSCRIPTION_OWN.test(name)))
      .sort(),

  // A key's variable whatever the credential is, so the first event tells the pass from a subscription.
  signInVariables: (setting, given) => ({
    ...aliasVariables(setting.namesSet),
    ...(given === undefined ? {} : { [ADDRESS_VARIABLE]: given.address, [KEY_VARIABLE]: given.pass }),
  }),

  settingsArguments: (settingsPath) => ["--settings", settingsPath],

  settingsVariables: (given) => ({ [ADDRESS_VARIABLE]: given.address }),

  vendorSettingsVariables: (address) => ({ [ADDRESS_VARIABLE]: address ?? VENDOR_ADDRESS }),

  // A Read rule also covers the host's file search; the Bash rule covers a command that names the file.
  readDenials,

  credentialSourceOf: (line) => {
    if (!line.includes('"init"')) return undefined;
    try {
      const event = JSON.parse(line) as { type?: unknown; subtype?: unknown; apiKeySource?: unknown } | null;
      if (event?.type !== "system" || event.subtype !== "init") return undefined;
      return typeof event.apiKeySource === "string" ? event.apiKeySource : null;
    } catch {
      return undefined;
    }
  },

  signInFinding: (setting, source) => {
    if (source === null) return "not-proven";
    if (setting.signIn === "subscription") return SUBSCRIPTION_SOURCES.includes(source) ? "proven" : "wrong";
    return source === KEY_VARIABLE ? "proven" : "wrong";
  },

  keptService: (setting, credential) => ({
    address: serviceAddress(setting),
    credential,
    credentialHeader: credentialHeader(setting, credential),
    passedOn: ASKED_BY_SESSIONS,
    knownQuery: ASKED_WITH,
    errorBody: (status, message) => ({ type: "error", error: { type: ERROR_TYPES[status] ?? "api_error", message } }),
  }),

  modelListRequest: (setting, credential) => ({
    url: `${serviceAddress(setting)}${MODEL_LIST}?limit=1000`,
    headers: { "anthropic-version": VENDOR_API_VERSION, ...credentialHeader(setting, credential) },
  }),

  vendorHosts: VENDOR_HOSTS,

  sandboxVariables: SANDBOXED_VARIABLES,

  // The CLI reads the lowercase form first.
  doorVariables: (doorAddress) => ({ https_proxy: doorAddress, HTTPS_PROXY: doorAddress, ...SANDBOXED_VARIABLES }),

  sessionTools: (guardScript) => {
    const tools = [...READING_TOOLS, ...WRITING_TOOLS, SHELL_TOOL];
    return {
      // Only the settings this session is handed: the working folder is a copy of the repository under review, whose own settings, hooks and instruction files are material and never the session's.
      arguments: ["--tools", tools.join(","), "--permission-mode", "dontAsk", "--setting-sources", "user"],
      settings: {
        permissions: { defaultMode: "dontAsk", allow: tools },
        hooks: { PreToolUse: [{ matcher: SHELL_TOOL, hooks: [{ type: "command", command: `BASH_ENV= bash "${guardScript}"`, timeout: 5 }] }] },
      },
    };
  },

  hostRun: (request) => {
    const readsOnly = request.readsOnly === true;
    const approvals = readsOnly ? undefined : request.approvals;
    // Nobody to answer is said to the CLI, which then refuses at once what would be asked.
    const asking = approvals === undefined
      ? ["--permission-prompts", "none"]
      : ["--mcp-config", JSON.stringify({ mcpServers: { [approvals.name]: { ...approvals.entry, timeout: approvals.quietLimitMs } } }), "--permission-prompt-tool", `mcp__${approvals.name}__${approvals.tool}`];
    return {
      arguments: [
        "-p",
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-hook-events",
        // The asking mode: dontAsk would turn every question into a refusal before anyone is asked.
        "--permission-mode",
        "default",
        "--setting-sources",
        // With none named nothing of any folder is read: no settings, hooks, skills, agents or instruction files.
        request.reach === undefined ? "project,local" : "",
        // Only the approval server starts: the install's own servers are not the run's.
        "--strict-mcp-config",
        ...asking,
        // The finding and searching tools are there only where a run names them. A later message that begins with a slash runs no command of the install; one of the command line's own it answers itself, and nothing is done.
        ...(readsOnly ? ["--tools", READING_TOOLS.join(","), "--disable-slash-commands"] : []),
        ...continueArguments(request.conversation),
      ],
      // A question is allowed to read by place and never by name: a folder the command line is not told of would be asked about, and nobody can be.
      settings: {
        permissions: {
          defaultMode: "default",
          allow: request.reach !== undefined ? reachRules(request.reach) : readsOnly ? (request.readable ?? []).map(readRuleOf) : [...(request.allow ?? [])],
          // The command line takes by itself a shell command it holds as only reading, and such a command can walk a link to a file it is denied.
          ...(request.reach === undefined ? {} : { ask: [SHELL_TOOL] }),
        },
      },
      input: request.message,
      // What the command line remembers by itself lasts with the conversation, so a run could leave words the next one obeys.
      ...(request.reach === undefined ? {} : { environment: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" } }),
    };
  },

  folderAllowRules: (folder) => [...new Set(FOLDER_SETTINGS.flatMap((file) => allowRulesOf(join(folder, file))))],

  conversationMissing: (errorOutput) => errorOutput.includes(NO_CONVERSATION),
};

/** The adapter of the CLI a command starts, known by the program's name; undefined for any other program. */
export function adapterFor(program: string): HostAdapter | undefined {
  return basename(program) === CLAUDE_PROGRAM ? claudeAdapter : undefined;
}
