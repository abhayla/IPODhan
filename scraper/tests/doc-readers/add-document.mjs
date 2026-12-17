// Adds one real public document to manifest.json (fingerprint + URL, no PDF stored).
// Usage: node add-document.mjs --id kanohar-prospectus --docType PROSPECTUS --segment MAINBOARD \
//   --slug kanohar-electricals-ltd --company "Kanohar Electricals Ltd" --url https://... [--zipMember name.pdf] [--note "why"]
// Every real reading mistake found on the site is added this way (D32), then its answers file is written.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { fetchDocument, sha256, cachePath } from './doc-fetch.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const manifestPath = path.join(here, 'manifest.json');

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
}

const DOC_TYPES = ['RHP', 'DRHP', 'PRICE_BAND_AD', 'PROSPECTUS'];
const id = arg('id');
const docType = arg('docType');
const url = arg('url');
if (!id || !DOC_TYPES.includes(docType) || !url) {
  console.error('need --id, --docType (RHP|DRHP|PRICE_BAND_AD|PROSPECTUS) and --url');
  process.exit(2);
}
const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : { documents: [] };
if (manifest.documents.some((d) => d.id === id)) {
  console.error(`${id} is already in the manifest`);
  process.exit(2);
}
const entry = { id, docType, segment: arg('segment'), ipoSlug: arg('slug'), company: arg('company'), sourceUrl: url, sha256: '' };
if (arg('zipMember') !== undefined) entry.zipMember = arg('zipMember');
// First fetch has no fingerprint yet: download without the check, then record it.
entry.sha256 = 'pending';
try {
  await fetchDocument(entry, { force: true });
} catch (e) {
  if (!/sha256 changed \(([0-9a-f]{64})\)/.test(String(e.message))) throw e;
  entry.sha256 = /sha256 changed \(([0-9a-f]{64})\)/.exec(e.message)[1];
  await fetchDocument(entry, { force: true });
}
const file = cachePath(entry);
const info = execFileSync('pdfinfo', [file], { encoding: 'utf8' });
entry.pages = Number(/Pages:\s+(\d+)/.exec(info)[1]);
const chars = execFileSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8', maxBuffer: 1 << 28 }).length;
entry.scanned = chars / entry.pages < 400;
entry.bytes = readFileSync(file).length;
entry.capturedAt = new Date().toISOString().slice(0, 10);
if (arg('note')) entry.note = arg('note');
manifest.documents.push(entry);
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
console.log(`${id}: ${entry.pages} pages, scanned=${entry.scanned}, sha256 ${sha256(readFileSync(file)).slice(0, 12)}`);
