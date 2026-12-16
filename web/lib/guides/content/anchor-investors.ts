import type { Guide } from '../guide-types';

export const anchorInvestors: Guide = {
  slug: 'what-are-anchor-investors-in-ipo',
  title: 'What are anchor investors in an IPO',
  description:
    'Anchor investors are large institutions that bid a day before a mainboard IPO opens. How the anchor book works and where to find it.',
  reviewed: '2026-12-16',
  intro:
    'Anchor investors are qualified institutional buyers that are allotted shares in a mainboard IPO before it opens to the public. Their bids are made on the day before the issue opens.',
  sections: [
    {
      heading: 'How the anchor book works',
      paragraphs: [
        'The company and its bankers allot part of the QIB portion to anchor investors at a price in the band, one working day before the issue opens. Up to 60 percent of the QIB portion can go to anchors, and one third of the anchor portion is reserved for domestic mutual funds.',
      ],
    },
    {
      heading: 'Where you see it',
      paragraphs: [
        'The anchor allocation is published before the issue opens, with the names of the investors and the price. IPODhan shows it on an IPO page when it is available.',
      ],
    },
    {
      heading: 'What it does and does not tell you',
      paragraphs: [
        'It tells you which institutions took shares and at what price. It does not tell you how the issue will be subscribed or how the shares will trade. Anchor shares are subject to lock-in periods stated in the offer document.',
      ],
    },
    {
      heading: 'Check each issue',
      paragraphs: ['Anchor rules change from time to time, and SEBI has consulted on changes to anchor allocation. Use the offer document of the issue. This page is general education, not investment advice.'],
    },
  ],
  sources: [
    { label: 'SEBI: FAQs on Issue of Capital and Disclosure Requirements', url: 'https://www.sebi.gov.in/sebi_data/faqfiles/may-2025/1747290561386.pdf' },
    { label: 'NSE: How to invest in an Initial Public Offer', url: 'https://nsearchives.nseindia.com/web/sites/default/files/inline-files/How_to_invest_in_Intial_Public_Offer.pdf' },
  ],
  related: [
    { label: 'IPO categories: QIB, NII and retail', href: '/guides/ipo-categories-qib-nii-retail' },
    { label: 'Mainboard IPOs', href: '/mainboard-ipos' },
  ],
};
