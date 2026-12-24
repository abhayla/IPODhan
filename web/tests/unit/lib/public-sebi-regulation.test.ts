/**
 * OD-338: a citation from the other ICDR chapter is never served. Real stored rows on 25 Dec 2026:
 * three SME IPOs holding "Regulation 6(1)", served by the detail page and `/api/calendar/SME`.
 */
import { describe, it, expect } from 'vitest';
import { IPORepository } from '@/lib/repositories/ipo-repository';
import { toPublicIpo } from '@/lib/db/public-ipo-view';

const row = (segment: string, cited: string) => ({ segment, ipoDetails: { sebiRegulationCited: cited } });

const calendarDb = (segment: string, cited: string) => {
  const rows = [{ ipo: { id: '1', segment }, ipoDetails: { sebiRegulationCited: cited } }];
  const chain: Record<string, unknown> = {};
  for (const step of ['select', 'from', 'leftJoin', 'where']) chain[step] = () => chain;
  chain.orderBy = async () => rows;
  return chain as never;
};

describe.each([
  ['SME', 'Regulation 6(1)', null],
  ['SME', 'Regulation 253(1)', 'Regulation 253(1)'],
  ['MAINBOARD', 'Regulation 6(1)', 'Regulation 6(1)'],
  ['MAINBOARD', 'Regulation 229(2)', null],
])('%s row holding "%s"', (segment, cited, served) => {
  it('the detail read', () => {
    expect(toPublicIpo(row(segment, cited)).ipoDetails.sebiRegulationCited).toBe(served);
  });

  it('the calendar read', async () => {
    const repo = new IPORepository(calendarDb(segment, cited), {} as never);
    const [ipo] = await repo.findAllWithDetails({ category: [segment] });
    expect(ipo.ipoDetails?.sebiRegulationCited).toBe(served);
  });
});
