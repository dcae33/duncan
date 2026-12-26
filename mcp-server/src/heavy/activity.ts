import { readFileSync, readdirSync, readlinkSync } from "node:fs";
import { SECRET_RULES } from "../product/scan.js";
import { killGroup } from "../utils/process-group.js";
import { UNSEEN } from "../utils/unseen-signs.js";

/**
 * What a running job does, measured by the heavy-run that started it: the processor time of the job
 * and of all it started, and the last it wrote. A reader elsewhere may live in another space of
 * process numbers, so it reads these from the job's entry and measures nothing itself.
 */

export interface ProcessSample {
  pid: number;
  ppid: number;
  group: number;
  session: number;
  /** In ticks since the machine started: with the number it names one process. */
  start: number;
  /** Processor time used, in ticks of a hundredth of a second, its ended and collected children's included. */
  ticks: number;
}

/** The processes of the job a leader started, or null where the system does not say what a process used. */
export type ProcessReader = (leader: number, start?: number) => ProcessSample[] | null;

export interface JobFields {
  /** Since when the job has used no processor time. */
  stillSince?: string;
  wroteAt?: string;
  lastLine?: string;
  /** The system does not say what the job used, so only its silence can be told. */
  isCpuUnknown?: boolean;
}

export const LINE_SIGNS = 160;
/** Kept from a line's start, far beyond what is shown of it: its sequences and unseen signs take room too. */
const LINE_KEPT_CHARS = 4000;
const TICK_MS = 10;
/** Less than this share of one processor is none: a process that only waits still ticks. */
const IDLE_SHARE = 0.01;
/** Colours and the other sequences a terminal acts on. */
const SEQUENCES = /\u001b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|[@-_])/g;

function sampleOf(pid: number): ProcessSample | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf-8");
    // The fields from the third on: the name before them may hold anything.
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    const ticks = [11, 12, 13, 14].reduce((sum, at) => sum + Number(fields[at]), 0);
    return { pid, ppid: Number(fields[1]), group: Number(fields[2]), session: Number(fields[3]), start: Number(fields[19]), ticks };
  } catch {
    return null;
  }
}

export const startedTick = (pid: number): number | undefined => sampleOf(pid)?.start;

/** Whether the number is in use by a process that started at another time than the job's. */
function isAnother(leader: number, start: number | undefined): boolean {
  const now = start === undefined ? undefined : startedTick(leader);
  return now !== undefined && now !== start;
}

/** The pipes a process writes its output into, as the system names them. */
export function outputsOf(pid: number): string[] {
  return [1, 2].flatMap((stream) => {
    try {
      const name = readlinkSync(`/proc/${pid}/fd/${stream}`);
      return /^(socket|pipe):/.test(name) ? [name] : [];
    } catch {
      return [];
    }
  });
}

/** Who still holds one of them, to be named and not ended: it may be anything by now. */
export function holdersOf(outputs: string[]): number[] {
  const holds = (pid: string): boolean => {
    try {
      return readdirSync(`/proc/${pid}/fd`).some((descriptor) => {
        try {
          return outputs.includes(readlinkSync(`/proc/${pid}/fd/${descriptor}`));
        } catch {
          return false;
        }
      });
    } catch {
      return false;
    }
  };
  try {
    return readdirSync("/proc").filter((name) => /^\d+$/.test(name) && Number(name) !== process.pid && holds(name)).map(Number);
  } catch {
    return [];
  }
}

/** The whole tree and not its first process: npm and npx stand idle above the tool, and a child may make a group of its own. */
export const readJobProcesses: ProcessReader = (leader, start) => {
  // A later process with the job's number is not the job, and neither is what it started.
  if (isAnother(leader, start)) return [];
  let names: string[];
  try {
    names = readdirSync("/proc");
  } catch {
    return null;
  }
  const all = names.filter((name) => /^\d+$/.test(name)).flatMap((name) => sampleOf(Number(name)) ?? []);
  if (!all.some((sample) => sample.pid === process.pid)) return null;
  const children = new Map<number, ProcessSample[]>();
  for (const sample of all) children.set(sample.ppid, [...(children.get(sample.ppid) ?? []), sample]);
  const found = new Map<number, ProcessSample>();
  const pending = all.filter((sample) => sample.pid === leader || sample.group === leader || sample.session === leader);
  for (let sample = pending.pop(); sample !== undefined; sample = pending.pop()) {
    if (found.has(sample.pid) || sample.pid === process.pid) continue;
    found.set(sample.pid, sample);
    pending.push(...(children.get(sample.pid) ?? []));
  }
  return [...found.values()];
};

/** Time enough to leave by itself, and less than the two seconds after which the night ends a heavy-run by force. */
const END_GRACE_MS = 1000;

/** End a job and all it started, those in groups of their own among them: each is looked at again, so that no later process with its number is ended. */
export async function endJob(leader: number, start?: number, read: ProcessReader = readJobProcesses): Promise<void> {
  if (isAnother(leader, start)) return;
  const own = read(leader, start) ?? [];
  const signalOutside = (signal: NodeJS.Signals): void => {
    for (const sample of own) {
      if (sample.group === leader || sampleOf(sample.pid)?.start !== sample.start) continue;
      try {
        process.kill(sample.pid, signal);
      } catch {
        // Gone meanwhile.
      }
    }
  };
  signalOutside("SIGTERM");
  await killGroup(leader, END_GRACE_MS);
  signalOutside("SIGKILL");
}

/** The password an address carries, which the rules for secrets do not look for. */
const ADDRESS_PASSWORD = /\b([a-z][a-z0-9+.-]*:\/\/[^\s/:@]*:)[^\s/]+(?=@)/gi;

function withoutSecrets(text: string): string {
  return SECRET_RULES.reduce(
    (line, rule) => line.replace(rule.regexp, (...found) => (rule.accept?.(found as unknown as RegExpExecArray) === false ? found[0] : "(hidden)")),
    text.replace(ADDRESS_PASSWORD, "$1(hidden)"),
  );
}

/** One line of another's words, safe to show and short. */
export function cleanLine(text: string): string {
  const shown = text.replace(SEQUENCES, "").replace(/\s+/g, " ").replace(UNSEEN, "").trim();
  // Hidden before the cut, which could otherwise leave the first half of a secret that no rule knows any more.
  return [...withoutSecrets(shown).replace(/"/g, "'")].slice(0, LINE_SIGNS).join("");
}

/** The last line of one stream, which may come in pieces. */
class LastLine {
  private open = "";
  private ended: string | undefined;

  take(text: string): void {
    text.split(/[\r\n]/).forEach((piece, index) => {
      if (index > 0) {
        if (cleanLine(this.open) !== "") this.ended = this.open;
        this.open = "";
      }
      this.open = (this.open + piece.slice(0, LINE_KEPT_CHARS)).slice(0, LINE_KEPT_CHARS);
    });
  }

  read(): string | undefined {
    return cleanLine(this.open) || (this.ended === undefined ? undefined : cleanLine(this.ended));
  }
}

export class JobActivity {
  private readonly lines = { stdout: new LastLine(), stderr: new LastLine() };
  private wroteMs: number | null = null;
  private lastStream: "stdout" | "stderr" = "stdout";
  private seen: { atMs: number; members: string; ticks: number } | null = null;
  /** Since when, by the clock that only runs forward, and the same moment as the wall clock had it. */
  private stillMs: number | null = null;
  private stillSinceWallMs = 0;
  private isCpuUnknown = false;

  wrote(stream: "stdout" | "stderr", text: string, nowMs: number): void {
    this.lines[stream].take(text);
    this.lastStream = stream;
    this.wroteMs = nowMs;
  }

  /** A process that ended took its count with it and one that started brought a new one: either is work. */
  observe(processes: ProcessSample[] | null, nowMs: number, wallMs: number = nowMs): void {
    this.isCpuUnknown = processes === null;
    if (processes === null || processes.length === 0) {
      this.seen = null;
      this.stillMs = null;
      return;
    }
    const members = processes.map((sample) => `${sample.pid}:${sample.start}`).sort().join(" ");
    const ticks = processes.reduce((sum, sample) => sum + sample.ticks, 0);
    const before = this.seen;
    this.seen = { atMs: nowMs, members, ticks };
    if (before === null) return;
    const used = (ticks - before.ticks) * TICK_MS;
    const isWork = members !== before.members || (used > 0 && used >= (nowMs - before.atMs) * IDLE_SHARE);
    if (isWork) this.stillMs = null;
    else if (this.stillMs === null) {
      this.stillMs = before.atMs;
      this.stillSinceWallMs = wallMs - (nowMs - before.atMs);
    }
  }

  /** How long the job has used no processor time, or null while it works or nobody can tell. */
  stillForMs(nowMs: number): number | null {
    return this.stillMs === null ? null : nowMs - this.stillMs;
  }

  fields(): JobFields {
    const lastLine = this.lines[this.lastStream].read();
    return {
      ...(this.stillMs === null ? {} : { stillSince: new Date(this.stillSinceWallMs).toISOString() }),
      ...(this.wroteMs === null ? {} : { wroteAt: new Date(this.wroteMs).toISOString() }),
      ...(lastLine === undefined ? {} : { lastLine }),
      ...(this.isCpuUnknown ? { isCpuUnknown: true } : {}),
    };
  }
}

/** What an entry says of a job that has stood still for a minute or more, or null: the same words for those who wait and for the owner. */
export function describeStillness(job: JobFields, nowMs: number, stillForMs?: number | null): string | null {
  const minutesSince = (time: string | undefined): number => (time === undefined ? NaN : Math.floor((nowMs - Date.parse(time)) / 60_000));
  const line = cleanLine(job.lastLine ?? "");
  const words = line === "" ? "" : `: "${line}"`;
  const wrote = minutesSince(job.wroteAt);
  // The owner gives its own measure, which no leap of the wall clock lengthens.
  const still = stillForMs === undefined ? minutesSince(job.stillSince) : Math.floor((stillForMs ?? NaN) / 60_000);
  if (still >= 1) return `has used no processor time for ${still} min, ${Number.isNaN(wrote) ? "it has written nothing" : `it last wrote ${wrote} min ago${words}`}`;
  if (job.isCpuUnknown === true && wrote >= 1) return `has written nothing for ${wrote} min${line === "" ? "" : `, its last line${words}`}`;
  return null;
}
