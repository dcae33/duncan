import { open, readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";

/**
 * The personal-data scan: before anything ships, check a tree for the operator's names, addresses,
 * organisation domains, hostnames, project names and home paths (a deny-list kept as instance data)
 * and for secrets (private key blocks, token-shaped strings, password assignments).
 *
 * Read-only. Each finding is a file, a line and the name of the pattern that matched. The matched text
 * is never part of a finding: a secret must not be repeated into a log, and an identifier repeated
 * into a log is the leak the scan exists to prevent. The deny-list itself is instance data and never
 * ships; it is read from the scanning instance, not from the tree being scanned.
 */

export const DENY_LIST_FILE = ".ai/deny-list.yaml";

export class ScanError extends Error {}

export interface DenyPattern {
  name: string;
  pattern: string;
  /** Default false: a deny-list is usually looking for a name however it is capitalised. */
  caseSensitive: boolean;
  /** Default false. True requires a non-word character (or the line edge) on both sides. */
  wholeWord: boolean;
  /** Files, relative to the scanned root, whose text this pattern is not applied to. Absent: everywhere. */
  allowIn?: string[];
}

export interface DenyList {
  patterns: DenyPattern[];
}

const denyListSchema = z.strictObject({
  version: z.literal(1),
  patterns: z.array(
    z.strictObject({
      name: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "must be lowercase letters, digits and hyphens"),
      pattern: z.string().min(1),
      caseSensitive: z.boolean().optional(),
      wholeWord: z.boolean().optional(),
      allowIn: z.array(z.string().min(1)).min(1).optional(),
    }),
  ),
});

function issueLines(error: z.ZodError): string[] {
  return error.issues.map((issue) => `${issue.path.length > 0 ? `${issue.path.join(".")}: ` : ""}${issue.message}`);
}

/** Parse and validate deny-list text. Pattern names are unique, since findings are reported by name. */
export function parseDenyList(text: string, source: string = DENY_LIST_FILE): DenyList {
  let data: unknown;
  try {
    data = parseYaml(text);
  } catch (error) {
    throw new ScanError(`${source} is not valid YAML: ${(error as Error).message.split("\n")[0]}`);
  }
  const checked = denyListSchema.safeParse(data);
  if (!checked.success) throw new ScanError(`Invalid ${source}: ${issueLines(checked.error).join("; ")}`);
  const names = new Set<string>();
  for (const entry of checked.data.patterns) {
    if (names.has(entry.name)) throw new ScanError(`Invalid ${source}: pattern name "${entry.name}" is used twice`);
    names.add(entry.name);
  }
  return {
    patterns: checked.data.patterns.map((entry) => ({
      name: entry.name,
      pattern: entry.pattern,
      caseSensitive: entry.caseSensitive ?? false,
      wholeWord: entry.wholeWord ?? false,
      ...(entry.allowIn === undefined ? {} : { allowIn: entry.allowIn }),
    })),
  };
}

/** Read the deny-list of the instance at `instanceRoot`. A missing file is an error: an empty scan would pass everything. */
export async function loadDenyList(instanceRoot: string): Promise<DenyList> {
  let text: string;
  try {
    text = await readFile(join(instanceRoot, DENY_LIST_FILE), "utf-8");
  } catch {
    throw new ScanError(`${DENY_LIST_FILE} not found under ${instanceRoot}: the scan has no identifiers to look for. Write it first (format in mcp-server/TOOLS.md, scan-personal).`);
  }
  return parseDenyList(text);
}

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

export type FindingKind = "deny-list" | "secret";

export interface ScanRule {
  name: string;
  kind: FindingKind;
  regexp: RegExp;
  /** A match for which this returns false is not reported (placeholders, references). */
  accept?: (match: RegExpExecArray) => boolean;
}

const WORD = "A-Za-z0-9_";

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function denyRule(entry: DenyPattern): ScanRule {
  const body = escapeRegExp(entry.pattern);
  const source = entry.wholeWord ? `(?<![${WORD}])${body}(?![${WORD}])` : body;
  return { name: entry.name, kind: "deny-list", regexp: new RegExp(source, entry.caseSensitive ? "g" : "gi") };
}

/** Values that stand for a secret rather than being one. */
const PLACEHOLDER = /^(?:\*+|x{3,}|\.{3,}|changeme|change-me|example|your[-_ ]|placeholder|redacted|dummy|secret$|password$|<|\{|\$|%|process\.|env\.|null$|undefined$|true$|false$)/i;

/**
 * The built-in checks. Token prefixes are the typical provider ones; the lengths are the providers'
 * own, so a prose mention of a prefix does not match. The password rule wants an assignment with a
 * literal value, not a field name or a placeholder.
 */
export const SECRET_RULES: ScanRule[] = [
  { name: "secret-private-key", kind: "secret", regexp: /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY(?: BLOCK)?-----/g },
  {
    name: "secret-token",
    kind: "secret",
    regexp: new RegExp(
      [
        "\\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{24,}",
        "\\bgh[pousr]_[A-Za-z0-9]{36,}",
        "\\bgithub_pat_[A-Za-z0-9_]{22,}",
        "\\bglpat-[A-Za-z0-9_-]{20,}",
        "\\bxox[abprs]-[A-Za-z0-9-]{10,}",
        "\\bAKIA[0-9A-Z]{16}\\b",
        "\\bAIza[0-9A-Za-z_-]{35}",
        "\\bnpm_[A-Za-z0-9]{36}",
        "\\beyJ[A-Za-z0-9_-]{10,}\\.eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}",
      ].join("|"),
      "g",
    ),
  },
  {
    name: "secret-password-assignment",
    kind: "secret",
    // The word, then = or :, then a quoted value (4+ characters) or an unquoted one (8+); the value is group 1, 2 or 3.
    regexp: /(?<![A-Za-z0-9])(?:password|passwd|pwd)["']?\s*[:=]\s*(?:"([^"\s]{4,})"|'([^'\s]{4,})'|([^\s"'`,;)}\]]{8,}))/gi,
    accept: (match) => {
      const value = match[1] ?? match[2] ?? match[3] ?? "";
      if (PLACEHOLDER.test(value)) return false;
      // An unquoted value must look like a credential, not a word or an expression.
      if (match[3] !== undefined && !(/[A-Za-z]/.test(value) && /[0-9]/.test(value))) return false;
      return true;
    },
  },
];

export interface Finding {
  file: string;
  /** 1-based; 0 when the pattern matched the file's path rather than its content. */
  line: number;
  /** 1-based column of the match; 0 for a path. */
  column: number;
  pattern: string;
  kind: FindingKind;
}

/** Find matches on one line. A pattern is reported once per line however often it matches. */
function scanLine(file: string, lineNumber: number, line: string, rules: ScanRule[], findings: Finding[]): void {
  for (const rule of rules) {
    rule.regexp.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = rule.regexp.exec(line)) !== null) {
      if (match[0].length === 0) {
        rule.regexp.lastIndex += 1;
        continue;
      }
      if (rule.accept === undefined || rule.accept(match)) {
        findings.push({ file, line: lineNumber, column: match.index + 1, pattern: rule.name, kind: rule.kind });
        break;
      }
    }
  }
}

/** The rules a scan applies: the deny-list's patterns, then the built-in secret checks. */
export function buildRules(denyList: DenyList): ScanRule[] {
  return [...denyList.patterns.map(denyRule), ...SECRET_RULES];
}

/** Scan one file's path and text. Pure; the tree scan reads the files. Rules named in `allowedInText` are applied to the path only. */
export function scanText(file: string, text: string, rules: ScanRule[], allowedInText: ReadonlySet<string> = new Set()): Finding[] {
  const findings: Finding[] = [];
  // The path is scanned with the deny-list only: a secret-shaped file name is not a secret.
  const pathFindings: Finding[] = [];
  scanLine(file, 0, file, rules.filter((rule) => rule.kind === "deny-list"), pathFindings);
  findings.push(...pathFindings.map((finding) => ({ ...finding, column: 0 })));
  const lines = text.split(/\r?\n/);
  // Only a deny-list pattern can be let off: one that shares a secret check's name must not switch the check off.
  const textRules = rules.filter((rule) => !(rule.kind === "deny-list" && allowedInText.has(rule.name)));
  for (let index = 0; index < lines.length; index++) scanLine(file, index + 1, lines[index], textRules, findings);
  return findings;
}

// ---------------------------------------------------------------------------
// Tree
// ---------------------------------------------------------------------------

/** Folders never scanned: git's own data, installed packages and build output. */
const SKIPPED_DIRECTORIES = new Set([".git", "node_modules", "dist"]);

/** The licence and notice files at the scan root name their owner by design: the deny-list skips their text, the secret checks do not. */
const OWNER_FILES = new Set(["LICENSE", "NOTICE"]);

/** Files over this size are skipped and counted; none of the product's text files come near it. */
const MAX_BYTES = 8 * 1024 * 1024;

async function walk(root: string, relative = ""): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(join(root, relative), { withFileTypes: true })) {
    if (SKIPPED_DIRECTORIES.has(entry.name)) continue;
    const path = relative === "" ? entry.name : `${relative}/${entry.name}`;
    if (entry.isDirectory()) found.push(...(await walk(root, path)));
    else if (entry.isFile()) found.push(path);
  }
  return found.sort();
}

/** A file is binary when its first 8000 bytes hold a NUL. */
async function looksBinary(path: string): Promise<boolean> {
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.alloc(8000);
    const { bytesRead } = await handle.read(buffer, 0, 8000, 0);
    return buffer.subarray(0, bytesRead).includes(0);
  } finally {
    await handle.close();
  }
}

export interface ScanOptions {
  root: string;
  denyList: DenyList;
  /** Scan exactly these repository-relative files instead of walking the root. */
  files?: string[];
}

export interface ScanReport {
  root: string;
  filesScanned: number;
  skipped: { binary: number; large: number };
  findings: Finding[];
  /** Finding count per pattern name. */
  byPattern: Record<string, number>;
  ok: boolean;
  /** One line: how many files, how many findings, in how many patterns. */
  summary: string;
}

export function summarize(filesScanned: number, findings: Finding[]): string {
  const patterns = new Set(findings.map((finding) => finding.pattern)).size;
  const files = new Set(findings.map((finding) => finding.file)).size;
  return findings.length === 0
    ? `scan-personal: ${filesScanned} files scanned, 0 findings`
    : `scan-personal: ${filesScanned} files scanned, ${findings.length} findings in ${files} files across ${patterns} patterns`;
}

export async function scanTree(options: ScanOptions): Promise<ScanReport> {
  let rootStats;
  try {
    rootStats = await stat(options.root);
  } catch {
    throw new ScanError(`Scan root not found: ${options.root}`);
  }
  if (!rootStats.isDirectory()) throw new ScanError(`Scan root is not a directory: ${options.root}`);

  const rules = buildRules(options.denyList);
  const files = options.files ?? (await walk(options.root));
  const findings: Finding[] = [];
  const skipped = { binary: 0, large: 0 };
  let filesScanned = 0;
  for (const file of files) {
    // The deny-list is instance data and never ships, so finding it in a scanned tree is a finding.
    // Its content is not read: it is the one file that is made of the identifiers.
    if (file === DENY_LIST_FILE) {
      findings.push({ file, line: 0, column: 0, pattern: "deny-list-file", kind: "deny-list" });
      continue;
    }
    const absolute = join(options.root, file);
    let size: number;
    try {
      size = (await stat(absolute)).size;
    } catch {
      continue;
    }
    if (size > MAX_BYTES) {
      skipped.large += 1;
      continue;
    }
    if (await looksBinary(absolute)) {
      // A binary file cannot be read as text, but its name can still carry an identifier.
      skipped.binary += 1;
      findings.push(...scanText(file, "", rules));
      continue;
    }
    filesScanned += 1;
    const fileRules = OWNER_FILES.has(file) ? rules.filter((rule) => rule.kind !== "deny-list") : rules;
    const allowedInText = new Set(options.denyList.patterns.filter((entry) => entry.allowIn?.includes(file)).map((entry) => entry.name));
    findings.push(...scanText(file, await readFile(absolute, "utf-8"), fileRules, allowedInText));
  }
  const byPattern: Record<string, number> = {};
  for (const finding of findings) byPattern[finding.pattern] = (byPattern[finding.pattern] ?? 0) + 1;
  return {
    root: options.root,
    filesScanned,
    skipped,
    findings,
    byPattern,
    ok: findings.length === 0,
    summary: summarize(filesScanned, findings),
  };
}
