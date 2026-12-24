// Mutation-proof self-tests for scripts/lib/document-state-checks.mjs (T-403).
//
// Imports the ACTUAL predicates — not a re-implementation — so weakening or
// deleting a check turns its fixture RED. Each check has a fixture matching the
// failure SHAPE it exists to catch (which MUST fail) and a clean fixture (which
// MUST pass). Run: node --test scripts/tests/document-state-checks.test.mjs

import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';
import {
  checkBlockedAllAge,
  checkBseOnlyWithoutBseNumber,
  checkOutageStampedEarly,
  checkBseNumberNeverAsked,
  checkFoundNotExtracted,
  checkLiveIpoHasStateRows,
  checkListedRotationStall,
  LISTED_ROTATION_WINDOW_DAYS,
  checkExtractFailed,
  checkLeadManagerCount,
  checkDocumentTypeMatchesClassifier,
  classifyDocumentUrlOrTitle,
  DOCUMENT_TYPE_REFINEMENTS,
  checkNotYetFiledAge,
  checkAbsenceWithoutEvidence,
  checkCycleOverrun,
  CYCLE_OVERRUN_MAX_MS,
  answeredRungsIn,
  chainFromLastAttempt,
  EXCHANGE_UNSERVED_DOC_TYPES,
  NOT_YET_FILED_MAX_DAYS,
  countBsePayloadLeadManagers,
  BLOCKED_ALL_MAX_HOURS,
  FOUND_UNREAD_MAX_HOURS,
  checkExtractionStuck,
  EXTRACTION_STUCK_MAX_HOURS,
  MAX_EXTRACTION_ATTEMPTS,
  NEVER_ESCALATES_MIN_RETRIES,
  checkStrandedNotExtractable,
  AUTO_PERSIST_DOC_TYPES_MIRROR,
  checkNseLeadManagerProvenanceHasValue,
  checkBrlmChildRowsHaveColumn,
  parseCheckConstraintValues,
  checkExtractionStatusDeclared,
} from '../lib/document-state-checks.mjs';

const NOW = '2026-08-28T06:00:00Z';
const hoursAgo = (h) => new Date(Date.parse(NOW) - h * 3_600_000).toISOString();

// --- 60: BLOCKED_ALL > 24h --------------------------------------------------

test('60 FAILs a document blocked on every source for over 24h', () => {
  const violation = checkBlockedAllAge(
    { docType: 'RHP', state: 'BLOCKED_ALL', blockedSinceAt: hoursAgo(30), lastAttemptAt: hoursAgo(0.2) },
    NOW
  );
  assert.match(violation, /BLOCKED_ALL for 30\.0h/);
});

test('60b ages from blockedSinceAt, NOT lastAttemptAt', () => {
  // A row retried every 30 min has a fresh last-attempt forever, so measuring
  // from it would mean this check could never fire. That is the mutation.
  const row = { docType: 'RHP', state: 'BLOCKED_ALL', blockedSinceAt: hoursAgo(72), lastAttemptAt: hoursAgo(0.1) };
  assert.ok(checkBlockedAllAge(row, NOW), 'a 3-day outage must fail despite a fresh attempt');
});

test('60c PASSes a fresh block and any non-blocked state', () => {
  assert.equal(
    checkBlockedAllAge({ docType: 'RHP', state: 'BLOCKED_ALL', blockedSinceAt: hoursAgo(2) }, NOW),
    null
  );
  assert.equal(checkBlockedAllAge({ docType: 'RHP', state: 'FOUND' }, NOW), null);
  assert.equal(checkBlockedAllAge({ docType: 'RHP', state: 'NOT_YET_FILED' }, NOW), null);
  assert.equal(BLOCKED_ALL_MAX_HOURS, 24);
});

// --- 61: FOUND but unread > 48h --------------------------------------------

test('61 FAILs a document found over 48h ago and never extracted', () => {
  const violation = checkFoundNotExtracted(
    { docType: 'RHP', state: 'FOUND', lastAttemptAt: hoursAgo(60) },
    NOW,
    true
  );
  assert.match(violation, /FOUND but unread for 60\.0h/);
  assert.equal(FOUND_UNREAD_MAX_HOURS, 48);
});

test('61b is INERT until the extractor is wired (WP C)', () => {
  // While extraction is off, FOUND is terminal by design — firing here would
  // fail every row on day one and train everyone to ignore the check.
  assert.equal(
    checkFoundNotExtracted({ docType: 'RHP', state: 'FOUND', lastAttemptAt: hoursAgo(500) }, NOW, false),
    null
  );
});

test('61c PASSes a recently found document and an already-extracted one', () => {
  assert.equal(
    checkFoundNotExtracted({ docType: 'RHP', state: 'FOUND', lastAttemptAt: hoursAgo(3) }, NOW, true),
    null
  );
  assert.equal(
    checkFoundNotExtracted({ docType: 'RHP', state: 'EXTRACTED', lastAttemptAt: hoursAgo(500) }, NOW, true),
    null
  );
});

// --- 62: a live IPO with no state rows --------------------------------------

test('62 FAILs an OPEN IPO with zero state rows — the job forgot it', () => {
  const violation = checkLiveIpoHasStateRows({
    companyName: 'Skyways Air Services Ltd.',
    status: 'OPEN',
    stateRowCount: 0,
  });
  assert.match(violation, /0 document_fetch_state rows/);
});

test('62b covers UPCOMING and CLOSED too — a DRHP and a Prospectus are due there', () => {
  for (const status of ['UPCOMING', 'CLOSED']) {
    assert.ok(checkLiveIpoHasStateRows({ companyName: 'X', status, stateRowCount: 0 }));
  }
});

test('62c PASSes a live IPO with rows, and ignores LISTED/WITHDRAWN', () => {
  assert.equal(checkLiveIpoHasStateRows({ companyName: 'X', status: 'OPEN', stateRowCount: 6 }), null);
  assert.equal(checkLiveIpoHasStateRows({ companyName: 'X', status: 'LISTED', stateRowCount: 0 }), null);
  assert.equal(checkLiveIpoHasStateRows({ companyName: 'X', status: 'WITHDRAWN', stateRowCount: 0 }), null);
});

// --- 63: EXTRACT_FAILED (WARN) ----------------------------------------------

test('63 WARNs on EXTRACT_FAILED and names the extractor version', () => {
  const violation = checkExtractFailed({ docType: 'RHP', state: 'EXTRACT_FAILED', extractorVersion: 'v3' });
  assert.match(violation, /EXTRACT_FAILED/);
  assert.match(violation, /v3/);
  assert.equal(checkExtractFailed({ docType: 'RHP', state: 'FOUND' }), null);
});

// --- 64: BRLM count vs the BSE payload --------------------------------------

test('64 FAILs when fewer lead managers are stored than BSE lists (the F17 class)', () => {
  // The exact live defect: Skyways' payload lists 3, the old parser stored 2,
  // and nothing compared the two numbers, so it was invisible for as long as it
  // existed. This check is the detection upgrade for that class.
  const violation = checkLeadManagerCount({
    companyName: 'Skyways Air Services Ltd.',
    storedLeadManagerCount: 2,
    bsePayloadLeadManagerCount: 3,
  });
  assert.match(violation, /2 lead manager\(s\) stored but the BSE payload lists 3/);
});

test('64b PASSes an exact match, and does NOT flag storing MORE than BSE lists', () => {
  assert.equal(
    checkLeadManagerCount({ companyName: 'X', storedLeadManagerCount: 3, bsePayloadLeadManagerCount: 3 }),
    null
  );
  // Other sources legitimately add managers BSE omits.
  assert.equal(
    checkLeadManagerCount({ companyName: 'X', storedLeadManagerCount: 4, bsePayloadLeadManagerCount: 3 }),
    null
  );
  // No BSE payload to compare against is not a violation.
  assert.equal(
    checkLeadManagerCount({ companyName: 'X', storedLeadManagerCount: 0, bsePayloadLeadManagerCount: 0 }),
    null
  );
});

test('64c counts the REAL Skyways payload as 3 lead managers', () => {
  // Verbatim from api.bseindia.com GetMkt_ISSUE_BBS_IPO/w?IPO_NO=7903, 2026-08-28.
  const brlm = 'Holani Consultants Private Limited^||||||||ipo@holaniconsultants.co.in|Payal Jain';
  const co =
    'Shannon Advisors Private Limited^||||||||pavan@shannon.co.in' +
    '#Dolat Finserv Private Limited^||||||||skyways.ipo@dolatfinserv.com';
  assert.equal(countBsePayloadLeadManagers(brlm, co), 3);
  assert.equal(countBsePayloadLeadManagers(brlm, ''), 1);
  assert.equal(countBsePayloadLeadManagers('', ''), 0);
});

// --- M6: stored type vs the classifier -------------------------------------

const REFINEMENTS = {
  RHP: ['PROSPECTUS'],
  ADDENDUM: ['CORRIGENDUM', 'PRICE_BAND_AD'],
  BASIS_OF_ALLOTMENT: ['BASIS_OF_ALLOTMENT_AD'],
};
const classify = (url, title) => {
  const text = `${url} ${title}`.toLowerCase();
  if (text.includes('price band')) return 'PRICE_BAND_AD';
  if (text.includes('corrigendum')) return 'CORRIGENDUM';
  if (text.includes('red herring') || text.includes('rhp')) return 'RHP';
  if (text.includes('prospectus')) return 'PROSPECTUS';
  return null;
};

test('65 FAILs a final Prospectus still stored as RHP (the forward-only gap)', () => {
  const violation = checkDocumentTypeMatchesClassifier(
    { url: 'https://x/Prospectus_Skyways.pdf', title: 'Prospectus', type: 'RHP' },
    classify,
    REFINEMENTS
  );
  assert.match(violation, /stored as RHP but classifies as PROSPECTUS/);
});

test('65b FAILs a corrigendum and a price-band ad still stored as ADDENDUM', () => {
  assert.ok(
    checkDocumentTypeMatchesClassifier(
      { url: 'https://x/CorrigendumofRHP.pdf', title: 'Corrigendum', type: 'ADDENDUM' },
      classify,
      REFINEMENTS
    )
  );
  assert.ok(
    checkDocumentTypeMatchesClassifier(
      { url: 'https://x/a.pdf', title: 'Price Band Advertisement', type: 'ADDENDUM' },
      classify,
      REFINEMENTS
    )
  );
});

test('65c PASSes a correctly-typed row', () => {
  assert.equal(
    checkDocumentTypeMatchesClassifier(
      { url: 'https://x/RHP_SKYWAYS.zip', title: 'Red Herring Prospectus', type: 'RHP' },
      classify,
      REFINEMENTS
    ),
    null
  );
});

test('65d does NOT page nightly for an UNRELATED reclassification', () => {
  // That is a source or classifier change for a human, surfaced by the re-type
  // script — not something to page about every night.
  assert.equal(
    checkDocumentTypeMatchesClassifier(
      { url: 'https://x/anchor.zip', title: 'Anchor Allocation Report', type: 'BIDDING_CENTERS' },
      classify,
      REFINEMENTS
    ),
    null
  );
});

test('65e never degrades: PROSPECTUS stored, RHP suggested, is not a FAIL', () => {
  assert.equal(
    checkDocumentTypeMatchesClassifier(
      { url: 'https://x/RHP.pdf', title: 'rhp', type: 'PROSPECTUS' },
      classify,
      REFINEMENTS
    ),
    null
  );
});

// --- M-4: NOT_YET_FILED age --------------------------------------------------

test('66 FAILs a DRHP still NOT_YET_FILED 14+ days after first sight (the B-1 shape)', () => {
  // This is the exact shape T-403's B-1 produced: the SEBI rung could never fire
  // for a DRHP, so it sat NOT_YET_FILED for the life of the IPO and NOTHING
  // would have noticed. That is why this check exists.
  const violation = checkNotYetFiledAge(
    { state: 'NOT_YET_FILED', docType: 'DRHP', companyName: 'Acme Ltd', firstSeenAt: hoursAgo(24 * 20) },
    NOW
  );
  assert.match(violation, /DRHP still NOT_YET_FILED/);
  assert.match(violation, /limit 14d/);
});

test('66b FAILs an RHP still unfiled 2 days past open, and a Prospectus 3 days past close', () => {
  assert.ok(
    checkNotYetFiledAge(
      { state: 'NOT_YET_FILED', docType: 'RHP', companyName: 'A', openDate: hoursAgo(24 * 5) },
      NOW
    )
  );
  assert.ok(
    checkNotYetFiledAge(
      { state: 'NOT_YET_FILED', docType: 'PROSPECTUS', companyName: 'A', closeDate: hoursAgo(24 * 6) },
      NOW
    )
  );
  assert.ok(
    checkNotYetFiledAge(
      { state: 'NOT_YET_FILED', docType: 'ANCHOR_ALLOCATION_REPORT', companyName: 'A', openDate: hoursAgo(24 * 3) },
      NOW
    )
  );
});

test('66c PASSes inside the filing window — NOT_YET_FILED is normal there', () => {
  assert.equal(
    checkNotYetFiledAge(
      { state: 'NOT_YET_FILED', docType: 'RHP', companyName: 'A', openDate: hoursAgo(12) },
      NOW
    ),
    null
  );
  assert.equal(
    checkNotYetFiledAge(
      { state: 'NOT_YET_FILED', docType: 'DRHP', companyName: 'A', firstSeenAt: hoursAgo(24 * 3) },
      NOW
    ),
    null
  );
});

test('66d SKIPS rather than guesses when the governing date is missing', () => {
  // Firing on absent data would train everyone to ignore this check.
  assert.equal(
    checkNotYetFiledAge({ state: 'NOT_YET_FILED', docType: 'RHP', companyName: 'A', openDate: null }, NOW),
    null
  );
  assert.equal(
    checkNotYetFiledAge({ state: 'NOT_YET_FILED', docType: 'PROSPECTUS', companyName: 'A' }, NOW),
    null
  );
});

test('66e ignores states that are not NOT_YET_FILED, and untracked types', () => {
  assert.equal(
    checkNotYetFiledAge({ state: 'FOUND', docType: 'DRHP', companyName: 'A', firstSeenAt: hoursAgo(24 * 99) }, NOW),
    null
  );
  assert.equal(
    checkNotYetFiledAge(
      { state: 'NOT_YET_FILED', docType: 'BIDDING_CENTERS', companyName: 'A', openDate: hoursAgo(24 * 99) },
      NOW
    ),
    null
  );
});

test('66f the thresholds are the filing calendar, and are pinned', () => {
  assert.deepEqual(NOT_YET_FILED_MAX_DAYS, {
    DRHP: 14,
    RHP: 2,
    PROSPECTUS: 3,
    ANCHOR_ALLOCATION_REPORT: 1,
  });
});

// --- 67: m_absence_without_evidence (T-403 r6) -------------------------------
//
// THE SHAPE THIS CATCHES. A row settles NOT_YET_FILED — "the company has not
// filed it" — on a chain in which not one rung ANSWERED. That is what the
// round-5 review found in production shape: for a type the exchanges cannot
// serve, `EXCHANGES:no_link` was carried through an escalation whose every rung
// was skipped, and the row was written as an absence nobody observed. The code
// fix makes it unconstructible; this check makes it visible if it ever returns
// through another door (a backfill, a different writer, a rolled-back deploy).

const CHAIN_NOBODY_ANSWERED =
  'rungs[DRHP]: EXCHANGES:no_link -> SEBI:skipped:not_served_by_sebi -> ' +
  'COMPANY:skipped:no_company_url -> VERIFIER:skipped:no_verifier_url';
const CHAIN_SEBI_ANSWERED =
  'rungs[DRHP]: EXCHANGES:no_link -> SEBI:not_listed -> ' +
  'COMPANY:skipped:no_company_url -> VERIFIER:skipped:no_verifier_url';
const CHAIN_ONLY_FAILURES =
  'rungs[DRHP]: EXCHANGES:no_link -> SEBI:failed:http_error -> ' +
  'COMPANY:failed:no_page -> VERIFIER:failed:budget';

const drhpRow = (chain) => ({
  state: 'NOT_YET_FILED',
  docType: 'DRHP',
  companyName: 'Nowhere Industries Limited',
  chain,
});

test('67 FAILs NOT_YET_FILED whose chain has no answered rung', () => {
  const violation = checkAbsenceWithoutEvidence(drhpRow(CHAIN_NOBODY_ANSWERED));
  assert.ok(violation, 'an absence nobody observed must FAIL');
  assert.match(violation, /DRHP/);
});

test('67a FAILs when every rung was asked and every one of them failed', () => {
  // A failure is not an answer either — that is the r4 rule, checked nightly.
  assert.ok(checkAbsenceWithoutEvidence(drhpRow(CHAIN_ONLY_FAILURES)));
});

test('67b PASSes when a rung actually answered', () => {
  assert.equal(checkAbsenceWithoutEvidence(drhpRow(CHAIN_SEBI_ANSWERED)), null);
});

test('67c ignores non-NOT_YET_FILED states, and scopes by CHAIN SHAPE not doc type', () => {
  assert.equal(
    checkAbsenceWithoutEvidence({ ...drhpRow(CHAIN_NOBODY_ANSWERED), state: 'WANTED' }),
    null
  );
  // r7: the check used to exempt every non-DRHP doc type outright. A
  // CORRIGENDUM whose non-EXCHANGES rungs all skipped/failed is the exact same
  // unobserved-absence shape and must FAIL too.
  const corrigendumViolation = checkAbsenceWithoutEvidence({
    ...drhpRow(CHAIN_NOBODY_ANSWERED),
    docType: 'CORRIGENDUM',
  });
  assert.ok(corrigendumViolation, 'a non-DRHP type with the same unanswered chain must FAIL');
  assert.match(corrigendumViolation, /CORRIGENDUM/);
});

test('67g PASSes when the exchanges settled it and everything else stood down on purpose', () => {
  // Mirrors document-discovery-runner.ts:1708-1710 — once EXCHANGES answers,
  // SEBI/COMPANY/VERIFIER are skipped with this exact label, on purpose, and
  // that is the evidence, not a gap.
  const CHAIN_EXCHANGES_SETTLED_IT =
    'rungs[RHP]: EXCHANGES:no_link -> SEBI:skipped:exchanges_settled_it -> ' +
    'COMPANY:skipped:exchanges_settled_it -> VERIFIER:skipped:exchanges_settled_it';
  assert.equal(
    checkAbsenceWithoutEvidence({
      state: 'NOT_YET_FILED',
      docType: 'RHP',
      companyName: 'Nowhere Industries Limited',
      chain: CHAIN_EXCHANGES_SETTLED_IT,
    }),
    null
  );
});

test('67d SKIPS rather than guesses when no chain was recorded', () => {
  assert.equal(checkAbsenceWithoutEvidence(drhpRow(null)), null);
  assert.equal(checkAbsenceWithoutEvidence({ ...drhpRow(null), lastAttempt: [] }), null);
});

test('67e reads the chain for THIS doc type out of last_attempt', () => {
  const lastAttempt = [
    { source: 'NSE', outcome: 'ok' },
    { source: 'CHAIN', outcome: 'rungs[RHP]: EXCHANGES:no_link -> SEBI:not_listed' },
    { source: 'CHAIN', outcome: CHAIN_NOBODY_ANSWERED },
  ];
  assert.equal(chainFromLastAttempt(lastAttempt, 'DRHP'), CHAIN_NOBODY_ANSWERED);
  assert.equal(chainFromLastAttempt(lastAttempt, 'CORRIGENDUM'), null);
  // Postgres hands jsonb back as a string in some drivers; both shapes work.
  assert.equal(chainFromLastAttempt(JSON.stringify(lastAttempt), 'DRHP'), CHAIN_NOBODY_ANSWERED);
  assert.ok(
    checkAbsenceWithoutEvidence({
      state: 'NOT_YET_FILED',
      docType: 'DRHP',
      companyName: 'X',
      lastAttempt,
    })
  );
});

test('67h answeredRungsIn requires an explicit answered label — an unknown label is NOT an answer', () => {
  // r6's shape counted anything that wasn't `failed*`/`skipped*` as answered —
  // a false-PASS trap: a typo'd or renamed verdict silently started passing.
  // r7 inverts to an allow-list: an unrecognised verdict must NOT count.
  const chainWithUnknownVerdict =
    'rungs[DRHP]: EXCHANGES:no_link -> SEBI:some_new_unlisted_verdict -> ' +
    'COMPANY:skipped:no_company_url -> VERIFIER:skipped:no_verifier_url';
  assert.deepEqual(answeredRungsIn(chainWithUnknownVerdict), []);
  // But every currently-real answered label from the runner IS recognised.
  for (const verdict of ['found', 'not_listed', 'no_link', 'found_via_corrected_link', 'no_new_link', 'refused:identity_cin_mismatch']) {
    const chain = `rungs[DRHP]: SEBI:${verdict}`;
    assert.equal(answeredRungsIn(chain).length, 1, `${verdict} must count as answered`);
  }
});

test('67f the exchange-unserved set mirrors the runner and is pinned', () => {
  // scraper/src/services/document-types.ts: EXCHANGE_SERVED_TYPES is every type
  // EXCEPT the DRHP — the exchanges list an issue once it reaches a board, and
  // the DRHP predates that. The audit runs as plain Node on the box with no TS
  // toolchain, so the constant is mirrored; this pins the mirror.
  assert.deepEqual([...EXCHANGE_UNSERVED_DOC_TYPES], ['DRHP']);
});

// --- listed_rotation_stall: LISTED IPO with documents on file but 0 -------
// document_fetch_state rows, inside the rotation's live window -------------

test('68 FAILs a LISTED IPO inside the live window with documents but 0 fetch-state rows', () => {
  const violation = checkListedRotationStall({
    companyName: 'Madhur Knit Crafts Ltd.',
    slug: 'madhur-knit-crafts',
    status: 'LISTED',
    daysSinceListing: 3,
    stateRowCount: 0,
    documentsRowCount: 4,
  });
  assert.match(violation, /madhur-knit-crafts/);
  assert.match(violation, /listed_rotation_stall/);
});

test('68a PASSes once at least one fetch-state row exists', () => {
  assert.equal(
    checkListedRotationStall({
      companyName: 'Hy-Tech Engineers Ltd.',
      slug: 'hy-tech-engineers',
      status: 'LISTED',
      daysSinceListing: 3,
      stateRowCount: 1,
      documentsRowCount: 4,
    }),
    null
  );
});

test('68b PASSes a LISTED IPO with 0 documents at all (nothing to be stuck on)', () => {
  assert.equal(
    checkListedRotationStall({
      companyName: 'Fresh Listing Ltd.',
      slug: 'fresh-listing',
      status: 'LISTED',
      daysSinceListing: 1,
      stateRowCount: 0,
      documentsRowCount: 0,
    }),
    null
  );
});

test('68c PASSes a LISTED IPO past the rotation window — old history is not a nightly page', () => {
  assert.equal(
    checkListedRotationStall({
      companyName: 'Old Listing Ltd.',
      slug: 'old-listing',
      status: 'LISTED',
      daysSinceListing: LISTED_ROTATION_WINDOW_DAYS + 1,
      stateRowCount: 0,
      documentsRowCount: 4,
    }),
    null
  );
});

test('68d ignores non-LISTED statuses and a missing/unknown listing date', () => {
  assert.equal(
    checkListedRotationStall({ companyName: 'X', status: 'OPEN', stateRowCount: 0, documentsRowCount: 4 }),
    null
  );
  assert.equal(
    checkListedRotationStall({
      companyName: 'X',
      status: 'LISTED',
      daysSinceListing: NaN,
      stateRowCount: 0,
      documentsRowCount: 4,
    }),
    null
  );
});

test('68e the rotation window mirrors the scraper constant and is pinned', () => {
  // scraper/src/services/document-state-machine.ts: LIVE_WINDOW_DAYS_AFTER_LISTING.
  // The audit runs as plain Node with no TS toolchain, so the value is
  // mirrored; this pins the mirror against silent drift.
  assert.equal(LISTED_ROTATION_WINDOW_DAYS, 10);
});

// --- listed_rotation_stall shape 2 (W-136): fetch-state rows EXIST but are --
// stale — the ESDS Software/Priority Jewels staging stall, where the        -
// discovery budget tripped before LISTED every cycle and `last_attempt_at` -
// never advanced, even though rows were present. ---------------------------

test('68f FAILs a LISTED IPO with an incomplete row untouched for >24h', () => {
  const violation = checkListedRotationStall({
    companyName: 'ESDS Software Solution Ltd.',
    slug: 'esds-software-solution',
    status: 'LISTED',
    daysSinceListing: 5,
    stateRowCount: 3,
    documentsRowCount: 2,
    incompleteRowCount: 1,
    hoursSinceLastAttempt: 48,
  });
  assert.match(violation, /esds-software-solution/);
  assert.match(violation, /listed_rotation_stall/);
});

test('68g FAILs a LISTED IPO whose incomplete row has NEVER been attempted (null last_attempt_at)', () => {
  const violation = checkListedRotationStall({
    companyName: 'Priority Jewels Ltd.',
    slug: 'priority-jewels',
    status: 'LISTED',
    daysSinceListing: 2,
    stateRowCount: 2,
    documentsRowCount: 1,
    incompleteRowCount: 2,
    hoursSinceLastAttempt: null,
  });
  assert.match(violation, /priority-jewels/);
  assert.match(violation, /never/);
});

test('68h PASSes a LISTED IPO with an incomplete row touched within the last 24h', () => {
  assert.equal(
    checkListedRotationStall({
      companyName: 'Fresh Rotation Ltd.',
      slug: 'fresh-rotation',
      status: 'LISTED',
      daysSinceListing: 3,
      stateRowCount: 3,
      documentsRowCount: 2,
      incompleteRowCount: 1,
      hoursSinceLastAttempt: 2,
    }),
    null
  );
});

test('68i PASSes a LISTED IPO with fetch-state rows and none incomplete (all FOUND/NOT_APPLICABLE/SUPERSEDED)', () => {
  assert.equal(
    checkListedRotationStall({
      companyName: 'All Complete Ltd.',
      slug: 'all-complete',
      status: 'LISTED',
      daysSinceListing: 3,
      stateRowCount: 5,
      documentsRowCount: 5,
      incompleteRowCount: 0,
      hoursSinceLastAttempt: 500,
    }),
    null
  );
});

// --- fix-round W-136-r2: incomplete_row_count must be DUE-only -------------
// (audit-detection-floor.mjs's SQL FILTER, not this predicate, is what
// excludes a future-backoff row from the count — these fixtures assert the
// predicate's behavior for the two counts the fixed SQL would actually
// produce for each scenario).

test('68j PASSes when the only incomplete row is in a future backoff (SQL now excludes it -> count 0)', () => {
  // Row: state=WANTED, next_retry_at 2 days in the future, last_attempt_at 3
  // days ago. The fixed SQL FILTER excludes this row entirely (not due), so
  // incompleteRowCount arrives as 0 even though hoursSinceLastAttempt is old.
  assert.equal(
    checkListedRotationStall({
      companyName: 'Backoff Ltd.',
      slug: 'backoff-co',
      status: 'LISTED',
      daysSinceListing: 4,
      stateRowCount: 1,
      documentsRowCount: 1,
      incompleteRowCount: 0,
      hoursSinceLastAttempt: 72,
    }),
    null
  );
});

test('68k FAILs when the incomplete row is actually due (next_retry_at in the past, count 1) and stale', () => {
  // Row: state=WANTED, next_retry_at in the past (due), last_attempt_at 3
  // days ago. The SQL FILTER includes this row, so incompleteRowCount is 1.
  const violation = checkListedRotationStall({
    companyName: 'Due Retry Ltd.',
    slug: 'due-retry-co',
    status: 'LISTED',
    daysSinceListing: 4,
    stateRowCount: 1,
    documentsRowCount: 1,
    incompleteRowCount: 1,
    hoursSinceLastAttempt: 72,
  });
  assert.match(violation, /due-retry-co/);
  assert.match(violation, /listed_rotation_stall/);
});

// ---- checkCycleOverrun (cadence D-13 / cycle-overrun RCA) -----------------

test('cycle-overrun: PASS when every cycle is short and non-overlapping', () => {
  const t0 = Date.now();
  const rows = [
    { cycleId: 'c1', createdAt: new Date(t0), durationMs: 60_000 },
    { cycleId: 'c2', createdAt: new Date(t0 + 30 * 60_000), durationMs: 90_000 },
  ];
  assert.equal(checkCycleOverrun(rows), null);
});

test('cycle-overrun: FAILs when one cycle exceeds the 25min ceiling (the observed 1,210-1,278s class)', () => {
  const t0 = Date.now();
  const rows = [{ cycleId: 'c1', createdAt: new Date(t0), durationMs: 27 * 60_000 }];
  const violation = checkCycleOverrun(rows);
  assert.match(violation, /exceeded/);
  assert.match(violation, /c1/);
});

test('cycle-overrun: FAILs when two different cycles overlap in wall-clock time', () => {
  const t0 = Date.now();
  // c1 runs t0..t0+20min; c2 starts at t0+15min (before c1 ends at t0+20min) — overlap.
  const rows = [
    { cycleId: 'c1', createdAt: new Date(t0 + 20 * 60_000), durationMs: 20 * 60_000 },
    { cycleId: 'c2', createdAt: new Date(t0 + 23 * 60_000), durationMs: 8 * 60_000 },
  ];
  const violation = checkCycleOverrun(rows);
  assert.match(violation, /overlapping/);
});

test('cycle-overrun: a single long-running cycle is NOT reported as "overlapping itself"', () => {
  const t0 = Date.now();
  const rows = [{ cycleId: 'c1', createdAt: new Date(t0 + 30 * 60_000), durationMs: 30 * 60_000 }];
  const violation = checkCycleOverrun(rows);
  assert.match(violation, /exceeded/);
  assert.doesNotMatch(violation, /overlapping/);
});

test('cycle-overrun: PASS on no rows (UNVERIFIABLE is the caller\'s job, not this predicate\'s)', () => {
  assert.equal(checkCycleOverrun([]), null);
});

test('CYCLE_OVERRUN_MAX_MS is exactly 25 minutes', () => {
  assert.equal(CYCLE_OVERRUN_MAX_MS, 25 * 60 * 1000);
});

// ---- checkExtractionStuck (round 5, #333 follow-up: MANUAL_REVIEW invisible) ----

const STUCK_BASE = {
  companyName: 'Stuck Filings Ltd.',
  slug: 'stuck-filings-ltd',
  ipoStatus: 'OPEN',
  docType: 'RHP',
};

test('m_extraction_stuck FAILs on MANUAL_REVIEW past 48h', () => {
  const v = checkExtractionStuck({ ...STUCK_BASE, extractionStatus: 'MANUAL_REVIEW', hoursSinceUpdate: 49 });
  assert.notEqual(v, null);
  assert.match(v, /MANUAL_REVIEW/);
  assert.match(v, /stuck-filings-ltd|Stuck Filings/);
});

test('m_extraction_stuck FAILs on document_fetch_state EXTRACT_FAILED past 48h', () => {
  const v = checkExtractionStuck({ ...STUCK_BASE, extractionStatus: 'PENDING', fetchState: 'EXTRACT_FAILED', hoursSinceUpdate: 72 });
  assert.notEqual(v, null);
  assert.match(v, /EXTRACT_FAILED/);
});

test('m_extraction_stuck FAILs on FAILED with a HARD_FAILURE marker past 48h', () => {
  const v = checkExtractionStuck({
    ...STUCK_BASE,
    extractionStatus: 'FAILED',
    extractionError: 'HARD_FAILURE:3:ETIMEDOUT connecting to nseindia.com',
    hoursSinceUpdate: 96,
  });
  assert.notEqual(v, null);
  assert.match(v, /HARD_FAILURE/);
});

test('#959 m_extraction_stuck FAILs a FAILED row with no marker past the floor — parked until a new extractor version', () => {
  const v = checkExtractionStuck({ ...STUCK_BASE, extractionStatus: 'FAILED', extractionError: 'timeout', hoursSinceUpdate: 96 });
  assert.notEqual(v, null);
  assert.match(v, /waits for a new extractor version or a new document, #959/);
});

test('#959 round 1 m_extraction_stuck FAILs an IN_PROGRESS row not written for 48h; PASSes it under the floor', () => {
  const v = checkExtractionStuck({ ...STUCK_BASE, extractionStatus: 'IN_PROGRESS', extractionError: null, hoursSinceUpdate: 72 });
  assert.match(v, /IN_PROGRESS \(interrupted and never resumed or parked, #959\)/);
  assert.equal(checkExtractionStuck({ ...STUCK_BASE, extractionStatus: 'IN_PROGRESS', hoursSinceUpdate: 47 }), null);
});

test('#959 round 3 m_extraction_stuck FAILs a row parked as UNFINISHED_EXHAUSTED at ANY age and ANY type, naming count and cause', () => {
  const parked =
    'UNFINISHED_EXHAUSTED: 3/3 INTERRUPTED: INTERRUPTED:2@1790000000000:stopped @failed-at:extract_filing.py@2026-09-26#bbbbbbbbbbbbbbbb';
  for (const docType of ['RHP', 'ANCHOR_ALLOCATION_REPORT', 'PRICE_BAND_AD']) {
    const v = checkExtractionStuck({ ...STUCK_BASE, docType, documentId: 'doc-9', extractionStatus: 'FAILED', extractionError: parked, retryCount: 3, hoursSinceUpdate: 1 });
    assert.match(v, /unfinished extraction parked \(#959\) count=3\/3 cause=INTERRUPTED/);
    assert.match(v, new RegExp(`doc doc-9 ${docType}`));
  }
});

test('#959 round 3 the parked shape does not fire on an un-parked unfinished row (HARD_FAILURE:1) or on a WITHDRAWN IPO', () => {
  assert.equal(
    checkExtractionStuck({ ...STUCK_BASE, docType: 'ANCHOR_ALLOCATION_REPORT', extractionStatus: 'FAILED', extractionError: 'HARD_FAILURE:1@1:killed', retryCount: 1, hoursSinceUpdate: 1 }),
    null
  );
  assert.equal(
    checkExtractionStuck({ ...STUCK_BASE, ipoStatus: 'WITHDRAWN', extractionStatus: 'FAILED', extractionError: 'UNFINISHED_EXHAUSTED: 2/2 HARD_FAILURE: x', hoursSinceUpdate: 1 }),
    null
  );
});

test('#959 m_extraction_stuck PASSes the same parked FAILED row under the 48h floor', () => {
  const v = checkExtractionStuck({ ...STUCK_BASE, extractionStatus: 'FAILED', extractionError: 'timeout', hoursSinceUpdate: 47 });
  assert.equal(v, null);
});

test('m_extraction_stuck PASSes at 47h — under the 48h floor', () => {
  const v = checkExtractionStuck({ ...STUCK_BASE, extractionStatus: 'MANUAL_REVIEW', hoursSinceUpdate: 47 });
  assert.equal(v, null);
});

test('m_extraction_stuck PASSes exactly at 48h (boundary is exclusive)', () => {
  const v = checkExtractionStuck({ ...STUCK_BASE, extractionStatus: 'MANUAL_REVIEW', hoursSinceUpdate: EXTRACTION_STUCK_MAX_HOURS });
  assert.equal(v, null);
});

test('m_extraction_stuck PASSes on a non-live IPO status (WITHDRAWN) even when MANUAL_REVIEW and old', () => {
  const v = checkExtractionStuck({ ...STUCK_BASE, ipoStatus: 'WITHDRAWN', extractionStatus: 'MANUAL_REVIEW', hoursSinceUpdate: 200 });
  assert.equal(v, null);
});

test('m_extraction_stuck PASSes on a non-required doc type (ADDENDUM) even when MANUAL_REVIEW and old', () => {
  const v = checkExtractionStuck({ ...STUCK_BASE, docType: 'ADDENDUM', extractionStatus: 'MANUAL_REVIEW', hoursSinceUpdate: 200 });
  assert.equal(v, null);
});

test('m_extraction_stuck FAILs on LISTED status too (documents were still due while live)', () => {
  const v = checkExtractionStuck({ ...STUCK_BASE, ipoStatus: 'LISTED', docType: 'DRHP', extractionStatus: 'MANUAL_REVIEW', hoursSinceUpdate: 60 });
  assert.notEqual(v, null);
});

test('m_extraction_stuck PASSes with no hoursSinceUpdate (null/undefined — never updated, defensive)', () => {
  assert.equal(checkExtractionStuck({ ...STUCK_BASE, extractionStatus: 'MANUAL_REVIEW', hoursSinceUpdate: null }), null);
  assert.equal(checkExtractionStuck({ ...STUCK_BASE, extractionStatus: 'MANUAL_REVIEW' }), null);
});

// ---- checkExtractionStuck, 4th shape (T-494, #396: never-escalates) -------
//
// #396's pm2 log shape: `spawnSync nice ETIMEDOUT` thrown 6 consecutive
// cycles, retryCount climbing 6->7, extraction_status FAILED throughout,
// extraction_error NEVER carrying a `HARD_FAILURE:` marker (the pre-3c11ba12
// spawn-error branch never sets `hardFailure`) — so the document can retry
// the identical error forever without ever reaching the 24h hard floor or
// MANUAL_REVIEW (10 attempts).

test('396 FAILs a document retrying the same non-escalating error past the floor', () => {
  const v = checkExtractionStuck({
    ...STUCK_BASE,
    extractionStatus: 'FAILED',
    extractionError: 'spawnSync nice ETIMEDOUT',
    retryCount: 7,
    hoursSinceUpdate: 96,
  });
  assert.notEqual(v, null);
  assert.match(v, /never-escalates/);
  assert.match(v, /retryCount=7/);
});

test('396 PASSes the SAME shape under the 48h floor (not yet stuck long enough)', () => {
  const v = checkExtractionStuck({
    ...STUCK_BASE,
    extractionStatus: 'FAILED',
    extractionError: 'spawnSync nice ETIMEDOUT',
    retryCount: 7,
    hoursSinceUpdate: 3,
  });
  assert.equal(v, null);
});

test('396/#959 below NEVER_ESCALATES_MIN_RETRIES is not never-escalates, but IS the parked-FAILED shape', () => {
  const v = checkExtractionStuck({
    ...STUCK_BASE,
    extractionStatus: 'FAILED',
    extractionError: 'spawnSync nice ETIMEDOUT',
    retryCount: NEVER_ESCALATES_MIN_RETRIES - 1,
    hoursSinceUpdate: 96,
  });
  assert.doesNotMatch(v, /never-escalates/);
  assert.match(v, /#959/);
});

test('396 never-escalates does not claim a row at MAX_EXTRACTION_ATTEMPTS (the retry-ceiling shape reports it instead)', () => {
  const v = checkExtractionStuck({
    ...STUCK_BASE,
    extractionStatus: 'FAILED',
    extractionError: 'spawnSync nice ETIMEDOUT',
    retryCount: MAX_EXTRACTION_ATTEMPTS,
    hoursSinceUpdate: 96,
  });
  assert.notEqual(v, null);
  assert.doesNotMatch(v, /never-escalates/);
  assert.match(v, /at the retry ceiling/);
});

// ---- checkExtractionStuck, 5th shape (#583: the retry ceiling, any age, any type) ----

const CEILING_ROW = {
  companyName: 'National Stock Exchange of India Ltd.',
  ipoId: 'b8c5d769-3ad1-4c6c-b58d-9f37965ee343',
  documentId: '09f303fa-96e5-4d64-8c99-192113a63686',
  ipoStatus: 'LISTED',
  docType: 'ANCHOR_ALLOCATION_REPORT',
};

test('583 FAILs an ANCHOR_ALLOCATION_REPORT at retry_count 10 updated 1h ago, naming ipo, doc, type, kind and cause', () => {
  const v = checkExtractionStuck({
    ...CEILING_ROW,
    extractionStatus: 'MANUAL_REVIEW',
    extractionError:
      'blocked_after_10_attempts kind=transient:sidecar_timeout last=anchor: anchor sidecar timed out after 120000ms @extract_filing.py@2026-09-26',
    retryCount: 10,
    hoursSinceUpdate: 1,
  });
  assert.notEqual(v, null);
  assert.match(v, /b8c5d769-3ad1-4c6c-b58d-9f37965ee343/);
  assert.match(v, /doc 09f303fa-96e5-4d64-8c99-192113a63686 ANCHOR_ALLOCATION_REPORT/);
  assert.match(v, /kind=transient:sidecar_timeout/);
  assert.match(v, /cause=anchor: anchor sidecar timed out after 120000ms/);
});

test('583 FAILs a legacy bare-marker PRICE_BAND_AD block updated 1h ago, saying the cause is unrecorded', () => {
  const v = checkExtractionStuck({
    ...CEILING_ROW,
    docType: 'PRICE_BAND_AD',
    extractionStatus: 'MANUAL_REVIEW',
    extractionError: 'blocked_after_10_attempts@extract_filing.py@2026-09-03',
    retryCount: 10,
    hoursSinceUpdate: 1,
  });
  assert.notEqual(v, null);
  assert.match(v, /PRICE_BAND_AD: at the retry ceiling/);
  assert.match(v, /kind=unrecorded/);
});

test('583 FAILs a FAILED row at retry_count 10 of any type even with no block marker, age 1h', () => {
  const v = checkExtractionStuck({
    ...CEILING_ROW,
    docType: 'PRICE_BAND_AD',
    extractionStatus: 'FAILED',
    extractionError: 'extractor: boom',
    retryCount: 10,
    hoursSinceUpdate: 1,
  });
  assert.notEqual(v, null);
  assert.match(v, /retryCount=10/);
});

test('583 PASSes a PRICE_BAND_AD below the ceiling (retry_count 9, FAILED, 1h) and a non-ceiling MANUAL_REVIEW anchor refusal', () => {
  assert.equal(
    checkExtractionStuck({ ...CEILING_ROW, docType: 'PRICE_BAND_AD', extractionStatus: 'FAILED', extractionError: 'x', retryCount: 9, hoursSinceUpdate: 1 }),
    null
  );
  assert.equal(
    checkExtractionStuck({
      ...CEILING_ROW,
      extractionStatus: 'MANUAL_REVIEW',
      extractionError: 'anchor: only 0 investor rows could be read @extract_filing.py@2026-09-26',
      retryCount: 2,
      hoursSinceUpdate: 1,
    }),
    null
  );
});

test('583 PASSes a ceiling row on a WITHDRAWN IPO (not live)', () => {
  assert.equal(
    checkExtractionStuck({ ...CEILING_ROW, ipoStatus: 'WITHDRAWN', extractionStatus: 'MANUAL_REVIEW', extractionError: 'blocked_after_10_attempts@v', retryCount: 10, hoursSinceUpdate: 1 }),
    null
  );
});

test('396 PASSes when the marker IS present (already caught by the HARD_FAILURE shape, not double-counted)', () => {
  const v = checkExtractionStuck({
    ...STUCK_BASE,
    extractionStatus: 'FAILED',
    extractionError: 'HARD_FAILURE:2:spawnSync nice ETIMEDOUT',
    retryCount: 7,
    hoursSinceUpdate: 96,
  });
  assert.notEqual(v, null);
  assert.match(v, /HARD_FAILURE/);
  assert.doesNotMatch(v, /never-escalates/);
});

// --- stranded readmit (F-158/OD-90): NOT_EXTRACTABLE + type now extractable -

test('stranded FAILs a NOT_EXTRACTABLE CORRIGENDUM (the Skyways case)', () => {
  const v = checkStrandedNotExtractable({
    companyName: 'Skyways Air Services Ltd',
    type: 'CORRIGENDUM',
    extractionStatus: 'NOT_EXTRACTABLE',
  });
  assert.notEqual(v, null);
  assert.match(v, /Skyways Air Services Ltd/);
  assert.match(v, /CORRIGENDUM/);
});

test('stranded PASSes ADDENDUM — still non-extractable, must never be flagged as stranded', () => {
  assert.equal(
    checkStrandedNotExtractable({ companyName: 'X', type: 'ADDENDUM', extractionStatus: 'NOT_EXTRACTABLE' }),
    null
  );
});

test('stranded PASSes a COMPLETED corrigendum (the post-fix veegaland case)', () => {
  assert.equal(
    checkStrandedNotExtractable({ companyName: 'Veegaland', type: 'CORRIGENDUM', extractionStatus: 'COMPLETED' }),
    null
  );
});

test('stranded PASSes a PENDING row of an extractable type — that is a live queue, not stranded', () => {
  assert.equal(
    checkStrandedNotExtractable({ companyName: 'Y', type: 'RHP', extractionStatus: 'PENDING' }),
    null
  );
});

test('stranded mirror includes CORRIGENDUM post-#989', () => {
  assert.ok(AUTO_PERSIST_DOC_TYPES_MIRROR.includes('CORRIGENDUM'));
  assert.ok(!AUTO_PERSIST_DOC_TYPES_MIRROR.includes('ADDENDUM'));
});

// --- 418: NSE-sourced lead-manager provenance vs. the stored value ----------

test('418 FAILs when field_sources records NSE as source but ipos.lead_managers is empty', () => {
  // The class #418 exists for: recordDiscoveredLeadManagers's NSE-sourced arm
  // writes lead_managers and the field_sources provenance row together, but a
  // LATER write path that touches one without the other leaves this drift —
  // and m_brlm_count (BSE-payload-only) cannot see it.
  const violation = checkNseLeadManagerProvenanceHasValue({
    companyName: 'Rays Power Infra Ltd.',
    provenanceSource: 'NSE',
    storedLeadManagerCount: 0,
  });
  assert.match(violation, /field_sources records NSE as the source of lead_managers, but ipos\.lead_managers has 0 entries/);
});

test('418b FAILs when the provenance row is NSE and lead_managers is null (count coerces to 0)', () => {
  const violation = checkNseLeadManagerProvenanceHasValue({
    companyName: 'Z',
    provenanceSource: 'NSE',
    storedLeadManagerCount: null,
  });
  assert.match(violation, /has 0 entries/);
});

test('418c PASSes when the NSE-sourced provenance row has a non-empty value', () => {
  assert.equal(
    checkNseLeadManagerProvenanceHasValue({
      companyName: 'X',
      provenanceSource: 'NSE',
      storedLeadManagerCount: 2,
    }),
    null
  );
});

test('418d PASSes rows with no NSE provenance row at all (BSE-sourced, or none) — not this check\'s population', () => {
  assert.equal(
    checkNseLeadManagerProvenanceHasValue({ companyName: 'X', provenanceSource: 'BSE', storedLeadManagerCount: 0 }),
    null
  );
  assert.equal(
    checkNseLeadManagerProvenanceHasValue({ companyName: 'X', provenanceSource: null, storedLeadManagerCount: 0 }),
    null
  );
});

// #676: the declared set is parsed from the DB's own CHECK definition (the real pg_get_constraintdef
// text read from ipodhan_test after migration 0065), and a row outside it is named by identity.
const REAL_CK_DEF = "CHECK (((extraction_status)::text = ANY ((ARRAY['PENDING'::character varying, 'IN_PROGRESS'::character varying, 'COMPLETED'::character varying, 'FAILED'::character varying, 'MANUAL_REVIEW'::character varying, 'NOT_EXTRACTABLE'::character varying])::text[]))) NOT VALID";

test('#676 parseCheckConstraintValues reads the six declared values from the real constraint text', () => {
  assert.deepEqual(parseCheckConstraintValues(REAL_CK_DEF),
    ['PENDING', 'IN_PROGRESS', 'COMPLETED', 'FAILED', 'MANUAL_REVIEW', 'NOT_EXTRACTABLE']);
  assert.deepEqual(parseCheckConstraintValues(null), []);
});

test('#676 checkExtractionStatusDeclared flags undeclared and NULL, passes every declared value', () => {
  const declared = parseCheckConstraintValues(REAL_CK_DEF);
  for (const s of declared) {
    assert.equal(checkExtractionStatusDeclared({ id: 'd', slug: 'x', type: 'RHP', extractionStatus: s }, declared), null);
  }
  assert.match(checkExtractionStatusDeclared({ id: 'd1', slug: 'x', type: 'DRHP', extractionStatus: 'QUEUED_FOR_REVIEW' }, declared),
    /x\/DRHP \(d1\): extraction_status 'QUEUED_FOR_REVIEW' is not in the declared set/);
  assert.match(checkExtractionStatusDeclared({ id: 'd2', slug: 'x', type: 'RHP', extractionStatus: 'SUCCESS' }, declared), /'SUCCESS'/);
  assert.match(checkExtractionStatusDeclared({ id: 'd3', slug: 'x', type: 'RHP', extractionStatus: null }, declared), /NULL/);
});

// --- #1116: the floor's own mirror, on the two real rows the 2026-09-25 floor flagged ---

test('#1116 Varmora (real file names, synthetic url): a Prospectus_GID RHP whose zip name is silent is NOT flagged', () => {
  // SYNTHETIC url (the id segment is made up); the real file names. Zip members: 'VARMORA GRANITO LIMITED GID.pdf', 'Varmora Granito Limited RHP.pdf' -- an RHP.
  const row = {
    url: 'https://listing.bseindia.com/Download/SYNTHETIC-ID/PreAnchor/VARMORAGRANITOLIMITED_20260918181531.zip',
    title: 'Prospectus GID',
    type: 'RHP',
  };
  assert.equal(checkDocumentTypeMatchesClassifier(row, classifyDocumentUrlOrTitle, DOCUMENT_TYPE_REFINEMENTS), null);
});

test('#1116 Gabion (real row): a final Prospectus stored as RHP is still flagged', () => {
  // PDF cover: "PROSPECTUS Dated: January 9, 2026".
  const row = {
    url: 'https://gabionindia.com//wp-content/themes/gabion/RHP/Final%20Prospectus.pdf',
    title: 'RHP — Gabion Technologies India Ltd. (Chittorgarh)',
    type: 'RHP',
  };
  assert.match(
    checkDocumentTypeMatchesClassifier(row, classifyDocumentUrlOrTitle, DOCUMENT_TYPE_REFINEMENTS),
    /stored as RHP but classifies as PROSPECTUS/
  );
});

test('#1116 the mirror folds underscores like the classifier (shape documented in document-classifier.ts for IPO_NO 7922; no stored row carries it today)', () => {
  assert.equal(
    classifyDocumentUrlOrTitle('https://x/DEEPA_Red_Herring_Prospectus_and_GID_20260902.zip', 'Prospectus GID'),
    'RHP'
  );
  // A fixed-meaning field label is still evidence.
  assert.equal(classifyDocumentUrlOrTitle('https://x/a.pdf', 'Price Band Advertisement'), 'PRICE_BAND_AD');
});

// --- #1116 parity: the floor's mirror vs the scraper's classifier (SSOT) ---
//
// classifyDocumentUrlOrTitle hand-mirrors scraper/src/services/document-classifier.ts
// (file name first, then the title unless it is the variable-meaning BSE label).
// The mirror only answers the six types the nightly refinement table knows, so the
// reference below keeps the first of the two texts whose SSOT answer is one of them.
// Same skip convention as zip-member-rows.test.mjs when this Node cannot import .ts.
const MIRROR_TYPES = new Set(['PRICE_BAND_AD', 'CORRIGENDUM', 'BASIS_OF_ALLOTMENT_AD', 'DRHP', 'RHP', 'PROSPECTUS']);
const PARITY_CASES = [
  ['https://gabionindia.com//wp-content/themes/gabion/RHP/Final%20Prospectus.pdf', 'RHP — Gabion (Chittorgarh)'],
  ['https://x.com/RHP/Company_DRHP.pdf', ''],
  ['https://x.com/RHP/Annual_Report_2026.pdf', ''],
  ['https://x.com/a.pdf', 'Price Band Advertisement'],
  ['https://x.com/a.pdf', 'Red Herring Prospectus'],
  ['https://x.com/a.pdf', 'Draft Red Herring Prospectus'],
  ['https://x.com/a.pdf', 'Prospectus'],
  ['https://x/DEEPA_Red_Herring_Prospectus_and_GID_20260902.zip', 'Prospectus GID'],
  ['https://x/VARMORAGRANITOLIMITED_20260918181531.zip', 'Prospectus GID'],
  ['https://x/RHPSkyways_20260818181315.pdf', 'Prospectus GID'],
  ['https://x/CorrigendumofRHPSkyways.pdf', 'Corrigendum'],
  ['https://x/PriceBandAdvertisementSkyways_1.pdf', ''],
  ['https://x/Basis%20of%20Allotment%20Advertisement.pdf', ''],
  ['https://x/Abridged%20Prospectus.pdf', ''],
  ['https://x/a.pdf', ''],
  ['', ''],
];

let docClassifierSsot = null;
let docClassifierErr = null;
try {
  docClassifierSsot = await import(
    pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'scraper', 'src', 'services', 'document-classifier.ts')).href
  );
} catch (e) {
  docClassifierErr = e;
}

test('#1116 parity: classifyDocumentUrlOrTitle equals the scraper classifier (document-classifier.ts, imported directly)', {
  skip: docClassifierErr?.code === 'ERR_UNKNOWN_FILE_EXTENSION'
    ? `this Node cannot import .ts (${process.version}); run locally on Node >= 22.18`
    : false,
}, () => {
  assert.equal(docClassifierErr, null, `could not import document-classifier.ts: ${docClassifierErr?.message}`);
  for (const [url, title] of PARITY_CASES) {
    const texts = [docClassifierSsot.fileNameFromUrl(url)];
    if (!docClassifierSsot.isVariableMeaningBseFieldTitle(title)) texts.push(title);
    let expected = null;
    for (const t of texts) {
      const c = docClassifierSsot.classifyByTitle(t);
      if (c && MIRROR_TYPES.has(c)) { expected = c; break; }
    }
    assert.equal(classifyDocumentUrlOrTitle(url, title), expected, `url '${url}' title '${title}'`);
  }
});

// E1687: never_settled_keyed_listed
import { readFileSync } from 'node:fs';
import { checkNeverSettledKeyedListed, THIRD_PARTY_URL_PATTERN } from '../lib/document-state-checks.mjs';

const neverSettledBase = { status: 'LISTED', slug: 'x-ltd', companyName: 'X Ltd', daysSinceListing: 60, bseIpoNo: 123, symbol: null, documentsRowCount: 0, settledStateRowCount: 0 };

test('never_settled_keyed_listed: an old keyed LISTED row with no document and no concluded outcome FAILS and names the row', () => {
  const msg = checkNeverSettledKeyedListed(neverSettledBase);
  assert.match(msg, /x-ltd/);
  assert.match(msg, /never_settled_keyed_listed/);
  assert.ok(checkNeverSettledKeyedListed({ ...neverSettledBase, bseIpoNo: null, symbol: 'XLTD' }));
});

test('never_settled_keyed_listed: clean shapes pass', () => {
  assert.equal(checkNeverSettledKeyedListed({ ...neverSettledBase, documentsRowCount: 1 }), null);
  assert.equal(checkNeverSettledKeyedListed({ ...neverSettledBase, settledStateRowCount: 1 }), null);
  assert.equal(checkNeverSettledKeyedListed({ ...neverSettledBase, daysSinceListing: 5 }), null);
  assert.equal(checkNeverSettledKeyedListed({ ...neverSettledBase, bseIpoNo: null, symbol: '  ' }), null);
  assert.equal(checkNeverSettledKeyedListed({ ...neverSettledBase, status: 'CLOSED' }), null);
  assert.equal(checkNeverSettledKeyedListed({ ...neverSettledBase, bseIpoNo: null, symbol: 'ANUBHAV', listingExchanges: ['BSE'] }), null);
});

test('never_settled_keyed_listed: an NSE row is keyed by its symbol; the third-party pattern equals the shared one', () => {
  assert.match(checkNeverSettledKeyedListed({ ...neverSettledBase, bseIpoNo: null, symbol: 'QLINE', listingExchanges: ['NSE'] }), /x-ltd/);
  const shared = readFileSync(new URL('../../packages/shared/src/utils/third-party-hosts.ts', import.meta.url), 'utf8');
  const names = shared.match(/THIRD_PARTY_SITE_NAMES = '([^']+)'/)[1];
  const template = shared.match(/THIRD_PARTY_URL_PATTERN = `([^`]+)`/)[1];
  assert.equal(THIRD_PARTY_URL_PATTERN, template.replace('${THIRD_PARTY_SITE_NAMES}', names));
});

test('(E1688) checkOutageStampedEarly flags a LISTED row stamped inside its first 6h of outage, names the entity', () => {
  const row = {
    state: 'BLOCKED_ALL', docType: 'PROSPECTUS', ipoStatus: 'LISTED', attemptedAtStage: 'LISTED',
    blockedSinceAt: new Date('2026-12-16T02:30:00Z'), lastAttemptAt: new Date('2026-12-16T02:31:00Z'),
    companyName: 'Acme Industries Ltd.',
  };
  const v = checkOutageStampedEarly(row);
  assert.ok(v && v.includes('"Acme Industries Ltd."'), String(v));
});

test('(E1688) checkOutageStampedEarly passes a legitimate third-visit stamp, an unstamped row and other states', () => {
  const base = {
    state: 'BLOCKED_ALL', docType: 'PROSPECTUS', ipoStatus: 'LISTED', attemptedAtStage: 'LISTED',
    blockedSinceAt: new Date('2026-12-15T18:30:00Z'), lastAttemptAt: new Date('2026-12-16T08:30:00Z'), companyName: 'X',
  };
  assert.equal(checkOutageStampedEarly(base), null, '14h outage, three visits: legitimate');
  assert.equal(checkOutageStampedEarly({ ...base, attemptedAtStage: null, lastAttemptAt: new Date('2026-12-15T18:31:00Z') }), null);
  assert.equal(checkOutageStampedEarly({ ...base, state: 'NOT_FOUND', lastAttemptAt: new Date('2026-12-15T18:31:00Z') }), null);
  assert.equal(checkOutageStampedEarly({ ...base, ipoStatus: 'CLOSED', lastAttemptAt: new Date('2026-12-15T18:31:00Z') }), null);
  assert.equal(checkOutageStampedEarly({ ...base, blockedSinceAt: null }), null);
});

test('checkBrlmChildRowsHaveColumn: BRLM child rows with an empty column FAIL; matching sets or no rows PASS', () => {
  const bad = checkBrlmChildRowsHaveColumn({ companyName: 'Dhanwel Hybrid Seeds Ltd', brlmChildNames: ['Alpha Capital Ltd'], leadManagers: null });
  assert.match(bad, /Dhanwel Hybrid Seeds Ltd.*1 BRLM child row.*0 entries/);
  assert.equal(checkBrlmChildRowsHaveColumn({ companyName: 'X', brlmChildNames: ['A Capital Ltd', 'B Securities Ltd'], leadManagers: ['B Securities Limited', 'A Capital Ltd.'] }), null);
  assert.equal(checkBrlmChildRowsHaveColumn({ companyName: 'X', brlmChildNames: [], leadManagers: [] }), null);
});

test('checkBrlmChildRowsHaveColumn: a non-empty column that DIFFERS from the child set FAILs, naming both sides', () => {
  const wrongName = checkBrlmChildRowsHaveColumn({ companyName: 'X', brlmChildNames: ['A Capital Ltd'], leadManagers: ['B Securities Ltd'] });
  assert.match(wrongName, /only in child rows: A Capital Ltd/);
  assert.match(wrongName, /only in ipos\.lead_managers: B Securities Ltd/);
  const missingOne = checkBrlmChildRowsHaveColumn({ companyName: 'X', brlmChildNames: ['A Capital Ltd', 'B Securities Ltd'], leadManagers: ['A Capital Ltd'] });
  assert.match(missingOne, /only in child rows: B Securities Ltd/);
  const extraInColumn = checkBrlmChildRowsHaveColumn({ companyName: 'X', brlmChildNames: ['A Capital Ltd'], leadManagers: ['A Capital Ltd', 'B Securities Ltd'] });
  assert.match(extraInColumn, /only in ipos\.lead_managers: B Securities Ltd/);
});

test('checkBrlmChildRowsHaveColumn: column entries that are not strings do not crash and count as differences', () => {
  const v = checkBrlmChildRowsHaveColumn({ companyName: 'X', brlmChildNames: ['A Capital Ltd'], leadManagers: [{ name: 'A Capital Ltd' }] });
  assert.match(v, /only in child rows: A Capital Ltd/);
});

test('checkBrlmChildRowsHaveColumn: an admin-owned intermediaries list is exempt; the same rows unowned still FAIL (E-LMC-1959-W3)', () => {
  const base = { companyName: 'X', brlmChildNames: ['A Capital Ltd'], leadManagers: ['B Securities Ltd'] };
  assert.equal(checkBrlmChildRowsHaveColumn({ ...base, intermediariesAdminOwned: true }), null);
  assert.match(checkBrlmChildRowsHaveColumn({ ...base, intermediariesAdminOwned: false }), /only in child rows/);
});

test('checkBseOnlyWithoutBseNumber: an opened BSE-only IPO with no BSE number FAILs by slug', () => {
  const base = { slug: 'x-ltd', companyName: 'X Ltd', status: 'LISTED', listingExchanges: ['BSE'], bseIpoNo: null, openDate: '2026-09-01', today: '2026-12-23' };
  for (const status of ['OPEN', 'CLOSED', 'LISTED']) assert.match(checkBseOnlyWithoutBseNumber({ ...base, status }), /x-ltd/);
  assert.match(checkBseOnlyWithoutBseNumber({ ...base, status: 'OPEN', openDate: '2026-12-23' }), /x-ltd/, 'opens today');
});

test('checkBseOnlyWithoutBseNumber: keyed, NSE or dual listed, unknown venue, not yet open and other statuses PASS', () => {
  const base = { slug: 'x-ltd', companyName: 'X Ltd', status: 'OPEN', listingExchanges: ['BSE'], bseIpoNo: null, openDate: '2026-12-01', today: '2026-12-23' };
  assert.equal(checkBseOnlyWithoutBseNumber({ ...base, bseIpoNo: 8163 }), null);
  assert.equal(checkBseOnlyWithoutBseNumber({ ...base, listingExchanges: ['BSE', 'NSE'] }), null);
  assert.equal(checkBseOnlyWithoutBseNumber({ ...base, listingExchanges: ['NSE'] }), null);
  assert.equal(checkBseOnlyWithoutBseNumber({ ...base, listingExchanges: [] }), null);
  assert.equal(checkBseOnlyWithoutBseNumber({ ...base, listingExchanges: null }), null);
  assert.equal(checkBseOnlyWithoutBseNumber({ ...base, openDate: '2026-12-24' }), null);
  assert.equal(checkBseOnlyWithoutBseNumber({ ...base, openDate: null }), null);
  for (const status of ['UPCOMING', 'WITHDRAWN', 'POSTPONED']) assert.equal(checkBseOnlyWithoutBseNumber({ ...base, status }), null);
});

test('(OD-313) checkBseNumberNeverAsked names a numbered LISTED row still logging not_on_board after 48h', () => {
  const row = {
    state: 'BLOCKED_ALL', docType: 'RHP', ipoStatus: 'LISTED', bseIpoNo: 8120, companyName: 'Cloud Interiors Limited',
    lastAttemptAt: new Date('2026-12-14T19:01:08Z'), lastAttempt: [{ source: 'BSE', outcome: 'not_on_board' }],
  };
  const now = '2026-12-24T09:00:00Z';
  assert.match(checkBseNumberNeverAsked(row, now), /"Cloud Interiors Limited": RHP never asked of BSE with number 8120/);
  assert.match(checkBseNumberNeverAsked({ ...row, lastAttempt: [{ source: 'CHAIN', outcome: 'bse_unanswered: 1' }] }, now), /8120/);
  assert.equal(checkBseNumberNeverAsked({ ...row, bseIpoNo: null }, now), null);
  assert.equal(checkBseNumberNeverAsked({ ...row, lastAttempt: [{ source: 'BSE', outcome: 'ok' }] }, now), null);
  assert.equal(checkBseNumberNeverAsked({ ...row, state: 'NOT_APPLICABLE' }, now), null);
  assert.equal(checkBseNumberNeverAsked(row, '2026-12-15T09:00:00Z'), null);
});
