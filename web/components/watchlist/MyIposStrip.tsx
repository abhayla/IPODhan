'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { X } from 'lucide-react';
import { useCutoffNow } from '@/components/listing/ipo-status';
import { figureTimeIst } from '@/lib/utils/read-date-ist';
import { readerStatus } from '@/lib/utils/reader-status';
import { useWatchlist } from '@/lib/watchlist/use-watchlist';
import { WATCHLIST_KEY } from '@/lib/watchlist/watchlist-storage';

// Runs while the page is parsed, before first paint: marks the page so the strip's slot is reserved
// and the content below does not jump when the saved IPOs appear.
const RESERVE_SLOT_SCRIPT = `try{var r=localStorage.getItem('${WATCHLIST_KEY}');if(r&&JSON.parse(r).length)document.documentElement.setAttribute('data-has-watchlist','1')}catch(e){}`;

export interface WatchlistCandidate {
  slug: string;
  companyName: string;
  status: string;
  openDate: string | null;
  closeDate: string | null;
  listingDate: string | null;
  totalSubscription: number | null;
  /** Reading time while the figure can still change; absent means no time is claimed. */
  totalSubscriptionAsAt?: string | null;
  listingNotConfirmed?: boolean;
}

const STATUS_LABEL: Record<string, string> = { UPCOMING: 'Upcoming', OPEN: 'Open now', CLOSED: 'Closed', LISTED: 'Listed' };

function short(d: string | null): string | null {
  return d
    ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })
    : null;
}

/** The line a card shows under the name: only stored values, nothing when a date is blank. */
export function cardDetail(c: WatchlistCandidate): string | null {
  if (c.listingNotConfirmed) return null;
  if (c.status === 'LISTED') {
    const l = short(c.listingDate);
    return l ? `Listed ${l}` : null;
  }
  const o = short(c.openDate);
  const cl = short(c.closeDate);
  const window = o && cl ? `${o} to ${cl}` : null;
  const asAt = c.totalSubscriptionAsAt ? ` as at ${figureTimeIst(new Date(c.totalSubscriptionAsAt))}` : '';
  const sub = c.status === 'OPEN' && c.totalSubscription != null ? `${Number(c.totalSubscription).toFixed(2)}x subscribed${asAt}` : null;
  return [window, sub].filter(Boolean).join(' · ') || null;
}

/** Saved slugs the home page does not list are fetched, so a saved IPO stays here after it lists. */
function useExtraCandidates(missing: string[]) {
  const key = missing.join(',');
  const [extra, setExtra] = useState<{ key: string; rows: WatchlistCandidate[] } | null>(null);
  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    fetch(`/api/ipos/watchlist?slugs=${encodeURIComponent(key)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => !cancelled && setExtra({ key, rows: Array.isArray(j?.data) ? j.data : [] }))
      .catch(() => !cancelled && setExtra({ key, rows: [] }));
    return () => {
      cancelled = true;
    };
  }, [key]);
  return { rows: extra?.key === key ? extra.rows : [], settled: !key || extra?.key === key };
}

/** "My IPOs": the reader's saved IPOs. Renders no cards when none are saved. */
export function MyIposStrip({ candidates }: { candidates: WatchlistCandidate[] }) {
  const { slugs, toggle } = useWatchlist();
  const bySlug = new Map(candidates.map((c) => [c.slug, c]));
  const extra = useExtraCandidates(slugs.filter((s) => !bySlug.has(s)));
  for (const row of extra.rows) bySlug.set(row.slug, row);
  const now = useCutoffNow();
  const saved = slugs
    .map((s) => bySlug.get(s))
    .filter((c): c is WatchlistCandidate => Boolean(c))
    .map((c) => (now == null ? c : { ...c, status: readerStatus(c.status, c.closeDate?.slice(0, 10), now) }));
  // The server and the first client render both carry the slot class, so it matches what the page script
  // reserved before paint. The space is released only after mount, once we know there is nothing to show.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const releaseSlot = mounted && saved.length === 0 && extra.settled;

  return (
    <div className={releaseSlot ? undefined : 'my-ipos-slot'} data-testid="my-ipos-slot">
      <script dangerouslySetInnerHTML={{ __html: RESERVE_SLOT_SCRIPT }} />
      {saved.length > 0 && (
        <section aria-labelledby="my-ipos-heading" className="mb-4" data-testid="my-ipos">
          <h2 id="my-ipos-heading" className="mb-2 text-lg font-semibold text-foreground">
            My IPOs
          </h2>
          <ul className="flex gap-3 overflow-x-auto pb-1">
            {saved.map((c) => {
              const detail = cardDetail(c);
              return (
                <li key={c.slug} className="flex min-w-[220px] max-w-[260px] shrink-0 items-start rounded-lg border bg-card">
                  <Link href={`/ipos/${c.slug}`} className="min-h-[44px] flex-1 p-3">
                    <span className="block text-sm font-medium">{c.companyName}</span>
                    <span className="block text-xs text-muted-foreground">{c.listingNotConfirmed ? 'Listing not confirmed' : (STATUS_LABEL[c.status] ?? c.status)}</span>
                    {detail && <span className="block text-xs text-muted-foreground">{detail}</span>}
                  </Link>
                  <button
                    type="button"
                    onClick={() => toggle(c.slug)}
                    aria-label={`Remove ${c.companyName} from My IPOs`}
                    className="flex h-11 w-11 shrink-0 items-center justify-center text-muted-foreground hover:text-foreground"
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
