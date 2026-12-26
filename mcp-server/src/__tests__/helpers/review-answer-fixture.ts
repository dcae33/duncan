import { legacyInstance } from "../../workspaces/instance";
import { handedIn } from "../../handed-in";
import { keep } from "../../rules/keep";
import { saveReviewAnswer } from "../../review/reply";
import { recordStem, reviewsFolder } from "../../review/record";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { answered, type Install } from "./review-marks-fixture";

/** What a person's answer to a page needs beside the small install: the saving, the yes and the names of the pages. */

export const engineDir = join(__dirname, "..", "..", "..", "..");

export const places = (install: Install) => ({ rootDir: install.root, engineDir, instance: legacyInstance(install.root, "it", join(install.root, "domains", "it", "projects")) });

export const pages = (install: Install): string[] => readdirSync(reviewsFolder(install.root, "demo")).filter((name) => name.endsWith(".json")).sort().map(recordStem);

export const lastPage = (install: Install): string => pages(install).at(-1) as string;

export const save = (install: Install, extra: Record<string, unknown> = {}) => saveReviewAnswer({ project: "demo", review: lastPage(install), answer: "approve", ...extra }, places(install));

/** The yes as keep takes it, from the command line the saving answers. */
export const yesOf = (line: string): { name: string; mark: string; approved: boolean } => JSON.parse(/'(.*)'$/.exec(line)?.[1].replace(/'\\''/g, "'") ?? "{}");

export const yes = async (install: Install, line: string): Promise<any> => ((await keep(yesOf(line), places(install), handedIn().core)) as { result: any }).result;

export const answerPage = async (install: Install, extra: Record<string, unknown> = {}): Promise<any> => yes(install, (await save(install, extra)).keep);

export const sendBack = { answer: "send-back", for: "fault", words: "The value must stay the letter." };

/** A reviewer whose part 2 must be closed, with the finding that says why. */
export const goesBack = (install: Install): void => {
  install.answer = (request) =>
    answered(request, {
      findings: [{ kind: "defect", certainty: "shown", file: "src/a.js", line: 1, wrong: "The export is another string.", case: "A caller compares it.", part: 2, weight: "must-close" }],
      parts: [1, 2, 3, 4, 5].map((part) => ({ part, mark: part === 2 ? "must-close" : "good", evidence: [{ file: "src/a.js", line: 1, text: 'module.exports = "changed";' }] })),
    });
};
