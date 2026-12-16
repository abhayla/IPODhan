import type { Guide } from '../guide-types';

export const whatIsAsba: Guide = {
  slug: 'what-is-asba-in-ipo',
  title: 'What is ASBA in an IPO',
  description:
    'ASBA means Application Supported by Blocked Amount. How the blocking works, the bank and UPI routes, and when the money is released.',
  reviewed: '2026-12-16',
  intro:
    'ASBA stands for Application Supported by Blocked Amount. Your bid amount is held (blocked) in your own bank account until the allotment is decided, instead of being paid out when you apply.',
  sections: [
    {
      heading: 'How it works',
      paragraphs: [
        'When you bid, your bank blocks the bid amount in your account. The company is paid only for the shares allotted to you, and the rest of the blocked amount is released.',
      ],
    },
    {
      heading: 'Two ways to use ASBA',
      paragraphs: ['Both routes block money in your own account; they differ in how you give the instruction.'],
      bullets: [
        'Through your bank: an ASBA form or the net banking IPO option, where the bank blocks the amount directly.',
        'Through your broker with UPI: you enter your UPI ID and approve a block request in your UPI app. UPI is for individual investors. See the UPI guide.',
      ],
    },
    {
      heading: 'After the issue closes',
      paragraphs: [
        'The registrar finalises the basis of allotment with the exchange. For shares allotted to you the blocked money is debited. For shares not allotted it is unblocked. The offer document gives the dates for each step.',
      ],
    },
    {
      heading: 'Common points of confusion',
      paragraphs: ['Blocked money is not a payment. You cannot spend it while blocked, but it has not left your account.'],
      bullets: [
        'A bid is valid only if the block succeeded. A rejected block means no bid.',
        'To change or withdraw a bid, go to the broker or bank that took it.',
      ],
    },
    {
      heading: 'Check the issue you are bidding in',
      paragraphs: ['Process details and timelines differ by issue and change over time, so confirm them in the offer document. This page is general education, not investment advice.'],
    },
  ],
  sources: [
    { label: 'NSE: FAQs on ASBA IPO for investors', url: 'https://nsearchives.nseindia.com/web/sites/default/files/inline-files/FAQs%20on%20ASBA%20IPO%20for%20Investors_2.pdf' },
    { label: 'SEBI: Use of UPI with ASBA in public issues, FAQ', url: 'https://www.sebi.gov.in/sebi_data/commondocs/mar-2019/useofunifiedpaymentinterfacefaq_p.pdf' },
  ],
  related: [
    { label: 'How to apply for an IPO using UPI', href: '/guides/how-to-apply-for-ipo-using-upi' },
    { label: 'How IPO allotment works', href: '/guides/how-ipo-allotment-works' },
    { label: 'IPO registrars', href: '/registrars' },
  ],
};
