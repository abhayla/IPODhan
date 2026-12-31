import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { sql, and, eq, inArray } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { IPORepository } from '@ipodhan/shared/repositories';
import { PromotersRepository } from '@ipodhan/shared/repositories/promoters-repository';
import { IpoIntermediariesRepository } from '@ipodhan/shared/repositories/ipo-intermediaries-repository';
import { FinancialStatementsRepository } from '@ipodhan/shared/repositories/financial-statements-repository';
import { IpoRiskFactorsRepository } from '@ipodhan/shared/repositories/ipo-risk-factors-repository';
import { PeerCompanyRepository } from '../../src/repositories/peer-company-repository';
import { AnchorInvestorRepository } from '../../src/repositories/anchor-investor-repository';
import {
  writeAdminListChange,
  ADMIN_LIST_AUDIT_ACTION,
  ADMIN_LIST_SUGGESTION_REASON,
  listRowKey,
  readAdminList,
  type AdminListName,
  type AdminListChangeInput,
} from '@ipodhan/shared/services/admin-list-write';
import { syncBrlmChildRows } from '@ipodhan/shared/services/brlm-child-row-sync';
import { ADMIN_LIST_SPECS } from '@ipodhan/shared/services/admin-list-hold';
import { recordDiscoveredLeadManagers } from '../../src/services/data-persister';
import { deleteDedupeVictimUnlessHeld } from '../../scripts/repair-risk-factor-heading-hash';
import { writeAdminFieldValue, readAdminFieldVersion } from '@ipodhan/shared/services/admin-field-write';

/**
 * Spec §9.2 item 8 (OD-107), item 28(b), item 9, item 19; F-174. Core proof for Phase B item 8:
 * once an admin changes a list for an IPO, the WHOLE list is admin-owned — the real scraper writer of
 * that list, run afterwards with a different list, changes nothing, and its list is recorded as a
 * suggestion (rows to add / remove) for the admin queue. Every admin add/remove writes an audit row.
 *
 *   cd scraper && DATABASE_URL=postgresql://<app>:<pw>@127.0.0.1:15432/ipodhan_test \
 *     npx vitest run -c vitest.integration.config.ts tests/integration/admin-owned-lists.integration.test.ts
 */

const DATABASE_URL = process.env.DATABASE_URL;
const IPO = '00000000-0000-4000-8000-0000000b0801';
const SLUG = 'b08-admin-owned-lists-proof-ipo';
const noRedis = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async () => [], scan: async () => ['0', []] } as never;
const actor = { name: 'b08-test-admin', adminId: 'admin-b08-it' };

let pool: Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;

async function cleanup() {
  await db.delete(schema.auditLogs).where(inArray(schema.auditLogs.ipoId, [IPO]));
  await db.delete(schema.dataConflicts).where(inArray(schema.dataConflicts.ipoId, [IPO]));
  await db.delete(schema.fieldSources).where(inArray(schema.fieldSources.ipoId, [IPO]));
  await db.delete(schema.fieldProtectionMetadata).where(inArray(schema.fieldProtectionMetadata.ipoId, [IPO]));
  await db.execute(sql`DELETE FROM ipos WHERE id = ${IPO}::uuid`);
}

/** An admin save as the editor makes it: open the list (its version token), then save with that token. */
async function admin(input: Omit<AdminListChangeInput, 'ipoId' | 'actor' | 'entryPoint' | 'expectedVersion'>) {
  const { version } = await readAdminList(db as never, IPO, input.list);
  return writeAdminListChange(db as never, { ipoId: IPO, actor, entryPoint: 'test', expectedVersion: version, ...input } as AdminListChangeInput);
}

async function suggestions(tableName: string) {
  return db
    .select()
    .from(schema.dataConflicts)
    .where(and(eq(schema.dataConflicts.ipoId, IPO), eq(schema.dataConflicts.tableName, tableName), eq(schema.dataConflicts.resolutionReason, ADMIN_LIST_SUGGESTION_REASON)));
}

async function audits(tableName: string) {
  return db
    .select()
    .from(schema.auditLogs)
    .where(and(eq(schema.auditLogs.ipoId, IPO), eq(schema.auditLogs.tableName, tableName), eq(schema.auditLogs.actionType, ADMIN_LIST_AUDIT_ACTION)));
}

describe.skipIf(!DATABASE_URL)('item 8 (OD-107): an admin-changed list is admin-owned against every scraper writer (ipodhan_test)', () => {
  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL, options: '-c timezone=UTC' });
    db = drizzle(pool, { schema });
    await cleanup();
  });
  afterAll(async () => {
    if (db) await cleanup();
    await pool?.end();
  });
  beforeEach(async () => {
    await cleanup();
    await db.execute(sql`
      INSERT INTO ipos (id, company_name, slug, category, status, registrar, sector, lead_managers)
      VALUES (${IPO}::uuid, 'B08 Proof Limited', ${SLUG}, 'MAINBOARD', 'UPCOMING', 'Some Registrar Ltd', 'Old Sector',
              '["Axis Capital Limited","ICICI Securities Limited"]'::jsonb)`);
    await db.insert(schema.promoters).values([
      { ipoId: IPO, name: 'Ramesh Kumar', normalizedName: 'ramesh kumar', sharesHeld: 1000, isPromoterGroup: false },
      { ipoId: IPO, name: 'Suresh Kumar', normalizedName: 'suresh kumar', sharesHeld: 500, isPromoterGroup: false },
    ] as never);
  });

  it('lead_managers (ipos array): admin add + remove-with-reason, then IPORepository.update with a different list changes nothing and records a suggestion', async () => {
    expect((await admin({ list: 'lead_managers', op: { kind: 'add', row: { name: 'Kotak Mahindra Capital Company Limited' } } })).kind).toBe('OK');
    const noReason = await admin({ list: 'lead_managers', op: { kind: 'remove', rowKeys: [listRowKey('lead_managers', { name: 'ICICI Securities Limited' })], reason: '' } });
    expect(noReason.kind).toBe('INVALID');
    const removed = await admin({ list: 'lead_managers', op: { kind: 'remove', rowKeys: [listRowKey('lead_managers', { name: 'ICICI Securities Limited' })], reason: 'not a BRLM on the RHP cover page' } });
    expect(removed.kind, JSON.stringify(removed)).toBe('OK');

    const repo = new IPORepository(db as never, noRedis);
    const scraped = ['Axis Capital Limited', 'ICICI Securities Limited', 'JM Financial Limited'];
    await repo.update(IPO, { leadManagers: scraped, sector: 'New Sector' }, { honourProtection: { source: 'BSE' } });
    await repo.update(IPO, { leadManagers: scraped }, { honourProtection: { source: 'BSE' } });

    const [row] = await db.select({ lm: schema.ipos.leadManagers, s: schema.ipos.sector }).from(schema.ipos).where(eq(schema.ipos.id, IPO));
    expect(row).toEqual({ lm: ['Axis Capital Limited', 'Kotak Mahindra Capital Company Limited'], s: 'New Sector' });

    const sug = await suggestions('ipos');
    expect(sug).toHaveLength(1); // the same list twice is one suggestion (item 25)
    expect(sug[0].fieldName).toBe('leadManagers');
    expect(sug[0].source2).toBe('BSE');
    expect(sug[0].evidence).toMatchObject({ add: ['ICICI Securities Limited', 'JM Financial Limited'], remove: ['Kotak Mahindra Capital Company Limited'] });

    const a = await audits('ipos');
    expect(a).toHaveLength(2);
    expect(a.map((r) => (r.details as { op: string }).op).sort()).toEqual(['add', 'remove']);
    expect(a.find((r) => (r.details as { op: string }).op === 'remove')!.details).toMatchObject({ reason: 'not a BRLM on the RHP cover page' });
  });

  it('promoters (child table): admin add + remove-with-reason, then PromotersRepository.replacePromoters with a different list changes nothing and records a suggestion', async () => {
    expect((await admin({ list: 'promoters', op: { kind: 'add', row: { name: 'Mahesh Kumar', sharesHeld: 250 } } })).kind).toBe('OK');
    const removed = await admin({ list: 'promoters', op: { kind: 'remove', rowKeys: [listRowKey('promoters', { normalizedName: 'suresh kumar' })], reason: 'ceased to be a promoter per the RHP' } });
    expect(removed.kind, JSON.stringify(removed)).toBe('OK');

    const repo = new PromotersRepository(db as never, noRedis);
    const scraped = [
      { ipoId: IPO, name: 'Ramesh Kumar', normalizedName: 'ramesh kumar', sharesHeld: 999999, waca: null, wacaLastYear: null, isPromoterGroup: false },
      { ipoId: IPO, name: 'Suresh Kumar', normalizedName: 'suresh kumar', sharesHeld: 500, waca: null, wacaLastYear: null, isPromoterGroup: false },
      { ipoId: IPO, name: 'Dinesh Kumar', normalizedName: 'dinesh kumar', sharesHeld: 1, waca: null, wacaLastYear: null, isPromoterGroup: true },
    ];
    await repo.replacePromoters(IPO, scraped);

    const rows = await db.select({ n: schema.promoters.name, s: schema.promoters.sharesHeld }).from(schema.promoters).where(eq(schema.promoters.ipoId, IPO));
    expect(rows.sort((x, y) => x.n.localeCompare(y.n))).toEqual([
      { n: 'Mahesh Kumar', s: 250 },
      { n: 'Ramesh Kumar', s: 1000 },
    ]);

    const sug = await suggestions('promoters');
    expect(sug).toHaveLength(1);
    expect(sug[0].evidence).toMatchObject({ add: ['Dinesh Kumar', 'Suresh Kumar'], remove: ['Mahesh Kumar'] });

    expect(await audits('promoters')).toHaveLength(2);
  });

  it('removing every row leaves the list admin-EMPTY, which the scraper never refills (item 28(b), OD-121)', async () => {
    const r = await admin({ list: 'promoters', op: { kind: 'remove', rowKeys: ['ramesh kumar', 'suresh kumar'].map((n) => listRowKey('promoters', { normalizedName: n })), reason: 'the issuer is professionally managed, no promoters' } });
    expect(r.kind, JSON.stringify(r)).toBe('OK');
    await new PromotersRepository(db as never, noRedis).replacePromoters(IPO, [
      { ipoId: IPO, name: 'Ramesh Kumar', normalizedName: 'ramesh kumar', sharesHeld: 1, waca: null, wacaLastYear: null, isPromoterGroup: false },
    ]);
    const rows = await db.select().from(schema.promoters).where(eq(schema.promoters.ipoId, IPO));
    expect(rows).toHaveLength(0);
    expect(await suggestions('promoters')).toHaveLength(1);
  });

  /**
   * The same proof for the other five lists of OD-107, each against its real writer. `seed` stores
   * two rows A and B; the admin adds C and removes B (with a reason); the writer then brings A, B
   * and D (twice). Expected: stored rows are exactly A and C, one suggestion, two audit rows.
   */
  const inv = (name: string) => ({ name, type: 'Mutual Fund', shares: 10, amount: 1, percentOfIssue: 1 });
  const fs = (fiscalYear: number) => ({ ipoId: IPO, fiscalYear, basis: 'RESTATED', unit: 'LAKH', revenue: '100.00' });
  const peerRow = (companyName: string) => ({ ipoId: IPO, companyName, normalizedName: listRowKey('peer_companies', { companyName }), isListed: true });
  const brlm = (name: string) => ({ ipoId: IPO, role: 'BRLM', name, normalizedName: listRowKey('peer_companies', { companyName: name }) });
  const risk = (seq: number, heading: string, body: string | null = null) => ({ ipoId: IPO, seq, heading, body, kpis: null });
  const cases: Array<{
    list: 'peer_companies' | 'ipo_intermediaries' | 'financial_statements' | 'ipo_risk_factors' | 'anchor_investors';
    seed: () => Promise<unknown>;
    add: Record<string, unknown>;
    removeKey: string;
    write: () => Promise<unknown>;
    stored: () => Promise<string[]>;
    expectStored: string[];
    expectAdd: string[];
    expectRemove: string[];
    /** When the writer brings more than one different list: every suggestion's evidence. */
    expectEvidence?: Array<Record<string, unknown>>;
  }> = [
    {
      list: 'peer_companies',
      seed: () => db.insert(schema.peerCompanies).values([peerRow('Alpha Peer Ltd'), peerRow('Beta Peer Ltd')] as never),
      add: { companyName: 'Gamma Peer Ltd', isListed: true },
      removeKey: listRowKey('peer_companies', { companyName: 'Beta Peer Ltd' }),
      write: () => new PeerCompanyRepository(db as never).replaceForIpo(IPO, ['Alpha Peer Ltd', 'Beta Peer Ltd', 'Delta Peer Ltd'].map(peerRow) as never),
      stored: async () => (await db.select({ n: schema.peerCompanies.companyName }).from(schema.peerCompanies).where(eq(schema.peerCompanies.ipoId, IPO))).map((r) => r.n),
      expectStored: ['Alpha Peer Ltd', 'Gamma Peer Ltd'],
      expectAdd: ['Beta Peer Ltd', 'Delta Peer Ltd'],
      expectRemove: ['Gamma Peer Ltd'],
    },
    {
      list: 'ipo_intermediaries',
      seed: () => db.insert(schema.ipoIntermediaries).values([brlm('Alpha Capital Ltd'), brlm('Beta Capital Ltd')] as never),
      add: { role: 'BRLM', name: 'Gamma Capital Ltd' },
      removeKey: listRowKey('ipo_intermediaries', { role: 'BRLM', name: 'Beta Capital Ltd' }),
      write: () =>
        new IpoIntermediariesRepository(db as never, noRedis).replaceForIpo(IPO, ['Alpha Capital Ltd', 'Beta Capital Ltd', 'Delta Capital Ltd'].map(brlm) as never),
      stored: async () => (await db.select({ n: schema.ipoIntermediaries.name }).from(schema.ipoIntermediaries).where(eq(schema.ipoIntermediaries.ipoId, IPO))).map((r) => r.n),
      expectStored: ['Alpha Capital Ltd', 'Gamma Capital Ltd'],
      expectAdd: ['Beta Capital Ltd (BRLM)', 'Delta Capital Ltd (BRLM)'],
      expectRemove: ['Gamma Capital Ltd (BRLM)'],
    },
    {
      list: 'financial_statements',
      seed: () => db.insert(schema.financialStatements).values([fs(2023), fs(2024)] as never),
      add: { fiscalYear: 2025, basis: 'RESTATED', unit: 'LAKH', revenue: '300.00' },
      removeKey: listRowKey('financial_statements', { fiscalYear: 2024, basis: 'RESTATED' }),
      write: async () => {
        const repo = new FinancialStatementsRepository(db as never, noRedis);
        await repo.upsert({ ...fs(2023), revenue: '999.00' } as never);
        await repo.upsert(fs(2022) as never);
      },
      stored: async () =>
        (await db.select({ y: schema.financialStatements.fiscalYear, r: schema.financialStatements.revenue }).from(schema.financialStatements).where(eq(schema.financialStatements.ipoId, IPO))).map((r) => `${r.y}:${r.r}`),
      expectStored: ['2023:100.00', '2025:300.00'],
      expectAdd: ['FY2022 RESTATED'],
      expectRemove: [],
      // item 4: a year the admin has, with a different value, is a suggestion too (change), not dropped.
      expectEvidence: [
        { add: [], remove: [], change: ['FY2023 RESTATED'] },
        { add: ['FY2022 RESTATED'], remove: [], change: [] },
      ],
    },
    {
      list: 'ipo_risk_factors',
      seed: () => new IpoRiskFactorsRepository(db as never, noRedis).replaceForIpo(IPO, [risk(1, 'We depend on one customer'), risk(2, 'Our promoters have pledged shares')] as never),
      add: { seq: 3, heading: 'We have negative operating cash flow' },
      removeKey: listRowKey('ipo_risk_factors', { heading: 'Our promoters have pledged shares' }),
      write: () =>
        new IpoRiskFactorsRepository(db as never, noRedis).replaceForIpo(IPO, [
          risk(1, 'We depend on one customer', 'changed'),
          risk(2, 'Our promoters have pledged shares'),
          risk(3, 'Our plant is in a flood zone'),
        ] as never),
      stored: async () => (await db.select({ h: schema.ipoRiskFactors.heading }).from(schema.ipoRiskFactors).where(eq(schema.ipoRiskFactors.ipoId, IPO))).map((r) => r.h),
      expectStored: ['We depend on one customer', 'We have negative operating cash flow'],
      expectAdd: ['Our plant is in a flood zone', 'Our promoters have pledged shares'],
      expectRemove: ['We have negative operating cash flow'],
    },
    {
      list: 'anchor_investors',
      seed: () =>
        db.insert(schema.anchorInvestors).values({
          ipoId: IPO,
          bidDate: '2026-09-20',
          totalSharesOffered: 100,
          totalAmountRaised: '10.00',
          anchorInvestorsCount: 2,
          lockIn50PercentDate: '2026-10-20',
          lockInRemainingDate: '2026-12-20',
          investorList: [inv('Alpha Fund'), inv('Beta Fund')],
        } as never),
      add: inv('Gamma Fund'),
      removeKey: listRowKey('anchor_investors', { name: 'Beta Fund' }),
      write: async () => {
        const repo = new AnchorInvestorRepository(db as never);
        const [row] = await db.select({ id: schema.anchorInvestors.id }).from(schema.anchorInvestors).where(eq(schema.anchorInvestors.ipoId, IPO));
        await repo.update(row.id, { investorList: JSON.stringify([inv('Alpha Fund'), inv('Beta Fund'), inv('Delta Fund')]), anchorInvestorsCount: 3, totalSharesOffered: 300 });
        await repo.deleteByIPOId(IPO);
      },
      stored: async () => {
        const [r] = await db.select({ l: schema.anchorInvestors.investorList, t: schema.anchorInvestors.totalSharesOffered }).from(schema.anchorInvestors).where(eq(schema.anchorInvestors.ipoId, IPO));
        return [...(r?.l ?? []).map((x) => x.name), `total:${r?.t}`];
      },
      // OD-117: the totals still follow the writer (exchange); the investor rows do not.
      expectStored: ['Alpha Fund', 'Gamma Fund', 'total:300'],
      expectAdd: ['Beta Fund', 'Delta Fund'],
      expectRemove: ['Gamma Fund'],
    },
  ];

  it.each(cases.map((c) => [c.list, c] as const))('%s: admin add + remove-with-reason, then the real writer with a different list changes nothing and records a suggestion', async (_name, c) => {
    await c.seed();
    const added = await admin({ list: c.list, op: { kind: 'add', row: c.add } });
    expect(added.kind, JSON.stringify(added)).toBe('OK');
    const removed = await admin({ list: c.list, op: { kind: 'remove', rowKeys: [c.removeKey], reason: 'not in the RHP of 2026-09-18' } });
    expect(removed.kind, JSON.stringify(removed)).toBe('OK');
    await c.write();
    await c.write();
    expect((await c.stored()).sort()).toEqual(c.expectStored);
    const sug = await suggestions(c.list);
    if (c.expectEvidence) {
      const ev = sug.map((r) => r.evidence as { add: string[]; remove: string[]; change: string[] });
      expect(ev.map(({ add, remove, change }) => ({ add, remove, change })).sort((x, y) => x.add.length - y.add.length)).toEqual(c.expectEvidence);
    } else {
      expect(sug).toHaveLength(1);
      expect(sug[0].evidence).toMatchObject({ add: c.expectAdd, remove: c.expectRemove });
    }
    expect(await audits(c.list)).toHaveLength(2);
  });

  it('item 20: two admins open the same list; the second save carries a stale token and is refused, the list keeps the first save', async () => {
    const opened = await readAdminList(db as never, IPO, 'promoters');
    const first = await writeAdminListChange(db as never, { ipoId: IPO, actor, entryPoint: 'test', expectedVersion: opened.version, list: 'promoters', op: { kind: 'add', row: { name: 'First Admin Kumar' } } });
    expect(first.kind, JSON.stringify(first)).toBe('OK');
    const second = await writeAdminListChange(db as never, {
      ipoId: IPO,
      actor: { name: 'b08-second-admin', adminId: 'admin-b08-2' },
      entryPoint: 'test',
      expectedVersion: opened.version,
      list: 'promoters',
      op: { kind: 'remove', rowKeys: [listRowKey('promoters', { normalizedName: 'ramesh kumar' })], reason: 'second admin, stale view' },
    });
    expect(second.kind).toBe('CONFLICT');
    expect(second).toMatchObject({ current: expect.arrayContaining(['First Admin Kumar', 'Ramesh Kumar']) });
    const names = (await db.select({ n: schema.promoters.name }).from(schema.promoters).where(eq(schema.promoters.ipoId, IPO))).map((r) => r.n).sort();
    expect(names).toEqual(['First Admin Kumar', 'Ramesh Kumar', 'Suresh Kumar']);
    const noToken = await writeAdminListChange(db as never, { ipoId: IPO, actor, entryPoint: 'test', expectedVersion: '', list: 'promoters', op: { kind: 'add', row: { name: 'X' } } });
    expect(noToken.kind).toBe('INVALID');
    // a scraper write to an UNOWNED list also moves the token (the editor's view is stale)
    const lm = await readAdminList(db as never, IPO, 'lead_managers');
    await new IPORepository(db as never, noRedis).update(IPO, { leadManagers: ['Axis Capital Limited'] }, { honourProtection: { source: 'BSE' } });
    expect((await readAdminList(db as never, IPO, 'lead_managers')).version).not.toBe(lm.version);
  });

  it('item 3: recordDiscoveredLeadManagers keeps an admin-owned list and records the discovered list as a suggestion', async () => {
    expect((await admin({ list: 'lead_managers', op: { kind: 'remove', rowKeys: [listRowKey('lead_managers', { name: 'ICICI Securities Limited' })], reason: 'not on the RHP' } })).kind).toBe('OK');
    const out = await recordDiscoveredLeadManagers({ invalidateIpoCache: async () => undefined } as never, IPO, ['Axis Capital Limited', 'Motilal Oswal Investment Advisors Limited'], 'BSE', db as never);
    expect(out.written).toBe(false);
    const [row] = await db.select({ lm: schema.ipos.leadManagers }).from(schema.ipos).where(eq(schema.ipos.id, IPO));
    expect(row.lm).toEqual(['Axis Capital Limited']);
    const sug = await suggestions('ipos');
    expect(sug).toHaveLength(1);
    expect(sug[0].source2).toBe('BSE');
    expect(sug[0].evidence).toMatchObject({ add: ['Motilal Oswal Investment Advisors Limited'], remove: [] });
  });

  it('item 2: the risk-factor dedupe repair never deletes a row of an admin-owned list', async () => {
    await new IpoRiskFactorsRepository(db as never, noRedis).replaceForIpo(IPO, [risk(1, 'We depend on one customer'), risk(2, 'Our promoters have pledged shares')] as never);
    const [victim] = await db.select({ id: schema.ipoRiskFactors.id }).from(schema.ipoRiskFactors).where(eq(schema.ipoRiskFactors.ipoId, IPO)).limit(1);
    expect((await admin({ list: 'ipo_risk_factors', op: { kind: 'add', row: { seq: 3, heading: 'We have negative operating cash flow' } } })).kind).toBe('OK');
    expect(await deleteDedupeVictimUnlessHeld(db as never, { id: victim.id, ipoId: IPO })).toBe('held');
    expect(await db.select().from(schema.ipoRiskFactors).where(eq(schema.ipoRiskFactors.ipoId, IPO))).toHaveLength(3);
    // with the hold released the same call deletes (the guard is the hold, not a no-op)
    await db.delete(schema.fieldProtectionMetadata).where(eq(schema.fieldProtectionMetadata.ipoId, IPO));
    expect(await deleteDedupeVictimUnlessHeld(db as never, { id: victim.id, ipoId: IPO })).toBe('deleted');
  });

  it('a field edit on a peer row makes the whole peer list admin-owned; ipos.leadManagers is refused as one field value', async () => {
    await db.insert(schema.peerCompanies).values([peerRow('Alpha Peer Ltd')] as never);
    const lmField = await writeAdminFieldValue(db as never, { ipoId: IPO, tableName: 'ipos', fieldName: 'leadManagers', value: ['X'], actor, entryPoint: 'test', expectedVersion: 'v' } as never);
    expect(lmField.kind).toBe('INVALID');
    expect((await readAdminList(db as never, IPO, 'peer_companies')).owned).toBe(false);
    const rowKey = listRowKey('peer_companies', { companyName: 'Alpha Peer Ltd' });
    const v = await readAdminFieldVersion(db as never, IPO, 'peer_companies', 'peRatio', { rowKey } as never);
    const edited = await writeAdminFieldValue(db as never, {
      ipoId: IPO,
      tableName: 'peer_companies',
      fieldName: 'peRatio',
      value: '21.5',
      row: { rowKey },
      mode: { kind: 'typed', sourceNote: 'RHP p.120' },
      actor,
      entryPoint: 'test',
      expectedVersion: v!.version,
    } as never);
    expect(edited.kind, JSON.stringify(edited)).toBe('OK');
    expect((await readAdminList(db as never, IPO, 'peer_companies')).owned).toBe(true);
  });

  it('an unowned list is still written by the scraper (no hold, no suggestion)', async () => {
    await new PromotersRepository(db as never, noRedis).replacePromoters(IPO, [
      { ipoId: IPO, name: 'Dinesh Kumar', normalizedName: 'dinesh kumar', sharesHeld: 1, waca: null, wacaLastYear: null, isPromoterGroup: true },
    ]);
    const rows = await db.select({ n: schema.promoters.name }).from(schema.promoters).where(eq(schema.promoters.ipoId, IPO));
    expect(rows).toEqual([{ n: 'Dinesh Kumar' }]);
    expect(await suggestions('promoters')).toHaveLength(0);
  });

  /**
   * W8-03 (requirement 8.5): for every list, the writer brings the admin's own list again, a shorter
   * one, an empty one, or a full one after the admin emptied it. The stored list never moves.
   * `write` calls the real writers of the list with exactly these rows.
   */
  describe('W8-03: the admin list survives every shape of re-read', () => {
    type Matrix = {
      list: AdminListName;
      a: string;
      b: string;
      c: string;
      seed: (names: string[]) => Promise<unknown>;
      key: (name: string) => string;
      add: (name: string) => Record<string, unknown>;
      write: (names: string[]) => Promise<unknown>;
      stored: () => Promise<string[]>;
    };
    const names = async <T,>(q: Promise<T[]>, f: (r: T) => string) => (await q).map(f).sort();
    const promoter = (name: string) => ({ ipoId: IPO, name, normalizedName: listRowKey('promoters', { name }), sharesHeld: null, waca: null, wacaLastYear: null, isPromoterGroup: false });
    const matrix: Matrix[] = [
      {
        list: 'lead_managers', a: 'Alpha Capital Limited', b: 'Beta Capital Limited', c: 'Gamma Capital Limited',
        seed: (n) => db.update(schema.ipos).set({ leadManagers: n }).where(eq(schema.ipos.id, IPO)),
        key: (name) => listRowKey('lead_managers', { name }),
        add: (name) => ({ name }),
        write: async (n) => {
          await new IPORepository(db as never, noRedis).update(IPO, { leadManagers: n }, { honourProtection: { source: 'BSE' } });
          await recordDiscoveredLeadManagers({ invalidateIpoCache: async () => undefined } as never, IPO, n, 'BSE', db as never);
        },
        stored: async () => [...((await db.select({ l: schema.ipos.leadManagers }).from(schema.ipos).where(eq(schema.ipos.id, IPO)))[0].l ?? [])].sort(),
      },
      {
        list: 'promoters', a: 'Alpha Kumar', b: 'Beta Kumar', c: 'Gamma Kumar',
        seed: async (n) => {
          await db.delete(schema.promoters).where(eq(schema.promoters.ipoId, IPO));
          await db.insert(schema.promoters).values(n.map(promoter) as never);
        },
        key: (name) => listRowKey('promoters', { name }),
        add: (name) => ({ name }),
        write: (n) => new PromotersRepository(db as never, noRedis).replacePromoters(IPO, n.map(promoter) as never),
        stored: () => names(db.select({ n: schema.promoters.name }).from(schema.promoters).where(eq(schema.promoters.ipoId, IPO)), (r) => r.n),
      },
      {
        list: 'peer_companies', a: 'Alpha Peer Ltd', b: 'Beta Peer Ltd', c: 'Gamma Peer Ltd',
        seed: (n) => db.insert(schema.peerCompanies).values(n.map(peerRow) as never),
        key: (companyName) => listRowKey('peer_companies', { companyName }),
        add: (companyName) => ({ companyName, isListed: true }),
        write: async (n) => {
          const repo = new PeerCompanyRepository(db as never);
          await repo.replaceForIpo(IPO, n.map(peerRow) as never);
          await repo.replaceForIpo(IPO, n.map(peerRow) as never, { fillGapsOnly: true, documentType: 'PROSPECTUS' } as never);
          await repo.removeRows(IPO, ['Alpha Peer Ltd', 'Beta Peer Ltd'].map((companyName) => listRowKey('peer_companies', { companyName })), 'w8-03');
          await repo.removeDraftDocumentRows(IPO, 'w8-03', 'PROSPECTUS');
        },
        stored: () => names(db.select({ n: schema.peerCompanies.companyName }).from(schema.peerCompanies).where(eq(schema.peerCompanies.ipoId, IPO)), (r) => r.n),
      },
      {
        list: 'ipo_intermediaries', a: 'Alpha Capital Ltd', b: 'Beta Capital Ltd', c: 'Gamma Capital Ltd',
        seed: (n) => db.insert(schema.ipoIntermediaries).values(n.map(brlm) as never),
        key: (name) => listRowKey('ipo_intermediaries', { role: 'BRLM', name }),
        add: (name) => ({ role: 'BRLM', name }),
        write: async (n) => {
          const repo = new IpoIntermediariesRepository(db as never, noRedis);
          await repo.replaceForIpo(IPO, n.map(brlm) as never);
          await repo.fillRegistrarContact(IPO, { ...brlm('Some Registrar Ltd'), role: 'REGISTRAR', phone: '020 1234' } as never);
          await db.transaction((tx) => syncBrlmChildRows(tx as never, IPO, n));
        },
        stored: () => names(db.select({ n: schema.ipoIntermediaries.name }).from(schema.ipoIntermediaries).where(eq(schema.ipoIntermediaries.ipoId, IPO)), (r) => r.n),
      },
      {
        list: 'financial_statements', a: '2023', b: '2024', c: '2025',
        seed: (n) => db.insert(schema.financialStatements).values(n.map((y) => fs(Number(y))) as never),
        key: (y) => listRowKey('financial_statements', { fiscalYear: Number(y), basis: 'RESTATED' }),
        add: (y) => ({ fiscalYear: Number(y), basis: 'RESTATED', unit: 'LAKH', revenue: '100.00' }),
        write: async (n) => {
          const repo = new FinancialStatementsRepository(db as never, noRedis);
          for (const y of n) await repo.upsert(fs(Number(y)) as never);
          await repo.deleteYears(IPO, 'RESTATED', [2023, 2024, 2025].filter((y) => !n.includes(String(y))));
        },
        stored: () => names(db.select({ y: schema.financialStatements.fiscalYear }).from(schema.financialStatements).where(eq(schema.financialStatements.ipoId, IPO)), (r) => String(r.y)),
      },
      {
        list: 'ipo_risk_factors', a: 'We depend on one customer', b: 'Our promoters have pledged shares', c: 'Our plant is in a flood zone',
        seed: (n) => new IpoRiskFactorsRepository(db as never, noRedis).replaceForIpo(IPO, n.map((h, i) => risk(i + 1, h)) as never),
        key: (heading) => listRowKey('ipo_risk_factors', { heading }),
        add: (heading) => ({ seq: 3, heading }),
        write: (n) => new IpoRiskFactorsRepository(db as never, noRedis).replaceForIpo(IPO, n.map((h, i) => risk(i + 1, h)) as never),
        stored: () => names(db.select({ h: schema.ipoRiskFactors.heading }).from(schema.ipoRiskFactors).where(eq(schema.ipoRiskFactors.ipoId, IPO)), (r) => r.h),
      },
      {
        list: 'anchor_investors', a: 'Alpha Fund', b: 'Beta Fund', c: 'Gamma Fund',
        seed: (n) => db.insert(schema.anchorInvestors).values({ ipoId: IPO, bidDate: '2026-09-20', totalSharesOffered: 100, totalAmountRaised: '10.00', anchorInvestorsCount: n.length, lockIn50PercentDate: '2026-10-20', lockInRemainingDate: '2026-12-20', investorList: n.map(inv) } as never),
        key: (name) => listRowKey('anchor_investors', { name }),
        add: inv,
        write: async (n) => {
          const repo = new AnchorInvestorRepository(db as never);
          const [row] = await db.select({ id: schema.anchorInvestors.id }).from(schema.anchorInvestors).where(eq(schema.anchorInvestors.ipoId, IPO));
          await repo.update(row.id, { investorList: JSON.stringify(n.map(inv)), anchorInvestorsCount: n.length });
          await repo.create({ ipoId: IPO, investorList: JSON.stringify(n.map(inv)), anchorInvestorsCount: n.length } as never);
          await repo.deleteByIPOId(IPO);
        },
        stored: async () => ((await db.select({ l: schema.anchorInvestors.investorList }).from(schema.anchorInvestors).where(eq(schema.anchorInvestors.ipoId, IPO)))[0]?.l ?? []).map((x) => x.name).sort(),
      },
    ];
    const rows = matrix.map((m) => [m.list, m] as const);

    /** Two stored rows A and B, then the admin adds C: the list is the admin's and reads A, B, C. */
    async function owned(m: Matrix): Promise<string[]> {
      await m.seed([m.a, m.b]);
      const added = await admin({ list: m.list, op: { kind: 'add', row: m.add(m.c) } });
      expect(added.kind, JSON.stringify(added)).toBe('OK');
      return [m.a, m.b, m.c].sort();
    }

    it.each(rows)('%s: the same list again changes nothing and suggests nothing', async (_l, m) => {
      const list = await owned(m);
      await m.write([m.a, m.b, m.c]);
      expect(await m.stored()).toEqual(list);
      expect(await suggestions(ADMIN_LIST_SPECS[m.list].holdTable)).toHaveLength(0);
    });

    it.each(rows)('%s: a shorter list and an empty list remove nothing', async (_l, m) => {
      const list = await owned(m);
      await m.write([m.a]);
      expect(await m.stored()).toEqual(list);
      await m.write([]);
      expect(await m.stored()).toEqual(list);
    });

    it.each(rows)('%s: a list the admin emptied stays empty and the writer list is a suggestion', async (_l, m) => {
      await m.seed([m.a, m.b]);
      const removed = await admin({ list: m.list, op: { kind: 'remove', rowKeys: [m.key(m.a), m.key(m.b)], reason: 'none named in the offer document' } });
      expect(removed.kind, JSON.stringify(removed)).toBe('OK');
      await m.write([m.a, m.b]);
      expect(await m.stored()).toEqual([]);
      expect((await suggestions(ADMIN_LIST_SPECS[m.list].holdTable)).length).toBeGreaterThan(0);
    });

    it('a lead manager the admin removes leaves the BRLM rows too, when the intermediaries list is already the admin’s', async () => {
      // The page shows BRLM names from ipo_intermediaries, so the admin's lead manager list must reach them.
      await db.insert(schema.ipoIntermediaries).values([brlm('Axis Capital Limited'), brlm('ICICI Securities Limited')] as never);
      expect((await admin({ list: 'ipo_intermediaries', op: { kind: 'add', row: { role: 'SPONSOR_BANK', name: 'Some Bank Ltd' } } })).kind).toBe('OK');
      const removed = await admin({ list: 'lead_managers', op: { kind: 'remove', rowKeys: [listRowKey('lead_managers', { name: 'ICICI Securities Limited' })], reason: 'not on the RHP cover page' } });
      expect(removed.kind, JSON.stringify(removed)).toBe('OK');
      const stored = await db.select({ role: schema.ipoIntermediaries.role, name: schema.ipoIntermediaries.name }).from(schema.ipoIntermediaries).where(eq(schema.ipoIntermediaries.ipoId, IPO));
      expect(stored.map((r) => `${r.role}:${r.name}`).sort()).toEqual(['BRLM:Axis Capital Limited', 'SPONSOR_BANK:Some Bank Ltd']);
    });

    it('a later lead manager save applies only what it changed: the admin’s own BRLM rows stay, a removed scraper name does not return', async () => {
      await db.insert(schema.ipoIntermediaries).values([brlm('Axis Capital Limited'), brlm('ICICI Securities Limited')] as never);
      await db.update(schema.ipos).set({ leadManagers: ['Axis Capital Limited', 'ICICI Securities Limited'] }).where(eq(schema.ipos.id, IPO));
      const removed = await admin({ list: 'ipo_intermediaries', op: { kind: 'remove', rowKeys: [listRowKey('ipo_intermediaries', { role: 'BRLM', name: 'ICICI Securities Limited' })], reason: 'not on the RHP cover page' } });
      expect(removed.kind, JSON.stringify(removed)).toBe('OK');
      expect((await admin({ list: 'ipo_intermediaries', op: { kind: 'add', row: { role: 'BRLM', name: 'Kotak Mahindra Capital Company Limited', phone: '022 1111' } } })).kind).toBe('OK');
      await new IPORepository(db as never, noRedis).update(IPO, { leadManagers: ['Axis Capital Limited', 'ICICI Securities Limited'] }, { honourProtection: { source: 'BSE' } });
      const auditsBefore = (await audits('ipo_intermediaries')).length;

      expect((await admin({ list: 'lead_managers', op: { kind: 'add', row: { name: 'SBI Capital Markets Limited' } } })).kind).toBe('OK');

      const stored = await db.select({ name: schema.ipoIntermediaries.name, phone: schema.ipoIntermediaries.phone }).from(schema.ipoIntermediaries).where(eq(schema.ipoIntermediaries.ipoId, IPO));
      expect(stored.sort((x, y) => x.name.localeCompare(y.name))).toEqual([
        { name: 'Axis Capital Limited', phone: null },
        { name: 'Kotak Mahindra Capital Company Limited', phone: '022 1111' },
        { name: 'SBI Capital Markets Limited', phone: null },
      ]);
      expect(await audits('ipo_intermediaries')).toHaveLength(auditsBefore + 1);
    });
  });

  /**
   * W8-03 (8.5), tester FAIL of 31 Dec: an edit on the INTERMEDIARIES list changed the BRLM rows only, so
   * the column the page also reads kept the old names and stayed open to every writer.
   */
  describe('W8-03: an intermediaries list save writes and holds ipos.lead_managers', () => {
    const [A, B, C] = ['Alpha Capital Limited', 'Beta Securities Limited', 'Gamma Advisors Limited'];
    const other = ['Delta Finserv Limited', 'Epsilon Corporate Advisors Limited'];
    const key = (name: string) => listRowKey('ipo_intermediaries', { role: 'BRLM', name });
    const column = async () => (await db.select({ l: schema.ipos.leadManagers }).from(schema.ipos).where(eq(schema.ipos.id, IPO)))[0].l;
    const rows = async () => db.select().from(schema.ipoIntermediaries).where(and(eq(schema.ipoIntermediaries.ipoId, IPO), eq(schema.ipoIntermediaries.role, 'BRLM')));
    const reread = async (names: string[]) => {
      for (let i = 0; i < 2; i++) {
        await new IPORepository(db as never, noRedis).update(IPO, { leadManagers: names }, { honourProtection: { source: 'BSE' } });
        await recordDiscoveredLeadManagers({ invalidateIpoCache: async () => undefined } as never, IPO, names, 'BSE', db as never);
      }
    };
    beforeEach(async () => {
      await db.update(schema.ipos).set({ leadManagers: [A, B, C] }).where(eq(schema.ipos.id, IPO));
      await db.transaction((tx) => syncBrlmChildRows(tx as never, IPO, [A, B, C]));
      await db.update(schema.ipoIntermediaries).set({ phone: '022 1111' }).where(eq(schema.ipoIntermediaries.ipoId, IPO));
    });

    const edits = {
      remove: { op: () => ({ kind: 'remove' as const, rowKeys: [key(B)], reason: 'not a lead manager' }), want: [A, C] },
      add: { op: () => ({ kind: 'add' as const, row: { role: 'BRLM', name: 'Kappa Bankers Limited' } }), want: [A, B, C, 'Kappa Bankers Limited'] },
      respell: { op: () => ({ kind: 'edit' as const, rowKey: key(A), row: { name: 'Alpha Capital (India) Limited' } }), want: ['Alpha Capital (India) Limited', B, C] },
      emptied: { op: () => ({ kind: 'remove' as const, rowKeys: [key(A), key(B), key(C)], reason: 'none named' }), want: [] as string[] },
      roleChange: { op: () => ({ kind: 'edit' as const, rowKey: key(B), row: { role: 'SYNDICATE' } }), want: [A, C] },
    };
    it.each(Object.entries(edits))('%s: column equals the BRLM rows and survives a same, other, shorter and empty re-read', async (_name, e) => {
      expect((await admin({ list: 'ipo_intermediaries', op: e.op() })).kind).toBe('OK');
      expect(await column()).toEqual(e.want);
      for (const incoming of [e.want, other, e.want.slice(0, 1), []]) {
        await reread(incoming);
        expect(await column()).toEqual(e.want);
        expect((await rows()).map((r) => r.name).sort()).toEqual([...e.want].sort());
      }
    });

    it('a different re-read list is one suggestion; the same list is none', async () => {
      await admin({ list: 'ipo_intermediaries', op: edits.remove.op() });
      await reread([A, C]);
      expect(await suggestions('ipos')).toHaveLength(0);
      await reread(other);
      expect((await suggestions('ipos')).map((s) => s.source2)).toEqual(['BSE']);
      expect((await audits('ipos'))[0].details).toMatchObject({ via: 'ipo_intermediaries', reason: 'not a lead manager' });
    });

    it('an edit of another role on an IPO with no BRLM rows leaves the column alone and unheld', async () => {
      await db.delete(schema.ipoIntermediaries).where(eq(schema.ipoIntermediaries.ipoId, IPO));
      await admin({ list: 'ipo_intermediaries', op: { kind: 'add', row: { role: 'ESCROW_BANK', name: 'Axis Bank Limited' } } });
      expect(await column()).toEqual([A, B, C]);
      expect((await readAdminList(db as never, IPO, 'lead_managers')).owned).toBe(false);
    });

    const SEGMENTS = [
      ['mainboard', { segment: 'MAINBOARD', category: 'MAINBOARD', listingExchanges: ['NSE', 'BSE'] }],
      ['NSE SME', { segment: 'SME', category: 'SME', listingExchanges: ['NSE'] }],
      ['BSE SME', { segment: 'SME', category: 'SME', listingExchanges: ['BSE'] }],
    ] as unknown as Array<[string, Partial<typeof schema.ipos.$inferInsert>]>;

    it.each(SEGMENTS)('%s: a first BRLM row added where none was stored keeps the names the page already shows', async (_seg, set) => {
      await db.update(schema.ipos).set(set).where(eq(schema.ipos.id, IPO));
      await db.delete(schema.ipoIntermediaries).where(eq(schema.ipoIntermediaries.ipoId, IPO));
      await admin({ list: 'ipo_intermediaries', op: { kind: 'add', row: { role: 'BRLM', name: 'Kappa Bankers Limited' } } });
      expect(await column()).toEqual([A, B, C, 'Kappa Bankers Limited']);
      expect((await rows()).map((r) => r.name).sort()).toEqual([A, B, C, 'Kappa Bankers Limited'].sort());
    });

    it.each(SEGMENTS.flatMap(([seg, set]) => [false, true].map((owned) => [seg, owned, set] as const)))(
      '%s: a rename on the lead managers list keeps the row and its contacts (intermediaries owned: %s)',
      async (_seg, owned, set) => {
      await db.update(schema.ipos).set(set).where(eq(schema.ipos.id, IPO));
      if (owned) await admin({ list: 'ipo_intermediaries', op: { kind: 'add', row: { role: 'ESCROW_BANK', name: 'Axis Bank Limited' } } });
      const to = 'Zeta Merchant Bankers Limited';
      expect((await admin({ list: 'lead_managers', op: { kind: 'edit', rowKey: listRowKey('lead_managers', { name: B }), row: { name: to } } })).kind).toBe('OK');
      expect((await rows()).map((r) => `${r.name}|${r.phone}`).sort()).toEqual([`${A}|022 1111`, `${C}|022 1111`, `${to}|022 1111`]);
      const renameAudits = (await audits('ipo_intermediaries')).filter((a) => (a.details as { via?: string }).via === 'lead_managers');
      expect(renameAudits).toHaveLength(owned ? 1 : 0);
      }
    );
  });
});
