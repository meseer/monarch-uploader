/**
 * Invented Wealthsimple data for the parity test: one account per scenario.
 * `now` is fixed, so every date below is stable.
 */

export const NOW = '2026-03-10T20:00:00.000Z';

/** An activity feed item; amounts are positive, the sign is separate */
const item = (id, occurredOn, fields) => ({
  accountId: 'acc',
  canonicalId: `canonical-${id}`,
  externalCanonicalId: id,
  amount: 10,
  amountSign: 'negative',
  currency: 'CAD',
  occurredAt: `${occurredOn}T18:00:00.000000+00:00`,
  status: null,
  unifiedStatus: 'COMPLETED',
  ...fields,
});

const card = (id, day, fields = {}) =>
  item(id, day, {
    type: 'CREDIT_CARD',
    subType: 'PURCHASE',
    status: 'settled',
    unifiedStatus: null,
    spendMerchant: 'EXAMPLE SHOP #123',
    ...fields,
  });

const ROW = 'ownedByUser';
/** A row Monarch still holds as pending */
const pendingRow = (id, sourceId, date, amount, fields = {}) => ({
  id,
  date,
  amount,
  notes: `my note\nws-tx:${sourceId}`,
  merchant: { name: 'Example Shop' },
  tags: [{ id: 'tag-pending', name: 'Pending' }],
  [ROW]: { id: 'user-1' },
  ...fields,
});

const mapped = (fields = {}) => ({
  monarchAccount: { id: 'm-acc', displayName: 'Monarch Account' },
  syncEnabled: true,
  lastSyncDate: '2026-03-08',
  uploadedTransactions: [],
  ...fields,
});

const HISTORY = [
  ['2026-03-08', 900],
  ['2026-03-09', 950],
  ['2026-03-10', 999],
];

/** Every activity type an investment account can hold, newest first */
const INVESTMENT_FEED = [
  item('order-crypto-buy', '2026-03-10', {
    type: 'CRYPTO_BUY',
    subType: 'MARKET_ORDER',
    assetSymbol: 'BTC',
    assetQuantity: 0.5,
  }),
  item('order-crypto-swap', '2026-03-10', {
    type: 'CRYPTO_BUY',
    subType: 'SWAP_MARKET_ORDER',
    assetSymbol: 'ETH',
    counterAssetSymbol: 'BTC',
  }),
  item('order-crypto-sell', '2026-03-10', {
    type: 'CRYPTO_SELL',
    subType: 'MARKET_ORDER',
    amountSign: 'positive',
    assetSymbol: 'BTC',
    assetQuantity: 0.1,
  }),
  item('order-managed-buy', '2026-03-10', { type: 'MANAGED_BUY', assetSymbol: 'ZZZ', assetQuantity: 2 }),
  item('order-managed-sell', '2026-03-10', {
    type: 'MANAGED_SELL',
    amountSign: 'positive',
    assetSymbol: 'ZZZ',
    assetQuantity: 1,
  }),
  item('diy-buy', '2026-03-10', {
    type: 'DIY_BUY',
    subType: 'LIMIT_ORDER',
    assetSymbol: 'AAA',
    assetQuantity: 5,
    currency: 'USD',
  }),
  item('diy-sell-pending', '2026-03-10', {
    type: 'DIY_SELL',
    subType: 'MARKET_ORDER',
    unifiedStatus: 'IN_PROGRESS',
    amountSign: 'positive',
    assetSymbol: 'AAA',
    assetQuantity: 1,
  }),
  item('diy-buy-rejected', '2026-03-10', { type: 'DIY_BUY', unifiedStatus: 'REJECTED', assetSymbol: 'AAA' }),
  item('options-buy', '2026-03-09', {
    type: 'OPTIONS_BUY',
    subType: 'LIMIT_ORDER',
    assetSymbol: 'AAA',
    assetQuantity: 1,
    strikePrice: 50,
    contractType: 'CALL',
    expiryDate: '2026-06-19',
  }),
  item('options-sell', '2026-03-09', {
    type: 'OPTIONS_SELL',
    subType: 'LIMIT_ORDER',
    amountSign: 'positive',
    assetSymbol: 'AAA',
    assetQuantity: 1,
    strikePrice: 60,
    contractType: 'PUT',
    expiryDate: '2026-06-19',
  }),
  item('options-assign', '2026-03-09', {
    type: 'OPTIONS_ASSIGN',
    assetSymbol: 'AAA',
    assetQuantity: 1,
    strikePrice: 60,
    contractType: 'PUT',
    expiryDate: '2026-03-06',
  }),
  item('options-expiry', '2026-03-09', {
    type: 'OPTIONS_SHORT_EXPIRY',
    amount: null,
    assetSymbol: 'AAA',
    assetQuantity: 1,
    strikePrice: 70,
    contractType: 'CALL',
    expiryDate: '2026-03-06',
  }),
  item('dividend', '2026-03-09', {
    type: 'DIVIDEND',
    subType: 'DIY_DIVIDEND',
    amountSign: 'positive',
    assetSymbol: 'AAA',
    assetQuantity: 5,
    payableDate: '2026-03-08',
    grossDividendRate: 0.5,
    withholdingTaxAmount: 1,
  }),
  item('split', '2026-03-09', {
    type: 'CORPORATE_ACTION',
    subType: 'SUBDIVISION',
    amount: null,
    assetSymbol: 'AAA',
    assetQuantity: 5,
  }),
  item('interest', '2026-03-09', { type: 'INTEREST', subType: 'FPL_INTEREST', amountSign: 'positive' }),
  item('fee', '2026-03-09', { type: 'FEE', subType: 'MANAGEMENT_FEE', status: 'settled', unifiedStatus: 'COMPLETED' }),
  item('refund', '2026-03-09', {
    type: 'REFUND',
    subType: 'TRANSFER_FEE_REFUND',
    amountSign: 'positive',
    status: 'settled',
  }),
  item('grant', '2026-03-09', { type: 'RESP_GRANT', status: 'settled', amountSign: 'positive' }),
  item('tax', '2026-03-09', { type: 'NON_RESIDENT_TAX', status: 'settled' }),
  item('reimbursement', '2026-03-09', {
    type: 'REIMBURSEMENT',
    subType: 'ETF_REBATE',
    status: 'settled',
    amountSign: 'positive',
  }),
  item('transfer-in', '2026-03-08', {
    type: 'INSTITUTIONAL_TRANSFER_INTENT',
    subType: 'TRANSFER_IN',
    amountSign: 'positive',
    institutionName: 'Example Bank',
  }),
  item('funding_intent-eft', '2026-03-08', { type: 'DEPOSIT', subType: 'EFT', amountSign: 'positive' }),
  item('funding_intent-internal', '2026-03-08', {
    type: 'INTERNAL_TRANSFER',
    subType: 'DESTINATION',
    status: 'settled',
    amountSign: 'positive',
    opposingAccountId: 'other',
  }),
  item('mystery', '2026-03-08', { type: 'BRAND_NEW_TYPE', subType: 'UNKNOWN', assetSymbol: 'AAA' }),
];

const CASH_FEED = [
  item('funding_intent-et-out', '2026-03-10', {
    type: 'WITHDRAWAL',
    subType: 'E_TRANSFER',
    eTransferName: 'Sample Person',
    eTransferEmail: 'sample@example.com',
  }),
  item('funding_intent-et-in', '2026-03-10', {
    type: 'DEPOSIT',
    subType: 'E_TRANSFER',
    amountSign: 'positive',
    unifiedStatus: 'IN_PROGRESS',
    eTransferName: 'Sample Person',
  }),
  item('prepaid-1', '2026-03-10', {
    type: 'SPEND',
    subType: 'PREPAID',
    status: 'settled',
    unifiedStatus: null,
    spendMerchant: 'EXAMPLE CAFE',
  }),
  item('prepaid-2', '2026-03-10', {
    type: 'SPEND',
    subType: 'PREPAID',
    status: 'authorized',
    unifiedStatus: null,
    spendMerchant: 'EXAMPLE STORE',
  }),
  item('aft-in', '2026-03-09', {
    type: 'DEPOSIT',
    subType: 'AFT',
    amountSign: 'positive',
    aftOriginatorName: 'Example Employer',
    aftTransactionType: 'payroll',
    aftTransactionCategory: 'payroll',
  }),
  item('aft-out', '2026-03-09', {
    type: 'WITHDRAWAL',
    subType: 'AFT',
    aftOriginatorName: 'Example Insurer',
    aftTransactionType: 'insurance',
    aftTransactionCategory: 'insurance',
  }),
  item('funding_intent-move', '2026-03-09', {
    type: 'INTERNAL_TRANSFER',
    subType: 'SOURCE',
    opposingAccountId: 'other',
  }),
  item('overdraft', '2026-03-09', { type: 'OVERDRAFT_TRANSFER', subType: 'DESTINATION', amountSign: 'positive' }),
  item('bill', '2026-03-09', {
    type: 'WITHDRAWAL',
    subType: 'BILL_PAY',
    billPayCompanyName: 'Example Hydro',
    billPayPayeeNickname: 'Hydro',
    redactedExternalAccountNumber: '***1',
  }),
  item('cash-interest', '2026-03-09', { type: 'INTEREST', amountSign: 'positive' }),
  item('card-payment', '2026-03-08', { type: 'CREDIT_CARD_PAYMENT' }),
  item('bonus', '2026-03-08', { type: 'PROMOTION', subType: 'INCENTIVE_BONUS', amountSign: 'positive' }),
  item('cashback', '2026-03-08', {
    type: 'REIMBURSEMENT',
    subType: 'CASHBACK',
    amountSign: 'positive',
    rewardProgram: 'CREDIT_CARD_CASHBACK',
  }),
  item('atm', '2026-03-08', { type: 'REIMBURSEMENT', subType: 'ATM', amountSign: 'positive' }),
  item('p2p', '2026-03-08', { type: 'P2P_PAYMENT', subType: 'SEND', p2pHandle: '$sample', p2pMessage: 'lunch' }),
  item('funding_intent-cash-eft', '2026-03-08', { type: 'DEPOSIT', subType: 'EFT', amountSign: 'positive' }),
];

const POSITIONS = [
  {
    id: 'p1',
    quantity: '5',
    averagePrice: { amount: '20' },
    totalValue: { amount: '110' },
    security: { id: 'sec-aaa', securityType: 'EQUITY', stock: { symbol: 'AAA', name: 'Example Corp' } },
  },
  {
    id: 'p2',
    quantity: '0.5',
    averagePrice: { amount: '100' },
    security: { id: 'sec-btc', securityType: 'CRYPTOCURRENCY', stock: { symbol: 'BTC', name: 'Bitcoin' } },
  },
  {
    id: 'p3',
    quantity: '-1',
    averagePrice: { amount: '3' },
    security: {
      id: 'sec-opt',
      securityType: 'OPTION',
      stock: { symbol: 'AAA' },
      optionDetails: { osiSymbol: 'AAA   260619C00050000' },
    },
  },
];
const HOLDINGS_MAPPED = {
  'sec-aaa': { securityId: 'ms-aaa', holdingId: 'h-aaa', symbol: 'AAA' },
  'sec-gone': { securityId: 'ms-gone', holdingId: 'h-gone', symbol: 'GONE' },
};
const MONARCH_HOLDINGS = [
  ['ms-aaa', 'h-aaa', 'AAA'],
  ['ms-gone', 'h-gone', 'GONE'],
];
const investment = (fields = {}) =>
  mapped({
    monarchAccount: {
      id: 'm-acc',
      displayName: 'Monarch Account',
      isManual: true,
      manualInvestmentsTrackingMethod: 'holdings',
    },
    holdingsMappings: HOLDINGS_MAPPED,
    ...fields,
  });

/**
 * Per scenario: account `type`, `stored` entry (null = never seen), `feed`
 * (newest first, or an Error), and what differs from the defaults in parityWorld.
 */
export const SCENARIOS = {
  'credit card: first sync, balance rebuilt': {
    type: 'CREDIT_CARD',
    stored: null,
    balance: 60,
    creditLimit: 5000,
    feed: [
      card('cc-3', '2026-03-10', { status: 'authorized', subType: 'PURCHASE' }),
      card('cc-2', '2026-03-09', { subType: 'PAYMENT', amountSign: 'positive', amount: 40 }),
      card('cc-1', '2026-03-05', { amount: 90 }),
      card('cc-declined', '2026-03-05', { status: 'declined' }),
    ],
    createdAt: '2026-03-04T10:00:00Z',
  },
  'credit card: first sync, today only': {
    type: 'CREDIT_CARD',
    stored: null,
    balance: 60,
    creditLimit: null,
    picker: { date: '2026-03-06', reconstructBalance: false },
    feed: [card('cc-1', '2026-03-07')],
    createdAt: '2026-03-04T10:00:00Z',
  },
  'credit card: later sync from the checkpoint': {
    type: 'CREDIT_CARD',
    balance: 60,
    creditLimit: 5000,
    stored: mapped({
      balanceCheckpoint: { date: '2026-03-07', amount: -30 },
      lastSyncedCreditLimit: 4000,
      uploadedTransactions: [{ id: 'cc-1', date: '2026-03-07' }],
    }),
    feed: [
      card('cc-3', '2026-03-10', { subType: 'CASH_WITHDRAWAL' }),
      card('cc-2', '2026-03-09', { spendMerchant: 'FOREIGN SHOP', amount: 20 }),
      card('cc-1', '2026-03-07'),
    ],
    activity: {
      'cc-2': {
        isForeign: true,
        originalAmount: 15,
        originalCurrency: 'usd',
        foreignExchangeRate: 1.33,
        hasReward: true,
        rewardAmount: 0.4,
        rewardRate: 0.02,
      },
    },
  },
  'credit card: pending rows settle, stay, vanish and get refused': {
    type: 'CREDIT_CARD',
    balance: 60,
    creditLimit: 5000,
    stored: mapped({
      lastSyncedCreditLimit: 5000,
      uploadedTransactions: ['cc-a', 'cc-b', 'cc-c', 'cc-d'].map((id) => ({ id, date: '2026-03-08' })),
    }),
    // cc-a settled under its ID plus a suffix
    feed: [
      card('cc-b', '2026-03-09', { status: 'authorized' }),
      card('cc-a-0tk4', '2026-03-08', { amount: 12, spendMerchant: 'EXAMPLE SHOP FINAL' }),
      card('cc-d', '2026-03-08', { status: 'reversed' }),
    ],
    pendingRows: [
      pendingRow('m-1', 'cc-a', '2026-03-07', -10),
      pendingRow('m-2', 'cc-b', '2026-03-09', -10),
      pendingRow('m-3', 'cc-c', '2026-03-08', -10),
      pendingRow('m-4', 'cc-d', '2026-03-08', -10),
      pendingRow('m-5', 'none', '2026-03-08', -10, { notes: 'typed by hand' }),
    ],
    activity: {
      'cc-a-0tk4': { isForeign: true, originalAmount: 9, originalCurrency: 'EUR', foreignExchangeRate: 1.5 },
    },
  },
  'credit card: feed fails': {
    type: 'CREDIT_CARD',
    balance: 60,
    creditLimit: 5000,
    stored: mapped({ balanceCheckpoint: { date: '2026-03-10', amount: -30 } }),
    feed: new Error('down'),
    pendingRows: [pendingRow('m-1', 'cc-a', '2026-03-07', -10)],
  },
  'credit card: feed is empty': {
    type: 'CREDIT_CARD',
    balance: 60,
    creditLimit: 5000,
    stored: mapped(),
    feed: [],
    pendingRows: [pendingRow('m-1', 'cc-a', '2026-03-07', -10)],
  },
  'credit card: balance fails': {
    type: 'CREDIT_CARD',
    balance: null,
    creditLimit: 5000,
    stored: mapped(),
    feed: [card('cc-1', '2026-03-09')],
  },
  'credit card: pending ones left out': {
    type: 'CREDIT_CARD',
    balance: 60,
    creditLimit: 5000,
    stored: mapped({ includePendingTransactions: false, stripStoreNumbers: false }),
    feed: [card('cc-2', '2026-03-10', { status: 'authorized' }), card('cc-1', '2026-03-09')],
    pendingRows: [pendingRow('m-1', 'cc-1', '2026-03-08', -10)],
  },
  'line of credit': {
    type: 'PORTFOLIO_LINE_OF_CREDIT',
    balance: 500,
    stored: mapped({ balanceCheckpoint: { date: '2026-03-08', amount: 480 } }),
    feed: [
      item('loc-2', '2026-03-10', { type: 'INTEREST', amount: 5 }),
      item('loc-1', '2026-03-09', { type: 'INTERNAL_TRANSFER', subType: 'SOURCE', status: 'settled', amount: 20 }),
    ],
  },
  'cash: every rule': {
    type: 'CASH',
    balance: 999,
    history: [['2026-03-08', -5], ...HISTORY.slice(1)],
    stored: mapped(),
    feed: CASH_FEED,
  },
  'cash: first sync': {
    type: 'CASH',
    balance: 999,
    history: HISTORY,
    stored: null,
    feed: CASH_FEED.slice(4, 6),
    createdAt: '2026-03-08T10:00:00Z',
  },
  'cash: pending rows settle': {
    type: 'CASH',
    balance: 999,
    history: HISTORY,
    stored: mapped({ uploadedTransactions: [{ id: 'funding_intent-et-out', date: '2026-03-09' }] }),
    feed: CASH_FEED.slice(0, 1),
    pendingRows: [pendingRow('m-1', 'funding_intent-et-out', '2026-03-09', -10)],
  },
  'cash: history fails': {
    type: 'CASH',
    balance: 999,
    history: new Error('down'),
    stored: mapped(),
    feed: CASH_FEED.slice(4, 6),
  },
  savings: {
    type: 'HISA_PORTFOLIO_NON_REGISTERED',
    balance: 999,
    history: HISTORY,
    stored: mapped(),
    feed: CASH_FEED.slice(9, 10),
  },
  'self-directed: every rule': {
    type: 'SELF_DIRECTED_NON_REGISTERED',
    balance: 1000,
    history: HISTORY,
    stored: investment(),
    feed: INVESTMENT_FEED,
    positions: POSITIONS,
    holdings: MONARCH_HOLDINGS,
    cash: { cad: 100, usd: -5 },
  },
  'self-directed: unknown activity left uncategorized': {
    type: 'SELF_DIRECTED_TFSA',
    balance: 1000,
    history: HISTORY,
    stored: investment({ skipCategorization: true }),
    feed: INVESTMENT_FEED.slice(-1),
    positions: [],
    holdings: MONARCH_HOLDINGS,
    cash: { cad: 100, usd: null },
  },
  'self-directed: pending trade settles, dividend is paid': {
    type: 'SELF_DIRECTED_RRSP',
    balance: 1000,
    history: HISTORY,
    stored: investment(),
    positions: POSITIONS.slice(0, 1),
    holdings: MONARCH_HOLDINGS,
    cash: { cad: 0, usd: null },
    feed: INVESTMENT_FEED.filter((tx) => ['diy-buy', 'dividend'].includes(tx.externalCanonicalId)),
    pendingRows: [pendingRow('m-1', 'diy-buy', '2026-03-09', -9), pendingRow('m-2', 'dividend', '2026-03-09', 10)],
  },
  'self-directed: first sync': {
    type: 'SELF_DIRECTED_TFSA',
    balance: 1000,
    history: HISTORY,
    stored: null,
    feed: INVESTMENT_FEED.slice(-4),
    positions: [],
    cash: { cad: 10, usd: null },
    createdAt: '2025-01-02T10:00:00Z',
  },
  'self-directed: positions fail': {
    type: 'SELF_DIRECTED_TFSA',
    balance: 1000,
    history: HISTORY,
    stored: investment(),
    feed: [],
    positions: new Error('down'),
    holdings: MONARCH_HOLDINGS,
    cash: { cad: 10, usd: null },
  },
  'self-directed: cash fails': {
    type: 'SELF_DIRECTED_TFSA',
    balance: 1000,
    history: HISTORY,
    stored: investment(),
    feed: [],
    positions: POSITIONS.slice(0, 1),
    holdings: MONARCH_HOLDINGS,
    cash: new Error('down'),
  },
  managed: {
    type: 'MANAGED_TFSA',
    balance: 1000,
    history: HISTORY,
    stored: investment(),
    feed: INVESTMENT_FEED.slice(3, 5),
    positions: POSITIONS.slice(0, 1),
    holdings: MONARCH_HOLDINGS,
    cash: { cad: 10, usd: null },
  },
  crypto: {
    type: 'SELF_DIRECTED_CRYPTO',
    balance: 1000,
    history: HISTORY,
    stored: investment({ holdingsMappings: {} }),
    feed: INVESTMENT_FEED.slice(0, 3),
    positions: POSITIONS.slice(1, 2),
    cash: { cad: 10, usd: null },
  },
  'balance-only Monarch account': {
    type: 'SELF_DIRECTED_TFSA',
    balance: 1000,
    history: HISTORY,
    stored: mapped(),
    monarch: { isManual: true, manualInvestmentsTrackingMethod: 'balances' },
    feed: [],
    positions: POSITIONS,
  },
  'type we do not know': {
    type: 'BRAND_NEW_ACCOUNT',
    balance: 1000,
    history: HISTORY,
    stored: mapped(),
    feed: CASH_FEED.slice(0, 1),
  },
  'Monarch account was deleted': {
    type: 'CASH',
    balance: 999,
    history: HISTORY,
    stored: mapped(),
    monarch: null,
    feed: [],
  },
  'Monarch account cannot be checked': {
    type: 'CASH',
    balance: 999,
    history: HISTORY,
    stored: mapped(),
    monarch: new Error('down'),
    feed: [],
  },
  'user skips the account': {
    type: 'CASH',
    balance: 999,
    history: HISTORY,
    stored: null,
    choice: { skipped: true },
    feed: [],
  },
  'sync turned off': { type: 'CASH', balance: 999, history: HISTORY, stored: mapped({ syncEnabled: false }), feed: [] },
  'old uploads are forgotten': {
    type: 'CASH',
    balance: 999,
    history: HISTORY,
    feed: CASH_FEED.slice(4, 5),
    stored: mapped({
      uploadedTransactions: [
        { id: 'recent', date: '2026-03-01' },
        { id: 'ancient', date: '2025-01-01' },
      ],
    }),
  },
};
