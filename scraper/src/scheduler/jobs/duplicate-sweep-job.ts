/**
 * Duplicate IPO sweep JOB (P2-2b, round-4 review, T-293).
 *
 * The create-time check in `upsertIPO` (exact-normalized-name -> compact ->
 * Levenshtein-typo, see `data-persister.ts`) prevents MOST duplicate creates,
 * but it is not a guarantee across every insert path (backfill scripts,
 * migrations, a future bug). This job is the POST-INSERT convergence sweep:
 * it re-runs the SAME two-tier clustering `scripts/merge-duplicate-ipos.ts`
 * uses (exact key UNION Levenshtein-typo, see `buildDuplicateKeyGroups`) on
 * every cycle, so a pair that slips through still converges instead of
 * living in prod forever.
 *
 * DRY-RUN ONLY (report/log only, mirrors `stage-reconciler-job.ts`'s
 * convention): it computes + logs the duplicate-cluster plan and never
 * writes. #1003: the `dryRun: false` apply branch this file used to carry
 * merged pairs with raw SQL, ungated (no `checkMergeEligibility`, no
 * `ipo_merge_log` row) — it is removed; `opts.dryRun === false` is refused.
 * A discovered cluster is merged through `IPORepository.mergeDuplicateInto`.
 */
import { db } from '@ipodhan/shared/db';
import { ipos } from '@ipodhan/shared/db/schema';
import { and, eq, sql } from 'drizzle-orm';
import logger from '../../utils/logger.js';
import { normalizeCompanyNameForMatching } from '@ipodhan/shared/utils/company-name-normalizer';
import { IPORepository, getRedisClient } from '@ipodhan/shared';
import { scraperWriteBlocked, scraperWriteBlockColumns } from '@ipodhan/shared/services/scraper-write-block';
import { notifyOwner } from '../../services/owner-notify.js';
import { loadPlanManifest } from '../../config/field-manifest-loader.js';
import { planIdentityTwins, type TwinRow } from '../../services/identity-twin-plan.js';
import { planTypoTwins, type TypoTwinRow } from '../../services/typo-twin-plan.js';
import { applyTwinPairs, type TwinApplyOutcome, type TwinMergeRepo } from '../../services/identity-twin-apply.js';
import type { SlugDecision } from '../../services/slug-rename-plan.js';
import { runSlugRenames } from '../../services/slug-rename.js';
import { readTwinProof } from '../../services/twin-proof.js';
import { fetchBseScripMaster } from '../../scrapers/bse-scrip-master.js';
import {
  buildDuplicateKeyGroups,
  completeness,
  pickKeeper,
  type Row,
} from '../../../scripts/merge-duplicate-ipos.js';

export interface DuplicateSweepClusterReport {
  key: string;
  size: number;
  keepId: string;
  keepSlug: string;
  deleteIds: string[];
}

export interface DuplicateSweepResult {
  totalIpos: number;
  clusters: number;
  dupClusters: DuplicateSweepClusterReport[];
  applied: boolean;
  /** E-A36g: identity twins (shared CIN/ISIN). Every pair is named, never counted only. */
  twinPairs: { keep: string; drop: string; verdict: string; reason: string }[];
  twinOutcomes: TwinApplyOutcome[];
  twinDigest: string;
  /** E-typo-twin (OD-233): typo twins (misspelt name, no shared CIN or ISIN). Every pair is named. */
  typoTwinPairs: { keep: string; drop: string; verdict: string; reason: string }[];
  typoTwinOutcomes: TwinApplyOutcome[];
  typoTwinDigest: string;
  /** OD-253: every slug that differs from its name's slug, with the action. Named, never counted only. */
  slugRenames: SlugDecision[];
  slugRenamesApplied: string[];
}

async function realChildValue(ipoId: string): Promise<number> {
  let v = 0;
  for (const t of ['gmp_records', 'subscriptions']) {
    try {
      const r: any = await db.execute(sql.raw(`SELECT count(*)::int n FROM ${t} WHERE ipo_id = '${ipoId}'`));
      v += (r.rows ?? r)[0]?.n ?? 0;
    } catch {
      /* table may not exist in this env */
    }
  }
  return v;
}

/**
 * Child rows per IPO (subscriptions, GMP-era rows). Returns null when a table could not be read, so
 * the plan HOLDs every pair instead of guessing (OD-209: a merge never takes data off the page).
 */
async function readChildCounts(ids: string[]): Promise<Map<string, number> | null> {
  const out = new Map<string, number>(ids.map((id) => [id, 0]));
  for (const t of ['gmp_records', 'subscriptions']) {
    try {
      const r: any = await db.execute(sql.raw(`SELECT ipo_id, count(*)::int n FROM ${t} GROUP BY ipo_id`));
      for (const row of r.rows ?? r) if (out.has(row.ipo_id)) out.set(row.ipo_id, (out.get(row.ipo_id) ?? 0) + row.n);
    } catch (e) {
      logger.warn({ table: t, err: e instanceof Error ? e.message : String(e) }, '[identity-twins] child count not read, every pair is held');
      return null;
    }
  }
  return out;
}

/**
 * Run one sweep cycle. The duplicate-cluster plan (name based) is DRY-RUN ONLY: it computes + logs the
 * duplicate-cluster plan and never writes.
 *
 * #1003 (Tier A review of #1001, 2026-09-24): the old `dryRun: false` branch
 * merged pairs with raw SQL — no `checkMergeEligibility` gate (#1001) and no
 * `ipo_merge_log` row (#994), so a merge it made could not be undone and
 * could combine two different offers the gated tool would refuse. Its only
 * caller (`index.ts`) always passed `dryRun: true`, so nothing in production
 * used the removed path; `opts.dryRun === false` now throws rather than
 * silently keep it reachable. To actually merge a discovered cluster, use
 * `IPORepository.mergeDuplicateInto` (the gated path both `--apply` CLIs and
 * this job's plan should route through) — never a raw `DELETE FROM ipos`.
 */
export async function runDuplicateSweepJob(
  opts: {
    dryRun?: boolean;
    applyTwins?: boolean;
    applyTypoTwins?: boolean;
    applySlugRenames?: boolean;
    twinRepo?: TwinMergeRepo;
    /** BSE's scrip master (OD-254(b)); a failed read holds every typo pair. */
    fetchScripMaster?: typeof fetchBseScripMaster;
  } = {}
): Promise<DuplicateSweepResult> {
  if (opts.dryRun === false) {
    throw new Error(
      '[duplicate-sweep-job] dryRun: false is refused (#1003) — the raw-SQL apply path bypassed ' +
        'checkMergeEligibility and wrote no ipo_merge_log row; merge a discovered cluster through ' +
        'IPORepository.mergeDuplicateInto instead.'
    );
  }
  logger.info({ dryRun: true }, '[duplicate-sweep-job] cycle start');

  const all = (await db
    .select({
      id: ipos.id,
      companyName: ipos.companyName,
      slug: ipos.slug,
      issueSize: ipos.issueSize,
      lotSize: ipos.lotSize,
      priceRangeMax: ipos.priceRangeMax,
      registrar: ipos.registrar,
      createdAt: ipos.createdAt,
    })
    .from(ipos)) as Row[];

  const byExactKey = new Map<string, Row[]>();
  for (const r of all) {
    const key = normalizeCompanyNameForMatching(r.companyName);
    if (!key) continue;
    (byExactKey.get(key) ?? byExactKey.set(key, []).get(key)!).push(r);
  }
  const keyGroups = buildDuplicateKeyGroups([...byExactKey.keys()]);
  const clusters = new Map<string, Row[]>();
  for (const [root, keys] of keyGroups) {
    clusters.set(root, keys.flatMap((k) => byExactKey.get(k) ?? []));
  }
  const dupClusterEntries = [...clusters.entries()].filter(([, rs]) => rs.length > 1);

  const dupClusters: DuplicateSweepClusterReport[] = [];
  for (const [key, rs] of dupClusterEntries) {
    const val = new Map<string, number>();
    for (const r of rs) val.set(r.id, await realChildValue(r.id));
    const keep = pickKeeper(rs, val);
    const dups = rs.filter((r) => r.id !== keep.id);
    dupClusters.push({
      key,
      size: rs.length,
      keepId: keep.id,
      keepSlug: keep.slug,
      deleteIds: dups.map((d) => d.id),
    });
    // #1003: this job only ever computes and reports the plan. The apply
    // branch that used to run here (ungated raw-SQL merge) is removed —
    // `opts.dryRun === false` is refused above, before any row is read.
  }

  // E-A36g: identity twins. The plan is computed and logged by name on every sweep, flag on or off,
  // so production logs each pair's verdict every cycle. Only MERGE verdicts are ever applied, and
  // only when `applyTwins` is true (ENABLE_IDENTITY_TWIN_MERGE).
  const twinRows = (await db
    .select({
      id: ipos.id,
      slug: ipos.slug,
      companyName: ipos.companyName,
      cin: ipos.cin,
      isin: ipos.isin,
      status: ipos.status,
      segment: ipos.segment,
      offeringType: ipos.offeringType,
      openDate: ipos.openDate,
      issueSize: ipos.issueSize,
      lotSize: ipos.lotSize,
      priceRangeMax: ipos.priceRangeMax,
      priceRangeMin: ipos.priceRangeMin,
      symbol: ipos.symbol,
      bseScripCode: ipos.bseScripCode,
      closeDate: ipos.closeDate,
      listingDate: ipos.listingDate,
      registrar: ipos.registrar,
      ...scraperWriteBlockColumns(ipos),
      createdAt: ipos.createdAt,
    })
    .from(ipos)).map((r) => ({ ...r, writeBlocked: scraperWriteBlocked(r) })) as unknown as TwinRow[];
  const twinChildren = await readChildCounts(twinRows.map((r) => r.id));
  const twinPlan = planIdentityTwins(twinRows, twinChildren);
  for (const p of twinPlan.pairs) {
    logger.info({ keep: p.keepSlug, drop: p.dropSlug, key: p.key, verdict: p.verdict, reason: p.reason }, '[identity-twins] plan');
  }
  let twinOutcomes: TwinApplyOutcome[] = [];
  if (opts.applyTwins === true) {
    const repo: TwinMergeRepo = opts.twinRepo ?? (new IPORepository(db, getRedisClient()) as unknown as TwinMergeRepo);
    twinOutcomes = await applyTwinPairs(twinPlan.pairs, {
      repo,
      notify: (title, body) => notifyOwner('info', title, { body, type: 'ipo-merge', dedupeKey: title }),
      mergedBy: 'duplicate-sweep',
      allowProd: true,
      planManifest: loadPlanManifest(),
      isRelaunchDocumentField: (await import('../../services/relaunch-clear.js')).isRelaunchDocumentField,
    });
    for (const o of twinOutcomes) {
      logger.info({ keep: o.keepSlug, drop: o.dropSlug, result: o.result, detail: o.detail }, '[identity-twins] outcome');
    }
  }

  // E-typo-twin (OD-233): the plan is logged by name every sweep; only MERGE verdicts are applied, only when the flag
  // is on, and only pairs the identity-twin step did not already merge this cycle (their rows are gone).
  const merged = new Set(twinOutcomes.filter((o) => o.result === 'MERGED').flatMap((o) => [o.keepSlug, o.dropSlug]));
  const typoRows = (twinRows as unknown as TypoTwinRow[]).filter((r) => !merged.has(r.slug));
  const proof = await readTwinProof(db, typoRows, opts.fetchScripMaster ?? fetchBseScripMaster);
  const typoPlan = planTypoTwins(typoRows, twinChildren, proof);
  for (const p of typoPlan.pairs) {
    logger.info({ keep: p.keepSlug, drop: p.dropSlug, key: p.key, verdict: p.verdict, reason: p.reason }, '[typo-twins] plan');
  }
  let typoTwinOutcomes: TwinApplyOutcome[] = [];
  const typoFieldNotes = new Map<string, string>();
  if (opts.applyTypoTwins === true) {
    const repo: TwinMergeRepo = opts.twinRepo ?? (new IPORepository(db, getRedisClient()) as unknown as TwinMergeRepo);
    typoTwinOutcomes = await applyTwinPairs(typoPlan.pairs, {
      repo,
      notify: (title, body) => notifyOwner('info', title, { body, type: 'ipo-merge', dedupeKey: title }),
      mergedBy: 'duplicate-sweep-typo-twin',
      allowProd: true,
      planManifest: loadPlanManifest(),
      isRelaunchDocumentField: (await import('../../services/relaunch-clear.js')).isRelaunchDocumentField,
      mergeOpts: { typoTwin: true },
      mergedNote: (p) =>
        `Typo twin (${p.key}): the row with the exchange identity survives and its dates stand (OD-233).${typoFieldNotes.get(`${p.keepId}:${p.dropId}`) ?? ''}`,
      holdCheck: async (dry, p) => {
        const plan = dry as { keep?: unknown; drop?: unknown; patch?: { column: string; mode?: string }[] } | null;
        if (!plan?.keep || !plan?.drop) return 'the dry run did not return both rows, so the field rule was not read (OD-233)';
        const changed = (plan.patch ?? []).filter((x) => x.mode);
        if (changed.length > 0) {
          const blanked = changed.filter((x) => x.mode === 'blank').map((x) => x.column);
          const replaced = changed.filter((x) => x.mode === 'override').map((x) => x.column);
          const note = ` Fields that disagreed: ${replaced.length ? `taken from the sourced dropped row: ${replaced.join(', ')}. ` : ''}${blanked.length ? `blanked and awaited (no recorded source): ${blanked.join(', ')}.` : ''}`;
          typoFieldNotes.set(`${p.keepId}:${p.dropId}`, note);
          logger.info({ keep: p.keepSlug, drop: p.dropSlug, replaced, blanked }, '[typo-twins] disagreeing fields settled by recorded source');
        }
        return null;
      },
    });
    for (const o of typoTwinOutcomes) {
      logger.info({ keep: o.keepSlug, drop: o.dropSlug, result: o.result, detail: o.detail }, '[typo-twins] outcome');
    }
  }

  // OD-253, after the merges (MERGE FIRST): re-read, so a slug a merge just freed or a name it corrected is seen.
  // A failed rename pass is logged with its cause and never loses the merge results above.
  const slugs = await runSlugRenames(db, opts.applySlugRenames === true).catch((error) => {
    logger.error({ error: error instanceof Error ? error.message : String(error) }, '[slug-rename] pass failed');
    return { plan: [], applied: [] };
  });

  const result: DuplicateSweepResult = {
    totalIpos: all.length,
    clusters: clusters.size,
    dupClusters,
    applied: [...twinOutcomes, ...typoTwinOutcomes].some((o) => o.result === 'MERGED'),
    twinPairs: twinPlan.pairs.map((p) => ({ keep: p.keepSlug, drop: p.dropSlug, verdict: p.verdict, reason: p.reason })),
    twinOutcomes,
    twinDigest: twinPlan.digest,
    typoTwinPairs: typoPlan.pairs.map((p) => ({ keep: p.keepSlug, drop: p.dropSlug, verdict: p.verdict, reason: p.reason })),
    typoTwinOutcomes,
    typoTwinDigest: typoPlan.digest,
    slugRenames: slugs.plan,
    slugRenamesApplied: slugs.applied,
  };
  logger.info(
    { totalIpos: result.totalIpos, dupClusterCount: dupClusters.length, dryRun: true },
    '[duplicate-sweep-job] cycle complete'
  );
  return result;
}
