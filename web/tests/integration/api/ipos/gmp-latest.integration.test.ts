/**
 * GET /api/ipos/[slug]/gmp/latest and GET /api/gmp/history/[ipoId] are retired (OD-172).
 *
 * Both routes answer 410 Gone with a body that names no grey market figure, so clients and
 * crawlers drop them instead of retrying. This file guards the removal: a route that starts
 * serving GMP data again fails here.
 */

import { describe, it, expect } from 'vitest';
import { GET as getLatestGmp } from '@/app/api/ipos/[slug]/gmp/latest/route';
import { GET as getGmpHistory } from '@/app/api/gmp/history/[ipoId]/route';

const RETIRED_ROUTES = [
  { name: 'GET /api/ipos/[slug]/gmp/latest', handler: getLatestGmp },
  { name: 'GET /api/gmp/history/[ipoId]', handler: getGmpHistory },
];

describe('Retired GMP routes (OD-172)', () => {
  for (const { name, handler } of RETIRED_ROUTES) {
    describe(name, () => {
      it('returns 410 Gone', async () => {
        const response = handler();
        expect(response.status).toBe(410);
      });

      it('returns the GONE error body and no GMP data', async () => {
        const body = await handler().json();
        expect(body).toEqual({
          success: false,
          error: { code: 'GONE', message: 'This data is no longer published.' },
        });
        expect(body).not.toHaveProperty('data');
        expect(JSON.stringify(body).toLowerCase()).not.toContain('gmp');
      });

      it('lets the 410 be cached for a day', async () => {
        const response = handler();
        expect(response.headers.get('Cache-Control')).toBe('public, max-age=86400');
      });
    });
  }
});
