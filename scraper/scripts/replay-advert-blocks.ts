/**
 * OD-251 replay (read-only): the advert-block rule (CIN, name 70%+ and price band must ALL agree) run over every
 * stored price-band advert. It names, per advert, the block the rule would read or why it stays awaited, and every
 * pass whose block does not state a band (that one needs a person's eye before the rule can be approved).
 * Writes nothing; no reader uses the rule.
 *
 *   npx tsx scripts/replay-advert-blocks.ts [--max-mb 40] [--limit 1000]
 */
import '../../scripts/lib/alias-preflight-auto.mjs';
import { db, configureUtcTimestampParsing } from '@ipodhan/shared';
import { sql } from 'drizzle-orm';
import fs from 'node:fs';
import { cutAdvertBlocks, ownAdvertBlock } from '@ipodhan/shared/write-path';
import { documentPath, getStoreDir } from '../src/services/document-store.js';

configureUtcTimestampParsing();

const flag = (name: string, fallback: number): number => {
  const i = process.argv.indexOf(name);
  return i >= 0 && Number.isFinite(Number(process.argv[i + 1])) ? Number(process.argv[i + 1]) : fallback;
};
/** An advert is a newspaper page or two. */
const MAX_PAGES = 4;

async function pageText(pdf: Buffer): Promise<string> {
  const mod = (await import('pdf-parse')) as unknown as { PDFParse: new (o: unknown) => { getText(o: unknown): Promise<{ text?: string }>; destroy?(): Promise<void> } };
  const parser = new mod.PDFParse({ data: pdf });
  try {
    return (await parser.getText({ first: MAX_PAGES })).text ?? '';
  } finally {
    await parser.destroy?.().catch(() => undefined);
  }
}

async function main(): Promise<void> {
  const maxBytes = flag('--max-mb', 40) * 1024 * 1024;
  const limit = flag('--limit', 100000);
  const rows = (await db.execute(sql`
    SELECT d.ipo_id::text AS "ipoId", d.sha256, i.slug, i.company_name AS name, i.cin,
           i.price_range_min::float8 AS "priceMin", i.price_range_max::float8 AS "priceMax"
      FROM documents d JOIN ipos i ON i.id = d.ipo_id
     WHERE d.type::text = 'PRICE_BAND_AD' AND d.is_active IS NOT FALSE AND d.sha256 IS NOT NULL
     ORDER BY i.slug`)).rows as unknown as Array<{ ipoId: string; sha256: string; slug: string; name: string; cin: string | null; priceMin: number | null; priceMax: number | null }>;
  const counts: Record<string, number> = { adverts: rows.length, read: 0, file_missing: 0, too_large: 0, unreadable: 0 };
  for (const r of rows.slice(0, limit)) {
    const file = documentPath(r.ipoId, 'PRICE_BAND_AD', r.sha256, getStoreDir());
    let text: string;
    try {
      if (fs.statSync(file).size > maxBytes) { counts.too_large++; continue; }
      text = await pageText(fs.readFileSync(file));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') counts.file_missing++;
      else { counts.unreadable++; console.log(`UNREADABLE ${r.slug} ${r.sha256.slice(0, 8)}: ${error instanceof Error ? error.message : String(error)}`); }
      continue;
    }
    counts.read++;
    const blocks = cutAdvertBlocks(text);
    const v = ownAdvertBlock(blocks, { cin: r.cin, name: r.name, priceMin: r.priceMin, priceMax: r.priceMax });
    const label = v.verdict === 'OWN_BLOCK' ? (v.block.priceMax === null ? 'OWN_BLOCK_NO_BAND_READ' : 'OWN_BLOCK') : v.reason;
    counts[label] = (counts[label] ?? 0) + 1;
    console.log(`${label} ${r.slug} ${r.sha256.slice(0, 8)} stored cin=${r.cin ?? 'none'} band=${r.priceMin ?? '?'}-${r.priceMax ?? '?'} blocks=${JSON.stringify(blocks)}`);
  }
  console.log(`RESULT ${JSON.stringify(counts)}`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    const cause = err instanceof Error && err.cause instanceof Error ? err.cause.message : undefined;
    console.error(`[replay-advert-blocks] failed: ${err instanceof Error ? err.message : String(err)}`, cause ? `cause: ${cause}` : '');
    process.exit(1);
  });
