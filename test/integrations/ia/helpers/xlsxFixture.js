/**
 * Builders for synthetic xlsx files used by the iA tests.
 * Nothing here is captured from a real account.
 */
import { deflateRawSync } from 'zlib';

function u16(value) {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(value);
  return b;
}

function u32(value) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(value);
  return b;
}

/**
 * Build a zip. By default entries are deflated and use data descriptors (sizes
 * are zero in the local header), like the portal's export.
 */
export function buildZip(entries, { descriptor = true } = {}) {
  const locals = [];
  const centrals = [];
  let offset = 0;

  entries.forEach(({ name, data, stored = false }) => {
    const raw = Buffer.from(data);
    const body = stored ? raw : deflateRawSync(raw);
    const method = stored ? 0 : 8;
    const flags = descriptor ? 0x0008 : 0;
    const nameBuf = Buffer.from(name);

    const local = Buffer.concat([
      u32(0x04034b50),
      u16(20),
      u16(flags),
      u16(method),
      u16(0),
      u16(0),
      u32(0),
      u32(descriptor ? 0 : body.length),
      u32(descriptor ? 0 : raw.length),
      u16(nameBuf.length),
      u16(0),
      nameBuf,
      body,
      descriptor ? Buffer.concat([u32(0x08074b50), u32(0), u32(body.length), u32(raw.length)]) : Buffer.alloc(0),
    ]);
    centrals.push(
      Buffer.concat([
        u32(0x02014b50),
        u16(20),
        u16(20),
        u16(flags),
        u16(method),
        u16(0),
        u16(0),
        u32(0),
        u32(body.length),
        u32(raw.length),
        u16(nameBuf.length),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u32(0),
        u32(offset),
        nameBuf,
      ]),
    );
    locals.push(local);
    offset += local.length;
  });

  const centralDir = Buffer.concat(centrals);
  const end = Buffer.concat([
    u32(0x06054b50),
    u16(0),
    u16(0),
    u16(entries.length),
    u16(entries.length),
    u32(centralDir.length),
    u32(offset),
    u16(0),
  ]);
  return Buffer.concat([...locals, centralDir, end]);
}

function columnLetter(index) {
  return String.fromCharCode(65 + index);
}

const escapeXml = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;');

/**
 * Build a single-sheet workbook from rows of strings, numbers and nulls.
 * Strings go to sharedStrings, like the portal's export.
 */
export function buildWorkbook(rows, zipOptions) {
  const strings = [];
  const stringIndex = (text) => {
    const existing = strings.indexOf(text);
    if (existing >= 0) return existing;
    strings.push(text);
    return strings.length - 1;
  };

  const sheetRows = rows
    .map((cells, r) => {
      const cellXml = cells
        .map((cell, c) => {
          const ref = `${columnLetter(c)}${r + 1}`;
          if (cell === null || cell === undefined) return '';
          if (typeof cell === 'number') return `<c r="${ref}" s="0"><v>${cell}</v></c>`;
          return `<c r="${ref}" s="0" t="s"><v>${stringIndex(cell)}</v></c>`;
        })
        .join('');
      return `<row r="${r + 1}">${cellXml}</row>`;
    })
    .join('');

  const sheet =
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<sheetData>${sheetRows}</sheetData></worksheet>`;
  const shared =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>' +
    '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `${strings.map((s) => `<si><t>${escapeXml(s)}</t></si>`).join('')}</sst>`;

  return buildZip(
    [
      { name: '[Content_Types].xml', data: '<Types/>' },
      { name: 'xl/workbook.xml', data: '<workbook/>' },
      { name: 'xl/worksheets/sheet1.xml', data: sheet },
      { name: 'xl/sharedStrings.xml', data: shared },
    ],
    zipOptions,
  );
}

export const EN_HEADER = [
  'Transaction date',
  'Transaction',
  'Amount ($)',
  'Account',
  'Unit value ($)',
  'Investment option',
  'Number of units',
];

/** A cash contribution row followed by two fund rows, in English. */
export function contributionRows(
  date,
  subLabel,
  {
    cash = 100,
    funds = [
      [60, 3, 20],
      [40, 2, 20],
    ],
  } = {},
) {
  return [
    [date, 'Contribution', cash, subLabel, 0, 'Transitory Account', 0],
    ...funds.map(([amount, units, unitValue], i) => [
      date,
      'Contribution investment',
      amount,
      subLabel,
      unitValue,
      `Fund ${i + 1}`,
      units,
    ]),
  ];
}
