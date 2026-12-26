/**
 * Minimal xlsx reader.
 *
 * The portal's transaction export is a small, single-sheet workbook. The repo
 * has no zip dependency, so this reads just enough of the format: the ZIP
 * central directory (required, because the export uses data descriptors and
 * leaves sizes zero in the local headers), stored/deflate entries inflated with
 * the browser's `DecompressionStream`, shared strings and one worksheet.
 *
 * @module integrations/ia/source/xlsx
 */

export type XlsxCell = string | number | boolean | null;

interface ZipEntry {
  method: number;
  compressedSize: number;
  localOffset: number;
}

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const MAX_COMMENT = 0xffff;

/** Convert a workbook buffer (ArrayBuffer or typed array) to a Uint8Array. */
function toBytes(buffer: ArrayBuffer | Uint8Array): Uint8Array {
  return buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
}

/** Read the central directory into a name → entry map. */
function readEntries(bytes: Uint8Array): Map<string, ZipEntry> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = bytes.length - 22;
  const lowest = Math.max(0, bytes.length - 22 - MAX_COMMENT);
  while (eocd >= lowest && view.getUint32(eocd, true) !== EOCD_SIGNATURE) eocd -= 1;
  if (eocd < lowest) throw new Error('iA export is not a valid xlsx file (no zip directory).');

  const count = view.getUint16(eocd + 10, true);
  let offset = view.getUint32(eocd + 16, true);
  const decoder = new TextDecoder();
  const entries = new Map<string, ZipEntry>();

  for (let i = 0; i < count; i += 1) {
    if (view.getUint32(offset, true) !== CENTRAL_SIGNATURE) {
      throw new Error('iA export is not a valid xlsx file (corrupt zip directory).');
    }
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
    entries.set(name, {
      method: view.getUint16(offset + 10, true),
      compressedSize: view.getUint32(offset + 20, true),
      localOffset: view.getUint32(offset + 42, true),
    });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** Inflate raw deflate data with the browser's DecompressionStream. */
async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This browser cannot decompress the iA export (DecompressionStream is unavailable).');
  }
  const source = new ReadableStream({
    start(controller) {
      controller.enqueue(data);
      controller.close();
    },
  });
  const reader = source
    .pipeThrough(new DecompressionStream('deflate-raw') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>)
    .getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.length;
  }
  const out = new Uint8Array(total);
  let position = 0;
  chunks.forEach((chunk) => {
    out.set(chunk, position);
    position += chunk.length;
  });
  return out;
}

/** Read and decode one zip entry as UTF-8 text. */
async function readText(bytes: Uint8Array, entries: Map<string, ZipEntry>, name: string): Promise<string | null> {
  const entry = entries.get(name);
  if (!entry) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(entry.localOffset, true) !== LOCAL_SIGNATURE) {
    throw new Error('iA export is not a valid xlsx file (corrupt zip entry).');
  }
  const start =
    entry.localOffset +
    30 +
    view.getUint16(entry.localOffset + 26, true) +
    view.getUint16(entry.localOffset + 28, true);
  const raw = bytes.subarray(start, start + entry.compressedSize);
  if (entry.method === 0) return new TextDecoder().decode(raw);
  if (entry.method === 8) return new TextDecoder().decode(await inflateRaw(raw));
  throw new Error(`iA export uses an unsupported zip compression method (${entry.method}).`);
}

/** Convert an `A1`-style reference to a zero-based column index. */
function columnIndex(reference: string): number {
  const letters = (reference.match(/^[A-Za-z]+/) || [''])[0].toUpperCase();
  let index = 0;
  for (let i = 0; i < letters.length; i += 1) index = index * 26 + (letters.charCodeAt(i) - 64);
  return index - 1;
}

/** Read one `<c>` element's value. */
function readCell(cell: Element, sharedStrings: string[]): XlsxCell {
  const type = cell.getAttribute('t');
  if (type === 'inlineStr') return cell.querySelector('is')?.textContent ?? '';
  const raw = cell.querySelector('v')?.textContent;
  if (raw === undefined || raw === null || raw === '') return null;
  if (type === 's') return sharedStrings[Number(raw)] ?? null;
  if (type === 'str') return raw;
  if (type === 'b') return raw === '1';
  const value = Number(raw);
  return Number.isFinite(value) ? value : raw;
}

/**
 * Read the first worksheet of an xlsx workbook into rows of cells.
 * Column positions are preserved (sparse cells become `null`).
 *
 * @param buffer - Workbook bytes
 * @returns Rows of cell values
 * @throws When the file is not a readable xlsx workbook
 */
export async function readXlsxRows(buffer: ArrayBuffer | Uint8Array): Promise<XlsxCell[][]> {
  const bytes = toBytes(buffer);
  const entries = readEntries(bytes);

  const sheetName = Array.from(entries.keys())
    .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name))
    .sort()[0];
  if (!sheetName) throw new Error('iA export does not contain a worksheet.');

  const sheetXml = await readText(bytes, entries, sheetName);
  const stringsXml = await readText(bytes, entries, 'xl/sharedStrings.xml');
  const parser = new DOMParser();

  const sharedStrings = stringsXml
    ? Array.from(parser.parseFromString(stringsXml, 'text/xml').querySelectorAll('si')).map(
        (si) => si.textContent ?? '',
      )
    : [];

  const sheet = parser.parseFromString(sheetXml as string, 'text/xml');
  return Array.from(sheet.querySelectorAll('row')).map((row) => {
    const cells: XlsxCell[] = [];
    row.querySelectorAll('c').forEach((cell) => {
      const index = columnIndex(cell.getAttribute('r') || '');
      if (index >= 0) cells[index] = readCell(cell, sharedStrings);
    });
    return Array.from(cells, (value) => value ?? null);
  });
}
