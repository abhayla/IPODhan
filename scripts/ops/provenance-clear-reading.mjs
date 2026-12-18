// E-fl-lm-repair: READ-ONLY reading of every provenance row repair-provenance-for-absent-values.ts would delete,
// with its cause class and a clear verdict. Selects the same population as that tool (parent column NULL, source
// not ADMIN), inside one READ ONLY transaction that is rolled back. Nothing here writes. GMP fields are only counted, never listed (OD-172).
// Env: DATABASE_URL, EXPECT_DB, PG_FROM (a package.json inside the served release, used to find `pg`).
import { createRequire } from 'node:module';
import { classifyRow, tally, witnessValues, CLASSES } from '../lib/provenance-clear-classes.mjs';
import { fieldNameToColumn } from '../lib/column-camel-case.mjs';

const CHILD_ROLES = { leadManagers: ['BRLM'], registrar: ['REGISTRAR'], registrarId: ['REGISTRAR'] };
const snake = fieldNameToColumn;
const ist = (d) => `${d.toLocaleString('sv-SE', { timeZone: 'Asia/Kolkata' })} IST`;
const cut = (v, n) => (v == null ? v : String(v).length > n ? `${String(v).slice(0, n)}...` : String(v));

async function main() {
  const pg = createRequire(process.env.PG_FROM)('pg');
  // Naive timestamp columns hold UTC (ist-timezone rule).
  pg.types.setTypeParser(1114, (v) => new Date(`${v.replace(' ', 'T')}Z`));
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL, options: '-c timezone=UTC' });
  let rc = 0;
  try {
    await client.connect();
    await client.query('BEGIN READ ONLY');
    await client.query("SET LOCAL statement_timeout = '60s'");
    const db = (await client.query('SELECT current_database() AS db')).rows[0].db;
    console.log(`connected database: ${db}`);
    if (db !== process.env.EXPECT_DB) throw new Error(`expected database ${process.env.EXPECT_DB}, got ${db}`);
    const now = (await client.query('SELECT now() AS now')).rows[0].now;
    const items = [];
    let excludedGmp = 0;
    for (const table of ['ipos', 'ipo_details']) {
      const cols = (await client.query('SELECT column_name FROM information_schema.columns WHERE table_name = $1', [table])).rows;
      const columns = new Set(cols.map((r) => r.column_name));
      if (!columns.size) continue;
      const fields = (await client.query('SELECT DISTINCT field_name FROM field_sources WHERE table_name = $1', [table])).rows;
      for (const { field_name: field } of fields) {
        const column = columns.has(field) ? field : columns.has(snake(field)) ? snake(field) : null;
        if (!column) continue;
        if (/gmp/i.test(field)) {
          // OD-172: a GMP field is counted, never listed or classified.
          const n = await client.query(`SELECT count(*)::int AS n FROM field_sources fs JOIN ${table} p ON p.${table === 'ipo_details' ? 'ipo_id' : 'id'} = fs.ipo_id WHERE fs.table_name = $1 AND fs.field_name = $2 AND p."${column}" IS NULL AND fs.source <> 'ADMIN'`, [table, field]);
          excludedGmp += n.rows[0].n;
          continue;
        }
        const roles = CHILD_ROLES[field] ?? [];
        const { rows } = await client.query(
          `SELECT i.slug, i.status::text AS status, fs.source::text AS source, fs.updated_at, fs.previous_value, fs.witnesses,
                  (SELECT count(*)::int FROM document_field_receipts r JOIN documents d ON d.id = r.document_id
                    WHERE d.ipo_id = fs.ipo_id AND d.is_active AND r.table_name = fs.table_name AND r.field_name = fs.field_name
                      AND r.value IS NOT NULL AND r.value NOT IN ('', 'null', '[]', '{}')) AS receipt_count,
                  (SELECT count(*)::int FROM ipo_intermediaries m WHERE m.ipo_id = fs.ipo_id AND m.role::text = ANY($3::text[])) AS child_count,
                  (SELECT left(string_agg(m.name, ' | '), 200) FROM ipo_intermediaries m WHERE m.ipo_id = fs.ipo_id AND m.role::text = ANY($3::text[])) AS child_names,
                  (SELECT left(string_agg(DISTINCT left(r.value, 80), ' | '), 200) FROM document_field_receipts r JOIN documents d ON d.id = r.document_id
                    WHERE d.ipo_id = fs.ipo_id AND d.is_active AND r.table_name = fs.table_name AND r.field_name = fs.field_name
                      AND r.value IS NOT NULL AND r.value NOT IN ('', 'null', '[]', '{}')) AS receipt_values,
                  (SELECT left(jsonb_build_object('lineage', fs.data_lineage, 'updated_by', fs.updated_by, 'created_at', fs.created_at, 'previous_source', fs.previous_source,
                      'verdict', fs.verdict, 'confidence', fs.confidence, 'ipo_updated_at', i.updated_at, 'last_manual_edit_at', i.last_manual_edit_at,
                      'child_created', (SELECT jsonb_agg(m.created_at) FROM ipo_intermediaries m WHERE m.ipo_id = fs.ipo_id AND m.role::text = ANY($3::text[])),
                      'retired', (SELECT jsonb_agg(jsonb_build_object('at', rt.retired_at, 'reason', left(rt.retired_reason, 120), 'source', rt.record->>'source')) FROM field_sources_retired rt WHERE rt.ipo_id = fs.ipo_id AND rt.table_name = fs.table_name AND rt.field_name = fs.field_name),
                      'failures', (SELECT jsonb_agg(jsonb_build_object('rule', ef.rule_id, 'cause', left(ef.cause, 120), 'value', left(ef.extracted_value, 60))) FROM field_extraction_failures ef WHERE ef.ipo_id = fs.ipo_id AND ef.table_name = fs.table_name AND ef.field_name = fs.field_name),
                      'docs', (SELECT jsonb_agg(jsonb_build_object('type', d.type, 'active', d.is_active, 'filed', d.filing_date)) FROM documents d WHERE d.ipo_id = fs.ipo_id))::text, 1500)) AS history,
                  (SELECT left(p2.registrar, 120) FROM ipos p2 WHERE p2.id = fs.ipo_id AND fs.field_name = 'registrarId') AS parent_text
             FROM field_sources fs
             JOIN ${table} p ON p.${table === 'ipo_details' ? 'ipo_id' : 'id'} = fs.ipo_id
             JOIN ipos i ON i.id = fs.ipo_id
            WHERE fs.table_name = $1 AND fs.field_name = $2 AND p."${column}" IS NULL AND fs.source <> 'ADMIN'
            ORDER BY i.slug`,
          [table, field, roles]
        );
        for (const r of rows) {
          const c = classifyRow(
            { field, status: r.status, updatedAt: r.updated_at, previousValue: r.previous_value, witnesses: r.witnesses, receiptCount: r.receipt_count, childCount: r.child_count },
            now
          );
          items.push({ table, field, slug: r.slug, childNames: r.child_names, history: r.history, receiptValues: r.receipt_values, parentText: r.parent_text, witnessValues: witnessValues(r.witnesses), status: r.status, source: r.source, updatedAt: r.updated_at, previousValue: r.previous_value, ...c });
        }
      }
    }
    await client.query('ROLLBACK');
    const by = (v) => items.filter((i) => i.verdict === v).length;
    console.log(`PROVENANCE_CLEAR_READING total=${items.length} safe=${by('SAFE')} hold=${by('HOLD')} unsafe=${by('UNSAFE')} excluded_gmp=${excludedGmp} (total + excluded_gmp must equal BEFORE of the repair dry run)`);
    for (const [k, v] of Object.entries(CLASSES)) console.log(`CLASS ${k} ${v.verdict}: ${v.why}`);
    for (const [name, keyOf] of [['field', (i) => i.field], ['source', (i) => i.source], ['status', (i) => i.status]]) {
      for (const [k, n] of tally(items, keyOf)) console.log(`BY_${name.toUpperCase()} ${k} = ${n}`);
    }
    // One line per row: identity, class, when written (UTC). A previous value is shown only where a value was erased.
    for (const i of items.slice().sort((a, b) => a.cls.localeCompare(b.cls) || a.slug.localeCompare(b.slug))) {
      const prev = i.cls === 'VALUE_ERASED' ? ` prev=${cut(i.previousValue, 60)}` : '';
      if (i.verdict === 'UNSAFE') {
        // The evidence that made the row UNSAFE, so a person can fill it without a second read (cause of the claim's blank).
        console.log(`EVIDENCE ${i.slug} ${i.field} child_rows=[${cut(i.childNames, 200)}] receipt_values=[${cut(i.receiptValues, 200)}] witness_values=[${cut(JSON.stringify(i.witnessValues), 200)}] ipos.registrar=[${cut(i.parentText, 120)}]`);
      }
      if (i.verdict === 'UNSAFE') console.log(`HISTORY ${i.slug} ${i.field} ${i.history}`);
      console.log(`ROW ${i.cls} ${i.slug} status=${i.status} ${i.table}.${i.field} source=${i.source} at=${ist(i.updatedAt)}${prev}`);
    }
  } catch (err) {
    console.log(`READING FAILED: ${err.message} (code ${err.code ?? 'n/a'})`);
    rc = 1;
  } finally {
    await client.end().catch(() => {});
  }
  // exitCode, never process.exit(): exit() cuts a piped stdout short.
  process.exitCode = rc;
}

await main();
