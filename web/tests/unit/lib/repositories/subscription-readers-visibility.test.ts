import { readFileSync } from 'fs';
import { resolve } from 'path';
import { describe, expect, it } from 'vitest';

/**
 * Every query that hands a subscription figure to a reader applies readerVisibleSubscription(), so a
 * one-exchange book or an all-zero reading cannot reach one page while another hides it.
 */
const READERS = [
  'web/lib/repositories/ipo-repository.ts',
  'web/lib/repositories/subscription-repository.ts',
  'web/lib/services/ipo-scoring-realtime.ts',
  'web/app/api/ipos/listings/route.ts',
  'packages/shared/src/repositories/ipo-repository.ts',
];
const READ = /from\(subscriptions\)|FROM subscriptions\b/g;

describe('reader queries on subscriptions', () => {
  it.each(READERS)('%s filters every read', (file) => {
    const source = readFileSync(resolve(__dirname, '../../../../..', file), 'utf8');
    const reads = [...source.matchAll(READ)];
    expect(reads.length).toBeGreaterThan(0);
    for (const read of reads) {
      // The condition sits in the same statement, or in a `conditions` list built just above it.
      const around = source.slice(Math.max(0, read.index - 700), read.index + 250);
      expect(around, `unfiltered read at offset ${read.index} of ${file}`).toContain('readerVisibleSubscription()');
    }
  });
});
