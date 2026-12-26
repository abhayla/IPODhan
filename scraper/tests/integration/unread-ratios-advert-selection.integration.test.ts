// The between-slot drain's advert query on a real database: a never-read NSE ratios advert of a current IPO
// is selected, and drops out once read or once the IPO has a price band advert.
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';

const DATABASE_URL = process.env.DATABASE_URL;
const IPO = '00000000-0000-4000-8000-0000000ad001';

vi.mock('../../src/services/document-store', async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  hasStoredFile: () => true,
}));

describe.skipIf(!DATABASE_URL)('never-read NSE ratios adverts (ipodhan_test)', () => {
  let db: Awaited<ReturnType<typeof getTestDb>>;
  let cycle: typeof import('../../src/services/document-cycle.js');

  const clean = async () => {
    await db.execute(sql`DELETE FROM documents WHERE ipo_id = ${IPO}::uuid`);
    await db.execute(sql`DELETE FROM ipos WHERE id = ${IPO}::uuid`);
  };
  const waiting = async () => (await cycle.loadUnreadAdvertCandidates()).filter((c) => c.id === IPO);
  const addDoc = (type: string, status: string) =>
    db.execute(sql`
      INSERT INTO documents (ipo_id, type, title, url, extraction_status, sha256)
      VALUES (${IPO}::uuid, ${type}::document_type, ${type},
              ${'https://nsearchives.nseindia.com/content/ipo/' + type + '_ZZQ.zip'}, ${status}, ${'e'.repeat(64)})`);

  beforeAll(async () => {
    db = await getTestDb();
    cycle = await import('../../src/services/document-cycle.js');
    await clean();
  });
  afterEach(clean);
  afterAll(cleanupTestDb);

  const seed = () =>
    db.execute(sql`
      INSERT INTO ipos (id, company_name, slug, segment, listing_exchanges, status, open_date, close_date, offering_type)
      VALUES (${IPO}::uuid, 'Advert Testco', 'zzq-advert-testco', 'SME', '["NSE"]'::jsonb, 'UPCOMING',
              CURRENT_DATE + 2, CURRENT_DATE + 4, 'IPO'::offering_type)`);

  it('selects it while unread, including after a busy box handed it back as PENDING', async () => {
    await seed();
    await addDoc('RATIOS_BASIS_ISSUE_PRICE', 'NOT_EXTRACTABLE');
    expect(await waiting()).toEqual([expect.objectContaining({ slug: 'zzq-advert-testco', upcomingOrOpen: true, upcoming: true })]);
    await db.execute(sql`UPDATE documents SET extraction_status = 'PENDING' WHERE ipo_id = ${IPO}::uuid`);
    expect(await waiting()).toHaveLength(1);
  });

  it.each(['COMPLETED', 'FAILED', 'MANUAL_REVIEW'])('drops it once %s', async (status) => {
    await seed();
    await addDoc('RATIOS_BASIS_ISSUE_PRICE', status);
    expect(await waiting()).toEqual([]);
  });

  it('leaves it to the cycle while the RHP is unread, and takes it once the RHP is read', async () => {
    await seed();
    await addDoc('RATIOS_BASIS_ISSUE_PRICE', 'NOT_EXTRACTABLE');
    await addDoc('RHP', 'PENDING');
    expect(await waiting()).toEqual([]);
    await db.execute(sql`UPDATE documents SET extraction_status = 'COMPLETED', extracted_at = now() WHERE ipo_id = ${IPO}::uuid AND type = 'RHP'`);
    expect(await waiting()).toHaveLength(1);
  });

  it('leaves an IPO with a price band advert alone', async () => {
    await seed();
    await addDoc('RATIOS_BASIS_ISSUE_PRICE', 'NOT_EXTRACTABLE');
    await addDoc('PRICE_BAND_AD', 'COMPLETED');
    expect(await waiting()).toEqual([]);
  });
});
