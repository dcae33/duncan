import type { CoreDeps } from "./commands/core.js";
import type { HandedPage } from "./dashboard/server.js";
import type { scanDeclaredDesignSystem } from "./design/scan.js";
import type { readLastReviewRecord } from "./review/record.js";
import type { SandboxStatusOf } from "./setup/status.js";
import type { ReaderComparisonOptions } from "./tasks/waiting.js";

/** Whether the engine that runs holds a part, with what that part uses. */
export type HasPart = (part: string) => boolean;

export interface HandedIn {
  core: Pick<CoreDeps, "designSystemForClaim" | "compareReader" | "snapshotMetrics">;
  sandboxStatus?: SandboxStatusOf;
  /** What the upgrade tells of the description of the host's service that is in place. */
  service?: (rootDir: string, engineDir: string) => Promise<string | undefined>;
  /** The pages the parts bring along to the console. */
  pages: HandedPage[];
  /** What the quality gate asks: how a change keeps to the design system its project or its task names. */
  scanDesignSystem?: typeof scanDeclaredDesignSystem;
  /** What the build of a release asks: the last review on record of a project. */
  lastReview?: typeof readLastReviewRecord;
}

/** What a lower layer asks and only a higher one can answer, for whoever starts a command to hand in. Each part is loaded when it is asked. */
export function handedIn(has: HasPart = () => true): HandedIn {
  return {
    core: {
      ...(has("design") ? { designSystemForClaim: async (project: string, override: string | null) => (await import("./design/claim.js")).loadDesignSystemForClaim(project, override) } : {}),
      ...(has("metrics")
        ? {
            compareReader: async (request: ReaderComparisonOptions) => (await import("./metrics/capture.js")).compareReaderWithBuilders(request),
            snapshotMetrics: async () => (await import("./metrics/capture.js")).snapshotOnComplete(),
          }
        : {}),
    },
    ...(has("models") ? { sandboxStatus: async (rootDir: string, environment: NodeJS.ProcessEnv) => (await import("./models/status.js")).sandboxStatus(rootDir, environment) } : {}),
    ...(has("host") ? { service: async (rootDir: string, engineDir: string) => (await import("./host/service.js")).serviceFinding({ rootDir, engineDir, environment: process.env }) } : {}),
    pages: has("benchmark") ? [{ path: "/benchmarks", draw: async (pathname: string) => (await import("./benchmark/console-view.js")).drawBenchmarkPage(pathname) }] : [],
    ...(has("design") ? { scanDesignSystem: async (...asked: Parameters<typeof scanDeclaredDesignSystem>) => (await import("./design/scan.js")).scanDeclaredDesignSystem(...asked) } : {}),
    ...(has("review") ? { lastReview: async (...asked: Parameters<typeof readLastReviewRecord>) => (await import("./review/record.js")).readLastReviewRecord(...asked) } : {}),
  };
}
