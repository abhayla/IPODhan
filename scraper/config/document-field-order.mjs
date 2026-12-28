// #1364 (spec §1 "Document type order inside rank 1", OD-30, OD-129): the ONE comparator that decides
// which of two offer documents writes an `ipos` field at consolidation. Plain ESM beside
// listing-sentence-precedence.mjs and plan-supersession-rule.mjs, whose tables it reuses: there is no
// second copy of any order.
//
// Spec §1: price-dependent fields  PRICE_BAND_AD / CORRIGENDUM > RHP > PROSPECTUS > DRHP;
//          final post-issue facts  PROSPECTUS > CORRIGENDUM > PRICE_BAND_AD > RHP > DRHP;
//          "an older draft can never overwrite a final advertisement".
// OD-30:   within one document type the later FILING date wins.
// OD-154 (owner, 2026-10-01, PR #1418): a document field is price-dependent when the field manifest ranks
// PRICE_BAND_AD for it; EVERY other document field follows the final post-issue order. There is no third,
// undecided order.
import { PRECEDENCE, FINAL_FILING_ORDER } from './plan-supersession-rule.mjs';
import { LISTING_SENTENCE_ORDER } from './listing-sentence-precedence.mjs';

const OFFER_DOCUMENT_TYPES = Object.freeze(['PROSPECTUS', 'CORRIGENDUM', 'PRICE_BAND_AD', 'RHP', 'DRHP']);

/** Higher number decides. The ad and a corrigendum carry the final band and rank equal. */
export const PRICE_DEPENDENT_ORDER = Object.freeze({ PRICE_BAND_AD: 4, CORRIGENDUM: 4, RHP: 3, PROSPECTUS: 2, DRHP: 1 });

/** Higher number decides. The §2.5 PRECEDENCE table (document-precedence.json) restricted to offer documents. */
export const FINAL_POST_ISSUE_ORDER = Object.freeze(Object.fromEntries(OFFER_DOCUMENT_TYPES.map((t) => [t, PRECEDENCE[t]])));

export { FINAL_FILING_ORDER };

const TABLES = Object.freeze({
  PRICE: PRICE_DEPENDENT_ORDER,
  POST_ISSUE: FINAL_POST_ISSUE_ORDER,
  LISTING: LISTING_SENTENCE_ORDER,
  FINAL_FILING: FINAL_FILING_ORDER,
});

function day(v) {
  if (v == null || v === '') return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString().slice(0, 10);
  const s = String(v).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

/** OD-30 between two documents of equal rank: true / false by filing date, null when not ordered. */
function byFilingDate(stored, incoming) {
  const fs = day(stored.filingDate);
  const fi = day(incoming.filingDate);
  if (!fs || !fi) return { outranks: null, reason: 'equal rank and a filing date is unknown (OD-30 cannot order): newest write' };
  if (fs === fi) return { outranks: null, reason: `equal rank, same filing date ${fs}: newest write` };
  return fi > fs
    ? { outranks: true, reason: `${incoming.docType} filed ${fi} is later than ${stored.docType} filed ${fs} (OD-30)` }
    : { outranks: false, reason: `${incoming.docType} filed ${fi} is not later than ${stored.docType} filed ${fs} (OD-30)` };
}

function inTable(table, stored, incoming) {
  const rs = table[stored.docType];
  const ri = table[incoming.docType];
  if (rs === undefined || ri === undefined) return { outranks: null, reason: `not ordered by this field's order (${stored.docType} / ${incoming.docType})` };
  if (rs === ri) return byFilingDate(stored, incoming);
  return ri > rs
    ? { outranks: true, reason: `${incoming.docType} outranks ${stored.docType}` }
    : { outranks: false, reason: `${stored.docType} outranks ${incoming.docType}` };
}

/** OD-375: ids of third-party hosted copies. A row's URL never changes, so once a copy, always a copy. */
const thirdPartyCopies = new Set();
export function noteThirdPartyCopy(documentId) {
  if (documentId) thirdPartyCopies.add(documentId);
}
export function isThirdPartyCopy(ref) {
  return Boolean(ref?.documentId) && thirdPartyCopies.has(ref.documentId);
}
/** The official documents that replace a copy of a final offer document. A draft does not. */
const REPLACES_A_COPY = Object.freeze(['PROSPECTUS', 'CORRIGENDUM', 'PRICE_BAND_AD', 'RHP']);

/**
 * stored / incoming: { docType, documentId?, filingDate? }. order: 'PRICE' | 'POST_ISSUE' | 'LISTING' | 'FINAL_FILING'. Returns { outranks: true | false | null, reason }: true writes the incoming value, false
 * keeps the stored one, null means the documents cannot be told apart (an unknown type, the same
 * document re-read, equal rank without both filing dates) and the caller keeps its newest-write rule.
 */
export function compareDocumentsForField(stored, incoming, order) {
  if (!stored?.docType || !incoming?.docType) return { outranks: null, reason: 'document type unknown on one side' };
  if (stored.documentId && stored.documentId === incoming.documentId) return { outranks: null, reason: 'the same document read again' };
  const table = TABLES[order];
  if (!table) return { outranks: null, reason: `unknown order ${order}` };
  const storedIsCopy = isThirdPartyCopy(stored);
  if (storedIsCopy !== isThirdPartyCopy(incoming)) {
    const official = storedIsCopy ? incoming : stored;
    if (REPLACES_A_COPY.includes(official.docType)) {
      return storedIsCopy
        ? { outranks: true, reason: `official ${official.docType} replaces a third-party copy (OD-375)` }
        : { outranks: false, reason: `official ${official.docType} is kept over a third-party copy (OD-375)` };
    }
  }
  return inTable(table, stored, incoming);
}
