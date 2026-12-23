/**
 * The adherence scan as the workflow runs it: resolve what applies, then compare.
 *
 * Lives here rather than in `cli.ts` because `cli.ts` calls `main()` at module load and exports
 * nothing, so anything placed there cannot be tested at all. That is not an incidental detail — the
 * defect this module exists to close (a UI-work declaration that gated the claim payload and not the
 * scan) survived a whole milestone precisely because it sat in the one file no test could reach.
 *
 * `scanTokenAdherence` stays pure and reads nothing. This layer does the IO and decides what applies.
 */

import type { QualityFinding } from "../validation/quality-gate.js";

export interface FileContent {
  readonly path: string;
  readonly content: string;
}

/** Plan context, when the caller has it. Absent means no plan was named and nothing is resolved. */
export interface ScanContext {
  readonly milestone?: string;
  readonly task?: string;
}

export interface DesignScanResult {
  readonly findings: QualityFinding[];
  readonly designSystem?: string;
  readonly pin?: unknown;
  /** The resolved UI-work level, when plan context was supplied and the plan declared one. */
  readonly uiWork?: string;
  /**
   * Why the scan reported less than everything, in a sentence. Set when a declaration narrowed or
   * silenced the comparison, so a caller seeing no findings can tell "clean" from "not checked".
   */
  readonly note?: string;
}

/**
 * Run the adherence scan for whichever design system the project declares.
 *
 * Every failure mode here is quiet by design: no declaration, no design system directory, no token
 * snapshot. A project without UI must not be made to care, and an incomplete design system is the
 * contract check's business to report, not this one's.
 */
export async function scanDeclaredDesignSystem(
  project: string,
  fileContents: readonly FileContent[],
  context: ScanContext = {},
): Promise<DesignScanResult> {
  const { projectPath, fileExists, readMarkdown, resolvePlanRef } = await import("../utils/files.js");
  const { config } = await import("../config.js");
  const { join } = await import("node:path");
  const { readFile } = await import("node:fs/promises");
  const { parseDesignSystemDeclaration, checkPin } = await import("./resolve.js");
  const { resolveUiWork, resolveDesignSystemOverride } = await import("../tasks/plan-fields.js");
  const { scanTokenAdherence } = await import("./adherence.js");
  const { locateDesignSystem } = await import("./locate.js");
  const { parse } = await import("yaml");

  const declaration = parseDesignSystemDeclaration(
    await readMarkdown(projectPath(project, "project.md")),
  );

  // The UI-work level and the design-system override, resolved exactly as claim-task resolves them,
  // through the same functions. Absent milestone or task means no plan context was supplied, which is
  // every caller that predates this: both stay undefined and the scan behaves as it always has.
  const planRef = context.milestone ? await resolvePlanRef(project, context.milestone) : null;
  const planContent =
    planRef && context.task
      ? await readMarkdown(projectPath(project, "plans", planRef))
      : null;
  const uiWork =
    planContent && context.task ? resolveUiWork(planContent, context.task) ?? undefined : undefined;
  const override =
    planContent && context.task ? resolveDesignSystemOverride(planContent, context.task) : null;

  // The override wins over the project's declaration, so a plan checked against a partner's system is
  // checked against that one. A project declaring none is still supported when a plan names one.
  const systemName = override ?? declaration?.designSystem;
  if (!systemName) return { findings: [] };

  const systemDir = locateDesignSystem(config, systemName).dir;
  if (!systemDir || !(await fileExists(join(systemDir, "tokens.json")))) {
    // A named system that does not resolve is reported; a project's own that is merely incomplete is
    // the contract check's business and stays quiet, exactly as before.
    return override
      ? {
          findings: [],
          designSystem: override,
          ...(uiWork ? { uiWork } : {}),
          note:
            `This task names design system "${override}", which has no tokens.json. Nothing was ` +
            `checked against it.`,
        }
      : { findings: [] };
  }

  const snapshot = JSON.parse(await readFile(join(systemDir, "tokens.json"), "utf8"));
  const base = {
    designSystem: systemName,
    // A pin belongs to the project's declaration, so it is only meaningful when the system being
    // checked is the one the project pinned. An overridden system is not that.
    ...(declaration && !override ? { pin: checkPin(declaration, snapshot) } : {}),
    ...(uiWork ? { uiWork } : {}),
  };

  // A task that declares no UI work is not checked. This is the half of the declaration that shipped
  // missing: the level gated what claim-task surfaced and never gated whether findings fired, so
  // setting it to `none` withheld the design system while the findings kept coming.
  if (uiWork === "none") {
    return { ...base, findings: [], note: "Declared as no UI work, so adherence was not checked." };
  }

  // Exploratory work is held to the brand's fundamentals while the project's own conventions are
  // deliberately set aside. The subset is the design system's to declare, never the task's.
  if (uiWork === "explore") {
    const { resolveFundamentalFamilies } = await import("./contract.js");
    const { familiesInTokens } = await import("./adherence.js");
    const metadataPath = join(systemDir, "design-system.yaml");
    const metadata = (await fileExists(metadataPath))
      ? (parse(await readFile(metadataPath, "utf8")) ?? null)
      : null;
    const fundamentals = resolveFundamentalFamilies(metadata, familiesInTokens(snapshot.tokens));

    // Silence here would read as a pass, and a pass is exactly what it is not.
    if (fundamentals.unpopulatedReason) {
      return { ...base, findings: [], note: fundamentals.unpopulatedReason };
    }

    const unknown = fundamentals.unknownFamilies?.length
      ? ` Declared but matching no token, so not checked: ${fundamentals.unknownFamilies.join(", ")}.`
      : "";
    return {
      ...base,
      findings: scanTokenAdherence(fileContents, snapshot.tokens, {
        families: fundamentals.families,
      }),
      note:
        `Exploratory UI work: checked against the design system's fundamental families only ` +
        `(${fundamentals.families.join(", ")}).${unknown}`,
    };
  }

  return { ...base, findings: scanTokenAdherence(fileContents, snapshot.tokens) };
}
