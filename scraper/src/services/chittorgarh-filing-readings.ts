/**
 * D104: ratios, net asset value and reserves the filing prints once, read by `scripts/kpi_unconfirmed.py` from the
 * stored page text. A reading is never stored or shown on its own: it only proves the same figure on the
 * Chittorgarh page. Until that script is deployed, and whenever it fails, there are none and the cells stay blank.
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

export function loadFilingReadings(
  pages: FilingPages,
  logger: { warn(o: object, m: string): void },
  script: string = SCRIPT,
): FilingReading[] {
  if (pages.length === 0 || !existsSync(script)) return [];
  const wrapped = withLowPriority(pythonBin(), [script]);
  const run = spawnSync(wrapped.bin, wrapped.args, {
    input: JSON.stringify({ pages: pages.map((text, i) => ({ i, text })) }),
    encoding: 'utf8',
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    maxBuffer: 16 * 1024 * 1024,
    timeout: 60_000,
  });
  try {
    if (run.status !== 0) throw new Error(`exit ${run.status}: ${run.error?.message ?? (run.stderr ?? '').slice(-500)}`);
    const parsed = JSON.parse(run.stdout) as FilingReading[];
    if (!Array.isArray(parsed)) throw new Error('not a list');
    return parsed;
  } catch (err) {
    logger.warn({ err }, 'chittorgarh value fill: filing readings unreadable, ratios stay blank');
    return [];
  }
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
