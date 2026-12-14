/**
 * Zerodha-only referral surfaces carry the verbatim AP disclosure beside the
 * link and make no "free" or return claims (NSE Code of Advertisement §4, §5).
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ZerodhaReferralBar } from '@/components/affiliate/ZerodhaReferralBar';
import { AffiliateSection } from '@/components/affiliate/AffiliateSection';
import { ZerodhaFooterCta } from '@/components/affiliate/ZerodhaFooterCta';
import { Footer } from '@/components/layout/Footer';

vi.mock('next/image', () => ({
  // eslint-disable-next-line @next/next/no-img-element
  default: (p: { alt: string; src: string }) => <img alt={p.alt} src={p.src} />,
}));

const DISCLOSURE_1 =
  'Zerodha Broking Ltd.: SEBI Registration no.: INZ000031633 | Passive Income Financial Solutions Private Limited | NSE AP reg. no.: AP2516003693';
const DISCLOSURE_2 =
  'Investments in securities market are subject to market risks, read all the related documents carefully before investing.';

const norm = (t: string | null) => (t ?? '').replace(/\s+/g, ' ').trim();

describe.each([
  ['ZerodhaReferralBar', () => <ZerodhaReferralBar source="homepage" />],
  ['AffiliateSection', () => <AffiliateSection ipoId="00000000-0000-4000-8000-000000000000" />],
])('%s', (_name, ui) => {
  it('shows only Zerodha, as a sponsored link, with the verbatim disclosure', () => {
    const { container } = render(ui());
    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAttribute('href', expect.stringContaining('signup.zerodha.com'));
    expect(links[0].getAttribute('rel')).toContain('sponsored');
    expect(links[0].getAttribute('rel')).toContain('nofollow');
    const text = norm(container.textContent);
    expect(text).toContain(DISCLOSURE_1);
    expect(text).toContain(DISCLOSURE_2);
    expect(text).not.toMatch(/angel/i);
    expect(text).not.toMatch(/\bfree\b|best|no\.? ?1|guarantee|cashback/i);
  });
});

describe('compact and footer disclosure (owner, 14 Dec: lighter beside buttons, full in the footer)', () => {
  it('beside a button the verbatim text is one 11px paragraph, not the two-paragraph block', () => {
    render(<ZerodhaReferralBar source="homepage" />);
    const el = screen.getByTestId('zerodha-ap-disclosure');
    expect(el.tagName).toBe('P');
    expect(el.className).toContain('text-[11px]');
    expect(norm(el.textContent)).toContain(DISCLOSURE_2);
  });

  it('the footer on every page holds a Zerodha button and the full verbatim block', () => {
    const { container } = render(<Footer />);
    const cta = screen.getByTestId('zerodha-footer-cta');
    const link = cta.querySelector('a');
    expect(link?.getAttribute('href')).toContain('signup.zerodha.com');
    expect(link?.getAttribute('rel')).toContain('sponsored');
    expect(cta.id).toBe('zerodha-disclosure');
    const block = cta.querySelector('[data-testid="zerodha-ap-disclosure"]');
    expect(block?.querySelectorAll('p')).toHaveLength(2);
    expect(norm(container.textContent)).toContain(DISCLOSURE_1);
  });

  it('ZerodhaFooterCta renders on its own', () => {
    render(<ZerodhaFooterCta />);
    expect(screen.getByRole('link')).toHaveAttribute('href', expect.stringContaining('signup.zerodha.com'));
  });
});
