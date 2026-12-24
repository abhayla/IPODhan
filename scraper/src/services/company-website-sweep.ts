/** OD-300: blank a stored lead manager or registrar website; the Chittorgarh fill then supplies the company's own. */
import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as schema from '@ipodhan/shared/db/schema';
import { IPORepository } from '@ipodhan/shared/repositories';
import { isNotCompanyWebsite } from './company-website-rule.js';

export async function sweepIntermediaryWebsites(args: {
  db: NodePgDatabase<typeof schema>;
  redis: Redis;
  filterPatchUnderHold: (tx: any, ipoId: string, table: string, patch: Record<string, unknown>) => Promise<{ patch: Record<string, unknown>; hold: { hidden?: boolean } | null }>;
  logger: { info(o: object, m: string): void; warn(o: object, m: string): void };
}): Promise<{ blanked: string[]; failed: string[] }> {
  const { db, redis } = args;
  const rows = (await db.execute(sql`
    select id::text as id, slug, company_name as "companyName", company_website as website,
           lead_managers as "leadManagers", registrar
      from ${schema.ipos} where offering_type::text = 'IPO'`)).rows as Array<{
    id: string; slug: string; companyName: string; website: string | null; leadManagers: string[] | null; registrar: string | null;
  }>;
  // All known intermediaries: a row's own lead manager list can be blank while its website is one of theirs.
  const names = [...new Set(rows.flatMap((r) => [...(r.leadManagers ?? []), r.registrar ?? '']).filter(Boolean))];
  const out = { blanked: [] as string[], failed: [] as string[] };
  for (const r of rows) {
    if (!r.website || !isNotCompanyWebsite(r.website, r.companyName, names)) continue;
    try {
      await db.transaction(async (tx: any) => {
        const { patch, hold } = await args.filterPatchUnderHold(tx, r.id, 'ipos', { companyWebsite: null });
        if ((hold && hold.hidden) || !('companyWebsite' in patch)) return;
        await new IPORepository(tx, redis as never).update(r.id, patch as never, { honourProtection: { source: 'CHITTORGARH' } });
        out.blanked.push(`${r.slug}: ${r.website}`);
      });
    } catch (err) {
      out.failed.push(`${r.slug}: ${err instanceof Error ? err.message : String(err)}`);
      args.logger.warn({ ipoId: r.id, err }, 'intermediary website sweep: failed');
    }
  }
  if (out.blanked.length || out.failed.length) args.logger.info(out, 'intermediary website sweep complete');
  return out;
}
