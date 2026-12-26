import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { loadSettings } from "../config-root.js";
import { loadInstance } from "../workspaces/instance.js";
import { readModelSetting, type WorkspaceFolder } from "../workspaces/model-setting.js";
import { HOST_PROGRAM_KEY, namedPassFile } from "../workspaces/part-settings.js";
import { SECRET_INSTALL_FOLDERS } from "./install-folders.js";
import { readDenials } from "./vendor-files.js";

export { SECRET_INSTALL_FOLDERS };

/**
 * The list of files that hold secrets, in one place. Each entry is written once here and turned into
 * the deny rules of each host and into what the shell guard looks for. A person lifts an entry on
 * their own instance through withoutShipped, which names it in the reports.
 */

/** File names that hold secrets wherever they are: env files of every name, examples included, private keys and key stores. */
export const SECRET_FILE_NAMES: readonly string[] = [
  ".env",
  ".env.*",
  "*.pem",
  "*.key",
  "*.p12",
  "*.pfx",
  "*.jks",
  "*.keystore",
  "id_rsa",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
];

const SECRET_NAME_PATTERNS: readonly RegExp[] = SECRET_FILE_NAMES.map((name) => new RegExp(`^${name.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".+")}$`));

/** Whether a file's own name, without its folder, is on the list. */
export function isSecretFileName(name: string): boolean {
  return SECRET_NAME_PATTERNS.some((pattern) => pattern.test(name));
}

/** Paths from the home folder: the SSH, cloud, container and git credentials, and the vendor's remote-control token. A trailing slash marks a folder. */
export const SECRET_HOME_PATHS: readonly string[] = [
  ".ssh/",
  ".aws/",
  ".azure/",
  ".config/gcloud/",
  ".docker/",
  ".kube/",
  ".config/containers/",
  ".config/gh/",
  ".git-credentials",
  ".config/git/credentials",
  ".netrc",
  ".claude/remote/",
];

/** The vendor's rule forms: a path from the filesystem's root starts with two slashes, one from the home with a tilde, and `**` crosses folders; a folder of an install is denied at any depth. */
export function secretListDenials(): string[] {
  return [
    ...SECRET_FILE_NAMES.map((name) => `Read(//**/${name})`),
    ...SECRET_HOME_PATHS.map((path) => (path.endsWith("/") ? `Read(~/${path}**)` : `Read(~/${path})`)),
    ...SECRET_INSTALL_FOLDERS.map((folder) => `Read(//**/${folder}**)`),
  ];
}

const realPathOf = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
};

/** The workspaces of an install, as the model setting reads them; none when the instance cannot be read. */
function workspacesOf(rootDir: string): WorkspaceFolder[] {
  try {
    return loadInstance(rootDir, "it").workspaces;
  } catch {
    return [];
  }
}

/** A file that no session reads, by its path as written and by its real path. */
const fileDenials = (file: string | undefined): string[] => (file === undefined ? [] : [...new Set([resolve(file), realPathOf(file)])].flatMap(readDenials));

/** The rules that keep the pass of the program that runs the host from being read. */
export function passFileDenials(rootDir: string): string[] {
  return fileDenials(namedPassFile(loadSettings(rootDir)[HOST_PROGRAM_KEY]));
}

/** The rules that keep the credential file the install's model setting names from being read, by its path as written and by its real path. */
export function credentialFileDenials(rootDir: string, workspaces: readonly WorkspaceFolder[] = workspacesOf(rootDir)): string[] {
  const reading = readModelSetting(rootDir, workspaces);
  return fileDenials(reading.setting?.credentialFile ?? reading.credentialFile);
}

/** Every denial the install's generated settings and the sessions Duncan starts carry for the list. */
export function secretDenials(rootDir?: string, workspaces?: readonly WorkspaceFolder[]): string[] {
  return [...new Set([...secretListDenials(), ...(rootDir === undefined ? [] : [...credentialFileDenials(rootDir, workspaces), ...passFileDenials(rootDir)])])];
}
