// Requirement 3.2 (row E-symbol-match-renames-ipo): through the real live save, an exchange record that
// carries the IPO's symbol but another company's name is held and flagged; it never renames the page.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, like } from 'drizzle-orm';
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

    it(`${s}: another company's record under the saved exchange number is held whole, with one flag however often it comes`, async () => {
      const ipo = await H.seedIpo(env, t);
      await feed(s, ipo);
      const flagged = await holds();
      const theirRecord = other(ipo);
      for (let cycle = 0; cycle < 2; cycle++) await feed(s, theirRecord);
      expect((await page(ipo)).companyName).toBe(ipo.name);
      expect(await nameRows(ipo)).toEqual([]);
      expect(await holds()).toBe(flagged + 1);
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

    // Saved key (row E-saved-key-other-company): the IPO's own record has been saved, so its exchange keys are known.
    // `sameNumbers` sends the other company's record under those very numbers.
    const intruder = (ipo: H.Ipo, sameNumbers: boolean) => ({ ...other(ipo), n: sameNumbers ? ipo.n : ipo.n + 700 });
    const values = async (ipo: H.Ipo) => {
      const p = await page(ipo);
      return [p.companyName, p.priceRangeMin, p.priceRangeMax, p.lotSize, p.openDate, p.closeDate];
    };
    const theirs = () => ({ open: H.day(-2), close: H.day(5) });
    const flagsFor = async (ipo: H.Ipo) => (await env.db.select().from(env.schema.auditLogs))
      .filter((a) => a.actionType === 'IDENTITY_HELD_FOR_REVIEW' && a.ipoId === ipo.id).length;

    for (const sameNumbers of [true, false]) {
      const keys = sameNumbers ? 'same exchange numbers' : 'its own exchange numbers';

      it(`${s}: saved key, no band yet: another company's record (${keys}) fills nothing and is flagged`, async () => {
        const ipo = await H.seedIpo(env, t);
        await feed(s, ipo);
        await env.db.update(env.schema.ipos).set({ priceRangeMin: null, priceRangeMax: null, lotSize: null })
          .where(eq(env.schema.ipos.id, ipo.id));
        const before = await values(ipo);
        await feed(s, intruder(ipo, sameNumbers), { floor: 200, cap: 210, lot: t === 'MB' ? 70 : 800, ...theirs() });
        expect(await values(ipo)).toEqual(before);
        expect(await flagsFor(ipo)).toBe(1);
      });

      it(`${s}: saved key, matching band: another company's record (${keys}) moves no date and is flagged`, async () => {
        const ipo = await H.seedIpo(env, t, 'OPEN', STORED);
        await feed(s, ipo);
        const before = await values(ipo);
        await feed(s, intruder(ipo, sameNumbers), { lot: t === 'MB' ? 120 : 1600, ...theirs() });
        expect(await values(ipo)).toEqual(before);
        expect(await flagsFor(ipo)).toBe(1);
      });
    }

    for (const [label, rename] of [['Ltd for Limited', (n: string) => n.replace(/Limited$/, 'Ltd')],
      ['a shortened name', (n: string) => n.replace(/ Industries Limited$/, ' Limited')]] as const) {
      it(`${s}: saved key, ${label}: the record is still accepted`, async () => {
        const ipo = await H.seedIpo(env, t);
        await feed(s, ipo);
        const { close } = H.window('OPEN');
        await feed(s, { ...ipo, name: rename(ipo.name) }, { close: H.day(4) });
        expect((await page(ipo)).closeDate).not.toBe(close);
        expect(await flagsFor(ipo)).toBe(0);
      });
    }

    it(`${s}: saved key, a page name the admin wrote: the unchanged offer is accepted, a different one is held`, async () => {
      const ipo = await H.seedIpo(env, t);
      await feed(s, ipo);
      const adminName = H.inventName().name;
      await env.db.update(env.schema.ipos).set({ companyName: adminName }).where(eq(env.schema.ipos.id, ipo.id));
      await env.db.insert(env.schema.fieldSources)
        .values({ ipoId: ipo.id, tableName: 'ipos', fieldName: 'companyName', source: 'ADMIN', confidence: 100 } as never)
        .onConflictDoUpdate({
          target: [env.schema.fieldSources.ipoId, env.schema.fieldSources.tableName, env.schema.fieldSources.rowKey, env.schema.fieldSources.fieldName],
          set: { source: 'ADMIN' } as never,
        });
      await feed(s, ipo, { close: H.day(4) });
      expect(await flagsFor(ipo)).toBe(0);
      expect((await page(ipo)).companyName).toBe(adminName);
      const before = await values(ipo);
      await feed(s, intruder(ipo, true), { floor: 100, cap: 105, ...theirs() });
      expect(await values(ipo)).toEqual(before);
      expect(await flagsFor(ipo)).toBe(1);
    });

    // The admin renamed the page; the exchange still sends an earlier name (`edits` admin renames ago).
    const adminRename = async (ipo: H.Ipo, edits: number) => {
      let previous = ipo.name;
      for (let i = 0; i < edits; i++) {
        const next = H.inventName().name;
        await env.db.update(env.schema.ipos).set({ companyName: next }).where(eq(env.schema.ipos.id, ipo.id));
        await env.db.insert(env.schema.auditLogs).values({ adminUser: 'test', actionType: 'Field Updated', ipoId: ipo.id,
          tableName: 'ipos', fieldName: 'companyName', oldValue: previous, newValue: next } as never);
        await env.db.insert(env.schema.fieldSources)
          .values({ ipoId: ipo.id, tableName: 'ipos', fieldName: 'companyName', source: 'ADMIN', confidence: 100, previousValue: previous } as never)
          .onConflictDoUpdate({
            target: [env.schema.fieldSources.ipoId, env.schema.fieldSources.tableName, env.schema.fieldSources.rowKey, env.schema.fieldSources.fieldName],
            set: { source: 'ADMIN', previousValue: previous } as never,
          });
        previous = next;
      }
      return previous;
    };
    const noBand = { priceRangeMin: null, priceRangeMax: null, lotSize: null };
    for (const [when, stored, sent] of [
      ['the band is announced', noBand, {}],
      ['neither side has a band', noBand, { floor: undefined, cap: undefined, lot: undefined }],
      ['the open date moved', null, { open: H.day(-1), close: H.day(5) }],
    ] as const) {
      for (const edits of [1, 2]) {
        it(`${s}: renamed by an admin (${edits}x), ${when}: the record under the first name is accepted, a third company's is held`, async () => {
          const ipo = await H.seedIpo(env, t);
          await feed(s, ipo);
          if (stored) await env.db.update(env.schema.ipos).set(stored).where(eq(env.schema.ipos.id, ipo.id));
          const adminName = await adminRename(ipo, edits);
          const before = await values(ipo);
          await feed(s, intruder(ipo, true), sent);
          expect(await values(ipo)).toEqual(before);
          expect(await flagsFor(ipo)).toBe(1);
          await feed(s, ipo, sent);
          expect(await flagsFor(ipo)).toBe(1);
          const after = await page(ipo);
          expect(after.companyName).toBe(adminName);
          if (when === 'the band is announced') expect(after.priceRangeMin).not.toBeNull();
          if (when === 'the open date moved') expect(after.closeDate).toBe(H.day(5));
        });
      }
    }

    // Row E-renamed-page-close-date-unflagged: accepted on the same open date and band, so a moved closing date leaves a notice.
    const notices = async (ipo: H.Ipo) => (await env.db.select().from(env.schema.auditLogs))
      .filter((a) => a.actionType === 'Close Date Under Another Name' && a.ipoId === ipo.id);

    for (const sameNumbers of [true, false]) {
      it(`${s}: renamed page, a third name (${sameNumbers ? 'same' : 'its own'} exchange numbers) with the same open date and band moves the closing date: one notice`, async () => {
        const ipo = await H.seedIpo(env, t);
        await feed(s, ipo);
        await adminRename(ipo, 1);
        const before = (await page(ipo)).closeDate;
        const third = intruder(ipo, sameNumbers);
        for (let cycle = 0; cycle < 2; cycle++) await feed(s, third, { close: H.day(5) });
        // A second BSE issue number is a key contradiction: held whole (OD-85), so nothing moves.
        if (s === 'BSE' && !sameNumbers) {
          expect([(await page(ipo)).closeDate, await flagsFor(ipo), await notices(ipo)]).toEqual([before, 1, []]);
          return;
        }
        const [notice, ...rest] = await notices(ipo);
        expect(rest).toEqual([]);
        expect([notice.fieldName, notice.oldValue, notice.newValue, (notice.details as { incoming: { companyName: string } }).incoming.companyName])
          .toEqual(['closeDate', before, H.day(5), third.name]);
        expect((await page(ipo)).closeDate).toBe(H.day(5));
        expect(await flagsFor(ipo)).toBe(0);
      });
    }

    it(`${s}: renamed page, a third name with the stored closing date: no notice`, async () => {
      const ipo = await H.seedIpo(env, t);
      await feed(s, ipo);
      await adminRename(ipo, 1);
      await feed(s, intruder(ipo, true));
      expect(await notices(ipo)).toEqual([]);
    });

    it(`${s}: renamed page, the IPO's own record under its first name moves the closing date: saved, no notice`, async () => {
      const ipo = await H.seedIpo(env, t);
      await feed(s, ipo);
      await adminRename(ipo, 2);
      await feed(s, ipo, { close: H.day(5) });
      expect((await page(ipo)).closeDate).toBe(H.day(5));
      expect(await notices(ipo)).toEqual([]);
    });

    it(`${s}: the company's own record moves the closing date: saved, no notice`, async () => {
      const ipo = await H.seedIpo(env, t);
      await feed(s, ipo);
      await feed(s, ipo, { close: H.day(5) });
      expect((await page(ipo)).closeDate).toBe(H.day(5));
      expect(await notices(ipo)).toEqual([]);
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

// Requirement 3.2: another symbol is held before any name step can write it onto the page (row E-shree-shri-held).
const ANOTHER_SYMBOL = [
  ['the same spelling', (x: string) => `Jai Shree ${x} Limited`, (x: string) => `Jai Shree ${x} Limited`],
  ['Sri, first word', (x: string) => `Shree ${x} Limited`, (x: string) => `Sri ${x} Limited`],
  ['Sri, middle word', (x: string) => `Jai Shree ${x} Limited`, (x: string) => `Jai Sri ${x} Limited`],
  ['Sri, last word', (x: string) => `${x} Shree Limited`, (x: string) => `${x} Sri Limited`],
] as const;

// Shree and Sri are read as one name only by the early-page join, so both switch settings are run.
for (const join of ['true', 'false']) for (const t of ['MB', 'NSE', 'BSE'] as H.Type[]) describe(`${t}: another symbol, early-page join ${join}`, () => {
  let before: string | undefined;
  beforeAll(() => { before = process.env.ENABLE_EARLY_PAGE_JOIN; process.env.ENABLE_EARLY_PAGE_JOIN = join; });
  afterAll(() => { if (before === undefined) delete process.env.ENABLE_EARLY_PAGE_JOIN; else process.env.ENABLE_EARLY_PAGE_JOIN = before; });
  for (const s of EXCHANGES[t]) {
    it.each(ANOTHER_SYMBOL)(`${s}: a record under another symbol writes nothing on any of three sends (%s)`, async (_what, stored, sent) => {
      // Two invented words, as in the failed test case: long enough for the fuzzy name step to reach across one Shree-to-Sri change.
      const word = H.inventName().name.replace(/ Industries Limited$/, '');
      // The record sends the usual lot (H.base), which is a possible one, so validation lets it reach identity.
      const lotSize = H.base(t).lot - (t === 'MB' ? 40 : 200);
      const seeded = await H.seedIpo(env, t, 'OPEN', { ...STORED, lotSize, companyName: stored(word), slug: `${stored(word)} ${t} ${s} ${join}`.toLowerCase().replace(/ /g, '-') });
      const ipo = { ...seeded, name: stored(word) };
      const theirs = { ...ipo, name: sent(word), symbol: `ZZ${seeded.n}Q` };
      const flagged = await holds();
      for (let cycle = 0; cycle < 3; cycle++) {
        await feed(s, theirs);
        const after = await page(ipo);
        expect([after.companyName, after.symbol, after.lotSize]).toEqual([ipo.name, ipo.symbol, lotSize]);
      }
      // Read as one name: held and flagged. With the join off a Sri spelling is simply another name.
      if (join === 'true' || stored(word) === sent(word)) expect(await holds()).toBeGreaterThan(flagged);
      await env.db.delete(env.schema.ipos).where(like(env.schema.ipos.companyName, `%${word}%`));
    });
  }
});

// Requirement 3.2 (row E-symbol-alias-no-notice): a symbol an admin replaced is still remembered, and it binds
// on the same open date and price band, which another company can also have.
for (const t of ['MB', 'NSE', 'BSE'] as H.Type[]) describe(`${t}: a record through a kept old symbol`, () => {
  for (const s of EXCHANGES[t]) {
    const seedWithOldSymbol = async () => {
      const { open, close } = H.window('OPEN');
      const ipo = await H.seedIpo(env, t, 'OPEN', { ...STORED, openDate: open, closeDate: close });
      const old = { ...ipo, symbol: `OLD${ipo.n}Q` };
      await env.db.insert(env.schema.ipoIdentifierAliases).values({ ipoId: ipo.id, kind: 'SYMBOL', value: old.symbol });
      return { ipo, old };
    };

    it(`${s}: under another company's name it writes nothing and is flagged`, async () => {
      const { ipo, old } = await seedWithOldSymbol();
      const before = (await page(ipo)).closeDate;
      const flagged = await holds();
      for (let cycle = 0; cycle < 2; cycle++) await feed(s, other(old), { close: H.day(5) });
      expect([(await page(ipo)).companyName, (await page(ipo)).closeDate]).toEqual([ipo.name, before]);
      expect(await scope.findSourceKeysForIpo(env.db as never, ipo.id)).toEqual([]);
      expect(await holds()).toBeGreaterThan(flagged);
    });

    it(`${s}: the page's own record is accepted`, async () => {
      const { ipo, old } = await seedWithOldSymbol();
      const flagged = await holds();
      await feed(s, old, { close: H.day(5) });
      expect((await page(ipo)).closeDate).toBe(H.day(5));
      expect(await holds()).toBe(flagged);
    });
  }
});

// OD-83: the live-figures and opening-day runs save the relaunch's NSE number without writing the symbol.
for (const t of ['MB', 'NSE'] as H.Type[]) describe(`${t}: a relaunch under a new symbol, saved first by a run that writes no symbol`, () => {
  it('is written by the full run on every send, and never held', async () => {
    const ipo = await H.seedIpo(env, t, 'OPEN');
    await feed('NSE', ipo);
    const keys = () => env.db.select().from(env.schema.ipoSourceKeys).where(eq(env.schema.ipoSourceKeys.ipoId, ipo.id));
    const [first] = await keys();
    const symbol = `NW${ipo.n}Q`;
    const relaunch = { ...ipo, symbol, phase: 'UPCOMING' as const };
    const next = H.base(t, 'UPCOMING');
    const repo = new scope.IPORepository(env.db, env.redis as never);
    await repo.bindSourceKeys(ipo.id, [{
      source: 'NSE', keyType: 'NSE_ISSUE', keyValue: first.keyValue.replace(ipo.symbol, symbol),
      attrs: first.attrs as never, recordOpenDate: next.open,
    }], { boundVia: 'NAME', boundBy: 'scraper:NSE' });
    expect((await keys()).map((k) => k.state).sort()).toEqual(['ACTIVE', 'SUPERSEDED']);
    const flagged = await holds();
    for (let cycle = 0; cycle < 3; cycle++) await feed('NSE', relaunch);
    const after = await page(ipo);
    expect([after.symbol, after.openDate]).toEqual([symbol, next.open]);
    expect(await holds()).toBe(flagged);
  });
});
