import type { Guide } from '../guide-types';

export const ipoCategories: Guide = {
  slug: 'ipo-categories-qib-nii-retail',
  title: 'IPO categories: QIB, NII and retail',
  description:
    'How an IPO is divided between QIB, NII and retail investors, what small and big NII mean, and how to read a subscription multiple.',
  reviewed: '2026-12-16',
  intro:
    'An IPO reserves its shares for investor categories. Each category is subscribed separately, which is why an IPO page shows one subscription figure per category.',
  sections: [
    {
      heading: 'The three main categories',
      paragraphs: ['The offer document states the split for each issue. Three categories appear in most book-built issues.'],
      bullets: [
        'QIB: qualified institutional buyers such as mutual funds and insurers.',
        'NII: non-institutional investors, meaning other investors who bid for more than ₹2 lakh (in an SME IPO, more than two lots).',
        'Retail: individual investors who bid for up to ₹2 lakh. SME issues opening on or after 1 July 2025 call this the individual investor category, and its application is exactly two lots, above ₹2 lakh.',
      ],
    },
    {
      heading: 'Small and big NII',
      paragraphs: [
        'For book-built issues opening on or after 1 April 2022, SEBI divides the NII portion in two. One third is for bids above ₹2 lakh and up to ₹10 lakh (small NII), and two thirds is for bids above ₹10 lakh (big NII). Unsubscribed shares in one sub-category may go to the other.',
      ],
    },
    {
      heading: 'Reserved shares for the retail category',
      paragraphs: [
        'SEBI rules require a minimum share of the issue to be offered to retail investors. Under the usual route for book-built issues of profit-making companies this is not less than 35 percent, and NII not less than 15 percent. The offer document states the actual split.',
      ],
    },
    {
      heading: 'Reading a subscription multiple',
      paragraphs: [
        'The subscription multiple is bids received divided by shares on offer in that category. A multiple of 5 means the category received bids for five times the shares reserved for it. A multiple below 1 means fewer bids than shares.',
        'Each category has its own multiple, so a high total can hide a category that was barely subscribed. The multiple describes demand. It says nothing about whether any bid was a good one.',
      ],
    },
    {
      heading: 'Check each issue',
      paragraphs: ['Splits, limits and allotment methods are set per issue in the offer document. This page is general education, not investment advice.'],
    },
  ],
  sources: [
    { label: 'SEBI: FAQs on Issue of Capital and Disclosure Requirements', url: 'https://www.sebi.gov.in/sebi_data/faqfiles/may-2025/1747290561386.pdf' },
    { label: 'NSE: How to invest in an Initial Public Offer', url: 'https://nsearchives.nseindia.com/web/sites/default/files/inline-files/How_to_invest_in_Intial_Public_Offer.pdf' },
  ],
  related: [
    { label: 'How IPO allotment works', href: '/guides/how-ipo-allotment-works' },
    { label: 'Mainboard IPOs', href: '/mainboard-ipos' },
    { label: 'Compare IPOs', href: '/tools/compare' },
  ],
};
