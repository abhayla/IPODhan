import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  DOOR_GROUPS, DOOR_GROUP_BY_DOOR, ENFORCE_FLAG_BY_GROUP, UNGROUPED_DOORS, doorGroupFor, doorMode, enforcedGroups, fieldsToDrop, isDocumentClaim, skippedEnforceFlags,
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

  it('document claims on the merge code paths belong to the documents group', () => {
    for (const door of ['data-persister.upsertIPO:document', 'ipo-repository.update:merge-document']) {
      expect(doorGroupFor(door)).toBe('documents');
      expect(doorMode(door, { [flag('main-merge')]: 'enforce' })).toBe('shadow');
    }
    expect(isDocumentClaim('DRHP')).toBe(true);
    for (const s of ['NSE', 'BSE', 'CHITTORGARH', 'ADMIN', 'update()', null]) expect(isDocumentClaim(s)).toBe(false);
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
  // A `door:` value with no string literal is fine only when it forwards a door named elsewhere.
  const PASS_THROUGH = new Set(['ctx.door', 'input.door', 'door', 'candidate.door']);

  function walk(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name === 'dist' || name === '.next') continue;
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p, out);
      else if (p.endsWith('.ts') && !p.endsWith('.test.ts')) out.push(p);
    }
    return out;
  }

  /** Door names written in one source text, plus the door expressions the scan cannot read. */
  function scanDoors(src: string): { doors: string[]; unreadable: string[] } {
    const doors: string[] = [];
    const unreadable: string[] = [];
    for (const m of src.matchAll(/\bdoor\??:\s*/g)) {
      const lineStart = src.lastIndexOf('\n', m.index!) + 1;
      const before = src.slice(lineStart, m.index!);
      if (/^\s*(\*|\/\/|\/\*)/.test(before) || before.includes('//')) continue; // prose in a comment
      const rest = src.slice(m.index! + m[0].length);
      const expr = rest.split(/[,}\n]/)[0].trim().replace(/[;,]$/, '');
      if (/^string\b/.test(expr)) continue; // a type annotation, not a door
      if (expr.includes('${')) { unreadable.push(expr); continue; }
      const literals = [...expr.matchAll(/(['"`])([^'"`]+)\1/g)].map((l) => l[2]);
      if (literals.length > 0) doors.push(...literals);
      else if (!PASS_THROUGH.has(expr)) unreadable.push(expr);
    }
    return { doors, unreadable };
  }

  it('the scan reads ternary, double-quoted and union doors and flags template doors', () => {
    expect(scanDoors("x({ door: isNew ? 'a-create' : 'a-update', y })").doors).toEqual(['a-create', 'a-update']);
    expect(scanDoors('x({ door: "dq-door" })').doors).toEqual(['dq-door']);
    expect(scanDoors("door: 'consolidation' | 'fallback';").doors).toEqual(['consolidation', 'fallback']);
    expect(scanDoors('x({ door: `tpl-${name}` })').unreadable).toHaveLength(1);
    expect(scanDoors('x({ door: pickDoor() })').unreadable).toEqual(['pickDoor()']);
    expect(scanDoors('x({ door: ctx.door })')).toEqual({ doors: [], unreadable: [] });
  });

  it('every door in code is in a group or the ungrouped list, and every listed door is still in code', () => {
    const known = new Set([...Object.keys(DOOR_GROUP_BY_DOOR), ...UNGROUPED_DOORS]);
    const found = new Set<string>();
    const unreadable: string[] = [];
    for (const dir of ['scraper/src', 'scraper/scripts', 'packages/shared/src', 'web/lib', 'web/app']) {
      for (const file of walk(join(root, dir))) {
        const r = scanDoors(readFileSync(file, 'utf8'));
        r.doors.forEach((d) => found.add(d));
        unreadable.push(...r.unreadable.map((e) => `${file}: ${e}`));
      }
    }
    expect(unreadable).toEqual([]);
    expect([...found].filter((d) => !known.has(d))).toEqual([]);
    expect([...known].filter((d) => !found.has(d))).toEqual([]);
  });
});

describe('fieldsToDrop: a refusal costs the bad field, not the record', () => {
  const fields = { companyName: 'Acme', listingExchanges: [], lotSize: 10, updatedAt: new Date() };
  const bad = (field?: string) => [{ field }];

  it('names the refused fields when something else is still writable', () => {
    expect(fieldsToDrop(fields, bad('listingExchanges'))).toEqual(['listingExchanges']);
  });

  it('refuses the whole write when an issue names no field, a required field is bad, or nothing would be left', () => {
    expect(fieldsToDrop(fields, bad(undefined))).toBeNull();
    expect(fieldsToDrop(fields, bad('companyName'), ['companyName'])).toBeNull();
    expect(fieldsToDrop({ lotSize: 10, updatedAt: new Date(), isin: undefined }, bad('lotSize'))).toBeNull();
  });
});

describe('the web fill door', () => {
  it('belongs to the fill-jobs group, after main-merge and documents', () => {
    expect(doorGroupFor('ipo-repository.update:fill')).toBe('fill-jobs');
    const env = { WRITE_GATE_ENFORCE_MAIN_MERGE: 'enforce', WRITE_GATE_ENFORCE_DOCUMENTS: 'enforce', WRITE_GATE_ENFORCE_FILL_JOBS: 'enforce' };
    expect(doorMode('ipo-repository.update:fill', env)).toBe('enforce');
  });
});
