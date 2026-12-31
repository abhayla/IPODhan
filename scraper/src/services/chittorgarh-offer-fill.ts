/**
 * E-fill-offer-fields / E-fill-subscription-closed (D94): employee discount, promoter names and a
 * closed issue's final bid book from the IPO's own Chittorgarh page. Behind `ENABLE_CHITTORGARH_VALUE_FILL`.
 * `chittorgarh-offer-plan.ts` decides; this reads and writes.
 */
import { matchEachName } from './promoter-list-rule.js';
import { loadRefusedNumbers, wasRefused } from './chittorgarh-document-refusals.js';
import { lockStoredRows, storedFingerprint } from './chittorgarh-fill-guard.js';
import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as schema from '@ipodhan/shared/db/schema';
import { FieldSourcesRepository, IPORepository, SubscriptionRepository } from '@ipodhan/shared/repositories';
import { PromotersRepository } from '@ipodhan/shared/repositories/promoters-repository';
import { CHITTORGARH_FILL_METHOD } from '@ipodhan/shared/utils/chittorgarh-fill';
import { rowKeyForName } from '@ipodhan/shared/utils/company-name-normalizer';
import { gateNewFieldWrite } from '@ipodhan/shared/write-path';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { biddingCutoffMs } from '@ipodhan/shared/utils/bidding-cutoff';
import { SUBSCRIPTION_CONFIRMED_METHOD, subscriptionFinality } from '@ipodhan/shared/utils/subscription-finality';
import { chittorgarhAgreement, isReadBeforeClose } from './final-subscription-repair.js';
import { earlyTableDiffers, isLaterIstDay, isTimedAfterExchangeClose, isUntimedReading, ownReadingLineage } from './final-subscription-marks.js';
import { readChittorgarhIssueStructure, type CgIssueStructure } from '../scrapers/chittorgarh-detail-issue-structure.js';
import { readChittorgarhIssuerPageName } from '../scrapers/chittorgarh-detail-issuer-contact.js';
import { readChittorgarhFinalSubscription, readChittorgarhOfferFacts } from '../scrapers/chittorgarh-detail-offer.js';
import { validateSubscriptionData, type ScrapedSubscription } from '../utils/validators.js';
import { createSubscriptionSnapshot } from './data-persister.js';
import { makePageJudge } from './page-link-gate.js';
import { ChittorgarhPageNotAsked } from './chittorgarh-page-reader.js';
import { loadFilingPages } from './chittorgarh-filing-pages.js';
import type { FilingPages } from './chittorgarh-filing-proof.js';
import { joinNames, planFinalSubscription, planOfferFill, type OfferPlan, type StoredOffer, type StoredSubscription } from './chittorgarh-offer-plan.js';
import { isSameCompanyPageName } from './chittorgarh-page-name.js';

export const OFFER_FILL_PAGES_PER_CYCLE = 25;
const REREAD_SECONDS = 20 * 60 * 60;
const RETRY_SECONDS = 60 * 60;

export interface OfferCandidate {
  ipoId: string;
  slug: string;
  companyName: string;
  verifierUrl: string;
  status: string;
  closeDate: string | null;
}

export interface OfferFillDeps {
  loadCandidates(): Promise<OfferCandidate[]>;
  recentlyRead(ipoId: string): Promise<boolean>;
  markRead(ipoId: string, seconds: number): Promise<void>;
  fetchHtml(url: string): Promise<string>;
  pageIsOwn(ipoId: string, url: string, html: string): Promise<boolean>;
  loadOffer(ipoId: string): Promise<StoredOffer & { snapshot?: string }>;
  /** D104: the IPO's own RHP or prospectus text. */
  loadFilingPages(ipoId: string): Promise<FilingPages>;
  loadSubscription(ipoId: string): Promise<Omit<StoredSubscription, 'closeDate' | 'today'>>;
  /** Null when the stored rows are no longer the ones `snapshot` was taken from: nothing is written. */
  writeOffer(c: OfferCandidate, plan: OfferPlan, fetchedAt: Date, snapshot?: string): Promise<string[] | null>;
  writeSubscription(c: OfferCandidate, reading: ScrapedSubscription, fetchedAt: Date): Promise<boolean>;
  confirmSubscription?(c: OfferCandidate, reading: ScrapedSubscription, issue: CgIssueStructure, fetchedAt: Date): Promise<boolean>;
  today?(): string;
  logger: { info(o: object, m: string): void; warn(o: object, m: string): void };
}

export async function runChittorgarhOfferFill(deps: OfferFillDeps, pagesPerCycle = OFFER_FILL_PAGES_PER_CYCLE) {
  const s = { candidates: 0, read: 0, written: {} as Record<string, number>, skipped: [] as string[], notOwnPage: [] as string[], failed: [] as string[], systemicFailure: false };
  const all = await deps.loadCandidates();
  s.candidates = all.length;
  const count = (key: string) => (s.written[key] = (s.written[key] ?? 0) + 1);
  for (const c of all) {
    if (s.read >= pagesPerCycle) break;
    if (await deps.recentlyRead(c.ipoId)) continue;
    s.read++;
    try {
      // app-clock-ok: lineage note of when the page was read, never ordered against a database time
      const fetchedAt = new Date();
      const html = await deps.fetchHtml(c.verifierUrl);
      const name = readChittorgarhIssuerPageName(html);
      const own = isSameCompanyPageName(name, c.companyName)
        && (await deps.pageIsOwn(c.ipoId, c.verifierUrl, html));
      if (!own) {
        s.notOwnPage.push(c.slug);
      } else {
        const stored = await deps.loadOffer(c.ipoId);
        const plan = planOfferFill(readChittorgarhOfferFacts(html), stored, await deps.loadFilingPages(c.ipoId));
        const wrote = await deps.writeOffer(c, plan, fetchedAt, stored.snapshot);
        if (wrote === null) {
          // Another writer got there first: not marked read, so the next cycle decides again.
          deps.logger.info({ slug: c.slug }, 'chittorgarh offer fill: stored values changed since they were read');
          continue;
        }
        for (const field of wrote) count(field);
        if (plan.promotersDiffer) s.skipped.push(`${c.slug}: stored promoter names differ from the page`);
        const reading = readChittorgarhFinalSubscription(html);
        if (reading && c.closeDate) {
          const decision = planFinalSubscription(reading, {
            closeDate: c.closeDate, today: deps.today?.() ?? istDayIso(new Date()), ...(await deps.loadSubscription(c.ipoId)),
          });
          if (decision.write && (await deps.writeSubscription(c, reading, fetchedAt))) count('subscription');
          else if (!decision.write && decision.reason?.startsWith('stored total')) s.skipped.push(`${c.slug}: ${decision.reason}`);
          // An exchange figure Chittorgarh's final table agrees with is recorded as final.
          if (!decision.write && (await deps.confirmSubscription?.(c, reading, readChittorgarhIssueStructure(html), fetchedAt))) count('subscriptionConfirmed');
        }
      }
      await deps.markRead(c.ipoId, REREAD_SECONDS);
    } catch (err) {
      if (err instanceof ChittorgarhPageNotAsked) {
        s.read--;
        continue;
      }
      const cause = (err as { cause?: { message?: string; code?: string } } | undefined)?.cause;
      s.failed.push(`${c.slug}: ${err instanceof Error ? err.message : String(err)}${cause ? ` (${cause.code ?? ''} ${cause.message ?? ''})` : ''}`);
      deps.logger.warn({ ipoId: c.ipoId, slug: c.slug, err }, 'chittorgarh offer fill: failed');
      await deps.markRead(c.ipoId, RETRY_SECONDS);
    }
  }
  s.systemicFailure = s.read >= 3 && s.failed.length * 2 >= s.read;
  deps.logger.info(s, 'chittorgarh offer fill complete');
  return s;
}

/** Uncached, on the connection given: the decision and the check inside the write read the same way. */
async function readOffer(dbx: any, ipoId: string): Promise<StoredOffer & { snapshot: string }> {
  const rows = async (query: ReturnType<typeof sql>) => (await dbx.execute(query)).rows as Array<Record<string, unknown>>;
  const [row] = await rows(sql`
    select i.price_range_max as price, d.employee_discount as discount
      from ${schema.ipos} i left join ipo_details d on d.ipo_id = i.id where i.id = ${ipoId}::uuid`);
  const held = await dbx.select().from(schema.promoters).where(sql`${schema.promoters.ipoId} = ${ipoId}`);
  const marks: StoredOffer['marks'] = {};
  for (const [field, table] of [['employeeDiscount', 'ipo_details'], ['promoters', 'promoters']] as const) {
    const [prior] = await rows(sql`
      select source::text as source, data_lineage->>'method' as method, data_lineage->>'value' as value from field_sources
       where ipo_id = ${ipoId}::uuid and table_name = ${table} and field_name = ${field} and row_key = ''`);
    if (prior?.source === 'CHITTORGARH' && prior.method === CHITTORGARH_FILL_METHOD) marks[field] = String(prior.value);
  }
  const offer: StoredOffer = {
    employeeDiscount: (row?.discount as string | null) ?? null,
    priceUpper: row?.price == null ? null : Number(row.price),
    promoters: (held as Array<{ name: string }>).map((p) => p.name),
    marks,
    promotersDocumented:
      (held as Array<{ sharesHeld: unknown; waca: unknown; wacaLastYear: unknown }>).some((p) => p.sharesHeld != null || p.waca != null || p.wacaLastYear != null) ||
      (await rows(sql`select 1 from document_field_receipts r join documents d on d.id = r.document_id
         where d.ipo_id = ${ipoId}::uuid and r.table_name = 'promoters' limit 1`)).length > 0,
  };
  return { ...offer, snapshot: storedFingerprint({ offer, held }) };
}

export function makeChittorgarhOfferFillDeps(args: {
  db: NodePgDatabase<typeof schema>;
  redis: Redis;
  fetchHtml: (url: string) => Promise<string>;
  logger: OfferFillDeps['logger'];
}): OfferFillDeps {
  const { db, redis } = args;
  const fieldSources = new FieldSourcesRepository(db, redis);
  const subscriptionRepo = new SubscriptionRepository(db, redis);
  const memo = (ipoId: string) => `chittorgarh-offer-fill:${ipoId}`;
  const rowsOf = async (query: ReturnType<typeof sql>) => (await db.execute(query)).rows as Array<Record<string, unknown>>;
  const mark = (repo: FieldSourcesRepository, c: OfferCandidate, tableName: string, fieldName: string, value: unknown, fetchedAt: Date, extra: Record<string, unknown> = {}) =>
    repo.trackFieldUpdate({
      ipoId: c.ipoId, tableName, rowKey: '', fieldName, source: 'CHITTORGARH', confidence: 60,
      // app-clock-ok: lineage note of when the page was read, never ordered against a database time
      dataLineage: { method: CHITTORGARH_FILL_METHOD, value: String(value), url: c.verifierUrl, fetchedAt: fetchedAt.toISOString(), ...extra },
      updatedBy: 'CHITTORGARH_OFFER_FILL',
    } as never);

  return {
    async loadCandidates() {
      return (await rowsOf(sql`
        select id::text as "ipoId", slug, company_name as "companyName", verifier_url as "verifierUrl",
               status::text as status, close_date::text as "closeDate"
          from ${schema.ipos}
         where verifier_url like 'https://www.chittorgarh.com/ipo/%' and hidden_at is null
           and offering_type::text = 'IPO' and status::text <> 'WITHDRAWN'
           and (status::text in ('OPEN','UPCOMING') or close_date >= (now() at time zone 'Asia/Kolkata')::date - 30)
         order by (status::text in ('OPEN','UPCOMING')) desc, (status::text = 'OPEN') desc, coalesce(close_date, open_date) desc nulls last`)) as unknown as OfferCandidate[];
    },
    // Redis is best effort: unreadable means read the page again.
    recentlyRead: async (ipoId) => redis.get(memo(ipoId)).then((v) => v !== null, () => false),
    markRead: async (ipoId, seconds) => {
      await redis.set(memo(ipoId), '1', 'EX', seconds).catch((err) => args.logger.warn({ ipoId, err }, 'chittorgarh offer fill: memo not set'));
    },
    fetchHtml: args.fetchHtml,
    pageIsOwn: makePageJudge(db as never),
    loadOffer: (ipoId) => readOffer(db, ipoId),
    loadFilingPages: (ipoId) => loadFilingPages(db, ipoId),
    async loadSubscription(ipoId) {
      const latest = await subscriptionRepo.findLatest(ipoId, { scope: 'ALL' });
      return {
        exchangeReading: await subscriptionRepo.hasExchangeReading(ipoId),
        latest: latest
          ? { total: latest.totalSubscription == null ? null : Number(latest.totalSubscription), hasShares: latest.sharesOffered != null && latest.totalSharesBid != null }
          : null,
      };
    },
    async writeOffer(c, plan, fetchedAt, snapshot) {
      if (plan.employeeDiscount === undefined && !plan.promoters) return [];
      // One transaction: a value without its source row would never refresh or yield to a document.
      const out: string[] | null = await db.transaction(async (tx: any) => {
        await lockStoredRows(tx, c.ipoId, ['ipo_details', 'promoters']);
        if (snapshot !== undefined && (await readOffer(tx, c.ipoId)).snapshot !== snapshot) return null;
        const wrote: string[] = [];
        if (plan.employeeDiscount !== undefined) {
          const gate = gateNewFieldWrite({ door: 'cg-offer-fill', source: 'CHITTORGARH', ipoId: c.ipoId, values: { employeeDiscount: plan.employeeDiscount }, context: { companyName: c.companyName } });
          const refused = gate.refused.includes('employeeDiscount')
            || wasRefused(await loadRefusedNumbers(tx, c.ipoId), ['ipo_details'], ['employeeDiscount'], plan.employeeDiscount);
          if (!refused) {
            const res = await new IPORepository(tx, redis).writeChildRowFields('ipo_details', c.ipoId, '', { employeeDiscount: String(plan.employeeDiscount) }, 'CHITTORGARH');
            if (res.written && !res.dropped.includes('employeeDiscount')) {
              await mark(fieldSources.withDb(tx), c, 'ipo_details', 'employeeDiscount', plan.employeeDiscount, fetchedAt);
              wrote.push('employeeDiscount');
            }
          }
        }
        if (plan.promoters) {
          // Replaced as a list, so a document's own list replaces this one the same way. An admin's list is kept.
          const rows = plan.promoters.flatMap((n) => {
            const key = rowKeyForName(n);
            return key ? [{ ipoId: c.ipoId, name: n, normalizedName: key, sharesHeld: null as number | null }] : [];
          });
          const unique = [...new Map(rows.map((r) => [r.normalizedName, r])).values()];
          // The page prints names only: what a document read for a held name stays with that name.
          const held = await tx.select().from(schema.promoters).where(sql`${schema.promoters.ipoId} = ${c.ipoId}`);
          matchEachName(held.map((p: { name: string }) => p.name), unique.map((r) => r.name)).forEach((found, i) => {
            if (!found) return;
            const { sharesHeld, waca, wacaLastYear, isPromoterGroup } = held[i];
            Object.assign(unique[found.at], { sharesHeld, waca, wacaLastYear, isPromoterGroup });
          });
          const stored = await new PromotersRepository(tx, redis).replacePromoters(c.ipoId, unique as never, 'CHITTORGARH');
          const names = joinNames(unique.map((r) => r.name));
          if (joinNames(stored.map((p) => p.name)) === names) {
            await mark(fieldSources.withDb(tx), c, 'promoters', 'promoters', names, fetchedAt);
            wrote.push('promoters');
          }
        }
        return wrote;
      });
      // After the commit: a read during the transaction would have cached the old list again.
      if (out?.includes('promoters')) await redis.del(`promoters:ipo:${c.ipoId}`).catch((err) => args.logger.warn({ ipoId: c.ipoId, err }, 'chittorgarh offer fill: cache not cleared'));
      return out;
    },
    async writeSubscription(c, reading, fetchedAt) {
      const validated = validateSubscriptionData({ ...reading, ipoCompanyName: c.companyName });
      if (!validated.success) throw new Error(`Chittorgarh subscription failed validation: ${JSON.stringify(validated.error?.issues ?? [])}`);
      const id = await createSubscriptionSnapshot(subscriptionRepo, c.ipoId, validated.data!, { source: 'CHITTORGARH', redis });
      if (id === null) return false;
      // Names the snapshot, so the page can say this one figure is Chittorgarh's, and as on when.
      const prior = await fieldSources.findByField(c.ipoId, 'subscriptions', 'totalSubscription');
      // app-clock-ok: lineage note of when the page was read, never ordered against a database time
      await mark(fieldSources, c, 'subscriptions', 'totalSubscription', reading.totalSubscription, fetchedAt, ownReadingLineage(prior, id, { method: CHITTORGARH_FILL_METHOD, url: c.verifierUrl, fetchedAt: fetchedAt.toISOString(), snapshotId: id, asOn: reading.timestamp }) as Record<string, unknown>);
      return true;
    },
    async confirmSubscription(c, reading, issue, fetchedAt) {
      if (!c.closeDate || !isLaterIstDay(c.closeDate, fetchedAt)) return false;
      const latest = await subscriptionRepo.findLatest(c.ipoId, { scope: 'ALL' });
      const total = latest?.totalSubscription == null ? null : Number(latest.totalSubscription);
      if (!latest || total === null || isReadBeforeClose({ closeDate: c.closeDate, total, at: latest.timestamp })) return false;
      if (Date.parse(reading.timestamp) < biddingCutoffMs(c.closeDate)) return false;
      const prior = await fieldSources.findByField(c.ipoId, 'subscriptions', 'totalSubscription');
      const finality = subscriptionFinality(prior, latest.id);
      if (finality.state !== 'unconfirmed') return false;
      if (isUntimedReading(prior, latest.id)) return false;
      if (!isTimedAfterExchangeClose(c.closeDate, finality.readAt ?? latest.timestamp)) return false;
      if (earlyTableDiffers(c.closeDate, reading.timestamp, total, reading.totalSubscription)) return false;
      const [row] = await rowsOf(sql`select segment::text as segment from ${schema.ipos} where id = ${c.ipoId}::uuid`);
      const basis = chittorgarhAgreement(
        { total, sharesOffered: latest.sharesOffered, sharesBid: latest.totalSharesBid },
        { total: reading.totalSubscription, offered: reading.sharesOffered, bid: reading.totalSharesBid },
        row?.segment === 'SME', issue.marketMakerShares);
      if (!basis) return false;
      await fieldSources.trackFieldUpdate({
        ipoId: c.ipoId, tableName: 'subscriptions', rowKey: '', fieldName: 'totalSubscription', source: 'CHITTORGARH', confidence: 100,
        // app-clock-ok: lineage note of when the page was read, never ordered against a database time
        dataLineage: ownReadingLineage(prior, latest.id, { method: SUBSCRIPTION_CONFIRMED_METHOD, snapshotId: latest.id, agreedWith: 'CHITTORGARH', basis, url: c.verifierUrl, asOn: reading.timestamp, fetchedAt: fetchedAt.toISOString(), ...(finality.readAt ? { readAt: finality.readAt } : {}) }),
        updatedBy: 'CHITTORGARH_OFFER_FILL',
      } as never);
      return true;
    },
    logger: args.logger,
  };
}
