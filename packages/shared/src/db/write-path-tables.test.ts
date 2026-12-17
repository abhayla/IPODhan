import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { getTableConfig } from 'drizzle-orm/pg-core';
import { ipoFieldWinners, ipoSourceRows, regulatoryLimits } from './schema';
import { SOURCE_TYPES } from '../write-path';

const MIGRATION = join(__dirname, '../../../../web/drizzle/migrations/20261217185500_write_path_tables.sql');
const sql = readFileSync(MIGRATION, 'utf8');

const SEED_ROW = /^ \('([a-z_]+)','(ALL|MAINBOARD|SME)','(\{.*?\})',(NULL|'[\d-]+'),(NULL|'[\d-]+'),(true|false),'(.+?)','(https:\/\/www\.sebi\.gov\.in\/[^']+)'\)[,;]?$/;
const seeds = sql
  .split('\n')
  .map((line) => SEED_ROW.exec(line))
  .filter((m): m is RegExpExecArray => m !== null)
  .map((m) => ({
    key: m[1], segment: m[2], value: JSON.parse(m[3]) as Record<string, unknown>,
    from: m[4] === 'NULL' ? null : m[4].slice(1, -1), to: m[5] === 'NULL' ? null : m[5].slice(1, -1),
    verified: m[6] === 'true', source: m[7],
  }));

describe('write-path tables (W2)', () => {
  it('source row table lists exactly the D35 source types in its CHECK', () => {
    for (const type of SOURCE_TYPES) expect(sql).toContain(`'${type}'`);
    const check = /source_type" IN \(([^)]*)\)/.exec(sql)![1];
    expect(check.split(',').map((t) => t.trim().replace(/'/g, '')).sort()).toEqual([...SOURCE_TYPES].sort());
  });

  it('source row is unique per ipo, source type and link, and cascades with the IPO', () => {
    const cfg = getTableConfig(ipoSourceRows);
    expect(cfg.uniqueConstraints.map((u) => u.columns.map((c) => c.name))).toContainEqual(['ipo_id', 'source_type', 'link']);
    expect(cfg.foreignKeys[0].onDelete).toBe('cascade');
  });

  it('field winner is one latest row per ipo, table, row key and field, and survives a source row delete', () => {
    const cfg = getTableConfig(ipoFieldWinners);
    expect(cfg.uniqueConstraints.map((u) => u.columns.map((c) => c.name))).toContainEqual(['ipo_id', 'table_name', 'row_key', 'field_name']);
    const winnerFk = cfg.foreignKeys.find((f) => f.reference().columns[0].name === 'winner_source_row_id');
    expect(winnerFk?.onDelete).toBe('set null');
  });

  it('limits table keeps the segment sentinel and a nullable start date', () => {
    const cols = Object.fromEntries(getTableConfig(regulatoryLimits).columns.map((c) => [c.name, c]));
    expect(cols.segment.notNull).toBe(true);
    expect(cols.effective_from.notNull).toBe(false);
    expect(cols.verified.notNull).toBe(true);
  });

  it('seeds only verified limits with a primary-source citation (D37)', () => {
    expect(seeds.length).toBe(28);
    for (const s of seeds) {
      expect(s.verified).toBe(true);
      expect(s.source.length).toBeGreaterThan(5);
      if (s.from && s.to) expect(s.to > s.from).toBe(true);
    }
  });

  it('seeds the D37 SME rules with their effective dates', () => {
    const sme = seeds.find((s) => s.key === 'min_application' && s.segment === 'SME' && s.from === '2025-03-08');
    expect(sme?.value).toEqual({ min_lots: 2, value_above_inr: 200000 });
    const before = seeds.find((s) => s.key === 'min_application' && s.segment === 'SME' && s.to === '2025-03-08');
    expect(before?.value).toEqual({ value_above_inr: 100000 });
    expect(seeds.find((s) => s.key === 'ofs_max_share')?.value).toMatchObject({ max_pct_of_issue: 20 });
    expect(seeds.find((s) => s.key === 'price_band_cap_min_pct_of_floor')).toMatchObject({ segment: 'MAINBOARD', from: '2022-01-14' });
  });

  it('has one version per (rule, segment, start) so the unique index cannot reject the seed', () => {
    const keys = seeds.map((s) => `${s.key}|${s.segment}|${s.from ?? 'null'}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('never seeds the unverified limits or the 14 Oct 2026 proposal as law', () => {
    expect(seeds.find((s) => s.key === 'min_application' && s.segment === 'SME' && s.value.min_lots === 4)).toBeUndefined();
    expect(sql).not.toMatch(/'2025-07-01'/);
  });
});
