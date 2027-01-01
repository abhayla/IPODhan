/**
 * Admin field overrides (designlog D31, M-WRITE W10).
 * GET    ?view=list[&ipoId&field]   active overrides
 * GET    ?view=catalog              fields that can be overridden
 * GET    ?view=sources              orderable source names plus the reason and group limits
 * GET    ?view=ipos&q&status&segment IPO picker (up to 200)
 * GET    ?view=fields&ipoId         per-IPO field view: shown value, winning source, rule, override
 * POST   {action: preview|save, fieldKey, decision: ADMIN_WINS|SOURCE_ORDER, value | sourceOrder, reason, ipoIds}
 *         (a typed value is filed as an ADMIN source row, D13; the override row holds only the decision)
 * DELETE {ipoId, field, reason}     remove one override; the JSON body carries the reason (never the URL, which is logged); same minimum as a save, recorded in audit_logs
 * Authentication: withAdminAuth; POST and DELETE need a signed-in admin session (the machine token gets 403, D31).
 * Nothing here changes ipos / ipo_details.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withAdminAuth } from '@/lib/middleware/admin-auth';
import { apiErrorResponse } from '@/lib/errors/api-error-response';
import { ORDERABLE_SOURCES, OVERRIDE_GROUP_MAX, OVERRIDE_REASON_MIN_CHARS } from '@ipodhan/shared/write-path';
import { editableFieldKeys, buildPreview, ipoFieldView, listOverrides, removeOverride, saveOverrides, searchIpos } from '@/lib/admin/field-overrides';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const sessionOnly = (admin: { authMethod?: string }) =>
  admin.authMethod === 'session' ? null : NextResponse.json({ success: false, error: 'overrides can only be changed by a signed-in admin' }, { status: 403 });
const bad = (message: string) => NextResponse.json({ success: false, error: message }, { status: 400 });

export const GET = withAdminAuth(async (request: NextRequest) => {
  try {
    const p = request.nextUrl.searchParams;
    const view = p.get('view') ?? 'list';
    if (view === 'catalog') return NextResponse.json({ success: true, data: editableFieldKeys() });
    if (view === 'sources') return NextResponse.json({ success: true, data: { sources: ORDERABLE_SOURCES, reasonMin: OVERRIDE_REASON_MIN_CHARS, groupMax: OVERRIDE_GROUP_MAX } });
    if (view === 'ipos') return NextResponse.json({ success: true, data: await searchIpos(p.get('q') ?? '', p.get('status') ?? undefined, p.get('segment') ?? undefined) });
    if (view === 'fields') {
      const id = p.get('ipoId') ?? '';
      if (!UUID.test(id)) return bad('ipoId must be a uuid');
      const data = await ipoFieldView(id);
      return data ? NextResponse.json({ success: true, data }) : NextResponse.json({ success: false, error: 'IPO not found' }, { status: 404 });
    }
    const ipoId = p.get('ipoId') ?? undefined;
    if (ipoId && !UUID.test(ipoId)) return bad('ipoId must be a uuid');
    return NextResponse.json({ success: true, data: await listOverrides({ ipoId, fieldKey: p.get('field') ?? undefined }) });
  } catch (error) {
    return apiErrorResponse(error, '/api/admin/overrides');
  }
});

export const POST = withAdminAuth(async (request: NextRequest, admin) => {
  try {
    const refused = sessionOnly(admin);
    if (refused) return refused;
    const b = (await request.json()) as { action?: string; fieldKey?: string; decision?: string; value?: unknown; sourceOrder?: unknown; reason?: string; ipoIds?: unknown };
    if (b.action !== 'preview' && b.action !== 'save') return bad('action must be preview or save');
    if (typeof b.fieldKey !== 'string' || typeof b.reason !== 'string') return bad('fieldKey and reason are required');
    if (!Array.isArray(b.ipoIds) || !b.ipoIds.every((i) => typeof i === 'string' && UUID.test(i))) return bad('ipoIds must be uuids');
    if (b.decision !== 'ADMIN_WINS' && b.decision !== 'SOURCE_ORDER') return bad('decision must be ADMIN_WINS or SOURCE_ORDER');
    if (b.sourceOrder !== undefined && !(Array.isArray(b.sourceOrder) && b.sourceOrder.every((x) => typeof x === 'string'))) return bad('sourceOrder must be a list of source names');
    const req = {
      fieldKey: b.fieldKey,
      decision: b.decision as 'ADMIN_WINS' | 'SOURCE_ORDER',
      value: b.value,
      sourceOrder: b.sourceOrder as string[] | undefined,
      reason: b.reason,
      ipoIds: [...new Set(b.ipoIds as string[])],
    };
    if (b.action === 'preview') {
      const out = await buildPreview(req);
      return NextResponse.json({ success: out.issues.length === 0, ...out }, { status: out.issues.length ? 400 : 200 });
    }
    const out = await saveOverrides(req, admin.adminName, admin.adminId);
    return NextResponse.json({ success: out.issues.length === 0, ...out }, { status: out.issues.length ? 400 : 200 });
  } catch (error) {
    return apiErrorResponse(error, '/api/admin/overrides');
  }
});

export const DELETE = withAdminAuth(async (request: NextRequest, admin) => {
  try {
    const refused = sessionOnly(admin);
    if (refused) return refused;
    const b = (await request.json().catch(() => null)) as { ipoId?: unknown; field?: unknown; reason?: unknown } | null;
    const ipoId = typeof b?.ipoId === 'string' ? b.ipoId : '';
    const field = typeof b?.field === 'string' ? b.field : '';
    if (!UUID.test(ipoId) || !/^[a-z_]+\.[a-z][a-z0-9_]*$/.test(field)) return bad('ipoId and field are required in the JSON body');
    const out = await removeOverride(ipoId, field, typeof b?.reason === 'string' ? b.reason : '', admin.adminName, admin.adminId);
    if (out.issues.length) return NextResponse.json({ success: false, ...out }, { status: 400 });
    return NextResponse.json({ success: true, removed: out.removed });
  } catch (error) {
    return apiErrorResponse(error, '/api/admin/overrides');
  }
});
