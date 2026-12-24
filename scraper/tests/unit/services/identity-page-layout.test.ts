import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { readDetailPage } from '../../../src/services/page-link-judge.js';

// Real "IPO Timeline" blocks cut from live pages on 2026-12-17: open and close print as day / month / weekday spans.
const timeline = (f: string) => readFileSync(path.resolve(__dirname, '../../fixtures/chittorgarh', f), 'utf8');
const page = (f: string) => readDetailPage(`<h1 class="title-header">Some Company IPO</h1>${timeline(f)}`);

describe('the link judge reads the open and close day of the current Chittorgarh layout', () => {
  it.each([
    ['chittorgarh-timeline-hindprakash-ipo-2026-12-17.html', '2020-01-15', '2020-01-17'],
    ['chittorgarh-timeline-supreet-chemicals-ipo-2026-12-17.html', /^2026-12-\d\d$/, /^2026-12-\d\d$/],
  ])('%s', (file, open, close) => {
    const p = page(file)!;
    expect(p.openDate).toMatch(open);
    expect(p.closeDate).toMatch(close);
  });

  it('a printed day that disagrees with the machine date is left blank, never guessed', () => {
    const html = timeline('chittorgarh-timeline-hindprakash-ipo-2026-12-17.html').replace('ipo-tl__day">15<', 'ipo-tl__day">16<');
    expect(readDetailPage(`<h1 class="title-header">X IPO</h1>${html}`)!.openDate).toBeNull();
  });
});

// Real page captured 2026-12-24: the h1 carries a second class. Reading no name there made every newly linked page
// unreadable, so it was never judged safe and no list fill used it (E-upcoming-28dec-complete).
describe('the link judge reads a header whose h1 has more than one class', () => {
  const real = timeline('chittorgarh-utazzo-services-fixed-price-detail-2026-12-24.html');

  it('reads name, both dates and issue size from the real page', () => {
    expect(readDetailPage(real)).toEqual({
      name: 'Utazzo Services', openDate: '2026-12-28', closeDate: '2026-12-30', isin: null, issueSize: 174900000,
    });
  });

  it('does not take another class that only contains the word', () => {
    expect(readDetailPage('<h1 class="sub-title-header">Other IPO</h1>')).toBeNull();
  });
});
