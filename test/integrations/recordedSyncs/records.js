/** Turns what two syncs did into text that shows well in a diff */

const json = (value) => (typeof value === 'string' ? value : JSON.stringify(value));

const describeCall = ([method, ...args]) => {
  const plain = args.filter((arg) => typeof arg !== 'object' || arg === null || Array.isArray(arg));
  const rows = args.filter((arg) => typeof arg === 'object' && arg !== null && !Array.isArray(arg));
  return [[method, ...plain.map(json)].join(' '), ...rows.map((row) => `  ${JSON.stringify(row)}`)];
};

const describeFistful = (sync) =>
  sync
    ? [
        `account ${JSON.stringify(sync.account)}`,
        ...sync.rows.map((row) => `row ${JSON.stringify(row)}`),
        ...sync.snapshots.map((snapshot) => `snapshot ${JSON.stringify(snapshot)}`),
        `finish ${JSON.stringify(sync.finish)}`,
      ]
    : ['nothing'];

export function toText(syncs) {
  const write = (describe) =>
    `${syncs.map((sync, index) => [`## Sync ${index + 1}`, ...describe(sync)].join('\n')).join('\n\n')}\n`;
  return {
    monarch: write(({ monarch, steps, lastSyncDate }) => [
      ...monarch.flatMap(describeCall),
      ...Object.entries(steps)
        .filter(([step]) => step !== 'fistful')
        .map(([step, state]) => `step ${step}: ${state.replaceAll('\n', ' ')}`),
      `synced up to ${lastSyncDate}`,
    ]),
    fistful: write(({ fistful }) => describeFistful(fistful)),
    // In no order: what is asked at the same time can come in any
    bank: write(({ bank }) =>
      bank
        .map(({ what, how, isSyncing }) => [isSyncing ? 'sync:' : 'before:', what, how].filter(Boolean).join(' '))
        .sort(),
    ),
  };
}

/**
 * Things that were asked for more than once: with the same words, or the same
 * list from another day on. What is asked before the sync, for the user to choose
 * a first day, does not count: the answer can take long.
 */
export function findRepeats(requests) {
  const starts = new Map();
  requests
    .filter(({ isNextPage, isSyncing }) => isSyncing && !isNextPage)
    .forEach(({ what }) => starts.set(what, (starts.get(what) ?? 0) + 1));
  return [...starts]
    .filter(([, count]) => count > 1)
    .map(([what, count]) => `${what} (${count})`)
    .sort();
}
