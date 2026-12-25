/**
 * Step timer: how long each part of a sync took, for the debug log
 *
 * @module core/stepTimer
 */

import { debugLog } from './logger';

export interface StepTimer {
  /** Run `work` and count its time under `step`, also when it fails */
  measure: <T>(step: string, work: () => Promise<T>) => Promise<T>;
  /** Write one line with every step and the total */
  log: (label: string) => void;
}

const inSeconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

/** Start timing now */
export function createStepTimer(): StepTimer {
  const startedAt = Date.now();
  const steps: string[] = [];
  return {
    async measure(step, work) {
      const stepStartedAt = Date.now();
      try {
        return await work();
      } finally {
        steps.push(`${step} ${inSeconds(Date.now() - stepStartedAt)}`);
      }
    },
    log(label) {
      debugLog(`[timing] ${label}: ${[...steps, `total ${inSeconds(Date.now() - startedAt)}`].join(', ')}`);
    },
  };
}
