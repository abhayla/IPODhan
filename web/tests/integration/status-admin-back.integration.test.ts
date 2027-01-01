/**
 * Requirement 9.2: a listed IPO goes back only by an admin, and an admin's status change works and stays.
 * Runs the real admin save (`saveAdminFieldValues`) and the real status updater against ipodhan_test.
 */
import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { getDb } from '@/lib/db';
import { updateIPOStatuses } from '@/lib/services/status-updater-service';
import { saveAdminFieldValues } from '@/lib/admin/admin-field-save';
import { readAdminFieldVersion } from '@ipodhan/shared/services/admin-field-write';
import * as schema from '@ipodhan/shared/db/schema';

const tag = `sab${Date.now()}`;
const ids: string[] = [];
// 10:00 IST on 9 Oct 2026: after the close date and the listing date of every row below.
const NOW = new Date('2026-10-09T10:00:00+05:30');

describe('requirement 9.2: only an admin takes a listed IPO back', () => {
  let db: Awaited<ReturnType<typeof getDb>>;
  beforeAll(async () => { db = await getDb(); });
  afterAll(async () => {
    for (const id of ids) {
      for (const table of ['field_sources', 'field_protection_metadata', 'audit_logs', 'data_conflicts']) {
        await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE ipo_id = ${id}`).catch(() => undefined);
      }
      await db.execute(sql`DELETE FROM ipos WHERE id = ${id}`);
    }
  });

  async function seed(name: string, segment: 'MAINBOARD' | 'SME', exchanges: string[]) {
    const [ipo] = await db
      .insert(schema.ipos)
      .values({
        companyName: `Admin Back ${name} ${tag}`, slug: `admin-back-${name}-${tag}`, status: 'LISTED', segment,
        listingExchanges: exchanges, offeringType: 'IPO', openDate: '2026-09-30', closeDate: '2026-10-05',
        listingDate: '2026-10-08', listingPriceHistorical: '120',
      } as never)
      .returning({ id: schema.ipos.id });
    ids.push(ipo.id);
    return ipo.id;
  }
  const status = async (id: string) => (await db.select({ s: schema.ipos.status }).from(schema.ipos).where(eq(schema.ipos.id, id)))[0].s;

  test.each([
    ['mainboard', 'MAINBOARD', ['NSE', 'BSE']],
    ['nse-sme', 'SME', ['NSE']],
    ['bse-sme', 'SME', ['BSE']],
  ] as const)('%s: the updater leaves LISTED, the admin takes it back, and the updater keeps the admin status', async (name, segment, exchanges) => {
    const id = await seed(name, segment, [...exchanges]);
    await updateIPOStatuses({ now: new Date('2026-10-02T10:00:00+05:30') }); // dates say OPEN
    expect(await status(id)).toBe('LISTED');

    const version = await readAdminFieldVersion(db as never, id, 'ipos', 'status');
    const outcome = await saveAdminFieldValues({
      ipoId: id,
      tableName: 'ipos',
      values: { status: 'CLOSED' },
      versions: { status: version!.version },
      sourceNote: 'test: listing withdrawn by the exchange',
      overrideReason: 'test: listing withdrawn by the exchange',
      actor: { name: 'test-admin', adminId: 'test-admin' },
      entryPoint: 'test',
    } as never);
    expect(outcome.refused).toBeNull();
    expect(await status(id)).toBe('CLOSED');

    const run = await updateIPOStatuses({ now: NOW }); // dates and a listing price say LISTED
    expect(await status(id)).toBe('CLOSED');
    expect(run.heldContradictions.map((h) => h.id)).toContain(id);
  });
});
