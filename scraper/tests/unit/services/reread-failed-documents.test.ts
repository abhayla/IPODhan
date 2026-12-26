/**
 * E-docs-never-retried: a FAILED or MANUAL_REVIEW document is admitted again by its gate after a reader
 * version change, but nothing visited its IPO once it left the live window, so it was never tried again
 * (Monomark's RHP, parked at 2026-09-03; Matangi's and Foodlink's anchor reports).
 */
import { describe, it, expect } from 'vitest';
import { selectRereadCandidates, orderForRereads, type StoredReadDocument, type RereadIpoRow } from '../../../src/services/document-cycle.js';
import { EXTRACTOR_VERSION, withBlockedVersion, withFailedVersion } from '../../../src/services/filing-auto-persist.js';

const NOW = new Date('2026-12-26T06:00:00Z');
const OLD = 'extract_filing.py@2026-09-03';
const ipo = (id: string, status: string, openDate: string, closeDate: string, listingDate: string): RereadIpoRow => ({
  id, companyName: id, slug: id, segment: 'SME', status, openDate, closeDate, listingDate, purgeInputs: null,
});
const monomark = ipo('monomark', 'LISTED', '2026-12-02', '2026-12-04', '2026-12-09');
const open = ipo('open', 'OPEN', '2026-12-24', '2026-12-29', '2027-01-04');
const old = ipo('old', 'LISTED', '2026-09-01', '2026-09-03', '2026-09-08');

const failed = (ipoId: string, type: string, extra: Partial<StoredReadDocument> = {}): StoredReadDocument => ({
  ipoId, type, extractionStatus: 'FAILED', purgedUnread: false, sha256: ipoId.padEnd(64, '0'), recordedVersion: null,
  documentId: `${ipoId}-${type}`, extractionError: withFailedVersion('could not read', OLD), ...extra,
});
const parked = (ipoId: string, type: string): StoredReadDocument =>
  failed(ipoId, type, { extractionStatus: 'MANUAL_REVIEW', extractionError: withBlockedVersion('blocked_after_10_attempts', OLD) });

const select = (rows: RereadIpoRow[], docs: StoredReadDocument[], present = true) =>
  selectRereadCandidates(rows, new Map(rows.map((r) => [r.id, docs.filter((d) => d.ipoId === r.id)])), {
    now: NOW, storeDir: '/s', fileState: () => (present ? { kind: 'present' } : { kind: 'absent' }),
  });
const ids = (list: ReadonlyArray<{ id: string }> = []) => list.map((c) => c.id);

describe('failed documents are tried again after a reader version change', () => {
  it('lists FAILED and MANUAL_REVIEW filings of an IPO outside the live window', () => {
    expect(ids(select([monomark], [parked('monomark', 'RHP')]).candidates)).toEqual(['monomark']);
    expect(ids(select([monomark], [failed('monomark', 'RHP')]).candidates)).toEqual(['monomark']);
  });

  it('reads upcoming and open issues before listed ones', () => {
    const sel = select([old, monomark, open], [failed('old', 'RHP'), failed('monomark', 'RHP'), failed('open', 'RHP')]);
    const byId = new Map(sel.candidates.map((c) => [c.id, c]));
    expect(ids(orderForRereads(sel.candidates, byId))).toEqual(['open', 'monomark', 'old']);
  });

  it('gives one try per reader version, and never un-parks a row held by a person', () => {
    const tried = failed('monomark', 'RHP', { extractionError: withFailedVersion('could not read', EXTRACTOR_VERSION) });
    const stillParked = failed('monomark', 'RHP', {
      extractionStatus: 'MANUAL_REVIEW', extractionError: withBlockedVersion('could not read', EXTRACTOR_VERSION),
    });
    const operator = failed('monomark', 'RHP', { extractionStatus: 'MANUAL_REVIEW', extractionError: 'held by hand' });
    for (const d of [tried, stillParked, operator]) expect(select([monomark], [d]).candidates).toEqual([]);
  });

  it('does not download a purged file again for a failed document (that would overwrite its reason)', () => {
    const sel = select([monomark], [failed('monomark', 'RHP')], false);
    expect(sel.candidates).toEqual([]);
    expect(sel.purgedCurrent).toEqual([]);
    expect(sel.skippedNoFileIds).toEqual(['monomark-RHP']);
  });

  it('does not hold the files from the purge for a retry, only for a version re-read (OD-279)', () => {
    const retryOnly = select([monomark], [failed('monomark', 'RHP'), failed('monomark', 'ANCHOR_ALLOCATION_REPORT')]);
    expect(retryOnly.candidates[0].holdsFiles).toBe(false);
    const withReread = select([monomark], [
      failed('monomark', 'RHP'),
      failed('monomark', 'DRHP', { extractionStatus: 'COMPLETED', extractionError: null, recordedVersion: OLD }),
    ]);
    expect(withReread.candidates[0].holdsFiles).toBe(true);
  });

  it('lists failed anchor reports of every IPO, apart from the filing retries', () => {
    const sel = select([old, monomark], [
      parked('monomark', 'ANCHOR_ALLOCATION_REPORT'),
      failed('old', 'ANCHOR_ALLOCATION_REPORT'),
    ]);
    expect(sel.candidates).toEqual([]);
    expect(ids(sel.anchors).sort()).toEqual(['monomark', 'old']);
  });
});
