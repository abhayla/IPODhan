// OD-251 (CONDITIONAL, replay only): a price-band advert page prints several advertisers. A block counts as this
// IPO's own only when CIN, name (70%+) and price band ALL agree; any doubt is "not this IPO". No reader uses this.
import { nameSimilarity } from './link-score';

export interface AdvertBlock { cin: string; name: string | null; priceMin: number | null; priceMax: number | null }
export interface AdvertOwner { cin: string | null; name: string; priceMin: number | null; priceMax: number | null }

/** Exact, a PTC/PLC class change, or exactly one differing character (one OCR digit). */
export function advertCinMatches(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  const x = a.toUpperCase(), y = b.toUpperCase();
  if (x.length !== 21 || y.length !== 21) return false;
  const strip = (c: string) => c.slice(0, 12) + c.slice(15);
  if (strip(x) === strip(y) && ['PTC', 'PLC'].includes(x.slice(12, 15)) && ['PTC', 'PLC'].includes(y.slice(12, 15))) return true;
  return [...x].filter((ch, i) => ch !== y[i]).length <= 1;
}

const CIN_GLOBAL = /\b[LU]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6}\b/g;
const COMPANY_LINE = /([A-Z][A-Z0-9&().,'\- ]{3,80}\b(?:LIMITED|LTD\.?))\b/g;
// The rupee sign survives text layers and OCR as many different characters (a CJK glyph, "#", "R", "`"), so any
// short run of non-digits may stand before each price.
const BAND = /price\s*band[^0-9]{0,30}?([0-9][0-9,]*(?:\.\d+)?)\s*(?:\/-)?\s*(?:per[^0-9]{0,60}?)?(?:\bto\b|-|–)[^0-9]{0,8}?([0-9][0-9,]*(?:\.\d+)?)/i;
const num = (s: string) => Number(s.replace(/,/g, ''));

/** The first price band printed in the text; null when none is read. */
export function readPriceBand(text: string): { priceMin: number; priceMax: number } | null {
  const band = BAND.exec(text);
  return band ? { priceMin: num(band[1]), priceMax: num(band[2]) } : null;
}

/** One block per printed CIN: the text from the midpoint before it to the midpoint after it. */
export function cutAdvertBlocks(text: string): AdvertBlock[] {
  const hits = [...text.matchAll(CIN_GLOBAL)];
  return hits.map((m, i) => {
    const prev = i === 0 ? 0 : Math.floor((hits[i - 1].index! + m.index!) / 2);
    const next = i === hits.length - 1 ? text.length : Math.floor((m.index! + hits[i + 1].index!) / 2);
    const block = text.slice(prev, next);
    const lines = [...text.slice(prev, m.index!).matchAll(COMPANY_LINE)];
    const band = readPriceBand(block);
    return {
      cin: m[0],
      name: lines.length ? lines[lines.length - 1][1].trim() : null,
      priceMin: band?.priceMin ?? null,
      priceMax: band?.priceMax ?? null,
    };
  });
}

export type AdvertVerdict =
  | { verdict: 'OWN_BLOCK'; block: AdvertBlock }
  | { verdict: 'AWAITED'; reason: 'NO_CIN_PRINTED' | 'NO_QUALIFYING_BLOCK' | 'TWO_BLOCKS_QUALIFY' };

export function ownAdvertBlock(blocks: readonly AdvertBlock[], owner: AdvertOwner): AdvertVerdict {
  if (blocks.length === 0) return { verdict: 'AWAITED', reason: 'NO_CIN_PRINTED' };
  const bandAgrees = (b: AdvertBlock) =>
    !(b.priceMin !== null && owner.priceMin !== null && b.priceMin !== owner.priceMin) &&
    !(b.priceMax !== null && owner.priceMax !== null && b.priceMax !== owner.priceMax);
  const own = blocks.filter((b) => advertCinMatches(b.cin, owner.cin) && !!b.name && nameSimilarity(b.name, owner.name) >= 0.7 && bandAgrees(b));
  if (own.length === 1) return { verdict: 'OWN_BLOCK', block: own[0] };
  return { verdict: 'AWAITED', reason: own.length ? 'TWO_BLOCKS_QUALIFY' : 'NO_QUALIFYING_BLOCK' };
}
