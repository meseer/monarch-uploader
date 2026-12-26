import { readXlsxRows } from '../../../src/integrations/ia/source/xlsx';
import { parseTransactionRows } from '../../../src/integrations/ia/source/transactionRows';
import { EN_HEADER, buildWorkbook, buildZip, contributionRows } from './helpers/xlsxFixture';

describe('readXlsxRows', () => {
  it('reads strings and numbers from a deflated workbook that uses data descriptors', async () => {
    const rows = await readXlsxRows(buildWorkbook([EN_HEADER, ...contributionRows('2025-01-15', 'Regular account')]));
    expect(rows).toHaveLength(4);
    expect(rows[0]).toEqual(EN_HEADER);
    expect(rows[1]).toEqual(['2025-01-15', 'Contribution', 100, 'Regular account', 0, 'Transitory Account', 0]);
    expect(rows[2][5]).toBe('Fund 1');
    expect(rows[2][4]).toBe(20);
  });

  it('reads a workbook without data descriptors and accepts an ArrayBuffer', async () => {
    const buffer = buildWorkbook([EN_HEADER, ['2025-01-15', 'X', 1.5, 'Y', 0, 'Z', 0]], { descriptor: false });
    const arrayBuffer = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
    const rows = await readXlsxRows(arrayBuffer);
    expect(rows[1][2]).toBe(1.5);
  });

  it('keeps column positions for sparse rows', async () => {
    const rows = await readXlsxRows(
      buildWorkbook([
        ['a', null, 'c'],
        [null, 'b'],
      ]),
    );
    expect(rows[0]).toEqual(['a', null, 'c']);
    expect(rows[1]).toEqual([null, 'b']);
  });

  it('keeps full numeric precision', async () => {
    const rows = await readXlsxRows(buildWorkbook([[40.12345678901234]]));
    expect(rows[0][0]).toBe(40.12345678901234);
  });

  it('reads stored (uncompressed) entries', async () => {
    const zip = buildZip(
      [
        {
          name: 'xl/worksheets/sheet1.xml',
          stored: true,
          data: '<worksheet><sheetData><row r="1"><c r="A1"><v>7</v></c></row></sheetData></worksheet>',
        },
      ],
      { descriptor: false },
    );
    expect(await readXlsxRows(zip)).toEqual([[7]]);
  });

  it('handles inline strings', async () => {
    const zip = buildZip([
      {
        name: 'xl/worksheets/sheet1.xml',
        data: '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>hello</t></is></c></row></sheetData></worksheet>',
      },
    ]);
    expect(await readXlsxRows(zip)).toEqual([['hello']]);
  });

  it('rejects data that is not a zip', async () => {
    await expect(readXlsxRows(new TextEncoder().encode('<html>Please sign in</html>'.repeat(5)))).rejects.toThrow(
      /not a valid xlsx/,
    );
    await expect(readXlsxRows(new Uint8Array(0))).rejects.toThrow(/not a valid xlsx/);
  });

  it('rejects a zip without a worksheet', async () => {
    await expect(readXlsxRows(buildZip([{ name: 'readme.txt', data: 'x' }]))).rejects.toThrow(
      /does not contain a worksheet/,
    );
  });
});

describe('parseTransactionRows', () => {
  const row = (overrides = []) => {
    const base = ['2025-01-15', 'Contribution', 100, 'Regular account', 0, 'Transitory Account', 0];
    overrides.forEach(([i, v]) => {
      base[i] = v;
    });
    return base;
  };

  it('validates rows by position and derives the sub-account key', () => {
    const { rows, invalid } = parseTransactionRows([EN_HEADER, row(), row([[3, 'Compte employeur']])]);
    expect(invalid).toEqual([]);
    expect(rows[0]).toEqual({
      date: '2025-01-15',
      typeLabel: 'Contribution',
      amount: 100,
      accountLabel: 'Regular account',
      subKey: 'regular',
      unitValue: 0,
      option: 'Transitory Account',
      units: 0,
    });
    expect(rows[1].subKey).toBe('employer');
  });

  it('does not depend on header text (French header)', () => {
    const header = [
      'Date de transaction',
      'Opération',
      'Montant ($)',
      'Compte',
      'Valeur unitaire ($)',
      'Option de placement',
      'Nombre d’unités',
    ];
    expect(parseTransactionRows([header, row()]).rows).toHaveLength(1);
  });

  it('returns nothing for an empty export', () => {
    expect(parseTransactionRows([])).toEqual({ rows: [], invalid: [] });
    expect(parseTransactionRows([EN_HEADER])).toEqual({ rows: [], invalid: [] });
  });

  it('skips blank rows', () => {
    expect(parseTransactionRows([EN_HEADER, [null, null, null], row()]).rows).toHaveLength(1);
  });

  it('reports invalid rows without amounts or account details and keeps the valid ones', () => {
    const { rows, invalid } = parseTransactionRows([
      EN_HEADER,
      row([[0, '15/01/2025']]),
      row([[2, 'abc']]),
      row([[3, '']]),
      row(),
    ]);
    expect(rows).toHaveLength(1);
    expect(invalid).toHaveLength(3);
    expect(invalid[0].reasons).toEqual(['the date is not in YYYY-MM-DD format']);
    expect(invalid[0].date).toBeUndefined();
    expect(invalid[1]).toMatchObject({ date: '2025-01-15', description: 'Contribution' });
    expect(invalid[1]).not.toHaveProperty('amount');
    expect(invalid[2].reasons).toEqual(['the contribution type is missing']);
  });

  it('throws when the sheet does not have the expected columns', () => {
    expect(() =>
      parseTransactionRows([
        ['a', 'b', 'c'],
        ['x', 'y', 'z'],
      ]),
    ).toThrow(/has 3 columns, expected 7/);
  });
});
