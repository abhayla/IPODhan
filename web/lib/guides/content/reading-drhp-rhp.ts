import type { Guide } from '../guide-types';

export const readingDrhpRhp: Guide = {
  slug: 'how-to-read-drhp-rhp-prospectus',
  title: 'How to read a DRHP, RHP and prospectus',
  description:
    'The three IPO documents, what changes between them, and the sections of an offer document worth reading first: objects, risks, financials, litigation.',
  reviewed: '2026-12-16',
  intro:
    'A company publishes its IPO details in three documents over time. They hold the same kind of information and the later ones carry the final numbers.',
  steps: [
    { name: 'Start with the issue summary', text: 'Find the summary of the issue: size, fresh issue versus offer for sale, and the share of each category.' },
    { name: 'Read the objects of the issue', text: 'See what the money raised will be used for. A large offer for sale means the money goes to the selling shareholders, not to the company.' },
    { name: 'Read the risk factors', text: 'These are the risks the company itself states. Read those specific to the business before the general ones.' },
    { name: 'Check the financial information', text: 'Look at revenue, profit, debt and cash flow over the years shown, and the basis for the issue price.' },
    { name: 'Check outstanding litigation', text: 'The document lists legal cases against the company, promoters and directors.' },
  ],
  sections: [
    {
      heading: 'The three documents',
      paragraphs: ['Each document has its own purpose and date.'],
      bullets: [
        'Draft red herring prospectus (DRHP): filed with SEBI before the issue, open to public comments. It has no price band yet.',
        'Red herring prospectus (RHP): filed before the issue opens. The price band and lot size are stated in it or in a price band advertisement published before the issue opens.',
        'Prospectus: filed after the issue price is fixed, with the final issue price and size.',
      ],
    },
    {
      heading: 'Where IPODhan links them',
      paragraphs: ['Each IPO page links its offer documents when they are available. If a document is missing there, the exchange and SEBI websites hold them.'],
    },
    {
      heading: 'Check the date of the document',
      paragraphs: ['Figures in a DRHP can change by the time of the RHP. When two documents differ, the later one is the record. This page is general education, not investment advice.'],
    },
  ],
  sources: [
    { label: 'SEBI: FAQs on Issue of Capital and Disclosure Requirements', url: 'https://www.sebi.gov.in/sebi_data/faqfiles/may-2025/1747290561386.pdf' },
    { label: 'NSE: How to invest in an Initial Public Offer', url: 'https://nsearchives.nseindia.com/web/sites/default/files/inline-files/How_to_invest_in_Intial_Public_Offer.pdf' },
  ],
  related: [
    { label: 'Mainboard IPO prospectus list', href: '/mainboard-ipo-prospectus' },
    { label: 'SME IPO prospectus list', href: '/sme-ipo-prospectus' },
    { label: 'IPO categories: QIB, NII and retail', href: '/guides/ipo-categories-qib-nii-retail' },
  ],
};
