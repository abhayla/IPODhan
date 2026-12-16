'use client';

import { Star } from 'lucide-react';
import { useWatchlist } from '@/lib/watchlist/use-watchlist';

export function WatchlistButton({ slug, companyName }: { slug: string; companyName: string }) {
  const { slugs, toggle } = useWatchlist();
  const saved = slugs.includes(slug);

  return (
    <button
      type="button"
      onClick={() => toggle(slug)}
      aria-pressed={saved}
      aria-label={saved ? `Remove ${companyName} from My IPOs` : `Add ${companyName} to My IPOs`}
      data-testid="watchlist-button"
      className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-md border px-4 text-sm font-medium hover:bg-muted"
    >
      <Star className={`h-4 w-4 ${saved ? 'fill-amber-400 text-amber-500' : ''}`} aria-hidden="true" />
      {saved ? 'In My IPOs' : 'Add to My IPOs'}
    </button>
  );
}
