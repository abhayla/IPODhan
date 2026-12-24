import type { Guide } from '../guide-types';

export const lotSizeAndPriceBand: Guide = {
  slug: 'ipo-lot-size-price-band-explained',
  title: 'IPO lot size and price band explained',
  description:
    'What a lot is, how a price band and cut-off price work, and how to work out the amount a bid blocks. Worked example included.',
  reviewed: '2026-12-16',
  intro:
    'An IPO bid is made in lots, at a price inside the price band. Knowing these two terms tells you how much money a bid blocks.',
  steps: [
    { name: 'Find the lot size', text: 'The lot is the minimum number of shares you can bid for. It is printed in the offer document and on the IPO page.' },
    { name: 'Find the price band', text: 'The price band is the lowest (floor) and highest (cap) price at which bids are accepted.' },
    { name: 'Multiply', text: 'Amount blocked for one lot at the cap price = lot size x cap price. For more lots, multiply by the number of lots.' },
  ],
  sections: [
    {
      heading: 'Worked example',
      paragraphs: [
        'Take a made-up issue with a lot of 150 shares and a price band of ₹90 to ₹95. One lot at the cap price is 150 x ₹95 = ₹14,250. Two lots are ₹28,500. These numbers are only an illustration and not a real issue.',
      ],
    },
    {
      heading: 'Bids come in multiples of the lot',
      paragraphs: [
        'You can bid for one lot or a whole number of lots. For retail individual investors in a mainboard IPO the total bid value can be up to ₹2 lakh, which is the retail limit in the ICDR rules. In an SME IPO opening on or after 1 July 2025 an individual investor applies for exactly two lots, above ₹2 lakh, and a bid for more lots is counted as non-institutional.',
      ],
    },
    {
      heading: 'Cut-off price',
      paragraphs: [
        'A retail bid can be made at the cut-off price, which means you accept whatever final issue price is decided inside the band. The amount blocked is calculated at the cap price, and the difference is released if the final price is lower.',
      ],
    },
    {
      heading: 'Price band is not the listing price',
      paragraphs: [
        'The price band is the range in which bids are accepted. The issue price at which shares are allotted is fixed inside the band after bidding closes. The price at which a share trades after listing is set by the market on the listing day.',
      ],
    },
    {
      heading: 'Check each issue',
      paragraphs: ['Lot size and price band differ for every issue and can be revised by the company, including while bidding is open. The offer document is the record. This page is general education, not investment advice.'],
    },
  ],
  sources: [
    { label: 'NSE: How to invest in an Initial Public Offer', url: 'https://nsearchives.nseindia.com/web/sites/default/files/inline-files/How_to_invest_in_Intial_Public_Offer.pdf' },
    { label: 'SEBI: FAQs on Issue of Capital and Disclosure Requirements', url: 'https://www.sebi.gov.in/sebi_data/faqfiles/may-2025/1747290561386.pdf' },
  ],
  related: [
    { label: 'Lot size calculator', href: '/tools/lot-calculator' },
    { label: 'How to apply for an IPO using UPI', href: '/guides/how-to-apply-for-ipo-using-upi' },
    { label: 'Mainboard IPOs', href: '/mainboard-ipos' },
  ],
};
