/**
 * Document discovery runner — T-403 WP A, the live side of the decision tree
 * (decision-matrix §1) driven by the state machine (§7).
 *
 * BSE-FIRST, per the owner's 2026-08-28 rule: "BSE or NSE first, always."
 *
 * All four rungs are SHIPPED and wired (the header used to say the last two
 * were "the next thing to wire" — they were built in round 2 and the stale
 * sentence outlived them, which is exactly how a reader ends up believing a
 * live rung is a stub). Mainboard order is BSE core API -> NSE ipo-detail ->
 * SEBI's filing lists -> the issuer's own investor page, with Chittorgarh
 * consulted last as a link VERIFIER only (never a document source).
 * SME order is NSE then BSE (spec §1.2.1 "On SME", #1201): the same two calls,
 * NSE first. BSE's board (`IPO_HomePageDetail`) and core payload
 * (`GetMkt_ISSUE_BBS_IPO`) DO carry SME issues -- verified live 2026-09-30 on
 * PIND HOSPITALITY (IPO_NO 8012) and Shivchem Agro (8008); the old header's
 * "the board does not carry SME" was never measured. BSE is asked for an SME
 * issue only when NSE left a due type without a link (or a download failed),
 * and never for an SME issue whose listing exchanges are known to exclude BSE.
 * NSE is fetched on demand: when BSE covered every due type and one of those
 * downloads then fails, the NSE copy is fetched at that point rather than the
 * type going BLOCKED_ALL with an untried source in reach (matrix F2).
 *
 * What replaces what: the old `runPrimaryDocBackfill` fetched NSE for EVERY
 * candidate IPO, once a day, with a 15 s cap and no retry, and kept no record of
 * what happened. This runner asks the state machine what is outstanding FIRST
 * and makes no request at all for an IPO with nothing due.
 *
 * Every dependency — fetching, the state store, the document sink, the clock —
 * is injected. The acceptance harness (`scraper/scripts/run-document-discovery.ts`)
 * uses that to run this exact decision logic against real exchange payloads in
 * either of two modes: an in-memory store, or `--db`, which persists to a real
 * Postgres whose name must end in `_test` (`assertTestDatabase`) and reads the
 * result back out with SQL. The `--db` mode is the one whose evidence counts;
 * the in-memory mode exists so the chain can be exercised with no database at
 * all.
 */

import { guardedFetch } from '../scrapers/nse-host-guard.js';
import { noteThirdPartyCopy } from '../../config/document-field-order.mjs';
import {
  parseBSEDocuments,
  parseNSEDocuments,
  encodeDocumentUrl,
  type DiscoveredDocument,
} from './primary-source-discovery.js';
import { parseBseBoard, resolveBseBoardRow, extractBseCoreRow, type BseBoardRow } from './bse-ipo-board.js';
import { parseBseParties } from './bse-party-parser.js';
import { parseNseLeadManagers } from './nse-party-parser.js';
import {
  verifyDownload,
  isVerifyFailure,
  getMaxDocumentBytes,
  type VerifyResult,
  type VerifySuccess,
} from './document-download-verifier.js';
import { FEATURE_FLAGS } from '../config/feature-flags.js';
import { coverWebsiteEvidence } from './filing-field-evidence.js';
import type { FieldEvidence } from '@ipodhan/shared/write-path';
import { basename } from 'node:path';
import { storeDocument, getStoreDir, hasStoredFile, type StoreResult } from './document-store.js';
import {
  isEarlierOfferDocument,
  isUnchangedSinceStored,
  notedServerDate,
  noteServerDate,
} from './earlier-offer-document.js';
import { verifyDocumentIdentity } from './document-identity-binding.js';
import { extractCoverText as extractCoverTextFromPdf, judgeCoverText } from './pdf-cover-text.js';
import { ocrCoverText, type CoverOcr } from './document-cover-ocr.js';
import {
  parseSebiListing,
  matchSebiRow,
  parseSebiDetailPdfUrl,
  sebiListingUrlFor,
  fetchSebiListingRows,
  isSebiListingPage,
  isSebiNoRecordsPage,
  extractSebiSearchForm,
  type SebiListingRow,
  type SebiFetcher,
} from './sebi-source.js';
import { compactCompanyNameKey } from '@ipodhan/shared/utils/company-name-normalizer';
import { mostRecentDataJobSlotEpochMinute } from '@ipodhan/shared/scheduler/data-job-slots';
import type { DocumentExtractionStatus } from '@ipodhan/shared/db/schema';
import { ZIP_EXPAND_MAX_ATTEMPTS } from './stored-zip-expansion-pass.js';
import {
  parseCompanyHostLinks,
  companyInvestorUrls,
  extractVerifierLinks,
  extractThirdPartyCopyLinks,
  thirdPartyCopyCoverIs,
  extractWebsiteFromCoverText,
  normalizeCompanyUrl,
  isStorableFromCompanyPage,
  isVerifierUrl,
  resolveHostVerdict,
  type HostResolutionVerdict,
  type HostResolutionReason,
} from './company-host-source.js';
import {
  planIpoCycle,
  applyOutcome,
  outageStaysDue,
  outageVisitMarker,
  nextBseUnansweredMarker,
  chainBseUnanswered,
  priorOutageVisits,
  toPersistedState,
  dueDocTypesForStage,
  exchangeNoLinkDecision,
  type AttemptOutcome,
  type CycleOptions,
  type CyclePlan,
  type IssueShape,
  type StateRow,
} from './document-state-machine.js';
import { isExchangeServedType, DOCUMENT_TYPES, type DocumentType } from './document-types.js';
import type { LifecycleStage } from '../scheduler/stage-reconciler.js';
import type {
  DocumentFetchStatePatch,
  DocumentFetchStateRow,
  FetchAttempt,
  IDocumentFetchStateStore,
} from '@ipodhan/shared/repositories/document-fetch-state-repository';
import { NetworkCounter, hostOf } from '../utils/network-counter.js';
import logger from '../utils/logger.js';
import { notifyOwner } from './owner-notify.js';
import { resolveAdmissionExtractionStatus } from '../config/document-admission-status.js';
import {
  storeZipMemberDocuments,
  markTypeFoundFromZip,
  type SeenBySha,
  type StoredZip,
  type StoredZipExpansion,
} from './zip-member-documents.js';

// ---------------------------------------------------------------------------
// Wire-level configuration
// ---------------------------------------------------------------------------

const BSE_API_BASE = 'https://api.bseindia.com/BseIndiaAPI/api/';
const NSE_IPO_DETAIL = 'https://www.nseindia.com/api/ipo-detail';

/**
 * The exchanges are stricter about headers than about rate. Both hosts were
 * verified live 2026-08-28 with exactly these; NSE's homepage returned 403 in
 * the same minute its API returned 200, so a browser-shaped UA plus a Referer
 * is not optional.
 */
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const BSE_HEADERS = {
  'User-Agent': BROWSER_UA,
  Origin: 'https://www.bseindia.com',
  Referer: 'https://www.bseindia.com/',
  Accept: 'application/json',
};

/** SEBI serves plain HTML; it wants a browser UA but no exchange Referer. */
export const SEBI_HEADERS = {
  'User-Agent': BROWSER_UA,
  Accept: 'text/html,application/xhtml+xml',
};

/** W-27: extra paged POSTs `trySebi` will attempt after an unmatched search,
 * on top of the page-1 GET and the search POST — see `fetchSebiListingRows`. */
const SEBI_MAX_SEARCH_PAGES = 6;
const PAGE_DATA_COVER_REFUSAL = 'rejected:page_data_cover_title_differs';

/** Generic page fetch for an issuer host or the verifier. */
const BROWSER_PAGE_HEADERS = {
  'User-Agent': BROWSER_UA,
  Accept: 'text/html,application/xhtml+xml',
};

const NSE_HEADERS = {
  'User-Agent': BROWSER_UA,
  Referer: 'https://www.nseindia.com/market-data/all-upcoming-issues-ipo',
  Accept: 'application/json',
};

/**
 * The headers a document DOWNLOAD from this source is made with (MIN-5: an
 * exchange Referer only on that exchange's host). Exported so the item 22
 * repair tool re-fetches a stored zip exactly as the runner fetched it.
 */
export function downloadHeadersFor(source: string): Record<string, string> {
  const headers = source === 'BSE' ? BSE_HEADERS : source === 'NSE' ? NSE_HEADERS : BROWSER_PAGE_HEADERS;
  return { ...headers, Accept: '*/*' };
}

/**
 * NSE retry ladder. The matrix measured stalls clearing within a minute
 * (4.7 s -> 0.5 s by the third call), so three tries at 2/4/8 s is the
 * documented cure for the single defect that starved discovery of Skyways.
 */
export const NSE_RETRY_BACKOFF_MS = [2_000, 4_000, 8_000];

/**
 * BSE gets the SAME ladder. Round 1 gave the retry only to NSE, on the evidence
 * that NSE was the source that stalled. The 2026-08-28 re-run then lost the
 * whole BSE core payload for Skyways to a single transport failure (http 0) —
 * and with it every BSE-only document type AND all three lead managers — while
 * a manual request seconds later returned 200. A transient stall is not an
 * NSE-specific phenomenon; assuming it was cost a complete cycle of BSE data.
 */
export const BSE_RETRY_BACKOFF_MS = [2_000, 4_000, 8_000];

/**
 * Attempt outcomes that mean 'this source was asked and could not answer'.
 * Deliberately excludes `not_on_board` and `no_symbol`, which mean the exchange
 * does not carry this issue at all (F13) — a fact, not a failure.
 */
export const EXCHANGE_FAILURE_OUTCOMES = [
  'http_error',
  'timeout',
  'shape_error',
  'board_unavailable',
  'no_detail_row',
];

/**
 * #632: outcomes that mean 'this exchange does not carry this issue' — an
 * ABSTENTION (OD-60), neither an answer for the issue nor a failure. Such an
 * exchange can never settle a type ('no link here' says nothing about a filing
 * it does not list), but it also did not fail, so a chain in which the
 * exchanges only abstained reads EXCHANGES:no_link and escalates, rather than
 * EXCHANGES:failed (which sent every such row straight to BLOCKED_ALL).
 * `not_carried` = NSE HTTP 200 with an empty `issueInfo` (an SME-on-BSE issue:
 * 29 of 44 blocked SME symbols measured 2026-09-26).
 */
export const EXCHANGE_ABSTAIN_OUTCOMES = ['not_on_board', 'no_symbol', 'not_carried'];

/** Per-request ceiling for a JSON API call. Generous vs the old 15 s cap. */
export const FETCH_TIMEOUT_MS = 20_000;

/**
 * Which source served this URL, decided by HOST (NIT-4).
 *
 * The substring version this replaces (`url.includes('bseindia')`) mislabels
 * `https://cdn.example.com/?ref=bseindia` as BSE, and any path containing the
 * word. The verifier only ever hands us allowlisted hosts, so this is a
 * labelling bug rather than a hole — but a label that can be wrong is a label
 * that will be wrong in an audit trail, which is what the log is for.
 */
export function sourceOfDocumentUrl(url: string): DiscoveredDocument['source'] {
  let host = '';
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    // T-403 r5 (7): an unparseable URL is not an NSE URL. Defaulting to 'NSE'
    // stamped a real exchange name onto something we could not even parse, in
    // the one record whose whole job is to say where a file came from.
    return 'UNKNOWN';
  }
  const on = (domain: string) => host === domain || host.endsWith(`.${domain}`);
  if (on('sebi.gov.in')) return 'SEBI';
  if (on('bseindia.com') || on('bsesme.com')) return 'BSE';
  return 'NSE';
}

/**
 * A URL that points at a downloadable document. Used to decide which attempts
 * belong to one document type's log. The dot IS escaped (NIT-2): `/.(pdf|zip)/`
 * matches "apdf" and any three-character run ending in "pdf".
 */
const DOC_URL_RE = /\.(pdf|zip)(\?|#|$)/i;

/**
 * Per-request ceiling for a DOCUMENT download. Six times the API budget,
 * because they are not the same kind of request: an RHP is 15-25 MB (Skyways'
 * NSE zip is 23 MB) and the acceptance run caught the original single-budget
 * design timing the Skyways RHP out at exactly 20,018 ms while every small
 * document beside it downloaded fine. One timeout for a 6 KB JSON payload and a
 * 25 MB PDF guarantees that the single most important filing is the one that
 * fails.
 */
export const DOWNLOAD_TIMEOUT_MS = 120_000;

/**
 * The budget for ONE IPO's escalation GETs in ONE cycle (M-d).
 *
 * Without it, an IPO the exchanges cannot cover pays the escalation cost per DUE
 * TYPE: Skyways' 2026-08-28 run escalated nine types, and the company rung alone
 * is three page GETs each. The per-cycle page cache below removes most of that
 * (the same investor page was being fetched once per type); this cap is the
 * backstop for the rest, so one unreachable issuer cannot consume a cycle.
 */
export const ESCALATION_GET_BUDGET_PER_IPO = 12;

/**
 * What a rung concluded (H-2).
 *
 * The distinction that matters is `failed` vs `absent`. Every SEBI failure path
 * used to `return null`, indistinguishable from "SEBI does not list this" — so a
 * DRHP that SEBI returned 503 for was written NOT_YET_FILED, i.e. "the company
 * has not filed it", from evidence that says nothing of the sort. `failed` now
 * propagates and lands the row in BLOCKED_ALL with its retry ladder.
 */

/**
 * The brand key. Module-private: nothing outside this file can spell it, so
 * nothing outside `answeredFrom` can mint an `AnsweredResponse`.
 */
const ANSWERED: unique symbol = Symbol('t403.answered-response');

/**
 * Proof that a source ANSWERED: a real HTTP 200, with the URL that served it
 * and how many bytes came back.
 *
 * This type is the round-5 class fix. Rounds 3 and 4 each removed the instances
 * of "a non-answer recorded as absence" that were visible at the time, and the
 * next round found three more, because the outcome was a bare string union and
 * nothing stopped a code path that never made a request from returning
 * `'absent'`. Absence is now a value that CARRIES its evidence, and the evidence
 * cannot be forged.
 */
interface AnsweredResponse {
  readonly [ANSWERED]: true;
  readonly status: number;
  readonly url: string;
  readonly bytes: number;
}

/**
 * The ONLY way to build an `AnsweredResponse`. Returns null unless the source
 * actually answered — so a 403, a 503, a timeout (status 0) or a budget refusal
 * (no response at all) has nothing to hand the `absent` arm.
 */
function answeredFrom(
  res: { status: number; body?: Buffer; url?: string },
  url?: string
): AnsweredResponse | null {
  if (res.status !== 200) return null;
  return {
    [ANSWERED]: true,
    status: res.status,
    url: res.url || url || '',
    bytes: res.body ? res.body.length : 0,
  };
}

/**
 * What a rung concluded (H-2, hardened in r5).
 *
 * `absent` means "this source answered and this filing is not there" and can
 * only be constructed with the answer that says so. `failed` means "we learned
 * nothing" and carries the reason into the audit trail. Only ABSENT from every
 * rung may write NOT_YET_FILED; any FAILED writes BLOCKED_ALL, which is the
 * state that carries the retry ladder and the alert.
 */
export type RungOutcome =
  | { kind: 'found'; documentId: string; bytes: number }
  | { kind: 'absent'; evidence: AnsweredResponse }
  | { kind: 'failed'; reason: string };

/** The absent arm's only constructor — it cannot be called without evidence. */
function absent(evidence: AnsweredResponse): RungOutcome {
  return { kind: 'absent', evidence };
}

/** The failed arm. A reason string, never silence. */
function failed(reason: string): RungOutcome {
  return { kind: 'failed', reason };
}

/** Narrowing helper — `strict: false` will not do it for us. */
export function isRungFound(
  r: RungOutcome
): r is { kind: 'found'; documentId: string; bytes: number } {
  return r.kind === 'found';
}

// ---------------------------------------------------------------------------
// The final outcome is DERIVED, never inherited (T-403 r6, Class 1 #4)
// ---------------------------------------------------------------------------

/** What the exchange stage concluded for ONE document type. */
export type ExchangeVerdict =
  | 'found' // a link was present and (unless downloads are off) it stored
  | 'no_link' // every consulted exchange ANSWERED and none carried a link
  | 'failed'; // an exchange we asked could not answer

/**
 * What the escalation chain concluded. `null` is its own answer and the one the
 * round-5 review turned on: not "absent", not "failed" — NOT ASKED. Every rung
 * was skipped (SEBI does not serve this type, the row has no company URL, the
 * row has no verifier URL), so nothing was learned by anyone.
 */
export type EscalationVerdict = 'found' | 'absent' | 'failed' | null;

/**
 * The whole per-type decision, as a pure function of the three facts that make it.
 *
 * WHY THIS EXISTS. Rounds 3, 4 and 5 each fixed "a non-answer recorded as
 * evidence of absence" by constraining how absence is CONSTRUCTED — the r5
 * branded `AnsweredResponse` makes it impossible to mint `absent` without a real
 * 200. The r5 review then found the fourth instance, which constructs nothing:
 * `outcome` was a mutable local set 80 lines earlier and overwritten only for
 * `found`/`failed`, so a `no_link` the exchanges were not entitled to settle
 * SURVIVED an escalation in which every rung was skipped, and the row was
 * written NOT_YET_FILED. A guard cannot catch a value that is merely not
 * overwritten; only removing the mutable variable can. Hence: one call, at the
 * end, over an exhaustive match, with a `never` arm so a new verdict member
 * cannot be added without deciding this table.
 *
 * ONE DEVIATION from the RCA's wording, deliberate and recorded in
 * docs/reviews/T-403-plan.md: the RCA says `chain_incomplete` whenever
 * `escalation === null && !settledByExchanges`, which literally also covers
 * `exchanges === 'failed'` (where `settledByExchanges` is false by
 * construction). Returning `chain_incomplete` there would downgrade a genuine
 * exchange OUTAGE from BLOCKED_ALL — retry ladder plus P2 alert — to a silent
 * WANTED, undoing the round-4 fix. A failure is a failure in every cell.
 *
 * MINIMUM RUNGS FOR AN `all_sources_failed` VERDICT (G4, r7). `rungCount` is
 * the number of entries the cycle actually pushed onto `rungs` — the caller's
 * evidence that every rung was truly consulted, not merely that the exchanges
 * failed or an escalation rung answered `failed`. This used to be a guard
 * applied to the caller's mutable `outcome` local AFTER this function ran,
 * which meant that local had to stay a `let`; folding it in here — the one
 * place that already owns "what does this combination of facts mean" — lets
 * the caller treat its `outcome` as a `const`. When fewer than four rungs were
 * consulted, `all_sources_failed` is downgraded to `chain_incomplete`: the
 * chain ran short, which is a bug in the chain, not evidence the document is
 * unreachable — see the case above for why `chain_incomplete` (not `no_link`)
 * is the honest verdict for "we do not know yet".
 */
export const MIN_RUNGS_FOR_ALL_SOURCES_FAILED = 4;

export function resolveFinalOutcome(
  exchanges: ExchangeVerdict,
  settledByExchanges: boolean,
  escalation: EscalationVerdict,
  rungCount: number
): AttemptOutcome {
  // The document is in hand: nothing downstream can make that untrue.
  if (exchanges === 'found' || escalation === 'found') return 'found';

  const chainComplete = rungCount >= MIN_RUNGS_FOR_ALL_SOURCES_FAILED;

  switch (exchanges) {
    case 'no_link':
      switch (escalation) {
        // A later rung ANSWERED and the filing is not there. That, and the
        // settled-by-exchanges case below, are the only two routes to
        // NOT_YET_FILED in the whole runner.
        case 'absent':
          return 'no_link';
        // Asked and could not answer — never evidence of absence (H-2).
        case 'failed':
          return chainComplete ? 'all_sources_failed' : 'chain_incomplete';
        // NOT ASKED. If the exchanges could settle this type themselves the
        // rungs were skipped because there was no question left; otherwise
        // nobody answered and we know nothing at all.
        case null:
          return settledByExchanges ? 'no_link' : 'chain_incomplete';
        default: {
          const unreachable: never = escalation;
          return unreachable;
        }
      }
    case 'failed':
      // An exchange we consulted could not answer. A SEBI/company/verifier
      // `absent` says nothing about the link the broken exchange would have
      // carried, so the honest state stays BLOCKED_ALL with its retry ladder
      // (G4 permitting — a short chain still downgrades below).
      return chainComplete ? 'all_sources_failed' : 'chain_incomplete';
    default: {
      const unreachable: never = exchanges;
      return unreachable;
    }
  }
}

// ---------------------------------------------------------------------------
// Injected dependencies
// ---------------------------------------------------------------------------

/**
 * OD-37 refusal sentinel. NOT 0: the ladder already uses `status: 0` to mean
 * "the server did not answer", and the build card names that overload as the
 * actual gap — today a refusal and a timeout are indistinguishable in the logs.
 * A negative status cannot collide with any real HTTP code, is never retried
 * (see requestWithLadder), and reads unambiguously in the attempts array.
 */
const EMPTY_REGISTRAR_HOSTS: ReadonlySet<string> = new Set();

export const STATUS_REFUSED_RESOLVED_PRIVATE = -1;

/**
 * Hostname for the DNS check — deliberately NOT `hostOf` from network-counter,
 * which returns `URL.host` and therefore INCLUDES the port. Handing
 * "example.com:8080" to a resolver fails, and because this boundary fails
 * closed that would silently refuse every URL carrying a port.
 * Returns null only when the URL will not parse at all.
 */
/**
 * One place that turns a status into an attempt outcome.
 *
 * Six call sites classified this independently, and every one of them read the
 * OD-37 refusal (-1) as `http_error` — the refusal was distinguishable only on
 * the retry-ladder path and looked like a transport failure everywhere else.
 * That is the exact "a refusal cannot be told apart from the server not
 * answering" gap D17 names, so it is fixed once here rather than six times.
 */
export function refusalOutcomeOr(status: number, existing: string): string {
  return status === STATUS_REFUSED_RESOLVED_PRIVATE ? 'refused:resolved_private_address' : existing;
}

export { zipMemberUrl } from './zip-member-documents.js';

export function hostnameOf(url: string): string | null {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

export interface HttpResponse {
  status: number;
  contentType: string | null;
  body: Buffer;
  /** Post-redirect URL when the client knows it. */
  url: string;
  lastModified?: string | null;
}

export type HttpFetcher = (
  url: string,
  /** `method`/`body` are optional (default GET) — added for W-27's SEBI
   * search POST; every existing GET-only caller is unaffected. */
  init: { headers: Record<string, string>; timeoutMs: number; method?: 'GET' | 'POST' | 'HEAD'; body?: string }
) => Promise<HttpResponse>;

/**
 * Where a verified document is recorded — structurally satisfied by
 * `DocumentRepository.upsertDocument`.
 *
 * N1: the argument is typed loosely enough (a widened `type`, an optional-rich
 * return) that the real repository assigns WITHOUT a cast at the call site. The
 * first cut passed `documents as never`, which silenced exactly the mismatch
 * this interface exists to catch.
 */
export interface DocumentSinkInput {
  ipoId: string;
  type: DocumentType;
  title: string;
  url: string;
  exchange: string;
  mediaType: string;
  /** #676: the declared set only (DOCUMENT_EXTRACTION_STATUSES); a free string no longer compiles. */
  extractionStatus: DocumentExtractionStatus;
  isActive: boolean;
  fileSize?: number;
  /** sha256 of the stored bytes (W-1) — the persisted form of the E7/R2 rule. */
  sha256?: string;
  /**
   * Item 22 (OD-36, F-154): the 1-based position of this PDF among the PDF
   * members of the zip it came from. Absent for a bare-PDF download.
   */
  partNumber?: number;
}

export interface DocumentSink {
  upsertDocument(doc: DocumentSinkInput): Promise<{ id: string }>;
  /** OD-375: what this IPO already holds, so a third-party copy is not downloaded again. */
  findByIPO?(ipoId: string): Promise<{ url: string; sha256?: string | null; type?: string; createdAt?: Date | null }[]>;
  /**
   * Item 22 (OD-33): the document of THIS IPO already holding these bytes, in
   * any earlier run. `DocumentRepository` implements it; a zip member whose
   * bytes are already stored is not stored again.
   */
  findBySha256ForIpo?(ipoId: string, sha256: string): Promise<{ id: string; type: string } | null>;
  /**
   * Item 22 round 3: this IPO's stored zip-member rows (`<zip>#member=<name>`),
   * from any earlier run or from the stored-zip expansion pass, so `runIpo`
   * knows which types a zip already supplied.
   */
  findZipMemberDocuments?(ipoId: string): Promise<{ id: string; type: string; url: string }[]>;
  /**
   * Item 22 round 3: the durable "members examined" marker on a zip row
   * (`documents.zip_members_checked_at`), plus what the examination proved.
   */
  markZipMembersChecked?(
    documentId: string,
    patch?: { sha256?: string | null; partNumber?: number | null; unresolvedReason?: string | null }
  ): Promise<void>;
  /**
   * Item 22 round 4 (Tier A MAJOR): record one failed re-fetch attempt on a
   * stored zip, counted once per distinct data slot. Returns the attempts
   * count after this call.
   */
  markZipExpandAttemptFailed?(documentId: string, slotEpochMinute: number): Promise<number>;
}

export interface DiscoveryIpo {
  id: string;
  companyName: string;
  symbol: string | null;
  segment: 'MAINBOARD' | 'SME' | string | null;
  stage: LifecycleStage;
  issue?: IssueShape;
  /**
   * Item 5 slice s4: `ipos.listing_exchanges`, carried ONLY so the field-plan
   * generator can resolve this IPO's OWN type key (`resolveIpoTypeKey` —
   * SME_BSE vs SME_NSE is decided by listing exchange, never by segment
   * alone). The runner reads it in ONE place: an SME issue whose known
   * exchanges exclude BSE is never sent to BSE (#1201). Null or empty = unknown,
   * which asks.
   */
  listingExchanges?: ('NSE' | 'BSE')[] | null;
  /**
   * BSE's IPO_NO, when we already know it (`ipos.bse_ipo_no`).
   *
   * Load-bearing. `IPO_HomePageDetail` lists ONLY live and forthcoming issues —
   * verified 2026-08-28: Skyways had already dropped off the board the day after
   * it closed, which is exactly when its final Prospectus becomes due. So an
   * IPO_NO resolved by name from the board is available precisely while we need
   * it least. Once known it is remembered and used directly, which also skips
   * the board fetch entirely.
   */
  bseIpoNo?: number | null;
  /**
   * E1687: set by the cycle for a LISTED row admitted only because it never settled a discovery attempt (outside the
   * 10-day live window). The runner never reads it; the cycle orders and enriches these rows behind in-window ones.
   */
  backlog?: boolean;
  /** Issuer website from `ipos` / `ipo_details`, when we store one (G2). */
  companyWebsite?: string | null;
  /**
   * A third-party IPO page (Chittorgarh) used ONLY to verify which exchange URL
   * is the right one. Never a document source (owner rule, 2026-08-28).
   */
  verifierUrl?: string | null;
  /**
   * The public slug. The runner itself never uses it; it is carried here (S-02)
   * so the cycle can invalidate the IPO's caches after an automatic filing
   * persist without a second query per IPO.
   */
  slug?: string | null;
  /**
   * T-503: `ipos.lead_managers` as currently stored, carried ONLY so
   * `document-cycle.ts` can pass it as `existing` to
   * `recordDiscoveredLeadManagers` (write-once: never overwrite a value a
   * ranked source already wrote). The runner itself never reads it.
   */
  leadManagers?: string[] | null;
  /**
   * W-122: carried ONLY to drive `orderAndCapCandidates`' urgency ordering in
   * document-cycle.ts (UPCOMING sorts by open date ascending). The runner
   * itself never reads it.
   */
  openDate?: Date | string | null;
  /**
   * W-122: carried ONLY to drive `orderAndCapCandidates`' urgency ordering in
   * document-cycle.ts (LISTED backfill sorts by listing date descending). The
   * runner itself never reads it.
   */
  listingDate?: Date | string | null;
  /**
   * PR #1464 fix round 1: `ipos.close_date` and `ipos.cin`, read by the identity binding
   * (document-identity-binding.ts) together with `openDate`/`listingDate` above, which the runner
   * therefore DOES read now: a SEBI/company-rung document must carry this CIN or a filing date
   * inside the window around these dates before it is stored.
   */
  closeDate?: Date | string | null;
  cin?: string | null;
  /**
   * W-124: carried ONLY to drive `orderAndCapCandidates`' LISTED-tier
   * rotation — the per-IPO "last touched" timestamp, so a LISTED row
   * processed this cycle sinks to the back of the LISTED queue next cycle
   * instead of the same most-recent-`listingDate` rows winning the cap every
   * time. `document-cycle.ts`'s `loadCandidateIpos` derives it as the newest
   * `document_fetch_state.last_attempt_at` across the IPO's doc-type rows,
   * falling back to the newest `documents.updated_at` for that IPO
   * (`lastActivityIsProxy: true`) when the IPO has no fetch-state attempts
   * yet at all. `null` means "never touched" and sorts first. The runner
   * itself never reads either field.
   */
  lastActivityAt?: Date | string | null;
  /** W-124: true when `lastActivityAt` came from the `documents.updated_at` proxy, not a real fetch-state attempt. */
  lastActivityIsProxy?: boolean;
  /**
   * W-124: true when this LISTED candidate's document plan has nothing due
   * this cycle (`planIpoCycle(...).skipIpo`) — every required doc type is
   * already FOUND/NOT_APPLICABLE/SUPERSEDED, or every open row is still in
   * backoff. `orderAndCapCandidates` never charges a complete LISTED
   * candidate against the per-cycle cap, since offering it to `runIpo` costs
   * zero network calls either way. Only ever set for LISTED candidates.
   */
  alreadyComplete?: boolean;
  /**
   * W-124 round 2 (MAJOR-2): the plan `document-cycle.ts`'s `enrichListedCandidates`
   * already computed for this LISTED candidate off the same persisted state rows
   * `runIpo` is about to receive — reused here so `planIpoCycle` is not run twice
   * per LISTED candidate per cycle. `processCandidate` only sets this when nothing
   * demoted a row between enrichment and this call (see `document-cycle.ts`); a
   * demotion invalidates the precomputed plan, so `runIpo` recomputes instead of
   * trusting a plan that predates the demotion. Only ever set for LISTED candidates.
   */
  precomputedPlan?: CyclePlan;
  /** OD-351: SEBI's final-prospectus list names this IPO this data slot. */
  sebiListsFinal?: boolean;
}

export interface RunnerDeps {
  fetcher: HttpFetcher;
  store: IDocumentFetchStateStore;
  documents: DocumentSink;
  counter: NetworkCounter;
  now?: () => Date;
  cycleOptions?: CycleOptions;
  storeDir?: string;
  /** Skip writing PDFs to disk (acceptance runs that only prove call counts). */
  skipDownload?: boolean;
  /**
   * Resolved-address check for OD-37, injectable so a unit test never makes a
   * real DNS query. Defaults to the production `resolveHostVerdict`,
   * which fails CLOSED (an error or an empty answer counts as private) — this
   * is the network boundary and the boundary refuses when it cannot tell.
   */
  resolveIsPrivate?: (hostname: string) => Promise<boolean>;

  /**
   * The same boundary, but able to say WHY — which the boolean seam above
   * cannot. Wrapping the boolean forced a hardcoded `private_address` reason, so
   * every test using it took the cacheable branch and could not observe the
   * reason-dependent behaviour at all. Prefer this seam in new tests; the
   * boolean one stays for the suites already written against it.
   */
  resolveVerdict?: (hostname: string) => Promise<HostResolutionVerdict>;

  /**
   * OD-37 registrar host set, loaded once per cycle by the caller (it needs a
   * DB read; the allow-list check itself stays pure and synchronous, which is
   * what the build card asks for). Absent means an empty set — the behaviour
   * before slice 22-7, when nothing supplied it at all.
   */
  registrarHosts?: ReadonlySet<string>;
  /**
   * Retry backoff sleep, injectable (MIN-4).
   *
   * The BSE and NSE ladders wait 2 s + 4 s per exhausted source. Real in
   * production; in the chain tests, where three exchange failures are the SETUP
   * rather than the thing under test, it added ~73 s of pure sleeping to the
   * unit budget. Tests pass a no-op; nothing about the ladder's logic changes.
   */
  sleep?: (ms: number) => Promise<void>;
  /**
   * Page-1 text extractor for the cover-page company check (matrix §3 step 4).
   * Injected so a test can drive F8 without building a real PDF; defaults to
   * the pdf-parse-backed implementation, which is what runs in production.
   */
  extractCoverText?: (pdf: Buffer) => Promise<{ usable: boolean; text?: string }>;
  /** OCR of a scanned page 1; null = OCR could not run. Injected so a test needs no Python. */
  ocrCoverText?: CoverOcr;
  /**
   * Override for `ESCALATION_GET_BUDGET_PER_IPO`, so a test can exhaust the
   * budget in one GET instead of manufacturing thirteen. The budget's EFFECT on
   * the row is the thing worth testing (r5 detection-gap upgrade: every test of
   * a cap must assert the state the cap leaves behind), and that effect is
   * identical at 1 and at 12.
   */
  escalationBudget?: number;
}

export interface IpoRunResult {
  ipoId: string;
  companyName: string;
  stage: LifecycleStage;
  skipped: boolean;
  skipReason: string;
  due: DocumentType[];
  found: DocumentType[];
  notYetFiled: DocumentType[];
  /** W-28: due at this stage, every rung answered, nobody had it — a miss. */
  notFound: DocumentType[];
  blocked: DocumentType[];
  notApplicable: DocumentType[];
  /** Types closed because a later filing replaced them this cycle (F-3). */
  superseded: DocumentType[];
  leadManagers: string[];
  /** Which exchange the lead managers came from (F-2). */
  leadManagerSource?: 'BSE' | 'NSE';
  attempts: FetchAttempt[];
  networkCalls: number;
  /**
   * The IPO_NO resolved from the board this cycle, when it was not already
   * known. The caller MUST persist it to `ipos.bse_ipo_no`; see the note on
   * DiscoveryIpo.bseIpoNo for why re-deriving it later is not possible.
   */
  resolvedBseIpoNo?: number;
  /**
   * The issuer website read off a filing cover this cycle (T-403 M-6). The
   * caller persists it to `ipo_details.company_website`, which is what makes
   * rung 4 reachable on the NEXT document this IPO needs.
   */
  learnedCompanyWebsite?: string;
  /** D36: the cover line and page that print `learnedCompanyWebsite`, when the cover text carries it. */
  learnedCompanyWebsiteEvidence?: FieldEvidence;
  /** The document type whose cover printed `learnedCompanyWebsite`. */
  learnedCompanyWebsiteDocType?: DocumentType;
}

// ---------------------------------------------------------------------------
// The default fetcher
// ---------------------------------------------------------------------------

/**
 * Reads `body` (a whatwg `ReadableStream<Uint8Array>`), counting bytes as
 * chunks arrive and cancelling the stream the moment the running total
 * exceeds `maxBytes` — so an oversized response never lands in memory in
 * full. Counts BYTES, not chunks (a response delivered as many small chunks
 * that together exceed the cap must still abort). Returns `null` when the
 * cap was exceeded (caller maps this to the same status-0 transport-failure
 * sentinel a timeout returns); otherwise the fully-read `Buffer`.
 */
async function readStreamWithCap(
  body: ReadableStream<Uint8Array>,
  maxBytes: number,
  controller: AbortController
): Promise<Buffer | null> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        controller.abort();
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks);
  } finally {
    reader.releaseLock?.();
  }
}

/** A real `fetch`-backed HttpFetcher. Never throws; a failure is status 0. */
export const defaultFetcher: HttpFetcher = async (url, init) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), init.timeoutMs);
  try {
    // NSE addresses go through the host guard, which checks every redirect hop.
    const res = await guardedFetch(url, {
      method: init.method ?? 'GET',
      headers: init.headers,
      body: init.body,
      signal: controller.signal,
    });

    // ENABLE_DOWNLOAD_STREAMING_CAP OFF (default): byte-identical to the
    // pre-existing buffer-then-check path — no streaming, no cap here.
    if (!FEATURE_FLAGS.ENABLE_DOWNLOAD_STREAMING_CAP || !res.body) {
      const body = Buffer.from(await res.arrayBuffer());
      return {
        status: res.status,
        contentType: res.headers.get('content-type'),
        body,
        url: res.url || url,
        lastModified: res.headers.get('last-modified'),
      };
    }

    const body = await readStreamWithCap(res.body, getMaxDocumentBytes(), controller);
    if (body === null) {
      // Over the cap — the SAME transport-failure shape a timeout returns
      // (see HttpFetcher's contract above), so no caller needs a new
      // branch for "too big" versus "timed out".
      return { status: 0, contentType: null, body: Buffer.alloc(0), url };
    }
    return {
      status: res.status,
      contentType: res.headers.get('content-type'),
      body,
      url: res.url || url,
    };
  } catch (error) {
    // status 0 is the transport-failure sentinel the attempt log records.
    return {
      status: 0,
      contentType: null,
      body: Buffer.alloc(0),
      url,
    };
  } finally {
    clearTimeout(timer);
  }
};

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------

/**
 * One message per reason, so the log line SAYS what was established rather than
 * asserting the same sentence for five different findings (#582).
 */
const REFUSAL_MESSAGE: Record<HostResolutionReason, string> = {
  private_address:
    'OD-37 download refusal: host REFUSED because it resolves to a private, loopback, link-local or metadata address',
  dns_unresolvable:
    'OD-37 download refusal: host REFUSED because it does not resolve at all - check the stored URL before suspecting the network',
  dns_timeout: 'OD-37 download refusal: host REFUSED because the DNS lookup timed out (fail-closed)',
  no_addresses: 'OD-37 download refusal: host REFUSED because DNS returned no addresses',
  malformed_dns_answer:
    'OD-37 download refusal: host REFUSED because DNS returned a malformed entry (fail-closed)',
  public_address: 'OD-37: host allowed (public addresses only)',
};

export class DocumentDiscoveryRunner {
  private boardCache: BseBoardRow[] | null = null;
  /**
   * SEBI listings fetched this cycle, keyed by `<listingUrl>::<companyKey>`
   * (W-27) — NOT by listing URL alone. Page 1 alone only carries the newest 25
   * of 2,193+ DRHP filings, so a real result for one company now depends on
   * whether ITS search/paging walk found a match, not just on the shared
   * page-1 GET. Keying the cache by listing URL alone (as before W-27) would
   * mean the FIRST company's search/paging outcome (found or not) gets
   * silently reused as the answer for every later company in the cycle.
   *
   * The one exception is a page-1 HTTP FAILURE, cached under the bare listing
   * URL: that GET is identical for every company, so re-issuing it per IPO buys
   * nothing (H-3).
   *
   * H-3 (pre-W-27, still true): the value may be the literal 'failed'. It used
   * to be `[]` on an HTTP error, which is indistinguishable from "SEBI listed
   * nothing" — so the first IPO recorded `SEBI:failed:http_error` and every
   * later IPO in the same cycle recorded `SEBI:not_listed` about a request
   * that was never made. That is not a cache miss, it is an audit trail that lies.
   */
  private readonly sebiListings = new Map<
    string,
    { rows: SebiListingRow[]; matched: SebiListingRow | null; evidence: AnsweredResponse } | 'failed'
  >();
  /**
   * Investor pages fetched this cycle, keyed by URL (M-d). The company rung is
   * driven per DOCUMENT TYPE but the pages are per ISSUER, so without this the
   * same three URLs were re-fetched for every due type — four GETs of
   * `skyways-air.in/investors` in one observed cycle.
   */
  private readonly companyPages = new Map<
    string,
    { status: number; html: string; evidence: AnsweredResponse | null }
  >();
  /**
   * Chittorgarh pages fetched this cycle, keyed by URL. The verifier rung runs
   * per DOCUMENT TYPE but the page is per IPO, so the un-cached version spent
   * one escalation GET per due type on the same URL — the same defect M-d fixed
   * for the company rung, left standing on this one.
   */
  private readonly verifierPages = new Map<
    string,
    { status: number; html: string; evidence: AnsweredResponse | null }
  >();
  /**
   * #620: SEBI responses already answered 200 this cycle, keyed by the exact
   * request (method + URL + body). The listing page-1 GET and the six paged
   * POSTs (`search=''`, `nextValue=<n>`) carry no company, so they are the same
   * request for every IPO; `sebiListings` above is keyed per company and so
   * never shared them. Staging 2026-09-27T20:08Z: 176 of 200 calls went to
   * www.sebi.gov.in, 8 per IPO walk, and the cycle ran past its time budget.
   * The search POST carries the company's name in its body, so it stays one
   * request per company. Failures are NOT stored here: they keep the H-3 /
   * W-72 handling in `trySebi`.
   */
  private readonly sebiResponses = new Map<string, { body: string; answered: AnsweredResponse }>();
  /** Escalation GETs spent per IPO this cycle (M-d). */
  private readonly escalationGets = new Map<string, number>();
  /**
   * Per-try lines for the SHARED board fetch (F-1). The board is fetched once
   * per cycle for the whole market, so its retries are recorded here and copied
   * onto the attempt log of whichever IPO triggered the fetch — the retries stay
   * visible without being charged to every IPO.
   */
  private readonly boardAttempts: FetchAttempt[] = [];
  /** Issuer website learned from a filing cover, so rung 4 costs no extra fetch. */
  private readonly companyUrlByIpo = new Map<string, string>();
  private readonly companyUrlEvidenceByIpo = new Map<string, FieldEvidence>();
  private readonly companyUrlDocTypeByIpo = new Map<string, DocumentType>();
  /**
   * Item 22 (Tier A round 1, MAJOR 2): document types a zip member supplied for
   * an IPO during its current `runIpo`, with the row that holds them. The
   * per-type loop reads it so a type the zip already supplied is FOUND without
   * running its fallback chain; cleared at the start and end of each IPO.
   */
  private readonly zipSuppliedByIpo = new Map<string, Map<DocumentType, { documentId: string; zipUrl: string }>>();
  /**
   * OD-37 gate. A GETTER, not a field initializer: class fields are evaluated
   * before the constructor assigns `this.deps`, so reading `this.deps` here as
   * an initializer throws on construction — it took 35 failing tests in three
   * unrelated files to say so, and none of them named the cause.
   */
  private get resolvedAddressRefusalEnabled(): boolean {
    // BOTH seams enable it. Adding `resolveVerdict` without adding it here left
    // the boundary switched OFF for any test that injected only the new seam —
    // so the refusal never ran, the resolver was never called, and assertions of
    // the form "asked once per host" were satisfied by ZERO calls. Three of the
    // four tests written against the new seam passed while measuring nothing.
    // A seam that silently disables the thing it is meant to exercise is worse
    // than no seam.
    return (
      this.deps.resolveIsPrivate !== undefined ||
      this.deps.resolveVerdict !== undefined ||
      FEATURE_FLAGS.ENABLE_RESOLVED_ADDRESS_REFUSAL
    );
  }

  /** OD-37 registrar host set for this cycle; empty when the caller supplies none. */
  private get registrarHosts(): ReadonlySet<string> {
    return this.deps.registrarHosts ?? EMPTY_REGISTRAR_HOSTS;
  }

  /** OD-37: one DNS answer per host per cycle (see isHostRefused). */
  private readonly resolvedPrivateHosts = new Map<string, boolean | 'timeout'>();
  private readonly timedOutHosts = new Set<string>();

  private boardFetched = false;

  constructor(private readonly deps: RunnerDeps) {}

  private now(): Date {
    return this.deps.now ? this.deps.now() : new Date();
  }

  /** Retry backoff. Injectable so tests do not actually sleep (MIN-4). */
  private async sleep(ms: number): Promise<void> {
    if (this.deps.sleep) return this.deps.sleep(ms);
    await new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * A counted request with the shared 2/4/8 s ladder, logging EVERY try (F-1).
   *
   * The ladder was already here; what was missing was the record of it. The
   * 2026-08-28 run shows a single BSE attempt reading `http 0, ms 6762` — three
   * real requests and two sleeps, collapsed into one line that looks like one
   * request that hung for seven seconds. A reviewer reading that log concluded
   * the retry was not wired. An attempt log that hides the retries cannot be
   * used to check the retries.
   *
   * The FINAL outcome line is still written by the caller with its plain
   * outcome label, so the F3/F6 coverage logic keeps matching on exact strings.
   */
  private async requestWithLadder(
    url: string,
    headers: Record<string, string>,
    ipoKey: string | undefined,
    source: string,
    attempts: FetchAttempt[],
    backoff: readonly number[] = BSE_RETRY_BACKOFF_MS
  ): Promise<HttpResponse> {
    let res: HttpResponse = { status: 0, contentType: null, body: Buffer.alloc(0), url };
    for (let attempt = 0; attempt < backoff.length; attempt++) {
      const started = Date.now();
      res = await this.request(url, headers, ipoKey);
      const ms = Date.now() - started;
      if (res.status === 200) {
        if (attempt > 0) {
          attempts.push({
            source,
            http: 200,
            ms,
            outcome: `ok_after_retry:try${attempt + 1}of${backoff.length}`,
            url,
          });
        }
        return res;
      }
      if (res.status === STATUS_REFUSED_RESOLVED_PRIVATE) {
        // A refusal is a verdict, not a transport failure: retrying it three
        // times would triple the log noise and imply the host might answer.
        // The distinct outcome string is the D17 refusal line — the whole point
        // is that this can be told apart from "the server did not answer".
        attempts.push({ source, http: res.status, ms, outcome: 'refused:resolved_private_address', url });
        return res;
      }
      attempts.push({
        source,
        http: res.status,
        ms,
        outcome: `${refusalOutcomeOr(res.status, res.status === 0 ? 'timeout' : 'http_error')}:try${attempt + 1}of${backoff.length}`,
        url,
      });
      if (attempt < backoff.length - 1) await this.sleep(backoff[attempt]);
    }
    return res;
  }

  /** One counted request. Records the call before returning, success or not. */
  /**
   * One DNS answer per host per cycle, not one per request.
   *
   * The ladder retries three times and several rungs share a host, so a lookup
   * per request would add up to a 5 s DNS timeout to every retry of every rung.
   * The refusal is logged the FIRST time a host is refused, with its cause —
   * D17 asks for a refusal that can be told apart from "the server did not
   * answer", which the `status: 0` timeout sentinel cannot express.
   */
  private async isHostRefused(host: string, url: string, ipoKey?: string): Promise<boolean | 'timeout'> {
    const cached = this.resolvedPrivateHosts.get(host);
    if (cached !== undefined) return cached;

    // #582. The injected `resolveIsPrivate` seam stays boolean for the tests
    // that use it; the production path takes the verdict, because a boolean
    // cannot say WHY. Five different outcomes used to arrive here as `true` and
    // every one was logged as "resolves to a private address" — including a
    // hostname that does not resolve at all. On staging that mislabelled a
    // stored URL corrupted by one character (`www.hy{echengineers.com`) as a
    // security refusal; the real host resolves to two public addresses.
    // TWO seams, and the second one exists because of a review finding. The
    // boolean seam (`resolveIsPrivate`) cannot express a reason, so wrapping it
    // meant hardcoding `private_address` — which silently sent EVERY runner test
    // down the cacheable path. The "one lookup per host, not per request" test
    // then passed only because of that hardcode, while production violated the
    // very invariant it claims to protect for exactly the hosts this PR is
    // about. A test that passes for a reason production would not produce is
    // not a test. `resolveVerdict` lets a test drive any reason; the boolean
    // seam stays for the suites that already use it.
    const injectedVerdict = this.deps.resolveVerdict;
    const injected = this.deps.resolveIsPrivate;
    let verdict: HostResolutionVerdict;
    try {
      verdict = injectedVerdict
        ? await injectedVerdict(host)
        : injected
          ? { refused: await injected(host), reason: 'private_address', addresses: [] }
          : await resolveHostVerdict(host);
    } catch (err) {
      // Fail CLOSED, and say why: a resolver that throws is not evidence the
      // address is public. Carrying the cause matters — signal-ownership R6:
      // a failure that cannot be classified from its log line is a defect of
      // the logger.
      logger.warn(
        {
          host,
          url,
          ipoKey,
          cause: err instanceof Error ? err.message : String(err),
          reason: 'resolver_error',
        },
        'OD-37 download refusal: host REFUSED because its address could not be resolved (fail-closed)'
      );
      // Deliberately NOT cached. A resolver ERROR is a transient fault, not a
      // verdict about the host: caching it blackholes that host for the whole
      // cycle on one blip. A real "resolves private" answer IS cached below,
      // because that is a stable fact. Fail-closed still applies to THIS
      // request; the next one asks again.
      return true;
    }

    // WHAT IS CACHED, and the split is deliberate — a review argued it and the
    // argument is right.
    //
    // `dns_unresolvable` is NOT cached. A hostname that does not exist is a fact
    // about OUR STORED DATA, not about the network, and it is cheap to re-ask:
    // NXDOMAIN returns fast and the OS caches it. Re-asking per rung means a
    // corrected URL starts working within the same cycle instead of being
    // blackholed until the next one. This is the case that started #582.
    //
    // `dns_timeout` is cached only on the SECOND one for the host. It is not a
    // refusal of the address but a lookup that did not answer: the first goes
    // back as a transport failure so the ladder asks again (one blip on
    // api.bseindia.com cost every IPO its BSE rungs for a whole cycle). A second
    // is cached, so a dead resolver costs two 5 s waits per host, not one per
    // request.
    const timedOut = verdict.refused && verdict.reason === 'dns_timeout';
    const answer = timedOut ? 'timeout' : verdict.refused;
    const settled = !timedOut || this.timedOutHosts.has(host);
    if (timedOut) this.timedOutHosts.add(host);
    if (verdict.reason !== 'dns_unresolvable' && settled) this.resolvedPrivateHosts.set(host, answer);

    if (verdict.refused) {
      logger.warn(
        {
          host,
          url,
          ipoKey,
          reason: verdict.reason,
          // The evidence, so a refusal can be audited afterwards instead of
          // taken on trust. Empty when the lookup failed or answered empty.
          addresses: verdict.addresses,
          ...(verdict.cause ? { cause: verdict.cause } : {}),
        },
        REFUSAL_MESSAGE[verdict.reason] ?? 'OD-37 download refusal: host REFUSED'
      );
    }
    return answer;
  }

  private async request(
    url: string,
    headers: Record<string, string>,
    ipoKey?: string,
    timeoutMs: number = FETCH_TIMEOUT_MS,
    post?: { method: 'POST'; body: string } | { method: 'HEAD' }
  ): Promise<HttpResponse> {
    // OD-37. Every rung reaches the network through here, so this is the one
    // place the resolved-address refusal has to live. PRIVATE_HOST_PATTERNS in
    // company-host-source.ts is a hostname-STRING check on the company-website
    // rung only; it cannot see a name that looks public and RESOLVES to
    // 127.0.0.1 or to 169.254.169.254. `isResolvedAddressPrivate` was written
    // for that in slice 22-1 and had no caller until now.
    const host = hostnameOf(url);
    // A URL that will not parse is refused, not waved through: this boundary
    // fails closed, and "we could not tell" is not "it is safe".
    // Flag OFF is byte-identical to the pre-flag path: no DNS query is made at
    // all, so an unresolvable host still fails the way it always did rather
    // than becoming a refusal.
    const refused = !this.resolvedAddressRefusalEnabled ? false : host === null || (await this.isHostRefused(host, url, ipoKey));
    if (refused) {
      return {
        // Nothing is fetched either way. A lookup that timed out is reported like any other timeout (retried).
        status: refused === 'timeout' ? 0 : STATUS_REFUSED_RESOLVED_PRIVATE,
        contentType: null,
        body: Buffer.alloc(0),
        url,
      };
    }

    const started = Date.now();
    const res = await this.deps.fetcher(url, { headers, timeoutMs, ...(post ?? {}) });
    this.deps.counter.record({
      host: hostOf(url),
      url,
      ipoKey,
      status: res.status,
      ms: Date.now() - started,
      bytes: res.body.length,
    });
    return res;
  }

  /**
   * The BSE board, fetched at most ONCE per cycle and cached.
   *
   * It is a whole-market payload, so fetching it per IPO would be N identical
   * requests. It is also fetched LAZILY — an all-SME or all-satisfied cycle
   * never touches it, which is what keeps "zero calls" actually zero.
   */
  private async getBoard(): Promise<BseBoardRow[] | null> {
    if (this.boardFetched) return this.boardCache;
    this.boardFetched = true;
    // N7: the board is a whole-market payload fetched once per cycle, so it is
    // attributed to a shared key rather than to whichever IPO happened to trigger
    // it — charging it to one IPO would misreport that IPO's per-cycle cost.
    // The board gets the SAME retry ladder as the core call. It was the one BSE
    // request still left un-retried, and a single transport failure there loses
    // the whole cycle's BSE coverage for every mainboard IPO at once — strictly
    // worse than losing one IPO's core payload. Observed live on 2026-08-28.
    const boardUrl = `${BSE_API_BASE}IPO_HomePageDetail/w`;
    const res = await this.requestWithLadder(
      boardUrl,
      BSE_HEADERS,
      '(shared:bse-board)',
      'BSE',
      this.boardAttempts,
      BSE_RETRY_BACKOFF_MS
    );
    if (res.status !== 200) {
      logger.warn({ status: res.status }, 'BSE board unavailable this cycle');
      this.boardCache = null;
      return null;
    }
    try {
      this.boardCache = parseBseBoard(JSON.parse(res.body.toString('utf8')));
    } catch (error) {
      // F18: a shape change is loud. We fall to NSE rather than write nothing.
      logger.error(
        { error: error instanceof Error ? error.message : String(error) },
        'BSE board SHAPE CHANGED — falling back to NSE for this cycle (P2)'
      );
      this.boardCache = null;
    }
    return this.boardCache;
  }

  /** BSE core payload for one IPO, or null when BSE cannot serve it. */
  private async fetchBseCore(
    ipo: DiscoveryIpo,
    attempts: FetchAttempt[]
  ): Promise<{ row: Record<string, unknown>; boardRow: BseBoardRow | null; ipoNo: number } | null> {
    // A remembered IPO_NO skips the board entirely — cheaper, and the ONLY way
    // to reach a closed IPO's core payload (the board has already forgotten it).
    let ipoNo = ipo.bseIpoNo ?? null;
    let boardRow: BseBoardRow | null = null;

    if (ipoNo === null) {
      const before = this.boardAttempts.length;
      const board = await this.getBoard();
      // F-1: replay the shared board's per-try lines onto this IPO's log, once.
      for (const a of this.boardAttempts.slice(before)) attempts.push(a);
      if (!board) {
        attempts.push({ source: 'BSE', http: 0, ms: 0, outcome: 'board_unavailable' });
        return null;
      }
      boardRow = resolveBseBoardRow(board, ipo.companyName);
      if (!boardRow) {
        // Two distinct causes, same shape: an SME issue is never on the
        // mainboard board (F13), and a mainboard issue leaves it once closed.
        // Neither is a source FAILURE — NSE is tried next.
        attempts.push({ source: 'BSE', http: 200, ms: 0, outcome: 'not_on_board' });
        return null;
      }
      ipoNo = boardRow.ipoNo;
    }

    const url = `${BSE_API_BASE}GetMkt_ISSUE_BBS_IPO/w?IPO_NO=${ipoNo}`;
    const started = Date.now();
    const res = await this.requestWithLadder(
      url,
      BSE_HEADERS,
      ipo.id,
      'BSE',
      attempts,
      BSE_RETRY_BACKOFF_MS
    );
    if (res.status !== 200) {
      attempts.push({ source: 'BSE', http: res.status, ms: Date.now() - started, outcome: refusalOutcomeOr(res.status, 'http_error'), url });
      return null;
    }
    try {
      const row = extractBseCoreRow(JSON.parse(res.body.toString('utf8')));
      if (!row) {
        attempts.push({ source: 'BSE', http: 200, ms: Date.now() - started, outcome: 'no_detail_row', url });
        return null;
      }
      attempts.push({ source: 'BSE', http: 200, ms: Date.now() - started, outcome: 'ok', url });
      return { row, boardRow, ipoNo };
    } catch (error) {
      attempts.push({ source: 'BSE', http: 200, ms: Date.now() - started, outcome: 'shape_error', url });
      return null;
    }
  }

  /**
   * NSE issueInfo with three tries at 2/4/8 s.
   *
   * This retry IS the fix for the finding that started this work package: the
   * old code gave NSE one 15 s attempt and gave up, so two stalls meant Skyways
   * had no documents at all.
   */
  private async fetchNseIssueInfo(
    ipo: DiscoveryIpo,
    attempts: FetchAttempt[]
  ): Promise<Record<string, unknown> | null> {
    if (!ipo.symbol) {
      attempts.push({ source: 'NSE', http: 0, ms: 0, outcome: 'no_symbol' });
      return null;
    }
    // Item 2 slice 3a: a null/unknown segment MUST NOT silently default to
    // the mainboard 'EQ' series — a real SME IPO would be queried against
    // the wrong NSE series (wrong data or none). Report it as a genuine
    // "could not answer" attempt rather than guessing.
    if (ipo.segment !== 'SME' && ipo.segment !== 'MAINBOARD') {
      attempts.push({ source: 'NSE', http: 0, ms: 0, outcome: 'unknown_segment' });
      return null;
    }
    const series = ipo.segment === 'SME' ? 'SME' : 'EQ';
    const url = `${NSE_IPO_DETAIL}?symbol=${encodeURIComponent(ipo.symbol)}&series=${series}`;

    for (let attempt = 0; attempt < NSE_RETRY_BACKOFF_MS.length; attempt++) {
      const started = Date.now();
      const res = await this.request(url, NSE_HEADERS, ipo.id);
      const ms = Date.now() - started;
      if (res.status === 200) {
        try {
          const payload = JSON.parse(res.body.toString('utf8'));
          const issueInfo = (payload?.issueInfo ?? null) as Record<string, unknown> | null;
          // #632: NSE answers 200 for ANY symbol; an issue it does not list
          // comes back with `issueInfo: {}` (no `dataList` at all — measured on
          // 29 of 44 blocked SME symbols, 2026-09-26). That is 'not carried',
          // never 'ok': recorded as ok it settled SME types NSE cannot hold. A
          // PRESENT dataList (even empty) is NSE answering for the issue.
          // ONLY that exact shape — `issueInfo` present, a plain object, zero
          // keys — is 'not carried'. Anything else without a dataList (no
          // `issueInfo` key, null, a renamed field) is an NSE shape change and
          // must read as `shape_error` (a failure that alerts), never as a
          // quiet abstention that would skip NSE for every IPO.
          const isPlainObject = (v: unknown): v is Record<string, unknown> =>
            v !== null && typeof v === 'object' && !Array.isArray(v);
          if (isPlainObject(issueInfo) && Array.isArray(issueInfo.dataList)) {
            attempts.push({ source: 'NSE', http: 200, ms, outcome: 'ok', url });
            return issueInfo;
          }
          const notCarried =
            isPlainObject(payload) &&
            Object.prototype.hasOwnProperty.call(payload, 'issueInfo') &&
            isPlainObject(issueInfo) &&
            Object.keys(issueInfo).length === 0;
          attempts.push({
            source: 'NSE',
            http: 200,
            ms,
            outcome: notCarried ? 'not_carried' : 'shape_error',
            url,
          });
          return null;
        } catch {
          attempts.push({ source: 'NSE', http: 200, ms, outcome: 'shape_error', url });
          return null;
        }
      }
      attempts.push({
        source: 'NSE',
        http: res.status,
        ms,
        // The fallback must be this site's ORIGINAL expression, not a flat
        // 'http_error': main classified a timeout here and the F3/F6 coverage
        // logic matches these strings exactly. Flattening it turned every NSE
        // timeout into an HTTP error — the same reclassification defect this
        // helper was narrowed to avoid, reintroduced in the other direction.
        outcome: refusalOutcomeOr(res.status, res.status === 0 ? 'timeout' : 'http_error'),
        url,
      });
      if (attempt < NSE_RETRY_BACKOFF_MS.length - 1) {
        await this.sleep(NSE_RETRY_BACKOFF_MS[attempt]);
      }
    }
    return null;
  }

  /**
   * OD-344: download one link already on a `documents` row, through the same verification, identity
   * binding and storage as a discovered link. The cover-page company check applies to every host;
   * the caller's source decides the binding (a company-hosted copy needs a CIN or date match).
   */
  async fetchLinkedDocument(
    ipo: DiscoveryIpo,
    link: DiscoveredDocument & { type: DocumentType }
  ): Promise<{ attempts: FetchAttempt[] }> {
    const attempts: FetchAttempt[] = [];
    await this.tryStoreCandidate(link, ipo, link.type, attempts, new Map(), false, true);
    return { attempts };
  }

  /** Download + verify one discovered link. */
  private async fetchAndVerify(
    doc: DiscoveredDocument,
    ipo: DiscoveryIpo,
    attempts: FetchAttempt[],
    wantedType: DocumentType,
    proveCompany = true
  ): Promise<VerifyResult | null> {
    const url = encodeDocumentUrl(doc.url);
    // MIN-5: an exchange Referer belongs only on that exchange's own host.
    // Sending `Referer: nseindia.com` to SEBI or to an issuer's website is both
    // wrong and needlessly identifying; those hosts get neutral browser headers.
    const started = Date.now();
    const res = await this.request(url, downloadHeadersFor(doc.source), ipo.id, DOWNLOAD_TIMEOUT_MS);
    // Two passes, deliberately. The cover check needs the UNWRAPPED pdf, which
    // only the first pass can produce (the download may be a zip). Pass 1 does
    // every byte-level rule; if it succeeds we extract page 1 and re-run the
    // cheap checks with the cover text so the company check can actually fire.
    // The first cut passed `expectedCompanyName` with no extractor at all, so
    // step 4 silently never ran and F8 was unguarded in production.
    const firstPass = verifyDownload(
      res.body,
      { status: res.status, contentType: res.contentType, url: res.url },
      { wantedType }
    );

    let verdict = firstPass;
    if (!isVerifyFailure(firstPass)) {
      const extract = this.deps.extractCoverText ?? extractCoverTextFromPdf;
      const cover = await extract(firstPass.pdf);
      // A structural parse failure is a REJECT, not a skip (G1) — see
      // VerifyOptions.coverExtractFailed.
      const coverExtractFailed =
        !cover.usable && (cover as { reason?: string }).reason === 'extract_failed';
      // A scanned page 1 is read by OCR before the company check decides (OD-275). A stored
      // document being re-read for its zip members is already ours: its bytes are matched by hash.
      const scanned = !cover.usable && !coverExtractFailed && proveCompany;
      const ocrText = scanned ? await (this.deps.ocrCoverText ?? ocrCoverText)(firstPass.pdf) : null;
      verdict = verifyDownload(
        res.body,
        { status: res.status, contentType: res.contentType, url: res.url },
        {
          wantedType,
          expectedCompanyName: proveCompany ? ipo.companyName : undefined,
          expectedCin: ipo.cin,
          expectedSymbol: ipo.symbol,
          coverText: cover.usable ? cover.text : (ocrText ?? undefined),
          coverFromOcr: ocrText !== null,
          coverOcrUnreadable: ocrText !== null && !judgeCoverText(ocrText).usable,
          coverExtractFailed,
        }
      );
    }
    // if/else rather than a ternary: this workspace compiles with `strict: false`
    // (see shared-package-build.md — the asymmetry is deliberate), and without
    // strictNullChecks the boolean discriminant does not narrow inside a
    // conditional expression. `reason` exists only on the failure arm and
    // `zipMember` only on the success arm.
    let outcome: string;
    if (isVerifyFailure(verdict)) {
      outcome = `rejected:${verdict.reason}`;
    } else {
      // Both facts belong in the log: WHICH zip member was chosen (the
      // multi-member defect) and WHETHER the cover check ran (the silently-off
      // defect). A skip that reads like a pass is how M1 stayed hidden.
      const parts = [
        verdict.zipMember ? `zip member: ${verdict.zipMember}` : null,
        verdict.memberTypeMismatch ? `member classifies as: ${verdict.memberTypeMismatch}` : null,
        `cover_check: ${verdict.coverCheck}`,
      ].filter(Boolean);
      outcome = `downloaded (${parts.join('; ')})`;
    }
    attempts.push({
      source: doc.source,
      http: res.status,
      ms: Date.now() - started,
      outcome,
      url,
      // Full hash, not the 8-char filename prefix: it is what proves two
      // sources served identical bytes, and what a document can be looked up by.
      ...(isVerifyFailure(verdict) ? {} : { sha256: verdict.sha256 }),
    });
    return verdict;
  }

  /**
   * Download one candidate, verify it, store it, and record the `documents` row.
   * Returns null when the candidate did not survive verification or storage.
   *
   * Shared by all four rungs, so a document fetched from SEBI or a company host
   * goes through the SAME verification, sha-dedup and storage as an exchange one
   * — a rung that stored files by its own rules would be a hole in §3.
   */
  private async tryStoreCandidate(
    candidate: DiscoveredDocument,
    ipo: DiscoveryIpo,
    docType: DocumentType,
    attempts: FetchAttempt[],
    seenBySha: Map<string, { documentId: string; docType: DocumentType }>,
    viaVerifier = false,
    requireCompanyCheck = false,
    thirdPartyCopy = false,
    typedByPageField = false
  ): Promise<{ documentId: string; bytes: number; storedType: DocumentType } | null> {
    if (await this.isHeldEarlierDocument(candidate, ipo, docType, attempts)) return null;
    const verdict = await this.fetchAndVerify(candidate, ipo, attempts, docType);
    if (!verdict) return null;
    if (requireCompanyCheck && !isVerifyFailure(verdict) && verdict.coverCheck !== 'passed') {
      attempts.push({ source: candidate.source, http: 200, ms: 0, outcome: 'rejected:cover_unchecked', url: candidate.url });
      return null;
    }
    if (isVerifyFailure(verdict)) {
      // Another company's CIN is a settled miss on the name-matched rungs, not an outage (E1680b/c).
      const cinOnly = verifyDocumentIdentity({
        source: candidate.source,
        docType,
        ipo,
        coverText: (verdict.printedCins ?? []).join(' '),
        viaVerifier,
      });
      if (cinOnly.verdict === 'refused' && cinOnly.reason === 'identity_cin_mismatch') {
        attempts.push({ source: candidate.source, http: 200, ms: 0, outcome: `${cinOnly.reason} (${cinOnly.detail})`, url: candidate.url });
      }
      return null;
    }

    const alias = seenBySha.get(verdict.sha256);
    if (alias) {
      attempts.push({
        source: candidate.source,
        http: 200,
        ms: 0,
        outcome: `deduped_by_sha256_to:${alias.docType}`,
        url: candidate.url,
        sha256: verdict.sha256,
      });
      await this.storeOtherZipMembers(candidate, ipo, verdict, alias.docType, attempts, seenBySha);
      if (this.noteEarlierDocument(candidate.url, ipo.id, alias.docType, docType)) return null;
      return { documentId: alias.documentId, bytes: verdict.bytes, storedType: alias.docType };
    }

    // W-31 + W-29: ONE cover read, two uses. The issuer's website is printed on
    // the filing cover, so reading it here makes the company-host rung reachable
    // for the NEXT document this IPO needs without a single extra fetch — the
    // DEEPA walk skipped that rung with `no_company_url` on every type because
    // nothing had ever stored a website. The same read tells us whether this PDF
    // has a usable text layer at all, which decides which of two copies of the
    // same filing an extractor should prefer.
    const cover = await (this.deps.extractCoverText ?? extractCoverTextFromPdf)(verdict.pdf);
    const hasTextLayer = cover.usable === true;
    if (!this.companyUrlByIpo.has(ipo.id) && cover.usable) {
      const site = extractWebsiteFromCoverText(cover.text ?? '');
      if (site) {
        this.companyUrlByIpo.set(ipo.id, site);
        const evidence = coverWebsiteEvidence(cover.text ?? '', site);
        if (evidence) this.companyUrlEvidenceByIpo.set(ipo.id, evidence);
        this.companyUrlDocTypeByIpo.set(ipo.id, docType);
      }
    }

    // W-29: the zip member's OWN classification wins over the fetch kind.
    // NSE serves `RATIOS_DEEPA.zip` whose only member is
    // "Deepa Jewellers Limited - Price Band Advertisement.pdf". The runner
    // already LOGGED "member classifies as: PRICE_BAND_AD" and then stored the
    // row as RATIOS_BASIS_ISSUE_PRICE anyway, so the price-band ad was filed
    // under a type it is not and the real one still read as missing. The member
    // name is a confident, title-based classification of the bytes we actually
    // hold; the fetch kind is only the question we asked. Bytes win, and the
    // question is kept in the lineage below.
    const storedType: DocumentType =
      (verdict.memberTypeMismatch as DocumentType | undefined) ?? docType;
    const retyped = storedType !== docType;

    // PR #1464 fix round 1: a SEBI/company-rung document was matched by company NAME only. Before
    // it is stored (and outranks the RHP, OD-30), its cover CIN and filing date must bind it to
    // THIS IPO (OD-34 as amended by OD-89). Refused or unverifiable -> not stored, reason logged.
    // OD-375: a copy's type comes from a page field name, so its own cover title must say the same; a zip is refused.
    if (thirdPartyCopy && (verdict.zipMember || !thirdPartyCopyCoverIs(cover.usable ? (cover.text ?? '') : '', docType))) {
      attempts.push({ source: candidate.source, http: 200, ms: 0, outcome: 'rejected:copy_cover_title_differs', url: candidate.url, sha256: verdict.sha256 });
      return null;
    }
    // A page-data field name is no proof of the type (a draft has been linked as the RHP): the cover must say it.
    if (typedByPageField && !thirdPartyCopyCoverIs(cover.usable ? (cover.text ?? '') : '', storedType)) {
      attempts.push({ source: candidate.source, http: 200, ms: 0, outcome: PAGE_DATA_COVER_REFUSAL, url: candidate.url, sha256: verdict.sha256 });
      logger.warn({ ipoId: ipo.id, url: candidate.url, fieldType: storedType, coverReadable: cover.usable === true }, 'Page-data link refused: cover title does not say the field type');
      return null;
    }

    const identity = verifyDocumentIdentity({
      source: candidate.source,
      docType: storedType,
      ipo,
      coverText: cover.usable ? (cover.text ?? '') : '',
      filingDate: candidate.filingDate ?? null,
      viaVerifier,
      thirdPartyCopy,
    });
    if (identity.verdict === 'refused') {
      // Another company's CIN is final for these bytes; "unverified" or a date refusal can pass later.
      if (identity.reason === 'identity_cin_mismatch') await this.rememberServerDate(ipo.id, candidate.url);
      attempts.push({
        source: candidate.source,
        http: 200,
        ms: 0,
        outcome: `${identity.reason} (${identity.detail})`,
        url: candidate.url,
        sha256: verdict.sha256,
      });
      return null;
    }

    const stored = await storeDocument({
      ipoId: ipo.id,
      docType: storedType,
      pdf: verdict.pdf,
      sha256: verdict.sha256,
      storeDir: this.deps.storeDir ?? getStoreDir(),
    });
    this.warnAboutStore(stored);
    if (!stored.stored) {
      attempts.push({
        source: candidate.source,
        http: 200,
        ms: 0,
        outcome: 'store_full',
        url: candidate.url,
        sha256: verdict.sha256,
      });
      return null;
    }

    const doc = await this.deps.documents.upsertDocument({
      ipoId: ipo.id,
      type: storedType,
      title: candidate.title,
      url: candidate.url,
      // A third-party copy came from no exchange; it is filed under the board the IPO lists on.
      exchange: !thirdPartyCopy ? candidate.source : ipo.listingExchanges?.includes('NSE') ? 'NSE' : 'BSE',
      mediaType: 'PDF',
      // #869: NOT unconditionally 'PENDING'. A type with no extractor admitted as
      // PENDING is a row that will be skipped on every pass and stay PENDING forever —
      // 71 such documents across 8 types on staging, 100% PENDING, zero ever COMPLETED.
      // The status is decided by the SAME predicate the consumer dispatches on, so the
      // two cannot drift, and a ninth type gets the honest status the day it appears.
      extractionStatus: resolveAdmissionExtractionStatus(storedType),
      isActive: true,
      fileSize: verdict.bytes,
      sha256: verdict.sha256,
      ...(verdict.zipPosition ? { partNumber: verdict.zipPosition } : {}),
    });
    // Only once the row holds this file: noted earlier, a failed save would hide it until it is re-dated.
    await this.rememberServerDate(ipo.id, candidate.url);
    if (thirdPartyCopy) noteThirdPartyCopy(doc.id);
    seenBySha.set(verdict.sha256, { documentId: doc.id, docType: storedType });

    // Lineage. `documents` has no metadata column, so the fetch kind, the chosen
    // type and whether the stored PDF carries a usable text layer are recorded on
    // the state row's `last_attempt` — the only lineage json this table has. The
    // text-layer flag is what lets a later extraction prefer THIS copy over a
    // scanned one of the same filing served by the other exchange (both are kept:
    // different sha, different exchange, so the unique index admits both rows).
    attempts.push({
      source: candidate.source,
      http: 200,
      ms: 0,
      outcome: retyped
        ? `stored_as:${storedType} (fetch_kind:${docType}; member:${verdict.zipMember ?? '-'}; text_layer:${hasTextLayer ? 'yes' : 'no'})`
        : `stored_as:${storedType} (text_layer:${hasTextLayer ? 'yes' : 'no'})`,
      url: candidate.url,
      sha256: verdict.sha256,
    });

    logger.info(
      { ipoId: ipo.id, fetchKind: docType, storedType, bytes: verdict.bytes, hasTextLayer },
      'Document FOUND and stored'
    );
    await this.storeOtherZipMembers(candidate, ipo, verdict, storedType, attempts, seenBySha);
    // Item 22 round 3: this zip's members were just examined, so the stored-zip
    // expansion pass never downloads it again (after the members, not before:
    // a throw above leaves it selected).
    if (verdict.wasZip) await this.deps.documents.markZipMembersChecked?.(doc.id);
    if (this.noteEarlierDocument(candidate.url, ipo.id, storedType, docType)) return null;
    return { documentId: doc.id, bytes: verdict.bytes, storedType };
  }

  /** `ipo|asked type|url` for every address that answered with an earlier offer document. */
  private readonly answeredEarlier = new Set<string>();

  private noteEarlierDocument(url: string, ipoId: string, storedType: string, askedType: string): boolean {
    if (!isEarlierOfferDocument(storedType, askedType)) return false;
    this.answeredEarlier.add(`${ipoId}|${askedType}|${url}`);
    return true;
  }

  /** `ipo|url` -> the date the server gave when it said a held address had changed. */
  private readonly changedSince = new Map<string, string>();

  private async rememberServerDate(ipoId: string, url: string): Promise<void> {
    const lastModified = this.changedSince.get(`${ipoId}|${url}`);
    if (!lastModified) return;
    await noteServerDate(this.deps.storeDir ?? getStoreDir(), ipoId, url, lastModified);
  }

  /** An address already stored as an earlier offer document is asked for its date, not downloaded again. */
  private async isHeldEarlierDocument(
    candidate: DiscoveredDocument,
    ipo: DiscoveryIpo,
    docType: DocumentType,
    attempts: FetchAttempt[]
  ): Promise<boolean> {
    const rows = (await this.deps.documents.findByIPO?.(ipo.id)) ?? [];
    const storeDir = this.deps.storeDir ?? getStoreDir();
    const held = rows.find(
      (r) =>
        r.url === candidate.url &&
        !!r.type &&
        !!r.sha256 &&
        isEarlierOfferDocument(r.type, docType) &&
        hasStoredFile(ipo.id, r.type, storeDir, r.sha256)
    );
    if (!held) return false;
    const started = Date.now();
    const head = await this.request(
      encodeDocumentUrl(candidate.url),
      downloadHeadersFor(candidate.source),
      ipo.id,
      FETCH_TIMEOUT_MS,
      { method: 'HEAD' }
    );
    const knownAt = (await notedServerDate(storeDir, ipo.id, candidate.url)) ?? held.createdAt;
    if (!isUnchangedSinceStored(head, knownAt)) {
      if (head.lastModified) this.changedSince.set(`${ipo.id}|${candidate.url}`, head.lastModified);
      return false;
    }
    attempts.push({
      source: candidate.source,
      http: head.status,
      ms: Date.now() - started,
      outcome: `held_as:${held.type}`,
      url: candidate.url,
    });
    this.noteEarlierDocument(candidate.url, ipo.id, held.type as string, docType);
    return true;
  }

  /** Owner alert for a refused file or a store at 80%: one per kind, store and IST day (Notifier drops a repeated key). */
  private warnAboutStore(result: StoreResult): void {
    const body = 'detail' in result ? result.detail : result.nearlyFull;
    if (!body) return;
    const kind = result.stored ? 'nearly-full' : 'refused';
    const slot = basename(this.deps.storeDir ?? getStoreDir());
    const day = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const title = result.stored ? 'Document store is over 80% full' : 'An offer document was refused: no room to store it';
    notifyOwner('P2', `${title} (${slot})`, {
      body,
      type: `document-store-${kind}`,
      dedupeKey: `document-store-${kind}:${slot}:${day}`,
    });
  }

  /**
   * Item 22 (OD-36, F-154): every PDF member of the zip other than the one
   * stored as the wanted document.
   *
   * THE DEFECT. The unwrap kept one member and dropped the rest without a trace.
   * 41 of 41 NSE offer-document zips on staging hold two or more PDFs; in 5 the
   * dropped members were a corrigendum or a price-band notice, and 4 of those
   * IPOs have no corrigendum document at all, so OD-30 could never apply.
   *
   * The per-member rules (GID, unclassified, size, volume split, cross-run
   * sha256 dedupe, the stable `#member=` key) live in ONE place,
   * `storeZipMemberDocuments` (zip-member-documents.ts), shared with the repair
   * tool for zips stored before this change. A type a member supplied is
   * recorded in `zipSuppliedByIpo` and marked FOUND by `runIpo`.
   *
   * No cover-page company check on a member: the archive itself was verified
   * as this IPO's (the main member passed that check), and a newspaper page
   * carrying a corrigendum prints many companies' notices.
   */
  private async storeOtherZipMembers(
    candidate: DiscoveredDocument,
    ipo: DiscoveryIpo,
    verdict: VerifySuccess,
    mainType: DocumentType,
    attempts: FetchAttempt[],
    seenBySha: Map<string, { documentId: string; docType: DocumentType }>
  ): Promise<void> {
    const members = verdict.otherZipMembers ?? [];
    if (members.length === 0) return;
    const outcomes = await storeZipMemberDocuments(
      { documents: this.deps.documents, storeDir: this.deps.storeDir },
      { ipoId: ipo.id, zipUrl: candidate.url, zipTitle: candidate.title, exchange: candidate.source, mainType, members },
      seenBySha
    );
    for (const o of outcomes) {
      const where = `member:${o.member}; part:${o.position}; bytes:${o.bytes}`;
      const outcome =
        o.action === 'stored'
          ? `zip_member_stored_as:${o.type} (${where}; typed_by:${o.typedBy ?? 'name'})`
          : o.action === 'duplicate'
            ? `zip_member_deduped_by_sha256_to:${o.reason.replace('sha256_already_stored_as:', '')} (${where})`
            : `zip_member_skipped:${o.reason} (${where})`;
      attempts.push({ source: candidate.source, http: 200, ms: 0, outcome, url: o.url ?? candidate.url, sha256: o.sha256 });
      logger.info(
        { ipoId: ipo.id, zipUrl: candidate.url, member: o.member, part: o.position, bytes: o.bytes, action: o.action, reason: o.reason },
        'Zip member handled'
      );
      if (o.suppliesType && o.documentId) {
        let supplied = this.zipSuppliedByIpo.get(ipo.id);
        if (!supplied) this.zipSuppliedByIpo.set(ipo.id, (supplied = new Map()));
        if (!supplied.has(o.suppliesType)) supplied.set(o.suppliesType, { documentId: o.documentId, zipUrl: candidate.url });
      }
    }
  }

  /**
   * Rungs 3 and 4 of the decision tree, plus the verifier (G1/G2/G4).
   *
   * Order is the matrix's: SEBI, then the issuer's own host, then Chittorgarh as
   * a link verifier only. Every rung appends to `rungs` even when it does
   * nothing, with the reason — that record is what lets BLOCKED_ALL mean "all
   * four were consulted" rather than "we stopped early".
   */
  private async escalateBeyondExchanges(
    ipo: DiscoveryIpo,
    docType: DocumentType,
    attempts: FetchAttempt[],
    rungs: string[],
    triedUrls: Set<string>,
    seenBySha: Map<string, { documentId: string; docType: DocumentType }>
  ): Promise<RungOutcome | null> {
    // H-2: 'a rung could not answer' is tracked separately from 'a rung
    // answered and this filing is not there'. Any failure makes the whole
    // escalation `failed`, which is what puts the row in BLOCKED_ALL with its
    // retry ladder instead of the silent, un-retried NOT_YET_FILED.
    let anyRungFailed = false;
    // The answer a later `absent` would be built from. Null at the end means no
    // rung could be consulted at all: nothing was learned, so the exchanges'
    // verdict stands unchanged. That is deliberately NOT `absent` - the absent
    // arm is a claim, and a claim needs the response that supports it.
    let lastAnswer: AnsweredResponse | null = null;

    // ---- Rung 3: SEBI ----------------------------------------------------
    const listingUrl = sebiListingUrlFor(docType);
    if (!listingUrl) {
      rungs.push('SEBI:skipped:not_served_by_sebi');
    } else {
      const sebi = await this.trySebi(ipo, docType, listingUrl, attempts, rungs, triedUrls, seenBySha);
      if (isRungFound(sebi)) return sebi;
      if (sebi.kind === 'failed') anyRungFailed = true;
      else lastAnswer = sebi.evidence;
    }

    // ---- Rung 4: the issuer's investor page -------------------------------
    const companyUrl =
      normalizeCompanyUrl(ipo.companyWebsite) ?? this.companyUrlByIpo.get(ipo.id) ?? null;
    if (!companyUrl) {
      rungs.push('COMPANY:skipped:no_company_url');
    } else {
      const company = await this.tryCompanyHost(ipo, docType, companyUrl, attempts, rungs, triedUrls, seenBySha);
      if (isRungFound(company)) return company;
      if (company.kind === 'failed') anyRungFailed = true;
      else lastAnswer = company.evidence;
    }

    // ---- Verifier: Chittorgarh (links only, never a source) ---------------
    //
    // r5 (3): the host is re-validated HERE, on the READ, not only in
    // `recordDocumentSourceHints` on the write. The column is reachable by a
    // backfill, an admin edit or any future scraper, and this rung fetches
    // whatever it finds there.
    if (!isVerifierUrl(ipo.verifierUrl)) {
      rungs.push(
        ipo.verifierUrl ? 'VERIFIER:skipped:invalid_verifier_url' : 'VERIFIER:skipped:no_verifier_url'
      );
    } else {
      const verifier = await this.tryVerifier(ipo, docType, attempts, rungs, triedUrls, seenBySha);
      if (isRungFound(verifier)) return verifier;
      if (verifier.kind === 'failed') anyRungFailed = true;
      else lastAnswer = verifier.evidence;
    }

    if (anyRungFailed) return failed('an escalation rung could not answer');
    return lastAnswer ? absent(lastAnswer) : null;
  }

  /**
   * Spend one escalation GET from this IPO's per-cycle budget (M-d).
   * Returns false when the budget is exhausted; the caller records the reason.
   */
  private spendEscalationGet(ipoId: string): boolean {
    const budget = this.deps.escalationBudget ?? ESCALATION_GET_BUDGET_PER_IPO;
    const spent = this.escalationGets.get(ipoId) ?? 0;
    if (spent >= budget) return false;
    this.escalationGets.set(ipoId, spent + 1);
    return true;
  }

  /** Rung 3. Listing (cached per cycle) to row match to detail page to PDF. */
  private async trySebi(
    ipo: DiscoveryIpo,
    docType: DocumentType,
    listingUrl: string,
    attempts: FetchAttempt[],
    rungs: string[],
    triedUrls: Set<string>,
    seenBySha: Map<string, { documentId: string; docType: DocumentType }>
  ): Promise<RungOutcome> {
    // W-27: keyed by listing URL + company, not the listing URL alone — see
    // the field's doc comment. A miss for one company's search/paging walk
    // must not poison the cache entry another company would otherwise get a
    // fresh walk for.
    const cacheKey = `${listingUrl}::${compactCompanyNameKey(ipo.companyName)}`;
    // H-3: the page-1 GET is the SAME request for every company, so a hard
    // failure of it is company-INDEPENDENT and is cached under the bare listing
    // URL. Keying the failure by company too (as the first W-27 draft did) turned
    // one 503 back into one request per IPO — the exact waste H-3 exists to stop —
    // while the per-company key stays correct for a SUCCESSFUL walk, whose result
    // does depend on that company's own search/paging.
    const cached = this.sebiListings.get(listingUrl) ?? this.sebiListings.get(cacheKey);
    // A cached FAILURE is reported as a failure, for every IPO in the cycle: the
    // later IPOs now say what actually happened instead of claiming a not_listed
    // about a request that was never made.
    if (cached === 'failed') {
      rungs.push('SEBI:failed:cached_http_error');
      return failed('cached SEBI listing http error');
    }

    let rows: SebiListingRow[];
    let row: SebiListingRow | null;
    let listingEvidence: AnsweredResponse | null;

    if (cached) {
      rungs.push('SEBI:cached');
      // B7: an attempt marker, so the ledger can tell a walk answered from this
      // cycle's memo from a run that had nothing to fetch (D5).
      attempts.push({ source: 'SEBI', http: 200, ms: 0, outcome: 'reused:listing_cached', url: listingUrl });
      rows = cached.rows;
      row = cached.matched;
      listingEvidence = cached.evidence;
    } else {
      let lastEvidence: AnsweredResponse | null = null;
      let budgetExhausted = false;
      let reusedCount = 0;
      const sebiFetch: SebiFetcher = async (url, init) => {
        const requestKey = `${init.method} ${url} ${init.body ?? ''}`;
        const reused = this.sebiResponses.get(requestKey);
        if (reused) {
          // No network and no escalation GET: the identical request already
          // answered this cycle. Its 200 still backs this IPO's evidence.
          lastEvidence = reused.answered;
          reusedCount += 1;
          attempts.push({ source: 'SEBI', http: 200, ms: 0, outcome: `reused:listing_rows:${init.method}`, url });
          return { status: 200, body: reused.body };
        }
        if (!this.spendEscalationGet(ipo.id)) {
          budgetExhausted = true;
          return { status: 0, body: '' };
        }
        const started = Date.now();
        const res = await this.request(
          url,
          { ...SEBI_HEADERS, ...init.headers },
          ipo.id,
          FETCH_TIMEOUT_MS,
          init.method === 'POST' ? { method: 'POST', body: init.body ?? '' } : undefined
        );
        attempts.push({
          source: 'SEBI',
          http: res.status,
          ms: Date.now() - started,
          outcome: res.status === 200 ? `listing_rows:${init.method}` : 'http_error',
          url,
        });
        const answered = answeredFrom(res, url);
        if (answered) lastEvidence = answered;
        const body = res.body.toString('utf8');
        // B7: only a real listing is shared with later IPOs. A dead session or a
        // rejected form answers 200 with SEBI's homepage (no table); memoising
        // that spread one IPO's failure to every IPO after it as not_listed. A
        // page-1 GET must also carry the search form, or nobody can search off it.
        // A zero-result page (form + "No record(s) available.") is a real, shareable answer too.
        const isListing =
          (isSebiListingPage(body) || isSebiNoRecordsPage(body)) &&
          (init.method !== 'GET' || extractSebiSearchForm(body) !== null);
        if (res.status === 200 && answered && isListing) this.sebiResponses.set(requestKey, { body, answered });
        return { status: res.status, body };
      };

      const result = await fetchSebiListingRows(docType, {
        companyName: ipo.companyName,
        fetchImpl: sebiFetch,
        maxPages: SEBI_MAX_SEARCH_PAGES,
      });
      rungs.push(...result.rungs);
      if (reusedCount > 0) rungs.push(`SEBI:reused:${reusedCount}`);
      rows = result.rows;
      row = result.matched;
      listingEvidence = lastEvidence;

      if (result.aborted) {
        // W-72: the walk STOPPED because one of its steps failed, so it never
        // finished looking for this company. Its empty `matched` is the absence
        // of a completed search, not the absence of a filing — minting
        // `SEBI:not_listed` here (as it did) is exactly the H-2 lie, one rung
        // deeper. The budget check comes first: a walk cut short by our OWN cap
        // is a budget failure, not SEBI's.
        if (budgetExhausted) {
          rungs.push('SEBI:failed:budget');
          return failed('escalation budget exhausted mid-SEBI walk');
        }
        // A transport error or a 5xx is the SERVER, so it is company-
        // independent and cached under the bare listing URL for the cycle
        // (H-3). A 4xx answers THIS company's search POST and is cached only
        // against this company's key.
        const { step, status } = result.aborted;
        if (status === 200) {
          // B7: a 200 that is not a listing means this walk's SEBI session is
          // dead (or its form was rejected). Drop the shared page 1 so the next
          // IPO opens a fresh session instead of searching off the dead one.
          this.sebiResponses.delete(`GET ${listingUrl} `);
        }
        const companyIndependent = status === 0 || status >= 500;
        this.sebiListings.set(companyIndependent ? listingUrl : cacheKey, 'failed');
        rungs.push(`SEBI:failed:${step}`);
        return failed(`SEBI listing walk aborted at ${step} (http ${status})`);
      }

      if (!listingEvidence) {
        // Nothing ever answered 200 — either a hard HTTP failure or the
        // escalation budget ran out before the first successful fetch.
        if (budgetExhausted) {
          rungs.push('SEBI:failed:budget');
          return failed('escalation budget exhausted before any SEBI listing fetch');
        }
        // Keyed by the listing URL alone — see the lookup above. Only page 1
        // can land here (a non-200 page 1 short-circuits `fetchSebiListingRows`
        // before any search or paging runs), and page 1 carries no company.
        this.sebiListings.set(listingUrl, 'failed');
        rungs.push('SEBI:failed:http_error');
        return failed('SEBI listing fetch failed');
      }
      this.sebiListings.set(cacheKey, { rows, matched: row, evidence: listingEvidence });
    }

    if (!row) {
      // The listing ANSWERED (page 1, the search, or a paged fetch) and none
      // of it named this company: real evidence, and the 200 that carries it
      // is what the absent arm is built from.
      rungs.push('SEBI:not_listed');
      return absent(listingEvidence);
    }

    if (!this.spendEscalationGet(ipo.id)) {
      rungs.push('SEBI:failed:budget');
      return failed('escalation budget exhausted before the SEBI detail page');
    }
    const detailStarted = Date.now();
    const detail = await this.request(row.detailUrl, SEBI_HEADERS, ipo.id);
    if (detail.status !== 200) {
      attempts.push({
        source: 'SEBI',
        http: detail.status,
        ms: Date.now() - detailStarted,
        outcome: 'detail_http_error',
        url: row.detailUrl,
      });
      rungs.push('SEBI:failed:detail_http_error');
      return failed('SEBI detail http ' + detail.status);
    }

    const pdfUrl = parseSebiDetailPdfUrl(detail.body.toString('utf8'));
    if (!pdfUrl) {
      attempts.push({
        source: 'SEBI',
        http: 200,
        ms: Date.now() - detailStarted,
        outcome: 'no_pdf_on_detail_page',
        url: row.detailUrl,
      });
      // SEBI listed the filing and its detail page carried no PDF: the page
      // answered, so this is a failure of the SOURCE, not evidence of absence.
      rungs.push('SEBI:failed:no_pdf_on_detail_page');
      return failed('SEBI listed the filing and its detail page carried no PDF');
    }

    if (triedUrls.has(pdfUrl)) {
      // An earlier rung already tried this exact URL and did not return FOUND,
      // so it failed. SEBI naming the same URL is not evidence that the filing
      // does not exist - it is evidence that it does.
      rungs.push('SEBI:failed:already_tried');
      return failed('SEBI names a URL an earlier rung already failed to fetch');
    }
    triedUrls.add(pdfUrl);

    const stored = await this.tryStoreCandidate(
      { type: docType, url: pdfUrl, source: 'SEBI', title: row.title, filingDate: row.filedOn ?? null },
      ipo,
      docType,
      attempts,
      seenBySha
    );
    const refusal = stored ? null : identityRefusalFor(attempts, pdfUrl);
    rungs.push(stored ? 'SEBI:found' : refusal ? `SEBI:refused:${refusal}` : 'SEBI:failed:rejected');
    if (stored) return { kind: 'found', documentId: stored.documentId, bytes: stored.bytes };
    // E1680c: the download worked and the cover's CIN is another company's. The bytes will not
    // change, so this is a settled miss (the detail page's 200 is the evidence), not an outage.
    // Any other refusal or download failure stays a failure: the filing exists, we could not get it.
    const settled = refusal === 'identity_cin_mismatch' ? answeredFrom(detail, row.detailUrl) : null;
    return settled ? absent(settled) : failed('SEBI PDF download or verification failed');
  }

  /**
   * One investor page, fetched at most once per CYCLE (M-d).
   *
   * The rung runs per document type but the pages are per issuer, so the
   * un-cached version fetched the same URL once per due type — four GETs of one
   * investor page in the 2026-08-28 run, and up to 27 for an IPO with nine due
   * types. The cache also means a 404 is learned once.
   */
  private async fetchCompanyPage(
    ipo: DiscoveryIpo,
    pageUrl: string,
    attempts: FetchAttempt[]
  ): Promise<{ status: number; html: string; evidence: AnsweredResponse | null } | 'budget'> {
    const cached = this.companyPages.get(pageUrl);
    if (cached) return cached;
    if (!this.spendEscalationGet(ipo.id)) return 'budget';

    const started = Date.now();
    const res = await this.request(pageUrl, BROWSER_PAGE_HEADERS, ipo.id);
    const page = {
      status: res.status,
      html: res.status === 200 ? res.body.toString('utf8') : '',
      // The page's own proof that it answered, cached with it: a later type
      // reading this cache must be able to build `absent` from the SAME 200
      // that the first type saw, not from the fact that a map has a key.
      evidence: answeredFrom(res, pageUrl),
    };
    this.companyPages.set(pageUrl, page);
    if (res.status !== 200) {
      attempts.push({
        source: 'COMPANY',
        http: res.status,
        ms: Date.now() - started,
        outcome: refusalOutcomeOr(res.status, 'http_error'),
        url: pageUrl,
      });
    }
    return page;
  }

  /** Rung 4. At most three page GETs per issuer per CYCLE (R12 + M-d). */
  private async tryCompanyHost(
    ipo: DiscoveryIpo,
    docType: DocumentType,
    companyUrl: string,
    attempts: FetchAttempt[],
    rungs: string[],
    triedUrls: Set<string>,
    seenBySha: Map<string, { documentId: string; docType: DocumentType }>
  ): Promise<RungOutcome> {
    let anyPageFailed = false;
    let answer: AnsweredResponse | null = null;
    for (const pageUrl of companyInvestorUrls(companyUrl)) {
      const started = Date.now();
      const page = await this.fetchCompanyPage(ipo, pageUrl, attempts);
      if (page === 'budget') {
        // r5, Class 1: the remaining pages were never requested. Whatever the
        // pages we DID read said, we do not know what the unread ones carry, so
        // this rung cannot conclude the filing is absent.
        rungs.push('COMPANY:failed:budget');
        return failed('escalation budget exhausted before an investor page');
      }
      if (page.status !== 200) {
        // r5 (6): only a MISSING path is evidence. Most issuers simply do not
        // have `/investor-relations`, so 404/410 is normal and says the page is
        // not there. Everything else — 403, 429, 5xx, a transport failure — is
        // the server declining to tell us anything, which is not evidence of
        // anything either way.
        if (page.status !== 404 && page.status !== 410) anyPageFailed = true;
        continue;
      }
      if (page.evidence) answer = page.evidence;

      const links = parseCompanyHostLinks(page.html, pageUrl).filter(
        (l) =>
          l.docType === docType &&
          !triedUrls.has(l.url) &&
          // MIN-6: never store a filing a third party happens to host. An
          // investor page routinely links documents parked on a CDN or a
          // merchant bank; the owner's rule is issuer-or-exchange only, and it
          // applies on THIS rung too.
          isStorableFromCompanyPage(l.url, companyUrl, this.registrarHosts)
      );
      attempts.push({
        source: 'COMPANY',
        http: 200,
        ms: Date.now() - started,
        outcome: `links:${links.length}`,
        url: pageUrl,
      });

      for (const link of links) {
        triedUrls.add(link.url);
        const stored = await this.tryStoreCandidate(
          { type: docType, url: link.url, source: 'COMPANY', title: link.text },
          ipo,
          docType,
          attempts,
          seenBySha
        );
        if (stored) {
          rungs.push('COMPANY:found');
          return { kind: 'found', documentId: stored.documentId, bytes: stored.bytes };
        }
        const refusal = identityRefusalFor(attempts, link.url);
        if (refusal) rungs.push(`COMPANY:refused:${refusal}`);
        // E1680c: a CIN refusal is final for this link (the bytes will not change): a settled miss.
        if (refusal === 'identity_cin_mismatch') continue;
        // The page linked this filing and the download failed: it exists.
        anyPageFailed = true;
      }
    }
    // H-2: three outcomes, three labels, because they are three different
    // facts and only two of them are failures:
    //   a link we could not download        -> failed  (the filing exists)
    //   no investor page answered at all    -> failed  (we learned nothing)
    //   a page answered and does not carry it -> absent (real evidence)
    if (anyPageFailed) {
      rungs.push('COMPANY:failed:no_usable_link');
      return failed('an investor page failed, or a linked filing would not download');
    }
    if (!answer) {
      rungs.push('COMPANY:failed:no_page');
      return failed('no investor page answered');
    }
    rungs.push('COMPANY:no_link');
    return absent(answer);
  }

  /**
   * OD-375: the last resort for a final offer document. The page's own copy is stored so it can be read, but
   * it never counts as found: the type stays open and an official copy is still searched for.
   */
  private async tryThirdPartyCopy(
    ipo: DiscoveryIpo,
    docType: DocumentType,
    html: string,
    pageUrl: string,
    attempts: FetchAttempt[],
    rungs: string[],
    triedUrls: Set<string>,
    seenBySha: Map<string, { documentId: string; docType: DocumentType }>
  ): Promise<void> {
    if (docType !== 'RHP' && docType !== 'PROSPECTUS') return;
    const links = extractThirdPartyCopyLinks(html, pageUrl).filter((l) => l.docType === docType && !triedUrls.has(l.url));
    if (links.length === 0) return;
    const held = new Set((await this.deps.documents.findByIPO?.(ipo.id))?.filter((d) => d.sha256).map((d) => d.url) ?? []);
    for (const link of links) {
      triedUrls.add(link.url);
      if (held.has(link.url)) {
        rungs.push('VERIFIER:third_party_copy_held');
        return;
      }
      const stored = await this.tryStoreCandidate(
        { type: docType, url: link.url, source: 'UNKNOWN', title: docType === 'RHP' ? 'Red Herring Prospectus' : 'Prospectus' },
        ipo,
        docType,
        attempts,
        seenBySha,
        false,
        true,
        true
      );
      if (stored) {
        rungs.push('VERIFIER:third_party_copy_stored');
        return;
      }
    }
    rungs.push('VERIFIER:third_party_copy_refused');
  }

  /**
   * The verifier. Reads the links Chittorgarh displays and follows one ONLY when
   * it points at an exchange or SEBI and we have not tried that exact URL. A
   * document is never stored from Chittorgarh's own host (owner rule) — that
   * filter lives in `extractVerifierLinks`, so no code here has to remember it.
   */
  private async tryVerifier(
    ipo: DiscoveryIpo,
    docType: DocumentType,
    attempts: FetchAttempt[],
    rungs: string[],
    triedUrls: Set<string>,
    seenBySha: Map<string, { documentId: string; docType: DocumentType }>
  ): Promise<RungOutcome> {
    const verifierUrl = ipo.verifierUrl as string;
    // Defence in depth: the caller filters on `isVerifierUrl` too. This rung is
    // the one that puts a stored URL on the wire, so it re-checks at the point
    // of use rather than trusting a guard three frames up.
    if (!isVerifierUrl(verifierUrl)) {
      rungs.push('VERIFIER:skipped:invalid_verifier_url');
      return failed('verifier_url is not an https chittorgarh.com URL');
    }

    // r5 (2): the page is per IPO but this rung runs per DOCUMENT TYPE, so the
    // un-cached version spent one escalation GET per due type on one URL — the
    // same defect M-d fixed for the company rung, left standing on this one.
    let page = this.verifierPages.get(verifierUrl);
    if (!page) {
      if (!this.spendEscalationGet(ipo.id)) {
        // r5, Class 1: the verifier page was never fetched.
        rungs.push('VERIFIER:failed:budget');
        return failed('escalation budget exhausted before the verifier page');
      }
      const started = Date.now();
      const res = await this.request(verifierUrl, BROWSER_PAGE_HEADERS, ipo.id);
      page = {
        status: res.status,
        html: res.status === 200 ? res.body.toString('utf8') : '',
        evidence: answeredFrom(res, verifierUrl),
      };
      this.verifierPages.set(verifierUrl, page);
      if (res.status !== 200) {
        attempts.push({
          source: 'VERIFIER',
          http: res.status,
          ms: Date.now() - started,
          outcome: refusalOutcomeOr(res.status, 'http_error'),
          url: verifierUrl,
        });
      }
    }
    if (page.status !== 200 || !page.evidence) {
      rungs.push('VERIFIER:failed:http_error');
      return failed('verifier page http ' + page.status);
    }
    const answer = page.evidence;

    const links = extractVerifierLinks(page.html, verifierUrl, triedUrls, this.registrarHosts).filter(
      (l) => l.docType === docType
    );
    attempts.push({
      source: 'VERIFIER',
      http: 200,
      ms: 0,
      outcome: `untried_exchange_links:${links.length}`,
      url: verifierUrl,
    });

    let anyLinkFailed = false;
    let cinRefused = false;
    let coverRefused = false;
    for (const link of links) {
      triedUrls.add(link.url);
      const source = sourceOfDocumentUrl(link.url);
      const stored = await this.tryStoreCandidate(
        { type: docType, url: link.url, source, title: link.text },
        ipo,
        docType,
        attempts,
        seenBySha,
        true,
        false,
        false,
        link.typedByPageField
      );
      if (stored) {
        rungs.push('VERIFIER:found_via_corrected_link');
        return { kind: 'found', documentId: stored.documentId, bytes: stored.bytes };
      }
      // E1680b: the download worked and the cover's CIN is another company's. That answer is
      // final for this link (the bytes will not change), so it is a settled miss, not an outage:
      // counting it as a failed link kept the row in BLOCKED_ALL with its retry ladder and a P2 page.
      if (identityRefusalFor(attempts, link.url) === 'identity_cin_mismatch') {
        cinRefused = true;
        continue;
      }
      // Same for a page-data link whose cover does not say the type: the bytes are final, not an outage.
      if (attempts.some((a) => a.url === link.url && a.outcome === PAGE_DATA_COVER_REFUSAL)) {
        coverRefused = true;
        continue;
      }
      // The verifier pointed at an exchange URL and that download failed. The
      // filing exists; we could not fetch it.
      anyLinkFailed = true;
    }
    await this.tryThirdPartyCopy(ipo, docType, page.html, verifierUrl, attempts, rungs, triedUrls, seenBySha);
    rungs.push(
      anyLinkFailed
        ? 'VERIFIER:failed:corrected_link_failed'
        : cinRefused
          ? 'VERIFIER:refused:identity_cin_mismatch'
          : coverRefused
            ? 'VERIFIER:refused:page_data_cover_title'
            : 'VERIFIER:no_new_link'
    );
    return anyLinkFailed
      ? failed('the verifier pointed at an exchange URL that would not download')
      : absent(answer);
  }

  /**
   * Run one cycle for one IPO.
   *
   * The order here is the whole point: the PLAN is computed before any network
   * dependency is touched, so `skipIpo` short-circuits with zero requests.
   *
   * W-124 round 2 (MAJOR-2): `ipo.precomputedPlan` — when set — is trusted
   * instead of recomputing `planIpoCycle`, so a LISTED candidate the cycle
   * already planned during enrichment is not planned a second time. The
   * caller (`document-cycle.ts`) only sets it when `existingRows` matches what
   * the precomputed plan saw (no demotion happened in between).
   */
  /**
   * Rotation-stall guard (listed-rotation-stall-null-fetch-state).
   *
   * `document-cycle.ts`'s LISTED-tier ordering sorts by
   * `MAX(document_fetch_state.last_attempt_at)` (NULLS FIRST): an IPO with
   * ZERO fetch-state rows sorts first forever, every cycle, because nothing
   * ever writes it a row. Two ways `runIpo` used to leave with no row
   * written at all: (a) `plan.skipIpo` true on an IPO that has never been
   * touched (no `existingRows`, so there is no bookkeeping row of ANY kind
   * to prove a cycle even looked at it), and (b) an exception thrown by the
   * network/discovery section AFTER the plan was computed but BEFORE the
   * per-`due`-type loop reached `ensureRow` — swallowed by the caller's
   * non-fatal catch (`runCycle` here, and `document-cycle.ts`'s
   * `processCandidate`), leaving the IPO exactly as untouched as before the
   * cycle ran. Either way the IPO re-sorts to the front next cycle and the
   * same failure (or the same "nothing due" plan) repeats forever, starving
   * every LISTED row behind it.
   *
   * The fix is not to fabricate a real fetch attempt — it is to guarantee
   * SOME `document_fetch_state` row for this IPO gets `last_attempt_at`
   * bumped to `now`, so the SQL order and `enrichListedCandidates`'s
   * `lastActivityAt` both see this IPO as "visited this cycle" and it sorts
   * to the back next time. `attempts`/`state` are left untouched — this is a
   * rotation stamp, not a fetch outcome, so it must never be mistaken by the
   * retry ladder (`hasBeenAttempted`, `next_retry_at`) for a real attempt.
   * Non-fatal by construction: a failure to even stamp the rotation marker
   * must never mask or replace the original error/log.
   */
  private async stampRotationTouch(ipo: DiscoveryIpo, plan: CyclePlan | null): Promise<void> {
    const docType =
      plan?.due[0] ?? dueDocTypesForStage(ipo.stage)[0] ?? DOCUMENT_TYPES[0];
    try {
      const row = await this.deps.store.ensureRow(ipo.id, docType);
      await this.deps.store.update(row.id, { lastAttemptAt: this.now() });
    } catch (error) {
      logger.warn(
        { ipoId: ipo.id, docType, error: error instanceof Error ? error.message : String(error) },
        'Rotation-stamp write failed (non-fatal) — IPO may re-sort to the front next cycle'
      );
    }
  }

  /**
   * Item 22 round 3: seed `zipSuppliedByIpo` with the zip-member rows this IPO
   * already holds (stored by an earlier run or by `expandStoredZip`), so a
   * type a stored member supplies is closed by the same rules as one supplied
   * in this run. Non-fatal: without it the type's own chain runs as before.
   */
  private async loadStoredZipMembers(ipoId: string): Promise<void> {
    if (!this.deps.documents.findZipMemberDocuments) return;
    let rows: { id: string; type: string; url: string }[];
    try {
      rows = await this.deps.documents.findZipMemberDocuments(ipoId);
    } catch (error) {
      logger.warn(
        { ipoId, cause: error instanceof Error ? error.message : String(error) },
        'Could not read stored zip-member documents (non-fatal) — zip-supplied types fall back to their own chain'
      );
      return;
    }
    for (const r of rows) {
      if (!(DOCUMENT_TYPES as readonly string[]).includes(r.type)) continue;
      let supplied = this.zipSuppliedByIpo.get(ipoId);
      if (!supplied) this.zipSuppliedByIpo.set(ipoId, (supplied = new Map()));
      const type = r.type as DocumentType;
      if (!supplied.has(type)) supplied.set(type, { documentId: r.id, zipUrl: r.url.split('#')[0] });
    }
  }

  /**
   * Item 22 round 3 (OD-36, F-154): expand ONE zip stored before members were
   * kept. The single implementation behind the data-slot expansion pass
   * (document-cycle.ts) and `scripts/repair-zip-member-documents.ts`.
   *
   * - Fetched through `fetchAndVerify`, i.e. this runner's `request()` (OD-37
   *   resolved-address refusal, the network counter, the NSE ladder) and the
   *   SAME byte rules and cover-page company check every download gets.
   * - Identity: a row with a stored sha256 must match it (the archive the
   *   runner already verified). A row with NO sha256 (stored before W-1) is
   *   accepted only when the cover check PASSED against this IPO's company
   *   name, and its sha256 is then backfilled.
   * - Members go through `storeZipMemberDocuments` (the one rule set).
   * - Types are NOT marked FOUND here: the next `runIpo` reads the stored
   *   member rows (`loadStoredZipMembers`) and closes a type only when the
   *   exchanges list no link of their own for it (MAJOR 1).
   * - `checked`: the marker is written (apply only) for every DEFINITE
   *   verdict, refusals included, so a zip is examined once. A transient
   *   TRANSPORT failure (no HTTP 200, a refused address, a timeout) does NOT
   *   leave the zip unmarked forever any more (round 4 Tier A MAJOR: that
   *   made a dead zip re-download on every wake and starve the backlog,
   *   because the selection is ordered by last attempt and a never-marked
   *   row never rotates out). Instead each such failure is counted, once per
   *   DISTINCT data slot (`markZipExpandAttemptFailed`), and after
   *   `ZIP_EXPAND_MAX_ATTEMPTS` distinct-slot failures the zip IS marked
   *   checked, with `zipUnresolvedReason: 'zip_unreachable'` — closed as
   *   unresolved, never silently treated as expanded.
   */
  async expandStoredZip(zip: StoredZip, opts: { apply: boolean; seenBySha?: SeenBySha }): Promise<StoredZipExpansion> {
    const attempts: FetchAttempt[] = [];
    const ipo = { id: zip.ipoId, companyName: zip.companyName, symbol: null, segment: null, stage: 'LISTED' } as DiscoveryIpo;
    const source = (['NSE', 'BSE', 'SEBI', 'COMPANY'].includes(zip.exchange) ? zip.exchange : 'UNKNOWN') as DiscoveredDocument['source'];
    const verdict = await this.fetchAndVerify({ type: zip.type as never, url: zip.url, source, title: zip.title }, ipo, attempts, zip.type, !zip.sha256);
    const http = attempts[attempts.length - 1]?.http ?? 0;
    const done = async (
      result: Omit<StoredZipExpansion, 'zip' | 'attempts' | 'checked'>,
      definite: boolean,
      patch: { sha256?: string | null; partNumber?: number | null; unresolvedReason?: string | null } = {}
    ): Promise<StoredZipExpansion> => {
      let checked = false;
      if (definite && opts.apply && this.deps.documents.markZipMembersChecked) {
        await this.deps.documents.markZipMembersChecked(zip.documentId, {
          unresolvedReason: result.refused ? patch.unresolvedReason ?? 'refused' : null,
          ...patch,
        });
        checked = true;
      }
      logger.info(
        { ipoId: zip.ipoId, documentId: zip.documentId, zipUrl: zip.url, refused: result.refused ?? null, definite, checked },
        'Stored zip examined for its other members (item 22)'
      );
      return { zip, attempts, checked, ...result };
    };

    if (!verdict || isVerifyFailure(verdict)) {
      const reason = verdict && isVerifyFailure(verdict) ? verdict.reason : 'no_response';
      if (http === 200) {
        // A response came back but verifyDownload rejected the bytes
        // deterministically (size, hash, corrupt archive) — re-fetching will
        // not change that, so this is definite on the first attempt.
        return done({ refused: `refetch_rejected:${reason} (http ${http})`, outcomes: [] }, true, { unresolvedReason: `verify_failed:${reason}` });
      }
      // Transport-level failure: 404, timeout, refused address, non-200.
      // Count it once per distinct data slot; only the 3rd distinct-slot
      // failure closes the zip as unresolved.
      let attemptsSoFar = zip.zipExpandAttempts ?? 0;
      if (opts.apply && this.deps.documents.markZipExpandAttemptFailed) {
        const slot = mostRecentDataJobSlotEpochMinute(this.now());
        attemptsSoFar = await this.deps.documents.markZipExpandAttemptFailed(zip.documentId, slot);
      }
      const exhausted = attemptsSoFar >= ZIP_EXPAND_MAX_ATTEMPTS;
      return done(
        { refused: `refetch_rejected:${reason} (http ${http}, attempt ${attemptsSoFar}/${ZIP_EXPAND_MAX_ATTEMPTS})`, outcomes: [] },
        exhausted,
        exhausted ? { unresolvedReason: 'zip_unreachable' } : {}
      );
    }
    if (!verdict.wasZip) return done({ refused: 'not_a_zip_any_more', outcomes: [] }, true, { unresolvedReason: 'not_a_zip_any_more' });
    if (zip.sha256 && verdict.sha256 !== zip.sha256) {
      return done(
        {
          refused: `archive_changed_since_stored (stored ${zip.sha256.slice(0, 8)}, now ${verdict.sha256.slice(0, 8)}) — held, not expanded`,
          outcomes: [],
        },
        true,
        { unresolvedReason: 'archive_changed_since_stored' }
      );
    }
    if (!zip.sha256 && verdict.coverCheck !== 'passed') {
      return done(
        { refused: `no_stored_sha256_and_cover_check_${verdict.coverCheck} — identity unproven, held, not expanded`, outcomes: [] },
        true,
        { unresolvedReason: `cover_check_${verdict.coverCheck}` }
      );
    }

    const seen: SeenBySha = opts.seenBySha ?? new Map();
    seen.set(verdict.sha256, { documentId: zip.documentId, docType: zip.type });
    const outcomes = await storeZipMemberDocuments(
      { documents: this.deps.documents, storeDir: this.deps.storeDir },
      {
        ipoId: zip.ipoId,
        zipUrl: zip.url,
        zipTitle: zip.title,
        exchange: zip.exchange,
        mainType: zip.type,
        members: verdict.otherZipMembers ?? [],
        dryRun: !opts.apply,
      },
      seen
    );
    return done(
      { outcomes, identity: zip.sha256 ? 'sha256_match' : 'cover_check_passed', backfilledSha256: zip.sha256 ? null : verdict.sha256 },
      true,
      { sha256: zip.sha256 ? null : verdict.sha256, partNumber: verdict.zipPosition ?? null }
    );
  }

  async runIpo(ipo: DiscoveryIpo, existingRows: StateRow[]): Promise<IpoRunResult> {
    const now = this.now();
    this.zipSuppliedByIpo.delete(ipo.id);
    await this.loadStoredZipMembers(ipo.id);
    const callsBefore = this.deps.counter.count(ipo.id);
    const attempts: FetchAttempt[] = [];

    const plan =
      ipo.precomputedPlan ??
      planIpoCycle({
        stage: ipo.stage,
        rows: existingRows,
        issue: ipo.issue,
        options: {
          ...this.deps.cycleOptions,
          now,
          bseNumberHeld: ipo.bseIpoNo != null,
          sebiListsFinal: ipo.sebiListsFinal,
        },
      });

    const result: IpoRunResult = {
      ipoId: ipo.id,
      companyName: ipo.companyName,
      stage: ipo.stage,
      skipped: plan.skipIpo,
      skipReason: plan.reason,
      due: plan.due,
      found: [],
      notYetFiled: [],
      notFound: [],
      blocked: [],
      notApplicable: plan.toMarkNotApplicable,
      superseded: plan.toMarkSuperseded,
      leadManagers: [],
      attempts,
      networkCalls: 0,
    };

    // R9: record the impossible types once. No network needed.
    for (const docType of plan.toMarkNotApplicable) {
      const row = await this.deps.store.ensureRow(ipo.id, docType);
      await this.deps.store.update(row.id, { state: 'NOT_APPLICABLE', nextRetryAt: null });
    }

    // F-3: close the hunt for drafts a later filing has replaced. Also no
    // network, and it clears any BLOCKED_ALL that was alerting nightly about a
    // document nobody needs any more.
    for (const docType of plan.toMarkSuperseded) {
      const row = await this.deps.store.ensureRow(ipo.id, docType);
      await this.deps.store.update(row.id, {
        state: 'SUPERSEDED',
        nextRetryAt: null,
        blockedSinceAt: null,
      });
    }

    if (plan.skipIpo) {
      logger.debug({ ipoId: ipo.id, company: ipo.companyName }, plan.reason);
      // Rotation-stall guard: a `skipIpo` plan with NO existing fetch-state
      // history means this IPO has never once been recorded as visited — a
      // withdrawn/postponed issue caught before it ever got a state row is
      // the known case (its `toMarkNotApplicable` is derived from
      // `existingRows`, which is empty). Without a stamp it sorts first
      // forever and this branch repeats every cycle with zero rows written.
      if (existingRows.length === 0) await this.stampRotationTouch(ipo, plan);
      result.networkCalls = this.deps.counter.count(ipo.id) - callsBefore;
      return result;
    }

    // Rotation-stall guard: everything from here on touches the network
    // (BSE/NSE and beyond) BEFORE the `for (const docType of plan.due)` loop
    // below reaches its first `ensureRow` call. A thrown error anywhere in
    // this section — an exchange payload shaped unexpectedly, a symbol
    // lookup throwing instead of returning a graceful `not_on_board` — used
    // to propagate straight to the caller's non-fatal catch
    // (`runCycle`/`document-cycle.ts`'s `processCandidate`), which logs and
    // continues WITHOUT this IPO ever getting a `document_fetch_state` row.
    // With zero rows, the LISTED rotation order (`last_attempt_at` NULLS
    // FIRST) sorts it first again next cycle, so the same failure repeats
    // forever and starves every LISTED row behind it. Stamping a rotation
    // touch on the way out (before rethrowing, so the original error is
    // still logged exactly as before) guarantees this IPO rotates to the
    // back regardless of what actually failed.
    try {
    /**
     * sha256 -> the document row already stored for it THIS run (matrix E7/R2:
     * 'same hash from BSE and NSE = one row, two URLs').
     *
     * Not hypothetical. Verified live 2026-08-28: Skyways' BSE
     * `PriceBandAdvertisementSkyways.pdf` and NSE's `RATIOS_SKYWAYS.zip` are
     * byte-identical (6,585,368 bytes, same sha256) — in India the price-band
     * advertisement IS the document carrying the basis of issue price, and the
     * two exchanges publish it under different labels. Without this index we
     * store the same 6.5 MB twice and create two documents rows for one filing.
     */
    const seenBySha = new Map<string, { documentId: string; docType: DocumentType }>();

    // ONE exchange call set covers EVERY due type (§7.2).
    // EVERY candidate link per type, in source-preference order — not just the
    // first. Matrix F2: 'BSE API up, link present, download fails -> try the NSE
    // archive copy'. Keeping only the first link made that impossible, and the
    // acceptance run caught exactly that: Skyways' BSE RHP download timed out and
    // the NSE RHP zip, already discovered in the same cycle, was never tried.
    const discovered = new Map<DocumentType, DiscoveredDocument[]>();
    const isSme = ipo.segment === 'SME';

    const takeAll = (docs: DiscoveredDocument[]) => {
      for (const doc of docs) {
        const list = discovered.get(doc.type);
        if (list) {
          // Same URL twice is not a second candidate.
          if (!list.some((d) => d.url === doc.url)) list.push(doc);
        } else {
          discovered.set(doc.type, [doc]);
        }
      }
    };

    /** True when every due type now has at least one candidate link. */
    const allDueCovered = () => plan.due.every((t) => (discovered.get(t)?.length ?? 0) > 0);

    // Nothing to FETCH is not the same as nothing to DO. A cycle whose only
    // work is bookkeeping — marking a superseded draft or a not-applicable type
    // — has already done it above, and must not then go and ask an exchange
    // about documents it is not looking for. Caught by the acceptance run: the
    // cycle after an RHP was found still made a BSE call for an IPO with an
    // empty due list.
    //
    // Rotation-stall guard, round 2 (listed-rotation-stamp-on-every-visit): a
    // `skipIpo === false` plan with an EMPTY due list (every currently-due type
    // already closed/not-yet-retryable; the only work this cycle was the
    // `toMarkNotApplicable`/`toMarkSuperseded` bookkeeping above) never reaches
    // the `for (const docType of plan.due)` loop below, so no `last_attempt_at`
    // is ever bumped for this visit — the bookkeeping `update()` calls above set
    // `state`/`nextRetryAt` only, never `lastAttemptAt`. Same symptom as the
    // `skipIpo` branch above: the IPO re-sorts to the front of the LISTED
    // rotation forever. Stamp every visit here too so this exit also ages out.
    if (plan.due.length === 0) {
      await this.stampRotationTouch(ipo, plan);
      result.networkCalls = this.deps.counter.count(ipo.id) - callsBefore;
      return result;
    }

    // Idempotent, like the NSE twin below. Mainboard asks BSE first; an SME issue
    // asks it SECOND (spec "On SME": NSE then BSE), only when NSE left a due type
    // without a link or a download failed. `smeBseExcluded`: the spec's "the absent
    // exchange simply has no payload ... at zero cost" -- an SME issue whose known
    // listing exchanges exclude BSE is never sent to BSE, so a BSE outage cannot
    // turn a NSE-only issue's clean `no_link` into a failure.
    let bseConsulted = false;
    const smeBseExcluded =
      isSme &&
      Array.isArray(ipo.listingExchanges) &&
      ipo.listingExchanges.length > 0 &&
      !ipo.listingExchanges.includes('BSE');
    const ensureBseCandidates = async (): Promise<boolean> => {
      if (bseConsulted || smeBseExcluded) return false;
      bseConsulted = true;
      const bse = await this.fetchBseCore(ipo, attempts);
      if (!bse) return false;
      takeAll(parseBSEDocuments(bse.row));
      if (result.leadManagers.length === 0) {
        const fromBse = parseBseParties(bse.row as never).leadManagers;
        if (fromBse.length > 0) {
          result.leadManagers = fromBse;
          result.leadManagerSource = 'BSE';
        }
      }
      if (ipo.bseIpoNo == null) result.resolvedBseIpoNo = bse.ipoNo;
      if (bse.boardRow?.isFixedPrice) ipo.issue = { ...ipo.issue, isFixedPrice: true };
      return true;
    };

    if (!isSme) await ensureBseCandidates();

    // NSE second for mainboard, FIRST for SME (BSE follows it for SME, below).
    //
    // Idempotent, and callable again LATER in this cycle. The first cut fetched
    // NSE only when BSE had left a due type without a link, which meant that if
    // BSE supplied every link and one of those downloads then failed, the NSE
    // copy was never consulted and the type went BLOCKED_ALL — the F2 rule says
    // to try the other exchange's copy. The download loop below calls this on
    // demand for exactly that case.
    let nseConsulted = false;
    const ensureNseCandidates = async (): Promise<boolean> => {
      if (nseConsulted) return false;
      nseConsulted = true;
      const issueInfo = await this.fetchNseIssueInfo(ipo, attempts);
      if (!issueInfo) return false;
      takeAll(parseNSEDocuments(issueInfo, ipo.symbol ?? ''));
      // F-2: BSE is the preferred source for parties, but "preferred" must not
      // mean "only". When BSE could not answer, NSE's payload is already in
      // memory and lists the same book running lead managers — discarding them
      // because a different source was down is a self-inflicted data loss.
      if (result.leadManagers.length === 0) {
        const fromNse = parseNseLeadManagers(issueInfo);
        if (fromNse.length > 0) {
          result.leadManagers = fromNse;
          result.leadManagerSource = 'NSE';
        }
      }
      return true;
    };

    if (!allDueCovered()) await ensureNseCandidates();
    // #1201: the SME leg the spec names and the code never made.
    if (isSme && !allDueCovered()) await ensureBseCandidates();

    // F3 vs F6, and the distinction is NOT 'did any exchange answer'.
    //
    // The 2026-08-28 re-run made the difference concrete: BSE timed out for
    // Skyways while NSE answered, and every BSE-ONLY type (price-band ad,
    // corrigendum, addendum) was recorded as NOT_YET_FILED — i.e. 'the company
    // has not filed it', which we had no evidence for and which suppresses the
    // retry ladder and the alert. A type may only be called NOT_YET_FILED when
    // EVERY exchange we consulted actually answered; if any consulted exchange
    // failed, the honest state is BLOCKED_ALL.
    const consulted = attempts.filter((a) => a.source === 'BSE' || a.source === 'NSE');
    // `not_on_board` / `no_symbol` are NOT failures: they mean this exchange does
    // not carry this issue at all (F13 — the mainboard board never lists SME).
    // Only a source that was asked and could not answer counts against us.
    const anyExchangeFailed = consulted.some((a) => EXCHANGE_FAILURE_OUTCOMES.includes(a.outcome));
    const exchangesAnswered =
      consulted.some((a) => a.outcome === 'ok' || EXCHANGE_ABSTAIN_OUTCOMES.includes(a.outcome)) &&
      !anyExchangeFailed;

    // B-1: did every exchange APPLICABLE to this IPO actually cover it?
    //
    // `exchangesAnswered` above only asks "did someone answer and nobody fail".
    // That is too weak to settle a type as "not filed yet": a mainboard IPO that
    // has dropped off the BSE board reports `not_on_board` — not a failure, but
    // BSE plainly did not cover it — and NSE answering alone must not be taken
    // as proof that a Prospectus does not exist. Same for an IPO with no NSE
    // symbol. Coverage is complete only when each applicable exchange said 'ok'.
    const bseApplicable = !isSme;
    const bseOk = consulted.some((a) => a.source === 'BSE' && a.outcome === 'ok');
    // OD-60 (abstention): NSE answering `not_carried` for an SME issue that BSE
    // answered `ok` for is an exchange that does not list it, not one that
    // failed to cover it -- it must not veto BSE's coverage (#1201).
    const nseNotCarried = consulted.some((a) => a.source === 'NSE' && a.outcome === 'not_carried');
    const nseApplicable = Boolean(ipo.symbol) && !(isSme && nseNotCarried && bseOk);
    const nseOk = consulted.some((a) => a.source === 'NSE' && a.outcome === 'ok');
    // #632: and at least one exchange must actually have answered for the issue —
    // an SME with no NSE symbol has no applicable exchange, which is no coverage.
    const exchangeCoverageComplete =
      (bseOk || nseOk) && (!bseApplicable || bseOk) && (!nseApplicable || nseOk);

    const foundInLoop = new Set<DocumentType>();
    for (const docType of plan.due) {
      const stateRow = await this.deps.store.ensureRow(ipo.id, docType);
      const prior: StateRow =
        existingRows.find((r) => r.docType === docType) ??
        toStateRow(stateRow);

      const candidates = discovered.get(docType) ?? [];
      // r6 (Class 1, 4th instance): NOT a mutable `outcome`. The two verdicts
      // below are the raw FACTS each stage established; the single
      // `resolveFinalOutcome` call at the end derives the outcome from them.
      // The bug this replaces was a `no_link` assigned here and never
      // overwritten, which the write then read as "the company has not filed it".
      let exchanges: ExchangeVerdict;
      let escalation: EscalationVerdict = null;
      let documentId: string | null = null;
      let bytes: number | undefined;

      // G4: every rung tried for THIS type, in order, with its outcome. A rung
      // that was not applicable is recorded with an explicit reason rather than
      // omitted -- the state may not become BLOCKED_ALL until all four have an
      // entry, so silence is not an acceptable substitute for "we skipped it".
      const rungs: string[] = [];
      const triedUrls = new Set<string>();
      // Item 22: a zip member fetched earlier in this IPO's run already supplied
      // this type. It is FOUND; asking every source again would only record
      // NOT_FOUND for a document we hold (Tier A round 1, MAJOR 2).
      //
      // ONLY when the exchanges list no link of their own for this type (round
      // 2 review, MAJOR 1). A corrigendum inside the RHP zip is the one issued
      // WITH the RHP; the exchange's own corrigendum link can be a later one
      // (OD-33, OD-66). So a listed link is always fetched, and identical bytes
      // are absorbed by the sha256 dedupe, never by skipping the fetch.
      //
      // And only when every consulted exchange ANSWERED: an exchange we could
      // not read may list a newer link we cannot see.
      const fromZip =
        candidates.length === 0 && exchangesAnswered ? this.zipSuppliedByIpo.get(ipo.id)?.get(docType) : undefined;

      if (fromZip) {
        rungs.push('EXCHANGES:found_in_zip');
        exchanges = 'found';
        documentId = fromZip.documentId;
        foundInLoop.add(docType);
      } else if (candidates.length === 0) {
        // Two very different facts, recorded distinctly: the exchanges ANSWERED
        // and had no link (the filing does not exist yet), versus the exchanges
        // could not be reached at all. Collapsing them into one label is the
        // same conflation F3-vs-F6 exists to prevent.
        rungs.push(exchangesAnswered ? 'EXCHANGES:no_link' : 'EXCHANGES:failed');
        // F3 vs F6: only when EVERY consulted exchange answered may the chain
        // even consider saying the filing does not exist yet.
        exchanges = exchangesAnswered ? 'no_link' : 'failed';
      } else if (this.deps.skipDownload) {
        rungs.push('EXCHANGES:found');
        exchanges = 'found';
      } else {
        // Default to failure and let a successful store overwrite it. This
        // initialiser is load-bearing: without it `exchanges` stays undefined
        // when every candidate is rejected, and the resolver's exhaustive match
        // then falls through. `strict: false` does not catch that.
        exchanges = 'failed';

        // A separate flag rather than comparing `exchanges`: assigning a literal
        // narrows its type, so `exchanges !== 'found'` is a compile error in this
        // workspace. The flag says the same thing without fighting it.
        let stored: { documentId: string; bytes: number; storedType: DocumentType } | null = null;
        const attemptCandidates = async (list: DiscoveredDocument[]): Promise<void> => {
          for (const candidate of list) {
            if (triedUrls.has(candidate.url)) continue;
            triedUrls.add(candidate.url);
            const attempt = await this.tryStoreCandidate(
              candidate,
              ipo,
              docType,
              attempts,
              seenBySha
            );
            if (!attempt) continue;
            stored = attempt;
            return;
          }
        };

        await attemptCandidates(candidates);

        // F2 rescue: everything we had failed and NSE has not been asked yet
        // (BSE covered every due type, so the cheap path skipped it).
        if (!stored && !nseConsulted && !isSme) {
          const gained = await ensureNseCandidates();
          if (gained) await attemptCandidates(discovered.get(docType) ?? []);
        }
        // Same rescue for SME, mirrored: NSE was asked first, so the untried
        // exchange is BSE (#1201).
        if (!stored && isSme && !bseConsulted) {
          const gained = await ensureBseCandidates();
          if (gained) await attemptCandidates(discovered.get(docType) ?? []);
        }

        // The exchange answered with an earlier document: this type is not filed there yet, not an outage.
        const onlyEarlier =
          !stored && exchangesAnswered && triedUrls.size > 0 &&
          [...triedUrls].every((u) => this.answeredEarlier.has(`${ipo.id}|${docType}|${u}`));
        if (onlyEarlier) exchanges = 'no_link';
        if (stored) {
          documentId = stored.documentId;
          bytes = stored.bytes;
          exchanges = 'found';
        }
        // W-29: FOUND_AS says the bytes were filed under a DIFFERENT type than
        // the one we asked for. The fetch-kind row still goes to FOUND, which is
        // what stops the state machine re-fetching the same zip forever; the
        // chain line is where a reader learns what actually landed.
        rungs.push(
          stored
            ? stored.storedType === docType
              ? 'EXCHANGES:found'
              : `EXCHANGES:FOUND_AS:${stored.storedType}`
            : onlyEarlier
              ? 'EXCHANGES:no_link'
              : 'EXCHANGES:failed'
        );
      }

      // B-1: may the exchanges' answer SETTLE this type?
      //
      // Only when they can serve it at all (never the DRHP) AND every applicable
      // exchange actually covered this IPO. Otherwise a clean `no_link` is not
      // evidence of anything and the later rungs must still be consulted —
      // which is the whole point of having them.
      //
      // Item 44 / F-229: and only when the type is one the exchanges can settle
      // AT THIS STAGE. A final Prospectus (or BoA ad) past the close is not
      // theirs to settle: the old rule marked it settled, never asked SEBI, and
      // W-28 then escalated the same row to BLOCKED_ALL -- a chain saying "not
      // filed yet" under a state saying "every source failed". The decision is
      // written into the chain line so a reader sees why the rungs ran or not.
      const noLinkDecision = exchangeNoLinkDecision(docType, ipo.stage);
      const settledByExchanges =
        isExchangeServedType(docType) &&
        exchangeCoverageComplete &&
        noLinkDecision !== 'due_after_close';
      if (
        exchanges === 'no_link' &&
        isExchangeServedType(docType) &&
        exchangeCoverageComplete &&
        noLinkDecision !== 'may_settle'
      ) {
        const at = rungs.lastIndexOf('EXCHANGES:no_link');
        if (at >= 0) rungs[at] = `EXCHANGES:no_link[${noLinkDecision}]`;
      }
      const needsEscalation =
        exchanges === 'failed' || (exchanges === 'no_link' && !settledByExchanges);

      // Rungs 3 and 4 (G1/G2). Reached when the exchanges failed, or when they
      // answered but cannot settle this type (a DRHP, or an IPO one of them no
      // longer lists).
      if (needsEscalation && !this.deps.skipDownload) {
        const escalated = await this.escalateBeyondExchanges(
          ipo,
          docType,
          attempts,
          rungs,
          triedUrls,
          seenBySha
        );
        // r6: the chain's verdict is RECORDED, including its `null` — "no rung
        // could be consulted". The old code acted on `found`/`failed` only, so
        // `null` left the earlier `outcome` standing and an unsettled `no_link`
        // was written as NOT_YET_FILED. `resolveFinalOutcome` now decides what
        // each verdict means, `null` included.
        if (escalated && isRungFound(escalated)) {
          documentId = escalated.documentId;
          bytes = escalated.bytes;
          escalation = 'found';
        } else if (escalated) {
          escalation = escalated.kind;
        }
      } else if (needsEscalation) {
        // Downloads are disabled for this run (call-counting / dry mode), so no
        // rung could produce a file. Recorded explicitly rather than left empty:
        // the G4 guard below asserts four entries, and an unrecorded skip would
        // make it fire and mask a genuine BLOCKED_ALL.
        rungs.push('SEBI:skipped:download_disabled');
        rungs.push('COMPANY:skipped:download_disabled');
        rungs.push('VERIFIER:skipped:download_disabled');
      } else {
        // The exchanges settled it (found, or an honest "not filed yet"), so the
        // later rungs are not consulted — and that is recorded, not implied.
        rungs.push('SEBI:skipped:exchanges_settled_it');
        rungs.push('COMPANY:skipped:exchanges_settled_it');
        rungs.push('VERIFIER:skipped:exchanges_settled_it');
      }

      // F-4: this type's chain line, kept as a reference so the per-row filter
      // below can keep THIS one and drop the other types'. Without the identity
      // check, `!a.url` matched every CHAIN entry in the cycle and each row's
      // last_attempt carried the rung chains of every other document type.
      const chainAttempt: FetchAttempt = {
        source: 'CHAIN',
        http: 0,
        ms: 0,
        outcome: `rungs[${docType}]: ${rungs.join(' -> ')}`,
      };
      attempts.push(chainAttempt);

      // r6: ONE derivation, at the end, from the facts each stage established.
      // There is no longer a variable that can carry a stale claim to the write.
      //
      // r7: the G4 short-chain downgrade (all_sources_failed -> chain_incomplete
      // when fewer than four rungs were consulted) is now folded INTO
      // `resolveFinalOutcome` via `rungs.length` — see that function's doc
      // comment. `outcome` is therefore never reassigned after this point.
      const outcome: AttemptOutcome = resolveFinalOutcome(exchanges, settledByExchanges, escalation, rungs.length);

      // G4 guard: BLOCKED_ALL asserts that every rung was consulted. This is
      // now advisory logging only — `resolveFinalOutcome` already refused to
      // return `all_sources_failed` on a short chain -- but a short chain
      // that produced `chain_incomplete` is still a bug in the chain worth
      // paging on, not evidence that the document is unreachable.
      if (outcome === 'chain_incomplete' && rungs.length < MIN_RUNGS_FOR_ALL_SOURCES_FAILED) {
        logger.error(
          { ipoId: ipo.id, docType, rungs },
          'Refusing BLOCKED_ALL: fewer than four rungs were consulted (G4)'
        );
      }

      // W-28: the stage is what decides whether a miss means "not filed yet" or
      // "we could not find it". Without it every dead end read as NOT_YET_FILED.
      const transition = applyOutcome(prior, outcome, now, { stage: ipo.stage });
      // W-28: NOT_FOUND has no `document_fetch_status` enum member yet (the enum
      // change is reported, not made, by this work package), so it persists as
      // WANTED — open, retried next data slot, and no longer claiming the issuer has not
      // filed. `state_intent` below carries the decided state until the enum lands.
      const persistedState = toPersistedState(transition.state);
      let stateIntentAttempt: FetchAttempt | null = null;
      if (persistedState !== transition.state) {
        stateIntentAttempt = {
          source: 'CHAIN',
          http: 0,
          ms: 0,
          outcome: `state_intent[${docType}]: ${transition.state} — ${transition.reason}`,
        };
        attempts.push(stateIntentAttempt);
      }
      // E1688: count this stage's outage visits in the row's own attempt log (no column).
      const priorVisits = priorOutageVisits(stateRow.lastAttempt, ipo.stage, stateRow.state);
      let outageDueAttempt: FetchAttempt | null = null;
      if (outageStaysDue(outcome, priorVisits)) {
        outageDueAttempt = { source: 'CHAIN', http: 0, ms: 0, outcome: outageVisitMarker(ipo.stage, priorVisits + 1) };
        attempts.push(outageDueAttempt);
        logger.warn(
          { ipoId: ipo.id, docType, stage: ipo.stage, visit: priorVisits + 1 },
          '[document-discovery] outage visit left the row due (E1688)'
        );
      }
      // OD-313: a row re-asked because it never got BSE's record stays due until that visit concludes.
      const bseMarker = nextBseUnansweredMarker(stateRow.lastAttempt, attempts, ipo.bseIpoNo != null, outcome);
      const bseDueAttempt: FetchAttempt | null = bseMarker ? { source: 'CHAIN', http: 0, ms: 0, outcome: bseMarker } : null;
      if (bseDueAttempt) attempts.push(bseDueAttempt);
      const patch: DocumentFetchStatePatch = {
        state: persistedState,
        nextRetryAt: transition.nextRetryAt,
        blockedSinceAt: transition.blockedSinceAt,
        attempts: (stateRow.attempts ?? 0) + 1,
        lastAttemptAt: now,
        // Round 2 (OD-56): record the stage this attempt was made at, so a
        // LISTED IPO's row is attempted once after entering LISTED and not
        // every slot. A chain that concluded nothing (`chain_incomplete`)
        // learned nothing, so it does not count as the stage's attempt.
        // E1688: a pure outage (all_sources_failed) is not a concluded read either; it stays due for
        // the next data slots, bounded by OUTAGE_MAX_ATTEMPTS (outageStaysDue).
        ...(outcome !== 'chain_incomplete' && !outageDueAttempt ? { attemptedAtStage: ipo.stage } : {}),
        // Only the attempts that concern THIS document type, plus the shared
        // exchange calls (N8 — storing the whole cycle's log on every row grew
        // with the number of due types and buried the relevant lines).
        //
        // M-3: filtered against `triedUrls`, which every rung adds to, NOT
        // against the exchange `candidates` list. The old filter kept only
        // exchange URLs, so every SEBI / COMPANY / VERIFIER attempt was dropped
        // from the persisted row — deleting the audit trail from precisely the
        // BLOCKED_ALL rows whose whole value is that trail.
        //
        // F-4: CHAIN lines are matched by IDENTITY, not by "has no url" — every
        // type's chain line lacks a url, so the old predicate put all of them on
        // every row.
        lastAttempt: attempts.filter((a) =>
          a.source === 'CHAIN'
            ? a === chainAttempt || a === stateIntentAttempt || a === outageDueAttempt || a === bseDueAttempt
            : !a.url || triedUrls.has(a.url) || !DOC_URL_RE.test(a.url)
        ),
      };
      if (documentId) patch.documentId = documentId;
      await this.deps.store.update(stateRow.id, patch);

      if (transition.state === 'FOUND') {
        result.found.push(docType);
        foundInLoop.add(docType);
      } else if (transition.state === 'NOT_YET_FILED') result.notYetFiled.push(docType);
      else if (transition.state === 'NOT_FOUND') result.notFound.push(docType);
      else if (transition.state === 'NOT_APPLICABLE') result.notApplicable.push(docType);
      else if (transition.state === 'BLOCKED_ALL') result.blocked.push(docType);

      if (transition.alert) {
        logger.error(
          { ipoId: ipo.id, company: ipo.companyName, docType, attempts },
          'Document BLOCKED_ALL — every source failed (P2)'
        );
        // W-28: the owner hears about it once, on entry. Fire-and-forget and a
        // no-op without NOTIFIER_URL/NOTIFIER_KEY, so this can never disturb a
        // scrape run (notifier-integration.md, non-fatal-side-effects.md).
        notifyOwner('P2', `Document unreachable: ${docType}`, {
          body: `${ipo.companyName} (${ipo.stage}): ${transition.reason}`,
          type: 'document-discovery-blocked',
          dedupeKey: `doc-blocked:${ipo.id}:${docType}`,
        });
      }
      if (bytes !== undefined) {
        logger.info({ ipoId: ipo.id, docType, bytes }, 'Document FOUND and stored');
      }
    }

    // Item 22: a type a zip member supplied AFTER its own turn in the loop, or
    // one not due this cycle, is marked FOUND here through the same `found`
    // transition, so the next cycle does not run its chain either.
    //
    // Not for a type the exchanges listed a link for this cycle (nor when an
    // exchange could not be read): that link is fetched in the type's own
    // turn, and when it fails the type stays open so the listed (possibly
    // newer) filing is retried, instead of being closed as FOUND on the older
    // copy the zip held (round 2 review, MAJOR 1).
    for (const [docType, supplied] of this.zipSuppliedByIpo.get(ipo.id) ?? []) {
      if (foundInLoop.has(docType)) continue;
      if (!exchangesAnswered || (discovered.get(docType) ?? []).length > 0) continue;
      if (await markTypeFoundFromZip(this.deps.store, ipo.id, docType, supplied.documentId, supplied.zipUrl, now)) {
        result.found.push(docType);
        for (const list of [result.notYetFiled, result.notFound, result.notApplicable, result.blocked]) {
          const at = list.indexOf(docType);
          if (at >= 0) list.splice(at, 1);
        }
      }
    }
    this.zipSuppliedByIpo.delete(ipo.id);

    const learned = this.companyUrlByIpo.get(ipo.id);
    if (learned && !ipo.companyWebsite) {
      result.learnedCompanyWebsite = learned;
      const evidence = this.companyUrlEvidenceByIpo.get(ipo.id);
      if (evidence) result.learnedCompanyWebsiteEvidence = evidence;
      const coverType = this.companyUrlDocTypeByIpo.get(ipo.id);
      if (coverType) result.learnedCompanyWebsiteDocType = coverType;
    }

    result.networkCalls = this.deps.counter.count(ipo.id) - callsBefore;
    return result;
    } catch (error) {
      await this.stampRotationTouch(ipo, plan);
      throw error;
    }
  }

  /** Run a whole cycle. Never throws for one IPO's sake. */
  async runCycle(ipos: DiscoveryIpo[]): Promise<IpoRunResult[]> {
    const results: IpoRunResult[] = [];
    for (const ipo of ipos) {
      try {
        const rows = (await this.deps.store.listForIpo(ipo.id)).map(toStateRow);
        results.push(await this.runIpo(ipo, rows));
      } catch (error) {
        // One IPO's failure must not abort the cycle (non-fatal-side-effects.md).
        logger.error(
          { ipoId: ipo.id, company: ipo.companyName, error: error instanceof Error ? error.message : String(error) },
          'Document discovery failed for one IPO (non-fatal) — continuing'
        );
      }
    }
    return results;
  }
}

/** Persisted row -> the pure shape the state machine reasons over. */
export function toStateRow(row: DocumentFetchStateRow): StateRow {
  return {
    docType: row.docType as DocumentType,
    state: row.state,
    attempts: row.attempts,
    nextRetryAt: row.nextRetryAt,
    blockedSinceAt: row.blockedSinceAt,
    filingDate: row.filingDate,
    extractorVersion: row.extractorVersion,
    lastAttemptAt: row.lastAttemptAt,
    attemptedAtStage: row.attemptedAtStage ?? null,
    lastChainSettledByExchanges: chainSettledByExchanges(row.lastAttempt, row.docType),
    lastChainEscalatedAfterClose: chainEscalatedAfterClose(row.lastAttempt, row.docType),
    lastChainBseUnanswered: chainBseUnanswered(row.lastAttempt),
  };
}

/** PR #1464 fix round 1: the identity refusal recorded for this URL in this run, if any. */
export function identityRefusalFor(attempts: readonly FetchAttempt[], url: string): string | null {
  const hit = [...attempts]
    .reverse()
    .find((a) => a.url === url && /^identity_[a-z_]+ \(/.test(String(a.outcome ?? '')));
  return hit ? String(hit.outcome).split(' ')[0] : null;
}

/**
 * PR #1464 fix round 1 (MINOR 2, OD-65 once per stage): did this row's last chain already escalate
 * a post-close no_link past the exchanges? Read with `attemptedAtStage` by `planIpoCycle`.
 */
export function chainEscalatedAfterClose(
  lastAttempt: readonly { source?: string; outcome?: string }[] | null | undefined,
  docType: string
): boolean {
  if (!Array.isArray(lastAttempt)) return false;
  const chain = lastAttempt.find(
    (a) => a?.source === 'CHAIN' && String(a.outcome ?? '').startsWith(`rungs[${docType}]`)
  );
  const text = String(chain?.outcome ?? '');
  return text.includes('EXCHANGES:no_link[due_after_close]') && /SEBI:(?!skipped)/.test(text);
}

/** Item 44: did this row's last chain line skip the later rungs as settled by the exchanges? */
export function chainSettledByExchanges(
  lastAttempt: readonly { source?: string; outcome?: string }[] | null | undefined,
  docType: string
): boolean {
  if (!Array.isArray(lastAttempt)) return false;
  const chain = lastAttempt.find(
    (a) => a?.source === 'CHAIN' && String(a.outcome ?? '').startsWith(`rungs[${docType}]`)
  );
  return Boolean(chain && String(chain.outcome).includes('SEBI:skipped:exchanges_settled_it'));
}
