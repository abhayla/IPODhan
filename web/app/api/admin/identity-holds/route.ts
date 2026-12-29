/**
 * Held identity claims (OD-256).
 * GET  -> {open: every open claim with its age, closed: the last 20, limits}
 * POST {action: 'decide', id, note, outcome?: 'same' | 'different', ipoId?} or {action: 'limit', key, value, note}
 * Authentication: withAdminAuth for GET; POST is session only (the machine token is refused).
 */
import { NextRequest, NextResponse } from 'next/server';
import { withAdminAuth, withAdminSessionAuth } from '@/lib/middleware/admin-auth';
import { apiErrorResponse } from '@/lib/errors/api-error-response';
import { DECISION_NOTE_MIN, HOLD_NOT_OPEN, decideIdentityHold, listIdentityHolds, listIdentityLimits, saveIdentityLimit, type HoldDecision } from '@/lib/admin/identity-holds';

const bad = (message: string, status = 400) => NextResponse.json({ success: false, error: message }, { status });

export const GET = withAdminAuth(async () => {
  try {
    return NextResponse.json({ success: true, data: { ...(await listIdentityHolds()), limits: await listIdentityLimits(), noteMin: DECISION_NOTE_MIN } });
  } catch (error) {
    return apiErrorResponse(error, '/api/admin/identity-holds');
  }
});

export const POST = withAdminSessionAuth(async (request: NextRequest, admin) => {
  try {
    const b = (await request.json()) as { action?: string; id?: string; key?: string; value?: unknown; note?: string; outcome?: unknown; ipoId?: unknown };
    const note = typeof b.note === 'string' ? b.note.trim() : '';
    if (note.length < DECISION_NOTE_MIN || note.length > 500) return bad(`a note of ${DECISION_NOTE_MIN} to 500 characters is required`);
    if (b.action === 'decide' && typeof b.id === 'string') {
      let decision: HoldDecision | undefined;
      if (b.outcome === 'different') decision = { outcome: 'different' };
      else if (b.outcome === 'same' && typeof b.ipoId === 'string') decision = { outcome: 'same', ipoId: b.ipoId };
      else if (b.outcome !== undefined) return bad("outcome must be 'different', or 'same' with the page's ipoId");
      const refused = await decideIdentityHold(b.id, note, admin.adminId, decision);
      return refused ? bad(refused, refused === HOLD_NOT_OPEN ? 409 : 400) : NextResponse.json({ success: true });
    }
    if (b.action === 'limit' && typeof b.key === 'string') {
      const refused = await saveIdentityLimit(b.key, Number(b.value), note, admin.adminId, admin.adminName);
      return refused ? bad(refused) : NextResponse.json({ success: true });
    }
    return bad('action must be decide or limit');
  } catch (error) {
    return apiErrorResponse(error, '/api/admin/identity-holds');
  }
});
