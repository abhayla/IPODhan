/**
 * Replay of the exact cover-name check (OD-196) over documents already stored: read-only.
 *
 * For every active stored document of every IPO it reads the stored file, extracts page 1 with the
 * live extractor (pdf-cover-text.ts) and runs the old 60% rule and the live exact rule on the
 * stored company name. It names each document the exact rule would refuse that the old rule passed,
 * with the stored name and the start of the cover, so a real cover refused for a spelling variant
 * is found offline. A document with no usable text layer is skipped by the live check too and is
 * counted as such. A purged file is re-fetched from its source URL only with --refetch-limit N (one GET
 * per 1.5 s, PDFs only, size-capped, nothing stored). Writes nothing.
 *
 *   npx tsx scripts/replay-cover-name-check.ts [--max-mb 40] [--type PRICE_BAND_AD,RHP] [--limit 500] [--refetch-limit 300]
 */
import '../../scripts/lib/alias-preflight-auto.mjs';
import { db, configureUtcTimestampParsing } from '@ipodhan/shared';
import { sql } from 'drizzle-orm';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { documentPath, getStoreDir } from '../src/services/document-store.js';
import { extractCoverText } from '../src/services/pdf-cover-text.js';
import { replayCoverCheck, type CoverReplayVerdict } from './lib/cover-name-replay.js';

configureUtcTimestampParsing();

function flag(name: string, fallback: string): string {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1]!.startsWith('--') ? process.argv[i + 1]! : fallback;
}

interface DocRow {
  id: string;
  ipo_id: string;
  type: string;
  sha256: string;
  slug: string;
  company_name: string;
  url: string | null;
}

const REFETCH_GAP_MS = 1500;
const REFETCH_TIMEOUT_MS = 45_000;

/** Read-only GET of a purged document's source URL, capped by size; null when it cannot be had. */
async function refetchPdf(url: string, maxBytes: number): Promise<Buffer | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(REFETCH_TIMEOUT_MS), headers: { 'user-agent': 'Mozilla/5.0 (compatible; IPODhanReplay)' } });
    if (!res.ok) return null;
    const len = Number(res.headers.get('content-length') ?? 0);
    if (len > maxBytes) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length > maxBytes || buf.subarray(0, 5).toString() !== '%PDF-' ? null : buf;
  } catch {
    return null;
  }
}

async function main(): Promise<void> {
  const maxBytes = Number(flag('--max-mb', '40')) * 1024 * 1024;
  const limit = Number(flag('--limit', '100000'));
  const refetchLimit = Number(flag('--refetch-limit', '0'));
  const types = flag('--type', '').split(',').map((s) => s.trim()).filter(Boolean);
  const storeDir = getStoreDir();
  console.log(`replay-cover-name-check (read-only) storeDir=${storeDir} maxMb=${maxBytes / 1048576} types=${types.join(',') || 'all'}`);

  const rows = (
    await db.execute(sql`
      SELECT d.id, d.ipo_id, d.type::text AS type, d.sha256, d.url, i.slug, i.company_name
        FROM documents d JOIN ipos i ON i.id = d.ipo_id
       WHERE d.is_active IS NOT FALSE AND d.sha256 IS NOT NULL
       ORDER BY i.slug, d.type`)
  ).rows as unknown as DocRow[];

  const counts: Record<string, number> = { considered: 0, file_missing: 0, too_large: 0, no_text_layer: 0, extract_failed: 0, refetched: 0, refetch_failed: 0 };
  let refetchTried = 0;
  const verdicts: Record<CoverReplayVerdict, number> = { both_pass: 0, newly_refused: 0, both_refuse: 0, newly_passes: 0 };
  const flagged: string[] = [];
  const bothRefuse: string[] = [];
  let done = 0;

  for (const r of rows) {
    if (types.length > 0 && !types.includes(r.type)) continue;
    if (done >= limit) break;
    counts.considered++;
    const file = documentPath(r.ipo_id, r.type, r.sha256, storeDir);
    let pdf: Buffer | null = null;
    try {
      const size = fs.statSync(file).size;
      if (size > maxBytes) {
        counts.too_large++;
        continue;
      }
      pdf = fs.readFileSync(file);
    } catch {
      counts.file_missing++;
      if (refetchTried < refetchLimit && r.url && /^https?:\/\//i.test(r.url)) {
        refetchTried++;
        await new Promise((res) => setTimeout(res, REFETCH_GAP_MS));
        pdf = await refetchPdf(r.url, maxBytes);
        if (pdf) counts.refetched++;
        else counts.refetch_failed++;
      }
      if (!pdf) continue;
    }
    done++;
    const cover = await extractCoverText(pdf);
    if (cover.usable === false) {
      counts[cover.reason]++;
      continue;
    }
    const v = replayCoverCheck(cover.text, r.company_name);
    verdicts[v]++;
    const line = `${r.slug} (stored "${r.company_name}") ${r.type} ${r.sha256.slice(0, 8)} cover: ${cover.text.replace(/\s+/g, ' ').slice(0, 220)}`;
    if (v === 'newly_refused') flagged.push(line);
    if (v === 'both_refuse') bothRefuse.push(line);
  }

  console.log(`\ndocuments listed: ${rows.length}; ${JSON.stringify(counts)}`);
  console.log(`verdicts on documents with a usable cover: ${JSON.stringify(verdicts)}`);
  console.log(`\nNEWLY REFUSED by the exact check (passed the 60% check): ${flagged.length}`);
  for (const l of flagged) console.log(`  ${l}`);
  console.log(`\nREFUSED BY BOTH (stored although the old check refuses: how they got in is a separate reading): ${bothRefuse.length}`);
  for (const l of bothRefuse) console.log(`  ${l}`);
  console.log(`\nRESULT newly_refused=${flagged.length} considered=${counts.considered} read=${done}`);
}

const isMain = import.meta.url === pathToFileURL(process.argv[1] ?? '').href;
if (isMain) {
  main()
    .then(() => process.exit(0))
    .catch((err) => {
      const cause = err instanceof Error && err.cause instanceof Error ? err.cause.message : undefined;
      console.error(`[replay-cover-name-check] failed: ${err instanceof Error ? err.message : String(err)}`, cause ? `cause: ${cause}` : '');
      process.exit(1);
    });
}
