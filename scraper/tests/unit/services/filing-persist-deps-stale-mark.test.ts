// OD-340: marking an advert's list stale must not reset any reader version, or stated ROE/RoNW go blank.
import { describe, it, expect, vi } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';

const run: string[] = [];
vi.mock('@ipodhan/shared', async (load) => ({
  ...(await load<typeof import('@ipodhan/shared')>()),
  db: { execute: async (query: never) => void run.push(new PgDialect().sqlToQuery(query).sql) },
}));

describe('markReceiptsStale', () => {
  it('writes the receipts only and leaves document_fetch_state alone', async () => {
    const { makeOcrPrecedenceReader } = await import('../../../src/services/filing-persist-deps.js');
    await makeOcrPrecedenceReader().markReceiptsStale!('00000000-0000-4000-8000-000000000001', 'promoters');
    expect(run).toHaveLength(1);
    expect(run[0]).toContain('UPDATE document_field_receipts');
    expect(run[0]).not.toContain('document_fetch_state');
  });
});
