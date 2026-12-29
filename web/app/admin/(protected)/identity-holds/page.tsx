'use client';

/**
 * /admin/identity-holds (OD-256): every record the system could not tie to one IPO, with its age, until a person
 * decides it or it resolves itself. Deciding closes the claim; it changes no IPO value. An early-page claim is
 * answered with "same company" or "different company", which the next run follows.
 */
import { useCallback, useEffect, useState } from 'react';
import { adminFetch, adminGet } from '@/lib/admin/admin-api-client';
import type { IdentityHoldView } from '@/lib/admin/identity-holds';

type Data = { open: IdentityHoldView[]; closed: IdentityHoldView[]; limits: Array<{ key: string; value: number }>; noteMin: number };

const btn = 'min-h-11 min-w-11 px-4 rounded-lg font-medium';
const input = 'w-full min-h-11 rounded-lg bg-gray-900 border border-gray-600 px-3 text-white';
const IST = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
const LIMIT_LABELS: Record<string, string> = {
  'hold.listed_escalate_days': 'Days before a listed IPO claim is announced',
  'hold.expire_days': 'Days of silence before a claim closes',
  'link.min_score': 'Lowest page score that links',
  'link.min_margin': 'Lead needed over the next page',
  'link.name_min': 'Lowest name likeness (0 to 1)',
};

export default function AdminIdentityHoldsPage() {
  const [data, setData] = useState<Data | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [values, setValues] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setData((await adminGet('/api/admin/identity-holds')).data as Data);
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : 'Could not load held claims' });
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const post = async (body: unknown, done: string) => {
    setBusy(true);
    setMessage(null);
    try {
      const res = await adminFetch('/api/admin/identity-holds', { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
      const json = (await res.json().catch(() => ({}))) as { error?: unknown };
      if (!res.ok) throw new Error(typeof json.error === 'string' ? json.error : `Request failed with status ${res.status}`);
      setMessage({ ok: true, text: done });
      await load();
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : 'Request failed' });
    } finally {
      setBusy(false);
    }
  };
  const noteMin = data?.noteMin ?? 10;

  return (
    <div className="space-y-6 max-w-3xl">
      <div>
        <h1 className="text-2xl sm:text-3xl font-bold text-white">Held claims</h1>
        <p className="text-gray-400 mt-1 text-sm">
          Records that could not be tied to one IPO. Nothing from them is shown to readers. A claim closes when you decide it, when the record finds its row, or after a long silence.
        </p>
      </div>
      {message ? (
        <div role="status" className={`rounded-lg p-3 border ${message.ok ? 'bg-green-900/30 border-green-600 text-green-300' : 'bg-red-900/30 border-red-600 text-red-300'}`}>{message.text}</div>
      ) : null}

      <section className="space-y-3" data-testid="open-holds">
        <h2 className="text-lg font-semibold text-white">Open ({data?.open.length ?? 0})</h2>
        {data && data.open.length === 0 ? <p className="text-gray-400 text-sm">No open claims.</p> : null}
        {data?.open.map((h) => (
          <article key={h.id} className="bg-gray-800 rounded-lg p-4 space-y-2 text-sm text-gray-200">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="font-medium text-white break-words min-w-0">{h.company}</h3>
              <span className="rounded-full border border-yellow-600 text-yellow-200 px-2 py-0.5 text-xs whitespace-nowrap">{h.ageDays} day{h.ageDays === 1 ? '' : 's'} old</span>
            </div>
            <p className="break-words">{h.reason}</p>
            <p className="text-gray-400 break-words">Against: {h.candidates.join(', ') || 'no row'}{h.status ? ` (${h.status.toLowerCase()})` : ''}</p>
            <p className="text-gray-400 text-xs">First seen {IST.format(new Date(h.firstSeenAt))} IST · last seen {IST.format(new Date(h.lastSeenAt))} IST{h.escalated ? ' · announced' : ''}</p>
            <textarea aria-label={`Decision note for ${h.company}`} className={`${input} py-2 min-h-20`} placeholder={`What you decided (at least ${noteMin} characters)`}
              value={notes[h.id] ?? ''} onChange={(e) => setNotes({ ...notes, [h.id]: e.target.value })} />
            {h.earlyPages ? (
              <div className="space-y-2">
                <p className="text-gray-400">Same company: the record joins that page on the next run. Different company: it is never joined to these pages.</p>
                <div className="flex flex-col sm:flex-row sm:flex-wrap gap-2">
                  {h.earlyPages.map((p) => (
                    <button key={p.id} type="button" disabled={busy || (notes[h.id] ?? '').trim().length < noteMin} className={`${btn} py-2 w-full sm:w-auto break-words bg-green-600 text-white disabled:opacity-40`}
                      onClick={() => void post({ action: 'decide', id: h.id, note: notes[h.id], outcome: 'same', ipoId: p.id }, `${h.company} will join ${p.name}.`)}>Same company as {p.name}</button>
                  ))}
                  <button type="button" disabled={busy || (notes[h.id] ?? '').trim().length < noteMin} className={`${btn} py-2 w-full sm:w-auto bg-blue-600 text-white disabled:opacity-40`}
                    onClick={() => void post({ action: 'decide', id: h.id, note: notes[h.id], outcome: 'different' }, `${h.company} is kept apart from ${h.earlyPages!.length === 1 ? 'that page' : 'those pages'}.`)}>Different company</button>
                </div>
              </div>
            ) : (
              <button type="button" disabled={busy || (notes[h.id] ?? '').trim().length < noteMin} className={`${btn} w-full sm:w-auto bg-green-600 text-white disabled:opacity-40`}
                onClick={() => void post({ action: 'decide', id: h.id, note: notes[h.id] }, `Closed the claim for ${h.company}.`)}>Mark decided</button>
            )}
          </article>
        ))}
      </section>

      <section className="bg-gray-800 rounded-lg p-4 space-y-3" data-testid="identity-limits">
        <h2 className="text-lg font-semibold text-white">Limits</h2>
        <textarea aria-label="Reason for a limit change" className={`${input} py-2 min-h-20`} placeholder={`Reason for a change (at least ${noteMin} characters)`}
          value={notes.limit ?? ''} onChange={(e) => setNotes({ ...notes, limit: e.target.value })} />
        <ul className="space-y-3">
          {data?.limits.map((l) => (
            <li key={l.key} className="flex flex-wrap items-center gap-2 text-sm text-gray-200">
              <label htmlFor={l.key} className="flex-1 min-w-40 break-words">{LIMIT_LABELS[l.key] ?? l.key}</label>
              <input id={l.key} inputMode="decimal" className={`${input} !w-24`} value={values[l.key] ?? String(l.value)} onChange={(e) => setValues({ ...values, [l.key]: e.target.value })} />
              <button type="button" disabled={busy || (notes.limit ?? '').trim().length < noteMin || (values[l.key] ?? String(l.value)) === String(l.value)}
                className={`${btn} bg-blue-600 text-white disabled:opacity-40`}
                onClick={() => void post({ action: 'limit', key: l.key, value: values[l.key], note: notes.limit }, 'Limit saved.')}>Save</button>
            </li>
          ))}
        </ul>
      </section>

      {data?.closed.length ? (
        <section className="bg-gray-800 rounded-lg p-4 space-y-2" data-testid="closed-holds">
          <h2 className="text-lg font-semibold text-white">Recently closed</h2>
          <ul className="divide-y divide-gray-700">
            {data.closed.map((h) => (
              <li key={h.id} className="py-2 text-sm text-gray-200 break-words">
                <span className="font-medium">{h.company}</span> · {h.state.toLowerCase()}{h.note ? ` · ${h.note}` : ''}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
