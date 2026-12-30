/**
 * Requirement 1.9, BSE circulars: what one exchange notice states about one stored IPO. Fixed rules only (D211).
 * A status is stated only when the subject and the WHOLE body are ones seen on real BSE notices (20261224-47,
 * 20260422-38): nothing added, the named company is this one and both scheduled dates are the stored ones.
 * Uncertain means the page is unchanged and the admin is told.
 */
import { foldCompanySpelling } from '@ipodhan/shared/utils/company-identity-fold';

export interface BseNotice {
  /** `20261224-47`: issue date and that day's running number. */
  id: string;
  title: string;
  url: string;
  /** Epoch ms of the feed's pubDate; NaN when the feed gives none. */
  publishedAt: number;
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

// The name ends at its FIRST legal suffix: any word after it ("... Ltd stands withdrawn by BSE Limited") makes the
// subject a different one.
const NAME = '(?<name>(?:(?!\\b(?:limited|ltd)\\b).)+ (?:limited|ltd)\\.?)';
const LISTED_SUBJECTS: RegExp[] = [
  new RegExp(`^postponement of the sme ipo of ${NAME}$`),
  new RegExp(`^postponement of issue opening of ${NAME} - sme ipo$`),
];

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const DATE = `(?:${MONTHS.join('|')}) \\d{1,2}, \\d{4}`;

const DAY = '(?:mon|tues|wednes|thurs|fri|satur|sun)day';
const ON = (group: string) => `(?:${DAY}, )?(?<${group}>${DATE})(?: \\(${DAY}\\))?`;

/** The body, start to signature, as the two recorded notices print it. Anything else in it is not understood. */
const INTRO = new RegExp(
  `^this is with reference to the sme ipo of (?<name>.+?) \\([“"]?(?:issue|company)[”"]?\\) which (?:was|is) scheduled to open (?:from|tomorrow on) ${ON('open')} and (?:close|scheduled to close) on ${ON('close')}\\. `,
);
const LISTED_SENTENCES: RegExp[] = [
  `on the basis of the communication received from the company and the merchant banker vide their letters dated ${DATE}, it is hereby notified that the company has decided to postpone the issue citing prevailing market conditions\\.`,
  `basis the communications received from the company and the merchant banker vide their email intimation dated ${DATE}, it is hereby notified that the company has decided to postpone its sme ipo\\.`,
].map((s) => new RegExp(`^${s}`));
const TITLES = '(?:(?:deputy |assistant )?vice president|(?:(?:senior|assistant|deputy|additional) )?(?:general )?manager)';
const CLOSING = new RegExp(
  `^ market participants may please note the same\\.(?: for bse limited)?(?: (?:[a-z]+\\.? ){1,4}?${TITLES})? (?:${DAY}, )?${DATE}$`,
);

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
    const publishedAt = Date.parse(/<pubDate>([\s\S]*?)<\/pubDate>/.exec(item)?.[1] ?? '');
    if (id && title) notices.push({ id, title, url, publishedAt });
  }
  return notices;
}

const noticeOrder = (id: string) => id.split('-').map((part) => part.padStart(8, '0')).join('');

/**
 * Every notice that names this IPO, newest first, once one of them may change the issue; else none. A newer notice
 * of any wording therefore decides over an older postponement. A listed postponement of a company with another
 * (longer) name is dropped, so it never hides this one.
 */
export function noticesAbout(notices: readonly BseNotice[], companyName: string, keepOtherNames = false): BseNotice[] {
  const name = foldCompanySpelling(companyName);
  if (name.length < 4) return [];
  const about = notices.filter((n) => {
    if (!foldCompanySpelling(n.title).includes(name)) return false;
    const named = listedName(n.title);
    return keepOtherNames || !named || foldCompanySpelling(named) === name;
  });
  if (!about.some((n) => MATTERS.test(n.title))) return [];
  return about.sort((a, b) => noticeOrder(b.id).localeCompare(noticeOrder(a.id)));
}

function isoDate(date: string): string {
  const [month, day, year] = date.replace(',', '').split(' ');
  return `${year}-${String(MONTHS.indexOf(month) + 1).padStart(2, '0')}-${day.padStart(2, '0')}`;
}

const listedName = (title: string) =>
  LISTED_SUBJECTS.map((p) => p.exec(flat(title).toLowerCase())?.groups?.name).find(Boolean);

export const isListedPostponement = (title: string): boolean => Boolean(listedName(title));

export function readCircular(title: string, pdfText: string, target: CircularTarget): CircularVerdict {
  const named = listedName(title);
  if (!named) return { kind: 'unread', reason: 'the subject is not a listed one' };
  if (foldCompanySpelling(named) !== foldCompanySpelling(target.companyName)) return { kind: 'other-company' };

  const text = flat(pdfText.replace(/-- \d+ of \d+ --/g, ' ')).toLowerCase();
  const start = text.indexOf('this is with reference to');
  if (start < 0) return { kind: 'unread', reason: 'the notice body was not found' };
  const body = text.slice(start);

  const intro = INTRO.exec(body);
  if (!intro?.groups) return { kind: 'unread', reason: 'the opening of the notice is not the listed wording' };
  const rest = body.slice(intro[0].length);
  const sentence = LISTED_SENTENCES.map((p) => p.exec(rest)?.[0]).find(Boolean);
  if (!sentence) return { kind: 'unread', reason: 'the wording is not a listed sentence' };
  if (!CLOSING.test(rest.slice(sentence.length))) return { kind: 'unread', reason: 'the notice says more than the listed wording' };

  const { name, open, close } = intro.groups;
  if (foldCompanySpelling(name) !== foldCompanySpelling(target.companyName)) {
    return { kind: 'unread', reason: 'the notice names another company than its subject' };
  }
  if (isoDate(open) !== target.openDate || isoDate(close) !== target.closeDate) {
    return { kind: 'unread', reason: 'the dates in the notice are not the dates on the page' };
  }
  return { kind: 'status', status: 'POSTPONED' };
}
