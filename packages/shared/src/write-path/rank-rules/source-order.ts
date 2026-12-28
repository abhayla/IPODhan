import { newField } from '../new-field-registry';
import type { SourceType } from '../source-row';
import { chooseRuleSet, fieldGroupOf, rankOf } from './rank-rule-lookup';
import type { RankRulesSnapshot, RuleSetKey } from './rank-rule-types';

// The one function behind "which source wins" under the owner's four orders (D26-D30, D63). The merge step, the
// field-by-field walk, the document writer and the daily check all ask it. It reads nothing and writes nothing.

export interface OrderContext {
  segment: 'MAINBOARD' | 'SME' | null;
  listingExchanges: readonly string[] | null;
  /** D27: ipo_details.designated_exchange, printed in the RHP. */
  designatedExchange: string | null;
  bookBuilt: boolean;
}

/** A value as the live writers name it: every document writes `DRHP`, told apart by its document type. */
export interface OrderClaim {
  source: string;
  docType?: string | null;
}

export type OrderWinner = 'INCOMING' | 'EXISTING' | 'HELD';
export interface OrderVerdict {
  winner: OrderWinner;
  ruleSet: RuleSetKey;
  designatedMissing: boolean;
}

// Status stays with the date-based updater (coordinator ruling, 23 Dec 2026). The others say which IPO this is, or
// are merged as sets, so no source order picks one of them.
const NOT_ORDERED = new Set(['status', 'listing_exchanges', 'segment', 'offering_type', 'company_name', 'slug']);

// The exchanges print no issue size. What their readers hold is shares offered x the floor price. A rights issue has
// one fixed price, so there the same product is the issue size.
const EXCHANGE_HAS_NO_VALUE = new Set(['issue_size', 'issue_size_shares']);

// While an exchange and the filed offer document disagree on the band, lot or face value, the document's figure is
// shown, whichever arrived first (BSE states face value 10 for Integris, whose RHP says 1).
// The issue size needs no hold: an exchange never wins it (above).
const HELD_FIELDS = new Set(['price_range_min', 'price_range_max', 'price_min', 'price_max', 'lot_size', 'face_value']);
// The prospectus states the final price, not the band, so it holds nothing. Nor does the price band advert: it is
// read by OCR, and every exchange-against-advert disagreement measured on 23 Dec 2026 was the advert misread
// (Paptech face value 1 for 10, Travelstack band 66 for 166).
const HOLDING_DOCUMENTS = new Set<SourceType>(['RHP', 'CORRIGENDUM', 'ADDENDUM']);
export const HOLDING_DOCUMENT_TYPES = ['RHP', 'CORRIGENDUM', 'ADDENDUM'] as const;

/** True when a filed offer document can hold an exchange value off this field. */
export const isHeldField = (field: string): boolean => HELD_FIELDS.has(toSnake(field));

/** True for a value the source does not print at all: it may not win, or fill a blank. */
export function exchangeHasNoValue(field: string, source: string, offeringType?: string | null): boolean {
  return (source === 'NSE' || source === 'BSE') && offeringType !== 'RIGHTS' && EXCHANGE_HAS_NO_VALUE.has(toSnake(field));
}

const toSnake = (f: string) => f.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

const DOC_TYPES: Record<string, SourceType> = {
  DRHP: 'DRHP',
  RHP: 'RHP',
  PRICE_BAND_AD: 'ADVERT',
  CORRIGENDUM: 'CORRIGENDUM',
  ADDENDUM: 'ADDENDUM',
  PROSPECTUS: 'PROSPECTUS',
  ANCHOR_REPORT: 'ANCHOR_REPORT',
};

/** null = a source no order ranks (retired fetchers, registrar, fallback). */
export function sourceTypeForWrite(source: string, docType?: string | null): SourceType | null {
  if (source === 'NSE' || source === 'BSE' || source === 'CHITTORGARH' || source === 'ADMIN') return source;
  // A document whose type was never recorded ranks and holds as the offer document: it is never demoted below a
  // website on a guess.
  if (source === 'DRHP') return (docType && DOC_TYPES[docType]) || 'RHP';
  return null;
}

const exchangeCode = (v: string | null | undefined): 'NSE' | 'BSE' | null => (v === 'NSE' || v === 'BSE' ? v : null);

/** D27, D21. null = the board is unknown, so the existing rules decide. */
export function orderRuleSet(ctx: OrderContext): { key: RuleSetKey; designatedMissing: boolean } | null {
  const listed = (ctx.listingExchanges ?? []).filter((e) => e === 'NSE' || e === 'BSE') as ('NSE' | 'BSE')[];
  const venue = listed.length === 1 ? listed[0] : null;
  const designated = ctx.segment === 'MAINBOARD' ? exchangeCode(ctx.designatedExchange) : null;
  // Coordinator ruling 23 Dec 2026: with no designated exchange, a mainboard IPO not listed on exactly one
  // exchange uses the NSE mainboard order and is flagged.
  const designatedMissing = ctx.segment === 'MAINBOARD' && !designated && !venue;
  const choice = chooseRuleSet({
    board: ctx.segment,
    designatedExchange: designated,
    venue: venue ?? (ctx.segment === 'MAINBOARD' ? 'NSE' : null),
  });
  return choice.ok ? { key: choice.key, designatedMissing } : null;
}

/** 0 is best; null = this source cannot set this field for this IPO. */
export function rankUnderOrder(
  snapshot: RankRulesSnapshot,
  ctx: OrderContext,
  key: RuleSetKey,
  field: string,
  claim: OrderClaim,
): number | null {
  const name = toSnake(field);
  let type = sourceTypeForWrite(claim.source, claim.docType);
  if (!type) return null;
  if (type === 'NSE' || type === 'BSE') {
    if (EXCHANGE_HAS_NO_VALUE.has(name)) return null;
    // D22, OD-64: an exchange that does not list the IPO is not a source.
    const listed = ctx.listingExchanges;
    if (listed?.length && !listed.includes(type)) return null;
  }
  // D63: a field with no rank group of its own follows the pattern of the other fields (D29).
  const ranked = fieldGroupOf(name) ? name : 'face_value';
  const bookBuilt = ctx.bookBuilt;
  // Outside the D30 size exception the final prospectus ranks with the RHP it completes.
  if (type === 'PROSPECTUS' && !(bookBuilt && fieldGroupOf(ranked) === 'size')) type = 'RHP';
  if (type === 'DRHP' && newField(name)?.sources.includes('DRHP') === false) return null;
  const rank = rankOf(snapshot, key, ranked, type, { bookBuilt });
  // D202: the price band advert is an offer document. The SME date rows name only the RHP, so it ranks with it there.
  return rank === null && type === 'ADVERT' ? rankOf(snapshot, key, ranked, 'RHP', { bookBuilt }) : rank;
}

export function isOrderedField(field: string): boolean {
  return !NOT_ORDERED.has(toSnake(field));
}

/**
 * What the owner's order says about a disagreement between the stored value and a new one. null = the order has
 * nothing to say (not an ordered field, an admin value, board unknown, or both rank the same), so the existing
 * rules decide.
 */
export function decideByOrder(input: {
  snapshot: RankRulesSnapshot;
  ctx: OrderContext;
  field: string;
  existing: OrderClaim;
  incoming: OrderClaim;
  holdExchangeAgainstDocument: boolean;
  /** A filed offer document on record states another figure than the incoming one, whoever owns the stored value. */
  filedDocumentDisagrees?: boolean;
}): OrderVerdict | null {
  const { snapshot, ctx, field, existing, incoming } = input;
  if (!isOrderedField(field) || existing.source === 'ADMIN' || incoming.source === 'ADMIN') return null;
  const set = orderRuleSet(ctx);
  if (!set) return null;
  const before = rankUnderOrder(snapshot, ctx, set.key, field, existing);
  const after = rankUnderOrder(snapshot, ctx, set.key, field, incoming);
  if (before === after) return null;
  const verdict = (winner: OrderWinner): OrderVerdict => ({ winner, ruleSet: set.key, designatedMissing: set.designatedMissing });

  const holds = input.holdExchangeAgainstDocument && HELD_FIELDS.has(toSnake(field));
  const isExchange = (c: OrderClaim) => c.source === 'NSE' || c.source === 'BSE';
  const isHoldingDocument = (c: OrderClaim) => {
    const type = sourceTypeForWrite(c.source, c.docType);
    return type !== null && HOLDING_DOCUMENTS.has(type);
  };
  // The document arrived after the exchange: it takes the field back. Its type must be recorded to overwrite.
  if (holds && isExchange(existing) && incoming.docType && isHoldingDocument(incoming) && after !== null) return verdict('INCOMING');
  if (after === null || (before !== null && before < after)) return verdict('EXISTING');
  // A later advert may own the field while the filed document on record still disagrees with the exchange.
  const documentStands = isHoldingDocument(existing) || (existing.source === 'DRHP' && input.filedDocumentDisagrees === true);
  return verdict(holds && isExchange(incoming) && documentStands ? 'HELD' : 'INCOMING');
}

export type RankOrderMode = 'off' | 'report' | 'on';

/** ENABLE_RANK_TABLE_ORDER: off (default) | report (decide both ways, write the old answer) | on. */
export function rankOrderMode(env: Record<string, string | undefined> = process.env): RankOrderMode {
  const v = env.ENABLE_RANK_TABLE_ORDER?.trim().toLowerCase();
  return v === 'on' || v === 'report' ? v : 'off';
}

/** The document hold has its own switch so it can be refused without giving up the order. */
export function rankOrderHoldEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.ENABLE_RANK_ORDER_DOCUMENT_HOLD?.trim().toLowerCase() !== 'false';
}

/**
 * The same order for the sources a field plan asks (manifest codes). Never adds or drops one: a source the order
 * does not rank for this field keeps its place after the ranked ones.
 */
export function orderPlanSources(snapshot: RankRulesSnapshot, ctx: OrderContext, field: string, sources: readonly string[]): string[] {
  const set = isOrderedField(field) ? orderRuleSet(ctx) : null;
  if (!set) return [...sources];
  const rank = (code: string) =>
    rankUnderOrder(snapshot, ctx, set.key, field, code === 'DOC' ? { source: 'DRHP', docType: 'RHP' } : { source: code }) ?? Number.MAX_SAFE_INTEGER;
  return [...sources].sort((a, b) => rank(a) - rank(b));
}
