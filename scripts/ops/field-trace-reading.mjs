// READ-ONLY trace of ONE field of ONE IPO inside a UTC window: what wrote it, what was filed for it, what disagreed.
// Reads field_sources, document_field_receipts, data_conflicts, ipo_intermediaries and the ipos row; one READ ONLY transaction,
// rolled back. Nothing here writes. GMP fields are refused (OD-172). Env: DATABASE_URL, EXPECT_DB, PG_FROM, SLUG, FIELD, FROM_UTC, TO_UTC.
import { createRequire } from 'node:module';
import { fieldNameToColumn } from '../lib/column-camel-case.mjs';

const CHILD_ROLES = { leadManagers: ['BRLM'], registrar: ['REGISTRAR'], registrarId: ['REGISTRAR'] };
const SLUG = /^[a-z0-9-]{1,120}$/;
const FIELD = /^[A-Za-z][A-Za-z0-9_]{0,60}$/;
const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?Z$/;
const snake = fieldNameToColumn;
const cut = (v, n = 300) => (v == null ? v : String(v).length > n ? `${String(v).slice(0, n)}...` : String(v));
const ist = (d) => (d ? `${new Date(d).toISOString()} (${new Date(d).toLocaleString('sv-SE', { timeZone: 'Asia/Kolkata' })} IST)` : 'null');

export function validateInputs(env) {
  const { SLUG: slug, FIELD: field, FROM_UTC: from, TO_UTC: to } = env;
  if (!SLUG.test(slug ?? '')) throw new Error('REFUSED: slug must be lowercase letters, digits and dashes');
  if (!FIELD.test(field ?? '')) throw new Error('REFUSED: field must be a plain column name');
  if (/gmp/i.test(field)) throw new Error('REFUSED: GMP fields are never read (OD-172)');
  if (!UTC.test(from ?? '') || !UTC.test(to ?? '')) throw new Error('REFUSED: window must be UTC ISO times ending in Z');
  if (new Date(from) >= new Date(to)) throw new Error('REFUSED: window start must be before its end');
  if (new Date(to) - new Date(from) > 7 * 86400e3) throw new Error('REFUSED: window longer than 7 days');
  return { slug, field, from, to };
}

async function main() {
  const { slug, field, from, to } = validateInputs(process.env);
  const pg = createRequire(process.env.PG_FROM)('pg');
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
    const col = snake(field);
    const ipoRow = (await client.query(`SELECT id, slug, status::text AS status, updated_at, last_scraped_at FROM ipos WHERE slug = $1`, [slug])).rows[0];
    if (!ipoRow) throw new Error(`no ipo with slug ${slug}`);
    console.log(`IPO ${slug} id=${ipoRow.id} status=${ipoRow.status} updated_at=${ist(ipoRow.updated_at)} last_scraped_at=${ist(ipoRow.last_scraped_at)}`);
    const colOk = (await client.query(`SELECT 1 FROM information_schema.columns WHERE table_name = 'ipos' AND column_name = $1`, [col])).rowCount;
    if (colOk) {
      const v = (await client.query(`SELECT "${col}"::text AS v FROM ipos WHERE id = $1`, [ipoRow.id])).rows[0].v;
      console.log(`COLUMN ipos.${col} now = ${cut(v)}`);
      const isJsonb = (await client.query(`SELECT 1 FROM information_schema.columns WHERE table_name = 'ipos' AND column_name = $1 AND data_type = 'jsonb'`, [col])).rowCount;
      if (isJsonb) {
        // Class count over ALL IPOs (not just this slug): stored empty lists, split by who last claimed the field.
        const c = (await client.query(
          `SELECT count(*)::int AS total,
                  count(*) FILTER (WHERE fs.source::text = 'ADMIN')::int AS admin,
                  count(*) FILTER (WHERE fs.source IS NULL)::int AS untracked
             FROM ipos i LEFT JOIN field_sources fs ON fs.ipo_id = i.id AND fs.table_name = 'ipos' AND fs.row_key = '' AND fs.field_name = $1
            WHERE jsonb_typeof(i."${col}") = 'array' AND jsonb_array_length(i."${col}") = 0`, [field])).rows[0];
        console.log(`CLASS_EMPTY_LIST ipos.${col} stored [] on all IPOs: total=${c.total} admin_source=${c.admin} untracked=${c.untracked} scraped=${c.total - c.admin - c.untracked}`);
      }
    } else console.log(`COLUMN ipos.${col} does not exist (field read only from the ledgers below)`);
    const fs = await client.query(
      `SELECT table_name, field_name, source::text AS source, confidence, previous_value, previous_source::text AS previous_source, witnesses, data_lineage, created_at, updated_at
         FROM field_sources WHERE ipo_id = $1 AND field_name = $2 ORDER BY updated_at`, [ipoRow.id, field]);
    for (const r of fs.rows) console.log(`FIELD_SOURCE ${r.table_name}.${r.field_name} source=${r.source} confidence=${r.confidence} witnesses=${cut(JSON.stringify(r.witnesses))} previous=${cut(r.previous_value)}/${r.previous_source} lineage=${cut(JSON.stringify(r.data_lineage))} created=${ist(r.created_at)} updated=${ist(r.updated_at)}`);
    if (!fs.rowCount) console.log('FIELD_SOURCE none');
    const rc2 = await client.query(
      `SELECT d.type::text AS doc_type, d.is_active, d.filing_date, r.table_name, r.field_name, r.value, r.source_text, r.created_at
         FROM document_field_receipts r JOIN documents d ON d.id = r.document_id
        WHERE d.ipo_id = $1 AND r.field_name = $2 ORDER BY r.created_at`, [ipoRow.id, field]);
    for (const r of rc2.rows) console.log(`RECEIPT doc=${r.doc_type} active=${r.is_active} filed=${r.filing_date} ${r.table_name}.${r.field_name} value=${cut(r.value)} text=${r.source_text} at=${ist(r.created_at)}`);
    if (!rc2.rowCount) console.log('RECEIPT none');
    const cf = await client.query(
      `SELECT table_name, field_name, source1::text AS source1, value1, source2::text AS source2, value2, resolved_source::text AS resolved_source,
              resolution_reason, severity, resolved_at, resolved_by, detected_at
         FROM data_conflicts WHERE ipo_id = $1 AND field_name = $2 ORDER BY detected_at`, [ipoRow.id, field]);
    for (const r of cf.rows) console.log(`CONFLICT ${r.severity} reason=${r.resolution_reason} s1=${r.source1} v1=${cut(r.value1)} s2=${r.source2} v2=${cut(r.value2)} winner=${r.resolved_source ?? 'none'} resolved=${ist(r.resolved_at)} by=${r.resolved_by} detected=${ist(r.detected_at)}`);
    if (!cf.rowCount) console.log('CONFLICT none');
    const roles = CHILD_ROLES[field] ?? [];
    if (roles.length) {
      const ch = await client.query(`SELECT role::text AS role, name, created_at, updated_at FROM ipo_intermediaries WHERE ipo_id = $1 AND role::text = ANY($2::text[]) ORDER BY created_at`, [ipoRow.id, roles]);
      for (const r of ch.rows) console.log(`CHILD ${r.role} name=${cut(r.name)} created=${ist(r.created_at)} updated=${ist(r.updated_at)}`);
      if (!ch.rowCount) console.log('CHILD none');
    }
    const logs = await client.query(
      `SELECT source, status, count(*)::int AS n, sum(records_failed)::int AS failed, sum((to_jsonb(l)->>'records_returned')::int)::int AS returned, min(created_at) AS first, max(created_at) AS last
         FROM scraper_logs l WHERE created_at >= $1 AND created_at < $2 GROUP BY source, status ORDER BY source, status`, [from, to]);
    for (const r of logs.rows) console.log(`WINDOW_RUNS source=${r.source} status=${r.status} runs=${r.n} failed_records=${r.failed} rows_returned=${r.returned ?? 'n/a'} first=${ist(r.first)} last=${ist(r.last)}`);
    console.log(`WINDOW ${from} .. ${to}`);
    await client.query('ROLLBACK');
  } catch (err) {
    console.log(`READING FAILED: ${err.message} (code ${err.code ?? 'n/a'})`);
    rc = 1;
  } finally {
    await client.end().catch(() => {});
  }
  process.exit(rc);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
