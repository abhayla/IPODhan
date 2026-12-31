import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { sql, eq } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { IpoIntermediariesRepository, type IpoIntermediaryInsert } from '@ipodhan/shared/repositories/ipo-intermediaries-repository';
import { getTestDb, cleanupTestDb } from '../test-utils/db';

/**
 * E-registrar-contact-own-document: the contact one offer document printed for the registrar must survive a
 * later read of another document that prints none (the price band advert after the RHP, live on Oswal Cables).
 *
 *   cd scraper && npx vitest run -c vitest.integration.config.ts tests/integration/registrar-contact-keep.integration.test.ts
 */
const DATABASE_URL = process.env.DATABASE_URL;
const IPO = '00000000-0000-4000-8000-0000000b1c77';
const noRedis = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async () => [], scan: async () => ['0', []] } as never;

let db: Awaited<ReturnType<typeof getTestDb>>;
const repo = () => new IpoIntermediariesRepository(db as never, noRedis);

const row = (over: Partial<IpoIntermediaryInsert> = {}): IpoIntermediaryInsert => ({
  ipoId: IPO, role: 'REGISTRAR', name: 'MUFG Intime India Private Limited', normalizedName: 'mufg intime india',
  sebiRegNo: null, contactPerson: null, phone: null, email: null, grievanceEmail: null, ...over,
});
const printed = row({ phone: '+91 810 811 4949', email: 'oswalcables.ipo@in.mpms.mufg.com', contactPerson: 'Shanti Gopalkrishnan' });
async function stored() {
  return db.select().from(schema.ipoIntermediaries).where(eq(schema.ipoIntermediaries.ipoId, IPO));
}

describe.skipIf(!DATABASE_URL)('the registrar contact an offer document printed', () => {
  beforeAll(async () => {
    db = await getTestDb();
  });
  afterAll(async () => {
    if (db) await db.execute(sql`DELETE FROM ipos WHERE id = ${IPO}::uuid`);
    await cleanupTestDb();
  });
  beforeEach(async () => {
    await db.execute(sql`DELETE FROM ipos WHERE id = ${IPO}::uuid`);
    await db.execute(sql`INSERT INTO ipos (id, company_name, slug, category, status)
      VALUES (${IPO}::uuid, 'Registrar Keep Proof Limited', 'registrar-keep-proof-ipo', 'MAINBOARD', 'UPCOMING')`);
  });

  it('survives a later write of the same firm that carries no contact', async () => {
    await repo().replaceForIpo(IPO, [printed]);
    await repo().replaceForIpo(IPO, [row({ name: 'MUFG Intime India Pvt. Ltd.' })]);
    expect((await stored())[0]).toMatchObject({ phone: printed.phone, email: printed.email, contactPerson: printed.contactPerson });
  });

  it('gives way to a contact the later write does carry', async () => {
    await repo().replaceForIpo(IPO, [printed]);
    await repo().replaceForIpo(IPO, [row({ phone: '+91 22 4918 6200' })]);
    expect((await stored())[0]).toMatchObject({ phone: '+91 22 4918 6200', email: printed.email });
  });

  it('is not carried to a different registrar', async () => {
    await repo().replaceForIpo(IPO, [printed]);
    await repo().replaceForIpo(IPO, [row({ name: 'KFin Technologies Limited', normalizedName: 'kfin technologies' })]);
    expect((await stored())[0]).toMatchObject({ phone: null, email: null });
  });

  it('fillRegistrarContact writes the values given, keeps the rest and leaves every other row', async () => {
    await repo().replaceForIpo(IPO, [
      row({ phone: '+91 22 0000 0000', grievanceEmail: 'kept@in.mpms.mufg.com' }),
      row({ role: 'SPONSOR_BANK', name: 'HDFC Bank Limited', normalizedName: 'hdfc bank' }),
    ]);
    await repo().fillRegistrarContact(IPO, printed);
    const rows = await stored();
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.role === 'REGISTRAR')).toMatchObject({ phone: printed.phone, grievanceEmail: 'kept@in.mpms.mufg.com' });
  });

  it('fillRegistrarContact adds the row when none is stored, and never a second registrar', async () => {
    await repo().fillRegistrarContact(IPO, printed);
    expect(await stored()).toHaveLength(1);
    await repo().fillRegistrarContact(IPO, row({ name: 'KFin Technologies Limited', normalizedName: 'kfin technologies', phone: '1' }));
    expect(await stored()).toHaveLength(1);
  });

  it('adds the row for this IPO when the caller passes no IPO id (the persister does not)', async () => {
    const { ipoId: _omitted, ...noId } = printed;
    await repo().fillRegistrarContact(IPO, noId as IpoIntermediaryInsert);
    expect((await stored())[0]).toMatchObject({ ipoId: IPO, phone: printed.phone });
  });
});
