import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { resolveExpectDb } from '../../scripts/backfill-legacy-rows-chittorgarh';

describe('legacy rows tool target guard (row E-W9-legacy-rows)', () => {
  it('refuses a run with no --expect-db, a bare flag or an empty value', () => {
    expect(resolveExpectDb([])).toBeNull();
    expect(resolveExpectDb(['--apply'])).toBeNull();
    expect(resolveExpectDb(['--expect-db'])).toBeNull();
    expect(resolveExpectDb(['--expect-db='])).toBeNull();
  });
  it('accepts the database name in both flag forms', () => {
    expect(resolveExpectDb(['--expect-db', 'ipodhan_staging', '--apply'])).toBe('ipodhan_staging');
    expect(resolveExpectDb(['--expect-db=ipodhan_staging'])).toBe('ipodhan_staging');
  });
  it('the staging dry-run workflow passes --expect-db and checks the exact current_database() line', () => {
    const yml = fs.readFileSync(path.resolve(__dirname, '../../../.github/workflows/legacy-rows-staging-dryrun.yml'), 'utf8');
    expect(yml).toContain('--expect-db ipodhan_staging');
    expect(yml).toContain('grep -qx "current_database(): ipodhan_staging"');
    expect(yml).not.toMatch(/npx tsx[^\n]*--apply/);
  });
});
