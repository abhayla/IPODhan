/**
 * Anchor shares are allotted at one price inside the price band, so the total amount has to fall
 * between shares x floor and shares x cap. An amount outside that was misread (Fibe: every amount
 * ten times too low) and rows that agree with their own total do not show it.
 */

/**
 * The write door (`bidPriceOutsideBand` in the scraper) has the exact price it derived from the rows, so it
 * allows one paisa. A reader of the stored row has only a rounded crore total, so it needs this room.
 */
/** Room for a price rounded by the source, the same share a parsed row is allowed. */
const PRICE_TOLERANCE = 0.005;
/** The stored amount is rounded to two decimals of a crore. */
const AMOUNT_ROUNDING_CRORE = 0.005;
const RUPEES_PER_CRORE = 1e7;

type Figure = number | string | null | undefined;

/** True only when shares, amount and band are all known and cannot all be right. */
export function anchorAmountContradictsBand(i: {
  amountCrore: Figure;
  shares: Figure;
  bandMin: Figure;
  bandMax: Figure;
}): boolean {
  const amount = Number(i.amountCrore ?? 0);
  const shares = Number(i.shares ?? 0);
  const min = Number(i.bandMin ?? 0);
  const max = Number(i.bandMax ?? 0);
  if (!(amount > 0) || !(shares > 0) || !(min > 0) || !(max >= min)) return false;
  const floor = (shares * min * (1 - PRICE_TOLERANCE)) / RUPEES_PER_CRORE - AMOUNT_ROUNDING_CRORE;
  const cap = (shares * max * (1 + PRICE_TOLERANCE)) / RUPEES_PER_CRORE + AMOUNT_ROUNDING_CRORE;
  return amount < floor || amount > cap;
}
