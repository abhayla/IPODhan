/**
 * E-anchor-reports-never-reread: an anchor reader fix never reached a stored report of an IPO outside the
 * live window, because the re-read selection took filing documents only (Fibe showed 42.43 for 424.32 Cr
 * after the reader was fixed).
 */
import { describe, it, expect } from 'vitest';
import { selectRereadCandidates, type StoredReadDocument, type RereadIpoRow } from '../../../src/services/document-cycle.js';
import { EXTRACTOR_VERSION, rereadSinceFor } from '../../../src/services/extractor-version-floors.js';

const NOW = new Date('2026-12-25T06:00:00Z');
const ipo = (id: string, status: string, openDate: string, closeDate: string, listingDate: string): RereadIpoRow => ({
  id, companyName: id, slug: id, segment: 'MAINBOARD', status, openDate, closeDate, listingDate, purgeInputs: null,
});
const anchor = (ipoId: string, recordedVersion: string | null, extra: Partial<StoredReadDocument> = {}): StoredReadDocument => ({
  ipoId, type: 'ANCHOR_ALLOCATION_REPORT', extractionStatus: 'COMPLETED', purgedUnread: false, sha256: ipoId.padEnd(64, '0'), recordedVersion, ...extra,
});
const before = 'extract_filing.py@2026-12-13';
const select = (rows: RereadIpoRow[], docs: StoredReadDocument[], present = true) =>
  selectRereadCandidates(rows, new Map(rows.map((r) => [r.id, docs.filter((d) => d.ipoId === r.id)])), {
    now: NOW, storeDir: '/s', fileState: () => (present ? { kind: 'present' } : { kind: 'absent' }),
  });

const fibe = ipo('fibe', 'LISTED', '2026-12-10', '2026-12-14', '2026-12-17');
const open = ipo('open', 'OPEN', '2026-12-24', '2026-12-29', '2027-01-04');
const old = ipo('old', 'LISTED', '2026-09-01', '2026-09-03', '2026-09-08');

describe('stored anchor reports read before the anchor reader changed', () => {
  it('are listed for current IPOs, apart from the filing re-reads', () => {
    const sel = select([fibe, open, old], [anchor('fibe', before), anchor('open', before), anchor('old', before)]);
    expect(sel.anchors!.map((c) => c.id)).toEqual(['fibe', 'open']);
    expect(sel.candidates).toEqual([]);
  });

  it('are not listed once read at the anchor floor, when unrecordable, superseded, or with no file', () => {
    expect(select([fibe], [anchor('fibe', rereadSinceFor('ANCHOR_ALLOCATION_REPORT'))]).anchors).toEqual([]);
    expect(select([fibe], [anchor('fibe', null, { stampable: false })]).anchors).toEqual([]);
    expect(select([fibe], [anchor('fibe', before, { isActive: false })]).anchors).toEqual([]);
    expect(select([fibe], [anchor('fibe', before, { extractionStatus: 'FAILED', extractionError: `bad table @failed-at:${EXTRACTOR_VERSION}` })]).anchors).toEqual([]);
    expect(select([fibe], [anchor('fibe', before)], false).anchors).toEqual([]);
  });
});
