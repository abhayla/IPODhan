/**
 * OD-218: what the OWNING exchange states now for the price band of one IPO. Used by the daily price band pass
 * and by the one-time repair tool, so both ask the same question the same way. Identity is proven by the
 * existing detail parsers (NSE: symbol + company name or SME dates; BSE: scrip name), never by a guess.
 * Anything short of a proven answer is `unavailable`: a failed read concludes nothing.
 */
import { normalizeCompanyNameForMatching } from '@ipodhan/shared/utils/company-name-normalizer';
import { canonicalNseSeries } from '../utils/nse-series.js';
import { parseNseDetailFields } from '../scrapers/nse-detail-fields.js';
import { parsePriceBand, fetchBSEDetail, type BSEDetailRow } from '../scrapers/bse-api-scraper.js';
import { fetchNSEIPODetailPayload } from '../scrapers/nse-api-client.js';
import { findSourceKeysForIpo } from '@ipodhan/shared/repositories';

export interface ExchangeBandRow {
  id: string;
  companyName: string;
  openDate: unknown;
  closeDate: unknown;
  bseIpoNo: number | null;
  issueType: string | null;
}
export interface ExchangeBandReaderDeps {
  /** ACTIVE NSE_ISSUE key values ("SYMBOL|SERIES"). */
  nseIssueKeys: (ipoId: string) => Promise<string[]>;
  fetchNseDetail: (symbol: string, series: 'EQ' | 'SME') => Promise<unknown>;
  fetchBseDetail: (ipoNo: number) => Promise<BSEDetailRow | null>;
}
export type ExchangeBand =
  | { status: 'read'; exchange: 'NSE' | 'BSE'; min: number | null; max: number | null }
  /** `noKey`: the row has nothing to ask (no NSE key, no BSE number); no request was made, so it is not a failed read.
   *  `answered`: the exchange returned this company's record and we refused its band; not a failed read either. */
  | { status: 'unavailable'; cause: string; noKey?: true; answered?: true };

const unavailable = (cause: string, noKey = false): ExchangeBand => (noKey ? { status: 'unavailable', cause, noKey: true } : { status: 'unavailable', cause });
const whole = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : null);

export async function readExchangeBand(deps: ExchangeBandReaderDeps, row: ExchangeBandRow, exchange: 'NSE' | 'BSE'): Promise<ExchangeBand> {
  try {
    if (exchange === 'NSE') {
      const keys = [...new Set(await deps.nseIssueKeys(row.id))];
      if (keys.length === 0) return unavailable('no ACTIVE NSE_ISSUE key', true);
      if (keys.length > 1) return unavailable(`${keys.length} ACTIVE NSE keys`, true);
      const [symbol, rawSeries, ...rest] = keys[0].split('|');
      // OD-214: NSE sends EQUITY for mainboard since Dec 2026; canonicalNseSeries is the one place that reads it.
      const series = canonicalNseSeries(rawSeries);
      if (!symbol || rest.length > 0 || series === null) return unavailable(`NSE key ${keys[0]} is not a mainboard (EQ or EQUITY) or SME issue`, true);
      const parsed = parseNseDetailFields(await deps.fetchNseDetail(symbol, series), symbol, row.companyName, {
        series, storedOpenDate: row.openDate, storedCloseDate: row.closeDate,
      });
      if (parsed.kind === 'empty') return unavailable('NSE ipo-detail answered nothing');
      if (parsed.kind === 'identity_mismatch') return unavailable(parsed.cause);
      const pick = (f: 'priceRangeMin' | 'priceRangeMax') => {
        const a = parsed.fields[f];
        return a && 'value' in a ? whole(a.value) : null;
      };
      return { status: 'read', exchange, min: pick('priceRangeMin'), max: pick('priceRangeMax') };
    }
    if (row.bseIpoNo === null) return unavailable('no BSE issue number', true);
    const detail = await deps.fetchBseDetail(row.bseIpoNo);
    if (!detail) return unavailable('BSE detail answered nothing');
    const stated = normalizeCompanyNameForMatching(String(detail.ScripName ?? ''));
    if (!stated || stated !== normalizeCompanyNameForMatching(row.companyName)) {
      return unavailable(`BSE detail is for "${String(detail.ScripName ?? '')}", not this company`);
    }
    const band = parsePriceBand(String(detail.Price_Band ?? ''), { fixedPrice: row.issueType === 'FIXED_PRICE' });
    if (band.refused) return { status: 'unavailable', cause: `BSE price band ${detail.Price_Band} ${band.refused}`, answered: true };
    return { status: 'read', exchange, min: whole(band.min), max: whole(band.max) };
  } catch (e) {
    return unavailable(`${exchange} read failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** The live readers: ACTIVE NSE_ISSUE keys from the source-key table, NSE ipo-detail and BSE detail by issue number. */
export function liveExchangeBandDeps(db: unknown): ExchangeBandReaderDeps {
  return {
    nseIssueKeys: async (ipoId) =>
      (await findSourceKeysForIpo(db as never, ipoId)).filter((k) => k.source === 'NSE' && k.keyType === 'NSE_ISSUE' && k.state === 'ACTIVE').map((k) => k.keyValue),
    fetchNseDetail: fetchNSEIPODetailPayload,
    fetchBseDetail: fetchBSEDetail,
  };
}
