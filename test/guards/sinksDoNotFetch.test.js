/**
 * A sink sends what the orchestrator gives it (ADR-021).
 *
 * So code of a sink imports nothing that can ask a bank: no API client, no HTTP
 * client and no read cache. Not their types either: a sink that names a client is
 * given one. It imports nothing of another sink.
 */

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { scanSourceTree, parseSource } from './sourceScanner';

const SINK = /^src\/(?:integrations\/([^/]+)\/)?sinks\/([^/]+)\//;
const ASKS = /^src\/(?:integrations\/[^/]+\/source\/(?:api|client|auraClient|graphql)|core\/(?:httpClient|readCache))$/;
const SOURCE = /^src\/integrations\/[^/]+\/source\//;

/** What was there before the rule. Entries go away, and none may be added. */
const STILL_THERE = [
  'canadalife/sinks/fistful/bankFacts.ts imports canadalife/sinks/monarch/transactions',
  'canadalife/sinks/fistful/bankFacts.ts imports canadalife/source/api',
  'canadalife/sinks/monarch/syncHooks.ts imports canadalife/sinks/fistful/bankFacts',
  'canadalife/sinks/monarch/syncHooks.ts imports canadalife/source/api',
  'canadalife/sinks/monarch/transactions.ts imports canadalife/source/api',
  'ia/sinks/fistful/bankFacts.ts imports ia/sinks/monarch/rowClassifier',
  'ia/sinks/fistful/bankFacts.ts imports ia/source/api',
  'ia/sinks/monarch/syncHooks.ts imports ia/sinks/fistful/bankFacts',
  'ia/sinks/monarch/syncHooks.ts imports ia/source/api',
  'mbna/sinks/fistful/bankFacts.ts imports mbna/source/api',
  'mbna/sinks/monarch/syncHooks.ts imports mbna/sinks/fistful/bankFacts',
  'mbna/sinks/monarch/syncHooks.ts imports mbna/source/api',
  'neo/sinks/fistful/bankFacts.ts imports neo/source/api',
  'neo/sinks/monarch/syncHooks.ts imports neo/sinks/fistful/bankFacts',
  'neo/sinks/monarch/syncHooks.ts imports neo/source/api',
  'neo/sinks/monarch/transactions.ts imports neo/source/api',
  'pcfinancial/sinks/fistful/bankFacts.ts imports pcfinancial/sinks/monarch/pendingMatching',
  'pcfinancial/sinks/fistful/bankFacts.ts imports pcfinancial/source/api',
  'pcfinancial/sinks/fistful/bankFacts.ts imports pcfinancial/source/transactionValidation',
  'pcfinancial/sinks/monarch/pendingMatching.ts imports pcfinancial/source/transactionValidation',
  'pcfinancial/sinks/monarch/syncHooks.ts imports pcfinancial/sinks/fistful/bankFacts',
  'pcfinancial/sinks/monarch/syncHooks.ts imports pcfinancial/source/api',
  'questrade/sinks/fistful/bankFacts.ts imports questrade/sinks/monarch/transactionRules',
  'questrade/sinks/fistful/bankFacts.ts imports questrade/source/api',
  'questrade/sinks/monarch/syncHooks.ts imports questrade/sinks/fistful/bankFacts',
  'questrade/sinks/monarch/syncHooks.ts imports questrade/source/api',
  'rogersbank/sinks/fistful/bankFacts.ts imports rogersbank/sinks/monarch/transactions',
  'rogersbank/sinks/fistful/bankFacts.ts imports rogersbank/source/api',
  'rogersbank/sinks/monarch/syncHooks.ts imports rogersbank/sinks/fistful/bankFacts',
  'rogersbank/sinks/monarch/syncHooks.ts imports rogersbank/source/api',
  'tdwebbroker/sinks/fistful/bankFacts.ts imports tdwebbroker/sinks/monarch/activity',
  'tdwebbroker/sinks/fistful/bankFacts.ts imports tdwebbroker/sinks/monarch/balanceHistory',
  'tdwebbroker/sinks/fistful/bankFacts.ts imports tdwebbroker/sinks/monarch/holdings',
  'tdwebbroker/sinks/fistful/bankFacts.ts imports tdwebbroker/sinks/monarch/pendingOrders',
  'tdwebbroker/sinks/fistful/bankFacts.ts imports tdwebbroker/source/activity',
  'tdwebbroker/sinks/fistful/bankFacts.ts imports tdwebbroker/source/api',
  'tdwebbroker/sinks/monarch/holdings.ts imports tdwebbroker/source/api',
  'tdwebbroker/sinks/monarch/syncHooks.ts imports tdwebbroker/sinks/fistful/bankFacts',
  'tdwebbroker/sinks/monarch/syncHooks.ts imports tdwebbroker/source/activity',
  'tdwebbroker/sinks/monarch/syncHooks.ts imports tdwebbroker/source/api',
  'wealthsimple/sinks/fistful/bankFacts.ts imports wealthsimple/sinks/monarch/balance',
  'wealthsimple/sinks/fistful/bankFacts.ts imports wealthsimple/sinks/monarch/holdings',
  'wealthsimple/sinks/fistful/bankFacts.ts imports wealthsimple/sinks/monarch/transactionRulesHelpers',
  'wealthsimple/sinks/fistful/bankFacts.ts imports wealthsimple/sinks/monarch/transactionsHelpers',
  'wealthsimple/sinks/fistful/bankFacts.ts imports wealthsimple/source/api',
  'wealthsimple/sinks/fistful/bankFacts.ts imports wealthsimple/source/client',
  'wealthsimple/sinks/fistful/bankFacts.ts imports wealthsimple/source/feed',
  'wealthsimple/sinks/monarch/balance.ts imports src/core/readCache',
  'wealthsimple/sinks/monarch/balance.ts imports wealthsimple/source/api',
  'wealthsimple/sinks/monarch/holdings.ts imports src/core/readCache',
  'wealthsimple/sinks/monarch/holdings.ts imports wealthsimple/source/api',
  'wealthsimple/sinks/monarch/syncHooks.ts imports wealthsimple/sinks/fistful/bankFacts',
  'wealthsimple/sinks/monarch/syncHooks.ts imports wealthsimple/source/client',
  'wealthsimple/sinks/monarch/syncHooks.ts imports wealthsimple/source/feed',
  'wealthsimple/sinks/monarch/transactions.ts imports wealthsimple/source/api',
  'wealthsimple/sinks/monarch/transactionsInvestment.ts imports wealthsimple/source/api',
  'wealthsimple/sinks/monarch/transactionsReconciliation.ts imports wealthsimple/source/api',
  'webull/sinks/fistful/bankFacts.ts imports webull/sinks/monarch/holdings',
  'webull/sinks/fistful/bankFacts.ts imports webull/sinks/monarch/statements',
  'webull/sinks/fistful/bankFacts.ts imports webull/sinks/monarch/transactions',
  'webull/sinks/fistful/bankFacts.ts imports webull/source/api',
  'webull/sinks/monarch/holdings.ts imports webull/source/api',
  'webull/sinks/monarch/statements.ts imports webull/source/api',
  'webull/sinks/monarch/syncHooks.ts imports webull/sinks/fistful/bankFacts',
  'webull/sinks/monarch/syncHooks.ts imports webull/source/api',
];

const shorten = (file) => file.replace('src/integrations/', '');
const resolve = (from, to) => path.posix.normalize(path.posix.join(path.posix.dirname(from), to));

/** The files that this one imports, or exports something of */
const listTargets = (sourceText, file) =>
  parseSource(sourceText, file).program.body.flatMap((node) =>
    node.source?.value.startsWith('.') ? [resolve(file, node.source.value)] : [],
  );

const known = new Map();
/**
 * Whether it asks a bank itself, or a file of the source that it uses does. A type
 * counts: code that names a client is given one, and asks with it.
 */
function canAsk(target) {
  if (ASKS.test(target)) return true;
  if (!SOURCE.test(target)) return false;
  if (!known.has(target)) {
    known.set(target, false);
    const file = `${target}.ts`;
    const targets = existsSync(file) ? listTargets(readFileSync(file, 'utf8'), file) : [];
    known.set(target, targets.some(canAsk));
  }
  return known.get(target);
}

function scan(sourceText, file) {
  const [, bank, sink] = SINK.exec(file) ?? [];
  if (!sink) return [];
  return listTargets(sourceText, file).flatMap((target) => {
    const [, otherBank, otherSink] = SINK.exec(`${target}/`) ?? [];
    const isOther = otherSink !== undefined && (otherSink !== sink || otherBank !== bank);
    return canAsk(target) || isOther ? [`${shorten(file)} imports ${shorten(target)}`] : [];
  });
}

describe('sinks', () => {
  it('get what they send, and ask nobody for it', () => {
    const { files, findings } = scanSourceTree(scan);
    expect(files.filter((file) => SINK.test(file)).length).toBeGreaterThan(50);
    expect(findings.sort()).toEqual([...STILL_THERE].sort());
  });

  it.each([
    ["import api from '../../source/api';", 1],
    ["import { type Api, createApi } from '../../source/api';", 1],
    ["export { readOnce } from '../../../../core/readCache';", 1],
    ["import { toRow } from '../fistful/rows';", 1],
    ["import type { Api } from '../../source/api';", 1],
    ["import { loadFeed } from '../../../wealthsimple/source/feed';", 1],
    ["import { fetchActivity } from '../../../tdwebbroker/source/activity';", 1],
    ["import { toRow } from './rows';", 0],
    ["import { splitRows } from '../../source/transactions';", 0],
  ])('finds what is wrong with %s', (text, count) => {
    expect(scan(text, 'src/integrations/mbna/sinks/monarch/one.ts')).toHaveLength(count);
  });
});
