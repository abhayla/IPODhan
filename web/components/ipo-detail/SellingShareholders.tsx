import React from 'react';
import { formatIndianNumber } from '@/lib/utils/kpi-formatters';

export interface SellingShareholderView {
  name: string;
  holderType: string | null;
  sharesOffered: number | null;
  amountInr: string | number | null;
}

const HOLDER_LABEL: Record<string, string> = {
  PROMOTER: 'Promoter',
  PROMOTER_GROUP: 'Promoter group',
  INVESTOR: 'Investor',
  CORPORATE: 'Corporate',
  INDIVIDUAL: 'Individual',
  OTHER: 'Other',
};

const offered = (s: SellingShareholderView): string => {
  if (s.sharesOffered !== null) return `${formatIndianNumber(s.sharesOffered)} shares`;
  if (s.amountInr !== null) return `₹${formatIndianNumber(Number(s.amountInr) / 1e7, 2)} Cr`;
  return '—';
};

/** Who is selling in the offer for sale, from the offer document or, where that gave none, a second site (never named on the page, OD-258). */
export function SellingShareholders({
  sellers,
  fromChittorgarh = false,
  fixedPrice = false,
}: {
  fixedPrice?: boolean;
  sellers: readonly SellingShareholderView[];
  fromChittorgarh?: boolean;
}) {
  if (sellers.length === 0) return null;
  return (
    <section id="sellers" className="ds-card scroll-mt-28">
      <h2 className="ds-card-title">Who is selling shares</h2>
      <div className="overflow-x-auto">
        <table className="ds-table">
          <thead>
            <tr>
              <th>Seller</th>
              <th>Type</th>
              <th className="n">{fromChittorgarh ? 'Offered' : 'Offered (up to)'}</th>
            </tr>
          </thead>
          <tbody>
            {sellers.map((s) => (
              <tr key={s.name}>
                <td className="break-words">{s.name}</td>
                <td>{(s.holderType && HOLDER_LABEL[s.holderType]) || '—'}</td>
                <td className="n">{offered(s)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {/* A document read leaves no stored mark, so a draft cannot be ruled out: no origin is claimed. */}
      {fromChittorgarh && <p className="mt-2 text-xs text-muted-foreground">From public sources</p>}
      {/* A seller offering a rupee amount has no fixed count: the site's figure is amount over the upper price. */}
      {fromChittorgarh && (
        <p className="text-xs text-muted-foreground">
          Where a seller offers a fixed rupee amount, the share count is worked out at the {fixedPrice ? 'issue' : 'upper'} price.
        </p>
      )}
    </section>
  );
}
