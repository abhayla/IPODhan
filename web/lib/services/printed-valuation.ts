// Pure: the score reads it, and the score is part of a client bundle, so no repository may be imported here.
type PrintedRow = {
  pricingEvent: string;
  mcapAtFloor?: unknown;
  mcapAtCap?: unknown;
  peAtFloor?: unknown;
  peAtCap?: unknown;
};

const PRICE_DEPENDENT = ['priceFloor', 'priceCap', 'faceValueMultipleFloor', 'faceValueMultipleCap'] as const;
const COUNT_POINTS = ['Floor', 'Cap'] as const;

type Columns = Record<string, unknown>;

const held = (v: unknown): boolean => v !== null && v !== undefined && v !== '';
const differs = (a: unknown, b: unknown): boolean => held(a) && held(b) && Number(a) !== Number(b);
/** Rows written before migration 0048 hold the fresh count in `sharesAt*`. */
const fresh = (row: Columns, at: string): unknown => row[`freshSharesAt${at}`] ?? row[`sharesAt${at}`];

/**
 * The share counts are one set. The advert's are used only where no count both documents print differs
 * and fresh plus offer for sale is the total wherever all three are known. Where the prospectus prints a
 * fresh or total count itself, that sum must be provable at every price that shows one.
 */
function advertShareCounts(main: Columns, advert: Columns): Columns {
  const legs = COUNT_POINTS.flatMap((at) => [
    { column: `freshSharesAt${at}`, ours: fresh(main, at), theirs: fresh(advert, at) },
    { column: `totalSharesAt${at}`, ours: main[`totalSharesAt${at}`], theirs: advert[`totalSharesAt${at}`] },
  ]).concat({ column: 'ofsShares', ours: main.ofsShares, theirs: advert.ofsShares });

  if (legs.some((l) => differs(l.ours, l.theirs))) return {};
  const borrowed = Object.fromEntries(legs.filter((l) => !held(l.ours) && held(l.theirs)).map((l) => [l.column, l.theirs]));
  const merged = Object.fromEntries(legs.map((l) => [l.column, held(l.ours) ? l.ours : l.theirs]));
  const points = COUNT_POINTS.map((at) => [merged[`freshSharesAt${at}`], merged.ofsShares, merged[`totalSharesAt${at}`]]);
  const complete = points.filter((set) => set.every(held));
  if (complete.some(([f, o, t]) => Number(f) + Number(o) !== Number(t))) return {};
  if (!legs.some((l) => held(l.ours))) return borrowed;

  if (legs.some((l) => l.column !== 'ofsShares' && held(l.ours))) {
    return points.every((set) => set.every(held) || !(held(set[0]) || held(set[2]))) ? borrowed : {};
  }
  return held(advert.ofsShares) || complete.length > 0 ? borrowed : {};
}

type Band = { priceFloor?: unknown; priceCap?: unknown };

/** The columns a prospectus row leaves blank and the advert row can fill. */
function advertFill(main: Columns, advert: Columns, band: Band): Columns {
  const fill: Columns = {};
  const take = (column: string) => {
    if (!held(main[column]) && held(advert[column])) fill[column] = advert[column];
  };
  take('ronwWeighted3y');
  // An advert for another price band states nothing about this price, nor how many shares it sells.
  if (differs(main.priceFloor ?? band.priceFloor, advert.priceFloor) || differs(main.priceCap ?? band.priceCap, advert.priceCap)) {
    return fill;
  }
  PRICE_DEPENDENT.forEach(take);
  return { ...fill, ...advertShareCounts(main, advert) };
}

/**
 * The prospectus supersedes the price band advert, figure by figure: what an offer document leaves
 * blank must not hide what the advert printed, nor its market cap and P/E from the cross-check (OD-284).
 */
export function printedValuation<T extends PrintedRow>(
  rows: readonly T[],
  /** The IPO's stored price band, for a prospectus row that prints no price. */
  band: Band = {}
): (T & { mcapFrom: string; peFrom: string; advertColumns: string[]; peRows: T[] }) | null {
  const ordered = ['PROSPECTUS', 'PRICE_BAND_AD'].flatMap((e) => rows.filter((v) => v.pricingEvent === e));
  if (ordered.length === 0) return null;
  const mcap = ordered.find((v) => v.mcapAtCap != null) ?? ordered[0];
  const pe = ordered.find((v) => v.peAtCap != null) ?? ordered[0];
  const advert = ordered[0].pricingEvent === 'PROSPECTUS' ? ordered.find((v) => v.pricingEvent === 'PRICE_BAND_AD') : undefined;
  const fill = advert ? advertFill(ordered[0] as Columns, advert as Columns, band) : {};
  return {
    ...ordered[0],
    ...fill,
    advertColumns: Object.keys(fill),
    peRows: ordered,
    mcapAtFloor: mcap.mcapAtFloor,
    mcapAtCap: mcap.mcapAtCap,
    peAtFloor: pe.peAtFloor,
    peAtCap: pe.peAtCap,
    // The page's caption names the document of each figure (E-mcap-caption).
    mcapFrom: mcap.pricingEvent,
    peFrom: pe.pricingEvent,
  };
}
