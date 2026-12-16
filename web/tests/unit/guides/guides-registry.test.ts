import { describe, it, expect } from 'vitest';
import { GUIDES, getGuide } from '@/lib/guides/guides-registry';
import { guideHowToSchema, guideArticleSchema } from '@/lib/guides/guide-schema';

const ADVICE = /\b(you should (apply|buy|avoid)|must apply|do not apply|best ipo|guaranteed|free|gmp|grey market|assured)\b/i;

describe('guides registry', () => {
  it('has unique slugs and every related guide link resolves', () => {
    const slugs = GUIDES.map((g) => g.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const g of GUIDES) {
      for (const r of g.related.filter((x) => x.href.startsWith('/guides/'))) {
        expect(getGuide(r.href.replace('/guides/', '')), `${g.slug} -> ${r.href}`).toBeDefined();
      }
    }
  });

  it('keeps titles and descriptions inside search limits', () => {
    for (const g of GUIDES) {
      expect(g.title.length, g.slug).toBeLessThanOrEqual(45);
      expect(g.description.length, g.slug).toBeLessThanOrEqual(155);
    }
  });

  it('cites official sources only and an https URL each', () => {
    for (const g of GUIDES) {
      expect(g.sources.length, g.slug).toBeGreaterThan(0);
      for (const s of g.sources) expect(s.url, g.slug).toMatch(/^https:\/\/([a-z0-9-]+\.)*(sebi\.gov\.in|nseindia\.com|bseindia\.com)\//);
    }
  });

  it('contains no advice, promise, free-claim or GMP wording', () => {
    for (const g of GUIDES) {
      const text = JSON.stringify([g.intro, g.steps, g.sections]);
      expect(text.match(ADVICE), g.slug).toBeNull();
    }
  });

  it('builds HowTo schema only for guides with steps', () => {
    for (const g of GUIDES) {
      expect(guideHowToSchema(g) === null, g.slug).toBe(!g.steps?.length);
      expect(guideArticleSchema(g)).toMatchObject({ '@type': 'Article', headline: g.title });
    }
  });
});
