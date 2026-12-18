/**
 * Tab Suspension Monitor
 *
 * Notices when this page was suspended while it stayed open: the computer slept,
 * or the browser froze the tab. Syncing from such a page is risky under
 * Violentmonkey's Manifest V3 build. Its background service worker keeps each
 * tab's copy of the script's values in memory and builds it only when the page
 * loads; once the worker restarts (which a sleep makes likely), it silently
 * drops every `GM_setValue` from tabs loaded before the restart. The tab keeps
 * reading its own writes, so the sync looks successful, but the next page load
 * reads the old values and uploads the same transactions again.
 *
 * A page cannot ask the userscript manager whether its writes persist: every
 * `GM_getValue` reads the tab's own copy. So this module detects the condition
 * instead, from a gap between timer ticks much longer than the tick interval:
 * the computer slept, or the browser froze the tab (timers do not run while a
 * page is frozen). Background-tab throttling delays timers by about a minute at
 * most, so it stays under the threshold.
 *
 * The Page Lifecycle `freeze` and `resume` events only label the cause. Chrome
 * freezes background tabs briefly and often (Energy Saver, back/forward cache),
 * and a pause of a few seconds or a minute is no reason to warn: only a frozen
 * span as long as the timer threshold counts.
 *
 * @module core/tabSuspension
 */

import { debugLog } from './utils';

/** How often the heartbeat ticks */
export const TICK_INTERVAL_MS = 15_000;

/**
 * A gap longer than this between two ticks means the page was suspended.
 * Chrome's intensive throttling of hidden tabs delays timers to one run a
 * minute, so the threshold sits well above that.
 */
export const SUSPENSION_GAP_MS = 3 * 60_000;

export interface TabSuspension {
  /** When the suspension was noticed (ms since epoch) */
  detectedAt: number;
  /** What revealed it */
  reason: 'sleep' | 'frozen';
  /** How long the page was suspended (ms) */
  gapMs: number;
}

interface MonitorOptions {
  win?: Window;
  now?: () => number;
}

let suspension: TabSuspension | null = null;
let lastTick = 0;
let timerId: number | null = null;
let clock: () => number = () => Date.now();
let lifecycleTarget: Document | null = null;
/** When the page was last frozen, until it resumes */
let frozenAt: number | null = null;

function record(found: TabSuspension): void {
  if (suspension) return;
  suspension = found;
  debugLog('[tabSuspension] Page was suspended while open:', found);
}

/** Record a sleep if the time since the last tick is far beyond the tick interval. */
function checkGap(): void {
  const now = clock();
  const gap = now - lastTick;
  lastTick = now;
  if (gap > SUSPENSION_GAP_MS) {
    record({ detectedAt: now, reason: frozenAt === null ? 'sleep' : 'frozen', gapMs: gap });
  }
}

function handleFreeze(): void {
  frozenAt = clock();
}

/** Record a freeze only if it lasted as long as the timer threshold. */
function handleResume(): void {
  if (frozenAt === null) return;
  const now = clock();
  const frozenMs = now - frozenAt;
  frozenAt = null;
  if (frozenMs > SUSPENSION_GAP_MS) {
    record({ detectedAt: now, reason: 'frozen', gapMs: frozenMs });
  } else {
    debugLog('[tabSuspension] Ignoring a short freeze (ms):', frozenMs);
  }
}

/**
 * Start watching for suspensions. Safe to call more than once.
 *
 * @param options - Window and clock, for tests
 */
export function startTabSuspensionMonitor({ win = window, now = () => Date.now() }: MonitorOptions = {}): void {
  if (timerId !== null) return;
  clock = now;
  lastTick = clock();
  timerId = win.setInterval(checkGap, TICK_INTERVAL_MS);
  lifecycleTarget = win.document;
  lifecycleTarget.addEventListener('freeze', handleFreeze);
  lifecycleTarget.addEventListener('resume', handleResume);
}

/**
 * The suspension noticed since the page loaded (or since the last
 * acknowledgement), or null. Also checks the time since the last tick, so a
 * sync started right after waking is caught before the next tick runs.
 */
export function getTabSuspension(): TabSuspension | null {
  if (timerId !== null) checkGap();
  return suspension;
}

/** Forget the recorded suspension, once the user has chosen to go on anyway. */
export function acknowledgeTabSuspension(): void {
  suspension = null;
}

/** Stop the monitor and reset its state. For tests. */
export function stopTabSuspensionMonitor(win: Window = window): void {
  if (timerId !== null) win.clearInterval(timerId);
  lifecycleTarget?.removeEventListener('freeze', handleFreeze);
  lifecycleTarget?.removeEventListener('resume', handleResume);
  timerId = null;
  lifecycleTarget = null;
  frozenAt = null;
  suspension = null;
  lastTick = 0;
  clock = () => Date.now();
}
