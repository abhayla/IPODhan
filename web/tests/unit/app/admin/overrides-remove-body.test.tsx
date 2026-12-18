/** The Remove button sends ipoId, field and reason as a JSON body on DELETE; the URL carries no reason. */
// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const ID = '11111111-1111-4111-8111-111111111111';
const active = { ipoId: ID, companyName: 'Acme Ltd', field: 'ipos.price_band_max', decision: 'SOURCE_ORDER', sourceOrder: ['NSE'], adminFields: null, reason: 'saved earlier for a reason', createdBy: 'admin' };
const calls: Array<{ url: string; init?: RequestInit }> = [];

vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
  calls.push({ url, init });
  const ok = (data: unknown) => new Response(JSON.stringify({ success: true, data }), { status: 200 });
  if (init?.method === 'DELETE') return new Response(JSON.stringify({ success: true, removed: 1 }), { status: 200 });
  if (url.includes('view=sources')) return ok({ sources: ['NSE', 'BSE'], reasonMin: 15, groupMax: 200 });
  if (url.includes('view=list')) return ok([active]);
  return ok([]);
}));
vi.stubGlobal('confirm', () => true);

import AdminOverridesPage from '@/app/admin/(protected)/overrides/page';

describe('overrides page remove', () => {
  it('sends the reason in the DELETE JSON body, not the URL', async () => {
    render(<AdminOverridesPage />);
    const box = await screen.findByLabelText(/Reason to remove ipos.price_band_max/);
    fireEvent.change(box, { target: { value: 'wrong band, source corrected' } });
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(calls.some((c) => c.init?.method === 'DELETE')).toBe(true));
    const del = calls.find((c) => c.init?.method === 'DELETE')!;
    expect(del.url).toBe('/api/admin/overrides');
    expect(JSON.parse(String(del.init?.body))).toEqual({ ipoId: ID, field: 'ipos.price_band_max', reason: 'wrong band, source corrected' });
  });
});
