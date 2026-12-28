# Document reading (module 3, M-DOC): the full spec

> **Status: approved by Abhay, 26 Dec 2026 11:32 IST** (design log D132, D133 as changed by D147, D143, D145, D146, D147). Approved is not built: a rule below is live only where its entry says so. §2A lists what is not built.

Every field on the IPO page that comes from the offer documents, and every field module 3 is responsible for proving, for each IPO type. Short brief with code anchors: `docs/modules/document-reading.md`. Decisions with the owner's words: tracker `designlog/D<n>` (slug a9525931-8108-4ab2-adea-d312ef00780f). Spec rows: `docs/design/data-sourcing-pull-model.md` §0.0.1. This file is the one home for the module's behaviour; change it in the same PR as the code (rule `design-ssot.md`).

**Checked on 26 Dec 2026, about 11:00 IST:** code on `main` 2f77f146; production runs 72394a3239 (reader version 2026-12-24v; `main` is at 2026-12-26a). Blank counts are cells with no proven reason on the 56 current IPO pages (32 mainboard, 13 NSE SME, 11 BSE SME), measured 26 Dec 08:00 IST on production. Merged-but-not-live fixes are named per field. Where a fact was not traced in code it says so.

Marks: **[Abhay]** he decided. **[Coord]** the coordinator decided under owner mode. **[Open]** waiting for Abhay. **[Proposed]** not decided by anyone.

## 1. Goal and when it is done

- Read every possible field correctly from the IPO documents (DRHP, RHP, prospectus, price band advert, other IPO files), then get it live. Chittorgarh is a backup only. [Abhay D116]
- Every field has a correct value from a real source, never an assumed one, on mainboard, NSE SME and BSE SME. [Abhay D123]
- A blank passes only when its reason is proven for that IPO and field, **and** no other website shows a correct value for it. [Abhay D101]
- Current IPOs (open, upcoming, closed or listed since 24 Nov 2026) and every new one first; older IPOs later. [Abhay D100, D113]
- Keep checking and fixing causes until one full round shows no wrong value, no new cause and a proven reason for every blank; then check nightly. Count every table value, not only the 61 fields. [Abhay D125, D126]
- No paid API reads documents [Abhay D70]. Tests first [Abhay D69]. Reader changes release at most one reader version per release [Coord D117].

## 2. Rules that apply to every field

| Rule | Behaviour | Who |
|---|---|---|
| Source order | Which source wins is a module 1 rule: [module 1 spec, section 1](write-path-spec.md#1-source-order). This file covers only reading the documents. |
| Document order | Price-dependent facts: advert or corrigendum, then RHP, prospectus, DRHP. Post-issue facts: prospectus, corrigendum, advert, RHP, DRHP. A draft never outlives a final document that reads the field. | [Coord, `document-field-order.mjs`, OD-30, OD-156] |
| Chittorgarh (CG) | The last step before blank (§2A). Never replaces a document, calculated, exchange or admin value; ours replaces it automatically once read; written text (About, strengths) is never copied. Today in code: last-ranked value source for figures. | [Abhay D94, D146, D147; limits Coord D103, OD-296, OD-321] |
| Proven part-year copy | A stored full-year figure is blanked, never replaced, when the CG page's company name and opening date match, the figure equals that page's part-year column exactly and differs from its full-year figure; each blanked value is logged with its old value. Not live on `main`: PR 2211 is open. | [Coord D107, amends OD-252] |
| Never derived | Refund and credit dates; EBITDA; issue size in shares from rupees. | [Coord D60; Abhay D56] |
| Amounts after the close | An offer document prints "up to" amounts. Once the issue has closed, a stored issue size, fresh issue, offer for sale, share count after the issue, net offer or category share count that came from a website, an exchange or the final prospectus, or has no source record, is replaced only by the final prospectus or the exchange, and the difference is logged; an empty one may still be filled, except that an empty fresh or offer-for-sale leg beside a final issue size or final other leg takes a pre-final amount only when the legs add up to the final issue size. Share counts come from one document as a set: when one is kept, no other is taken from that document, and the reservation rows of the kept categories are left as stored while the other rows are written. This is an exception to D94 (the Chittorgarh row above), for final amounts after the close only: our own reading of a draft, red herring or price band advertisement does not replace them. Applies to the filing save and the field walk (`final-amount-guard.ts`). | [Coord OD-391] |
| Admin value | An admin-locked value is never overwritten; a newer document becomes a suggestion. | `newer-document-suggestions.ts` |
| Page and quote | Every document value carries its page and the quoted line. | [Coord D36, D56] |
| Blank wording | Exactly one of: Not announced yet · Not applicable to this IPO · Not stated in the offer document · The offer document's own figures do not agree (with page) · Not confirmed yet (means we failed). | [Coord OD-312, on D101] |
| Withdrawn or delisted | No blank reason shown; frozen. | `blank-reason.ts` |

## 2A. Where a value comes from, and its label

Which source wins (NSE or BSE, then offer documents, then Chittorgarh; D202) is in [module 1 spec, section 1](write-path-spec.md#1-source-order). What module 3 owns here: **our reader** takes every possible value from the offer document; a fault is fixed by its cause for all IPOs, never for one; no change breaks what already worked; read the existing code before changing it; no page value comes from Claude or any paid service [Abhay D146]. A value that had to come from Chittorgarh or stayed blank is logged as a reader fault and repeated faults are fixed first [coordinator's addition in the approved post].

**Source labels [Abhay D145, approved with the coordinator's additions 11:24 IST]:**
- From the document: "From the offer document". Calculated: "Calculated by IPODhan from the offer document". CG: "From public sources", never the site's name. Exchange: "From NSE" or "From BSE".
- One small line per block, with a mark only on a value whose source differs from its block. No line where there is no data. The label always comes from the stored source.
- A CG value is never under a label that says it comes from the offer document or the exchange [coordinator].

**Release check [Abhay D143]:** before each release, every value it changes on the current pages is compared with the filing or exchange and wrong ones are held back. This replaces his 5-value hand check (D71). After each release he gets 5 sample values with their PDF page; nothing waits for him.

**Not built:** step 4's contradiction and ratio check (only a P/E reproduction check exists, `readChittorgarhBackupPe` in `chittorgarh-detail-financials.ts`; CG profit and net worth per year are already fetched by `readChittorgarhFinancialPeriods` in the same file); ratio calculation (step 2 for NAV, return on equity, debt to equity); the labels (row E-hide-backup-source-name); the step 4/5 fault log. The reading path calls no Claude, AI or paid service (searched `scraper/src`, `scraper/scripts`, `web/lib`, `packages/shared/src` on 26 Dec).

**Existing page labels that could cover a CG value (on `main`, 26 Dec), all to change under E-hide-backup-source-name:**

| File and line (under `web/`) | What it says today |
|---|---|
| `components/ipo-detail/DocumentFinancialTables.tsx:22` | "From the offer document; some total assets and reserves come from a secondary IPO data source" (CG also fills ROE and NAV rows in `financial_statements`) |
| `components/ipo/charts/FinancialPerformanceCharts/index.tsx:276`, `utils.ts:493` | "Financial statements from the offer document"; "as stated in the offer document" |
| `components/ipo/ShareholdingSection.tsx:68` | "From the offer document" |
| `components/ipo-detail/CategoryReservationSection.tsx:269` | split "printed in the offer document or price band advertisement" |
| `components/ipo-detail/FieldProvenanceLine.tsx:34-41, 93-105` (used at `app/ipos/[slug]/page.tsx:811, 835, 904, 1026`) | one source for a whole block; a third-party value shows only "Updated <date>" |
| `components/ipo-detail/SellingShareholders.tsx:59` | names Chittorgarh |
| `components/ipo/AnchorInvestorsSection.tsx:338-341` | names Chittorgarh |
| `components/ipo/charts/SubscriptionDashboard/index.tsx:138-165, 188-189` | names Chittorgarh |
| `components/ipo/PeerComparisonTab.tsx:101-102` | "Data Source:" from a variable; not traced |

## 3. IPO types

| Type | What differs |
|---|---|
| Mainboard | Price band advert usually exists; anchor round usual; employee discount possible; no market maker. |
| NSE SME | Market maker; lot value Rs 50,000 to 400,000 (check band); NSE documents and anchor letter; CG is the third source. |
| BSE SME | As NSE SME, but BSE documents; several hosts fail from outside India; offer document often only on BSE or the company site. |
| Fixed price (mostly BSE SME) | One price, not a band; no anchor round; no QIB reservation; lot table has retail and HNI rows only. |

## 3A. Printed or calculated

**His direction [Abhay, 26 Dec 10:52 IST, cmsg_01CYghrDrn4xJyM1i1BJNyBpVNVsVNgAMR75YiA1tJjmqd]:** "if we don't agree with the value showed by Chittorgarh, we can create our own values ... if Chittorgarh can show a value, that means it can calculate the value. Then why we can't calculate the value?" So where we cannot take CG's figure, we work it out ourselves.

**Rules [Abhay D133, 10:56 IST; rule 5 replaced by D147 at 11:32 IST; none is built]:**
1. **Printed figures** (profit, reserves, net worth, borrowings and similar) are read, never calculated. If CG shows one and we do not, it is our reading fault and gets fixed; meanwhile step 4 of §2A may show CG's figure.
2. **Ratios:** the filing's printed ratio wins. Otherwise calculate from the filing's own figures: net asset value = net worth / number of shares; return on equity = profit / net worth; debt to equity = borrowings / net worth.
3. **Label:** "Calculated by IPODhan from the offer document".
4. **Proof first:** a formula goes live only after it matches on at least 20 filings that print the ratio, at least 3 with a bonus or split, every match within the printed rounding or each miss explained [Coord, 26 Dec].
5. **CG's figure** may be shown as the last step only under the check in §2A step 4. Ours replaces it once read or calculated.

**EBITDA and RoCE are printed only** until the reading faults are fixed, as the approved plan says [Coord, 26 Dec].

No Claude or paid service reads a page [Abhay D146]; an earlier proposal for two Claude checks is withdrawn.

**Rules for every calculated figure [Proposed]:** all inputs from the latest full fiscal year's one statement row (same period, same basis; consolidated wins), money converted by that row's unit, the year and basis named beside the figure (OD-285). A missing or refused input → blank with the input's reason. Net worth zero or negative → ROE, RoNW, debt to equity and price to book are not shown ("Not applicable to this IPO"); a negative net asset value shows with its sign. A loss → negative ROE and EPS show, P/E does not. The result differs from CG by more than the printed rounding → listed for a check, ours stays.

### 3A.1 Fields that can be calculated

| Field | Formula and inputs | Share count | Exists in code today |
|---|---|---|---|
| `priceToBook` | upper price / NAV per share | that of NAV | Yes: `packages/shared/src/utils/valuation.ts:155-163, 208-213` (needs printed NAV; share-fit 0.8 to 1.25) |
| `pe` | upper price / diluted EPS | filing's diluted weighted count | Yes: `valuation.ts:187-197` (not under Rs 1, not above 1,000) |
| P/E and EPS after the issue | EPS = profit / shares after the issue; P/E = upper price / that | after the issue | Yes: `valuation.ts:140-153` |
| `marketCap` | shares after the issue x upper price | after the issue | Yes: `valuation.ts:170-177` |
| `nav` | net worth / equity shares at that year end, restated for any later bonus or split | before the issue, bonus and split adjusted, never after the issue | No. Highest risk: every one of 8 wrong second-reader values was a pre-bonus NAV (D92) |
| `roe` (ROE / RoNW) | profit after tax / net worth x 100; some filings divide by average equity, so the formula must match the filing's printed years | none | A function exists but no page calls it: `web/lib/utils/kpi-calculations.ts:108-116`. Old scraper path: `financial-data-scraper.ts:294` |
| `debtToEquity` | total borrowings / net worth (not net debt, OD-332) | none | No |
| `roce` | not calculated: printed only for now [Coord 26 Dec] | - | No |
| `ebitdaLatest` | not calculated: printed only for now [Coord 26 Dec] | - | No |
| EBITDA margin, profit margin (D129) | printed, else profit / revenue x 100 (EBITDA only if EBITDA is printed) | none | No |
| `reservesLatest` | not calculated (CG's derived reserves were wrong on 8 of 146) | - | - |
| EPS basic (latest year) | printed; profit / weighted shares is used only as a check | weighted | Check only: `extract_financials_pdf.py:1701` |
| `sharesAfter` when the filing prints dots | shares before + fresh amount / upper price, labelled "expected at that price" (D105); a printed count always wins | after the issue | Partly (D105) |
| `minInvestment`, `lotTable` | lot x price | - | Yes (page) |
| `saleType` | from fresh issue and offer for sale vs issue size | - | Yes: `web/lib/ipo-detail/issue-facts.ts:20-27` |
| `netOffer` | issue shares - reserved portions | - | Yes: `web/components/ipo-detail/IssueFactsCards.tsx:105` |
| `maxAllottees` | category shares / minimum application | - | Yes: `web/lib/utils/max-applicants.ts:16, 48` |
| `issueSize` | fresh + offer for sale at the upper price | - | Yes: `filing-persister.ts:2200-2224` |
| `holdingAfter` | (promoter group shares - shares they sell) / shares after | after the issue | Yes, any offer document that prints the after-issue share count (OD-316 as amended 24 Dec) |
| `peers` | our own list of IPOs in the same industry | - | Yes (page) |
| Anchor lock-in end dates | 30 and 90 days after allotment | - | Shown on the anchor block; rule open on E-anchor-lockin-date |
| `subscriptionTimes` | shares bid / shares offered | - | Exchange figure used as printed |

**Everything else is printed and only read** (from the document, or the exchange for bids and prices): `priceBand`, `lotSize`, `issueSizeShares` (never rupees / price, D56), `faceValue`, `issueType`, `employeeDiscount`, `isin`, `freshIssue`, `offerForSale`, `marketMakerName`, `sharesBefore`, `sharesAfter` (calculated only when the filing prints dots), `epsBasic`, the dates (never derived, D60), `upiCutoff`, `listingPrice`, `lastPrice`, `about`, `strengths`, `reservationPct`, `reservationShares`, `anchorFigures`, `anchorList`, `sellingShareholders`, `subscriptionShares`, `revenueLatest`, `totalIncomeLatest`, `patLatest`, `netWorthLatest`, `assetsLatest`, `borrowings`, `objects`, `holdingBefore`, `promoterNames`, `registrar`, `registrarContact`, `leadManagers`, `companyAddress`, `companyWebsite`, `riskFactors`.

**Other values CG shows that we could calculate:** public holding (100 - promoter and group), price to book after the issue (needs net worth after the issue, which the filing does not give: leave out unless proven), P/E and EPS before the issue (same as the latest-year figures: no new field), issue shares by category (percentage x net offer, only when the filing states the count rule; never from exchange bid books).

## 4. Fields

Per field: meaning, document and first known time, backup and limits, checks before saving, edge cases with the expected result, what a blank means, what differs by type, state today and what is left.

Which source wins: [module 1 spec, section 1](write-path-spec.md#1-source-order). The order configured in code today for each field: `scraper/config/field-manifest.json` and the [field sheet](https://claude.ai/artifact/SbjRMzyhE94UNRieJF3BRw). An "Order" line below remains only where the value is worked out or filled under a condition.

### IPO details

#### `priceBand` Price band or issue price
- **Means:** The offer price range, or one price for a fixed-price issue.
- **Printed or calculated:** Printed: read only, never calculated.
- **Read from; first known:** Advert cover (A1/A2), else RHP/prospectus cover (`extract_price_band_ad`, `extract_offering_headline`). A DRHP has no band by law. First known: the price band advert, about 2 working days before bidding.
- **Backup:** Exchange; CG for SME.
- **Checks:** floor < cap; cap at most 1.2x floor (SME 1.4x); 1 to 100,000; one price on a book-built document is held back (T-308).
- **Edge cases:** Fixed price (floor = cap) → one price. Dots or 'to be announced' → no value. Correction notice → nothing is written automatically; it opens a suggestion. DRHP only → blank.
- **Blank means:** Not announced yet (only while upcoming with no open date and no advert); otherwise our failure.
- **By type:** Same on all three; BSE SME is often fixed price.
- **State:** Live on prod. Blank without proof: none.
- **Left:** Nothing known.

#### `lotSize` Lot size
- **Means:** Shares in one application lot.
- **Printed or calculated:** Printed: read only, never calculated.
- **Read from; first known:** Advert (A3) or RHP cover. First known: price band advert.
- **Backup:** Exchange; CG for SME.
- **Checks:** Lot x floor price within 10,000 to 20,000 (mainboard) or 50,000 to 400,000 (SME); 1 to 100,000 shares.
- **Edge cases:** Fixed price with no lot printed → blank. A CG lot of 1 or above 1,000,000 is rejected.
- **Blank means:** Not announced yet, else our failure.
- **By type:** SME lots are far larger (the value range differs).
- **State:** Live on prod. Blank without proof: none.
- **Left:** Nothing known.

#### `minInvestment` Minimum investment
- **Means:** Smallest rupee amount a retail investor can apply for.
- **Printed or calculated:** Calculable: lot size x upper price. Either missing → blank. Built (page).
- **Order:** Worked out: lot size x price (no document reader reads it)
- **Read from; first known:** Computed for the page. Known when lot and price are known.
- **Backup:** None needed.
- **Checks:** Follows lot and price.
- **Edge cases:** Either input blank → blank.
- **Blank means:** Same as its inputs.
- **By type:** SME: the minimum application is larger (two lots in current rules; verify against the advert's wording).
- **State:** Live on prod. Blank without proof: none.
- **Left:** Nothing known.

#### `issueSize` Issue size (rupees)
- **Means:** Total money of the offer at the upper price (fresh plus offer for sale).
- **Printed or calculated:** Printed amount wins. Else fresh issue + offer for sale at the upper price. No price yet → blank. Code: `filing-persister.ts:2200-2224`.
- **Read from; first known:** Advert cover and 'The Offer' table (`total_offer_amount_at_cap`), else RHP/prospectus. First known: RHP (amount), exact at the band.
- **Backup:** CG fills a blank only (OD-296); it never replaces a document, exchange or admin value. BSE/NSE derived size is refused (41 to 76% low, anchor left out).
- **Checks:** At least Rs 1 crore; both legs present (a fresh-only read is refused); a check against an independent size; an unchecked issue-size conflict blocks the fresh/OFS fill (OD-298, OD-301).
- **Edge cases:** Pure offer for sale → fresh is 0. Offer set in rupees → rupee size printed, share count not. Correction notice → amounts held until checked (PR 2279/2315 change this). Anchor portion is included.
- **Blank means:** Our failure unless the document itself has no amount.
- **By type:** Same on all three.
- **State:** Live on prod. Blank without proof: none.
- **Left:** Correction-notice handling (E-corrigendum-supersedes, PR 2279).

#### `issueSizeShares` Issue size in shares
- **Means:** Total shares offered, anchor included.
- **Printed or calculated:** Printed only; never rupees / price (D56).
- **Order:** Doc > (CG fill)
- **Read from; first known:** Share-facts reader (`issue_share_facts.py`) on RHP/prospectus. First known: final share count after pricing; an RHP with dots has none.
- **Backup:** CG fill; D56: never computed from rupees ÷ price.
- **Checks:** fresh + OFS = total; total x upper price within one lot of the rupee size; not written from a DRHP or advert.
- **Edge cases:** Fresh issue set in rupees and price not fixed → share count not printed → show the reason, not a guess (OD-312). OFS share dots → refused.
- **Blank means:** Not stated in the offer document (only with a proven read).
- **By type:** Same on all three.
- **State:** Live (`ENABLE_DOC_ISSUE_SIZE_SHARES` on). Blank without proof: Main 14/32, NSE SME 1/13, BSE SME 4/11.
- **Left:** About 13 cells the reader emits no total for (mostly offers with an offer for sale): not root-caused (E-read-not-shown).

#### `marketCap` Market cap
- **Means:** Shares after the issue x upper price, computed when the page is read (OD-284).
- **Printed or calculated:** Calculable: shares after the issue x upper price. Either input missing → blank. Code: `valuation.ts:170-177`.
- **Order:** Worked out; inputs from Doc
- **Read from; first known:** Shares after the issue from RHP/prospectus or the advert's post-issue row; price from the band. Advert's printed cap is a cross-check.
- **Backup:** None for market cap (CG no longer supplies it). Shares after the issue may come from CG under OD-327 and OD-326 (D108) style proof.
- **Checks:** Each printed side kept only if shares x price equals the printed amount (0.05%); shares at least 100,000; a mismatch shows blank.
- **Edge cases:** RHP with dots for post-issue shares → blank until advert or prospectus; a worked-out share count at the cap may be shown labelled (D105).
- **Blank means:** Not announced yet, else our failure.
- **By type:** Same on all three.
- **State:** Live on prod. Blank without proof: Main 22/32, NSE SME 8/13, BSE SME 7/11.
- **Left:** Shares after the issue from the remaining adverts (cause 7 of the 26 Dec blank report).


### Issue

#### `faceValue` Face value
- **Means:** Par value of one share.
- **Printed or calculated:** Printed: read only, never calculated.
- **Read from; first known:** Advert or cover (also DRHP). First known: DRHP.
- **Backup:** Exchange; CG for SME.
- **Checks:** Refused if 0 or less; 0 to 10,000; a final filing's printed face value outranks the advert (OD-338/OD-341).
- **Edge cases:** Bonus or split between DRHP and RHP → final filing wins; an exchange default of 10 never beats the document.
- **Blank means:** Our failure.
- **By type:** Same on all three.
- **State:** Live on prod. Blank without proof: none.
- **Left:** Nothing known.

#### `saleType` Sale type
- **Means:** Fresh issue, offer for sale, or both.
- **Printed or calculated:** Calculable from fresh issue and offer for sale against issue size. Code: `web/lib/ipo-detail/issue-facts.ts:20-27`.
- **Order:** Worked out from fresh issue, offer for sale and issue size
- **Read from; first known:** Computed for the page (`issue-facts.ts`).
- **Backup:** None.
- **Checks:** Shown only when fresh and offer for sale reconcile with the size within 0.5%.
- **Edge cases:** Either part blank → hidden.
- **Blank means:** Follows its inputs.
- **By type:** Same on all three.
- **State:** Live on prod. Blank without proof: Main 1/32, NSE SME 7/13, BSE SME 7/11.
- **Left:** Follows fresh issue and offer for sale.

#### `issueType` Issue type
- **Means:** Book-built or fixed price.
- **Printed or calculated:** Printed: read only, never calculated.
- **Read from; first known:** Cover wording, else the SEBI regulation cited. First known: DRHP/RHP.
- **Backup:** Exchange/CG for SME.
- **Checks:** A fixed-price cover against a book-building regulation is refused (not guessed); floor = cap implies fixed price.
- **Edge cases:** Both or neither wording on the cover → blank.
- **Blank means:** Our failure.
- **By type:** BSE SME fixed price drives different page wording and lot rows.
- **State:** Live on prod. Blank without proof: Main 0/32, NSE SME 0/13, BSE SME 1/11.
- **Left:** Nothing known.

#### `employeeDiscount` Employee discount
- **Means:** Rupee discount per share for the employee reservation.
- **Printed or calculated:** Printed: read only, never calculated.
- **Read from; first known:** `issue_share_facts.py` (first pages of the RHP). RHPs rarely print the figure; the advert does.
- **Backup:** Exchange; CG.
- **Checks:** Discount must be below the floor price.
- **Edge cases:** No employee reservation → 'Not applicable' (needs proof). Reservation but no discount printed → 'Not stated'.
- **Blank means:** Today mostly 'Not confirmed yet', which is wrong when there is no employee reservation.
- **By type:** Mainboard only in practice; SME usually has none.
- **State:** Reader switch `ENABLE_DOC_EMPLOYEE_DISCOUNT` off (read nothing on 20 documents). Blank without proof: Main 26/32, NSE SME 13/13, BSE SME 11/11.
- **Left:** 'No employee discount' note (PR 2291, in the 27 Dec release).

#### `isin` ISIN
- **Means:** The company's equity ISIN.
- **Printed or calculated:** Printed: read only, never calculated.
- **Read from; first known:** Any offer document naming the company's own equity ISIN (`company_isin.py`); exchange list later.
- **Backup:** CG for SME.
- **Checks:** Format IN + 10 characters with a valid check digit; must be the company's own.
- **Edge cases:** Two ISINs or another company's → blank.
- **Blank means:** Before listing it may not exist: then not announced yet.
- **By type:** Same on all three.
- **State:** Live on prod. Blank without proof: Main 4/32, NSE SME 0/13, BSE SME 2/11.
- **Left:** PR in the after-27-Dec list fills a few (E-read-not-shown).


### Size

#### `freshIssue` Fresh issue
- **Means:** Money raised by new shares.
- **Printed or calculated:** Printed: read only, never calculated.
- **Read from; first known:** Cover split, definitions and 'The Offer' (`fresh_issue_amount.py`). First known: DRHP (amount), final at RHP.
- **Backup:** CG fills a blank only (OD-296); it never replaces a document, exchange or admin value
- **Checks:** Cover arithmetic within 5%; amounts differing between pages, printed once, or reducible by a pre-IPO placement → refused; no amount from a filing while a correction notice is unchecked.
- **Edge cases:** Pure offer for sale → 0 is a real value ('Not applicable' wording). Shares x price differs → blank.
- **Blank means:** Not applicable (pure OFS), else our failure.
- **By type:** Same on all three.
- **State:** Live. Reader fixes merged to main, going live in C38/C39. Blank without proof: Main 1/32, NSE SME 7/13, BSE SME 7/11.
- **Left:** Check after the 26-27 Dec releases.

#### `offerForSale` Offer for sale
- **Means:** Money of existing shares sold by holders.
- **Printed or calculated:** Printed: read only, never calculated.
- **Read from; first known:** Cover and 'The Offer' (shares; amount at the cap). Final at RHP/prospectus.
- **Backup:** CG fills a blank only (OD-296); it never replaces a document, exchange or admin value
- **Checks:** Share count 1,000 to 10,000,000,000; withheld when the rupee figure and shares x price disagree.
- **Edge cases:** Pure fresh issue → 0. Price-dependent share count → blank until priced.
- **Blank means:** Not applicable (fresh only), else our failure.
- **By type:** Same on all three.
- **State:** Live on prod. Blank without proof: Main 1/32, NSE SME 8/13, BSE SME 7/11.
- **Left:** Check after the releases; rows 8/16 of blanks have no proof of 'fresh only' on the page.

#### `netOffer` Net offer to public
- **Means:** Shares offered to the public after market maker and employee portions.
- **Printed or calculated:** Calculable: issue shares - reserved portions. A missing portion → blank. Code: `web/components/ipo-detail/IssueFactsCards.tsx:105`.
- **Order:** Worked out: issue shares less reserved portions, labelled "Calculated by us"
- **Read from; first known:** Computed on the page; the reader has no field for it.
- **Backup:** None.
- **Checks:** Needs the total and every reserved portion.
- **Edge cases:** Counts printed as dots → 'Net offer: not printed until the price is fixed' (with the percentage split). Offer of fixed shares must show the count.
- **Blank means:** Not printed yet, else our failure.
- **By type:** SME: market maker portion is deducted.
- **State:** Live. Blank without proof: Main 26/32, NSE SME 10/13, BSE SME 10/11.
- **Left:** Follows category share counts; PRs 2273/2278 (net offer rule, OD-364) merged in the 27 Dec stack.

#### `marketMakerName` Market maker
- **Means:** The SME market maker.
- **Printed or calculated:** Printed: read only, never calculated.
- **Order:** ipo_details.market_maker_name
- **Read from; first known:** RHP/prospectus SME reader (`market_maker_name.py`); advert.
- **Backup:** CG fills a blank only (OD-296); it never replaces a document, exchange or admin value
- **Checks:** Refused on a mainboard issue.
- **Edge cases:** Mainboard → 'Not applicable'.
- **Blank means:** Our failure on SME.
- **By type:** SME only.
- **State:** Live on prod. Blank without proof: Main 0/32, NSE SME 6/13, BSE SME 9/11.
- **Left:** Mostly fixed in C38/C39.

#### `sharesBefore` Shares before the issue
- **Means:** Equity shares outstanding before the offer.
- **Printed or calculated:** Printed: read only, never calculated.
- **Order:** Doc (CG with filing proof)
- **Read from; first known:** Capital structure table (`issue_share_facts.py`), RHP/prospectus. First known: DRHP (but a draft writes none).
- **Backup:** CG only if the same count stands in the filing text and no prospectus is on file (OD-327, D103, D104).
- **Checks:** Table arithmetic must tie out.
- **Edge cases:** Correction notice on file → held.
- **Blank means:** Our failure.
- **By type:** Same on all three.
- **State:** Live (`ENABLE_DOC_SHARE_COUNTS` on). Blank without proof: Main 9/32, NSE SME 6/13, BSE SME 7/11.
- **Left:** PR 2260 and C38 re-reads; else root cause per IPO (E-read-not-shown).

#### `sharesAfter` Shares after the issue
- **Means:** Equity shares after the offer.
- **Printed or calculated:** Printed count wins. Only when the filing prints dots: shares before + fresh amount / upper price, labelled "expected at that price" (D105). Partly built.
- **Order:** Doc (CG with filing proof)
- **Read from; first known:** Same table; also the price band advert's post-issue row (OSwal: advert page 1).
- **Backup:** As above (D105: a worked-out count at the cap may show, labelled).
- **Checks:** post = pre + fresh.
- **Edge cases:** RHP prints dots until the price is fixed (24 of 43 current RHPs) → blank with reason or labelled estimate.
- **Blank means:** Not printed yet, else our failure.
- **By type:** Same on all three.
- **State:** Live on prod. Blank without proof: Main 21/32, NSE SME 8/13, BSE SME 7/11.
- **Left:** Read post-issue shares from the remaining adverts (cause 7).


### Timetable

#### `openDate` Open date
- **Means:** First day of bidding.
- **Printed or calculated:** Printed, never derived.
- **Read from; first known:** Exchange first; advert/RHP timetable as fallback. First known: advert.
- **Backup:** CG.
- **Checks:** Close and allotment order check; documents never overwrite an exchange window.
- **Edge cases:** Postponed issue → refreshed from the exchange. Tentative dates are never derived.
- **Blank means:** Not announced yet, else our failure.
- **By type:** Same on all three.
- **State:** Live on prod. Blank without proof: none.
- **Left:** Nothing known.

#### `closeDate` Close date
- **Means:** Last day of bidding.
- **Printed or calculated:** Printed, never derived.
- **Read from; first known:** Exchange first; advert/RHP timetable. First known: advert.
- **Backup:** CG.
- **Checks:** Close before allotment; postponements refresh from the exchange only.
- **Edge cases:** Postponed issue → refreshed from the exchange. Tentative dates are never derived.
- **Blank means:** Not announced yet, else our failure.
- **By type:** Same on all three.
- **State:** Live on prod. Blank without proof: none.
- **Left:** Nothing known.

#### `allotmentDate` Allotment date
- **Means:** Basis of allotment date.
- **Printed or calculated:** Printed, never derived.
- **Read from; first known:** Exchange; RHP/prospectus timetable (at least 3 of 4 rows agree, weekday must match). First known: advert.
- **Backup:** CG.
- **Checks:** Filings record it as a receipt only, they do not set the IPO date.
- **Edge cases:** Postponed issue → refreshed from the exchange. Tentative dates are never derived.
- **Blank means:** Not announced yet, else our failure.
- **By type:** Same on all three.
- **State:** Live on prod. Blank without proof: Main 1/32, NSE SME 0/13, BSE SME 0/11.
- **Left:** One blank unexplained.

#### `listingDate` Listing date
- **Means:** First trading day.
- **Printed or calculated:** Printed, never derived.
- **Read from; first known:** Exchange; RHP/prospectus/advert timetable as tentative. First known: advert.
- **Backup:** CG.
- **Checks:** Filings do not set it; a tentative date is replaced by the actual one.
- **Edge cases:** Postponed issue → refreshed from the exchange. Tentative dates are never derived.
- **Blank means:** Not announced yet, else our failure.
- **By type:** Same on all three.
- **State:** Live on prod. Blank without proof: none.
- **Left:** Nothing known.

#### `refundDate` Refund date
- **Means:** Day refunds start.
- **Printed or calculated:** Printed, never derived (D60).
- **Read from; first known:** RHP/prospectus timetable or advert. The document comes after the exchanges ([module 1 spec, section 1.1](write-path-spec.md#1-source-order)); the code does not yet save it. First known: advert.
- **Backup:** Chittorgarh, when the exchanges give none and the document gives none or its tentative date fails the schedule check ([module 1 spec, section 1.1](write-path-spec.md#1-source-order)).
- **Checks:** After close, in order with allotment and listing; never derived.
- **Edge cases:** No date anywhere → 'date awaited'.
- **Blank means:** Not announced yet, else our failure.
- **By type:** Same on all three.
- **State:** Live on prod. Blank without proof: Main 2/32, NSE SME 0/13, BSE SME 1/11.
- **Left:** A few IPOs: printed but the reader misses it.

#### `creditDate` Shares credited date
- **Means:** Day shares reach demat accounts.
- **Printed or calculated:** Printed, never derived (D60).
- **Read from; first known:** RHP/prospectus timetable or advert. The document comes after the exchanges ([module 1 spec, section 1.1](write-path-spec.md#1-source-order)); the code does not yet save it. First known: advert.
- **Backup:** Chittorgarh, when the exchanges give none and the document gives none or its tentative date fails the schedule check ([module 1 spec, section 1.1](write-path-spec.md#1-source-order)).
- **Checks:** After close, in order with allotment and listing; never derived.
- **Edge cases:** No date anywhere → 'date awaited'.
- **Blank means:** Not announced yet, else our failure.
- **By type:** Same on all three.
- **State:** Live on prod. Blank without proof: Main 2/32, NSE SME 0/13, BSE SME 1/11.
- **Left:** A few IPOs: printed but the reader misses it.

#### `upiCutoff` UPI cut-off time
- **Means:** Latest time to approve the UPI mandate on the close day.
- **Printed or calculated:** Printed: read only, never calculated.
- **Read from; first known:** Advert or RHP wording; consensus of readings.
- **Backup:** NSE (not CG).
- **Checks:** Valid time; readings must agree.
- **Edge cases:** Readings differ → blank.
- **Blank means:** Not announced yet, else our failure.
- **By type:** BSE SME: document only.
- **State:** Live on prod. Blank without proof: none.
- **Left:** Nothing known.


### After listing

#### `listingPrice` Listing price
- **Means:** The exchange open price on listing day (OD-274).
- **Printed or calculated:** Read from the exchange, never calculated.
- **Read from; first known:** Exchange daily price file. Not from documents.
- **Backup:** CG (per manifest).
- **Checks:** Positive price; missing identity blocks it (ISIN, symbol).
- **Edge cases:** Not listed yet → 'not listed yet'. Suspended → blank.
- **Blank means:** Not announced yet until listed.
- **By type:** Same on all three.
- **State:** Live on prod. Blank without proof: none.
- **Left:** Not module 3 work.

#### `lastPrice` Last price and range
- **Means:** Latest traded price.
- **Printed or calculated:** Read from the exchange, never calculated.
- **Read from; first known:** Exchange quote. Not from documents.
- **Backup:** CG (per manifest).
- **Checks:** Zero or suspended is no price.
- **Edge cases:** Not listed yet.
- **Blank means:** Not announced yet until listed.
- **By type:** Same on all three.
- **State:** Live on prod. Blank without proof: none.
- **Left:** Not module 3 work.


### About

#### `about` About the company
- **Means:** Short description, word for word from the RHP (D61), labelled as the company's words.
- **Printed or calculated:** Printed: read only, never calculated.
- **Read from; first known:** RHP 'Our business'/About section. First known: DRHP.
- **Backup:** None. CG is never used (copyright, D94).
- **Checks:** Text read as risk or peer text is cleared; footnote marks must not glue to words.
- **Edge cases:** Scanned page or unclear section → blank. Draft only → label it.
- **Blank means:** Not stated only on proof; else our failure.
- **By type:** Same on all three.
- **State:** Live (`ENABLE_DOC_ABOUT` on). Blank without proof: Main 5/32, NSE SME 8/13, BSE SME 9/11.
- **Left:** Reader fixes in C38/C39 (PR 2263, 2324).

#### `strengths` Competitive strengths
- **Means:** Each strength heading with its first sentence, word for word, with quote and page (D61).
- **Printed or calculated:** Printed: read only, never calculated.
- **Order:** Doc only (not in the manifest; stored in `ipo_details.competitive_strengths`)
- **Read from; first known:** RHP strengths list. First known: DRHP.
- **Backup:** None. CG is never used (copyright, D94).
- **Checks:** A list that may have lost an item, or with an unrecognised item, is refused whole.
- **Edge cases:** Headings and paragraph merged → read; table header or process headings must not be taken as strengths.
- **Blank means:** Not stated only on proof; else our failure.
- **By type:** Same on all three.
- **State:** Live (`ENABLE_DOC_STRENGTHS`, `ENABLE_IPO_STRENGTHS` on). Blank without proof: Main 6/32, NSE SME 10/13, BSE SME 11/11.
- **Left:** Reader fixes PR 2263 and 2324; 33 cells were held but not shown on 25 Dec.


### Reservation

#### `reservationPct` Reservation by category (%)
- **Means:** Percentage of the net offer for QIB, NII, retail, employee, anchor.
- **Printed or calculated:** Printed: read only, never calculated.
- **Read from; first known:** RHP or advert reservation statement.
- **Backup:** CG (table must add to the total).
- **Checks:** Percentages at most 100; QIB at least 50 for book-built; top categories add to the total within 10 shares; a draft never outlives the final split (OD-327, OD-345).
- **Edge cases:** Ambiguous or refused final read → keep the stored split.
- **Blank means:** Our failure.
- **By type:** Fixed price (BSE SME): retail and others only, no QIB.
- **State:** Live (`ENABLE_DOC_RESERVATION` on). Blank without proof: Main 1/32, NSE SME 5/13, BSE SME 5/11.
- **Left:** PR 2262 (C38).

#### `reservationShares` Shares reserved per category
- **Means:** Share counts per category.
- **Printed or calculated:** Printed: read only, never calculated.
- **Order:** Doc (CG fill)
- **Read from; first known:** RHP, prospectus or advert reservation table.
- **Backup:** CG only when the filing prints dots, the counts add up to a total we hold and fit the printed percentage (D106).
- **Checks:** Same sum checks as percentages.
- **Edge cases:** Dots (offer set in rupees) → blank with 'share counts blank until the price is fixed'. Never take exchange bid-book counts (differ from the prospectus; decided 26 Dec).
- **Blank means:** Not printed until price is fixed (proven), else our failure.
- **By type:** SME: market maker portion shown separately.
- **State:** Live (`ENABLE_DOC_RESERVATION` on). Blank without proof: Main 26/32, NSE SME 7/13, BSE SME 9/11.
- **Left:** Counts from the final prospectus once read (PR 2320 fetches missing NSE ones).

#### `maxAllottees` Maximum allottees
- **Means:** Most applicants who can get an allotment per category.
- **Printed or calculated:** Calculable: category shares / minimum application. Code: `web/lib/utils/max-applicants.ts:16, 48`.
- **Order:** Worked out: category shares / minimum application (OD-329), never stored; CG table only if one matching row
- **Read from; first known:** Computed on the page.
- **Backup:** None.
- **Checks:** sNII and bNII use the smallest non-institutional application, rounded down.
- **Edge cases:** Counts blank → blank with the same reason.
- **Blank means:** Follows category counts.
- **By type:** SME: the lot is large, so numbers are small.
- **State:** Live (`ENABLE_IPO_MAX_APPLICANTS` on). Blank without proof: Main 26/32, NSE SME 7/13, BSE SME 9/11.
- **Left:** Follows reservation shares.


### Lot

#### `lotTable` Lot table
- **Means:** Minimum and maximum lots, shares and amount per applicant class.
- **Printed or calculated:** Calculable: lots x lot size x price. Either missing → blank. Built (page).
- **Order:** Worked out from lot size and price
- **Read from; first known:** Computed on the page.
- **Backup:** None.
- **Checks:** Rows depend on board and issue type.
- **Edge cases:** Fixed-price SME must not show S-HNI/B-HNI rows (wrong today on Maharaja, Utazzo).
- **Blank means:** Follows lot and price.
- **By type:** Fixed price: retail and HNI only.
- **State:** Live on prod. Blank without proof: none.
- **Left:** Fix the fixed-price rows (wrong value, not blank).


### Anchor

#### `anchorFigures` Anchor date, shares, amount
- **Means:** Anchor bid date, shares and rupee amount.
- **Printed or calculated:** Printed: read only, never calculated.
- **Read from; first known:** Exchange anchor allocation letter, filed the day before bidding (text, else OCR with table-ruled reading).
- **Backup:** CG (totals only; page labels the source).
- **Checks:** Shares x price = amount within Rs 50,000 and inside the band; bid date 1 to 10 days before the open; an amount shares and price cannot give is withheld.
- **Edge cases:** Scanned letter → OCR; no anchor round → 'Not applicable' (fixed price). Failed or manual-review reports are not retried (see paths).
- **Blank means:** Not announced yet until the anchor day; else our failure.
- **By type:** SME pages show the block when a round is proven (D102). Fixed price has no anchor round.
- **State:** Live. Scanned-letter and retry fixes partly merged. Blank without proof: Main 15/32, NSE SME 12/13, BSE SME 11/11.
- **Left:** Retry failed and manual-review reports (E-anchor-reports-never-reread, E-docs-never-retried); scanned reports (PR 2294).

#### `anchorList` Anchor investor list
- **Means:** Each anchor investor with shares and amount.
- **Printed or calculated:** Printed: read only, never calculated.
- **Read from; first known:** Exchange anchor allocation letter, filed the day before bidding (text, else OCR with table-ruled reading).
- **Backup:** CG (totals only; page labels the source).
- **Checks:** Shares x price = amount within Rs 50,000 and inside the band; bid date 1 to 10 days before the open; an amount shares and price cannot give is withheld.
- **Edge cases:** Scanned letter → OCR; no anchor round → 'Not applicable' (fixed price). Failed or manual-review reports are not retried (see paths).
- **Blank means:** Not announced yet until the anchor day; else our failure.
- **By type:** SME pages show the block when a round is proven (D102). Fixed price has no anchor round.
- **State:** Live. Scanned-letter and retry fixes partly merged. Blank without proof: Main 20/32, NSE SME 12/13, BSE SME 11/11.
- **Left:** Retry failed and manual-review reports (E-anchor-reports-never-reread, E-docs-never-retried); scanned reports (PR 2294).


### Selling

#### `sellingShareholders` Selling shareholders
- **Means:** Who sells in the offer for sale, how many shares and how much money.
- **Printed or calculated:** Printed: read only, never calculated.
- **Order:** Doc (CG fill)
- **Read from; first known:** Cover 'Details of the offer for sale' table and notes; only when it lists every seller.
- **Backup:** CG only if sellers add up to the offer for sale (amount within 0.5%, shares within 10).
- **Checks:** A list cut at a page break or a 'top ten' column is refused whole.
- **Edge cases:** Pure fresh issue → 'Not applicable'. SME with an offer for sale shows it (OD-336, D119).
- **Blank means:** Not applicable, else our failure.
- **By type:** Mockup said mainboard only; SME added when names and shares add up.
- **State:** Live (`ENABLE_DOC_SELLING_SHAREHOLDERS`, `ENABLE_IPO_SELLING_SHAREHOLDERS` on). Blank without proof: Main 12/32, NSE SME 2/13, BSE SME 4/11.
- **Left:** Amount per seller is one of D129's new fields.


### Subscription

#### `subscriptionTimes` Subscription (times)
- **Means:** Times each category is covered.
- **Printed or calculated:** Exchange figure used as printed (shares bid / shares offered is what it means).
- **Read from; first known:** Exchange bid book while open; final table freezes it. Not document work.
- **Backup:** CG only when no exchange reading ever existed; for closed SME issues it fills blank categories.
- **Checks:** Total must match within 0.5%; CG not before 2 days after close and only if stamped after 17:00 on the close date; 1% rule for final figures (PR 2316).
- **Edge cases:** Stale over 2 hours while open → keep exchange figure with its time, never fall back.
- **Blank means:** Bidding not open yet.
- **By type:** SME: often no QIB.
- **State:** Live on prod. Blank without proof: Main 0/32, NSE SME 0/13, BSE SME 2/11.
- **Left:** Module 1/subscription work (PRs 2318, 2316, 2284); not module 3.

#### `subscriptionShares` Shares offered and bid
- **Means:** Shares offered and bid per category.
- **Printed or calculated:** Read from the exchange, never calculated.
- **Read from; first known:** Exchange bid book while open; final table freezes it. Not document work.
- **Backup:** CG only when no exchange reading ever existed; for closed SME issues it fills blank categories.
- **Checks:** Total must match within 0.5%; CG not before 2 days after close and only if stamped after 17:00 on the close date; 1% rule for final figures (PR 2316).
- **Edge cases:** Stale over 2 hours while open → keep exchange figure with its time, never fall back.
- **Blank means:** Bidding not open yet.
- **By type:** SME: often no QIB.
- **State:** Live on prod. Blank without proof: Main 0/32, NSE SME 12/13, BSE SME 3/11.
- **Left:** Module 1/subscription work (PRs 2318, 2316, 2284); not module 3.


### Financials

#### `revenueLatest` Revenue from operations, latest full year
- **Means:** Revenue line of the restated profit and loss.
- **Printed or calculated:** Printed: read only, never calculated (§3A rule 1). CG showing it while we do not is a reading fault.
- **Read from; first known:** Restated statements and KPI tables (`extract_financials_pdf.py`, `kpi_table.py`), RHP/prospectus/advert. First known: DRHP (but a draft figure is hidden once a final document refuses it).
- **Backup:** No CG (document only).
- **Checks:** Unit must be stated on the table; at least two fiscal years in the header; consolidated beats standalone; profit not above revenue; EBITDA not below profit; year-on-year band; magnitude against issue size; advert vs prospectus within 1%.
- **Edge cases:** Part-year column never stands for a year. Unit taken from the table's page. Wrapped or wrong-row headings → refused. Another company's figure from a peer table must not be taken.
- **Blank means:** Not stated in the offer document only on proof; else our failure.
- **By type:** Same on all three; SME tables often scanned or laid out differently.
- **State:** Live (`ENABLE_DOCUMENT_FINANCIAL_TABLES` on). Blank without proof: Main 7/32, NSE SME 3/13, BSE SME 5/11.
- **Left:** Reader work: 43 statement/KPI cells not read (26 Dec second pass); wrong-year fix PR 2317; re-reads.

#### `totalIncomeLatest` Total income, latest full year
- **Means:** Revenue plus other income.
- **Printed or calculated:** Printed: read only, never calculated (§3A rule 1). CG showing it while we do not is a reading fault.
- **Read from; first known:** Restated statements and KPI tables (`extract_financials_pdf.py`, `kpi_table.py`), RHP/prospectus/advert. First known: DRHP (but a draft figure is hidden once a final document refuses it).
- **Backup:** CG fills a blank.
- **Checks:** Unit must be stated on the table; at least two fiscal years in the header; consolidated beats standalone; profit not above revenue; EBITDA not below profit; year-on-year band; magnitude against issue size; advert vs prospectus within 1%.
- **Edge cases:** Part-year column never stands for a year. Unit taken from the table's page. Wrapped or wrong-row headings → refused. Another company's figure from a peer table must not be taken.
- **Blank means:** Not stated in the offer document only on proof; else our failure.
- **By type:** Same on all three; SME tables often scanned or laid out differently.
- **State:** Live (`ENABLE_DOCUMENT_FINANCIAL_TABLES` on). Blank without proof: Main 6/32, NSE SME 3/13, BSE SME 5/11.
- **Left:** Reader work: 43 statement/KPI cells not read (26 Dec second pass); wrong-year fix PR 2317; re-reads.

#### `ebitdaLatest` EBITDA, latest full year
- **Means:** Only as printed by the document; never computed.
- **Printed or calculated:** Printed only for now [Coord 26 Dec]. Code: none.
- **Read from; first known:** Restated statements and KPI tables (`extract_financials_pdf.py`, `kpi_table.py`), RHP/prospectus/advert. First known: DRHP (but a draft figure is hidden once a final document refuses it).
- **Backup:** CG fills a blank.
- **Checks:** Unit must be stated on the table; at least two fiscal years in the header; consolidated beats standalone; profit not above revenue; EBITDA not below profit; year-on-year band; magnitude against issue size; advert vs prospectus within 1%.
- **Edge cases:** Part-year column never stands for a year. Unit taken from the table's page. Wrapped or wrong-row headings → refused. Another company's figure from a peer table must not be taken.
- **Blank means:** Not stated in the offer document only on proof; else our failure.
- **By type:** Same on all three; SME tables often scanned or laid out differently.
- **State:** Live (`ENABLE_DOCUMENT_FINANCIAL_TABLES` on). Blank without proof: Main 6/32, NSE SME 3/13, BSE SME 4/11.
- **Left:** Reader work: 43 statement/KPI cells not read (26 Dec second pass); wrong-year fix PR 2317; re-reads.

#### `patLatest` Profit after tax, latest full year
- **Means:** Profit for the year.
- **Printed or calculated:** Printed: read only, never calculated (§3A rule 1). CG showing it while we do not is a reading fault.
- **Read from; first known:** Restated statements and KPI tables (`extract_financials_pdf.py`, `kpi_table.py`), RHP/prospectus/advert. First known: DRHP (but a draft figure is hidden once a final document refuses it).
- **Backup:** CG only if the filing text prints the same number (D104).
- **Checks:** Unit must be stated on the table; at least two fiscal years in the header; consolidated beats standalone; profit not above revenue; EBITDA not below profit; year-on-year band; magnitude against issue size; advert vs prospectus within 1%.
- **Edge cases:** Part-year column never stands for a year. Unit taken from the table's page. Wrapped or wrong-row headings → refused. Another company's figure from a peer table must not be taken.
- **Blank means:** Not stated in the offer document only on proof; else our failure.
- **By type:** Same on all three; SME tables often scanned or laid out differently.
- **State:** Live (`ENABLE_DOCUMENT_FINANCIAL_TABLES` on). Blank without proof: Main 8/32, NSE SME 3/13, BSE SME 6/11.
- **Left:** Reader work: 43 statement/KPI cells not read (26 Dec second pass); wrong-year fix PR 2317; re-reads.

#### `netWorthLatest` Net worth, latest full year
- **Means:** Net worth at year end.
- **Printed or calculated:** Printed: read only, never calculated (§3A rule 1). CG showing it while we do not is a reading fault.
- **Read from; first known:** Restated statements and KPI tables (`extract_financials_pdf.py`, `kpi_table.py`), RHP/prospectus/advert. First known: DRHP (but a draft figure is hidden once a final document refuses it).
- **Backup:** CG fills a blank.
- **Checks:** Unit must be stated on the table; at least two fiscal years in the header; consolidated beats standalone; profit not above revenue; EBITDA not below profit; year-on-year band; magnitude against issue size; advert vs prospectus within 1%.
- **Edge cases:** Part-year column never stands for a year. Unit taken from the table's page. Wrapped or wrong-row headings → refused. Another company's figure from a peer table must not be taken.
- **Blank means:** Not stated in the offer document only on proof; else our failure.
- **By type:** Same on all three; SME tables often scanned or laid out differently.
- **State:** Live (`ENABLE_DOCUMENT_FINANCIAL_TABLES` on). Blank without proof: Main 8/32, NSE SME 3/13, BSE SME 5/11.
- **Left:** Reader work: 43 statement/KPI cells not read (26 Dec second pass); wrong-year fix PR 2317; re-reads.

#### `assetsLatest` Total assets, latest full year
- **Means:** Balance sheet total.
- **Printed or calculated:** Printed: read only, never calculated (§3A rule 1). CG showing it while we do not is a reading fault.
- **Read from; first known:** Restated statements and KPI tables (`extract_financials_pdf.py`, `kpi_table.py`), RHP/prospectus/advert. First known: DRHP (but a draft figure is hidden once a final document refuses it).
- **Backup:** CG fills a blank.
- **Checks:** Unit must be stated on the table; at least two fiscal years in the header; consolidated beats standalone; profit not above revenue; EBITDA not below profit; year-on-year band; magnitude against issue size; advert vs prospectus within 1%.
- **Edge cases:** Part-year column never stands for a year. Unit taken from the table's page. Wrapped or wrong-row headings → refused. Another company's figure from a peer table must not be taken.
- **Blank means:** Not stated in the offer document only on proof; else our failure.
- **By type:** Same on all three; SME tables often scanned or laid out differently.
- **State:** Live (`ENABLE_DOCUMENT_FINANCIAL_TABLES` on). Blank without proof: Main 6/32, NSE SME 4/13, BSE SME 5/11.
- **Left:** Reader work: 43 statement/KPI cells not read (26 Dec second pass); wrong-year fix PR 2317; re-reads.

#### `reservesLatest` Reserves, latest full year
- **Means:** Reserves and surplus / other equity.
- **Printed or calculated:** Printed: read only, never calculated (§3A rule 1). CG showing it while we do not is a reading fault.
- **Read from; first known:** Restated statements and KPI tables (`extract_financials_pdf.py`, `kpi_table.py`), RHP/prospectus/advert. First known: DRHP (but a draft figure is hidden once a final document refuses it).
- **Backup:** CG only if the filing prints the same figure once (D103). CG derives reserves and was wrong on 8 of 146 (24 Dec).
- **Checks:** Unit must be stated on the table; at least two fiscal years in the header; consolidated beats standalone; profit not above revenue; EBITDA not below profit; year-on-year band; magnitude against issue size; advert vs prospectus within 1%.
- **Edge cases:** Part-year column never stands for a year. Unit taken from the table's page. Wrapped or wrong-row headings → refused. Another company's figure from a peer table must not be taken.
- **Blank means:** Not stated in the offer document only on proof; else our failure.
- **By type:** Same on all three; SME tables often scanned or laid out differently.
- **State:** Live (`ENABLE_DOCUMENT_FINANCIAL_TABLES` on). Blank without proof: Main 8/32, NSE SME 6/13, BSE SME 7/11.
- **Left:** Reader work: 43 statement/KPI cells not read (26 Dec second pass); wrong-year fix PR 2317; re-reads.

#### `borrowings` Borrowings, latest full year
- **Means:** Long-term plus short-term borrowings off the balance sheet (OD-333).
- **Printed or calculated:** Printed: read only, never calculated (§3A rule 1). CG showing it while we do not is a reading fault.
- **Read from; first known:** Balance sheet or capitalisation statement, RHP/prospectus.
- **Backup:** None. CG is never used (the CG fill never writes it).
- **Checks:** A printed total counts only if the two rows add to it exactly; consolidated wins; a subsidiary table never counts; values printed once or differing are refused.
- **Edge cases:** A label wrapping around its figures is missed (19 IPOs). Part-year only → blank for the full year.
- **Blank means:** Our failure.
- **By type:** Same on all three.
- **State:** Live. Blank without proof: Main 19/32, NSE SME 10/13, BSE SME 8/11.
- **Left:** Join wrapped labels (cause 6); PR in the after-27-Dec list.

#### `epsBasic` EPS (basic)
- **Means:** Earnings per share, basic, from the restated statements. Diluted EPS drives P/E.
- **Printed or calculated:** Printed: read only, never calculated.
- **Read from; first known:** Restated EPS row (three cells with weight). RHP/advert.
- **Backup:** None. CG is never used (CG's EPS is its own, not the statement's).
- **Checks:** EPS x shares must match profit within 2%; sign must match profit; never unit-scaled.
- **Edge cases:** Share count read as EPS → refused (Oswal fault). Two latest-year figures printed → blank. Pre-bonus EPS must not be shown.
- **Blank means:** Our failure.
- **By type:** Same on all three.
- **State:** Live on prod. Blank without proof: Main 6/32, NSE SME 5/13, BSE SME 7/11.
- **Left:** Reader work within the 43 cells.


### KPIs

#### `roe` Return on equity / net worth
- **Means:** ROE or RoNW as printed.
- **Printed or calculated:** Printed ratio wins. Else profit after tax / net worth x 100, same year and basis. Net worth zero or negative → not applicable; a loss → negative value. Share count: none. Code: `web/lib/utils/kpi-calculations.ts:108-116` exists, no page calls it.
- **Read from; first known:** KPI table in the RHP/prospectus.
- **Backup:** CG only if the filing prints the same figure once (D103).
- **Checks:** Must be a percentage; out-of-range values nulled.
- **Edge cases:** Two places print different figures → blank with 'the offer document's own figures do not agree'.
- **Blank means:** Filing disagrees / not printed / our failure.
- **By type:** Same on all three.
- **State:** Live (financial tables on). Blank without proof: Main 7/32, NSE SME 3/13, BSE SME 5/11.
- **Left:** 77 ratio and reserve blanks in 40 filings on 24 Dec: 19 printed once and not proven, 17 headings not read, 14 disagree, 13 not printed.

#### `nav` Net asset value per share
- **Means:** NAV per share at year end.
- **Printed or calculated:** Printed ratio wins (rule 2). Else net worth / equity shares at that year end, same year and basis, restated for any later bonus or split, never the after-issue count. Negative net worth → shown with its sign. Missing input → blank with the input's reason. Code: none.
- **Order:** Doc (CG with filing proof)
- **Read from; first known:** KPI table / capital structure.
- **Backup:** CG only if the filing prints the same figure once (D103).
- **Checks:** Pre-bonus or pre-split NAV excluded.
- **Edge cases:** Bonus or split: only the adjusted figure may be shown. First year columns '—' → checker miscounts (fix in PR 2281).
- **Blank means:** Filing disagrees / not printed / our failure.
- **By type:** Same on all three.
- **State:** Live. Blank without proof: Main 19/32, NSE SME 11/13, BSE SME 9/11.
- **Left:** 14 of the 77 ratio blanks disagree inside the filing.

#### `priceToBook` Price to book
- **Means:** Price / NAV per share, computed at read time (OD-297).
- **Printed or calculated:** Calculable: upper price / net asset value per share. Share count: the one behind the net asset value. No NAV, or NAV zero or negative → not shown. Code: `valuation.ts:155-163, 208-213` (printed NAV only).
- **Order:** Worked out from NAV and price
- **Read from; first known:** Computed.
- **Backup:** None.
- **Checks:** Needs a share-count fit with NAV's basis; range on a band.
- **Edge cases:** NAV blank → blank (8 of the 43).
- **Blank means:** Follows NAV.
- **By type:** Same on all three.
- **State:** Live on prod. Blank without proof: Main 14/32, NSE SME 9/13, BSE SME 9/11.
- **Left:** Follows NAV.

#### `pe` P/E
- **Means:** Upper price / latest full-year diluted EPS, computed at read time.
- **Printed or calculated:** Calculable: upper price / diluted EPS of the latest full year (same basis as the statements), on the filing's weighted diluted count. Loss or missing EPS → not shown. Code: `valuation.ts:187-197`; after-issue version `valuation.ts:140-153` uses shares after the issue.
- **Order:** Worked out; else the printed P/E (OD-331)
- **Read from; first known:** Computed; backup is the P/E the advert or RHP prints at the upper price, on diluted EPS.
- **Backup:** CG P/E is never shown (PR 2268).
- **Checks:** No P/E on loss, on diluted EPS under Rs 1 (OD-343), above 1,000, or when it disagrees with the printed one.
- **Edge cases:** Loss → blank with reason. Two different figures on one page (Oswal 65.36 vs 65.33) → one must win.
- **Blank means:** Not applicable for loss; else our failure.
- **By type:** Same on all three.
- **State:** Live on prod. Blank without proof: Main 8/32, NSE SME 5/13, BSE SME 7/11.
- **Left:** Fix the double P/E on Oswal.

#### `debtToEquity` Debt to equity (page tile; not in the page check list)
- **Means:** Borrowings / equity, as printed.
- **Printed or calculated:** Printed ratio wins. Else total borrowings / net worth, same year and basis, not net debt (OD-332). Net worth zero or negative → not applicable. Share count: none. Code: none.
- **Read from; first known:** KPI table or statutory note; a note ratio only when its two legs equal the balance sheet figures to 0.005 (OD-350).
- **Backup:** None: CG's row mixes net debt (OD-332).
- **Checks:** A percentage-printed value is refused; scraper bounds disagree (0-50 vs 0-1000).
- **Edge cases:** Net debt label → blank.
- **Blank means:** Our failure.
- **By type:** Same on all three.
- **State:** Live on prod. Blank without proof: none.
- **Left:** Add it to the page check (proposed). Blank count not measured.

#### `roce` Return on capital employed (page tile; not in the page check list)
- **Means:** ROCE as printed.
- **Printed or calculated:** Printed only for now [Coord 26 Dec]. Code: none.
- **Order:** Doc (CG with filing proof)
- **Read from; first known:** KPI table. No column in `financial_data`; kept in statement ratios.
- **Backup:** CG only if the filing prints the same figure once.
- **Checks:** Must be a percentage.
- **Edge cases:** Part-year figure must not stand for the year.
- **Blank means:** Our failure.
- **By type:** Same on all three.
- **State:** Live on prod. Blank without proof: none.
- **Left:** Add it to the page check (proposed). Blank count not measured.


### Objects

#### `objects` Objects of the issue
- **Means:** What the fresh money will be used for, with amounts.
- **Printed or calculated:** Printed: read only, never calculated.
- **Read from; first known:** RHP 'Objects of the Offer' chapter and ruled table (`objects_of_offer.py`, quoted table reader).
- **Backup:** CG list when the document gives nothing (no amounts invented).
- **Checks:** Totals not above fresh issue; a newer read that refuses a list removes it.
- **Edge cases:** Pure offer for sale → 'the company receives no money from this issue' (OD-338), proven only from the current reader on the final document.
- **Blank means:** Not applicable (proven), else our failure.
- **By type:** SME tables often missed.
- **State:** Live (`ENABLE_DOC_OBJECTS_QUOTED` on). Blank without proof: Main 17/32, NSE SME 9/13, BSE SME 9/11.
- **Left:** PR 2263 and objects readers (C38); 26 text-section cells not read on 26 Dec.


### Shareholding

#### `holdingBefore` Promoter holding before the issue
- **Means:** Promoter plus promoter group, before the offer (OD-308).
- **Printed or calculated:** Printed: read only, never calculated.
- **Read from; first known:** RHP shareholding table and sentences. First known: DRHP (before); after-issue only when priced.
- **Backup:** None. CG is never used for new values (an existing stored figure may be kept only if CG agrees within 0.5 points, OD-308).
- **Checks:** 0 to 100; percent must agree with its own share counts within 0.05; a price band advert no longer supplies the before figure in the RHP path.
- **Edge cases:** Unpriced document → recorded as awaiting price. Advert's floor and cap differ → show a floor-to-cap range (coordinator, 26 Dec). Correction notice on file → held.
- **Blank means:** Not printed until priced (proven), else our failure.
- **By type:** Same on all three.
- **State:** Live on prod. Blank without proof: Main 9/32, NSE SME 7/13, BSE SME 10/11.
- **Left:** Fix merged for filing tables (PR 2322).

#### `holdingAfter` Promoter holding after the issue
- **Means:** Promoter plus promoter group, after the offer (OD-316).
- **Printed or calculated:** Calculable: (promoter group shares - shares they sell) / shares after the issue, any offer document that prints the after-issue share count (OD-316 as amended 24 Dec). Built.
- **Read from; first known:** Printed figure first; a prospectus may be worked out from group shares less shares sold; the price band advert prints floor and cap figures. First known: DRHP (before); after-issue only when priced.
- **Backup:** None. CG is never used for new values (an existing stored figure may be kept only if CG agrees within 0.5 points, OD-308).
- **Checks:** 0 to 100; percent must agree with its own share counts within 0.05; a price band advert no longer supplies the before figure in the RHP path.
- **Edge cases:** Unpriced document → recorded as awaiting price. Advert's floor and cap differ → show a floor-to-cap range (coordinator, 26 Dec). Correction notice on file → held.
- **Blank means:** Not printed until priced (proven), else our failure.
- **By type:** Same on all three.
- **State:** Live on prod. Blank without proof: Main 27/32, NSE SME 9/13, BSE SME 10/11.
- **Left:** Read post-offer holding from the advert (E-advert-holding-shares-borrowings, cause 2).

#### `promoterNames` Promoter names
- **Means:** The named promoters.
- **Printed or calculated:** Printed: read only, never calculated.
- **Read from; first known:** RHP cover list or advert list.
- **Backup:** CG fills a blank only (OD-296); it never replaces a document, exchange or admin value
- **Checks:** A list whose end cannot be told is blanked; the RHP may replace a short advert list only if it contains all its names (OD-340).
- **OD-340 case (26 Dec 2026, staging, before release):** the stated ROE/RoNW of Supreet, Sagar, Harit and Ecofuel went blank after an advert or ratios-zip read gave no promoter list. **Cause:** the save step reset the RHP's reader version to queue it again, and a stated return is shown only while that version proves it (E-roe-tile-blank). **Expected:** the advert's receipts are only marked stale; no reader version is touched; a shown figure stays, also when the RHP's file is purged; the RHP replaces the short list at its next normal read, not the same day. **Test:** `scraper/tests/integration/rhp-promoters-peers-persist.integration.test.ts`, "keeps the RHP return proofs".
- **Edge cases:** Names joined by AND must split; spelling must follow the filing, not CG.
- **Blank means:** Our failure.
- **By type:** Same on all three.
- **State:** Live on prod. Blank without proof: Main 2/32, NSE SME 1/13, BSE SME 4/11.
- **Left:** Nothing open beyond re-reads.


### Peers

#### `peers` Recently listed in the same industry
- **Means:** Our own list of recently listed IPOs in the same industry.
- **Printed or calculated:** Built from our own list of IPOs in the same industry, not from the document.
- **Order:** Worked out from our IPO list
- **Read from; first known:** Computed, not read from the document.
- **Backup:** Not applicable.
- **Checks:** Uses the stored industry.
- **Edge cases:** Few or no same-industry listings → block hidden. Utazzo shows 3 of CG's 4.
- **Blank means:** Not applicable (nothing to compare).
- **By type:** Same on all three.
- **State:** Block change in C39/next (PRs 2272, 2274). Blank without proof: Main 17/32, NSE SME 5/13, BSE SME 6/11.
- **Left:** Offer-document peer tables (peer_companies) are a separate block, read by `peer_companies.py`; RHP only, CG backup.


### Contacts

#### `registrar` Registrar name
- **Means:** Registrar to the offer.
- **Printed or calculated:** Printed: read only, never calculated.
- **Read from; first known:** Cover registrar block / definitions.
- **Backup:** Exchange, CG.
- **Checks:** A bare 'Services Limited' is not a registrar.
- **Edge cases:** Draft names it too.
- **Blank means:** Our failure.
- **By type:** Same on all three.
- **State:** Live on prod. Blank without proof: Main 0/32, NSE SME 0/13, BSE SME 2/11.
- **Left:** Nothing known.

#### `registrarContact` Registrar phone or email
- **Means:** Registrar phone, email, website.
- **Printed or calculated:** Printed: read only, never calculated.
- **Read from; first known:** Issuer's own cover block only.
- **Backup:** SEBI registrar list, CG.
- **Checks:** Written only from the issuer's own document.
- **Edge cases:** Page shows the SEBI-list phone while the document prints another (Oswal): the document should win.
- **Blank means:** Our failure.
- **By type:** Same on all three.
- **State:** Live on prod. Blank without proof: Main 0/32, NSE SME 6/13, BSE SME 2/11.
- **Left:** Write-order fix (contradiction with rank Doc first).

#### `leadManagers` Lead managers
- **Means:** Book running lead managers.
- **Printed or calculated:** Printed: read only, never calculated.
- **Read from; first known:** Cover and definitions; a final document may complete a list but not swap a firm.
- **Backup:** Exchange, CG.
- **Checks:** One bad name refuses the whole list.
- **Edge cases:** Combined track record shown when the document gives only a combined figure (D88).
- **Blank means:** Our failure.
- **By type:** SME: single lead manager common.
- **State:** Live on prod. Blank without proof: Main 0/32, NSE SME 0/13, BSE SME 1/11.
- **Left:** Nothing open beyond re-reads.

#### `companyAddress` Company address
- **Means:** Registered office address.
- **Printed or calculated:** Printed: read only, never calculated.
- **Read from; first known:** Cover 'Registered Office' (`issuer_address.py`).
- **Backup:** CG fills a blank only (OD-296); it never replaces a document, exchange or admin value
- **Checks:** Registered office beats corporate office; schema length limits.
- **Edge cases:** Page repeats city, state and PIN after the address (display bug).
- **Blank means:** Our failure.
- **By type:** Same on all three.
- **State:** Live on prod. Blank without proof: Main 0/32, NSE SME 1/13, BSE SME 1/11.
- **Left:** Fix the repeated city/PIN (wrong display).

#### `companyWebsite` Company website
- **Means:** The company's own website.
- **Printed or calculated:** Printed: read only, never calculated.
- **Read from; first known:** Cover or CG page.
- **Backup:** CG.
- **Checks:** Refuses hosts that are a registrar, lead manager or house number; a company-name token keeps it.
- **Edge cases:** No website printed → blank.
- **Blank means:** Our failure.
- **By type:** Same on all three.
- **State:** Live on prod. Blank without proof: Main 0/32, NSE SME 3/13, BSE SME 5/11.
- **Left:** Printed but missed on 4 IPOs.


### Risks

#### `riskFactors` Risk factors
- **Means:** Numbered risk factors (headings).
- **Printed or calculated:** Printed: read only, never calculated.
- **Read from; first known:** RHP 'Risk Factors' chapter, numbered sequence only.
- **Backup:** None. CG is never used.
- **Checks:** Own numbering only; factors inside tables not counted.
- **Edge cases:** Broken numbering → blank rather than a partial list.
- **Blank means:** Our failure.
- **By type:** Same on all three.
- **State:** Live on prod. Blank without proof: Main 2/32, NSE SME 0/13, BSE SME 4/11.
- **Left:** Check the 6 blanks (5 IPOs without the document read).

### Faults found by the reference guard on 26 Dec (row E-prod-guard-14-new-26dec)

- **HRS Aluglaze, ROE and debt to equity (RoCE too):** **Case:** the page shows 20.28, 1.67 and 11.52 as FY2026; they are the six months to 30 Sep 2025. **Cause:** the RHP's KPI table heads that column "HY 2025-26*" (PDF page 131) and the reader also files it as a full year ending 31 Mar 2026, which then passes the part-year guard once March 2026 is over. The C39 reader (06262c7c) still produces that row. **Expected:** a column headed HY, or one ending after the document's date, is a part year; the page shows FY2025 34.24, 1.92 and 15.97. **Test:** none yet; a period-figures test on this table.
- **Nephrocare, offer for sale:** **Case:** stored 69.999488 crore, total offer for sale is 517.64 (11,253,102 shares at 460; with the 353.41 fresh issue this is the 871.05 issue size). **Cause:** the stored amount equals one seller's nested sub-total (1,521,728 shares at 460, Investcorp); which writer stored it is not proven, and the C39 reader takes no offer for sale from this RHP, so nothing replaces it. Not shown on the page; the public API gives it. **Expected:** the outer total is used, never a seller's "comprising" part, and fresh plus offer for sale must add to the issue size. **Test:** none yet; a cover-sentence test on this RHP.
- **Western Overseas, figures from the draft:** **Case:** the page shows FY2024 RoNW 27.29 from the draft prospectus of Jan 2025; the IPO opened 4 Dec 2025 and two other sites give 33.86 for FY2025. **Cause:** only the draft is held; the final prospectus is not linked. **Expected:** the final prospectus is found and read, and its latest full year is shown. Not proven until that document is read. **Test:** none yet.

## 5. Five approved new fields [Abhay D129]

Built only after the blanks above are fixed (row E-five-new-page-fields). None is built. No CG value is used.

Printed or calculated: EBITDA margin and profit margin are the printed figure first, else EBITDA or profit / revenue x 100 for the same year and basis (revenue zero or an input missing → blank; a loss → negative). Amount per selling shareholder is printed, else shares offered x upper price (no price → blank). Employee bid limit and contingent liabilities are printed, read only. No code calculates any of the five.

| Field | Source and document | Checks | Blank means | By type |
|---|---|---|---|---|
| EBITDA margin | EBITDA / revenue for the same year and basis, only if the document prints the margin or both inputs are proven [Proposed: show the printed figure first] | same year, same basis; 0 to 100 unless losses | follows EBITDA and revenue | same |
| Profit margin | Profit / revenue, same rule | same year and basis | follows profit and revenue | same |
| Amount per selling shareholder | The offer-for-sale table's amount or shares x upper price (worked out and labelled) | sum equals the offer for sale within 0.5% | not priced yet, or fresh issue only | SME only where sellers are listed |
| Employee bid limit | Advert or RHP employee reservation terms | only when an employee reservation exists | not applicable without a reservation | mainboard in practice |
| Contingent liabilities | Restated financials note, latest full year | unit, year, basis as for other money | not stated | SME tables often absent |

Edge cases, tests and source order for these are to be written in this file before building.

## 6. The path beyond reading

"Today" is the code on `main`. "Expected" marked [Proposed] is not decided. Tests are under `scraper/tests/unit/services/` unless stated.

| Case | Today | Expected | Test that proves it |
|---|---|---|---|
| Document not found | Only a source's own "not filed" answer is recorded as not filed; a failed call is blocked and retried on a ladder. | Same. A proven not-filed is the only basis for "not announced". | `document-discovery-absence-evidence.test.ts` |
| Company has no document on any ranked source (Utazzo) | Blank "Not confirmed yet". | Try every listed host, including the company site and CG's copy, after a company-identity check. [Proposed; PR 2293/2321 in C39] | to write with the fallback |
| Download fails or file too large | Retries 2s, 4s, 8s; 120s timeout; cap 100 MB (or the env value). | Same, and the failure is listed by name in the daily gap list. | `document-discovery-runner-download.test.ts`, `document-download-verifier.test.ts` |
| Wrong company's document | Cover must carry the company name; a foreign CIN refuses the whole document. | Same. No value from it anywhere. | `filing-auto-persist.test.ts` |
| Read fails (scan, crash, timeout) | FAILED, or MANUAL_REVIEW after 10 attempts; blocked until reader version or bytes change. | Retried on every new reader version and counted in the daily list. [Proposed] | `filing-auto-persist.test.ts`; re-read case to write |
| Never re-read after a new reader | Re-read picks only COMPLETED documents (`document-cycle.ts:1755`), so FAILED and MANUAL_REVIEW ones are skipped. Some COMPLETED ones also not re-read since 17 Dec (cause not found). | Every current IPO's final document is read by the newest reader before the count. [Proposed; rows E-docs-never-retried] | `reread-current-drain.test.ts`; skip case to write |
| Order of re-reads | Purge-imminent, upcoming, open, closed, rest; final document before drafts and adverts. | Same. [Coord D84] | `reread-final-document-first.test.ts`, `document-cycle-listed-order.test.ts` |
| File purged before re-read | 7 days after close (30 cap); a pending re-read postpones it; up to 3 purged final filings fetched again per run. | Same. [Coord D81, OD-317] | `document-purge-policy.test.ts`, `purged-filing-refetch.test.ts` |
| Figure printed only in the price band advert (post-offer holding, post-issue shares, market cap) | Holding after the issue is not read from the advert. | Read it from the advert; show floor and cap as a range when they differ. [Coord 26 Dec] | to write on Oswal's advert page 3 |
| Read but not shown | Reader returns a value, page stays blank (70 cells, 18 IPOs, cause not found). | Every read value reaches the page or carries a recorded refusal. [Proposed; E-read-not-shown] | to write: one IPO end to end, database to page |
| Value lost after a re-read | A newer read that refuses or says "not printed" clears the stored value; low-confidence scan, missing answer, admin value keep it. | Same, and every cleared value on a current IPO is listed for comparison before release. [Coord D112] | `reread-answer-clear.test.ts` |
| Advert and prospectus disagree | Advert vs RHP financials differ over 1% → financial block withheld; a lower-ranked advert figure does not veto a text-read prospectus (OD-353). | Same. | `filing-persister-document-rank.test.ts` |
| Prospectus arrives later | Ranks above the advert for post-issue facts; fills and can replace a draft. | Same, within one day of filing. [Proposed time limit] | `filing-persister-document-rank.test.ts` |
| Final document linked but never read | Nightly read of old linked final documents (OD-344). | Same. | see OD-344 row |
| Reader cannot read a page | Blank "Not confirmed yet". | Steps 3 and 4 of §2A, logged as a reader fault; else blank. No Claude or paid read [Abhay D146]. | to write: fault log |
| Correction notice (corrigendum) | Becomes admin suggestions; writes nothing itself; holds share counts and amounts while unchecked. | Each notice opens a review item; a checked figure is written once, named to the notice, and locked. [Coord D128, replaces D109; PR 2279] | `corrigendum-suggestions.test.ts`, `unchecked-corrigendum.test.ts` |
| Price advert arrives after the RHP read | Advert fills price-dependent facts. | Same, read within the same day. [Proposed time limit] | to write |
| Field switch off in production | Value read, not written or not shown. | A switch is on only after its values are compared with filings. [Coord OD-302] | slot-switch tests |
| Release changes a shown value | Values it changes on the 56 current IPOs are compared with the filing or exchange; wrong ones held back. | Same; replaces his hand check [Abhay D143]. | release value check |

## 7. Decisions

**Abhay:** D32 accuracy test set per document type; D58 new page fields apply forward only; D63 one source order, own exchange first; D69 test first; D70 no paid API; D71 four PRs, pass mark per field, he checks at least 5 values per PR; D94 CG fills what documents miss; D99 to D101 blank rule; D100, D113 current IPOs first; D111 module 3 releases until 28 Dec without his tap when checks and review pass; D116 goal and order; D123, D125, D126 definition and loop; D127 work from the field plan; D129 five new fields; D91 the second reader test (failed, D92).

**Coordinator:** D52 document-only fields (replaced by D94 where it conflicts); D56, D57, D59, D62 new-field checks, storage, subscription order, tolerances; D60 refund and credit dates never derived; D61 strengths word for word; D81, D84 purge and re-read order; D88 combined lead manager record; D92 second reader test result (dropped); D102, D119 anchor and selling shareholders on SME pages; D103 to D108 CG limits and share-count proof; D109 then D128 correction notices; D112, D117 value check and reader version per release; OD-293 to OD-353 as listed in the spec table.

**Abhay, 26 Dec morning:** work values out ourselves rather than depend on CG (10:52 IST), and add the five rules of §3A to this spec (10:56 IST). This overtakes the part of D130 point 5 that would show CG's figure for these fields within 24 hours of opening; D130 as a whole still waits for his yes.

**Later on 26 Dec:** D143 (release comparison replaces the hand check), D145 (source labels), D146 (his order of work; no Claude or paid value), D147 (CG as last step under a check).

**Decisions logged under module 3 that set no lasting module rule** (listed so the coverage check counts them):

- D82 (23 Dec): how that week's document PRs were stacked, split and merged. Work process, not module behaviour.
- D110 (24 Dec): finish dates told to Abhay. A forecast.
- D114 (24 Dec): release-by-release plan up to 28 Dec. A dated schedule.
- D118 (24 Dec): the 25 Dec MVP promise. A dated deliverable; the source order it gave is replaced by D202 (module 1 spec, section 1).
- D120 (25 Dec): speeding up the MVP release C37. A one-release priority.
- D122 (25 Dec): MVP release C37 before all other releases. A one-release priority.
- D144 (26 Dec): no source line on a Chittorgarh value. Replaced by D145 (§2A).

**[Open] with Abhay:** none in module 3.

**Owed:** decision-table rows in the pull-model spec §0.0.1 for D143 and D145 to D147, with the first code PR that builds them. Until then this file supersedes what OD-368 says about the two-check step.

## 8. Contradictions found

| # | Between | Recommendation |
|---|---|---|
| C1 | D63 (own exchange first for every field) and the running order, which is still document first for price, lot, face value, issue type, registrar, lead managers and more. | Settled by D202: exchange first ([module 1 spec, section 1](write-path-spec.md#1-source-order)). The running code differs (section 1.2 there). |
| C2 | D71 (5 values checked by hand per PR) and production switches already on. | Settled by D143: the release comparison replaces the hand check. |
| C3 | D101 (no blank while another site shows a correct value) and D103, OD-332 (CG figures withheld). | Settled by D147: CG may show as the last step under the check. The withholds in code still apply until that check is built. |
| C4 | D109 (apply corrections automatically) and D128 (review queue). | D128. `main` already writes nothing automatically; PR 2279 builds the queue. |
| C5 | Pages name Chittorgarh (anchor, sellers, subscription). | Settled by D145: "From public sources". |
| C6 | Re-read skips failed documents; D116 and D125 need every field read. | Retry failed and manual-review documents on each new reader version. |
| C7 | Debt to equity bounds are 0 to 50 in `field-priority-matrix.ts` and 0 to 1000 in the CG reader. | One bound, in one place. |
| C8 | Manifest ranks documents first for registrar phone; the page shows the SEBI list number where the document prints another. | Document number wins for that IPO; fix the write step. |
| C9 | The mockup shows the anchor block and selling shareholders on mainboard only; D101 needs them on SME. | SME shows them when proven (D102, D119). He can reverse it. |
| C10 | The approved plan and `kpi_table.py:5` say EBITDA, ratios and totals are never computed; rule 2 calculates ratios. | Ratios (NAV, ROE, debt to equity): calculate and label. EBITDA, RoCE and totals: printed only. |
| C11 | D94 (CG value source for every figure) and D133 rule 5 (never copied). | Settled by D147. `OD-296` code fills ROE, RoCE and NAV from CG only where the filing prints the same figure (OD-321, OD-327). |
| C12 | A proposed Claude second reader, against D92's failed test. | Settled by D146: none. |

## 9. What is left, by kind

| Kind | Fields |
|---|---|
| Waiting only for a release or re-read | about, strengths, objects, reservation %, fresh issue, offer for sale, market maker, employee discount note, revenue to profit after tax (part) |
| Build needed, no discussion | post-offer holding from the advert; post-issue shares and market cap from the advert; category counts; borrowings wrapped labels; anchor retry and scanned reports; statement, KPI and text-section cells the reader misses; read-but-not-shown; failed-document retry; fixed-price lot rows; repeated address text; double P/E; registrar phone |
| Calculation to build (§3A rules 2 to 4) | NAV, return on equity, debt to equity, price to book (through NAV) |
| Printed only for now | EBITDA, RoCE |
| Reading fault, not a calculation | profit, reserves, net worth, borrowings, total assets |
| Nothing open | price band, lot, minimum investment, face value, issue type, open, close and listing dates, UPI cut-off, registrar name, lead managers |

## 10. Faults found on real pages since 23 December 2026 (D164)

Each line is a rule with its proof: the expected result holds for every IPO. State read 26 Dec 2026, 15:00 IST, against production `72394a3239` and release C39 (PR 2334); release C38 went live later on 26 Dec (`bb49d69791`), and its states read "live". A test under "PR n" exists only on that branch. Review-only cases say so. A PR that fixes a data fault adds or updates its line here.

| Case | What went wrong | Cause | Expected for every IPO | Test that proves it | State | Row |
|---|---|---|---|---|---|---|
| Social Worth (Fibe), anchor block | Anchor amount shown ten times too low (Rs 42.43 cr for 424.32 cr) | The letter wraps the last paise digit; the row stored on 13 Dec was never re-read | Anchor amount equals anchor shares times price; anchor reports are read again when the reader changes | `AnchorInvestorsSection.test.tsx`: keeps the shares and investors, says why the amount is blank | live | E-anchor-tenth-stale-row |
| Current IPOs, anchor block | A wrong stored anchor figure stays after the reader is fixed | The re-read selection covered filing documents only | A reader change re-reads anchor reports too | `reread-selection-anchor.test.ts`: are listed for current IPOs | release C39 (27 Dec) | E-anchor-reports-never-reread |
| IPOs listed over 30 days, anchor block | Old anchor letters are never re-read after a reader fix | Re-read window stops at 30 days | Old figures are re-read or withheld (postponed with older IPOs, D113) | no test yet | postponed (D113) | E-anchor-reread-older |
| A J Packaging, anchor block | Total read as 84,000 for 8,40,000; block blank | Broken digit grouping from a scan accepted | A broken digit grouping is refused, then read again | `anchor-report-preamble-total.test.ts`: refuses the broken grouping | live | E-anchor-total-malformed |
| Oswal Cables, Transline, anchor list | Investor names and amounts missing on scanned reports | Tilted border merged header lines; narrow words dropped a name | A scanned report gives the same list as a text one, or blank | `test_anchor_grid.py`: test_a_leftover_of_a_tilted_cell_border_does_not_merge_the_crop_into_one_line | release C39 (27 Dec) | E-anchor-scanned-reports |
| Anchor block (review) | A share count slightly wrong can be accepted | The amount check is not exact | Shares times price must give the printed amount exactly | `anchor-report-parser-exact-amount.test.ts`: takes the exact cut even when the printed total allows a mistyped amount | PR 2324, after 27 Dec | E-anchor-amount-not-exact |
| Anchor block (review) | A mistyped amount can be matched to the first close figure, not the nearest | Near-match takes the first hit | Take the nearest figure or none | no test yet | not fixed | E-anchor-fallback-not-nearest |
| Current IPOs, anchor list | Investor names cut short or mixed with the row above | Not traced | A name is shown whole or the list is blank | no test yet | not fixed | E-anchor-names-cut |
| Anchor list (review) | Stray space beside a bracket in a name | Printed gap placed inside the bracket | Names print as the report prints them | `test_anchor_grid.py`: test_a_printed_gap_never_lands_inside_a_bracket | live | E-anchor-name-brackets |
| Anchor list (review) | A shortened or oddly spaced name can pass the second read | A part of the second read counted as agreement | Both reads must agree on the whole name | `test_anchor_grid.py`: test_spaces_come_from_the_printed_gaps_and_a_lone_letter_keeps_its_place | live | E-anchor-name-confirm |
| Anchor list (made-up input only) | A wrapped last line that is only I or II can be lost, or a cell border read as I | Line-join and border handling | No character added or lost | no test yet | not fixed | E-anchor-wrapped-I-name |
| Anchor list (review) | A re-read can keep another company's row date or name | The keep rule trusts any stored row | A stored row is kept only if it came from this IPO's report | no test yet | not fixed | E-anchor-keep-rule-edge-cases |
| Sagar Defence, anchor list | No anchor list: reading timed out at 120 s | 2,100 small pictures read one by one on pinned threads | The result does not depend on server load | `test_anchor_cell_reader.py`: test_the_same_picture_is_recognised_once | live | E-anchor-sagar-timeout |
| Sagar Defence, anchor list | Result still depends on how busy the server is | 55 s limit on the ruled-table read | Same letter gives the same result on any run | no test yet | not fixed | E-anchor-ruled-read-timeout |
| Alps Digital Devices, anchor list | Reader crashes | Image resize error | A reader crash is recorded as a failure and retried | no test yet | not fixed | E-anchor-alps-reader-crash |
| Paptech, face value | Shows Rs 1, filing says Rs 10 | A scanned advert read outranked the RHP cover | A final filing's printed face value outranks an advert read | `filing-persister-face-value-final-filing.test.ts`: a text-read RHP face value replaces a wrong one set by | live | E-face-value-ocr-advert |
| Ecofuel and others, peers block | 10 table labels (Total Income, PAT Margin) shown as peer companies; wrong net worth from old reads | Reader took metric labels as company names | A table label is never a peer; a re-read clears rows it disproves | `test_peer_layouts.py`: test_a_table_without_heading_that_does_not_name_the_issuer_is_not_taken | live | E-old-net-worth-misreads |
| Harit, peers | 1 of 3 listed peers shown | Table continuing on the next page without blank columns was not read | A peer table that runs over pages is read whole | `test_peer_layouts.py`: test_issuer_company_printed_under_the_peers_needs_no_cover_name | live | E-harit-missing-peers |
| Harit, peers | A re-read that found the table incomplete deleted a right live peer | Persister removed stored rows on an incomplete read | An incomplete read never deletes a stored right row | no test yet | live | E-incomplete-peers-delete-live |
| Sagar Defence, Oswal, peers | Incomplete or draft-era peer table shown as complete | Extraction cause not proven | A superseded or partial table is not shown as complete | `test_peer_completeness.py`: test_a_set_without_the_highest_peer_is_incomplete | live | E-peer-table-incomplete |
| InCred, financial tables | Operating cash flow wrong for FY2024 and FY2025 (281 and 57.45 million) | A scanned advert read pieces of a bracketed figure; the offer document line was never read | The offer document's line is read and replaces the advert's; a cut figure is refused | `filing-persister-period-figures.test.ts`: writes a negative operating cash flow over a stored one, in the stored row unit | live | E-incred-cash-flow-wrong |
| Financial tables (review) | Wrong sign or figure can be stored in four cases | Cut or bracketed cells | Cut cells are refused | no test yet | not fixed | E-cash-flow-reader-warns |
| Transline, Atomberg, Skyways, financial tables | Wrong operating cash flow and revenue shown | The figure check never looked at cash flow; old values stayed | Every money row passes the same impossibility check, stored ones too | `filing-persister.test.ts`: blanks a stored cash flow that is out of all proportion to the revenue this filing reads ( | live | E-fin-cashflow-wrong |
| InCred (staging), revenue | Rs 9.97 cr shown for Rs 1,272.7 to 2,549.93 cr | Proven by the thread 25 Dec; see row | Revenue in the wrong scale is refused | no test yet | not fixed | E-incred-revenue-misread |
| Aastha Spintex, valuation card | Market cap 60.03 cr, smaller than the 170 cr issue | Stored value from a document read; nothing refused it | Market cap is shares after the issue times upper price, never below issue size | `valuation.test.ts`: refuses a market cap below the issue size, even when the printed figure agrees | live | E-mcap-below-issue-size |
| Valuation card | Advert floor figures captioned as the prospectus's | Caption not tied to the document used | The caption names the document the figure came from | `ValuationSection.test.tsx`: says the floor market cap and P/E are from the advert | live | E-mcap-caption |
| Valuation card | Advert figures vanish once a prospectus valuation row exists | The empty newer row hid the older one | A newer row without a figure does not hide one that has it | `printed-valuation.test.ts`: takes each column the prospectus row lacks | release C39 (27 Dec) | E-valuation-advert-hidden |
| Valuation card | A refused figure leaves the stored (even draft) value on the page | Refusal did not clear the column | A refusal clears or holds the stored value | no test yet | built on a branch, not merged | E-refused-valuation-keeps-stored |
| Lalithaa, share counts | A dot printed for the offer for sale can save wrong fresh and OFS parts | Only the [●] form was treated as blank | Every placeholder form counts as not printed | no test yet | not fixed | E-share-ofs-dot-placeholder |
| Ujin and others, financial tables | Figures read 10 to 100 times too small (12,937.67 as 2,937.67) | Padding spaces drawn on top of digits split the figure | Touching digits of one font and line are one figure | `test_extract_financials_pdf.py`: test_deepa_split_digit_cells_are_repaired | live | E-split-digit-figures |
| Shriram Food, fresh issue | Rs 120.84 cr shown, advert prints Rs 120.79 cr | Amount worked out instead of the printed cap figure | A printed amount at the cap wins over a worked one, only when the columns prove it | `test_advert_fresh_at_cap.py`: test_publishes_the_printed_cap_price_amount | release C39 (27 Dec) | E-fresh-issue-discount-shriram |
| Fresh plus offer-for-sale issues | Printed fresh issue amount not stored | Not read from Definitions or The Offer when the cover has none | Read it there too | `test_fresh_issue_amount.py`: test_an_amount_stated_in_definitions_and_the_offer_is_read | live | E-fresh-issue-amount-unread |
| Fresh issue (review) | A wrapped cover cell could read fresh issue as 0 | Wrapped type cell | A fresh issue is never read as 0 from a wrapped cell | `test_fresh_issue_wrapped_zero.py`: test_a_wrapped_type_cell_never_reads_a_fresh_issue_of_zero | live | E-fresh-issue-wrapped-zero |
| Offer size (review) | A discount announced after the read still counted as none | Receipt kept the old answer | A later discount blanks the worked amounts until re-read | `discount-split-and-notice.integration.test.ts`: keeps both amounts while there is no employee portion and no discount | PR 2315, after 27 Dec | E-discount-known-late |
| Offer size (review) | An old receipt can bring back a blanked fresh or OFS amount | Receipt not cleared with the value | Clearing a value clears its receipt | no test yet | not fixed | E-discount-old-receipt |
| Current IPOs with an employee part | Split blank because no discount could not be proven | The advert reader never read the employee discount | The advert reader reads the discount or says none | `test_advert_employee_discount.py`: test_a_discount_the_company_may_offer_is_unknown | PR 2346, after 27 Dec | E-advert-employee-discount-unread |
| Oswal Cables, promoter holding | One promoter's 26.42% read as the total (75.03%) | Advert reader took a person's row | The total row of promoter and promoter group is used | `test_advert_holding.py`: test_oswal_holding_is_the_total_of_promoters_and_group_not_one_persons_row | PR 2341, after 27 Dec | E-advert-promoter-holding-one-person |
| Net worth (second-site check) | A subsidiary's net worth shown as the IPO company's | A subsidiary table was read | Only the issuer's own tables are read | `test_old_net_worth_misreads.py`: test_a_subsidiarys_kpi_table_is_not_read_as_the_issuers | live | E-subsidiary-net-worth |
| Oravel, About | About text is a legal risk factor | A scanned risk table was stored; a refusal writes nothing so it stayed | Risk text is refused and an old stored copy is cleared | `filing-persister-refused-about.test.ts`: takes it back when the reader refuses it as risk text | live | E-about-risk-text |
| About (review) | Company text cut at Pvt. Ltd. | Any full stop taken as the end | Abbreviations do not end the text | no test yet | not fixed | E-advert-about-cut-abbrev |
| Five pages, risk factors | Table rows shown as risk factors; sentences cut at U.S. or Mr. | Reader started at a summary subheading | Only the chapter's own numbered headings, or blank | `test_extract_filing_risk_factors.py`: test_table_restarting_at_one_is_not_a_risk_factor | partly live, row open | E-risk-factor-wrong-text |
| Shriram Food, syndicate list | Signature block and body text shown as member names | Two-column advert lines split on commas | Only firm names enter the list | `syndicate-member-name.test.ts`: splits names glued without a separator and drops the signature that follows (Shriram Food) | release C39 (27 Dec) | E-subsyndicate-junk |
| 12 IPOs incl. Crystal Crop, syndicate list | 27 of 79 firm names misspelt | Scan text stored as read; no register check | A name not matching a register or the text layer is not shown misspelt | no test yet | not fixed | E-syndicate-ocr-spelling |
| Monomark, Lumino, Glass Wall, bank names | Two banks joined ('HDFC Bank Limited land HICICI Bank Limited') or garbled ('ICICE Bank') | Scan misread; a stored row changes only when the advert is read again | A name that fails the bank check falls back to the offer document; joined names are split | `filing-persister-bank-role-fill.test.ts`: Monomark: the RHP replaces the joined | PR 2347, after 27 Dec | E-bank-names-misread-reread |
| Monomark, compliance officer | Registrar's contact person shown as compliance officer | Reader took the registrar block | The officer comes from the issuer's own block | `test_cover_block.py`: test_a_general_information_heading_in_capitals_is_read | release C39 (27 Dec) | E-officer-monomark-wrong |
| Compliance officer (review) | A long name is blank; a label or section title could be stored as the name | Name reader does not stop at a title | The name holds the person's name only | no test yet | not fixed | E-officer-name-forms |
| Maharaja Polyfab, ratios | Ratios shown under the wrong year | Two-digit year headings unreadable; a footnote used as heading | A column's year comes from its heading or the figure is blank | `test_extract_financials_interim_header.py`: test_two_part_periods_left_of_wrapped_march_years | live | E-ratio-year-shift |
| Financial tables (review) | Wrapped two-digit year read as 26, not 2026 | Wrap handling | Add the century or refuse | no test yet | not fixed | E-wrapped-two-digit-year |
| Financial tables (review) | A part-year date above or below the years can shift every year | Date picked from outside the header | Only header dates set columns | no test yet | not fixed | E-reader-part-date-reach |
| Part-year columns (not live) | A standalone part figure can be filed beside consolidated years | Labels with 'Restated' are ignored | Every basis label is judged | no test yet | not fixed | E-basis-label-title-words |
| Financial tables | Six months to 30 Sep 2026 shown as full year FY2027 | Tables ignored the period end date | A part year is labelled with its months | `statement-period.test.ts`: names a part year by its months and end date | live | E-half-year-shown-as-year |
| Finance chart | A refused full-year figure returned to the chart | Scale taken from a part-year row | A refused figure stays off everywhere | `financial-held-values.test.tsx`: stays off when a part-year row of the same year holds a value | live | E-chart-part-year-refused-figure |
| ROE and RoNW tiles | 6 or 9 month return shown with no period | Period not carried | A part-period return is labelled or not shown | `kpi-period.test.ts`: blanks every period figure with no proven fiscal year, and keeps point-in-time figures | live | E-kpi-part-year-return |
| Listed and current IPOs, financials | Latest year missing or draft figures shown | Final document not read again | A final document replaces draft figures within a cycle | `reread-order-upcoming-first.test.ts`: E-final-doc-years-missing: an IPO listed in the last 30 days counts as just closed, an old | live | E-final-doc-years-missing |
| Veritas, profit | Profit stayed blank after the final document was re-read | A wrong draft read blocked the RHP's correct figure | A draft never blocks a final document's figure | `filing-persister-draft-figures-as-final.test.ts`: writes the profit of every year, and never stores the average | release C39 (27 Dec) | E-veritas-profit-blank |
| Atomberg, FY2024 financials | Revenue, EBITDA, profit, total income not read | 'Summary of profit and loss' title and wrapped years not understood | Those headings are read | `test_extract_financials_wrapped_interim_years.py`: test_summary_page_reads_the_three_full_years_only | live | E-atomberg-statement-heading |
| EPS (review) | EPS contradiction check skips 'summary' pages | Page pattern too narrow | The check runs on every statement page | no test yet | not fixed | E-eps-check-skips-summary-page |
| 9 open and upcoming IPOs | Printed balance sheet and ratio rows not read | Reader does not take those row labels | Every printed row in the plan is read | `test_missed_nine_rows.py`: test_total_revenue_is_total_income_when | live | E-balance-ratio-missed-9 |
| Atomberg, Neptune, borrowings | Borrowings blank though printed | Formula labels and garbled totals | Read those forms or record why not | no test yet | not fixed | E-borrowings-unread-layouts |
| Net worth (made-up input only) | A footnote mark can be stored as -100 | Guard runs after unit conversion | Test footnote marks before converting | no test yet | not fixed | E-networth-footnote-unit-guard |
| Shree Balajee Tapes, net worth | Prospectus prints two FY26 net worth figures; we show Rs 7.15 cr | Conflict inside the filing | Show one with its page, or say the document disagrees (ruled: left as stored) | no test yet | ruled: left as stored | E-balajee-networth |
| TMC Transformers, net worth and price to book | Correct figure blanked over a 0.01 rounding difference | Two checks used different tolerances | One tolerance: a rounding difference never blanks a figure | `chittorgarh-value-fill.integration.test.ts`: records a filing figure the page rounds as the document figure, and keeps it on the next r | live | E-fill-rounding-blank |
| Reservation card | Legal limits 50/35/15 shown as the offer's split | Page drew allocation limits, not shares | Limits are labelled Up to / At least, or the real split is shown | `CategoryReservationSection.limits.test.tsx`: shows the split from the share counts and no limits table | live | E-resv-limits-not-split |
| Ecofuel, eligibility | Regulation 6(1) shown; RHP says 229(2) | Wrong ICDR chapter not refused | A regulation from the other chapter is never stored or shown | `filing-persister-regulation-segment.test.ts`: a draft citing the wrong chapter writes nothing either | live | E-sebi-regulation-wrong |
| Ecofuel, promoter holding | A correction notice's 'Our Promoters:' heading blocks holding (71.16%) | Holding family matches the word promoter anywhere | A notice blocks only the fields it changes | no test yet | not fixed | E-ecofuel-notice-heading |
| New IPO with a notice on file | Share counts and issue amounts all blank | Notice on file before the first read blocked every amount | Read amounts the notice does not touch | `filing-persister-share-facts.test.ts`: takes the share counts from a filing when the notice | PR 2315, after 27 Dec | E-corrigendum-new-ipo-blank-counts |
| Listed mainboard IPOs | No final prospectus although NSE publishes it by ISIN | No discovery path asked that address | Ask NSE by ISIN after close | `nse-final-prospectus.integration.test.ts`: takes mainboard IPOs with an ISIN, closed or listed within 30 days, holding no official pr | PR 2320, after 27 Dec | E-final-prospectus-nse |
| Stored page text (from code, not reproduced) | An empty or poor first read of a page is kept | Insert ignores a later read | A better read replaces a worse one | no test yet | not fixed | E-offer-doc-pages-first-read-kept |
| Category Details | Exchange codes (FI, IC, MF) shown to readers | Codes printed raw | Plain names | `InfoSection.test.tsx`: renders the stored { codes, original } object as plain names | release C39 (27 Dec) | E-category-codes-plain |
| Bid window rows | Garbled labels; 7 rows fell to 1 on re-read | A re-read with fewer passing rows replaced the list | A re-read never replaces a fuller list with a poorer one | no test yet | live | E-bid-window-labels |
| IPO pages | Discount 'not applicable' wrong, address repeats city and PIN | Display logic | Page text matches the stored facts | `company-address.test.ts`: adds nothing to an address that carries its own PIN | release C39 (27 Dec) | E-page-text-faults |
| 7 IPOs, registrar contact | General registrar phone or email shown instead of the filing's | A later read of another document replaced the RHP's contact | The issuer's own filing contact is kept | `registrar-contact-keep.integration.test.ts`: survives a later write of the same firm | release C39 (27 Dec) | E-registrar-contact-own-document |
| Shriram, Svatantra, Atomberg, fresh and OFS | Amounts worked out as shares x price differ from the printed ones | Printed amount not used | A printed amount wins over a worked one | `test_advert_fresh_at_cap.py`: test_publishes_the_printed_cap_price_amount | release C39 (27 Dec) | E-round1-wrong-values |
| Integris, borrowings | 15.85 cr shown; the RHP balance sheet prints 17,294.58 million (p111) | Not traced | Borrowings come from the balance sheet's total | no test yet | not fixed | E-integris-borrowings-wrong |
| Shree Siddhivinayak, net asset value | 51.16 from before the bonus issue; adjusted figure is 20.47 | Reader takes the first row | The adjusted row wins when both are printed | no test yet | being fixed | E-nav-before-bonus |
| Ujin Pharma, timeline | RHP filed shown as 1 Dec; cover is dated 11 Dec | Not traced | The filed date is the cover date | no test yet | being fixed | E-rhp-filed-date-wrong |
| Crystal Crop, compliance officer | Job title inside the person's name ('Vikram Singh. Company Secretary and Compliance Officer') | Name reader does not stop at a title | The name holds the person's name only | no test yet | being fixed | E-officer-title-in-name |
| Conceptia, anchor names (C39 review W1) | An older read's name is kept over a corrected one | keepStoredNames trusts any stored name | A newer read of the same or a higher document replaces names | no test yet | not fixed | E-anchor-stored-names-win |
| Net offer (made-up input only) | API can serve a net offer the page withholds; a stale printed one stays | The API skips one check | API and page apply the same check | no test yet | not fixed | E-net-offer-stale |
| Fresh issue (C39 review W7, made-up row) | A floor amount can be published when two cells are misread | Falls back to the offer sentence | Use the sentence only when it matches an amount proven at the cap | no test yet | not fixed | E-advert-floor-amount-sentence |
| Revenue, PAT, EPS (C38 review W3) | A misread prospectus could replace a correct advert figure | A withheld RHP leaves no receipt | A withheld final document still counts in the cross-check | no test yet | not fixed | E-cross-doc-advert-veto |
| Page check, 56 IPOs | 35 cells counted wrongly; a shown value was never judged right or wrong | Check counted by field name and did not compare | Every printed cell is counted and compared with its source | `page-completeness.test.mjs`: the full page score | PR 2281, after 27 Dec | E-page-score-fix |
| A final prospectus amount, then an earlier document read again (B1, PR 2386 review; made-up read, real code path) | The RHP or price band advertisement could overwrite the prospectus amount on a closed issue | Every document is recorded as source DRHP, so the guard did not see the document type, and the column order ranks an RHP above a prospectus | After the close a prospectus amount stands against an RHP, draft or advertisement | `filing-persister-final-amount.test.ts` (B1), `filing-persister-final-amount-consolidator.test.ts` | this PR | E-offer-doc-overwrites-final-amount |
| Travelstack, fresh issue | Final Rs 198.71 crore about to become Rs 200 crore on a re-read | An RHP cover was let replace any Chittorgarh value (OD-296 change in PR 2290), and its "up to" amount is not the final one | After the close a stored final amount stands until the prospectus or the exchange (OD-391) | `filing-persister-final-amount.test.ts`: keeps Travelstack's final fresh issue | this PR | E-offer-doc-overwrites-final-amount |
| Swara Baby, fresh issue and offer for sale | RHP prints "up to" Rs 500 cr and Rs 300 cr; final prospectus prints Rs 450.00 cr and Rs 181.69 cr; an empty leg beside a final one could take the RHP's amount | The OD-391 guard looked only at filled columns | An empty leg of a closed issue takes a pre-final amount only when the legs add up to the final issue size | `filing-persister-final-amount.test.ts` (W1), `field-plan-walk-doc-own-record-item41.test.ts` | this PR | E-offer-doc-overwrites-final-amount |
| Carlsberg India, anchor investor names (found 27 Dec) | Names are cut or misspelt on the live page, for example "SB CONSERVATVE HYBRID FUND" and "HDFC M UTUAL FUND" | Name lines were grouped by nearest row centre, losing outer lines of tall cells; OCR replaced clean text on born-digital pages; the re-read kept stored names | Every anchor name is read whole, or left blank with a reason | tests in PR 2374 | still wrong on the live page 27 Dec 22:05; PR 2374 draft | E-anchor-names-cut |
| Ujin Pharma, RHP filing date (found 27 Dec by the nightly page check) | Timeline says the RHP was filed on 1 Dec 2026; the cover is dated 11 Dec 2026 | OCR of the scanned price band advert read 11 as 1 and overwrote the cover's date | The filing date comes from the document's cover; a scanned advert never overwrites it | tests in PR 2352 | still wrong on the live record 27 Dec 22:05; reviewed, waiting for a release | E-rhp-filed-date-wrong |
| Oswal Cables, P/E range (found 27 Dec) | Page showed 65.36x to 69.28x; the price band advert prints 65.33x to 69.25x | The printed P/E was used only as a 1% check; price divided by a rounded EPS was served | When the printed P/E agrees with our calculation, the page shows the printed figure | tests in PR 2383 | fixed on the live page from the release branch (checked 28 Dec 02:24 IST); PR 2383 carries it to main | E-pe-from-rounded-eps |

Already stated in this spec, so not repeated: E-cross-doc-advert-veto (§6); E-holding-from-filing (§4 holding); E-corrigendum-reservation-split (§6); E-draft-split-outlives-final (§2 document order); E-corrigendum-supersedes (§6); E-utazzo-no-document (§6); E-final-doc-never-read (§6); E-docs-never-retried (§6, C6); E-read-not-shown (§6); E-advert-holding-shares-borrowings (§6); E-website-lm-stored (§4 companyWebsite); E-airpro-post-issue-holding (§4 holdingAfter).
