/**
 * Date handling for TD WebBroker.
 *
 * TD writes dates as Eastern-time midnight timestamps
 * (`2026-01-15T00:00:00-0500`): they are dates, not instants, so the written
 * date is kept as is and never converted to the user's zone. Search requests
 * take the same format, with the Eastern offset of that day.
 *
 * @module integrations/tdwebbroker/source/dates
 */

const ISO_DATE = /^(\d{4}-\d{2}-\d{2})/;

/**
 * The written date of a TD timestamp.
 *
 * @param value - TD timestamp or date
 * @returns `YYYY-MM-DD`, or null when the value has no date
 */
export function tdDate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = value.match(ISO_DATE);
  return match ? match[1] : null;
}

/**
 * Eastern-time UTC offset on a date, as TD writes it.
 *
 * @param date - `YYYY-MM-DD`
 * @returns `-0500` in standard time, `-0400` in daylight time
 */
export function easternOffset(date: string): string {
  // Noon UTC on that date is the same calendar day in Toronto.
  const instant = new Date(`${date}T12:00:00Z`);
  const name =
    new Intl.DateTimeFormat('en-US', { timeZone: 'America/Toronto', timeZoneName: 'shortOffset' })
      .formatToParts(instant)
      .find((part) => part.type === 'timeZoneName')?.value || 'GMT-5';
  const match = name.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/);
  if (!match) return '-0500';
  return `${match[1]}${match[2].padStart(2, '0')}${match[3] || '00'}`;
}

/**
 * Format a date for a TD search request.
 *
 * @param date - `YYYY-MM-DD`
 * @param endOfDay - True for the last second of the day
 * @returns e.g. `2026-01-15T00:00:00-0500`
 */
export function toTdTimestamp(date: string, endOfDay = false): string {
  return `${date}T${endOfDay ? '23:59:59' : '00:00:00'}${easternOffset(date)}`;
}

/**
 * Shift a `YYYY-MM-DD` date by whole days (calendar arithmetic, no time zone).
 *
 * @param date - `YYYY-MM-DD`
 * @param days - Days to add (negative to subtract)
 * @returns `YYYY-MM-DD`
 */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Earliest start date the activity search accepts: two years back, plus a
 * day of margin (an older start fails with `T24.ERROR.TRANSACTION_EOD_SEARCH`).
 *
 * @param today - `YYYY-MM-DD`
 * @returns `YYYY-MM-DD`
 */
export function earliestActivityDate(today: string): string {
  const [y, m, d] = today.split('-').map(Number);
  const twoYearsBack = new Date(Date.UTC(y - 2, m - 1, d));
  return addDays(twoYearsBack.toISOString().slice(0, 10), 1);
}
