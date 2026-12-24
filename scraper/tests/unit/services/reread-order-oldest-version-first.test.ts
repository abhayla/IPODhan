/**
 * OD-330: a new reader version makes every filing pending again. The queue must go to the ones read
 * longest ago, or the same tail is never reached. Runs the real selection and visit order.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('@ipodhan/shared', () => ({ db: { execute: vi.fn() } }));

import {
  selectRereadCandidates,
  orderForRereads,
  rereadVisits,
  type StoredReadDocument,
  type RereadIpoRow,
} from '../../../src/services/document-cycle.js';
import type { StoredFileState } from '../../../src/services/document-store.js';
import { EXTRACTOR_VERSION_PREFIX } from '../../../src/services/extractor-version-floors.js';

const NOW = new Date('2026-12-24T08:30:00Z');
const version = (suffix: string): string => `${EXTRACTOR_VERSION_PREFIX}${suffix}`;

const ipo = (id: string, status: string, openDate: string, closeDate: string): RereadIpoRow => ({
  id, companyName: id, slug: id, segment: 'MAINBOARD', status, openDate, closeDate, purgeInputs: null,
});
const listed = (n: number): RereadIpoRow => ipo(`listed-${n}`, 'LISTED', '2026-12-01', `2026-12-${String(10 + n).padStart(2, '0')}`);

/** `read` holds each document's recorded version, keyed `<ipo>/<type>`. Every document is below the floor. */
function queue(rows: RereadIpoRow[], read: Map<string, string | null>, types: string[] = ['RHP'], unstampable = new Set<string>()) {
  const docs = new Map<string, StoredReadDocument[]>(rows.map((r) => [r.id, types.map((type) => ({
    ipoId: r.id, type, extractionStatus: 'COMPLETED', purgedUnread: false, sha256: r.id.padEnd(64, '0'),
    recordedVersion: read.get(`${r.id}/${type}`) ?? null, stampable: !unstampable.has(r.id),
  }))]));
  const { candidates } = selectRereadCandidates(rows, docs, {
    now: NOW, retentionDays: 7, maxRetentionDays: 30, storeDir: '/s',
    fileState: (): StoredFileState => ({ kind: 'present' }),
  });
  const byId = new Map(candidates.map((c) => [c.id, c]));
  return rereadVisits(orderForRereads(candidates, byId), byId);
}
const finals = (visits: ReturnType<typeof queue>) => visits.filter((v) => v.finalsOnly).map((v) => v.ipo.id);

describe('OD-330: the filing read at the oldest version goes first', () => {
  const rows = [1, 2, 3, 4, 5, 6].map(listed);

  it('two version changes in a row still reach every listed IPO', () => {
    const read = new Map<string, string | null>(rows.map((r) => [`${r.id}/RHP`, version('0001a')]));
    const reached = new Set<string>();
    // Each version lives long enough for two reads only.
    for (const current of ['0001b', '0001c', '0001d']) {
      for (const id of finals(queue(rows, read)).slice(0, 2)) {
        read.set(`${id}/RHP`, version(current));
        reached.add(id);
      }
    }
    expect([...reached].sort()).toEqual(rows.map((r) => r.id));
  });

  it('a filing never stamped with a version goes before one read at any version', () => {
    const read = new Map<string, string | null>(rows.slice(1).map((r) => [`${r.id}/RHP`, version('0001a')]));
    expect(finals(queue(rows, read))[0]).toBe('listed-1');
  });

  it('a filing whose read cannot be stamped does not hold the head of the queue', () => {
    const read = new Map<string, string | null>(rows.slice(1).map((r) => [`${r.id}/RHP`, version('0001a')]));
    expect(finals(queue(rows, read, ['RHP'], new Set(['listed-1']))).at(-1)).toBe('listed-1');
  });

  it('drafts left at an old version do not pull an IPO whose final filing was just read to the front', () => {
    const read = new Map<string, string | null>(rows.flatMap((r) => [
      [`${r.id}/RHP`, version('0001b')] as const,
      [`${r.id}/DRHP`, version('0001a')] as const,
    ]));
    read.set('listed-1/RHP', version('0001a'));
    read.set('listed-1/DRHP', version('0001b'));
    expect(finals(queue(rows, read, ['RHP', 'DRHP']))[0]).toBe('listed-1');
  });

  it('open and upcoming IPOs still come before every listed one, and older closed ones after', () => {
    const open = ipo('open-now', 'OPEN', '2026-12-23', '2026-12-28');
    const older = ipo('older', 'LISTED', '2026-09-01', '2026-09-03');
    const read = new Map<string, string | null>([['open-now/RHP', version('0001c')], ['listed-1/RHP', version('0001a')]]);
    const visits = queue([older, listed(1), open], read);
    expect(finals(visits)).toEqual(['open-now', 'listed-1']);
    expect(visits.filter((v) => !v.finalsOnly).map((v) => v.ipo.id)).toEqual(['open-now', 'listed-1', 'older']);
  });
});
