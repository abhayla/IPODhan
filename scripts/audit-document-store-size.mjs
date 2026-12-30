#!/usr/bin/env node
/**
 * Size of a slot's offer-document store: total, limit, free disk, size by IPO, by document type and by age,
 * and why the purge is not removing each IPO's folder. READ-ONLY: it lists and stats files and runs one
 * SELECT inside a READ ONLY transaction. It never writes or deletes (row E-document-store-full).
 * Usage: RELEASE=<served release> STORE_DIR=<dir> [DATABASE_URL=...] node scripts/audit-document-store-size.mjs
 */
import { readdirSync, statSync, statfsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_MS = 86_400_000;
const AGE_BUCKETS = [[7, '0-7 days'], [30, '8-30 days'], [90, '31-90 days'], [Infinity, 'over 90 days']];

/** Every file under `dir`, grouped by its top-level folder ('' for a file directly in the store). */
export function walkStore(dir) {
  const folders = new Map();
  const errors = [];
  const walk = (path, top) => {
    let entries;
    try {
      entries = readdirSync(path, { withFileTypes: true });
    } catch (err) {
      errors.push(`${err.code ?? err.message} ${path}`);
      return;
    }
    for (const entry of entries) {
      const full = join(path, entry.name);
      if (entry.isDirectory()) walk(full, top || entry.name);
      else if (entry.isFile()) {
        try {
          const s = statSync(full);
          if (!folders.has(top)) folders.set(top, []);
          folders.get(top).push({ name: entry.name, bytes: s.size, mtime: s.mtimeMs });
        } catch (err) {
          errors.push(`${err.code ?? err.message} ${full}`);
        }
      }
    }
  };
  walk(dir, '');
  return { folders, errors };
}

export function summarise(folders, now) {
  const byType = new Map();
  const byAge = new Map(AGE_BUCKETS.map(([, label]) => [label, { files: 0, bytes: 0 }]));
  const perFolder = [];
  let bytes = 0;
  let files = 0;
  for (const [name, list] of folders) {
    let folderBytes = 0;
    for (const f of list) {
      folderBytes += f.bytes;
      const type = f.name.includes('.tmp-') ? 'leftover .tmp' : f.name.replace(/-[0-9a-f]{8}\.pdf$/i, '').slice(0, 40);
      const t = byType.get(type) ?? { files: 0, bytes: 0 };
      t.files++;
      t.bytes += f.bytes;
      byType.set(type, t);
      const age = byAge.get(AGE_BUCKETS.find(([max]) => (now - f.mtime) / DAY_MS <= max)[1]);
      age.files++;
      age.bytes += f.bytes;
    }
    bytes += folderBytes;
    files += list.length;
    const times = list.map((f) => f.mtime);
    perFolder.push({ name, files: list.length, bytes: folderBytes, oldest: Math.min(...times), newest: Math.max(...times) });
  }
  perFolder.sort((a, b) => b.bytes - a.bytes);
  return { bytes, files, perFolder, byType, byAge };
}

const sha8 = (name) => /-([0-9a-f]{8})\.pdf$/i.exec(name)?.[1]?.toLowerCase() ?? null;

/** Copies of the same bytes, files with no document row, and what the last 7 days of files are. */
export function classifyFiles(folders, docs, now) {
  const rows = new Map();
  for (const d of docs) {
    if (!d.sha256) continue;
    const key = `${d.ipo_id}/${d.sha256.slice(0, 8)}`;
    const at = new Date(d.created_at).getTime();
    rows.set(key, Math.min(rows.get(key) ?? Infinity, at));
  }
  const tally = () => ({ files: 0, bytes: 0 });
  const out = { extraCopies: tally(), noRow: tally(), recentNewDocument: tally(), recentOlderDocument: tally(), recentNoRow: tally() };
  const add = (t, f) => { t.files++; t.bytes += f.bytes; };
  const seen = new Set();
  for (const [folder, list] of folders) {
    for (const f of list) {
      const sha = sha8(f.name);
      const copy = sha ? `${sha}/${f.bytes}` : null;
      if (copy && seen.has(copy)) add(out.extraCopies, f);
      if (copy) seen.add(copy);
      const created = sha ? rows.get(`${folder}/${sha}`) : undefined;
      if (created === undefined) add(out.noRow, f);
      if (now - f.mtime > 7 * DAY_MS) continue;
      if (created === undefined) add(out.recentNoRow, f);
      else add(now - created <= 7 * DAY_MS ? out.recentNewDocument : out.recentOlderDocument, f);
    }
  }
  return out;
}

/** Final filings of current IPOs that were read once and are no longer on disk (a re-read downloads them again). */
export function missingCurrentFinals(folders, docs, ipoRows, now) {
  const current = new Set(
    ipoRows
      .filter((r) => ['OPEN', 'UPCOMING'].includes(String(r.status).toUpperCase()) ||
        (r.close_date && now - Date.parse(r.close_date) <= 7 * DAY_MS && now >= Date.parse(r.close_date)))
      .map((r) => String(r.id))
  );
  return docs.filter((d) => current.has(String(d.ipo_id)) && d.sha256 && d.extraction_status === 'COMPLETED' &&
    ['RHP', 'PROSPECTUS'].includes(d.type) &&
    !(folders.get(String(d.ipo_id)) ?? []).some((f) => sha8(f.name) === d.sha256.slice(0, 8)));
}

/** Plain reason an IPO's folder is still here, from the same inputs and decision the purge uses. */
export function keptBecause(row, decide, opts) {
  if (!row) return 'no IPO row (orphan folder, the purge never visits it)';
  if (row.purge_eligible !== true) return 'not an IPO or hidden (the purge never visits it)';
  const decision = decide(
    {
      closeDate: row.close_date ?? null,
      openDate: row.open_date ?? null,
      postponedDay: row.postponed_day ?? null,
      status: row.status ?? null,
      withdrawn: String(row.status).toUpperCase() === 'WITHDRAWN',
      unreadCount: Number(row.unread_count),
      textlessCount: Number(row.textless_count),
      latestExtractedAt: row.latest_extracted_at ?? null,
      documentCount: Number(row.document_count),
      unextractedCount: Number(row.unextracted_count),
    },
    opts
  );
  return decision.purge ? `purge due (${decision.reason})` : decision.reason;
}

/** D292 dry run: what the purge will remove, by its own decision (`closed-ipo-removal.ts` of this checkout). */
export function dryRunRemoval(perFolder, byId, verdict, todayIst) {
  const remove = [];
  const kept = [];
  for (const f of perFolder) {
    const row = byId.get(f.name);
    if (!row || row.purge_eligible !== true) {
      kept.push({ ...f, row, why: row ? 'not an IPO or hidden' : 'no IPO row' });
      continue;
    }
    const why = verdict({ closeDate: row.close_date, openDate: row.open_date, status: row.status, postponedDay: row.postponed_day, todayIst });
    (why === 'remove' ? remove : kept).push({ ...f, row, why });
  }
  return { remove, kept };
}

const sqlFor = (tradedDaySql) => `
  SELECT i.listing_date::text AS listing_date, ${tradedDaySql} AS traded_day,
         concat_ws(' ',
           (SELECT 'daily_rows=' || count(*) || ' with_close=' || count(c.close_price) FROM listing_daily_closes c WHERE c.ipo_id = i.id),
           (SELECT 'price=' || coalesce(p.listing_price::text, '-') || ' row_source=' || coalesce(p.data_source::text, '-') ||
                   ' quote_nse=' || coalesce(p.current_price_nse_as_of::date::text, '-') || ' quote_bse=' || coalesce(p.current_price_bse_as_of::date::text, '-')
              FROM listing_performance p WHERE p.ipo_id = i.id),
           (SELECT 'price_field_source=' || f.source::text FROM field_sources f WHERE f.ipo_id = i.id
               AND f.table_name = 'listing_performance' AND f.row_key = '' AND f.field_name = 'listingPrice'),
           'isin=' || (coalesce(i.isin, '') <> '')::text, 'bse_code=' || (coalesce(i.bse_scrip_code, '') <> '')::text,
           'postponed=' || (i.postponed_at IS NOT NULL)::text) AS proof_detail,
         i.id, i.company_name, i.status::text AS status, i.close_date::text AS close_date, i.open_date::text AS open_date,
         (i.postponed_at + interval '330 minutes')::date::text AS postponed_day,
         (i.offering_type = 'IPO' AND i.hidden_at IS NULL) AS purge_eligible,
         (SELECT count(*) FROM document_fetch_state s WHERE s.ipo_id = i.id
             AND s.state::text NOT IN ('EXTRACTED', 'NOT_APPLICABLE'))::int AS unread_count,
         (SELECT count(*) FROM documents d WHERE d.ipo_id = i.id AND d.extraction_status::text = 'COMPLETED'
             AND NOT EXISTS (SELECT 1 FROM document_pages p WHERE p.document_id = d.id))::int AS textless_count,
         (SELECT max(d.extracted_at) FROM documents d WHERE d.ipo_id = i.id) AS latest_extracted_at,
         (SELECT count(*) FROM documents d WHERE d.ipo_id = i.id)::int AS document_count,
         (SELECT count(*) FROM documents d WHERE d.ipo_id = i.id AND d.extracted_at IS NULL)::int AS unextracted_count,
         (SELECT string_agg(x.k, ', ') FROM (SELECT d.type::text || ':' || d.extraction_status::text || ' x' || count(*) AS k
             FROM documents d WHERE d.ipo_id = i.id AND d.extracted_at IS NULL
             GROUP BY d.type, d.extraction_status ORDER BY 1) x) AS never_extracted,
         (SELECT string_agg(x.k, ', ') FROM (SELECT d.type::text || ' x' || count(*) AS k FROM documents d
             WHERE d.ipo_id = i.id AND d.extraction_status::text = 'COMPLETED'
               AND NOT EXISTS (SELECT 1 FROM document_pages p WHERE p.document_id = d.id)
             GROUP BY d.type ORDER BY 1) x) AS textless
    FROM ipos i WHERE i.id = ANY($1::uuid[])`;

/** Exchange trading seen on or after the listing date, and after any postponement. */
export function hasTradeProof(row) {
  return Boolean(row.traded_day && row.listing_date && row.traded_day >= row.listing_date &&
    (!row.postponed_day || row.traded_day > row.postponed_day));
}

const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;
const istDay = (ms) => new Date(ms + 5.5 * 3600_000).toISOString().slice(0, 10);

async function main() {
  const { STORE_DIR: storeDir, RELEASE: release, DATABASE_URL: url } = process.env;
  if (!storeDir || !release) throw new Error('STORE_DIR and RELEASE are required');
  const now = Date.now();
  const limit = (Number(process.env.PROSPECTUS_STORE_MAX_GB) > 0 ? Number(process.env.PROSPECTUS_STORE_MAX_GB) : 5) * 1024 ** 3;
  const { folders, errors } = walkStore(storeDir);
  const s = summarise(folders, now);
  console.log(`measured_at=${new Date(now).toISOString()} store=${storeDir}`);
  console.log(`limit_set_on_server=${process.env.PROSPECTUS_STORE_MAX_GB ? 'yes' : 'no (code default)'}`);
  console.log(`held_bytes=${s.bytes} limit_bytes=${limit} used=${((s.bytes / limit) * 100).toFixed(2)}% files=${s.files} folders=${s.perFolder.length}`);
  try {
    const d = statfsSync(storeDir);
    console.log(`disk_total=${mb(d.blocks * d.bsize)} disk_free=${mb(d.bavail * d.bsize)}`);
  } catch (err) {
    console.log(`disk: UNMEASURED ${err.message}`);
  }
  for (const e of errors.slice(0, 5)) console.log(`UNREAD ${e}`);
  for (const [type, v] of [...s.byType].sort((a, b) => b[1].bytes - a[1].bytes)) console.log(`type ${type}: ${v.files} files ${mb(v.bytes)}`);
  for (const [age, v] of s.byAge) console.log(`age ${age}: ${v.files} files ${mb(v.bytes)}`);

  if (!url) return console.log('REASONS UNMEASURED: no DATABASE_URL');
  const { decideIpoPurge } = await (await import(pathToFileURL(createRequire(join(release, 'scraper/package.json')).resolve('tsx/esm/api')).href))
    .tsImport(pathToFileURL(join(release, 'scraper/src/services/document-store.ts')).href, import.meta.url);
  // The release's copy, so `pg` resolves from the release: this checkout has no node_modules.
  const { createUtcPool, installUtcTimestampParsing } = await import(pathToFileURL(join(release, 'scripts/lib/pg-utc.mjs')).href);
  installUtcTimestampParsing();
  const tsx = await import(pathToFileURL(createRequire(join(release, 'scraper/package.json')).resolve('tsx/esm/api')).href);
  const rule = await tsx.tsImport(new URL('../scraper/src/services/closed-ipo-removal.ts', import.meta.url).href, import.meta.url);
  const pool = createUtcPool({ connectionString: url, max: 1 });
  const client = await pool.connect();
  let rows;
  let docs;
  let currentRows;
  try {
    await client.query('BEGIN READ ONLY');
    rows = (await client.query(sqlFor(rule.TRADED_DAY_SQL), [s.perFolder.map((f) => f.name).filter((n) => UUID.test(n))])).rows;
    currentRows = (await client.query(
      `SELECT id, status::text AS status, close_date::text AS close_date FROM ipos
        WHERE offering_type = 'IPO' AND (status::text IN ('OPEN', 'UPCOMING') OR close_date >= current_date - 7)`
    )).rows;
    docs = (await client.query(
      `SELECT ipo_id::text AS ipo_id, type::text AS type, sha256, created_at, extraction_status, file_size::float8 AS file_size
         FROM documents WHERE ipo_id = ANY($1::uuid[])`,
      [[...new Set([...rows, ...currentRows].map((r) => String(r.id)))]]
    )).rows;
    await client.query('ROLLBACK');
  } finally {
    client.release();
    await pool.end();
  }
  const byId = new Map(rows.map((r) => [String(r.id), r]));
  const env = process.env;
  const opts = {
    retentionDays: Number(env.PROSPECTUS_RETENTION_DAYS) || 7,
    maxRetentionDays: Number(env.PROSPECTUS_MAX_RETENTION_DAYS) || 30,
    now: new Date(now),
  };
  const reasons = new Map();
  const lines = s.perFolder.map((f) => {
    const row = byId.get(f.name);
    const why = keptBecause(row, decideIpoPurge, opts);
    const r = reasons.get(why) ?? { folders: 0, bytes: 0 };
    r.folders++;
    r.bytes += f.bytes;
    reasons.set(why, r);
    return `ipo ${mb(f.bytes)} files=${f.files} stored=${istDay(f.oldest)}..${istDay(f.newest)} status=${row?.status ?? '-'} close=${row?.close_date ?? '-'} kept=${why} ` +
      `never_extracted=[${row?.never_extracted ?? ''}] textless=[${row?.textless ?? ''}] ${row?.company_name ?? f.name}`;
  });
  for (const [name, v] of Object.entries(classifyFiles(folders, docs, now))) console.log(`class ${name}: ${v.files} files ${mb(v.bytes)}`);
  const missing = missingCurrentFinals(folders, docs, currentRows, now);
  console.log(`current_finals_not_on_disk: ${missing.length} files ${mb(missing.reduce((n, d) => n + (d.file_size ?? 0), 0))} current_ipos=${currentRows.length}`);
  console.log('(a pending re-read is not evaluated here: such an IPO can read "purge due")');
  for (const [why, v] of [...reasons].sort((a, b) => b[1].bytes - a[1].bytes)) console.log(`reason ${why}: ${v.folders} IPOs ${mb(v.bytes)}`);
  for (const line of lines) console.log(line);

  const todayIst = istDay(now);
  const plan = dryRunRemoval(s.perFolder, byId, rule.closedRemovalVerdict, todayIst);
  const sum = (list, key) => list.reduce((n, f) => n + f[key], 0);
  console.log(`DRY RUN D292 (nothing deleted), IST day ${todayIst}, removes closed before ${rule.oneMonthBefore(todayIst)}`);
  for (const f of plan.remove) console.log(`would_remove ${mb(f.bytes)} files=${f.files} close=${f.row.close_date} status=${f.row.status} ${f.row.company_name}`);
  for (const f of plan.kept) if (f.why !== 'within_month') console.log(`kept ${f.why}: ${mb(f.bytes)} files=${f.files} close=${f.row?.close_date ?? '-'} ${f.row?.company_name ?? f.name}`);
  const proven = plan.remove.filter((f) => hasTradeProof(f.row));
  const unproven = plan.remove.filter((f) => !hasTradeProof(f.row));
  for (const f of unproven) console.log(`no_proof ${mb(f.bytes)} listing=${f.row.listing_date ?? '-'} traded=${f.row.traded_day ?? '-'} ${f.row.proof_detail} ${f.row.company_name}`);
  console.log(`proof_total proven=${proven.length} ${mb(sum(proven, 'bytes'))}; unproven=${unproven.length} ${mb(sum(unproven, 'bytes'))}`);
  console.log(`would_remove_total ipos=${plan.remove.length} files=${sum(plan.remove, 'files')} ${mb(sum(plan.remove, 'bytes'))}; store before ${mb(s.bytes)} after ${mb(s.bytes - sum(plan.remove, 'bytes'))}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(`audit-document-store-size: could not run: ${err?.message ?? err}`);
    process.exit(2);
  });
}
