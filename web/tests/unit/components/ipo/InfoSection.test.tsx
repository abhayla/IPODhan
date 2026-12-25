/**
 * Unit tests for InfoSection (T-302 / P3-15)
 *
 * A LISTED IPO whose `ipoDetails.basisOfAllotmentDate` (a granular,
 * source-dependent field) is null, but whose `ipo.allotmentDate` (the same
 * date IPOTimelineWidget renders for its "Allotment" milestone) IS set, must
 * show that real date — never the "TBD" not-yet-known placeholder.
 */

import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { InfoSection } from '@/components/ipo/InfoSection';

/** Scope the assertion to the "Basis of Allotment" row — the page also
 * renders TBD for Refunds Initiated / Shares Credited, so a page-wide
 * getByText('To be declared') is ambiguous. */
function getBasisOfAllotmentValue(): HTMLElement {
  const row = screen.getByText('Basis of Allotment').parentElement as HTMLElement;
  return row;
}

function buildListedIPO(overrides: Record<string, unknown> = {}) {
  return {
    id: 'listed-1',
    companyName: 'Symbiotec Specialities Limited',
    slug: 'symbiotec-specialities-limited',
    status: 'LISTED',
    isin: 'INE000X01011',
    listingDate: '2025-10-21',
    listingExchanges: ['NSE', 'BSE'],
    leadManagers: ['Example Capital'],
    registrar: 'KFin Technologies',
    registrarRelation: null,
    allotmentDate: '2025-10-17', // set on the base ipo row (what the timeline uses)
    ...overrides,
  } as never;
}

describe('InfoSection — Basis of Allotment (P3-15)', () => {
  it('falls back to ipo.allotmentDate when ipoDetails.basisOfAllotmentDate is null, for a LISTED IPO', () => {
    const ipo = buildListedIPO();

    render(<InfoSection ipo={ipo} ipoDetails={null} />);

    expect(screen.getByText('Basis of Allotment')).toBeInTheDocument();
    // Never the not-yet-known placeholder when a real allotment date exists.
    expect(within(getBasisOfAllotmentValue()).queryByText('To be declared')).not.toBeInTheDocument();
    expect(within(getBasisOfAllotmentValue()).getByText('17 Oct 2025')).toBeInTheDocument();
  });

  it('prefers ipoDetails.basisOfAllotmentDate when both are present', () => {
    const ipo = buildListedIPO();

    render(
      <InfoSection
        ipo={ipo}
        ipoDetails={{ basisOfAllotmentDate: '2025-10-16' } as never}
      />
    );

    expect(within(getBasisOfAllotmentValue()).queryByText('To be declared')).not.toBeInTheDocument();
    expect(within(getBasisOfAllotmentValue()).getByText('16 Oct 2025')).toBeInTheDocument();
  });

  it('shows "Not confirmed yet", the timetable wording, for a CLOSED IPO with no allotment date yet', () => {
    const ipo = buildListedIPO({ status: 'CLOSED', allotmentDate: null });

    render(<InfoSection ipo={ipo} ipoDetails={null} />);

    expect(within(getBasisOfAllotmentValue()).getByText('Not confirmed yet')).toBeInTheDocument();
  });
});

describe('InfoSection — unknown dates use the timetable wording', () => {
  const rowOf = (label: string) => screen.getByText(label).parentElement as HTMLElement;
  const DATE_ROWS = ['Basis of Allotment', 'Refunds Initiated', 'Shares Credited', 'Listing Date'];

  it('says "Not confirmed yet" on every date row of a CLOSED IPO with no dates', () => {
    render(<InfoSection ipo={buildListedIPO({ status: 'CLOSED', allotmentDate: null, listingDate: null })} ipoDetails={null} />);
    for (const label of DATE_ROWS) expect(within(rowOf(label)).getByText('Not confirmed yet')).toBeInTheDocument();
  });

  it.each(['LISTED', 'WITHDRAWN'])('promises no date on a %s IPO: a row with no date is left out', (status) => {
    const { container } = render(
      <InfoSection ipo={buildListedIPO({ status, allotmentDate: null, listingDate: null })} ipoDetails={null} />
    );
    for (const label of DATE_ROWS) expect(screen.queryByText(label)).not.toBeInTheDocument();
    expect(container.textContent).not.toContain('Not confirmed yet');
    expect(container.textContent).not.toContain('TBA');
  });
});

describe('InfoSection — Category Details never shows raw JSON', () => {
  const render1 = (categoryDetails: unknown) =>
    render(<InfoSection ipo={buildListedIPO()} ipoDetails={{ categoryDetails } as never} />);

  it('renders the stored { codes, original } object as a plain list', () => {
    const { container } = render1({ codes: ['FI', 'IC', 'MF'], original: 'FI, IC, MF' });
    expect(screen.getByText('Category Details')).toBeInTheDocument();
    expect(screen.getByText('FI, IC, MF')).toBeInTheDocument();
    expect(container.textContent).not.toContain('{');
    expect(container.textContent).not.toContain('"codes"');
  });

  it('falls back to original, accepts a plain string, and hides an unknown shape', () => {
    const a = render1({ original: 'IND and NOH' });
    expect(screen.getByText('IND and NOH')).toBeInTheDocument();
    a.unmount();
    const b = render1('QIB, NII');
    expect(screen.getByText('QIB, NII')).toBeInTheDocument();
    b.unmount();
    const c = render1({ foo: 1 });
    expect(screen.queryByText('Category Details')).not.toBeInTheDocument();
    expect(c.container.textContent).not.toContain('foo');
  });
});

describe('InfoSection — no placeholder text', () => {
  it('never renders N/A or TBD for a row with no value', () => {
    const ipo = buildListedIPO({ status: 'CLOSED', listingExchanges: [], registrar: null, leadManagers: [], allotmentDate: null, isin: null });
    const { container } = render(<InfoSection ipo={ipo} ipoDetails={null} />);
    expect(container.textContent).not.toContain('N/A');
    expect(container.textContent).not.toContain('TBD');
  });
});

describe('InfoSection — market maker', () => {
  const details = { marketMakerName: 'Aryaman Capital Markets Limited' } as never;

  it('shows the market maker of an SME issue', () => {
    render(<InfoSection ipo={buildListedIPO({ segment: 'SME' })} ipoDetails={details} />);
    expect(screen.getByText('Market Maker').parentElement).toHaveTextContent('Aryaman Capital Markets Limited');
  });

  it('shows no row on a mainboard issue', () => {
    render(<InfoSection ipo={buildListedIPO({ segment: 'MAINBOARD' })} ipoDetails={details} />);
    expect(screen.queryByText('Market Maker')).not.toBeInTheDocument();
  });

  it('shows no row while the name is not known', () => {
    render(<InfoSection ipo={buildListedIPO({ segment: 'SME' })} ipoDetails={null} />);
    expect(screen.queryByText('Market Maker')).not.toBeInTheDocument();
  });
});
