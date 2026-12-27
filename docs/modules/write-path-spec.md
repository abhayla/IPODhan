# Module 1 spec: Write path (M-WRITE)

The one home for what module 1 must do (OD-380). It includes the merge rules (which source wins) and the value contract. The thread brief is [write-path.md](write-path.md); decisions already written in full as OD rows in [the pull-model spec](../design/data-sourcing-pull-model.md) are pointed to, not repeated.

State checked 26 Dec 2026: main `2f77f146`, production `72394a323997`. Server switch values are read from the release pre-flight where it prints them, and otherwise inferred (marked).

Words used below. **Live**: decides what is stored today. **Shadow**: runs and logs, changes nothing. **Off**: built, switched off. **Not built**. **Not checked**: the code was not read for this rule.
Who: **A** = Abhay's decision. **C** = coordinator's decision as owner. **P** = proposed, approved by nobody.

## 1. Source order

### 1.1 Agreed order (A: D26 to D30, D63; hold C: OD-263)

One order per IPO for every field, the IPO's own exchange first. A mainboard IPO uses the designated stock exchange printed in its RHP (D27); if NSE and BSE disagree it is flagged and a note may show both. NSE SME has no BSE source and BSE SME has no NSE source (D22). "Adv/corr" is the price band advert, corrigendum or addendum. CG is Chittorgarh.

| Field family | NSE mainboard | BSE mainboard | NSE SME | BSE SME |
|---|---|---|---|---|
| Dates (D26): open, close, allotment, refund, listing | NSE, BSE, adv/corr, RHP, CG | BSE, NSE, adv/corr, RHP, CG | NSE, RHP/corr, CG | BSE, RHP/corr, CG |
| Price (D28): band, lot, minimum amount | NSE, BSE, adv/corr, RHP, CG | BSE, NSE, adv/corr, RHP, CG | NSE, adv/corr, RHP, CG | BSE, adv/corr, RHP, CG |
| Everything else (D29): size, fresh, OFS, issue type, face value, lead managers, registrar, listing price, status, new page fields | NSE, BSE, adv/corr, RHP, DRHP, CG | BSE, NSE, adv/corr, RHP, DRHP, CG | NSE, adv/corr, RHP, DRHP, CG | BSE, adv/corr, RHP, DRHP, CG |

- Book-built IPOs: the final prospectus wins issue size, fresh and OFS (D30, A).
- **Issue size is the exception to "exchange first"** (D137, A, 26 Dec 2026, OD-385): the offer document comes first, the exchange is only a cross-check, and a mismatch raises an alert. D30 still holds. Built: the exchange figure is never stored. Partly built: a disagreeing exchange figure is logged as a conflict and reaches the admin alert scan, but it is shares offered times the floor price (without the anchor portion from the open day), so it is not yet a like-for-like check.
- A corrigendum is not applied on its own: it opens a review item and its value is written as an admin value (OD-90, design log D128). Read "adv/corr" in the table with that limit.
- The exchanges print no issue size. Their figure is shares times floor price and is never stored as issue size; a rights issue is the exception (OD-263(2), live with the switch off too).
- While an exchange and the filed RHP, corrigendum or addendum disagree on band, lot or face value, the document is shown (OD-263(3), C). The advert and the prospectus hold nothing.
- Status stays date-based, and listing exchanges, board, name and slug are not ordered (OD-263, C).
- Board known, venue unknown: the stricter SME set applies; board unknown: venue fields stay awaited (D21, A).
- Refund and credit-of-shares dates are never derived. The offer document is not a source for them (OD-269).

### 1.2 What production follows today

**Production does not follow D63.** It ranks by `scraper/src/config/field-priority-matrix.ts`, one order for all boards. `ENABLE_RANK_TABLE_ORDER` is unset on production (inferred: no `[rank-order report]` line in the production scraper log read 26 Dec, run 51901891966, and no server paste is recorded), and staging runs it in report mode (inferred from report lines, same day). `ENABLE_POLICY_WRITER` is off on production (release pre-flight 51796907806), so `field-manifest.json` takes over nothing there.

| Field | Production order today | Differs from agreed |
|---|---|---|
| Price band | admin, offer documents, NSE, BSE | yes: document is above the exchange |
| Lot size | admin, offer documents, BSE, NSE | yes |
| Face value | admin, offer documents (latest final filing), NSE, BSE, CG | yes |
| Issue size | admin, offer documents, CG (exchange figure never stored) | mostly the same |
| Issue type | admin, offer documents, NSE, BSE, CG | yes |
| Open, close, listing date | admin, NSE, BSE first | close; the advert and BSE-mainboard order are not modelled |
| Allotment date | admin, NSE, BSE, offer documents (a retired source is listed first) | close |
| Registrar, lead managers | admin, offer documents, NSE, BSE | yes |

A newer document outranking an older one is an ordering inside "offer documents" (OD-30, OD-154), not a different source order.

The admin screen for rank tables (D31) edits the tables that the switch reads. **While the switch is off, an edit there changes no live value.**

## 2. Rules for a single value

| Rule | Who | Where it holds today |
|---|---|---|
| D4, D7, D8, D34: every source goes extract, schema check, database. One row per source per IPO holding only its latest answer (value, status, page, quote); one final row per IPO; each final field records which source won | A | Table `ipo_source_rows` exists; admin and legacy rows are filed; scraper sources filing them: not checked. `field_sources` records the source per field today |
| D5, D10: values live in the database and are kept after close; no change log of values | A | Live |
| D25: every answer is Stated, Not printed, Not found or Failed; only Stated may set or change a value; the others are retried and flagged after 1 day on a live IPO | A | Contract built; 1-day flag not checked |
| D2: NSE and BSE never overwrite each other by whichever ran last | A | Not checked in the live merge |
| D14: a top value that fails its check gives way to the next source that passes, and the failed source is flagged; if none passes the field is awaited | A | Shadow |
| D15: silence or a failed fetch never blanks a value; an explicit newer value from an equal or higher source replaces it | A | Shadow; live merge not checked |
| D16: linked groups come from one source: price (band, lot, minimum), dates, size (fresh + OFS = size) | A | Shadow |
| D17: a one-end band never overwrites a full band; a lone final price is its own claim; a single price shows as fixed only if the source says fixed price | A | Shadow |
| D18: for lists the top source's whole list wins; names are normalised and never dropped for an odd form; extra names elsewhere are flagged, not added | A | Shadow |
| D19: equal rank goes to the later filing date, never fetch time; unknown date with disagreement is awaited and flagged | A | Shadow |
| D22: a new claim recomputes only that IPO's affected fields at once; a nightly recompute flags mismatches and never fixes silently; a rank-table change never silently changes past IPOs | A | Not checked; bulk recompute of past IPOs not approved |
| D33, D36, D48 (OD-257): document values carry page and quote and the number must be in the quote; web and API values carry link and fetch time; reject, never auto-correct | A | Shadow |
| D35: a source row is rejected without an IPO match, source type, link, date or "date unknown", file fingerprint for documents, and read time | A | Built in the contract |
| D37: only limits verified from primary regulation text may reject a value; others only flag; limits live in the `regulatory_limits` table | A | Shadow |
| D24: three locks against bypass: database permission, a CI check on direct writes, a nightly mismatch flag | A | CI check live; permission built, not applied; nightly recompute flag not checked |
| OD-391: a scanned (OCR or mixed) reading never replaces a compliance officer name, email or phone a text page gave; it may fill an empty one under OD-307; a newer text reading replaces it | Coord | Filing persister (`filing-persister-scanned-contact.test.ts`) |

## 3. Admin edits (A: D13, D31)

- An edit needs a reason, is stored as its own ADMIN row and wins over every source.
- **A newer NSE or BSE value for dates, listing price or status replaces it and alerts Abhay; our own calculated status never replaces an admin value** (D13, confirmed by D136, A, 26 Dec 2026, OD-384). This ends the conflict between D13 and OD-106, OD-117 and PR 2309.
  - Built (`exchange-override.ts`): the replacement and alert for date fields, released only by the top-ranked exchange that states the field (OD-141). The exchange readers serve open and close dates only (OD-152, F-212; not re-checked).
  - Not built: the replacement for status, listing price, and the other dates.
  - PR 2309 (not merged) covers the second half: the status updater keeps an admin status and alerts once a day.
- Repair tools write as ADMIN rows carrying the tool name (D13, D24). Not all do: see pending item 5.
- Rank tables: only Abhay or a named admin, with a reason and a preview; four rule sets; a change can cover a whole rule set, one IPO or a group; production is the one writable home and staging is synced from it.

## 4. Locks and older IPOs

- D20 (A), OD-381: IPO detail fields lock 7 days after listing. After that only NSE or BSE (dates, listing price, status) or an admin with a reason may change them, and the change is flagged. Market price is never locked. Later decisions also approve some writes after that point (OD-296 Chittorgarh fill up to 30 days after close, OD-309 replacing or blanking unproven figures, OD-344 first read of a linked RHP or prospectus). They stay allowed; how an enforced lock lets them through must be settled before it is enforced (open). **Shadow only:** `listing-lock.ts` counts hits and nothing is refused, even on a door that is enforced.
- D49 (A): the one-time legacy cleanup may pass the lock only to fill a blank.
- D23 (A): old locked IPOs get one Chittorgarh read. The stored value is kept as a LEGACY row; a blank is filled; a difference goes to a review list.
- D58, D64 (A): new page fields apply forward only, and the blank fill runs only for IPOs closed in the last month. Older IPOs wait until Abhay asks.

## 5. New page fields (D51 to D59, D62)

- A, D56: issue size in shares comes from the document, never rupees divided by price; rejected if shares times the upper band differs from the rupee size by more than one lot. Every new field passes the same validator and gate as any other; a coverage check fails CI for a field with no schema, check or rank row.
- A, D58: forward only (section 4). D63: same source order as every other field.
- C: D51 (15 stored, 5 computed at read time), D57 (child tables for repeating shapes, columns for single values, each child row carries its source row), D59 (OD-268, subscription order and no fall back to CG after an exchange reading).
- C, marked proposed in the design log and built as written: D52 (document-only fields rank RHP over DRHP; its "Chittorgarh never fills" part is replaced by D94), D53 (write checks), D54 (refresh and the 7-day lock), D55 (contract shape), D62 (tolerances: reject sums off by 0.5% and shareholding off by 0.05 points; flag EPS off by 5%, balance sheet by 1%).
- Module 1 does not own how documents are read or how Chittorgarh fills blanks: see module 3's spec and OD-296.

## 6. Switching the checks on (A: D50, D64)

Doors switch from shadow to enforce one group at a time: main merge, documents, fill jobs, status, admin (`WRITE_GATE_ENFORCE_<GROUP>=enforce`; a later group is ignored until every earlier one is on). A group switches only after a staging cycle with 0 wrongful refusals and a 400-day comparison no worse. Rollback is flipping that group back. The database permission lock comes last. Each switch and the database paste go to Abhay.

Doors in no group stay shadow whatever the group flags say (`door-enforcement.ts`, `UNGROUPED_DOORS`), so enforcing all five groups does not block every write. The new page fields have their own switch, `WRITE_GATE_ENFORCE_NEW_FIELDS`, which makes their checks refuse.

## 7. Pending items

**Approved 26 Dec (A): D136 and D137. Their unbuilt parts are not yet ranked. The order and timing of the table are proposed (P), not approved:** items 1 to 3 can put a wrong value on a page, so they would run beside module 3, one at a time, with no switch before Monday 28 Dec; 4 and 5 wait until module 3 is finished.

| # | What is left | Depends on | Test that proves it | Who flips | What a reader can see wrong until then |
|---|---|---|---|---|---|
| 1 | Source order (D63): list the values report mode would change on current IPOs, show Abhay, switch staging on, then production | A clean changed-values list | `source-order.test.ts`; nightly `d_source_order_exceptions` at 0 on staging with the switch on | Abhay (server line `ENABLE_RANK_TABLE_ORDER=on`) | Section 1.2 rows marked "yes": a band, lot, face value, registrar or lead manager list from a lower-ranked source |
| 2 | Block bad writes: main merge first, then each group; new page fields by `WRITE_GATE_ENFORCE_NEW_FIELDS` | Item 1 is not required. Documents group waits: its staging and production counts show writes it would refuse for missing quotes | One staging cycle per group with 0 wrongful refusals, then the 400-day comparison | Abhay, one server line per group | A value that fails a check (cut-off number, impossible price) is still stored |
| 3 | Protect admin-locked values in the database: PRs 2306, 2308, 2309, 2310, reviewed, not merged; release after 27 Dec, log mode | The 27 Dec release | Staging schema reading shows `LOCK_GUARD PASS 9/9: mode=log`; a held status raises one alert | Abhay for enforce | A value an admin locked can be overwritten by a writer outside the door |
| 4 | 7-day lock: decide blank fills against changes, cover detail and child tables and writes inside a transaction, build the refusal | A few days of shadow lines showing no good update would stop | `listing-lock.test.ts` plus a failing test for the refusal | Abhay | A late source read changes a listed IPO's details |
| 5 | Run stored values through the checks (dry run, then blank failures to "awaited" for current and last-month IPOs); move the remaining direct writers behind the door (recount the 18 Dec list of 33); then apply the database lock | Item 2 trusted to block | Before and after counts; after the lock a direct write by another database user fails | Abhay (database paste, `write-path/w12-db-lock-paste.md` in project files) | Wrong values stored before the checks stay on the page |

## 8. Keeping this current

Section 2 and the tables above list every module 1 decision by its D number. The daily check already has to report specs that are behind (D77): it should compare the tracker's `designlog` entries for M-WRITE, M-MERGE and M-CONTRACT with the D numbers in this file, and report any number that is missing. (P: not wired yet.) A PR that changes a rule here edits this file in the same PR.

Decisions about process, not behaviour, and so not restated: D1 (no build before approval), D3 and D6 (answered by D31), D9 (the four rule sets, section 1.1), D11, D32 (document test set, module 3), D65. D60 is replaced in order by D63 and OD-269; D61 belongs to module 3.

## 9. Faults found on real pages since 23 December 2026 (D164)

Each line is a rule with its proof: the expected result holds for every IPO. State read 26 Dec 2026, 15:00 IST, against production `72394a3239` and release C39 (PR 2334); release C38 went live later on 26 Dec (`bb49d69791`), and its states read "live". A test under "PR n" exists only on that branch. Review-only cases say so. A PR that fixes a data fault adds or updates its line here.

| Case | What went wrong | Cause | Expected for every IPO | Test that proves it | State | Row |
|---|---|---|---|---|---|---|
| Ecofuel, part-year column | A filled column can be blanked on a second pass | Fill and document writer disagree on the mark | A filled value survives later passes | `chittorgarh-value-fill-plan.test.ts`: lets only the prospectus decide where one holds the figure | PR 2323, after 27 Dec | E-fill-rounding-warnings |
| Issue size | A stale exchange update can blank a stored size | Stored value returned from an old snapshot | A source that states nothing never blanks a value | `issue-size-stale-snapshot.integration.test.ts`: persister: | live | E-exchange-size-stale-blank |
| Shree TNB, Dhanwel, open and close dates | A document re-read put the original bid dates over the revised ones | Matrix ranked DRHP above Chittorgarh for dates | A document is not a source for bid dates once a later source revised them | `document-bid-date-guard.test.ts`: holder | live | E-reread-overwrites-dates |
| Dates (review) | A date a document filled cannot be corrected by Chittorgarh while live | No source recorded; Chittorgarh ranks last | Every written value records its source | no test yet | not fixed | E-document-filled-date-held |
| Twinkle Papers, bid dates | BSE says 29-30 Jun, page says 26 Jun to 3 Jul | Not traced | The exchange record decides or the pair is flagged | no test yet | not fixed | E-twinkle-papers-dates |
| Bid dates | BSE's same-day window could replace the bidding dates | Open and close taken one at a time | Dates are taken only as a valid window | `field-plan-walk-bse-same-day-window.integration.test.ts`: control: BSE still moves its own window (a postponement) | release C39 (27 Dec) | E-bse-same-day-dates |
| Split and bonus rows (review) | An admin-locked date or note is overwritten | Writer has no lock check | No writer changes an admin-locked value | `admin-lock-writers.integration.test.ts`: a lock on either half of the share action keeps both halves | PR 2306, after 27 Dec | E-shareaction-lock-overwrite |
| Document filing date (review) | An admin-corrected date is overwritten | Lock stored under another key | Same | `admin-lock-writers.integration.test.ts`: filing date, by id and by RHP type | PR 2306, after 27 Dec | E-filingdate-lock-overwrite |
| Recent IPOs, detail fields | 82 scan-only values written into empty columns on 11 IPOs | The hold ran on one writer path only | Every writer holds a scan-only value | `filing-persister-ocr-blank-hold.test.ts`: holds OCR-only values out of empty ipos and ipo_details columns, and keeps the receipt | live | E-ocr-blank-hold |
| Filled figures (made-up input) | Chittorgarh fill can show a figure that contradicts the RHP | Fill wrote when draft, RHP and page all differed | The fill writes nothing that contradicts a filing | `chittorgarh-value-fill-plan.test.ts`: writes nothing where the draft, the RHP record and the page all differ | live | E-cg-fill-draft-conflict |
| TMC, debt to equity | 0.13 (net) shown as debt to equity (0.66) | Chittorgarh's label covers both | An ambiguous label is not filled | no test yet | live | E-cg-net-debt-equity |
| Offer figures (review) | Fill has no lock and ignores refused numbers | Review warnings | The fill respects locks and refusals | `chittorgarh-offer-fill.integration.test.ts`: does not write a discount a document check refused (R-PR2171 W1) | live | E-cg-offer-fill-warnings |
| Subscription | Labelled Final too early, or a time no source gave | Fetch time stamped as source time | Final only after the last day; time only as the source gave it | `final-subscription-marks.test.ts`: is false on the close day in India | live | E-final-subscription-time-label |
| Final subscription totals | 4 to 10% under Chittorgarh | Exchange counts shares at the floor price | The page says which basis it uses | no test yet | live | E-final-sub-base-difference |
| Subscription table | QIB, NII, retail 0.00 while total is above 1x | Fallback stored 0 for categories never read | A category never read is blank, not 0 | `chittorgarh-sme-category-fill.test.ts`: never replaces a figure that is there, a real zero included | live | E-subscription-zero-with-total |
| Fixed-price SME subscription | BSE returns zero, page has no figure | Wrong BSE table read for this issue type | Read the table the BSE page itself uses | `bse-subscription-sme-table.test.ts`: computes the total on the whole issue | released, not working: Meta Tech Ventures shows no subscription (26 Dec), cause not proven | E-sub-bse-fixed-price-zero |
| SME and two-exchange subscription | Market maker counted in NII; BSE-only bids shown (Supreet 0.88x for 2.00x) | NSE consolidated figure dropped | Show the consolidated figure without the market maker | `subscription-reading-rules.test.ts`: a gap that is not a market maker portion gives nothing (Nityas Gems, 0.7 | live | E-sub-nii-market-maker |
| 26 of 56 current IPOs, subscription table | Shares offered or bid blank | See row | Both counts shown where the exchange gives them | `subscription-share-counts.test.ts`: a category with a multiple and no counts is a gap | release C39 (27 Dec) | E-sub-counts-blank |
| Share counts (review) | A later document could overwrite the NSE market maker count | Source record kept the old type | The exchange-stated count is kept | `filing-persister-share-facts.test.ts`: keeps an exchange count whose source record still carries an older document type | live (21614fce) | E-share-nse-mm-overwrite |
| Share counts (review) | A fresh count saved as the whole offer | Reader took 'fresh issue of N' as the total | Check for an offer for sale first | `test_issue_share_facts.py`: test_a_printed_fresh_count_is_not_the_whole_offer_when_there_is_also_a_sale | live (21614fce) | E-share-doc-total-blank-fresh |
| A J Packaging, lead managers | A wrong stored name never heals after listing | The document answer is not applied after listing | The filing's list replaces a wrong stored one | `document-lead-manager-correction.test.ts`: writes the full name over a website short name and adds the missing co-lead | live | E-lead-manager-stale-rows |
| Lead managers | Case or order corrections not stored; drifted rows not repaired | Unchanged-field skip | Rows are rebuilt from the stored list | no test yet | not fixed | E-lead-manager-child-drift |
| Waterways, Aastha Spintex, CKK | Gain of -89% shown in the API after a split | API skipped the page's split rule | No gain across a split unless the ratio is proven | `PriceSinceListingSection.test.tsx`: says why no current price or gain is shown after a split | PR 2296, after 27 Dec | E-price-after-split |
| Listed pages, first week after a split | Old comparison could show a false fall | Split judged at last close | The comparison is withheld from the ex date | `post-listing-price-share-basis.test.ts`: is refused on the ex-date when no split is recorded yet | PR 2297, after 27 Dec | E-split-first-week-gap |
| Maruti Interior Products, price | Upper price 10 (the face value) | A rights issue stored as an IPO by an old BSE path | A board row that is not an IPO is never stored as one | no test yet | not fixed | E-price-band-face-value-maruti |
| Mehta Hitech, Matangi, valuation 'At floor' | Cap (offer) price shown as the floor price | Two old rows hold the offer price as floor; the writer refuses it since 23 Dec | A book-built single price writes neither end; old rows are blanked | `filing-persister-one-price-book-built.test.ts`: book-built cover, one price: neither end is written | live | E-round1-wrong-values |
| Lalbaba, Shriram and others (21 of 83 current pages), syndicate members | Advert body text, dates and job titles shown as member names | Two-column advert; every piece was stored as a name | Only firm names are stored and shown; anything else is blank | `LeadManagerSection.syndicate.test.tsx` | PR 2286, release C39 | E-subsyndicate-junk |
| Lalbaba, price band advert | The read's status, receipts and page text were not saved | One glued name made a receipt key over 200 characters and rolled the save back | One over-long name never loses a document's save | no test yet | not fixed (PR 2286 removes this trigger only, not proven on a re-read) | E-receipt-rowkey-too-long |
| Crystal Crop, Qualiance, allotment, refund and credit dates | Blank on a listed IPO (staging has them) | Not proven | A listed IPO's printed timetable dates are filled with no tool run | no test for the listed case | released, not working | E-W9-allotment-reader |
| Eco Fuel, Registered Office | Blank although the RHP is read (staging has it); 92 IPOs blank | Not proven | An address printed in a read document is stored | no test yet for this case | released, not working | A53 |
| Qualiance, lead managers | Page blank; 60 records name NSE as source and hold no name | Not proven | A source record is written only for a value that is stored | `consolidation-lead-manager-provenance.test.ts` | live, not working | E-fl-lm |
| Ujin, Travelstack, compliance contacts | Scanned price band advert's misread replaced the contact (cs@ujinpharma.com became cs@ujinphama.com) | A scan was allowed to replace a text-read contact | A scanned reading never replaces a text-read contact | `filing-persister-scanned-contact.test.ts`: keeps Travelstack's officer, email and phone against a MIXED reading | this PR | E-offer-doc-overwrites-final-amount |
| Defrail, Digilogic, Fractal Industries, Fractal Analytics, Gabion, Gaudium, Elfin, net worth and total assets (27 Dec) | A part-year figure shown with no period | An older run copied the part-year column; the OD-309 correction is on, but reads 10 older IPOs a run, latest close first, and had not reached them | The latest full-year figure; part-year reserves and borrowings blank | `chittorgarh-value-fill-plan.test.ts`: replaces a part-year balance figure with the latest full year, and blanks part-year borrowings | live; these IPOs waiting in the queue (27 Dec, 10:00 IST) | E-part-year-figures-28 |

Already stated in this spec, so not repeated: E-status-lock-ignored (§3).
