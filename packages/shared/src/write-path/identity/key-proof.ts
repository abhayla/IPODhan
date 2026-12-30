// OD-248 / OD-249: the proof for a doubtful claim. Two official readings (exchange page, offer-document cover)
// must agree; when they disagree a third reading decides two against one; otherwise hold. Pure, shadow only.
import { sameCinCompany } from '../../utils/cin';
import { nameSimilarity } from './link-score';

export interface ProofReading { name?: string | null; isin?: string | null; cin?: string | null; scripCode?: string | null }

export type KeyProof =
  | { verdict: 'BIND'; keys: { isin: string | null; cin: string | null; scripCode: string | null }; odd: 'exchange' | 'cover' | null }
  | { verdict: 'HOLD'; reason: 'EXCHANGE_MISSING' | 'COVER_MISSING' | 'NO_MAJORITY' };

/** A proof needs near-exact names; the 70% linking ticket is not proof. */
const SAME_NAME = 0.97;
const up = (v: string | null | undefined) => (v ? v.trim().toUpperCase() : null);
const names = (claim: string, r: ProofReading) => !!r.name && nameSimilarity(claim, r.name) >= SAME_NAME;
/** 3.1: a listing-letter or industry-code change is the same company. */
const sameCin = (a: string, b: string) => up(a) === up(b) || sameCinCompany(a, b);
const conflicts = (a: ProofReading, b: ProofReading) =>
  (!!a.isin && !!b.isin && up(a.isin) !== up(b.isin)) || (!!a.cin && !!b.cin && !sameCin(a.cin, b.cin));

export function proveKeys(claimName: string, exchange: ProofReading | null, cover: ProofReading | null, third: ProofReading | null): KeyProof {
  if (!exchange?.name) return { verdict: 'HOLD', reason: 'EXCHANGE_MISSING' };
  if (!cover?.name) return { verdict: 'HOLD', reason: 'COVER_MISSING' };
  const exchangeOk = names(claimName, exchange), coverOk = names(claimName, cover);
  if (exchangeOk && coverOk && !conflicts(exchange, cover) && !(third && conflicts(exchange, third))) {
    return { verdict: 'BIND', odd: null, keys: { isin: up(exchange.isin) ?? up(cover.isin), cin: up(cover.cin) ?? up(exchange.cin), scripCode: exchange.scripCode ?? null } };
  }
  const thirdAgrees = (r: ProofReading) => !!third && !conflicts(r, third) && (!!(third.isin && r.isin) || !!(third.cin && r.cin) || (!!third.name && nameSimilarity(third.name, r.name) >= SAME_NAME));
  const forExchange = exchangeOk && thirdAgrees(exchange), forCover = coverOk && thirdAgrees(cover);
  if (forExchange === forCover) return { verdict: 'HOLD', reason: 'NO_MAJORITY' };
  const win = forExchange ? exchange : cover;
  return { verdict: 'BIND', odd: forExchange ? 'cover' : 'exchange', keys: { isin: up(win.isin), cin: up(win.cin), scripCode: win.scripCode ?? null } };
}
