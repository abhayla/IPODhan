/**
 * Review finding: under the flipped `issue-size` policy, the DRHP-only grant must not open
 * self-refresh to the websites the manifest ranks (CHITTORGARH-vs-CHITTORGARH keeps the stored value, OD-73/OD-75).
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../src/config/feature-flags.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/config/feature-flags.js')>()),
  FEATURE_FLAGS: {
    ...(await importOriginal<typeof import('../../../src/config/feature-flags.js')>()).FEATURE_FLAGS,
    ENABLE_POLICY_WRITER: true,
  },
}));

describe('document refresh grant on the policy path', () => {
  it('DRHP may refresh issueSize, CHITTORGARH and ADMIN may not', async () => {
    const { allowsSameSourceRefresh } = await import('../../../src/config/field-priority-matrix.js');
    expect(allowsSameSourceRefresh('issueSize', 'DRHP', 'ipos')).toBe(true);
    expect(allowsSameSourceRefresh('issueSize', 'CHITTORGARH', 'ipos')).toBe(false);
    expect(allowsSameSourceRefresh('issueSize', 'ADMIN', 'ipos')).toBe(false);
  });
});
