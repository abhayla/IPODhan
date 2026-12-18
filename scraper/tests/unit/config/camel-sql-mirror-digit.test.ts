import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// E-child-tables-unserved (review B1): columnToCamelCase drops `_` before a digit; the SQL mirrors that rebuild a camelCase
// field name from a snake_case plan field_name must do the same, or receipts keyed by the drizzle property never match.
const MIRRORS = [
  '../../../../packages/shared/src/repositories/ipo-field-plan-repository.ts',
  '../../../src/scheduler/closed-ipo-job.ts',
  '../../../../.github/workflows/plan-readings.yml',
];

describe('SQL mirrors of columnToCamelCase handle a digit after an underscore', () => {
  for (const rel of MIRRORS) {
    it(rel, () => {
      const text = readFileSync(new URL(rel, import.meta.url), 'utf8');
      const mirrors = text.match(/string_agg\(CASE[^\n]*?END, ''/g) ?? [];
      expect(mirrors.length).toBeGreaterThan(0);
      for (const m of mirrors) expect(m).toContain("WHEN t.w ~ '^[0-9]' THEN t.w");
    });
  }
});
