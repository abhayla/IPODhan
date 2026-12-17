// E-W10-orphan-admin-detect: self-test of the nightly check o_orphan_admin_override_row.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { evaluateOrphanAdminOverrideRows, ORPHAN_ADMIN_OVERRIDE_SQL, ADMIN_OVERRIDE_LINK_PREFIX } from '../lib/orphan-admin-override-rows.mjs';

const here = dirname(fileURLToPath(import.meta.url));

test('link prefix equals the shared helper constants (one format, two readers)', () => {
  const src = readFileSync(join(here, '../../packages/shared/src/write-path/admin-claim.ts'), 'utf8');
  const link = /ADMIN_LINK_PREFIX = '([^']+)'/.exec(src)?.[1];
  const tool = /ADMIN_OVERRIDE_TOOL_PREFIX = '([^']+)'/.exec(src)?.[1];
  assert.equal(ADMIN_OVERRIDE_LINK_PREFIX, `${link}${tool}`);
});

test('the SQL needs a matching ADMIN_WINS decision that points at the row, by link and by row id', () => {
  assert.match(ORPHAN_ADMIN_OVERRIDE_SQL, /o\.decision = 'ADMIN_WINS'/);
  assert.match(ORPHAN_ADMIN_OVERRIDE_SQL, /o\.admin_source_row_id = r\.id/);
  assert.match(ORPHAN_ADMIN_OVERRIDE_SQL, /o\.table_name \|\| '-' \|\| o\.field_name/);
});

const ORPHAN = { id: 'r1', slug: 'acme-ltd', company_name: 'Acme', link: 'admin://admin-override-ipo_details-lot_size' };
const fake = (tables, rows) => async (sql) => (/to_regclass/.test(sql) ? [tables] : rows);

test('FAIL names each orphan by IPO and link', async () => {
  const r = await evaluateOrphanAdminOverrideRows(fake({ source_rows: true, overrides: true }, [ORPHAN]));
  assert.equal(r.status, 'FAIL');
  assert.deepEqual(r.lines, ['acme-ltd admin://admin-override-ipo_details-lot_size (row r1)']);
});

test('PASS when every override row has its decision', async () => {
  const r = await evaluateOrphanAdminOverrideRows(fake({ source_rows: true, overrides: true }, []));
  assert.equal(r.status, 'PASS');
});

test('PASS with a note when the source-row table is not migrated', async () => {
  const r = await evaluateOrphanAdminOverrideRows(fake({ source_rows: false, overrides: false }, [ORPHAN]));
  assert.equal(r.status, 'PASS');
  assert.match(r.note, /not migrated/);
});

test('without the overrides table every override ADMIN row is an orphan', async () => {
  const r = await evaluateOrphanAdminOverrideRows(fake({ source_rows: true, overrides: false }, [ORPHAN]));
  assert.equal(r.status, 'FAIL');
});
