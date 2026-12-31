// Which values a release changes on the current IPO pages, and whether each is right (D112). Pure functions only;
// the CLI is scripts/audit-release-values.mjs. A value is "proven" only by the offer document, the exchange price
// file or arithmetic. Chittorgarh can dispute a value; alone it never proves one. "Not provable" is never "right".

import { stripTags } from './reference-diff.mjs';

export const VERDICTS = ['matches', 'wrong', 'disputed', 'not_provable'];

// ---------------------------------------------------------------- cells

// Row ids, timestamps, live market data and internal marks: they differ between slots without any reader meaning.
const SKIP_KEY = /(^id$|Id$|_id$|At$|AsOf$|^lastUpdated$|^lastScrapedAt$|^current(Price|Gain)|^dayVolume$|^day(Low|High)Price$|^lastTradedPrice$|^previousClosePrice$|^sinceListing|Score|lineage|^source|^periodYears$|^companyName$|^slug$|^ipoDemandGraph$|^registrarRelation$|^normalizedName$|^scraper|^answersRound|^historicalData|^timestamp$|^price(LastAttempt|NseSeries)|^dataSource$|^fromSecondSite$)/;

const isEmpty = (v) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);
const canon = (v) => {
  if (Array.isArray(v)) return JSON.stringify(v.map(canon).sort());
  if (v && typeof v === 'object') return JSON.stringify(Object.keys(v).filter((k) => !SKIP_KEY.test(k)).sort().map((k) => [k, canon(v[k])]));
  const s = String(v).trim();
  return /^-?\d+(\.\d+)?$/.test(s) ? String(Number(s)) : s;
};
export const sameValue = (a, b) => (isEmpty(a) && isEmpty(b)) || (!isEmpty(a) && !isEmpty(b) && canon(a) === canon(b));

export const latestSubscription = (detail) =>
  [...(detail.subscriptions ?? [])].sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)))[0] ?? null;

export function cells(detail, { sameSite = false } = {}) {
  const out = new Map();
  const add = (block, object) => {
    for (const [k, v] of Object.entries(object ?? {})) {
      if (!SKIP_KEY.test(k) && !isEmpty(v)) out.set(`${block}.${k}`, v);
    }
  };
  for (const block of ['ipo', 'financialData', 'ipoFinancials', 'ipoDetails', 'anchorInvestor', 'listingPerformance']) add(block, detail[block]);
  add('subscription', latestSubscription(detail));
  for (const [k, v] of Object.entries(detail.page ?? {})) out.set(`page.${k}`, v);
  for (const peer of detail.peerCompanies ?? []) add(`peer[${peer.normalizedName ?? peer.companyName}]`, peer);
  // Against itself the site's own names, document links and yearly valuation figures must not move unseen. Between
  // two sites they differ by collection, so the live comparison leaves them out.
  if (sameSite) {
    if (!isEmpty(detail.ipo?.companyName)) out.set('ipo.companyName', detail.ipo.companyName);
    // One cell per type with every link: type and sequence number are not unique, and the page shows each row.
    for (const d of detail.documents ?? []) {
      if (d.isActive === false || !d.url) continue;
      const key = `document[${d.type}].urls`;
      out.set(key, [...(out.get(key) ?? []), d.url]);
    }
    for (const v of detail.valuationFigures ?? []) add(`valuation[${v.fiscalYear} ${v.basis} ${v.periodEnd}]`, { pat: v.pat, nav: v.nav, epsDiluted: v.epsDiluted, epsBasic: v.epsBasic, unit: v.unit });
  }
  return out;
}

/** Subscription is collected per slot: a slot whose newest reading is older (or missing) says nothing about the release. */
export function staleSubscription(before, after) {
  const a = latestSubscription(before);
  const b = latestSubscription(after);
  return !!a && (!b || String(b.timestamp) < String(a.timestamp));
}

// sameSite: two readings of one database, where an older or missing subscription is a loss, not another slot's reading.
export function diffCells(before, after, { sameSite = false } = {}) {
  const stale = !sameSite && staleSubscription(before, after);
  const a = cells(before, { sameSite });
  const b = cells(after, { sameSite });
  const out = [];
  for (const key of [...new Set([...a.keys(), ...b.keys()])].sort()) {
    if (sameValue(a.get(key), b.get(key)) || (stale && key.startsWith('subscription.'))) continue;
    // A page that was not read on one side says nothing about its tables.
    if (key.startsWith('page.') && (!before.page || !after.page)) continue;
    out.push({ key, before: a.get(key) ?? null, after: b.get(key) ?? null, change: !a.has(key) ? 'added' : !b.has(key) ? 'blanked' : 'changed' });
  }
  return out;
}

/** Production values the candidate's read-time rules will hide the moment it is live, before any re-read. */
export function withheldRows(detail, rules) {
  const out = [];
  for (const [key, value] of cells(detail)) {
    const rule = rules.find((r) => new RegExp(r.key).test(key) && (r.below === undefined || Number(value) < r.below));
    if (rule) out.push({ key, before: value, after: null, change: 'blanked_at_deploy', pr: rule.pr, hiddenBy: rule.why });
  }
  return out;
}

const isLoss = (r) => r.change === 'blanked' || r.change === 'blanked_at_deploy';
/** The rows that fail the gate: a wrong value that changes, or a proven value that goes blank. */
export const holdsBack = (rows) => rows.filter((r) => (isLoss(r) ? r.verdict === 'matches' || r.printed : r.change !== 'same' && r.verdict === 'wrong' && !r.storedOnly));

/** What the page itself prints, so a stored value it hides or relabels is not judged as a shown one. */
export function pageFlags(html) {
  const text = html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ');
  return { allocationAsOffered: /Allocation as offered/i.test(text), zeroTimes: /(?<![\d.])0\.00\s*x/.test(text) };
}

// The statement table is printed by the page only (the public API carries none of it).
const STATEMENT = {
  'Revenue from operations': { name: 'revenue', label: /revenue from operations/i, unit: 'crore' },
  'Total income': { name: 'totalIncome', label: /total (income|revenue)/i, unit: 'crore' },
  EBITDA: { name: 'ebitda', label: /EBITDA/i, unit: 'crore' },
  'Profit after tax': { name: 'profit', label: /profit (after tax|for the (year|period))|\bPAT\b/i, unit: 'crore' },
  'Net worth': { name: 'netWorth', label: /net ?worth/i, unit: 'crore' },
  'Basic EPS': { name: 'eps', label: /\bEPS\b|earnings per|basic/i, unit: 'plain' },
};
const stripCell = (html) => stripTags(html).replace(/\s+/g, ' ').trim();

/** The page's statement table as { 'statement.<metric>.<column>': 'figure' }; a cell with no figure is left out. */
export function pageCells(html) {
  const out = {};
  const clean = String(html).replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<!--[\s\S]*?-->/g, '');
  for (const table of clean.match(/<table[\s\S]*?<\/table>/g) ?? []) {
    const rows = (table.match(/<tr[\s\S]*?<\/tr>/g) ?? []).map((r) => [...r.matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/g)].map((m) => stripCell(m[1])));
    if (rows[0]?.[0] !== 'Metric') continue;
    for (const [label, ...values] of rows.slice(1)) {
      const metric = Object.keys(STATEMENT).find((m) => label.startsWith(m));
      if (!metric) continue;
      values.forEach((v, i) => {
        if (/^-?[\d,.]+$/.test(v) && rows[0][i + 1]) out[`statement.${metric}.${rows[0][i + 1]}`] = v.replace(/,/g, '');
      });
    }
  }
  return out;
}

/**
 * Finding a value in a document's text does not prove it (wrong row, wrong year, wrong date line), so it is never
 * 'matches': it says where to look. `printed` keeps such a value holding the release back if it goes blank.
 */
const byHand = ({ source, note }) => ({ verdict: 'not_provable', printed: true, source, note: `printed on ${source} (${note}), check by hand` });

/**
 * A statement figure is proven when one labelled line of the document prints the row's full years together, in page
 * order or reversed: that fixes which year each figure belongs to.
 */
export function judgeStatement(key, value, detail, filings, cg) {
  const [, metric, column] = key.match(/^page\.statement\.(.+)\.([^.]+)$/) ?? [];
  const spec = STATEMENT[metric];
  const year = column?.match(/^FY(\d{4})$/)?.[1];
  const series = Object.entries(detail.page ?? {})
    .filter(([k]) => k.startsWith(`statement.${metric}.FY`))
    .map(([k, v]) => [Number(k.slice(-4)), Number(v)]);
  const other = year ? (cg?.figures?.[`${year}.${spec?.name}`] ?? null) : null;
  const agrees = other === null ? null : Math.abs(other - Number(value)) <= Math.max(0.011, Math.abs(other) * 0.001);
  let printed = null;
  if (spec && year && series.length >= 2) {
    const units = spec.unit === 'crore' ? CRORE_UNITS : [[1, 'per share']];
    for (const doc of filings) {
      for (const [factor, unit] of units) {
        const hit = doc.lines.findIndex((l, i) => {
          if (![0, 1, 2].some((back) => spec.label.test(doc.lines[i - back]?.line ?? ''))) return false;
          const found = numbersIn(l.line);
          // Which figure is which year comes from the document's own header, never from the page's order.
          const order = yearOrderAbove(doc.lines, i, series.map(([y]) => y));
          if (!order) return false;
          // The row's figures are its last numbers, one under each header year (a footnote mark or label comes first).
          const cells = found.slice(-order.length);
          return cells.length === order.length && series.every(([y, n]) => roundsTo(cells[order.indexOf(y)], n, factor));
        });
        if (hit >= 0) { printed = { source: `${doc.type} page ${doc.lines[hit].page}`, note: `the row's ${series.length} years are printed together (${unit})` }; break; }
      }
      if (printed) break;
    }
  }
  if (agrees === false) return { verdict: 'disputed', source: printed?.source ?? 'Chittorgarh', note: `Chittorgarh prints ${other} for ${column}, we show ${value}${printed ? `; ours: ${printed.note}` : ''}` };
  if (!printed && agrees) {
    // Without the whole series, the year rests on the second site and the figure on the document's labelled line.
    for (const doc of filings) {
      const hit = findInFiling(`financialData.${['netWorth', 'eps'].includes(spec.name) ? spec.name : `${spec.name}Fy${year}`}`, value, doc.lines);
      if (hit) { printed = { source: `${doc.type} page ${hit.page}`, note: `${hit.note}, and Chittorgarh agrees on the year` }; break; }
    }
  }
  if (printed) return byHand(printed);
  return { verdict: 'not_provable', source: null, note: !filings.length ? 'no readable offer document' : 'the years are not printed together on a labelled line' };
}

// ---------------------------------------------------------------- rules: a value that contradicts itself is wrong

const num = (v) => (isEmpty(v) || Number.isNaN(Number(v)) ? null : Number(v));
const off = (a, b, pct) => Math.abs(a - b) > Math.abs(b) * pct;
const CATEGORY_KEYS = ['qibSubscription', 'niiSubscription', 'retailSubscription'];

/** Every contradiction on one IPO as { keys, why }. Runs on all cells, changed or not. */
export function ruleFindings(detail) {
  const found = [];
  // each: every named cell is wrong by itself; without it a rule naming several cells cannot say which one is.
  const flag = (keys, why, storedOnly = false, each = keys.length === 1) => found.push({ keys, why, each, ...(storedOnly && { storedOnly }) });
  const flags = detail.pageFlags;
  const ipo = detail.ipo ?? {};
  const d = detail.ipoDetails ?? {};
  const f = detail.financialData ?? {};
  const anchor = detail.anchorInvestor ?? {};
  const sub = latestSubscription(detail);
  const price = num(ipo.priceRangeMax);
  if (sub && num(sub.totalSubscription) > 0) {
    const zero = CATEGORY_KEYS.filter((k) => num(sub[k]) === 0);
    if (zero.length === CATEGORY_KEYS.length) flag(zero.map((k) => `subscription.${k}`), `every category reads 0.00x while the total is ${sub.totalSubscription}x`, flags?.zeroTimes === false, true);
  }
  if (sub && ['CLOSED', 'LISTED'].includes(ipo.status) && ipo.closeDate) {
    const close = Date.parse(`${String(ipo.closeDate).slice(0, 10)}T17:00:00+05:30`);
    if (Date.parse(sub.timestamp) < close) flag(['subscription.totalSubscription'], `shown as final but read at ${sub.timestamp}, before the close (${ipo.closeDate} 17:00 IST)`);
  }
  const bid = num(sub?.totalSharesBid);
  const offered = num(sub?.sharesOffered);
  if (bid && offered && num(sub.totalSubscription) !== null && Math.abs(bid / offered - num(sub.totalSubscription)) > 0.02) {
    flag(['subscription.totalSubscription'], `bid / offered = ${(bid / offered).toFixed(2)}x, page total ${sub.totalSubscription}x`);
  }
  const shares = num(anchor.totalSharesOffered);
  const amount = num(anchor.totalAmountRaised);
  if (shares && amount && price) {
    const expect = (shares * price) / 1e7;
    if (off(amount, expect, 0.05)) flag(['anchorInvestor.totalAmountRaised'], `${shares} shares x ${price} = ${expect.toFixed(2)} crore, shown ${amount}`);
  }
  if (anchor.amountWithheld || anchor.rowAmountsWithheld) {
    flag(['anchorInvestor.amountWithheld', 'anchorInvestor.rowAmountsWithheld'], `stored anchor amount does not fit ${shares} shares x the price band: hidden on the page, repair owed`, true);
  }
  const lot = num(ipo.lotSize);
  if (num(d.minInvestment) && lot && price && num(d.minInvestment) % (lot * price) !== 0) {
    flag(['ipoDetails.minInvestment'], `not a multiple of lot ${lot} x price ${price}`);
  }
  const size = num(ipo.issueSize);
  if (size && (num(d.freshIssue) ?? 0) + (num(d.ofsIssue) ?? 0) > size * 1.01) {
    flag(['ipoDetails.freshIssue', 'ipoDetails.ofsIssue'], `fresh + offer for sale exceeds the issue size ${size}`);
  }
  const pre = num(f.promoterHoldingPreIssue);
  const post = num(f.promoterHoldingPostIssue);
  if (pre !== null && (pre > 100 || (post !== null && post > pre + 0.01))) {
    flag(['financialData.promoterHoldingPreIssue', 'financialData.promoterHoldingPostIssue'], `promoter holding ${pre}% before and ${post}% after cannot both be true`);
  }
  const reserved = [d.qibSharesOffered, d.niiSharesOffered, d.retailSharesOffered].map(num);
  const pct = d.allocationPct;
  if (pct && reserved.every((v) => v !== null)) {
    const total = reserved.reduce((s, v) => s + v, 0);
    const qib = (reserved[0] / total) * 100;
    if (total > 0 && num(pct.qib) !== null && Math.abs(qib - num(pct.qib)) > 10) {
      flag(['ipoDetails.allocationPct'], `QIB shares are ${qib.toFixed(0)}% of the reserved shares, stored ${pct.qib}%`, flags?.allocationAsOffered === false);
    }
  }
  return found;
}

// ---------------------------------------------------------------- arithmetic proof of calculated values

export function arithmetic(key, detail) {
  const ipo = detail.ipo ?? {};
  const price = num(ipo.priceRangeMax);
  const check = (shown, expect, text) =>
    shown === null || expect === null ? null : { verdict: off(shown, expect, 0.01) ? 'wrong' : 'matches', source: 'arithmetic', note: `${text} = ${expect.toFixed(2)}, shown ${shown}` };
  if (key === 'financialData.marketCap') {
    const post = num(detail.ipoDetails?.sharesPostIssue);
    return price && post ? check(num(detail.financialData?.marketCap), (post * price) / 1e7, `${post} shares x ${price} / 1e7`) : null;
  }
  if (key === 'financialData.peRatio') {
    const eps = num(detail.financialData?.eps);
    const result = price && eps > 0 ? check(num(detail.financialData?.peRatio), price / eps, `${price} / EPS ${eps}`) : null;
    // P/E may be built on the after-issue earnings, so a gap from the shown EPS is a question, not yet a wrong value.
    return result?.verdict === 'wrong' ? { ...result, verdict: 'disputed' } : result;
  }
  if (key === 'ipoDetails.minInvestment') {
    const lot = num(ipo.lotSize);
    return price && lot ? check(num(detail.ipoDetails?.minInvestment), lot * price, `lot ${lot} x ${price}`) : null;
  }
  return null;
}

// ---------------------------------------------------------------- the offer document

/** pdftotext output to lines carrying their page (form feed starts a new page). */
export function filingLines(text) {
  return String(text).split('\f').flatMap((page, i) => page.split('\n').map((line) => ({ page: i + 1, line })));
}

const NUMBER = /-?\(?\d[\d,]*(?:\.\d+)?\)?/g;
const numbersIn = (line) => (line.match(NUMBER) ?? []).map((t) => (t.startsWith('(') || t.startsWith('-(') ? -1 : 1) * Number(t.replace(/[(),]/g, '')));
// A printed figure equals ours when it rounds to it at our two decimals (or is the exact integer).
const equals = (printed, ours) => Math.abs(printed - ours) <= (Number.isInteger(ours) && Math.abs(ours) >= 1000 ? 0 : 0.0051);
// Ours is crore to two decimals, so in lakhs or millions the printed figure may differ by that same half paisa-crore.
const roundsTo = (printed, ours, factor) => Math.abs(printed - ours * factor) <= 0.0051 * factor;
// Crore on our side; filings print lakhs, millions or crores.
const CRORE_UNITS = [[1, 'crore'], [100, 'lakh'], [10, 'million']];
const RUPEE_UNITS = [[1e-7, 'crore'], [1e-5, 'lakh'], [1e-6, 'million'], [1, 'rupees']];

const F = (unit, label, extra = {}) => ({ unit, label, ...extra });
const FINANCIAL = { yearly: true };
export const FIELD_PROOF = {
  // A line naming both sides does not say which column the number is in.
  'ipoDetails.sharesPreIssue': F('count', /prior to|before the|pre[- ]?(issue|offer)|outstanding/i, { not: /after the|post[- ]?(issue|offer)/i }),
  'ipoDetails.sharesPostIssue': F('count', /after the|post[- ]?(issue|offer)/i, { not: /prior to|before the|pre[- ]?(issue|offer)/i }),
  'ipoDetails.qibSharesOffered': F('count', /QIB|qualified institutional/i),
  'ipoDetails.niiSharesOffered': F('count', /non[- ]?institutional|\bNII/i),
  'ipoDetails.retailSharesOffered': F('count', /retail|individual/i),
  'ipoDetails.employeeSharesOffered': F('count', /employee/i),
  'ipoDetails.marketMakerShares': F('count', /market maker/i),
  'ipoDetails.anchorSharesOffered': F('count', /anchor/i),
  'ipoDetails.retailMaxAllottees': F('count', /allottee|allotment/i),
  'ipo.lotSize': F('count', /lot|multiples of|minimum/i),
  'ipoDetails.freshIssue': F('rupees', /fresh (issue|offer)/i),
  'ipoDetails.ofsIssue': F('rupees', /offer for sale/i),
  'ipo.issueSize': F('rupees', /(issue|offer) size|aggregating|total (issue|offer)/i),
  'ipoDetails.employeeDiscount': F('plain', /employee discount|discount of/i),
  'ipoDetails.maxRetailSubscription': F('rupees', /retail|individual|employee/i),
  'ipoDetails.maxEmployeeSubscription': F('rupees', /employee/i),
  'ipo.faceValue': F('plain', /face value/i),
  'ipoDetails.faceValue': F('plain', /face value/i),
  'ipoDetails.tickSize': F('plain', /tick size/i),
  'financialData.netWorth': F('crore', /net ?worth/i, FINANCIAL),
  'financialData.totalAssets': F('crore', /total assets/i, FINANCIAL),
  'financialData.reservesAndSurplus': F('crore', /reserves|other equity/i, FINANCIAL),
  'financialData.totalBorrowing': F('crore', /borrowing/i, FINANCIAL),
  'financialData.totalBorrowings': F('crore', /borrowing/i, FINANCIAL),
  ...Object.fromEntries([2022, 2023, 2024, 2025, 2026].flatMap((y) => [
    [`financialData.revenueFy${y}`, F('crore', /revenue from operations/i, FINANCIAL)],
    [`financialData.profitFy${y}`, F('crore', /profit (after tax|for the (year|period))|\bPAT\b/i, FINANCIAL)],
    [`financialData.ebitdaFy${y}`, F('crore', /EBITDA/i, FINANCIAL)],
    [`financialData.totalIncomeFy${y}`, F('crore', /total (income|revenue)/i, FINANCIAL)],
  ])),
  'financialData.ronw': F('plain', /ro ?nw|return on net ?worth/i, FINANCIAL),
  'financialData.roe': F('plain', /\bROE\b|return on equity|ro ?nw|return on net ?worth/i, FINANCIAL),
  'financialData.eps': F('plain', /\bEPS\b|earnings per|basic/i, FINANCIAL),
  'financialData.debtToEquity': F('plain', /debt.{0,12}equity/i, FINANCIAL),
  'financialData.currentRatio': F('plain', /current ratio/i, FINANCIAL),
  'financialData.inventoryTurnover': F('plain', /inventory turnover/i, FINANCIAL),
  // Before and after the issue share every label, so the document alone cannot tell them apart.
  'financialData.promoterHoldingPreIssue': F('plain', /promoter/i, { needsSecond: true }),
  'financialData.promoterHoldingPostIssue': F('plain', /promoter/i, { needsSecond: true }),
  'ipo.openDate': F('date', /open/i),
  'ipo.closeDate': F('date', /clos/i),
  'ipo.allotmentDate': F('date', /allotment/i),
  'ipoDetails.basisOfAllotmentDate': F('date', /allotment/i),
  'ipoDetails.initiationOfRefundsDate': F('date', /refund|unblock/i),
  'ipoDetails.creditOfSharesDate': F('date', /credit/i),
  'ipo.listingDate': F('date', /listing|trading/i),
  'ipo.cin': F('text'),
  'ipo.isin': F('text'),
  'ipoDetails.isin': F('text'),
  'ipo.registrar': F('text'),
  'ipo.companyWebsite': F('text'),
  'ipo.companyDescription': F('text'),
  'ipoDetails.companyDescription': F('text'),
  'ipoDetails.companyAddress': F('text'),
  'ipoDetails.companyPhone': F('text'),
  'ipoDetails.companyEmail': F('text'),
  'ipoDetails.companyPincode': F('text'),
  'ipoDetails.complianceOfficer': F('text'),
  'ipoDetails.complianceOfficerPhone': F('text'),
  'ipoDetails.complianceOfficerEmail': F('text'),
  'ipoDetails.sponsorBanks': F('list'),
  'ipo.leadManagers': F('list'),
  'ipoDetails.competitiveStrengths': F('list'),
};

// Which event each date cell is, by its label's pattern.
const DATE_EVENT = {
  'ipo.openDate': 'open', 'ipo.closeDate': 'clos', 'ipo.allotmentDate': 'allotment', 'ipoDetails.basisOfAllotmentDate': 'allotment',
  'ipoDetails.initiationOfRefundsDate': 'refund|unblock', 'ipoDetails.creditOfSharesDate': 'credit', 'ipo.listingDate': 'listing|trading',
};

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const plainText = (s) => String(s).toLowerCase().replace(/https?:\/\//g, '').replace(/\blimited\b/g, 'ltd').replace(/[^a-z0-9]+/g, '');

/** Where the offer document prints this value, or null. { page, note }. */
export function findInFiling(key, value, lines) {
  const spec = FIELD_PROOF[key];
  if (!spec || !lines.length) return null;
  if (spec.unit === 'text' || spec.unit === 'list') {
    const whole = lines.map((l) => plainText(l.line));
    const joined = whole.join('');
    const wanted = (spec.unit === 'list' ? [].concat(value) : [value]).map(plainText);
    if (!wanted.every((w) => w.length >= 5 && joined.includes(w))) return null;
    let at = joined.indexOf(wanted[0]);
    let i = 0;
    while (i < whole.length - 1 && at >= whole[i].length) { at -= whole[i].length; i += 1; }
    return { page: lines[i].page, note: 'printed' };
  }
  if (spec.unit === 'date') {
    const [y, m, day] = String(value).slice(0, 10).split('-').map(Number);
    if (!y || !m || !day) return null;
    const re = new RegExp(`${MONTHS[m - 1]}\\s+0?${day},?\\s+${y}`, 'i');
    return dateNear(lines, key, re, 'date printed');
  }
  const ours = Number(value);
  if (value === true || Number.isNaN(ours)) return null;
  const units = spec.unit === 'crore' ? CRORE_UNITS : spec.unit === 'rupees' ? RUPEE_UNITS : [[1, spec.unit]];
  for (const [factor, unit] of units) {
    const target = Math.round(ours * factor * 100) / 100;
    if (target === 0) continue;
    // Money printed in a unit must sit in a document section that states the unit; the label row is what we require.
    const same = spec.unit === 'crore' ? (n) => roundsTo(n, ours, factor) : (n) => equals(n, target);
    const hit = near(lines, spec.label, (line) => numbersIn(line).some(same), `printed as ${target} ${unit}`, spec.not);
    if (hit) return hit;
  }
  return null;
}

// The value on the labelled line itself: a number near a label is too often another row's.
function near(lines, label, test, note, not) {
  const i = lines.findIndex((l) => test(l.line) && label.test(l.line) && !not?.test(l.line));
  return i < 0 ? null : { page: lines[i].page, note };
}

const EVENTS = { open: /open/i, close: /clos/i, allotment: /allotment/i, refund: /refund|unblock/i, credit: /credit/i, listing: /listing|trading/i };
const ANY_DATE = new RegExp(`(?:${MONTHS.join('|')})\\s+\\d{1,2},?\\s+\\d{4}`, 'gi');

/**
 * A date belongs to the event named between it and the date before it, on its own line or the two above. Exactly one
 * event must be named there and it must be ours: none or two is not proof. A label printed after its date is not read.
 */
function dateNear(lines, key, date, note) {
  for (let i = 0; i < lines.length; i += 1) {
    const window = [lines[i - 2], lines[i - 1], lines[i]].filter(Boolean).map((l) => l.line);
    const here = window.at(-1);
    const above = window.slice(0, -1).join(' ');
    for (const m of here.matchAll(ANY_DATE)) {
      if (!date.test(m[0])) continue;
      const before = `${above} ${here.slice(0, m.index)}`;
      const last = [...before.matchAll(ANY_DATE)].at(-1);
      const segment = last ? before.slice(last.index + last[0].length) : before;
      const named = Object.keys(EVENTS).filter((k) => EVENTS[k].test(segment));
      if (named.length === 1 && EVENTS[named[0]].source === DATE_EVENT[key]) return { page: lines[i].page, note };
    }
  }
  return null;
}

/** The years a table header line names, in printed order. A part-year column (30 June) is not one of them. */
function headerYears(line) {
  const text = line.replace(/(?:June|September|December)\s+\d{1,2},?\s+20\d\d|\b\d{1,2}[-./ ](?:Jun|Sep|Dec)[a-z]*[-./ ]\d{2,4}/gi, ' ');
  const tokens = /\b(20\d\d)\s*-\s*\d\d\b|\bFY\s*'?(?:20)?(\d\d)\b|\b\d{1,2}[-./ ]Mar[a-z]*[-./ ](\d\d)\b|\b(20\d\d)\b/gi;
  return [...text.matchAll(tokens)].map(([, range, fy, mar, year]) => (range ? Number(range) + 1 : year ? Number(year) : 2000 + Number(fy ?? mar)));
}

const PROSE = /\b(and|is|are|was|were|given|below|compared)\b/i;

/**
 * The year order of the header nearest above the line. Only that header is read: when it is a sentence or does not
 * name every wanted year, nothing further up is trusted.
 */
function yearOrderAbove(lines, at, wanted) {
  for (let i = at - 1; i >= Math.max(0, at - 40); i -= 1) {
    if (!headerYears(lines[i].line).length) continue;
    if (PROSE.test(lines[i].line)) return null;
    let top = i;
    while (top > Math.max(0, i - 3) && headerYears(lines[top - 1].line).length && !PROSE.test(lines[top - 1].line)) top -= 1;
    const order = [...new Set(lines.slice(top, i + 1).flatMap((l) => headerYears(l.line)))];
    return wanted.every((y) => order.includes(y)) ? order : null;
  }
  return null;
}

// ---------------------------------------------------------------- Chittorgarh: a second opinion only

const CG_ROWS = {
  revenue: /^Revenue/i, profit: /^Profit After Tax/i, ebitda: /^EBITDA/i, totalIncome: /^Total Income/i,
  netWorth: /^NET Worth/i, totalAssets: /^Assets/i, reservesAndSurplus: /^Reserves/i, totalBorrowing: /^Total Borrowing/i,
};

/** Text of a Chittorgarh IPO page (cells split by "|") to { figures: { '2026.netWorth': n }, promoterPre, promoterPost }. */
export function readSecondOpinion(text) {
  const lines = String(text).split('\n').map((l) => l.split('|').map((c) => c.trim()));
  const figures = {};
  let years = null;
  for (const row of lines) {
    if (/^Period Ended/i.test(row[0])) {
      years = row.slice(1).map((c) => c.match(/^31 Mar (\d{4})$/i)?.[1] ?? null);
      continue;
    }
    if (!years) continue;
    const name = Object.keys(CG_ROWS).find((k) => CG_ROWS[k].test(row[0]));
    if (!name) continue;
    row.slice(1).forEach((c, i) => {
      const n = Number(c.replace(/,/g, ''));
      if (years[i] && c !== '' && !Number.isNaN(n)) figures[`${years[i]}.${name}`] = n;
    });
  }
  const holding = lines.find((r) => /^Promoter and Promoter Group$/i.test(r[0]));
  const pct = (c) => (c && /%$/.test(c) ? Number(c.replace('%', '')) : null);
  return { figures, promoterPre: pct(holding?.[1]), promoterPost: pct(holding?.[2]) };
}

/** A Chittorgarh page's HTML as lines, table cells split by "|". */
export const secondOpinionText = (html) =>
  stripEach(String(html).replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/\s*\n\s*/g, ' ').replace(/<\/t[dh]>/g, ' | ').replace(/<\/(tr|p|div|li|h\d)>/g, '\n'));
const stripEach = (text) => text.split('\n').map((l) => stripTags(l)).join('\n');

/** The Chittorgarh number for this cell, or null when it prints none. */
export function secondOpinion(key, detail, cg) {
  if (!cg) return null;
  if (key === 'financialData.promoterHoldingPreIssue') return cg.promoterPre;
  if (key === 'financialData.promoterHoldingPostIssue') return cg.promoterPost;
  const yearly = key.match(/^financialData\.(revenue|profit|ebitda|totalIncome)Fy(\d{4})$/);
  if (yearly) return cg.figures[`${yearly[2]}.${yearly[1]}`] ?? null;
  const name = key.replace(/^financialData\./, '').replace('totalBorrowings', 'totalBorrowing');
  if (!CG_ROWS[name]) return null;
  // A balance-sheet figure carries no year of its own: it is the latest full year either side prints.
  const years = Object.keys(cg.figures).filter((k) => k.endsWith(`.${name}`)).sort();
  return years.length ? cg.figures[years.at(-1)] : null;
}

// A document prints its face value many times; a stored one that is not the printed one is wrong (Paptech: Rs 1 for 10).
function faceValueConflict(value, filings) {
  for (const doc of filings) {
    const seen = new Map();
    for (const { page, line } of doc.lines) {
      for (const m of line.matchAll(/face value of (?:₹|Rs\.?)\s*(\d+)/gi)) {
        const entry = seen.get(Number(m[1])) ?? { count: 0, page };
        seen.set(Number(m[1]), { ...entry, count: entry.count + 1 });
      }
    }
    const [top] = [...seen].sort((a, b) => b[1].count - a[1].count);
    if (!top || top[1].count < 3) continue;
    const ours = seen.get(Number(value))?.count ?? 0;
    if (top[0] !== Number(value) && top[1].count >= ours * 3) {
      return { verdict: 'wrong', source: `${doc.type} page ${top[1].page}`, note: `the document prints face value ${top[0]} (${top[1].count} times), we show ${value}` };
    }
    return null;
  }
  return null;
}

// ---------------------------------------------------------------- the verdict on one value

/**
 * filings: [{ type, lines }] best first. exchange: { listingDay: [{ exchange, open, high, low, close }] }. hand: a settled entry for
 * exactly this IPO, cell and value, { verdict, source, note }.
 */
export function judge({ key, value, detail, rules = [], filings = [], cg = null, exchange = {}, hand = null }) {
  if (hand) return { verdict: hand.verdict, source: hand.source, note: `checked by hand: ${hand.note ?? ''}`.trim() };
  const broken = rules.find((r) => r.keys.includes(key));
  if (broken) return { verdict: 'wrong', source: 'arithmetic', note: broken.why, ...(broken.storedOnly && { storedOnly: true }) };
  const sum = arithmetic(key, detail);
  if (sum) return sum;
  const listed = key.match(/^listingPerformance\.listing(Price|OpenPrice|ClosePrice|HighPrice|LowPrice)$/)?.[1];
  if (listed && exchange.listingDay?.length) {
    const column = { Price: 'open', OpenPrice: 'open', ClosePrice: 'close', HighPrice: 'high', LowPrice: 'low' }[listed];
    const hit = exchange.listingDay.find((e) => equals(e[column], Number(value)));
    const list = exchange.listingDay.map((e) => `${e.exchange} ${column} ${e[column]}`).join(', ');
    return { verdict: hit ? 'matches' : 'wrong', source: 'exchange price file', note: list };
  }
  if (/\.faceValue$/.test(key)) {
    const conflict = faceValueConflict(value, filings);
    if (conflict) return conflict;
  }
  if (key.startsWith('page.statement.')) return judgeStatement(key, value, detail, filings, cg);
  const spec = FIELD_PROOF[key];
  const other = secondOpinion(key, detail, cg);
  const agrees = other === null ? null : Math.abs(other - Number(value)) <= Math.max(0.011, Math.abs(other) * 0.001);
  let printed = null;
  for (const doc of filings) {
    const hit = findInFiling(key, value, doc.lines);
    if (hit) { printed = { source: `${doc.type} page ${hit.page}`, note: hit.note }; break; }
  }
  if (agrees === false) return { verdict: 'disputed', source: printed?.source ?? 'Chittorgarh', note: `Chittorgarh prints ${other}, we show ${value}${printed ? `; ours is ${printed.note}` : '; ours was not found in the document'}` };
  // A yearly figure found in a labelled row can still be another year or a subsidiary: it needs a second reading.
  if (printed) return byHand(printed);
  return { verdict: 'not_provable', source: null, note: !spec ? 'no automatic proof for this field' : !filings.length ? 'no readable offer document' : 'not found in the offer document' };
}

/** What was readable before and is not after: the run cannot have compared it. */
export function lostReads(before, after) {
  return Object.keys(before).flatMap((slug) => {
    if (!before[slug]) return [];
    if (!after[slug]) return [`${slug} (API)`];
    return before[slug].page && !after[slug].page ? [`${slug} (page)`] : [];
  });
}

// ---------------------------------------------------------------- one site, before the deploy and after its data run

// Requirement 14.9 (row W14-11). Live against the test site mixes what the release does with what was already there;
// the test site against itself shows only what the deploy and its data run did.

export const SNAPSHOT_META = '__snapshot';

const dayOf = (v) => (v ? String(v).slice(0, 10) : '');
/** D177: open, upcoming and closed within 7 days, a listed one included. */
export function inReleaseScope(row, today) {
  const cutoff = new Date(Date.parse(`${today}T00:00:00Z`) - 7 * 86_400_000).toISOString().slice(0, 10);
  return row.status === 'OPEN' || row.status === 'UPCOMING' || dayOf(row.closeDate) >= cutoff;
}

/** What was in scope when the snapshot was taken (IST day): still owed afterwards, even if no list names it now. */
export function snapshotScope(shot) {
  const { [SNAPSHOT_META]: meta, ...ipos } = shot ?? {};
  if (!meta?.takenAt) return [];
  const day = new Date(Date.parse(meta.takenAt) + 330 * 60_000).toISOString().slice(0, 10);
  return Object.entries(ipos).filter(([, d]) => d?.ipo && inReleaseScope(d.ipo, day)).map(([slug]) => slug);
}

export const sameSha = (a, b) => !!a && !!b && Math.min(a.length, b.length) >= 7 && (a.startsWith(b) || b.startsWith(a));

/** Why the two readings cannot be compared; none means they can. Every line here makes the run untrusted. */
export function deployProblems({ before, after, candidate, live, testBase, required, now = Date.now() }) {
  if (!before) return ['no snapshot of the test site taken before the deploy'];
  const out = [];
  const was = before[SNAPSHOT_META];
  const is = after[SNAPSHOT_META];
  if (!was?.version || !was?.takenAt) return ['the snapshot before the deploy records no version or time (take it with --snapshot)'];
  if (was.base !== testBase) out.push(`the snapshot before the deploy was read from ${was.base}, not from ${testBase}`);
  if (!sameSha(was.version, live)) out.push(`the snapshot before the deploy was taken while the test site served ${was.version}, not the live version ${live}`);
  if (!(now - Date.parse(was.takenAt) <= 86_400_000)) out.push(`the snapshot before the deploy was taken ${was.takenAt}, older than 24 h`);
  if (!sameSha(is?.version, candidate)) out.push(`the test site serves ${is?.version ?? 'no version'}, not the version under release ${candidate}`);
  if (!(Date.parse(is?.takenAt) > Date.parse(was.takenAt))) out.push('the reading after was not taken after the snapshot before');
  if (!required.length) out.push('no open, upcoming or just-closed IPO found: the run proves nothing');
  for (const slug of required) {
    for (const [side, shot] of [['the snapshot before', before], ['the reading after', after]]) {
      if (!shot[slug]) out.push(`${slug}: missing from ${side}`);
      else if (!shot[slug].page) out.push(`${slug}: missing from ${side} (page)`);
    }
  }
  return out;
}

/** What the deploy and data run changed, plus untouched cells that a change elsewhere turned self-contradicting. */
export function deployChanges(before, after) {
  const changes = diffCells(before, after, { sameSite: true });
  const broke = ruleFindings(before);
  const already = new Set(broke.flatMap((f) => f.keys));
  const alone = new Set(broke.filter((f) => f.each).flatMap((f) => f.keys));
  const moved = new Set(changes.map((c) => c.key));
  const now = cells(after);
  const turned = ruleFindings(after).filter((f) => !f.storedOnly).flatMap((f) => f.keys)
    .filter((k) => !already.has(k) && !moved.has(k) && now.has(k));
  // A loss passes only when that very cell was wrong; a cell already wrong that only moved is for a person.
  const marked = changes.map((c) => ({ ...c, wasWrong: already.has(c.key), ...(c.change === 'blanked' && already.has(c.key) && !alone.has(c.key) && { unsure: true }) }));
  return [...marked, ...[...new Set(turned)].map((key) => ({ key, before: now.get(key), after: now.get(key), change: 'turned_wrong' }))];
}

/** A value lost that was not proven wrong, or a changed value that is wrong on the page. */
export const deployFails = (r) => (isLoss(r) ? r.verdict !== 'wrong' || !!r.unsure : r.verdict === 'wrong' && !r.storedOnly && !r.wasWrong);
/** Not failing and not proven by the exchange file or arithmetic, and every loss let through: a person decides. */
export const toJudge = (rows) => rows.filter((r) => !deployFails(r) && (isLoss(r) || r.verdict !== 'matches'));

const identity = (name) => String(name ?? '').toLowerCase().replace(/\b(limited|ltd)\b/g, '').replace(/[^a-z0-9]/g, '');
/** The test site's slug for each live row (same slug, ISIN or name); a row with no match keeps its own and reads missing. */
export function liveOnTest(liveRows, testRows) {
  return liveRows.map((l) => (testRows.find((t) => t.slug === l.slug)
    ?? testRows.find((t) => l.isin && t.isin === l.isin)
    ?? testRows.find((t) => identity(l.companyName) && identity(t.companyName) === identity(l.companyName)))?.slug ?? l.slug);
}

export function renderDeploy({ problems, rows }) {
  const table = (title, list) => ['', `### ${title} (${list.length})`, ...(list.length
    ? ['', '| IPO | Field | Before | After | Source | Why |', '|---|---|---|---|---|---|',
      ...list.map((r) => `| ${r.slug} | ${r.key} | ${cell(r.before)} | ${cell(r.after)} | ${cell(r.source ?? '')} | ${String(r.note ?? '').replace(/\|/g, '/')} |`)]
    : [])];
  return ['## Test site: before the deploy against after the data run (this decides)',
    ...(problems.length ? ['', 'NOT A PASS, the two readings cannot be compared:', ...problems.map((p) => `- ${p}`)]
      : [...table('Fails: turned wrong or blank by this version', rows.filter(deployFails)), ...table('To judge: changed, no proven source', toJudge(rows))]),
    ''].join('\n');
}

// ---------------------------------------------------------------- the report

export function summarize(rows) {
  const count = () => Object.fromEntries(VERDICTS.map((v) => [v, 0]));
  const changed = rows.filter((r) => !isLoss(r) && r.change !== 'same' && !r.storedOnly);
  const totals = count();
  changed.forEach((r) => { totals[r.verdict] += 1; });
  const blanked = rows.filter(isLoss);
  return {
    changedValues: changed.length, ...totals,
    provenShare: changed.length ? Number(((totals.matches + totals.wrong) / changed.length).toFixed(3)) : null,
    blanked: blanked.length, correctValuesGoingBlank: blanked.filter((r) => r.verdict === 'matches').length,
    printedValuesGoingBlank: blanked.filter((r) => r.printed).length, checkByHand: changed.filter((r) => r.printed).length,
    wrongUnchanged: rows.filter((r) => r.change === 'same' && r.verdict === 'wrong' && !r.storedOnly).length,
    wrongStoredNotShown: rows.filter((r) => r.storedOnly).length,
  };
}

const cell = (v) => (v === null ? '(blank)' : (typeof v === 'object' ? JSON.stringify(v) : String(v)).replace(/\|/g, '/').replace(/\s+/g, ' ').slice(0, 60));

export function renderReport({ summary, rows, unread, owners = {}, header }) {
  const ownerOf = (key) => Object.entries(owners).find(([pattern]) => new RegExp(pattern).test(key))?.[1] ?? 'not attributed';
  const table = (title, list) => list.length
    ? ['', `## ${title} (${list.length})`, '', '| IPO | Field | Before | After | Source | Why | PR or switch |', '|---|---|---|---|---|---|---|',
      ...list.map((r) => `| ${r.slug} | ${r.key} | ${cell(r.before)} | ${cell(r.after)} | ${cell(r.source ?? '')} | ${String(r.note ?? '').replace(/\|/g, '/')} | ${r.pr ?? ownerOf(r.key)}${r.hiddenBy ? ` (${r.hiddenBy})` : ''} |`)]
    : ['', `## ${title} (0)`];
  const unproven = {};
  rows.filter((r) => r.verdict === 'not_provable' && !isLoss(r)).forEach((r) => { unproven[r.key] = (unproven[r.key] ?? 0) + 1; });
  return [
    header, '',
    `Changed or new values: ${summary.changedValues}. Matches the filing, exchange or arithmetic: ${summary.matches}. Wrong: ${summary.wrong}. Disputed: ${summary.disputed}. Not provable: ${summary.not_provable}.`,
    `Proven either way: ${summary.provenShare === null ? 'none' : `${(summary.provenShare * 100).toFixed(1)}%`}. Values going blank: ${summary.blanked} (${summary.correctValuesGoingBlank} of them proven correct, ${summary.printedValuesGoingBlank} printed in the document). Changed values to check by hand: ${summary.checkByHand}. Wrong values the release leaves unchanged: ${summary.wrongUnchanged}.`,
    ...(unread.length ? ['', `Not compared (page unread on one side): ${unread.join(', ')}.`] : []),
    ...table('Wrong', rows.filter((r) => r.verdict === 'wrong' && r.change !== 'same' && !isLoss(r) && !r.storedOnly)),
    ...table('Correct values going blank', rows.filter((r) => isLoss(r) && r.verdict === 'matches')),
    ...table('Disputed: settle by hand before release', rows.filter((r) => r.verdict === 'disputed' && !isLoss(r))),
    ...table('Going blank but printed in the document: check by hand before release', rows.filter((r) => isLoss(r) && r.printed)),
    ...table('Other values going blank', rows.filter((r) => isLoss(r) && r.verdict !== 'matches' && !r.printed)),
    ...table('Printed in the document: check by hand', rows.filter((r) => r.printed && !isLoss(r) && r.change !== 'same')),
    ...table('Wrong and unchanged by this release', rows.filter((r) => r.verdict === 'wrong' && r.change === 'same' && !r.storedOnly)),
    ...table('Wrong stored values the page does not show (repair owed, do not hold the release)', rows.filter((r) => r.storedOnly)),
    '', '## Not provable, by field', '', '| Field | Values |', '|---|---|',
    ...Object.entries(unproven).sort((a, b) => b[1] - a[1]).map(([k, n]) => `| ${k} | ${n} |`),
  ].join('\n') + '\n';
}
