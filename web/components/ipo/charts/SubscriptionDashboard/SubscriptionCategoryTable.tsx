import { formatInIst } from '@/lib/utils/date-formatter';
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

export const hasQib = (s: SubscriptionDataRaw): boolean =>
  Number(s.qibSubscription ?? 0) > 0 || Number(s.qibSharesOffered ?? 0) > 0 || Number(s.qibSharesBid ?? 0) > 0;

/**
 * SME only: the exchange's total offered includes the market maker's reserved shares, which the NII
 * row leaves out. The difference is shown as its own row, so the rows add up to the total. A reading
 * stored with the market maker still inside NII leaves no difference and gets no row.
 */
function marketMakerShares(snapshot: SubscriptionDataRaw): number | null {
  // A fixed-price issue reserves nothing for QIB, so only NII and retail must be there.
  const parts = [snapshot.niiSharesOffered, snapshot.retailSharesOffered];
  if (!present(snapshot.sharesOffered) || !parts.every(present)) return null;
  const total = Number(snapshot.sharesOffered);
  const rest = total - [...parts, snapshot.qibSharesOffered ?? 0, snapshot.employeeSharesOffered ?? 0].reduce((sum: number, v) => sum + Number(v), 0);
  return rest >= total * 0.045 && rest <= total * 0.105 ? rest : null;
}

function categoryRows(snapshot: SubscriptionDataRaw) {
  return CATEGORIES.map(([label, timesKey, offeredKey, bidKey]) => ({
    label,
    times: snapshot[timesKey],
    offered: snapshot[offeredKey],
    bid: snapshot[bidKey],
  })).filter(
    // Rows stored before the share counts carry a filled-in 0.00 for a category that was never read.
    // NII keeps its row with blank times when only the offered count is known (market maker rule).
    (r) =>
      (present(r.times) && (Number(r.times) > 0 || present(r.offered) || present(r.bid))) ||
      (r.label === 'NII' && (present(r.offered) || present(snapshot.sNiiSharesBid))) ||
      // Bids with no multiple: an NSE SME, where the exchange gives no offered shares by category.
      (!present(r.times) && present(r.bid))
  );
}

/**
 * The shown reading's rows, plus a row with no figure for every category an earlier reading showed
 * and this one lacks (requirement 1.28). A category never read for the issue gets no row.
 */
function rowsWithAwaited(snapshot: SubscriptionDataRaw, earlier: SubscriptionDataRaw[]) {
  const shown = categoryRows(snapshot);
  const before = new Set(earlier.flatMap((s) => categoryRows(s).map((r) => r.label)));
  return CATEGORIES.flatMap(([label]) => {
    const row = shown.find((r) => r.label === label);
    if (row) return [{ ...row, awaited: false }];
    return before.has(label) ? [{ label, times: null, offered: null, bid: null, awaited: true }] : [];
  });
}

const listed = (names: string[]): string =>
  names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

/**
 * Times, shares offered and shares bid per category, all from ONE reading: the newest one that
 * has categories (a total-only reading must not blank the table). Never mixes readings' figures.
 */
export function SubscriptionCategoryTable({
  snapshots,
  bothExchanges,
  isSme = false,
  individualLabel = 'Retail',
  fixedPrice = false,
}: {
  snapshots: SubscriptionDataRaw[];
  bothExchanges: boolean;
  isSme?: boolean;
  individualLabel?: string;
  fixedPrice?: boolean;
}) {
  const newestFirst = [...snapshots].sort(
    (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
  );
  const snapshot = newestFirst.find((s) => categoryRows(s).length > 0);
  if (!snapshot) return null;

  const older = new Date(snapshot.timestamp).getTime() < new Date(newestFirst[0].timestamp).getTime();
  const oneBook = snapshot.scope === 'BSE_ONLY' ? 'BSE' : snapshot.scope === 'NSE_ONLY' ? 'NSE' : null;
  const reserved = isSme ? marketMakerShares(snapshot) : null;
  const categories = rowsWithAwaited(snapshot, newestFirst.slice(newestFirst.indexOf(snapshot) + 1));
  const noOffered = isSme && oneBook === 'NSE' && categories.some((r) => present(r.bid) && !present(r.offered));
  // The bid book was read (sNII is there) but NII was left out: the maker's bid could not be removed.
  const niiWithheld = isSme && oneBook === 'NSE' && !present(snapshot.niiSharesBid) && !present(snapshot.niiSubscription) && present(snapshot.sNiiSharesBid);
  // Requirement 1.31: the note is stored on the reading whose figures it qualifies, never taken from another.
  const niiMayIncludeMaker = !!snapshot.niiMayIncludeMarketMaker && present(snapshot.niiSharesBid);
  const labelOf = (label: string): string => {
    if (label === 'Retail') return individualLabel;
    // A fixed-price offer has no anchor round; with no QIB figure its NII row is every other investor.
    if (fixedPrice && label === 'QIB (ex anchor)') return 'QIB';
    if (fixedPrice && label === 'NII' && !snapshots.some(hasQib)) return 'Other investors';
    return label;
  };
  const rows = [
    // bNII and sNII are book-building parts of NII.
    ...categories.filter((r) => !(fixedPrice && SUB_ROWS.has(r.label))),
    ...(reserved ? [{ label: 'Market maker (reserved)', times: null, offered: reserved, bid: null, awaited: false }] : []),
    { label: 'Total', times: snapshot.totalSubscription, offered: snapshot.sharesOffered, bid: snapshot.totalSharesBid, awaited: false },
  ];
  // Where the NII note below already gives the reason, it is not repeated.
  const awaited = rows.filter((r) => r.awaited && !(niiWithheld && (r.label === 'NII' || r.label === 'bNII'))).map((r) => labelOf(r.label));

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
                <td className={cn('py-1.5 pr-2', SUB_ROWS.has(r.label) && 'pl-3 text-muted-foreground')}>{labelOf(r.label)}</td>
                <td className="py-1.5 pr-2 text-right">{r.awaited ? 'Awaited' : times(r.times)}</td>
                <td className="py-1.5 pr-2 text-right">{shares(r.offered)}</td>
                <td className="py-1.5 text-right">{shares(r.bid)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {noOffered && (
        <p className="mt-1.5 text-xs text-muted-foreground">NSE does not publish shares offered by category for this issue.</p>
      )}
      {awaited.length > 0 && (
        <p className="mt-1.5 text-xs text-muted-foreground">
          {`${listed(awaited)} ${awaited.length === 1 ? 'is' : 'are'} awaited: the latest reading gives no figure for ${awaited.length === 1 ? 'it' : 'them'}.`}
        </p>
      )}
      {niiMayIncludeMaker && (
        <p className="mt-1.5 text-xs text-muted-foreground">NII and bNII may include the market maker&apos;s bid: NSE does not give that bid separately.</p>
      )}
      {niiWithheld && (
        <p className="mt-1.5 text-xs text-muted-foreground">NII bids are blank: NSE&apos;s figure can include the market maker&apos;s own bid, which we cannot tell apart.</p>
      )}
      {(older || (oneBook && bothExchanges)) && (
        <p className="mt-1.5 text-xs text-muted-foreground">
          {[
            older ? `Category figures as at ${formatInIst(new Date(snapshot.timestamp), 'h:mm a, d MMM')}` : null,
            oneBook && bothExchanges ? `${oneBook} bids only` : null,
          ]
            .filter(Boolean)
            .join('. ')}
        </p>
      )}
    </div>
  );
}
