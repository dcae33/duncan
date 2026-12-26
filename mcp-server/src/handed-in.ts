import type { CoreDeps } from "./commands/core.js";
import type { HandedPage } from "./dashboard/server.js";
import type { scanDeclaredDesignSystem } from "./design/scan.js";
import type { readLastSessionReview } from "./review/record.js";
import type { SandboxStatusOf } from "./setup/status.js";
import type { ReaderComparisonOptions, ReviewAnswerInput, WaitingPage } from "./tasks/waiting.js";

/** Whether the engine that runs holds a part, with what that part uses. */
export type HasPart = (part: string) => boolean;

export interface HandedIn {
  core: Pick<CoreDeps, "designSystemForClaim" | "compareReader" | "snapshotMetrics" | "reviewOfPlan" | "keepReviewAnswer">;
  sandboxStatus?: SandboxStatusOf;
  /** What the upgrade tells of the description of the host's service that is in place. */
  service?: (rootDir: string, engineDir: string) => Promise<string | undefined>;
  /** The pages the parts bring along to the console. */
  pages: HandedPage[];
  /** What the quality gate asks: how a change keeps to the design system its project or its task names. */
  scanDesignSystem?: typeof scanDeclaredDesignSystem;
  /** What the build of a release asks: the last review on record of a project. */
  lastReview?: typeof readLastSessionReview;
  /** What the start of a session asks: the pages of reviews that wait for the person, without the reviewer's title, since an agent reads the list. */
  waitingPages?: (rootDir: string, project?: string) => Promise<Omit<WaitingPage, "title">[]>;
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
      ...(has("review")
        ? {
            reviewOfPlan: async (rootDir: string, project: string, milestone: string, planFile: string | null) => (await import("./review/reply.js")).reviewOfPlan(rootDir, project, milestone, planFile),
            keepReviewAnswer: async (input: ReviewAnswerInput, rootDir: string) => (await import("./review/reply.js")).keepReply(input, rootDir),
          }
        : {}),
    },
    ...(has("models") ? { sandboxStatus: async (rootDir: string, environment: NodeJS.ProcessEnv) => (await import("./models/status.js")).sandboxStatus(rootDir, environment) } : {}),
    ...(has("host") ? { service: async (rootDir: string, engineDir: string) => (await import("./host/service.js")).serviceFinding({ rootDir, engineDir, environment: process.env }) } : {}),
    pages: [
      ...(has("benchmark") ? [{ path: "/benchmarks", draw: async (pathname: string) => (await import("./benchmark/console-view.js")).drawBenchmarkPage(pathname) }] : []),
      ...(has("review") ? [{ path: "/reviews", draw: async (pathname: string) => (await import("./review/page-html.js")).drawReviewPage(pathname) }] : []),
    ],
    ...(has("design") ? { scanDesignSystem: async (...asked: Parameters<typeof scanDeclaredDesignSystem>) => (await import("./design/scan.js")).scanDeclaredDesignSystem(...asked) } : {}),
    ...(has("review") ? { lastReview: async (...asked: Parameters<typeof readLastSessionReview>) => (await import("./review/record.js")).readLastSessionReview(...asked) } : {}),
    ...(has("review") ? { waitingPages: async (rootDir: string, project?: string) => (await (await import("./review/waiting.js")).waitingPages(rootDir, project)).map(({ title, ...page }) => page) } : {}),
  };
}
