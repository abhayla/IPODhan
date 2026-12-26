// The anchor investor table as one IPO page shows it: does each percentage match what the column heading says,
// and do the shares add up to the anchor total? Read-only, on the page's own HTML.
export const ANCHOR_HEADING = '% of anchor portion';
const PERCENT_TOLERANCE = 0.05; // the letter prints two decimals

function payload(html) {
  const text = String(html).replace(/\\"/g, '"');
  const list = text.match(/"investorList":(\[.*?\])/);
  const number = (key) => {
    const m = text.match(new RegExp(`"${key}":"?([0-9.]+)"?[,}]`));
    return m ? Number(m[1]) : null;
  };
  return {
    list: list ? JSON.parse(list[1]) : [],
    total: number('totalSharesOffered'),
    count: number('anchorInvestorsCount'),
  };
}

/** Plain-language problems; an empty list means the table is consistent, or the page shows none. */
export function anchorListProblems(html) {
  const { list, total, count } = payload(html);
  if (!list.length || !String(html).includes('Individual Investor Allocations')) return [];
  const out = [];
  if (!String(html).includes(`${ANCHOR_HEADING}</th>`)) out.push(`the percentage column is not headed "${ANCHOR_HEADING}"`);
  if (!total) return [...out, 'the list is shown without an anchor share total'];
  const off = list.filter((r) => !(Math.abs(r.percentOfIssue - (r.shares / total) * 100) <= PERCENT_TOLERANCE));
  if (off.length) out.push(`${off.length} of ${list.length} percentages are not that investor's share of the anchor portion`);
  const sum = list.reduce((n, r) => n + r.shares, 0);
  const complete = count === null || list.length >= count;
  if (complete ? sum !== total : sum > total) out.push(`the listed shares add up to ${sum}, the anchor total is ${total}`);
  return out;
}
