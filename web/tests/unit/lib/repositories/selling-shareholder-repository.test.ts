import { describe, it, expect } from 'vitest';
import { CHITTORGARH_FILL_METHOD } from '@ipodhan/shared/utils/chittorgarh-fill';
import { SellingShareholderRepository } from '@/lib/repositories/selling-shareholder-repository';

/** A database that answers the rows query first and the field_sources query second. */
function repository(ids: string[], filled: string[]) {
  const rows = ids.map((id) => ({ id }));
  const marks = [{ source: 'CHITTORGARH', dataLineage: { method: CHITTORGARH_FILL_METHOD, value: filled.join(',') } }];
  const answers = [rows, marks];
  const db = {
    select: () => {
      const answer = answers.shift();
      const chain: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve(answer).then(ok) };
      for (const step of ['from', 'where', 'orderBy', 'limit']) chain[step] = () => chain;
      return chain;
    },
  };
  const redis = { get: async () => null, set: async () => 'OK', setex: async () => 'OK' };
  return new SellingShareholderRepository(db as never, redis as never);
}

describe('SellingShareholderRepository (OD-333)', () => {
  it('says a list mixed by a merge still holds filled rows, though it is not the filled list', async () => {
    const list = await repository(['a', 'c'], ['a', 'b']).listByIpo('ipo-1');
    expect(list.fromChittorgarh).toBe(false);
    expect(list.hasChittorgarhRows).toBe(true);
  });

  it('holds no filled row once a document read replaced them', async () => {
    expect((await repository(['c', 'd'], ['a', 'b']).listByIpo('ipo-1')).hasChittorgarhRows).toBe(false);
  });

  it('knows the list the fill wrote', async () => {
    const list = await repository(['b', 'a'], ['a', 'b']).listByIpo('ipo-1');
    expect(list.fromChittorgarh).toBe(true);
    expect(list.hasChittorgarhRows).toBe(true);
  });
});
