/**
 * D104: ratios, net asset value and reserves the filing prints once, read by `scripts/kpi_unconfirmed.py` from the
 * stored page text. A reading is never stored or shown on its own: it only proves the same figure on the
 * Chittorgarh page. A reader that is busy, missing or failing throws: the IPO is left as it is and read again, since
 * "no readings" would take back ratios an earlier cycle proved.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withLowPriority } from '../utils/low-priority-spawn.js';
import { pythonBin } from '../utils/python-bin.js';
import type { FilingPages } from './chittorgarh-filing-proof.js';

export type ReadingField = 'roe' | 'ronw' | 'roce' | 'nav' | 'reserves';

export interface FilingReading {
  field: ReadingField;
  period_end: string;
  basis: 'consolidated' | 'standalone' | null;
  /** Reserves in crore, the others as printed. */
  value: number;
}

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../scripts/kpi_unconfirmed.py');
/** `box_lock.py`: another extractor holds the box. */
const BUSY_EXIT_CODE = 75;

export class FilingReadingsBusyError extends Error {
  constructor() {
    super('filing ratio reader skipped this cycle: another extractor holds the box lock (W-178c)');
    this.name = 'FilingReadingsBusyError';
  }
}

export function loadFilingReadings(pages: FilingPages, script: string = SCRIPT): FilingReading[] {
  if (pages.length === 0) return [];
  if (!existsSync(script)) throw new Error(`filing ratio reader missing: ${script}`);
  const wrapped = withLowPriority(pythonBin(), [script]);
  const run = spawnSync(wrapped.bin, wrapped.args, {
    input: JSON.stringify({ pages: pages.map((text, i) => ({ i, text })) }),
    encoding: 'utf8',
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    maxBuffer: 16 * 1024 * 1024,
    timeout: 5 * 60 * 1000,
  });
  if (run.status === BUSY_EXIT_CODE) throw new FilingReadingsBusyError();
  if (run.status !== 0) {
    throw new Error(`filing ratio reader exit ${run.status}: ${run.error?.message ?? (run.stderr ?? '').slice(-500)}`);
  }
  const parsed: unknown = JSON.parse(run.stdout);
  if (!Array.isArray(parsed)) throw new Error('filing ratio reader printed no list');
  return parsed as FilingReading[];
}

/**
 * Does the filing print exactly `value` for this figure and period? Every reading of that figure on that basis must
 * give it: two that differ prove nothing.
 */
export function readingProves(
  readings: readonly FilingReading[],
  field: ReadingField,
  periodEnd: string,
  consolidated: boolean | null,
  value: number,
): boolean {
  const basis = consolidated === null ? null : consolidated ? 'consolidated' : 'standalone';
  const same = readings.filter(
    (r) => r.field === field && r.period_end === periodEnd && (basis === null || r.basis === null || r.basis === basis),
  );
  return same.length > 0 && same.every((r) => Math.abs(r.value - value) <= 0.001);
}
