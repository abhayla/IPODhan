import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { extractAllotmentDateFromDetailHtml, parseTimelineDate, readTimelineDateTexts } from '../../../src/scrapers/chittorgarh-detail-fields.js';
import { readChittorgarhTimetableDate } from '../../../src/scrapers/chittorgarh-detail-financials.js';
import { readChittorgarhCells } from '../../../src/scrapers/chittorgarh-source-row.js';

const dir = path.resolve(__dirname, '../../fixtures/chittorgarh');
const read = (f: string) => fs.readFileSync(path.join(dir, f), 'utf8');

// Real "IPO Timeline" lists cut from live pages on 2026-12-17 (current layout: <time class="ipo-tl__date">).
const CURRENT = [
  ['chittorgarh-timeline-supreet-chemicals-ipo-2026-12-17.html', '2026-12-28', '2026-12-29', '2026-12-30'],
  ['chittorgarh-timeline-gabion-technologies-india-ipo-2026-12-17.html', '2026-01-09', '2026-01-12', '2026-01-13'],
  ['chittorgarh-timeline-burger-king-ipo-2026-12-17.html', '2020-12-09', '2020-12-10', '2020-12-11'],
  ['chittorgarh-timeline-hindprakash-ipo-2026-12-17.html', '2020-01-22', '2020-01-23', '2020-01-24'],
] as const;

describe('allotment date on the current Chittorgarh layout (real 2026-12-17 captures)', () => {
  it.each(CURRENT)('%s reads the allotment date', (file, allot) => {
    expect(extractAllotmentDateFromDetailHtml(read(file))).toBe(allot);
  });

  it('reads the refund date from the same layout (live path ipo_details.initiationOfRefundsDate)', () => {
    const r = readChittorgarhTimetableDate(read(CURRENT[2][0]), 'Initiation of Refunds Description');
    expect(r).toEqual({ value: '2020-12-10' });
  });

  it('the legacy-rows tool cell is STATED with a printed quote, not NOT_FOUND', () => {
    const cells = readChittorgarhCells(read(CURRENT[3][0]), 'https://www.chittorgarh.com/ipo/hindprakash-ipo/1031/');
    expect(cells.allotment_date).toMatchObject({ status: 'STATED', value: '2020-01-22' });
  });
});

describe('allotment date on the older layout (real 2026-09-26 capture)', () => {
  it('still reads Dove Soft from <span class="text-end">', () => {
    expect(extractAllotmentDateFromDetailHtml(read('chittorgarh-dove-soft-detail.html'))).toMatch(/^2026-\d{2}-\d{2}$/);
  });
});

describe('uncertain is blank, never a guess', () => {
  const row = (attr: string, printed: string) =>
    `<a title="Tentative Allotment" href="/k/118/">Allotment</a></span></span><time class="ipo-tl__date" dateTime="${attr}">${printed}</time>`;

  it('printed date and dateTime attribute disagree', () => {
    expect(extractAllotmentDateFromDetailHtml(row('2026-12-29', 'Mon, 28 Dec 2026'))).toBeNull();
  });
  it('placeholder, impossible day and missing entry', () => {
    expect(extractAllotmentDateFromDetailHtml(row('', 'TBA'))).toBeNull();
    expect(extractAllotmentDateFromDetailHtml(row('2026-02-30', 'Mon, 30 Feb 2026'))).toBeNull();
    expect(extractAllotmentDateFromDetailHtml('<ol></ol>')).toBeNull();
  });
  it('two different dates printed', () => {
    expect(extractAllotmentDateFromDetailHtml(row('2026-12-28', 'Mon, 28 Dec 2026') + row('2026-12-29', 'Tue, 29 Dec 2026'))).toBeNull();
  });
  it('parseTimelineDate takes both layouts only', () => {
    expect(parseTimelineDate('Thu, Dec 26, 2024')).toBe('2024-12-26');
    expect(parseTimelineDate('Mon, 28 Dec 2026')).toBe('2026-12-28');
    expect(parseTimelineDate('28/12/2026')).toBeNull();
  });
  it('readTimelineDateTexts is empty on empty html', () => {
    expect(readTimelineDateTexts('', 'Tentative Allotment')).toEqual([]);
  });
});

describe('a <time> with nested markup the reader cannot read (logged, never a silent blank)', () => {
  const nested = '<li><span><a title="Tentative Allotment">Allotment</a></span></span><time class="ipo-tl__date" dateTime="2026-12-28"><b>Mon,</b> 28 Dec 2026</time></li>';

  it('returns an unreadable entry so the caller blanks it, and warns with the title', async () => {
    const logger = (await import('../../../src/utils/logger.js')).default;
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined as never);
    const out = readTimelineDateTexts(nested, 'Tentative Allotment');
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/nested markup/);
    expect(extractAllotmentDateFromDetailHtml(nested)).toBeNull();
    expect(readChittorgarhTimetableDate(nested, 'Tentative Allotment')).toHaveProperty('refused');
    expect(warn).toHaveBeenCalled();
    expect(JSON.stringify(warn.mock.calls[0])).toContain('Tentative Allotment');
    warn.mockRestore();
  });
});
