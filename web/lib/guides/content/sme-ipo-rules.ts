import type { Guide } from '../guide-types';

export const smeIpoRules: Guide = {
  slug: 'sme-ipo-rules-explained',
  title: 'SME IPO rules explained',
  description:
    'How SME IPOs differ from mainboard IPOs: the two SME platforms, the individual investor category, the two-lot minimum, and offer for sale limits.',
  reviewed: '2026-12-16',
  intro:
    'An SME IPO is a public issue by a smaller company that lists on an SME platform of an exchange instead of the main board. The rules for bidding and for the issue differ from a mainboard IPO, and they have been tightened recently.',
  sections: [
    {
      heading: 'Two platforms, one exchange per company',
      paragraphs: [
        'SME shares list on NSE Emerge or on the BSE SME platform. A company lists on one of them, not both.',
      ],
    },
    {
      heading: 'Bidding: the individual investor category',
      paragraphs: [
        'For SME issues the retail category is called the individual investor category, and exchange circulars set its minimum application at two lots, which is a value above ₹2 lakh. This is different from a mainboard IPO, where a retail bid can be a single lot. Because of this, the arithmetic on the retail category of a mainboard IPO does not apply to an SME issue.',
      ],
    },
    {
      heading: 'Limits on offer for sale',
      paragraphs: [
        'NSE circulars following SEBI changes of December 2024 limit the offer for sale in an SME IPO to 20 percent of the issue size, and a selling shareholder cannot sell more than 50 percent of their holding in the issue.',
      ],
    },
    {
      heading: 'Eligibility and market making',
      paragraphs: [
        'Exchanges set eligibility tests for SME issuers, including a record of operating profit, and an SME issue has a market maker whose job is to quote buy and sell prices for a period after listing. The offer document states the details for the issue.',
      ],
    },
    {
      heading: 'Where to find SME IPOs on IPODhan',
      paragraphs: ['SME issues are listed on their own pages, with the same issue details as mainboard IPOs.'],
    },
    {
      heading: 'Check each issue',
      paragraphs: ['SME rules have changed several times since 2024. Always use the offer document and the current exchange circulars. This page is general education, not investment advice.'],
    },
  ],
  sources: [
    { label: 'NSE circular on SME IPO eligibility and offer for sale (Dec 2024)', url: 'https://nsearchives.nseindia.com/content/circulars/CML65739.pdf' },
    { label: 'NSE circular IPO68604 (IPO bidding categories and times)', url: 'https://nsearchives.nseindia.com/content/circulars/IPO68604.pdf' },
  ],
  related: [
    { label: 'SME IPOs', href: '/sme-ipos' },
    { label: 'IPO categories: QIB, NII and retail', href: '/guides/ipo-categories-qib-nii-retail' },
    { label: 'How IPO allotment works', href: '/guides/how-ipo-allotment-works' },
  ],
};
