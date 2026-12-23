import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { loadPageVerdicts, savePageVerdict, type IdentityDb } from '../../src/services/identity-db';

/** Row E-id-fail-verdict-sticks on real Postgres: a verdict keeps what it was judged on across a failed read. */
let db: IdentityDb;
let id: string;
const clean = () => db.execute(sql`DELETE FROM ipos WHERE slug = 'pverdict-row'`);

beforeAll(async () => {
  db = (await getTestDb()) as unknown as IdentityDb;
  await clean();
  id = ((await db.execute(sql`INSERT INTO ipos (slug, company_name, status, offering_type) VALUES ('pverdict-row', 'Page Verdict Limited', 'UPCOMING', 'IPO') RETURNING id::text AS id`)) as unknown as { rows: { id: string }[] }).rows[0].id;
});

afterAll(async () => {
  await clean();
  await cleanupTestDb();
});

describe('identity_link_verdicts.judged_row', () => {
  const read = async () => (await loadPageVerdicts(db)).get(id);

  it('is stored with the verdict, kept by a failed read of the same page and dropped by a relink', async () => {
    await savePageVerdict(db, id, '111', 'FAIL', 0, '2026-09-01|2026-09-03||111');
    expect(await read()).toMatchObject({ pageVerdict: 'FAIL', judgedRow: '2026-09-01|2026-09-03||111' });
    await savePageVerdict(db, id, '111', null, null, '2026-10-01|2026-10-03||111');
    expect(await read()).toMatchObject({ pageVerdict: 'FAIL', judgedRow: '2026-09-01|2026-09-03||111' });
    await savePageVerdict(db, id, '222', null, null, null);
    expect(await read()).toMatchObject({ pageId: '222', pageVerdict: null, judgedRow: null });
  });
});
