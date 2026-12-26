/**
 * Who may start, of the sessions that wait their turn, given those the host runs: how many work at once,
 * how many of one name, and which of those that wait for their person hold no place. No run is needed to
 * ask it anything.
 */

export interface LineRules {
  /** The most sessions that work at once. */
  atOnce: number;
  /** The most sessions of one name that work at once; no such limit without it. */
  atOncePerName?: number;
  /** How many waiting sessions of one name hold no place; 0 where every one keeps its place. */
  freedPerName: number;
}

export interface Running {
  name?: string;
  /** Set while the session waits for its person with nothing else at work. */
  isWaiting?: boolean;
}

export interface Lined {
  name?: string;
}

/** What a session in the line is told: where it stands, or that its name holds it back. */
export type Mark = { place: number; behindName?: undefined } | { place?: undefined; behindName: true };

interface Taken {
  all: number;
  /** By name; the sessions without one stand together. */
  ofName: Map<string | undefined, number>;
}

/**
 * The places in use: every session that runs, but of each name's waiting ones as many as the number. Which
 * of them those are changes nothing that is counted.
 */
export function placesTaken(rules: LineRules, running: readonly Running[]): Taken {
  const freed = new Map<string | undefined, number>();
  const taken: Taken = { all: 0, ofName: new Map() };
  for (const { name, isWaiting } of running) {
    const freedOfName = freed.get(name) ?? 0;
    if (isWaiting === true && freedOfName < rules.freedPerName) {
      freed.set(name, freedOfName + 1);
      continue;
    }
    taken.all += 1;
    taken.ofName.set(name, (taken.ofName.get(name) ?? 0) + 1);
  }
  return taken;
}

/** A session without a name is held back by the host's number alone. */
const hasRoom = (rules: LineRules, name: string | undefined, ofName: Taken["ofName"]): boolean => name === undefined || rules.atOncePerName === undefined || (ofName.get(name) ?? 0) < rules.atOncePerName;

/** Where in the line the session stands that starts next, the oldest whose name has room; -1 where none may. */
export function nextInLine(rules: LineRules, running: readonly Running[], line: readonly Lined[]): number {
  const taken = placesTaken(rules, running);
  return taken.all >= rules.atOnce ? -1 : line.findIndex(({ name }) => hasRoom(rules, name, taken.ofName));
}

/** Whether a session that is not in the line starts now: there is room for it, and nobody before it may start. */
export function startsAtOnce(rules: LineRules, running: readonly Running[], line: readonly Lined[], name: string | undefined): boolean {
  const taken = placesTaken(rules, running);
  return taken.all < rules.atOnce && hasRoom(rules, name, taken.ofName) && nextInLine(rules, running, line) === -1;
}

/** Each session of the line, the oldest first. One whose name has no room, or whose room goes to an older one of its name, is given no place. */
export function marksOf(rules: LineRules, running: readonly Running[], line: readonly Lined[]): Mark[] {
  const { ofName } = placesTaken(rules, running);
  let place = 0;
  return line.map(({ name }) => {
    const mark: Mark = hasRoom(rules, name, ofName) ? { place: ++place } : { behindName: true };
    ofName.set(name, (ofName.get(name) ?? 0) + 1);
    return mark;
  });
}
