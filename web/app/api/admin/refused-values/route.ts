/**
 * Values the checks refused (document reading PR 1d).
 * GET -> {items: the newest open refusals, live IPOs first, total}
 * Authentication: withAdminAuth. Read only.
 */
import { NextResponse } from 'next/server';
import { withAdminAuth } from '@/lib/middleware/admin-auth';
import { apiErrorResponse } from '@/lib/errors/api-error-response';
import { listRefusedValues } from '@/lib/admin/refused-values';

export const GET = withAdminAuth(async () => {
  try {
    return NextResponse.json({ success: true, data: await listRefusedValues() });
  } catch (error) {
    return apiErrorResponse(error, '/api/admin/refused-values');
  }
});
