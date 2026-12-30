# Module 1 spec: Write path (M-WRITE)

**The original is the page: <https://claude.ai/artifact/BS57Mb4zp1HNCXnT6W8ru1>.** This file is only a pointer, kept because other files link to it. Read and change the spec on the page; write nothing here (D214, 28 Dec 2026).

A branch that added lines here and now conflicts: move those lines to the page and keep this file as it is.

## 0. Every field, every source

On the page: <https://claude.ai/artifact/BS57Mb4zp1HNCXnT6W8ru1#0-every-field-every-source-workflows-2a-2b-5-6>

## 1. Source order

On the page: <https://claude.ai/artifact/BS57Mb4zp1HNCXnT6W8ru1#1-source-order>

### 1.1 One rule and one order table (A: D202, 28 Dec 2026, confirming D63)

On the page: <https://claude.ai/artifact/BS57Mb4zp1HNCXnT6W8ru1#11-one-rule-and-one-order-table-a-d202-28-dec-2026-confirming-d63>

### 1.2 What production follows today

On the page: <https://claude.ai/artifact/BS57Mb4zp1HNCXnT6W8ru1#12-what-production-follows-today>

### 1.3 What stands from D146 and D147 (A, 26 Dec 2026)

On the page: <https://claude.ai/artifact/BS57Mb4zp1HNCXnT6W8ru1#13-what-stands-from-d146-and-d147-a-26-dec-2026>

### 1.4 Open for the coordinator (not settled here)

On the page: <https://claude.ai/artifact/BS57Mb4zp1HNCXnT6W8ru1#14-open-for-the-coordinator-not-settled-here>

## 2. Rules for a single value

On the page: <https://claude.ai/artifact/BS57Mb4zp1HNCXnT6W8ru1#2-rules-for-a-single-value-workflows-2a-4-5-6-11>

## 3. Admin edits (A: D13, D31)

On the page: <https://claude.ai/artifact/BS57Mb4zp1HNCXnT6W8ru1#3-admin-edits-a-d13-d31-workflow-8>

## 4. Locks and older IPOs

On the page: <https://claude.ai/artifact/BS57Mb4zp1HNCXnT6W8ru1#4-locks-and-older-ipos-workflow-11>

### Withdrawn (OD-388, 26 Dec 2026, narrowed 28 Dec)

| Case | Cause | Expected result | Test |
|---|---|---|---|
| Withdrawn after bidding, gone from both boards | The board readers cannot see it | WITHDRAWN set by itself on the OD-388 facts, only for IPOs closed within 7 days; lifted if an exchange record appears | `withdrawal.test.ts`, `withdrawal-job.integration.test.ts` |

## 5. New page fields (D51 to D59, D62)

On the page: <https://claude.ai/artifact/BS57Mb4zp1HNCXnT6W8ru1#5-new-page-fields-d51-to-d59-d62-workflows-4-6-11>

## 6. Switching the checks on (A: D50, D64)

On the page: <https://claude.ai/artifact/BS57Mb4zp1HNCXnT6W8ru1#6-switching-the-checks-on-a-d50-d64-workflow-4>

### 2.1 A one-day exchange window never replaces a longer one (OD-389)

- **Case:** BSE's record for Utazzo Services stated open and close 24 Dec 2026; the page and the final prospectus state 28 to 30 Dec.
- **What the case turned out to be:** BSE notice 20261224-47 (24 Dec) says the issue, due 28 to 30 Dec, is postponed. The record's Notes, Remarks and Public_Notices are blank. This rule keeps the stored window and does not decide postponement: a person sets Postponed. Reading BSE's notices automatically is on hold (row E-postponement-notice-missed).
- **Cause:** the exchanges rank first for dates, a repeated exchange value releases the hold on a live IPO, and the record write doors did not look at the length of the window. Without this rule one read turned the status to Closed and the third replaced the dates, over website and document values.
- **Expected result:** the stored dates and status stay. A correction notice, a document or an admin can still move them. Offers for sale, rights and debt issues are not judged. A refusal is logged only: an open `data_conflicts` row on a date field would hold the Upcoming to Open and Open to Closed moves.
- **Where:** `one-day-exchange-window.ts` (scraper orchestrator before admin-held fields are filtered, persister and consolidation doors, NSE field walk, NSE opening-day); `bse-bidding-window.ts` (BSE field walk, BSE opening-day).
- **Test:** `one-day-exchange-window.integration.test.ts` (first and third read), `one-day-exchange-window.test.ts`, the NSE walk and opening-day tests.
- **Not covered:** a new IPO first seen with a one-day window on a record write door, having nothing to compare with.

## 7. Pending items

On the page: <https://claude.ai/artifact/BS57Mb4zp1HNCXnT6W8ru1#7-pending-items-workflows-4-6-8-11>

## 8. Keeping this current

On the page: <https://claude.ai/artifact/BS57Mb4zp1HNCXnT6W8ru1#8-keeping-this-current>

## 9. Faults found on real pages since 23 December 2026 (D164)

On the page: <https://claude.ai/artifact/BS57Mb4zp1HNCXnT6W8ru1#9-faults-found-on-real-pages-since-23-december-2026-d164-workflow-13>

## 10. Faults proven by running the live code (D197)

On the page: <https://claude.ai/artifact/BS57Mb4zp1HNCXnT6W8ru1#10-faults-proven-by-running-the-live-code-d197-workflow-13>
