// D52 (and D63's coordinator reading): Chittorgarh only CHECKS a document-only field, it never fills one.
// Drives the real child-table writer with production's own refused answers (prod plan rows, 23 Dec 2026:
// financial_data.roe and the two timetable dates on ipo_details).
import { describe, it, expect, vi } from 'vitest';

process.env.ENABLE_CHILD_TABLE_CONSOLIDATION = 'true';
process.env.ENABLE_DATA_CONSOLIDATION = 'true';
process.env.CONSOLIDATION_PERCENTAGE = '100';

const IPO_ID = '58453bce-8f83-46a5-93b1-527843f99285'; // maharaja-polyfab

async function writer() {
  const { DataConsolidationOrchestrator } = await import('../../src/services/data-consolidation-orchestrator.js');
  const probeChildRow = vi.fn(async () => ({ writable: false, reason: 'IPO_ROW_MISSING', detail: 'stub' }));
  const orchestrator = new DataConsolidationOrchestrator(
    { probeChildRow } as never,
    {} as never,
    {} as never,
    {} as never
  );
  const consolidate = vi.fn(async (input: { incomingData: Record<string, unknown> }) => ({
    consolidatedData: input.incomingData,
    fieldResults: [],
    fieldsProcessed: Object.keys(input.incomingData).length,
    fieldsUpdated: 1,
    conflictsDetected: 0,
  }));
  (orchestrator as unknown as { consolidationService: { consolidateIPOData: unknown } }).consolidationService = {
    consolidateIPOData: consolidate,
  };
  return { orchestrator, consolidate, probeChildRow };
}

const write = async (table: string, data: Record<string, unknown>, source: string, opts?: { writeRow: boolean }) => {
  const w = await writer();
  const result = await w.orchestrator.consolidatedUpsertChildRows(
    IPO_ID,
    table as never,
    // peer_companies and ipo_valuation hold many rows per IPO, so they need a real row key.
    [{ rowKey: table === 'peer_companies' || table === 'ipo_valuation' ? 'row-1' : '', data }],
    source as never,
    undefined,
    opts
  );
  return { ...w, row: result.rows[0] };
};

describe('D52: the child-table writer never lets Chittorgarh fill a document-only field', () => {
  it.each([
    ['financial_data', { roe: '52.99' }],
    ['financial_data', { marketCap: '4507.61' }],
    ['financial_data', { promoterHoldingPreIssue: '97.41' }],
    ['financial_data', { revenueFy2024: '58.0' }],
    ['peer_companies', { peRatio: '21.4' }],
    ['ipo_valuation', { mcapAtCap: '190.55' }],
    ['ipo_details', { companyDescription: 'text' }],
    ['ipo_details', { retailSharesOffered: 1000 }],
  ])('refuses a Chittorgarh value for %s %o with a named reason and files nothing', async (table, data) => {
    const { row, consolidate, probeChildRow } = await write(table, data, 'CHITTORGARH', { writeRow: true });
    expect(row.skipped).toBe(true);
    expect(row.skipReason).toBe('DOCUMENT_ONLY_FIELD');
    expect(consolidate).not.toHaveBeenCalled();
    expect(probeChildRow).not.toHaveBeenCalled();
  });

  it.each([
    ['initiationOfRefundsDate', '2026-12-29'],
    ['creditOfSharesDate', '2026-12-29'],
    ['basisOfAllotmentDate', '2026-12-28'],
    ['companyPhone', '022-22671564'],
    ['isin', 'INE1V0J01013'],
  ])('still lets Chittorgarh write ipo_details.%s', async (field, value) => {
    const { row, consolidate } = await write('ipo_details', { [field]: value }, 'CHITTORGARH');
    expect(row.skipped).toBe(false);
    expect(consolidate.mock.calls[0][0].incomingData).toEqual({ [field]: value });
  });

  it('drops only the document-only columns of a mixed Chittorgarh row', async () => {
    const { consolidate } = await write(
      'ipo_details',
      { initiationOfRefundsDate: '2026-12-29', companyDescription: 'text' },
      'CHITTORGARH'
    );
    expect(consolidate.mock.calls[0][0].incomingData).toEqual({ initiationOfRefundsDate: '2026-12-29' });
  });

  it('does not touch a document source writing the same ratio', async () => {
    const { row } = await write('financial_data', { roe: '52.99' }, 'DRHP');
    expect(row.skipped).toBe(false);
  });

  it('records the refusal as structural, so the walk parks it instead of retrying', async () => {
    const { STRUCTURAL_WRITE_SKIP_REASONS } = await import('../../src/services/consolidated-writer-capability.js');
    expect(STRUCTURAL_WRITE_SKIP_REASONS.has('DOCUMENT_ONLY_FIELD')).toBe(true);
  });
});

describe('D52: the plain-data mirror the detection floor reads', () => {
  it('config/document-only-columns.json equals the rule (regenerate it from documentOnlyRuleAsData())', async () => {
    const { documentOnlyRuleAsData } = await import('../../src/services/document-only-fields.js');
    const { readFileSync } = await import('node:fs');
    const mirror = JSON.parse(readFileSync(new URL('../../config/document-only-columns.json', import.meta.url), 'utf8'));
    expect(mirror).toEqual(documentOnlyRuleAsData());
  });
});

describe('D52: what the hand-run Chittorgarh financials backfill may still write', () => {
  it('nothing: financials, peers and objectives are all document-only, and each refusal is named', async () => {
    const { chittorgarhAllowedPayloads } = await import('../../src/services/document-only-fields.js');
    const out = chittorgarhAllowedPayloads({
      fin: { netWorth: 120.5, roe: 14.2 },
      peers: [{ companyName: 'Time Technoplast' }],
      objectives: [{ sno: 1, description: 'Working capital', amount: null }],
    });
    expect(out).toEqual({ fin: null, peers: [], objectives: [], refused: ['financial_data', 'peer_companies', 'ipos.objectives'] });
  });

  it('reports no refusal when the page gave nothing', async () => {
    const { chittorgarhAllowedPayloads } = await import('../../src/services/document-only-fields.js');
    expect(chittorgarhAllowedPayloads({ fin: null, peers: [], objectives: [] }).refused).toEqual([]);
  });
});
