import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FIELD_GROUPS, RULE_SET_KEYS, SEED_RANK_RULES, type RankRuleRow } from '@ipodhan/shared/write-path';
import { planRankRuleSync } from '../../src/services/rank-rule-sync';
import { applyToStaging } from '../../scripts/sync-rank-rules-from-prod';

// A valid edit: swap the RHP and Chittorgarh tiers of one group.
const edit = (all: RankRuleRow[], ruleSet: string, fieldGroup: string): RankRuleRow[] =>
  all.map((r) => {
    if (r.ruleSet !== ruleSet || r.fieldGroup !== fieldGroup) return r;
    const t = [...(r.tiers as string[][])];
    const a = t.findIndex((x) => x[0] === 'RHP');
    const b = t.findIndex((x) => x[0] === 'CHITTORGARH');
    [t[a], t[b]] = [t[b], t[a]];
    return { ...r, tiers: t };
  });

const rows = (): RankRuleRow[] =>
  RULE_SET_KEYS.flatMap((ruleSet) => FIELD_GROUPS.map((fieldGroup) => ({ ruleSet, fieldGroup, tiers: SEED_RANK_RULES.ruleSets[ruleSet].groups[fieldGroup], updatedAt: '2026-12-18T00:00:00Z' })));

describe('planRankRuleSync', () => {
  it('SAME when both tables hold the seed', () => {
    const plan = planRankRuleSync(rows(), rows());
    expect(plan).toMatchObject({ verdict: 'SAME', differences: [], upserts: [], deletes: [] });
  });
  it('DIFFERENT: a changed prod row is copied and named by the W5b diff', () => {
    const prod = edit(rows(), 'NSE_MAINBOARD', 'price');
    const plan = planRankRuleSync(prod, rows());
    expect(plan.verdict).toBe('DIFFERENT');
    expect(plan.upserts.map((u) => `${u.ruleSet}.${u.fieldGroup}`)).toEqual(['NSE_MAINBOARD.price']);
    expect(plan.differences).toHaveLength(1);
    expect(plan.differences[0]).toContain('NSE_MAINBOARD.price');
  });
  it('a row missing or extra on staging is copied or deleted, staging problems are reported', () => {
    const staging = [...rows().filter((r) => !(r.ruleSet === 'BSE_SME' && r.fieldGroup === 'date')), { ruleSet: 'OLD', fieldGroup: 'date', tiers: [['NSE']] }];
    const plan = planRankRuleSync(rows(), staging);
    expect(plan.upserts.map((u) => `${u.ruleSet}.${u.fieldGroup}`)).toEqual(['BSE_SME.date']);
    expect(plan.deletes).toEqual([{ ruleSet: 'OLD', fieldGroup: 'date' }]);
    expect(plan.stagingProblems.length).toBeGreaterThan(0);
  });
  it('never copies an unusable prod table (staging to prod direction does not exist)', () => {
    const prod = rows().filter((r) => !(r.ruleSet === 'NSE_SME' && r.fieldGroup === 'price'));
    const plan = planRankRuleSync(prod, rows());
    expect(plan.verdict).toBe('PROD_UNUSABLE');
    expect(plan.prodProblems).toEqual(['NSE_SME.price: row missing']);
    expect(plan.upserts).toEqual([]);
    expect(plan.deletes).toEqual([]);
  });
});

describe('applyToStaging', () => {
  it('writes upserts then deletes inside one transaction, and rolls back on failure', async () => {
    const calls: string[] = [];
    const ok = { query: async (t: string, p?: unknown[]) => { calls.push(`${t.trim().split(/\s+/)[0]}${p ? `:${String(p[0])}.${String(p[1] ?? '')}` : ''}`); return { rows: [] }; } };
    const plan = planRankRuleSync(edit(rows(), 'NSE_MAINBOARD', 'price'), [...rows(), { ruleSet: 'OLD', fieldGroup: 'date', tiers: [['NSE']] }]);
    await applyToStaging(ok, plan);
    expect(calls).toEqual(['BEGIN', 'INSERT:NSE_MAINBOARD.price', 'DELETE:OLD.date', 'COMMIT']);
    const seen: string[] = [];
    const bad = { query: async (t: string) => { seen.push(t.trim().split(/\s+/)[0]); if (t.trim().startsWith('INSERT')) throw new Error('boom'); return { rows: [] }; } };
    await expect(applyToStaging(bad, plan)).rejects.toThrow('boom');
    expect(seen).toEqual(['BEGIN', 'INSERT', 'ROLLBACK']);
  });
});

describe('prod is read-only by construction', () => {
  it('the prod pool is read-only and the only write statements target the staging client', () => {
    const src = readFileSync(new URL('../../scripts/sync-rank-rules-from-prod.ts', import.meta.url), 'utf8');
    expect(src).not.toMatch(/prodPool\.(query|connect)\([^)]*(INSERT|UPDATE|DELETE)/);
    expect(src.match(/prodPool\.connect/g)).toBeNull();
    // The real prod Pool call itself carries the session-level read-only option.
    expect(src).toMatch(/const prodPool = new Pool\(\{[^}]*default_transaction_read_only=on[^}]*\}\)/);
  });
});
