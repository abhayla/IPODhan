import type { Guide } from './guide-types';

const BASE_URL = process.env.NEXT_PUBLIC_BASE_URL || 'https://ipodhan.com';

const publisher = { '@type': 'Organization', name: 'IPODhan', url: BASE_URL };

export function guideArticleSchema(guide: Guide): object {
  return {
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: guide.title,
    description: guide.description,
    dateModified: guide.reviewed,
    mainEntityOfPage: `${BASE_URL}/guides/${guide.slug}`,
    author: publisher,
    publisher,
  };
}

/** Only for guides that have steps; null otherwise so no empty HowTo is published. */
export function guideHowToSchema(guide: Guide): object | null {
  if (!guide.steps?.length) return null;
  return {
    '@context': 'https://schema.org',
    '@type': 'HowTo',
    name: guide.title,
    description: guide.description,
    step: guide.steps.map((step, i) => ({
      '@type': 'HowToStep',
      position: i + 1,
      name: step.name,
      text: step.text,
    })),
  };
}
