// market_holidays_served_matches_table (E-holiday-api-check): the holiday list GET /api/market-holidays
// serves equals the market_holidays table. market_holidays_match_nse reads the table only, so a stale
// cached answer passed it while readers saw the old list.

/** The list with no query, one year, and `upcoming`: each is its own cache entry. */
export const SERVED_HOLIDAY_REQUESTS = (year) => [
  { path: '/api/market-holidays', expects: () => true },
  { path: `/api/market-holidays?year=${year}`, expects: (r) => Number(r.year) === year },
  { path: '/api/market-holidays?upcoming=true', expects: (r, today) => r.date >= today },
];

/** One answer per request, in order: {ok, holidays} or {ok:false, cause}. Never throws. */
export async function fetchServedHolidays(baseUrl, year, fetchImpl = fetch) {
  const answers = [];
  for (const { path } of SERVED_HOLIDAY_REQUESTS(year)) {
    try {
      const res = await fetchImpl(baseUrl + path, { signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      if (!Array.isArray(body?.holidays)) throw new Error('no holidays array in the answer');
      answers.push({ ok: true, holidays: body.holidays });
    } catch (e) {
      const code = e.cause?.code ?? e.cause?.message;
      answers.push({ ok: false, cause: code ? `${e.message} (${code})` : e.message });
    }
  }
  return answers;
}

const identity = (r) => `${r.date} ${r.exchange} ${r.type} ${r.description}`;

/** Entries of `a` not matched one-for-one in `b`, so a duplicated row also counts. */
function unmatched(a, b) {
  const left = new Map();
  for (const k of b) left.set(k, (left.get(k) ?? 0) + 1);
  return a.filter((k) => {
    const n = left.get(k) ?? 0;
    if (n) left.set(k, n - 1);
    return !n;
  });
}

/**
 * @param {Array<{date:string,description:string,exchange:string,type:string,year:number}>} stored every table row
 * @param {Array<{ok:boolean,holidays?:object[],cause?:string}>} answers fetchServedHolidays' result
 * @returns {{status:'PASS'|'FAIL'|'UNVERIFIABLE', offenders:string[], detail:string}}
 */
export function judgeServedHolidays(stored, answers, year, today) {
  if (!stored.length) return { status: 'UNVERIFIABLE', offenders: [], detail: 'market_holidays holds no row: nothing to compare' };
  const offenders = [];
  const blind = [];
  SERVED_HOLIDAY_REQUESTS(year).forEach(({ path, expects }, i) => {
    const answer = answers[i];
    if (!answer?.ok) return blind.push(`${path}: ${answer?.cause ?? 'not asked'}`);
    const want = stored.filter((r) => expects(r, today)).map(identity);
    const got = answer.holidays.map(identity);
    const missing = unmatched(want, got);
    const extra = unmatched(got, want);
    if (missing.length || extra.length) {
      offenders.push(
        `${path}: ${missing.length} not served [${missing.slice(0, 3).join(', ')}]; ${extra.length} not in the table [${extra.slice(0, 3).join(', ')}]`
      );
    }
  });
  if (offenders.length) return { status: 'FAIL', offenders, detail: offenders.join(' | ') };
  if (blind.length) return { status: 'UNVERIFIABLE', offenders, detail: `API not read: ${blind.join(' | ')}` };
  return { status: 'PASS', offenders, detail: `3 served lists equal the table (${stored.length} row(s) stored)` };
}
