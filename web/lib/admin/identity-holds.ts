/**
 * Held identity claims (OD-256): the admin reads every open one with its age, decides it, and edits the limits.
 * A decision closes the claim only; it changes no IPO value. For an early-page hold (OD-255) it also says whether
 * the record is that page, which the next run of the join follows.
 */
import { sql } from 'drizzle-orm';
import { getDb } from '@/lib/db';
import { DEFAULT_IDENTITY_RULES, EARLY_HOLD_MARK, holdAgeDays, identityRulesFrom } from '@ipodhan/shared/write-path';

export const DECISION_NOTE_MIN = 10;
export const HOLD_NOT_OPEN = 'this claim is no longer open';
/** The limits an admin edits here; the score points stay in the same table and are not edited on this screen. */
export const EDITABLE_IDENTITY_RULES = ['hold.listed_escalate_days', 'hold.expire_days', 'link.min_score', 'link.min_margin', 'link.name_min'] as const;
/** Outside its range a limit is a typo, not a tuning: it would pass every link, stop every link or silence the holds. */
const RANGES: Record<(typeof EDITABLE_IDENTITY_RULES)[number], [number, number]> = {
  'hold.listed_escalate_days': [1, 30],
  'hold.expire_days': [7, 180],
  'link.min_score': [6, 20],
  'link.min_margin': [1, 10],
  'link.name_min': [0.6, 0.95],
};

export interface IdentityHoldView {
  id: string;
  incomingSlug: string;
  company: string;
  reason: string;
  candidates: string[];
  /** Set only on an early-page hold: the pages the record can be said to be. */
  earlyPages: Array<{ id: string; slug: string; name: string }> | null;
  status: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
  ageDays: number;
  escalated: boolean;
  state: string;
  note: string | null;
}

const rowsOf = <T>(res: unknown): T[] => (res as { rows?: T[] }).rows ?? (res as T[]);
// Stored times are naive UTC: read as text and marked UTC, never through the server's local zone.
const utc = (v: unknown): Date => new Date(`${String(v).replace(' ', 'T')}Z`);

const candidatesOf = (v: unknown): Array<{ id: string; slug: string; name: string }> =>
  (Array.isArray(v) ? v : []).map((c: { id?: unknown; slug?: unknown; companyName?: unknown }) => ({
    id: String(c.id ?? ''), slug: String(c.slug ?? ''), name: String(c.companyName ?? c.slug ?? ''),
  }));

export async function listIdentityHolds(now = new Date()): Promise<{ open: IdentityHoldView[]; closed: IdentityHoldView[] }> {
  const read = async (where: ReturnType<typeof sql>) =>
    rowsOf<Record<string, unknown>>(await getDb().execute(sql`
      SELECT h.id::text AS id, h.incoming_slug AS "incomingSlug", h.claim->>'companyName' AS company, h.reason, h.candidates,
             i.status::text AS status, h.first_seen_at::text AS "firstSeenAt", h.last_seen_at::text AS "lastSeenAt",
             h.escalated_at IS NOT NULL AS escalated, h.state, h.decision_note AS note
        FROM identity_holds h LEFT JOIN ipos i ON i.id = h.ipo_id
       WHERE ${where}`)).map((r): IdentityHoldView => ({
      id: String(r.id),
      incomingSlug: String(r.incomingSlug),
      company: String(r.company ?? r.incomingSlug),
      reason: String(r.reason),
      candidates: candidatesOf(r.candidates).map((c) => c.slug).filter(Boolean),
      earlyPages: String(r.reason).includes(EARLY_HOLD_MARK) ? candidatesOf(r.candidates) : null,
      status: (r.status as string | null) ?? null,
      firstSeenAt: utc(r.firstSeenAt).toISOString(),
      lastSeenAt: utc(r.lastSeenAt).toISOString(),
      ageDays: holdAgeDays(utc(r.firstSeenAt), now),
      escalated: r.escalated === true,
      state: String(r.state),
      note: (r.note as string | null) ?? null,
    }));
  return {
    open: await read(sql`h.state = 'OPEN' ORDER BY h.first_seen_at`),
    closed: await read(sql`h.state <> 'OPEN' ORDER BY h.closed_at DESC LIMIT 20`),
  };
}

export async function listIdentityLimits(): Promise<Array<{ key: string; value: number }>> {
  const rules = identityRulesFrom(rowsOf<{ ruleKey: string; value: string }>(await getDb().execute(sql`SELECT rule_key AS "ruleKey", value FROM identity_rules`)));
  return EDITABLE_IDENTITY_RULES.map((key) => ({ key, value: rules[key] }));
}

export type HoldDecision = { outcome: 'same'; ipoId: string } | { outcome: 'different' };

/** Returns null when saved, else why it was refused. An early-page hold must carry an outcome, or the record stays held for ever. */
export async function decideIdentityHold(id: string, note: string, adminId: string, decision?: HoldDecision): Promise<string | null> {
  return getDb().transaction(async (tx) => {
    const hold = rowsOf<{ reason: string; candidates: unknown }>(await tx.execute(sql`
      SELECT reason, candidates FROM identity_holds WHERE id::text = ${id} AND state = 'OPEN' FOR UPDATE`))[0];
    if (!hold) return HOLD_NOT_OPEN;
    const early = hold.reason.includes(EARLY_HOLD_MARK);
    if (early !== !!decision) return early ? 'say whether this is the same company or a different one' : 'this claim takes no company answer';
    if (decision?.outcome === 'same') {
      if (!candidatesOf(hold.candidates).some((c) => c.id === decision.ipoId)) return 'that page is not one of the pages of this claim';
      const page = rowsOf(await tx.execute(sql`SELECT 1 FROM ipos WHERE id::text = ${decision.ipoId} AND hidden_at IS NULL AND status <> 'WITHDRAWN'`));
      if (page.length === 0) return 'that page is hidden, withdrawn or gone, so nothing can join it';
    }
    await tx.execute(sql`
      UPDATE identity_holds SET state = 'DECIDED', closed_at = now(), decision_note = ${note}, user_id = ${adminId}
             ${decision ? sql`, claim = claim || ${JSON.stringify({ decision })}::jsonb` : sql``}
       WHERE id::text = ${id}`);
    return null;
  });
}

export async function saveIdentityLimit(key: string, value: number, reason: string, adminId: string, adminName: string): Promise<string | null> {
  if (!(EDITABLE_IDENTITY_RULES as readonly string[]).includes(key)) return 'this limit cannot be edited here';
  const editable = key as (typeof EDITABLE_IDENTITY_RULES)[number];
  const [min, max] = RANGES[editable];
  if (!Number.isFinite(value) || value < min || value > max) return `value must be between ${min} and ${max}`;
  const start = DEFAULT_IDENTITY_RULES[editable];
  await getDb().transaction(async (tx) => {
    const old = rowsOf<{ value: string }>(await tx.execute(sql`SELECT value FROM identity_rules WHERE rule_key = ${key} FOR UPDATE`))[0]?.value ?? String(start);
    await tx.execute(sql`
      INSERT INTO identity_rules (rule_key, value, user_id, updated_by, updated_at) VALUES (${key}, ${value}, ${adminId}, ${adminName.slice(0, 100)}, now())
      ON CONFLICT (rule_key) DO UPDATE SET value = excluded.value, user_id = excluded.user_id, updated_by = excluded.updated_by, updated_at = now()`);
    await tx.execute(sql`
      INSERT INTO audit_logs (admin_user, action_type, table_name, field_name, old_value, new_value, details, success)
      VALUES (${adminName.slice(0, 100)}, 'IDENTITY_LIMIT_CHANGED', 'identity_rules', ${key}, ${old}, ${String(value)}, ${JSON.stringify({ reason })}::jsonb, true)`);
  });
  return null;
}
