import { readFileSync } from 'fs';
import { resolve } from 'path';
import { describe, it, expect } from 'vitest';

/** The IPO page is an async server component no unit test can render, so its wiring is read from source. */
const page = readFileSync(resolve(__dirname, '../../../../app/ipos/[slug]/page.tsx'), 'utf8');

describe('IPO page: recently listed in the same industry', () => {
  it('loads the peers of this IPO and renders the block, not on a withdrawn page', () => {
    expect(page).toContain('loadIndustryPeers(ipo)');
    expect(page).toMatch(/!isFrozen && \(\s*<IndustryPeersSection[\s\S]*?peers=\{industryPeers\}/);
  });
});
