import { describe, it, expect } from 'vitest';
import { defaultSourceUrl } from '../../src/base/source-urls.js';
import { isWebApiSource } from '@ipodhan/shared/write-path';

describe('D48 source URLs', () => {
  it('every web/API source the gate recognises has a valid default URL', () => {
    for (const s of ['NSE', 'BSE', 'CHITTORGARH', 'MONEYCONTROL', 'API_FALLBACK', 'INVESTORGAIN_GMP'] as const) {
      expect(isWebApiSource(s)).toBe(true);
      expect(() => new URL(defaultSourceUrl(s))).not.toThrow();
    }
  });
  it('document and admin sources have no default URL (they carry quote + page or a reason)', () => {
    expect(defaultSourceUrl('DRHP')).toBe('');
    expect(defaultSourceUrl('ADMIN')).toBe('');
  });
});
