// Requirement 3.2 (row E-symbol-match-renames-ipo): through the real live save, an exchange record that
// carries the IPO's symbol but another company's name is held and flagged; it never renames the page.
import { beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import * as H from './live-save-harness';

let env: H.Env;
let scope: typeof import('@ipodhan/shared/repositories');
beforeAll(async () => {
  env = await H.load();
  scope = await import('@ipodhan/shared/repositories');
});

const page = async (ipo: H.Ipo) => (await env.db.select().from(env.schema.ipos).where(eq(env.schema.ipos.id, ipo.id)))[0];
const holds = async () =>
  (await env.db.select().from(env.schema.auditLogs)).filter((a) => a.actionType === 'IDENTITY_HELD_FOR_REVIEW').length;
const feed = (s: 'NSE' | 'BSE', ipo: H.Ipo, v: Partial<H.Vals> = {}) => (s === 'NSE' ? H.nseSource(env, ipo, v) : H.bseSource(env, ipo, v));
const nameRows = async (ipo: H.Ipo) =>
  (await env.db.select().from(env.schema.dataConflicts).where(eq(env.schema.dataConflicts.ipoId, ipo.id)))
    .filter((c) => c.fieldName === 'companyName').map((c) => c.resolutionReason);
const shortName = (ipo: H.Ipo) => ({ ...ipo, name: ipo.name.replace(/ Industries Limited$/, ' Limited') });
const other = (ipo: H.Ipo) => ({ ...ipo, name: H.inventName().name });
const STORED = { priceRangeMin: '100', priceRangeMax: '105', lotSize: 140 };

const EXCHANGES = { MB: ['NSE', 'BSE'], NSE: ['NSE'], BSE: ['BSE'] } as const;

for (const t of ['MB', 'NSE', 'BSE'] as H.Type[]) describe(t, () => {
  for (const s of EXCHANGES[t]) {
    it(`${s}: another company's first record under the IPO's symbol writes nothing and is flagged`, async () => {
      const ipo = await H.seedIpo(env, t, 'OPEN', STORED);
      const before = await page(ipo);
      const flagged = await holds();
      for (let cycle = 0; cycle < 2; cycle++) await feed(s, other(ipo), { floor: 200, cap: 210, lot: t === 'MB' ? 70 : 800 });
      const after = await page(ipo);
      expect([after.companyName, after.priceRangeMin, after.priceRangeMax, after.lotSize, after.openDate])
        .toEqual([ipo.name, before.priceRangeMin, before.priceRangeMax, before.lotSize, before.openDate]);
      expect(await scope.findSourceKeysForIpo(env.db as never, ipo.id)).toEqual([]);
      expect(await holds()).toBeGreaterThan(flagged);
    });

    it(`${s}: another company's record after the IPO's own writes nothing`, async () => {
      const ipo = await H.seedIpo(env, t);
      await feed(s, ipo);
      const before = await page(ipo);
      await feed(s, other(ipo), { floor: 200, cap: 210 });
      const after = await page(ipo);
      expect([after.companyName, after.priceRangeMin, after.priceRangeMax])
        .toEqual([ipo.name, before.priceRangeMin, before.priceRangeMax]);
    });

    it(`${s}: the same exchange changing the name it gave leaves a record for the admin`, async () => {
      const ipo = await H.seedIpo(env, t);
      await feed(s, ipo);
      await feed(s, shortName(ipo));
      expect((await page(ipo)).companyName).toBe(ipo.name);
      expect(await nameRows(ipo)).toEqual(['SOURCE_CHANGED_OWN_VALUE']);
    });

    it(`${s}: another company's record under the saved exchange number leaves a record for the admin`, async () => {
      const ipo = await H.seedIpo(env, t);
      await feed(s, ipo);
      await feed(s, other(ipo));
      expect((await page(ipo)).companyName).toBe(ipo.name);
      expect(await nameRows(ipo)).toEqual(['SOURCE_CHANGED_OWN_VALUE']);
    });

    it(`${s}: a different spelling of a name with no tracked source leaves a record for the admin`, async () => {
      const ipo = await H.seedIpo(env, t);
      await feed(s, shortName(ipo));
      expect((await page(ipo)).companyName).toBe(ipo.name);
      expect(await nameRows(ipo)).toEqual(['UNTRACKED_STORED_VALUE_DIFFERS']);
    });

    it(`${s}: a shortened name keeps the page's name`, async () => {
      const ipo = await H.seedIpo(env, t);
      await feed(s, { ...ipo, name: ipo.name.replace(/ Industries Limited$/, ' Limited') });
      expect((await page(ipo)).companyName).toBe(ipo.name);
      expect((await page(ipo)).priceRangeMax).not.toBeNull();
    });

    it(`${s}: Ltd for Limited is the same company and is accepted`, async () => {
      const ipo = await H.seedIpo(env, t);
      const flagged = await holds();
      await feed(s, { ...ipo, name: ipo.name.replace(/Limited$/, 'Ltd') });
      expect((await page(ipo)).priceRangeMax).not.toBeNull();
      expect(await holds()).toBe(flagged);
    });
  }
});
