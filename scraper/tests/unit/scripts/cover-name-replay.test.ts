import { describe, it, expect } from 'vitest';
import { legacyCoverNamesCompany, replayCoverCheck } from '../../../scripts/lib/cover-name-replay';

describe('cover-name replay (OD-196)', () => {
  it('the legacy rule passes a near-twin that the exact rule refuses', () => {
    const cover = 'RED HERRING PROSPECTUS Shree Ram Industries Limited';
    expect(legacyCoverNamesCompany(cover, 'Shree Ram Infra Industries Limited')).toBe(true);
    expect(replayCoverCheck(cover, 'Shree Ram Infra Industries Limited')).toBe('newly_refused');
  });
  it('a cover that prints the name passes both; a different company fails both', () => {
    expect(replayCoverCheck('SKYWAYS AIR SERVICES LIMITED', 'Skyways Air Services Ltd.')).toBe('both_pass');
    expect(replayCoverCheck('Madhur Knit Crafts Limited', 'Skyways Air Services Limited')).toBe('both_refuse');
  });
  it('a different word of 5+ letters beyond one edit is newly refused', () => {
    expect(replayCoverCheck('Acme Infrastructure Technologies Limited', 'Acme Infra Technologies Limited')).toBe('newly_refused');
  });
  it('a one-letter spelling variant stays accepted', () => {
    expect(replayCoverCheck('SOBO FILMS HOLDING LIMITED', 'Sobo Films Holdings Ltd.')).toBe('both_pass');
  });
});
