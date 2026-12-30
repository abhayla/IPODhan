/**
 * Item 3 slice S1b, card correction C2: `fieldNameToColumn` must round-trip EVERY key of the
 * real `field-manifest.json` (190 keys, no hard-coded subset) — an unstable round trip on any
 * one of them is a red test here, never a silent runtime mismatch in the writer's resolver call.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { getTableColumns, getTableName } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { columnToCamelCase, fieldNameToColumn } from '../../../src/config/field-name-case.js';

const MANIFEST_PATH = join(__dirname, '..', '..', '..', 'config', 'field-manifest.json');
const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf-8')) as {
  fields: Record<string, unknown>;
};

describe('field-name-case (item 3 S1b, C2)', () => {
  it('the manifest actually has 176 keys (guards against a silently truncated fixture)', () => {
    // OD-100 (#1022, review round 2 MAJOR-1): gmp_records, subscriptions and ipo_demand_graph
    // (whole tables) plus the 3 listing_performance quote columns are job-owned and no longer
    // carry a manifest row (190 -> 176, 14 fields).
    expect(Object.keys(manifest.fields).length).toBe(176); // OD-244: the 2 listing_performance quote columns are job-owned too
  });

  it('every field-manifest.json key round-trips column -> camelCase -> column', () => {
    const keys = Object.keys(manifest.fields);
    expect(keys.length).toBe(Object.keys(manifest.fields).length);

    const failures: string[] = [];
    for (const key of keys) {
      const dot = key.indexOf('.');
      expect(dot).toBeGreaterThan(-1);
      const column = key.slice(dot + 1);
      const camel = columnToCamelCase(column);
      const back = fieldNameToColumn(camel);
      if (back !== column) {
        failures.push(`${key}: column="${column}" -> camel="${camel}" -> back="${back}"`);
      }
    }
    expect(failures).toEqual([]);
  });

  it('an underscore before a digit is dropped like any other (ronw_weighted_3y -> ronwWeighted3y, the schema property)', () => {
    const camel = columnToCamelCase('ronw_weighted_3y');
    expect(camel).toBe('ronwWeighted3y');
    expect(fieldNameToColumn(camel)).toBe('ronw_weighted_3y');
  });

  it('bse_ipo_no round-trips', () => {
    expect(columnToCamelCase('bse_ipo_no')).toBe('bseIpoNo');
    expect(fieldNameToColumn('bseIpoNo')).toBe('bse_ipo_no');
  });
});

describe('field-name-case: every schema column (E-child-tables-unserved)', () => {
  it('every column with `_<digit>` camel-cases to its drizzle property, and fieldNameToColumn undoes it', () => {
    const failures: string[] = [];
    for (const value of Object.values(schema)) {
      let table: string | undefined;
      try {
        table = getTableName(value as never);
      } catch {
        continue;
      }
      if (!table) continue;
      for (const [prop, col] of Object.entries(getTableColumns(value as never) as Record<string, { name: string }>)) {
        // Acronym properties (retailHNISubscription) are a separate class, guarded per manifest field by
        // manifest-child-columns.test.ts; this test owns the `_<digit>` class.
        if (!/_\d/.test(col.name)) continue;
        if (columnToCamelCase(col.name) !== prop) failures.push(`${table}.${col.name}: camel=${columnToCamelCase(col.name)} property=${prop}`);
        else if (fieldNameToColumn(prop) !== col.name) failures.push(`${table}.${prop}: back=${fieldNameToColumn(prop)} column=${col.name}`);
      }
    }
    expect(failures).toEqual([]);
  });
});

