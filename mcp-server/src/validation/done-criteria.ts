import { extractScIds } from "../templates/spec.js";
import type { DoneWhenEntry } from "../templates/plan.js";

/**
 * Trace a new plan's Done When to its spec's success criteria.
 *
 * Every `meets` id must be a criterion the spec declares, and a plan under a spec that declares
 * criteria must meet at least one of them: a milestone may deliver only part of a spec, but not none
 * of what the operator said they would judge it by. A spec written before success criteria existed
 * declares none and imposes nothing. Returns field-level errors; empty means the trace holds.
 */
export function traceDoneWhen(specContent: string, specName: string, doneWhen: DoneWhenEntry[]): string[] {
  const specScIds = extractScIds(specContent);
  const errors = doneWhen.flatMap((entry, index) =>
    (entry.meets ?? [])
      .filter((id) => !specScIds.includes(id))
      .map((id) => `doneWhen.${index}.meets: "${id}" is not a success criterion of ${specName}`),
  );
  if (specScIds.length > 0 && !doneWhen.some((entry) => (entry.meets ?? []).length > 0)) {
    errors.push(
      `doneWhen: meets none of ${specName}'s success criteria; name at least one of ${specScIds.join(", ")} in an entry's meets`,
    );
  }
  return errors;
}
