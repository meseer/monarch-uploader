/**
 * Tests for the tab suspension monitor (core/tabSuspension)
 */

import {
  startTabSuspensionMonitor,
  stopTabSuspensionMonitor,
  getTabSuspension,
  acknowledgeTabSuspension,
  TICK_INTERVAL_MS,
  SUSPENSION_GAP_MS,
} from '../../src/core/tabSuspension';

vi.mock('../../src/core/utils', () => ({
  debugLog: vi.fn(),
}));

let now;
let tick;
let win;

function createWindow() {
  const doc = document.implementation.createHTMLDocument('page');
  return {
    document: doc,
    setInterval: vi.fn((fn) => { tick = fn; return 7; }),
    clearInterval: vi.fn(),
  };
}

/** Freeze the page for `ms`, then resume it, as the browser would */
function freezeFor(doc, ms) {
  doc.dispatchEvent(new Event('freeze'));
  now += ms;
  doc.dispatchEvent(new Event('resume'));
}

/** Advance the clock and run the heartbeat, as the timer would */
function advance(ms) {
  now += ms;
  tick();
}

beforeEach(() => {
  now = 1_000_000;
  win = createWindow();
  startTabSuspensionMonitor({ win, now: () => now });
});

afterEach(() => {
  stopTabSuspensionMonitor(win);
});

describe('tab suspension monitor', () => {
  it('reports nothing while the heartbeat keeps its pace', () => {
    for (let i = 0; i < 10; i += 1) advance(TICK_INTERVAL_MS);

    expect(getTabSuspension()).toBeNull();
  });

  it('tolerates the minute-long delays of background-tab throttling', () => {
    advance(60_000);
    advance(65_000);

    expect(getTabSuspension()).toBeNull();
  });

  it('reports a sleep when the gap between ticks is long', () => {
    advance(TICK_INTERVAL_MS);
    advance(SUSPENSION_GAP_MS + 1);

    expect(getTabSuspension()).toEqual({
      detectedAt: now,
      reason: 'sleep',
      gapMs: SUSPENSION_GAP_MS + 1,
    });
  });

  it('notices a sleep before the next tick runs', () => {
    // Woken and asked straight away: the heartbeat has not ticked since
    now += 8 * 60 * 60_000;

    expect(getTabSuspension()).toEqual(expect.objectContaining({ reason: 'sleep' }));
  });

  it('reports a tab the browser froze for a long time', () => {
    freezeFor(win.document, SUSPENSION_GAP_MS + 1);

    expect(getTabSuspension()).toEqual({ detectedAt: now, reason: 'frozen', gapMs: SUSPENSION_GAP_MS + 1 });
  });

  it('ignores a short freeze, like a brief pause of a background tab', () => {
    freezeFor(win.document, 30_000);

    expect(getTabSuspension()).toBeNull();
  });

  it('ignores a resume with no freeze before it', () => {
    win.document.dispatchEvent(new Event('resume'));

    expect(getTabSuspension()).toBeNull();
  });

  it('labels a long timer gap during a freeze as frozen', () => {
    win.document.dispatchEvent(new Event('freeze'));
    now += SUSPENSION_GAP_MS + 1;

    expect(getTabSuspension()).toEqual(expect.objectContaining({ reason: 'frozen' }));
  });

  it('keeps the first suspension it noticed', () => {
    freezeFor(win.document, SUSPENSION_GAP_MS + 1);
    advance(SUSPENSION_GAP_MS + 1);

    expect(getTabSuspension()).toEqual(expect.objectContaining({ reason: 'frozen' }));
  });

  it('forgets a suspension once acknowledged, and notices the next one', () => {
    advance(SUSPENSION_GAP_MS + 1);
    acknowledgeTabSuspension();

    expect(getTabSuspension()).toBeNull();

    freezeFor(win.document, SUSPENSION_GAP_MS + 1);
    expect(getTabSuspension()).toEqual(expect.objectContaining({ reason: 'frozen' }));
  });

  it('starts only once', () => {
    startTabSuspensionMonitor({ win, now: () => now });

    expect(win.setInterval).toHaveBeenCalledTimes(1);
    expect(win.setInterval).toHaveBeenCalledWith(expect.any(Function), TICK_INTERVAL_MS);
  });

  it('stops listening when stopped', () => {
    stopTabSuspensionMonitor(win);
    freezeFor(win.document, SUSPENSION_GAP_MS + 1);

    expect(win.clearInterval).toHaveBeenCalledWith(7);
    expect(getTabSuspension()).toBeNull();
  });

  it('defaults to the page window and clock', () => {
    stopTabSuspensionMonitor(win);
    const setIntervalSpy = vi.spyOn(window, 'setInterval');

    startTabSuspensionMonitor();
    document.dispatchEvent(new Event('freeze'));
    document.dispatchEvent(new Event('resume'));

    expect(setIntervalSpy).toHaveBeenCalledWith(expect.any(Function), TICK_INTERVAL_MS);
    // An instant freeze on the real clock is short, so it is not reported
    expect(getTabSuspension()).toBeNull();
    stopTabSuspensionMonitor();
    setIntervalSpy.mockRestore();
  });
});
