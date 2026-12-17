import { describe, it, expect } from 'vitest';
import { decideKpiRefresh, type KpiStoredValue } from '../../../src/services/kpi-chittorgarh-refresh.js';
import type { DetailRead } from '../../../src/scrapers/chittorgarh-detail-financials.js';

const none: KpiStoredValue = { stored: null, source: null };
const stored = (o: Partial<Record<string, KpiStoredValue>>) =>
  ({ roe: none, ronw: none, debtToEquity: none, preIpoEps: none, postIpoEps: none, ...o }) as never;
const reads = (o: Record<string, DetailRead>) => new Map(Object.entries(o));
const by = (d: ReturnType<typeof decideKpiRefresh>, f: string) => d.find((x) => x.field === f)!;

describe('OD-240 repair selection (Integris Medtech, staging 16 Dec)', () => {
  it('offers a Chittorgarh-owned value the page now contradicts', () => {
    const d = decideKpiRefresh(
      stored({ roe: { stored: 5.35, source: 'CHITTORGARH' }, preIpoEps: { stored: 6.52, source: 'CHITTORGARH' } }),
      reads({ roe: { value: 12.63 }, preIpoEps: { value: 26.92 } })
    );
    expect(by(d, 'roe')).toMatchObject({ verdict: 'REFRESH', stored: 5.35, page: 12.63 });
    expect(by(d, 'preIpoEps').verdict).toBe('REFRESH');
  });

  it('never offers a document or admin value (OD-73)', () => {
    const d = decideKpiRefresh(
      stored({ roe: { stored: 5.35, source: 'DRHP' }, ronw: { stored: 1.48, source: 'ADMIN' } }),
      reads({ roe: { value: 12.63 }, ronw: { value: 7.47 } })
    );
    expect(by(d, 'roe').verdict).toBe('KEEP_OTHER_OWNER');
    expect(by(d, 'ronw').verdict).toBe('KEEP_OTHER_OWNER');
  });

  it('never offers a value with no provenance row', () => {
    const d = decideKpiRefresh(stored({ roe: { stored: 5.35, source: null } }), reads({ roe: { value: 12.63 } }));
    expect(by(d, 'roe').verdict).toBe('KEEP_OTHER_OWNER');
  });

  it('treats a rounding difference as the same value', () => {
    const d = decideKpiRefresh(stored({ roe: { stored: 12.63, source: 'CHITTORGARH' } }), reads({ roe: { value: 12.634 } }));
    expect(by(d, 'roe').verdict).toBe('SAME');
  });

  it('keeps the stored value when the page prints nothing, refuses, or the value is blank', () => {
    const d = decideKpiRefresh(
      stored({ roe: { stored: 5.35, source: 'CHITTORGARH' }, ronw: { stored: 1.48, source: 'CHITTORGARH' }, debtToEquity: { stored: null, source: null } }),
      reads({ roe: { absent: true }, ronw: { refused: 'two columns share the latest period' }, debtToEquity: { value: 0.4 } })
    );
    expect(by(d, 'roe').verdict).toBe('PAGE_ABSENT');
    expect(by(d, 'ronw').verdict).toBe('PAGE_REFUSED');
    expect(by(d, 'debtToEquity').verdict).toBe('NO_STORED_VALUE');
  });
});
