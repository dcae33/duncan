import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * The one way a test gets the checkout's own built command. A build older than the source it came
 * from makes tests fail in places that look like product faults, so the way in names the stale build
 * and the build command instead.
 */

const mcpRoot = join(__dirname, "..", "..", "..");
const builtCliPath = join(mcpRoot, "dist", "cli.js");

/** The newest change time of a source file of the build, which leaves out the tests the build does not carry. */
function newestSourceTime(folder: string): number {
  let newest = 0;
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (entry.name === "__tests__") continue;
    const path = join(folder, entry.name);
    if (entry.isDirectory()) newest = Math.max(newest, newestSourceTime(path));
    else if (entry.name.endsWith(".ts")) newest = Math.max(newest, statSync(path).mtimeMs);
  }
  return newest;
}

/** Throws one error, whose first line names the stale or missing build and the build command, unless the built file is not older than every source file. */
export function assertBuildFresh(sourceFolder: string, builtFile: string): void {
  if (!existsSync(builtFile)) throw new Error(`The build is missing: ${builtFile} does not exist. Run npm run build in ${mcpRoot}.`);
  const newest = newestSourceTime(sourceFolder);
  if (newest > statSync(builtFile).mtimeMs) throw new Error(`The build is stale: a source file in ${sourceFolder} changed after ${builtFile} was built. Run npm run build in ${mcpRoot}.`);
}

/** Whether a build exists, for a test that skips without one; it says nothing of its age. */
export function hasBuiltCommand(): boolean {
  return existsSync(builtCliPath);
}

let checked = false;

/** The built command of the checkout, after the freshness check; the check runs once for a test file. */
export function builtCommand(): string {
  if (!checked) {
    assertBuildFresh(join(mcpRoot, "src"), builtCliPath);
    checked = true;
  }
  return builtCliPath;
}
