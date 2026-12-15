// READ-ONLY. Fetches the given exchange/SEBI document URLs with Node fetch (BSE's CDN refuses curl) and prints, per URL:
// HTTP status, byte count, sha256 of the body and, for a zip, the sha256 of every member. Writes nothing anywhere.
// Used to answer "does this stored document URL still serve the bytes we stored?" (tracker rows A11, E-fl-otherdoc-2).
import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';

const ALLOWED_HOSTS = new Set(['listing.bseindia.com', 'nsearchives.nseindia.com', 'www.sebi.gov.in']);
// Minimal zip reader (the runner has no unzip): central directory, stored or deflate members only.
function zipMembers(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return [];
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = [];
  for (let n = 0; n < count && buf.readUInt32LE(p) === 0x02014b50; n++) {
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString();
    const dataStart = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(dataStart, dataStart + csize);
    if (!name.endsWith('/')) out.push({ name, data: method === 0 ? raw : method === 8 ? inflateRawSync(raw) : Buffer.alloc(0) });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}
const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const urls = process.argv.slice(2).flatMap((a) => a.split(/[\s,]+/)).filter(Boolean);
if (urls.length === 0 || urls.length > 10) {
  console.error('usage: document-url-read.mjs <url> [<url>...] (1 to 10 urls)');
  process.exit(2);
}

let failed = 0;
for (const raw of urls) {
  const url = raw.split('#')[0];
  let host;
  try { host = new URL(url).hostname; } catch { host = ''; }
  if (!ALLOWED_HOSTS.has(host)) { console.log(`URL ${raw} REFUSED host_not_allowed=${host}`); failed++; continue; }
  try {
    const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0' }, redirect: 'manual' });
    if (res.status >= 300 && res.status < 400) { console.log(`URL ${url} status=${res.status} REDIRECT_NOT_FOLLOWED location=${res.headers.get('location')}`); failed++; continue; }
    const buf = Buffer.from(await res.arrayBuffer());
    console.log(`URL ${url} status=${res.status} bytes=${buf.length} sha256=${sha(buf).slice(0, 8)} full=${sha(buf)}`);
    if (res.ok && buf.subarray(0, 2).toString() === 'PK') {
      for (const m of zipMembers(buf)) {
        console.log(`  MEMBER ${JSON.stringify(m.name)} bytes=${m.data.length} sha256=${sha(m.data).slice(0, 8)}`);
      }
    }
    if (!res.ok) failed++;
  } catch (e) {
    console.log(`URL ${url} ERROR ${e && e.message}${e && e.cause ? ' cause=' + (e.cause.code || e.cause.message) : ''}`);
    failed++;
  }
}
process.exit(failed ? 1 : 0);
