import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

interface LegacyCheckResult {
  hasLegacy: boolean;
  legacyFiles: string[];
}

/**
 * Legacy plans used XML plan-structure elements (e.g. `<task>`, `<phase>`,
 * `<plan>`, `<milestone>`, `<step>`). Detect that format *positively* — a
 * file is legacy only if it actually contains those markers.
 *
 * The current YAML format uses `- task:` (not the XML `<task>`), so this does
 * not match current plans. Crucially, a file with neither marker (e.g. a
 * planning-notes or context document that happens to live in plans/) is NOT a
 * plan and is left alone — positive detection avoids that false positive.
 *
 * Markers inside Markdown code (fenced ```blocks``` or inline `spans`) are
 * documentation, not structure — a current plan that merely *mentions* the
 * legacy markers (e.g. describing this very gate) must not be flagged. We strip
 * code before testing so only structural XML in real prose counts.
 */
const LEGACY_FORMAT_MARKER = /<(plan|phase|task|step|milestone)[\s>/]/i;

/** Remove fenced code blocks and inline code spans so their contents don't match. */
function stripMarkdownCode(content: string): string {
  return content.replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");
}

/**
 * Scans plan files in the given directory for the legacy XML format.
 * Returns only files that positively match legacy plan-structure markers.
 */
export async function checkForLegacyPlans(plansDir: string): Promise<LegacyCheckResult> {
  const legacyFiles: string[] = [];

  let entries: string[];
  try {
    entries = await readdir(plansDir);
  } catch {
    return { hasLegacy: false, legacyFiles: [] };
  }

  const planFiles = entries.filter(
    (file) => file.endsWith(".md") || file.endsWith(".yaml") || file.endsWith(".yml")
  );

  for (const file of planFiles) {
    try {
      const content = await readFile(join(plansDir, file), "utf-8");
      if (LEGACY_FORMAT_MARKER.test(stripMarkdownCode(content))) {
        legacyFiles.push(file);
      }
    } catch {
      // Skip unreadable files.
    }
  }

  return { hasLegacy: legacyFiles.length > 0, legacyFiles };
}
