/**
 * Per-IPO FAQ built only from fields the page already holds.
 *
 * Rule (project: blank/awaited, never a guess): a question is emitted only when
 * every fact its answer states is present. No advice wording, no GMP.
 */

export interface IpoFaqInput {
  companyName: string;
  status: string;
  openDate: string | null;
  closeDate: string | null;
  allotmentDate: string | null;
  listingDate: string | null;
  priceRangeMin: number | null;
  priceRangeMax: number | null;
  lotSize: number | null;
  registrarName: string | null;
  upiCutoffTime: string | null;
}

export interface IpoFaqItem {
  question: string;
  answer: string;
}

// No FAQ when the stored dates no longer describe a live issue: withdrawn, delisted, or postponed (dates stale).
const NO_FAQ_STATUSES = new Set(['WITHDRAWN', 'DELISTED', 'POSTPONED']);

function fmtDate(d: string): string {
  return new Date(d).toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  });
}

function inr(n: number): string {
  return `₹${n.toLocaleString('en-IN')}`;
}

export function buildIpoFaq(ipo: IpoFaqInput): IpoFaqItem[] {
  if (NO_FAQ_STATUSES.has((ipo.status || '').toUpperCase())) return [];
  const name = ipo.companyName;
  const items: IpoFaqItem[] = [];

  if (ipo.openDate && ipo.closeDate) {
    items.push({
      question: `What are the open and close dates of the ${name} IPO?`,
      answer: `The ${name} IPO subscription window is scheduled from ${fmtDate(ipo.openDate)} to ${fmtDate(ipo.closeDate)}. Dates can change until the exchange confirms them.`,
    });
  }

  if (ipo.priceRangeMin && ipo.priceRangeMax) {
    const band =
      ipo.priceRangeMin === ipo.priceRangeMax
        ? `${inr(ipo.priceRangeMax)} per share`
        : `${inr(ipo.priceRangeMin)} to ${inr(ipo.priceRangeMax)} per share`;
    items.push({
      question: `What is the price band of the ${name} IPO?`,
      answer: `The price band of the ${name} IPO is ${band}.`,
    });
  }

  if (ipo.lotSize) {
    const base = `One lot of the ${name} IPO is ${ipo.lotSize.toLocaleString('en-IN')} shares.`;
    const minInvestment = ipo.priceRangeMax
      ? ` At the upper end of the price band one lot costs ${inr(ipo.lotSize * ipo.priceRangeMax)}.`
      : '';
    items.push({ question: `What is the lot size of the ${name} IPO?`, answer: base + minInvestment });
  }

  if (ipo.allotmentDate) {
    const registrar = ipo.registrarName
      ? ` The allotment status can be checked on the website of the registrar, ${ipo.registrarName}.`
      : '';
    items.push({
      question: `What is the allotment date of the ${name} IPO?`,
      answer: `The basis of allotment for the ${name} IPO is expected on ${fmtDate(ipo.allotmentDate)}; the date is tentative.${registrar}`,
    });
  }

  if (ipo.listingDate) {
    items.push({
      question: `What is the listing date of the ${name} IPO?`,
      answer: `The ${name} IPO listing is expected on ${fmtDate(ipo.listingDate)}; the date is tentative.`,
    });
  }

  if (ipo.upiCutoffTime) {
    items.push({
      question: `What is the UPI mandate cut-off time for the ${name} IPO?`,
      answer: `The UPI mandate cut-off for the ${name} IPO is ${ipo.upiCutoffTime}.`,
    });
  }

  // A page with no stored fact to answer from gets no FAQ (a lone generic answer is thin content).
  if (items.length === 0) return [];

  items.push({
    question: `How can an investor bid in the ${name} IPO?`,
    answer:
      'An IPO bid is placed through a broker app or net banking using ASBA or UPI. The bid amount is blocked in the bank account and is released if no shares are allotted.',
  });

  return items;
}

export function generateFaqPageSchema(items: IpoFaqItem[]) {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: items.map((i) => ({
      '@type': 'Question',
      name: i.question,
      acceptedAnswer: { '@type': 'Answer', text: i.answer },
    })),
  };
}
