// D104: the filing ratio reader proves Chittorgarh ratios and reserves; when it cannot run, nothing changes.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/services/chittorgarh-page-name.js', () => ({ isSameCompanyPageName: () => true }));

import { FilingReadingsBusyError, loadFilingReadings, readingProves } from '../../../src/services/chittorgarh-filing-readings.js';
import { runChittorgarhValueFill, type ValueFillDeps } from '../../../src/services/chittorgarh-value-fill.js';

const PAGE = 'Key performance indicators\nParticulars March 31, 2026 March 31, 2025\nReturn on Capital Employed (%) 48.37% 56.09%';

function script(body: string): string {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'readings-')), 'reader.py');
  writeFileSync(file, body);
  return file;
}

describe('loadFilingReadings', () => {
  it('reads the shipped script, and proves only the figure the filing prints for that period', () => {
    const readings = loadFilingReadings([PAGE]);
    expect(readingProves(readings, 'roce', '2026-03-31', null, 48.37)).toBe(true);
    expect(readingProves(readings, 'roce', '2026-03-31', null, 56.09)).toBe(false);
    expect(readingProves(readings, 'roe', '2026-03-31', null, 48.37)).toBe(false);
  }, 60_000);

  it('has nothing to read without stored filing text', () => {
    expect(loadFilingReadings([], '/nonexistent/reader.py')).toEqual([]);
  });

  it('throws, never answers "no readings", when the script is missing, busy, failing or unreadable', () => {
    expect(() => loadFilingReadings([PAGE], '/nonexistent/reader.py')).toThrow(/missing/);
    expect(() => loadFilingReadings([PAGE], script('raise SystemExit(75)'))).toThrow(FilingReadingsBusyError);
    expect(() => loadFilingReadings([PAGE], script('raise SystemExit(1)'))).toThrow(/exit 1/);
    expect(() => loadFilingReadings([PAGE], script('print("nonsense")'))).toThrow();
    expect(() => loadFilingReadings([PAGE], script('print("{}")'))).toThrow(/no list/);
  });
});

describe('value fill when the reader cannot run', () => {
  async function run(failure: Error) {
    const write = vi.fn(async () => true);
    const markRead = vi.fn(async () => undefined);
    const deps: ValueFillDeps = {
      loadCandidates: async () => [{ ipoId: 'id', slug: 'x', companyName: 'X Ltd', verifierUrl: 'u', current: true }],
      lastRead: async () => null,
      markRead,
      fetchHtml: async () => '<html></html>',
      pageIsOwn: async () => true,
      loadStored: async () => ({ financialData: null, statements: [], provenance: new Map() }) as never,
      loadFilingPages: async () => [PAGE],
      loadNewestFilingPages: async () => [PAGE],
      loadFilingReadings: () => {
        throw failure;
      },
      write,
      logger: { info: () => undefined, warn: () => undefined },
    };
    return { summary: await runChittorgarhValueFill(deps), write, markRead };
  }

  it('writes and clears nothing on a failure, and tries again', async () => {
    const { summary, write } = await run(new Error('filing ratio reader exit 1'));
    expect(write).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ filled: 0, cleared: 0, failed: [{ slug: 'x' }] });
  });

  it('defers a busy box without marking the IPO read', async () => {
    const { summary, write, markRead } = await run(new FilingReadingsBusyError());
    expect(write).not.toHaveBeenCalled();
    expect(markRead).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ read: 0, deferred: 1, failed: [] });
  });
});
