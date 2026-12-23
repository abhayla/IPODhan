import { describe, expect, it } from 'vitest';
import { SEED_RANK_RULES } from './rank-rule-seed';
import { decideByOrder, orderPlanSources, orderRuleSet, rankOrderHoldEnabled, rankOrderMode, sourceTypeForWrite, type OrderClaim, type OrderContext } from './source-order';

// The four orders, word for word from the design log (D26 dates, D28 price/lot, D29 the rest), best first.
// "advert" and "RHP" are DRHP-source writes told apart by their document type.
const CLAIM: Record<string, [string, string | null]> = {
  NSE: ['NSE', null],
  BSE: ['BSE', null],
  advert: ['DRHP', 'PRICE_BAND_AD'],
  RHP: ['DRHP', 'RHP'],
  DRHP: ['DRHP', 'DRHP'],
  Chittorgarh: ['CHITTORGARH', null],
};
const ctxOf = (segment: 'MAINBOARD' | 'SME', exchange: 'NSE' | 'BSE'): OrderContext => ({
  segment,
  listingExchanges: segment === 'MAINBOARD' ? ['NSE', 'BSE'] : [exchange],
  designatedExchange: segment === 'MAINBOARD' ? exchange : null,
  bookBuilt: false,
});
const claim = (name: string): OrderClaim => ({ source: CLAIM[name][0], docType: CLAIM[name][1] });
const decide = (ctx: OrderContext, field: string, existing: string, incoming: string, holdExchangeAgainstDocument = false) =>
  decideByOrder({ snapshot: SEED_RANK_RULES, ctx, field, existing: claim(existing), incoming: claim(incoming), holdExchangeAgainstDocument });

const ORDERS: Array<[string, 'MAINBOARD' | 'SME', 'NSE' | 'BSE', string, string[]]> = [
  ['D26 NSE mainboard dates', 'MAINBOARD', 'NSE', 'openDate', ['NSE', 'BSE', 'advert', 'RHP', 'Chittorgarh']],
  ['D26 BSE mainboard dates', 'MAINBOARD', 'BSE', 'closeDate', ['BSE', 'NSE', 'advert', 'RHP', 'Chittorgarh']],
  ['D28 NSE mainboard price', 'MAINBOARD', 'NSE', 'priceRangeMin', ['NSE', 'BSE', 'advert', 'RHP', 'Chittorgarh']],
  ['D28 BSE mainboard lot', 'MAINBOARD', 'BSE', 'lotSize', ['BSE', 'NSE', 'advert', 'RHP', 'Chittorgarh']],
  ['D29 NSE mainboard other', 'MAINBOARD', 'NSE', 'faceValue', ['NSE', 'BSE', 'advert', 'RHP', 'DRHP', 'Chittorgarh']],
  ['D29 BSE mainboard other', 'MAINBOARD', 'BSE', 'registrar', ['BSE', 'NSE', 'advert', 'RHP', 'DRHP', 'Chittorgarh']],
  ['D28 NSE SME price', 'SME', 'NSE', 'priceRangeMax', ['NSE', 'advert', 'RHP', 'Chittorgarh']],
  ['D29 BSE SME other', 'SME', 'BSE', 'leadManagers', ['BSE', 'advert', 'RHP', 'DRHP', 'Chittorgarh']],
  // D63: a field with no earlier decision follows the same pattern by its group.
  ['D63 unlisted field, BSE mainboard', 'MAINBOARD', 'BSE', 'revenueFy2024', ['BSE', 'NSE', 'advert', 'RHP', 'DRHP', 'Chittorgarh']],
];

describe("Abhay's source order (D26-D30, D63)", () => {
  it.each(ORDERS)('%s', (_name, segment, exchange, field, order) => {
    const ctx = ctxOf(segment, exchange);
    for (let better = 0; better < order.length - 1; better++) {
      for (let worse = better + 1; worse < order.length; worse++) {
        expect(decide(ctx, field, order[worse], order[better])?.winner, `${order[better]} over ${order[worse]}`).toBe('INCOMING');
        expect(decide(ctx, field, order[better], order[worse])?.winner, `${order[worse]} under ${order[better]}`).toBe('EXISTING');
      }
    }
  });

  it('D27: the designated exchange picks the order for a dual-listed mainboard IPO', () => {
    expect(orderRuleSet(ctxOf('MAINBOARD', 'BSE'))).toEqual({ key: 'BSE_MAINBOARD', designatedMissing: false });
  });

  it('a dual-listed mainboard IPO with no designated exchange uses the NSE mainboard order and is flagged', () => {
    const ctx: OrderContext = { segment: 'MAINBOARD', listingExchanges: ['BSE', 'NSE'], designatedExchange: null, bookBuilt: true };
    expect(orderRuleSet(ctx)).toEqual({ key: 'NSE_MAINBOARD', designatedMissing: true });
    expect(decide(ctx, 'openDate', 'BSE', 'NSE')?.winner).toBe('INCOMING');
  });

  it('a single-venue mainboard IPO uses that exchange and is not flagged', () => {
    const ctx: OrderContext = { segment: 'MAINBOARD', listingExchanges: ['BSE'], designatedExchange: null, bookBuilt: false };
    expect(orderRuleSet(ctx)).toEqual({ key: 'BSE_MAINBOARD', designatedMissing: false });
  });

  it('an exchange that does not list the IPO is not a source', () => {
    expect(decide(ctxOf('SME', 'NSE'), 'openDate', 'Chittorgarh', 'BSE')?.winner).toBe('EXISTING');
  });

  it('D30: for a book-built IPO the final prospectus beats an exchange on the size group only', () => {
    const ctx = { ...ctxOf('MAINBOARD', 'NSE'), bookBuilt: true };
    const prospectus: OrderClaim = { source: 'DRHP', docType: 'PROSPECTUS' };
    const run = (field: string) =>
      decideByOrder({ snapshot: SEED_RANK_RULES, ctx, field, existing: { source: 'NSE' }, incoming: prospectus, holdExchangeAgainstDocument: false });
    expect(run('issueSize')?.winner).toBe('INCOMING');
    expect(run('openDate')?.winner).toBe('EXISTING');
  });

  // Sagar Defence, production 23 Dec 2026: page Rs 3,409 cr, BSE reading Rs 1,901 cr (shares x floor, less anchor).
  it.each(['NSE', 'BSE'])('%s never wins the issue size: the exchanges print none', (source) => {
    expect(decide(ctxOf('MAINBOARD', 'BSE'), 'issueSize', 'Chittorgarh', source)?.winner).not.toBe('INCOMING');
    expect(decide(ctxOf('MAINBOARD', 'BSE'), 'issueSize', source, 'Chittorgarh')?.winner).toBe('INCOMING');
  });

  it('a prospectus ranks with the RHP outside the size group, so it beats Chittorgarh', () => {
    const run = decideByOrder({
      snapshot: SEED_RANK_RULES, ctx: ctxOf('MAINBOARD', 'NSE'), field: 'faceValue',
      existing: { source: 'CHITTORGARH' }, incoming: { source: 'DRHP', docType: 'PROSPECTUS' }, holdExchangeAgainstDocument: false,
    });
    expect(run?.winner).toBe('INCOMING');
  });

  it('leaves status, identity, ADMIN and equal-rank pairs to the existing rules', () => {
    const ctx = ctxOf('MAINBOARD', 'NSE');
    expect(decide(ctx, 'status', 'Chittorgarh', 'NSE')).toBeNull();
    expect(decide(ctx, 'companyName', 'Chittorgarh', 'NSE')).toBeNull();
    expect(decide(ctx, 'openDate', 'NSE', 'NSE')).toBeNull();
    expect(decideByOrder({ snapshot: SEED_RANK_RULES, ctx, field: 'openDate', existing: { source: 'ADMIN' }, incoming: { source: 'NSE' }, holdExchangeAgainstDocument: false })).toBeNull();
    expect(orderRuleSet({ ...ctx, segment: null })).toBeNull();
  });

  describe('hold: an exchange value that disagrees with the offer document (separately switchable)', () => {
    const ctx = ctxOf('MAINBOARD', 'BSE');
    it.each(['priceRangeMin', 'priceRangeMax', 'lotSize', 'faceValue'])('%s is held against an RHP value', (field) => {
      expect(decide(ctx, field, 'RHP', 'BSE', true)?.winner).toBe('HELD');
      expect(decide(ctx, field, 'RHP', 'NSE', true)?.winner).toBe('HELD');
    });
    // W1: whichever arrives first, the filed document's figure is the one shown while the two disagree.
    it.each(['priceRangeMin', 'lotSize', 'faceValue'])('%s: a filed document that arrives after the exchange takes the field back', (field) => {
      expect(decide(ctx, field, 'BSE', 'RHP', true)?.winner).toBe('INCOMING');
      expect(decideByOrder({ snapshot: SEED_RANK_RULES, ctx, field, existing: { source: 'NSE' }, incoming: { source: 'DRHP', docType: 'CORRIGENDUM' }, holdExchangeAgainstDocument: true })?.winner).toBe('INCOMING');
      expect(decide(ctx, field, 'BSE', 'RHP', false)?.winner).toBe('EXISTING');
    });
    // Measured 23 Dec 2026: every exchange-against-advert disagreement was the advert misread (Paptech face 1,
    // Travelstack band 66 for 166), so the advert holds nothing in either order.
    it.each(['priceRangeMin', 'faceValue'])('%s: the price band advert holds nothing', (field) => {
      expect(decide(ctx, field, 'advert', 'BSE', true)?.winner).toBe('INCOMING');
      expect(decide(ctx, field, 'BSE', 'advert', true)?.winner).toBe('EXISTING');
    });
    // W5: a stored document whose type was never recorded is not demoted below a website, and it holds.
    it('treats a document of unknown type as the offer document', () => {
      const unknown = { source: 'DRHP', docType: null };
      const run = (incoming: string) =>
        decideByOrder({ snapshot: SEED_RANK_RULES, ctx, field: 'priceRangeMin', existing: unknown, incoming: { source: incoming }, holdExchangeAgainstDocument: true });
      expect(run('BSE')?.winner).toBe('HELD');
      expect(run('CHITTORGARH')?.winner).toBe('EXISTING');
      expect(sourceTypeForWrite('DRHP', null)).toBe('RHP');
    });
    // Row E-rank-order-hold-advert (review 20261223-R-PR2048-2 W1): RHP, then the advert, then BSE. The advert now
    // holds the field, but the RHP on file still disagrees with the exchange, so the exchange may not be shown.
    it.each(['priceRangeMin', 'lotSize', 'faceValue'])('%s stays held when an advert was read after the RHP and the RHP still disagrees', (field) => {
      for (const existing of ['advert', 'DRHP']) {
        const run = decideByOrder({ snapshot: SEED_RANK_RULES, ctx, field, existing: claim(existing), incoming: claim('BSE'), holdExchangeAgainstDocument: true, filedDocumentDisagrees: true });
        expect(run?.winner, existing).toBe('HELD');
      }
    });
    it('a filed document that agrees with the exchange releases it, and the switch still turns the hold off', () => {
      const run = (filedDocumentDisagrees: boolean, holdExchangeAgainstDocument: boolean) =>
        decideByOrder({ snapshot: SEED_RANK_RULES, ctx, field: 'faceValue', existing: claim('advert'), incoming: claim('BSE'), holdExchangeAgainstDocument, filedDocumentDisagrees })?.winner;
      expect(run(false, true)).toBe('INCOMING');
      expect(run(true, false)).toBe('INCOMING');
    });
    it('is off when the hold switch is off', () => {
      expect(decide(ctx, 'priceRangeMin', 'RHP', 'BSE', false)?.winner).toBe('INCOMING');
    });
    it('does not hold dates, a Chittorgarh value or a DRHP value', () => {
      expect(decide(ctx, 'openDate', 'RHP', 'BSE', true)?.winner).toBe('INCOMING');
      expect(decide(ctx, 'lotSize', 'Chittorgarh', 'BSE', true)?.winner).toBe('INCOMING');
      expect(decide(ctx, 'registrar', 'RHP', 'BSE', true)?.winner).toBe('INCOMING');
      expect(decide(ctx, 'lotSize', 'DRHP', 'BSE', true)?.winner).toBe('INCOMING');
    });
    it("never compares a band with the prospectus, whose price is the final price", () => {
      const run = decideByOrder({ snapshot: SEED_RANK_RULES, ctx, field: 'priceRangeMin', existing: { source: 'DRHP', docType: 'PROSPECTUS' }, incoming: { source: 'BSE' }, holdExchangeAgainstDocument: true });
      expect(run?.winner).toBe('INCOMING');
    });
  });

  it('maps a write to its source type by document type', () => {
    expect(sourceTypeForWrite('DRHP', 'PRICE_BAND_AD')).toBe('ADVERT');
    expect(sourceTypeForWrite('DRHP', 'CORRIGENDUM')).toBe('CORRIGENDUM');
    expect(sourceTypeForWrite('DRHP', 'DRHP')).toBe('DRHP');
    expect(sourceTypeForWrite('API_FALLBACK', null)).toBeNull();
  });
});

// The dry run of 23 Dec 2026 on production (write-path/source-order-dryrun-2026-12-23.md): every issue size the
// order would have changed, as [IPO, source shown today, source the dry run put in its place]. 41 of them replaced
// the issue size with shares offered x floor price.
const DRY_RUN_ISSUE_SIZE: Array<[string, string, string]> = [
  ['conceptia-technologies', 'CHITTORGARH', 'NSE'],
  ['transline-technologies', 'CHITTORGARH', 'NSE'],
  ['sagar-defence-engineering', 'CHITTORGARH', 'BSE'],
  ['krishna-buildspace', 'CHITTORGARH', 'BSE'],
  ['supreet-chemicals', 'CHITTORGARH', 'NSE'],
  ['ecofuel-systems-india', 'CHITTORGARH', 'NSE'],
  ['neptune-holidays', 'CHITTORGARH', 'BSE'],
  ['harit-industries', 'CHITTORGARH', 'NSE'],
  ['apar-advertisers', 'CHITTORGARH', 'BSE'],
  ['svatantra-microfin', 'CHITTORGARH', 'BSE'],
  ['sillverton-industries', 'CHITTORGARH', 'BSE'],
  ['carlsberg-india', 'CHITTORGARH', 'NSE'],
  ['ujin-pharma', 'CHITTORGARH', 'BSE'],
  ['hotel-polo-towers', 'CHITTORGARH', 'BSE'],
  ['appl-containers', 'CHITTORGARH', 'BSE'],
  ['anjali-labtech', 'CHITTORGARH', 'NSE'],
  ['paptech-corp-ltd', 'CHITTORGARH', 'BSE'],
  ['alps-digital-devices-ltd', 'CHITTORGARH', 'NSE'],
  ['dasra-healthcare-ltd', 'CHITTORGARH', 'NSE'],
  ['govindah-nutrition-ltd', 'CHITTORGARH', 'BSE'],
  ['atomberg-technologies-ltd', 'CHITTORGARH', 'BSE'],
  ['lalbaba-engineering-ltd', 'CHITTORGARH', 'BSE'],
  ['oravel-stays-ltd', 'CHITTORGARH', 'BSE'],
  ['social-worth-technologies-ltd', 'DRHP', 'BSE'],
  ['aditya-creative-ornaments-ltd', 'CHITTORGARH', 'NSE'],
  ['mother-agri-food-ltd', 'CHITTORGARH', 'BSE'],
  ['milestone-gears-ltd', 'CHITTORGARH', 'BSE'],
  ['mehta-hitech-industries-ltd', 'CHITTORGARH', 'BSE'],
  ['yogiraj-powertech-ltd', 'CHITTORGARH', 'PROSPECTUS'],
  ['cloud-interiors-ltd', 'CHITTORGARH', 'BSE'],
  ['shreyas-fabtech-ltd', 'CHITTORGARH', 'NSE'],
  ['gujarat-victory-forgings-ltd', 'CHITTORGARH', 'BSE'],
  ['integris-medtech-ltd', 'DRHP', 'BSE'],
  ['tmc-transformers-india-ltd', 'CHITTORGARH', 'BSE'],
  ['travelstack-tech-ltd', 'CHITTORGARH', 'BSE'],
  ['encube-ethicals-ltd', 'CHITTORGARH', 'BSE'],
  ['vishwas-refoils-and-consumer-ltd', 'CHITTORGARH', 'BSE'],
  ['swara-baby-products-ltd', 'CHITTORGARH', 'BSE'],
  ['matangi-rubber-ltd', 'CHITTORGARH', 'BSE'],
  ['monomark-engineering-india-ltd', 'CHITTORGARH', 'NSE'],
  ['a-j-packaging-ltd', 'CHITTORGARH', 'NSE'],
  ['foodlink-f-and-b-holdings-india-ltd', 'CHITTORGARH', 'BSE'],
  ['shree-siddhivinayak-greentech-industries-ltd', 'CHITTORGARH', 'NSE'],
  ['mahanadi-coalfields-ltd', 'CHITTORGARH', 'BSE'],
  ['watrana-rentals-ltd', 'CHITTORGARH', 'NSE'],
];

describe('dry run of 23 Dec 2026: no exchange figure replaces an issue size', () => {
  it.each(DRY_RUN_ISSUE_SIZE.filter(([, , incoming]) => incoming !== 'PROSPECTUS'))('%s keeps the %s figure', (_ipo, shown, incoming) => {
    const existing: OrderClaim = shown === 'DRHP' ? { source: 'DRHP', docType: 'RHP' } : { source: shown };
    const ctx = ctxOf('MAINBOARD', incoming as 'NSE' | 'BSE');
    const verdict = decideByOrder({ snapshot: SEED_RANK_RULES, ctx, field: 'issueSize', existing, incoming: { source: incoming }, holdExchangeAgainstDocument: true });
    expect(verdict?.winner).not.toBe('INCOMING');
  });

  it('Integris face value: BSE says 10, the RHP says 1, so the document value is held', () => {
    expect(decide(ctxOf('MAINBOARD', 'BSE'), 'faceValue', 'RHP', 'BSE', true)?.winner).toBe('HELD');
  });
});

describe('the field plan asks sources in the same order', () => {
  const run = (exchange: 'NSE' | 'BSE', field: string, sources: string[]) => orderPlanSources(SEED_RANK_RULES, ctxOf('MAINBOARD', exchange), field, sources);
  it("puts the IPO's own exchange first", () => {
    expect(run('BSE', 'leadManagers', ['DOC', 'NSE', 'BSE'])).toEqual(['BSE', 'NSE', 'DOC']);
    expect(run('NSE', 'lot_size', ['DOC', 'BSE', 'NSE'])).toEqual(['NSE', 'BSE', 'DOC']);
  });
  it('leaves status alone and never drops a source', () => {
    expect(run('BSE', 'status', ['NSE', 'BSE'])).toEqual(['NSE', 'BSE']);
    expect(run('BSE', 'issueSize', ['DOC', 'CHITTORGARH'])).toEqual(['DOC', 'CHITTORGARH']);
  });
});

describe('the switches', () => {
  it('are off unless said, and the hold is on unless switched off', () => {
    expect(rankOrderMode({})).toBe('off');
    expect(rankOrderMode({ ENABLE_RANK_TABLE_ORDER: 'true' })).toBe('off');
    expect(rankOrderMode({ ENABLE_RANK_TABLE_ORDER: 'report' })).toBe('report');
    expect(rankOrderMode({ ENABLE_RANK_TABLE_ORDER: 'ON' })).toBe('on');
    expect(rankOrderHoldEnabled({})).toBe(true);
    expect(rankOrderHoldEnabled({ ENABLE_RANK_ORDER_DOCUMENT_HOLD: 'false' })).toBe(false);
  });
});
