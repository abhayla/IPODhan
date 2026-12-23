'use client';

/**
 * /admin/refused-values: every value a check refused and that is still open, so a person can compare it with the
 * document. A row closes by itself once a value for that field passes.
 */
import { useEffect, useState } from 'react';
import { adminGet } from '@/lib/admin/admin-api-client';
import type { RefusedValueView } from '@/lib/admin/refused-values';

type Data = { items: RefusedValueView[]; total: number };

const IST = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });

export default function AdminRefusedValuesPage() {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    adminGet('/api/admin/refused-values')
      .then((res) => setData(res.data as Data))
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not load refused values'));
  }, []);

  return (
    <div className="space-y-6 max-w-3xl">
      <div>
        <h1 className="text-2xl sm:text-3xl font-bold text-white">Refused values</h1>
        <p className="text-gray-400 mt-1 text-sm">
          Values a check kept off the site. The page shows &quot;Not available yet&quot; where one leaves a blank. A row
          closes by itself once a value for that field passes.
        </p>
      </div>
      {error ? <div role="status" className="rounded-lg p-3 border bg-red-900/30 border-red-600 text-red-300">{error}</div> : null}
      {data && data.total === 0 ? <p className="text-gray-400 text-sm">Nothing is refused.</p> : null}
      {data && data.total > 0 ? (
        <p className="text-gray-400 text-sm">
          {data.total > data.items.length ? `Showing ${data.items.length} of ${data.total}` : `${data.total} open`}. Upcoming,
          open and closed IPOs first.
        </p>
      ) : null}
      <ul className="space-y-3" data-testid="refused-values">
        {data?.items.map((r) => (
          <li key={r.id} className="bg-gray-800 rounded-lg p-4 space-y-1 text-sm text-gray-200">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <a href={`/ipos/${r.slug}`} className="inline-flex min-h-11 items-center font-medium text-white underline break-words min-w-0">
                {r.company}
              </a>
              <span className="rounded-full border border-gray-600 px-2 py-0.5 text-xs whitespace-nowrap">{r.status.toLowerCase()}</span>
            </div>
            <p className="break-all font-mono text-xs text-gray-300">{r.field}</p>
            <p className="break-words">
              Value read: <span className="font-semibold break-all">{r.value ?? 'nothing'}</span>
            </p>
            <p className="break-words text-gray-300">{r.cause}</p>
            <p className="break-all text-xs text-gray-400">{r.rule} · {IST.format(new Date(r.occurredAt))} IST</p>
          </li>
        ))}
      </ul>
    </div>
  );
}
