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
