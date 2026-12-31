import {
  createApi,
  parseTransactionPage,
  validateTransactions,
  LATE_POSTING_BUFFER_DAYS,
} from '../../../src/integrations/pcfinancial/source/api';

const accountId = 's1d-2fa3128fa6544bd68806c3686d24a53a';

const transaction = (id, date, amount, extra = {}) => ({
  accountId,
  transactionId: `per-request-${id}`,
  pcbTransactionNumber: id,
  transactionTimestamp: `${date}T12:00:00Z`,
  postedDate: date,
  debitCredit: amount < 0 ? 'DEBIT' : 'CREDIT',
  currencyCode: 'CAD',
  merchantName: 'Example',
  description: 'Example purchase',
  signedFinalAmount: amount,
  ...extra,
});

const page = (transactions, totalCount, freezeMarker) => ({
  transactions,
  pagination: {
    totalCount,
    ...(freezeMarker ? { freezeMarker } : {}),
  },
});

function jsonResponse(data, status = 200) {
  return {
    status,
    responseText: JSON.stringify(data),
    responseHeaders: '',
    response: null,
  };
}

describe('PC Financial API client', () => {
  let httpClient;
  let api;

  beforeEach(() => {
    window.sessionStorage.clear();
    window.sessionStorage.setItem(
      'CREDENTIALS',
      JSON.stringify({
        access_token: 'test-access-token',
        x_pcf_csrf_token: 'test-csrf-token',
      }),
    );
    window.sessionStorage.setItem('UVCRLID', 'test-correlation-id');
    httpClient = { request: vi.fn() };
    api = createApi(httpClient);
  });

  it('discovers credit card and PC Money accounts via /config, /cards, and /details', async () => {
    httpClient.request
      .mockResolvedValueOnce(
        jsonResponse({
          accountConfigurationList: [
            { accountId, pastDueFlag: false },
            { accountId: 's1d-money-9876', pastDueFlag: false },
          ],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          numRetrieved: 1,
          cards: [
            {
              accountId,
              maskedCardNumber: '5570',
              productType: 'CREDIT-CARD',
              productCode: 'MX-PCE',
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          accountId,
          productType: 'CREDIT-CARD',
          productCode: 'MX-PCE',
          maskedCardNumber: '5570',
          dateOpened: '2026-11-14',
          balance: 142.75,
          currency: 'CAD',
          creditLimit: 15000,
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          accountId: 's1d-money-9876',
          productType: 'PC-MONEY',
          productCode: 'PCM',
          balance: 850.25,
          currency: 'CAD',
        }),
      );

    const accounts = await api.getAccountsSummary();

    expect(accounts).toEqual([
      {
        accountId,
        accountType: 'credit',
        accountSubtype: 'credit_card',
        productType: 'CREDIT-CARD',
        productCode: 'MX-PCE',
        maskedCardNumber: '5570',
        endingIn: '5570',
        dateOpened: '2026-11-14',
        displayName: 'PC Mastercard (5570)',
      },
      {
        accountId: 's1d-money-9876',
        accountType: 'depository',
        accountSubtype: 'checking',
        productType: 'PC-MONEY',
        productCode: 'PCM',
        displayName: 'PC Money (9876)',
      },
    ]);

    // The opening date is known from discovery
    await expect(api.getAccountOpenedDate(accountId)).resolves.toBe('2026-11-14');
    await expect(api.getAccountOpenedDate('s1d-money-9876')).resolves.toBeNull();
    expect(httpClient.request).toHaveBeenCalledTimes(4);
  });

  it('uses ledgerAccountNumber as stable accountId and maps it to session accountId for API calls', async () => {
    const ledgerCreditId = '400012345678';
    const ledgerMoneyId = '800099993456';

    httpClient.request
      .mockResolvedValueOnce(
        jsonResponse({
          accountConfigurationList: [
            { accountId, pastDueFlag: false },
            { accountId: 's1d-money-9876', pastDueFlag: false },
          ],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          numRetrieved: 1,
          cards: [
            {
              accountId,
              maskedCardNumber: '5570',
              productType: 'CREDIT-CARD',
              productCode: 'MX-PCE',
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          accountId,
          ledgerAccountNumber: ledgerCreditId,
          productType: 'CREDIT-CARD',
          productCode: 'MX-PCE',
          maskedCardNumber: '5570',
          dateOpened: '2026-11-14',
          balance: 142.75,
          currency: 'CAD',
          creditLimit: 15000,
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          accountId: 's1d-money-9876',
          ledgerAccountNumber: `  ${ledgerMoneyId}  `,
          productType: 'PC-MONEY',
          productCode: 'PCM',
          balance: 850.25,
          currency: 'CAD',
        }),
      )
      .mockResolvedValueOnce(jsonResponse(page([transaction('tx-1', '2026-09-20', -10)], 1)));

    const accounts = await api.getAccountsSummary();

    expect(accounts).toEqual([
      {
        accountId: ledgerCreditId,
        accountType: 'credit',
        accountSubtype: 'credit_card',
        productType: 'CREDIT-CARD',
        productCode: 'MX-PCE',
        maskedCardNumber: '5570',
        endingIn: '5570',
        dateOpened: '2026-11-14',
        displayName: 'PC Mastercard (5570)',
      },
      {
        accountId: ledgerMoneyId,
        accountType: 'depository',
        accountSubtype: 'checking',
        productType: 'PC-MONEY',
        productCode: 'PCM',
        displayName: 'PC Money (3456)',
      },
    ]);

    await expect(api.getAccountOpenedDate(ledgerCreditId)).resolves.toBe('2026-11-14');

    const { transactions, invalid } = (await api.getPostedTransactions(ledgerCreditId, '2026-09-01'))('2026-09-01');
    expect(transactions).toHaveLength(1);
    expect(invalid).toEqual([]);
    expect(httpClient.request).toHaveBeenCalledTimes(5);
    expect(httpClient.request.mock.calls[4][0].url).toContain(`/${accountId}/posted-transactions?`);
  });

  it('reads the balance again every time, with the limit and the kind of account', async () => {
    const details = { accountId, productType: 'CREDIT-CARD', maskedCardNumber: '5570', currency: 'CAD' };
    let now = { balance: 10, creditLimit: 5000 };
    httpClient.request.mockImplementation(async ({ url }) => {
      if (url.endsWith('/config')) return jsonResponse({ accountConfigurationList: [{ accountId }] });
      if (url.endsWith('/cards')) return jsonResponse({ cards: [] });
      return jsonResponse({ ...details, ...now });
    });
    // The page loads the account list, and its tab stays open
    await api.getAccountsSummary();
    httpClient.request.mockClear();

    now = { balance: 20, creditLimit: 6000 };
    const balance = { currentBalance: 20, currency: 'CAD', creditLimit: 6000, isCreditCard: true };
    await expect(api.getBalance(accountId)).resolves.toEqual(balance);
    expect(httpClient.request).toHaveBeenCalledTimes(1);

    now = { balance: 0, creditLimit: 'n/a' };
    await expect(api.getBalance(accountId)).resolves.toEqual({ ...balance, currentBalance: 0, creditLimit: null });
  });

  it('has no credit limit for an account that is not a card, and looks up an unknown opening date', async () => {
    httpClient.request.mockResolvedValue(
      jsonResponse({ accountId, productType: 'PC-MONEY', balance: 5, creditLimit: 100, dateOpened: '2026-11-14' }),
    );
    await expect(api.getBalance(accountId)).resolves.toEqual({
      currentBalance: 5,
      currency: 'CAD',
      creditLimit: null,
      isCreditCard: false,
    });
    await expect(createApi(httpClient).getAccountOpenedDate(accountId)).resolves.toBe('2026-11-14');
  });

  it('sends required sessionStorage headers and fresh per-request identifiers', async () => {
    const seenIds = new Set();
    httpClient.request.mockImplementation(async ({ headers }) => {
      expect(headers.authorization).toBe('Bearer test-access-token');
      expect(headers['x-pcf-csrf-token']).toBe('test-csrf-token');
      expect(headers['uservice-correlation-id']).toBe('test-correlation-id');
      expect(headers['uservice-api-version']).toBe('1');
      expect(headers['uservice-channel-type']).toBe('DESKTOP_WEB');
      expect(headers.language).toBe('en');
      expect(headers['channel-timezone-name']).toBeTruthy();

      for (const key of ['x-nonce', 'uservice-message-id', 'uservice-traceability-id']) {
        expect(headers[key]).toBeTruthy();
        expect(seenIds.has(headers[key])).toBe(false);
        seenIds.add(headers[key]);
      }

      return jsonResponse(page([transaction('1', '2026-09-20', -10)], 1));
    });

    await api.getPostedTransactions(accountId, '2026-09-01');
    await api.getPostedTransactions(accountId, '2026-09-01');
    expect(httpClient.request).toHaveBeenCalledTimes(2);
  });

  it('retries transient HTTP 400 invalid_verifier responses with a fresh nonce', async () => {
    httpClient.request
      .mockResolvedValueOnce(
        jsonResponse(
          {
            error: 'invalid_verifier',
            error_description: 'A verifier has already been set.',
          },
          400,
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          accountId,
          productType: 'CREDIT-CARD',
          balance: 25.5,
          currency: 'CAD',
        }),
      );

    await expect(api.getBalance(accountId)).resolves.toMatchObject({ currentBalance: 25.5, currency: 'CAD' });
    expect(httpClient.request).toHaveBeenCalledTimes(2);
    expect(httpClient.request.mock.calls[0][0].headers['x-nonce']).not.toBe(
      httpClient.request.mock.calls[1][0].headers['x-nonce'],
    );
  });

  it('paginates with freezeMarker and stops early once postedDate is before the late-posting buffer', async () => {
    expect(LATE_POSTING_BUFFER_DAYS).toBe(7);

    // fromDate is 2026-09-20, so cutoffDate is 2026-09-13.
    // Page 1 ends at 2026-09-15 (>= cutoffDate), so it fetches Page 2.
    // Page 2 includes a late-posted item (posted 2026-09-21) and ends at 2026-09-10 (< cutoffDate),
    // so pagination stops without requesting Page 3 even though totalCount is 60.
    httpClient.request
      .mockResolvedValueOnce(
        jsonResponse(
          page(
            [transaction('newest', '2026-09-23', -10), transaction('within-buffer', '2026-09-15', -20)],
            60,
            'freeze-abc',
          ),
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          page(
            [transaction('late-posting', '2026-09-21', 5), transaction('before-cutoff', '2026-09-10', -15)],
            60,
            'freeze-abc',
          ),
        ),
      );

    const result = (await api.getPostedTransactions(accountId, '2026-09-20'))('2026-09-20');

    expect(result.transactions.map((tx) => tx.transactionId)).toEqual(['late-posting', 'newest']);
    expect(result.invalid).toEqual([]);
    expect(httpClient.request).toHaveBeenCalledTimes(2);
    const secondUrl = new URL(httpClient.request.mock.calls[1][0].url);
    expect(secondUrl.searchParams.get('offset')).toBe('2');
    expect(secondUrl.searchParams.get('freezeMarker')).toBe('freeze-abc');
  });

  it('rejects missing credentials, expired sessions, invalid JSON, and empty pages before totalCount', async () => {
    window.sessionStorage.clear();
    await expect(api.getAccounts()).rejects.toThrow('PC Financial session not found');

    window.sessionStorage.setItem(
      'CREDENTIALS',
      JSON.stringify({
        access_token: 'test-access-token',
        x_pcf_csrf_token: 'test-csrf-token',
      }),
    );

    httpClient.request.mockResolvedValueOnce({ status: 401, responseText: '', responseHeaders: '', response: null });
    await expect(api.getAccounts()).rejects.toThrow('PC Financial session expired');

    httpClient.request.mockResolvedValueOnce({
      status: 200,
      responseText: '<html>error</html>',
      responseHeaders: '',
      response: null,
    });
    await expect(api.getAccounts()).rejects.toThrow('PC Financial API Error: AccountsConfig');

    httpClient.request.mockResolvedValueOnce(jsonResponse(page([], 10)));
    await expect(api.getPostedTransactions(accountId, '2026-09-01')).rejects.toThrow('empty page');
  });
});

describe('PC Financial posted transactions with invalid entries', () => {
  let httpClient;
  let api;

  beforeEach(() => {
    window.sessionStorage.clear();
    window.sessionStorage.setItem(
      'CREDENTIALS',
      JSON.stringify({
        access_token: 'test-access-token',
        x_pcf_csrf_token: 'test-csrf-token',
      }),
    );
    httpClient = { request: vi.fn() };
    api = createApi(httpClient);
  });

  it('returns valid transactions and reports invalid ones instead of failing', async () => {
    httpClient.request.mockResolvedValueOnce(
      jsonResponse(
        page(
          [
            transaction('newest', '2026-11-30', 73.32, { debitCredit: 'DEBIT' }),
            transaction('bad', '2026-11-29', 10, { debitCredit: 'REVERSAL', merchantName: 'NO FRILLS' }),
            transaction('oldest', '2026-11-28', -4.29),
          ],
          3,
        ),
      ),
    );

    const result = (await api.getPostedTransactions(accountId, '2026-11-01'))('2026-11-01');

    expect(result.transactions.map((tx) => tx.transactionId)).toEqual(['oldest', 'newest']);
    expect(result.invalid).toEqual([
      {
        id: 'bad',
        date: '2026-11-29',
        description: 'NO FRILLS',
        amount: 10,
        reasons: ['Unknown debit/credit indicator ("REVERSAL")'],
      },
    ]);
  });

  it('keeps paginating past a transaction with an unreadable date', async () => {
    httpClient.request
      .mockResolvedValueOnce(
        jsonResponse(page([transaction('first', '2026-09-23', -10), transaction('undated', 'not-a-date', -5)], 3)),
      )
      .mockResolvedValueOnce(jsonResponse(page([transaction('last', '2026-09-21', -1)], 3)));

    const result = (await api.getPostedTransactions(accountId, '2026-09-20'))('2026-09-20');

    expect(httpClient.request).toHaveBeenCalledTimes(2);
    expect(result.transactions.map((tx) => tx.transactionId)).toEqual(['last', 'first']);
    expect(result.invalid).toEqual([
      expect.objectContaining({ id: 'undated', reasons: ['Unreadable posted date ("not-a-date")'] }),
    ]);
  });

  it('reads the rows of a later day as if only the pages for it had been loaded', async () => {
    const pages = {
      0: [transaction('new', '2026-09-25', -10), transaction('old', '2026-09-10', -5)],
      // It has no day, so it would be reported for ever if every load looked at this page
      2: [transaction('undated', 'not-a-date', -5), transaction('older', '2026-08-20', -1)],
    };
    httpClient.request.mockImplementation(async ({ url }) =>
      jsonResponse(page(pages[new URL(url).searchParams.get('offset')], 4)),
    );
    const read = async (from) => api.getPostedTransactions(accountId, from);
    const all = await read('2026-08-15');
    const ids = ({ transactions, invalid }) => [...transactions, ...invalid].map((tx) => tx.transactionId ?? tx.id);
    expect(ids(all('2026-08-15'))).toEqual(['older', 'old', 'new', 'undated']);
    expect(ids(all('2026-09-20'))).toEqual(['new']);
    expect(all('2026-09-20')).toEqual((await read('2026-09-20'))('2026-09-20'));
  });
});

describe('PC Financial response validation', () => {
  it('rejects a page without transactions or pagination', () => {
    expect(() => parseTransactionPage({ transactions: [] })).toThrow('pagination missing');
    expect(() => parseTransactionPage({ pagination: { totalCount: 0 } })).toThrow('pagination missing');
    expect(() => parseTransactionPage(null)).toThrow('pagination missing');
  });

  it('accepts a structurally valid page without inspecting individual transactions', () => {
    const data = page([{ anything: true }], 1);
    expect(parseTransactionPage(data)).toBe(data);
  });

  it('filters by fromDate but always reports undated invalid transactions', () => {
    const result = validateTransactions(
      [
        transaction('old-valid', '2026-09-01', -1),
        transaction('old-invalid', '2026-09-01', -1, { debitCredit: '' }),
        transaction('undated', undefined, -1),
        transaction('new-valid', '2026-09-25', -1),
        transaction('new-invalid', '2026-09-25', -1, { currencyCode: 'USD' }),
      ],
      accountId,
      '2026-09-20',
    );

    expect(result.transactions.map((tx) => tx.transactionId)).toEqual(['new-valid']);
    expect(result.invalid.map((tx) => tx.id)).toEqual(['undated', 'new-invalid']);
  });
});
