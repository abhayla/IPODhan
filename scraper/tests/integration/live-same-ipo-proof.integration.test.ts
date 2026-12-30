// Requirement 6.2 (row W6-09): through the real live save, each IPO type, is an exchange record noted as
// proven to be the row's IPO? The proof is read inside the record's own scope (an outer scope is reused).
import { beforeAll, describe, expect, it } from 'vitest';
import * as H from './live-save-harness';

let env: H.Env;
let scope: typeof import('@ipodhan/shared/repositories');
beforeAll(async () => {
  env = await H.load();
  scope = await import('@ipodhan/shared/repositories');
});

type Exchange = 'NSE' | 'BSE';
const EXCHANGES: Record<H.Type, Exchange[]> = { MB: ['NSE', 'BSE'], NSE: ['NSE'], BSE: ['BSE'] };

const proven = (ipo: H.Ipo, run: () => Promise<unknown>) =>
  scope.withSourceKeyLineage(async () => {
    await run();
    return scope.exchangeRevisionProvenFor(ipo.id);
  });
const feed = (s: Exchange, ipo: H.Ipo) => (s === 'NSE' ? H.nseSource(env, ipo, {}) : H.bseSource(env, ipo, {}));

for (const t of ['MB', 'NSE', 'BSE'] as H.Type[]) describe(t, () => {
  for (const s of EXCHANGES[t]) {
    it(`${s}: the row's symbol and name on the first record are proof, and its saved number proves the next one`, async () => {
      const ipo = await H.seedIpo(env, t);
      expect(await proven(ipo, () => feed(s, ipo))).toBe(true);
      const keys = await scope.findSourceKeysForIpo(env.db as never, ipo.id);
      expect(keys.map((k) => k.source)).toContain(s);
      expect(await proven(ipo, () => feed(s, ipo))).toBe(true);
    });

    it(`${s}: a record under another company name, matched by symbol alone, is held: no proof, no saved number`, async () => {
      const ipo = await H.seedIpo(env, t);
      expect(await proven(ipo, () => feed(s, { ...ipo, name: H.inventName().name }))).toBe(false);
      expect(await scope.findSourceKeysForIpo(env.db as never, ipo.id)).toEqual([]);
    });

    it(`${s}: a record bound by name alone is no proof`, async () => {
      const ipo = await H.seedIpo(env, t, 'OPEN', { symbol: null });
      expect(await proven(ipo, () => feed(s, ipo))).toBe(false);
      // It did bind that row: the miss above is the proof rule, not a failed match.
      expect((await scope.findSourceKeysForIpo(env.db as never, ipo.id)).map((k) => k.source)).toContain(s);
    });
  }

  it('a Chittorgarh record is no proof', async () => {
    const ipo = await H.seedIpo(env, t);
    expect(await proven(ipo, () => H.cgSource(env, ipo, {}))).toBe(false);
  });
});
