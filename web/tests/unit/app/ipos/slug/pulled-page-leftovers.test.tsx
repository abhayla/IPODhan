/**
 * Requirement 9.6 (row E-postponed-page-leftovers): a postponed, withdrawn or delisted IPO shows nothing
 * that invites an application, in the page head, search data or facts. An open IPO keeps all of it.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { InfoSection } from '@/components/ipo/InfoSection';
import { generateIPODetailMetadata, ipoToMetadataParams } from '@/lib/seo/metadata';
import { generateFinancialProductSchema } from '@/lib/seo/structured-data';

const PULLED = ['POSTPONED', 'WITHDRAWN', 'DELISTED'] as const;

const ipo = (status: string, extra: Record<string, unknown> = {}) =>
  ({
    companyName: 'Utazzo Tours',
    slug: 'utazzo-tours',
    status,
    companyDescription: null,
    priceRangeMin: 95,
    priceRangeMax: 100,
    openDate: '2026-12-20',
    closeDate: '2026-12-23',
    allotmentDate: '2026-12-24',
    listingDate: '2026-12-29',
    listingExchanges: ['BSE'],
    ...extra,
  }) as never;

const head = (status: string, extra?: Record<string, unknown>) =>
  JSON.stringify(generateIPODetailMetadata(ipoToMetadataParams(ipo(status, extra))));

describe('page title, description and share text', () => {
  it.each(PULLED)('%s invites no one and names no opening day', (status) => {
    for (const companyDescription of [null, 'A tour operator.']) {
      const text = head(status, { companyDescription });
      expect(text).not.toMatch(/subscription|opens |track live|Price: /i);
      expect(text).toContain(status === 'DELISTED' ? 'delisted' : status.toLowerCase());
    }
  });

  it('an open IPO keeps its wording', () => {
    const text = head('OPEN');
    expect(text).toContain('Live Subscription');
    expect(text).toContain('Track live subscription');
    expect(text).toContain('opens ');
  });
});

describe('search data', () => {
  it.each(PULLED)('%s carries no offer', (status) => {
    const schema = generateFinancialProductSchema(ipo(status));
    expect(schema.offers).toBeUndefined();
    expect(JSON.stringify(schema)).not.toContain('PreOrder');
  });

  it.each([
    ['OPEN', 'InStock'],
    ['UPCOMING', 'PreOrder'],
  ])('%s keeps its offer', (status, availability) => {
    expect(generateFinancialProductSchema(ipo(status)).offers?.availability).toContain(availability);
  });
});

describe('allotment and listing details', () => {
  const details = {
    basisOfAllotmentDate: '2026-12-24',
    initiationOfRefundsDate: '2026-12-26',
    creditOfSharesDate: '2026-12-27',
  } as never;
  const labels = ['Basis of Allotment', 'Refunds Initiated', 'Shares Credited', 'Listing Date'];

  it.each(['POSTPONED', 'WITHDRAWN'])('%s shows none of the old dates', (status) => {
    render(<InfoSection ipo={ipo(status)} ipoDetails={details} />);
    for (const label of labels) expect(screen.queryByText(label)).toBeNull();
  });

  it.each(['OPEN', 'DELISTED'])('%s keeps them', (status) => {
    render(<InfoSection ipo={ipo(status)} ipoDetails={details} />);
    for (const label of labels) expect(screen.getByText(label)).toBeInTheDocument();
  });
});

describe('page blocks that take an application', () => {
  const page = readFileSync(path.resolve(__dirname, '../../../../../app/ipos/[slug]/page.tsx'), 'utf8');

  it('drops the lot table, calculator, lot tab, bid limits and anchor block from one pulled flag', () => {
    expect(page).toContain("!hasNoTimetable && { id: 'lot'");
    expect(page).toContain('{!hasNoTimetable && (ipo.lotSize && ipo.priceRangeMax ? (');
    expect(page).toContain('{!hasNoTimetable && isMainboard && !fixedPrice && <BidLimitsTable />}');
    expect(page).toContain('frozen: hasNoTimetable, anchor: anchorInvestor');
  });
});
