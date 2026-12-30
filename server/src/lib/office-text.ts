import zlib from 'node:zlib';

// Word, Excel and PowerPoint files are zip files with XML inside, so reading their
// text needs no library: find the parts, inflate them, keep the text.

const MAX_PART = 64 << 20; // a part that inflates past this is refused, so a zip bomb cannot fill RAM

/** The parts of a zip file whose name matches, by name. */
export function unzip(buf: Buffer, want: RegExp): Map<string, string> {
  const out = new Map<string, string>();
  let end = buf.length - 22;
  while (end >= 0 && end > buf.length - 65_558 && buf.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0 || buf.readUInt32LE(end) !== 0x06054b50) throw new Error('This is not a readable Office file.');
  let at = buf.readUInt32LE(end + 16);
  let total = 0;
  for (let n = buf.readUInt16LE(end + 10); n > 0 && buf.readUInt32LE(at) === 0x02014b50; n--) {
    const method = buf.readUInt16LE(at + 10), size = buf.readUInt32LE(at + 20), nameLen = buf.readUInt16LE(at + 28);
    const name = buf.toString('utf8', at + 46, at + 46 + nameLen);
    if (want.test(name)) {
      const local = buf.readUInt32LE(at + 42);
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const raw = buf.subarray(start, start + size);
      const data = method === 0 ? raw : zlib.inflateRawSync(raw, { maxOutputLength: MAX_PART });
      if ((total += data.length) > MAX_PART * 2) throw new Error('This Office file is too large to read.');
      out.set(name, data.toString('utf8'));
    }
    at += 46 + nameLen + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
  }
  return out;
}

const ENTITY: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s: string) => s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) =>
  hex || dec ? String.fromCodePoint(Math.min(parseInt(hex ?? dec, hex ? 16 : 10), 0x10ffff)) : ENTITY[name] ?? all);
const textOf = (xml: string, tag: string) => [...xml.matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?>([^<]*)</${tag}>`, 'g'))].map(m => decode(m[1])).join('');
const byNumber = (a: string, b: string) => Number(/(\d+)\.xml$/.exec(a)?.[1]) - Number(/(\d+)\.xml$/.exec(b)?.[1]);

export function docxText(buf: Buffer): string {
  const xml = unzip(buf, /^word\/document\.xml$/).get('word/document.xml');
  if (!xml) throw new Error('This is not a readable Word file.');
  const paragraph = (p: string) => {
    const heading = /<w:pStyle w:val="(?:Heading|heading)(\d)"/.exec(p);
    const line = textOf(p.replace(/<w:(?:tab|br|cr)(?:\s[^>]*)?\/>/g, '<w:t> </w:t>'), 'w:t').trim();
    return line && heading ? `${'#'.repeat(Number(heading[1]))} ${line}` : line && /<w:numPr>/.test(p) ? `- ${line}` : line;
  };
  // A table row becomes one line, its cells split by |.
  const rows = xml.replace(/<w:tr[ >][\s\S]*?<\/w:tr>/g, row => {
    const cells = [...row.matchAll(/<w:tc[ >][\s\S]*?<\/w:tc>/g)].map(c => textOf(c[0], 'w:t').trim());
    return `<w:p><w:t>| ${cells.join(' | ').replace(/&/g, '&amp;').replace(/</g, '&lt;')} |</w:t></w:p>`;
  });
  return [...rows.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)].map(m => paragraph(m[0])).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function pptxText(buf: Buffer): { text: string; slides: number } {
  const parts = unzip(buf, /^ppt\/slides\/slide\d+\.xml$/);
  if (!parts.size) throw new Error('This is not a readable PowerPoint file.');
  const text = [...parts.keys()].sort(byNumber).map((name, i) => {
    const lines = [...parts.get(name)!.matchAll(/<a:p[ >][\s\S]*?<\/a:p>/g)].map(m => textOf(m[0], 'a:t').trim()).filter(Boolean);
    return `Slide ${i + 1}\n${lines.join('\n')}`;
  }).join('\n\n');
  return { text, slides: parts.size };
}

const csvCell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
const columnIndex = (ref: string) => [...ref.replace(/\d/g, '')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

export function xlsxText(buf: Buffer, maxRows = 2000): { text: string; sheets: number; truncated: boolean } {
  const parts = unzip(buf, /^xl\/(workbook|sharedStrings|styles)\.xml$|^xl\/_rels\/workbook\.xml\.rels$|^xl\/worksheets\/[^/]+\.xml$/);
  const book = parts.get('xl/workbook.xml');
  if (!book) throw new Error('This is not a readable Excel file.');
  const attr = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
  const shared = [...(parts.get('xl/sharedStrings.xml') ?? '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m => textOf(m[1], 't'));
  // A date is stored as a day count; only the cell's style says it is a date.
  const styles = parts.get('xl/styles.xml') ?? '';
  const dateFormats = new Set(['14', '15', '16', '17', '22', ...[...styles.matchAll(/<numFmt\s[^>]*>/g)]
    .filter(m => /[ymd]/i.test((attr(m[0], 'formatCode') ?? '').replace(/"[^"]*"|\[[^\]]*\]|&quot;.*?&quot;/g, ''))).map(m => attr(m[0], 'numFmtId')!)]);
  const isDate = [...(/<cellXfs[\s\S]*?<\/cellXfs>/.exec(styles)?.[0] ?? '').matchAll(/<xf\s[^>]*>/g)].map(m => dateFormats.has(attr(m[0], 'numFmtId') ?? ''));
  const targets = new Map([...(parts.get('xl/_rels/workbook.xml.rels') ?? '').matchAll(/<Relationship\s[^>]*>/g)].map(m => [attr(m[0], 'Id'), attr(m[0], 'Target')]));
  let truncated = false;
  const sheets = [...book.matchAll(/<sheet\s[^>]*>/g)].flatMap(m => {
    const target = targets.get(attr(m[0], 'r:id')) ?? '';
    const xml = parts.get(target.startsWith('/') ? target.slice(1) : `xl/${target}`);
    if (!xml) return [];
    const rows = [...xml.matchAll(/<row[ >][\s\S]*?<\/row>/g)];
    if (rows.length > maxRows) truncated = true;
    const lines = rows.slice(0, maxRows).map(row => {
      const cells: string[] = [];
      for (const c of row[0].matchAll(/<c(\s[^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const at = columnIndex(attr(c[1], 'r') ?? '');
        const type = attr(c[1], 't'), value = textOf(c[2] ?? '', 'v');
        const day = type === undefined && value !== '' && isDate[Number(attr(c[1], 's') ?? -1)] ? new Date(Math.round((Number(value) - 25569) * 86_400_000)) : null;
        const shown = type === 's' ? shared[Number(value)] ?? '' : type === 'inlineStr' ? textOf(c[2] ?? '', 't') : type === 'b' ? (value === '1' ? 'TRUE' : 'FALSE')
          : day && !Number.isNaN(day.getTime()) ? day.toISOString().slice(0, Number(value) % 1 ? 16 : 10).replace('T', ' ') : value;
        if (at >= 0 && at < 16_384) cells[at] = shown; else cells.push(shown);
      }
      return Array.from(cells, v => csvCell(v ?? '')).join(',');
    });
    return [`Sheet: ${decode(attr(m[0], 'name') ?? '')}\n${lines.join('\n')}${rows.length > maxRows ? `\n(${rows.length - maxRows} more rows are not shown)` : ''}`];
  });
  return { text: sheets.join('\n\n'), sheets: sheets.length, truncated };
}
