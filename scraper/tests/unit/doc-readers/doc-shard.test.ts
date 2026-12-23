import { describe, it, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
// @ts-expect-error plain ESM module shared with the CLI runner
import { shardDocuments, mergeReports } from '../../doc-readers/doc-shard.mjs';

const docs = Array.from({ length: 55 }, (_, i) => ({ id: `d${i}`, pages: ((i * 37) % 600) + 1 }));

describe('sharding the accuracy run', () => {
  it('puts every document in exactly one shard, for any shard count', () => {
    for (const n of [1, 6, 80]) {
      const ids = Array.from({ length: n }, (_, i) => shardDocuments(docs, i + 1, n)).flat().map((d: { id: string }) => d.id);
      expect(ids.sort()).toEqual(docs.map((d) => d.id).sort());
    }
  });

  it('balances pages so no shard carries far more than the average', () => {
    const loads = [1, 2, 3, 4, 5, 6].map((i) => shardDocuments(docs, i, 6).reduce((a: number, d: { pages: number }) => a + d.pages, 0));
    expect(Math.max(...loads) / Math.min(...loads)).toBeLessThan(1.2);
  });

  it('rejects a shard number outside the range', () => {
    expect(() => shardDocuments(docs, 7, 6)).toThrow();
    expect(() => shardDocuments(docs, 0, 6)).toThrow();
  });
});

describe('merging shard reports', () => {
  const doc = (id: string) => ({ id, verdicts: { cin: 'CORRECT' } });

  it('names documents no shard reported, so a lost shard never passes', () => {
    const m = mergeReports([{ perDoc: [doc('a')] }], ['a', 'b']);
    expect(m.missing).toEqual(['b']);
  });

  it('keeps download failures apart from scored documents', () => {
    const m = mergeReports([{ perDoc: [doc('a')], downloadFailures: [{ id: 'b', error: 'HTTP 503' }] }], ['a', 'b']);
    expect(m.perDoc.map((d: { id: string }) => d.id)).toEqual(['a']);
    expect(m.downloadFailures).toEqual([{ id: 'b', error: 'HTTP 503' }]);
    expect(m.missing).toEqual([]);
  });
});

describe('offline fetch', () => {
  it('fails as a download failure when the document is not cached, without touching the network', async () => {
    process.env.DOC_TESTSET_CACHE = mkdtempSync(path.join(tmpdir(), 'doc-offline-'));
    process.env.DOC_TESTSET_OFFLINE = '1';
    // @ts-expect-error plain ESM module shared with the CLI runner
    const { fetchDocument } = await import('../../doc-readers/doc-fetch.mjs');
    await expect(fetchDocument({ id: 'x', sha256: 'a'.repeat(64), sourceUrl: 'https://example.invalid/x.pdf' })).rejects.toThrow(/offline/);
    delete process.env.DOC_TESTSET_OFFLINE;
    delete process.env.DOC_TESTSET_CACHE;
  });
});
