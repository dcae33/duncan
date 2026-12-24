/**
 * What a path says of the risk of touching it: the shape of stored data, or a risky boundary. The review
 * of a plan reads it for the posture, and a task's close for the second run of its proof. It imports
 * nothing, so that both can.
 */

/** The two lists of paths, matched on the folders and on the name without its last ending, so auth.config.ts is no sign. */
const DATA_SHAPE_FOLDERS = new Set(["migration", "migrations", "schema", "schemas"]);
const DATA_SHAPE_NAMES = new Set(["schema", "schemas"]);
const DATA_SHAPE_FILE = /(\.(sql|prisma|proto|graphql)$)|(^(openapi|swagger))/;
const BOUNDARY_WORDS = new Set(["auth", "secret", "secrets", "credential", "credentials", "permission", "permissions", "guard", "guards", "release", "releases"]);
const BOUNDARY_FOLDERS = new Set([...BOUNDARY_WORDS, "deploy", "infra", "terraform", "k8s"]);
const BOUNDARY_FILE = /^(\.env|dockerfile)/;
/** A test or a document is never a sign, in whatever folder it stands. */
const NEVER_A_SIGN_FOLDERS = new Set(["test", "tests", "__tests__"]);
const NEVER_A_SIGN_FILE = /(\.(test|spec)\.[^.]+$)|(\.(md|mdx|txt)$)/;

export function signOfPath(path: string): "data-shape" | "boundary" | null {
  const parts = path.toLowerCase().split("/").filter((part) => part !== "");
  const name = parts.pop() ?? "";
  const lastEnding = name.lastIndexOf(".");
  const stem = lastEnding > 0 ? name.slice(0, lastEnding) : name;
  if (parts.some((folder) => NEVER_A_SIGN_FOLDERS.has(folder)) || NEVER_A_SIGN_FILE.test(name)) return null;
  if (parts.some((folder) => DATA_SHAPE_FOLDERS.has(folder)) || DATA_SHAPE_NAMES.has(stem) || DATA_SHAPE_FILE.test(name)) return "data-shape";
  const inWorkflows = parts.some((folder, index) => folder === ".github" && parts[index + 1] === "workflows");
  if (inWorkflows || parts.some((folder) => BOUNDARY_FOLDERS.has(folder)) || BOUNDARY_WORDS.has(stem) || /(^|[-_.])guards?($|[-_.])/.test(stem) || BOUNDARY_FILE.test(name)) return "boundary";
  return null;
}
