/**
 * Requirement 1.9, BSE circulars: what one exchange notice states about one stored IPO. Fixed rules only (D211).
 * A status is stated only when the notice's subject and its operative sentence are ones seen on real BSE notices
 * (20261224-47, 20260422-38), the named company is this one and both scheduled dates are the stored ones. Every
 * other notice that names the IPO with pull or correction wording is for the admin and changes nothing.
 */
import { foldCompanySpelling } from '@ipodhan/shared/utils/company-identity-fold';

export interface BseNotice {
  /** `20261224-47`: issue date and that day's running number. */
  id: string;
  title: string;
  url: string;
}

export interface CircularTarget {
  companyName: string;
  openDate: string;
  closeDate: string;
}

export type CircularVerdict =
  | { kind: 'status'; status: 'POSTPONED' }
  | { kind: 'other-company' }
  | { kind: 'unread'; reason: string };

const NOTICE_URL = /^https:\/\/www\.bseindia\.com\/downloads\/UploadDocs\/Notices\/(\d{8}-\d+)\/\1\.pdf$/;

/** Subject wording that may change, or take back, what the page says about an issue. */
const MATTERS = /\b(?:postpon|defer|reschedul|suspen|withdr[ae]w|cancel|abandon|scrap|revo[kc]|resum|corrigend|addend|correct|revis)\w*|\bcall(?:s|ed|ing)?[\s-]*off\b/i;
const PULL_STEMS = /\b(?:postpon|defer|reschedul|suspen|withdr[ae]w|cancel|abandon|scrap|revo[kc]|resum)\w*|\bcall(?:s|ed|ing)?[\s-]*off\b/i;

const LISTED_SUBJECTS: RegExp[] = [
  /^postponement of the sme ipo of (?<name>.+)$/,
  /^postponement of issue opening of (?<name>.+) - sme ipo$/,
];

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const DATE = `(?:${MONTHS.join('|')}) \\d{1,2}, \\d{4}`;

/** The whole operative sentence; only its letter date varies between the recorded notices. */
const LISTED_SENTENCES: RegExp[] = [
  `on the basis of the communication received from the company and the merchant banker vide their letters dated ${DATE}, it is hereby notified that the company has decided to postpone the issue citing prevailing market conditions\\.`,
  `basis the communications received from the company and the merchant banker vide their email intimation dated ${DATE}, it is hereby notified that the company has decided to postpone its sme ipo\\.`,
].map((s) => new RegExp(`(?<=\\. )${s}`));

const flat = (s: string) => s.replace(/\s+/g, ' ').trim();

function decodeXml(s: string): string {
  return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&');
}

/** The exchange's RSS feed. An item whose link is not a BSE notice file is dropped. */
export function parseNoticeFeed(xml: string): BseNotice[] {
  const notices: BseNotice[] = [];
  for (const [, item] of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const title = flat(decodeXml(/<title>([\s\S]*?)<\/title>/.exec(item)?.[1] ?? ''));
    const url = flat(decodeXml(/<link>([\s\S]*?)<\/link>/.exec(item)?.[1] ?? ''));
    const id = NOTICE_URL.exec(url)?.[1];
    if (id && title) notices.push({ id, title, url });
  }
  return notices;
}

const noticeOrder = (id: string) => id.split('-').map((part) => part.padStart(8, '0')).join('');

/** This IPO's notices that could matter, newest first. */
export function noticesAbout(notices: readonly BseNotice[], companyName: string): BseNotice[] {
  const name = foldCompanySpelling(companyName);
  if (name.length < 4) return [];
  return notices
    .filter((n) => MATTERS.test(n.title) && foldCompanySpelling(n.title).includes(name))
    .sort((a, b) => noticeOrder(b.id).localeCompare(noticeOrder(a.id)));
}

function isoDates(text: string): Set<string> {
  const found = new Set<string>();
  for (const [date] of text.matchAll(new RegExp(DATE, 'g'))) {
    const [month, day, year] = date.replace(',', '').split(' ');
    found.add(`${year}-${String(MONTHS.indexOf(month) + 1).padStart(2, '0')}-${day.padStart(2, '0')}`);
  }
  return found;
}

export function readCircular(title: string, pdfText: string, target: CircularTarget): CircularVerdict {
  const subject = flat(title).toLowerCase();
  const named = LISTED_SUBJECTS.map((p) => p.exec(subject)?.groups?.name).find(Boolean);
  if (!named) return { kind: 'unread', reason: 'the subject is not a listed one' };
  if (foldCompanySpelling(named) !== foldCompanySpelling(target.companyName)) return { kind: 'other-company' };

  const text = flat(pdfText).toLowerCase();
  const start = text.indexOf('this is with reference to');
  const end = text.indexOf('market participants may please note');
  if (start < 0 || end <= start) return { kind: 'unread', reason: 'the notice body was not found' };
  const body = text.slice(start, end);

  const sentence = LISTED_SENTENCES.map((p) => p.exec(body)?.[0]).find(Boolean);
  if (!sentence) return { kind: 'unread', reason: 'the wording is not a listed sentence' };
  if (PULL_STEMS.test(body.replace(sentence, ' '))) return { kind: 'unread', reason: 'the notice says more about the issue than the listed sentence' };

  const dates = isoDates(body.replace(sentence, ' '));
  if (!dates.has(target.openDate) || !dates.has(target.closeDate)) {
    return { kind: 'unread', reason: 'the dates in the notice are not the dates on the page' };
  }
  return { kind: 'status', status: 'POSTPONED' };
}
