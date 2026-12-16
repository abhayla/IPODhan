/**
 * E1688b repair (REPAIR; root fix = PR 1805 / E1688, already merged): reopen LISTED document rows that an
 * all-sources outage stamped `attempted_at_stage = LISTED` BEFORE the fix, so the live path (which now bounds outage
 * retries to OUTAGE_MAX_ATTEMPTS visits) can visit them again.
 *
 * STEP 1 (this build): DRY RUN ONLY. `--apply` is refused in code until the per-slot counts are recorded on the
 * tracker row and a separate change (own diff review) enables the write. Reads only; writes nothing.
 *
 * The decision lives in src/services/outage-stamp-decision.ts (shared pure function; the rule uses the runner's own
 * resolveFinalOutcome). `--served-since <ISO>` is REQUIRED: the moment this slot first served PR 1805 (commit 0477bf3),
 * read from the deploy-linux run for that sha. Rows whose last attempt is at or after it were written by the fixed
 * code and are never selected. A cutoff in the future, or later than the earliest outage_visit marker on the slot, is refused.
 *
 * Usage (from scraper/):
 *   npx tsx scripts/repair-outage-stamped-listed-rows.ts --expect-db ipodhan_staging --served-since 2026-12-16T07:00:00Z
 */
import '../../scripts/lib/alias-preflight-auto.mjs';
import { db } from '@ipodhan/shared';
import { sql } from 'drizzle-orm';
import { pathToFileURL } from 'node:url';
import { CANDIDATE_IPOS_SQL } from '../src/services/document-cycle';
import { isDiscoveryCandidate } from '../src/services/document-state-machine';
import { decideOutageStamp, hasOutageVisitMarker, type OutageStampRow } from '../src/services/outage-stamp-decision';
import { openRepairDb, queryCurrentDatabase, type ExecuteLike } from './lib/repair-tool';

const TOOL = 'repair-outage-stamped-listed-rows';

export interface Cli {
  apply: boolean;
  allowProd: boolean;
  expectDb: string | null;
  servedSince: string | null;
  /** E1688b W8: print the raw stored last_attempt of the first N rows per verdict, so real fixtures can be captured. 0 = off. */
  printRungs: number;
}

function valueAfter(argv: readonly string[], flag: string): string | null {
  const at = argv.indexOf(flag);
  return at >= 0 && argv[at + 1] && !argv[at + 1].startsWith('--') ? argv[at + 1] : null;
}

export function parseArgs(argv: readonly string[]): Cli {
  return {
    apply: argv.includes('--apply'),
    allowProd: argv.includes('--allow-prod'),
    expectDb: valueAfter(argv, '--expect-db'),
    servedSince: valueAfter(argv, '--served-since'),
    printRungs: Math.min(10, Math.max(0, parseInt(valueAfter(argv, '--print-rungs') ?? '0', 10) || 0)),
  };
}

/** Pure: refuse a missing, unreadable or future cutoff, or one later than the earliest marker row on the slot. */
export function validateCutoff(
  raw: string | null,
  now: Date,
  earliestMarkerAttemptAt: Date | null
): { ok: true; cutoff: Date } | { ok: false; error: string } {
  if (!raw) return { ok: false, error: '--served-since <ISO time> is required (when this slot first served PR 1805)' };
  const cutoff = new Date(raw);
  if (Number.isNaN(cutoff.getTime())) return { ok: false, error: `--served-since "${raw}" is not a readable time` };
  if (cutoff.getTime() > now.getTime()) return { ok: false, error: `--served-since ${cutoff.toISOString()} is in the future` };
  if (earliestMarkerAttemptAt && cutoff.getTime() > earliestMarkerAttemptAt.getTime()) {
    return {
      ok: false,
      error: `--served-since ${cutoff.toISOString()} is later than the earliest outage_visit marker on this slot (${earliestMarkerAttemptAt.toISOString()}): the fixed code was already running`,
    };
  }
  return { ok: true, cutoff };
}

function rowsOf(result: unknown): Record<string, unknown>[] {
  return ((result as { rows?: Record<string, unknown>[] }).rows ?? []) as Record<string, unknown>[];
}

async function main(): Promise<void> {
  const cli = parseArgs(process.argv.slice(2));
  if (cli.apply) {
    console.error(`${TOOL}: --apply is disabled in this build (E1688b step 1, dry run only). Record the per-slot counts on the tracker row first.`);
    process.exit(1);
  }
  if (!cli.expectDb) {
    console.error(`${TOOL}: --expect-db <name> is required on every run; refusing to guess the target database.`);
    process.exit(1);
  }
  const actual = await queryCurrentDatabase(db as ExecuteLike);
  if (actual.toLowerCase() !== cli.expectDb.toLowerCase()) {
    console.error(`${TOOL}: --expect-db said "${cli.expectDb}" but this pool is connected to "${actual}" — refusing.`);
    process.exit(1);
  }
  await openRepairDb(db as ExecuteLike, { apply: false, allowProd: cli.allowProd, toolName: TOOL });

  const stateRows = rowsOf(
    await (db as any).execute(sql`
      SELECT r.id, r.ipo_id, r.doc_type::text AS doc_type, r.state::text AS state, r.attempted_at_stage,
             r.last_attempt, r.last_attempt_at, i.status::text AS ipo_status, i.slug,
             EXISTS (SELECT 1 FROM documents d WHERE d.ipo_id = r.ipo_id AND d.type::text = r.doc_type::text) AS has_document
        FROM document_fetch_state r
        JOIN ipos i ON i.id = r.ipo_id
       WHERE r.state::text = 'BLOCKED_ALL' OR r.last_attempt::text LIKE '%outage_visit[%'
    `)
  );
  const markerTimes = stateRows
    .filter((r) => hasOutageVisitMarker(r.last_attempt) && r.last_attempt_at)
    .map((r) => new Date(r.last_attempt_at as string | Date));
  const earliestMarker = markerTimes.length ? new Date(Math.min(...markerTimes.map((d) => d.getTime()))) : null;
  const now = new Date();
  const checked = validateCutoff(cli.servedSince, now, earliestMarker);
  if (!checked.ok) {
    console.error(`${TOOL}: ${(checked as { error: string }).error}`);
    process.exit(1);
  }
  const cutoff = (checked as { cutoff: Date }).cutoff;

  const candidateRows = rowsOf(await (db as any).execute(sql.raw(CANDIDATE_IPOS_SQL)));
  const candidateIds = new Set<string>();
  for (const r of candidateRows) {
    const status = String(r.status ?? '').toUpperCase();
    const ok =
      status === 'WITHDRAWN' ||
      status === 'POSTPONED' ||
      isDiscoveryCandidate({
        status: r.status as string | null,
        listingDate: (r.listing_date as Date | null) ?? null,
        neverSettled: r.never_settled === true,
        bseIpoNo: r.bse_ipo_no === null || r.bse_ipo_no === undefined ? null : Number(r.bse_ipo_no),
        symbol: (r.symbol as string | null) ?? null,
        now,
      });
    if (ok) candidateIds.add(String(r.id));
  }

  const tally = new Map<string, number>();
  const cleared: string[] = [];
  const rungSamples = new Map<string, string[]>();
  for (const r of stateRows) {
    const row: OutageStampRow = {
      docType: String(r.doc_type),
      state: String(r.state),
      attemptedAtStage: (r.attempted_at_stage as string | null) ?? null,
      lastAttempt: r.last_attempt,
      lastAttemptAt: r.last_attempt_at ? new Date(r.last_attempt_at as string | Date) : null,
      ipoStatus: (r.ipo_status as string | null) ?? null,
      isCandidate: candidateIds.has(String(r.ipo_id)),
      hasCompletedDocument: r.has_document === true,
    };
    const d = decideOutageStamp(row, { servedSince: cutoff, now });
    const key = d.clear ? 'WOULD_CLEAR' : `HELD ${d.reason}`;
    tally.set(key, (tally.get(key) ?? 0) + 1);
    if (cli.printRungs > 0) {
      const seen = rungSamples.get(key) ?? [];
      if (seen.length < cli.printRungs) { seen.push(`${String(r.slug)} ${row.docType} attempted_at_stage=${row.attemptedAtStage} state=${row.state} last_attempt=${JSON.stringify(r.last_attempt).slice(0, 1500)}`); rungSamples.set(key, seen); }
    }
    if (d.clear) cleared.push(`${String(r.slug)} ${row.docType} last_attempt_at=${row.lastAttemptAt?.toISOString()}`);
  }
  console.log(`${TOOL}: DRY RUN on ${actual}; served-since ${cutoff.toISOString()}; ${stateRows.length} BLOCKED_ALL or marker rows read, ${candidateIds.size} candidate IPOs.`);
  console.log(`${TOOL}: earliest outage_visit marker on this slot: ${earliestMarker ? earliestMarker.toISOString() : 'none'}`);
  for (const [k, n] of [...tally.entries()].sort()) console.log(`  ${k}: ${n}`);
  console.log(`${TOOL}: WOULD_CLEAR rows (${cleared.length}):`);
  for (const line of cleared.slice(0, 200)) console.log(`  ${line}`);
  for (const [k, lines] of [...rungSamples.entries()].sort()) {
    console.log(`${TOOL}: stored last_attempt samples for ${k} (${lines.length}):`);
    for (const line of lines) console.log(`  ${line}`);
  }
  console.log(`${TOOL}: nothing was written.`);
}

const isMain = import.meta.url === pathToFileURL(process.argv[1] ?? '').href;
if (isMain) {
  main()
    .then(() => process.exit(0))
    .catch((e) => {
      const cause = (e as { cause?: { message?: string; code?: string } })?.cause;
      console.error(`${TOOL}: ${e?.message ?? e}${cause ? ` (cause: ${cause.message ?? ''} ${cause.code ?? ''})` : ''}`);
      process.exit(1);
    });
}
