import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, sep } from "node:path";

/**
 * Whether another account of the machine can read an install, or put another in its place, by the
 * marks of its folders: an account reaches a folder only when every folder on the way to it lets that
 * account pass. The person is the account that runs the host; the administrator is not counted, and
 * special rights beside the marks (access lists) are not seen.
 */

export interface Account {
  name: string;
  uid: number;
  /** Its first group. */
  gid: number;
  /** The groups whose list names it. */
  listed: readonly number[];
}

export interface Group {
  gid: number;
  name: string;
  /** The names its list holds. */
  members: readonly string[];
}

export interface OpenFolder {
  folder: string;
  /** Null where every other account can; else the accounts that can, by name. */
  accounts: readonly string[] | null;
  /** Groups that may, and whose members this machine does not list. */
  groups?: readonly string[];
  /** Set where the folder belongs to another account than the one the host runs as. */
  owner?: string;
  /** Set where those named may change the folder and not merely read it: what they can then move away. */
  replaceable?: string;
  /** For a folder of another account: the nearest folder above it that the person owns, which they can close. */
  above?: string;
  /** Set where the folder lies on a Windows drive whose marks change nothing. */
  onWindowsDrive?: true;
}

export interface OpennessOptions {
  platform?: NodeJS.Platform;
  /** The account the host runs as. */
  uid?: number;
  accounts?: () => readonly Account[];
  groups?: () => readonly Group[];
  mounts?: () => readonly DriveMount[];
  /** The marks of a folder; a test tells those it cannot set. */
  marks?: (folder: string) => Mark;
}

/** A file system mounted here, as the system's table of mounts names it. */
export interface DriveMount {
  place: string;
  type: string;
  options: string;
}

const ADMINISTRATOR = 0;

const linesOf = (path: string): string[][] => {
  try {
    return readFileSync(path, "utf-8").split("\n").filter((line) => line !== "" && !line.startsWith("#")).map((line) => line.split(":"));
  } catch {
    return [];
  }
};

const localGroups = (): Group[] => linesOf("/etc/group").map(([name, , gid, members = ""]) => ({ name, gid: Number(gid), members: members.split(",").filter((member) => member !== "") }));

function localMounts(): DriveMount[] {
  try {
    return readFileSync("/proc/self/mountinfo", "utf-8").split("\n").flatMap((line) => {
      const [before, after] = line.split(" - ");
      if (after === undefined) return [];
      const [type, , options = ""] = after.split(" ");
      // The table writes a space in a name by its number.
      return [{ place: before.split(" ")[4].replace(/\\([0-7]{3})/g, (_match, octal: string) => String.fromCharCode(parseInt(octal, 8))), type, options }];
    });
  } catch {
    return [];
  }
}

/** The accounts the system's own two files name. */
function localAccounts(): Account[] {
  const groups = localGroups();
  return linesOf("/etc/passwd").map(([name, , uid, gid]) => ({ name, uid: Number(uid), gid: Number(gid), listed: groups.filter((group) => group.members.includes(name)).map((group) => group.gid) }));
}

const isMember = (account: Account, gid: number): boolean => account.gid === gid || account.listed.includes(gid);

/** What the others' marks must hold, to pass a folder and to move what lies in it; the group's stand three bits higher. */
const PASS = 0o1;
const CHANGE = 0o3;
const STICKY = 0o1000;

interface Mark {
  uid: number;
  gid: number;
  mode: number;
}

/** The folders from the file system's root to this one, itself included. */
function wayTo(folder: string): string[] {
  const way = [folder];
  while (dirname(way[0]) !== way[0]) way.unshift(dirname(way[0]));
  return way;
}

interface Machine {
  /** The account the host runs as. */
  uid: number | undefined;
  accounts: () => readonly Account[];
  groups: () => readonly Group[];
}

/** Everybody but the person and the administrator, with the owners that no file here names. */
function othersThan(person: number, marks: readonly Mark[], machine: Machine): Account[] {
  const known = machine.accounts();
  const unnamed = [...new Set(marks.map((mark) => mark.uid))].filter((uid) => !known.some((account) => account.uid === uid));
  return [...known, ...unnamed.map((uid) => ({ name: `with the number ${uid}`, uid, gid: -1, listed: [] }))].filter((account) => account.uid !== person && account.uid !== ADMINISTRATOR);
}

/** A group is the person's own only where it is some listed account's first group and every name in its list has an account: otherwise who is in it cannot be told. */
function isUnlisted(gid: number, machine: Machine): boolean {
  const accounts = machine.accounts();
  const names = machine.groups().filter((group) => group.gid === gid).flatMap((group) => group.members);
  return !accounts.some((account) => account.gid === gid) || names.some((name) => !accounts.some((account) => account.name === name));
}

/** Who else gets through every one of these folders with what is needed of each, or nothing when nobody does. */
function whoGets(marks: readonly Mark[], needs: readonly number[], person: number, machine: Machine): Pick<OpenFolder, "accounts" | "groups"> | undefined {
  const others = othersThan(person, marks, machine);
  const lets = (mark: Mark, step: number, shift: 0 | 3): boolean => (mark.mode & (needs[step] << shift)) === needs[step] << shift;
  // An account a directory service holds is named in no file here, and passes where every folder lets the others pass.
  if (marks.every((mark, step) => lets(mark, step, 0) && (lets(mark, step, 3) || !others.some((account) => isMember(account, mark.gid))))) return { accounts: null };
  const accounts = others.filter((account) => marks.every((mark, step) => account.uid === mark.uid || lets(mark, step, isMember(account, mark.gid) ? 3 : 0))).map((account) => account.name);
  // Where the others do not pass, a member of the folder's group may whom no file here names.
  const gating = new Set(marks.filter((mark, step) => !lets(mark, step, 0)).map((mark) => mark.gid));
  const passesUnlisted = gating.size > 0 && marks.every((mark, step) => !gating.has(mark.gid) || lets(mark, step, 3)) && [...gating].every((gid) => isUnlisted(gid, machine));
  const groups = passesUnlisted ? [...gating].map((gid) => machine.groups().find((group) => group.gid === gid)?.name ?? `with the number ${gid}`) : [];
  return accounts.length === 0 && groups.length === 0 ? undefined : { accounts, ...(groups.length === 0 ? {} : { groups }) };
}

/** What is open of this folder to another account: reading it, and moving away what lies on the way to it. */
function judged(folder: string, machine: Machine, marksOf: (folder: string) => Mark): OpenFolder[] {
  const way = wayTo(folder);
  let marks: Mark[];
  try {
    marks = way.map(marksOf);
  } catch {
    return [];
  }
  const person = machine.uid ?? marks[marks.length - 1].uid;
  const ownerOf = (uid: number): Pick<OpenFolder, "owner"> =>
    uid === person ? {} : { owner: uid === ADMINISTRATOR ? "root" : (machine.accounts().find((account) => account.uid === uid)?.name ?? `with the number ${uid}`) };
  const aboveOf = (index: number): Pick<OpenFolder, "above"> => {
    const own = marks[index].uid === person ? -1 : marks.slice(0, index).map((mark) => mark.uid).lastIndexOf(person);
    return own < 0 ? {} : { above: way[own] };
  };
  const found: OpenFolder[] = [];
  const readers = whoGets(marks, marks.map(() => PASS), person, machine);
  if (readers !== undefined) found.push({ folder, ...readers, ...ownerOf(marks[marks.length - 1].uid), ...aboveOf(marks.length - 1) });
  marks.slice(0, -1).forEach((mark, index) => {
    const isKept = (mark.mode & STICKY) !== 0;
    // With the sticky mark only the folder's owner moves what another account holds in it.
    const upTo = marks.slice(0, index + 1);
    const needs = upTo.map((_mark, step) => (step === index && !isKept ? CHANGE : PASS));
    let writers = whoGets(upTo, needs, person, machine);
    if (isKept) {
      const owner = mark.uid === person ? undefined : othersThan(person, upTo, machine).find((account) => account.uid === mark.uid);
      const reaches = owner !== undefined && upTo.every((step) => step.uid === owner.uid || (step.mode & (isMember(owner, step.gid) ? PASS << 3 : PASS)) !== 0);
      writers = reaches ? { accounts: [owner.name] } : undefined;
    }
    if (writers !== undefined) found.push({ folder: way[index], ...writers, ...ownerOf(mark.uid), ...aboveOf(index), replaceable: way[index + 1] });
  });
  return found;
}

const isWithin = (path: string, folder: string): boolean => path === folder || path.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`);

const entriesOf = (folder: string): string[] => {
  try {
    return readdirSync(folder).map((name) => join(folder, name));
  } catch {
    return [];
  }
};

/** Whether a folder lies on a Windows drive as this system mounts it without keeping marks of its own there, so that `chmod` changes nothing. */
function isOnWindowsDrive(folder: string, mounts: readonly DriveMount[]): boolean {
  // The last of the deepest places is the one in force.
  const holding = mounts.filter((mount) => isWithin(folder, mount.place)).sort((first, second) => first.place.length - second.place.length).at(-1);
  if (holding === undefined) return false;
  const isDrive = holding.type === "drvfs" || (holding.type === "9p" && holding.options.includes("aname=drvfs"));
  return isDrive && !/(^|[,;])metadata([,;]|$)/.test(holding.options);
}

/** The places of an install that hold what a person wrote, each of which a link can put elsewhere. */
export function partsOfAPerson(rootDir: string, workspaces: readonly { dir: string; projectsDir?: string; personalDir?: string }[]): string[] {
  const inside = ["assistant", "assistant/host", "assistant/host/sessions", "workspaces"].map((part) => join(rootDir, part));
  const mounted = workspaces.flatMap((workspace) => [workspace.dir, workspace.projectsDir, workspace.personalDir]).filter((folder) => folder !== undefined);
  const codebases = join(rootDir, "codebases");
  return [rootDir, ...inside, ...entriesOf(join(rootDir, "workspaces")), codebases, ...entriesOf(codebases), ...mounted];
}

/** Each of the folders that another account can read, and each folder above one that another account can change, on their real paths. */
export function whoElseCanRead(folders: readonly string[], options: OpennessOptions = {}): OpenFolder[] {
  // Windows has no such marks.
  if ((options.platform ?? process.platform) === "win32") return [];
  let accounts: readonly Account[] | undefined;
  let groups: readonly Group[] | undefined;
  const machine: Machine = {
    uid: options.uid ?? process.getuid?.(),
    accounts: () => (accounts ??= (options.accounts ?? localAccounts)()),
    // A test that names its own accounts has its own groups or none.
    groups: () => (groups ??= (options.groups ?? (options.accounts === undefined ? localGroups : () => []))()),
  };
  const readable: OpenFolder[] = [];
  const changeable: OpenFolder[] = [];
  for (const folder of folders) {
    let real: string;
    try {
      real = realpathSync(folder);
    } catch {
      continue;
    }
    for (const found of judged(real, machine, options.marks ?? statSync)) {
      if (found.replaceable === undefined) {
        if (!readable.some((open) => isWithin(found.folder, open.folder))) readable.push(found);
      } else if (!changeable.some((open) => open.folder === found.folder)) changeable.push(found);
    }
  }
  const mounts = (options.mounts ?? localMounts)();
  return [...readable, ...changeable].map((found) => (isOnWindowsDrive(found.folder, mounts) ? { ...found, onWindowsDrive: true as const } : found));
}

const quoted = (word: string): string => `'${word.replaceAll("'", "'\\''")}'`;

/** The line that closes a folder to everyone but its owner. */
export const closingLine = (folder: string): string => `chmod go-rwx ${quoted(folder)}`;

const named = (kind: string, names: readonly string[]): string => `the ${names.length === 1 ? kind : `${kind}s`} ${names.join(", ")}`;

/** Whether others may pass the person's own folder and not list it: what lies in it is read by whoever knows its name. */
function isOnlyPassed(found: OpenFolder): boolean {
  if (found.owner !== undefined) return false;
  const mode = statSync(found.folder, { throwIfNoEntry: false })?.mode;
  return mode !== undefined && (mode & 0o044) === 0;
}

/** What is open, in one sentence; `path` and `name` draw a folder and a name for the place they are said in. */
export function openClaim(found: OpenFolder, path: (folder: string) => string = (folder) => folder, name: (text: string) => string = (text) => text): string {
  const accounts = found.accounts === null ? undefined : found.accounts.map(name);
  const who = accounts === undefined ? "every other account of this machine" : accounts.length === 0 ? undefined : named("account", accounts);
  const groups = found.groups === undefined ? undefined : named("group", found.groups.map(name));
  if (found.replaceable !== undefined) {
    const may = groups === undefined ? String(who) : `${who === undefined ? "" : `${who} and `}${groups}, whose members this machine does not all list`;
    return `The folder ${path(found.folder)} may be changed by ${may}, so ${path(found.replaceable)} can be moved away and another put in its place.`;
  }
  if (groups === undefined) return isOnlyPassed(found) ? `The folder ${path(found.folder)} can be entered by ${String(who)}, and what lies in it opened by name.` : `The folder ${path(found.folder)} can be read by ${String(who)}.`;
  if (who === undefined) return `The folder ${path(found.folder)} is open to ${groups}, and this machine does not list who is in it.`;
  return `The folder ${path(found.folder)} can be read by ${who}, and is open to ${groups}, of which this machine does not list every member.`;
}

/** What the person does: a line to type, or, where the folder is another account's, who has to do it. */
export function openRemedy(found: OpenFolder): { line: string } | { words: string } {
  if (found.onWindowsDrive === true) return { words: "It lies on a Windows drive, where this system cannot close a folder: what it holds has to move into your home." };
  if (found.above !== undefined) return { line: closingLine(found.above) };
  if (found.owner === undefined) return { line: found.replaceable === undefined ? closingLine(found.folder) : `chmod go-w ${quoted(found.folder)}` };
  const [whose, who] = found.owner === "root" ? ["the administrator", "the administrator"] : [`the account ${found.owner}`, `${found.owner} or the administrator`];
  return { words: `It belongs to ${whose}, not to the one this host runs as, so it cannot be closed from here: that takes ${who}.` };
}

export function openSentence(found: OpenFolder): string {
  const remedy = openRemedy(found);
  return `${openClaim(found)} ${"line" in remedy ? `To close it, type: ${remedy.line}` : remedy.words}`;
}
