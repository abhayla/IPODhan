import type { Guide } from '../guide-types';

export const applyIpoUpi: Guide = {
  slug: 'how-to-apply-for-ipo-using-upi',
  title: 'How to apply for an IPO using UPI',
  description:
    'Step by step: how an individual investor bids for an IPO with a UPI ID, approves the mandate, and what happens to the blocked amount.',
  reviewed: '2026-12-16',
  intro:
    'UPI is one way for an individual investor to pay for an IPO bid. The money is blocked in your bank account when you approve the mandate and is taken only for shares actually allotted.',
  steps: [
    {
      name: 'Read the issue details',
      text: 'Note the price band, lot size, opening and closing dates and the bidding closing time from the IPO page or the offer document.',
    },
    {
      name: 'Keep a demat account and your own UPI ID ready',
      text: 'The bid is placed through your broker or bank. The UPI ID must be linked to a bank account that can be blocked.',
    },
    {
      name: 'Place the bid',
      text: 'In the IPO section of your broker or bank app, choose the issue and the individual (retail) category, enter the number of lots and a price within the band or at cut-off, and enter your UPI ID.',
    },
    {
      name: 'Approve the mandate in your UPI app',
      text: 'A block request reaches your UPI app. Approve it with your UPI PIN before the mandate acceptance time on the last day. An unapproved request means no valid bid.',
    },
    {
      name: 'Wait for the basis of allotment',
      text: 'After the issue closes the registrar finalises the basis of allotment. Money for shares you were not allotted is unblocked.',
    },
  ],
  sections: [
    {
      heading: 'Who can use UPI for an IPO bid',
      paragraphs: [
        'UPI is meant for individual investors. A retail individual investor in a mainboard IPO is one who bids for a value of up to ₹2 lakh; in an SME IPO under the two-lot rule, an individual investor applies for exactly two lots, above ₹2 lakh. SEBI raised the application limit for UPI-based bids to ₹5 lakh for issues opening on or after 1 May 2022.',
      ],
    },
    {
      heading: 'Changing or cancelling a bid',
      paragraphs: [
        'A UPI bid cannot be changed inside the UPI app. Changes and withdrawals go through the broker or bank where the bid was placed, until the issue closes.',
      ],
      bullets: [
        'After a change of amount you get a fresh block request that must be approved again.',
        'If you cancel a bid, do not approve the old mandate request. Approving it blocks money again and delays its release.',
      ],
    },
    {
      heading: 'What "blocked" means',
      paragraphs: [
        'The amount stays in your account and is not paid to the company until allotment. If you are allotted fewer shares than you bid for, or none, the unused part is unblocked. See the guide on ASBA and the guide on how allotment works.',
      ],
    },
    {
      heading: 'Check before every bid',
      paragraphs: [
        'Rules and cut-off times are set per issue in its offer document, and SEBI and the exchanges change them from time to time. Always check the closing time of the issue you are bidding in. This page explains the process and is not investment advice.',
      ],
    },
  ],
  sources: [
    { label: 'SEBI: Use of UPI with ASBA in public issues, FAQ', url: 'https://www.sebi.gov.in/sebi_data/commondocs/mar-2019/useofunifiedpaymentinterfacefaq_p.pdf' },
    { label: 'NSE: FAQs on e-IPO', url: 'https://www.nseindia.com/static/trade/e-ipo-faqs' },
    { label: 'NSE: How to invest in an Initial Public Offer', url: 'https://nsearchives.nseindia.com/web/sites/default/files/inline-files/How_to_invest_in_Intial_Public_Offer.pdf' },
  ],
  related: [
    { label: 'What is ASBA in an IPO', href: '/guides/what-is-asba-in-ipo' },
    { label: 'How IPO allotment works', href: '/guides/how-ipo-allotment-works' },
    { label: 'Open and upcoming mainboard IPOs', href: '/mainboard-ipos' },
    { label: 'Lot size calculator', href: '/tools/lot-calculator' },
  ],
};
