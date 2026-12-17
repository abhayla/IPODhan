/**
 * POST /api/admin/rank-rules (designlog D31, coordinator ruling 18 Dec 2026): only a signed-in admin
 * session edits the table, and only on production. Driven through the REAL withAdminAuth; the machine
 * token is the Bearer ADMIN_AUTH_TOKEN. The table code is mocked so a refusal is proven by it NOT being called.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const { save, preview } = vi.hoisted(() => ({ save: vi.fn(async () => ({ issues: [], saved: true })), preview: vi.fn(async () => ({ issues: [] })) }));
vi.mock('@/lib/admin/rank-rules', async () => ({
  listRankRules: vi.fn(async () => []),
  rankRuleLimits: vi.fn(() => ({})),
  rankRulesEditable: (env: { DEPLOY_SLOT?: string } = process.env) => env.DEPLOY_SLOT === 'prod',
  previewRankRuleEdit: preview,
  saveRankRuleEdit: save,
}));
vi.mock('@/lib/db', () => ({ db: {}, getDb: () => ({}) }));

import { POST } from '@/app/api/admin/rank-rules/route';
import { rankRulesEditable } from '@/lib/admin/rank-rules';

const post = (headers: Record<string, string> = {}) =>
  POST(new NextRequest('http://localhost/api/admin/rank-rules', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ action: 'save', ruleSet: 'NSE_SME', fieldGroup: 'price', tiers: [['NSE']], expectedOldTiers: [['NSE']], reason: 'a reason that is long enough' }) }));

describe('POST /api/admin/rank-rules', () => {
  beforeEach(() => {
    vi.stubEnv('ADMIN_AUTH_TOKEN', 'machine-token-for-test');
    vi.stubEnv('DEPLOY_SLOT', 'prod');
    vi.stubEnv('ADMIN_PANEL_ENABLED', 'true');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it('answers 401 without credentials', async () => {
    expect((await post()).status).toBe(401);
    expect(save).not.toHaveBeenCalled();
  });

  it('refuses the machine token with 403 and never saves (B1)', async () => {
    const res = await post({ authorization: 'Bearer machine-token-for-test' });
    expect(res.status).toBe(403);
    expect(save).not.toHaveBeenCalled();
    expect(preview).not.toHaveBeenCalled();
  });
});

describe('rankRulesEditable', () => {
  it('is true on prod only (staging and unset are read-only)', () => {
    expect(rankRulesEditable({ DEPLOY_SLOT: 'prod' })).toBe(true);
    expect(rankRulesEditable({ DEPLOY_SLOT: 'staging' })).toBe(false);
    expect(rankRulesEditable({})).toBe(false);
  });
});
