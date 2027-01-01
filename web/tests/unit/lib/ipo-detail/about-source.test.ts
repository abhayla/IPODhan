import { describe, it, expect, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen } from '@testing-library/react';
import { readAboutSource } from '@/lib/ipo-detail/about-source';
import { CompanyOverview } from '@/components/ipo/CompanyOverview';

const log = { error: vi.fn() };
const about = async (source: string | null, dataLineage: { docType: string } | null = null) =>
  render(
    createElement(CompanyOverview, {
      companyName: 'Watrana Rentals',
      companyDescription: 'We rent material handling equipment to industry.',
      descriptionSource: await readAboutSource(async () => (source ? { source, dataLineage } : null), {}, log),
      riskFactors: [],
    })
  );

describe('the source line under About', () => {
  it('names the offer document for a value read from a filing', async () => {
    await about('DRHP', { docType: 'RHP' });
    expect(screen.getByText('From the offer document')).toBeInTheDocument();
  });

  it('says draft for a value read from a draft, and nothing when the type is not stored', async () => {
    await about('DRHP', { docType: 'DRHP' });
    expect(screen.getByText('From the draft offer document')).toBeInTheDocument();
    const { container } = await about('DRHP');
    expect(container.textContent).not.toContain('offer document');
  });

  it('never names a third-party site', async () => {
    const { container } = await about('CHITTORGARH');
    expect(screen.getByText('From public sources')).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/Chittorgarh/i);
  });

  it('sends no third-party code to the browser', async () => {
    const got = await readAboutSource(async () => ({ source: 'CHITTORGARH' }), {}, log);
    expect(JSON.stringify(got)).not.toMatch(/chittorgarh/i);
  });

  it('prints nothing without a record', async () => {
    const { container } = await about(null);
    expect(container.textContent).not.toMatch(/From |Updated/);
  });

  it('prints no line, and logs the cause, when the read fails', async () => {
    const got = await readAboutSource(async () => {
      throw new Error('read failed');
    }, { slug: 'x' }, log);
    expect(got).toBeNull();
    expect(log.error).toHaveBeenCalled();
  });
});
