import { existsSync, readFileSync } from "node:fs";
import { readPlain } from "../utils/plain-read.js";
import { isAbsolute, join } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { loadSettings } from "../config-root.js";
import { foldedHeader } from "../utils/header-names.js";
import type { ModelClass } from "../utils/model-classes.js";
import type { LoadedWorkspace } from "./instance.js";
import { SETTINGS_FILE } from "./settings.js";

/**
 * Where an install's models come from: the machine's part in the install's settings file, joined with
 * the shared part of the one workspace the machine's part names. A problem means no session may start;
 * it never means the subscription instead. The paths arrive as arguments and nothing here writes.
 */

export const MODELS_KEY = "models";
/** The file at the top of a workspace that holds what a team shares of a module's settings. */
export const MODULES_FILE = "modules.yaml";

export const SIGN_INS = ["subscription", "key", "gateway"] as const;
export type SignIn = (typeof SIGN_INS)[number];

export const CREDENTIAL_KINDS = ["bearer", "api-key"] as const;
export type CredentialKind = (typeof CREDENTIAL_KINDS)[number];

export type ModelNames = Record<ModelClass, string>;

export const DEFAULT_MODEL_NAMES: ModelNames = { light: "haiku", standard: "sonnet", frontier: "opus" };

const nameField = z.string().min(1, "must not be empty");
const namesField = z.strictObject({ light: nameField.optional(), standard: nameField.optional(), frontier: nameField.optional() });
const oneOf = (values: readonly string[]): string => `must be one of: ${values.join(", ")}`;

const shareable = {
  address: z.string().optional(),
  /** Where the gateway tells what a key has spent and may spend, as a path on its address. */
  budgetPath: z.string().regex(/^\/[^?#]*$/, "must be a path starting with /, with no query or fragment").optional(),
  credentialKind: z.enum(CREDENTIAL_KINDS, { error: oneOf(CREDENTIAL_KINDS) }).optional(),
  names: namesField.optional(),
};
const sharedSchema = z.strictObject(shareable);

/** What a request cannot do without: the credential, the connection, the body's length, kind and encoding, and the service's version and betas. */
const HEADERS_SPOKEN_FOR = [
  "authorization", "x-api-key", "cookie",
  "connection", "host", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade", "expect",
  "content-length", "content-type", "content-encoding",
  "anthropic-version", "anthropic-beta",
];
const headerName = z
  .string()
  .regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/, { error: "must be the name of a header", abort: true })
  .refine((name) => !HEADERS_SPOKEN_FOR.includes(foldedHeader(name)), "must not be a header that carries the credential, the connection, the length, kind or encoding of the body, or the version or betas of the service");
const machineSchema = z.strictObject({
  signIn: z.enum(SIGN_INS, { error: oneOf(SIGN_INS) }),
  credentialFile: z.string().refine(isAbsolute, "must be an absolute path").optional(),
  workspace: nameField.optional(),
  confirmedAddress: z.string().optional(),
  // The machine's alone: a session writes the workspaces, and with them the shared part.
  nameHeader: headerName.optional(),
  takenOut: z.array(headerName).optional(),
  ...shareable,
});
export type MachinePart = z.infer<typeof machineSchema>;
type SharedPart = z.infer<typeof sharedSchema>;

const GATEWAY_ENTRIES = ["address", "confirmedAddress", "credentialKind", "budgetPath"] as const;

export interface ModelSetting {
  signIn: SignIn;
  /** Whether the machine's part names the sign-in, or nothing does. */
  signInFrom: "default" | "machine";
  /** The gateway's address, with no slash at its end. */
  address?: string;
  credentialKind?: CredentialKind;
  /** The path of the key's budget at the gateway; only a gateway has one, and the proxy's own when absent. */
  budgetPath?: string;
  /** The header a gateway is told a session's name in; only a gateway has one. */
  nameHeader?: string;
  /** Further headers no session may send to a gateway. */
  takenOut?: string[];
  credentialFile?: string;
  names: ModelNames;
  /** The names that are set, without the defaults. */
  namesSet: Partial<ModelNames>;
}

export interface GatewayAddress {
  address: string;
  /** Which part of the setting it comes from. */
  from: string;
  confirmed: boolean;
}

export interface ModelSettingReading {
  /** null when there is a problem. */
  setting: ModelSetting | null;
  /** One line each, starting with the field it is about. */
  problems: string[];
  /** The address of a gateway, also when it is not the confirmed one. */
  gateway?: GatewayAddress;
  /** The file a refused setting names; sessions stay kept from it. */
  credentialFile?: string;
  /** The workspace whose shared part holds an address that this sign-in does not use. */
  unusedSharedAddress?: string;
}

export type WorkspaceFolder = Pick<LoadedWorkspace, "name" | "dir">;

/** One line per field at fault. Only names of fields are repeated, since a value put in the wrong place may be a credential. */
function fieldProblems(prefix: string, error: z.ZodError): string[] {
  return error.issues.flatMap((issue) => {
    const where = [prefix, ...issue.path].join(".");
    return issue.code === "unrecognized_keys" ? issue.keys.map((key) => `${where}.${key}: does not belong here`) : [`${where}: ${issue.message}`];
  });
}

const isThisMachine = (host: string): boolean => host === "localhost" || host === "[::1]" || /^127(\.\d+){3}$/.test(host);

/** The address in one spelling, or why it cannot be trusted with a credential. */
function checkedAddress(text: string): { address: string } | { why: string } {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { why: "is not an address" };
  }
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") return { why: "must hold no user name, password, query or fragment" };
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isThisMachine(url.hostname))) return { why: "must start with https://, or http:// for this machine itself" };
  return { address: url.href.replace(/\/+$/, "") };
}

function readSharedPart(name: string, workspaces: readonly WorkspaceFolder[]): { shared: SharedPart; problems: string[] } {
  const none = (problem: string): { shared: SharedPart; problems: string[] } => ({ shared: {}, problems: [problem] });
  const workspace = workspaces.find((entry) => entry.name === name);
  if (workspace === undefined) return none(`${MODELS_KEY}.workspace: "${name}" is not a mounted workspace`);

  const file = join(workspace.dir, MODULES_FILE);
  let content: unknown;
  try {
    // A session writes the workspaces.
    content = parseYaml(readPlain(file, { follow: true }));
  } catch (error) {
    // The parser's message can quote the file, so it is not passed on.
    return none(`${file}: ${(error as NodeJS.ErrnoException).code === "ENOENT" ? "does not exist" : "cannot be read as YAML"}`);
  }
  if (content === null || content === undefined) return { shared: {}, problems: [] };
  if (typeof content !== "object" || Array.isArray(content)) return none(`${file}: must be a list of fields`);
  const checked = sharedSchema.safeParse((content as Record<string, unknown>)[MODELS_KEY] ?? {});
  return checked.success ? { shared: checked.data, problems: [] } : { shared: {}, problems: fieldProblems(`${file}: ${MODELS_KEY}`, checked.error) };
}

function gatewayOf(machine: MachinePart, shared: SharedPart): { gateway?: GatewayAddress; problems: string[] } {
  const isMachine = machine.address !== undefined;
  const text = machine.address ?? shared.address;
  const field = `${MODELS_KEY}.address`;
  if (text === undefined) return { problems: [`${field}: is required for a gateway`] };
  const from = isMachine ? "this machine" : `workspace ${machine.workspace}`;
  const checked = checkedAddress(text);
  if ("why" in checked) return { problems: [`${field}: the address from ${from} ${checked.why}`] };

  const { address } = checked;
  const confirmedCheck = machine.confirmedAddress === undefined ? undefined : checkedAddress(machine.confirmedAddress);
  const confirmed = confirmedCheck !== undefined && "address" in confirmedCheck ? confirmedCheck.address : undefined;
  const gateway: GatewayAddress = { address, from, confirmed: confirmed === address };
  if (gateway.confirmed) return { gateway, problems: [] };
  const problem =
    machine.confirmedAddress === undefined
      ? `the address ${address} from ${from} is not confirmed on this machine`
      : `the address confirmed on this machine is ${confirmed ?? "not a usable address"}, and it is now ${address}, from ${from}`;
  return { gateway, problems: [`${field}: ${problem}. No session starts until models-setup confirms it`] };
}

/** Dropped without a word, these would let a person believe that sessions go to their gateway. */
function strayEntryProblems(machine: MachinePart): string[] {
  if (machine.signIn === "gateway") return [];
  const stray = GATEWAY_ENTRIES.filter((entry) => machine[entry] !== undefined).map((entry) => `${MODELS_KEY}.${entry}`);
  if (stray.length === 0) return [];
  const isOne = stray.length === 1;
  const goes = machine.signIn === "key" ? "to the vendor's own address with the key" : "to the vendor on the subscription";
  return [
    `${stray.join(", ")}: ${isOne ? "does" : "do"} not count with the sign-in "${machine.signIn}", so sessions would go ${goes} and not to a gateway; take ${isOne ? "it" : "them"} out of ${MODELS_KEY}, or set ${MODELS_KEY}.signIn to "gateway"`,
  ];
}

/** The setting a machine's part gives with the workspaces mounted here; undefined is the subscription with today's models. */
export function joinModelSetting(machinePart: unknown, workspaces: readonly WorkspaceFolder[]): ModelSettingReading {
  if (machinePart === undefined) {
    return { setting: { signIn: "subscription", signInFrom: "default", names: DEFAULT_MODEL_NAMES, namesSet: {} }, problems: [] };
  }
  const checked = machineSchema.safeParse(machinePart);
  if (!checked.success) {
    // A broken setting still names a file no session and no page may read; a relative path would name another file in every process.
    const named = (machinePart as { credentialFile?: unknown } | null)?.credentialFile;
    return { setting: null, problems: fieldProblems(MODELS_KEY, checked.error), ...(typeof named === "string" && isAbsolute(named) ? { credentialFile: named } : {}) };
  }
  const machine = checked.data;

  const { shared, problems } = machine.workspace === undefined ? { shared: {}, problems: [] } : readSharedPart(machine.workspace, workspaces);
  const { signIn, credentialFile } = machine;
  const stray = strayEntryProblems(machine);
  const refused = { setting: null, ...(credentialFile === undefined ? {} : { credentialFile }) };
  // A shared part that cannot be read says nothing of the fields it may hold.
  if (problems.length > 0) return { ...refused, problems: [...stray, ...problems] };

  problems.push(...stray);
  if (signIn !== "subscription" && credentialFile === undefined) problems.push(`${MODELS_KEY}.credentialFile: is required for a ${signIn}`);
  const credentialKind = machine.credentialKind ?? shared.credentialKind;
  let gateway: GatewayAddress | undefined;
  if (signIn === "gateway") {
    if (credentialKind === undefined) problems.push(`${MODELS_KEY}.credentialKind: is required for a gateway, ${oneOf(CREDENTIAL_KINDS)}`);
    const found = gatewayOf(machine, shared);
    gateway = found.gateway;
    problems.push(...found.problems);
  }
  const reading = { problems, ...(gateway === undefined ? {} : { gateway }) };
  if (problems.length > 0) return { ...reading, ...refused };

  const namesSet = { ...shared.names, ...machine.names };
  return {
    ...reading,
    ...(signIn !== "gateway" && shared.address !== undefined ? { unusedSharedAddress: machine.workspace } : {}),
    setting: {
      signIn,
      signInFrom: "machine",
      ...(gateway === undefined ? {} : { address: gateway.address, credentialKind }),
      ...(gateway === undefined || (machine.budgetPath ?? shared.budgetPath) === undefined ? {} : { budgetPath: machine.budgetPath ?? shared.budgetPath }),
      ...(gateway === undefined || machine.nameHeader === undefined ? {} : { nameHeader: machine.nameHeader }),
      ...(gateway === undefined || machine.takenOut === undefined ? {} : { takenOut: machine.takenOut }),
      ...(signIn === "subscription" ? {} : { credentialFile }),
      names: { ...DEFAULT_MODEL_NAMES, ...namesSet },
      namesSet,
    },
  };
}

/** The install's setting, read as the other settings are, except that a settings file that cannot be read is a problem here. */
export function readModelSetting(rootDir: string, workspaces: readonly WorkspaceFolder[]): ModelSettingReading {
  // The two files loadSettings joins.
  for (const file of [join(rootDir, SETTINGS_FILE), join(rootDir, "mcp-server", SETTINGS_FILE)].filter((path) => existsSync(path))) {
    try {
      JSON.parse(readFileSync(file, "utf-8"));
    } catch {
      return { setting: null, problems: [`${file}: cannot be read as JSON`] };
    }
  }
  return joinModelSetting(loadSettings(rootDir)[MODELS_KEY], workspaces);
}
