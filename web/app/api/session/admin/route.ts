/**
 * GET /api/session/admin -- does THIS browser carry a valid admin session? (A32)
 *
 * Public pages ask this once to decide whether to show the admin-only Edit link (spec 9.2 item 14,
 * OD-110). It lives outside /api/admin on purpose: the admin gate answers 401 to a visitor with no
 * session, which showed up as a failed request on every public page (the prod-verify sweep counts any
 * failed same-origin request as a page failure). Here a visitor gets 200 with `success: false`.
 *
 * Nothing new is exposed: the caller learns only whether its own cookie is a valid session, the same
 * fact the 401 versus 200 of /api/admin/auth/me already told it. The cookie is the only credential
 * read (never the machine Bearer token). The response carries the private headers (#1346) itself: Cloudflare
 * caches /api GETs even with `Cache-Control: no-store`, and middleware adds them only for /api/admin paths or a
 * request that already has the cookie, so a visitor's `success: false` would be cached and served to a signed-in
 * admin, hiding the Edit link.
 */
import { NextResponse } from 'next/server';
import { getAdminSessionFromCookies } from '@/lib/admin-accounts/admin-session';
import { applyPrivateResponseHeaders } from '@/lib/security/private-response-headers';

export const dynamic = 'force-dynamic';

export async function GET() {
  const admin = await getAdminSessionFromCookies();
  const response = NextResponse.json(
    admin
      ? { success: true, data: { adminId: admin.adminId, adminName: admin.adminName, isOwner: admin.isOwner } }
      : { success: false, data: null }
  );
  applyPrivateResponseHeaders(response.headers);
  return response;
}
