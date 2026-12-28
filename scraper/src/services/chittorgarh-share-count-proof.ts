/**
 * D108: the filing prints [●] (or no count) for the offer's share counts and Chittorgarh prints figures. The
 * page's figures are written only when they prove each other and tie to something outside the page; otherwise
 * the count stays blank. One pure decision; the fill plan asks it.
 *
 * Every check must hold: no prospectus and no unchecked corrigendum on file; the filing prints the page's
 * pre-issue count; before + fresh = after and fresh + sold = total, exactly; the filing prints no other number
 * for any of them; and the total is the one an exchange offers (it excludes the anchor portion, some also the
 * market maker) or, while no exchange gives one, is within one lot, at the upper price, of the filing's rupee size.
 */
import type { CgIssueStructure } from '../scrapers/chittorgarh-detail-issue-structure.js';
import type { DotsContext } from './chittorgarh-dots-reservation.js';
import { filingShareCounts, offerSentenceCounts, type FilingPages } from './chittorgarh-filing-proof.js';

export type ShareCountProof = { columns: ReadonlyMap<string, number> } | { refused: string };

export function proveShareCounts(
  page: CgIssueStructure,
  context: DotsContext,
  pages: FilingPages,
  filedSizeRupees: readonly number[]
): ShareCountProof {
  if (pages.length === 0) return { refused: 'no filing text is stored' };
  if (context.finalProspectus) return { refused: 'a prospectus is on file, which prints the counts' };
  if (context.uncheckedCorrigendum) return { refused: 'a corrigendum is on file and not checked' };

  const { sharesPreIssue: before, sharesPostIssue: after, totalShares: total } = page;
  const fresh = page.freshShares ?? 0;
  const sold = page.ofsShares ?? 0;
  if (!before || !after || !total) return { refused: 'the page does not print shares before, after and in the issue' };
  if (before + fresh !== after) return { refused: `${before} before plus ${fresh} fresh is not the ${after} after` };
  if (fresh + sold !== total) return { refused: `${fresh} fresh plus ${sold} sold is not the issue's ${total}` };

  const counts = { sharesPreIssue: before, sharesPostIssue: after, totalSharesAtCap: total, freshSharesAtCap: fresh, ofsShares: sold };
  for (const [field, count] of Object.entries(counts) as Array<[keyof typeof counts, number]>) {
    const other = [...filingShareCounts(pages, field), ...offerSentenceCounts(pages, field)].find((n) => n !== count);
    if (other !== undefined) return { refused: `the filing prints ${other} for ${field}, the page ${count}` };
  }
  if (!filingShareCounts(pages, 'sharesPreIssue').length) return { refused: 'the filing prints no pre-issue count' };

  const anchor = page.reservation.find((r) => r.category === 'ANCHOR')?.shares ?? 0;
  const marketMaker = page.marketMakerShares ?? 0;
  // An exchange's own total, once there is one, decides alone: the rupee size never overrules it.
  if (context.exchangeOffered !== null) {
    if (![total, total - anchor, total - anchor - marketMaker].includes(context.exchangeOffered)) {
      return { refused: `an exchange offers ${context.exchangeOffered}, not the page's ${total}` };
    }
  } else {
    const { priceCap, lotSize } = context;
    const sized =
      !!priceCap && !!lotSize && filedSizeRupees.length > 0 &&
      filedSizeRupees.every((rupees) => Math.abs(total * priceCap - rupees) <= lotSize * priceCap);
    if (!sized) return { refused: `the total ${total} is neither offered on an exchange nor the filing's issue size` };
  }

  const columns = new Map<string, number>([['totalSharesAtCap', total], ['sharesPostIssue', after]]);
  if (fresh > 0) columns.set('freshSharesAtCap', fresh);
  if (sold > 0) columns.set('ofsShares', sold);
  return { columns };
}
