// The daily check of the owner's source order (D26-D30, D63): does any stored NSE or BSE reading that outranks the
// shown source state a different value? Tiers come from the table write_path_rank_rules, the same rows the live
// decider loads. The rule-set and field-group choice repeats packages/shared/src/write-path/rank-rules/source-order.ts
// (plain node cannot import it); scraper/tests/unit/scripts/source-order-check.test.ts holds the two together.

const DATE = ['open_date', 'close_date', 'allotment_date', 'listing_date', 'initiation_of_refunds_date', 'credit_of_shares_date'];
const PRICE = ['price_range_min', 'price_range_max', 'lot_size', 'lot_multiple', 'min_investment', 'cut_off_price'];
const SIZE = ['issue_size', 'fresh_issue', 'ofs_issue'];
const NOT_ORDERED = ['status', 'listing_exchanges', 'segment', 'offering_type', 'company_name', 'slug'];
const DOC_TYPES = { DRHP: 'DRHP', RHP: 'RHP', PRICE_BAND_AD: 'ADVERT', CORRIGENDUM: 'CORRIGENDUM', ADDENDUM: 'ADDENDUM', PROSPECTUS: 'RHP' };

export const toSnake = (field) => field.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const groupOf = (name) => (DATE.includes(name) ? 'date' : PRICE.includes(name) ? 'price' : SIZE.includes(name) ? 'size' : name.startsWith('anchor_') ? 'anchor' : 'other');

export function ruleSetFor({ segment, listingExchanges, designatedExchange }) {
  const listed = (listingExchanges ?? []).filter((e) => e === 'NSE' || e === 'BSE');
  const venue = listed.length === 1 ? listed[0] : null;
  if (segment === 'SME') return { key: venue ? `${venue}_SME` : 'SME_ANY_VENUE', designatedMissing: false };
  if (segment !== 'MAINBOARD') return null;
  const designated = designatedExchange === 'NSE' || designatedExchange === 'BSE' ? designatedExchange : null;
  return { key: `${designated ?? venue ?? 'NSE'}_MAINBOARD`, designatedMissing: !designated && !venue };
}

const same = (a, b) => {
  const norm = (v) => {
    const s = String(v ?? '').trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
    return s !== '' && Number.isFinite(Number(s)) ? String(Number(s)) : s.toLowerCase();
  };
  return norm(a) === norm(b);
};

/** rows: rank-rule rows {ruleSet, fieldGroup, tiers}. fields: one per shown value, with its stored exchange readings. */
export function findSourceOrderExceptions(ruleRows, fields) {
  const tiersOf = new Map(ruleRows.map((r) => [`${r.ruleSet}.${r.fieldGroup}`, r.tiers]));
  const exceptions = [];
  const designatedMissing = new Set();
  for (const f of fields) {
    const name = toSnake(f.field);
    const set = ruleSetFor(f);
    if (!set || NOT_ORDERED.includes(name) || f.shownSource === 'ADMIN' || f.shownValue == null) continue;
    if (set.designatedMissing) designatedMissing.add(f.slug);
    const tiers = tiersOf.get(`${set.key}.${groupOf(name)}`);
    if (!tiers) continue;
    // An exchange that does not list the IPO is no source for it (D22, OD-64).
    const notListed = (source) => (source === 'NSE' || source === 'BSE') && f.listingExchanges?.length > 0 && !f.listingExchanges.includes(source);
    const rank = (source) => {
      const i = notListed(source) ? -1 : tiers.findIndex((t) => t.includes(source));
      return i === -1 ? Infinity : i;
    };
    const shownType = f.shownSource === 'DRHP' ? (DOC_TYPES[f.shownDocType] ?? 'DRHP') : f.shownSource;
    let best = null;
    for (const r of f.readings ?? []) {
      if ((r.source !== 'NSE' && r.source !== 'BSE') || r.value == null || r.value === '') continue;
      // The exchanges print no issue size (their figure is shares offered x floor price).
      if (name === 'issue_size') continue;
      if (rank(r.source) < rank(best?.source ?? shownType)) best = r;
    }
    if (best && !same(best.value, f.shownValue)) {
      exceptions.push({ slug: f.slug, field: f.field, shownSource: shownType, shownValue: f.shownValue, winner: best.source, winnerValue: best.value });
    }
  }
  return { exceptions, designatedMissing: [...designatedMissing].sort() };
}
