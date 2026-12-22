/** Reads the rows for planSlugRenames (OD-253), logs every decision by name, and applies RENAME rows when told to. */
import { and, eq } from 'drizzle-orm';
import { IPORepository, getRedisClient } from '@ipodhan/shared';
import { db as defaultDb } from '@ipodhan/shared/db';
import { fieldSources, ipoSlugRedirects, ipos } from '@ipodhan/shared/db/schema';
import { scraperWriteBlockColumns, scraperWriteBlocked } from '@ipodhan/shared/services/scraper-write-block';
import { notifyOwner } from './owner-notify.js';
import { planSlugRenames, SLUG_RENAME_REASON, type SlugDecision, type SlugRow } from './slug-rename-plan.js';
import logger from '../utils/logger.js';

export async function runSlugRenames(db: typeof defaultDb, apply: boolean): Promise<{ plan: SlugDecision[]; applied: string[] }> {
  const rows = await db
    .select({ id: ipos.id, slug: ipos.slug, companyName: ipos.companyName, createdAt: ipos.createdAt, ...scraperWriteBlockColumns(ipos) })
    .from(ipos);
  const names = await db
    .select({ ipoId: fieldSources.ipoId, previous: fieldSources.previousValue, at: fieldSources.updatedAt })
    .from(fieldSources)
    .where(and(eq(fieldSources.tableName, 'ipos'), eq(fieldSources.fieldName, 'companyName')));
  const previous = new Map(names.filter((n) => n.previous && n.at).map((n) => [n.ipoId, { name: n.previous as string, at: n.at as Date }]));
  const redirects = await db.select({ oldSlug: ipoSlugRedirects.oldSlug, ipoId: ipoSlugRedirects.ipoId, reason: ipoSlugRedirects.reason }).from(ipoSlugRedirects);
  const plan = planSlugRenames(
    rows.map((r): SlugRow => ({ ...r, writeBlocked: scraperWriteBlocked(r), previousName: previous.get(r.id) ?? null })),
    redirects
  );
  const applied: string[] = [];
  for (const d of plan) {
    logger.info({ slug: d.slug, newSlug: d.newSlug, reason: d.reason, action: d.action, detail: d.detail }, '[slug-rename] plan');
    if (!apply || d.action !== 'RENAME') continue;
    try {
      const out = await new IPORepository(db, getRedisClient()).renameSlugWithRedirect(d.id, d.slug, d.newSlug, SLUG_RENAME_REASON);
      if (out !== 'written') {
        logger.warn({ slug: d.slug, newSlug: d.newSlug }, '[slug-rename] slug changed under us, nothing written');
        continue;
      }
      applied.push(`${d.slug} -> ${d.newSlug}`);
      notifyOwner('info', `IPO link renamed: /${d.slug} -> /${d.newSlug}`, { body: `${d.reason}. The old link redirects permanently.`, type: 'ipo-slug-rename', dedupeKey: d.slug });
    } catch (error) {
      logger.error({ slug: d.slug, newSlug: d.newSlug, error: error instanceof Error ? error.message : String(error) }, '[slug-rename] rename failed');
    }
  }
  return { plan, applied };
}
