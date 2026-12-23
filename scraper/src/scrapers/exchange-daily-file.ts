/**
 * The exchanges' end-of-day equity files (NSE: one zipped CSV; BSE: a plain CSV). A day with no file answers 404 (NSE,
 * sometimes BSE) or HTTP 200 with BSE's home page: that is 'absent'. Anything else that is not the file is 'failed'.
 */
import { inflateRawSync } from 'node:zlib';
import { parseDailyFile, type DailyFileRead, type Exchange } from '../services/listing-day-price.js';
import { bseBhavcopyUrl } from './bse-trust-units.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';

export const dailyFileUrl = (exchange: Exchange, isoDay: string): string =>
  exchange === 'BSE'
    ? bseBhavcopyUrl(isoDay)
    : `https://nsearchives.nseindia.com/content/cm/BhavCopy_NSE_CM_0_0_0_${isoDay.replace(/-/g, '')}_F_0000.csv.zip`;

/** The first member of a zip, sized from the central directory (NSE's local header may leave the sizes at 0). */
function unzipFirst(zip: Buffer): string {
  const directory = zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  if (directory < 0 || zip.readUInt32LE(0) !== 0x04034b50) throw new Error('not a zip file');
  const method = zip.readUInt16LE(directory + 10);
  const size = zip.readUInt32LE(directory + 20);
  const start = 30 + zip.readUInt16LE(26) + zip.readUInt16LE(28);
  const data = zip.subarray(start, start + size);
  return (method === 0 ? data : inflateRawSync(data)).toString('utf8');
}

export async function fetchDailyFile(
  exchange: Exchange,
  isoDay: string,
  get: (url: string, init?: RequestInit) => Promise<Response> = fetch
): Promise<DailyFileRead> {
  const url = dailyFileUrl(exchange, isoDay);
  try {
    const referer = exchange === 'BSE' ? 'https://www.bseindia.com/' : 'https://www.nseindia.com/';
    const res = await get(url, { headers: { 'User-Agent': UA, Referer: referer }, signal: AbortSignal.timeout(30_000) });
    if (res.status === 404) return { state: 'absent' };
    if (!res.ok) return { state: 'failed', reason: `HTTP ${res.status} from ${url}` };
    const body = Buffer.from(await res.arrayBuffer());
    if (body.subarray(0, 15).toString('utf8').trimStart().startsWith('<!')) return { state: 'absent' };
    const rows = parseDailyFile(exchange === 'NSE' ? unzipFirst(body) : body.toString('utf8'), exchange);
    return rows && rows.length > 0 ? { state: 'ok', url, rows } : { state: 'failed', reason: `no equity row in ${url}` };
  } catch (error) {
    const cause = (error as { cause?: { message?: string; code?: string } })?.cause;
    const detail = cause ? ` (${cause.code ?? ''} ${cause.message ?? ''})` : '';
    return { state: 'failed', reason: `${error instanceof Error ? error.message : String(error)}${detail} from ${url}` };
  }
}
