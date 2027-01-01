'use client';

/**
 * /admin/overrides: W10b screen for admin field decisions (designlog D31, D13).
 * An admin VALUE is filed by the server as an ADMIN source row; this screen only chooses the decision
 * ("my value wins" or "use this source order"), previews it on the exact IPOs, and saves it with a reason.
 */
import { useCallback, useEffect, useState } from 'react';
import { adminDelete, adminFetch, adminGet } from '@/lib/admin/admin-api-client';

type Ipo = { id: string; name: string; slug: string; status: string; segment: string };
type Preview = { ipoId: string; companyName: string; shownValue: unknown; winnerSource: string | null; change: string };
type Active = { ipoId: string; companyName: string; field: string; decision: string; sourceOrder: string[] | null; adminFields: Record<string, { value?: unknown }> | null; reason: string; createdBy: string };

type FieldRow = {
  key: string;
  shownValue: unknown;
  winner: { source: string; ruleSet: string | null; reasonText: string | null; decidedAt: string | null } | null;
  override: { decision: string; sourceOrder: string[] | null; value: unknown; reason: string; by: string; at: string } | null;
};
type FieldView = { ipo: { id: string; name: string }; fields: FieldRow[] };

const NOT_USED = 'A saved source order for one IPO is not used by the site yet: it is kept and recorded, and changes no value on any page.';
const IST = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
// The API sends timestamps stored in UTC; one without a zone suffix is still UTC.
const istTime = (v: string) => `${IST.format(new Date(/[Z+]/.test(v) ? v : `${v.replace(' ', 'T')}Z`))} IST`;

const btn = 'min-h-11 min-w-11 px-4 rounded-lg font-medium';
const input = 'w-full min-h-11 rounded-lg bg-gray-900 border border-gray-600 px-3 text-white';
/** POST that keeps the server's own refusal reasons: a 400 carries issues[] and no error field. */
async function postDecision(body: unknown): Promise<{ rows?: Preview[]; saved?: number }> {
  const res = await adminFetch('/api/admin/overrides', { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
  const json = (await res.json().catch(() => ({}))) as { rows?: Preview[]; saved?: number; issues?: Array<{ message: string }>; error?: unknown };
  if (json.issues?.length) throw new Error(json.issues.map((i) => i.message).join('; '));
  if (!res.ok) throw new Error(typeof json.error === 'string' ? json.error : `Request failed with status ${res.status}`);
  return json;
}
const show = (v: unknown) => (v === null || v === undefined || v === '' ? 'blank' : String(v));

export default function AdminOverridesPage() {
  const [q, setQ] = useState('');
  const [ipos, setIpos] = useState<Ipo[]>([]);
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [fields, setFields] = useState<string[]>([]);
  const [sources, setSources] = useState<string[]>([]);
  const [limits, setLimits] = useState({ reasonMin: 15, groupMax: 200 });
  const [fieldKey, setFieldKey] = useState('');
  const [decision, setDecision] = useState<'ADMIN_WINS' | 'SOURCE_ORDER'>('ADMIN_WINS');
  const [value, setValue] = useState('');
  const [order, setOrder] = useState<string[]>([]);
  const [reason, setReason] = useState('');
  const [removeReason, setRemoveReason] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<Preview[] | null>(null);
  const [active, setActive] = useState<Active[]>([]);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<FieldView | null>(null);

  const loadActive = useCallback(async () => {
    try {
      setActive(((await adminGet('/api/admin/overrides?view=list')).data ?? []) as Active[]);
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : 'Could not load overrides' });
    }
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const [cat, src] = await Promise.all([adminGet('/api/admin/overrides?view=catalog'), adminGet('/api/admin/overrides?view=sources')]);
        setFields((cat.data ?? []) as string[]);
        setSources(src.data.sources);
        setOrder(src.data.sources);
        setLimits({ reasonMin: src.data.reasonMin, groupMax: src.data.groupMax });
      } catch (e) {
        setMessage({ ok: false, text: e instanceof Error ? e.message : 'Could not load the field list' });
      }
    })();
    void loadActive();
  }, [loadActive]);

  const search = async () => {
    setMessage(null);
    try {
      setIpos(((await adminGet(`/api/admin/overrides?view=ipos&q=${encodeURIComponent(q)}`)).data ?? []) as Ipo[]);
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : 'Search failed' });
    }
  };

  const showFields = async (ipoId: string) => {
    setMessage(null);
    try {
      setView((await adminGet(`/api/admin/overrides?view=fields&ipoId=${ipoId}`)).data as FieldView);
    } catch (e) {
      setView(null);
      setMessage({ ok: false, text: e instanceof Error ? e.message : 'Could not load the fields' });
    }
  };

  const ids = Object.keys(picked);
  const body = (action: 'preview' | 'save') => ({
    action, fieldKey, decision, reason, ipoIds: ids,
    ...(decision === 'ADMIN_WINS' ? { value } : { sourceOrder: order }),
  });
  const ready = ids.length > 0 && ids.length <= limits.groupMax && !!fieldKey && reason.trim().length >= limits.reasonMin && (decision === 'SOURCE_ORDER' ? order.length > 0 : value.trim() !== '');

  const run = async (action: 'preview' | 'save') => {
    setBusy(true);
    setMessage(null);
    try {
      const res = await postDecision(body(action));
      if (action === 'preview') setPreview(res.rows ?? []);
      else {
        setMessage({ ok: true, text: `Saved ${res.saved} override${res.saved === 1 ? '' : 's'}.` });
        setPreview(null);
        await loadActive();
        if (view) await showFields(view.ipo.id);
      }
    } catch (e) {
      setPreview(null);
      setMessage({ ok: false, text: e instanceof Error ? e.message : 'Request failed' });
    } finally {
      setBusy(false);
    }
  };

  const remove = async (a: Active) => {
    const key = `${a.ipoId}-${a.field}`;
    const why = removeReason[key]?.trim() ?? '';
    if (why.length < limits.reasonMin) return;
    if (!window.confirm(`Remove the override on ${a.field} for ${a.companyName}? Its admin value is deleted too.`)) return;
    try {
      await adminDelete('/api/admin/overrides', { ipoId: a.ipoId, field: a.field, reason: why });
      setRemoveReason((r) => ({ ...r, [key]: '' }));
      await loadActive();
      if (view) await showFields(view.ipo.id);
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : 'Remove failed' });
    }
  };

  const move = (i: number, d: number) => {
    const next = [...order];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    setOrder(next);
    setPreview(null);
  };
  const edit = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setPreview(null);
  };

  return (
    <div className="space-y-6 max-w-3xl">
      <div>
        <h1 className="text-2xl sm:text-3xl font-bold text-white">Field overrides</h1>
        <p className="text-gray-400 mt-1 text-sm">
          Choose how one field is decided for the IPOs you pick: your value wins, or sources are used in an order you set. Rank rules never
          change other IPOs; only this previewed action does.
        </p>
      </div>
      {message ? (
        <div role="status" className={`rounded-lg p-3 border ${message.ok ? 'bg-green-900/30 border-green-600 text-green-300' : 'bg-red-900/30 border-red-600 text-red-300'}`}>{message.text}</div>
      ) : null}

      <section className="bg-gray-800 rounded-lg p-4 space-y-3">
        <h2 className="text-lg font-semibold text-white">1. Pick IPOs ({ids.length} picked, up to {limits.groupMax})</h2>
        <div className="flex gap-2">
          <input aria-label="Search IPO name" className={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Company name" />
          <button type="button" className={`${btn} bg-blue-600 text-white`} onClick={() => void search()}>Search</button>
        </div>
        <ul className="max-h-64 overflow-y-auto divide-y divide-gray-700">
          {ipos.map((i) => (
            <li key={i.id} className="flex items-center gap-2">
              <label className="flex flex-1 min-w-0 items-center gap-3 min-h-11 py-1 text-gray-200">
                <input type="checkbox" className="h-5 w-5 shrink-0" checked={i.id in picked}
                  onChange={(e) => { const n = { ...picked }; if (e.target.checked) n[i.id] = i.name; else delete n[i.id]; setPicked(n); setPreview(null); }} />
                <span className="min-w-0 break-words">{i.name} <span className="text-gray-400 text-xs">{i.segment} · {i.status}</span></span>
              </label>
              <button type="button" aria-label={`Show fields of ${i.name}`} className={`${btn} shrink-0 bg-gray-700 text-white`} onClick={() => void showFields(i.id)}>Fields</button>
            </li>
          ))}
        </ul>
        {ids.length ? <p className="text-sm text-gray-300 break-words">Picked: {Object.values(picked).join(', ')}</p> : null}
      </section>

      {view ? (
        <section className="bg-gray-800 rounded-lg p-4 space-y-3" data-testid="field-view">
          <div className="flex items-start gap-3">
            <h2 className="flex-1 min-w-0 text-lg font-semibold text-white break-words">Fields of {view.ipo.name}</h2>
            <button type="button" className={`${btn} shrink-0 bg-gray-700 text-white`} onClick={() => setView(null)}>Close</button>
          </div>
          <ul className="max-h-96 overflow-y-auto divide-y divide-gray-700">
            {[...view.fields].sort((a, b) => Number(!!b.override) - Number(!!a.override)).map((f) => (
              <li key={f.key} className="py-2 text-sm text-gray-200 break-words">
                <div className="font-medium">{f.key}: {show(f.shownValue)}</div>
                <div className="text-gray-400">
                  {f.winner
                    ? `Winner ${f.winner.source}${f.winner.ruleSet ? `, rule ${f.winner.ruleSet}` : ''}${f.winner.reasonText ? ` (${f.winner.reasonText})` : ''}`
                    : 'No winner recorded'}
                </div>
                {f.override ? (
                  <div className="text-yellow-200">
                    <div>{f.override.decision === 'ADMIN_WINS' ? `Admin value: ${show(f.override.value)}` : `Own source order: ${(f.override.sourceOrder ?? []).join(' > ')}`}</div>
                    <div>{f.override.reason} ({f.override.by}, {istTime(f.override.at)})</div>
                    {f.override.decision === 'SOURCE_ORDER' ? <div>Not used by the site yet.</div> : null}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="bg-gray-800 rounded-lg p-4 space-y-3">
        <h2 className="text-lg font-semibold text-white">2. Field and decision</h2>
        <select aria-label="Field" className={input} value={fieldKey} onChange={(e) => edit(setFieldKey)(e.target.value)}>
          <option value="">Choose a field</option>
          {fields.map((f) => <option key={f} value={f}>{f}</option>)}
        </select>
        <fieldset className="space-y-2">
          <legend className="sr-only">Decision</legend>
          {([['ADMIN_WINS', 'My value wins'], ['SOURCE_ORDER', 'Use this source order']] as const).map(([k, label]) => (
            <label key={k} className="flex items-center gap-3 min-h-11 text-gray-200">
              <input type="radio" name="decision" className="h-5 w-5" checked={decision === k} onChange={() => edit(setDecision)(k)} />
              {label}
            </label>
          ))}
        </fieldset>
        {decision === 'ADMIN_WINS' ? (
          <input aria-label="Value" className={input} value={value} onChange={(e) => edit(setValue)(e.target.value)} placeholder="Value (dates as YYYY-MM-DD)" />
        ) : (
          <>
          <p role="note" className="rounded-lg p-3 border bg-yellow-900/30 border-yellow-600 text-yellow-200 text-sm" data-testid="order-not-used">{NOT_USED}</p>
          <ol className="space-y-2" aria-label="Source order, first wins">
            {order.map((s, i) => (
              <li key={s} className="flex items-center gap-2 text-gray-200">
                <span className="w-6 text-gray-400">{i + 1}.</span>
                <span className="flex-1 min-w-0 break-words">{s}</span>
                <button type="button" aria-label={`Move ${s} up`} disabled={i === 0} className={`${btn} bg-gray-700 text-white disabled:opacity-40`} onClick={() => move(i, -1)}>↑</button>
                <button type="button" aria-label={`Move ${s} down`} disabled={i === order.length - 1} className={`${btn} bg-gray-700 text-white disabled:opacity-40`} onClick={() => move(i, 1)}>↓</button>
                <button type="button" aria-label={`Leave out ${s}`} className={`${btn} bg-red-700 text-white`} onClick={() => edit(setOrder)(order.filter((x) => x !== s))}>✕</button>
              </li>
            ))}
          </ol>
          {sources.some((s) => !order.includes(s)) ? (
            <div className="flex flex-wrap gap-2">
              {sources.filter((s) => !order.includes(s)).map((s) => (
                <button key={s} type="button" aria-label={`Add ${s}`} className={`${btn} bg-gray-700 text-white`} onClick={() => edit(setOrder)([...order, s])}>+ {s}</button>
              ))}
            </div>
          ) : null}
          </>
        )}
        <textarea aria-label="Reason" className={`${input} py-2 min-h-24`} value={reason} onChange={(e) => edit(setReason)(e.target.value)} placeholder={`Why (at least ${limits.reasonMin} characters)`} />
        <p className="text-xs text-gray-400">{reason.trim().length} / {limits.reasonMin} characters</p>
        <button type="button" disabled={!ready || busy || sources.length === 0} className={`${btn} w-full sm:w-auto bg-blue-600 text-white disabled:opacity-40`} onClick={() => void run('preview')}>Preview</button>
      </section>

      {preview ? (
        <section className="bg-gray-800 rounded-lg p-4 space-y-3" data-testid="override-preview">
          <h2 className="text-lg font-semibold text-white">3. Preview</h2>
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm text-gray-200">
              <thead><tr className="text-left text-gray-400"><th className="pr-3 py-1">IPO</th><th className="pr-3">Shown now</th><th className="pr-3">Winner now</th><th>Change</th></tr></thead>
              <tbody>
                {preview.map((r) => (
                  <tr key={r.ipoId} className="border-t border-gray-700">
                    <td className="pr-3 py-2">{r.companyName}</td><td className="pr-3">{show(r.shownValue)}</td><td className="pr-3">{r.winnerSource ?? 'none'}</td><td>{r.change.replace(/_/g, ' ').toLowerCase()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <button type="button" disabled={busy} className={`${btn} w-full sm:w-auto bg-green-600 text-white disabled:opacity-40`} onClick={() => void run('save')}>Save for {preview.filter((r) => r.change !== 'NO_CHANGE').length} IPO(s)</button>
        </section>
      ) : null}

      <section className="bg-gray-800 rounded-lg p-4 space-y-3">
        <h2 className="text-lg font-semibold text-white">Active overrides</h2>
        {active.length === 0 ? <p className="text-gray-400 text-sm">None.</p> : (
          <ul className="divide-y divide-gray-700" data-testid="active-overrides">
            {active.map((a) => (
              <li key={`${a.ipoId}-${a.field}`} className="py-2 space-y-2">
                <div className="min-w-0 text-sm text-gray-200 break-words">
                  <div className="font-medium">{a.companyName} · {a.field}</div>
                  <div>{a.decision === 'ADMIN_WINS' ? `Value: ${show(a.adminFields?.[a.field.split('.')[1]]?.value)}` : `Order: ${(a.sourceOrder ?? []).join(' > ')}`}</div>
                  {a.decision === 'SOURCE_ORDER' ? <div className="text-yellow-200">Not used by the site yet.</div> : null}
                  <div className="text-gray-400">{a.reason} ({a.createdBy})</div>
                </div>
                <textarea aria-label={`Reason to remove ${a.field} for ${a.companyName}`} className={`${input} py-2 min-h-16`} value={removeReason[`${a.ipoId}-${a.field}`] ?? ''} onChange={(e) => setRemoveReason((r) => ({ ...r, [`${a.ipoId}-${a.field}`]: e.target.value }))} placeholder={`Why remove (at least ${limits.reasonMin} characters)`} />
                <div className="flex items-center gap-3">
                  <button type="button" disabled={(removeReason[`${a.ipoId}-${a.field}`]?.trim().length ?? 0) < limits.reasonMin} className={`${btn} bg-red-700 text-white disabled:opacity-40`} onClick={() => void remove(a)}>Remove</button>
                  <span className="text-xs text-gray-400">{removeReason[`${a.ipoId}-${a.field}`]?.trim().length ?? 0} / {limits.reasonMin} characters</span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
