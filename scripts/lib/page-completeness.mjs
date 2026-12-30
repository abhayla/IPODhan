// Module 3 pass mark (design log D99 to D101): every field on a current IPO page shows a value, or is blank for a
// proven reason AND no other site shows a value. Pure functions only; the CLI is scripts/audit-page-completeness.mjs.
// Other sites are read by named labels and only yield "has a value / has none": nothing from them is stored.
import { existsSync, readFileSync } from 'node:fs';

// The list the page itself words its blanks from (OD-312). Read from there so the two cannot drift; the copy below
// stands in only on a checkout without that file.
const SHARED_LIST = new URL('../../web/lib/ipo-detail/blank-reason.ts', import.meta.url);
const COPY = {
  NOT_ANNOUNCED_YET: 'Not announced yet',
  NOT_APPLICABLE: 'Not applicable to this IPO',
  NOT_IN_FILING: 'Not stated in the offer document',
  UNCONFIRMED: 'Not confirmed yet',
};

export function parseSharedList(source) {
  const block = (name) => source.match(new RegExp(`export const ${name}\\b[^{]*\\{([\\s\\S]*?)\\n\\}`))?.[1] ?? '';
  const texts = Object.fromEntries([...block('BLANK_TEXT').matchAll(/^\s*([A-Z_]+):\s*'([^']*)'/gm)].map((m) => [m[1], m[2]]));
  const keys = [...block('BLANK_FIELDS').matchAll(/^\s*'?([\w.]+)'?:\s*\{/gm)].map((m) => m[1]);
  if (!Object.keys(texts).length || !keys.length) throw new Error('blank reason list not readable: BLANK_TEXT or BLANK_FIELDS missing');
  return { texts, keys };
}
export const REASON_TEXT = existsSync(SHARED_LIST) ? parseSharedList(readFileSync(SHARED_LIST, 'utf8')).texts : COPY;
const WORDINGS = Object.values(REASON_TEXT);

const BLANK_WORDS = ['To be declared', 'Not available yet', 'Date awaited', 'Not available', 'Awaited', 'N/A', 'TBA', '₹N/A', '-', '–', '—', ''];
// Wording a page shows in place of a value. Matched at the start, so "Not available yet, see the advert" is blank too.
const PLACEHOLDER = /^(₹\s*)?(not (yet )?(available|announced|declared)|date awaited|awaited|to be (declared|announced|decided)|yet to be|coming soon|n\/a\b|tba\b|tbd\b|\[●\]|[-–—]\s*($|\|))/i;
// Short text that reads like an excuse but is in no list: a fail, and reported so the list gets it.
const UNKNOWN = /^(₹\s*)?(not|yet|pending|awaiting|unavailable|will be|no data)\b/i;
const known = (v) => BLANK_WORDS.includes(v) || PLACEHOLDER.test(v) || WORDINGS.some((w) => v.startsWith(w));
const unknown = (v) => v.length <= 80 && UNKNOWN.test(v) && !known(v);
const isBlank = (v) => { const t = String(v ?? '').trim(); return known(t) || unknown(t); };
const blank = (v) => ({ value: false, words: v || null, ...(unknown(v) ? { unknown: true } : {}) });

// The page's note naming what it does not show: field labels in it must not read as the field being shown.
const NOTE = /(^|\n)## Not shown on this page\n([\s\S]*?)(?=\n## |$)/;
export function unknownNoteWording(text) {
  const lines = (NOTE.exec(text)?.[2] ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  return lines.filter((l, i) => i % 2 === 0 && !WORDINGS.includes(l));
}

export function pageText(html) {
  return String(html)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/g, '')
    .replace(/<(h[1-6])[^>]*>/g, '\n## ')
    .replace(/<\/(tr|div|p|li|h[1-6]|section|dt|dd)>/g, '\n')
    .replace(/<\/t[dh]>/g, ' | ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&#x27;|&#39;|&#8217;/g, "'").replace(/&quot;/g, '"').replace(/&#8377;/g, '₹').replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n');
}

const value = (v) => ({ value: v, words: null });
// The reservation block's own sentence: the filing prints no category counts until the price is fixed.
const BLANK_COUNTS = /offer document leaves the share counts for institutional[^\n]{0,80}blank/i;
const orBlankInFiling = (read) => (t) => {
  const got = read(t);
  return got.value || !BLANK_COUNTS.test(t) ? got : { value: false, words: 'blank in the offer document until the price is fixed', proven: true };
};

// "Label\nvalue" tile. A blank word under the label is returned as the reason the page gives.
const tile = (label) => (t) => {
  const m = t.match(new RegExp(`(?:^|\\n)\\s*${label}\\s*\\n\\s*([^\\n]*)`, 'i'));
  if (!m) return value(false);
  const v = m[1].trim();
  return isBlank(v) ? blank(v) : value(true);
};
const has = (re) => (t) => value(re.test(t));
// A label or heading followed by free text (a name, a paragraph, a list): the text must not be a placeholder.
const followed = (re) => (t) => {
  const m = re.exec(t);
  if (!m) return value(false);
  const next = t.slice(m.index + m[0].length).split('\n').map((l) => l.trim()).find((l) => l !== '') ?? '';
  if (next !== '' && isBlank(next)) return blank(next);
  return value(next !== '');
};
// Timetable entries render as "AllotmentWed 16 Dec".
const event = (label) => (t) => {
  if (new RegExp(`${label}\\s*(Mon|Tue|Wed|Thu|Fri|Sat|Sun) \\d`).test(t)) return value(true);
  const m = t.match(new RegExp(`${label}\\s*(Date awaited|To be declared|Not available yet|${WORDINGS.join('|')})`));
  return { value: false, words: m ? m[1] : null };
};
const cells = (line) => line.split('|').map((c) => c.trim());

// A row of a table whose header names the period: true when the named column holds a value.
function periodCell(t, headerRe, columnRe, rowRe) {
  const lines = t.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    if (!headerRe.test(lines[i])) continue;
    const col = cells(lines[i]).findIndex((c) => columnRe.test(c));
    if (col < 0) continue;
    for (let j = i + 1; j < Math.min(i + 15, lines.length); j += 1) {
      if (rowRe.test(lines[j])) return !isBlank(cells(lines[j])[col]);
    }
  }
  return false;
}
const ownYear = (metric) => (t, fy) => value(periodCell(t, /Metric \|/, new RegExp(`^FY(${fy}|${String(fy).slice(-2)})$`), new RegExp(`^\\s*${metric}`, 'i')));
const theirYear = (metric) => (t, fy) => periodCell(t, /Period Ended \|/i, new RegExp(`31 Mar ${fy}`, 'i'), new RegExp(`^\\s*${metric}`, 'i'));
const yes = (re) => (t) => re.test(t);
const never = () => false;
const either = (first, second) => (t) => { const a = first(t); if (a.value) return a; const b = second(t); return b.value ? b : a; };

// [key, block, label, ours, chittorgarh, ipowatch, apiReasonKey]
const F = (key, block, label, site, cg = never, ipowatch = never, reasonKey = null) => ({ key, block, label, site, cg, ipowatch, reasonKey });

export const FIELDS = [
  F('priceBand', 'IPO details', 'Price band or issue price', (t) => (tile('Price band')(t).value ? value(true) : tile('Issue price')(t)), yes(/(Price Band|Issue Price)\s*\|?\s*₹\s*\d/i), yes(/Price Band\s*\|?\s*₹\s*\d/i), 'ipos.priceRangeMax'),
  F('lotSize', 'IPO details', 'Lot size', tile('Lot size'), yes(/Lot Size\s*\|?\s*[\d,]+ Shares/i), yes(/Lot Size\s*\|?\s*[\d,]+ Shares/i), 'ipos.lotSize'),
  F('minInvestment', 'IPO details', 'Minimum investment', tile('Minimum investment'), yes(/Min\.? Investment\s*\|?\s*₹\s*\d/i), yes(/Min\.? Investment\s*\n?\s*₹\s*\d/i), 'ipos.minInvestment'),
  F('issueSize', 'IPO details', 'Issue size (rupees)', tile('Issue size'), yes(/Issue Size\s*\|?\s*₹\s*[\d,]/i), yes(/Issue Size\s*\|?\s*\n?\s*(Approx )?[\d,.]+ Cr/i), 'ipos.issueSize'),
  F('issueSizeShares', 'IPO details', 'Issue size in shares', has(/Issue size in shares|shares on offer\n\s*[\d,]|(^|\n)\s*Total offer shares \|[^\n]*\d[\d,]{3,}/i), yes(/[\d,]+ shares\b/i), yes(/[\d,]+ Equity Shares/i)),
  F('pricePerShare', 'IPO details', 'Price per share (valuation block)', has(/Price per share \|\s*(—\s*\|\s*)?\d/i), yes(/(Price Band|Issue Price)\s*\|?\s*₹\s*\d/i), yes(/Price Band\s*\|?\s*₹\s*\d/i)),
  F('marketCap', 'IPO details', 'Market cap', tile('Market cap'), yes(/Market Cap\s*\|?\s*₹\s*[\d,]/i), never, 'ipos.marketCap'),
  F('faceValue', 'Issue', 'Face value', tile('Face value'), yes(/Face Value\s*\|?\s*₹/i), yes(/Face Value\s*\|?\s*₹/i), 'ipos.faceValue'),
  F('saleType', 'Issue', 'Sale type', tile('Sale type'), yes(/Sale Type\s*\|?\s*\S/i), yes(/Sale Type\s*\|/i)),
  F('issueType', 'Issue', 'Issue type', tile('Issue type'), yes(/Bookbuilding|Fixed Price/i), yes(/Issue Type\s*\|/i), 'ipo_details.issueType'),
  F('employeeDiscount', 'Issue', 'Employee discount', tile('Employee discount'), yes(/Employee Discount\s*\|?\s*₹/i), never, 'ipo_details.employeeDiscount'),
  F('isin', 'Issue', 'ISIN', (t) => value(/ISIN:?\s*\n?\s*IN[A-Z0-9]{10}/.test(t)), yes(/ISIN\s*\|?\s*IN[A-Z0-9]{10}/), never, 'ipos.isin'),
  F('freshIssue', 'Size', 'Fresh issue', either(tile('Fresh issue'), has(/(^|\n)\s*Fresh issue shares \|[^\n]*\d[\d,]{3,}/i)), yes(/Fresh Issue[^\n]{0,40}[\d,]{4,} shares/i), yes(/Fresh Issue\s*\|\s*Approx/i), 'ipo_details.freshIssue'),
  F('offerForSale', 'Size', 'Offer for sale', either(tile('Offer for sale'), has(/(^|\n)\s*Offer for sale shares \|[^\n]*\d[\d,]{3,}/i)), yes(/Offer for Sale\s*\|?\s*[\d,]{4,} shares/i), yes(/Offer for Sale\s*\|\s*Approx/i), 'ipo_details.ofsIssue'),
  F('netOffer', 'Size', 'Net offer to public', has(/Net offer[^\n]*\n?\s*[\d,]{4,}/i), yes(/net offer (to the public )?is [\d,]{4,}/i)),
  F('marketMakerName', 'Size', 'Market maker', followed(/(?:^|\n)[ \t]*Market [Mm]aker(?:[ \t]*\n|(?=[A-Z]))/), yes(/Market Maker[^\n]{0,30}\n?\s*[A-Z][a-z]+/), never, 'ipo_details.marketMakerName'),
  F('sharesBefore', 'Size', 'Shares before the issue', has(/Shares? (outstanding )?before (the )?(issue|offer)/i), yes(/Share Holding Pre Issue\s*\|?\s*[\d,]{4,}/i), never, 'ipo_details.sharesPreIssue'),
  F('sharesAfter', 'Size', 'Shares after the issue', has(/Shares? (outstanding )?after (the )?(issue|offer)\s*\n?\s*\|?\s*([\d,]{4,}|about [\d.]+ (crore|lakh))/i), yes(/Share Holding Post Issue\s*\|?\s*[\d,]{4,}/i), never, 'ipo_details.sharesPostIssue'),
  F('openDate', 'Timetable', 'Open date', event('Opens'), yes(/IPO Opens/i), yes(/IPO Opens|IPO Open/i), 'ipos.openDate'),
  F('closeDate', 'Timetable', 'Close date', event('Closes'), yes(/IPO Closes/i), yes(/IPO Close/i), 'ipos.closeDate'),
  F('allotmentDate', 'Timetable', 'Allotment date', event('Allotment'), yes(/Allotment\s*\|?\s*(Mon|Tue|Wed|Thu|Fri|Sat|Sun),/), yes(/Basis of Allotment/i), 'ipos.allotmentDate'),
  F('refundDate', 'Timetable', 'Refund date', event('Refunds'), yes(/Refunds?\s*\|?\s*(Mon|Tue|Wed|Thu|Fri|Sat|Sun),/), yes(/Refunds\s*\n\s*\d/i), 'ipo_details.initiationOfRefundsDate'),
  F('creditDate', 'Timetable', 'Shares credited date', event('Shares credited'), yes(/Shares Credited\s*\|?\s*(Mon|Tue|Wed|Thu|Fri|Sat|Sun),/i), yes(/Demat Credit\s*\n\s*\d/i), 'ipo_details.creditOfSharesDate'),
  F('listingDate', 'Timetable', 'Listing date', event('Listing'), yes(/Listed on|Listing Date/i), yes(/Listing Date\s*\|/i), 'ipos.listingDate'),
  F('upiCutoff', 'Timetable', 'UPI cut-off time', tile('UPI mandate cut-off'), never, never, 'ipo_details.upiCutoffTime'),
  F('listingPrice', 'After listing', 'Listing price', tile('Listing Price'), yes(/Listing Day Trading Information/i), never, 'listingPrice'),
  F('lastPrice', 'After listing', 'Last price and range', tile('Last price'), yes(/IPO Stock Quote/i)),
  F('about', 'About', 'About the company', followed(/\n## Business Model[ \t]*\n/), yes(/## About /), yes(/## About Company/), 'ipos.companyDescription'),
  F('strengths', 'About', 'Competitive strengths', followed(/## (Company|Competitive) strengths[^\n]*\n(As stated[^\n]*\n)?/i), yes(/Competitive Strengths/i), yes(/## Strengths/), 'ipo_details.competitiveStrengths'),
  F('reservationPct', 'Reservation', 'Reservation by category (%)', has(/## Issue reservation|Share allocation across/i), yes(/## Issue Reservation/), yes(/## Issue Reservation/), 'reservation'),
  F('reservationShares', 'Reservation', 'Shares reserved per category', orBlankInFiling(has(/Shares Offered \| Max Allottees \|[\s\S]{0,600}?%\s*\|\s*\d[\d,]{2,}/i)), yes(/Investor Category \|/i), yes(/Investor Category \| Shares Offered/i), 'reservation'),
  F('maxAllottees', 'Reservation', 'Maximum allottees', orBlankInFiling(has(/%\s*\|\s*\d[\d,]*\s*\|\s*(?:sNII )?\d[\d,]*\*?(?:bNII \d[\d,]*\*?)?\s*\||Maximum (retail )?allottees\s*\n\s*\d/i)), yes(/Max Allottees[\s\S]{0,900}?%\s*\|\s*\d[\d,]*\s*\|/i), never),
  F('lotTable', 'Lot', 'Lot table', has(/Application \| Lots \| Shares/), yes(/Retail \(Min\)/i), yes(/Retail\) \(Min\)/i), 'ipos.lotSize'),
  F('anchorFigures', 'Anchor', 'Anchor date, shares, amount', tile('Anchor Portion'), yes(/Anchor Portion/i), never, 'anchor'),
  F('anchorList', 'Anchor', 'Anchor investor list', followed(/## Individual Investor Allocations[^\n]*\n/), never, yes(/## IPO Anchor Investors/), 'anchor'),
  F('sellingShareholders', 'Selling', 'Selling shareholders', followed(/## (Who is selling shares|Selling shareholders)[^\n]*\n/i), yes(/## Offer For Sale - Selling Shareholders/i), never, 'sellingShareholders'),
  F('subscriptionTimes', 'Subscription', 'Subscription (times)', has(/(^|\n)Total \| [\d,.]+x|## Subscription by category\s*\n\s*[\d,.]+x/), yes(/is subscribed [\d,.]+ times/i), yes(/Subscription\s*\n\s*[\d,.]+x/i), 'subscription'),
  F('subscriptionShares', 'Subscription', 'Shares offered and bid', has(/(^|\n)Total \| [\d,.]+x \| [\d,]{3,} \| [\d,]{3,}/), yes(/Shares bid for/i), never, 'subscription'),
  F('revenueLatest', 'Financials', 'Revenue from operations, latest full year', ownYear('Revenue from operations'), theirYear('Revenue'), theirYear('Revenue'), 'financials'),
  F('totalIncomeLatest', 'Financials', 'Total income, latest full year', ownYear('Total income'), theirYear('Total Income'), theirYear('Total Income'), 'financials'),
  F('ebitdaLatest', 'Financials', 'EBITDA, latest full year', ownYear('EBITDA'), theirYear('EBITDA'), theirYear('EBITDA'), 'financials'),
  F('patLatest', 'Financials', 'Profit after tax, latest full year', ownYear('Profit after tax'), theirYear('Profit After Tax'), theirYear('Profit After Tax'), 'financials'),
  F('netWorthLatest', 'Financials', 'Net worth, latest full year', ownYear('Net worth'), theirYear('NET Worth'), theirYear('NET Worth'), 'financials'),
  F('assetsLatest', 'Financials', 'Total assets, latest full year', ownYear('(Total )?assets'), theirYear('Assets'), theirYear('Assets'), 'financials'),
  F('reservesLatest', 'Financials', 'Reserves, latest full year', ownYear('Reserves'), theirYear('Reserves'), theirYear('Reserves'), 'financials'),
  F('borrowings', 'Financials', 'Borrowings, latest full year', ownYear('(Total )?borrowing'), theirYear('Total Borrowing'), theirYear('Total Borrowing'), 'financials'),
  F('epsBasic', 'Financials', 'EPS', (t) => value(/(^|\n)\s*(Basic )?EPS[^\n]*\|\s*-?[\d.]+|(^|\n)\s*EPS (after|before) the issue[^\n]*\n\s*₹\s*-?\d/i.test(t)), yes(/EPS \(₹\) \|\s*-?\d/i), yes(/Earning Per Share \(EPS\) \|\s*₹?-?\d/i), 'financial_data.eps'),
  F('roe', 'KPIs', 'Return on equity or net worth', (t) => value(/(^|\n)\s*(ROE|RoNW|Return on (equity|net worth))[^\n]*(\||\n)\s*-?\d[\d.]*%/i.test(t)), yes(/(ROE|RoNW) \|\s*-?\d/i), yes(/(ROE|RoNW)\)? \|\s*-?\d/i), 'financial_data.roe'),
  F('nav', 'KPIs', 'Net asset value per share', has(/Net asset value per share[^\n]*?\|\s*-?\d|(^|\n)\s*(Net asset value|NAV)\b[^\n|]{0,60}\n\s*₹?\s*\d/i), yes(/NAV \|\s*\d/), yes(/Net Asset Value \(NAV\) \|\s*₹?\d/i)),
  F('priceToBook', 'KPIs', 'Price to book', has(/(^|\n)\s*Price[- ]to[- ]Book( Value)?(,[^\n]*)?\s*\n\s*-?\d/i), yes(/P\/B \(x\) \|[^\n]*\d/i), never, 'financial_data.priceToBook'),
  F('pe', 'KPIs', 'P/E', has(/P\/E[^\n]{0,40}(\n|\|)\s*-?\d/i), yes(/P\/E \(x\) \|\s*-?\d/i), yes(/P\/E Ratio \|\s*-?\d/i), 'financial_data.peRatio'),
  F('objects', 'Objects', 'Objects of the issue', (t) => (/\nS\.No \| Description \| Amount/.test(t) ? value(true) : followed(/## Objects of the (issue|offer)[^\n]*\n/i)(t)), yes(/## IPO Objects of the Issue/i), yes(/## Objects of the Issue/i), 'ipos.objectives'),
  F('holdingBefore', 'Shareholding', 'Promoter holding before the issue', has(/(Promoter(?: Holding| and Promoter Group)?,? Pre[- ]Issue|Pre-issue|Pre-Offer|Before the issue)[^\n]{0,60}\n?[^\n]{0,20}\d+\.\d+%/i), yes(/Promoter and Promoter Group \|\s*\d/i), yes(/Promoter and Promoter Group \|\s*\d/i), 'promoterHolding'),
  F('holdingAfter', 'Shareholding', 'Promoter holding after the issue', has(/(Promoter(?: Holding| and Promoter Group)?,? Post[- ]Issue|Post-issue|Post-Offer|After the issue)[^\n]{0,60}\n?[^\n]{0,20}\d+\.\d+%/i), yes(/Promoter and Promoter Group \|\s*[\d.]+%\s*\|\s*\d/i), yes(/Promoter and Promoter Group \|\s*[\d.]+%\s*\|\s*\d/i), 'promoterHolding'),
  F('promoterNames', 'Shareholding', 'Promoter names', followed(/\nPromoters[ \t]*\n(Total shares held[^\n]*\n)?/), yes(/Company Promoters:/i), yes(/is the company's promoter/i), 'promoters'),
  F('peers', 'Peers', 'Recently listed in the same industry', followed(/## Recently listed[^\n]*\n/i), yes(/Recently Listed/i), never, 'peers'),
  F('registrar', 'Contacts', 'Registrar name', followed(/## Registrar (to the issue|contact)[ \t]*\n/), yes(/## IPO Registrar/), yes(/(^|\n)Registrar\s*\n/), 'ipos.registrar'),
  F('registrarContact', 'Contacts', 'Registrar phone or email', has(/## Registrar contact\s*\n[^\n]*\n\s*(Phone|Email|Website)/), yes(/## IPO Registrar\s*\n[^\n]*\n\s*[\d+]/), yes(/(^|\n)Registrar\s*\n[^\n]*\n\s*[\d+]/)),
  F('leadManagers', 'Contacts', 'Lead managers', followed(/Lead Managers(?: appointed[^\n]*\n|[ \t]*\n?)/), yes(/## IPO Lead Manager/), yes(/(^|\n)Lead Managers\s*\n/), 'ipos.leadManagers'),
  F('companyAddress', 'Contacts', 'Company address', tile('Address'), yes(/## Contact Details/), yes(/## Contact Details/), 'ipo_details.companyAddress'),
  F('companyWebsite', 'Contacts', 'Company website', tile('Website'), yes(/Visit Website/), yes(/Visit Website/)),
  F('riskFactors', 'Risks', 'Risk factors', has(/## Risk Factors \(\d/), never, yes(/## Risks/), 'riskFactors'),
];

// The last April-to-March year that has ended, allowing until July for its accounts to reach an offer document.
const latestFullYear = (today) => Number(today.slice(0, 4)) - (today.slice(5, 7) >= '07' ? 0 : 1);
const istToday = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

export function readSitePage(page, today = istToday()) {
  const fy = latestFullYear(today);
  const text = page.replace(NOTE, '$1');
  const got = Object.fromEntries(FIELDS.map((f) => [f.key, f.site(text, fy)]));
  got.saleType = { ...got.saleType, text: text.match(/(?:^|\n)\s*Sale type\s*\n\s*([^\n]+)/i)?.[1].trim() ?? null };
  return got;
}
export function readOtherSite(text, site, today = istToday()) {
  const fy = latestFullYear(today);
  return Object.fromEntries(FIELDS.map((f) => [f.key, f[site](text, fy)]));
}

const AFTER_LISTING = new Set(['listingPrice', 'lastPrice']);
const SUBSCRIPTION = new Set(['subscriptionTimes', 'subscriptionShares']);
const ANCHOR = new Set(['anchorFigures', 'anchorList']);
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** A reason proven by dates, the board or the offer's own make-up. Never a default: null when nothing proves it. */
export function notApplicable(key, { today, segment, status, openDate, listingDate, saleType }) {
  if (AFTER_LISTING.has(key) && status !== 'LISTED' && (!listingDate || listingDate > today)) return 'not listed yet';
  if (SUBSCRIPTION.has(key) && openDate && openDate > today) return 'bidding not open yet';
  // Anchor bidding is one working day before the open date; four calendar days covers a weekend plus a holiday.
  if (ANCHOR.has(key) && openDate && openDate > addDays(today, 4)) return 'anchor day not reached';
  if (key === 'marketMakerName' && segment === 'MAINBOARD') return 'mainboard issues have no market maker';
  if ((key === 'offerForSale' || key === 'sellingShareholders') && /^fresh (capital|issue)( only)?$/i.test(saleType ?? '')) return 'fresh issue only';
  if (key === 'freshIssue' && /^offer for sale( only)?$/i.test(saleType ?? '')) return 'offer for sale only';
  return null;
}

const PROVEN = new Set(['NOT_ANNOUNCED_YET', 'NOT_APPLICABLE', 'NOT_IN_FILING']);
// A field no page is able to print would be neither a pass nor a fail. None today.
export const NOT_MEASURABLE = new Set();
export const PASS = new Set(['value', 'not_applicable', 'valid_reason']);
export const CLASSES = ['value', 'not_applicable', 'valid_reason', 'not_measurable', 'fail_two_sites', 'fail_one_site', 'fail_no_proof'];

export function classify({ key, ours, na, cg, ipw, apiReason = null, unread = false }) {
  if (ours.value) return 'value';
  if (na) return 'not_applicable';
  if (NOT_MEASURABLE.has(key)) return 'not_measurable';
  if (cg && ipw) return 'fail_two_sites';
  if (cg || ipw) return 'fail_one_site';
  if (!unread && ANCHOR.has(key) && apiReason === 'NOT_APPLICABLE') return 'not_applicable';
  if (ours.proven) return 'valid_reason';
  return !unread && PROVEN.has(apiReason) ? 'valid_reason' : 'fail_no_proof';
}
