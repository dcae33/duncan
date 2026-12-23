const two = (value: number): string => String(value).padStart(2, "0");

/** The local calendar date, which names a night: the night of 26 to 27 October is 2026-10-27. */
export const localDateOf = (time: Date): string => `${time.getFullYear()}-${two(time.getMonth() + 1)}-${two(time.getDate())}`;

export const minutesOfDay = (time: Date): number => time.getHours() * 60 + time.getMinutes() + time.getSeconds() / 60;

/** Minutes since local midnight for a clock time such as "07:30". */
export const clockMinutes = (hours: number, minutes: number): number => hours * 60 + minutes;

/** The local time at a clock time on the same local date as the given time. */
export function atClock(time: Date, hours: number, minutes: number): Date {
  return new Date(time.getFullYear(), time.getMonth(), time.getDate(), hours, minutes, 0, 0);
}
