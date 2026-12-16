import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Whether any rule file could speak of a file that is read, looked at before anything else is loaded,
 * so that a read nothing speaks of costs only the start of node. It may say yes wrongly, never no
 * wrongly: every place a rule file can be is looked in, and any whose head names reads counts. A file
 * without a head is no rule the loader takes.
 */
export function anyRuleOnReads(rootDir: string, engineDir: string, domain = "it"): boolean {
  const folders = new Set([join(engineDir, "domains", domain, "rules"), join(rootDir, "assistant", "memory", "rules")]);
  try {
    const instance = readFileSync(join(rootDir, "instance.yaml"), "utf-8");
    for (const match of instance.matchAll(/path:\s*["']?([^"'\n#]+)/g)) folders.add(join(rootDir, match[1].trim(), "memory", "rules"));
  } catch {
    // A root without an instance has only the legacy folder.
  }
  try {
    for (const workspace of readdirSync(join(rootDir, "workspaces"))) folders.add(join(rootDir, "workspaces", workspace, "memory", "rules"));
  } catch {
    // No workspaces folder.
  }
  for (const folder of folders) {
    let names: string[];
    try {
      names = readdirSync(folder).filter((name) => name.endsWith(".md"));
    } catch {
      continue;
    }
    for (const name of names) {
      try {
        const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(readFileSync(join(folder, name), "utf-8"));
        if (head !== null && /\breads\b/.test(head[1])) return true;
      } catch {
        return true;
      }
    }
  }
  return false;
}
