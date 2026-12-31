import { withReadCache } from '../../../src/core/readCache';
import { createApi } from '../../../src/integrations/ia/source/api';
import { parseAccountId } from '../../../src/integrations/ia/source/subAccounts';
import { EN_HEADER, buildWorkbook, contributionRows } from './helpers/xlsxFixture';

const ROOT = 'https://iac.secureweb.inalco.com/RCMWPV18';
const PID = '1234567';
const NO = '7654321';

const html = (body, status = 200) => ({ status, responseText: body, responseHeaders: '', response: null });

const entryPage = `<a href="/RCMWPV18/Participant/${PID}/${NO}/PART/10110/Solde">Balance</a>`;
const overlay = (...contracts) =>
  `<select id="ddlContratrecus">${contracts
    .map(([no, label]) => `<option value="recuspopup-ajax-${no}-PART">${label}</option>`)
    .join('')}</select>`;

function balancePage(total, split) {
  const splitTable =
    split.length === 0
      ? ''
      : `<table class="tableBlock"><thead><tr><th>T</th><th>B</th></tr></thead><tbody>${split
          .map(([label, amount]) => `<tr><td>${label}</td><td>${amount}</td></tr>`)
          .join('')}</tbody></table>`;
  return `<div class="reerContainer"><div class="right"><table><tr class="lastLine"><td>Balance</td><td class="last-child">${total}</td></tr></table></div></div>${splitTable}`;
}

/** Route requests by URL suffix. */
function routedClient(routes) {
  return {
    request: vi.fn(async ({ url }) => {
      const key = Object.keys(routes).find((suffix) => url.includes(suffix));
      if (!key) throw new Error(`Unexpected request: ${url}`);
      const value = routes[key];
      return typeof value === 'function' ? value(url) : value;
    }),
  };
}

const standardRoutes = (extra = {}) => ({
  '/participant/acces': html(entryPage),
  [`/Participant/${PID}/0/TableauBord/OverlayRecuImpot`]: html(overlay([NO, 'RRSP'])),
  [`/${NO}/PART/10110/Solde`]: html(
    balancePage('$300.00', [
      ['Regular', '$100.00'],
      ['Employer', '$200.00'],
    ]),
  ),
  ...extra,
});

describe('parseAccountId', () => {
  it('splits an account id', () => {
    expect(parseAccountId('7654321-PART-regular')).toEqual({ no: '7654321', type: 'PART', subKey: 'regular' });
    expect(parseAccountId('7654321-PART-voluntary-contributions').subKey).toBe('voluntary-contributions');
  });

  it('rejects malformed ids', () => {
    ['', 'abc', '7654321-PART', null, undefined].forEach((id) =>
      expect(() => parseAccountId(id)).toThrow(/Invalid iA account id/),
    );
  });
});

describe('iA API — account discovery', () => {
  it('returns one account per contract and contribution type with language-independent names', async () => {
    const client = routedClient(standardRoutes());
    const accounts = await createApi(client).getAccountsSummary();
    expect(accounts).toEqual([
      {
        accountId: `${NO}-PART-regular`,
        displayName: 'iA Group RRSP – Regular',
        no: NO,
        type: 'PART',
        contractLabel: 'RRSP',
        subKey: 'regular',
        subLabel: 'Regular',
      },
      {
        accountId: `${NO}-PART-employer`,
        displayName: 'iA Group RRSP – Employer',
        no: NO,
        type: 'PART',
        contractLabel: 'RRSP',
        subKey: 'employer',
        subLabel: 'Employer',
      },
    ]);
  });

  it('names French accounts the same way', async () => {
    const client = routedClient(
      standardRoutes({
        [`/Participant/${PID}/0/TableauBord/OverlayRecuImpot`]: html(overlay([NO, 'REER'])),
        [`/${NO}/PART/10110/Solde`]: html(
          balancePage('300,00 $', [
            ['Régulières', '100,00 $'],
            ['Employeur', '200,00 $'],
          ]),
        ),
      }),
    );
    const accounts = await createApi(client).getAccountsSummary();
    expect(accounts.map((a) => a.displayName)).toEqual(['iA Group RRSP – Regular', 'iA Group RRSP – Employer']);
  });

  it('sends only plain GET requests: no custom auth headers, and nothing stored', async () => {
    GM_setValue.mockClear();
    const client = routedClient(standardRoutes());
    await createApi(client).getAccountsSummary();
    client.request.mock.calls.forEach(([options]) => {
      expect(options.method).toBe('GET');
      expect(Object.keys(options.headers)).toEqual(['Accept']);
      expect(options.url.startsWith(ROOT)).toBe(true);
    });
    expect(GM_setValue).not.toHaveBeenCalled();
  });

  it('creates a single account when the contract has no contribution-type split', async () => {
    const client = routedClient(standardRoutes({ [`/${NO}/PART/10110/Solde`]: html(balancePage('$300.00', [])) }));
    const accounts = await createApi(client).getAccountsSummary();
    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({ accountId: `${NO}-PART-all`, displayName: 'iA Group RRSP', subKey: 'all' });
  });

  it('discovers several contracts', async () => {
    const client = routedClient(
      standardRoutes({
        [`/Participant/${PID}/0/TableauBord/OverlayRecuImpot`]: html(overlay([NO, 'RRSP'], ['1111111', 'TFSA'])),
        '/1111111/PART/10110/Solde': html(balancePage('$50.00', [])),
      }),
    );
    const accounts = await createApi(client).getAccountsSummary();
    expect(accounts.map((a) => a.accountId)).toEqual([`${NO}-PART-regular`, `${NO}-PART-employer`, '1111111-PART-all']);
  });

  it('falls back to sidebar links when the contract overlay is unavailable', async () => {
    const client = routedClient(
      standardRoutes({
        [`/Participant/${PID}/0/TableauBord/OverlayRecuImpot`]: html('', 500),
      }),
    );
    const accounts = await createApi(client).getAccountsSummary();
    expect(accounts).toHaveLength(2);
    expect(accounts[0].contractLabel).toBe('PART');
  });

  it('skips a contract whose balance page fails but keeps the others', async () => {
    const client = routedClient(
      standardRoutes({
        [`/Participant/${PID}/0/TableauBord/OverlayRecuImpot`]: html(overlay([NO, 'RRSP'], ['1111111', 'TFSA'])),
        '/1111111/PART/10110/Solde': html('<html>broken</html>'),
      }),
    );
    expect(await createApi(client).getAccountsSummary()).toHaveLength(2);
  });

  it('throws when every contract fails', async () => {
    const client = routedClient(standardRoutes({ [`/${NO}/PART/10110/Solde`]: html('<html>broken</html>') }));
    await expect(createApi(client).getAccountsSummary()).rejects.toThrow(/could not find the plan balance/);
  });

  it('reports a signed-out session', async () => {
    const client = routedClient({ '/participant/acces': html('<html>Sign in</html>') });
    await expect(createApi(client).getAccountsSummary()).rejects.toThrow(/Not signed in/);
  });

  it('maps HTTP failures to friendly errors', async () => {
    await expect(createApi(routedClient({ '/participant/acces': html('', 401) })).getAccountsSummary()).rejects.toThrow(
      /Not signed in/,
    );
    await expect(createApi(routedClient({ '/participant/acces': html('', 404) })).getAccountsSummary()).rejects.toThrow(
      /not found/,
    );
    await expect(createApi(routedClient({ '/participant/acces': html('', 503) })).getAccountsSummary()).rejects.toThrow(
      /having problems/,
    );
    await expect(createApi(routedClient({ '/participant/acces': html('', 418) })).getAccountsSummary()).rejects.toThrow(
      /HTTP 418/,
    );
  });

  it('throws when no contracts are found at all', async () => {
    const client = routedClient({
      '/participant/acces': html('<a href="/RCMWPV18/Participant/1234567/10105/TableauBord">x</a>'),
      [`/Participant/${PID}/0/TableauBord/OverlayRecuImpot`]: html(''),
    });
    await expect(createApi(client).getAccountsSummary()).rejects.toThrow(/No retirement contracts/);
  });
});

describe('iA API — connection check', () => {
  it('needs a single request', async () => {
    const client = routedClient(standardRoutes());
    await createApi(client).checkConnection();
    expect(client.request).toHaveBeenCalledTimes(1);
    expect(client.request.mock.calls[0][0].url).toBe(`${ROOT}/participant/acces`);
  });

  it('reports a signed-out session', async () => {
    const client = routedClient({ '/participant/acces': html('<html>Sign in</html>') });
    await expect(createApi(client).checkConnection()).rejects.toThrow(/Not signed in/);
  });

  it('loads the balance pages of several contracts in parallel and keeps their order', async () => {
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const started = [];
    const client = routedClient(
      standardRoutes({
        [`/Participant/${PID}/0/TableauBord/OverlayRecuImpot`]: html(overlay([NO, 'RRSP'], ['1111111', 'TFSA'])),
        [`/${NO}/PART/10110/Solde`]: async () => {
          started.push(NO);
          await gate;
          return html(balancePage('$300.00', [['Regular', '$100.00']]));
        },
        '/1111111/PART/10110/Solde': async () => {
          started.push('1111111');
          release();
          return html(balancePage('$50.00', []));
        },
      }),
    );
    const accounts = await createApi(client).getAccountsSummary();
    expect(started).toEqual([NO, '1111111']);
    expect(accounts.map((a) => a.accountId)).toEqual([`${NO}-PART-regular`, '1111111-PART-all']);
  });
});

describe('iA API — repeated pages', () => {
  const id = `${NO}-PART-regular`;
  const countOf = (client, part) => client.request.mock.calls.filter(([{ url }]) => url.includes(part)).length;
  afterEach(() => vi.useRealTimers());

  it('opens the slow entry page once for the check, the accounts and the balance', async () => {
    const client = routedClient(standardRoutes());
    const api = createApi(client);
    await api.checkConnection();
    await api.getAccountsSummary();
    expect((await api.getBalance(id)).currentBalance).toBe(100);
    expect(countOf(client, '/participant/acces')).toBe(1);
    expect(countOf(client, '/Solde')).toBe(1);
  });

  it('reads a balance page again after a minute', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    let total = '$100.00';
    const client = routedClient(
      standardRoutes({
        [`/${NO}/PART/10110/Solde`]: () => html(balancePage(total, [['Regular', total]])),
      }),
    );
    const api = createApi(client);
    await api.getAccountsSummary();
    total = '$150.00';
    vi.advanceTimersByTime(59_000);
    expect((await api.getBalance(id)).currentBalance).toBe(100);
    vi.advanceTimersByTime(1_000);
    expect((await api.getBalance(id)).currentBalance).toBe(150);
  });

  it('always reads the pages again when the accounts are listed', async () => {
    const client = routedClient(standardRoutes());
    const api = createApi(client);
    await api.getAccountsSummary();
    await api.getAccountsSummary();
    expect(countOf(client, '/Solde')).toBe(2);
  });

  it('opens the entry again when the known person shows no contracts', async () => {
    const other = '7777777';
    let pid = PID;
    const client = routedClient({
      '/participant/acces': () => html(entryPage.replace(PID, pid)),
      [`/Participant/${PID}/0/TableauBord/OverlayRecuImpot`]: () =>
        html(pid === PID ? overlay([NO, 'RRSP']) : 'Sign in'),
      [`/Participant/${other}/0/TableauBord/OverlayRecuImpot`]: html(overlay([NO, 'RRSP'])),
      '/Solde': html(balancePage('$300.00', [])),
    });
    const api = createApi(client);
    await api.checkConnection();
    pid = other;
    expect(await api.getAccountsSummary()).toHaveLength(1);
    expect(countOf(client, `/Participant/${other}/${NO}/PART/10110/Solde`)).toBe(1);
  });

  it('reports a session that ended after the connection check', async () => {
    let signedIn = true;
    const client = routedClient({ '/RCMWPV18': () => html(signedIn ? entryPage : '<html>Sign in</html>') });
    const api = createApi(client);
    await api.checkConnection();
    signedIn = false;
    await expect(api.getAccountsSummary()).rejects.toThrow(/Not signed in/);
  });

  it('starts over at the entry page after a failed load', async () => {
    let fails = true;
    const client = routedClient(
      standardRoutes({
        [`/${NO}/PART/10110/Solde`]: () =>
          fails ? html('error', 500) : html(balancePage('$300.00', [['Regular', '$100.00']])),
      }),
    );
    const api = createApi(client);
    await expect(api.getBalance(id)).rejects.toThrow(/having problems/);
    fails = false;
    expect((await api.getBalance(id)).currentBalance).toBe(100);
    expect(countOf(client, '/participant/acces')).toBe(2);
  });
});

describe('iA API — balance', () => {
  it('returns the balance of the requested contribution type', async () => {
    const api = createApi(routedClient(standardRoutes()));
    expect(await api.getBalance(`${NO}-PART-regular`)).toMatchObject({ currentBalance: 100, currency: 'CAD' });
    expect(await api.getBalance(`${NO}-PART-employer`)).toMatchObject({ currentBalance: 200 });
  });

  it('returns the contract total when there is no split', async () => {
    const api = createApi(
      routedClient(standardRoutes({ [`/${NO}/PART/10110/Solde`]: html(balancePage('$300.00', [])) })),
    );
    expect((await api.getBalance(`${NO}-PART-all`)).currentBalance).toBe(300);
  });

  it('throws when the contribution type is no longer on the page', async () => {
    const api = createApi(routedClient(standardRoutes()));
    await expect(api.getBalance(`${NO}-PART-voluntary`)).rejects.toThrow(/contribution type was not found/);
  });
});

describe('iA API — transactions', () => {
  const exportRoute = (rows, asArrayBuffer = false) => {
    const buffer = buildWorkbook([EN_HEADER, ...rows]);
    const body = asArrayBuffer
      ? buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength)
      : new Uint8Array(buffer);
    return { status: 200, responseText: '', responseHeaders: '', response: body };
  };

  it('downloads the xlsx export for the date range and filters by contribution type', async () => {
    const rows = [
      ...contributionRows('2025-01-15', 'Regular account'),
      ...contributionRows('2025-01-15', 'Employer account', { cash: 200, funds: [[200, 10, 20]] }),
    ];
    const client = routedClient(standardRoutes({ '/Transaction/TelechargerExcel': exportRoute(rows) }));
    const api = createApi(client);

    const regular = await api.getTransactions(`${NO}-PART-regular`, '2020-01-01');
    expect(regular.invalid).toEqual([]);
    expect(regular.rows).toHaveLength(3);
    expect(regular.rows.every((r) => r.subKey === 'regular')).toBe(true);

    const employer = await api.getTransactions(`${NO}-PART-employer`, '2020-01-01');
    expect(employer.rows).toHaveLength(2);

    const call = client.request.mock.calls.map(([o]) => o).find((o) => o.url.includes('TelechargerExcel'));
    expect(call.url).toContain(
      `/Participant/${PID}/${NO}/PART/0/Transaction/TelechargerExcel?dateDebut=2020-01-01&dateFin=`,
    );
    expect(call.responseType).toBe('arraybuffer');
  });

  it('loads the pages of a contract once per sync for all its contribution types', async () => {
    const rows = [
      ...contributionRows('2025-01-15', 'Regular account'),
      ...contributionRows('2025-01-15', 'Employer account'),
    ];
    const client = routedClient(standardRoutes({ '/Transaction/TelechargerExcel': exportRoute(rows) }));
    const api = createApi(client);
    await withReadCache(async () => {
      for (const [subKey, currentBalance] of [
        ['regular', 100],
        ['employer', 200],
      ]) {
        const accountId = `${NO}-PART-${subKey}`;
        expect((await api.getTransactions(accountId, '2020-01-01')).rows).toHaveLength(3);
        expect(await api.getBalance(accountId)).toMatchObject({ currentBalance });
      }
    });
    expect(client.request).toHaveBeenCalledTimes(3); // the portal, the export and the balance page
  });

  it('accepts an ArrayBuffer response body', async () => {
    const client = routedClient(
      standardRoutes({
        '/Transaction/TelechargerExcel': exportRoute(contributionRows('2025-01-15', 'Regular account'), true),
      }),
    );
    expect((await createApi(client).getTransactions(`${NO}-PART-regular`, '2020-01-01')).rows).toHaveLength(3);
  });

  it('returns every row for a contract without a split', async () => {
    const client = routedClient(
      standardRoutes({
        '/Transaction/TelechargerExcel': exportRoute([
          ...contributionRows('2025-01-15', 'Regular account'),
          ...contributionRows('2025-01-15', 'Employer account'),
        ]),
      }),
    );
    expect((await createApi(client).getTransactions(`${NO}-PART-all`, '2020-01-01')).rows).toHaveLength(6);
  });

  it('returns nothing for an empty export', async () => {
    const client = routedClient(standardRoutes({ '/Transaction/TelechargerExcel': exportRoute([]) }));
    expect(await createApi(client).getTransactions(`${NO}-PART-regular`, '2020-01-01')).toEqual({
      rows: [],
      invalid: [],
    });
  });

  it('does not call the portal for a start date in the future', async () => {
    const client = routedClient(standardRoutes());
    expect(await createApi(client).getTransactions(`${NO}-PART-regular`, '2999-01-01')).toEqual({
      rows: [],
      invalid: [],
    });
    expect(client.request).not.toHaveBeenCalled();
  });

  it('rejects an invalid start date', async () => {
    await expect(
      createApi(routedClient(standardRoutes())).getTransactions(`${NO}-PART-regular`, 'yesterday'),
    ).rejects.toThrow(/Invalid start date/);
  });

  it('treats an HTML response (login page) as a signed-out session', async () => {
    const client = routedClient(
      standardRoutes({
        '/Transaction/TelechargerExcel': {
          status: 200,
          responseText: '',
          responseHeaders: '',
          response: new TextEncoder().encode('<html>Sign in</html>'),
        },
      }),
    );
    await expect(createApi(client).getTransactions(`${NO}-PART-regular`, '2020-01-01')).rejects.toThrow(
      /Not signed in/,
    );
    const empty = routedClient(
      standardRoutes({
        '/Transaction/TelechargerExcel': { status: 200, responseText: '', responseHeaders: '', response: null },
      }),
    );
    await expect(createApi(empty).getTransactions(`${NO}-PART-regular`, '2020-01-01')).rejects.toThrow(/Not signed in/);
  });

  it('passes invalid rows through', async () => {
    const client = routedClient(
      standardRoutes({
        '/Transaction/TelechargerExcel': exportRoute([
          ['not-a-date', 'Contribution', 100, 'Regular account', 0, 'X', 0],
        ]),
      }),
    );
    const result = await createApi(client).getTransactions(`${NO}-PART-regular`, '2020-01-01');
    expect(result.rows).toEqual([]);
    expect(result.invalid).toHaveLength(1);
  });
});

describe('iA API — earliest available date', () => {
  const transactionsPage = (years) =>
    `<select id="anneeDebut${NO}_PART">${years.map((y) => `<option value="${y}">${y}</option>`).join('')}</select>`;

  it('uses the earliest year offered by the transactions page', async () => {
    const client = routedClient(
      standardRoutes({ [`/${NO}/PART/10162/Transaction`]: html(transactionsPage([2026, 2025, 2021, 2024])) }),
    );
    expect(await createApi(client).getEarliestAvailableDate(`${NO}-PART-regular`)).toBe('2021-01-01');
  });

  it('returns null when the page offers no years', async () => {
    const client = routedClient(standardRoutes({ [`/${NO}/PART/10162/Transaction`]: html('<div></div>') }));
    expect(await createApi(client).getEarliestAvailableDate(`${NO}-PART-regular`)).toBeNull();
  });
});
