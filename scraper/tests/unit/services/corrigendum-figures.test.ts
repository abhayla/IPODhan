/**
 * OD-339: share figures read from a correction notice are only listed for a person, beside ours.
 * Inputs are the real page texts of the Apar, InCred and Harit notices.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { noticeFigures } from '@ipodhan/shared/services/corrigendum-figures';
import { noticeItems, parseCorrigendumSuggestions } from '@ipodhan/shared/services/corrigendum-suggestions';

const here = path.dirname(fileURLToPath(import.meta.url));
const pages = (name: string) =>
  (JSON.parse(readFileSync(path.join(here, '..', '..', 'fixtures', 'corrigendum', `${name}.json`), 'utf8')).pages as string[]).map(
    (text, i) => ({ page: i + 1, text, ocr: true })
  );
const figure = (name: string, fieldName: string, slot?: string) =>
  noticeFigures(pages(name)).find((f) => f.fieldName === fieldName && f.slot === slot);

describe('noticeFigures (OD-339)', () => {
  it('reads the Apar market maker share count and whether the parts add up', () => {
    const f = noticeFigures(pages('apar')).find((x) => x.printed === '126400');
    expect(f).toMatchObject({ page: 1, partsAddUp: true });
  });

  it('keeps the sentence but no number where the InCred table cannot be read as one count', () => {
    const rows = noticeFigures(pages('incred'));
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.printed === null && r.quote.length > 0)).toBe(true);
  });

  it('opens at least one item for a notice with nothing readable (Harit)', () => {
    const p = pages('harit');
    const figures = noticeFigures(p);
    expect(noticeItems(parseCorrigendumSuggestions(p), p, figures.length).length + figures.length).toBeGreaterThan(0);
  });
});
