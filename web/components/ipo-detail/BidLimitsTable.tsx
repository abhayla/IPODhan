import { RETAIL_CEILING, SNII_CEILING } from '@/lib/utils/bid-tiers';

const lakh = (n: number) => `₹${(n / 100000).toLocaleString('en-IN')} lakh`;

/** Mainboard bid-size limits per investor category; the ceilings come from bid-tiers, the one home of these numbers. */
export function BidLimitsTable() {
  const rows = [
    { who: 'Retail (RII)', size: `Up to ${lakh(RETAIL_CEILING)}`, cutoff: 'Yes' },
    { who: 'sNII', size: `${lakh(RETAIL_CEILING)} to ${lakh(SNII_CEILING)}`, cutoff: 'No' },
    { who: 'bNII', size: `Above ${lakh(SNII_CEILING)}`, cutoff: 'No' },
  ];
  return (
    <section className="ds-card" aria-labelledby="limits-h" data-testid="bid-limits">
      <h2 id="limits-h" className="ds-card-title">Bid limits by category</h2>
      <div className="overflow-x-auto">
        <table className="ds-table">
          <thead><tr><th>Category</th><th>Bid size</th><th className="n">Cut-off price</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.who}><td>{r.who}</td><td>{r.size}</td><td className="n">{r.cutoff}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
