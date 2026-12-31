import { describe, it, expect, vi } from 'vitest';
import {
  normalizeSourceKeyValue,
  nseIssueKeyValue,
  chittorgarhPageId,
  recheckKeyBind,
  od83Supersedes,
  normalizeSourceKeyRefs,
  supersedeOlderKeysOnRelaunchMerge,
  recordSourceKeys,
  planSourceKeyWrite,
  findSourceKeyHits,
  resolveBySourceKeys,
  sameIpoByOwnKey,
  sameIpoBySymbol,
  SourceKeyHeldError,
  SOURCE_KEY_NO_WRITE_ERROR_NAMES,
  type SourceKeyRef,
} from './ipo-source-keys';
import { resolveIpoRow } from './ipo-identity';
import { logger } from '../logger';
import type { IPORepository } from './ipo-repository';
import {
  withSourceKeyLineage,
  noteSourceKeyBind,
  sourceKeyLineageFor,
  noteExchangeRevisionProof,
  exchangeRevisionProvenFor,
} from './source-key-lineage';
import { FieldSourcesRepository } from './field-sources-repository';
import { REPOINT_TABLES, checkMergeEligibility, assessRelaunch, relaunchException } from '../utils/duplicate-ipo-merge';

// OD-85 / OD-86 pure rules (docs/design/data-sourcing-pull-model.md §2.3.3.2, §2.3.3.3).
describe('OD-85 key values', () => {
  it('trims and upper-cases (BSE "MOMSBELIEF " F-133); NSE key is SYMBOL|SERIES and needs a series', () => {
    expect(normalizeSourceKeyValue('MOMSBELIEF ')).toBe('MOMSBELIEF');
    expect(nseIssueKeyValue('momsbelief ', 'eq')).toBe('MOMSBELIEF|EQ');
    expect(nseIssueKeyValue('COALINDIA', null)).toBeNull();
  });
  it('the Chittorgarh page id ignores the slug (F-148)', () => {
    expect(chittorgarhPageId('https://www.chittorgarh.com/ipo/hero-motors-ipo/2225/')).toBe('2225');
    expect(chittorgarhPageId('https://www.chittorgarh.com/ipo/x/2225/')).toBe('2225');
    expect(chittorgarhPageId('https://www.chittorgarh.com/ipo/no-id/')).toBeNull();
  });
  it('collapses duplicate refs and drops malformed ones', () => {
    expect(normalizeSourceKeyRefs([
      { source: 'BSE', keyType: 'BSE_IPO_NO', keyValue: ' 7900' },
      { source: 'BSE', keyType: 'BSE_IPO_NO', keyValue: '7900' },
      { source: 'BSE', keyType: 'BSE_IPO_NO', keyValue: '   ' },
    ]).map((r) => r.keyValue)).toEqual(['7900']);
  });
});

describe('OD-85 re-check on every key bind', () => {
  const row = { offeringType: 'IPO', segment: 'SME', openDate: '2026-08-19', priceRangeMin: 95, cin: null, isin: 'INE1B7I01014' };
  it('passes the Dhanwel re-read (57 days, same band)', () => {
    expect(recheckKeyBind({ openDate: '2026-06-23', priceRangeMin: 95, segment: 'SME' }, row).ok).toBe(true);
  });
  it('an ISIN contradiction is an identifier contradiction (-> DISPUTED); Himalaya values', () => {
    expect(recheckKeyBind({ isin: 'INE1OTR01013' }, row)).toMatchObject({ ok: false, identifierContradiction: true });
  });
  it('type, segment, band and >180 days each refuse without disputing the key', () => {
    expect(recheckKeyBind({ offeringType: 'OFS' }, row)).toMatchObject({ ok: false, identifierContradiction: false });
    expect(recheckKeyBind({ segment: 'MAINBOARD' }, row).ok).toBe(false);
    expect(recheckKeyBind({ priceRangeMin: 100 }, row).ok).toBe(false);
    expect(recheckKeyBind({ openDate: '2027-03-01' }, row).ok).toBe(false);
  });
});

describe('OD-83 supersede test', () => {
  const same = { shares: 2_700_000, priceMin: 95, priceMax: 99 };
  it('same shares + band + older postponed -> supersede (Dhanwel 7794 -> 7900)', () => {
    expect(od83Supersedes({ attrs: { ...same, postponed: true }, recordOpenDate: '2026-06-23' }, { attrs: same, recordOpenDate: '2026-08-19' }).ok).toBe(true);
  });
  it('strictly earlier also passes; equal dates without postponed flag hold', () => {
    expect(od83Supersedes({ attrs: same, recordOpenDate: '2026-06-23' }, { attrs: same, recordOpenDate: '2026-08-19' }).ok).toBe(true);
    expect(od83Supersedes({ attrs: same, recordOpenDate: '2026-08-19' }, { attrs: same, recordOpenDate: '2026-08-19' }).ok).toBe(false);
  });
  it('a differing band or an unknown share count holds', () => {
    expect(od83Supersedes({ attrs: { ...same, postponed: true } }, { attrs: { ...same, priceMin: 100, priceMax: 105 } }).ok).toBe(false);
    expect(od83Supersedes({ attrs: { priceMin: 95, priceMax: 99, postponed: true } }, { attrs: same }).ok).toBe(false);
  });
});

describe('merge tool (OD-85 repoint, OD-86 relaunch exception)', () => {
  it('ipo_source_keys is on the repoint list', () => {
    expect(REPOINT_TABLES.has('ipo_source_keys')).toBe(true);
  });
  const keep = { openDate: '2026-08-19', symbol: 'DHANWEL', cin: null };
  const drop = { openDate: '2026-06-23', symbol: 'DHANWEL', cin: null };
  const attrs = { shares: 2_700_000, priceMin: 95, priceMax: 99 };
  const base = {
    keepOpenDate: keep.openDate, dropOpenDate: drop.openDate, keepCompanyName: 'Dhanwel Hybrid Seeds Ltd', dropCompanyName: 'Dhanwel Hybrid Seeds Ltd',
    forceDifferentName: false, identifiers: [{ column: 'bse_ipo_no', keepValue: 7900, dropValue: 7794 }, { column: 'symbol', keepValue: 'DHANWEL', dropValue: 'DHANWEL' }],
    keepIssueSize: null, dropIssueSize: null,
  };
  it('relaunch (older postponed) merges despite differing dates and IPO_NOs', () => {
    const relaunch = assessRelaunch(keep, drop, [{ attrs }], [{ attrs: { ...attrs, postponed: true } }]);
    expect(relaunchException(relaunch)).toBe(true);
    expect(checkMergeEligibility({ ...base, relaunch })).toEqual({ eligible: true });
  });
  it('without the postponed flag, OD-69 refuses as before', () => {
    const relaunch = assessRelaunch(keep, drop, [{ attrs }], [{ attrs }]);
    expect(checkMergeEligibility({ ...base, relaunch }).eligible).toBe(false);
  });
  it('the exception is bounded by OD-35: 180 days apart merges, 181 days apart is refused', () => {
    const relaunch = assessRelaunch(keep, drop, [{ attrs }], [{ attrs: { ...attrs, postponed: true } }]);
    // 2026-06-23 + 180 days = 2026-12-20; + 181 = 2026-12-21
    expect(checkMergeEligibility({ ...base, keepOpenDate: '2026-12-20', relaunch })).toEqual({ eligible: true });
    const r = checkMergeEligibility({ ...base, keepOpenDate: '2026-12-21', relaunch });
    expect(r.eligible).toBe(false);
    expect((r as { reason: string }).reason).toMatch(/181 day\(s\) apart.*180-day window/);
  });
  it('a differing ISIN is still refused under the exception', () => {
    const relaunch = assessRelaunch(keep, drop, [{ attrs }], [{ attrs: { ...attrs, postponed: true } }]);
    const r = checkMergeEligibility({ ...base, relaunch, identifiers: [...base.identifiers, { column: 'isin', keepValue: 'INE1B7I01014', dropValue: 'INE1OTR01013' }] });
    expect(r.eligible).toBe(false);
  });
});

describe('OD-85 write rule: binding key ids reach field_sources.data_lineage (scope semantics)', () => {
  it('a key noted inside a record scope is returned for that ipo only, never outside the scope', async () => {
    expect(sourceKeyLineageFor('ipo-1')).toBeNull();
    await withSourceKeyLineage(async () => {
      noteSourceKeyBind('ipo-1', ['k1']);
      noteSourceKeyBind('ipo-1', ['k1', 'k2']);
      expect(sourceKeyLineageFor('ipo-1')).toEqual({ sourceKeyIds: ['k1', 'k2'] });
      expect(sourceKeyLineageFor('ipo-2')).toBeNull();
      // a nested scope is the same record: it sees and extends the outer note
      await withSourceKeyLineage(async () => {
        expect(sourceKeyLineageFor('ipo-1')).toEqual({ sourceKeyIds: ['k1', 'k2'] });
      });
    });
    expect(sourceKeyLineageFor('ipo-1')).toBeNull();
  });
  it('two records processed concurrently never see each other\'s keys', async () => {
    const seen: unknown[] = [];
    await Promise.all(['a', 'b'].map((id) => withSourceKeyLineage(async () => {
      noteSourceKeyBind(`ipo-${id}`, [`k-${id}`]);
      await new Promise((r) => setTimeout(r, 5));
      seen.push([sourceKeyLineageFor('ipo-a'), sourceKeyLineageFor('ipo-b')]);
    })));
    expect(seen).toContainEqual([{ sourceKeyIds: ['k-a'] }, null]);
    expect(seen).toContainEqual([null, { sourceKeyIds: ['k-b'] }]);
  });
});

describe('OD-86 + OD-83 at merge time: supersedeOlderKeysOnRelaunchMerge', () => {
  const key = (id: string, ipoId: string, source: string, keyType: string, keyValue: string, state = 'ACTIVE') =>
    ({ id, ipoId, source, keyType, keyValue, state }) as never;
  it('the older record\'s key of a source the newer also carries is SUPERSEDED by the newer key; others are untouched', async () => {
    const updates: { set: Record<string, unknown> }[] = [];
    const tx = { update: () => ({ set: (set: Record<string, unknown>) => ({ where: async () => { updates.push({ set }); } }) }) } as never;
    const ids = await supersedeOlderKeysOnRelaunchMerge(
      tx,
      [key('o-bse', 'old', 'BSE', 'BSE_IPO_NO', '7794'), key('o-cg', 'old', 'CHITTORGARH', 'CG_PAGE_ID', '2846')],
      [key('n-bse', 'new', 'BSE', 'BSE_IPO_NO', '7900')],
      'test'
    );
    expect(ids).toEqual(['o-bse']);
    expect(updates.length).toBe(1);
    expect(updates[0].set.state).toBe('SUPERSEDED');
    expect(updates[0].set.supersededBy).toBe('n-bse');
  });
});

describe('OD-85 write rule wired into FieldSourcesRepository.trackFieldUpdate', () => {
  const captureRepo = () => {
    const inserted: Record<string, unknown>[] = [];
    const db = {
      insert: () => ({
        values: (v: Record<string, unknown>) => {
          inserted.push(v);
          return { onConflictDoUpdate: () => ({ returning: async () => [v] }) };
        },
      }),
    } as never;
    const redis = { del: async () => 0, keys: async () => [], scan: async () => ['0', []], get: async () => null } as never;
    return { repo: new FieldSourcesRepository(db, redis), inserted };
  };
  it('a write inside a key-bind scope for that ipo carries sourceKeyIds merged into its lineage; outside it, lineage is unchanged', async () => {
    const { repo, inserted } = captureRepo();
    await withSourceKeyLineage(async () => {
      noteSourceKeyBind('ipo-1', ['key-7900']);
      await repo.trackFieldUpdate({ ipoId: 'ipo-1', tableName: 'ipos', fieldName: 'openDate', source: 'BSE' as never, dataLineage: { policyOrigin: 'm' } });
      await repo.trackFieldUpdate({ ipoId: 'ipo-other', tableName: 'ipos', fieldName: 'openDate', source: 'BSE' as never });
    });
    await repo.trackFieldUpdate({ ipoId: 'ipo-1', tableName: 'ipos', fieldName: 'closeDate', source: 'BSE' as never });
    expect(inserted.map((v) => v.dataLineage)).toEqual([{ policyOrigin: 'm', sourceKeyIds: ['key-7900'] }, null, null]);
  });
});

// ---------------------------------------------------------------------------------------------
// Round 2 (Tier A review MAJOR-2 + LOW): a DISPUTED key must not be re-bound to the same wrong row
// by the fallback order, and a held key write fails loudly. The DB is a fake that returns the
// row's keys for every select; the real-Postgres proof is the Himalaya two-cycle integration case.
// ---------------------------------------------------------------------------------------------
function fakeKeyDb(keyRows: Record<string, unknown>[]) {
  const inserted: unknown[] = [];
  const db = {
    select: () => ({ from: () => ({ where: async () => keyRows }) }),
    insert: () => ({ values: (v: unknown) => { inserted.push(v); return { returning: async () => [{ id: 'new-key' }] }; } }),
    update: () => ({ set: () => ({ where: () => Object.assign(Promise.resolve([]), { returning: async () => [] }) }) }),
    execute: async () => ({ rows: [] }),
  };
  return { db, inserted };
}
const SOLAR = { id: 'solar', slug: 'himalayan-solar-ltd', companyName: 'Himalayan Solar Ltd', segment: 'SME', offeringType: 'IPO',
  openDate: '2026-09-25', priceRangeMin: 98, symbol: 'HIMALAYAN', isin: 'INE1B7I01014', status: 'UPCOMING' };
const DISPUTED_2716 = { id: 'k1', ipoId: 'solar', source: 'CHITTORGARH', keyType: 'CG_PAGE_ID', keyValue: '2716', bindingValue: null,
  state: 'DISPUTED', stateReason: 'key_contradiction: ISIN differs (INE1OTR01013 vs INE1B7I01014)', attrs: null, recordOpenDate: null };
const KEY_2716: SourceKeyRef[] = [{ source: 'CHITTORGARH', keyType: 'CG_PAGE_ID', keyValue: '2716' }];

function stubRepo(db: unknown, row: unknown) {
  return {
    sourceKeyDb: () => db,
    findByCin: vi.fn().mockResolvedValue([]),
    findByIsin: vi.fn().mockResolvedValue(null),
    findBySymbol: vi.fn().mockResolvedValue(row),
    findByNormalizedName: vi.fn().mockResolvedValue(null),
    findByNormalizedNamePrefix: vi.fn().mockResolvedValue([]),
    findBySlug: vi.fn().mockResolvedValue(null),
    findByFuzzyName: vi.fn().mockResolvedValue(null),
    findLiveByOpenDate: vi.fn().mockResolvedValue([]),
    findByIdUncached: vi.fn().mockResolvedValue(row),
  } as unknown as IPORepository;
}
const nutravedics = (isin: string | null) => ({
  companyName: 'Himalaya Nutravedics India Ltd', normalizedName: 'himalaya nutravedics india', slug: 'himalaya-nutravedics-india-ltd',
  symbol: 'HIMALAYAN', isin, openDate: '2026-09-22', priceRangeMin: null, segment: 'SME', sourceKeys: KEY_2716,
});

describe('MAJOR-2: a DISPUTED key is never re-bound to the same wrong row by the fallback order', () => {
  it('fallback binds the row the key is DISPUTED on (no ISIN this read) -> held, key_disputed_rebind_refused', async () => {
    const { db } = fakeKeyDb([DISPUTED_2716]);
    await expect(resolveIpoRow(stubRepo(db, SOLAR), nutravedics(null) as never)).rejects.toThrow(/key_disputed_rebind_refused/);
  });
  it('the same fallback bind with no DISPUTED key on the row binds as before', async () => {
    const { db } = fakeKeyDb([]);
    await expect(resolveIpoRow(stubRepo(db, SOLAR), nutravedics(null) as never)).resolves.toMatchObject({ id: 'solar' });
  });
  it('OD-69: a fallback bind whose KNOWN ISIN differs from the row is held (Himalaya INE1OTR01013 vs INE1B7I01014)', async () => {
    const { db } = fakeKeyDb([]);
    await expect(resolveIpoRow(stubRepo(db, SOLAR), nutravedics('INE1OTR01013') as never)).rejects.toThrow(/ISIN differs \(INE1OTR01013 vs INE1B7I01014\)/);
  });
  it('write rule: recordSourceKeys refuses a key DISPUTED on this row, throws, inserts nothing', async () => {
    const { db, inserted } = fakeKeyDb([DISPUTED_2716]);
    await expect(recordSourceKeys(db as never, 'solar', KEY_2716, { boundVia: 'SYMBOL', boundBy: 't' })).rejects.toBeInstanceOf(SourceKeyHeldError);
    expect(inserted).toEqual([]);
    expect(SOURCE_KEY_NO_WRITE_ERROR_NAMES.has('SourceKeyHeldError')).toBe(true);
  });
});

describe('LOW-7: a held key write fails loudly (throws inside the transaction) instead of returning quietly', () => {
  it('a second BSE key failing OD-83 against the row\'s ACTIVE key throws SourceKeyHeldError and inserts nothing', async () => {
    const active = { id: 'k0', ipoId: 'row', source: 'BSE', keyType: 'BSE_IPO_NO', keyValue: '7000', bindingValue: '7000', state: 'ACTIVE',
      attrs: { shares: 1000, priceMin: 10, priceMax: 11 }, recordOpenDate: '2026-06-01' };
    const { db, inserted } = fakeKeyDb([active]);
    await expect(recordSourceKeys(db as never, 'row', [{ source: 'BSE', keyType: 'BSE_IPO_NO', keyValue: '7001', attrs: { shares: 2000, priceMin: 10, priceMax: 11 } }],
      { boundVia: 'NAME', boundBy: 't' })).rejects.toThrow(/held \(OD-83\)/);
    expect(inserted).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// #1290 m3/m4 (§9.2 item 26): resolveBySourceKeys reports `admin_removed` when EVERY live hit is a
// key an admin edit superseded; the caller then corroborates or holds. The fake answers the two
// selects resolveBySourceKeys makes in order: the keys, then the rows they belong to.
// ---------------------------------------------------------------------------------------------
function twoSelectDb(keyRows: Record<string, unknown>[], ipoRows: Record<string, unknown>[]) {
  let call = 0;
  return {
    select: () => ({ from: () => ({ where: async () => (call++ === 0 ? keyRows : ipoRows) }) }),
    update: () => ({ set: () => ({ where: () => Object.assign(Promise.resolve([]), { returning: async () => [] }) }) }),
    execute: async () => ({ rows: [] }),
  };
}
const BSE_7794: SourceKeyRef = { source: 'BSE', keyType: 'BSE_IPO_NO', keyValue: '7794' };
const ROW_A = { id: 'row-a', slug: 'alpha-ltd', companyName: 'Alpha Ltd', status: 'UPCOMING', offeringType: 'IPO', segment: 'MAINBOARD',
  openDate: '2026-10-05', priceRangeMin: 100, priceRangeMax: 105, cin: null, isin: null };
const adminRemovedKey = (over: Record<string, unknown> = {}) => ({ id: 'k-adm', ipoId: 'row-a', ...BSE_7794, bindingValue: '7794', state: 'SUPERSEDED',
  stateReason: 'admin_edit: removed by admin (belongs to another offering)', attrs: null, recordOpenDate: null, ...over });

describe('#1290 m3: resolveBySourceKeys names an admin-removed key hit', () => {
  it('every live hit an admin edit superseded -> admin_removed (not superseded, not bound)', async () => {
    const r = await resolveBySourceKeys(twoSelectDb([adminRemovedKey()], [ROW_A]) as never, { companyName: 'Beta Ltd', openDate: '2026-10-05' } as never, [BSE_7794]);
    expect(r).toEqual({ kind: 'admin_removed', ipoId: 'row-a', keyIds: ['k-adm'] });
  });
  it('an OD-83 relaunch SUPERSEDED key is not admin-removed -> superseded', async () => {
    const relaunch = adminRemovedKey({ stateReason: 'OD-83 relaunch: superseded by 7900 (same shares)' });
    const r = await resolveBySourceKeys(twoSelectDb([relaunch], [ROW_A]) as never, { companyName: 'Alpha Ltd', openDate: '2026-10-05' } as never, [BSE_7794]);
    expect(r.kind).toBe('superseded');
  });
  it('one admin-removed hit mixed with one ordinary SUPERSEDED hit is superseded (every() is not met)', async () => {
    const relaunch = adminRemovedKey({ id: 'k-rel', keyType: 'CG_PAGE_ID', source: 'CHITTORGARH', bindingValue: '55', keyValue: '55', stateReason: 'OD-83 relaunch: x' });
    const refs: SourceKeyRef[] = [BSE_7794, { source: 'CHITTORGARH', keyType: 'CG_PAGE_ID', keyValue: '55' }];
    const r = await resolveBySourceKeys(twoSelectDb([adminRemovedKey(), relaunch], [ROW_A]) as never, { companyName: 'Alpha Ltd', openDate: '2026-10-05' } as never, refs);
    expect(r.kind).toBe('superseded');
  });
  it('an admin-removed key on an ENDED offering is released and binds nothing -> miss', async () => {
    const r = await resolveBySourceKeys(twoSelectDb([adminRemovedKey()], [{ ...ROW_A, status: 'WITHDRAWN' }]) as never, { companyName: 'Beta Ltd' } as never, [BSE_7794]);
    expect(r.kind).toBe('miss');
  });
});

describe('#1290 m3/m4: resolveIpoRow holds an uncorroborated admin-removed key hit and logs both price bounds', () => {
  const record = (over: Record<string, unknown>) => ({
    companyName: 'Beta Industries Ltd', normalizedName: 'beta industries', slug: 'beta-industries-ltd', openDate: '2026-11-20',
    priceRangeMin: 200, priceRangeMax: 210, segment: 'MAINBOARD', sourceKeys: [BSE_7794], ...over,
  });
  it('record B hits the key A no longer carries, no corroboration -> held, and the hold log carries priceRangeMax', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation((() => logger) as never);
    const db = twoSelectDb([adminRemovedKey()], [ROW_A]);
    await expect(resolveIpoRow(stubRepo(db, ROW_A), record({ openDate: '2026-10-08', priceRangeMin: null, priceRangeMax: 210 }) as never)).rejects.toThrow(/held for review/);
    const held = warn.mock.calls.find((c) => String(c[1]).includes('identity_held_for_review'));
    expect(held).toBeTruthy();
    expect(JSON.stringify(held![0])).toContain('"priceRangeMax":210');
    warn.mockRestore();
  });
  it('the same key hit corroborated (same name fold) binds A and writes nothing (SourceKeySupersededError)', async () => {
    const db = twoSelectDb([adminRemovedKey()], [ROW_A]);
    await expect(resolveIpoRow(stubRepo(db, ROW_A), record({ companyName: 'Alpha Ltd', normalizedName: 'alpha', slug: 'alpha-ltd', openDate: '2026-10-05', priceRangeMin: 100, priceRangeMax: 105 }) as never))
      .rejects.toThrow(/SUPERSEDED/);
  });
});

// The live case of 23 Dec 2026 (prod wake log 15:35 IST): NSE spells the mainboard series EQ in its
// current-issue list and EQUITY elsewhere, so the stored key read SUPREET|EQUITY and the live record
// SUPREET|EQ. The record was held as a "second key" and its consolidated subscription was dropped.
describe('NSE series spellings EQ and EQUITY are one key', () => {
  const stored = { id: 'k1', ipoId: 'supreet', source: 'NSE', keyType: 'NSE_ISSUE', keyValue: 'SUPREET|EQUITY', bindingValue: 'SUPREET|EQUITY',
    state: 'ACTIVE', attrs: { shares: 20895523, priceMin: 134, priceMax: 142 }, recordOpenDate: '2026-12-22' };
  const live: SourceKeyRef[] = [{ source: 'NSE', keyType: 'NSE_ISSUE', keyValue: 'SUPREET|EQ', attrs: { shares: 29850746, priceMin: 134, priceMax: 142 }, recordOpenDate: '2026-12-22' }];

  it('planSourceKeyWrite accepts the other spelling instead of treating it as a relaunch', async () => {
    const { db } = fakeKeyDb([stored]);
    await expect(planSourceKeyWrite(db as never, 'supreet', live)).resolves.toEqual({ ok: true });
  });
  it('recordSourceKeys keeps the stored key and inserts no second one', async () => {
    const { db, inserted } = fakeKeyDb([stored]);
    await recordSourceKeys(db as never, 'supreet', live, { boundVia: 'KEY', boundBy: 't' });
    expect(inserted).toEqual([]);
  });
  it('findSourceKeyHits finds the stored EQUITY key for an EQ record, and an exact key beats the other spelling', async () => {
    const hitDb = (rows: unknown[]) => ({ select: () => ({ from: () => ({ where: async () => rows }) }) });
    await expect(findSourceKeyHits(hitDb([stored]) as never, live)).resolves.toHaveLength(1);
    const exact = { ...stored, id: 'k2', ipoId: 'other', keyValue: 'SUPREET|EQ', bindingValue: 'SUPREET|EQ' };
    await expect(findSourceKeyHits(hitDb([stored, exact]) as never, live)).resolves.toEqual([exact]);
  });
  it('SME and another symbol stay different keys', async () => {
    const { db } = fakeKeyDb([stored]);
    const sme: SourceKeyRef[] = [{ ...live[0]!, keyValue: 'SUPREET|SME' }];
    await expect(planSourceKeyWrite(db as never, 'supreet', sme)).resolves.toMatchObject({ ok: false });
  });
});

// Requirement 6.2 (row W6-09): an exchange record counts as the row's own IPO only by its own number
// or its symbol, AND a matching name or CIN. A name alone is no proof.
describe('6.2 proof that an exchange record is the same IPO', () => {
  const row = { companyName: 'Acme Widgets Limited', cin: null, offeringType: 'IPO', symbol: 'ACME' };
  const nse = [{ keyType: 'NSE_ISSUE' }];
  const cinA = 'U11111MH2001PLC111111';
  const cinB = 'U22222MH2002PLC222222';

  it.each([
    ['NSE_ISSUE', true],
    ['BSE_IPO_NO', true],
    ['CG_PAGE_ID', false],
  ])('own number %s with the same name: %s', (keyType, expected) => {
    expect(sameIpoByOwnKey({ companyName: 'Acme Widgets Limited' }, row, [{ keyType }])).toBe(expected);
  });

  it.each([
    ['ACME WIDGETS LTD', true],
    ['Acme Widgets Ltd.', true],
    ['Acme Widgets Pvt Ltd', true],
    ['Acme, Widgets Limited', true],
    ['Acme Widgets (India) Limited', true],
    ['Acme Widgets India Limited', false],
    ['Acme & Widgets Limited', true],
    ['Acme and Widgets Limited', false],
    ['Marrow Foods Limited', false],
    ['', false],
  ])('name "%s": own number and symbol both say %s', (companyName, expected) => {
    expect(sameIpoByOwnKey({ companyName }, row, nse)).toBe(expected);
    expect(sameIpoBySymbol({ companyName, symbol: 'acme ' }, row)).toBe(expected);
  });

  it('a name alone is no proof: no key, no symbol, or another symbol', () => {
    const companyName = 'Acme Widgets Limited';
    expect(sameIpoByOwnKey({ companyName }, row, [])).toBe(false);
    expect(sameIpoBySymbol({ companyName }, row)).toBe(false);
    expect(sameIpoBySymbol({ companyName, symbol: 'OTHER' }, row)).toBe(false);
    expect(sameIpoBySymbol({ companyName, symbol: 'ACME' }, { ...row, symbol: null })).toBe(false);
  });

  it('the CIN decides when both sides know it, whatever the name says', () => {
    const stored = { ...row, cin: cinA };
    expect(sameIpoByOwnKey({ companyName: 'Renamed Limited', cin: cinA }, stored, nse)).toBe(true);
    expect(sameIpoByOwnKey({ companyName: 'Acme Widgets Limited', cin: cinB }, stored, nse)).toBe(false);
    expect(sameIpoByOwnKey({ companyName: 'Acme Widgets Limited' }, stored, nse)).toBe(true);
  });

  it('an FPO record is never the IPO row\'s record', () => {
    const record = { companyName: 'Acme Widgets Limited', symbol: 'ACME', detectedOfferingType: 'FPO' };
    expect(sameIpoByOwnKey(record, row, nse)).toBe(false);
    expect(sameIpoBySymbol(record, row)).toBe(false);
    expect(sameIpoBySymbol(record, { ...row, offeringType: 'FPO' })).toBe(true);
  });

  it.each(['RIGHTS', 'NCD', 'TENDER', 'IPP'])('a %s record is never the IPO row\'s record', (type) => {
    const record = { companyName: 'Acme Widgets Limited', symbol: 'ACME', detectedOfferingType: type };
    expect(sameIpoByOwnKey(record, row, nse)).toBe(false);
    expect(sameIpoBySymbol(record, row)).toBe(false);
    expect(sameIpoBySymbol({ ...record, detectedOfferingType: 'IPO' }, row)).toBe(true);
  });

  it('a record that names only a non-exchange source proves nothing by a symbol', () => {
    const record = { companyName: 'Acme Widgets Limited', symbol: 'ACME' };
    expect(sameIpoBySymbol({ ...record, sourceKeys: [{ source: 'CHITTORGARH' }] }, row)).toBe(false);
    expect(sameIpoBySymbol({ ...record, sourceKeys: [{ source: 'BSE' }] }, row)).toBe(true);
    expect(sameIpoBySymbol({ ...record, sourceKeys: null }, row)).toBe(true);
  });

  it('a proof holds for one row inside one record scope only', async () => {
    noteExchangeRevisionProof('a');
    expect(exchangeRevisionProvenFor('a')).toBe(false);
    await withSourceKeyLineage(async () => {
      expect(exchangeRevisionProvenFor('a')).toBe(false);
      noteExchangeRevisionProof('a');
      expect(exchangeRevisionProvenFor('a')).toBe(true);
      expect(exchangeRevisionProvenFor('b')).toBe(false);
    });
    await withSourceKeyLineage(async () => expect(exchangeRevisionProvenFor('a')).toBe(false));
  });
});
