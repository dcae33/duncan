import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml, stringify } from "yaml";
import { z } from "zod";
import { ruleOf, standsToday, type GroupRule, type MoveGroup } from "./move-group.js";

/**
 * The report of a group kept or taken back, in the workspace's reports: the record of the person's
 * answer. Its head says which rules of the plan are moved already and which files they touched, so the
 * check of the rest of the plan and the taking back read it and nothing else is kept beside it.
 */

export const REPORTS = "reports";

const keptRuleSchema = z.object({
  file: z.string(),
  origin: z.enum(["core", "reminder", "statement"]),
  line: z.string(),
  /** Where it stood, in words. */
  stood: z.string(),
  /** The records it became; none for one that stays or goes. */
  records: z.array(z.string()),
  /** The rules that hold it in its place, for one that went since they say the same. */
  "held-by": z.array(z.string()).optional(),
  /** Why the person let it go, with nothing in its place. */
  "let-go": z.string().optional(),
});
const keptSchema = z.object({ move: z.literal("kept"), group: z.string(), day: z.string(), files: z.array(z.string()), rules: z.array(keptRuleSchema) });
const backSchema = z.object({ move: z.literal("taken-back"), group: z.string(), day: z.string(), report: z.string() });

export type KeptRule = z.infer<typeof keptRuleSchema>;
export interface KeptGroup extends z.infer<typeof keptSchema> {
  /** The report's own file, from the workspace's folder. */
  report: string;
}

/** The rules of a workspace that hold today, counted by what holds them. */
export interface InForce {
  core: number;
  reminders: number;
  always: number;
  moment: number;
  checked: number;
}
export const allOf = (count: InForce): number => Object.values(count).reduce((sum, each) => sum + each, 0);

/** The groups kept in a workspace and not taken back since, in the order of their reports. */
export function keptGroups(folder: string): KeptGroup[] {
  let names: string[];
  try {
    names = readdirSync(join(folder, REPORTS)).filter((name) => /-rules-move-.*\.md$/.test(name)).sort();
  } catch {
    return [];
  }
  const kept: KeptGroup[] = [];
  const back = new Set<string>();
  for (const name of names) {
    let head: unknown;
    try {
      head = parseYaml(/^---\n([\s\S]*?)\n---/.exec(readFileSync(join(folder, REPORTS, name), "utf-8"))?.[1] ?? "");
    } catch {
      continue;
    }
    const taken = backSchema.safeParse(head);
    if (taken.success) back.add(taken.data.report);
    const read = keptSchema.safeParse(head);
    if (read.success) kept.push({ ...read.data, report: join(REPORTS, name) });
  }
  return kept.filter(({ report }) => !back.has(report));
}

/** The first free name for a report of this day. */
export function reportFile(folder: string, day: string, what: string): string {
  let names: string[] = [];
  try {
    names = readdirSync(join(folder, REPORTS));
  } catch {
    // No report was written here yet.
  }
  const base = `${day}-rules-move-${what}`;
  for (let number = 1; ; number += 1) {
    const name = `${base}${number === 1 ? "" : `-${number}`}.md`;
    if (!names.includes(name)) return join(REPORTS, name);
  }
}

const headed = (head: Record<string, unknown>, body: string[]): string => `---\n${stringify(head, { lineWidth: 0 })}---\n\n${body.join("\n")}\n`;

const COUNTED: Record<keyof InForce, string> = { core: "Core rules", reminders: "Reminders of memory files", always: "Records always present", moment: "Records said when they apply", checked: "Records checked by code" };

const countTable = (before: InForce, after: InForce): string[] => [
  "| Rules in force in this workspace | Before | After |",
  "|---|---|---|",
  ...(Object.keys(COUNTED) as (keyof InForce)[]).map((each) => `| ${COUNTED[each]} | ${before[each]} | ${after[each]} |`),
  `| All | ${allOf(before)} | ${allOf(after)} |`,
];

/** Why the two counts differ, where they do. */
function whyOther(rules: GroupRule[]): string {
  const parts = rules.reduce((sum, { records = [] }) => sum + Math.max(0, records.length - 1), 0);
  const notes = rules.filter(({ origin, records }) => origin === "statement" && records !== undefined).length;
  const [twice, letGo] = (["same", "gone"] as const).map((field) => rules.filter((rule) => rule.origin !== "statement" && rule[field] !== undefined).length);
  const why = [
    ...(parts === 0 ? [] : [`${parts} more since a rule was parted into several`]),
    ...(notes === 0 ? [] : [`${notes} more since a line that no session was given is a rule now`]),
    ...(twice === 0 ? [] : [`${twice} fewer since another rule says the same`]),
    ...(letGo === 0 ? [] : [`${letGo} fewer since you let ${letGo === 1 ? "it" : "them"} go`]),
  ];
  return why.length === 0 ? "The two counts are equal." : `The difference: ${why.join("; ")}.`;
}

function wentTo({ records = [], stays, same, gone }: GroupRule): string {
  if (stays !== undefined) return `stays: ${stays}`;
  if (same !== undefined) return `gone, held by: ${same.words.replace(/\n/g, " ")}`;
  if (gone !== undefined) return `let go, held by nothing: ${gone}`;
  return records.map(ruleOf).map(({ name, level, rule }) => `${name} (${level}): ${rule}`).join("; ");
}

/** The report of a group that is kept. */
export function keptReport({ workspace, group, rules }: MoveGroup, files: string[], day: string, before: InForce, after: InForce): string {
  const head = {
    move: "kept",
    group,
    day,
    files,
    rules: rules.map((rule): KeptRule => ({
      file: rule.file,
      origin: rule.origin,
      line: rule.line,
      stood: standsToday(rule),
      records: (rule.records ?? []).map((text) => ruleOf(text).name),
      ...(rule.same === undefined ? {} : { "held-by": rule.same.records }),
      ...(rule.gone === undefined ? {} : { "let-go": rule.gone }),
    })),
  };
  return headed(head, [
    `# Rules moved: the group ${group} of the workspace ${workspace}, ${day}`,
    "",
    `Kept on the person's yes to the whole text of the group. ${rules.length} of the rules of before were in it.`,
    "",
    ...countTable(before, after),
    "",
    whyOther(rules),
    "",
    "## Where each went",
    "",
    ...rules.flatMap((rule, index) => [`${index + 1}. ${rule.line}`, `   - stood as: ${standsToday(rule)}`, `   - now: ${wentTo(rule)}`]),
    "",
    OLDER_ENGINE,
  ]);
}

export const OLDER_ENGINE = "An engine before 1.0.16 reads no record, so there these rules would hold nothing: take each group back with rules-move-back before the install goes back to an older engine.";

/** The report of a group that is taken back. */
export function backReport(workspace: string, { group, report, rules }: KeptGroup, day: string, before: InForce, after: InForce): string {
  return headed({ move: "taken-back", group, day, report }, [
    `# Rules taken back: the group ${group} of the workspace ${workspace}, ${day}`,
    "",
    `Taken back on the person's yes. It was kept with the report ${report}; its files are again as they were before it.`,
    "",
    ...countTable(before, after),
    "",
    "## Where each stands again",
    "",
    ...rules.map(({ line, stood }, index) => `${index + 1}. ${line}\n   - ${stood}`),
  ]);
}
