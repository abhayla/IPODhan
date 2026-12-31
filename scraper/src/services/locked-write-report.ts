/**
 * Requirement 8.2: what the database guard (admin_lock_guard) recorded in locked_write_attempts reaches
 * a person through the 09:00 IST admin digest, and old records are deleted.
 */
import { lt, sql } from 'drizzle-orm';
import { lockedWriteAttempts } from '@ipodhan/shared/db/schema';
import type { RecordedAdminEvent } from './admin-alerts.js';

export const LOCKED_WRITE_RETENTION_DAYS = 90;
/** Set once a digest that reads guard records was accepted; never expires. */
export const lockedWritesListedKey = (env: string): string => `admin-digest-locked-writes-listed:${env}`;
/** The most the section takes of the one digest message. */
export const DIGEST_MAX_OVERWRITE_CHARS = 1200;
const VALUE_CHARS = 30;

/** log mode let the write through; enforce kept the admin's value; drift was already different at install. */
const OUTCOMES: Record<string, string> = { log: 'changed', enforce: 'write refused', drift: 'differs from the admin value' };

type Db = { execute(q: ReturnType<typeof sql>): Promise<unknown> };

const rowsOf = (result: unknown): Array<Record<string, unknown>> => (result as { rows?: Array<Record<string, unknown>> }).rows ?? [];

const short = (v: unknown): string => {
  if (v === null || v === undefined) return 'blank';
  const s = String(v);
  return s.length > VALUE_CHARS ? `${s.slice(0, VALUE_CHARS)}...` : s;
};

const rowKeyOf = (held: string): string | undefined => (held.includes(':') ? held.slice(held.indexOf(':') + 1) : undefined);

/** A document's key is its id: the first part is enough to tell two apart. */
const rowLabel = (key: string | undefined): string =>
  key === undefined ? '' : ` [${/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(key) ? key.slice(0, 8) : short(key)}]`;

/** Attempts since `since`, as digest events. `auditId` lets the digest list each record only once. */
export function dbLockedWriteLoader(db: Db) {
  return async (since: Date): Promise<RecordedAdminEvent[]> => {
    const result = await db.execute(sql`
      SELECT w.id::text AS id, w.created_at::text AS at, w.ipo_id::text AS ipo_id, w.table_name, w.field_name, w.mode,
             w.old_value #>> '{}' AS old_value, w.new_value #>> '{}' AS new_value, w.program, w.db_user,
             i.slug, i.company_name, i.status::text AS status
        FROM locked_write_attempts w LEFT JOIN ipos i ON i.id = w.ipo_id
       WHERE w.created_at >= ${since.toISOString()}::timestamp
       ORDER BY w.created_at, w.id
    `);
    return rowsOf(result).map((r) => ({
      at: String(r.at),
      type: 'admin-value-overwritten' as const,
      ipoId: String(r.ipo_id),
      slug: (r.slug as string | null) ?? String(r.ipo_id),
      status: (r.status as string | null) ?? 'removed',
      // A row table is held as '<table>:<row key>'; the key says which peer, document or pricing event.
      field: `${String(r.table_name).split(':')[0]}.${String(r.field_name)}`,
      rowKey: rowKeyOf(String(r.table_name)),
      detail: OUTCOMES[String(r.mode)] ?? String(r.mode),
      companyName: (r.company_name as string | null) ?? undefined,
      record: (r.program as string | null) || (r.db_user as string | null) || 'unknown program',
      change: { from: short(r.old_value), to: short(r.new_value) },
      auditId: `lock-${String(r.id)}`,
    }));
  };
}

/** audit and record times are naive UTC text; store times are ISO instants. */
const utcMs = (at: string): number => Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(at) ? at : `${at.replace(' ', 'T')}Z`);

const istTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

const ist = (at: string): string => (Number.isNaN(utcMs(at)) ? 'unknown time' : `${istTime.format(new Date(utcMs(at)))} IST`);

/**
 * One line per IPO, field, row, writer and outcome: how often, the last time, the first value and the latest.
 * What does not fit in `room` is returned in `left` for the next message.
 */
export function fitOverwritePart(
  events: RecordedAdminEvent[],
  link: (slug: string) => string,
  room = DIGEST_MAX_OVERWRITE_CHARS
): { lines: string[]; left: RecordedAdminEvent[] } {
  if (events.length === 0) return { lines: [], left: [] };
  const groups = new Map<string, RecordedAdminEvent[]>();
  for (const e of [...events].sort((a, b) => utcMs(a.at) - utcMs(b.at))) {
    const key = [e.ipoId, e.field, e.rowKey ?? '', e.record, e.detail].join('|');
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }
  const lines = [`Written over an admin value (${events.length}):`];
  const left: RecordedAdminEvent[] = [];
  let used = lines[0].length;
  let missing = 0;
  for (const group of groups.values()) {
    const first = group[0];
    const last = group[group.length - 1];
    const times = group.length > 1 ? `${group.length} times, last ` : '';
    const change = first.change && last.change ? `, ${first.change.from} -> ${last.change.to}` : '';
    const line = `- ${last.companyName ?? last.slug} (${last.status}): ${last.field}${rowLabel(last.rowKey)} ${last.detail} by ${last.record}, ${times}${ist(last.at)}${change} - ${link(last.slug)}`;
    if (missing === 0 && used + line.length + 1 <= room) {
      used += line.length + 1;
      lines.push(line);
    } else {
      missing++;
      left.push(...group);
    }
  }
  if (missing > 0) lines.push(`... and ${missing} more line(s), in the next message`);
  return { lines, left };
}

type DeletingDb = {
  delete(table: typeof lockedWriteAttempts): { where(c: ReturnType<typeof lt>): { returning(f: { id: typeof lockedWriteAttempts.id }): Promise<unknown[]> } };
};

/** Deletes records older than the retention time, by the database clock. Returns how many. */
export async function pruneLockedWrites(db: DeletingDb, days = LOCKED_WRITE_RETENTION_DAYS): Promise<number> {
  const deleted = await db
    .delete(lockedWriteAttempts)
    .where(lt(lockedWriteAttempts.createdAt, sql`now() - make_interval(days => ${days}::int)`))
    .returning({ id: lockedWriteAttempts.id });
  return deleted.length;
}
