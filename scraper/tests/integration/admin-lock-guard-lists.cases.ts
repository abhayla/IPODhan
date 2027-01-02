/**
 * Requirement 8.5: the database records a write over a list an admin holds, and over a held value that
 * is deleted and inserted again. Log mode: nothing is refused. Run against a disposable database.
 * Run by admin-lock-guard.integration.test.ts, which imports this file (the CI job names that file).
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { writeAdminListChange, readAdminList, type AdminListChangeInput } from '@ipodhan/shared/services/admin-list-write';
import { getTestDb } from '../test-utils/db';

const DATABASE_URL = process.env.DATABASE_URL;
const IPO = '00000000-0000-4000-8000-0000000085a1';
const OTHER = '00000000-0000-4000-8000-0000000085a2';

/** One list table: how a program that ignores the hold writes a row of it. */
const LISTS = [
  {
    list: 'promoters', table: 'promoters', column: 'name',
    cols: 'name, normalized_name', row: (n: string) => `'${n}', '${n.toLowerCase()}'`,
    add: { name: 'Admin Added Kumar' },
  },
  {
    list: 'peer_companies', table: 'peer_companies', column: 'company_name',
    cols: 'company_name, normalized_name, is_listed', row: (n: string) => `'${n}', '${n.toLowerCase()}', true`,
    add: { companyName: 'Admin Added Peer Ltd', isListed: true },
  },
  {
    list: 'ipo_intermediaries', table: 'ipo_intermediaries', column: 'name',
    cols: 'role, name, normalized_name', row: (n: string) => `'SYNDICATE', '${n}', '${n.toLowerCase()}'`,
    add: { role: 'SYNDICATE', name: 'Admin Added Securities' },
  },
  {
    list: 'financial_statements', table: 'financial_statements', column: 'fiscal_year',
    cols: 'fiscal_year, basis, unit, revenue', row: (n: string) => `${2000 + n.length}, 'STANDALONE', 'LAKH', 10`,
    add: { fiscalYear: 2031, basis: 'STANDALONE', unit: 'LAKH', revenue: '5' },
  },
  {
    list: 'ipo_risk_factors', table: 'ipo_risk_factors', column: 'heading',
    cols: 'seq, heading, heading_hash', row: (n: string) => `${n.length}, '${n}', md5('${n}')`,
    add: { seq: 99, heading: 'Admin added risk about one large customer' },
  },
  {
    list: 'anchor_investors', table: 'anchor_investors', column: 'investor_list',
    cols: 'bid_date, total_shares_offered, total_amount_raised, investor_list',
    row: (n: string) => `'2026-08-25', 100, 10, '[{"name":"${n}","shares":10}]'::jsonb`,
    add: { name: 'Admin Added Fund', shares: 5 },
  },
] as const;
type List = (typeof LISTS)[number];

let db: any;
const q = async (text: string) => (await db.execute(sql.raw(text))).rows as any[];
const attempts = (ipo = IPO) =>
  q(`SELECT table_name, field_name, old_value, new_value, mode FROM locked_write_attempts WHERE ipo_id = '${ipo}' ORDER BY id`);
const clearAttempts = () => q(`DELETE FROM locked_write_attempts WHERE ipo_id IN ('${IPO}', '${OTHER}')`);
const insert = (l: List, name: string, ipo = IPO) => q(`INSERT INTO ${l.table} (ipo_id, ${l.cols}) VALUES ('${ipo}', ${l.row(name)})`);
const remove = (l: List, ipo = IPO) => q(`DELETE FROM ${l.table} WHERE ipo_id = '${ipo}'`);
const count = async (l: List, ipo = IPO) => (await q(`SELECT count(*)::int AS n FROM ${l.table} WHERE ipo_id = '${ipo}'`))[0].n;
const hold = (table: string, field: string, ipo = IPO) =>
  q(`INSERT INTO field_protection_metadata (ipo_id, table_name, field_name, is_protected) VALUES ('${ipo}', '${table}', '${field}', true)`);

async function cleanup() {
  await q(`DELETE FROM field_protection_metadata WHERE ipo_id IN ('${IPO}', '${OTHER}')`);
  for (const t of [...LISTS.map((l) => l.table), 'financial_data', 'field_sources', 'audit_logs', 'data_conflicts']) {
    await q(`DELETE FROM ${t} WHERE ipo_id IN ('${IPO}', '${OTHER}')`);
  }
  await clearAttempts();
}

describe('lock guard: lists and re-inserted values', () => {
  beforeAll(async () => {
    if (!DATABASE_URL) return;
    db = await getTestDb();
    await cleanup();
    await q(`DELETE FROM ipos WHERE id IN ('${IPO}', '${OTHER}')`);
    await q(`INSERT INTO ipos (id, company_name, slug, category, status, open_date, close_date) VALUES
      ('${IPO}', 'List Guard Test Ltd', 'list-guard-test', 'SME', 'CLOSED', '2026-08-26', '2026-08-28'),
      ('${OTHER}', 'List Guard Other Ltd', 'list-guard-other', 'SME', 'CLOSED', '2026-08-26', '2026-08-28')`);
    await clearAttempts();
  });

  beforeEach(async () => {
    if (!DATABASE_URL) return;
    await q(`UPDATE lock_guard_settings SET mode = 'log'`);
    await cleanup();
  });

  afterAll(async () => {
    if (!DATABASE_URL) return;
    await cleanup();
    await q(`DELETE FROM ipos WHERE id IN ('${IPO}', '${OTHER}')`);
    await clearAttempts();
  });

  describe.skipIf(!DATABASE_URL)('lock guard: admin-held lists', () => {
    it.each(LISTS.map((l) => [l.list, l] as const))('%s: delete and insert over a held list are recorded and go through', async (_n, l) => {
      await insert(l, 'Held Row');
      await hold(l.table, '*');
      await remove(l);
      await insert(l, 'Scraper Row Two');
      const seen = await attempts();
      expect(seen.map((a) => [a.table_name, a.field_name, a.mode, a.old_value !== null, a.new_value !== null])).toEqual([
        [l.table, '*', 'log', true, false],
        [l.table, '*', 'log', false, true],
      ]);
      expect(await count(l)).toBe(1);
    });

    it('an update of a held list is recorded with the changed columns only', async () => {
      const l = LISTS[3];
      await insert(l, 'x');
      await hold(l.table, '*');
      await q(`UPDATE financial_statements SET revenue = 11, updated_at = now() WHERE ipo_id = '${IPO}'`);
      await q(`UPDATE financial_statements SET updated_at = now() + interval '1 second' WHERE ipo_id = '${IPO}'`);
      expect(await attempts()).toMatchObject([{ old_value: { revenue: 10 }, new_value: { revenue: 11 } }]);
    });

    it('anchor: the bid date and totals are outside the hold (OD-117)', async () => {
      const l = LISTS[5];
      await insert(l, 'Held Fund');
      await hold(l.table, '*');
      await q(`UPDATE anchor_investors SET bid_date = '2026-08-24', total_amount_raised = 11 WHERE ipo_id = '${IPO}'`);
      expect(await attempts()).toEqual([]);
      await q(`UPDATE anchor_investors SET investor_list = '[]'::jsonb WHERE ipo_id = '${IPO}'`);
      expect(await attempts()).toHaveLength(1);
    });

    it.each(LISTS.map((l) => [l.list, l] as const))('%s: a list nobody holds, or another IPO\'s hold, records nothing', async (_n, l) => {
      await hold(l.table, '*', OTHER);
      await insert(l, 'Free Row');
      await remove(l);
      await insert(l, 'Free Row Two');
      expect(await attempts()).toEqual([]);
      expect(await attempts(OTHER)).toEqual([]);
    });

    it('a held lead manager list dropped by deleting and inserting the IPO row is recorded', async () => {
      const third = '00000000-0000-4000-8000-0000000085a3';
      const row = (lm: string) => `INSERT INTO ipos (id, company_name, slug, category, status, open_date, close_date, lead_managers)
        VALUES ('${third}', 'Third Ltd', 'list-guard-third', 'SME', 'CLOSED', '2026-08-26', '2026-08-28', '${lm}')`;
      await q(`DELETE FROM ipos WHERE id = '${third}'`);
      await q(row('["Admin BRLM"]'));
      await hold('ipos', 'leadManagers', third);
      await q(`DELETE FROM ipos WHERE id = '${third}'`);
      await q(row('["Scraper BRLM"]'));
      expect((await attempts(third))[0]).toMatchObject({ table_name: 'ipos', field_name: 'leadManagers', old_value: ['Admin BRLM'], new_value: null });
      await q(`DELETE FROM ipos WHERE id = '${third}'`);
      await q(`DELETE FROM locked_write_attempts WHERE ipo_id = '${third}'`);
    });

    it.each(LISTS.map((l) => [l.list, l] as const))('%s: the admin\'s own save over its held list records nothing', async (_n, l) => {
      await insert(l, 'Stored Row');
      await hold(l.table, '*');
      const actor = { name: 'Test Admin', adminId: '00000000-0000-4000-8000-0000000085ad' };
      const save = async (op: AdminListChangeInput['op']) => {
        const { version } = await readAdminList(db, IPO, l.list);
        return writeAdminListChange(db, { ipoId: IPO, list: l.list, op, actor, entryPoint: 'test', expectedVersion: version, overrideReason: 'test row' });
      };
      expect((await save({ kind: 'add', row: { ...l.add } })).kind).toBe('OK');
      const { rows } = await readAdminList(db, IPO, l.list);
      expect((await save({ kind: 'remove', rowKeys: rows.map((r) => r.key), reason: 'test removal' })).kind).toBe('OK');
      expect(await attempts()).toEqual([]);
    });

    it('truncate records each IPO whose list it drops, once', async () => {
      const l = LISTS[0];
      await insert(l, 'One');
      await insert(l, 'Two');
      await insert(l, 'Free', OTHER);
      await hold(l.table, '*');
      await db.transaction(async (tx: any) => {
        await tx.execute(sql`TRUNCATE promoters`);
      });
      expect(await attempts()).toMatchObject([{ table_name: 'promoters', field_name: '*', old_value: '2 row(s)', new_value: null }]);
      expect(await attempts(OTHER)).toEqual([]);
    });

    it('enforce mode refuses nothing on a list yet, and the record says the write went through', async () => {
      const l = LISTS[0];
      await insert(l, 'Held Row');
      await hold(l.table, '*');
      await q(`UPDATE lock_guard_settings SET mode = 'enforce'`);
      await remove(l);
      expect(await count(l)).toBe(0);
      expect(await attempts()).toMatchObject([{ mode: 'log' }]);
    });
  });

  describe.skipIf(!DATABASE_URL)('lock guard: a held value deleted and inserted again', () => {
    const store = (pe: string) => q(`INSERT INTO financial_data (ipo_id, pe_ratio) VALUES ('${IPO}', ${pe})`);

    it('records the delete and the insert', async () => {
      await store('12');
      await hold('financial_data', 'peRatio');
      await q(`DELETE FROM financial_data WHERE ipo_id = '${IPO}'`);
      await store('99');
      const seen = await attempts();
      expect(seen.map((a) => [a.field_name, a.old_value === null ? null : Number(a.old_value), a.new_value === null ? null : Number(a.new_value)])).toEqual([
        ['peRatio', 12, null],
        ['peRatio', null, 99],
      ]);
    });

    it('records nothing when one transaction deletes the row and puts the same value back', async () => {
      await store('12');
      await hold('financial_data', 'peRatio');
      await db.transaction(async (tx: any) => {
        await tx.execute(sql.raw(`DELETE FROM financial_data WHERE ipo_id = '${IPO}'`));
        await tx.execute(sql.raw(`INSERT INTO financial_data (ipo_id, pe_ratio) VALUES ('${IPO}', 12)`));
      });
      expect(await attempts()).toEqual([]);
    });

    it('records nothing for an upsert that only updates, or for a value nobody holds', async () => {
      await store('12');
      await hold('financial_data', 'peRatio');
      await q(`INSERT INTO financial_data (ipo_id, pe_ratio, roe) VALUES ('${IPO}', 12, 5)
        ON CONFLICT (ipo_id) DO UPDATE SET roe = EXCLUDED.roe`);
      expect(await attempts()).toEqual([]);
    });

    it('records a held row of a row table by its row key', async () => {
      const l = LISTS[1];
      await insert(l, 'Held Peer');
      await hold('peer_companies:held peer', 'companyName');
      await remove(l);
      expect(await attempts()).toMatchObject([{ table_name: 'peer_companies:held peer', field_name: 'companyName', old_value: 'Held Peer' }]);
    });
  });

  describe.skipIf(!DATABASE_URL)('lock guard: a broken record table and other logins', () => {
    const undo = new Error('rollback');
    const rolledBack = (body: (tx: any) => Promise<void>) =>
      db.transaction(async (tx: any) => {
        await body(tx);
        throw undo;
      }).catch((err: unknown) => { if (err !== undo) throw err; });

    it('never stops a save when the record table is gone', async () => {
      await hold('financial_data', 'peRatio');
      await hold('promoters', '*');
      await rolledBack(async (tx) => {
        await tx.execute(sql`ALTER TABLE locked_write_attempts RENAME TO locked_write_attempts_gone`);
        await tx.execute(sql.raw(`INSERT INTO financial_data (ipo_id, pe_ratio) VALUES ('${IPO}', 12)`));
        await tx.execute(sql.raw(`DELETE FROM financial_data WHERE ipo_id = '${IPO}'`));
        await tx.execute(sql.raw(`INSERT INTO promoters (ipo_id, ${LISTS[0].cols}) VALUES ('${IPO}', ${LISTS[0].row('Saved')})`));
        const saved = await tx.execute(sql.raw(`SELECT count(*)::int AS n FROM promoters WHERE ipo_id = '${IPO}'`));
        expect(saved.rows[0].n).toBe(1);
      });
    });

    it('does not let another login write a record through the guard function', async () => {
      await rolledBack(async (tx) => {
        await tx.execute(sql`CREATE ROLE lock_guard_other NOLOGIN`);
        const can = await tx.execute(sql`SELECT has_function_privilege('lock_guard_other',
          'admin_lock_record(uuid, text, text, jsonb, jsonb)', 'EXECUTE') AS can`);
        expect(can.rows[0].can).toBe(false);
      });
    });
  });

  describe.skipIf(!DATABASE_URL)('lock guard: cost of a large held list', () => {
    it('records 500 deleted and 500 inserted rows', async () => {
      const write = async () => {
        await q(`DELETE FROM ipo_risk_factors WHERE ipo_id = '${IPO}'`);
        await q(`INSERT INTO ipo_risk_factors (ipo_id, seq, heading, heading_hash)
          SELECT '${IPO}', g, 'Risk ' || g, md5(g::text) FROM generate_series(1, 500) g`);
      };
      await write();
      await clearAttempts();
      const timed = async () => {
        const start = performance.now();
        await write();
        return performance.now() - start;
      };
      const free = await timed();
      await hold('ipo_risk_factors', '*');
      const held = await timed();
      process.stdout.write(`lock-guard cost, 500 rows delete + insert: not held ${free.toFixed(0)} ms, held ${held.toFixed(0)} ms\n`);
      expect(await attempts()).toHaveLength(1000);
    }, 60_000);
  });

  describe.skipIf(!DATABASE_URL)('lock guard: the list triggers are checked', () => {
    const reading = async (tx: any) => {
      const { readLockGuard } = await import('../../../scripts/ops/lock-guard-reading.mjs');
      return readLockGuard(async (text: string) => (await tx.execute(sql.raw(text))).rows);
    };

    it('a missing or disabled list trigger fails the reading, and install puts it back', async () => {
      const undo = new Error('rollback');
      await db.transaction(async (tx: any) => {
        await tx.execute(sql`DROP TRIGGER admin_lock_guard_rows ON promoters`);
        await tx.execute(sql`ALTER TABLE ipo_risk_factors DISABLE TRIGGER admin_lock_guard_truncate`);
        expect(await reading(tx)).toEqual({
          ok: false,
          line: 'LOCK_GUARD FAIL 9/9: mode=log; list and row triggers missing or off: promoters (rows), ipo_risk_factors (truncate)',
        });
        await tx.execute(sql`SELECT install_admin_lock_guard()`);
        await tx.execute(sql`ALTER TABLE ipo_risk_factors ENABLE TRIGGER admin_lock_guard_truncate`);
        expect(await reading(tx)).toEqual({ ok: true, line: 'LOCK_GUARD PASS 9/9: mode=log' });
        throw undo;
      }).catch((err: unknown) => { if (err !== undo) throw err; });
    });
  });
});
