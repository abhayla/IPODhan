/**
 * W11-02: the nightly check s_settled_field_rewritten must allow exactly the window the save step allows.
 */
import { describe, it, expect } from 'vitest';
import { inDocumentRefreshWindow as writer, documentOrderForField } from '../../../src/config/field-priority-matrix.js';
// @ts-expect-error plain ESM script library, no types
import { inDocumentRefreshWindow as check, documentOrderOfSettledField, SETTLED_FIELD_COLUMNS } from '../../../../scripts/lib/detection-floor-checks.mjs';

describe('the nightly rewrite check uses the save step window', () => {
  const statuses = ['UPCOMING', 'OPEN', 'CLOSED', 'LISTED', 'WITHDRAWN', 'POSTPONED', null];
  const listings = [null, '2026-12-31', '2026-12-25', '2026-12-24', '2026-12-23', '2026-11-01'];
  // 20:00Z on the 30th is already the 31st in India.
  const writes = ['2026-12-30 06:00:00', '2026-12-30 20:00:00'];

  it.each(writes)('agrees on every status and listing date for a write at %s UTC', (updatedAt) => {
    for (const status of statuses) {
      for (const listingDate of listings) {
        expect([status, listingDate, check({ status, listingDate, updatedAt })]).toEqual([
          status, listingDate, writer(status, listingDate, new Date(`${updatedAt.replace(' ', 'T')}Z`)),
        ]);
      }
    }
  });

  it('ranks two documents by the save step order for every settled field', () => {
    for (const field of Object.keys(SETTLED_FIELD_COLUMNS)) {
      expect([field, documentOrderOfSettledField(field)]).toEqual([field, documentOrderForField(field, 'ipos')]);
    }
  });
});
