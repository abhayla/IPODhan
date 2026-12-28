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

### Withdrawn (OD-388, 26 Dec 2026, narrowed 28 Dec)

| Case | Cause | Expected result | Test |
|---|---|---|---|
| Withdrawn after bidding, gone from both boards | The board readers cannot see it | WITHDRAWN set by itself on the OD-388 facts, only for IPOs closed within 7 days; lifted if an exchange record appears | `withdrawal.test.ts`, `withdrawal-job.integration.test.ts` |

## 5. New page fields (D51 to D59, D62)

- A, D56: issue size in shares comes from the document, never rupees divided by price; rejected if shares times the upper band differs from the rupee size by more than one lot. Every new field passes the same validator and gate as any other; a coverage check fails CI for a field with no schema, check or rank row.
- A, D58: forward only (section 4). D63: same source order as every other field.
- C: D51 (15 stored, 5 computed at read time), D57 (child tables for repeating shapes, columns for single values, each child row carries its source row), D59 (OD-268, subscription order and no fall back to CG after an exchange reading).
- C, marked proposed in the design log and built as written: D52 (document-only fields rank RHP over DRHP; its "Chittorgarh never fills" part is replaced by D94), D53 (write checks), D54 (refresh and the 7-day lock), D55 (contract shape), D62 (tolerances: reject sums off by 0.5% and shareholding off by 0.05 points; flag EPS off by 5%, balance sheet by 1%).
- Module 1 does not own how documents are read or how Chittorgarh fills blanks: see module 3's spec and OD-296.

## 6. Switching the checks on (A: D50, D64)

Doors switch from shadow to enforce one group at a time: main merge, documents, fill jobs, status, admin (`WRITE_GATE_ENFORCE_<GROUP>=enforce`; a later group is ignored until every earlier one is on). A group switches only after a staging cycle with 0 wrongful refusals and a 400-day comparison no worse. Rollback is flipping that group back. The database permission lock comes last. Each switch and the database paste go to Abhay.

Doors in no group stay shadow whatever the group flags say (`door-enforcement.ts`, `UNGROUPED_DOORS`), so enforcing all five groups does not block every write. The new page fields have their own switch, `WRITE_GATE_ENFORCE_NEW_FIELDS`, which makes their checks refuse.

### 2.1 A one-day exchange window never replaces a longer one (OD-389)

- **Case:** BSE's record for Utazzo Services stated open and close 24 Dec 2026; the page and the final prospectus state 28 to 30 Dec.
- **What the case turned out to be:** BSE notice 20261224-47 (24 Dec) says the issue, due 28 to 30 Dec, is postponed. The record's Notes, Remarks and Public_Notices are blank. This rule keeps the stored window and does not decide postponement: a person sets Postponed. Reading BSE's notices automatically is on hold (row E-postponement-notice-missed).
- **Cause:** the exchanges rank first for dates, a repeated exchange value releases the hold on a live IPO, and the record write doors did not look at the length of the window. Without this rule one read turned the status to Closed and the third replaced the dates, over website and document values.
- **Expected result:** the stored dates and status stay. A correction notice, a document or an admin can still move them. Offers for sale, rights and debt issues are not judged. A refusal is logged only: an open `data_conflicts` row on a date field would hold the Upcoming to Open and Open to Closed moves.
- **Where:** `one-day-exchange-window.ts` (scraper orchestrator before admin-held fields are filtered, persister and consolidation doors, NSE field walk, NSE opening-day); `bse-bidding-window.ts` (BSE field walk, BSE opening-day).
- **Test:** `one-day-exchange-window.integration.test.ts` (first and third read), `one-day-exchange-window.test.ts`, the NSE walk and opening-day tests.
- **Not covered:** a new IPO first seen with a one-day window on a record write door, having nothing to compare with.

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
