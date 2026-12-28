# Module 1 spec: Write path (M-WRITE)

The one home for what module 1 must do (OD-380). It includes collecting each source's value, the value contract and the merge rules (which source wins). **Every rule about source order lives here; other documents link here** (D200). The thread brief is [write-path.md](write-path.md); decisions already written in full as OD rows in [the pull-model spec](../design/data-sourcing-pull-model.md) are pointed to, not repeated.

State checked 26 Dec 2026: main `2f77f146`, production `72394a323997`. Server switch values are read from the release pre-flight where it prints them, and otherwise inferred (marked).

Words used below. **Live**: decides what is stored today. **Shadow**: runs and logs, changes nothing. **Off**: built, switched off. **Not built**. **Not checked**: the code was not read for this rule.
Who: **A** = Abhay's decision. **C** = coordinator's decision as owner. **P** = proposed, approved by nobody.

How a change is made (D200, 28 Dec 2026 IST): a new decision is written here the same day, before any code; a code change names the rule here that it follows, and if there is none the rule is written first (the two working rules are C). Facts about each field (its sources, checks and faults) are not copied here: they are in the [field sheet](https://claude.ai/artifact/SbjRMzyhE94UNRieJF3BRw). The goal and order of work are in the [approach document](https://claude.ai/artifact/G7E9idMZGw2UrZLuzpYvPc).

## 0. Every field, every source

Abhay's approach (D199, 28 Dec 2026 IST): for every field of all three IPO types, get the value from each of NSE, BSE, the offer documents and Chittorgarh, check each source's value separately, then decide which one is shown. A BSE SME IPO has no NSE source and an NSE SME IPO has no BSE source (D22). The order of work for building it is **proposed, not approved**. Code state read 28 Dec 2026 IST on production `561e1ed737`; server switches were not read from the server.

| # | Rule | Who | State |
|---|---|---|---|
| S1 | Every listed source is asked for every field it publishes, on all three types. Where it publishes none, the reason is recorded | A (D199; OD-103, OD-137) | **Partly live.** The field-by-field walk asks some fields. Its readers name about 22 of 43 listed NSE fields, 14 of 32 BSE and 20 of 87 Chittorgarh (counted by field name, approximate). No field lists all four sources in `field-manifest.json`. Reasons are stored only where no value is stored |
| S2 | Each source's answer is saved separately, the losing one too: one row per source per IPO (D4, D34) | A | **Not built for scrapers.** `ipo_source_rows` is written by admin edits only (and a legacy backfill that has not run). Losing answers are kept only in `field_sources.witnesses` (walk, on), `data_conflicts` and `previous_value`. On 7 current IPOs, 38 of 2,036 stored rows had two or more real answers |
| S3 | Collection extends the live walk; there is no second collector. An exchange's shares-times-floor figure is saved as a reading, never as issue size (OD-263(2)) | C | **Not built** |
| S4 | Each source's value is checked before it is saved (section 2: D4, D33 to D37) | A | **Partly.** NSE, BSE and Chittorgarh have a record-level check; documents have field checks; the write gate only counts (documents, fill jobs, status and admin enforce flags off; main merge and new fields not read) |
| S5 | The winner is picked from the saved answers, by the order in section 1. A top value that fails its check gives way to the next that passes (D14) | A | Rank tables built, **off** (section 1.2). Today each write is compared with the stored value |
| S6 | A better source that arrives later replaces the value (OD-73: a higher-ranked source; D15: an equal or higher source with an explicit newer value) | A | **Broken for price band and open date** while an IPO is upcoming or open (section 10, cases 1 and 2). D15 is shadow only |
| S7 | Readers see the winner. A disagreement is never shown to them; it is listed for the admin (OD-61, OD-63; D19) | A | Conflicts are logged and listed |
| S8 | Chittorgarh is the last step before blank, and only after a check (D94, D147, D202; section 1.3) | A | Fill jobs live. The contradiction and ratio check and the "From public sources" label are **not built** |

## 1. Source order

### 1.1 One rule and one order table (A: D202, 28 Dec 2026, confirming D63)

Abhay, 28 Dec 2026 IST: NSE and BSE for all fields wherever they can give a value, then the offer documents, then Chittorgarh.

**The rule, the same for every field: take the first source in the field's order that has a checked value.** An exchange counts only where it really gives that field and the value passes its check; otherwise the next source is used. One order per IPO: its own exchange, then the other exchange (mainboard only), then the offer documents, then Chittorgarh. A mainboard IPO's own exchange is the designated one printed in its RHP (D27). NSE SME has no BSE and BSE SME has no NSE (D22).

| Field group | 1st | 2nd | 3rd | 4th |
|---|---|---|---|---|
| Open, close, allotment, listing dates (D26; document rule in section 1.4) | own exchange | other exchange | offer documents (advert, corrigendum, RHP) | Chittorgarh |
| Refund, shares-credited, basis-of-allotment dates (never calculated) | own exchange | other exchange | offer documents (C for refund and credit) | Chittorgarh |
| Subscription (D59) | own exchange | other exchange | none | Chittorgarh, never after an exchange reading; freezes on the final table |
| Listing price | own exchange | other exchange | none | Chittorgarh |
| Price band, lot size, minimum amount, face value (D28) | own exchange | other exchange | offer documents | Chittorgarh |
| Lead managers, registrar, issue type | own exchange | other exchange | offer documents | Chittorgarh |
| Issue size, fresh issue, offer for sale (C) | offer documents | none | none | Chittorgarh; the exchange figure is a cross-check only |
| Financials, promoter holding | own exchange where it gives the value | other exchange | offer documents | Chittorgarh, only after the check in section 1.3 |
| Every other field | own exchange where it gives the value | other exchange | offer documents | Chittorgarh |
| Values we calculate (for example P/E, market cap) | our own calculation; its inputs follow the rows above | | | |

- Within the offer documents: the advert and corrigendum, RHP and prospectus order is in the [module 3 spec](document-reading-spec.md) section 2. A DRHP is not a source for dates or price (D26, D28).
- Issue size, fresh and OFS stay from the offer document because the exchanges print no issue size, only shares times floor price without the anchor portion (C reading of D202; D137, OD-385; OD-263(2)). Book-built IPOs: the final prospectus wins them (D30, A). A rights issue is the exception where the exchange product is the issue size. A mismatch raises an alert; today the disagreeing figure is logged as a conflict but is not yet a like-for-like check.
- **OD-263(3) is replaced (C, 28 Dec 2026):** while an exchange and the filed offer document disagree on band, lot or face value, the exchange value is shown and the difference is flagged. **Not built:** the code still holds the document's figure when the rank tables are on.
- **OD-269 is changed (C, 28 Dec 2026):** the offer document is the third source for refund, shares-credited and basis-of-allotment dates, as D26 says. Built (D203 fix 1); not yet live.
- **Tentative refund, shares-credited and basis-of-allotment dates (C, 28 Dec 2026):** a date the offer document prints as tentative counts only while the IPO's current schedule still matches that document. The close date must be known on both sides and equal, otherwise the tentative date fails. The allotment and basis-of-allotment dates are compared when both sides have them; a blank one neither passes nor fails. A failed date gives way to the next source. A different Chittorgarh date is flagged. D60's "Chittorgarh replaces the tentative date" is replaced. Built (D203 fix 1); not yet live.
- A corrigendum is not applied on its own: it opens a review item and its value is written as an admin value (OD-90, design log D128).
- Status stays date-based, and listing exchanges, board, name and slug are not ordered (OD-263, C).
- Board known, venue unknown: the stricter SME set applies; board unknown: venue fields stay awaited (D21, A).
- An admin value wins over every source, with the exception in section 3.
- D202 replaces D146's "our reader first" wherever the exchange also gives the value. D146's other rules stand (section 1.3).

### 1.2 What production follows today

**Production does not follow D63.** It ranks by `scraper/src/config/field-priority-matrix.ts`, one order for all boards. `ENABLE_RANK_TABLE_ORDER` is unset on production (inferred: no `[rank-order report]` line in the production scraper log read 26 Dec, run 51901891966, and no server paste is recorded), and staging runs it in report mode (inferred from report lines, same day). `ENABLE_POLICY_WRITER` is off on production (release pre-flight 51796907806), so `field-manifest.json` takes over nothing there.

| Field | Production order today | Differs from agreed |
|---|---|---|
| Price band | admin, NSE, BSE, offer documents | on main, not yet live (D203 fix 1) |
| Lot size | admin, NSE, BSE, offer documents | on main, not yet live (D203 fix 1) |
| Face value | admin, offer documents (latest final filing), NSE, BSE, CG | yes |
| Issue size | admin, offer documents, CG (exchange figure never stored) | mostly the same |
| Issue type | admin, offer documents, NSE, BSE, CG | yes |
| Open, close, listing date | admin, NSE, BSE first | close; the advert and BSE-mainboard order are not modelled |
| Allotment date | admin, NSE, BSE, offer documents (a retired source is listed first) | close |
| Registrar, lead managers | admin, offer documents, NSE, BSE | yes |

A newer document outranking an older one is an ordering inside "offer documents" (OD-30, OD-154), not a different source order.

The admin screen for rank tables (D31) edits the tables that the switch reads. **While the switch is off, an edit there changes no live value.**

### 1.3 What stands from D146 and D147 (A, 26 Dec 2026)

- The first priority is never to show incorrect data. Second, fix our reader by the root cause, for all IPOs. No page value comes from Claude or a paid service.
- A value we calculate comes from figures in the same document ([module 3 spec](document-reading-spec.md) section 3A).
- Chittorgarh is labelled "From public sources". For profit, reserves, net worth, borrowings and ratios it is used only if the figure contradicts nothing we hold and, for a ratio, can be reproduced from its own inputs (profit divided by net worth gives the printed return on equity). Otherwise blank with a reason. **Not built:** this check (only a P/E reproduction check exists, `readChittorgarhBackupPe`).

### 1.4 Coordinator rulings (C, 28 Dec 2026) and what stays open

- **A changed price band from the same exchange replaces the old band (changes OD-85):** it no longer holds the whole record when the record comes from the exchange and is proven to be the same IPO by that exchange's own number or symbol together with a matching company name or CIN. It replaces the old band and is flagged. Any other record with a different band is still held.
- **Documents and stored dates (answers OD-342 against D202):** an offer document may replace a stored open, close, allotment or listing date only when no exchange value passes its check.
- **Refund and shares-credited dates from documents:** every such date taken from an offer document counts as tentative.
- **A better source on a live IPO (D203 fix 1):** an upcoming or open IPO no longer holds the first price band or dates against a source that ranks higher (NSE against BSE only with the proof in the next bullet), and a date that would turn a correct timetable into an impossible one is still refused. Price band and lot size now rank NSE, BSE, then offer documents. The one-day rule that preferred the non-NSE date is removed (NSE dates are read by string arithmetic in every time zone, `nse-date-tz.test.ts`).
- **NSE and BSE need the same-IPO proof (narrows D202; coordinator ruling of 28 Dec 2026, 07:05 IST):** on an upcoming or open IPO, one exchange replaces the other's price band, lot size, open, close, allotment or listing date, or company name, only for a record proven to be the same IPO: the exchange's own number or symbol together with a matching company name or CIN. Without the proof the stored value stays and the difference is flagged. The name is included because the proof compares names.
- **An FPO record never passes the proof for an IPO** (same ruling). On a live IPO an exchange's FPO record cannot re-type the row either.
- **Open and close dates are a pair from one source** (same ruling): a record that could move one of them and not the other changes neither, and no consensus or date-order escape moves one date alone. An admin's date is a deliberate override and stands outside this rule.

Still open:

- **OD-129:** listing exchanges and board come from the offer document's listing sentence first. They are not ordered (OD-263), and the exchange feeds are used only before a document is read.
- **Equal rank:** OD-73 lets only a higher-ranked source change a set value; D15 lets an equal or higher source replace it with an explicit newer value (D19 covers two filings of equal rank).

## 2. Rules for a single value

| Rule | Who | Where it holds today |
|---|---|---|
| D4, D7, D8, D34: every source goes extract, schema check, database. One row per source per IPO holding only its latest answer (value, status, page, quote); one final row per IPO; each final field records which source won | A | Table `ipo_source_rows` exists; admin and legacy rows are filed; no scraper source files them yet (S2). `field_sources` records the source per field today |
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
| **One name check for every name field** (lead managers, registrar, market maker, officers and the like), every source and every IPO type. It judges what a name can look like, never a list of IPOs or companies. An entry that cannot be a name (phone number, email or web address, digits only, a lone joining word such as "and") makes that source's whole list fail: the next source is used, and a good stored list stays if no source passes. A partial list is never shown as complete. An entry that is only odd in form passes (D18), so "360 ONE WAM", initials and the one-word "Bigshare" pass. Test: section 10, case 7 | C | **Not built** |
| D24: three locks against bypass: database permission, a CI check on direct writes, a nightly mismatch flag | A | CI check live; permission built, not applied; nightly recompute flag not checked |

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
| 1 | Source order (D202): one name check for every name field and source; replace the OD-263(3) document hold; allow documents as third source for refund and credit dates; remove the live hold and the one-day tie-break (section 10, cases 1 and 2; both are already skipped where the source order gives a winner); list the values report mode would change on current IPOs, show Abhay, switch staging on, then production | A clean changed-values list | `source-order.test.ts`; nightly `d_source_order_exceptions` at 0 on staging with the switch on | Abhay (server line `ENABLE_RANK_TABLE_ORDER=on`) | Section 1.2 rows marked "yes": a band, lot, face value, registrar or lead manager list from a lower-ranked source |
| 2 | Block bad writes: main merge first, then each group; new page fields by `WRITE_GATE_ENFORCE_NEW_FIELDS` | Item 1 is not required. Documents group waits: its staging and production counts show writes it would refuse for missing quotes | One staging cycle per group with 0 wrongful refusals, then the 400-day comparison | Abhay, one server line per group | A value that fails a check (cut-off number, impossible price) is still stored |
| 3 | Protect admin-locked values in the database: PRs 2306, 2308, 2309, 2310, reviewed, not merged; release after 27 Dec, log mode | The 27 Dec release | Staging schema reading shows `LOCK_GUARD PASS 9/9: mode=log`; a held status raises one alert | Abhay for enforce | A value an admin locked can be overwritten by a writer outside the door |
| 4 | 7-day lock: decide blank fills against changes, cover detail and child tables and writes inside a transaction, build the refusal | A few days of shadow lines showing no good update would stop | `listing-lock.test.ts` plus a failing test for the refusal | Abhay | A late source read changes a listed IPO's details |
| 5 | Run stored values through the checks (dry run, then blank failures to "awaited" for current and last-month IPOs); move the remaining direct writers behind the door (recount the 18 Dec list of 33); then apply the database lock | Item 2 trusted to block | Before and after counts; after the lock a direct write by another database user fails | Abhay (database paste, `write-path/w12-db-lock-paste.md` in project files) | Wrong values stored before the checks stay on the page |

## 8. Keeping this current

Section 2 and the tables above list every module 1 decision by its D number. The daily check already has to report specs that are behind (D77): it should compare the tracker's `designlog` entries for M-WRITE, M-MERGE and M-CONTRACT with the D numbers in this file, and report any number that is missing. (P: not wired yet.) A PR that changes a rule here edits this file in the same PR.

Decisions about process, not behaviour, and so not restated: D1 (no build before approval), D3 and D6 (answered by D31), D9 (the four rule sets, section 1.1), D11, D32 (document test set, module 3), D65. D60 is replaced in order by D202 (with OD-269 as changed, section 1.1); D61 belongs to module 3. D146 and D147 are in section 1.3; D199 and D200 in section 0; D201 was replaced by D202 (section 1.1).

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
| Defrail, Digilogic, Fractal Industries, Fractal Analytics, Gabion, Gaudium, Elfin, net worth and total assets (27 Dec) | A part-year figure shown with no period | An older run copied the part-year column; the OD-309 correction is on, but reads 10 older IPOs a run, latest close first, and had not reached them | The latest full-year figure; part-year reserves and borrowings blank | `chittorgarh-value-fill-plan.test.ts`: replaces a part-year balance figure with the latest full year, and blanks part-year borrowings | live; six of seven still wrong on the live pages (27 Dec, 22:05 IST) | E-part-year-figures-28 |

Already stated in this spec, so not repeated: E-status-lock-ignored (§3).

## 10. Faults proven by running the live code (D197)

The production code (`561e1ed73`) was run on a separate database on 28 Dec 2026 IST with fed source records, 10 fields, all three types (project files `field-map/proof-by-test/RESULTS.md`). The offer-document reader was replaced by a fed object and the save step was real. Lot size, P/E, profit, promoter holding and retail reserved shares showed no fault. Cases 1, 2 and 5 are fixed and tested on main (D203 fix 1, `live-band-dates` and `tentative-document-dates` integration tests; not yet live). **The others have no test and are not fixed.**

| # | What happens | Cause | Expected for every IPO | Test to write |
|---|---|---|---|---|
| 1 | Price band, open date: the first value saved stays while the IPO is upcoming or open (NSE 102-107, then document 100-105, page keeps 102-107). The hold is released when both exchanges agree, when the held dates are impossible, on a same-exchange postponement and for the plan's first-ranked source. After close the higher source wins | `HIGH_VALUE_LIVE_HOLD` in `data-consolidation-service.ts` (band, open and close date; close date read in code, not run) | A higher-ranked source's value replaces the stored one (OD-73, D15). Breaks S6 | Upcoming and open IPO: higher source after lower one wins |
| 2 | Open dates one day apart: the source that is not NSE wins (NSE 24, Chittorgarh 23 saves 23; also seen with BSE 24 against 23) | `resolveTzSignatureTiebreak` (acts only when one side is NSE). The BSE case: **not traced**, possibly case 1 | The higher-ranked source wins (D26) | One day apart on each type: the exchange date is kept |
| 3 | Issue size from NSE or BSE is never saved, right or wrong | By design (OD-263(2), D137). The like-for-like mismatch alert D137 asks for is not built | Never stored as issue size; the reading is saved (S3) and a like-for-like mismatch raises an alert | Exchange reading is saved as a reading and alerts on a real mismatch |
| 4 | A BSE price band is not checked: "105-100" is saved as 100-105, and 100-130 on a mainboard IPO is saved | BSE sends no segment, so segment rules are skipped | Every source passes the same band check (D4, D34); a failing value gives way (D14) | Reversed and too-wide BSE band is refused on all types it serves |
| 5 | Refund, shares-credited and basis-of-allotment dates from the offer document are never saved | Exchange-stated fields are refused from documents (OD-269) | Saved from the document when the exchanges give none (section 1.1) | Document refund date is saved when no exchange states one, and never over an exchange date |
| 6 | A later wrong Chittorgarh refund date (before close) replaces a good one | The date check is shadow only | A value that fails its check never replaces a good one (D14) | Later refund date before close is refused |
| 7 | Lead managers from BSE and Chittorgarh are not cleaned: "022-2262 1234" and "and" are saved and shown | Only the document path cleans names | Every source's names pass the same check (section 2; D18, D34) | On each type and each name field: "022-2262 1234", "and" and an email address from any source are refused, that source's whole list fails, and a clean value from the next source is used (a good stored list stays if none passes); "360 ONE WAM", a name with initials and "Bigshare" pass |
| 8 | A later offer document does not replace a Chittorgarh lead manager list, on open or closed IPOs (a BSE list ranks above the document, D202) | **Not traced** | The higher-ranked source's whole list wins (D18) | Document list after a Chittorgarh list replaces it |
| 9 | A second RHP with a garbled lead manager list blanks the good list an earlier one gave | `final-refusal-clear` clears `ipos.leadManagers` (from the log) | Silence or a failed read never blanks a value (D15) | Garbled second RHP keeps the earlier list |
