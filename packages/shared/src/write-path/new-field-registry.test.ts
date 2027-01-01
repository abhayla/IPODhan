import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { getTableColumns, getTableName, is } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { shareCountsGiveIssueSize } from './new-field-checks';
import * as schema from '../db/schema';
import { NEW_FIELDS } from './new-field-registry';
import { fieldGroupOf, rankTiers } from './rank-rules/rank-rule-lookup';
import { SEED_RANK_RULES } from './rank-rules/rank-rule-seed';
import { RULE_SET_KEYS } from './rank-rules/rank-rule-types';

// Coverage check (spec row 1b): a new page field cannot ship without its storage, contract, write
// check and rank row, and a new column cannot ship without a field that owns it.

const columns = new Map<string, Set<string>>(
  Object.values(schema as Record<string, unknown>)
    .filter((t): t is PgTable => is(t, PgTable))
    .map((t) => [getTableName(t), new Set(Object.values(getTableColumns(t)).map((c) => c.name))]),
);
const claimed = new Set(NEW_FIELDS.flatMap((f) => Object.entries(f.storage).flatMap(([t, cols]) => cols.map((c) => `${t}.${c}`))));
// kpi_periods records which fiscal year a shown figure was proven for, and read_switches which field switches a
// document was read with (OD-302); neither is a page field of its own.
// backup_pe, backup_pe_year and backup_pe_cap (OD-331) are the checked Chittorgarh fill's own columns: one writer, no ranking among
// sources, and the calculated or printed P/E always wins when the page is read.
const BOOKKEEPING = new Set(['id', 'ipo_id', 'source_row_id', 'created_at', 'updated_at', 'kpi_periods', 'read_switches', 'backup_pe', 'backup_pe_year', 'backup_pe_cap']);

// Stored rows of the spec table: 1-15 from section 1, 21-26 from the mockup v2 top-up. 16-20 are computed.
const STORED_SPEC_ROWS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 21, 22, 23, 24, 25, 26];

const MIGRATIONS = join(__dirname, '../../../../web/drizzle/migrations');
/** The new-field migration; every migration from it on is checked, so a later column cannot arrive unowned (D56). */
const FIRST_CHECKED = '20261222181438';
/** Tables added since then that hold no page field, each with why. A new table is listed here or claimed above. */
const NOT_PAGE_FIELDS: Readonly<Record<string, string>> = {
  document_field_receipts: "what each document printed, with its quote and page; proof for the write check, never shown",
  document_field_states: "the reader's answer for every field of a document (OD-358), never shown",
  identity_holds: 'identity matching bookkeeping, never shown',
  identity_link_verdicts: 'identity matching bookkeeping, never shown',
  identity_observations: 'identity matching bookkeeping, never shown',
  identity_rules: 'identity matching settings, never shown',
  lock_guard_settings: 'the admin-lock guard switch (OD-395), never shown',
  locked_write_attempts: 'the admin-lock guard log (OD-395), never shown',
  listing_daily_closes: 'raw daily exchange price rows; the figures shown from them are the price_block field',
  scraper_logs: 'the scraper run record, monitoring only, never shown',
};

/** Columns added since then that no page block shows, each with why. */
const NOT_SHOWN_COLUMNS: Readonly<Record<string, string>> = {
  'write_path_rule_changes.field_key': 'which field an admin changed the source order of; the admin change list only, never a page (requirement 8.7)',
  'subscriptions.nii_may_include_market_maker': 'a mark, not a figure: it prints the market maker note under the NII bids, which subscriptions share counts own (OD-397)',
  'ipo_valuation.holding_post_pct_at_floor': 'rendered by the promoter holding card as a floor to cap range until the price is fixed, not by a key-facts block',
  'ipo_valuation.holding_post_pct_at_cap': 'rendered by the promoter holding card as a floor to cap range until the price is fixed, not by a key-facts block',
};

const unowned = (cols: readonly string[]): string[] =>
  cols.filter((c) => {
    const [table, column] = c.split('.');
    return !BOOKKEEPING.has(column) && !claimed.has(c) && !(c in NOT_SHOWN_COLUMNS) && !(table in NOT_PAGE_FIELDS);
  });

function columnsAddedBy(sql: string): string[] {
  const added = [...sql.matchAll(/ALTER TABLE "(\w+)" ADD COLUMN (?:IF NOT EXISTS )?"(\w+)"/g)].map((m) => `${m[1]}.${m[2]}`);
  const created = [...sql.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?"(\w+)" \(([\s\S]*?)\n\);/g)].flatMap((m) =>
    [...m[2].matchAll(/^\t"(\w+)" /gm)].map((c) => `${m[1]}.${c[1]}`),
  );
  return [...added, ...created];
}

function migrationColumns(): string[] {
  return readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith('.sql') && f.slice(0, FIRST_CHECKED.length) >= FIRST_CHECKED)
    .flatMap((f) => columnsAddedBy(readFileSync(join(MIGRATIONS, f), 'utf8')));
}

describe('new page field coverage (D51-D55)', () => {
  it('every stored spec row has a registry entry, and keys are unique', () => {
    const rows = new Set(NEW_FIELDS.flatMap((f) => f.specRows));
    expect(STORED_SPEC_ROWS.filter((r) => !rows.has(r))).toEqual([]);
    expect(new Set(NEW_FIELDS.map((f) => f.key)).size).toBe(NEW_FIELDS.length);
  });

  it('every entry names existing columns, a contract, a write check and a rank row in every rule set', () => {
    const missing: string[] = [];
    for (const f of NEW_FIELDS) {
      for (const [table, cols] of Object.entries(f.storage)) {
        for (const c of cols) if (!columns.get(table)?.has(c)) missing.push(`${f.key}: no column ${table}.${c}`);
      }
      if (!f.schema || typeof f.check !== 'function') missing.push(`${f.key}: no contract or write check`);
      if (fieldGroupOf(f.key) !== f.group) missing.push(`${f.key}: rank group is not ${f.group}`);
      for (const key of RULE_SET_KEYS) {
        // An SME set with no exchange or no document for a narrowed field would leave it Awaited for ever.
        if (key !== 'SME_ANY_VENUE' && rankTiers(SEED_RANK_RULES, key, f.key).every((t) => t.includes('LEGACY'))) missing.push(`${f.key}: no source in ${key}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('every column added since the new-field migration is owned by a field', () => {
    const cols = migrationColumns();
    expect(cols.length).toBeGreaterThan(40);
    expect(unowned(cols)).toEqual([]);
  });

  it('lists a later column or table that no field owns', () => {
    const later = 'ALTER TABLE "ipo_details" ADD COLUMN "promoter_names" text;\nCREATE TABLE "ipo_awards" (\n\t"award" text\n);\nALTER TABLE "ipos" ADD COLUMN IF NOT EXISTS "motto" text;\nCREATE TABLE IF NOT EXISTS "ipo_fans" (\n\t"fan" text\n);';
    expect(unowned(columnsAddedBy(later)).sort()).toEqual(['ipo_awards.award', 'ipo_details.promoter_names', 'ipo_fans.fan', 'ipos.motto']);
  });
});

describe('4.4: do the share counts give the rupee issue size', () => {
  // Public page figures, 1 Jan 2027.
  it('fits a size printed in rounded crores (Transline) and one lower by an employee discount (Shriram)', () => {
    expect(shareCountsGiveIssueSize(16_191_500, 0, { priceMax: 265, lotSize: 56, issueSizeInr: 4_290_700_000 })).toBe(true);
    expect(shareCountsGiveIssueSize(26_400_000, 100_000, { priceMax: 57, lotSize: 260, issueSizeInr: 1_504_300_000 })).toBe(true);
    expect(shareCountsGiveIssueSize(2_601_600, 0, { priceMax: 81, lotSize: 1600, issueSizeInr: 210_700_000 })).toBe(true);
  });

  it('does not fit a resized issue, in either direction, or a gap no discount explains', () => {
    const ctx = { priceMax: 57, lotSize: 260, issueSizeInr: 1_504_300_000 };
    expect(shareCountsGiveIssueSize(33_000_000, 100_000, ctx)).toBe(false);
    expect(shareCountsGiveIssueSize(22_000_000, 100_000, ctx)).toBe(false);
    expect(shareCountsGiveIssueSize(26_400_000, 0, ctx)).toBe(false);
  });

  it('lets a final prospectus be priced anywhere in the band', () => {
    const ctx = { priceMax: 100, lotSize: 100, issueSizeInr: 95_000_000 };
    expect(shareCountsGiveIssueSize(1_000_000, 0, ctx)).toBe(false);
    expect(shareCountsGiveIssueSize(1_000_000, 0, ctx, 95)).toBe(true);
    expect(shareCountsGiveIssueSize(1_200_000, 0, ctx, 95)).toBe(false);
  });

  it('says nothing without a price or a size', () => {
    expect(shareCountsGiveIssueSize(1000, 0, { priceMax: null, issueSizeInr: 1 })).toBeNull();
    expect(shareCountsGiveIssueSize(1000, 0, { priceMax: 1, issueSizeInr: null })).toBeNull();
  });
});
