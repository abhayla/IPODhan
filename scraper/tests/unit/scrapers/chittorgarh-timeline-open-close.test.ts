/** E-cg-date-reader: since 17 Dec 2026 the open and close days print as three spans inside <time>. Real captures. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseTimelineDate, readTimelineDateTexts } from '../../../src/scrapers/chittorgarh-detail-fields.js';

const dir = path.dirname(fileURLToPath(import.meta.url));
const page = (slug: string) => readFileSync(path.join(dir, '../../fixtures/chittorgarh', `chittorgarh-timeline-${slug}-ipo-2026-12-17.html`), 'utf8');
const read = (html: string, title: string) => readTimelineDateTexts(html, title).map((t) => parseTimelineDate(t));

describe('timeline open and close dates on the current layout', () => {
  it.each([
    ['supreet-chemicals', '2026-12-22', '2026-12-24'],
    ['hindprakash', '2020-01-15', '2020-01-17'],
    ['burger-king', '2020-12-02', '2020-12-04'],
    ['gabion-technologies-india', '2026-01-06', '2026-01-08'],
  ])('%s', (slug, open, close) => {
    expect(read(page(slug), 'IPO Open Date')).toEqual([open]);
    expect(read(page(slug), 'Close date')).toEqual([close]);
  });

  it('stays blank when the printed day disagrees with the machine date', () => {
    const html = page('hindprakash').replace('ipo-tl__day">15<', 'ipo-tl__day">16<');
    expect(read(html, 'IPO Open Date')).toEqual([null]);
  });

  it('stays blank for any other nested markup', () => {
    const html = page('hindprakash').replace('<span class="ipo-tl__day">15</span>', '<b>15</b>');
    expect(read(html, 'IPO Open Date')).toEqual([null]);
  });
});
