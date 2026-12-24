/**
 * E-lm-combined-track-record (D88): the figure an advert prints for all lead managers together.
 */
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { LeadManagerSection } from '@/components/ipo-detail/LeadManagerSection';

const managers = ['Alpha Capital Limited', 'Beta Advisors Limited'];
const record = { issues: 23, closedBelow: 8, period: 'in the past three years', quote: 'q', page: 3 };
const line = () => screen.queryByTestId('lm-combined-record');

describe('LeadManagerSection — combined track record', () => {
  it('says it covers all the lead managers together, with the period and the page', () => {
    render(<LeadManagerSection leadManagers={managers} combinedRecord={record} />);
    expect(line()).toHaveTextContent(
      'All lead managers of this issue together, not any one of them: 23 public issues in the past three years, of which 8 closed below the issue price on listing day. Source: price band advertisement, page 3.'
    );
  });

  it('gives way to per-manager figures', () => {
    render(
      <LeadManagerSection
        leadManagers={managers}
        combinedRecord={record}
        brlmTrackRecords={[{ brlmName: managers[0], issues3y: 4, closedBelowIssuePrice: 1 }]}
      />
    );
    expect(line()).toBeNull();
  });

  it.each([
    ['nothing stored', null, managers],
    ['a malformed value', { issues: 23 }, managers],
    ['more closed below than issues', { ...record, closedBelow: 30 }, managers],
    ['one lead manager', record, [managers[0]]],
  ])('shows nothing for %s', (_name, value, names) => {
    render(<LeadManagerSection leadManagers={names} combinedRecord={value} />);
    expect(line()).toBeNull();
  });
});
