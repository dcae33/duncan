import { resolve } from "node:path";

/** The denials that keep a file from being read, in the forms of the vendor's command line: by its file tools and in its shell. */
export const readDenials = (path: string): string[] => [`Read(/${resolve(path)})`, `Bash(*${resolve(path)}*)`];

/** The file that, until 1.0.14, let a person run sessions outside the sandbox; it is no longer read, only named to the person who still has it. */
export const SANDBOX_SETTING_FILE = "session-sandbox.yaml";

/** The permission rules that guarded the old file until 1.0.14, which the generated settings of an install now lose. */
export const SANDBOX_SETTING_DENIALS: readonly string[] = [`Edit(**/${SANDBOX_SETTING_FILE})`, `Write(**/${SANDBOX_SETTING_FILE})`, `Bash(*${SANDBOX_SETTING_FILE}*)`];
