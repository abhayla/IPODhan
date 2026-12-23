import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
// @ts-expect-error plain ESM module shared with the CI job
import { mergeTableReports, tableGate, readRate, tableDocuments } from '../../doc-readers/table-gate.mjs';

const t = (correct: number, missed = 0, wrong = 0) => ({ correct, missed, wrong });
const baseline = { shareholding: { ...t(90, 10), cells: 100 }, peers: { ...t(50, 50), cells: 100 } };
const report = (docId: string, shareholding = t(0), peers = t(0), misses: string[] = []) => ({ docId, tables: { shareholding, peers }, misses });
const run = (reports: unknown[], ids: string[]) => tableGate(baseline, mergeTableReports(reports, ids));

describe('table accuracy gate', () => {
  it('passes at the baseline, and above it', () => {
    expect(run([report('a', t(90, 10), t(50, 50))], ['a'])).toEqual([]);
    expect(run([report('a', t(95, 5), t(60, 40))], ['a'])).toEqual([]);
  });

  it('fails on one wrong cell even when the read rate went up', () => {
    const failures = run([report('a', t(99, 0, 1), t(50, 50))], ['a']);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain('shareholding: 1 wrong');
  });

  it('fails when one cell stops being read', () => {
    expect(run([report('a', t(89, 11), t(50, 50))], ['a'])[0]).toContain('shareholding: read rate');
    expect(run([report('a', t(90, 10), t(49, 51))], ['a'])[0]).toContain('peers: read rate');
  });

  it('compares the rate, not the count, when answers are added', () => {
    expect(run([report('a', t(90, 10), t(50, 50)), report('b', t(9, 1), t(5, 5))], ['a', 'b'])).toEqual([]);
    expect(run([report('a', t(90, 10), t(50, 50)), report('b', t(5, 5), t(5, 5))], ['a', 'b'])[0]).toContain('shareholding');
  });

  it('never passes a document nobody scored, a document that crashed, or an empty table', () => {
    expect(run([report('a', t(90, 10), t(50, 50))], ['a', 'b']).join()).toContain('not scored: b');
    expect(run([report('a', t(90, 10), t(50, 50)), { docId: 'b', error: 'boom' }], ['a', 'b']).join()).toContain('b: boom');
    expect(run([report('a', t(90, 10), t(0))], ['a']).join()).toContain('peers: no cells');
  });

  it('reports the read rate over every cell, wrong cells included', () => {
    expect(readRate(t(9, 0, 1))).toBeCloseTo(0.9);
    expect(readRate(t(0))).toBe(0);
  });

  it('scores every document that has table answers', () => {
    const answers = readdirSync(path.join(__dirname, '../../doc-readers/table-answers')).map((f) => f.replace('.json', '')).sort();
    expect([...tableDocuments()].sort()).toEqual(answers);
    expect([...tableDocuments(1, 2), ...tableDocuments(2, 2)].sort()).toEqual(answers);
  });

  it('keeps a stored baseline with no wrong cell', () => {
    const stored = JSON.parse(readFileSync(path.join(__dirname, '../../doc-readers/table-baseline.json'), 'utf8')).tables;
    for (const name of ['shareholding', 'peers']) {
      expect(stored[name].wrong).toBe(0);
      expect(stored[name].cells).toBe(stored[name].correct + stored[name].missed + stored[name].wrong);
      expect(stored[name].cells).toBeGreaterThan(0);
    }
  });
});
