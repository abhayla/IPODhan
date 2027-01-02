import React from 'react';
import { PredecessorNote } from './PredecessorNote';

/**
 * Valuation figures from the price-band advertisement / prospectus (`ipo_valuation`), with the
 * market cap and P/E at the cap worked out by us when the page is read. Every field is optional - a row with only a price band
 * renders only the price rows.
 */
export interface IssueValuation {
  pricingEvent: string;
  priceFloor: string | null;
  priceCap: string | null;
  sharesAtFloor: string | null;
  sharesAtCap: string | null;
  freshSharesAtFloor?: string | null;
  freshSharesAtCap?: string | null;
  ofsShares?: string | null;
  totalSharesAtFloor?: string | null;
  totalSharesAtCap?: string | null;
  mcapAtFloor: string | null;
  mcapAtCap: string | null;
  peAtFloor: string | null;
  peAtCap: string | null;
  peNotAscertainableReason: string | null;
  ronwWeighted3y: string | null;
  faceValueMultipleFloor: string | null;
  faceValueMultipleCap: string | null;
  /** Set when `mcapAtCap` and `peAtCap` are our calculation at this price, not printed figures. */
  capCalculated?: { priceCap: number | null };
  /** OD-392: the P/E at the cap is the printed figure, so it is not marked as ours. */
  peCapPrinted?: boolean;
  /** Set when the market cap or P/E row differs from `pricingEvent`'s row. */
  mcapFrom?: string;
  peFrom?: string;
  /** Columns the price band advert filled into the prospectus row. */
  advertColumns?: string[];
}

const DOCUMENT_NAMES: Record<string, string> = {
  PROSPECTUS: 'the prospectus',
  PRICE_BAND_AD: 'the price band advertisement',
};

const joined = (parts: string[]) =>
  parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0];

/** Who printed the figures on the card that are not ours. Names a document only where it is known. */
function sourceCaption(valuation: IssueValuation, floorMcap: boolean, floorPe: boolean, fixedPrice: boolean): string {
  const main = valuation.pricingEvent;
  const sourceOf = (...columns: Array<keyof IssueValuation>): string | null => {
    const shown = columns.filter((c) => num(valuation[c] as string | null | undefined) !== null);
    if (shown.length === 0) return null;
    return shown.some((c) => valuation.advertColumns?.includes(c)) ? 'PRICE_BAND_AD' : main;
  };
  const figures = [
    ['price per share', sourceOf('priceFloor', 'priceCap')],
    ['fresh issue shares', sourceOf('freshSharesAtFloor', 'freshSharesAtCap', 'sharesAtFloor', 'sharesAtCap')],
    ['offer for sale shares', sourceOf('ofsShares')],
    ['total offer shares', sourceOf('totalSharesAtFloor', 'totalSharesAtCap')],
    ['market cap', floorMcap ? valuation.mcapFrom ?? main : null],
    ['P/E', floorPe || valuation.peCapPrinted ? valuation.peFrom ?? main : null],
    ['the face value multiple', sourceOf('faceValueMultipleFloor', 'faceValueMultipleCap')],
    ['weighted average RoNW', sourceOf('ronwWeighted3y')],
  ].filter((f): f is [string, string] => f[1] !== null);

  const sources = new Set(figures.map(([, from]) => from));
  const lead = sources.size === 1 ? Array.from(sources)[0] : main;
  const others = figures.filter(([, from]) => from !== lead);
  const exceptions = Array.from(new Set(others.map(([, from]) => from)), (from) => {
    const name = DOCUMENT_NAMES[from];
    if (!name) return '';
    const named = others.filter((f) => f[1] === from).map(([label]) => label);
    const count = named.length;
    // Market cap, and a P/E we calculated, are printed only at the floor: their cap column is ours.
    const floorOnly = named.filter((l) => l === 'market cap' || (l === 'P/E' && !valuation.peCapPrinted));
    if (floorOnly.length > 0 && !fixedPrice) {
      const at = named.indexOf(floorOnly[0]);
      named.splice(at, floorOnly.length, `${floorOnly.join(' and ')} at the floor price`);
    }
    return `; ${joined(named)} ${count > 1 ? 'are' : 'is'} from ${name}`;
  }).join('');
  const leadName = DOCUMENT_NAMES[lead];
  return `As published by the issuer${leadName ? ` in ${leadName}` : ''}${exceptions}`;
}

function num(v: string | number | null | undefined): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'string' ? parseFloat(v) : v;
  return Number.isFinite(n) ? n : null;
}

function fmtInt(v: number | null): string | null {
  return v === null ? null : v.toLocaleString('en-IN', { maximumFractionDigits: 0 });
}

/** Absolute rupees to crores, the unit every other number on this page uses. */
function fmtCrore(v: number | null): string | null {
  return v === null
    ? null
    : `₹${(v / 10000000).toLocaleString('en-IN', { maximumFractionDigits: 2 })} Cr`;
}

function fmtNum(v: number | null, suffix = ''): string | null {
  return v === null ? null : `${v.toLocaleString('en-IN', { maximumFractionDigits: 2 })}${suffix}`;
}

/**
 * Own block on the IPO page (block 14 of the approved layout): the issuer's
 * valuation at the floor and the cap of the price band.
 *
 * No peer average P/E: our parsed peer rows can be incomplete, so an average
 * worked from them can be wrong. It returns only when the figure the IPO's own
 * document prints is stored.
 */
export function ValuationSection({
  calculatedWords = 'Calculated by IPODhan',
  valuation,
  faceValue,
  peFiscalYear,
  printedPe,
  fixedPrice = false,
  entityNote = null,
}: {
  calculatedWords?: string;
  valuation: IssueValuation | null;
  faceValue: number | string | null;
  /** The full fiscal year whose earnings the computed P/E uses. */
  peFiscalYear?: number;
  /** OD-331: the P/E at the cap where we could not calculate one, and where it comes from. */
  printedPe?: { value: number; note: string };
  /** A fixed-price offer has one price, so one column. */
  fixedPrice?: boolean;
  /** Said beside the P/E when its earnings include an earlier business. */
  entityNote?: string | null;
}) {
  if (!valuation) return null;

  const floor = num(valuation.priceFloor);
  const cap = num(valuation.priceCap);
  const fv = num(faceValue);

  const calculatedAt = num(valuation.capCalculated?.priceCap);
  const mcapCalculated = calculatedAt !== null && num(valuation.mcapAtCap) !== null;
  const peCalculated = calculatedAt !== null && !valuation.peCapPrinted && num(valuation.peAtCap) !== null;
  const mark = (v: string | null, calculated: boolean) => (v !== null && calculated ? `${v}*` : v);

  const rows: Array<{ label: string; floor: string | null; cap: string | null }> = [
    { label: 'Price per share', floor: fmtNum(floor), cap: fmtNum(cap) },
    {
      // W-88: the offer's three share legs are stored separately now. The fresh
      // leg still falls back to shares_at_floor/at_cap, which held the fresh
      // count before migration 0048 and keep that meaning for old rows.
      label: 'Fresh issue shares',
      floor: fmtInt(num(valuation.freshSharesAtFloor ?? valuation.sharesAtFloor)),
      cap: fmtInt(num(valuation.freshSharesAtCap ?? valuation.sharesAtCap)),
    },
    {
      // The offer-for-sale leg is a fixed share count: the selling shareholders
      // offer the same shares whatever the price settles at, so floor and cap
      // carry the identical figure rather than the cap column being blank.
      label: 'Offer for sale shares',
      floor: fmtInt(num(valuation.ofsShares)),
      cap: fmtInt(num(valuation.ofsShares)),
    },
    {
      label: 'Total offer shares',
      floor: fmtInt(num(valuation.totalSharesAtFloor)),
      cap: fmtInt(num(valuation.totalSharesAtCap)),
    },
    {
      label: 'Market capitalisation',
      floor: fmtCrore(num(valuation.mcapAtFloor)),
      cap: mark(fmtCrore(num(valuation.mcapAtCap)), mcapCalculated),
    },
    {
      label: peFiscalYear ? `P/E ratio, FY${peFiscalYear}` : 'P/E ratio',
      floor: fmtNum(num(valuation.peAtFloor), 'x'),
      cap: num(valuation.peAtCap) === null && printedPe
        ? `${fmtNum(printedPe.value, 'x')}†`
        : mark(fmtNum(num(valuation.peAtCap), 'x'), peCalculated),
    },
    {
      label: 'Price as a multiple of face value',
      floor: fmtNum(num(valuation.faceValueMultipleFloor), 'x'),
      cap: fmtNum(num(valuation.faceValueMultipleCap), 'x'),
    },
  ]
    .map((r) => (fixedPrice ? { label: r.label, floor: null, cap: r.cap ?? r.floor } : r))
    .filter((r) => r.floor !== null || r.cap !== null);

  const ronw3y = num(valuation.ronwWeighted3y);

  if (rows.length === 0 && ronw3y === null) return null;

  return (
    <div className="ds-card" data-testid="valuation-section">
      <h3 className="ds-card-title !mb-1">
        Valuation at the {fixedPrice ? 'issue price' : 'price band'}
      </h3>
      <p className="mb-2.5 text-xs text-muted-foreground">
        {sourceCaption(valuation, num(valuation.mcapAtFloor) !== null, num(valuation.peAtFloor) !== null, fixedPrice)}
        {mcapCalculated || peCalculated ? ', except figures marked *' : ''}
        {fv !== null ? ` · face value ₹${fv}` : ''}
      </p>

      {rows.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead>
              <tr className="border-b bg-gray-50">
                <th className="px-1.5 py-[7px] text-[11px] font-semibold text-muted-foreground text-left"></th>
                {!fixedPrice && (
                  <th className="px-1.5 py-[7px] text-[11px] font-semibold text-muted-foreground text-right">
                    At floor{floor !== null ? ` (₹${floor})` : ''}
                  </th>
                )}
                <th className="px-1.5 py-[7px] text-[11px] font-semibold text-muted-foreground text-right">
                  {fixedPrice ? 'At issue price' : 'At cap'}
                  {(cap ?? (fixedPrice ? floor : null)) !== null ? ` (₹${cap ?? floor})` : ''}
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.label} className="border-b last:border-0">
                  <td className="px-1.5 py-[7px] text-gray-700">{row.label}</td>
                  {!fixedPrice && (
                    <td className="px-1.5 py-[7px] text-right font-medium text-gray-900">
                      {row.floor ?? '—'}
                    </td>
                  )}
                  <td className="px-1.5 py-[7px] text-right font-medium text-gray-900">
                    {row.cap ?? '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {(mcapCalculated || peCalculated) && (
        <div className="mt-2 space-y-0.5 text-xs text-muted-foreground">
          <p>* {calculatedWords}, at ₹{calculatedAt}, the {fixedPrice ? 'issue price' : 'top of the price band'}.</p>
          {mcapCalculated && <p>Market cap: shares after the issue × ₹{calculatedAt}.</p>}
          {peCalculated && (
            <p>
              P/E: ₹{calculatedAt} ÷ diluted earnings per share for{' '}
              {peFiscalYear ? `FY${peFiscalYear}` : 'the latest full year'}.
            </p>
          )}
        </div>
      )}

      {rows.some((r) => r.label.startsWith('P/E ratio')) && <PredecessorNote text={entityNote} />}

      {printedPe && num(valuation.peAtCap) === null && (
        <p className="mt-2 text-xs text-muted-foreground">† P/E at the {fixedPrice ? 'issue price' : 'cap'}. {printedPe.note}</p>
      )}

      {(ronw3y !== null || valuation.peNotAscertainableReason) && (
        <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
          {ronw3y !== null && (
            <div className="border border-gray-200 rounded-lg p-3">
              <p className="text-xs text-gray-600">Weighted average RoNW (3 years)</p>
              <p className="text-lg font-bold text-gray-900">{ronw3y.toFixed(2)}%</p>
            </div>
          )}
          {valuation.peNotAscertainableReason && (
            <div className="border border-gray-200 rounded-lg p-3 sm:col-span-2">
              <p className="text-xs text-gray-600">P/E not ascertainable</p>
              <p className="text-sm text-gray-900">{valuation.peNotAscertainableReason}</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
