import Link from 'next/link';
import { PredecessorNote } from './PredecessorNote';
import { formatIssueSizeCrores } from '@/lib/utils';
import { summarizeIndustryPeers, type IndustryPeer } from '@/lib/services/industry-peers-summary';

const DASH = '—';

const figure = (v: number | null): string =>
  v === null ? DASH : v.toLocaleString('en-IN', { maximumFractionDigits: 2 });

const gain = (v: number): string => `${v < 0 ? '−' : '+'}${Math.abs(v).toFixed(2)}%`;

const size = (rupees: string | null): string => {
  const text = formatIssueSizeCrores(rupees);
  return text === 'N/A' ? DASH : text.replace(' Crores', ' Cr');
};

function GainCell({ value }: { value: number | null }) {
  const tone = value === null || value === 0 ? '' : value > 0 ? ' text-ok' : ' text-destructive';
  return <td className={`n whitespace-nowrap${tone}`}>{value === null ? DASH : gain(value)}</td>;
}

export function IndustryPeersSection({
  sector,
  companyName,
  peRatio,
  listed,
  peers,
  entityNote = null,
}: {
  sector: string | null;
  companyName: string;
  /** This IPO's P/E at its issue price. */
  peRatio: number | null;
  listed: boolean;
  peers: IndustryPeer[];
  /** Said beside this IPO's P/E when its earnings include an earlier business. */
  entityNote?: string | null;
}) {
  const summary = summarizeIndustryPeers(peers);
  if (!summary || !sector) return null;
  const { count, listingDayGain, peRatio: medianPe, shown } = summary;

  return (
    <div className="ds-card">
      <h3 className="ds-card-title">Recently listed in {sector}</h3>
      <p className="mb-2 text-[13px] text-muted-foreground">
        {count === 1 ? '1 IPO' : `${count} IPOs`} in this industry listed in the past 12 months.
        {listingDayGain && ` Median listing-day gain ${gain(listingDayGain.median)} (${listingDayGain.from} of ${count}).`}
        {medianPe && ` Median P/E at issue price ${figure(medianPe.median)}x (${medianPe.from} of ${count}).`}
        {peRatio !== null && ` ${companyName} ${listed ? 'was' : 'is'} priced at ${figure(peRatio)}x earnings.`}
      </p>
      {peRatio !== null && <PredecessorNote text={entityNote} />}
      <div className="overflow-x-auto">
        <table className="ds-table">
          <thead>
            <tr>
              <th>Company</th>
              <th className="n">Size</th>
              <th className="n">Issue ₹</th>
              <th className="n">P/E</th>
              <th className="n">Listing day</th>
              <th className="n">Now vs issue</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((p) => (
              <tr key={p.id}>
                <td className="min-w-[9rem]">
                  <Link href={`/ipos/${p.slug}`} className="flex min-h-11 items-center font-medium text-primary">
                    {p.companyName}
                  </Link>
                </td>
                <td className="n whitespace-nowrap">{size(p.issueSize)}</td>
                <td className="n">{figure(p.issuePrice)}</td>
                <td className="n">{figure(p.peRatio)}</td>
                <GainCell value={p.listingDayGain} />
                <GainCell value={p.currentGain} />
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-[11px] text-muted-foreground">
        {shown.length < count && `Showing ${shown.length} of ${count}. `}
        P/E is at the issue price. Listing day is the gain at that day&apos;s opening price; other sites may use the
        closing price. Now vs issue needs a current exchange price, which we keep for 90 days after listing. Past performance of other IPOs does not predict how this one will list.
      </p>
    </div>
  );
}
