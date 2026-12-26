/** How long the institution's session lasts, for the connection status. */

const RED = '#dc3545';
const YELLOW = '#ffc107';
const GREEN = '#28a745';

const MINUTES_PER_HOUR = 60;
const MINUTES_PER_DAY = 24 * MINUTES_PER_HOUR;

/** Minutes left before the session is shown as about to end */
const WARNING_MINUTES = 10;

function formatMinutes(minutes: number): string {
  if (minutes >= MINUTES_PER_DAY) {
    return `${Math.floor(minutes / MINUTES_PER_DAY)}d ${Math.floor((minutes % MINUTES_PER_DAY) / MINUTES_PER_HOUR)}h`;
  }
  if (minutes >= MINUTES_PER_HOUR) return `${Math.floor(minutes / MINUTES_PER_HOUR)}h ${minutes % MINUTES_PER_HOUR}m`;
  return `${minutes}m`;
}

/**
 * Text and color for a session with an end.
 *
 * @param status - Result of the auth handler's `checkStatus`, with `expiresAt` and `expired`
 * @param connected - Whether the last connection check succeeded
 * @returns Undefined when the usual text says enough
 */
export function createExpiryLabel(
  status: Record<string, unknown> | undefined,
  connected: boolean,
): { text: string; color: string } | undefined {
  if (status?.expired) return { text: 'Session expired', color: RED };
  const remainingMs = new Date(String(status?.expiresAt ?? '')).getTime() - Date.now();
  if (!connected || Number.isNaN(remainingMs)) return undefined;
  if (remainingMs <= 0) return { text: 'Session expired', color: RED };
  const minutes = Math.floor(remainingMs / 60000);
  return {
    text: `Connected (expires in ${formatMinutes(minutes)})`,
    color: minutes < WARNING_MINUTES ? YELLOW : GREEN,
  };
}
