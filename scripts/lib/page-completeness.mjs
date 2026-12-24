// Module 3 pass mark (design log D99 to D101): every field on a current IPO page shows a value, or is blank for a
// proven reason AND no other site shows a value. Pure functions only; the CLI is scripts/audit-page-completeness.mjs.
// Other sites are read by named labels and only yield "has a value / has none": nothing from them is stored.

const BLANK_WORDS = ['To be declared', 'Not available yet', 'Date awaited', 'Not available', 'Awaited', 'N/A', 'TBA', '₹N/A', '-', '–', '—', ''];
const isBlank = (v) => BLANK_WORDS.includes(String(v ?? '').trim()) || /^\[●\]$/.test(String(v ?? '').trim());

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

// "Label\nvalue" tile. A blank word under the label is returned as the reason the page gives.
const tile = (label) => (t) => {
  const m = t.match(new RegExp(`(?:^|\\n)\\s*${label}\\s*\\n\\s*([^\\n]*)`, 'i'));
  if (!m) return value(false);
  const v = m[1].trim();
  return isBlank(v) ? { value: false, words: v || null } : value(true);
};
const has = (re) => (t) => value(re.test(t));
// Timetable entries render as "AllotmentWed 16 Dec".
const event = (label) => (t) => {
  if (new RegExp(`${label}\\s*(Mon|Tue|Wed|Thu|Fri|Sat|Sun) \\d`).test(t)) return value(true);
  const m = t.match(new RegExp(`${label}\\s*(Date awaited|To be declared|Not available yet)`));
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
const ownYear = (metric) => (t) => value(periodCell(t, /^\s*Metric \|/, /^FY2026$/, new RegExp(`^\\s*${metric}`, 'i')));
const theirYear = (metric) => (t) => periodCell(t, /Period Ended \|/i, /31 Mar 2026/i, new RegExp(`^\\s*${metric}`, 'i'));
const yes = (re) => (t) => re.test(t);
const never = () => false;

// [key, block, label, ours, chittorgarh, ipowatch, apiReasonKey]
const F = (key, block, label, site, cg = never, ipowatch = never, reasonKey = null) => ({ key, block, label, site, cg, ipowatch, reasonKey });

export const FIELDS = [
  F('priceBand', 'IPO details', 'Price band or issue price', (t) => (tile('Price band')(t).value ? value(true) : tile('Issue price')(t)), yes(/(Price Band|Issue Price)\s*\|?\s*₹\s*\d/i), yes(/Price Band\s*\|?\s*₹\s*\d/i), 'ipos.priceRangeMax'),
  F('lotSize', 'IPO details', 'Lot size', tile('Lot size'), yes(/Lot Size\s*\|?\s*[\d,]+ Shares/i), yes(/Lot Size\s*\|?\s*[\d,]+ Shares/i), 'ipos.lotSize'),
  F('minInvestment', 'IPO details', 'Minimum investment', tile('Minimum investment'), yes(/Min\.? Investment\s*\|?\s*₹\s*\d/i), yes(/Min\.? Investment\s*\n?\s*₹\s*\d/i)),
  F('issueSize', 'IPO details', 'Issue size (rupees)', tile('Issue size'), yes(/Issue Size\s*\|?\s*₹\s*[\d,]/i), yes(/Issue Size\s*\|?\s*\n?\s*(Approx )?[\d,.]+ Cr/i), 'ipos.issueSize'),
  F('issueSizeShares', 'IPO details', 'Issue size in shares', has(/Issue size in shares|shares on offer\n\s*[\d,]/i), yes(/[\d,]+ shares\b/i), yes(/[\d,]+ Equity Shares/i), 'ipo_details.issueSizeShares'),
  F('marketCap', 'IPO details', 'Market cap', tile('Market cap'), yes(/Market Cap\s*\|?\s*₹\s*[\d,]/i), never, 'financial_data.marketCap'),
  F('faceValue', 'Issue', 'Face value', tile('Face value'), yes(/Face Value\s*\|?\s*₹/i), yes(/Face Value\s*\|?\s*₹/i), 'ipos.faceValue'),
  F('saleType', 'Issue', 'Sale type', tile('Sale type'), yes(/Sale Type\s*\|?\s*\S/i), yes(/Sale Type\s*\|/i)),
  F('issueType', 'Issue', 'Issue type', tile('Issue type'), yes(/Bookbuilding|Fixed Price/i), yes(/Issue Type\s*\|/i), 'ipo_details.issueType'),
  F('employeeDiscount', 'Issue', 'Employee discount', tile('Employee discount'), yes(/Employee Discount\s*\|?\s*₹/i), never, 'ipo_details.employeeDiscount'),
  F('isin', 'Issue', 'ISIN', (t) => value(/ISIN:?\s*\n?\s*IN[A-Z0-9]{10}/.test(t)), yes(/ISIN\s*\|?\s*IN[A-Z0-9]{10}/), never, 'ipos.isin'),
  F('freshIssue', 'Size', 'Fresh issue', tile('Fresh issue'), yes(/Fresh Issue[^\n]{0,40}[\d,]{4,} shares/i), yes(/Fresh Issue\s*\|\s*Approx/i), 'ipo_details.freshIssue'),
  F('offerForSale', 'Size', 'Offer for sale', tile('Offer for sale'), yes(/Offer for Sale\s*\|?\s*[\d,]{4,} shares/i), yes(/Offer for Sale\s*\|\s*Approx/i), 'ipo_details.ofsIssue'),
  F('netOffer', 'Size', 'Net offer to public', has(/Net offer[^\n]*\n?\s*[\d,]{4,}/i), yes(/net offer (to the public )?is [\d,]{4,}/i)),
  F('marketMakerName', 'Size', 'Market maker', has(/Market maker[^\n]*\n\s*[A-Z]/), yes(/Market Maker[^\n]{0,30}\n?\s*[A-Z][a-z]+/), never, 'ipo_details.marketMakerName'),
  F('sharesBefore', 'Size', 'Shares before the issue', has(/Shares? (outstanding )?before (the )?(issue|offer)/i), yes(/Share Holding Pre Issue\s*\|?\s*[\d,]{4,}/i), never, 'ipo_details.sharesPreIssue'),
  F('sharesAfter', 'Size', 'Shares after the issue', has(/Shares? (outstanding )?after (the )?(issue|offer)\s*\n?\s*\|?\s*[\d,]{4,}/i), yes(/Share Holding Post Issue\s*\|?\s*[\d,]{4,}/i), never, 'ipo_details.sharesPostIssue'),
  F('openDate', 'Timetable', 'Open date', event('Opens'), yes(/IPO Opens/i), yes(/IPO Opens|IPO Open/i), 'ipos.openDate'),
  F('closeDate', 'Timetable', 'Close date', event('Closes'), yes(/IPO Closes/i), yes(/IPO Close/i), 'ipos.closeDate'),
  F('allotmentDate', 'Timetable', 'Allotment date', event('Allotment'), yes(/Allotment\s*\|?\s*(Mon|Tue|Wed|Thu|Fri|Sat|Sun),/), yes(/Basis of Allotment/i), 'ipos.allotmentDate'),
  F('refundDate', 'Timetable', 'Refund date', event('Refunds'), yes(/Refunds?\s*\|?\s*(Mon|Tue|Wed|Thu|Fri|Sat|Sun),/), yes(/Refunds\s*\n\s*\d/i), 'ipo_details.initiationOfRefundsDate'),
  F('creditDate', 'Timetable', 'Shares credited date', event('Shares credited'), yes(/Shares Credited\s*\|?\s*(Mon|Tue|Wed|Thu|Fri|Sat|Sun),/i), yes(/Demat Credit\s*\n\s*\d/i), 'ipo_details.creditOfSharesDate'),
  F('listingDate', 'Timetable', 'Listing date', event('Listing'), yes(/Listed on|Listing Date/i), yes(/Listing Date\s*\|/i), 'ipos.listingDate'),
  F('upiCutoff', 'Timetable', 'UPI cut-off time', tile('UPI mandate cut-off'), never, never, 'ipo_details.upiCutoffTime'),
  F('listingPrice', 'After listing', 'Listing price', tile('Listing Price'), yes(/Listing Day Trading Information/i)),
  F('lastPrice', 'After listing', 'Last price and range', tile('Last price'), yes(/IPO Stock Quote/i)),
  F('about', 'About', 'About the company', has(/## About (the company|[A-Z])/), yes(/## About /), yes(/## About Company/)),
  F('strengths', 'About', 'Competitive strengths', has(/Competitive strengths/i), yes(/Competitive Strengths/i), yes(/## Strengths/)),
  F('reservationPct', 'Reservation', 'Reservation by category (%)', has(/## Issue reservation|Share allocation across/i), yes(/## Issue Reservation/), yes(/## Issue Reservation/)),
  F('reservationShares', 'Reservation', 'Shares reserved per category', has(/Shares reserved|Category \| Shares/i), yes(/Investor Category \|/i), yes(/Investor Category \| Shares Offered/i), 'ipo_details.qibSharesOffered'),
  F('maxAllottees', 'Reservation', 'Maximum allottees', has(/Maximum (retail )?allottees/i), yes(/Max Allottees[\s\S]{0,900}?%\s*\|\s*\d[\d,]*\s*\|/i), never, 'ipo_details.retailMaxAllottees'),
  F('lotTable', 'Lot', 'Lot table', has(/Application \| Lots \| Shares/), yes(/Retail \(Min\)/i), yes(/Retail\) \(Min\)/i)),
  F('anchorFigures', 'Anchor', 'Anchor date, shares, amount', tile('Anchor Portion'), yes(/Anchor Portion/i), never, 'anchor'),
  F('anchorList', 'Anchor', 'Anchor investor list', has(/## Individual Investor Allocations/), never, yes(/## IPO Anchor Investors/), 'anchor'),
  F('sellingShareholders', 'Selling', 'Selling shareholders', has(/## Selling shareholders/i), yes(/## Offer For Sale - Selling Shareholders/i), never, 'sellingShareholders'),
  F('subscriptionTimes', 'Subscription', 'Subscription (times)', has(/(^|\n)Total \| [\d,.]+x|## Subscription by category\s*\n\s*[\d,.]+x/), yes(/is subscribed [\d,.]+ times/i), yes(/Subscription\s*\n\s*[\d,.]+x/i), 'subscription'),
  F('subscriptionShares', 'Subscription', 'Shares offered and bid', has(/(^|\n)Total \| [\d,.]+x \| [\d,]{3,} \| [\d,]{3,}/), yes(/Shares bid for/i), never, 'subscription'),
  F('revenueLatest', 'Financials', 'Revenue from operations, FY2026', ownYear('Revenue from operations'), theirYear('Revenue'), theirYear('Revenue')),
  F('totalIncomeLatest', 'Financials', 'Total income, FY2026', ownYear('Total income'), theirYear('Total Income'), theirYear('Total Income')),
  F('ebitdaLatest', 'Financials', 'EBITDA, FY2026', ownYear('EBITDA'), theirYear('EBITDA'), theirYear('EBITDA')),
  F('patLatest', 'Financials', 'Profit after tax, FY2026', ownYear('Profit after tax'), theirYear('Profit After Tax'), theirYear('Profit After Tax')),
  F('netWorthLatest', 'Financials', 'Net worth, FY2026', ownYear('Net worth'), theirYear('NET Worth'), theirYear('NET Worth')),
  F('assetsLatest', 'Financials', 'Total assets, FY2026', ownYear('(Total )?assets'), theirYear('Assets'), theirYear('Assets')),
  F('reservesLatest', 'Financials', 'Reserves, FY2026', ownYear('Reserves'), theirYear('Reserves'), theirYear('Reserves')),
  F('borrowings', 'Financials', 'Borrowings, FY2026', ownYear('(Total )?borrowing'), theirYear('Total Borrowing'), theirYear('Total Borrowing')),
  F('epsBasic', 'Financials', 'EPS', (t) => value(/(^|\n)\s*(Basic )?EPS[^\n]*\|\s*-?[\d.]+/i.test(t)), yes(/EPS \(₹\) \|\s*-?\d/i), yes(/Earning Per Share \(EPS\) \|\s*₹?-?\d/i), 'financial_data.eps'),
  F('roe', 'KPIs', 'Return on equity or net worth', (t) => value(/(^|\n)\s*(ROE|RoNW)[^\n]*(\||\n)\s*-?\d[\d.]*%/i.test(t)), yes(/(ROE|RoNW) \|\s*-?\d/i), yes(/(ROE|RoNW)\)? \|\s*-?\d/i), 'financial_data.roe'),
  F('nav', 'KPIs', 'Net asset value per share', has(/(Net asset value|\bNAV\b)[^\n]{0,30}\n\s*₹?\s*\d/i), yes(/NAV \|\s*\d/), yes(/Net Asset Value \(NAV\) \|\s*₹?\d/i), 'financial_data.nav'),
  F('priceToBook', 'KPIs', 'Price to book', tile('Price-to-Book Value'), yes(/P\/B \(x\) \|[^\n]*\d/i), never, 'financial_data.priceToBook'),
  F('pe', 'KPIs', 'P/E', has(/P\/E[^\n]{0,40}(\n|\|)\s*-?\d/i), yes(/P\/E \(x\) \|\s*-?\d/i), yes(/P\/E Ratio \|\s*-?\d/i), 'financial_data.peRatio'),
  F('objects', 'Objects', 'Objects of the issue', has(/## Objects of the (issue|offer)/i), yes(/## IPO Objects of the Issue/i), yes(/## Objects of the Issue/i), 'objects'),
  F('holdingBefore', 'Shareholding', 'Promoter holding before the issue', has(/(Promoter Holding Pre Issue|Pre-issue|Pre-Offer|Before the issue)[^\n]{0,60}\n?[^\n]{0,20}\d+\.\d+%/i), yes(/Promoter and Promoter Group \|\s*\d/i), yes(/Promoter and Promoter Group \|\s*\d/i), 'financial_data.promoterHoldingPre'),
  F('holdingAfter', 'Shareholding', 'Promoter holding after the issue', has(/(Promoter Holding Post Issue|Post-issue|Post-Offer|After the issue)[^\n]{0,60}\n?[^\n]{0,20}\d+\.\d+%/i), yes(/Promoter and Promoter Group \|\s*[\d.]+%\s*\|\s*\d/i), yes(/Promoter and Promoter Group \|\s*[\d.]+%\s*\|\s*\d/i), 'financial_data.promoterHoldingPost'),
  F('promoterNames', 'Shareholding', 'Promoter names', has(/\nPromoters\s*\n(Total shares held[^\n]*\n)?\s*[A-Z]/), yes(/Company Promoters:/i), yes(/is the company's promoter/i)),
  F('peers', 'Peers', 'Recently listed in the same industry', has(/## Recently listed/i), yes(/Recently Listed/i), never, 'peers'),
  F('registrar', 'Contacts', 'Registrar name', has(/## Registrar to the issue\s*\n(?!\s*To be declared)\s*\S/), yes(/## IPO Registrar/), yes(/(^|\n)Registrar\s*\n/), 'ipos.registrar'),
  F('registrarContact', 'Contacts', 'Registrar phone or email', has(/## Registrar contact\s*\n[^\n]*\n\s*(Phone|Email|Website)/), yes(/## IPO Registrar\s*\n[^\n]*\n\s*[\d+]/), yes(/(^|\n)Registrar\s*\n[^\n]*\n\s*[\d+]/)),
  F('leadManagers', 'Contacts', 'Lead managers', has(/Lead Managers?(?: appointed|\s*(?=[A-Z]))/), yes(/## IPO Lead Manager/), yes(/(^|\n)Lead Managers\s*\n/), 'ipos.leadManagers'),
  F('companyAddress', 'Contacts', 'Company address', tile('Address'), yes(/## Contact Details/), yes(/## Contact Details/), 'ipo_details.companyAddress'),
  F('companyWebsite', 'Contacts', 'Company website', tile('Website'), yes(/Visit Website/), yes(/Visit Website/), 'ipos.companyWebsite'),
  F('riskFactors', 'Risks', 'Risk factors', has(/## Risk Factors \(\d/), never, yes(/## Risks/)),
];

export function readSitePage(text) {
  return Object.fromEntries(FIELDS.map((f) => [f.key, f.site(text)]));
}
export function readOtherSite(text, site) {
  return Object.fromEntries(FIELDS.map((f) => [f.key, f[site](text)]));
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
  if ((key === 'offerForSale' || key === 'sellingShareholders') && /^fresh (capital|issue)$/i.test(saleType ?? '')) return 'fresh issue only';
  if (key === 'freshIssue' && /^offer for sale( only)?$/i.test(saleType ?? '')) return 'offer for sale only';
  return null;
}

const PROVEN = new Set(['NOT_ANNOUNCED_YET', 'NOT_APPLICABLE', 'NOT_IN_FILING']);
export const PASS = new Set(['value', 'not_applicable', 'valid_reason']);
export const CLASSES = ['value', 'not_applicable', 'valid_reason', 'fail_two_sites', 'fail_one_site', 'fail_no_proof'];

export function classify({ ours, na, cg, ipw, apiReason = null }) {
  if (ours.value) return 'value';
  if (na) return 'not_applicable';
  if (cg && ipw) return 'fail_two_sites';
  if (cg || ipw) return 'fail_one_site';
  return PROVEN.has(apiReason) ? 'valid_reason' : 'fail_no_proof';
}
