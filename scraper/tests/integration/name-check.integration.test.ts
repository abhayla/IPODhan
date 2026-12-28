// Moved from the first-ten-fields tests (row E-tests-first-ten, group 2).
// Group 2: one name check for every name field, every source, every type.
// Spec L108 (one name check), L213 (case 7), L98 D14; ruling_w6_names (row E-specs-four-sources): an entry that cannot
// be a name fails that source's whole list, the next source is used, a good stored list stays if none passes,
// an odd form passes (D18), the one-word name "Bigshare" passes.
import { beforeAll, describe, expect, it } from 'vitest';
import * as H from '../helpers/first-ten-harness';

let env: H.Env;
beforeAll(async () => { env = await H.load(); });

const BAD = ['022-2262 1234', 'and', 'info@example.com', 'www.example.com', '12345'];
const GOOD = ['360 ONE WAM Limited', 'Bigshare', 'J. M. Financial Limited', '3P Capital Advisors Limited'];
const FIRM = 'Quillon Capital Advisors Limited';
const BAND = { price_band_floor: 100, price_band_cap: 105 };

type S = 'DOC' | 'BSE' | 'CG';
type Key = 'lm' | 'registrar' | 'marketMaker' | 'officer';
interface F { key: Key; label: string; sources: (t: H.Type) => S[] }
const FIELDS: F[] = [
  { key: 'lm', label: 'lead managers', sources: (t) => t === 'NSE' ? ['DOC', 'CG'] : ['BSE', 'DOC', 'CG'] },
  { key: 'registrar', label: 'registrar', sources: (t) => t === 'NSE' ? ['DOC'] : ['BSE', 'DOC'] },
  { key: 'marketMaker', label: 'market maker', sources: (t) => t === 'MB' ? [] : ['DOC'] },
  { key: 'officer', label: 'compliance officer', sources: () => ['DOC'] },
];
const DOC_KEY = { lm: 'lead_managers', registrar: 'registrar_name', marketMaker: 'market_maker_name', officer: 'compliance_officer' } as const;

function feed(ipo: H.Ipo, f: F, s: S, names: string[], doc: 'RHP' | 'PRICE_BAND_AD' = 'RHP') {
  if (s === 'DOC') return H.docSource(env, ipo, { ...BAND, [DOC_KEY[f.key]]: f.key === 'lm' ? names : names[0] }, doc);
  if (s === 'BSE') return H.bseSource(env, ipo, f.key === 'lm' ? { lm: names } : { registrar: names[0] });
  return H.cgSource(env, ipo, { lm: names });
}
const read = async (ipo: H.Ipo, f: F) => (await H.stored(env, ipo))[f.key];
const want = (f: F, names: string[]) => f.key === 'lm' ? names : names[0];

for (const t of ['MB', 'NSE', 'BSE'] as H.Type[]) describe(t, () => {
  for (const f of FIELDS) for (const s of f.sources(t)) {
    for (const good of GOOD) {
      it(`[L108 L213] ${f.label} from ${s}: real name "${good}" passes`, async () => {
        const ipo = await H.seedIpo(env, t, 'CLOSED');
        await feed(ipo, f, s, [good]);
        expect(await read(ipo, f)).toEqual(want(f, [good]));
      });
    }
    for (const bad of BAD) {
      // For a list, a good firm rides along: the bad entry fails the whole list (ruling W6).
      const names = f.key === 'lm' ? [FIRM, bad] : [bad];
      it(`[L108 L213] ${f.label} from ${s}: "${bad}" is not saved`, async () => {
        const ipo = await H.seedIpo(env, t, 'CLOSED');
        await feed(ipo, f, s, names);
        const st = await H.stored(env, ipo);
        expect({ saved: st[f.key], recordProcessed: st.band[1] }).toEqual({ saved: null, recordProcessed: 105 });
      });
    }
    it(`[L108 L99] ${f.label} from ${s}: a good stored value stays when a later read is junk`, async () => {
      const ipo = await H.seedIpo(env, t, 'CLOSED');
      await feed(ipo, f, s, [FIRM]);
      await feed(ipo, f, s, [BAD[0]]);
      expect(await read(ipo, f)).toEqual(want(f, [FIRM]));
    });
  }
  // The next source is used when the higher one fails the check (D14).
  const lm = FIELDS[0];
  const order = lm.sources(t);
  for (let i = 0; i < order.length - 1; i++) {
    const hi = order[i], lo = order[i + 1];
    for (const lowFirst of [true, false]) {
      it(`[L98 L108] lead managers: junk from ${hi} gives way to ${lo} (${lowFirst ? lo : hi} arrives first)`, async () => {
        const ipo = await H.seedIpo(env, t, 'CLOSED');
        const steps: Array<[S, string[]]> = lowFirst ? [[lo, [FIRM]], [hi, [BAD[0]]]] : [[hi, [BAD[0]]], [lo, [FIRM]]];
        for (const [s, n] of steps) await feed(ipo, lm, s, n);
        expect(await read(ipo, lm)).toEqual([FIRM]);
      });
    }
  }
});

// A junk read of a final document must not clear the good value a draft stored (ruling W6, D15).
describe('a junk RHP after a good DRHP', () => {
  const cases = [
    { key: 'lm', field: 'lead_managers', good: [FIRM], junk: [FIRM, 'and'] },
    { key: 'registrar', field: 'registrar_name', good: 'Bigshare Services Private Limited', junk: '022-2262 1234' },
  ] as const;
  for (const c of cases) {
    it(`keeps the stored ${c.field}`, async () => {
      const ipo = await H.seedIpo(env, 'MB', 'CLOSED');
      await H.docSource(env, ipo, { ...BAND, [c.field]: c.good }, 'DRHP');
      await H.docSource(env, ipo, { ...BAND, [c.field]: c.junk }, 'RHP');
      expect((await H.stored(env, ipo))[c.key]).toEqual(c.good);
    });
  }
});
