/**
 * OD-358: records why each blank page field is blank, from a page audit report and stored evidence.
 * Lists only, unless --apply is given; the only table it writes is ipo_blank_causes.
 *
 *   node ../scripts/audit-page-completeness.mjs --base https://staging.ipodhan.com --out /tmp/audit
 *   npx tsx scripts/record-blank-causes.ts --report /tmp/audit/page-completeness.json --expect-db <name>
 *     [--apply --expect-base https://staging.ipodhan.com]
 */
// repair-tool-exempt: 2026-12-26 writes only its own derived table (ipo_blank_causes); no IPO data is changed
import '../../scripts/lib/alias-preflight-auto.mjs';
import { readFileSync } from 'node:fs';
import { configureUtcTimestampParsing } from '@ipodhan/shared';
import { inRereadWindow } from '@ipodhan/shared/utils/reread-window';
import { createUtcPool } from '../../scripts/lib/pg-utc.mjs';
import { collectBlankCauses, documentEvidence, type AuditedField, type BlankCauseRow } from '../src/services/blank-cause-collect.js';
import { rereadSinceFor, versionAtLeast } from '../src/services/extractor-version-floors.js';

configureUtcTimestampParsing();

const arg = (name: string) => {
  const at = process.argv.indexOf(name);
  const v = at >= 0 ? process.argv[at + 1] : undefined;
  return v && !v.startsWith('--') ? v : undefined;
};

/** err.message plus the pg code and the wrapped cause (signal-ownership R6). */
function describeError(e: unknown): string {
  const err = e as { message?: string; code?: string; cause?: { message?: string; code?: string } };
  const cause = err.cause ? ` cause=${err.cause.code ?? 'n/a'} ${err.cause.message ?? ''}` : '';
  return `${err.message ?? String(e)} (code ${err.code ?? 'n/a'})${cause}`;
}

interface Client { query(sql: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }> }

async function store(client: Client, ipoId: string, rows: BlankCauseRow[]): Promise<void> {
  for (const r of rows) {
    await client.query(
      `INSERT INTO ipo_blank_causes (ipo_id, field_key, cause, proof, another_site_shows) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (ipo_id, field_key) DO UPDATE SET cause = EXCLUDED.cause, proof = EXCLUDED.proof,
         another_site_shows = EXCLUDED.another_site_shows, last_checked_at = now(), resolved_at = NULL,
         first_seen_at = CASE WHEN ipo_blank_causes.resolved_at IS NULL THEN ipo_blank_causes.first_seen_at ELSE now() END`,
      [ipoId, r.fieldKey, r.cause, JSON.stringify(r.proof), r.anotherSiteShows],
    );
  }
  await client.query(
    `UPDATE ipo_blank_causes SET resolved_at = now(), last_checked_at = now()
      WHERE ipo_id = $1 AND resolved_at IS NULL AND NOT (field_key = ANY($2::varchar[]))`,
    [ipoId, rows.map((r) => r.fieldKey)],
  );
}

async function main(): Promise<number> {
  const report = arg('--report');
  const expectDb = arg('--expect-db');
  const apply = process.argv.includes('--apply');
  if (!report || !expectDb) { console.log('REFUSED: --report <file> and --expect-db <name> are required'); return 2; }
  if (!process.env.DATABASE_URL) { console.log('REFUSED: DATABASE_URL not set'); return 2; }
  const audit = JSON.parse(readFileSync(report, 'utf8')) as {
    summary?: { base?: string; date?: string };
    results: { slug: string; chittorgarh?: string; ipowatch?: string; fields?: Record<string, AuditedField> }[];
  };
  const { base, date } = audit.summary ?? {};
  const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10); // IST calendar day, as the audit writes it
  console.log(`report base=${base ?? 'unknown'} date=${date ?? 'unknown'}`);
  // An audit of another slot, or an old one, would store false causes and resolve open ones.
  if (apply && (base !== arg('--expect-base') || date !== today)) {
    console.log(`REFUSED: --apply needs --expect-base equal to the report's base, and a report dated ${today}`);
    return 2;
  }

  const pool = createUtcPool({ connectionString: process.env.DATABASE_URL, max: 1 });
  const client = await pool.connect();
  try {
    await client.query(apply ? 'BEGIN' : 'BEGIN READ ONLY');
    await client.query("SET LOCAL statement_timeout = '30s'");
    const db = (await client.query('SELECT current_database() AS db')).rows[0]!.db as string;
    if (db !== expectDb) { console.log(`REFUSED: expected database ${expectDb}, got ${db}`); return 2; }
    const since = (await client.query('SELECT min(read_at) AS since FROM document_field_states')).rows[0]!.since as Date | null;
    // With no stored answers yet, no past read proves anything.
    const answersKeptSince = (since ?? new Date()).toISOString();
    console.log(`database=${db} mode=${apply ? 'APPLY' : 'LIST ONLY'} answers kept since ${since ? answersKeptSince : 'never'}`);

    const tally: Record<string, number> = {};
    let read = 0;
    for (const result of audit.results) {
      if (!result.fields) continue;
      const ipo = (await client.query('SELECT id, status::text AS status, close_date FROM ipos WHERE slug = $1', [result.slug])).rows[0];
      if (!ipo) { console.log(`SKIP ${result.slug}: not in this database`); continue; }
      // D177: only open, upcoming and closed-within-7-days IPOs.
      if (!inRereadWindow({ status: ipo.status as string, closeDate: ipo.close_date as Date | null }, new Date())) {
        console.log(`SKIP ${result.slug}: closed more than 7 days ago, withdrawn or postponed`);
        continue;
      }
      read += 1;
      const docs = (await client.query(
        `SELECT d.id, d.type::text AS type, d.extraction_status, d.extracted_at, s.answers, s.reader_version, s.read_at, f.extractor_version
           FROM documents d
           LEFT JOIN document_field_states s ON s.document_id = d.id
           LEFT JOIN LATERAL (SELECT extractor_version FROM document_fetch_state WHERE document_id = d.id
                               ORDER BY last_attempt_at DESC NULLS LAST LIMIT 1) f ON true
          WHERE d.ipo_id = $1 AND d.is_active`,
        [ipo.id],
      )).rows;
      const failures = (await client.query(
        'SELECT table_name, field_name, rule_id, cause FROM field_extraction_failures WHERE ipo_id = $1 AND resolved_at IS NULL ORDER BY occurred_at DESC',
        [ipo.id],
      )).rows;
      const rows = collectBlankCauses({
        fields: result.fields,
        sites: { chittorgarh: result.chittorgarh, ipowatch: result.ipowatch },
        documents: docs.map((d) =>
          documentEvidence(
            {
              id: d.id as string,
              type: d.type as string,
              extractionStatus: d.extraction_status as string | null,
              extractedAt: d.extracted_at as Date | null,
              answers: d.answers as Record<string, { s: string; r?: string; p?: number }> | null,
              readAt: d.read_at as Date | null,
              readByCurrentReader: versionAtLeast((d.reader_version ?? d.extractor_version) as string | null, rereadSinceFor(d.type as string)),
            },
            answersKeptSince,
          ),
        ),
        failures: failures.map((f) => ({
          tableName: f.table_name as string,
          fieldName: f.field_name as string,
          ruleId: f.rule_id as string,
          cause: f.cause as string,
        })),
        answersKeptSince,
      });
      for (const r of rows) {
        tally[r.cause] = (tally[r.cause] ?? 0) + 1;
        console.log(`${result.slug}\t${r.fieldKey}\t${r.cause}\t${r.anotherSiteShows ? 'other-site' : '-'}\t${JSON.stringify(r.proof)}`);
      }
      if (apply) await store(client, ipo.id as string, rows);
    }

    // A completed read since answers are kept, with none stored, means the save path failed for it.
    const unsaved = since
      ? (await client.query(
          `SELECT i.slug, d.type::text AS type, d.id FROM documents d JOIN ipos i ON i.id = d.ipo_id
             LEFT JOIN document_field_states s ON s.document_id = d.id
            WHERE d.is_active AND d.extraction_status = 'COMPLETED' AND d.extracted_at >= $1 AND s.document_id IS NULL
            ORDER BY i.slug`,
          [since],
        )).rows
      : [];
    console.log(`UNSAVED_READS count=${unsaved.length}`);
    for (const u of unsaved) console.log(`UNSAVED_READ ${u.slug} ${u.type} ${u.id}`);
    console.log(`SUMMARY ipos=${read} cells=${Object.values(tally).reduce((a, b) => a + b, 0)} ${JSON.stringify(tally)}`);
    await client.query(apply ? 'COMMIT' : 'ROLLBACK');
    return read > 0 ? 0 : 1;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
    await pool.end();
  }
}

main().then((c) => process.exit(c), (e) => { console.error(`FAILED: ${describeError(e)}`); process.exit(1); });
