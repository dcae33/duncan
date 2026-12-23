import { join } from "node:path";

/** Where the registry of frontends lies. The annotate mode reads it, and the report of the folders and the migration name it. */

/** Where the registry lived, relative to a domain's directory: inside the engine tree, so it is only read while the new home is absent. */
export const LAUNCH_REGISTRY_FILE = join(".personal", "launch-registry.yaml");

/** The registry's old home. */
export function launchRegistryPath(rootDir: string, domain: string): string {
  return join(rootDir, "domains", domain, LAUNCH_REGISTRY_FILE);
}

/** The registry's home: machine data under assistant/ at the root. */
export const LAUNCH_REGISTRY_HOME = join("assistant", "launch-registry.yaml");
