import { describe, it, expect, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen } from '@testing-library/react';
import { readAboutSource } from '@/lib/ipo-detail/about-source';
import { CompanyOverview } from '@/components/ipo/CompanyOverview';

const log = { error: vi.fn() };
const about = async (source: string | null) =>
  render(
    createElement(CompanyOverview, {
      companyName: 'Watrana Rentals',
      companyDescription: 'We rent material handling equipment to industry.',
      descriptionSource: await readAboutSource(async () => (source ? { source } : null), {}, log),
      riskFactors: [],
    })
  );

describe('the source line under About', () => {
  it('names the offer document for a value read from a filing', async () => {
    await about('DRHP');
    expect(screen.getByText('From the offer document')).toBeInTheDocument();
  });

  it('never names a third-party site and prints nothing without a record', async () => {
    for (const source of ['CHITTORGARH', null]) {
      const { container, unmount } = await about(source);
      expect(container.textContent).not.toMatch(/From |Chittorgarh|Updated/);
      unmount();
    }
  });

  it('prints no line, and logs the cause, when the read fails', async () => {
    const got = await readAboutSource(async () => {
      throw new Error('read failed');
    }, { slug: 'x' }, log);
    expect(got).toBeNull();
    expect(log.error).toHaveBeenCalled();
  });
});
