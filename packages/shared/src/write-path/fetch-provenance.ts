import { AsyncLocalStorage } from 'node:async_hooks';
import type { WritePathIssue } from './error-codes';
import { quoteContainsValue } from './field-cell';

// D48 (amends D36): a value read from a web page or an API has no quote and no page number.
// It carries the URL it was fetched from and the time of the fetch instead. Documents (RHP, DRHP,
// advert, prospectus, corrigendum) keep the quote + page rule; ADMIN rows keep the reason rule (D13).
export const WEB_API_SOURCES: ReadonlySet<string> = new Set([
  'NSE', 'BSE', 'CHITTORGARH', 'MONEYCONTROL', 'API_FALLBACK',
]);

export function isWebApiSource(source: string | null | undefined): boolean {
  return !!source && WEB_API_SOURCES.has(String(source).trim().toUpperCase());
}

export interface FetchProvenance {
  sourceUrl?: string | null;
  fetchedAt?: Date | string | null;
  /** The web/API source the values were read from, when a tool stamps them with another name (ADMIN). */
  readFrom?: string | null;
}

const store = new AsyncLocalStorage<FetchProvenance>();

/** Runs `fn` with the URL and fetch time every web/API write inside it will carry. */
export function withFetchProvenance<T>(provenance: FetchProvenance, fn: () => T): T {
  return store.run(provenance, fn);
}

export function currentFetchProvenance(): FetchProvenance | undefined {
  return store.getStore();
}

function validUrl(value: string | null | undefined): boolean {
  if (!value?.trim()) return false;
  try {
    const u = new URL(value);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

function validTime(value: Date | string | null | undefined): boolean {
  if (value === null || value === undefined || value === '') return false;
  return !Number.isNaN(value instanceof Date ? value.getTime() : Date.parse(value));
}

/** D48: the check a STATED web/API value must pass instead of quote + page. */
export function checkWebProvenance(field: string, p: FetchProvenance | undefined): WritePathIssue | null {
  if (!validUrl(p?.sourceUrl)) return { code: 'WEB_URL_MISSING', field, message: `${field}: a web/API value needs the URL it was fetched from (D48)` };
  if (!validTime(p?.fetchedAt)) return { code: 'WEB_FETCH_TIME_MISSING', field, message: `${field}: a web/API value needs its fetch time (D48)` };
  return null;
}

/**
 * D48: URL + fetch time are required; a quote is not. But when a web/API cell does carry one, it
 * must still contain the value, so a wrong quote is never accepted just because it is optional.
 */
export function checkWebCell(field: string, value: unknown, quote: string | null | undefined, p: FetchProvenance | undefined): WritePathIssue | null {
  if (Array.isArray(value) && value.length === 0) return { code: 'STATED_VALUE_MISSING', field, message: `${field}: STATED needs a value` };
  const issue = checkWebProvenance(field, p);
  if (issue) return issue;
  if (quote?.trim() && !quoteContainsValue(value, quote, field)) {
    return { code: 'VALUE_NOT_IN_QUOTE', field, message: `${field}: value is not in its quote` };
  }
  return null;
}
