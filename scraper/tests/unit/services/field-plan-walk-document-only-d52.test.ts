// D52 / OD-262 (tracker E-d52-followups, review 20261223-R-PR2045-1 W1): the walk's `ipos` door applies the
// document-only rule too. The child-table door already refused; company_description and objectives live on `ipos`.
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { walkFieldPlanForIPO, type FieldFetcher, type FieldPlanWalkDeps } from '../../../src/services/field-plan-walk.js';
import { consolidatedUpsertResultFixture } from '../../helpers/consolidation-result-fixture.js';

const IPO_ID = '00000000-0000-4000-8000-000000000052';

async function walk(fieldName: string, value: unknown) {
  const recorded: any[] = [];
  const orchestrator = {
    consolidatedUpsertIPO: vi.fn(async () => consolidatedUpsertResultFixture({ ipoId: IPO_ID, fieldResults: [] as never })),
    consolidatedUpsertChildRows: vi.fn(),
  };
  const queue: unknown[] = [{
    id: 'plan-52', ipoId: IPO_ID, tableName: 'ipos', rowKey: '', fieldName, rank1Source: 'CHITTORGARH',
    rank2Source: null, rank3Source: null, state: 'PENDING', chosenSource: null, chosenRank: null, attempts: 0,
    claimToken: 'tok-52', manifestVersion: 2, policyOrigin: 'registry:2', reopenedUnderPolicy: null,
  }];
  const deps = {
    fieldPlanRepository: {
      claimNextDueField: vi.fn(async () => queue.shift() ?? null),
      recordOutcome: vi.fn(async (p: unknown) => { recorded.push(p); return { written: true }; }),
      releaseClaimUnrecorded: vi.fn(async () => ({ released: true })),
      restoreSettledAfterReopen: vi.fn(async () => ({ restored: true })),
    },
    orchestrator,
    sourceFetchers: {
      CHITTORGARH: vi.fn(async () => ({ outcome: 'SUPPLIED', value, documentType: 'RHP', page: 1 })) as unknown as FieldFetcher,
    },
    ipoRepository: {
      findById: vi.fn(async () => ({
        id: IPO_ID, companyName: 'Maharaja Polyfab Ltd', symbol: null, isin: null, offeringType: 'IPO',
        openDate: '2026-12-22', segment: 'SME', listingExchanges: ['BSE'],
      })),
    },
    resolvePolicy: () => ({ ranks: ['CHITTORGARH'], documentType: undefined, origin: { kind: 'registry', version: 2 }, na: false, incapable: {} }),
    logAdminConflict: vi.fn(async () => undefined),
  } as unknown as FieldPlanWalkDeps;
  await walkFieldPlanForIPO(IPO_ID, deps, { deadlineMs: 1_000_000, now: () => 0 });
  return { recorded, orchestrator };
}

describe('D52: the field walk never fills a document-only ipos column from Chittorgarh', () => {
  it.each([
    ['company_description', 'Maharaja Polyfab Limited manufactures polymer packaging products in Gujarat.'],
    ['objectives', [{ sno: 1, description: 'Working capital', amount: 12.5 }]],
  ])('%s is refused with DOCUMENT_ONLY_FIELD and never reaches the writer', async (field, value) => {
    const { recorded, orchestrator } = await walk(field, value);
    expect(orchestrator.consolidatedUpsertIPO).not.toHaveBeenCalled();
    expect(JSON.stringify(recorded)).toContain('DOCUMENT_ONLY_FIELD');
    expect(recorded[0].state).not.toBe('SUPPLIED');
  });

  it('a column Chittorgarh may fill (lot_size) still goes to the writer', async () => {
    const { orchestrator } = await walk('lot_size', 1200);
    expect(orchestrator.consolidatedUpsertIPO).toHaveBeenCalledTimes(1);
  });
});

describe('D52: the manifest no longer ranks Chittorgarh for document-only company description and objectives', () => {
  const manifest = JSON.parse(readFileSync(new URL('../../../config/field-manifest.json', import.meta.url), 'utf8'));
  it.each(['ipos.company_description', 'ipos.objectives', 'ipo_details.company_description'])('%s', (key) => {
    for (const ranks of Object.values(manifest.fields[key].rank) as string[][]) {
      expect(ranks).toEqual(['DOC']);
    }
  });
});
