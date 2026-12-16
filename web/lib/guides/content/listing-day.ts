import type { Guide } from '../guide-types';

export const listingDay: Guide = {
  slug: 'ipo-listing-day-explained',
  title: 'IPO listing day explained',
  description:
    'When an IPO lists, how the special pre-open session finds the opening price, and how shares reach your demat account within T+3.',
  reviewed: '2026-12-16',
  intro:
    'Listing day is the first day the shares trade on the exchange. Allotted shares reach your demat account before it, and the opening price is found in a special session.',
  sections: [
    {
      heading: 'When listing happens',
      paragraphs: [
        'SEBI requires listing within three working days of the issue closing (T+3, where T is the closing day), and this has been mandatory since 1 December 2023. The offer document lists the listing date.',
      ],
    },
    {
      heading: 'Shares in your demat account',
      paragraphs: [
        'Allotted shares are credited to your demat account before the listing date, and money for shares not allotted is unblocked. See the guide on how allotment works.',
      ],
    },
    {
      heading: 'The special pre-open session',
      paragraphs: [
        'Newly listed shares start with a special pre-open session in which orders are collected and one opening price is worked out from them. NSE states that no price bands apply inside that session. After it, normal trading begins with price bands set by the exchange.',
      ],
    },
    {
      heading: 'Listing price versus issue price',
      paragraphs: [
        'The listing price is the market price at listing, and the issue price is the price at which shares were allotted. IPODhan shows both on the page of a listed IPO, with the difference worked out from them. Past listings say nothing about any future one.',
      ],
    },
    {
      heading: 'Check each issue',
      paragraphs: ['Listing rules for SME issues carry extra price limits set by the exchange. Use the exchange circulars. This page is general education, not investment advice.'],
    },
  ],
  sources: [
    { label: 'SEBI: Reduction of timeline for listing of shares in public issue from T+6 to T+3 days (circular, 9 Aug 2023)', url: 'https://www.sebi.gov.in/legal/circulars/aug-2023/reduction-of-timeline-for-listing-of-shares-in-public-issue-from-existing-t-6-days-to-t-3-days_75122.html' },
    { label: 'NSE: Special pre-open session', url: 'https://www.nseindia.com/products-services/equity-market-special-pre-open-session' },
  ],
  related: [
    { label: 'How IPO allotment works', href: '/guides/how-ipo-allotment-works' },
    { label: 'Listed IPO performance (mainboard)', href: '/mainboard-ipo-performance-tracker' },
    { label: 'IPO history', href: '/history' },
  ],
};
