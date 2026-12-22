/**
 * W-set of row E-rank-order-before-on: the 64 stored values the dry run of 23 Dec 2026 said the owner's order would
 * change, run through the live decision with the switch on. 0 may end up wrong. One named exception: Monomark's
 * face value, where the price band advert was misread (710 for 10) and no exchange states one; it belongs to
 * "Refuse bad document fields, not whole documents".
 */
import { describe, expect, it } from 'vitest';
import { SEED_RANK_RULES, exchangeHasNoValue, rankUnderOrder, orderRuleSet, type OrderContext } from '@ipodhan/shared/write-path';
import { judgeByOwnersOrder } from '../../../src/services/rank-order-live.js';
import dryRun from '../../fixtures/source-order/dry-run-2026-12-23.json';

type Claim = { source: string; value: string | null };
type Row = { ipo: string; field: string; shown: Claim | null; proposed: Claim; right: string };

const KNOWN_WRONG = 'monomark-engineering-india-ltd.faceValue';
/** The dry run names documents by their type; a live write names them DRHP plus the type. */
const asWrite = (source: string) =>
  source === 'PRICE_BAND_AD' ? { source: 'DRHP', docType: 'PRICE_BAND_AD' } : source === 'DRHP' ? { source: 'DRHP', docType: 'RHP' } : { source, docType: null };
/**
 * The stored document type of the two face values that matter, read from production field_sources on 23 Dec 2026
 * (provenance-readings run 51177073261): Paptech's 1 came from the price band advert; Integris' ipos.faceValue
 * row records no type.
 */
const STORED_DOC_TYPE: Record<string, string | null> = { 'paptech-corp-ltd': 'PRICE_BAND_AD', 'integris-medtech-ltd': null };
const shownWrite = (r: Row) =>
  r.field === 'faceValue' && r.ipo in STORED_DOC_TYPE ? { source: 'DRHP', docType: STORED_DOC_TYPE[r.ipo] } : asWrite(r.shown!.source);
const ctxOf = (r: Row): OrderContext => {
  const exchange = r.proposed.source === 'NSE' ? 'NSE' : 'BSE';
  return { segment: 'MAINBOARD', listingExchanges: ['NSE', 'BSE'], designatedExchange: exchange, bookBuilt: true };
};

async function shownAfter(r: Row, first: ReturnType<typeof asWrite>, firstValue: string | null, second: ReturnType<typeof asWrite>, secondValue: string | null) {
  if (exchangeHasNoValue(r.field, second.source)) return firstValue;
  const judged = await judgeByOwnersOrder(
    { ipoId: r.ipo, fieldName: r.field, existingSource: first.source, existingDocType: first.docType, incomingSource: second.source, incomingDocType: second.docType },
    { loadRules: async () => SEED_RANK_RULES, loadContext: async () => ctxOf(r) },
    { ENABLE_RANK_TABLE_ORDER: 'on' },
  );
  if (!('verdict' in judged)) throw new Error('no verdict');
  return judged.verdict?.winner === 'INCOMING' ? secondValue : firstValue;
}

const rows = dryRun.rows as Row[];

describe('the 64 changes of the dry run', () => {
  it('covers all 64', () => expect(rows).toHaveLength(64));

  it('ends with 0 wrong values, apart from the one named exception', async () => {
    const wrong: string[] = [];
    for (const r of rows) {
      let value: string | null;
      if (!r.shown) {
        // A blank is filled: the proposed source must be one the order lets set this field.
        const ctx = ctxOf(r);
        const claim = asWrite(r.proposed.source);
        value = rankUnderOrder(SEED_RANK_RULES, ctx, orderRuleSet(ctx)!.key, r.field, claim) === null ? null : r.proposed.value;
      } else {
        value = await shownAfter(r, shownWrite(r), r.shown.value, asWrite(r.proposed.source), r.proposed.value);
      }
      if (value !== r.right) wrong.push(`${r.ipo}.${r.field}`);
    }
    expect(wrong).toEqual([KNOWN_WRONG]);
  });

  // W1: Paptech comes out the same when BSE was stored first and its advert arrives after it.
  it('Paptech face value does not depend on arrival order', async () => {
    const r = rows.find((x) => x.ipo === 'paptech-corp-ltd' && x.field === 'faceValue')!;
    expect(await shownAfter(r, asWrite(r.proposed.source), r.proposed.value, shownWrite(r), r.shown!.value)).toBe('10');
  });
});
