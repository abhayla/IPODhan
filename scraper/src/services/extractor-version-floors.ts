/**
 * Pure extractor-version floors (no DB, no I/O). Moved out of `filing-auto-persist.ts` (F-240 round 3)
 * so a reader of the re-read floor -- the DOC fetcher -- does not import the DB writer module.
 * `filing-auto-persist.ts` re-exports every name, so existing callers are unchanged.
 */

/**
 * The extractor build that produced a stored extraction.
 *
 * ONE constant, written to `document_fetch_state.extractor_version` and to every
 * E/G ledger row's `version`. Bumping it is what makes every already-extracted
 * document eligible again — which is the only re-extraction trigger, so a bump
 * is a deliberate act, not a side effect of an unrelated change.
 *
 * #771 bumped '@2026-09-26' to '@2026-09-26b': staging had already re-read 9
 * prospectus-family documents at '@2026-09-26' with the OLD ratio reader, so
 * that string cannot mean "ratios read by the fixed reader". The ratio
 * verdict (scripts/lib/ratio-yield-verdict.mjs RATIO_FIXED_EXTRACTOR_VERSION)
 * judges only documents stored at or after this value; a test pins the two.
 *
 * #771 round 3 bumped it to '@2026-09-27': the reader now writes the column
 * whose period heading equals the statement period and records that period
 * (E9 ratioRead); '@2026-09-26b' documents were read by position and are
 * pending re-read.
 *
 * #1420 bumped it to '@2026-10-02': #1429 changed what the reader emits (an answer state per field,
 * wrapped ratio labels) and #1420 adds the clear of a value an older read stored; spec §5.3 rule 5
 * makes a version change the ONLY re-read trigger, so without a bump the clear cannot run on a
 * stored document. The re-read volume is bounded by the document cycle, not by this constant: at
 * most DEFAULT_MAX_SPAWNS_PER_CYCLE (3) extractor spawns per cycle across every IPO, one slot
 * reserved for a re-read first, never-read documents next, the rest topped up (document-cycle.ts).
 *
 * Item 45 (OD-164(g), spec §2.5.6 item 7) bumped it to '@2026-10-03': items 39 (cover block), 40
 * (objects of the offer), 44 (OCR amount and CIN guards) and 46 (peer, ratio and promoter table
 * readers) changed what a stored offer document yields, and documents already re-read at
 * '@2026-10-02' were read before those readers existed. Same cycle bounds as above; the re-read
 * passes visit IPOs in document-cycle.ts `orderForRereads` order.
 *
 * E-doc-eps-share-count bumped it to '@2026-12-23': the restated P&L reader took the share count under
 * "Number of shares used in computing earnings per share" as EPS (Oswal Cables DRHP p285), and the
 * writer now drops impossible figures, so stored prospectus-family documents must be read again.
 *
 * E-rhp-tables-not-replaced bumped it to '@2026-12-24': a peer table split over two pages is read,
 * and a final document now replaces or empties the draft's tables.
 *
 * Document reading 4a bumped it to '@2026-12-24c': ratios and balance-sheet totals printed twice are
 * read (kpi_table.py, `period_figures`).
 *
 * E-doc-ebitda-peer-table bumped it to '@2026-12-24d': a peer comparison table's columns were read as
 * the company's own years (Transline DRHP EBITDA), so stored offer documents are read again.
 *
 * The group merge (E-ci-runner-queue) takes '@2026-12-24e' for E-rhp-unread-shows-draft: a final document
 * now blanks the financial figures only the draft printed, so stored final documents must be read again,
 * those read at 24c or 24d too.
 *
 * E-link-check-refuses-good-pages shares '@2026-12-24e': the offer document's ISIN reader.
 *
 * E-mockup-mcap-pe takes '@2026-12-24f' (the group merges; '24d' was taken): the price-band advert's
 * market-cap row is read in its own unit and its shares after the issue are stored.
 *
 * Group merge 2 takes '@2026-12-24g' (24f was taken) for all its members; stored offer documents are read again:
 * - E-DOC-pr3b (PR 2144): About, strengths, objects quotes and selling shareholders (offer_text_facts.py).
 * - E-DOC-pr4a2 (PR 2132): the period-figure reader reads more headings and tables and refuses more wrong shapes.
 * - E-DOC-pr1c (PR 2103): prospectus fields, shares held, bid window, EPS and objects unit are read or blanked.
 * - E-doc-city-country-word (PR 2135): no state word as city; both lead managers are read.
 * - E-peer-table-incomplete (PR 2134): shareholding and peer tables are read from offer documents.
 *
 * Group merge 4 takes '@2026-12-24h' for all its members; stored offer documents are read again:
 * - E-doc-sobo-year-shift, E-doc-eps-prebonus-cloud (PR 2141): part-period columns and post-bonus EPS.
 * - E-plan-promoter-extras (PR 2145): the RHP and prospectus reader answers the pre-IPO placement question.
 * - E-DOC-pr4a3 (PR 2150): period figures also read from word positions (kpi_table_layout.py).
 * - E-DOC-pr3b answers: the objects table is read from its ruled rows.
 *
 * E-doc-draft-value-stays bumped it to '@2026-12-24i': a final document now clears the draft values of what
 * it was refused, blanks a refused series and judges the balance sheet columns against the draft.
 *
 * Group merge 6 takes '@2026-12-24j': ratio rows of a pro forma table are refused (E-roe-tile-blank), and
 * a price-band advert's percent line or split figure is no longer read as money
 * (E-listed-figures-far-too-small).
 *
 * Group merge 7 takes '@2026-12-24k' (group merge 6 has '24j'): E-DOC-pr3, E-bse-market-maker-doc (PR 2128) read the share counts of the
 * offer document's issue table. They are stored only while their switches are on.
 *
 * Group merge 8 takes '@2026-12-24l' (after '24k'): diluted EPS is read from the Basis for
 * Issue Price table (E-diluted-eps-blank), and statements headed by numeric dates are read
 * (E-doc-sme-lakhs-no-figures), and the older RoNW reader refuses pro forma tables. That reader is the price
 * band advert's, so adverts are read again as well (R-GROUP8-1 W4).
 *
 * Group merge 9 takes '@2026-12-24m': the lead managers' track record is read from the price band
 * advert's sentence and table (E-lm-track-record-unread). Only adverts are read again.
 *
 * Group merge 11 takes '@2026-12-24n': the advert's one combined track record for all lead managers
 * (E-lm-combined-track-record), and a subsidiary's or group company's table is never read as the issuer's (PR
 * members of this group), which changes the prospectus family too, so all four types are read again.
 *
 * Group merge 12 takes '@2026-12-24o' ('24n' is group merge 11's): net worth is read from a row labelled
 * "as restated" (Oswal Cables), and no standalone statement or diluted EPS table is read where a consolidated
 * one is printed. Adverts are named too, so one version covers every document read in this release.
 *
 * Group merge 14 takes '@2026-12-24p' ('24o' is group merge 12's): a cover offer sentence without the words
 * "face value" gives the face value, and one promoter's row is refused as the promoters' holding when more
 * than one promoter is named (E-live-wrong-values-1224).
 *
 * Group merge 16 takes '@2026-12-24q': document text readers (footnote numbers, lists refused when not the
 * list), net worth and statement bases, promoter group holding, and the standalone figures set aside.
 *
 * Group merge 17 takes '@2026-12-24r': the issuer's own net worth and profit are read, and a return or
 * subsidiary figure stored as one of them is set aside (E-old-net-worth-misreads).
 *
 * '@2026-12-24s': a day-count footnote is not read as revenue, a repeated year above a table's own header
 * no longer refuses it, and a peer table carried onto the next page is refused (E-doc-peer-guard-limits).
 * The same '@2026-12-24s' also reads basic EPS from the Basis for Issue Price table when the statement page
 * gives no EPS row (E-eps-borrowings-revenue-read). Offer documents only.
 *
 * E-upcoming-28dec-complete takes '@2026-12-24t': the category split is judged by the spec 1.3 field 50
 * bounds, so a QIB portion under 50 is read instead of leaving the draft's split on the page.
 *
 * Merge group 22 takes '@2026-12-24u' so stored offer documents are read once with all its readers: basic EPS
 * from the Basis for Issue Price table (E-eps-borrowings-revenue-read), the RISK FACTORS chapter
 * (E-risk-factors-missing), ratio and balance columns beside a part-year column (E-ratio-reserves-read),
 * offer-for-sale shares no longer read as fresh, the strengths reader (E-turn-on-doc-sections), the objects of the
 * issue from the ruled table (OD-325, E-objects-peers), and figures the
 * page text splits after their first digit. Price band adverts are not listed: none of the 9 current adverts
 * that could be fetched on 24 Dec 2026 has that spacing.
 * E-reservation-counts-dots takes '@2026-12-24u': a filing that prints [●] for its category share counts is
 * recorded as doing so (D106).
 * '@2026-12-24u' (E-post-issue-holding): the holding after the issue is read from the combined row or a sentence,
 * worked out from a prospectus's own share counts, or reported as awaiting the price.
 *
 * E-ratio-reserves-read takes '@2026-12-24v': ratio and balance sheet columns that stand beside a June or
 * September column, or under split month headings, are dated and read, so stored offer documents are read again.
 * The same step reads "SECTION - II" and singular "RISK FACTOR" chapter headings and stops storing numbered
 * materiality notes as risk factors (E-risk-factors-missing).
 * '@2026-12-24u': the risk factor chapter starts at its "SECTION ... RISK FACTORS" heading, not at the offer
 * summary's subheading, numbered table rows are not factors, and an abbreviation does not end a heading
 * (E-risk-factor-wrong-text).
 *
 * The C37 release (25 Dec 2026, D117) takes '@2026-12-24v' once for all its merge groups: ratio and reserves
 * columns (E-ratio-reserves-read), total borrowings, wrapped six-month headings, share counts and selling
 * shareholders, promoter holding, printed-blank category counts, the Chittorgarh filing gate, risk factor
 * location, the SME market maker name and split digits on pages read by word position. Price band adverts are
 * read again for the lines the advert reader missed.
 *
 * The 26 December release (row C38, D117) takes '@2026-12-26a' once for all its merge groups: strengths and
 * About headings and inline lists, wrapped part-year P&L columns, diluted EPS proven by the printed P/E,
 * fresh issue from Definitions and The Offer, objects and listed peers, and the promoter lists on covers
 * and price band adverts.
 *
 * '@2026-12-26b' (E-anchor-scanned-reports): scanned anchor reports whose header or names were not read.
 *
 * The 27 December release (row C39) takes one step, '@2026-12-27a', for every document type: its readers
 * changed offer documents, price band adverts and anchor reports, so each is read once again.
 *
 * '@2026-12-30a' (the reader release after C39): the advert's holding and market cap with wrapped
 * borrowings rows (2B.14). Anchor letters are not listed: their reader did not change.
 *
 * '@2026-12-31a' (2B.12): the issuer-ratio reader no longer files a half-year column as a full year.
 * Prospectus family only. Anchor letters are not listed, so a later change to their reader needs a
 * version after this one.
 *
 * '@2026-12-31b' (2B.11): anchor investor names are read from the row's own cell, and a name whose start is
 * missing is left blank. Only anchor letters: the prospectus readers did not change.
 *
 * '@2027-01-02a' (E-nexa-profit-eps-blank): profit from the second page of a KPI table, and per-share figures
 * beside a proprietorship predecessor. RHP and DRHP only: a prospectus re-read still drops advert-only facts.
 *
 * '@2027-01-02b' (E-predecessor-figures-note): the filing's statement of whose business each year's figures are.
 * RHP and DRHP only, for the same reason.
 */
export const EXTRACTOR_VERSION = 'extract_filing.py@2027-01-02b';

/**
 * #771 round 3 review (MAJOR): a version bump re-opens a COMPLETED document
 * only for the document types whose extraction that bump changed. Spec
 * section 2.5 "One download, one read" (OD-33): "The one allowed
 * re-extraction is an extractor-version change, and only for the fields that
 * failed". The '@2026-09-27' change is the issuer-ratio reader, which runs on
 * the prospectus family only, so a price-band ad or anchor report read at
 * '@2026-09-26' is NOT re-opened by it (staging: 33 of 97 re-opened
 * documents were price-band ads, carrying no ratio). A COMPLETED document is
 * done when its recorded version is at or after its type's floor here.
 * Bumping EXTRACTOR_VERSION for a change that affects another type means
 * raising that type's floor in the same change.
 */
export const REREAD_SINCE_DEFAULT = 'extract_filing.py@2026-09-26';

/**
 * #1247 item 2: the ONE record of which document types each extractor version
 * changed (spec §2.5, "One download, one read"). The per-type floors below are
 * DERIVED from it, so a bump cannot leave a second, hand-kept floor table
 * behind: bumping EXTRACTOR_VERSION without adding its entry here fails
 * tests/unit/services/extractor-version-floors.test.ts, and an entry naming a
 * type raises that type's floor automatically. Versions at or before
 * REREAD_SINCE_DEFAULT are the baseline every type was read at.
 */
export const EXTRACTOR_VERSION_CHANGES: Readonly<Record<string, readonly string[]>> = {
  // #771: issuer-ratio reader (prospectus family only).
  'extract_filing.py@2026-09-26b': ['RHP', 'DRHP', 'PROSPECTUS'],
  // #771 round 3: ratio column chosen by its period heading (prospectus family only).
  'extract_filing.py@2026-09-27': ['RHP', 'DRHP', 'PROSPECTUS'],
  // #1420 + #1429: answer states per field, wrapped ratio labels, the older-value clear. Prospectus
  // family only, as for the two bumps above (the #1429 reader change is the ratio reader); a price-band
  // ad is NOT re-opened here, so no clear runs for its values until a bump names PRICE_BAND_AD.
  'extract_filing.py@2026-10-02': ['RHP', 'DRHP', 'PROSPECTUS'],
  // Item 45 (OD-164(g)): items 39 (cover block), 40 (objects of the offer) and 46 (peer, ratio and
  // promoter tables) read the prospectus family; item 44's OCR amount and CIN guards apply to a
  // price-band ad's OCR pages, so PRICE_BAND_AD is re-opened here for the first time since the baseline.
  'extract_filing.py@2026-10-03': ['RHP', 'DRHP', 'PROSPECTUS', 'PRICE_BAND_AD'],
  // Item 39 round 2 + #1477: the price band ad's band / face-value glyph slot no longer eats a leading
  // digit (18 of 76 staging adverts read differently, 16 of them had been REFUSED), the OCR lost-digit
  // guard, and the cover reader on the advert. Item 46 round 2 (PR #1480): financial statement
  // fiscal-year / two-line headers and the ratio note (prospectus family).
  'extract_filing.py@2026-10-04': ['RHP', 'DRHP', 'PROSPECTUS', 'PRICE_BAND_AD'],
  // E3 (OD-96, OD-154): the persister now writes the issuer's registered office and contact (six ipo_details
  // columns) from the cover reader's answers; a document read at '@2026-10-04' filed receipts for none of them.
  // Offer documents of the RHP family only: the price band advert never writes these columns.
  'extract_filing.py@2026-12-14': ['RHP', 'DRHP', 'PROSPECTUS'],
  // E-doc-eps-share-count: the EPS row choice in the restated P&L (the advert has its own EPS reader).
  'extract_filing.py@2026-12-23': ['RHP', 'DRHP', 'PROSPECTUS'],
  // E-DOC-pr1a: the financial table reader and the advert's cash flow check changed, so stored
  // documents are read again. "b" sorts above the EPS share count fix (PR 2037), which took 2026-12-23.
  'extract_filing.py@2026-12-23b': ['RHP', 'DRHP', 'PROSPECTUS', 'PRICE_BAND_AD'],
  // E-rhp-tables-not-replaced: peer tables split over two pages; final documents replace draft tables.
  'extract_filing.py@2026-12-24': ['RHP', 'DRHP', 'PROSPECTUS'],
  // E-DOC-pr1b: lead manager, registrar, city, promoter, advert face value and About refusals changed.
  // "b" sorts above the peer-table bump it merged with, so documents read at that one are read again.
  'extract_filing.py@2026-12-24b': ['RHP', 'DRHP', 'PROSPECTUS', 'PRICE_BAND_AD'],
  // 4a: ratios and balance-sheet totals per period (prospectus family only).
  'extract_filing.py@2026-12-24c': ['RHP', 'DRHP', 'PROSPECTUS'],
  // E-doc-ebitda-peer-table: the restated-figure reader refuses peer comparison tables and reads a KPI
  // table with a "Units" column. The price-band advert has its own series reader, unchanged.
  'extract_filing.py@2026-12-24d': ['RHP', 'DRHP', 'PROSPECTUS'],
  // E-rhp-unread-shows-draft: draft-only financial figures are blanked when the final document is persisted.
  // E-link-check-refuses-good-pages: the company's own equity ISIN is read from the offer document (OD-286).
  // "e" sorts above 24d, which more than one branch of the group merge had taken.
  'extract_filing.py@2026-12-24e': ['RHP', 'DRHP', 'PROSPECTUS'],
  // E-mockup-mcap-pe: the advert's market-cap row is read in its own unit, and its share counts are stored.
  'extract_filing.py@2026-12-24f': ['PRICE_BAND_AD'],
  // Group merge 2: E-DOC-pr3b, E-DOC-pr4a2, E-DOC-pr1c, E-peer-table-incomplete, E-doc-city-country-word.
  'extract_filing.py@2026-12-24g': ['RHP', 'DRHP', 'PROSPECTUS', 'PRICE_BAND_AD'],
  // Group merge 4: PR 2141, PR 2145, PR 2150 and the PR 3b answers (prospectus family only).
  'extract_filing.py@2026-12-24h': ['RHP', 'DRHP', 'PROSPECTUS'],
  // E-doc-draft-value-stays: a final document clears the draft values of what it was refused, blanks a refused
  // series and judges the balance sheet columns against the draft.
  'extract_filing.py@2026-12-24i': ['RHP', 'DRHP', 'PROSPECTUS'],
  // Group merge 6: E-roe-tile-blank (pro forma ratio tables), E-listed-figures-far-too-small (advert money rows).
  'extract_filing.py@2026-12-24j': ['RHP', 'DRHP', 'PROSPECTUS', 'PRICE_BAND_AD'],
  // Group merge 7: PR 2128's share counts come from the issue table of the prospectus family.
  'extract_filing.py@2026-12-24k': ['RHP', 'DRHP', 'PROSPECTUS'],
  // Group merge 8: diluted EPS from the Basis for Issue Price table; numeric-date statement headers.
  'extract_filing.py@2026-12-24l': ['RHP', 'DRHP', 'PROSPECTUS', 'PRICE_BAND_AD'],
  // Group merge 9: the price band advert's lead manager track record (E-lm-track-record-unread).
  'extract_filing.py@2026-12-24m': ['PRICE_BAND_AD'],
  // Group merge 11: the advert's combined lead manager track record (E-lm-combined-track-record) and the
  // refusal of another company's table (prospectus family).
  'extract_filing.py@2026-12-24n': ['RHP', 'DRHP', 'PROSPECTUS', 'PRICE_BAND_AD'],
  // Group merge 12: "Net worth, as restated" rows; no standalone figure where a consolidated one is printed.
  'extract_filing.py@2026-12-24o': ['RHP', 'DRHP', 'PROSPECTUS', 'PRICE_BAND_AD'],
  // Group merge 14: cover face value (Paptech), the advert's one-promoter holding refusal, and the anchor
  // letter parser (E-fill-anchor: header "a %", lost percent point, price votes, one-decimal amounts).
  'extract_filing.py@2026-12-24p': ['RHP', 'DRHP', 'PROSPECTUS', 'PRICE_BAND_AD', 'ANCHOR_ALLOCATION_REPORT'],
  // Group merge 16: offer text facts, net worth and statement bases, promoter group holding, set-aside figures.
  'extract_filing.py@2026-12-24q': ['RHP', 'DRHP', 'PROSPECTUS', 'PRICE_BAND_AD'],
  'extract_filing.py@2026-12-24r': ['RHP', 'DRHP', 'PROSPECTUS', 'PRICE_BAND_AD'],
  // Peer-table guards of the financials reader, which runs on the offer documents only.
  'extract_filing.py@2026-12-24s': ['RHP', 'DRHP', 'PROSPECTUS'],
  // The category split judged by the Reg 6(1)/6(2) bounds (E-upcoming-28dec-complete).
  'extract_filing.py@2026-12-24t': ['RHP', 'DRHP', 'PROSPECTUS', 'PRICE_BAND_AD'],
  'extract_filing.py@2026-12-24u': ['RHP', 'DRHP', 'PROSPECTUS'],
  // E-ratio-reserves-read: column headings of the prospectus family's ratio and balance tables.
  // Price band adverts too: the advert reader's missed lines (E-advert-reader-missed-lines) and the SME
  // market maker name.
  'extract_filing.py@2026-12-24v': ['RHP', 'DRHP', 'PROSPECTUS', 'PRICE_BAND_AD'],
  // 26 December release (row C38): strengths, About, P&L columns, EPS, fresh issue, objects, peers and the
  // promoter lists of covers and price band adverts.
  'extract_filing.py@2026-12-26a': ['RHP', 'DRHP', 'PROSPECTUS', 'PRICE_BAND_AD'],
  // Scanned anchor reports: a tilted cell border merged the header lines; names with a narrow word; a
  // sub-table repeating a generically named fund.
  'extract_filing.py@2026-12-26b': ['ANCHOR_ALLOCATION_REPORT'],
  // 27 December release (row C39): the one step for all of its reader changes.
  'extract_filing.py@2026-12-27a': ['RHP', 'DRHP', 'PROSPECTUS', 'PRICE_BAND_AD', 'ANCHOR_ALLOCATION_REPORT'],
  // Advert holding, market cap and wrapped borrowings (PR 2341 put back).
  'extract_filing.py@2026-12-30a': ['RHP', 'PROSPECTUS', 'PRICE_BAND_AD'],
  // Half-year ratio columns are not a full year (2B.12).
  'extract_filing.py@2026-12-31a': ['RHP', 'DRHP', 'PROSPECTUS'],
  // Anchor investor names read whole, or blank (2B.11).
  'extract_filing.py@2026-12-31b': ['ANCHOR_ALLOCATION_REPORT'],
  // Continued KPI tables and predecessor per-share figures.
  'extract_filing.py@2027-01-02a': ['RHP', 'DRHP'],
  // The predecessor statement.
  'extract_filing.py@2027-01-02b': ['RHP', 'DRHP'],
};

function deriveRereadFloors(changes: Readonly<Record<string, readonly string[]>>): Record<string, string> {
  const floors: Record<string, string> = {};
  for (const [version, types] of Object.entries(changes)) {
    for (const type of types) {
      const key = type.toUpperCase();
      if (floors[key] === undefined || version > floors[key]) floors[key] = version;
    }
  }
  return floors;
}

export const REREAD_SINCE_BY_TYPE: Readonly<Record<string, string>> = deriveRereadFloors(EXTRACTOR_VERSION_CHANGES);

const EXTRACTOR_VERSION_PREFIX = 'extract_filing.py@';

/** The oldest recorded version at which a COMPLETED document of `type` counts as read. */
export function rereadSinceFor(type: string, version: string = EXTRACTOR_VERSION): string {
  // A caller passing its own version (tests, a pinned run) keeps exact-match semantics.
  if (version !== EXTRACTOR_VERSION) return version;
  return REREAD_SINCE_BY_TYPE[type.toUpperCase()] ?? REREAD_SINCE_DEFAULT;
}

/** true when `recorded` is an extract_filing.py version at or after `floor` (the '@' suffix orders as a string). */
export function versionAtLeast(recorded: string | null | undefined, floor: string): boolean {
  if (!recorded || !recorded.startsWith(EXTRACTOR_VERSION_PREFIX) || !floor.startsWith(EXTRACTOR_VERSION_PREFIX)) {
    return recorded === floor;
  }
  return recorded.slice(EXTRACTOR_VERSION_PREFIX.length) >= floor.slice(EXTRACTOR_VERSION_PREFIX.length);
}

/**
 * #1498 follow-up (OD-171 amended, SPEC CHANGE under owner delegation, reversible): the moment the DOC
 * fetcher's CURRENT answer logic is considered live. A change to how the DOC fetcher answers from a
 * document's record counts like a re-read of that document: a DOC-ranked plan row last attempted BEFORE
 * this moment, whose document (of the type the DOC rank reads) holds a non-empty record read at or above
 * its type's re-read floor, is offered once more by the claim query's receipt re-open leg. The attempt
 * stamps last_attempt_at past this moment, so the row is offered at most once per value (no loop, no timer).
 *
 * Set to 2026-10-03T08:00:00Z (13:30 IST), the staging window that first served #1504 (F-240: an empty
 * unowned column answered from the document's own record). Rows the older fetcher answered CHECK_FAILED
 * from a record it could not use were never asked again, because #1501's leg fires only on a re-read
 * after the last attempt (staging: nityas-gems-and-jewellery-ltd ipos.objectives).
 *
 * A future change to the DOC fetcher's answer logic bumps this value in the same change (an ISO UTC
 * instant at or after the change reaches the environment); leaving it unchanged re-asks nothing.
 */
export const DOC_FETCHER_LOGIC_SINCE = '2026-10-03T08:00:00Z';

/** The claim query's fetcher-change input: the marker and, per document type, the re-read floor a record must be read at. */
export interface DocFetcherChangeReask {
  since: Date;
  /** Upper-case document type -> the oldest extractor version whose record counts as current. A type absent here re-asks nothing (fail closed). */
  currentVersionFloors: Record<string, string>;
  /** `table.field` -> ISO instant the field's website reader last changed (see FIELD_READER_LOGIC_SINCE). */
  readerChanges?: Record<string, string>;
}

/**
 * E-timeline-reread-stage-gate (ARCH-3): when the answer logic of a field's WEBSITE reader last changed,
 * `table.field` (the plan row's snake_case key) -> ISO UTC instant. A plan row for the field in EXHAUSTED,
 * CHECK_FAILED or NOT_AVAILABLE_YET, last attempted before the instant, is re-asked once by the claim query's
 * reader_changed leg. EXHAUSTED is terminal and had no other way back, so a reader fix never reached the IPOs
 * the old reader had settled "not here" (prod 2026-12-18: Sobo Films, Meta Tech refund/credit dates after PR 1910).
 *
 * A reader fix puts its field here in the same change, with an instant at or after the change reaches the LAST
 * environment (production): an instant earlier than a deploy misses rows an environment still on the old reader exhausted in between; a field not listed re-asks nothing. Starting entries: the Chittorgarh timetable readers of PR 1910.
 */
export const FIELD_READER_LOGIC_SINCE: Readonly<Record<string, string>> = {
  'ipo_details.basis_of_allotment_date': '2026-12-18T09:00:00Z',
  'ipo_details.initiation_of_refunds_date': '2026-12-18T09:00:00Z',
  'ipo_details.credit_of_shares_date': '2026-12-18T09:00:00Z',
};

/**
 * Builds the fetcher-change input for every document type the DOC rank reads (`receiptDocTypes`
 * values). Pure: the floors are `rereadSinceFor`, the floor F-240's fetcher judges a record "current" by.
 */
export function buildDocFetcherChangeReask(
  receiptDocTypes: Record<string, readonly string[]>,
  since: string = DOC_FETCHER_LOGIC_SINCE,
  readerChanges: Readonly<Record<string, string>> = FIELD_READER_LOGIC_SINCE
): DocFetcherChangeReask {
  const at = new Date(since);
  if (Number.isNaN(at.getTime())) throw new Error(`DOC_FETCHER_LOGIC_SINCE is not an ISO instant: ${since}`);
  const currentVersionFloors: Record<string, string> = {};
  for (const types of Object.values(receiptDocTypes)) {
    for (const t of types) currentVersionFloors[t.toUpperCase()] = rereadSinceFor(t);
  }
  return { since: at, currentVersionFloors, readerChanges: { ...readerChanges } };
}
