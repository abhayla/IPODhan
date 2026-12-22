// OD-256 (live path): every held claim is a durable record. Each cycle the holds the save path wrote to
// audit_logs are copied into identity_holds, every open one is re-checked, and an overdue one is announced.
import { sql } from 'drizzle-orm';
import { evaluateHold, holdAgeDays, type IdentityRules } from '@ipodhan/shared/write-path';
import { sqlRows, type IdentityDb } from './identity-db.js';

export interface HoldCycleResult { open: number; closed: Array<{ slug: string; state: string }>; escalated: string[]; notifyFailed: string[] }

/** Insert new claims and move `last_seen_at` of open ones. A claim a person decided, or that resolved, never reopens. */
export async function syncHolds(db: IdentityDb, rules: IdentityRules): Promise<void> {
  const days = Math.ceil(rules['hold.expire_days']);
  await db.execute(sql`
    WITH seen AS (
      SELECT new_value || '|' || COALESCE(ipo_id::text, '') AS claim_key, new_value AS slug, ipo_id,
             min("timestamp") AS first_seen, max("timestamp") AS last_seen,
             (array_agg(details ORDER BY "timestamp" DESC))[1] AS details,
             (array_agg(error_message ORDER BY "timestamp" DESC))[1] AS message
        FROM audit_logs
       WHERE action_type = 'IDENTITY_HELD_FOR_REVIEW' AND new_value IS NOT NULL
         AND COALESCE(details->>'origin', '') <> 'admin-create'
         AND "timestamp" > now() - make_interval(days => ${days}::int)
       GROUP BY 1, 2, 3
    )
    INSERT INTO identity_holds (claim_key, ipo_id, incoming_slug, claim, reason, candidates, first_seen_at, last_seen_at)
    SELECT s.claim_key, s.ipo_id, left(s.slug, 255), COALESCE(s.details->'incoming', '{}'::jsonb),
           COALESCE(s.details->>'reason', s.message, 'held for review'), COALESCE(s.details->'candidates', '[]'::jsonb), s.first_seen, s.last_seen
      FROM seen s
     WHERE NOT EXISTS (SELECT 1 FROM identity_holds h WHERE h.claim_key = s.claim_key
                        AND (h.state IN ('DECIDED','RESOLVED') OR (h.state = 'EXPIRED' AND h.last_seen_at >= s.last_seen)))
    ON CONFLICT (claim_key) WHERE state = 'OPEN'
    DO UPDATE SET last_seen_at = greatest(identity_holds.last_seen_at, excluded.last_seen_at), reason = excluded.reason,
                  claim = excluded.claim, candidates = excluded.candidates`);
}

export async function recheckHolds(
  db: IdentityDb,
  rules: IdentityRules,
  now: Date,
  notify: (title: string, body: string, dedupeKey: string) => Promise<boolean>
): Promise<HoldCycleResult> {
  const rows = sqlRows<Record<string, unknown>>(await db.execute(sql`
    SELECT h.id::text AS id, h.claim_key AS "claimKey", h.incoming_slug AS slug, h.reason,
           h.first_seen_at AS "firstSeenAt", h.last_seen_at AS "lastSeenAt", h.escalated_at AS "escalatedAt",
           (SELECT i.status::text FROM ipos i WHERE i.id = h.ipo_id) AS "candidateStatus",
           EXISTS (SELECT 1 FROM audit_logs a WHERE a.action_type = 'IDENTITY_HOLD_OVERRIDDEN' AND a.new_value = h.incoming_slug AND a."timestamp" >= h.first_seen_at) AS decided,
           EXISTS (SELECT 1 FROM ipos i WHERE i.slug = h.incoming_slug
                    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(h.candidates) c WHERE c->>'id' = i.id::text)) AS resolved
      FROM identity_holds h WHERE h.state = 'OPEN'`));
  // Stored times are naive UTC; the pool parses them as UTC, and a string is read as UTC too.
  const at = (v: unknown) => (v instanceof Date ? v : new Date(`${String(v).replace(' ', 'T').replace(/Z$/, '')}Z`));
  const out: HoldCycleResult = { open: 0, closed: [], escalated: [], notifyFailed: [] };
  for (const r of rows) {
    const verdict = evaluateHold(
      {
        firstSeenAt: at(r.firstSeenAt), lastSeenAt: at(r.lastSeenAt), decided: r.decided === true, resolved: r.resolved === true,
        candidateStatus: (r.candidateStatus as string | null) ?? null, escalatedAt: r.escalatedAt ? at(r.escalatedAt) : null,
      },
      now, rules
    );
    const slug = String(r.slug);
    if (verdict.state !== 'OPEN') {
      await db.execute(sql`UPDATE identity_holds SET state = ${verdict.state}, closed_at = now(), last_checked_at = now() WHERE id = ${String(r.id)} AND state = 'OPEN'`);
      out.closed.push({ slug, state: verdict.state });
      continue;
    }
    out.open++;
    await db.execute(sql`UPDATE identity_holds SET last_checked_at = now() WHERE id = ${String(r.id)}`);
    if (!verdict.escalate) continue;
    const sent = await notify(
      `Held claim needs a decision: ${slug}`,
      `${String(r.reason)} Open ${holdAgeDays(at(r.firstSeenAt), now)} day(s). Decide on /admin/identity-holds.`,
      `identity-hold:${String(r.claimKey)}`
    );
    if (!sent) { out.notifyFailed.push(slug); continue; }
    await db.execute(sql`UPDATE identity_holds SET escalated_at = now() WHERE id = ${String(r.id)}`);
    out.escalated.push(slug);
  }
  return out;
}
