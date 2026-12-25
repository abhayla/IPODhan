/**
 * Download verification — decision-matrix §3, "verify before trusting any download".
 *
 * The defect this closes (RC4): the old path trusted an HTTP 200. BSE does not
 * earn that trust. Verified live on 2026-08-28 against a deliberately mangled
 * `listing.bseindia.com` path:
 *
 *     HTTP/1.1 302 Redirect
 *     Location: https://listing.bseindia.com/notfound.htm
 *     Content-Type: text/html; charset=UTF-8
 *     Content-Length: 164
 *     <head><title>Document Moved</title></head>
 *     <body><h1>Object Moved</h1>This document may be found <a HREF="...">here</a></body>
 *
 * A redirect-FOLLOWING client (which `fetch` is by default) ends up on
 * `notfound.htm` at **200 text/html** — the matrix's "200 with an HTML Object
 * Moved body". So status is never the signal: content-type, size, magic bytes
 * and an HTML sniff are.
 *
 * PURE: every function takes an already-downloaded buffer plus its response
 * metadata. No network, no filesystem, no logging — so every rule is unit
 * testable against a byte array.
 */

import { createHash } from 'node:crypto';
import { proveIssuer } from './document-issuer-proof.js';
import { readCins } from './document-identity-binding.js';
import { extractPdfMembersFromZip, looksLikePdf, type ZipPdfMember } from './primary-source-discovery.js';
import { classifyByTitle, isNseRatiosArchiveUrl } from './document-classifier.js';
import type { DocumentType } from './document-types.js';

/** Minimum plausible size for a real filing. The BSE error page is 164 bytes. */
export const MIN_DOCUMENT_BYTES = 50 * 1024;

/**
 * Hard ceiling (matrix F20 — zip bombs / pathological scans). Lowered from
 * 150 MB to 100 MB per the item-22 build card's probe measurement.
 * Overridable via `PROSPECTUS_MAX_DOCUMENT_MB` (see {@link getMaxDocumentBytes}) —
 * a config change, not a redeploy, matching `PROSPECTUS_STORE_MAX_GB`'s pattern
 * in `document-store.ts`.
 */
export const MAX_DOCUMENT_BYTES = 100 * 1024 * 1024;

const DEFAULT_MAX_DOCUMENT_MB = 100;

/**
 * The effective document byte cap: `PROSPECTUS_MAX_DOCUMENT_MB` when set to a
 * finite positive number, `MAX_DOCUMENT_BYTES` (100 MB) otherwise. Read by
 * both `verifyDownload`'s post-hoc size check and `defaultFetcher`'s
 * streaming cap so the two never disagree.
 */
export function getMaxDocumentBytes(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.PROSPECTUS_MAX_DOCUMENT_MB);
  return (Number.isFinite(n) && n > 0 ? n : DEFAULT_MAX_DOCUMENT_MB) * 1024 * 1024;
}



export type VerifyFailureReason =
  | 'http_error'
  | 'html_body'
  | 'wrong_content_type'
  | 'too_small'
  | 'too_large'
  | 'zip_without_pdf'
  | 'not_a_pdf'
  | 'wrong_company'
  // Not proven either way: nothing is stored, the link is listed and asked again next cycle.
  | 'unproven_company'
  | 'unreadable_cover'
  | 'unzipped_too_small'
  | 'unreadable_pdf';

export interface DownloadResponseMeta {
  status: number;
  contentType?: string | null;
  /** The URL actually fetched (post-redirect when known) — recorded in lineage. */
  url: string;
}

export interface VerifyOptions {
  /** When given, the cover page must PROVE it is this company's document (§3 step 4, `proveIssuer`). */
  expectedCompanyName?: string;
  /** The IPO's stored CIN and NSE symbol: the other two ways a document proves itself. */
  expectedCin?: string | null;
  expectedSymbol?: string | null;
  /** True when `coverText` came from OCR of a scanned page 1 (`document-cover-ocr.ts`). */
  coverFromOcr?: boolean;
  /** True when OCR ran and still read too little to judge (the caller's `judgeCoverText`). */
  coverOcrUnreadable?: boolean;
  /**
   * Size ceiling override. Injectable so the F20 refusal can be exercised
   * without allocating 150 MB in a unit test, and so a future per-source cap
   * needs no change here. Defaults to MAX_DOCUMENT_BYTES.
   */
  maxBytes?: number;
  /**
   * Which document this download is supposed to BE. Used to pick the right
   * member out of a multi-PDF zip — see `selectZipMemberForType`.
   */
  wantedType?: DocumentType;
  /**
   * Page-1 text, ALREADY extracted by the caller (`pdf-cover-text.ts`).
   *
   * Passed in rather than extracted here so this module stays pure and
   * synchronous — every rule in it is decidable from bytes. Absent or empty
   * means the check is skipped, which is the correct behaviour for a scanned or
   * font-subsetted filing (matrix E4), not a reason to reject one.
   */
  coverText?: string;
  /**
   * True when page-1 extraction FAILED STRUCTURALLY (a parse error), as opposed
   * to succeeding with no usable text.
   *
   * The distinction is the whole point. A scanned or font-subsetted filing has a
   * valid structure and an empty text layer — normal, and the cover check is
   * skipped (E4). A PDF the parser cannot open at all has 0 readable pages, and
   * the matrix records exactly that case live: SEBI's copy of one DRHP was
   * structurally broken. Storing it would hand WP C a file it can never read,
   * so it is rejected here instead.
   */
  coverExtractFailed?: boolean;
}

/**
 * Split into named arms with an explicit guard because this workspace compiles
 * with `strict: false` (deliberate — see shared-package-build.md), and without
 * strictNullChecks TypeScript will not narrow a `ok: true | false` discriminant
 * through `if (verdict.ok)`. `isVerifyFailure` gives consumers the narrowing the
 * compiler flags cannot.
 */
export type VerifySuccess = {
  ok: true;
  /** The PDF bytes — unwrapped from the zip when the download was a zip. */
  pdf: Buffer;
  sha256: string;
  bytes: number;
  wasZip: boolean;
  /** The zip member chosen, when the download was a zip. For the attempt log. */
  zipMember?: string;
  /**
   * Whether the cover-page company check actually RAN. Recorded so a skip is
   * visible in the attempt log instead of looking like a pass — the failure mode
   * this whole check was silently in for the first cut of T-403.
   */
  coverCheck: 'passed' | 'skipped_no_text_layer' | 'skipped_not_requested';
  /**
   * Set when the chosen zip member's own NAME classifies as a DIFFERENT type
   * from the one requested (T-403 V8).
   *
   * This is information, not an error. India's exchanges genuinely label the
   * same PDF differently: NSE's `RATIOS_<SYM>.zip` ("Ratios / Basis of Issue
   * Price") contains the price-band newspaper advertisement, because that ad IS
   * the document carrying the basis of issue price — while BSE publishes the
   * same thing under `Price_Band_Advertisement`. Both are correctly typed for
   * their own source, which is why this is recorded rather than 'corrected':
   * rewriting NSE's type to BSE's would misrepresent what NSE actually served.
   * The sha256 dedup already links the two when the bytes match.
   */
  memberTypeMismatch?: string;
  /**
   * Item 22 (OD-36, F-154): the chosen member's 1-based position among the
   * zip's PDF members. Written to `documents.part_number`. Absent for a bare
   * PDF and for a one-member zip (the whole document, so NULL).
   */
  zipPosition?: number;
  /**
   * Item 22 (OD-36, F-154): EVERY other PDF member of the zip, each already
   * classified and size-checked. The one-member unwrap used to discard these
   * silently; 41 of 41 NSE offer-document zips on staging hold two or more, and
   * 5 of them carry a corrigendum or price-band notice. The runner decides what
   * to store from `disposition`; the verifier stays pure.
   */
  otherZipMembers?: ZipMemberReport[];
};

/**
 * What one non-chosen zip member is, decided from its name and size alone.
 *
 *  - `gid`: the exchange's General Information Document, a generic leaflet
 *    shipped beside every offer document. Never stored, logged by name.
 *  - `typed`: its name (or its sub-folder, see `classifyZipMemberName`) names a
 *    tracked document type. `typedBy` records which.
 *  - `unclassified`: names nothing we track. Never stored under a guessed type.
 *  - `too_small` / `too_large`: the download-level floor and cap, re-applied
 *    per member (a member is stored as its own document, so it must pass the
 *    same size rules a bare download does).
 */
export type ZipMemberDisposition = 'gid' | 'typed' | 'unclassified' | 'too_small' | 'too_large';

export interface ZipMemberReport {
  name: string;
  position: number;
  bytes: number;
  sha256: string;
  content: Buffer;
  disposition: ZipMemberDisposition;
  /** Set for `typed` (and for a size-refused member whose name was typed). */
  type?: DocumentType;
  typedBy?: 'name' | 'folder';
}

export type VerifyFailure = { ok: false; reason: VerifyFailureReason; detail: string; printedCins?: string[] };

/** True when the verdict is a failure — and narrows it for the caller. */
export function isVerifyFailure(result: VerifyResult): result is VerifyFailure {
  return result.ok === false;
}

export type VerifyResult = VerifySuccess | VerifyFailure;

const fail = (reason: VerifyFailureReason, detail: string): VerifyResult => ({
  ok: false,
  reason,
  detail,
});

/** sha256 hex of a buffer. The dedup identity across sources (matrix E7/R2). */
export function sha256Hex(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

/**
 * True when the bytes look like an HTML document rather than a filing.
 *
 * Checked on the RAW body regardless of the declared content-type, because the
 * BSE not-found page is the failure we are actually guarding against and a
 * misconfigured host can serve HTML under any content-type. Only the first
 * bytes are examined; a leading BOM/whitespace is skipped.
 */
export function looksLikeHtml(buf: Buffer): boolean {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return false;
  const head = buf.subarray(0, 512).toString('latin1').replace(/^﻿/, '').trimStart().toLowerCase();
  return (
    head.startsWith('<!doctype html') ||
    head.startsWith('<html') ||
    head.startsWith('<head') ||
    head.startsWith('<body') ||
    head.includes('object moved')
  );
}

/** True when the declared content-type is one a filing may legitimately have. */
export function isAcceptableContentType(contentType: string | null | undefined): boolean {
  if (!contentType) return false; // absent is not acceptable — we cannot vouch for it
  const ct = contentType.toLowerCase();
  if (ct.includes('text/html') || ct.includes('application/xhtml')) return false;
  return (
    ct.includes('application/pdf') ||
    ct.includes('application/zip') ||
    ct.includes('application/x-zip') ||
    ct.includes('application/octet-stream') ||
    ct.includes('application/download')
  );
}

/** Corporate-form words a cover may print differently from the stored name ("Pvt Ltd" / "Private Limited"). */
const FORM_WORDS = new Set(['limited', 'ltd', 'private', 'pvt', 'public']);

/** Below this folded length a substring match proves nothing ("om" sits inside any "company"), so the check does not judge. */
const MIN_FOLDED_NAME_LENGTH = 6;

/** The words of a name: lower-case, "&" read as "and", corporate-form words and a leading "the" dropped. */
function coverNameWords(name: string, dropForm: boolean): string[] {
  const words = String(name || '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .split(/[^a-z0-9]+/)
    .filter((w) => w !== '');
  if (dropForm && words[0] === 'the') words.shift();
  return words.filter((w) => !(dropForm && FORM_WORDS.has(w)));
}

/** True when `a` and `b` differ by exactly one inserted, dropped or changed character. */
function withinOneEdit(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1);
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

/** A stored word is on the cover when it is a word of the cover, or (5+ letters) is one edit away from one. */
function coverHasWord(coverWords: ReadonlySet<string>, word: string): boolean {
  if (coverWords.has(word)) return true;
  if (word.length < 5) return false;
  for (const c of coverWords) if (c.length >= 5 && withinOneEdit(word, c)) return true;
  return false;
}

/**
 * False when `coverNamesCompany` refuses to judge this name (it folds to under 6 letters, so the
 * check answers TRUE for any cover). A caller that needs a positive answer must test this first.
 */
export function coverNameJudgeable(companyName: string): boolean {
  return coverNameWords(companyName, true).join('').length >= MIN_FOLDED_NAME_LENGTH;
}

/**
 * Matrix §3 step 4 (OD-177 as amended by OD-196) - does the cover print this company's name?
 *
 * ALL of the name, not most of it. It was a 60% token overlap, so a cover naming a near-twin
 * ("Shree Ram Industries" for "Shree Ram Infra Industries", 3 of 4 words) passed for any document
 * with no printed CIN. Now the stored name, minus corporate-form words, must appear whole in the
 * cover text (case, spacing, punctuation and "&" folded, so a text layer that breaks the name across
 * lines still matches), or every word of it must be a word of the cover, a word of 5+ letters
 * allowed one character of difference ("Holdings" on the file and "HOLDING" on the cover, a typo
 * such as "Lalbabaa"). Both cases were real covers refused by the first, spelling-exact cut
 * (replay on staging 2026-12-14: Sobo Films Holdings, Lalbaba Engineering).
 *
 * A name with nothing left after folding returns TRUE: refusing to judge is correct there.
 */
export function coverNamesCompany(coverText: string, companyName: string): boolean {
  const words = coverNameWords(companyName, true);
  const wanted = words.join('');
  if (!coverNameJudgeable(companyName)) return true;
  const cover = coverNameWords(coverText, true);
  if (cover.join('').includes(wanted)) return true;
  const coverWords = new Set(cover);
  return words.every((w) => coverHasWord(coverWords, w));
}

/** A newspaper notice page is small; a prospectus is several times this. */
const MAX_NOTICE_BYTES = 4 * 1024 * 1024;

/**
 * Choose which PDF inside a multi-member zip is the document we asked for.
 *
 * THE DEFECT THIS EXISTS FOR. NSE's `RHP_SKYWAYS.zip` (captured live
 * 2026-08-28) holds three PDFs — CorrigendumofRHPSkyways.pdf (1.4 MB),
 * GID_Skyways.pdf (2.7 MB) and `RHP Skyways.pdf` (19.9 MB). Taking the first
 * member stored the CORRIGENDUM under the RHP's type, and the BSE addendum zip
 * stored the real RHP under ADDENDUM. Both passed every check: valid PDFs, of
 * the right company, of a plausible size. Nothing was broken; everything was
 * wrong. Only the acceptance run noticed, because two document types came out
 * with the same sha256.
 *
 * Selection order:
 *   1. a member whose NAME classifies as the wanted type (the same classifier
 *      used everywhere else, so the rules cannot drift);
 *   2. failing that, the LARGEST member — a prospectus-class filing is an order
 *      of magnitude bigger than the covering letters shipped beside it, so this
 *      is the better guess than 'whichever came first';
 *   3. a single-member zip needs no choosing.
 */
export function selectZipMemberForType(
  members: ZipPdfMember[],
  wantedType?: DocumentType
): ZipPdfMember | null {
  if (members.length === 0) return null;
  if (members.length === 1) return members[0];

  // An NSE ratios zip holds the price band advert once per newspaper language, often beside
  // corrigenda. The size rule can pick a regional-language page, which no reader takes.
  if (wantedType === 'RATIOS_BASIS_ISSUE_PRICE') {
    const adverts = members.filter((m) => !/corrigendum|addendum/i.test(baseName(m.name)));
    const english = adverts.filter((m) => /financial[\s_-]*express/i.test(baseName(m.name)));
    const pool = english.length > 0 ? english : adverts;
    if (pool.length > 0) return pool.reduce((a, b) => (b.content.length > a.content.length ? b : a));
  }

  if (wantedType) {
    const named = members.filter((m) => classifyByTitle(baseName(m.name)) === wantedType);
    if (named.length > 0) {
      // More than one member of the right type: take the biggest, on the same
      // reasoning as step 2.
      return named.reduce((a, b) => (b.content.length > a.content.length ? b : a));
    }
  }
  // A correction zip can carry the whole offer document beside the notice (Apar, 24 Dec 2026), so
  // "biggest" would take the old document: asked for the correction, take the biggest notice-sized one.
  if (wantedType === 'CORRIGENDUM') {
    const notices = members.filter((m) => !isGidMemberName(m.name) && m.content.length <= MAX_NOTICE_BYTES);
    if (notices.length > 0) return notices.reduce((a, b) => (b.content.length > a.content.length ? b : a));
  }
  return members.reduce((a, b) => (b.content.length > a.content.length ? b : a));
}

/**
 * True when a zip member's own file name marks it as the exchange's General
 * Information Document. Real names (F-154 sample, 2026-09-24): 'GID.pdf',
 * 'German Green Steel_GID.pdf', 'Deepa Jewellers_GID.pdf',
 * 'VARMORA GRANITO LIMITED - GID- 16-09-2026.pdf', 'GID_Skyways.pdf'.
 *
 * Checked on the BASE name only: the archive's own folder is named after the
 * archive ('RHP_AUGMONT/...'), which is why the full path of every GID above
 * classifies as RHP (measured in the item 22 core proof).
 */
export function isGidMemberName(name: string): boolean {
  const base = baseName(name).toLowerCase();
  return /(^|[^a-z0-9])gid([^a-z0-9]|$)/.test(base) || base.includes('general information document');
}

/**
 * Types a member may take from its SUB-FOLDER when its own name says nothing.
 *
 * Why a folder is trusted at all: NSE's RHP_HTEL.zip (captured 2026-09-24)
 * holds three newspaper pages named only by paper and date
 * ('Corrigendum/BS Mumbai 20-08-2026-8.pdf', a Devanagari file name, and
 * '2008-FPP-NS-07_compressed.pdf'). The uploader filed them under
 * 'Corrigendum/', and that folder is the only statement of what they are.
 *
 * Why only these three: every member's path also starts with the archive's own
 * folder ('RHP_HTEL/'), which classifies as RHP, so an unrestricted folder
 * fallback would type the GID and every unnamed member as the RHP — the exact
 * mis-typing this change must never introduce. A folder can only ADD a
 * supplementary document, never claim to be the offer document.
 */
const FOLDER_TYPABLE: ReadonlySet<DocumentType> = new Set<DocumentType>([
  'CORRIGENDUM',
  'ADDENDUM',
  'PRICE_BAND_AD',
]);

/** Classify one zip member by name, then by its immediate sub-folder (see above). */
export function classifyZipMemberName(
  name: string
): { type: DocumentType; typedBy: 'name' | 'folder' } | null {
  // An ABRIDGED prospectus (the summary NSE ships in FORMS_<SYM>.zip with the
  // application forms, e.g. FORMS_CLAYCRAFT/Abridged Prospectus.pdf, staging
  // 2026-09-24) is never the offer document itself, the same rule the SEBI
  // rung applies (sebi-source.ts). Typed by its words it reads as PROSPECTUS,
  // and a stored member would close the PROSPECTUS type on a summary.
  if (/abridged/i.test(baseName(name))) return null;
  const own = classifyByTitle(baseName(name));
  if (own) return { type: own, typedBy: 'name' };
  const parts = name.split(/[\/]/).filter(Boolean);
  if (parts.length >= 2) {
    const folderType = classifyByTitle(parts[parts.length - 2]);
    if (folderType && FOLDER_TYPABLE.has(folderType)) return { type: folderType, typedBy: 'folder' };
  }
  return null;
}

export function isCorrectionZipUrl(url: string): boolean {
  return /corrigend|addendum/i.test(url);
}

/**
 * An unnamed member of a correction zip ("Financial Express.pdf") is the newspaper notice itself.
 * Named members keep their own type.
 */
export function classifyCorrectionMember(
  name: string,
  bytes: number
): { type: DocumentType; typedBy: 'folder' } | null {
  if (classifyZipMemberName(name) || /\b(rhp|drhp|abridged)\b/i.test(baseName(name))) return null;
  return bytes <= MAX_NOTICE_BYTES ? { type: 'CORRIGENDUM', typedBy: 'folder' } : null;
}

/** Report every member other than the chosen one (item 22, F-154). */
function reportOtherMembers(
  members: ZipPdfMember[],
  chosen: ZipPdfMember,
  maxBytes: number,
  correctionZip: boolean
): ZipMemberReport[] {
  return members
    .filter((m) => m !== chosen)
    .map((m, i) => {
      const base = {
        name: m.name,
        position: m.position ?? i + 1,
        bytes: m.content.length,
        sha256: sha256Hex(m.content),
        content: m.content,
      };
      if (isGidMemberName(m.name)) return { ...base, disposition: 'gid' as const };
      const typed =
        classifyZipMemberName(m.name) ??
        (correctionZip ? classifyCorrectionMember(m.name, m.content.length) : null);
      const typing = typed ? { type: typed.type, typedBy: typed.typedBy } : {};
      if (m.content.length < MIN_DOCUMENT_BYTES) return { ...base, ...typing, disposition: 'too_small' as const };
      if (m.content.length > maxBytes) return { ...base, ...typing, disposition: 'too_large' as const };
      if (!typed) return { ...base, disposition: 'unclassified' as const };
      return { ...base, ...typing, disposition: 'typed' as const };
    });
}

/** The file name inside a zip path ('RHP_SKYWAYS/RHP Skyways.pdf' -> 'RHP Skyways.pdf'). */
function baseName(name: string): string {
  return name.split(/[\/]/).pop() ?? name;
}

/**
 * Verify one downloaded body against every §3 rule that can be checked from
 * bytes. Order matters: cheapest and most diagnostic first, so the failure
 * REASON recorded on the state row names the real problem (an HTML error page
 * is reported as `html_body`, not as `not_a_pdf`).
 *
 * `extractCoverText` is injected rather than imported so this module stays pure
 * and dependency-free; the runner passes a pdftotext-backed implementation, and
 * omitting it simply skips step 4.
 */
export function verifyDownload(
  body: Buffer,
  meta: DownloadResponseMeta,
  options: VerifyOptions = {}
): VerifyResult {
  if (!Buffer.isBuffer(body)) return fail('not_a_pdf', 'body is not a buffer');

  // 1. Status. A non-2xx is a failure even when a body came back.
  if (meta.status < 200 || meta.status >= 300) {
    return fail('http_error', `HTTP ${meta.status} for ${meta.url}`);
  }

  // 2. An HTML body is checked BEFORE size, so the BSE "Object Moved" page is
  //    reported for what it is instead of as a 164-byte "too small".
  if (looksLikeHtml(body)) {
    return fail(
      'html_body',
      `server returned an HTML page (${body.length} bytes) at HTTP ${meta.status} for ${meta.url} — ` +
        'BSE serves its not-found page this way, so a 200 does not mean a document'
    );
  }

  if (!isAcceptableContentType(meta.contentType)) {
    return fail('wrong_content_type', `content-type ${meta.contentType ?? '(absent)'} for ${meta.url}`);
  }

  const maxBytes = options.maxBytes ?? getMaxDocumentBytes();
  if (body.length > maxBytes) {
    return fail('too_large', `${body.length} bytes exceeds the ${maxBytes}-byte cap`);
  }
  if (body.length < MIN_DOCUMENT_BYTES) {
    return fail('too_small', `${body.length} bytes is under the ${MIN_DOCUMENT_BYTES}-byte floor`);
  }

  // 3. Unwrap a zip (NSE/BSE serve zip wrappers). The member matching the
  //    wanted type is the document verified below; every OTHER member is
  //    reported with its classification (item 22, F-154) so none is dropped
  //    without a trace.
  let pdf = body;
  let wasZip = false;
  let zipMember: string | undefined;
  let zipPosition: number | undefined;
  let otherZipMembers: ZipMemberReport[] | undefined;
  let memberTypeMismatch: string | undefined;
  const isZip = body.length > 4 && body.readUInt32LE(0) === 0x04034b50;
  if (isZip) {
    wasZip = true;
    const members = extractPdfMembersFromZip(body);
    const chosen = selectZipMemberForType(members, options.wantedType);
    if (!chosen) return fail('zip_without_pdf', `zip at ${meta.url} contains no PDF member`);
    pdf = chosen.content;
    zipMember = chosen.name;
    // A one-member zip is the whole document: part_number stays NULL, which
    // is what the column means (schema.ts, documents.partNumber).
    zipPosition = members.length > 1 ? chosen.position : undefined;
    otherZipMembers = reportOtherMembers(members, chosen, maxBytes, isCorrectionZipUrl(meta.url));
    const memberType = classifyByTitle(baseName(chosen.name));
    // W-90: NSE's own RATIOS_<SYM>.zip archive name is an exchange-controlled
    // signal stronger than an arbitrary member name inside it — a member named
    // "... - Price Band Advertisement.pdf" must NOT retype the ratios filing.
    if (memberType && options.wantedType && memberType !== options.wantedType && !isNseRatiosArchiveUrl(meta.url)) {
      memberTypeMismatch = memberType;
    }
  }

  if (!looksLikePdf(pdf)) {
    return fail('not_a_pdf', `body at ${meta.url} does not start with the %PDF magic bytes`);
  }

  // N2: the size floor was checked on the DOWNLOAD. A 60 KB zip can unpack to a
  // 2 KB stub, which would sail past it — so the floor is re-applied to the PDF
  // we are actually going to store.
  if (wasZip && pdf.length < MIN_DOCUMENT_BYTES) {
    return fail(
      'unzipped_too_small',
      `zip member ${zipMember ?? '(unnamed)'} unpacked to ${pdf.length} bytes, under the ${MIN_DOCUMENT_BYTES}-byte floor`
    );
  }

  // 4. Cover page names the expected company (F8 — wrong company's filing).
  let coverCheck: 'passed' | 'skipped_no_text_layer' | 'skipped_not_requested' =
    'skipped_not_requested';
  if (options.coverExtractFailed === true) {
    return fail(
      'unreadable_pdf',
      `page 1 of ${meta.url} could not be parsed at all (0 readable pages) — refusing to store a file nothing can read`
    );
  }

  if (options.expectedCompanyName) {
    const cover = (options.coverText ?? '').trim();
    if (options.coverOcrUnreadable === true) {
      return fail('unreadable_cover', `page 1 of ${meta.url} is unreadable even by OCR — not stored, will be asked again`);
    }
    if (cover === '') {
      // Scanned or font-subsetted cover (matrix E4). Skipping is correct;
      // rejecting would drop legitimate newspaper-advertisement filings.
      coverCheck = 'skipped_no_text_layer';
    } else if (
      !proveIssuer(cover, {
        companyName: options.expectedCompanyName,
        cin: options.expectedCin,
        symbol: options.expectedSymbol,
        url: meta.url,
        fromOcr: options.coverFromOcr,
      })
    ) {
      // "Wrong" only on positive evidence: a text layer that prints another CIN, or names some
      // other company and not ours. A garbled or OCR-read page is merely unproven.
      const namesAnother =
        options.coverFromOcr !== true &&
        ((Boolean(options.expectedCin) && readCins(cover).length > 0) ||
          (/\b(limited|ltd)\b/i.test(cover) && !coverNamesCompany(cover, options.expectedCompanyName)));
      const refusal = fail(
        namesAnother ? 'wrong_company' : 'unproven_company',
        `cover page does not prove it is "${options.expectedCompanyName}" (no CIN of the IPO, name not printed whole or only another CIN) — refusing to store ${meta.url}`
      ) as VerifyFailure;
      // The CINs the refused page prints, so the runner can still settle a CIN contradiction as one (E1680b/c).
      return options.coverFromOcr === true || !options.expectedCin ? refusal : { ...refusal, printedCins: readCins(cover) };
    } else {
      coverCheck = 'passed';
    }
  }

  return {
    ok: true,
    pdf,
    sha256: sha256Hex(pdf),
    bytes: pdf.length,
    wasZip,
    zipMember,
    memberTypeMismatch,
    coverCheck,
    ...(wasZip ? { zipPosition, otherZipMembers } : {}),
  };
}
