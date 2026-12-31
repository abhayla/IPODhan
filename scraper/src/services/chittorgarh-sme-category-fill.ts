/**
 * E-final-sub-base-difference (OD-319, amending OD-268 for this case only): a closed SME issue's blank subscription
 * categories from the bid book on its own Chittorgarh page. NSE answers an SME's category table with no shares
 * offered, so no exchange reading carries the multiples. The total stays the exchange's; only blank cells are written,
 * and each records Chittorgarh. A newer exchange reading is a new snapshot, so it replaces them.
 * Behind `ENABLE_CHITTORGARH_VALUE_FILL`.
 */
import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as schema from '@ipodhan/shared/db/schema';
import { FieldSourcesRepository, SubscriptionRepository } from '@ipodhan/shared/repositories';
import { compactCompanyNameKey } from '@ipodhan/shared/utils/company-name-normalizer';
import { biddingCutoffMs } from '@ipodhan/shared/utils/bidding-cutoff';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { filterPatchUnderHold } from '@ipodhan/shared/services/field-hold';
import { gateNewFieldWrite } from '@ipodhan/shared/write-path';
import { SUBSCRIPTION_CATEGORY_FILL_METHOD } from '@ipodhan/shared/utils/subscription-finality';
import { readChittorgarhIssueStructure } from '../scrapers/chittorgarh-detail-issue-structure.js';
import { readChittorgarhIssuerPageName } from '../scrapers/chittorgarh-detail-issuer-contact.js';
import { readChittorgarhFinalSubscription } from '../scrapers/chittorgarh-detail-offer.js';
import type { ScrapedSubscription } from '../utils/validators.js';
import { makePageJudge } from './page-link-gate.js';
import { ChittorgarhPageNotAsked } from './chittorgarh-page-reader.js';
import { invalidateIPOCaches } from './cache-invalidator.js';

export const SME_CATEGORY_PAGES_PER_CYCLE = 10;
const REREAD_SECONDS = 7 * 24 * 60 * 60;
const RETRY_SECONDS = 60 * 60;
/** A blank that a later page read can cure (no bid book yet, an early one, a total not yet equal). */
const BLANK_SECONDS = 6 * 60 * 60;
/** Past this, an old issue's page will not change soon, and short retries would crowd out the rest of the queue. */
const RECENT_CLOSE_DAYS = 7;
/** Chittorgarh fills a blank up to this many days after closing (lock rule); older issues wait for the one combined scan. */
export const SME_CATEGORY_WINDOW_DAYS = 30;

/** [times, shares offered, shares bid] of every category the page's bid book can carry. */
const CATEGORIES = [
  ['qibSubscription', 'qibSharesOffered', 'qibSharesBid'],
  ['niiSubscription', 'niiSharesOffered', 'niiSharesBid'],
  ['retailSubscription', 'retailSharesOffered', 'retailSharesBid'],
  ['employeeSubscription', 'employeeSharesOffered', 'employeeSharesBid'],
  ['bNIISubscription', 'bNiiSharesOffered', 'bNiiSharesBid'],
  ['sNIISubscription', 'sNiiSharesOffered', 'sNiiSharesBid'],
] as const;

export type CategoryField = (typeof CATEGORIES)[number][0];

type CountField = (typeof CATEGORIES)[number][1 | 2];

export type StoredSmeSnapshot = Record<CategoryField, string | number | null> & Partial<Record<CountField, number | null>> & {
  totalSubscription: string | number | null;
  sharesOffered: number | null;
  totalSharesBid: number | null;
  /** OD-397: the stored NII and bNII bids may hold the market maker's, so the page's own counts replace them. */
  niiMayIncludeMarketMaker?: boolean;
};

/** The counts a marked reading holds that may include the market maker's bid. */
const MARKED_COUNTS = ['niiSharesBid', 'bNiiSharesBid'] as const;

/** True when every marked count the row holds is replaced, so the mark goes with them. */
const replacesMarked = (stored: StoredSmeSnapshot, values: Record<string, number>) =>
  !!stored.niiMayIncludeMarketMaker && MARKED_COUNTS.every((key) => stored[key] == null || key in values);

export type SmeCategoryPlan = { categories: CategoryField[]; values: Record<string, number>; clearsMarketMakerNote?: true } | { reason: string };

const round2 = (n: number) => Math.round(n * 100) / 100;

export function planSmeCategoryFill(input: {
  closeDate: string;
  today: string;
  /** `readChittorgarhFinalSubscription`: null unless the categories add up to the page's own total. */
  page: ScrapedSubscription | null;
  stored: StoredSmeSnapshot;
  marketMakerShares: number | null;
}): SmeCategoryPlan {
  const { closeDate, today, page, stored, marketMakerShares: mm } = input;
  if (!(today > closeDate)) return { reason: 'bidding has not closed' };
  if (!page) return { reason: 'the page has no bid book whose categories add up to its total' };
  if (Date.parse(page.timestamp as string) < biddingCutoffMs(closeDate)) return { reason: 'the page bid book is from before bidding closed' };
  if (!mm) return { reason: 'the market maker shares are not known' };
  const { sharesOffered: offered, totalSharesBid: bid } = stored;
  if (!offered || !bid || offered <= mm || bid < mm) return { reason: 'our reading has no share counts to remove the market maker from' };
  const ours = round2((bid - mm) / (offered - mm));
  if (ours !== round2(page.totalSubscription)) return { reason: `total differs: ours ${ours} without the market maker, page ${page.totalSubscription}` };

  const read = page as unknown as Record<string, number | undefined>;
  const values: Record<string, number> = {};
  const categories: CategoryField[] = [];
  for (const [times, offeredKey, bidKey] of CATEGORIES) {
    if (stored[times] !== null || read[times] === undefined) continue;
    // A share count the exchange did give must agree, or the row would mix two books.
    if ([offeredKey, bidKey].some((key) => stored[key] != null && Number(stored[key]) !== read[key] && !(stored.niiMayIncludeMarketMaker && (MARKED_COUNTS as readonly string[]).includes(key)))) continue;
    categories.push(times);
    for (const key of [times, offeredKey, bidKey]) if (read[key] !== undefined) values[key] = read[key]!;
  }
  if (!categories.length) return { reason: 'no blank category the page can fill' };
  return { categories, values, ...(replacesMarked(stored, values) ? { clearsMarketMakerNote: true as const } : {}) };
}

/** The plan cut down to the categories whose times figure survived the hold, with their counts. */
function onlyCategories(plan: { categories: CategoryField[]; values: Record<string, number> }, kept: Partial<Record<string, number>>) {
  const categories = plan.categories.filter((c) => c in kept);
  const keys = CATEGORIES.filter(([times]) => categories.includes(times)).flat() as string[];
  return { categories, values: Object.fromEntries(Object.entries(plan.values).filter(([k]) => keys.includes(k) && k in kept)) };
}

/** The filled categories in the shape the subscription check reads. */
export function categoryRows(plan: { categories: CategoryField[]; values: Record<string, number> }) {
  return CATEGORIES.filter(([times]) => plan.categories.includes(times)).map(([times, offered, bid]) => ({
    category: times.replace('Subscription', '').toUpperCase(), times: plan.values[times], sharesOffered: plan.values[offered], sharesBid: plan.values[bid],
  }));
}

export interface SmeCategoryCandidate {
  ipoId: string;
  slug: string;
  companyName: string;
  verifierUrl: string;
  closeDate: string;
  snapshotId: string;
  marketMakerShares: number | null;
}

export interface SmeCategoryDeps {
  /** `today` is the India date the window is counted from. */
  loadCandidates(today: string): Promise<SmeCategoryCandidate[]>;
  recentlyRead(c: SmeCategoryCandidate): Promise<boolean>;
  markRead(c: SmeCategoryCandidate, seconds: number): Promise<void>;
  fetchHtml(url: string): Promise<string>;
  pageIsOwn(ipoId: string, url: string, html: string): Promise<boolean>;
  /** Decides on the row as it is now, inside the write. */
  fill(c: SmeCategoryCandidate, decide: (stored: StoredSmeSnapshot) => SmeCategoryPlan, fetchedAt: Date): Promise<SmeCategoryPlan>;
  today?(): string;
  logger: { info(o: object, m: string): void; warn(o: object, m: string): void };
}

export async function runChittorgarhSmeCategoryFill(deps: SmeCategoryDeps, pagesPerCycle = SME_CATEGORY_PAGES_PER_CYCLE) {
  const s = { candidates: 0, read: 0, filled: 0, blank: [] as string[], failed: [] as string[], systemicFailure: false };
  const today = () => deps.today?.() ?? istDayIso(new Date());
  const all = await deps.loadCandidates(today());
  s.candidates = all.length;
  for (const c of all) {
    if (s.read >= pagesPerCycle) break;
    if (await deps.recentlyRead(c)) continue;
    s.read++;
    try {
      // app-clock-ok: lineage note of when the page was read, never ordered against a database time
      const fetchedAt = new Date();
      const html = await deps.fetchHtml(c.verifierUrl);
      const name = readChittorgarhIssuerPageName(html);
      // Spacing alone is not another company ("Eco Fuel" / "Ecofuel"); the page judge still has to pass.
      const own = !!name && compactCompanyNameKey(name) === compactCompanyNameKey(c.companyName)
        && (await deps.pageIsOwn(c.ipoId, c.verifierUrl, html));
      let seconds = REREAD_SECONDS;
      if (!own) {
        s.blank.push(`${c.slug}: the linked page is not this IPO's`);
      } else {
        const page = readChittorgarhFinalSubscription(html);
        const marketMakerShares = readChittorgarhIssueStructure(html).marketMakerShares ?? c.marketMakerShares;
        const plan = await deps.fill(c, (stored) => planSmeCategoryFill({
          closeDate: c.closeDate, today: today(), page, stored, marketMakerShares,
        }), fetchedAt);
        if ('reason' in plan) {
          s.blank.push(`${c.slug}: ${plan.reason}`);
          const recent = Date.parse(today()) - Date.parse(c.closeDate) <= RECENT_CLOSE_DAYS * 86_400_000;
          if (recent && plan.reason !== 'no blank category the page can fill') seconds = BLANK_SECONDS;
        } else s.filled++;
      }
      await deps.markRead(c, seconds);
    } catch (err) {
      if (err instanceof ChittorgarhPageNotAsked) {
        s.read--;
        continue;
      }
      const cause = (err as { cause?: { message?: string; code?: string } } | undefined)?.cause;
      s.failed.push(`${c.slug}: ${err instanceof Error ? err.message : String(err)}${cause ? ` (${cause.code ?? ''} ${cause.message ?? ''})` : ''}`);
      deps.logger.warn({ ipoId: c.ipoId, slug: c.slug, err }, 'chittorgarh sme category fill: failed');
      await deps.markRead(c, RETRY_SECONDS);
    }
  }
  s.systemicFailure = s.read >= 3 && s.failed.length * 2 >= s.read;
  deps.logger.info(s, 'chittorgarh sme category fill complete');
  return s;
}

export function makeChittorgarhSmeCategoryDeps(args: {
  db: NodePgDatabase<typeof schema>;
  redis: Redis;
  fetchHtml: (url: string) => Promise<string>;
  logger: SmeCategoryDeps['logger'];
}): SmeCategoryDeps {
  const { db, redis } = args;
  const fieldSources = new FieldSourcesRepository(db, redis);
  const subscriptions = new SubscriptionRepository(db, redis);
  const memo = (c: SmeCategoryCandidate) => `chittorgarh-sme-category:${c.ipoId}:${c.snapshotId}`;

  return {
    async loadCandidates(today) {
      // The reading the page shows (newest, any book) with a main category blank.
      const res = await db.execute(sql`
        select i.id::text as "ipoId", i.slug, i.company_name as "companyName", i.verifier_url as "verifierUrl",
               i.close_date::text as "closeDate", s.id::text as "snapshotId", d.market_maker_shares::bigint as "marketMakerShares"
          from ${schema.ipos} i
          join lateral (select * from subscriptions where ipo_id = i.id
                        order by "timestamp" desc, total_subscription desc limit 1) s on true
          left join ipo_details d on d.ipo_id = i.id
         where i.segment::text = 'SME' and i.offering_type::text = 'IPO' and i.hidden_at is null and i.status::text <> 'WITHDRAWN'
           and i.verifier_url like 'https://www.chittorgarh.com/ipo/%'
           and i.close_date < ${today}::date
           and i.close_date >= ${today}::date - ${SME_CATEGORY_WINDOW_DAYS}::int
           and (s.qib_subscription is null or s.nii_subscription is null or s.retail_subscription is null)
         order by i.close_date desc`);
      return (res.rows as Array<Record<string, unknown>>).map((r) => ({
        ...(r as unknown as SmeCategoryCandidate),
        marketMakerShares: r.marketMakerShares == null ? null : Number(r.marketMakerShares),
      }));
    },
    recentlyRead: async (c) => redis.get(memo(c)).then((v) => v !== null, () => false),
    markRead: async (c, seconds) => {
      await redis.set(memo(c), '1', 'EX', seconds).catch((err) => args.logger.warn({ ipoId: c.ipoId, err }, 'chittorgarh sme category fill: memo not set'));
    },
    fetchHtml: args.fetchHtml,
    pageIsOwn: makePageJudge(db as never),
    async fill(c, decide, fetchedAt) {
      const plan = await db.transaction(async (tx) => {
        const shown = await subscriptions.withDb(tx).findShown(c.ipoId);
        if (!shown || shown.id !== c.snapshotId) return { reason: 'a newer reading arrived' } as SmeCategoryPlan;
        const decided = decide(shown as unknown as StoredSmeSnapshot);
        if ('reason' in decided) return decided;
        // D56/D62: each filled category still passes the subscription check (times = bids / offered). OD-319 is the
        // one case where Chittorgarh follows an exchange reading, so D59's flag is off here.
        // §9.2 item 19: a locked IPO or a held category is not written, read inside this transaction.
        const held = await filterPatchUnderHold(tx as never, c.ipoId, 'subscriptions', decided.values, { honourScraperLock: true });
        const allowed = onlyCategories(decided, held.patch);
        if (!allowed.categories.length) return { reason: 'an admin lock or hold covers these cells' } as SmeCategoryPlan;
        const gate = gateNewFieldWrite({
          door: 'cg-sme-category-fill', source: 'CHITTORGARH', ipoId: c.ipoId,
          values: { subscription: categoryRows(allowed) }, context: { companyName: c.companyName, segment: 'SME' },
        });
        if (gate.refused.length) return { reason: `the new-field check refused it: ${gate.findings.map((f) => f.code).join(', ')}` } as SmeCategoryPlan;
        const columns = schema.subscriptions as unknown as Record<string, unknown>;
        // COALESCE: a cell an exchange wrote meanwhile is kept. A marked count is replaced (OD-397).
        const marked = (shown as unknown as StoredSmeSnapshot).niiMayIncludeMarketMaker ? (MARKED_COUNTS as readonly string[]) : [];
        const set: Record<string, unknown> = Object.fromEntries(
          Object.entries(allowed.values).map(([key, v]) => [key, marked.includes(key) ? v : sql`coalesce(${columns[key]}, ${v})`])
        );
        if (replacesMarked(shown as unknown as StoredSmeSnapshot, allowed.values)) set.niiMayIncludeMarketMaker = false;
        await tx.update(schema.subscriptions).set(set as never).where(sql`${schema.subscriptions.id} = ${shown.id}::uuid`);
        for (const field of allowed.categories) {
          await fieldSources.withDb(tx as never).trackFieldUpdate({
            ipoId: c.ipoId, tableName: 'subscriptions', rowKey: '', fieldName: field, source: 'CHITTORGARH', confidence: 60,
            // app-clock-ok: lineage note of when the page was read, never ordered against a database time
            dataLineage: { method: SUBSCRIPTION_CATEGORY_FILL_METHOD, snapshotId: shown.id, value: String(allowed.values[field]), url: c.verifierUrl, fetchedAt: fetchedAt.toISOString() },
            updatedBy: 'CHITTORGARH_SME_CATEGORY_FILL',
          } as never);
        }
        return allowed;
      });
      if (!('reason' in plan)) await invalidateIPOCaches(redis, c.ipoId, c.slug);
      return plan;
    },
    logger: args.logger,
  };
}
