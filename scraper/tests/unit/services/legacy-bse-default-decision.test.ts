import { describe, it, expect } from 'vitest';
import {
  decideLegacyLot, decideLegacySegment, decideLegacyIssueSize, SEGMENT_PROOF_MIN_SIZE, type Provenance,
} from '../../../src/services/legacy-bse-default-decision.js';

const bse: Provenance = { source: 'BSE', hasLineage: false, hasWitnesses: false, verdict: null };
const none: Provenance = { source: null, hasLineage: false, hasWitnesses: false, verdict: null };

describe('legacy BSE default decision', () => {
  it('blanks lot 100 written by BSE with no corroboration (AAA Technologies shape)', () => {
    expect(decideLegacyLot(100, bse)).toBe('BLANK');
  });
  it('keeps lot 100 when corroborated, from another source, or when the lot is not the default', () => {
    expect(decideLegacyLot(100, { ...bse, hasWitnesses: true })).toBe('KEEP');
    expect(decideLegacyLot(100, { ...bse, verdict: 'CONFIRMED' })).toBe('KEEP');
    expect(decideLegacyLot(100, { ...bse, hasLineage: true })).toBe('KEEP');
    expect(decideLegacyLot(100, { ...bse, source: 'CHITTORGARH' })).toBe('KEEP');
    expect(decideLegacyLot(100, { ...bse, source: 'ADMIN' })).toBe('KEEP');
    expect(decideLegacyLot(69, bse)).toBe('KEEP');
    expect(decideLegacyLot(null, bse)).toBe('KEEP');
  });
  it('blanks an unprovenanced MAINBOARD on a small issue, keeps it when the size proves mainboard', () => {
    expect(decideLegacySegment('MAINBOARD', '100000000', none, true)).toBe('BLANK');
    expect(decideLegacySegment('MAINBOARD', null, none, true)).toBe('BLANK');
    expect(decideLegacySegment('MAINBOARD', String(SEGMENT_PROOF_MIN_SIZE), none, true)).toBe('KEEP');
    expect(decideLegacySegment('MAINBOARD', '40200000000', none, true)).toBe('KEEP'); // Windlas ~402 Cr
  });
  it('never touches a segment with provenance, an SME value or a null segment', () => {
    expect(decideLegacySegment('MAINBOARD', '100000000', { ...none, source: 'NSE' }, true)).toBe('KEEP');
    expect(decideLegacySegment('MAINBOARD', '100000000', { ...none, source: 'ADMIN' }, true)).toBe('KEEP');
    expect(decideLegacySegment('SME', '100000000', none, true)).toBe('KEEP');
    expect(decideLegacySegment(null, '100000000', none, true)).toBe('KEEP');
  });
  it('a size or round number alone never blanks: no anchored lot means the segment stays; a second source vetoes the lot', () => {
    expect(decideLegacySegment('MAINBOARD', '100000000', none, false)).toBe('KEEP');
    expect(decideLegacyLot(100, bse, true)).toBe('KEEP');
  });
  it('blanks a whole-crore BSE issue size only inside a blanked bundle', () => {
    expect(decideLegacyIssueSize('100000000', bse, true)).toBe('BLANK');
    expect(decideLegacyIssueSize('100000000', bse, false)).toBe('KEEP');
    expect(decideLegacyIssueSize('102300000', bse, true)).toBe('KEEP');
    expect(decideLegacyIssueSize('100000000', { ...bse, source: 'CHITTORGARH' }, true)).toBe('KEEP');
    expect(decideLegacyIssueSize('100000000', { ...bse, hasWitnesses: true }, true)).toBe('KEEP');
    expect(decideLegacyIssueSize(null, bse, true)).toBe('KEEP');
  });
});
