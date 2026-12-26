/**
 * Zero-dependency PDF text-item extractor for Webull Canada monthly statements.
 *
 * Uses the browser's built-in `DecompressionStream('deflate')` to decompress
 * `/FlateDecode` content streams and a lightweight PDF content-stream tokenizer
 * to extract positioned `(x, y, text)` items grouped into visual rows.
 *
 * @module integrations/webull/source/pdfExtractor
 */

/** A single positioned text fragment extracted from a PDF content stream. */
export interface PdfTextItem {
  x: number;
  y: number;
  text: string;
}

/** A horizontal row of PDF text items sorted left-to-right. */
export interface PdfRow {
  y: number;
  items: PdfTextItem[];
}

type PdfOperand =
  | { type: 'num'; value: number }
  | { type: 'str'; value: string }
  | { type: 'arr'; value: Array<{ type: 'num'; value: number } | { type: 'str'; value: string }> };

const DELIMITER_RE = /[\s[\]()<>/%]/;
const NUMBER_RE = /^[+-]?\d*\.?\d+$/;

/**
 * Inflate a zlib/FlateDecode byte slice into a Latin-1 string using the
 * browser's native `DecompressionStream('deflate')`.
 *
 * @param bytes - Compressed zlib bytes
 * @returns Decompressed Latin-1 string
 */
export async function inflateDeflateStream(bytes: Uint8Array): Promise<string> {
  const ds = new DecompressionStream('deflate');
  const writer = ds.writable.getWriter();
  const writeDone = writer
    .write(bytes as BufferSource)
    .then(() => writer.close())
    .catch(() => {});

  const chunks: Uint8Array[] = [];
  const reader = ds.readable.getReader();
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if (value) chunks.push(value);
  }
  await writeDone;

  let totalLength = 0;
  for (const chunk of chunks) totalLength += chunk.length;
  const merged = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return new TextDecoder('latin1').decode(merged);
}

/** Decode PDF literal string escape sequences (`\n`, `\r`, `\t`, `\(`, `\)`, `\\`, octal). */
function unescapePdfString(raw: string): string {
  return raw.replace(/\\([nrt()\\]|[0-7]{1,3})/g, (_match, seq: string) => {
    if (seq === 'n') return '\n';
    if (seq === 'r') return '\r';
    if (seq === 't') return '\t';
    if (seq.length === 1 && !/[0-7]/.test(seq)) return seq;
    return String.fromCharCode(parseInt(seq, 8));
  });
}

/** Read a parenthesized PDF literal string starting at index `start` (pointing at `(`). */
function readLiteralString(stream: string, start: number): { value: string; nextIndex: number } {
  const len = stream.length;
  let depth = 1;
  let i = start + 1;
  while (i < len && depth > 0) {
    const ch = stream[i];
    if (ch === '\\') {
      i += 2;
    } else if (ch === '(') {
      depth += 1;
      i += 1;
    } else if (ch === ')') {
      depth -= 1;
      i += 1;
    } else {
      i += 1;
    }
  }
  return { value: unescapePdfString(stream.slice(start + 1, i - 1)), nextIndex: i };
}

/** Read a `[...]` TJ array starting at `start` (pointing at `[`). */
function readArrayOperand(
  stream: string,
  start: number,
): { value: Array<{ type: 'num'; value: number } | { type: 'str'; value: string }>; nextIndex: number } {
  const len = stream.length;
  const items: Array<{ type: 'num'; value: number } | { type: 'str'; value: string }> = [];
  let i = start + 1;
  while (i < len && stream[i] !== ']') {
    const ch = stream[i];
    if (/\s/.test(ch)) {
      i += 1;
    } else if (ch === '(') {
      const lit = readLiteralString(stream, i);
      items.push({ type: 'str', value: lit.value });
      i = lit.nextIndex;
    } else {
      let j = i;
      while (j < len && !/[\s[\]()]/.test(stream[j])) j += 1;
      const num = parseFloat(stream.slice(i, j));
      if (Number.isFinite(num)) items.push({ type: 'num', value: num });
      i = j === i ? i + 1 : j;
    }
  }
  return { value: items, nextIndex: i < len ? i + 1 : len };
}

/** Collapse a `TJ` array into a single string, inserting spaces for wide negative kerning offsets. */
function joinTjArray(arr: Array<{ type: 'num'; value: number } | { type: 'str'; value: string }>): string {
  let out = '';
  for (const entry of arr) {
    if (entry.type === 'str') {
      out += entry.value;
    } else if (entry.value < -250) {
      out += ' ';
    }
  }
  return out;
}

/** Apply one PDF text operator inside a `BT`..`ET` block. */
function applyTextOperator(
  token: string,
  operands: PdfOperand[],
  state: { tx: number; ty: number; tl: number },
  items: PdfTextItem[],
): void {
  const len = operands.length;
  const last = len > 0 ? operands[len - 1] : null;
  const prev = len > 1 ? operands[len - 2] : null;

  if (token === 'Tm' && len >= 6 && prev?.type === 'num' && last?.type === 'num') {
    state.tx = prev.value;
    state.ty = last.value;
  } else if ((token === 'Td' || token === 'TD') && prev?.type === 'num' && last?.type === 'num') {
    state.tx += prev.value;
    state.ty += last.value;
    if (token === 'TD') state.tl = -last.value;
  } else if (token === 'TL' && last?.type === 'num') {
    state.tl = last.value;
  } else if (token === 'T*') {
    state.ty -= state.tl;
  } else if ((token === 'Tj' || token === "'") && last?.type === 'str') {
    if (token === "'") state.ty -= state.tl;
    if (last.value.trim().length > 0) {
      items.push({ x: Math.round(state.tx), y: Math.round(state.ty), text: last.value });
    }
  } else if (token === 'TJ' && last?.type === 'arr') {
    const joined = joinTjArray(last.value);
    if (joined.trim().length > 0) {
      items.push({ x: Math.round(state.tx), y: Math.round(state.ty), text: joined });
    }
  }
}

/**
 * Tokenize a decompressed PDF content stream and extract positioned text items.
 *
 * Parses string literals before matching `BT`/`ET` operators so literal strings
 * containing `ET` (e.g. `ETF`, `NET`, `MARKET`) never terminate a text block early.
 *
 * @param stream - Decompressed PDF content stream
 * @returns Positioned text items
 */
export function tokenizePdfContentStream(stream: string): PdfTextItem[] {
  const items: PdfTextItem[] = [];
  const state = { tx: 0, ty: 0, tl: 0 };
  const operands: PdfOperand[] = [];
  let inText = false;
  let i = 0;
  const len = stream.length;

  while (i < len) {
    const ch = stream[i];
    if (/\s/.test(ch)) {
      i += 1;
    } else if (ch === '%') {
      while (i < len && stream[i] !== '\n' && stream[i] !== '\r') i += 1;
    } else if (ch === '(') {
      const lit = readLiteralString(stream, i);
      if (inText) operands.push({ type: 'str', value: lit.value });
      i = lit.nextIndex;
    } else if (ch === '[') {
      const arr = readArrayOperand(stream, i);
      if (inText) operands.push({ type: 'arr', value: arr.value });
      i = arr.nextIndex;
    } else if (ch === '<' && stream[i + 1] === '<') {
      i += 2;
    } else if (ch === '>' && stream[i + 1] === '>') {
      i += 2;
    } else if (ch === '<') {
      const end = stream.indexOf('>', i + 1);
      i = end === -1 ? len : end + 1;
    } else if (ch === '/') {
      i += 1;
      while (i < len && !DELIMITER_RE.test(stream[i])) i += 1;
    } else {
      let j = i;
      while (j < len && !DELIMITER_RE.test(stream[j])) j += 1;
      if (j === i) {
        i += 1;
      } else {
        const token = stream.slice(i, j);
        i = j;
        if (token === 'BT') {
          inText = true;
          state.tx = 0;
          state.ty = 0;
          operands.length = 0;
        } else if (token === 'ET') {
          inText = false;
          operands.length = 0;
        } else if (inText) {
          if (NUMBER_RE.test(token)) {
            operands.push({ type: 'num', value: parseFloat(token) });
          } else {
            applyTextOperator(token, operands, state, items);
            operands.length = 0;
          }
        }
      }
    }
  }
  return items;
}

/**
 * Group positioned text items into visual horizontal rows (top-to-bottom,
 * left-to-right within each row).
 *
 * @param items - Positioned text items from a single content stream
 * @param yTolerance - Maximum Y difference in points to treat as the same row
 * @returns Visual rows sorted top-to-bottom
 */
export function groupItemsIntoRows(items: PdfTextItem[], yTolerance = 2): PdfRow[] {
  const buckets = new Map<number, PdfTextItem[]>();
  for (const item of items) {
    let matchedKey: number | null = null;
    for (const key of buckets.keys()) {
      if (Math.abs(key - item.y) <= yTolerance) {
        matchedKey = key;
        break;
      }
    }
    const bucketKey = matchedKey ?? item.y;
    const list = buckets.get(bucketKey);
    if (list) list.push(item);
    else buckets.set(bucketKey, [item]);
  }

  return Array.from(buckets.entries())
    .sort((a, b) => b[0] - a[0])
    .map(([y, rowItems]) => ({
      y,
      items: rowItems.sort((a, b) => a.x - b.x),
    }));
}

/** Try decompressing a FlateDecode slice, trimming up to 2 trailing CR/LF bytes if needed. */
async function tryInflateStream(bytes: Uint8Array, start: number, end: number): Promise<string | null> {
  for (const trim of [0, 1, 2]) {
    if (end - trim <= start) break;
    try {
      return await inflateDeflateStream(bytes.slice(start, end - trim));
    } catch {
      // Retry with shorter slice when PDF pads CR/LF before endstream.
    }
  }
  return null;
}

/**
 * Extract all text-bearing content streams from a raw PDF `ArrayBuffer`.
 *
 * @param buffer - Raw PDF file bytes
 * @returns Visual rows for each text-bearing content stream in document order
 */
export async function extractPdfPages(buffer: ArrayBuffer): Promise<PdfRow[][]> {
  const bytes = new Uint8Array(buffer);
  const latin = new TextDecoder('latin1').decode(bytes);
  const pages: PdfRow[][] = [];
  let pos = 0;

  while (pos < latin.length) {
    const streamIdx = latin.indexOf('stream', pos);
    if (streamIdx === -1) break;
    if (streamIdx >= 3 && latin.slice(streamIdx - 3, streamIdx) === 'end') {
      pos = streamIdx + 6;
    } else {
      let start = streamIdx + 6;
      if (bytes[start] === 13 && bytes[start + 1] === 10) start += 2;
      else if (bytes[start] === 10 || bytes[start] === 13) start += 1;

      const endIdx = latin.indexOf('endstream', start);
      if (endIdx === -1) break;

      const dictStart = latin.lastIndexOf('<<', streamIdx);
      const dict = dictStart >= 0 ? latin.slice(dictStart, streamIdx) : '';
      const isImage = dict.includes('/Image');
      const isFlate = dict.includes('/FlateDecode');

      if (!isImage) {
        const text = isFlate ? await tryInflateStream(bytes, start, endIdx) : latin.slice(start, endIdx);
        if (text && text.includes('BT') && (text.includes('Tj') || text.includes('TJ') || text.includes("'"))) {
          const items = tokenizePdfContentStream(text);
          if (items.length > 0) pages.push(groupItemsIntoRows(items));
        }
      }
      pos = endIdx + 9;
    }
  }
  return pages;
}

export default {
  inflateDeflateStream,
  tokenizePdfContentStream,
  groupItemsIntoRows,
  extractPdfPages,
};
