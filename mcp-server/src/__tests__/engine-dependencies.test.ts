import { readFileSync } from "node:fs";
import { join } from "node:path";

/** The engine carries only what it uses: the browser driver lives in a workspace, not here. */

const mcpRoot = join(__dirname, "..", "..");

describe("the engine's dependencies", () => {
  it.each(["package.json", "package-lock.json"])("%s does not name the browser driver", (file) => {
    expect(readFileSync(join(mcpRoot, file), "utf-8")).not.toContain("playwright-core");
  });
});
