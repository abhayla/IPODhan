import { readFileSync } from 'fs';
import { resolve } from 'path';
import { describe, expect, it } from 'vitest';

/**
 * W5 (E-W6-winner-engine): the one-shot scraper always ends in process.exit, so the shadow counters
 * (under 100 writes per door) are only ever logged by the exit hook. Source-text check, same style as the
 * other index-*-wiring tests; the flush itself is tested in packages/shared (shadow-winner-compare.test.ts).
 */
describe('scraper shadow counter flush', () => {
  const src = readFileSync(resolve(__dirname, '../../src/index.ts'), 'utf8');

  it('imports flushShadowCounters from the shared write-path', () => {
    expect(src).toMatch(/import \{ flushShadowCounters \} from '@ipodhan\/shared\/write-path'/);
  });

  it('flushes the counters on process exit', () => {
    expect(src).toMatch(/process\.on\('exit', \(\) => flushShadowCounters\(\)\)/);
  });

  it('every signal exit handler finishes the shadow run after the lock release', () => {
    const handlers = src.split('const onSignal = ').slice(1);
    expect(handlers.length).toBeGreaterThanOrEqual(4);
    for (const h of handlers) expect(h.slice(0, 1800)).toMatch(/\.then\(\(\) => finishRunOnSignal\(\)\)\s*\.finally\(\(\) => process\.exit|\)\.then\(\(\) => finishRunOnSignal\(\)\)\.finally\(\(\) => process\.exit/);
  });
});
