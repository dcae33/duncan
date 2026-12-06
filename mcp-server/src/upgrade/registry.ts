/**
 * The migration registry and runner.
 *
 * A migration is a deterministic change an engine version needs in the instance's own files: a file
 * move, a schema change, a path rewrite. Each carries an id, the engine version that introduces it,
 * a description, a plan step that returns the file operations it would perform without writing, and
 * an apply step. The registry keeps them in order. The runner computes which are pending from the
 * recorded state, applies them in order, records each id only after its apply finished, and stops at
 * the first failure with that migration unrecorded, so the next run starts where this one stopped.
 * A migration is idempotent: run again after it finished, it finds nothing to do.
 *
 * Upgrade notes are the cases a script cannot judge. They are written by people in UPGRADE.md at the
 * repository root, one `## {version}` section per engine version.
 *
 * Config-free like the other upgrade modules: the root and the domain arrive in a context. Nothing
 * here runs git.
 */

export class RegistryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RegistryError";
  }
}

/** What a migration would do to one path. `to` is set for a move. */
export interface FileOperation {
  /** A conflict is something the migration would refuse to apply over; apply throws while any remains. */
  kind: "create" | "move" | "rewrite" | "remove" | "conflict";
  /** Root-relative path, forward slashes. */
  path: string;
  to?: string;
  /** One line saying why, for the operator reading a dry run. */
  detail?: string;
}

export interface MigrationContext {
  rootDir: string;
  /** The domain whose projects folder a legacy install uses (default "it"). */
  domain: string;
}

/** What an applied migration reports: the paths it changed and what only the operator can do. */
export interface MigrationOutcome {
  changed: string[];
  needsOperator: string[];
}

export interface Migration {
  /** Unique, and sorted in the registry: 001-name, 002-name. */
  id: string;
  /** The engine version that introduces it (x.y.z). */
  version: string;
  description: string;
  /** The operations apply would perform, computed from what is on disk now. Writes nothing. */
  plan(context: MigrationContext): Promise<FileOperation[]>;
  /** Do the work. Throws to report failure. */
  apply(context: MigrationContext): Promise<MigrationOutcome>;
}

// ---------------------------------------------------------------------------
// Versions
// ---------------------------------------------------------------------------

const VERSION = /^(\d+)\.(\d+)\.(\d+)$/;

export function isVersion(text: string): boolean {
  return VERSION.test(text);
}

/** Negative when a is older than b, zero when equal, positive when newer. Throws on a text that is not x.y.z. */
export function compareVersions(a: string, b: string): number {
  const left = VERSION.exec(a);
  const right = VERSION.exec(b);
  if (!left) throw new RegistryError(`"${a}" is not a version (expected x.y.z)`);
  if (!right) throw new RegistryError(`"${b}" is not a version (expected x.y.z)`);
  for (let index = 1; index <= 3; index++) {
    const difference = Number(left[index]) - Number(right[index]);
    if (difference !== 0) return difference;
  }
  return 0;
}

// ---------------------------------------------------------------------------
// The registry
// ---------------------------------------------------------------------------

/**
 * Check a list of migrations is a valid registry: ids unique and in ascending order, versions valid
 * and never going down along the list. Returns the list so a caller can chain it.
 */
export function validateRegistry(migrations: readonly Migration[]): readonly Migration[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  migrations.forEach((migration, index) => {
    if (migration.id.trim() === "") problems.push(`migration ${index + 1} has no id`);
    if (seen.has(migration.id)) problems.push(`id "${migration.id}" is registered twice`);
    seen.add(migration.id);
    if (!isVersion(migration.version)) problems.push(`"${migration.id}": version "${migration.version}" is not x.y.z`);
    const previous = migrations[index - 1];
    if (previous) {
      if (migration.id <= previous.id) problems.push(`"${migration.id}" comes after "${previous.id}" but does not sort after it`);
      if (isVersion(previous.version) && isVersion(migration.version) && compareVersions(migration.version, previous.version) < 0) {
        problems.push(`"${migration.id}" introduces ${migration.version}, older than "${previous.id}" (${previous.version}) before it`);
      }
    }
  });
  if (problems.length > 0) throw new RegistryError(`Invalid migration registry: ${problems.join("; ")}`);
  return migrations;
}

/**
 * The migrations still to apply: not recorded, and introduced at or before the engine version being
 * upgraded to. A recorded id the registry does not know (from a newer engine) is ignored here.
 */
export function pendingMigrations(migrations: readonly Migration[], applied: readonly string[], engineVersion: string): Migration[] {
  validateRegistry(migrations);
  const done = new Set(applied);
  return migrations.filter((migration) => !done.has(migration.id) && compareVersions(migration.version, engineVersion) <= 0);
}

/** The recorded ids that belong to the registry and are within the engine version: what a re-run skips. */
export function skippedMigrations(migrations: readonly Migration[], applied: readonly string[], engineVersion: string): Migration[] {
  const done = new Set(applied);
  return migrations.filter((migration) => done.has(migration.id) && compareVersions(migration.version, engineVersion) <= 0);
}

export interface PlannedMigration {
  id: string;
  version: string;
  description: string;
  operations: FileOperation[];
}

/** The dry run: each pending migration with the operations it would perform. Writes nothing. */
export async function planMigrations(
  migrations: readonly Migration[],
  context: MigrationContext,
  applied: readonly string[],
  engineVersion: string,
): Promise<PlannedMigration[]> {
  const planned: PlannedMigration[] = [];
  for (const migration of pendingMigrations(migrations, applied, engineVersion)) {
    planned.push({
      id: migration.id,
      version: migration.version,
      description: migration.description,
      operations: await migration.plan(context),
    });
  }
  return planned;
}

export interface AppliedMigration {
  id: string;
  version: string;
  outcome: MigrationOutcome;
}

export interface FailedMigration {
  id: string;
  message: string;
  /** True when the migration finished but its id could not be recorded. A re-run applies it again, which is safe because migrations are idempotent. */
  finishedButNotRecorded: boolean;
}

export interface RunResult {
  applied: AppliedMigration[];
  /** Recorded ids this run did not repeat. */
  skipped: string[];
  /** The first migration that failed; the ones after it did not run. */
  failed?: FailedMigration;
  /** Ids that were pending when the run started and did not run because of the failure. */
  notRun: string[];
}

/**
 * Apply the pending migrations in order. `record` is called with an id only after that migration's
 * apply returned, and a throw from either stops the run with that id unrecorded.
 */
export async function runMigrations(
  migrations: readonly Migration[],
  context: MigrationContext,
  options: { applied: readonly string[]; engineVersion: string; record: (id: string) => void },
): Promise<RunResult> {
  const pending = pendingMigrations(migrations, options.applied, options.engineVersion);
  const result: RunResult = {
    applied: [],
    skipped: skippedMigrations(migrations, options.applied, options.engineVersion).map((migration) => migration.id),
    notRun: [],
  };
  for (const [index, migration] of pending.entries()) {
    let outcome: MigrationOutcome;
    try {
      outcome = await migration.apply(context);
    } catch (error) {
      result.failed = { id: migration.id, message: (error as Error).message, finishedButNotRecorded: false };
      result.notRun = pending.slice(index + 1).map((later) => later.id);
      return result;
    }
    try {
      options.record(migration.id);
    } catch (error) {
      result.failed = { id: migration.id, message: `finished, but its id could not be recorded: ${(error as Error).message}`, finishedButNotRecorded: true };
      result.notRun = pending.slice(index + 1).map((later) => later.id);
      return result;
    }
    result.applied.push({ id: migration.id, version: migration.version, outcome });
  }
  return result;
}

// ---------------------------------------------------------------------------
// Upgrade notes
// ---------------------------------------------------------------------------

export interface UpgradeNote {
  version: string;
  /** The section body, without its heading, trimmed. */
  text: string;
}

/** The sections of UPGRADE.md text: a `## x.y.z` heading (optionally followed by a date or title) opens one. */
export function parseUpgradeNotes(text: string): UpgradeNote[] {
  const notes: UpgradeNote[] = [];
  let current: { version: string; lines: string[] } | null = null;
  const close = () => {
    if (current) notes.push({ version: current.version, text: current.lines.join("\n").trim() });
    current = null;
  };
  for (const line of text.split(/\r?\n/)) {
    const heading = /^##\s+v?(\d+\.\d+\.\d+)(?=\s|$)/.exec(line);
    if (heading) {
      close();
      current = { version: heading[1], lines: [] };
    } else if (/^#{1,2}\s/.test(line)) {
      // Another heading of the same or a higher level ends the section without opening a version.
      close();
    } else if (current) {
      current.lines.push(line);
    }
  }
  close();
  return notes;
}

/** The notes for the versions after `from` up to and including `to`, oldest first. */
export function notesBetween(notes: readonly UpgradeNote[], from: string, to: string): UpgradeNote[] {
  return notes
    .filter((note) => compareVersions(note.version, from) > 0 && compareVersions(note.version, to) <= 0)
    .sort((a, b) => compareVersions(a.version, b.version));
}
