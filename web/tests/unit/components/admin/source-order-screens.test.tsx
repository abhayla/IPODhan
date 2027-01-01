/**
 * W8-06 (requirement 8.7): what the two admin screens must show about source orders.
 */
import { describe, expect, test, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import RankRulesPage from '@/app/admin/(protected)/rank-rules/page';
import OverridesPage from '@/app/admin/(protected)/overrides/page';

const get = vi.fn();
const post = vi.fn();
vi.mock('@/lib/admin/admin-api-client', () => ({
  adminGet: (url: string) => get(url),
  adminFetch: (url: string, init: unknown) => post(url, init),
  adminDelete: vi.fn(),
}));

const rule = { ruleSet: 'BSE_SME', fieldGroup: 'date', tiers: [['BSE'], ['RHP'], ['LEGACY']], updatedBy: 'seed', updatedAt: '2026-12-18T00:00:00.000Z' };
const ipo = { id: 'i1', name: 'Gamma Ltd', slug: 'gamma', status: 'OPEN', segment: 'SME' };

beforeEach(() => {
  get.mockReset();
  post.mockReset();
  get.mockImplementation(async (url: string) => {
    if (url === '/api/admin/rank-rules') {
      return {
        data: {
          rules: [rule],
          limits: { ruleSets: ['BSE_SME'], fieldGroups: ['date'], sources: ['BSE', 'RHP', 'CHITTORGARH', 'LEGACY'], reasonMin: 15 },
          editable: true,
          changes: [
            { id: 'c2', ruleSet: 'BSE_SME', fieldGroup: 'date', fieldKey: 'ipos.open_date', companyName: 'Gamma Ltd', oldOrder: [['BSE'], ['LEGACY']], newOrder: ['RHP', 'BSE'], changedBy: 'Asha (a1)', reason: 'newer corrigendum on file', changedAt: '2027-01-01T06:00:00.000Z' },
            { id: 'c1', ruleSet: 'BSE_SME', fieldGroup: 'date', fieldKey: null, companyName: null, oldOrder: [['RHP'], ['LEGACY']], newOrder: [['BSE'], ['LEGACY']], changedBy: 'Ravi (r1)', reason: 'exchange first for dates', changedAt: '2026-12-31T06:00:00.000Z' },
          ],
        },
      };
    }
    if (url.includes('view=catalog')) return { data: ['ipos.open_date'] };
    if (url.includes('view=sources')) return { data: { sources: ['NSE', 'BSE', 'RHP'], reasonMin: 15, groupMax: 200 } };
    if (url.includes('view=ipos')) return { data: [ipo] };
    if (url.includes('view=fields')) {
      return {
        data: {
          ipo,
          fields: [
            { key: 'ipos.open_date', shownValue: '2027-01-04', winner: { source: 'BSE', ruleSet: 'BSE_SME', reasonText: 'exchange first', decidedAt: '2026-12-31T06:00:00.000Z' }, override: { decision: 'SOURCE_ORDER', sourceOrder: ['RHP', 'BSE'], value: null, reason: 'newer corrigendum on file', by: 'Asha', at: '2027-01-01T06:00:00.000Z' } },
          ],
        },
      };
    }
    return { data: [] };
  });
});

describe('/admin/rank-rules', () => {
  test('G4: lists every change newest first, with old, new, admin, reason and time in IST', async () => {
    render(<RankRulesPage />);
    const list = await screen.findByTestId('rank-changes');
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0].textContent).toContain('Gamma Ltd');
    expect(items[0].textContent).toContain('BSE > LEGACY');
    expect(items[0].textContent).toContain('RHP > BSE');
    expect(items[0].textContent).toContain('Asha (a1)');
    expect(items[0].textContent).toContain('newer corrigendum on file');
    expect(items[0].textContent).toMatch(/11:30.*IST/);
    expect(items[1].textContent).toContain('Whole table');
  });

  test('G3: the check shows the IPOs the change touches, a count for the rest, and that past IPOs do not change', async () => {
    post.mockResolvedValue({ ok: true, status: 200, json: async () => ({ affected: { total: 23, names: ['Gamma Ltd', 'Delta Ltd'] } }) });
    render(<RankRulesPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit BSE_SME date' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add CHITTORGARH' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Reason' }), { target: { value: 'add the second website source' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    const touched = await screen.findByTestId('rank-affected');
    expect(touched.textContent).toContain('23');
    expect(touched.textContent).toContain('Gamma Ltd');
    expect(touched.textContent).toContain('21 more');
    expect(touched.textContent).toMatch(/past IPOs/i);
  });
});

describe('/admin/overrides', () => {
  test('G5: shows the per-field view of a chosen IPO', async () => {
    render(<OverridesPage />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Search IPO name' }), { target: { value: 'Gamma' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Show fields of Gamma Ltd' }));
    const view = await screen.findByTestId('field-view');
    expect(view.textContent).toContain('ipos.open_date');
    expect(view.textContent).toContain('2027-01-04');
    expect(view.textContent).toContain('BSE_SME');
    expect(view.textContent).toContain('RHP > BSE');
    expect(view.textContent).toContain('newer corrigendum on file');
    expect(view.textContent).toContain('Asha');
  });

  test('G2/G6: a source can be left out of the order, and the screen says a one-IPO order is not used yet', async () => {
    render(<OverridesPage />);
    await screen.findByRole('option', { name: 'ipos.open_date' });
    fireEvent.click(screen.getByRole('radio', { name: 'Use this source order' }));
    expect(screen.getByTestId('order-not-used').textContent).toMatch(/not used by the site yet/i);
    fireEvent.click(screen.getByRole('button', { name: 'Leave out NSE' }));
    expect(screen.getByRole('button', { name: 'Add NSE' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Leave out NSE' })).toBeNull();
  });
});
