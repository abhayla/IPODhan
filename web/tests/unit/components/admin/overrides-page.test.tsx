/** /admin/overrides: the decision choice drives the request body; preview comes before save. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const get = vi.fn();
const post = vi.fn();
vi.mock('@/lib/admin/admin-api-client', () => ({
  adminGet: (...a: unknown[]) => get(...a),
  adminPost: (...a: unknown[]) => post(...a),
  adminDelete: vi.fn(),
}));

import AdminOverridesPage from '@/app/admin/(protected)/overrides/page';

beforeEach(() => {
  get.mockReset();
  post.mockReset();
  get.mockImplementation(async (url: string) => {
    if (url.includes('view=catalog')) return { data: ['ipos.open_date'] };
    if (url.includes('view=sources')) return { data: { sources: ['NSE', 'BSE', 'CHITTORGARH'], reasonMin: 15, groupMax: 200 } };
    if (url.includes('view=ipos')) return { data: [{ id: 'i1', name: 'ABC Ltd', slug: 'abc', status: 'UPCOMING', segment: 'MAINBOARD' }] };
    return { data: [] };
  });
});

async function fillCommon() {
  render(<AdminOverridesPage />);
  await waitFor(() => expect(screen.getByRole('option', { name: 'ipos.open_date' })).toBeTruthy());
  fireEvent.click(screen.getByText('Search'));
  fireEvent.click(await screen.findByRole('checkbox'));
  fireEvent.change(screen.getByLabelText('Field'), { target: { value: 'ipos.open_date' } });
  fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Exchange notice moved the date' } });
}

describe('AdminOverridesPage', () => {
  it('previews an ADMIN_WINS decision with the typed value, and does not save yet', async () => {
    post.mockResolvedValue({ success: true, rows: [{ ipoId: 'i1', companyName: 'ABC Ltd', shownValue: '2026-12-20', winnerSource: 'NSE', change: 'NEW_OVERRIDE' }] });
    await fillCommon();
    fireEvent.change(screen.getByLabelText('Value'), { target: { value: '2026-12-22' } });
    fireEvent.click(screen.getByText('Preview'));
    await screen.findByTestId('override-preview');
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][1]).toMatchObject({ action: 'preview', decision: 'ADMIN_WINS', value: '2026-12-22', ipoIds: ['i1'] });
  });

  it('sends the reordered sources for SOURCE_ORDER and no value', async () => {
    post.mockResolvedValue({ success: true, rows: [] });
    await fillCommon();
    fireEvent.click(screen.getByLabelText('Use this source order'));
    fireEvent.click(screen.getByLabelText('Move BSE up'));
    fireEvent.click(screen.getByText('Preview'));
    await waitFor(() => expect(post).toHaveBeenCalled());
    const b = post.mock.calls[0][1];
    expect(b.decision).toBe('SOURCE_ORDER');
    expect(b.sourceOrder).toEqual(['BSE', 'NSE', 'CHITTORGARH']);
    expect('value' in b).toBe(false);
  });

  it('keeps Preview disabled until the reason is long enough', async () => {
    await fillCommon();
    fireEvent.change(screen.getByLabelText('Value'), { target: { value: '2026-12-22' } });
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'too short' } });
    expect((screen.getByText('Preview') as HTMLButtonElement).disabled).toBe(true);
  });
});
