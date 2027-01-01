/**
 * Admin rank-rule table (designlog D3, D6, D31, M-WRITE W10c).
 * GET   -> {rules: one row per rule set and field group, limits: rule sets, groups, sources, reason minimum, editable,
 *           changes: the last 100 changes of the table or of one IPO's own order, newest first}
 *       A preview also returns affected: {total, names} (open, upcoming, closed within 7 days)
 * POST  {action: preview|save, ruleSet, fieldGroup, tiers, expectedOldTiers, reason}
 *       Refused (400, issues[]) unless the whole edited table passes the resolver's loader; a save also
 *       writes its write_path_rule_changes record in the same transaction.
 * Authentication: withAdminAuth; POST needs a signed-in admin session (the machine
 * token is refused, 403) and DEPLOY_SLOT=prod: production is the one writable home, staging is read-only (403).
 */
import { NextRequest, NextResponse } from 'next/server';
import { withAdminAuth } from '@/lib/middleware/admin-auth';
import { apiErrorResponse } from '@/lib/errors/api-error-response';
import { listRankRuleChanges, listRankRules, previewRankRuleEdit, rankRuleLimits, rankRulesEditable, saveRankRuleEdit } from '@/lib/admin/rank-rules';

const bad = (message: string) => NextResponse.json({ success: false, error: message }, { status: 400 });

export const GET = withAdminAuth(async () => {
  try {
    return NextResponse.json({ success: true, data: { rules: await listRankRules(), limits: rankRuleLimits(), editable: rankRulesEditable(), changes: await listRankRuleChanges() } });
  } catch (error) {
    return apiErrorResponse(error, '/api/admin/rank-rules');
  }
});

export const POST = withAdminAuth(async (request: NextRequest, admin) => {
  try {
    // D31: only a signed-in admin edits the rank table; the machine token (scraper, audit scripts) never does.
    if (admin.authMethod !== 'session') return NextResponse.json({ success: false, error: 'rank rules can only be edited by a signed-in admin' }, { status: 403 });
    if (!rankRulesEditable()) return NextResponse.json({ success: false, error: 'the rank table is edited on production only; staging receives it from production' }, { status: 403 });
    const b = (await request.json()) as { action?: string; ruleSet?: string; fieldGroup?: string; tiers?: unknown; expectedOldTiers?: unknown; reason?: string };
    if (b.action !== 'preview' && b.action !== 'save') return bad('action must be preview or save');
    if (typeof b.ruleSet !== 'string' || typeof b.fieldGroup !== 'string' || typeof b.reason !== 'string') return bad('ruleSet, fieldGroup and reason are required');
    const edit = { ruleSet: b.ruleSet, fieldGroup: b.fieldGroup, tiers: b.tiers, expectedOldTiers: b.expectedOldTiers };
    if (b.action === 'preview') {
      const out = await previewRankRuleEdit(edit, b.reason);
      return NextResponse.json({ success: out.issues.length === 0, ...out }, { status: out.issues.length ? 400 : 200 });
    }
    const out = await saveRankRuleEdit(edit, b.reason, admin);
    return NextResponse.json({ success: out.issues.length === 0, ...out }, { status: out.issues.length ? 400 : 200 });
  } catch (error) {
    return apiErrorResponse(error, '/api/admin/rank-rules');
  }
});
