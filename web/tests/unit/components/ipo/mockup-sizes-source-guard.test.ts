import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Runnable twin of the Playwright size spec (tests/e2e/ipo-page-mockup-sizes.spec.ts), which CI cannot run
 * (needs a server). Tables on the IPO page use the mockup sizes (head 11px/600, cell 13px) and card titles use
 * `.ds-card-title` (13px/600), never the old text-sm/text-lg/text-xl shadcn sizes.
 */
const ROOT = resolve(__dirname, '../../../..');
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

const TABLE_FILES = [
  'components/ipo/ValuationSection.tsx',
  'components/ipo/PromoterHoldingSection.tsx',
  'components/ipo/charts/FinancialPerformanceCharts/index.tsx',
  'components/ipo-detail/KPIHighlightSection.tsx',
  'components/ipo-detail/CategoryReservationSection.tsx',
  'components/ipo-detail/IPOObjectivesSection.tsx',
  'components/ipo-detail/EnhancedFinancialMetricsSection.tsx',
  'components/ipo-detail/LotDetailsSection.tsx',
  'components/ipo/PeerComparisonSection.tsx',
];

const CARD_TITLE_FILES = [
  'components/ipo/ValuationSection.tsx',
  'components/ipo/charts/FinancialPerformanceCharts/index.tsx',
  'components/ipo/PeerComparisonSection.tsx',
  'components/ipo/IndustryPeersSection.tsx',
  'components/ipo-detail/IpoFaq.tsx',
  'components/ipo/CompanyOverview.tsx',
];

describe('IPO page tables use the mockup sizes', () => {
  it.each(TABLE_FILES)('%s: every <table> is 13px and every <th> is 11px/600', (file) => {
    const src = read(file);
    for (const m of src.matchAll(/<table\s+className="([^"]*)"/g)) {
      expect(m[1], `${file} table`).toContain('text-[13px]');
      expect(m[1], `${file} table`).not.toMatch(/\btext-sm\b/);
    }
    for (const m of src.matchAll(/<th\b[^>]*className="([^"]*)"/g)) {
      expect(m[1], `${file} th`).toContain('text-[11px]');
    }
  });
});

describe('IPO page card titles use .ds-card-title', () => {
  it.each(CARD_TITLE_FILES)('%s: no card heading keeps an old text-lg/text-xl size', (file) => {
    const src = read(file);
    for (const m of src.matchAll(/<h[23]\b[^>]*className="([^"]*)"/g)) {
      expect(m[1], `${file} heading`).not.toMatch(/\btext-(lg|xl|2xl)\b/);
    }
    expect(src).toContain('ds-card-title');
  });
});

describe('shadcn CardTitle and accordion follow the mockup', () => {
  it('CardTitle is 13px/600 muted', () => {
    expect(read('components/ui/card.tsx')).toMatch(/text-\[13px\][^"]*font-semibold/);
  });
  it('accordion trigger is semibold (mockup summary 600)', () => {
    expect(read('components/ui/accordion.tsx')).toMatch(/text-sm font-semibold/);
  });
});
