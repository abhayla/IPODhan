'use client';

/**
 * /admin/rank-rules: W10c screen for the source rank table (designlog D3, D6, D31).
 * One row per rule set and field group. Pick a rule, give each source a tier number (equal numbers =
 * equal rank, tier 1 wins), preview, then save with a reason. The server refuses any edit the resolver's
 * loader would refuse, and records old order, new order, reason and who.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { adminFetch, adminGet } from '@/lib/admin/admin-api-client';

type Rule = { ruleSet: string; fieldGroup: string; tiers: string[][]; updatedBy: string; updatedAt: string };
type Change = {
  id: string; ruleSet: string; fieldGroup: string | null; fieldKey: string | null; companyName: string | null;
  oldOrder: unknown; newOrder: unknown; changedBy: string; reason: string; changedAt: string;
};
type Affected = { total: number; names: string[] };
type Limits = { ruleSets: string[]; fieldGroups: string[]; sources: string[]; reasonMin: number };

const btn = 'min-h-11 min-w-11 px-4 rounded-lg font-medium';
const input = 'w-full min-h-11 rounded-lg bg-gray-900 border border-gray-600 px-3 text-white';
const IST = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
const label = (s: string) => s.replace(/_/g, ' ').toLowerCase();
const key = (r: { ruleSet: string; fieldGroup: string }) => `${r.ruleSet}.${r.fieldGroup}`;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

async function post(body: unknown): Promise<{ affected?: Affected }> {
  const res = await adminFetch('/api/admin/rank-rules', { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
  const json = (await res.json().catch(() => ({}))) as { issues?: Array<{ message: string }>; error?: unknown; affected?: Affected };
  if (json.issues?.length) throw new Error(json.issues.map((i) => i.message).join('; '));
  if (!res.ok) throw new Error(typeof json.error === 'string' ? json.error : `Request failed with status ${res.status}`);
  return json;
}

const toDraft = (tiers: string[][]): Record<string, number> => Object.fromEntries(tiers.flatMap((t, i) => t.map((s) => [s, i + 1])));
function toTiers(draft: Record<string, number>, sources: string[]): string[][] {
  const levels = [...new Set(Object.values(draft))].sort((a, b) => a - b);
  return levels.map((n) => sources.filter((s) => draft[s] === n));
}
const showTiers = (t: string[][]) => t.map((x) => (x.length > 1 ? `(${x.join(' = ')})` : x[0])).join(' > ');
/** A recorded order is the table's tiers (list of lists) or one IPO's own order (flat list). */
const showOrder = (o: unknown): string =>
  Array.isArray(o) && o.length ? showTiers(o.map((x) => (Array.isArray(x) ? x : [String(x)]))) : 'none';

export default function AdminRankRulesPage() {
  const [rules, setRules] = useState<Rule[]>([]);
  const [limits, setLimits] = useState<Limits>({ ruleSets: [], fieldGroups: [], sources: [], reasonMin: 15 });
  const [open, setOpen] = useState<Rule | null>(null);
  const [draft, setDraft] = useState<Record<string, number>>({});
  const [reason, setReason] = useState('');
  const [affected, setAffected] = useState<Affected | null>(null);
  const [changes, setChanges] = useState<Change[]>([]);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [editable, setEditable] = useState(true);

  const load = useCallback(async () => {
    try {
      const d = (await adminGet('/api/admin/rank-rules')).data as { rules: Rule[]; limits: Limits; editable: boolean; changes?: Change[] };
      setChanges(d.changes ?? []);
      setEditable(d.editable);
      setRules(d.rules);
      setLimits(d.limits);
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : 'Could not load the rank table' });
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const newTiers = useMemo(() => toTiers(draft, limits.sources), [draft, limits.sources]);
  const changed = open ? !same(open.tiers, newTiers) : false;
  const ready = !!open && changed && newTiers.length > 0 && reason.trim().length >= limits.reasonMin;
  const body = (action: 'preview' | 'save') => ({ action, ruleSet: open!.ruleSet, fieldGroup: open!.fieldGroup, tiers: newTiers, expectedOldTiers: open!.tiers, reason });

  const start = (r: Rule) => { setOpen(r); setDraft(toDraft(r.tiers)); setReason(''); setAffected(null); setMessage(null); };
  const edit = (next: Record<string, number>) => { setDraft(next); setAffected(null); };
  const run = async (action: 'preview' | 'save') => {
    setBusy(true);
    setMessage(null);
    try {
      const res = await post(body(action));
      if (action === 'preview') setAffected(res.affected ?? { total: 0, names: [] });
      else {
        setMessage({ ok: true, text: `Saved ${open!.ruleSet} ${label(open!.fieldGroup)}.` });
        setOpen(null);
        await load();
      }
    } catch (e) {
      setAffected(null);
      setMessage({ ok: false, text: e instanceof Error ? e.message : 'Request failed' });
    } finally {
      setBusy(false);
    }
  };

  const offered = limits.sources.filter((s) => s !== 'ANCHOR_REPORT' || open?.fieldGroup === 'anchor');
  const used = offered.filter((s) => s in draft).sort((a, b) => draft[a] - draft[b]);
  const unused = offered.filter((s) => !(s in draft));
  const maxTier = Math.max(1, used.length);

  return (
    <div className="space-y-6 max-w-3xl">
      <div>
        <h1 className="text-2xl sm:text-3xl font-bold text-white">Source rank rules</h1>
        <p className="text-gray-400 mt-1 text-sm">
          Which source wins a field, per exchange and board. Tier 1 wins; sources in the same tier tie and the later filing wins. Every change needs a reason and is logged
          with who made it. A saved change applies to every later decision that reads this table.
        </p>
      </div>
      {!editable ? (
        <div role="note" className="rounded-lg p-3 border bg-yellow-900/30 border-yellow-600 text-yellow-200 text-sm">
          Read-only here. The rank table is edited on production only, and staging receives production&apos;s table, so there is one writable copy.
        </div>
      ) : null}
      {message ? (
        <div role="status" className={`rounded-lg p-3 border ${message.ok ? 'bg-green-900/30 border-green-600 text-green-300' : 'bg-red-900/30 border-red-600 text-red-300'}`}>{message.text}</div>
      ) : null}

      {open ? (
        <section className="bg-gray-800 rounded-lg p-4 space-y-3" data-testid="rank-editor">
          <h2 className="text-lg font-semibold text-white break-words">Edit {open.ruleSet} · {label(open.fieldGroup)}</h2>
          <p className="text-sm text-gray-400 break-words">Now: {showTiers(open.tiers)}</p>
          <ul className="space-y-2" aria-label="Sources in use">
            {used.map((s) => (
              <li key={s} className="flex items-center gap-2 text-gray-200">
                <span className="flex-1 min-w-0 break-words">{s}</span>
                <select aria-label={`Tier of ${s}`} className="min-h-11 rounded-lg bg-gray-900 border border-gray-600 px-2 text-white" value={draft[s]}
                  onChange={(e) => edit({ ...draft, [s]: Number(e.target.value) })}>
                  {Array.from({ length: maxTier }, (_, i) => <option key={i + 1} value={i + 1}>Tier {i + 1}</option>)}
                </select>
                <button type="button" aria-label={`Remove ${s}`} className={`${btn} bg-red-700 text-white`}
                  onClick={() => { const n = { ...draft }; delete n[s]; edit(n); }}>✕</button>
              </li>
            ))}
          </ul>
          {unused.length ? (
            <div>
              <p className="text-sm text-gray-400 mb-1">Not used here (tap to add as the last tier)</p>
              <div className="flex flex-wrap gap-2">
                {unused.map((s) => (
                  <button key={s} type="button" aria-label={`Add ${s}`} className={`${btn} bg-gray-700 text-white`} onClick={() => edit({ ...draft, [s]: maxTier + (used.length ? 1 : 0) })}>+ {s}</button>
                ))}
              </div>
            </div>
          ) : null}
          <p className="text-sm text-gray-300 break-words" data-testid="new-order">New: {newTiers.length ? showTiers(newTiers) : 'nothing ranked'}</p>
          <textarea aria-label="Reason" className={`${input} py-2 min-h-24`} value={reason} onChange={(e) => { setReason(e.target.value); setAffected(null); }} placeholder={`Why (at least ${limits.reasonMin} characters)`} />
          <p className="text-xs text-gray-400">{reason.trim().length} / {limits.reasonMin} characters</p>
          <div className="flex flex-col sm:flex-row gap-2">
            <button type="button" disabled={!ready || busy} className={`${btn} bg-blue-600 text-white disabled:opacity-40`} onClick={() => void run('preview')}>Check</button>
            <button type="button" disabled={!ready || !affected || busy} className={`${btn} bg-green-600 text-white disabled:opacity-40`} onClick={() => void run('save')}>Save</button>
            <button type="button" className={`${btn} bg-gray-700 text-white`} onClick={() => setOpen(null)}>Cancel</button>
          </div>
          {affected ? (
            <div role="status" className="text-sm space-y-1" data-testid="rank-affected">
              <p className="text-green-300">The table stays valid with this change. Save to apply it.</p>
              <p className="text-gray-200">
                {affected.total === 0
                  ? `No open, upcoming or recently closed IPO uses ${open.ruleSet} today.`
                  : `IPOs it touches (open, upcoming, closed in the last 7 days): ${affected.total}.`}
              </p>
              {affected.names.length ? (
                <p className="text-gray-300 break-words">
                  {affected.names.join(', ')}
                  {affected.total > affected.names.length ? ` and ${affected.total - affected.names.length} more` : ''}
                </p>
              ) : null}
              <p className="text-gray-400">Saving rewrites no value. Past IPOs (closed more than 7 days ago) are not changed by this save.</p>
            </div>
          ) : null}
        </section>
      ) : null}

      <section className="bg-gray-800 rounded-lg p-4 space-y-2">
        <h2 className="text-lg font-semibold text-white">List of changes (newest first)</h2>
        {changes.length === 0 ? <p className="text-gray-400 text-sm">No change recorded yet.</p> : (
          <ul className="max-h-96 overflow-y-auto divide-y divide-gray-700" data-testid="rank-changes">
            {changes.map((c) => (
              <li key={c.id} className="py-2 text-sm text-gray-200 break-words">
                <div className="font-medium">
                  {c.companyName ? `${c.companyName} · ${c.fieldKey}` : `Whole table · ${c.ruleSet} ${label(c.fieldGroup ?? '')}`}
                </div>
                <div>Old: {showOrder(c.oldOrder)}</div>
                <div>New: {showOrder(c.newOrder)}</div>
                <div className="text-gray-400">{c.reason}</div>
                <div className="text-gray-400 text-xs">{c.changedBy} · {IST.format(new Date(c.changedAt))} IST</div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {limits.ruleSets.map((set) => (
        <section key={set} className="bg-gray-800 rounded-lg p-4 space-y-2" data-testid={`rules-${set}`}>
          <h2 className="text-lg font-semibold text-white">{set}</h2>
          <ul className="divide-y divide-gray-700">
            {rules.filter((r) => r.ruleSet === set).map((r) => (
              <li key={key(r)} className="py-2 flex items-start gap-3">
                <div className="flex-1 min-w-0 text-sm text-gray-200 break-words">
                  <div className="font-medium">{label(r.fieldGroup)}</div>
                  <div>{showTiers(r.tiers)}</div>
                  <div className="text-gray-400 text-xs">{r.updatedBy} · {IST.format(new Date(`${r.updatedAt}`))} IST</div>
                </div>
                {editable ? <button type="button" aria-label={`Edit ${set} ${r.fieldGroup}`} className={`${btn} bg-blue-600 text-white`} onClick={() => start(r)}>Edit</button> : null}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
