// Invariant for scripts/assert-repair-held.mjs (defect-fix-contract item 5; row E-fl-otherdoc):
// the number of active documents the repair's own decision marks as ANOTHER IPO's. It counts only
// the `cin` leg of the nightly floor (d_document_of_another_ipo) plus the `sha256` pairs whose
// stored cover decides an owner, never an undecided pair, so a pair the tool leaves on purpose does
// not read as a regression. The decision is scraper/src/services/shared-bytes-owner.ts, run by the tool
// itself: this module calls the tool's dry run and counts its FOREIGN lines.
//
// Needs the same database env as the runner (DATABASE_HOST + password, else DATABASE_URL): it ignores the
// pool assert-repair-held passes and runs the tool in scraper/ with the inherited environment.
// Module form: `export default async function(pool)` returning { count, details }.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const SCRAPER_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'scraper');

export function countForeignLines(output) {
  return output.split('\n').filter((l) => l.startsWith('FOREIGN ')).map((l) => l.trim());
}

export default async function documentOfAnotherIpoInvariant() {
  const out = execFileSync('npx', ['tsx', 'scripts/repair-foreign-documents.ts'], { cwd: SCRAPER_DIR, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  const lines = countForeignLines(out);
  return { count: lines.length, details: lines };
}
