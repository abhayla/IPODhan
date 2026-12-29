import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import { runClosedIpoJob, closedIpoNight, resourceClosedIpo } from '../../../src/scheduler/closed-ipo-job';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { FEATURE_FLAGS } from '../../../src/config/feature-flags';

const flag = FEATURE_FLAGS.ENABLE_CHILD_TABLE_CONSOLIDATION;
beforeEach(() => ((FEATURE_FLAGS as { ENABLE_CHILD_TABLE_CONSOLIDATION: boolean }).ENABLE_CHILD_TABLE_CONSOLIDATION = true));
afterEach(() => ((FEATURE_FLAGS as { ENABLE_CHILD_TABLE_CONSOLIDATION: boolean }).ENABLE_CHILD_TABLE_CONSOLIDATION = flag));

/** Answers each of the job's queries by what it asks. `main` honours the bound window and limit, like Postgres. */
function stubDb(opts: { main: Row[]; reader?: Row[]; refused?: Row[]; walked?: number }) {
  const values = vi.fn().mockReturnValue({ onConflictDoUpdate: vi.fn().mockResolvedValue(undefined) });
  const execute = vi.fn(async (query: never) => {
    const q = new PgDialect().sqlToQuery(query);
    if (q.sql.includes('UPDATE ipo_field_plan')) return { rows: [] };
    if (q.sql.includes('count(*)::int AS n FROM closed_ipo_resourcing')) return { rows: [{ n: opts.walked ?? 0 }] };
    if (q.sql.includes('CHILD_TABLE_CONSOLIDATION_DISABLED') || q.params.some((p) => String(p).includes('CHILD_TABLE_CONSOLIDATION_DISABLED'))) return { rows: opts.refused ?? [] };
    if (q.sql.includes('closed_ipo_resourcing r ON') && q.sql.includes('AS "answersOnly", ')) return { rows: [] };
    if (q.sql.includes('CROSS JOIN LATERAL (\n      SELECT coalesce')) {
      const since = q.params.find((p) => /^\d{4}-\d{2}-\d{2}$/.test(String(p))) as string;
      const limit = q.params[q.params.length - 1] as number;
      return { rows: opts.main.filter((r) => r.closeDate >= since).slice(0, limit) };
    }
    return { rows: opts.reader ?? [] };
  });
  return { execute, insert: vi.fn().mockReturnValue({ values }) };
}
type Row = { id: string; closeDate: string; status: string; offeringType: string; answersOnly: boolean };
const ipo = (id: string, closeDate: string): Row => ({ id, closeDate, status: 'CLOSED', offeringType: 'IPO', answersOnly: false });

async function walkedBy(db: ReturnType<typeof stubDb>, now: string) {
  const walked: string[] = [];
  await runClosedIpoJob({
    db: db as never,
    now: new Date(now),
    isCycleLockHeld: async () => false,
    resourceIpo: async (id) => {
      walked.push(id);
      return { outcome: 'DONE', fieldsWritten: 1, fieldsLeftEmpty: 0 };
    },
    resourcedAtVersion: 'v1',
    snapshotFieldSources: async () => ({ path: 'snap.json', rows: 0 }),
  });
  return walked;
}

// 28 Dec 2026 22:10 IST
const NIGHT = '2026-12-28T16:40:00Z';
const many = (n: number, prefix: string) => Array.from({ length: n }, (_, i) => ipo(`${prefix}-${i}`, '2026-12-24'));

describe('closed-IPO job: the night a run belongs to', () => {
  it('a run made up next morning belongs to the night it missed', () => {
    expect(closedIpoNight(new Date(NIGHT))).toEqual(closedIpoNight(new Date('2026-12-29T02:10:00Z')));
    expect(closedIpoNight(new Date(NIGHT))).toEqual({ startsAt: new Date('2026-12-28T16:30:00Z'), closedSince: '2026-12-21' });
  });
});

describe('closed-IPO job: a run made up after midnight counts 7 days from the evening it stands for', () => {
  it('takes an IPO closed 7 days before that evening and leaves one closed 8 days before it', async () => {
    const db = stubDb({ main: [ipo('seven-days', '2026-12-21'), ipo('eight-days', '2026-12-20')] });
    // 29 Dec 2026 02:10 IST, standing for the 28 Dec 22:00 run.
    expect(await walkedBy(db, '2026-12-28T20:40:00Z')).toEqual(['seven-days']);
  });
});

describe('closed-IPO job: at most 10 IPOs a night, all lists and all wakes together', () => {
  it('12 waiting across the three lists: 10 are done, ordinary picks first', async () => {
    const walked = await walkedBy(stubDb({ main: many(6, 'main'), refused: many(3, 'refused'), reader: many(3, 'reader') }), NIGHT);
    expect(walked).toHaveLength(10);
    expect(walked.slice(0, 6)).toEqual(many(6, 'main').map((r) => r.id));
  });

  it('a second wake of the same night takes only what is left of the 10', async () => {
    expect(await walkedBy(stubDb({ main: many(12, 'main'), walked: 7 }), NIGHT)).toHaveLength(3);
    expect(await walkedBy(stubDb({ main: many(12, 'main'), walked: 10 }), NIGHT)).toEqual([]);
  });
});

describe('closed-IPO job: only IPOs closed in the last 7 days (D218)', () => {
  it.each(['main', 'refused', 'reader'] as const)('%s list: closed 8 days ago is not taken, 6 days ago is', async (list) => {
    const rows = [ipo('six-days', '2026-12-22'), ipo('eight-days', '2026-12-20')];
    expect(await walkedBy(stubDb({ main: [], [list]: rows }), NIGHT)).toEqual(['six-days']);
  });
});

describe('closed-IPO job: nothing older than 7 days is read, never-walked IPOs included (requirement 1.17)', () => {
  it.each(['main', 'refused', 'reader'] as const)('%s list: closed 7 days ago is read; 8 days ago and no closing date are not', async (list) => {
    const rows = [ipo('seven-days', '2026-12-21'), ipo('eight-days', '2026-12-20'), ipo('no-date', null as never)];
    // The main stub compares dates as SQL would; a null date never matches `>=`.
    expect(await walkedBy(stubDb({ main: [], [list]: rows }), NIGHT)).toEqual(['seven-days']);
  });
});

describe('closed-IPO job: a complete IPO is recorded as completed', () => {
  const walk = {
    fieldsAttempted: 1, fieldsSupplied: 0, fieldsExhausted: 1, fieldsClosedNoRow: 1, fieldsCheckFailed: 0, fieldsWriteSkipped: 0,
    fieldsNotAvailableYet: 0, outcomesFailed: 0, stoppedReason: 'NO_DUE_FIELDS' as const, droppedWrites: [], exhaustedFields: [],
  };
  const deps = {
    countPlanRows: async () => 40,
    plantPlan: async () => ({ rowsGenerated: 40, inserted: 0, updated: 0 }),
    readPlanSettlement: async () => ({ stored: 40, unsettled: 0, unsettledByState: {} }),
  };

  it('a field closed for want of a row does not stop DONE', async () => {
    expect((await resourceClosedIpo('x', { ...deps, walk: async () => walk })).outcome).toBe('DONE');
  });

  it('a field no document holds still reads as before', async () => {
    const r = await resourceClosedIpo('x', { ...deps, walk: async () => ({ ...walk, fieldsClosedNoRow: 0 }) });
    expect(r).toMatchObject({ outcome: 'PARTIAL', causeClass: 'DOCUMENT_UNOBTAINABLE' });
  });
});

describe('closed-IPO job: a missed run is made up at the next wake (crontab lines of deploy-linux.sh)', () => {
  const script = readFileSync(resolve(__dirname, '../../../../scripts/deploy-linux.sh'), 'utf8');
  const lines = [...script.matchAll(/closed_cron='([^']+)'/g)].map((m) => m[1].split(' '));
  const hoursOf = (field: string) =>
    field.split(',').flatMap((part) => {
      const [from, to = from] = part.split('-').map(Number);
      return Array.from({ length: to - from + 1 }, (_, i) => from + i);
    });

  it('both slots wake outside 08:00-14:00 only, at every other hour', () => {
    expect(lines).toHaveLength(2);
    for (const [, hours] of lines) {
      expect(hoursOf(hours).sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);
    }
  });
});
