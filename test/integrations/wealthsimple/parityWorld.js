/** Fakes Wealthsimple's GraphQL and Monarch around one scenario, and records what a sync did. */
import monarchApi from '../../../src/api/monarch';
import { setWealthsimpleAuthCookie } from '../../helpers/wealthsimpleAuthCookie';

export const ACCOUNTS_KEY = 'wealthsimple_accounts_list';

const unwrap = (value) => {
  if (value instanceof Error) throw value;
  return value;
};
const money = (amount, currency = 'CAD') => ({ amount: String(amount), currency });
const order = (id) => ({
  id,
  status: 'posted',
  orderType: 'LIMIT',
  filledQuantity: 5,
  submittedQuantity: 5,
  averageFilledPrice: 2,
  filledTotalFee: 1,
  limitPrice: 2.5,
  timeInForce: 'DAY',
  optionMultiplier: 100,
  securityCurrency: 'CAD',
  filledAt: '2026-03-09T15:00:00Z',
});

/** GraphQL responses by operation */
export const respond = {
  FetchAllAccounts: (s) => ({
    identity: {
      accounts: {
        edges: [
          {
            node: {
              id: 'acc',
              status: 'open',
              archivedAt: null,
              unifiedAccountType: s.type,
              type: 'raw',
              nickname: 'My Account',
              currency: 'CAD',
              branch: 'WS',
              createdAt: s.createdAt ?? '2024-05-01T10:00:00Z',
            },
          },
        ],
        pageInfo: { hasNextPage: false },
      },
    },
  }),
  FetchCreditCardAccountSummary: (s) => ({
    creditCardAccount: {
      id: 'acc',
      creditLimit: s.creditLimit,
      balance: s.balance === null ? {} : { current: s.balance },
      currentCards: [{ cardNumberLast4Digits: '0000' }],
    },
  }),
  FetchAccountCombinedFinancialsPreload: (s) => ({
    accounts: [{ id: 'acc', financials: { currentCombined: { netLiquidationValueV2: money(s.balance) } } }],
  }),
  FetchIdentityHistoricalFinancials: (s, { startDate, endDate }) => ({
    identity: {
      financials: {
        historicalDaily: {
          edges: unwrap(s.history)
            .filter(([date]) => date >= startDate && (!endDate || date <= endDate))
            .map(([date, amount]) => ({ node: { date, netLiquidationValueV2: money(amount) } })),
        },
      },
    },
  }),
  FetchActivityFeedItems: (s) => ({
    activityFeedItems: {
      edges: unwrap(s.feed).map((node) => ({ node: { ...node } })),
      pageInfo: { hasNextPage: false },
    },
  }),
  FetchCreditCardActivity: (s, { id }) => ({ creditCardActivity: s.activity?.[id] ? { id, ...s.activity[id] } : null }),
  FetchSpendTransactions: (s, { transactionIds }) => ({
    spendTransactions: {
      edges: transactionIds.map((id) => ({ node: { id, hasReward: true, rewardAmount: 0.1, isForeign: false } })),
      pageInfo: {},
    },
  }),
  FetchFundingIntent: (s, { ids }) => ({
    searchFundingIntents: {
      edges: ids.map((id) => ({
        node: {
          id,
          transferMetadata: { memo: 'rent', message: 'thanks', autoDeposit: true, networkPaymentRefId: 'REF' },
        },
      })),
      pageInfo: {},
    },
  }),
  FetchFundingIntentStatusSummary: (s, { fundingIntentId: id }) => ({
    fundingIntentStatusSummary: { id, annotation: 'my annotation' },
  }),
  FetchInternalTransfer: (s, { id }) => ({ internalTransfer: { id, status: 'completed', annotation: 'savings goal' } }),
  FetchFundsTransfer: (s, { id }) => ({
    fundsTransfer: {
      id,
      status: 'completed',
      annotation: 'monthly',
      source: { bankAccount: { nickname: 'Chequing', accountNumber: '***9', institutionName: 'Example Bank' } },
    },
  }),
  FetchActivityByOrdersServiceOrderId: (s, { ordersServiceOrderId }) => ({
    account: {
      activityByOrdersServiceOrderId: {
        id: ordersServiceOrderId,
        quantity: 2,
        marketPrice: { amount: 5, currency: 'CAD' },
        currency: 'CAD',
        fxRate: 1,
      },
    },
  }),
  FetchSoOrdersExtendedOrder: (s, { externalId }) => ({ soOrdersExtendedOrder: order(externalId) }),
  FetchCryptoOrder: (s, { id }) => ({
    cryptoOrder: {
      id,
      quantity: 0.5,
      executedQuantity: 0.5,
      price: 20,
      executedValue: 10,
      fee: 0.1,
      swapFee: 0.2,
      totalCost: 10.1,
      currency: 'CAD',
    },
  }),
  FetchCorporateActionChildActivities: () => ({
    corporateActionChildActivities: {
      nodes: [
        { canonicalId: 'c1', assetName: 'Example Corp', assetSymbol: 'AAA', entitlementType: 'HOLD', quantity: 5 },
        { canonicalId: 'c2', assetName: 'Example Corp', assetSymbol: 'AAA', entitlementType: 'RECEIVE', quantity: 10 },
      ],
    },
  }),
  FetchShortOptionPositionExpiryDetail: (s, { id }) => ({
    shortOptionPositionExpiryDetail: {
      id,
      decision: 'ASSIGN',
      reason: 'IN_THE_MONEY',
      fxRate: 1,
      securityCurrency: 'CAD',
      deliverables: [
        { quantity: 100, securityId: 'sec-aaa' },
        { quantity: 6000, securityId: 'sec-s-cad' },
      ],
    },
  }),
  FetchSecurity: (s, { securityId }) => ({
    security: { id: securityId, currency: 'CAD', stock: { symbol: 'AAA', name: 'Example Corp' } },
  }),
  FetchIdentityPositions: (s) => ({
    identity: {
      financials: { current: { positions: { edges: unwrap(s.positions).map((node) => ({ node })), pageInfo: {} } } },
    },
  }),
  FetchAccountCurrentFinancialPositions: (s) => ({
    account: {
      financials: {
        current: { positions: { edges: unwrap(s.positions).map((p) => ({ node: { ...p, bookValue: money(100) } })) } },
      },
    },
  }),
  FetchAccountsWithBalance: (s) => {
    const { cad, usd } = unwrap(s.cash);
    const custodian = [
      ['sec-c-cad', cad],
      ['sec-c-usd', usd],
    ]
      .filter(([, quantity]) => quantity !== null)
      .map(([securityId, quantity]) => ({ securityId, quantity: String(quantity) }));
    return { accounts: [{ id: 'acc', custodianAccounts: [{ financials: { balance: custodian } }] }] };
  },
};

/** The order of rows in one CSV carries no meaning, and nor does its account name */
function readCsv(csv) {
  // Fields may be quoted and hold line breaks, which notes do
  const cells = [...csv.trimEnd().matchAll(/(?:"((?:[^"]|"")*)"|([^,"\n]*))(,|\n|$)/g)].filter((m) => m[0] !== '');
  const lines = [[]];
  cells.forEach(([, quoted, plain, end]) => {
    lines[lines.length - 1].push(quoted === undefined ? plain : quoted.replaceAll('""', '"'));
    if (end === '\n') lines.push([]);
  });
  const [header, ...rows] = lines;
  return rows
    .map((cellsOfRow) => {
      const row = Object.fromEntries(header.map((name, i) => [name, cellsOfRow[i]]).filter(([, value]) => value));
      delete row.Account;
      delete row['Account Name'];
      return row;
    })
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

/** Set up storage, the network and Monarch for a scenario */
export function setUpWorld(scenario) {
  const storage = new Map();
  const log = { requests: [], monarch: [], prompts: [], steps: {}, unexpected: [] };

  GM_deleteValue.mockImplementation((key) => {
    storage.delete(key);
  });
  GM_getValue.mockImplementation((key, fallback) => storage.get(key) ?? fallback);
  GM_setValue.mockImplementation((key, value) => {
    storage.set(key, value);
  });
  if (scenario.stored) {
    storage.set(
      ACCOUNTS_KEY,
      JSON.stringify([
        {
          wealthsimpleAccount: {
            id: 'acc',
            nickname: 'My Account',
            type: scenario.type,
            currency: 'CAD',
            createdAt: scenario.createdAt ?? '2024-05-01T10:00:00Z',
          },
          ...scenario.stored,
        },
      ]),
    );
  }
  setWealthsimpleAuthCookie();

  GM_xmlhttpRequest.mockImplementation(({ data, onload }) => {
    const { operationName, variables } = JSON.parse(data);
    log.requests.push(operationName);
    let reply;
    try {
      if (!respond[operationName]) log.unexpected.push(operationName);
      reply = { status: 200, responseText: JSON.stringify({ data: respond[operationName](scenario, variables) }) };
    } catch {
      reply = { status: 500, responseText: '' };
    }
    onload({ responseHeaders: '', ...reply });
  });

  const record = (method, result, describe = (...args) => args) => {
    monarchApi[method].mockImplementation(async (...args) => {
      log.monarch.push([method, ...describe(...args)]);
      return typeof result === 'function' ? result(...args) : result;
    });
  };
  const quiet = (method, result) =>
    monarchApi[method].mockImplementation(async (...args) => (typeof result === 'function' ? result(...args) : result));

  record('uploadBalance', true, (id, csv) => [id, readCsv(csv)]);
  record('uploadTransactions', true, (id, csv, { filename }) => [id, filename, readCsv(csv)]);
  record('setCreditLimit', (id, limit) => ({ id, limit }));
  record('setAccountLogo', true);
  record('updateTransaction', {});
  record('deleteTransaction', true);
  record('setTransactionTags', true);
  record('updateHolding', {});
  record('deleteHolding', true);
  let created = 0;
  record('createManualHolding', () => {
    created += 1;
    return { id: `h-new-${created}` };
  });
  quiet('getCreditLimit', 1);
  quiet('getCategoriesAndGroups', {
    categories: [
      { id: 'c1', name: 'Shopping' },
      { id: 'c2', name: 'Groceries' },
    ],
    categoryGroups: [],
  });
  quiet('getTagByName', (name) => (name === 'Pending' ? { id: 'tag-pending', name } : { id: `tag-${name}`, name }));
  quiet('getTransactionsList', () => ({
    results: scenario.pendingRows ?? [],
    totalCount: scenario.pendingRows?.length ?? 0,
  }));
  quiet('searchSecurities', (term) => [{ id: `ms-${term}`, ticker: term, name: term }]);
  quiet('listAccounts', []);
  quiet('getHoldings', () => ({
    aggregateHoldings: {
      edges: (scenario.holdings ?? []).map(([security, id, ticker]) => ({
        node: { security: { id: security }, holdings: [{ id, ticker, isManual: true }] },
      })),
    },
  }));
  quiet('getFilteredAccounts', () => {
    if (scenario.monarch === null) return [];
    const fields = scenario.monarch === undefined ? {} : unwrap(scenario.monarch);
    return [{ id: 'm-acc', displayName: 'Monarch Account', ...(scenario.stored?.monarchAccount ?? {}), ...fields }];
  });

  return { storage, log };
}

/** One line per call and per CSV row, which keeps the snapshot readable */
const describeCall = (call) =>
  call
    .flatMap((part) =>
      Array.isArray(part) && typeof part[0] === 'object' ? part.map((row) => `  ${JSON.stringify(row)}`) : [part],
    )
    .reduce(
      (lines, part) => {
        if (typeof part === 'string' && part.startsWith('  ')) return [...lines, part];
        return [
          ...lines.slice(0, -1),
          `${lines.at(-1)} ${typeof part === 'string' ? part : JSON.stringify(part)}`.trim(),
        ];
      },
      [''],
    );

/** Requests every sync makes; the rest fetch details, and must not be repeated for known transactions */
const ROUTINE = [
  'FetchAllAccounts',
  'FetchActivityFeedItems',
  'FetchAccountCombinedFinancialsPreload',
  'FetchCreditCardAccountSummary',
];

/** Everything written to Monarch, stored, asked and reported, as lines of text */
export function describeOutcome({ storage, log }) {
  expect(log.unexpected).toEqual([]);
  const requests = {};
  log.requests
    .filter((name) => !ROUTINE.includes(name))
    .sort()
    .forEach((name) => {
      requests[name] = (requests[name] ?? 0) + 1;
    });
  const [stored = {}] = JSON.parse(storage.get(ACCOUNTS_KEY) ?? '[]');
  const section = (title, lines) => (lines.length === 0 ? [] : [`${title}:`, ...lines.map((line) => `  ${line}`)]);
  const entries = (object = {}) =>
    Object.keys(object)
      .sort()
      .map((key) => `${key}: ${JSON.stringify(object[key])}`);
  return `\n${[
    ...section(
      'asked',
      log.prompts.map((prompt) => JSON.stringify(prompt)),
    ),
    ...section('Monarch', log.monarch.flatMap(describeCall)),
    ...section('steps', entries(log.steps)),
    ...section('summary', entries({ ...log.summary, ...log.balanceChange })),
    ...section('detail requests', entries(requests)),
    ...section('stored', entries(stored)),
  ].join('\n')}\n`;
}
