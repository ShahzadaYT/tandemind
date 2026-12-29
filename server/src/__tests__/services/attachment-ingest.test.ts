import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import type { Server } from 'node:http';
import sharp from 'sharp';
import { createApp } from '../../app.js';
import { getDb, initDb } from '../../db/index.js';
import { mintDashboardToken } from '../helpers/auth.js';
import { frameTimes, kindOf } from '../../services/attachment-ingest.js';
import { deleteOrphanAttachments } from '../../services/playground-attachments.js';

/** A small zip file, as Office writes them. */
function zip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [], central: Buffer[] = [];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = zlib.deflateRawSync(text), n = Buffer.from(name);
    const l = Buffer.alloc(30); l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(8, 8); l.writeUInt32LE(data.length, 18); l.writeUInt32LE(text.length, 22); l.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(8, 10); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(text.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    locals.push(l, n, data); central.push(c, n); at += 30 + n.length + data.length;
  }
  const dir = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length / 2, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...locals, dir, end]);
}

const pdf = (() => {
  const body = 'BT /F1 18 Tf 20 100 Td (The invoice total is 412 pounds and it is due in March next year.) Tj ET';
  const objects = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>', '<</Type/Page/Parent 2 0 R/MediaBox[0 0 800 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>', `<</Length ${body.length}>>stream\n${body}\nendstream`, '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>'];
  let out = '%PDF-1.4\n'; const offsets: number[] = [];
  objects.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj${o}endobj\n`; });
  const xref = out.length;
  out += `xref\n0 6\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size 6/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out);
})();

const xlsx = zip({
  'xl/workbook.xml': '<workbook><sheets><sheet name="Costs &amp; dates" sheetId="1" r:id="rId1"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
  'xl/sharedStrings.xml': '<sst><si><t>Item</t></si><si><r><t>Camera, </t></r><r><t>used</t></r></si></sst>',
  'xl/styles.xml': '<styleSheet><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>',
  'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>Bought</t></is></c></row><row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"/><c r="C2" s="1"><v>46023</v></c></row></sheetData></worksheet>',
});

const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();

describe('/api/attachments/ingest', () => {
  let server: Server; let base: string; let token: string; let work: string;
  const send = async (files: Record<string, Buffer>, mode = 'local', auth = token) => {
    const form = new FormData();
    for (const [name, data] of Object.entries(files)) form.append('files', new Blob([new Uint8Array(data)]), name);
    const res = await fetch(`${base}/attachments/ingest?targetMode=${mode}`, { method: 'POST', headers: { Authorization: `Bearer ${auth}` }, body: form });
    return { status: res.status, body: await res.json() as any };
  };
  const one = async (name: string, data: Buffer) => { const r = await send({ [name]: data }); expect(r.body.failed ?? []).toEqual([]); return r.body.attachments[0]; };

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    work = fs.mkdtempSync(path.join(os.tmpdir(), 'ingest-test-'));
    process.env.LOCALHUB_DATA_DIR = work; // no speech recognition here
    initDb(':memory:'); token = mintDashboardToken('files@example.com');
    server = createApp().listen(0, '127.0.0.1');
    await new Promise<void>(r => server.once('listening', () => r()));
    base = `http://127.0.0.1:${(server.address() as any).port}/api`;
  });
  afterAll(() => { server.close(); delete process.env.LOCALHUB_DATA_DIR; fs.rmSync(work, { recursive: true, force: true }); });

  it('needs a dashboard session', async () => { expect((await send({ 'a.txt': Buffer.from('x') }, 'local', 'nope')).status).toBe(401); });

  it('a picture is made smaller, more so for a cloud model, and can be fetched back', async () => {
    const big = await sharp({ create: { width: 3000, height: 1500, channels: 3, background: '#a33' } }).png().toBuffer();
    const local = (await send({ 'photo.png': big })).body.attachments[0];
    expect([local.kind, local.width, local.height, local.ref]).toEqual(['image', 1536, 768, `attachment:${local.id}`]);
    expect((await send({ 'photo.png': big }, 'cloud')).body.attachments[0].width).toBe(1024);
    const back = await fetch(base.replace(/\/api$/, '') + local.previewUrl, { headers: { Authorization: `Bearer ${token}` } });
    expect(back.headers.get('content-type')).toContain('image/jpeg');
  });

  it('reads pdf, Word, Excel, PowerPoint and code as text', async () => {
    const p = await one('invoice.pdf', pdf);
    expect(p.pageCount).toBe(1); expect(p.extractedText).toContain('412 pounds'); expect(p.warnings).toBeUndefined();
    const doc = await one('notes.docx', zip({ 'word/document.xml': '<w:document><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Plan</w:t></w:r></w:p><w:p><w:r><w:t xml:space="preserve">Fish </w:t></w:r><w:r><w:t>&amp; chips</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>a</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>b &lt; c</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>' }));
    expect(doc.extractedText).toBe('# Plan\nFish & chips\n| a | b < c |');
    expect((await one('costs.xlsx', xlsx)).extractedText).toBe('Sheet: Costs & dates\nItem,,Bought\n"Camera, used",,2026-01-01');
    const slides = await one('talk.pptx', zip({ 'ppt/slides/slide10.xml': '<a:p><a:r><a:t>Last</a:t></a:r></a:p>', 'ppt/slides/slide2.xml': '<a:p><a:r><a:t>First</a:t></a:r></a:p>' }));
    expect(slides.extractedText).toBe('Slide 1\nFirst\n\nSlide 2\nLast');
    const code = await one('main.rs', Buffer.from('fn main() {}\n'));
    expect([code.kind, code.extractedText]).toEqual(['code', 'fn main() {}\n']);
  });

  it('a bad file is named, and the good ones next to it still arrive', async () => {
    const r = await send({ 'ok.md': Buffer.from('# hi'), 'old.xls': Buffer.from('x'), 'tool.exe': Buffer.from('MZ'), 'fake.txt': Buffer.from([1, 0, 2]), 'broken.docx': Buffer.from('not a zip at all, really not') });
    expect(r.status).toBe(200);
    expect(r.body.attachments.map((a: any) => a.filename)).toEqual(['ok.md']);
    expect(r.body.failed.map((f: any) => f.filename)).toEqual(['old.xls', 'tool.exe', 'fake.txt', 'broken.docx']);
    expect(r.body.failed[0].message).toContain('.xlsx');
    expect((await send({ 'tool.exe': Buffer.from('MZ') })).status).toBe(422);
  });

  it.runIf(hasFfmpeg)('a video becomes pictures with their times; the second time it comes from the store', async () => {
    const file = path.join(work, 'clip.mp4');
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=1280x720:rate=10:duration=3', '-pix_fmt', 'yuv420p', '-y', file]);
    const bytes = fs.readFileSync(file);
    const v = await one('clip.mp4', bytes);
    expect(v.kind).toBe('video'); expect(v.durationSec).toBeCloseTo(3, 0);
    expect(v.frames.map((f: any) => f.timestampSec)).toEqual([0.25, 0.75, 1.25, 1.75, 2.25, 2.75]);
    expect([v.width, v.height]).toEqual([768, 432]);
    expect((await one('clip.mp4', bytes)).frames).toEqual(v.frames);
    // Waiting in the composer: cleaning up after a deleted chat leaves it alone. A day later it goes.
    expect(deleteOrphanAttachments(getDb())).toBe(0);
    getDb().prepare('UPDATE playground_attachments SET created_at_ms = created_at_ms - 86400000').run();
    expect(deleteOrphanAttachments(getDb())).toBeGreaterThan(6);
  }, 30_000);
  it.runIf(hasFfmpeg)('takes bmp pictures too', async () => {
    const bmp = path.join(work, 'a.bmp');
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=red:size=64x32', '-frames:v', '1', '-y', bmp]);
    expect((await one('a.bmp', fs.readFileSync(bmp))).width).toBe(64);
  });

  it('knows the kinds, and looks at 6 to 16 places in a video', () => {
    expect(['a.JPG', 'b.mov', 'c.pdf', 'd.tsx', 'e.m4a', 'Dockerfile', 'f.zip'].map(kindOf)).toEqual(['image', 'video', 'document', 'code', 'audio', 'code', null]);
    expect([1, 60, 300, 3600].map(s => frameTimes(s).length)).toEqual([6, 8, 12, 16]);
  });
});
