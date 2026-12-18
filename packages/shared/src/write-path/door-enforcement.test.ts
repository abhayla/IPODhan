import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  DOOR_GROUPS, DOOR_GROUP_BY_DOOR, ENFORCE_FLAG_BY_GROUP, UNGROUPED_DOORS, doorGroupFor, doorMode, enforcedGroups, skippedEnforceFlags,
} from './door-enforcement';

const flag = (g: (typeof DOOR_GROUPS)[number]) => ENFORCE_FLAG_BY_GROUP[g];

describe('door enforcement flags (D50)', () => {
  it('every door is shadow when nothing is set', () => {
    for (const door of Object.keys(DOOR_GROUP_BY_DOOR)) expect(doorMode(door, {})).toBe('shadow');
    expect(enforcedGroups({})).toEqual([]);
  });

  it('flipping one door group affects only that group', () => {
    const env = { [flag('main-merge')]: 'enforce' };
    expect(doorMode('data-persister.upsertIPO', env)).toBe('enforce');
    expect(doorMode('consolidation', env)).toBe('enforce');
    expect(doorMode('filing-persister.persistFilingExtraction', env)).toBe('shadow');
    expect(doorMode('lone-leg-repair.clear', env)).toBe('shadow');
  });

  it('flipping it back is the rollback', () => {
    expect(doorMode('consolidation', { [flag('main-merge')]: 'enforce' })).toBe('enforce');
    expect(doorMode('consolidation', { [flag('main-merge')]: 'shadow' })).toBe('shadow');
  });

  it('a later group cannot enforce ahead of an earlier one', () => {
    const env = { [flag('documents')]: 'enforce' };
    expect(doorMode('filing-persister.persistFilingExtraction', env)).toBe('shadow');
    expect(skippedEnforceFlags(env)).toEqual([flag('documents')]);
    const both = { [flag('main-merge')]: 'enforce', [flag('documents')]: 'enforce' };
    expect(enforcedGroups(both)).toEqual(['main-merge', 'documents']);
    expect(doorMode('filing-persister.persistFilingExtraction', both)).toBe('enforce');
    expect(doorMode('backfill-lot-size-from-chittorgarh', both)).toBe('shadow');
  });

  it('only the exact value enforce counts; typos fail closed', () => {
    for (const v of ['true', '1', 'ENFORCE', ' enforce', '', 'on']) expect(doorMode('consolidation', { [flag('main-merge')]: v })).toBe('shadow');
  });

  it('ungrouped and unknown doors stay shadow even with every flag on', () => {
    const all = Object.fromEntries(DOOR_GROUPS.map((g) => [flag(g), 'enforce']));
    expect(doorMode('ipo-repository.update', all)).toBe('shadow');
    expect(doorMode('some.new.door', all)).toBe('shadow');
    expect(doorGroupFor('some.new.door')).toBeNull();
  });
});

describe('door ratchet', () => {
  const root = resolve(__dirname, '../../../..');
  function walk(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name === 'dist' || name === '.next') continue;
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p, out);
      else if (p.endsWith('.ts') && !p.endsWith('.test.ts')) out.push(p);
    }
    return out;
  }

  it('every door literal in code is in a group or in the ungrouped list', () => {
    const known = new Set([...Object.keys(DOOR_GROUP_BY_DOOR), ...UNGROUPED_DOORS]);
    const found = new Set<string>();
    for (const dir of ['scraper/src', 'packages/shared/src', 'web/lib']) {
      for (const file of walk(join(root, dir))) {
        for (const m of readFileSync(file, 'utf8').matchAll(/\bdoor:\s*'([^']+)'/g)) found.add(m[1]);
      }
    }
    const missing = [...found].filter((d) => !known.has(d) && d !== 'test.door');
    expect(missing).toEqual([]);
  });
});
