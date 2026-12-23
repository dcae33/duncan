export const NIGHT_CLOCK_ENV = "AI_NIGHT_CLOCK";

/**
 * The clock of the night and of the commands that write a time. A fixture time in AI_NIGHT_CLOCK (an ISO
 * time, local when it has no zone) is where the clock starts and it then runs on at real speed, so jobs
 * that really take time have ordered, non-overlapping start and end times.
 */
export function createClock(fixture: string | undefined = process.env[NIGHT_CLOCK_ENV], realNow: () => Date = () => new Date()): () => Date {
  if (fixture === undefined || fixture.trim() === "") return realNow;
  const start = Date.parse(fixture.trim());
  if (Number.isNaN(start)) throw new Error(`${NIGHT_CLOCK_ENV} is not an ISO time: ${fixture}`);
  const anchor = realNow().getTime();
  return () => new Date(start + (realNow().getTime() - anchor));
}
