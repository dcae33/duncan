import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { isMap, isScalar, parseDocument, stringify as stringifyYaml, visit, type Node, type Document } from "yaml";
import { SECRET_RULES, buildRules, parseDenyList, scanText, DENY_LIST_FILE } from "../product/scan.js";
import { isWithinFolder } from "./layout.js";
import { PAGE_SECTIONS, bulletStatements, pageSectionLines, parsePage } from "./page.js";
import { repositoryName } from "./place.js";
import { UNSEEN, signNumber } from "../utils/unseen-signs.js";

/**
 * What may stand in a file that others read. The question a person answers shows a shared page by its
 * fields and its bullets, so anything else in its text is refused: nothing is written that was not shown.
 * A refusal made here quotes of what it refuses no more than a plain field name, since that may be the
 * private thing. The page reader's sentences, which the proposal and the keeping pass on, do name the
 * repository, source or topic at fault.
 */

const FIELDS = ["topic", "title", "aliases", "sources", "verified"];

const UNSEEN_SIGN = new RegExp(UNSEEN.source, "u");

/** Whether a text holds a sign that a reader of the question would not see. */
export const hasUnseen = (text: string): boolean => UNSEEN_SIGN.test(text);

/** The number of the first such sign, for a refusal that cannot show the sign itself. */
export const unseenSign = (text: string): string | undefined => {
  const found = UNSEEN_SIGN.exec(text);
  return found === null ? undefined : signNumber(found[0]);
};

const HIDDEN_SHOWN = 200;

const shortened = (part: string, noun: string): string => {
  const said = part.replace(/\s+/g, " ").trim();
  return said.length <= HIDDEN_SHOWN ? said : `${said.slice(0, HIDDEN_SHOWN)} … (shortened: the ${noun} has ${said.length} characters)`;
};

/**
 * Each HTML comment of a text, with the line it opens on, as one line to show: a page drawn from the
 * text leaves it out. One that nothing closes hides the rest.
 */
export function shownComments(text: string): [number, string][] {
  const said: [number, string][] = [];
  let line = 1;
  let counted = 0;
  for (let open = text.indexOf("<!--"); open !== -1; ) {
    // `<!-->` is a whole comment, so the end is looked for from the dashes of the opening on.
    const close = text.indexOf("-->", open + 2);
    const end = close === -1 ? text.length : close + 3;
    for (; counted < open; counted++) if (text[counted] === "\n") line++;
    said.push([line, shortened(text.slice(open, end), "comment")]);
    open = text.indexOf("<!--", end);
  }
  return said;
}

/** The line each place of a text stands on, for places asked in rising order. */
function lineCounter(text: string): (at: number) => number {
  let line = 1;
  let counted = 0;
  return (at) => {
    for (; counted < at; counted++) if (text[counted] === "\n") line++;
    return line;
  };
}

/** Each pattern here is asked of a stretch that ends where the next of its kind could begin, so no text holds them up. */
const BY_ATTRIBUTE = /\s(?:hidden(?=[\s=/]|$)|type\s*=\s*["']?hidden\b)/i;
const BY_STYLE = /(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?![.\d]*[1-9])|font-size\s*:\s*0(?![.\d]*[1-9]))/i;
const NEVER_DRAWN = /^(?:template|script|style)\b/i;
/** How far past its opening a hidden element is read for its end. */
const ELEMENT_READ = 600;

/** Elements that are not drawn, or whose attribute holds words that are not. */
function hiddenElements(text: string): [number, string][] {
  const lineAt = lineCounter(text);
  const said: [number, string][] = [];
  let at = 0;
  for (const part of text.split("<")) {
    const open = at - 1;
    at += part.length + 1;
    const name = open < 0 ? undefined : /^[a-zA-Z][a-zA-Z0-9-]{0,30}/.exec(part)?.[0];
    if (name === undefined) continue;
    const close = part.indexOf(">");
    const tag = close === -1 ? part : part.slice(0, close);
    const isHidden = NEVER_DRAWN.test(part) || BY_ATTRIBUTE.test(tag) || (/\sstyle\s*=/i.test(tag) && BY_STYLE.test(tag));
    const isTitledLink = name.toLowerCase() === "a" && /\stitle\s*=/i.test(tag);
    if (!isHidden && !isTitledLink) continue;
    const read = text.slice(open, open + ELEMENT_READ);
    const end = read.indexOf(`</${name}`);
    const whole = end === -1 ? (read.split(/\n[ \t\r]*\n/)[0] ?? read) : `${read.slice(0, end)}</${name}>`;
    said.push([lineAt(open), shortened(whole, "element")]);
  }
  return said;
}

const DEFINED = /^ {0,3}(?:>[ \t]*)*(?:[-*+][ \t]+)?\[((?:\\.|[^\]\\[])+)\]:/;
/** A title may stand on the lines below its definition; this many are taken along. */
const TITLE_LINES = 5;
const labelOf = (label: string): string => label.replace(/\s+/g, " ").trim().toLowerCase();

/** Link definitions that no link uses, footnotes among them, and those in use that carry a title. */
function hiddenDefinitions(lines: readonly string[]): [number, string][] {
  const definitions = lines.flatMap((line, at) => {
    const found = DEFINED.exec(line);
    return found === null ? [] : [{ at, label: labelOf(found[1]), rest: line.slice(found[0].length) }];
  });
  if (definitions.length === 0) return [];
  const defining = new Set(definitions.map(({ at }) => at));
  const used = new Set([...lines.filter((_, at) => !defining.has(at)).join("\n").matchAll(/\[((?:\\.|[^\]\\[])*)\]/g)].map(([, label]) => labelOf(label)));
  return definitions.flatMap(({ at, label, rest }) => {
    let end = at + 1;
    while (end < lines.length && end <= at + TITLE_LINES && lines[end].trim() !== "" && !defining.has(end)) end++;
    const whole = lines.slice(at, end).join(" ");
    const hasTitle = /^[ \t]*(?:<[^<>]*>|\S+)\s+["'(]/.test([rest, ...lines.slice(at + 1, end)].join(" "));
    if (used.has(label) && !hasTitle) return [];
    return [[at + 1, shortened(whole, "definition")] as [number, string]];
  });
}

/** A link's address and its title; neither part can run past where the next link opens. */
const TITLED = /\]\(\s*(?:<[^<>\n]*>|[^\s<>()]*(?:\([^\s<>()]*\)[^\s<>()]*)*)\s+(?:"[^"]*"|'[^']*'|\([^()]*\))\s*\)/g;

/** Fields at the top, which a page drawn from the text leaves out. */
function fieldsAtTop(lines: readonly string[]): [number, string][] {
  if (lines[0]?.trimEnd() !== "---") return [];
  const end = lines.findIndex((line, at) => at > 0 && /^(---|\.\.\.)[ \t]*$/.test(line));
  return end === -1 ? [] : [[1, shortened(lines.slice(0, end + 1).join(" "), "block of fields")]];
}

/**
 * What a reader of the shown page would not see of a text, by line: comments, fields at the top, link
 * definitions nothing uses, titles of links, and elements hidden by an attribute or their style. A form
 * that is not among these is not found.
 */
export function shownHidden(text: string): [number, string][] {
  const unix = text.replace(/\r\n/g, "\n");
  const lines = unix.split("\n");
  const lineAt = lineCounter(unix);
  const titles = [...unix.matchAll(TITLED)].map((found): [number, string] => [lineAt(found.index), shortened(found[0], "link")]);
  return [...shownComments(unix), ...fieldsAtTop(lines), ...hiddenDefinitions(lines), ...titles, ...hiddenElements(unix)].sort(([one], [other]) => one - other);
}

const numbered = (text: string): [number, string][] => text.split("\n").map((line, at) => [at + 1, line]);

type Fields = Record<string, unknown>;
const isFields = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);
const isShown = (value: unknown): value is string => typeof value === "string" && value === value.trim() && !/[\n\r]/.test(value) && !hasUnseen(value);
const isShownList = (value: unknown): boolean => Array.isArray(value) && value.every(isShown);

export interface OwnStamp {
  /** The repository the page lies in, whose stamp alone carries a fingerprint. */
  repository: string;
  /** The page as it stands, whose stamp of that repository a proposal replaces whole, sound or not. */
  isReplaced?: true;
}

const UNREADABLE = "its frontmatter cannot be read";

/** The fields of a head, or undefined where its aliases lead nowhere or grow past what yaml follows. */
function valuesOf(document: Document): Fields | undefined {
  try {
    return (document.toJS() ?? {}) as Fields;
  } catch {
    return undefined;
  }
}

/** The frontmatter lines, between the two fences; problems name lines of the file. */
function frontmatterFaults(frontmatter: string, stem: string, own: OwnStamp): string[] {
  const faults: string[] = [];
  const document = parseDocument(frontmatter, { logLevel: "error" });
  if (document.errors.length > 0) return [UNREADABLE];
  const lineOf = (at: number): number => frontmatter.slice(0, at).split("\n").length + 1;
  let isCommented = document.comment != null || document.commentBefore != null;
  visit(document, (_key, node) => {
    const { comment, commentBefore } = (node ?? {}) as Partial<Node>;
    if (comment != null || commentBefore != null) isCommented = true;
  });
  if (isCommented) {
    const at = numbered(frontmatter).find(([, line]) => line.includes("#"))?.[0];
    faults.push(`its frontmatter holds a comment${at === undefined ? "" : `, line ${at + 1}`}, which the question would not show`);
  }
  if (!isMap(document.contents)) return [...faults, "its frontmatter is no list of fields"];
  for (const { key } of document.contents.items) {
    const name = isScalar(key) ? String(key.value) : "";
    if (FIELDS.includes(name)) continue;
    const at = isScalar(key) && key.range ? lineOf(key.range[0]) : undefined;
    const said = /^[a-z][a-zA-Z_-]{0,30}$/.test(name) ? ` "${name}"` : "";
    faults.push(`the field${said}${at === undefined ? "" : ` at line ${at}`} is not shown by the question`);
  }
  const fields = valuesOf(document);
  if (fields === undefined) return [...faults, UNREADABLE];
  const { topic, title, aliases, sources, verified } = fields;
  if (topic !== stem) faults.push("its topic is not its file name");
  if (!isShown(title)) faults.push("its title is not one line that can be shown as it is");
  if (aliases != null && !isShownList(aliases)) faults.push("its aliases are not lines that can be shown as they are");
  const isRepositories = isFields(sources ?? {}) && Object.entries((sources ?? {}) as Fields).every(([repository, paths]) => isShown(repository) && isShownList(paths) && (paths as string[]).every(isPlainSource));
  if (!isRepositories) faults.push("its sources are not paths that can be shown as they are");
  const isStamps =
    isFields(verified ?? {}) &&
    Object.entries((verified ?? {}) as Fields).every(([repository, stamp]) => {
      const isOwn = isShown(repository) && repositoryName(repository) === own.repository;
      if (isOwn && own.isReplaced) return true;
      const isKey = (key: string): boolean => key === "date" || key === "commit" || (isOwn && key === "code");
      // A list, a map or a number there reads as the empty fingerprint of a page without sources.
      const isCodeText = isFields(stamp) && (stamp.code === undefined || typeof stamp.code === "string");
      return isShown(repository) && isFields(stamp) && isCodeText && Object.keys(stamp).every(isKey) && isShown(stamp.date) && isShown(stamp.commit) && /^\d{4}-\d{2}-\d{2}$/.test(stamp.date) && /^[0-9a-f]{7,40}$/.test(stamp.commit);
    });
  if (!isStamps) faults.push("its stamps hold more than a date, a commit and, for the repository of the page, its fingerprint");
  return faults;
}

/** A source is shown as it is compared, so one written with steps that fold away hides them. */
const isPlainSource = (path: string): boolean => path !== "" && !path.startsWith("/") && !path.split("/").some((step, at, steps) => step === "." || step === ".." || (step === "" && at !== steps.length - 1));

/** The body may hold its title, the five sections once each and their bullets, as the question reads them. */
function bodyFaults(lines: [number, string][], title: string | undefined): string[] {
  const faults: string[] = [];
  const seen = new Set<string>();
  let isTitled = false;
  let inSection = false;
  let inBullet = false;
  const wrong = (at: number): void => void faults.push(`line ${at} is no part of a page that the question would show`);
  for (const [at, line] of lines) {
    if (line.trim() === "") {
      inBullet = false;
      continue;
    }
    if (line.includes("<!--")) {
      faults.push(`line ${at} holds a comment, which the question would not show`);
      continue;
    }
    const section = PAGE_SECTIONS.find((name) => line === `## ${name}`);
    if (section !== undefined) {
      if (seen.has(section)) faults.push(`line ${at} begins "## ${section}" a second time`);
      seen.add(section);
      inSection = true;
      inBullet = false;
    } else if (!isTitled && !inSection && line === `# ${title}`) {
      isTitled = true;
    } else if (inSection && /^\s*[-*+]\s+\S/.test(line)) {
      inBullet = true;
    } else if (inBullet && /^\s+\S/.test(line) && !/^\s*(```|~~~|[-*+](\s|$))/.test(line)) {
      continue;
    } else {
      wrong(at);
      inBullet = false;
    }
  }
  return faults;
}

/**
 * A page's values as the person is shown them, each with the line of the file it begins on: the fields
 * of the frontmatter as YAML reads them, and each line of the body, which in the one form holds a statement
 * whole. What the file folds or escapes is plain here, so signs, words and links are looked for in it.
 */
export function shownValues(text: string): [number, string][] {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const end = lines[0] === "---" ? lines.indexOf("---", 1) : -1;
  const values: [number, string][] = [];
  if (end !== -1) {
    const front = lines.slice(1, end).join("\n");
    visit(parseDocument(front, { logLevel: "error" }), {
      Scalar: (_key, node) => {
        if (node.value != null) values.push([front.slice(0, node.range?.[0] ?? 0).split("\n").length + 1, String(node.value)]);
      },
    });
  }
  lines.forEach((line, at) => {
    if (at > end) values.push([at + 1, line]);
  });
  return values;
}

/** The one form of a shared page: its shown fields and nothing else, each in its place. */
export function sharedPageText({ topic, title, aliases, sources, verified }: Fields, statements: ReadonlyMap<string, readonly string[]>): string {
  const body = PAGE_SECTIONS.flatMap((section) => {
    const own = statements.get(section) ?? [];
    return [`## ${section}`, "", ...own.map((statement) => `- ${statement}`), ...(own.length === 0 ? [] : [""])];
  });
  return `---\n${stringifyYaml({ topic, title, aliases, sources, verified }).trimEnd()}\n---\n\n${[`# ${String(title)}`, "", ...body].join("\n")}`;
}

export const statementsOfPage = (text: string): Map<string, string[]> => new Map([...pageSectionLines(text)].map(([section, lines]) => [section, bulletStatements(lines)]));

/** What a page's shown fields give when they are put into the form again. */
export function sharedPageForm(text: string): string {
  const front: unknown = parseDocument(text.split(/^---$/m)[1] ?? "", { logLevel: "error" }).toJS();
  return sharedPageText(isFields(front) ? front : {}, statementsOfPage(text));
}

/** Everything a page's text holds beyond what the question shows. */
export function pageShapeFaults(text: string, stem: string, own: OwnStamp): string[] {
  const unix = text.replace(/\r\n/g, "\n");
  const unseen = [...new Set([...numbered(unix), ...shownValues(unix)].filter(([, value]) => hasUnseen(value)).map(([at]) => `line ${at} holds a character nobody sees`))];
  const lines = unix.split("\n");
  const end = lines.indexOf("---", 1);
  if (lines[0] !== "---" || end === -1) return [...unseen, "it has no frontmatter between two lines of ---"];
  const front = lines.slice(1, end).join("\n");
  const title = parseDocument(front, { logLevel: "error" });
  return [...unseen, ...frontmatterFaults(front, stem, own), ...bodyFaults(numbered(unix).slice(end + 1), title.errors.length > 0 ? undefined : String(valuesOf(title)?.title))];
}

/**
 * What reading a shared page finds wrong with it. The proposing and the keeping both ask this, so neither
 * takes what the other would refuse. That a code is the fingerprint of the sources each tells by making it again.
 */
export const readingFaults = (text: string, stem: string): string[] => parsePage(text, stem, true).problems.map(({ message }) => message);

/**
 * Code is not looked at for links: a link there is no link. A span runs from a run of backticks to the
 * next run of the same length, and a backtick behind a backslash opens none. Each run is looked at
 * once, so that no line holds this up.
 */
function outsideCode(line: string): string {
  const closers = new Map<number, { at: number[]; next: number }>();
  for (const { 0: run, index } of line.matchAll(/`+/g)) {
    const same = closers.get(run.length) ?? { at: [], next: 0 };
    same.at.push(index);
    closers.set(run.length, same);
  }
  const opening = /\\.|`+/g;
  let kept = "";
  let from = 0;
  for (let found = opening.exec(line); found !== null; found = opening.exec(line)) {
    const [run] = found;
    if (run.startsWith("\\") || line[found.index - 1] === "`") continue;
    const same = closers.get(run.length)!;
    while (same.at[same.next] <= found.index) same.next++;
    if (same.next === same.at.length) continue;
    kept += line.slice(from, found.index);
    from = same.at[same.next] + run.length;
    opening.lastIndex = from;
  }
  return kept + line.slice(from);
}

/** One sign of a list or a quote. Signs are taken off one at a time, since one pattern over them all can split the blanks in many ways. */
const SIGN = /\s*(?:(?:[-*+]|\d{1,9}[.)])\s+|>)/y;

/**
 * A definition as Markdown reads one: a label, an address, at most a title, the end of the line. A title
 * that is opened and not closed may go on below, so it counts.
 */
const DEFINITION = /\s*\[(?:\\.|[^\]\\])+\]:[ \t]*(?:<((?:\\.|[^<>\\])*)>|((?!<)[^ \t\r]+))(?=(?:[ \t]+(?:"(?:\\.|[^"\\])*(?:"|\\?$)|'(?:\\.|[^'\\])*(?:'|\\?$)|\((?:\\.|[^()\\])*(?:\)|\\?$)))?[ \t\r]*$)/y;

/** The address a line defines, read from the line as it is: Markdown finds a definition before it finds code. */
function definedTargets(line: string): string[] {
  let from = 0;
  for (SIGN.lastIndex = 0; SIGN.test(line); from = SIGN.lastIndex);
  DEFINITION.lastIndex = from;
  const found = DEFINITION.exec(line);
  return found === null ? [] : [found[1] ?? found[2]];
}

const LINKS = [/\]\(\s*(?:<((?:\\.|[^<>\\])*)>|([^)\s]+))/g, /<((?:file|vscode|obsidian):[^<>\s]*)>/gi];

/** The attributes by which HTML names an address, in whatever element. */
const ADDRESS = /(?<=[\s/"'])(href|xlink:href|src|srcset|data|poster|action|formaction|cite|background|codebase|manifest|longdesc|usemap|ping|archive|profile|icon)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi;
const STYLE_ADDRESS = /\burl\(\s*["']?([^"')\s]+)/gi;

function htmlTargets(line: string): string[] {
  if (!/<[a-z]/i.test(line)) return [];
  const named = [...line.matchAll(ADDRESS)].flatMap(([, attribute, double, single, bare]) => {
    const value = (double ?? single ?? bare).trim();
    return attribute.toLowerCase() === "srcset" ? value.split(",").map((one) => one.trim().split(/\s+/)[0]) : [value];
  });
  return [...named, ...[...line.matchAll(STYLE_ADDRESS)].map(([, address]) => address)];
}

export function linkTargets(line: string): string[] {
  const read = outsideCode(line);
  return [...LINKS.flatMap((form) => [...read.matchAll(form)].map((found) => found[1] ?? found[2] ?? "")), ...definedTargets(line), ...htmlTargets(read)];
}

export interface LinkPlaces {
  /** The top of the working copy. */
  root: string;
  /** docs/project in it. */
  folder: string;
  /** The folder of the file that holds the link. */
  from: string;
  /** Files that will be there once the proposal is kept. */
  coming: ReadonlySet<string>;
}

const WHERE = "A shared page links a web address, a file of the repository, or a decision in docs/project/decisions/";

/** Why a link may not stand on a shared page, or undefined. */
export function linkFault(target: string, { root, folder, from, coming }: LinkPlaces): string | undefined {
  if (/^(https?|mailto):/i.test(target) || target.startsWith("#") || target === "") return undefined;
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || /^[\\/~]/.test(target) || target.includes("\\")) return `a link leads to an address of one machine. ${WHERE}`;
  let path: string;
  try {
    path = decodeURIComponent(target.split("#")[0].split("?")[0]);
  } catch {
    return `a link cannot be read. ${WHERE}`;
  }
  const file = resolve(from, path);
  if (file !== root && !isWithinFolder(root, file)) return `a link leaves the repository. ${WHERE}`;
  if (coming.has(file)) return undefined;
  if (!existsSync(file) || file.split(sep).includes(".git")) return `a link points to what is not in the repository. ${WHERE}`;
  const real = realpathSync(file);
  const top = realpathSync(root);
  if (real !== top && !isWithinFolder(top, real)) return `a link leads out of the repository. ${WHERE}`;
  // A name in docs/project that is a link elsewhere in the repository would pass for a record of the folder.
  if (isWithinFolder(folder, file) && !isWithinFolder(join(top, "docs", "project"), real) && real !== join(top, "docs", "project")) return `a link leads out of docs/project/. ${WHERE}`;
  return undefined;
}

/** The faults of the links on the lines given, by line. */
export function linkFaults(lines: [number, string][], places: LinkPlaces): string[] {
  return lines.flatMap(([at, line]) => linkTargets(line).flatMap((target) => linkFault(target, places) ?? []).map((said) => `line ${at}: ${said}`));
}

export const secretIn = (text: string): string | undefined => scanText("", text, SECRET_RULES)[0]?.pattern;

/** Each line of the texts, and each of the file names, on which a word of the list of words that must not leave was found, or null when there is no list. */
export function listedWords(rootDir: string, texts: readonly (readonly [string, [number, string][]])[], names: readonly string[] = []): string[] | null {
  const file = join(rootDir, DENY_LIST_FILE);
  if (!existsSync(file)) return null;
  let list: string;
  try {
    list = readFileSync(file, "utf-8");
  } catch (error) {
    // The error for a folder in its place holds no path.
    throw Object.assign(error as NodeJS.ErrnoException, { path: file });
  }
  const rules = buildRules(parseDenyList(list)).filter((rule) => rule.kind === "deny-list");
  const found = texts.flatMap(([name, lines]) => lines.flatMap(([at, line]) => scanText("", line, rules).map(({ pattern }) => `${name}, line ${at}: ${pattern}`)));
  const named = names.flatMap((name) => scanText("", name, rules).map(({ pattern }) => `the file name ${name}: ${pattern}`));
  return [...new Set([...named, ...found])];
}

export { numbered };
