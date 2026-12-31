// Scoring for the document readers other than extract_filing.py. Pure: no PDFs, no processes.
import { scoreDocument, flattenAmounts } from './doc-score.mjs';

const squash = (s) => String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const has = (text, part) => squash(text).includes(squash(part));

/** Fields of extract_financials_pdf.py and the yearly-series answers they are checked against. */
export const FINANCIAL_METRICS = { revenue_by_fy: 'revenue', total_income_by_fy: 'totalIncome', ebitda_by_fy: 'ebitda', pat_by_fy: 'profit', net_worth_by_fy: 'netWorth', eps_basic_by_fy: 'eps' };

const stated = (answers) => Object.entries(answers).filter(([, a]) => a.status === 'STATED');

export function scoreFinancials(answers, out) {
  const wanted = Object.fromEntries(stated(answers).filter(([k]) => k in FINANCIAL_METRICS));
  const fields = Object.fromEntries(Object.keys(wanted).map((k) => [k, { value: out.metrics?.[FINANCIAL_METRICS[k]] ?? null }]));
  return scoreDocument(flattenAmounts(wanted), fields, out.unit);
}

/** A page-text reader is right when each answer's verbatim quote is on the page the answer names. `pages` is 1-based. */
export function scorePageText(answers, pages) {
  const byPage = new Map(pages.map((p) => [p.page, p.text]));
  return Object.fromEntries(
    stated(answers)
      .filter(([, a]) => a.quote && a.page)
      .map(([k, a]) => [k, has(byPage.get(a.page), a.quote) ? 'CORRECT' : 'MISSED'])
  );
}

/** Page 1 readers: the company's CIN, printed on the cover, must be in the text they give. */
export function scoreCover(answers, text) {
  return { cin: has(text, answers.cin.value) ? 'CORRECT' : 'MISSED' };
}

export function scoreExact(expected, got) {
  return Object.fromEntries(Object.entries(expected).map(([k, v]) => [k, got?.[k] === v ? 'CORRECT' : got?.[k] === null || got?.[k] === undefined ? 'MISSED' : 'WRONG']));
}

/** One line per reader and document: the fields read correctly, and the fields read wrongly. */
export function toBaseline(results) {
  return Object.fromEntries(
    [...results]
      .sort((a, b) => a.key.localeCompare(b.key))
      .map(({ key, verdicts }) => [
        key,
        {
          ok: Object.keys(verdicts).filter((f) => verdicts[f] === 'CORRECT').sort(),
          wrong: Object.keys(verdicts).filter((f) => verdicts[f] === 'WRONG' || verdicts[f] === 'FALSE_POSITIVE').sort(),
        },
      ])
  );
}

/** A field that was right and no longer is, or a value that is newly wrong, fails. So does a baseline case nobody ran. */
export function gateOther(baseline, results) {
  const now = toBaseline(results);
  const failures = [];
  for (const [key, was] of Object.entries(baseline)) {
    if (!now[key]) {
      failures.push(`${key}: in the baseline but not run now`);
      continue;
    }
    for (const f of was.ok) if (!now[key].ok.includes(f)) failures.push(`${key} ${f}: was correct, now ${now[key].wrong.includes(f) ? 'WRONG' : 'MISSED'}`);
  }
  for (const [key, is] of Object.entries(now)) {
    for (const f of is.wrong) if (!baseline[key]?.wrong.includes(f)) failures.push(`${key} ${f}: newly WRONG`);
    if (!baseline[key]) failures.push(`${key}: not in other-baseline.json; refresh it in the same PR`);
  }
  return [...new Set(failures)];
}
