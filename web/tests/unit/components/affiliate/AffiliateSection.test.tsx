import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('@/components/affiliate/BrokerButton', () => ({ BrokerButton: () => null }));
import { AffiliateSection } from '@/components/affiliate/AffiliateSection';

const html = (openDate: string | null, todayIst: string) =>
  renderToStaticMarkup(<AffiliateSection ipoId="x" status="UPCOMING" openDate={openDate} todayIst={todayIst} />);

describe('AffiliateSection upcoming wording', () => {
  it('future open date reads "opens on"', () => expect(html('2026-12-22', '2026-12-19')).toContain('Bidding opens on'));
  it('open date today reads "opens on"', () => expect(html('2026-12-19', '2026-12-19')).toContain('Bidding opens on'));
  it('open date already past reads a neutral label', () => {
    const h = html('2026-12-18', '2026-12-19');
    expect(h).toContain('Bidding date:');
    expect(h).not.toContain('opens on');
  });
  it('no date says not announced', () => expect(html(null, '2026-12-19')).toContain('not announced yet'));
});

describe('AffiliateSection past open date copy', () => {
  it('does not say "before then" for a past date', () => {
    expect(html('2026-12-18', '2026-12-19')).not.toContain('before then');
    expect(html('2026-12-22', '2026-12-19')).toContain('before then');
  });
});
