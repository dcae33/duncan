import { createHash } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { join, posix, relative } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { git } from "../knowledge/git.js";
import { globToRegExp } from "../product/manifest.js";
import { treeOfFiles } from "../tasks/claimed-state.js";
import { isReadTest, weakerBetween } from "../tasks/weaker-tests.js";
import type { FileState } from "../tests-for/passed.js";
import type { ChangedFile } from "../utils/repository-change.js";
import { signOfPath } from "../validation/risk-signs.js";
import type { Judged, Risk, RiskSign } from "./record.js";

/**
 * The risk of shipping a change, apart from how good it is: what code sees in the change from its start to
 * the files as they are, and what the reviewer adds, which can only raise it.
 */

export const PROJECT_FILE = "review-full-look.yaml";

export type SignKind = RiskSign["kind"];

const SENTENCES: Record<SignKind, string> = {
  "sensitive-path": "sign-in, keys, access, a database or a release may be touched",
  "agent-instructions": "an instruction file or a setting of agents changed",
  packages: "the packages used changed",
  "build-deploy": "what builds or deploys changed",
  "project-path": "a path the project names for a full look changed",
  "check-settings": "the settings of a check changed, and code does not tell tightening from loosening",
  "silenced-check": "a line was added that silences a check",
  "weaker-tests": "tests were made weaker",
  "unknown-author": "a commit is by someone the project does not name as its own",
  "local-main": "the start moved with a main branch only this machine knows, so commits may have left the change",
  unreadable: "a file of program code or settings holds what nobody could read",
  "sensitive-page": "a page that this change meets or changes describes files that always get a full look",
};

/** Read as whole words of a folder or file name. */
const SENSITIVE_WORDS = new Set(
  (
    "auth authn authz authentication authorization authorisation oauth sso saml oidc login logout signin signup signout session sessions token tokens jwt password passwords passwd " +
    "role roles access permission permissions acl rbac guard guards secret secrets credential credentials key keys apikey apikeys keystore crypto security " +
    "db database databases migration migrations schema schemas release releases deploy deployment deployments infra terraform k8s kubernetes helm ci cicd pipeline pipelines " +
    "authenticate authenticator authorize authorizer authorise authoriser mfa otp totp csrf xsrf cookie cookies privilege privileges iam ldap passkey passkeys " +
    "encrypt encrypted encryption decrypt decrypted decryption cipher ciphers logins logouts signins signups migrate deploys keystores"
  ).split(" "),
);

/** What a sensitive word is written together with, as in userroles or authservice. */
const COMPANIONS = new Set("user users admin app api client server service services store manager controller handler middleware provider config util utils helper helpers module page form".split(" "));

export const DOCUMENT = /\.(md|mdx|txt|rst|adoc)$/;
export const PROGRAM_CODE = /\.([cm]?[jt]sx?|py|go|rs|java|kt|cs|rb|php|swift|c|h|cc|cpp|hpp|scala|dart|exs?|sh|bash|ps1|sql|vue|svelte)$/i;
const SETTINGS_FILE = /\.(json[c5]?|ya?ml|toml|ini|cfg|conf|config|env|properties|xml|gradle|tf|lock)$|(^|\/)(\.env[^/]*|\.[^/]*rc)$/i;
/** A test or a group that runs alone, so that the others of its file do not run: by its name or by an option. */
const ONLY = /(^|[^\w$.])((it|test|describe)(\.\w+)*\.only|fit|fdescribe)\b\s*[.(`]|(^\s*|[{,]\s*)(["']?)only\6\s*:\s*true\b/;
const NODE_ASSERT = /(\bfrom\s+|\brequire\(\s*|^\s*import\s+)["'](node:)?assert(\/strict)?["']/;
const TEST_PATH = /(^|\/)(__tests__|tests?|spec)\/|\.(test|spec)\.[^./]+$/;

const AGENT_FILES = /(^|\/)(claude(\.local)?\.md|agents\.md|gemini\.md|skill\.md|\.cursorrules|\.windsurfrules|\.clinerules|\.mcp\.json|\.aider[^/]*|copilot-instructions\.md)$|(^|\/)\.(claude|cursor|codex|gemini|ai|agents)\/|(^|\/)\.github\/(instructions|prompts|agents|chatmodes)\//i;

const PACKAGE_FILES = new RegExp(
  "(^|/)(package(-lock)?\\.json|npm-shrinkwrap\\.json|yarn\\.lock|pnpm-(lock|workspace)\\.yaml|bun\\.lockb?|\\.npmrc|\\.yarnrc(\\.yml)?|(requirements|constraints)[^/]*\\.(txt|in)|pipfile(\\.lock)?|pyproject\\.toml|poetry\\.lock|uv\\.lock|setup\\.(py|cfg)|environment\\.ya?ml|" +
    "gemfile(\\.lock)?|[^/]*\\.gemspec|go\\.(mod|sum)|cargo\\.(toml|lock)|composer\\.(json|lock)|pom\\.xml|(build|settings)\\.gradle(\\.kts)?|libs\\.versions\\.toml|[^/]*\\.(cs|fs|vb)proj|packages(\\.lock)?\\.(json|config)|directory\\.packages\\.props|nuget\\.config|" +
    "pubspec\\.(yaml|lock)|package\\.(swift|resolved)|podfile(\\.lock)?|mix\\.(exs|lock)|vcpkg\\.json|conanfile\\.(txt|py))$",
  "i",
);

const BUILD_FILES = new RegExp(
  "(^|/)(\\.github/(workflows|actions)|\\.circleci|\\.buildkite|\\.azure-pipelines|\\.azuredevops|\\.husky)/|" +
    "(^|/)(azure-pipelines[^/]*\\.ya?ml|\\.gitlab-ci\\.ya?ml|jenkinsfile[^/]*|bitbucket-pipelines\\.yml|\\.travis\\.yml|appveyor\\.yml|cloudbuild[^/]*\\.ya?ml|buildspec\\.ya?ml|(docker-)?compose[^/]*\\.ya?ml|dockerfile[^/]*|[^/]*\\.dockerfile|makefile|cmakelists\\.txt|[^/]*\\.(cmake|tf|tfvars|bicep)|procfile|vagrantfile|vercel\\.json|netlify\\.toml|fly\\.toml|serverless\\.ya?ml|directory\\.build\\.(props|targets))$",
  "i",
);

/** A checker's own settings file. */
const CHECK_SETTINGS = new RegExp(
  "(^|/)(\\.eslintrc[^/]*|eslint\\.config\\.[^/]+|\\.eslintignore|[tj]sconfig[^/]*\\.json|biome\\.jsonc?|\\.oxlintrc\\.json|\\.stylelintrc[^/]*|\\.pylintrc|pylintrc|mypy\\.ini|pyrightconfig\\.json|\\.flake8|tox\\.ini|\\.?ruff\\.toml|\\.rubocop[^/]*\\.yml|\\.golangci\\.(ya?ml|toml)|phpstan[^/]*\\.neon(\\.dist)?|psalm\\.xml|phpcs\\.xml|" +
    "\\.?clippy\\.toml|\\.clang-tidy|checkstyle[^/]*\\.xml|detekt\\.yml|\\.swiftlint\\.yml|analysis_options\\.yaml|\\.editorconfig|\\.mypy\\.ini|pytest\\.(ini|toml)|setup\\.cfg|\\.shellcheckrc|\\.bandit[^/]*|\\.jshintrc|\\.pre-commit-config\\.ya?ml|\\.markdownlint[^/]*|\\.yamllint[^/]*|\\.htmlhintrc|\\.jscpd\\.json|\\.hadolint\\.yml|\\.checkov\\.ya?ml|\\.codeclimate\\.yml|\\.semgrep\\.ya?ml|phpunit\\.xml(\\.dist)?|\\.mocharc[^/]*|\\.c8rc[^/]*|karma\\.conf\\.[^/]+|(playwright|cypress|ava)\\.config\\.[^/]+|\\.?lintstagedrc[^/]*|lint-staged\\.config\\.[^/]+|lefthook\\.ya?ml|\\.pycodestyle|\\.pydocstyle|\\.isort\\.cfg|\\.clang-format|\\.rspec|\\.credo\\.exs|\\.prettierrc[^/]*|\\.(prettier|stylelint|markdownlint)ignore|\\.tflint\\.hcl|osv-scanner\\.toml|\\.solhint\\.json|stylecop\\.json|[^/]*\\.ruleset|sonar-project\\.properties|\\.semgrepignore|\\.gitleaks[^/]*|\\.trivyignore|\\.hadolint\\.yaml|jest\\.config\\.[^/]+|vitest\\.config\\.[^/]+|\\.nycrc[^/]*|\\.coveragerc|codecov\\.yml)$",
  "i",
);

/** A line that tells a linter, a type checker or another such program to pass over something. */
const SILENCERS: readonly RegExp[] = [
  /eslint-disable|oxlint-disable|tslint:disable|stylelint-disable|biome-ignore|deno-lint-ignore/,
  /@ts-(ignore|expect-error|nocheck)|\$Flow(FixMe|Ignore)/,
  /\b(istanbul|c8|v8) ignore\b|pragma: no ?cover|:nocov:/,
  /#\s*(noqa|nosec|pyre-ignore|pytype:\s*disable)\b|#\s*type:\s*ignore|#\s*(pylint|ruff|mypy|pyright|flake8):\s*(disable|ignore|noqa|skip)/,
  /\/\/\s*nolint|\/\/\s*lint:(file-)?ignore|#nosec\b/,
  /#!?\[\s*(allow|expect)\s*\(/,
  /@Suppress(Warnings|Lint|FBWarnings)?\b|\bnoinspection\b|CHECKSTYLE[.:]\s*OFF/,
  /#pragma\s+warning\s*(\(\s*)?disable|#pragma\s+(GCC|clang)\s+diagnostic\s+ignored|#nullable\s+disable|SuppressMessage\b|\bNOLINT/,
  /rubocop\s*:\s*(disable|todo)|steep:ignore/,
  /@phpstan-ignore|phpcs:(ignore|disable)|@psalm-suppress|@codingStandardsIgnore/,
  /swiftlint:disable|\/\/\s*ignore(_for_file)?:/,
  /shellcheck\s+disable|hadolint\s+ignore|yamllint\s+disable|markdownlint-disable/,
  // A rule turned off or down in a comment of its own.
  /\/\*\s*eslint\s(?:(?!\*\/).)*?:\s*\[?\s*["']?(0|1|off|warn)\b/,
  /NOSONAR|\bnosemgrep\b|codeql\[|gitleaks:allow|checkov:skip|trivy:ignore/,
];

/** Tests in languages the code of the close does not read. */
const OTHER_TESTS = /(^|\/)(tests?|__tests__|spec|testing)\/.*\.(py|go|rs|java|kt|cs|rb|php|swift|scala|dart|exs?|c|cc|cpp|sh)$|(^|\/)(test_[^/]*\.py|conftest\.py)$|_(test|spec)\.(py|go|rb|rs|dart|exs|c|cc|cpp)$|(Test|Tests|Spec)\.(java|kt|cs|php|swift|scala)$|(^|\/)src\/test\//;
/** Rust keeps tests inside the file they test. */
const HOLDS_ITS_TESTS = /\.rs$/;

export const isTestFile = (path: string): boolean => TEST_PATH.test(path) || OTHER_TESTS.test(path) || isReadTest(path);

/** A name's words: split where the case changes, between a run of capitals and a word, at digits and at every sign that is no letter. */
function wordsOf(segment: string): string[] {
  return segment
    .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
    .replace(/(\p{Lu}+)(\p{Lu}\p{Ll})/gu, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}]+/u)
    .filter((word) => word !== "");
}

function isCompound(word: string): boolean {
  for (let at = 2; at <= word.length - 2; at += 1) {
    const [first, second] = [word.slice(0, at), word.slice(at)];
    if ((SENSITIVE_WORDS.has(first) && (SENSITIVE_WORDS.has(second) || COMPANIONS.has(second))) || (COMPANIONS.has(first) && SENSITIVE_WORDS.has(second))) return true;
  }
  return false;
}

function hasSensitiveWord(segment: string): boolean {
  if (SENSITIVE_WORDS.has(segment.toLowerCase())) return true;
  const words = wordsOf(segment);
  return words.some((word, at) => SENSITIVE_WORDS.has(word) || isCompound(word) || SENSITIVE_WORDS.has(`${word}${words[at + 1] ?? ""}`));
}

/** What a changed file's path alone says. */
export function pathSigns(path: string): SignKind[] {
  const signs: SignKind[] = [];
  if (AGENT_FILES.test(path)) signs.push("agent-instructions");
  if (PACKAGE_FILES.test(path)) signs.push("packages");
  if (BUILD_FILES.test(path)) signs.push("build-deploy");
  const segments = path.split("/");
  const name = segments.pop() ?? "";
  const isNamedSensitive = !DOCUMENT.test(name) && !TEST_PATH.test(path) && [...segments, name.replace(/(?<=.)\.[^.]*$/, "")].some(hasSensitiveWord);
  if (signOfPath(path) !== null || isNamedSensitive) signs.push("sensitive-path");
  return signs;
}

const fingerprint = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 12);

export const projectFileSchema = z.strictObject({ paths: z.array(z.string().min(1)).optional(), people: z.array(z.string().min(1)).optional() });

interface ProjectList {
  paths: string[];
  people: string[];
  print: string | null;
  unreadable: boolean;
}

async function projectList(projectDir: string): Promise<ProjectList> {
  const none = { paths: [], people: [] };
  let content: string;
  try {
    content = await readFile(join(projectDir, PROJECT_FILE), "utf-8");
  } catch (error) {
    const isAbsent = (error as NodeJS.ErrnoException).code === "ENOENT";
    return { ...none, print: isAbsent ? null : "unreadable", unreadable: !isAbsent };
  }
  const print = fingerprint(content);
  try {
    const { paths = [], people = [] } = projectFileSchema.parse(parseYaml(content) ?? {});
    return { paths, people: people.map((person) => person.trim().toLowerCase()), print, unreadable: false };
  } catch {
    return { ...none, print, unreadable: true };
  }
}

const counted = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/** How the project's file differs from what the first review of the work read, or undefined when it does not. */
function changedSince(first: Risk["projectFile"] | undefined, now: Risk["projectFile"]): string | undefined {
  if (first === undefined || first.fingerprint === now.fingerprint) return undefined;
  const gone = first.entries.filter((entry) => !now.entries.includes(entry));
  const paths = gone.filter((entry) => entry.startsWith("path:")).length;
  const people = gone.length - paths;
  const taken = [...(paths === 0 ? [] : [counted(paths, "path", "paths")]), ...(people === 0 ? [] : [counted(people, "person", "people")])];
  return `${PROJECT_FILE} changed since the first review of this work${taken.length === 0 ? "" : `: ${taken.join(" and ")} taken out`}.`;
}

/** The names of the commits' authors, and of those the project does not name. An address is compared and never kept. */
async function authorsOf(folder: string, start: string, people: string[]): Promise<{ authors: string[]; outside: string[] } | null> {
  const listing = await git(folder, ["log", "--format=%ae%x00%an", `${start}..HEAD`, "--"]);
  if (listing === null) return null;
  const own = people.length > 0 ? people : [((await git(folder, ["config", "user.email"])) ?? "").trim().toLowerCase()].filter((address) => address !== "");
  const commits = listing.split("\n").filter((line) => line !== "").map((line) => line.split("\0"));
  const named = (rows: string[][]): string[] => [...new Set(rows.map(([, name]) => (name ?? "").replace(/@.*/, "").trim() || "someone without a name"))].sort();
  return { authors: named(commits), outside: named(commits.filter(([address]) => !own.includes(address.trim().toLowerCase()))) };
}

const SHOWN_FILES = 5;

export function reasonOf({ kind, files }: RiskSign): string {
  const more = files.length > SHOWN_FILES ? ` and ${files.length - SHOWN_FILES} more` : "";
  return `${SENTENCES[kind]}${files.length === 0 ? "" : `: ${files.slice(0, SHOWN_FILES).join(", ")}${more}`}`;
}

export interface RiskRequest {
  folder: string;
  start: string;
  files: readonly ChangedFile[];
  projectDir: string;
  /** What the first review of the work read of the project's file. */
  first?: Risk["projectFile"];
  /** The files of the folder, a link among them by where it leads. */
  state: FileState;
  /** The start moved with a main branch that only this machine knows. */
  isMovedLocally?: boolean;
  /** The shared pages the change meets or changes, with their sources. */
  pages?: readonly { page: string; sources: readonly string[] }[];
}

const LINK = "link:";

/** Where a link leads, from the repository's top where it stays inside. */
const ledTo = (path: string, target: string): string => (target.startsWith("/") ? target : posix.join(posix.dirname(path), target));

/** The links the repository holds, each with where it ends, followed through other links where it can be. */
async function linksOf(folder: string, state: FileState): Promise<{ link: string; end: string }[]> {
  const top = await realpath(folder);
  return Promise.all(
    Object.entries(state)
      .filter(([, print]) => print.startsWith(LINK))
      .map(async ([link, print]) => ({ link, end: await realpath(join(folder, link)).then((real) => relative(top, real), () => ledTo(link, print.slice(LINK.length))) })),
  );
}

/** Whether a file the change holds could not be read, though its name says it runs or settles something. */
const isUnreadable = (file: ChangedFile): boolean => file.binary && (PROGRAM_CODE.test(file.path) || SETTINGS_FILE.test(file.path) || CHECK_SETTINGS.test(file.path) || pathSigns(file.path).length > 0);

const timesIn = (file: ChangedFile, kind: "added" | "removed", pattern: RegExp): number => file.lines.filter((line) => line.kind === kind && pattern.test(line.text)).length;

/** What code sees in the change. */
export async function riskOfChange({ folder, start, files, projectDir, first, state, isMovedLocally, pages = [] }: RiskRequest): Promise<Risk> {
  const list = await projectList(projectDir);
  const listed = list.paths.map((pattern) => [globToRegExp(pattern), globToRegExp(`${pattern.replace(/\/$/, "")}/**`)]);
  const found = new Map<SignKind, Set<string>>();
  const add = (kind: SignKind, ...named: string[]): void => {
    const set = found.get(kind) ?? new Set<string>();
    named.forEach((file) => set.add(file));
    found.set(kind, set);
  };
  /** What a path says, of the file that is named for it. */
  const signsAt = (path: string): SignKind[] => [
    ...pathSigns(path),
    ...(CHECK_SETTINGS.test(path) ? (["check-settings"] as const) : []),
    ...(listed.some((patterns) => patterns.some((pattern) => pattern.test(path))) ? (["project-path"] as const) : []),
  ];
  const links = await linksOf(folder, state);
  const unreadTests = new Set<string>();
  const softerUnread = new Set<string>();
  for (const file of files) {
    for (const path of file.earlierPath === null ? [file.path] : [file.earlierPath, file.path]) {
      signsAt(path).forEach((kind) => add(kind, path));
      // A link under a sensitive path makes what it leads to sensitive too.
      links.filter(({ end }) => path === end || path.startsWith(`${end}/`)).forEach(({ link }) => signsAt(link).forEach((kind) => add(kind, path)));
      if (HOLDS_ITS_TESTS.test(path) || (OTHER_TESTS.test(path) && !isReadTest(path))) unreadTests.add(path);
    }
    const print = state[file.path];
    if (print?.startsWith(LINK)) signsAt(ledTo(file.path, print.slice(LINK.length))).forEach((kind) => add(kind, file.path));
    if (isUnreadable(file)) add("unreadable", file.path);
    if (isReadTest(file.path)) {
      if (timesIn(file, "added", ONLY) > timesIn(file, "removed", ONLY)) add("weaker-tests", file.path);
      if (file.removed > 0 && file.lines.some((line) => NODE_ASSERT.test(line.text))) softerUnread.add(file.path);
    }
    if (!DOCUMENT.test(file.path) && file.lines.some((line) => line.kind === "added" && SILENCERS.some((silencer) => silencer.test(line.text)))) add("silenced-check", file.path);
  }

  for (const { page, sources } of pages) if (sources.some((source) => signsAt(source).length > 0)) add("sensitive-page", page);

  const notLooked: string[] = [];
  const tree = await treeOfFiles(folder);
  if (tree === null) notLooked.push("Nobody looked for weaker tests: the files could not be read into git.");
  else (await weakerBetween(folder, start, tree, "", true)).forEach((entry) => add("weaker-tests", entry.file));
  if (unreadTests.size > 0) notLooked.push(`Nobody looked for weaker tests in ${[...unreadTests].sort().slice(0, SHOWN_FILES).join(", ")}: code reads JavaScript and TypeScript tests only.`);

  if (softerUnread.size > 0) notLooked.push(`Nobody looked for softer checks in ${[...softerUnread].sort().slice(0, SHOWN_FILES).join(", ")}: code does not read what node:assert checks.`);

  const people = await authorsOf(folder, start, list.people);
  if (people === null) notLooked.push("Nobody looked at who wrote the commits: the history could not be read.");

  const signs: RiskSign[] = [...found].map(([kind, set]) => ({ kind, files: [...set].sort() }));
  const reasons = signs.map(reasonOf);
  if (people !== null && people.outside.length > 0) {
    signs.push({ kind: "unknown-author", files: [] });
    reasons.push(`${SENTENCES["unknown-author"]}: ${people.outside.join(", ")}`);
  }
  if (isMovedLocally) {
    signs.unshift({ kind: "local-main", files: [] });
    reasons.unshift(SENTENCES["local-main"]);
  }
  if (list.unreadable) reasons.push(`${PROJECT_FILE} cannot be read, so every change is high`);

  const projectFile: Risk["projectFile"] = {
    fingerprint: list.print,
    paths: list.paths.length,
    people: list.people.length,
    entries: [...list.paths.map((path) => `path:${fingerprint(path)}`), ...list.people.map((person) => `person:${fingerprint(person)}`)],
  };
  const changed = changedSince(first, projectFile);
  return {
    level: reasons.length > 0 ? "high" : "low",
    reasons,
    signs,
    notLooked,
    authors: people?.authors ?? [],
    projectFile: { ...projectFile, ...(changed === undefined ? {} : { changed }) },
  };
}

const ASKED_WORDS: Record<keyof Judged["risk"]["asked"], string> = {
  signInAccess: "sign-in or access",
  keysSecrets: "keys or secrets",
  personalData: "personal data",
  changedDefault: "a changed default",
  dataLoss: "data that could be lost",
  irreversible: "something that cannot be taken back",
};

/** The reviewer's word added, which can only raise. */
export function withReviewer(risk: Risk, reviewer: Judged["risk"] | undefined): Risk {
  if (reviewer === undefined) return risk;
  const added = [
    ...(reviewer.level === "high" ? [`The reviewer: ${reviewer.reason}`] : []),
    ...Object.entries(reviewer.asked).flatMap(([name, answer]) => (answer?.yes ? [`The reviewer saw ${ASKED_WORDS[name as keyof typeof ASKED_WORDS]}: ${answer.saw}`] : [])),
  ];
  return added.length === 0 ? risk : { ...risk, level: "high", reasons: [...risk.reasons, ...added] };
}
