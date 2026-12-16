/**
 * Repair: backfill `ipos.lead_managers` for every IPO the class in T-503 /
 * #416 hit — a BSE core-API payload that lists a lead manager, and a
 * `bse_payload_lead_manager_count` recorded for it, but `lead_managers` still
 * null/empty because `document-cycle.ts` used to discard the parsed names
 * after computing the count (fixed in `data-persister.ts`'s
 * `recordDiscoveredLeadManagers`, wired in `document-cycle.ts`). This repair
 * closes the gap for rows the fix landed too late to catch on their own next
 * cycle, and for IPOs that have since left the live document-discovery
 * window (CLOSED/LISTED beyond it) and would otherwise never get revisited.
 *
 * Class (all statuses/segments, prod + staging): every `ipos` row with
 * `bse_payload_lead_manager_count IS NOT NULL AND > 0` and
 * `(lead_managers IS NULL OR jsonb_array_length(lead_managers) = 0)`.
 *
 * Re-fetches BSE's core-API row live for each candidate (keyed by the
 * already-known `bse_ipo_no` — never re-resolves identity), applies the SAME
 * `parseBseParties` + `sanitizeLeadManagers` the write path uses, and writes
 * write-once (skips a row whose `lead_managers` was filled by ANYTHING
 * between the query and the write — read-modify-write is not atomic here by
 * design, since the write itself already re-checks emptiness is pointless
 * cheap insurance against a concurrent scraper cycle).
 *
 * Dry-run by default (`npx tsx scripts/repair-lead-managers-from-payload.ts`
 * with the tunnel env exported); `--apply` writes; `--allow-prod` required on
 * top of `--apply` against the `ipodhan` database (openRepairDb refuses
 * otherwise). Ledger written repo-relative to
 * `evidence/2026-09-08-T-503/lead-managers-repair-ledger.json` via
 * `repair-tool.ts`'s `writeLedgerFile`.
 */
import { join } from 'node:path';
import { sanitizeLeadManagers } from '../src/utils/validators.js';
import { parseBseParties } from '../src/services/bse-party-parser.js';
import { recordDiscoveredLeadManagers, type TransactionalIposWriter } from '../src/services/data-persister.js';
import { sql } from 'drizzle-orm';
import { db } from '@ipodhan/shared/db';
import { getRedisClient, IPORepository } from '@ipodhan/shared';
import {
  createNoopRedisClient,
  diffToLedgerEntries,
  guardCacheInvalidation,
  openRepairDb,
  readExpectDbFlag,
  writeLedgerFile,
  type ExecuteLike,
  type RepairLedgerFieldChange,
} from './lib/repair-tool.js';
import { pathToFileURL, fileURLToPath } from 'node:url';

// Importing `db` above already runs `configureUtcTimestampParsing()` at
// module load (packages/shared/src/db/index.ts). Writes route through
// `recordDiscoveredLeadManagers` (data-persister.ts), which needs a
// `Pick<IPORepository, 'invalidateIpoCache'>` (T-513/#419) to clear the
// cache after a durable write — the comment this replaced ("no
// IPORepository/redis needed here") predates that signature change (#434:
// the call below was passing `row.id` positionally into the `ipoRepository`
// param, `rawNames` into `ipoId`, `'BSE'` into `names`, leaving `source`
// undefined — never worked). `ipoRepository` is constructed lazily, same
// discipline as the connection, so importing this file for its pure
// helpers never opens a Redis connection.

const APPLY = process.argv.includes('--apply');
const ALLOW_PROD = process.argv.includes('--allow-prod');
// Repo-relative, not a hardcoded D:/ path (#417 round 2 MINOR): scripts/ ->
// repo root is two levels up.
const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const LEDGER_PATH = join(REPO_ROOT, 'evidence', '2026-09-08-T-503', 'lead-managers-repair-ledger.json');

const BSE_API_BASE = 'https://api.bseindia.com/BseIndiaAPI/api/';
const BSE_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  Origin: 'https://www.bseindia.com',
  Referer: 'https://www.bseindia.com/',
  Accept: 'application/json',
};

// Constructed inside main(), after openRepairDb() gives us dbName and only
// when APPLY actually calls recordDiscoveredLeadManagers — never on a
// pure-helper import. #715 class sweep (require-cache-invalidation-guard.mjs):
// getRedisClient() must be gated by guardCacheInvalidation, same as every
// other repair tool below repair-tool.ts, or an unguarded call can
// invalidate THIS box's own loopback Redis instead of the target slot's.
let _ipoRepository: IPORepository | undefined;
let _redisClient: ReturnType<typeof getRedisClient> | undefined;
function getIpoRepository(dbName: string): IPORepository {
  if (!_ipoRepository) {
    const guard = guardCacheInvalidation({
      dbName,
      toolName: 'repair-lead-managers-from-payload',
      keys: ['ipo:detail:*', 'ipo:list:*', 'ipo:search:*'],
    });
    _redisClient = guard.blocked
      ? (createNoopRedisClient() as unknown as ReturnType<typeof getRedisClient>)
      : getRedisClient();
    _ipoRepository = new IPORepository(db, _redisClient);
  }
  return _ipoRepository;
}

// `db` (the shared drizzle handle, DATABASE_URL, the only connection setting the server env files carry) already implements ExecuteLike's `.execute(sql\`...\`)` natively —
// no raw-SQL forwarder needed for the guard.
const repairDbGuard: ExecuteLike = db;

/**
 * #457: the two rows `recordDiscoveredLeadManagers` writes — the `ipos` row
 * (lead_managers, updated_at) and its `field_sources` provenance row (inserted,
 * or upserted over an existing one) — read as text/json so a restore is exact.
 * Round 3: read INSIDE the write's own transaction, the `before` read under
 * FOR UPDATE, so the ledger's before is the value the write actually replaced.
 */
type Snapshot = { ipo: Record<string, unknown> | null; fs: Record<string, unknown> | null };
async function snapshotLeadManagerRows(q: ExecuteLike, ipoId: string, lock: boolean): Promise<Snapshot> {
  const forUpdate = lock ? sql` for update` : sql``;
  const rows = (r: unknown) => ((r as { rows?: Record<string, unknown>[] }).rows ?? []) as Record<string, unknown>[];
  const ipo = await q.execute(sql`select lead_managers, updated_at::text as updated_at from ipos where id = ${ipoId}${forUpdate}`);
  const fs = await q.execute(sql`
    select id::text as id, source::text as source, confidence, previous_value, previous_source::text as previous_source,
           data_lineage, updated_at::text as updated_at, updated_by
      from field_sources
     where ipo_id = ${ipoId} and table_name = 'ipos' and row_key = '' and field_name = 'leadManagers'${forUpdate}`);
  return { ipo: rows(ipo)[0] ?? null, fs: rows(fs)[0] ?? null };
}

/**
 * Wraps the shared drizzle handle so `recordDiscoveredLeadManagers`'s own
 * transaction takes the before-snapshot (locked) first and the after-snapshot
 * last — both on the write's connection, inside the write's transaction.
 */
export function snapshottingWriter(
  base: TransactionalIposWriter,
  ipoId: string,
  sink: { before?: Snapshot; after?: Snapshot }
): TransactionalIposWriter {
  return {
    update: base.update.bind(base),
    select: base.select.bind(base),
    insert: base.insert.bind(base),
    execute: base.execute.bind(base),
    transaction: <T>(fn: (tx: TransactionalIposWriter) => Promise<T>) =>
      base.transaction(async (tx) => {
        sink.before = await snapshotLeadManagerRows(tx as unknown as ExecuteLike, ipoId, true);
        const out = await fn(tx);
        sink.after = await snapshotLeadManagerRows(tx as unknown as ExecuteLike, ipoId, false);
        return out;
      }),
  };
}

export function leadManagerLedgerEntries(
  ipoId: string,
  before: { ipo: Record<string, unknown> | null; fs: Record<string, unknown> | null },
  after: { ipo: Record<string, unknown> | null; fs: Record<string, unknown> | null }
): RepairLedgerFieldChange[] {
  const out: RepairLedgerFieldChange[] = [];
  if (before.ipo && after.ipo) out.push(...diffToLedgerEntries('ipos', ipoId, before.ipo, after.ipo));
  if (after.fs) {
    const id = String(after.fs.id);
    if (!before.fs) out.push({ table: 'field_sources', rowKey: id, field: '(row)', before: null, after: after.fs });
    else out.push(...diffToLedgerEntries('field_sources', id, before.fs, after.fs));
  }
  return out;
}

/**
 * Re-fetch one BSE payload. Never throws: a network error, a non-OK reply or a body that is not
 * JSON is logged with its cause and returns null, so one bad row cannot stop the run before the
 * ledger is written (D review E-fl-lm-brlmcount B3).
 */
export async function fetchBseLeadManagers(
  ipoNo: number,
  fetchImpl: typeof fetch = fetch
): Promise<string[] | null> {
  const url = `${BSE_API_BASE}GetMkt_ISSUE_BBS_IPO/w?IPO_NO=${ipoNo}`;
  try {
    const res = await fetchImpl(url, { headers: BSE_HEADERS });
    if (!res.ok) {
      console.log(`  BSE fetch failed for IPO_NO=${ipoNo}: HTTP ${res.status}`);
      return null;
    }
    const body = (await res.json()) as { IPONO_0?: Array<Record<string, unknown>> };
    const row = body.IPONO_0?.[0];
    if (!row) {
      console.log(`  BSE payload for IPO_NO=${ipoNo} has no IPONO_0 row`);
      return null;
    }
    return parseBseParties(row as never).leadManagers;
  } catch (error) {
    console.log(`  BSE fetch failed for IPO_NO=${ipoNo}: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

async function main() {
  console.log('='.repeat(80));
  console.log(`LEAD MANAGERS FROM BSE PAYLOAD REPAIR (T-503 / #416) - ${APPLY ? 'APPLY' : 'DRY-RUN'}`);
  console.log('='.repeat(80));

  const ledger: unknown[] = [];
  const changes: RepairLedgerFieldChange[] = [];

  const expectDb = readExpectDbFlag(process.argv);
  if (APPLY && !expectDb) {
    console.error('repair-lead-managers-from-payload: --apply needs --expect-db <name>; refusing.');
    process.exit(1);
  }
  const { dbName } = await openRepairDb(repairDbGuard, {
    apply: APPLY,
    allowProd: ALLOW_PROD,
    toolName: 'repair-lead-managers-from-payload',
    expectDb,
  });

  const candidateResult = await db.execute(sql`
    select id, slug, company_name, status, segment, bse_ipo_no, lead_managers, bse_payload_lead_manager_count
      from ipos
     where bse_payload_lead_manager_count is not null
       and bse_payload_lead_manager_count > 0
       and (lead_managers is null or jsonb_array_length(lead_managers) = 0)
     order by company_name`);
  const candidates = { rows: ((candidateResult as { rows?: Record<string, unknown>[] }).rows ?? []) as Array<Record<string, any>> };

  console.log(`DB=${dbName}. ${candidates.rows.length} candidate row(s) (class: BSE payload lists lead managers not stored).`);

  let wouldWrite = 0;
  let written = 0;
  let skippedNoIpoNo = 0;
  let skippedFetchFailed = 0;
  let skippedSanitizedEmpty = 0;
  let failedWrites = 0;

  for (const row of candidates.rows) {
    if (row.bse_ipo_no === null || row.bse_ipo_no === undefined) {
      console.log(`  SKIP ${row.slug}: no bse_ipo_no on file, cannot re-fetch the payload`);
      skippedNoIpoNo++;
      continue;
    }

    const rawNames = await fetchBseLeadManagers(Number(row.bse_ipo_no));
    if (rawNames === null) {
      skippedFetchFailed++;
      continue;
    }
    const sanitized = sanitizeLeadManagers(rawNames);
    if (!sanitized || sanitized.length === 0) {
      console.log(`  SKIP ${row.slug}: BSE payload re-fetch sanitized to nothing (raw: ${JSON.stringify(rawNames)})`);
      skippedSanitizedEmpty++;
      continue;
    }

    ledger.push({
      ipoId: row.id,
      slug: row.slug,
      companyName: row.company_name,
      status: row.status,
      segment: row.segment,
      bseIpoNo: row.bse_ipo_no,
      before: row.lead_managers,
      after: sanitized,
      bsePayloadLeadManagerCount: row.bse_payload_lead_manager_count,
    });
    wouldWrite++;
    console.log(`  ${APPLY ? 'UPDATE' : 'would update'}: ${row.slug} lead_managers -> ${JSON.stringify(sanitized)}`);

    if (APPLY) {
      // Sanctioned door: the SAME transactional, write-once, provenance-
      // tracking function the code fix added (data-persister.ts). Its WHERE
      // guard is evaluated by Postgres inside the UPDATE, so a concurrent
      // scraper cycle's write always wins over this repair — no separate
      // pre-read needed here.
      const snap: { before?: Snapshot; after?: Snapshot } = {};
      try {
        const { written: didWrite } = await recordDiscoveredLeadManagers(
          getIpoRepository(dbName),
          row.id as string,
          rawNames,
          'BSE',
          snapshottingWriter(db as unknown as TransactionalIposWriter, row.id as string, snap)
        );
        if (didWrite) {
          written++;
          changes.push(...leadManagerLedgerEntries(row.id as string, snap.before!, snap.after!));
        } else console.log(`    (no-op: ${row.slug}.lead_managers was filled concurrently or held — write-once guard held)`);
      } catch (error) {
        // One failed write must not stop the run before the ledger of the rows already written (D W6).
        failedWrites++;
        console.log(`    WRITE FAILED for ${row.slug}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  console.log('-'.repeat(80));
  console.log(
    `Candidates: ${candidates.rows.length} | would-write/${APPLY ? 'written' : 'would-write'}: ${wouldWrite}${APPLY ? ` (${written} applied)` : ''} | ` +
      `skipped no bse_ipo_no: ${skippedNoIpoNo} | skipped fetch failed: ${skippedFetchFailed} | skipped sanitized empty: ${skippedSanitizedEmpty} | write failed: ${failedWrites}`
  );

  writeLedgerFile(LEDGER_PATH, {
    tool: 'repair-lead-managers-from-payload',
    mode: APPLY ? 'apply' : 'dry-run',
    generatedAt: new Date().toISOString(),
    // applied: only rows the write-once guard let through, every changed column of both rows.
    // dry run: the planned lead_managers value per candidate.
    changes: APPLY
      ? changes
      : (ledger as Array<{ ipoId: string; before: unknown; after: unknown }>).map((r) => ({
          table: 'ipos',
          rowKey: r.ipoId,
          field: 'lead_managers',
          before: r.before,
          after: r.after,
        })),
    dbName,
    ledger,
  });
  console.log(`Ledger written: ${LEDGER_PATH}`);
  if (failedWrites > 0) {
    console.error(`${failedWrites} write(s) failed; exiting 1 (the ledger above lists the rows that were written).`);
    process.exitCode = 1;
  }

  // Tier A review, round 2: close the real Redis connection (when one was
  // opened) so the process exits instead of hanging on an open socket.
  // `createNoopRedisClient()`'s object has no `disconnect` — this only ever
  // fires on the real, guard-approved client.
  if (_redisClient && typeof (_redisClient as { disconnect?: () => void }).disconnect === 'function') {
    (_redisClient as { disconnect: () => void }).disconnect();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  // The shared db pool keeps the event loop alive; exit explicitly once main() has finished.
  main()
    .then(() => process.exit(process.exitCode ?? 0))
    .catch((error) => {
      console.error(error);
      process.exit(1);
    });
}
