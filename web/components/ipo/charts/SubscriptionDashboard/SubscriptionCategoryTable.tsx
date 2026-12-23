import { figureTimeIst } from '@/components/ipo-detail/FieldProvenanceLine';
import { cn } from '@/lib/utils';
import type { SubscriptionDataRaw } from '@/lib/utils/chart-data';

/** label, then the snapshot's times / offered / bid keys. bNII and sNII sit inside NII. */
const CATEGORIES = [
  ['QIB (ex anchor)', 'qibSubscription', 'qibSharesOffered', 'qibSharesBid'],
  ['NII', 'niiSubscription', 'niiSharesOffered', 'niiSharesBid'],
  ['bNII', 'bNIISubscription', 'bNiiSharesOffered', 'bNiiSharesBid'],
  ['sNII', 'sNIISubscription', 'sNiiSharesOffered', 'sNiiSharesBid'],
  ['Retail', 'retailSubscription', 'retailSharesOffered', 'retailSharesBid'],
  ['Employee', 'employeeSubscription', 'employeeSharesOffered', 'employeeSharesBid'],
] as const;
const SUB_ROWS = new Set(['bNII', 'sNII']);

const present = (v: unknown): boolean => v !== null && v !== undefined && v !== '';
const shares = (v: unknown): string => (present(v) ? Number(v).toLocaleString('en-IN') : '–');
const times = (v: unknown): string => (present(v) ? `${Number(v).toFixed(2)}x` : '–');

function categoryRows(snapshot: SubscriptionDataRaw) {
  return CATEGORIES.map(([label, timesKey, offeredKey, bidKey]) => ({
    label,
    times: snapshot[timesKey],
    offered: snapshot[offeredKey],
    bid: snapshot[bidKey],
  })).filter(
    // Rows stored before the share counts carry a filled-in 0.00 for a category that was never read.
    (r) => present(r.times) && (Number(r.times) > 0 || present(r.offered) || present(r.bid))
  );
}

/**
 * Times, shares offered and shares bid per category, all from ONE reading: the newest one that
 * has categories (a total-only reading must not blank the table). Never mixes readings.
 */
export function SubscriptionCategoryTable({
  snapshots,
  bothExchanges,
}: {
  snapshots: SubscriptionDataRaw[];
  bothExchanges: boolean;
}) {
  const newestFirst = [...snapshots].sort(
    (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
  );
  const snapshot = newestFirst.find((s) => categoryRows(s).length > 0);
  if (!snapshot) return null;

  const older = new Date(snapshot.timestamp).getTime() < new Date(newestFirst[0].timestamp).getTime();
  const oneBook = snapshot.scope === 'BSE_ONLY' ? 'BSE' : snapshot.scope === 'NSE_ONLY' ? 'NSE' : null;
  const rows = [
    ...categoryRows(snapshot),
    { label: 'Total', times: snapshot.totalSubscription, offered: snapshot.sharesOffered, bid: snapshot.totalSharesBid },
  ];

  return (
    <div className="mt-3">
      <div className="overflow-x-auto">
        <table className="w-full text-[13px] tabular-nums" aria-label="Subscription by category">
          <thead>
            <tr className="border-b text-left text-xs text-muted-foreground">
              <th className="py-1.5 pr-2 font-semibold">Category</th>
              <th className="py-1.5 pr-2 text-right font-semibold">Times</th>
              <th className="py-1.5 pr-2 text-right font-semibold">Offered</th>
              <th className="py-1.5 text-right font-semibold">Bid for</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.label} className={cn('border-b last:border-0', r.label === 'Total' && 'font-bold')}>
                <td className={cn('py-1.5 pr-2', SUB_ROWS.has(r.label) && 'pl-3 text-muted-foreground')}>{r.label}</td>
                <td className="py-1.5 pr-2 text-right">{times(r.times)}</td>
                <td className="py-1.5 pr-2 text-right">{shares(r.offered)}</td>
                <td className="py-1.5 text-right">{shares(r.bid)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {(older || (oneBook && bothExchanges)) && (
        <p className="mt-1.5 text-xs text-muted-foreground">
          {[
            older ? `Category figures as at ${figureTimeIst(new Date(snapshot.timestamp))}` : null,
            oneBook && bothExchanges ? `${oneBook} bids only` : null,
          ]
            .filter(Boolean)
            .join('. ')}
        </p>
      )}
    </div>
  );
}
