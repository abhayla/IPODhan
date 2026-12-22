/**
 * E-W9-apply (owner, 22 Dec): the old-IPO fill is limited to IPOs that closed on or after --closed-since,
 * the flag is required, and both workflows refuse a served release whose tool would ignore it.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PgDialect } from 'drizzle-orm/pg-core';
import { legacyRowsWhere, resolveClosedSince } from '../../scripts/backfill-legacy-rows-chittorgarh.js';

const root = resolve(__dirname, '../../..');

describe('resolveClosedSince', () => {
  it('accepts a real date in both flag forms', () => {
    expect(resolveClosedSince(['--closed-since', '2026-11-22'])).toBe('2026-11-22');
    expect(resolveClosedSince(['--closed-since=2026-11-22'])).toBe('2026-11-22');
  });

  it('refuses a missing, empty, malformed or impossible date', () => {
    for (const argv of [[], ['--closed-since'], ['--closed-since='], ['--closed-since', '--apply'], ['--closed-since', '22-11-2026'], ['--closed-since', '2026-02-30'], ['--closed-since', '2026-11-22x']]) {
      expect(resolveClosedSince(argv)).toBeNull();
    }
  });
});

describe('legacyRowsWhere', () => {
  it('selects only LISTED, locked IPOs that closed on or after the date', () => {
    const q = new PgDialect().sqlToQuery(legacyRowsWhere(new Date('2026-12-22T12:00:00Z'), '2026-11-22')!);
    expect(q.sql).toContain('"ipos"."close_date" >= $3');
    expect(q.sql).toContain('"ipos"."listing_date" <= $2');
    expect(q.params).toEqual(['LISTED', '2026-12-15', '2026-11-22']);
  });
});

describe('legacy rows workflows', () => {
  it.each(['legacy-rows-apply.yml', 'legacy-rows-staging-dryrun.yml'])('%s passes the window and refuses a tool that would ignore it', (file) => {
    const yml = readFileSync(resolve(root, '.github/workflows', file), 'utf8');
    expect(yml).toMatch(/closed_since:\s*\n(\s+.*\n)*?\s+required: true/);
    expect(yml).toContain('--closed-since "$CLOSED_SINCE"');
    expect(yml).toMatch(/grep -q "closed-since" "\$TOOL" \|\| \{ echo "REFUSED/);
  });
});
