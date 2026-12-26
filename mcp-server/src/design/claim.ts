/**
 * Binding rules and a token index for the design system a task is working to.
 *
 * Deliberately not the whole design system: this payload is paid on every claim of a UI task and
 * grows as the design system matures. Binding rules are the part an agent must not violate, and a
 * token index is enough to reach for the right name — the full values are one file read away.
 *
 * Failure modes split on whether anyone asked for a specific system. A project that declares none, or
 * whose design system has no snapshot, stays quiet: a project without UI must never be made to care,
 * and an incomplete design system is the contract check's business. An `override` that resolves to
 * nothing is the opposite case — someone named a system and it was not found, so falling back to the
 * project's own would check the work against the wrong thing while appearing to succeed.
 */
export async function loadDesignSystemForClaim(
  project: string,
  override?: string | null,
): Promise<any | null> {
  const { config } = await import("../config.js");
  const { join } = await import("node:path");
  const { readInstallText } = await import("../utils/plain-read.js");
  const { projectPath, fileExists, readMarkdown } = await import("../utils/files.js");
  const { parseDesignSystemDeclaration, checkPin } = await import("./resolve.js");
  const { locateDesignSystem } = await import("./locate.js");

  const declaration = parseDesignSystemDeclaration(
    await readMarkdown(projectPath(project, "project.md")).catch(() => ""),
  );
  const name = override ?? declaration?.designSystem;
  if (!name) return null;

  const { dir: systemDir, searched } = locateDesignSystem(config, name);
  if (!systemDir || !(await fileExists(join(systemDir, "tokens.json")))) {
    // Reported in the pin report's shape rather than a new one, so a reader meets one failure form.
    if (override) {
      return {
        name: override,
        status: "unresolved",
        message:
          `This task names design system "${override}", which has no tokens.json under ` +
          `${searched.map((folder) => `${folder}/`).join(", ")}. Nothing was checked against it. Fix the name, or ` +
          `remove the override to fall back to the project's own design system.`,
      };
    }
    return null;
  }

  try {
    const snapshot = JSON.parse(readInstallText(join(systemDir, "tokens.json")));
    const rulesPath = join(systemDir, "rules.md");
    const bindingRules = (await fileExists(rulesPath)) ? await readMarkdown(rulesPath) : undefined;

    return {
      name,
      version: snapshot.designSystem?.version,
      // A pin belongs to the project's declaration, so it is only meaningful for the project's own
      // system. An overridden one is not the thing the project pinned.
      ...(override && override !== declaration?.designSystem
        ? { overridesProject: declaration?.designSystem ?? null }
        : { pin: declaration ? checkPin(declaration, snapshot) : undefined }),
      tokenIndex: buildTokenIndex(snapshot.tokens ?? []),
      ...(bindingRules ? { bindingRules } : {}),
    };
  } catch {
    return null;
  }
}

/** Token names grouped by family, so the payload names what exists without carrying every value. */
function buildTokenIndex(tokens: { name: string; scope: string }[]): Record<string, string[]> {
  const index: Record<string, string[]> = {};
  for (const token of tokens) {
    if (token.scope !== "root") continue;
    const family = token.name.replace(/^--/, "").split("-")[0] ?? "other";
    (index[family] ??= []).push(token.name);
  }
  return index;
}
