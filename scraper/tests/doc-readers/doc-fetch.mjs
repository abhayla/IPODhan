// D32: the test set stores fingerprints and public URLs, never the PDFs. This module downloads a
// document (unzipping a zip member when needed), checks its sha256 against the manifest and caches it.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, mkdtempSync, readdirSync, rmSync, statSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const CACHE_DIR = process.env.DOC_TESTSET_CACHE || path.join(tmpdir(), 'ipodhan-doc-testset');
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';

export const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
// Keyed by the document's own checksum, so a CI cache restored from an older test set still serves every unchanged file.
export const cachePath = (entry) => path.join(CACHE_DIR, `${entry.sha256}.pdf`);

// Large PDFs from exchange sites sometimes drop mid-transfer ("terminated"): retry before giving up.
async function download(url, attempts = 4) {
  let last;
  for (let i = 1; i <= attempts; i++) {
    try {
      // NSE documents get an NSE referer; SEBI and BSE accept the BSE one.
      const referer = new URL(url).hostname.endsWith('nseindia.com') ? 'https://www.nseindia.com/' : 'https://www.bseindia.com/';
      const res = await fetch(url, { headers: { 'user-agent': UA, referer }, redirect: 'follow' });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (e) {
      last = e;
      await new Promise((r) => setTimeout(r, i * 3000));
    }
  }
  throw new Error(`download failed after ${attempts} tries: ${last?.message || last} (${url})`);
}

// A zip may hold the RHP and its general information document: take the named member, or the largest PDF.
export function pdfFromZip(zipBuf, member) {
  const dir = mkdtempSync(path.join(tmpdir(), 'doc-zip-'));
  try {
    writeFileSync(path.join(dir, 'in.zip'), zipBuf);
    execFileSync('unzip', ['-o', '-q', path.join(dir, 'in.zip'), '-d', path.join(dir, 'out')], { stdio: 'ignore' });
    // Some NSE zips carry read-only folders: unzip keeps those modes and a non-root user could not delete them after.
    const walk = (d) => {
      chmodSync(d, 0o700);
      return readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
    };
    const pdfs = walk(path.join(dir, 'out')).filter((f) => f.toLowerCase().endsWith('.pdf'));
    const pick = member ? pdfs.find((f) => path.basename(f) === path.basename(member)) : pdfs.sort((a, b) => statSync(b).size - statSync(a).size)[0];
    if (!pick) throw new Error(`zip has no PDF member ${member || ''}`);
    return readFileSync(pick);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function fetchDocument(entry, { force = false } = {}) {
  const target = cachePath(entry);
  if (!force && existsSync(target) && sha256(readFileSync(target)) === entry.sha256) return target;
  if (process.env.DOC_TESTSET_OFFLINE === '1') throw new Error(`offline: ${entry.id} is not in the cache`);
  let buf = await download(entry.sourceUrl);
  if (entry.zipMember !== undefined) buf = pdfFromZip(buf, entry.zipMember || undefined);
  if (sha256(buf) !== entry.sha256) throw new Error(`${entry.id}: sha256 changed (${sha256(buf)}), the source file was replaced`);
  mkdirSync(CACHE_DIR, { recursive: true });
  writeFileSync(target, buf);
  return target;
}
