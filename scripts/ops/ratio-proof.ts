/**
 * E-ratio-calculate-own (requirements 7.5, 7.6): does each ratio formula give the figure filings print?
 * Code comparison only, read-only, no AI (D211). Stored printed figures and inputs come from the public IPO
 * pages; margins are not stored, so their printed rows are read from the offer documents' text.
 *
 *   NODE_USE_ENV_PROXY=1 npx tsx --tsconfig web/tsconfig.json scripts/ops/ratio-proof.ts \
 *     --base https://staging.ipodhan.com --filings <dir of <slug>.txt.gz> --cache <dir> --out <report.md>
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { parseArgs } from 'node:util';
import { sanitizeStatementRows } from '../../packages/shared/src/utils/financial-sanity';
import { istDayIso } from '../../packages/shared/src/utils/ist-day';
import { debtToEquity, netAssetValuePerShare, returnOnEquity, type Ratio } from '../../packages/shared/src/utils/ratios';
import { isFullYearRow } from '../../packages/shared/src/utils/statement-period';
import {
  calculateEBITDAMargin,
  calculateProfitMargin,
  restatedStatementTable,
} from '../../web/components/ipo/charts/FinancialPerformanceCharts/utils';

const { values: args } = parseArgs({
  options: { base: { type: 'string' }, filings: { type: 'string' }, cache: { type: 'string' }, out: { type: 'string' } },
});
const base = args.base ?? 'https://staging.ipodhan.com';
const cache = args.cache ?? '/tmp/ratio-proof-pages';
mkdirSync(cache, { recursive: true });
const today = istDayIso();

type Row = Parameters<typeof restatedStatementTable>[0][number] & { id: string; nav?: string | null };
interface Ipo { slug: string; rows: Row[]; shares: number | null }

/** The statement rows and share count a public IPO page carries in its React payload. */
function fromPage(html: string, slug: string): Ipo {
  const payload = [...html.matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)]
    .map((m) => JSON.parse(m[1]) as string)
    .join('');
  const rows = new Map<string, Row>();
  for (const m of payload.matchAll(/\{"id":"[^"]+","ipoId":"[^"]+","fiscalYear":[^{}]*\}/g)) {
    const row = JSON.parse(m[0]) as Row;
    rows.set(row.id, row);
  }
  const shares = payload.match(/"sharesPreIssue":(\d+)/);
  return { slug, rows: [...rows.values()], shares: shares ? Number(shares[1]) : null };
}

async function get(url: string): Promise<string> {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url).catch((err: Error) => err);
    if (!(res instanceof Error) && res.ok) return res.text();
    if (attempt === 3) throw new Error(`GET ${url}: ${res instanceof Error ? (res.cause ?? res.message) : res.status}`);
    await new Promise((r) => setTimeout(r, attempt * 2000));
  }
}

async function slugs(): Promise<string[]> {
  const all: string[] = [];
  for (let page = 1; ; page++) {
    const body = JSON.parse(await get(`${base}/api/ipos?limit=100&page=${page}`));
    all.push(...body.data.map((i: { slug: string }) => i.slug));
    if (!body.pagination.hasMore) return all;
  }
}

async function load(): Promise<{ ipos: Ipo[]; failed: string[] }> {
  const queue = await slugs();
  const ipos: Ipo[] = [];
  const failed: string[] = [];
  const worker = async () => {
    for (let slug = queue.shift(); slug; slug = queue.shift()) {
      const file = join(cache, `${encodeURIComponent(slug)}.json`);
      try {
        if (!existsSync(file)) writeFileSync(file, JSON.stringify(fromPage(await get(`${base}/ipos/${slug}`), slug)));
        ipos.push(JSON.parse(readFileSync(file, 'utf8')));
      } catch (err) {
        failed.push(`${slug}: ${(err as Error).message}`);
      }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  return { ipos: ipos.sort((a, b) => a.slug.localeCompare(b.slug)), failed };
}

const num = (v: unknown): number | null => (v === null || v === undefined || v === '' ? null : Number(v));
/** Printed ratios carry two decimals (some one): allow that rounding and no more. */
const near = (a: number, b: number, slack: number) => Math.abs(a - b) <= slack + 1e-9;
const pctSlack = 0.06;
const timesSlack = 0.011;
const navSlack = (printed: number) => Math.max(0.06, Math.abs(printed) * 0.002);

interface Result { formula: string; slug: string; year: number; printed: number; ours: number | null; match: boolean; cause: string }
const results: Result[] = [];
const blanks: Record<string, Record<string, number>> = {};

function record(formula: string, slug: string, year: number, printed: number, ours: number, slack: number, causes: () => string) {
  const match = near(ours, printed, slack);
  results.push({ formula, slug, year, printed, ours: Math.round(ours * 100) / 100, match, cause: match ? '' : causes() });
}

/** The shared function on the same row with its printed figure taken away, against that figure. */
function own(formula: string, slug: string, year: number, printed: number, got: Ratio, slack: number, causes: (ours: number) => string) {
  if (got.value === null) {
    (blanks[formula] ??= {})[got.reason] = (blanks[formula]?.[got.reason] ?? 0) + 1;
    return;
  }
  record(formula, slug, year, printed, got.value, slack, () => causes(got.value as number));
}

function compareStored(ipo: Ipo) {
  const rows = sanitizeStatementRows(ipo.rows, {}).rows as Row[];
  for (const row of rows) {
    if (!isFullYearRow(row, today)) continue;
    const year = row.fiscalYear;
    const prior = rows.find((r) => r.fiscalYear === year - 1 && r.basis === row.basis && isFullYearRow(r, today));
    const pat = num(row.pat);
    const nw = num(row.netWorth);
    const avgNw = nw !== null && num(prior?.netWorth) !== null ? (nw + num(prior?.netWorth)!) / 2 : null;

    const returnCause = (printed: number) => {
      if (pat === null || nw === null) return 'input missing';
      if (avgNw && near((pat / avgNw) * 100, printed, 0.15)) return 'filing divides by average net worth';
      if (near((pat / nw) * 100, printed, 0.15)) return 'differs by 0.15 or less (stored inputs are rounded)';
      if (!avgNw) return 'no earlier year stored, so average net worth cannot be tested';
      return 'cause not determined: neither year-end nor average net worth gives the printed figure';
    };
    const roe = num(row.roe);
    if (roe !== null) own('Return on equity', ipo.slug, year, roe, returnOnEquity({ ...row, roe: null }, today), pctSlack, () => returnCause(roe));
    const ronw = num(row.ronw);
    if (ronw !== null) {
      // The page's own working: the yearly table with the printed figure taken away.
      const table = restatedStatementTable([{ ...row, ronw: null }]);
      const worked = table.rows.find((r) => r.label.startsWith('Return on net worth'))?.values[0];
      if (worked !== null && worked !== undefined) record('Return on net worth (yearly table)', ipo.slug, year, ronw, worked, pctSlack, () => returnCause(ronw));
    }
    const de = num(row.debtToEquity);
    if (de !== null) {
      own('Debt to equity', ipo.slug, year, de, debtToEquity({ ...row, debtToEquity: null }, today), timesSlack, () => {
        const borrowings = num(row.totalBorrowing)!;
        if (avgNw && near(borrowings / avgNw, de, timesSlack)) return 'filing divides by average net worth';
        if (nw && near(borrowings / nw, de, 0.03)) return 'rounding';
        return nw && borrowings / nw < de ? 'filing counts more debt than the borrowings line (e.g. leases)' : 'filing counts less debt than the borrowings line (e.g. net of cash)';
      });
    }
    const nav = num(row.nav);
    if (nav !== null) {
      own('Net asset value per share', ipo.slug, year, nav, netAssetValuePerShare({ ...row, nav: null }, ipo.shares, today), navSlack(nav), () => {
        const perUnit = { LAKH: 1e5, MILLION: 1e6, CRORE: 1e7 }[row.unit as 'LAKH']!;
        const eps = num(row.epsBasic)!;
        const weighted = (pat! * perUnit) / eps;
        if (near((nw! * perUnit) / weighted, nav, nav * 0.005)) return 'filing divides by the weighted average share count';
        return `filing used ${Math.round((nw! * perUnit) / nav)} shares, today's count is ${ipo.shares}`;
      });
    }
  }
}

/** Percentages of a filing's margin row, e.g. "PAT Margin (%) (6) 17.02% (2.51)% 10.01"; footnote marks dropped. */
const MARGIN_ROW = {
  'Profit margin (charts)': /^\s*(?:PAT|Profit after tax|Net profit)[ -]*margin\b/i,
  'EBITDA margin (charts)': /^\s*EBITDA[ -]*margin\b/i,
};
const PERCENT = /\(\s*-?\d+(?:\.\d+)?\s*%?\s*\)\s*%?|-?\d+\.\d+\s*%?|-?\d+\s*%/g;
const percentOf = (s: string) => (/^[(-]/.test(s) ? -1 : 1) * Math.abs(Number(s.replace(/[()%\s-]/g, '')));

function marginRows(text: string, label: RegExp): number[][] {
  return text
    .split('\n')
    .filter((line) => label.test(line))
    .map((line) => (line.replace(/\(\s*\d{1,2}\s*\)(?!\s*%)/g, ' ').match(PERCENT) ?? []).map(percentOf))
    .filter((values) => values.length >= 2);
}

function compareMargins(ipo: Ipo, text: string) {
  const rows = (sanitizeStatementRows(ipo.rows, {}).rows as Row[]).filter((r) => isFullYearRow(r, today));
  for (const [formula, label] of Object.entries(MARGIN_ROW)) {
    const printedRows = marginRows(text, label);
    if (printedRows.length === 0) continue;
    for (const row of rows) {
      const top = num(row.revenue);
      const figure = num(formula.startsWith('Profit') ? row.pat : row.ebitda);
      const calc = formula.startsWith('Profit') ? calculateProfitMargin : calculateEBITDAMargin;
      const ours = calc(top, figure);
      if (ours === null) continue;
      // The filing prints several such rows (summary, KPI table, peers): ours matches if any of them holds it.
      const all = printedRows.flat();
      const nearest = all.reduce((a, b) => (Math.abs(b - ours) < Math.abs(a - ours) ? b : a));
      record(formula, ipo.slug, row.fiscalYear, nearest, ours, pctSlack, () => {
        const total = calc(num(row.totalIncome), figure);
        if (total !== null && all.some((v) => near(v, total, pctSlack))) return 'filing divides by total income';
        if (all.some((v) => near(v, ours, 0.2))) return 'rounding';
        return 'no printed value near ours (another definition, or the row is for other years)';
      });
    }
  }
}

function report(loaded: number, failed: string[]): string {
  const formulas = [...new Set([...results.map((r) => r.formula), ...Object.keys(blanks)])];
  const lines = [`# Ratio formulas against printed figures, ${today}`, '', `Source: ${base} (${loaded} IPO pages, ${failed.length} failed).`, '',
    '| Formula | Filings compared | Filings matching every year | Values matching | Values missing | Left blank by our rules |', '|---|---|---|---|---|---|'];
  for (const f of formulas) {
    const mine = results.filter((r) => r.formula === f);
    const filings = [...new Set(mine.map((r) => r.slug))];
    const clean = filings.filter((s) => mine.every((r) => r.slug !== s || r.match));
    const left = Object.entries(blanks[f] ?? {}).map(([k, v]) => `${k} ${v}`).join(', ');
    lines.push(`| ${f} | ${filings.length} | ${clean.length} | ${mine.filter((r) => r.match).length} of ${mine.length} | ${mine.filter((r) => !r.match).length} | ${left || 'none'} |`);
  }
  for (const f of formulas) {
    const mine = results.filter((r) => r.formula === f);
    const causes: Record<string, number> = {};
    for (const r of mine.filter((x) => !x.match)) {
      const key = r.cause.startsWith('filing used') ? 'filing used another share count' : r.cause;
      causes[key] = (causes[key] ?? 0) + 1;
    }
    lines.push('', `## ${f}`, '', ...Object.entries(causes).map(([k, v]) => `- Miss cause: ${k}: ${v}`), '', '| IPO | Year | Printed (margins: nearest printed value) | Ours | Result |', '|---|---|---|---|---|',
      ...mine.map((r) => `| ${r.slug} | ${r.year} | ${r.printed} | ${r.ours} | ${r.match ? 'match' : `miss: ${r.cause}`} |`));
  }
  if (failed.length) lines.push('', '## Pages not read', '', ...failed.map((f) => `- ${f}`));
  return lines.join('\n') + '\n';
}

async function main() {
  const { ipos, failed } = await load();
  const texts = new Map<string, string>(
    args.filings ? readdirSync(args.filings).filter((f) => f.endsWith('.txt.gz')).map((f) => [f.slice(0, -7), join(args.filings!, f)]) : []
  );
  for (const ipo of ipos) {
    compareStored(ipo);
    const file = texts.get(ipo.slug);
    if (file) compareMargins(ipo, gunzipSync(readFileSync(file)).toString('utf8'));
  }
  const text = report(ipos.length, failed);
  if (args.out) writeFileSync(args.out, text);
  console.log(text.split('\n## ')[0]);
  console.log(`with statement rows: ${ipos.filter((i) => i.rows.length).length}; with share count: ${ipos.filter((i) => i.shares).length}; filing texts: ${texts.size}`);
}

void main();
