import { formatIssueSizeCrores } from '@/lib/utils';
import { formatMarketCap } from '@/lib/utils/kpi-formatters';
import { isFixedPriceIssue, priceLabel } from '@/lib/ipo-detail/issue-facts';
import { NOT_AVAILABLE_YET, type BlankLabels } from '@/lib/ipo-detail/blank-label';

interface IpoDetailsTilesProps {
  priceMin: number | null;
  priceMax: number | null;
  issueType: string | null;
  lotSize: number | null;
  minRetailLots: number | null;
  issueSize: number | null;
  marketCap: number | null;
  /** What an empty tile says (blank-label.ts). */
  blank: BlankLabels;
}

const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`;

/** Block 3: five facts every IPO has. An empty one says whose gap it is (blank-label.ts), never "N/A". */
export function IpoDetailsTiles(p: IpoDetailsTilesProps) {
  const fixed = isFixedPriceIssue(p.issueType, p.priceMin, p.priceMax);
  const hi = p.priceMax ?? p.priceMin;
  const price = hi === null ? null : fixed || p.priceMin === p.priceMax || p.priceMin === null ? rupees(hi) : `${rupees(p.priceMin)} to ${rupees(hi)}`;
  const minInvestment = p.lotSize && hi && p.minRetailLots ? p.minRetailLots * p.lotSize * hi : null;
  const sizeText = p.issueSize ? formatIssueSizeCrores(p.issueSize).replace(' Crores', ' Cr') : null;
  const cap = p.marketCap ? formatMarketCap(p.marketCap) : null;
  const tiles = [
    { label: priceLabel(fixed), value: price, note: price ? 'per share' : null, wide: true, empty: p.blank.price },
    { label: 'Lot size', value: p.lotSize ? `${p.lotSize.toLocaleString('en-IN')} shares` : null, note: null, empty: p.blank.lot },
    {
      label: 'Minimum investment',
      value: minInvestment ? rupees(minInvestment) : null,
      empty: hi === null ? p.blank.price : !p.lotSize ? p.blank.lot : NOT_AVAILABLE_YET,
      note: minInvestment && p.minRetailLots && hi ? `${p.minRetailLots} ${p.minRetailLots === 1 ? 'lot' : 'lots'} at ${rupees(hi)}` : null,
    },
    { label: 'Issue size', value: sizeText && sizeText !== 'N/A' ? sizeText : null, note: null, empty: p.blank.issueSize },
    // Market cap is worked out by us from the price, so with a price on the page a blank one is ours.
    { label: 'Market cap', value: cap && cap !== 'N/A' ? cap : null, note: cap && cap !== 'N/A' ? 'at upper price' : null, empty: hi === null ? p.blank.price : NOT_AVAILABLE_YET },
  ];
  return (
    <section id="details" className="ds-card scroll-mt-28" aria-labelledby="details-h" data-testid="ipo-details-tiles">
      <h2 id="details-h" className="ds-card-title">IPO details</h2>
      <dl className="grid grid-cols-2 gap-2.5 lg:grid-cols-5">
        {tiles.map((t) => (
          <div key={t.label} className={`ds-tile ${t.wide ? 'col-span-2 lg:col-span-1' : ''}`}>
            <dt className="ds-tile-label">{t.label}</dt>
            <dd className={`${t.value ? 'ds-tile-value tabular-nums' : 'text-sm italic text-muted-foreground'}`}>{t.value ?? t.empty}</dd>
            {t.note && <p className="mt-0.5 text-[11px] text-muted-foreground">{t.note}</p>}
          </div>
        ))}
      </dl>
    </section>
  );
}
