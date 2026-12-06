import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

/**
 * Setup-state model (M6, first-run-tutorial) — the grandfathering-aware state
 * behind the mandatory setup gate.
 *
 * Config-free like the card and activity modules: functions take an explicit
 * file path; the CLI resolves it from config. The reading is the whole point of
 * the gate:
 *  - file ABSENT      → complete (grandfathered — pre-gate installs, including
 *                       the operator's live repo, are never gated),
 *  - present + not completed and not skipped → gated (a fresh clone),
 *  - present + completed OR skipped           → ungated.
 * The clean template ships this file present + incomplete, so a fresh clone
 * starts gated; the operator's live repo does not carry it.
 */

/** Setup-state schema version, stamped on the file. */
export const SETUP_STATE_VERSION = 1;

/** Conventional location under the repo root (`.ai/` is already a root marker). */
export const SETUP_STATE_PATH = ".ai/setup-state.yaml";

export interface SkipProvenance {
  by: string;
  at: string;
  reason: string;
}

export interface SetupStateFile {
  v: number;
  completed: boolean;
  /** Per-act stamps: act id → ISO timestamp it completed. */
  acts: Record<string, string>;
  skip?: SkipProvenance;
}

export interface SetupState {
  /** Whether the state file exists at all (absent = grandfathered). */
  present: boolean;
  /** The gate's verdict: an absent, completed, or skipped install is not gated. */
  gated: boolean;
  completed: boolean;
  skipped: boolean;
  acts: Record<string, string>;
  skip?: SkipProvenance;
}

/** The state of a grandfathered (absent-file) install: complete, never gated. */
const GRANDFATHERED: SetupState = {
  present: false,
  gated: false,
  completed: true,
  skipped: false,
  acts: {},
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Read the setup state. A missing file is grandfathered (complete, ungated). A
 * malformed file is treated as an incomplete fresh clone (gated) rather than
 * silently ungating — the safe default is to route the user to /start-here.
 */
export async function readSetupState(statePath: string): Promise<SetupState> {
  let content: string;
  try {
    content = await readFile(statePath, "utf-8");
  } catch {
    return GRANDFATHERED;
  }

  let parsed: unknown;
  try {
    parsed = parseYaml(content);
  } catch {
    return { present: true, gated: true, completed: false, skipped: false, acts: {} };
  }
  if (!isRecord(parsed)) {
    return { present: true, gated: true, completed: false, skipped: false, acts: {} };
  }

  const completed = parsed.completed === true;
  const skip = isRecord(parsed.skip) &&
    typeof parsed.skip.by === "string" &&
    typeof parsed.skip.at === "string" &&
    typeof parsed.skip.reason === "string"
    ? { by: parsed.skip.by, at: parsed.skip.at, reason: parsed.skip.reason }
    : undefined;
  const skipped = skip !== undefined;
  const acts: Record<string, string> = {};
  if (isRecord(parsed.acts)) {
    for (const [act, ts] of Object.entries(parsed.acts)) {
      if (typeof ts === "string") acts[act] = ts;
    }
  }

  return { present: true, gated: !(completed || skipped), completed, skipped, acts, skip };
}

async function writeState(statePath: string, file: SetupStateFile): Promise<void> {
  await mkdir(dirname(statePath), { recursive: true });
  const tmpPath = `${statePath}.tmp`;
  await writeFile(tmpPath, stringifyYaml(file, { indent: 2 }), "utf-8");
  await rename(tmpPath, statePath);
}

/** Load the on-disk file shape (defaulting a fresh, incomplete one when absent). */
async function loadFile(statePath: string): Promise<SetupStateFile> {
  const state = await readSetupState(statePath);
  return {
    v: SETUP_STATE_VERSION,
    completed: state.completed && state.present,
    acts: { ...state.acts },
    ...(state.skip ? { skip: state.skip } : {}),
  };
}

/** Stamp one act as completed at `now`. Creates the file if absent. */
export async function stampAct(statePath: string, act: string, now: string): Promise<SetupStateFile> {
  const file = await loadFile(statePath);
  file.acts[act] = now;
  await writeState(statePath, file);
  return file;
}

/** Mark the whole setup complete (flipped at the intermission). */
export async function markComplete(statePath: string, now: string): Promise<SetupStateFile> {
  const file = await loadFile(statePath);
  file.completed = true;
  file.acts.intermission = file.acts.intermission ?? now;
  await writeState(statePath, file);
  return file;
}

/** Record an approval-gated expert skip with provenance; marks complete. */
export async function recordSkip(statePath: string, provenance: SkipProvenance): Promise<SetupStateFile> {
  const file = await loadFile(statePath);
  file.completed = true;
  file.skip = provenance;
  await writeState(statePath, file);
  return file;
}
