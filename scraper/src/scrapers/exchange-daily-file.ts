/**
 * The exchanges' end-of-day equity files (NSE: one zipped CSV; BSE: a plain CSV; before July 2024 both are zipped CSVs
 * at older addresses). A day with no file answers 404 (NSE, sometimes BSE) or HTTP 200 with BSE's home page: that is
 * 'absent'. Anything else that is not the file is 'failed'.
 */
import { inflateRawSync } from 'node:zlib';
import { parseDailyFile, type DailyFileRead, type Exchange } from '../services/listing-day-price.js';
import { bseBhavcopyUrl } from './bse-trust-units.js';
import { guardedFetch } from './nse-host-guard.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';

export const dailyFileUrl = (exchange: Exchange, isoDay: string): string =>
  exchange === 'BSE'
    ? bseBhavcopyUrl(isoDay)
    : `https://nsearchives.nseindia.com/content/cm/BhavCopy_NSE_CM_0_0_0_${isoDay.replace(/-/g, '')}_F_0000.csv.zip`;

/** Days before this one may exist only at the old addresses. */
const OLD_FILES_BEFORE = '2024-07-08';

function oldDailyFileUrl(exchange: Exchange, isoDay: string): string {
  const [year, month, day] = isoDay.split('-');
  if (exchange === 'BSE') return `https://www.bseindia.com/download/BhavCopy/Equity/EQ_ISINCODE_${day}${month}${year.slice(2)}.zip`;
  const mon = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'][Number(month) - 1];
  return `https://nsearchives.nseindia.com/content/historical/EQUITIES/${year}/${mon}/cm${day}${mon}${year}bhav.csv.zip`;
}

/** A member of a zip, sized from the central directory (NSE's local header may leave the sizes at 0). */
export function unzipMember(zip: Buffer, wanted: (name: string) => boolean = () => true): string {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0 || zip.readUInt32LE(0) !== 0x04034b50) throw new Error('not a zip file');
  let at = zip.readUInt32LE(end + 16);
  for (let left = zip.readUInt16LE(end + 10); left > 0; left--) {
    const nameLength = zip.readUInt16LE(at + 28);
    if (wanted(zip.toString('utf8', at + 46, at + 46 + nameLength))) {
      const method = zip.readUInt16LE(at + 10);
      const size = zip.readUInt32LE(at + 20);
      const local = zip.readUInt32LE(at + 42);
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const data = zip.subarray(start, start + size);
      return (method === 0 ? data : inflateRawSync(data)).toString('utf8');
    }
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  throw new Error('the zip holds no such file');
}

type Get = (url: string, init?: RequestInit) => Promise<Response>;

export async function fetchDailyFile(exchange: Exchange, isoDay: string, get: Get = guardedFetch): Promise<DailyFileRead> {
  const current = await readDailyFile(exchange, dailyFileUrl(exchange, isoDay), get);
  if (current.state !== 'absent' || isoDay >= OLD_FILES_BEFORE) return current;
  return readDailyFile(exchange, oldDailyFileUrl(exchange, isoDay), get);
}

async function readDailyFile(exchange: Exchange, url: string, get: Get): Promise<DailyFileRead> {
  try {
    const referer = exchange === 'BSE' ? 'https://www.bseindia.com/' : 'https://www.nseindia.com/';
    const res = await get(url, { headers: { 'User-Agent': UA, Referer: referer }, signal: AbortSignal.timeout(30_000) });
    if (res.status === 404) return { state: 'absent' };
    if (!res.ok) return { state: 'failed', reason: `HTTP ${res.status} from ${url}` };
    const body = Buffer.from(await res.arrayBuffer());
    if (body.subarray(0, 15).toString('utf8').trimStart().startsWith('<!')) return { state: 'absent' };
    const zipped = body.subarray(0, 2).toString('latin1') === 'PK';
    const rows = parseDailyFile(exchange === 'NSE' || zipped ? unzipMember(body) : body.toString('utf8'), exchange);
    return rows && rows.length > 0 ? { state: 'ok', url, rows } : { state: 'failed', reason: `no equity row in ${url}` };
  } catch (error) {
    const cause = (error as { cause?: { message?: string; code?: string } })?.cause;
    const detail = cause ? ` (${cause.code ?? ''} ${cause.message ?? ''})` : '';
    return { state: 'failed', reason: `${error instanceof Error ? error.message : String(error)}${detail} from ${url}` };
  }
}
