// Offer document text for the release value check and the nightly page check (row E-checker-documents-not-downloaded).
// The source is read first. When it cannot be reached (BSE's listing host times out from GitHub runners, SEBI cuts some
// downloads), the server's stored copy is read, only if its bytes have the document's fingerprint, and the record says so.
// A document read from neither is named as not read; it is never treated as a document that proves nothing.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { filingLines } from './release-values.mjs';

export const DOC_ORDER = ['PROSPECTUS', 'RHP', 'PRICE_BAND_AD', 'DRHP'];

const fingerprint = (bytes) => createHash('sha256').update(bytes).digest('hex');
const isDocument = (bytes) => ['%PDF', 'PK'].some((magic) => bytes.subarray(0, magic.length).toString() === magic);

const run = promisify(execFile);
const BIG = 256 * 1024 * 1024;

/** The PDF files inside a zip, as bytes. */
export async function zipPdfs(bytes, stem) {
  const zip = `${stem}.zip`;
  writeFileSync(zip, bytes);
  try {
    const names = (await run('unzip', ['-Z1', zip])).stdout.split('\n').filter((n) => /\.pdf$/i.test(n));
    const out = [];
    for (const n of names) out.push((await run('unzip', ['-p', zip, n.replace(/[[\]*?]/g, '\\$&')], { encoding: 'buffer', maxBuffer: BIG })).stdout);
    return out;
  } finally {
    rmSync(zip, { force: true });
  }
}

// A document's fingerprint is the file's own, or for a zip the PDF member's (the scraper stores the member).
async function hasFingerprint(bytes, sha256, stem) {
  if (fingerprint(bytes) === sha256) return true;
  if (bytes.subarray(0, 2).toString() !== 'PK') return false;
  const members = await zipPdfs(bytes, stem).catch(() => []); // a zip that cannot be opened is reported by toText
  return members.some((m) => fingerprint(m) === sha256);
}

/** fetchDoc(url) -> { body } or { why }; toText(bytes, stem) -> text. */
async function readOne(doc, { cacheFile, copiesDir, fetchDoc, toText }) {
  const noteFile = `${cacheFile}.note.json`;
  if (existsSync(cacheFile)) {
    return { text: readFileSync(cacheFile, 'utf8'), ...(existsSync(noteFile) && JSON.parse(readFileSync(noteFile, 'utf8'))) };
  }
  let { body, why } = await fetchDoc(doc.url);
  if (body && !isDocument(body)) [body, why] = [null, 'not a PDF or zip'];
  const note = {};
  const stem = cacheFile.replace(/\.txt$/, '');
  if (body && doc.sha256 && !(await hasFingerprint(body, doc.sha256, stem))) note.changed = 'changed at the source since our copy; the new file was read';
  if (!body && copiesDir && doc.sha256) {
    const copy = join(copiesDir, `${doc.sha256}.pdf`);
    const bytes = existsSync(copy) ? readFileSync(copy) : null;
    if (bytes && isDocument(bytes) && fingerprint(bytes) === doc.sha256) {
      body = bytes;
      note.copy = `source not reached (${why}); read from the server's stored copy, so a change at the source was not checked`;
      if (/\.zip(#|$)/i.test(doc.url) && bytes.subarray(0, 4).toString() === '%PDF') note.copy += '; only that file of the zip was read';
    }
  }
  if (!body) return { why };
  let text;
  try {
    text = await toText(body, stem);
  } catch (error) {
    return { why: `unreadable file: ${error.message.split('\n')[0]}` };
  }
  writeFileSync(cacheFile, text);
  if (note.copy || note.changed) writeFileSync(noteFile, JSON.stringify(note));
  return { text, ...note };
}

/** Up to two documents with text for one IPO, best first, and the record of what was not read, copied or changed. */
export async function readFilings(slug, detail, { cacheDir, ...deps }) {
  const docs = (detail.documents ?? []).filter((d) => d.isActive && d.url && DOC_ORDER.includes(d.type))
    .sort((a, b) => DOC_ORDER.indexOf(a.type) - DOC_ORDER.indexOf(b.type));
  const out = { filings: [], unread: [], fromCopy: [], changed: [] };
  for (const doc of docs.slice(0, 3)) {
    const cacheFile = join(cacheDir, `${slug}-${doc.type}-${String(doc.sha256 ?? '').slice(0, 12)}.txt`);
    const got = await readOne(doc, { ...deps, cacheFile });
    const named = { type: doc.type, url: doc.url, sha256: doc.sha256 ?? null };
    if (got.text === undefined) { out.unread.push({ ...named, why: got.why }); continue; }
    if (got.copy) out.fromCopy.push({ ...named, note: got.copy });
    if (got.changed) out.changed.push({ ...named, note: got.changed });
    if (got.text.trim().length > 2000) out.filings.push({ type: doc.type, lines: filingLines(got.text) });
    if (out.filings.length === 2) break;
  }
  return out;
}

/** A value no source proved, on an IPO with a document not read, says so instead of "not found in the document". */
export function markNotRead(rows, unread) {
  for (const row of rows) {
    const missed = unread[row.slug];
    if (missed && row.verdict === 'not_provable' && !row.printed) row.note = `document not read: ${missed.map((u) => `${u.type} (${u.why})`).join(', ')}`;
  }
}
