import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { z } from "zod";

/**
 * env-names: the names an env file defines and, for a value that is an address, its host, so that a
 * configuration can be checked without reading a secret. A value is read in memory to find out whether
 * it is an address and is never put in an answer, an error or a log: a line that cannot be read is
 * named by its number alone.
 */

export const envNamesInputSchema = z.strictObject({
  project: z.string().min(1),
  file: z.string().min(1),
});

export class EnvNamesRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EnvNamesRefusal";
  }
}

export interface EnvNamesContext {
  codebasesDir: string;
  /** Whether a project is in a mounted workspace. */
  projectExists: (project: string) => boolean;
}

export interface EnvName {
  name: string;
  /** The host of a value that is an address. */
  host?: string;
}

export interface EnvNamesAnswer {
  project: string;
  /** The file as given. */
  file: string;
  names: EnvName[];
}

const NAME = /^[A-Za-z_][A-Za-z0-9_.-]*$/;

/** The text of a value with its quotes taken off, or as it is when it has none; an inline comment is not part of an unquoted value. */
function valueOf(raw: string): string {
  const text = raw.trim();
  const quote = text[0];
  if ((quote === '"' || quote === "'") && text.length > 1) {
    const close = text.indexOf(quote, 1);
    return close === -1 ? text.slice(1) : text.slice(1, close);
  }
  return text.replace(/\s+#.*$/, "");
}

/** The host of a value that is an address: a URL of any scheme, a host with a port, or an IPv4 address. Credentials in a URL are never part of it. */
export function hostOf(value: string): string | undefined {
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(value)) {
    try {
      const host = new URL(value).hostname;
      return host === "" ? undefined : host;
    } catch {
      return undefined;
    }
  }
  const withPort = /^((?=[^:]*[A-Za-z.])[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?):\d{1,5}$/.exec(value);
  if (withPort !== null) return withPort[1];
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(value) ? value : undefined;
}

/** The names of an env file's text; throws with the numbers of the lines that are neither a setting, a comment nor empty. */
export function namesOf(text: string): EnvName[] {
  if (text.includes("\0")) throw new EnvNamesRefusal("The file does not parse as an env file: it holds binary data");
  const names = new Map<string, EnvName>();
  const unreadable: number[] = [];
  text.split(/\r?\n/).forEach((line, index) => {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) return;
    const setting = /^(?:export\s+)?([^=\s]+)\s*=(.*)$/.exec(trimmed);
    if (setting === null || !NAME.test(setting[1])) {
      unreadable.push(index + 1);
      return;
    }
    const host = hostOf(valueOf(setting[2]));
    names.set(setting[1], { name: setting[1], ...(host === undefined ? {} : { host }) });
  });
  if (unreadable.length > 0) {
    const lines = unreadable.length === 1 ? `line ${unreadable[0]} is` : `lines ${unreadable.join(", ")} are`;
    throw new EnvNamesRefusal(`The file does not parse as an env file: ${lines} not a setting, a comment or empty`);
  }
  return [...names.values()];
}

const isInside = (folder: string, path: string): boolean => {
  const inside = relative(folder, path);
  return inside === "" || (!inside.startsWith("..") && !isAbsolute(inside));
};

export async function envNames(data: unknown, context: EnvNamesContext): Promise<EnvNamesAnswer> {
  const checked = envNamesInputSchema.safeParse(data);
  if (!checked.success) throw new EnvNamesRefusal(`Invalid env-names input: ${checked.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")}`);
  const { project, file } = checked.data;
  if (!context.projectExists(project)) throw new EnvNamesRefusal(`Unknown project "${project}": it is in no mounted workspace`);

  const codebase = join(context.codebasesDir, project);
  let folder: string;
  try {
    folder = await realpath(codebase);
  } catch {
    throw new EnvNamesRefusal(`Project "${project}" has no codebase: codebases/${project} does not exist`);
  }
  const wanted = resolve(codebase, file);
  let real: string;
  try {
    real = await realpath(wanted);
  } catch {
    throw new EnvNamesRefusal(`The file ${file} does not exist in the codebase of ${project}`);
  }
  // Both the path as given and where it really leads must lie in the codebase, so a link out of it is refused.
  if (!isInside(resolve(codebase), wanted) || !isInside(folder, real)) throw new EnvNamesRefusal(`The file ${file} is outside the codebase of ${project}: env-names reads only files in codebases/${project}`);

  let text: string;
  try {
    text = await readFile(real, "utf-8");
  } catch {
    throw new EnvNamesRefusal(`The file ${file} cannot be read as a file`);
  }
  return { project, file, names: namesOf(text) };
}
