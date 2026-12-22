import React from 'react';

/**
 * Valuation figures extracted from the price-band advertisement / prospectus
 * (`ipo_valuation`). Every field is optional - a row with only a price band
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
 */
export function ValuationSection({
  valuation,
  faceValue,
  peerAveragePe,
}: {
  valuation: IssueValuation | null;
  faceValue: number | string | null;
  peerAveragePe: number | null;
}) {
  if (!valuation) return null;

  const floor = num(valuation.priceFloor);
  const cap = num(valuation.priceCap);
  const fv = num(faceValue);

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
      cap: fmtCrore(num(valuation.mcapAtCap)),
    },
    {
      label: 'P/E ratio',
      floor: fmtNum(num(valuation.peAtFloor), 'x'),
      cap: fmtNum(num(valuation.peAtCap), 'x'),
    },
    {
      label: 'Price as a multiple of face value',
      floor: fmtNum(num(valuation.faceValueMultipleFloor), 'x'),
      cap: fmtNum(num(valuation.faceValueMultipleCap), 'x'),
    },
  ].filter((r) => r.floor !== null || r.cap !== null);

  const peerAvg = peerAveragePe !== null && peerAveragePe > 0 ? peerAveragePe : null;
  const ronw3y = num(valuation.ronwWeighted3y);

  if (rows.length === 0 && peerAvg === null && ronw3y === null) return null;

  return (
    <div className="bg-white rounded-lg border border-gray-200 p-4 sm:p-6" data-testid="valuation-section">
      <h3 className="text-sm font-semibold text-gray-700 mb-1">
        Valuation at the price band
      </h3>
      <p className="text-xs text-gray-500 mb-4">
        As published by the issuer
        {valuation.pricingEvent === 'PROSPECTUS'
          ? ' in the prospectus'
          : ' in the price band advertisement'}
        {fv !== null ? ` · face value ₹${fv}` : ''}
      </p>

      {rows.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead>
              <tr className="border-b bg-gray-50">
                <th className="px-1.5 py-[7px] text-[11px] font-semibold text-muted-foreground text-left"></th>
                <th className="px-1.5 py-[7px] text-[11px] font-semibold text-muted-foreground text-right">
                  At floor{floor !== null ? ` (₹${floor})` : ''}
                </th>
                <th className="px-1.5 py-[7px] text-[11px] font-semibold text-muted-foreground text-right">
                  At cap{cap !== null ? ` (₹${cap})` : ''}
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.label} className="border-b last:border-0">
                  <td className="px-1.5 py-[7px] text-gray-700">{row.label}</td>
                  <td className="px-1.5 py-[7px] text-right font-medium text-gray-900">
                    {row.floor ?? '—'}
                  </td>
                  <td className="px-1.5 py-[7px] text-right font-medium text-gray-900">
                    {row.cap ?? '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {(peerAvg !== null || ronw3y !== null || valuation.peNotAscertainableReason) && (
        <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
          {peerAvg !== null && (
            <div className="border border-gray-200 rounded-lg p-3">
              <p className="text-xs text-gray-600">Peer average P/E</p>
              <p className="text-lg font-bold text-gray-900">{peerAvg.toFixed(2)}x</p>
            </div>
          )}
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
