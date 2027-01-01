// Requirement 3.2 (row E-isin-alias-not-judged): another company's record never changes an IPO through an ISIN an
// admin removed, on the real live save path.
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
const other = (ipo: H.Ipo) => ({ ...ipo, name: H.inventName().name });
const STORED = { priceRangeMin: '100', priceRangeMax: '105', lotSize: 140 };
const EXCHANGES = { MB: ['NSE', 'BSE'], NSE: ['NSE'], BSE: ['BSE'] } as const;

// Requirement 3.2 (row E-isin-alias-not-judged): an ISIN an admin removed is still remembered and binds on the same
// open date and price band. The shared harness sends no ISIN, so the record is built here.
const feedWithIsin = async (s: 'NSE' | 'BSE', ipo: H.Ipo, isin: string, close: string) => {
  const Base: any = s === 'NSE' ? env.nseO.NSEScraperOrchestratorV2 : env.bseO.BSEScraperOrchestratorV2;
  const b = H.base(ipo.type, ipo.phase);
  const nseDate = (iso: string) => `${iso.slice(8)}-${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(iso.slice(5, 7)) - 1]}-${iso.slice(0, 4)}`;
  const record: any = s === 'NSE'
    ? env.nse.transformIPOData({
      companyName: ipo.name, symbol: ipo.symbol, series: ipo.type === 'MB' ? 'EQ' : 'SME', platform: ipo.type === 'MB' ? 'MAINBOARD' : 'SME',
      issuePrice: `Rs.${b.floor} to Rs.${b.cap}`, issueStartDate: nseDate(b.open), issueEndDate: nseDate(close), status: 'Active',
      noOfSharesOffered: String(b.shares), lotSize: String(b.lot), faceValue: '10',
    } as never, 'ipo')
    : env.bse.mapBSEToScrapedIPO(
      { Scrip_name: ipo.name, Start_Dt: `${b.open}T00:00:00`, End_Dt: `${close}T00:00:00`, Status: 'L', IR_flag: 'IPO', IR_FLAG_FULL: 'Book Building', IPO_NO: 9000 + ipo.n, Scrip_cd: 500000 + ipo.n } as never,
      { IPO_NO: String(9000 + ipo.n), ScripCode: String(500000 + ipo.n), ScripName: ipo.name, Symbol: ipo.symbol, Issue_Period: '', Issue_Size_No_of_shares: String(b.shares), Price_Band: `${b.floor}.00-${b.cap}.00`, Face_Value: '10.00', Market_Lot: String(b.lot), Book_Running_Lead_Manager: '', Registrar: '' } as never);
  record.isin = isin;
  class Fed extends Base { async scrapeData() { return { ipos: [record], subscriptions: [] }; } }
  await new (Fed as any)().run();
};

for (const t of ['MB', 'NSE', 'BSE'] as H.Type[]) describe(`${t}: a record through a kept old ISIN`, () => {
  for (const s of EXCHANGES[t]) {
    const seedWithOldIsin = async () => {
      const { open, close } = H.window('OPEN');
      const ipo = await H.seedIpo(env, t, 'OPEN', { ...STORED, openDate: open, closeDate: close });
      const isin = `INE${String(ipo.n).padStart(6, '0')}Q01`;
      await env.db.insert(env.schema.ipoIdentifierAliases).values({ ipoId: ipo.id, kind: 'ISIN', value: isin });
      return { ipo, isin };
    };

    it(`${s}: under another company's name it writes nothing and is flagged`, async () => {
      const { ipo, isin } = await seedWithOldIsin();
      const before = (await page(ipo)).closeDate;
      const flagged = await holds();
      const theirs = other(ipo);
      for (let cycle = 0; cycle < 3; cycle++) await feedWithIsin(s, theirs, isin, H.day(5));
      expect([(await page(ipo)).companyName, (await page(ipo)).closeDate]).toEqual([ipo.name, before]);
      expect(await scope.findSourceKeysForIpo(env.db as never, ipo.id)).toEqual([]);
      expect(await holds()).toBe(flagged + 1);
    });

    it(`${s}: the page's own record is accepted`, async () => {
      const { ipo, isin } = await seedWithOldIsin();
      const flagged = await holds();
      await feedWithIsin(s, ipo, isin, H.day(5));
      expect((await page(ipo)).closeDate).toBe(H.day(5));
      expect(await holds()).toBe(flagged);
    });
  }
});
