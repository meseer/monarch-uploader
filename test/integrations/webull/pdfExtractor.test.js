import { describe, it, expect } from 'vitest';
import { deflateSync } from 'node:zlib';
import {
  extractPdfPages,
  groupItemsIntoRows,
  inflateDeflateStream,
  tokenizePdfContentStream,
} from '../../../src/integrations/webull/source/pdfExtractor';

/** Build a minimal synthetic PDF ArrayBuffer containing the given object streams. */
function buildSyntheticPdf(entries) {
  const parts = [Buffer.from('%PDF-1.4\n', 'latin1')];
  entries.forEach((entry, idx) => {
    const body = entry.flate ? deflateSync(Buffer.from(entry.content, 'latin1')) : Buffer.from(entry.content, 'latin1');
    const filter = entry.flate ? ' /Filter /FlateDecode' : '';
    const subtype = entry.isImage ? ' /Subtype /Image' : '';
    const pad = entry.trailingCrlf ? '\r\n' : '';
    parts.push(
      Buffer.from(`${idx + 1} 0 obj\n<< /Length ${body.length}${filter}${subtype} >>\nstream\r\n`, 'latin1'),
      body,
      Buffer.from(`${pad}endstream\nendobj\n`, 'latin1'),
    );
  });
  parts.push(Buffer.from('%%EOF\n', 'latin1'));
  const merged = Buffer.concat(parts);
  return merged.buffer.slice(merged.byteOffset, merged.byteOffset + merged.byteLength);
}

describe('webull pdfExtractor', () => {
  it('inflates zlib/deflate streams using DecompressionStream', async () => {
    const compressed = new Uint8Array(deflateSync(Buffer.from('BT (Hello World) Tj ET', 'latin1')));
    const inflated = await inflateDeflateStream(compressed);
    expect(inflated).toBe('BT (Hello World) Tj ET');
  });

  it('tokenizes PDF text operators, escapes, TJ arrays, and strings containing ET', () => {
    const stream = [
      '% comment line',
      '/F1 10 Tf',
      'BT',
      '1 0 0 1 45 700 Tm',
      '12 TL',
      '(Sample \\(ETF\\) & \\101\\nLine) Tj',
      "(Next Row)'",
      '100 0 Td',
      '[(Cr) -10 (edit) -300 (Interest)] TJ',
      '0 -15 TD',
      'T*',
      '(Shifted) Tj',
      'ET',
    ].join('\n');

    const items = tokenizePdfContentStream(stream);
    expect(items).toEqual([
      { x: 45, y: 700, text: 'Sample (ETF) & A\nLine' },
      { x: 45, y: 688, text: 'Next Row' },
      { x: 145, y: 688, text: 'Credit Interest' },
      { x: 145, y: 658, text: 'Shifted' },
    ]);
  });

  it('groups positioned items into top-to-bottom rows sorted left-to-right', () => {
    const rows = groupItemsIntoRows([
      { x: 200, y: 500, text: 'Right' },
      { x: 50, y: 501, text: 'Left' },
      { x: 50, y: 600, text: 'Header' },
    ]);
    expect(rows).toEqual([
      { y: 600, items: [{ x: 50, y: 600, text: 'Header' }] },
      {
        y: 500,
        items: [
          { x: 50, y: 501, text: 'Left' },
          { x: 200, y: 500, text: 'Right' },
        ],
      },
    ]);
  });

  it('extracts both FlateDecode and uncompressed streams while skipping /Image objects', async () => {
    const pdf = buildSyntheticPdf([
      {
        flate: true,
        isImage: true,
        content: 'BT 1 0 0 1 10 10 Tm (Ignored Image) Tj ET',
      },
      {
        flate: true,
        trailingCrlf: true,
        content: 'BT 1 0 0 1 45 500 Tm (Flate Page) Tj ET',
      },
      {
        flate: false,
        content: 'BT 1 0 0 1 45 480 Tm (Plain Page) Tj ET',
      },
    ]);

    const pages = await extractPdfPages(pdf);
    expect(pages).toHaveLength(2);
    expect(pages[0][0].items[0].text).toBe('Flate Page');
    expect(pages[1][0].items[0].text).toBe('Plain Page');
  });

  it('returns an empty array for non-PDF or corrupt buffers', async () => {
    const emptyBuf = new TextEncoder().encode('not a pdf').buffer;
    expect(await extractPdfPages(emptyBuf)).toEqual([]);

    // Corrupt FlateDecode stream is skipped cleanly; <<dict>>, <hex>, nested parens, and \r/\t escapes tokenize cleanly.
    const raw = [
      '%PDF-1.4\n',
      '1 0 obj\n<< /Filter /FlateDecode >>\nstream\nnot-valid-zlib\nendstream\nendobj\n',
      '2 0 obj\n<< >>\nstream\n',
      '<< /Type /Font >> <AABB> BT ) ] 1 0 0 1 10 20 Tm (Hi (nested)\\r\\t\\\\) Tj ET\n',
      'endstream\nendobj\n',
      '3 0 obj\n<< >>\nstream\nendstream\nendobj\n',
      '4 0 obj\nendstream\nstream\nunterminated\n',
    ].join('');
    const pages = await extractPdfPages(new TextEncoder().encode(raw).buffer);
    expect(pages).toHaveLength(1);
    expect(pages[0][0].items[0].text).toBe('Hi (nested)\r\t\\');
  });
});
