import type { Guide } from '../guide-types';

export const howAllotmentWorks: Guide = {
  slug: 'how-ipo-allotment-works',
  title: 'How IPO allotment works',
  description:
    'Why an oversubscribed IPO is allotted by lottery, how the basis of allotment is finalised, listing within T+3, and how to check your status.',
  reviewed: '2026-12-16',
  intro:
    'When investors bid for more shares than are on offer, the issue is oversubscribed and not every bid can be allotted in full. The basis of allotment sets who receives what.',
  sections: [
    {
      heading: 'Who decides the allotment',
      paragraphs: [
        'The registrar to the issue prepares the basis of allotment and finalises it with the designated stock exchange. The offer document describes the method for each category.',
      ],
    },
    {
      heading: 'Retail individual investors',
      paragraphs: [
        'Under the SEBI rules each retail individual investor who is allotted shares gets at least one minimum bid lot, as far as shares are available. Offer documents describe the mechanics: the number of applicants who can be allotted the minimum bid lot is the shares available to the category divided by the lot size. If there are more valid applicants than that, the applicants who receive the lot are chosen by a draw of lots (a lottery).',
        'When applicants outnumber the available lots, a bid for more lots therefore does not bring more shares than the minimum lot.',
      ],
    },
    {
      heading: 'Other categories',
      paragraphs: [
        'Institutional and non-institutional categories follow their own allotment methods, which differ from the retail draw. The offer document describes each method, and the basis of allotment published after the issue closes shows how it was applied.',
      ],
    },
    {
      heading: 'Timeline',
      paragraphs: [
        'Since 1 December 2023 SEBI requires listing within three working days of the issue closing (T+3, where T is the closing day). The offer document lists the dates for the basis of allotment, the unblocking of money and the credit of shares to demat accounts.',
      ],
    },
    {
      heading: 'How to check your allotment',
      paragraphs: [
        'Use the registrar website named in the offer document, or the exchange allotment status page, with your PAN or application number. IPODhan lists the registrar for each issue on its page and in the registrar directory.',
      ],
    },
    {
      heading: 'Reading the numbers',
      paragraphs: [
        'On an IPO page the retail subscription multiple shows how many times the retail category was bid. It is the ratio of bids to shares on offer and says nothing about any one application. Nothing here is investment advice.',
      ],
    },
  ],
  sources: [
    { label: 'SEBI: Reduction of timeline for listing of shares in public issue from T+6 to T+3 days (circular, 9 Aug 2023)', url: 'https://www.sebi.gov.in/legal/circulars/aug-2023/reduction-of-timeline-for-listing-of-shares-in-public-issue-from-existing-t-6-days-to-t-3-days_75122.html' },
    { label: 'SEBI: FAQs on Issue of Capital and Disclosure Requirements', url: 'https://www.sebi.gov.in/sebi_data/faqfiles/may-2025/1747290561386.pdf' },
    { label: 'NSE: How to invest in an Initial Public Offer', url: 'https://nsearchives.nseindia.com/web/sites/default/files/inline-files/How_to_invest_in_Intial_Public_Offer.pdf' },
  ],
  related: [
    { label: 'IPO registrars', href: '/registrars' },
    { label: 'Mainboard IPOs', href: '/mainboard-ipos' },
    { label: 'How to apply for an IPO using UPI', href: '/guides/how-to-apply-for-ipo-using-upi' },
    { label: 'What is ASBA in an IPO', href: '/guides/what-is-asba-in-ipo' },
  ],
};
