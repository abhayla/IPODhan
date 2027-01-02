# Data sourcing: the pull model

> ### Status — complete and ready for your read; no finding is open
>
> Every finding from the four review passes is dispositioned — fixed, deferred with a named trigger,
> or deliberately not done. Each finding that needs code names a build item in §7.1. **§8 is the
> honest account of what is measured, what is read from the code, and what is judgement** — read it
> before approving anything here.
>
> Four owner decisions remain yours (§0.0.2). None of them blocks this design, and none is assumed:
> build items 1–10 and 12–15 can be scoped on your word alone; only item 11 waits on O-2.
>
> **Do not trust any finding count typed in this document.** `findings.json` is the register and it
> changes; a number written here is stale the moment it is typed. Run the check instead:
>
> ```
> node docs/design/check-design-consistency.mjs --gate
> ```
>
> It prints the live counts and fails if this document contradicts the register, the field spec, or
> an owner decision.
>
> **Scope (owner, 2026-09-08): phase 1 is open and upcoming IPOs only — 19 today, all plain `IPO`,
> mainboard or SME.** No closed IPO is touched. Closed IPOs follow afterwards, one at a time, newest
> close date first.

Author: this session, 2026-09-08. Origin: owner comment O-8 in `docs/ops/work-tracker.md`.

Abhay's requirement, in his words: *"almost ninety percent of our data should come from the offer
documents. These are the primary source. All those websites are only for verification. They are not
the source of the data."*

Every number in this document was measured during this session against the production database
through the read-only tunnel, or read out of the named file. Nothing is carried forward from an
earlier note. Where a measured number differs from an earlier one, the measured one is used and the
difference is stated.

---

## 0.0 The decisions this design is built on

You asked how you would know this design follows your guidance rather than my judgement. This
section is the answer, and `check-design-consistency.mjs` check **D10** enforces it: every row below
names a section of this document, and the check fails if that section has gone missing or if the
decision's signature has stopped holding. So the claim "the design follows your decisions" is a
command you can run, not a sentence you have to trust.

**Two rules for this table.** Your words are quoted, never paraphrased into something stronger. A
decision you have not actually made is in the second table, not the first — I do not get to promote
it by assuming.

### 0.0.1 Decisions you made — the design is bound by these

| id | Your words | Date | Lives in | What D10 checks |
|---|---|---|---|---|
| OD-1 | *"Target should be 100%. If the field value comes from offer document then it should extracted from offer document."* | 2026-09-08 | §1.1 | the 100% target is stated; no blended-90% target survives anywhere |
| OD-2 | *"Keep those five on the exchange, as a written, named exception to the 100% rule."* — then extended to the whole timetable family | 2026-09-08 | §1.2.1 | E-1 exists and its size matches the field spec (also D3) |
| OD-3 | *"Retire the Moneycontrol scraper."* | 2026-09-09 | §1.11.1 | the field spec serves zero fields from Moneycontrol |
| OD-4 | **Replaced** for which source wins: [module 1 spec §1](https://claude.ai/artifact/BS57Mb4zp1HNCXnT6W8ru1#1-source-order) (history). *"Change the source priority so the offer document outranks every website for the fields it contains."* | 2026-09-08 | §1.1, O-5 | every non-E-1 field the document prints ranks the document first |
| OD-5 | *"Make this priorities configurable... we should not be required to change the code."* | 2026-09-08 | §2.3.5 | the section exists |
| OD-6 | *"Verification is a read, not a write."* | 2026-09-08 | §2.5 | the section states it |
| OD-7 | A value we could not re-source is kept and marked stale, never blanked | 2026-09-08 | §2.6 | the section exists |
| OD-8 | *"Freeze a withdrawn page with a notice."* | 2026-09-08 | §2.9 | the section exists |
| OD-9 | *"Is there a unique ID for each IPO? If yes then there should be only one row for each IPO."* | 2026-09-09 | §2.3.1 | the one-row / late-binding identity rule is present |
| OD-10 | *"Agreed, child-table writer is item 1."* | 2026-09-08 | §7.1 | item 1 of the build sequence is the child-table writer |
| OD-11 | *"There is no phase 2."* | 2026-09-08 | whole doc | no work is parked in a phase 2 (also D9); every deferred finding names its trigger (D9b) |
| OD-12 | Phase 1 is open and upcoming IPOs only | 2026-09-08 | header | the scope is stated (also D6) |
| OD-13 | *"Drop the extractor and mark it deliberately unread."* (basis-of-allotment) | 2026-09-08 | §5.4 | the section exists |
| OD-14 | Twenty-five fields are retired and must never be written | 2026-09-08 | §1.12 | the section exists |
| OD-15 | *"Nothing outside reads that API."* (the 19 dead API fields) | 2026-09-08 | §1.12 | the section exists |
| OD-16 | *"Merge the two rows."* (the duplicate Asset Reconstruction row) | 2026-09-09 | F-55 | done on production; the duplicate invariant holds |
| OD-17 | *"Do not proceed below 95% confidence... ask ONE question at a time, each with your recommendation and a one-line reason."* | 2026-09-08 | how this doc is written | not mechanically checkable — stated so it is not forgotten |
| OD-18 | *"Every number you state must be measured in this session and its source named."* | 2026-09-08 | whole doc | hand-typed counts the generator owns are banned (D2) |
| OD-19 | *"Offer document never on a clock. Live figures only during bidding. Subscription-related work can run every hour or even thirty minutes, but not the scraper that is fetching the IPO data. Three runs a day, midnight, eight in the morning, two in the afternoon. Add another cycle at ten o'clock at night that deals only with old IPOs, latest closed first, at most 10 old IPOs a day, do not repeat which are already done."* | 2026-09-09 | §2.1, §5.1 | four named jobs at the stated times, and no section schedules a document read on an interval (D12) |
| OD-20 | *"Crore should be the default for every amount column."* | 2026-09-09 | §5.2 | the amount-column inventory matches the money columns the schema actually has, with none unclassified (D13) |
| OD-21 | *"Go with your recommendation"* — per-field validation before the write, the failing field dropped with its cause, rank 2 asked, and no timed retry | 2026-09-09 | §5.3 | the section specifies per-field validation and names the failure row it writes |
| OD-22 | Closed IPOs are in the build, drained by the 22:00 job, not deferred behind preconditions | 2026-09-09 | §6 | §6 specifies a scheduled job with a done-marker, not a deferral |
| OD-23 | Offer documents and the data taken from them survive close and listing | 2026-09-09 | §0.5 | **SUPERSEDED by OD-32** (2026-09-09, later the same day). The half that survives is the DATA: extracted text is kept for the life of the IPO row. The half that does not is the PDF, which OD-32 keeps for seven days after its last successful extraction and then deletes. The row stays here because a decision is never deleted, only superseded |
| OD-24 | A new owner fork is recorded, marked provisional and continued on the recommendation — never guessed silently, never a halt | 2026-09-09 | §0.0.2 | every `PROVISIONAL on O-nn` marker names a row in §0.0.2, and every row this run added carries a marker or says it blocks nothing (D14) |
| OD-25 | Probes are the standard of proof: a claim about a source, a document, the code or the data cites a probe output, a saved payload or a `file:line` | 2026-09-09 | §0.0.3 | every rank in Appendix A carries an evidence reference that resolves (D15) |
| OD-26 | The finish line is the five-part definition of done in the implementation-ready contract, and provisional items are allowed to remain | 2026-09-09 | §8.4 | not mechanically checkable — recorded so it is not quietly widened |
| OD-27 | *"The live figures job should have its own lock. The data job and the ten o'clock job can share the heavy one. The data job must never block the live figures."* | 2026-09-09 | §2.1 | two named locks exist in §2.1 and the live-figures job is not gated on the heavy lock (D17) |
| OD-28 | *"Subscription and the demand graph only when bidding is on. The grey market premium every thirty minutes whenever an IPO is upcoming or open."* — decides O-13 | 2026-09-09 | §2.1 | §2.1 gates subscription and demand graph on bidding hours and does NOT gate the grey-market premium on them (D17) GMP part superseded by OD-172 (2026-12-06). **D297 (owner, 31 Dec 2026, workflow page requirement 1.32) amends the live window:** the half-hourly scan of open IPOs runs from 10:00 to the 19:30 scan (was 18:30), and the 19:00 and 19:30 scans read the same details as the others. |
| OD-29 | *"Yes I accept 15-minute delayed prices from the exchanges' public endpoints, with the 90-day windows."* Measured 2026-09-24 (F-160): 121 of 129 IPOs listed in the last 90 days have no ISIN on staging, which the BSE half of this job needs; the pull walk mostly never asks for it. — no broker feed reaches the public site | 2026-09-09 | §2.1, §1.9 | a post-listing price window of 90 days at 15 minutes is stated, and no broker feed (Kite, SmartAPI, Upstox) is named as a public-site source (D17) |
| OD-30 | Within one document type the later filing date wins; a corrigendum overrides only the fields it names and freezes them; the final prospectus is terminal (corrigenda: after admin review, OD-90) | 2026-09-09 | §2.5, §3 | the three rules are stated and each names its test (D17) |
| OD-31 | *"Check again on the morning an IPO is due to open, before it opens."* — a discovery-only check about 09:45 IST, its time set by probe | 2026-09-09 | §2.1 | the opening-day check exists, is discovery-only, and its time cites the probe output (D17) |
| OD-32 | *"We read the document, retain it for a week so that we re-read it if previous reads were not successful and then delete it."* — REPLACES OD-23 | 2026-09-09 | §0.5.1, §6 | extracted text is kept for the life of the IPO row, the PDF for seven days after its last successful extraction, and no section keeps a PDF for the life of the IPO or schedules a re-download of an extracted document (D17) |
| OD-33 | *"Once a scraper scrapes an IPO document it should not rescrape the same document again. Only a new document for an existing IPO is scraped."* | 2026-09-09 | §2.1, §2.5 | the sha256 identity rule and the removal of the timed backoff retry are both stated with a named test (D17) |
| OD-34 | Identity binds in order: CIN, then the SEBI draft filing number, then the exchange symbol, then the normalised name; a name-only row is flagged (step 2 replaced by OD-89) | 2026-09-09 | §2.3 | the four-step order is stated in that order and the name-bound flag exists (D17) |
| OD-35 | One row is one offering: same identifier and open dates within 180 days is the same offering; an offering-type change is a new row; a lapsed draft at twelve months is a new offering | 2026-09-09 | §2.3 | the 180-day rule, the offering-type rule and the lapsed-draft rule are stated, and the twelve months cites the ICDR clause fixture (D17) |
| OD-36 | Document handling: multi-part filings, image-only pages to OCR, one blank-password attempt, content sniffed before store, the exchange's document id stored | 2026-09-09 | §2.2.1 | the five handling rules are stated and each names a real fixture (D17) |
| OD-37 | Download limits: host allow-list, private and loopback addresses refused, 100 MB cap, two-minute timeout, every refusal logged with its cause | 2026-09-09 | §2.2.1 | the five limits are stated with their numbers and the refusal log line is named (D17) |
| OD-38 | Three consecutive no-such-symbol reads stop the price job and set DELISTED (delisting half amended by OD-132: only an explicit exchange delisted status counts); every automatic merge is logged and reversible; a merge touching a live IPO posts to the Notifier | 2026-09-09 | §2.3, §2.9 | the delisting rule, the merge log and the unmerge command are stated (D17) |
| OD-39 | *"The reader should see where a number came from and when it was last confirmed."* | 2026-09-09 | §2.11 | §2.11 names the component file, the query and the cache key for the source-and-confirmed line (D17) |
| OD-40 | After a cycle writes published fields it drops the Redis keys and calls one authenticated revalidate endpoint with the touched slugs | 2026-09-09 | §2.11 | the end-of-cycle revalidate call is stated once per cycle and the timed rebuild is cited from code (D17) |
| OD-41 | After a merge: canonical tag on every IPO page, sitemap from live rows only, retired slugs permanently redirected | 2026-09-09 | §2.11 | the three SEO rules are stated and the redirect table is cited (D17) |
| OD-42 | Every check this design names has a registered consumer that reads it | 2026-09-09 | §4 | every design check id appears in `docs/reviews/detection-checks/` with a consumer (D18) |
| OD-43 | Test corpus: one directory per source, a header per fixture, no PDFs committed, a weekly live shape check, the legacy fixtures backfilled or deleted | 2026-09-09 | §4.5 | the corpus rules are stated and the weekly shape check names what it files (D17) |
| OD-44 | Switch-over is a per-IPO staged flip: reconciliation groups flip together, open and upcoming IPOs first, two clean staging cycles as proof, per-field rollback | 2026-09-09 | §6.6 | the flip order, the group rule and the two-cycle proof are stated (D17). The contract called this §6.5; that number was already the document-type precondition, so it is §6.6 |
| OD-45 | *"Running cost has to be measured, per job, against the box we actually have."* — per-job budgets, an alarm at 150 percent for three days, zero paid API calls in phase 1 | 2026-09-09 | §7.4 | the cost table exists, every row cites a probe output, and the zero-paid-call rule is stated (D17) |
| OD-46 | Four more walkthroughs on real IPOs: a corrigendum, a fixed-price SME, a rename between draft and RHP, an FPO | 2026-09-09 | §8.2 | four walkthrough files exist under `docs/design/walkthroughs/`, each complete or ending at a named untested rule (D17) |
| OD-47 | The first run's shortfalls are closed: evidence for the remaining source ranks, all eighteen open findings resolved, one fresh second review round | 2026-09-09 | §8.2 | `findings.json` carries zero OPEN findings and A.0 records a sixth verification round (D4, D5) |
| OD-48 | *"Ensure that no error should occur even for world's largest IPOs in rupees terms."* — the five retail columns stay in rupees with a unit tag; decides O-12 | 2026-09-09 | §5.2 | the five rupee columns are named exceptions with their precision, and the scale test is specified (D17) |
| OD-49 | PR #432's red gate is fixed by routing the merge tool through the shared write path, never by grandfathering it into the shrink-only ratchet baseline | 2026-09-09 | §8.3 | build item 19 exists and no section proposes editing the write-ratchet baseline (D17) |
| OD-50 | *"Avoid lot of deployments. If there is any urgent code change, it should happen the same day in the evening. If it is a normal code change, then it can be delayed for a week, or maybe it can happen on weekends."* | 2026-09-09 | §7.5 | the branching model and the two deploy cadences are stated, and the release grouping lists every build item (D17) |
| OD-51 | *"For settings, we should use customization not code changes. When I said change the source of the field from currently one to three, you should just make a small customization change, not a code change. Everything is properly modularized and can easily be updated without affecting the whole code."* | 2026-09-09 | §7.6 | every tunable named in the design appears in the configuration schema, and the module map with its dependency rule is stated (D17) |
| OD-52 | *"How will the implementation prove it has followed this design, rule by rule?"* — every normative rule gets an id, every build card lists the ids it implements, every test declares them, and CI refuses a PR that breaks the chain | 2026-09-09 | §8.5 | every R-id in `docs/design/rules.json` is claimed by at least one build card, with zero orphans (D19) |
| OD-53 | *"Go with your recommendation for O-14"* — the 19 offer-for-sale rows are SEBI's OFS-through-stock-exchange mechanism, not the OFS component of a public issue; the 19 rows already-listed-public-sector names with no lot size and no document are frozen as non-IPO listings with a notice (reusing the OD-8 withdrawn-page freeze mechanism), out of phase 1, so the pull walk spends no document budget on them | 2026-09-09 | §1.11 | §1.11's OFS row states the freeze, not a page-shape build, and no section still marks O-14 provisional |
| OD-54 | *"Yes I accept 15-minute delayed prices from the exchanges' public endpoints, with the 90-day windows"* and *"go with your recommendation for O-15"* — post-listing prices are 15-minute-delayed values polled from the free NSE/BSE public quote endpoints, labelled "delayed", for 90 days after listing then frozen with the last price and its date; no broker feed on the public site; the licensing caveat stays recorded | 2026-09-09 | §1.9, §2.1 | §2.1's post-listing price rule is stated as decided, the licensing caveat sentence survives, and no section still marks O-15 provisional |
| OD-55 | *"Accuracy is more important than completing everything fast. There's no need to hurry. Let the scraper take whatever time it needs to scrape each of the documents of each of the IPOs and get everything right. Do not create any new scraping loop; update the existing scraper so that in the first round itself it reads the document carefully and gets all the details. Who set up that ten-minute limit? I never approved that."* — restates OD-19 ("offer document never on a clock") for the per-document extraction step itself: the 10-minute and the planned 30-minute per-document timeouts were derived numbers from item 7 part A's chain (`EXTRACT_TIMEOUT_MS`), never the owner's; the document job is its own job with its own lock and never delays the live-figure job; per-document extraction is unbounded except a 2-hour hung-process ceiling, which on trip records every unread page by page number and reason; OCR runs single-threaded at low priority; the document job stays outside market hours by default; no deferred or second OCR queue is built | 2026-09-11 | §2.1 | §2.1 states the document job is unbounded per document except the 2-hour hung-process ceiling, cross-references OD-19, runs under its own lock, and no per-document budget under 2 h appears anywhere in the design or the cards |
| OD-56 | *"Go with your recommendation"* on the single-pass question, answering *"I don't want the scraper to run again and again for the same IPO... the first round of scraper itself is correct"* — the scraper reads an IPO **once per STAGE CHANGE**, never more: announced (DRHP: company, promoters, financials, objects), open (RHP + exchange: price band, lot size, dates, subscription), closed (allotment basis, final subscription), listed (listing price). **Within a stage a field that was read successfully is NEVER read again.** A field whose source did not yet exist at the previous stage is a FIRST read at this stage, not a re-read — the distinction that keeps "no second round" from meaning "a price band that is published after announcement is missed forever". Measured at the time of the decision: 13 UPCOMING IPOs held only 5 documents between them, so a literal one-scrape-ever rule would publish a blank price band for every IPO that files its RHP after announcement | 2026-09-18 | §2.1, §3 | no section schedules a repeat read of a field already SUPPLIED within the same stage, and every stage boundary names what becomes newly available at it |
| OD-57 | **(a) and (b) replaced** for which source wins: [module 1 spec §1](https://claude.ai/artifact/BS57Mb4zp1HNCXnT6W8ru1#1-source-order) (history). *"Go with your recommendation"* on the tie-break question — **the winner on a disagreement varies by field family, not one global order**: (a) **dates and status** (open, close, listing, allotment) → the **exchange** wins, because the offer document states an INTENDED schedule while NSE/BSE record what actually happened; (b) **money and share counts** (issue size, price band, face value, fresh issue, OFS, lot size) → the **document** wins, being the legally filed figure, and websites retype it (the BSE share-count-as-rupees class); (c) **names and identifiers** (registrar, lead managers, company name, symbol, ISIN) → the **document** wins AFTER normalisation, since "Mudra RTA Ventures Private Limited" vs "Mudra RTA Ventures Pvt Ltd" is a formatting difference, not a disagreement; (d) **live numbers** (subscription, GMP, current price) → the **exchange** always, the document cannot contain them. One sentence: **the document is the authority on what the company promised; the exchange is the authority on what actually happened.** Measured at the time of the decision: of 28,946 real disagreements, dates were the largest family at 12,719 across 44 IPOs, money/counts 8,938 across 229, names/ids 6,344 across 55 — so a global "document always wins" rule would have been wrong 12,719 times | 2026-09-18 | §2.3.5, §3 | the priority resolution is stated per field family, and no section applies a single global source order to both dates and money |
| OD-58 | *"Also increase the number of sources for better confirmation for correct data"* — a field is confirmed by AGREEMENT BETWEEN INDEPENDENT WITNESSES, so the witness list is widened beyond the four usable today (DOC, NSE, BSE, CHITTORGARH; MONEYCONTROL is retired per OD-3). At least one witness must be a source OUTSIDE the offer document — the data the exchange PUBLISHES on its public pages, not the document downloaded from it, because re-reading the same PDF proves only that the parser is consistent. Measured at the time of the decision: **all 8,010 field instances in `field_sources` had exactly ONE source** — no field had ever been written by two sources, so the cross-check had never once had the data to run; and of 190 manifest fields, 50 had three ranked sources, 72 had two, and **68 had exactly one** (document-only fields such as `cin`, `compliance_officer_phone`, `cut_off_price`, `sebi_regulation_cited`, which no exchange publishes) | 2026-09-18 | §1.1, §2.3.5 | every field names its witnesses; a field with two or more carries a comparison rule; the document-only fields are labelled as such rather than described as verified |
| OD-59 | *"Go with your recommendation"* on comparison semantics — **agreement is judged on the MEANING of a value, never on its text.** Numbers compare as numbers (`10`, `10.00` and `₹10` are one value); dates compare as dates; text compares after normalising case, punctuation and corporate-form words (`Pvt Ltd` = `Private Limited`, so "Mudra RTA Ventures Pvt Ltd" and "Mudra RTA Ventures Private Limited" are the SAME registrar, not a disagreement). **Money and share counts agree within 0.5%** — independent sources round the same figure differently — but **identifiers (ISIN, CIN, symbol, PAN) must match EXACTLY**, because there is no "close enough" for an identifier. Measured at the time of the decision, classifying all 28,946 recorded disagreements by shape: 19,967 genuinely different text, 3,595 genuinely different numbers, but **2,494 were the same number written differently, 1,207 were within 0.5% rounding, and 1,683 were a source returning zero** — so at least 5,384 of them (19%) were never disagreements at all, only comparison failures. Without this rule roughly one field in five is flagged DISPUTED for no real reason, the verdict column becomes noise, and a reader who sees "sources differ" on every second field stops trusting the warning — which defeats the purpose of having one | 2026-09-18 | §2.3.5, §3 | every field with two or more witnesses names its comparison rule by type, and no section compares two values as raw strings |
| OD-60 | *"Go with your recommendation"* on abstentions — **a source that returns zero, null or an empty value has ABSTAINED; it has not voted.** A field whose other witnesses agree but whose third witness returned nothing is `UNCONFIRMED` (only one real answer) or `CONFIRMED` (two real answers that agree), and is **never** `DISPUTED` on the strength of the silence. Treating an absent value as a contradicting opinion is what produced **1,683 false conflicts** in the measured data — `issueSize` of `"8250000000.00"` against `0` is not two sources disagreeing about the issue size, it is one source having no data, recorded as though it had an opinion. The distinction also protects a correct document value from being made to look doubtful by a website that simply had not published yet, which is the ordinary case for a price band between announcement and the RHP (OD-56). **Related: F-188** (2026-09-26) measures this abstention rule being violated in practice by the document-discovery chain -- an NSE empty-but-HTTP-200 reply for an unlisted SME issue was recorded as an answer, and a round where every consulted exchange only abstained was recorded as a failure; the fix (`not_carried` outcome, `EXCHANGE_ABSTAIN_OUTCOMES`) makes the chain conform to this OD | 2026-09-18 | §2.3.5, §3 | the verdict rules distinguish "no answer" from "a different answer", and no section counts a null, zero or empty response as evidence of disagreement |
| OD-61 | *"keep everything admin only... no user should not see any disagreement"* — **a disagreement between sources is NEVER shown to a reader.** The page shows the winning value and, per OD-39, where it came from and when it was last confirmed; it shows no caveat, no "sources differ" marker and no second value, whatever the verdict. Disputes live only on the admin surface. This CONFIRMS the behaviour `web/components/ipo-detail/FieldProvenanceLine.tsx` already implements, and settles it as an owner decision rather than an implementer's reading: that component's header asserted "a disagreement between sources is never shown here. Per OD-39 that is admin-only", but OD-39 itself says only *"The reader should see where a number came from and when it was last confirmed"* and never mentions disagreements — so the rule was, until now, a code comment citing a decision that did not contain it. The owner also notes a future admin feature may let an admin see and hand-edit disputed fields on an IPO's page; not in scope now. Measured at the time of the decision: the admin surface for this ALREADY EXISTS and works — `/admin/conflicts` (view, filter by severity and IPO, one-click resolve with source selection, bulk resolve, auto-resolve, optional field protection, audit trail), `/admin/edit/[slug]`, and five `/api/admin/conflicts/*` routes — with 31,659 of 45,804 conflicts resolved, but **every resolution recorded `resolved_by = SYSTEM`** (31,653 `AUTO_RESOLVED_VALUES_CONVERGED`, 6 `EXCHANGE_CONSENSUS_OVERRIDE_HELD_VALUE`): no human has ever resolved one, and the 14,145 still open are precisely the cases automation could not settle | 2026-09-18 | §2.11, §3.4 | no reader-facing section renders a conflict, a verdict other than the chosen value, or a second source's value; §3.4's visibility for an unresolved disagreement is the nightly report and the admin surface, never the public page |
| OD-62 | *"Go with your recommendation"* on missing values — **a field no source could supply stores a REASON CODE, never a bare null.** Four codes cover the measured cases: `SOURCE_UNREACHABLE` (the site was down, refused, or the host was not resolvable), `NOT_PUBLISHED_YET` (the value does not exist yet — the ordinary case for a price band between announcement and the RHP, per OD-56), `EXTRACTION_FAILED` (we held the document but could not read the field), `FAILED_VALIDATION` (a value was read but failed its shape check, e.g. a 7-digit phone number or a CIN that is not 21 characters). A null teaches nobody anything and cannot be acted on; a reason code also lets the NEXT stage pass decide intelligently — `NOT_PUBLISHED_YET` means ask again at the next stage boundary, while `FAILED_VALIDATION` means the extractor itself needs fixing, and those deserve opposite treatment. Measured at the time of the decision: **12,701 plan rows across 71 IPOs currently hold no value** (NOT_AVAILABLE_YET 6,437 / 60 IPOs, CHECK_FAILED 6,232 / 71, EXHAUSTED 32 / 32), and `field_extraction_failures` — the table item 4 built to carry exactly this — **holds ZERO rows**; working out that the underlying cause of one 4,189-row cluster was missing `company_website` values took an afternoon of ad-hoc querying that a reason code would have answered in one **Extended 2026-09-23 by OD-77 with a fifth code, `NOT_SOURCED`.** | 2026-09-18 | §2.5, §3 | every terminal not-supplied state carries a reason code from the named set, and no section leaves a field absent without one |
| OD-63 | *"Also add them to the admin/conflicts so that admin can review and update"* — **the admin surface shows ABSENCES as well as DISAGREEMENTS.** `/admin/conflicts` is extended from a disagreement queue into a data-quality queue: alongside each unresolved conflict it lists every field carrying an OD-62 reason code, grouped by reason and by IPO, and lets the admin supply the value by hand through the existing field-edit and field-protection path. Rationale: a disagreement and an absence are the same problem for an admin — a field whose value cannot be trusted — and splitting them across two screens means the larger population is the one nobody looks at. Measured at the time of the decision: the dashboard already exists and works (view, filter by severity and IPO, one-click resolve with source selection, bulk resolve, auto-resolve, optional field protection, audit trail, plus `/admin/edit/[slug]` and five `/api/admin/conflicts/*` routes), and 31,659 of 45,804 conflicts are resolved — but **every resolution records `resolved_by = SYSTEM`, so no human has ever used it**, while the absence population it does not yet show is 12,701 fields across 71 IPOs | 2026-09-18 | §2.11, §3.4 | the admin surface section lists both the unresolved-disagreement queue and the reason-coded absence queue, and names the path by which an admin supplies a value by hand |
| OD-64 | *"For IPOs which are only for NSE... NSE should be first source... BSE should not be there because this is an NSE only IPO. If there is a BSE only IPO again the status should come from BSE... but NSE should not be an option"* — **source priority for `status` and the price band is decided by WHERE THE IPO IS LISTED, not by a fixed global order.** The listing venue is the authority on its own IPO's status and band; the other exchange has no standing to speak about an issue it does not list. Ranking: **NSE-only** -> NSE, then other websites, BSE NOT ELIGIBLE. **BSE-only** -> BSE, then other websites, NSE NOT ELIGIBLE. **Both** -> the two exchanges first (implementer picks the order between them), then other websites. The rule is about ELIGIBILITY as much as order: an exchange that does not list the IPO is not a lower-ranked source, it is not a source at all. Measured at the time of the decision: `ipos.listing_exchanges` (jsonb `('NSE'\|'BSE')[]`) holds BSE-only 193, BOTH 105, NSE-only 71; the matrix today ranks `status` as `['ADMIN','NSE','BSE','MONEYCONTROL','CHITTORGARH']` and `priceRangeMin/Max` as `['ADMIN','DRHP','NSE','BSE','MONEYCONTROL']` — **fixed orders that never read `listing_exchanges`**, so NSE outranks BSE even on a BSE-only IPO. Today ZERO rows actually violate the rule (every BSE-only IPO is BSE-sourced, every NSE-only NSE-sourced) because each scraper only reads its own board — the data is clean by accident of collection, not by design, and nothing prevents the cross-write. **Note (F-135, measured 2026-09-23): NSE IPO itself is a case where the price band ad and RHP p.3 say listing is on BSE only, while staging `listing_exchanges` holds `["BSE","NSE"]` because NSE ran the bidding — a source of listing_exchanges pollution distinct from this OD's ranking fix; issue #938; no rule changed here.** | 2026-09-21 | §2.2, §2.4 | the priority matrix resolves `status` and `priceRangeMin`/`priceRangeMax` through the IPO's `listing_exchanges`, and a non-listing exchange is excluded rather than demoted |
| OD-65 | *"Everything should be done on day one itself, and it should not be repeated for the same IPO. I don't care what happens in Chittorgarh or any other website after that... one IPO, one round of document read"* — **a website's later disagreement with an offer document is NOT re-examined.** The comparison between the document and the websites happens when the document is read, and once. A website that changes its mind on day 4 does not reopen a settled field, and no job goes back to a document to re-adjudicate. This supersedes §3.2's re-read loop as a standing behaviour (see OD-67). Measured: the re-read loop was sized from "578 leadManagers conflicts"; after removing rows where a source disagrees with ITSELF, rows with a null on one side, and byte-identical values, the real count is **1 genuine conflict on staging and 2 on prod** | 2026-09-21 | §3, §3.2 | no section schedules a re-comparison of a settled field against a website, and no job re-reads a document to resolve a website disagreement |
| OD-66 | *"If a new document is coming then that should happen, and you should read the new document... if there are 10 fields, 5 provided by the previous document and 5 by the new document... you should only care about the new set of fields from the new document, ignore the mismatch of fields from the previous document"* — **a new document is adjudicated on ITS OWN fields only.** When a corrigendum or later filing arrives, only the fields that document actually supplies enter resolution. Fields the new document does not mention are left untouched: no comparison, no conflict raised, no provenance re-stamped, and no existing conflict closed on their behalf. Measured at the time of the decision: the consolidator iterates `Object.keys(incomingData)` (`data-consolidation-service.ts:1068-1073`) over a FIXED-shape object built at `data-persister.ts:894-943`, so all ~25 `ipos` fields enter the loop on every document write; an unsupplied field arrives `undefined` and is correctly skipped by the guard at `data-consolidation-service.ts:1427-1444` (`NO_INCOMING_VALUE`, no conflict row) — **but `filing-persister.ts:1228-1242` re-asserts five identity fields read off the STORED row** (`companyName`, `segment`, `offeringType`, `status`, `listingExchange`) plus `openDate`/`closeDate` fallbacks at `1289-1303`. Those are not undefined, so they pass the guard, enter full resolution as claims by source `DRHP`, and on an equal value trigger `autoResolveConverged` (`1903-1912`) — **closing open conflict rows for fields the new document never read**. The value never changes; the provenance and the conflict state do | 2026-09-21 | §2.4, §3 | the document write path resolves only the fields the document supplied, passes the identity fields as CONTEXT rather than as claims, and never auto-resolves a conflict for a field absent from the incoming document |
| OD-67 | *"Will the current field's length be able to hold the world's largest IPO? If yes, then there is no need to change it to crores"* — **the five rupee columns stay in rupees; the crore data conversion is WITHDRAWN.** Measured on the live schema: all five are `numeric(18,2)` (ceiling Rs 1,00,00,00,000 crore), not the `numeric(15,2)` §5.2's capacity table claimed. Saudi Aramco at Rs 2,50,000 crore uses **0.025%** of the ceiling — one four-thousandth, not the "one quarter" the table argued — Hyundai India 0.0028%, and our largest stored row (NSE, Rs 26,579.64 cr) 0.0027%. Verified against `information_schema.columns` and by writing the Aramco value through the type. The overflow argument that justified the migration was false, so there is no migration, no source-backed repair tool, and the OD-32 source-availability blocker (only 46 of 307 rows still hold a re-readable document) is moot rather than pending. Storage stays rupees; display converts at the edge (`formatIssueSizeCrores`); the two readers that compared crore thresholds against the rupee column are fixed (F-95/F-77, PR #871) | 2026-09-21 | §5.2 | §5.2 states the measured precision, and no section schedules a unit conversion of `ipos.issue_size`, `ipo_details.fresh_issue`/`ofs_issue` or `ipo_valuation.mcap_at_floor`/`mcap_at_cap` |
| OD-68 | *"Two IPOs data merge... that should never happen. That is the root cause and must be fixed"* — decided per scenario with real data (S1, S2, S3, S7). **Before any identity match, page-status suffixes (`-o`, `-p`, `-lt`, `-ct`) and page-title text (`(... IPO)`, `-<name>-ipo`) are stripped from the incoming name and slug; every exchange and aggregator writes into the ONE row its OD-34 identifier binds to; a record that does not bind on an identifier, but whose cleaned name matches an EXISTING live row whose known open date or price band differs, is held for review instead of creating a second row; a record with no existing row of that name is created normally (corrected 2026-09-23: the first wording would have held every brand-new IPO). **Narrowed 2026-09-23 (PR #910 review): an exact-name match whose open date moved by up to 180 days, with the same segment and no differing known price band, is the same offering postponed or corrected (OD-35) and UPDATES that row; only a differing known price band, a different segment, or a date more than 180 days away stops a name bind, and a prefix or fuzzy (typo) name match may not also absorb a moved date. The hold compares names with a fold that drops only corporate-form words (`Laxmi India Finance` is not `Laxmi Finance`), requires the same segment and offering type, and every hold is written to `audit_logs` and reported by the nightly check `i_identity_held`.** Existing title-shaped rows are renamed with slug redirects; the live duplicate pair `rays-of-belief-ltd` / `rays-of-belief-ltd-o` is merged on staging now and on production only with the release | 2026-09-23 | §2.3.3, §2.3.3.2 | the suffix and title stripping, the hold-for-review rule and the Rays of Belief / G.V. Electricals fixtures are stated |
| OD-69 | *"Not two IPOs of different companies can have the same solution... we need to handle those reasons so that those kind of issues do not happen again"* (S6). **A name alone never joins two records, and the merge tool refuses a pair whose CIN, symbol, ISIN or open date differ, whatever the names fold to.** The real look-alike pairs Himalayan Solar Limited / Himalaya Nutravedics India Limited (open 3 days apart) and Technocraft Ventures Ltd. / Technocrats Plasma Systems Ltd. are pinned as DIFFERENT by a test Narrow relaunch exception: OD-86. | 2026-09-23 | §2.3.3.2, §2.3.3.3 | the refusal rule and the two named look-alike pairs are stated |
| OD-70 | *"Separate event"* (S5, chosen with real rows: OFS 19, TENDER 16, RIGHTS 8, BUYBACK 1 on production). **A listed company's later event (rights, buyback, tender or open offer, OFS) is its own row of its own type and is never matched to the company's IPO row; an SME-to-mainboard migration (e.g. Mangalam Worldwide, effective 2025-09-18) creates NO row, because it moves listed shares and is not an offering** | 2026-09-23 | §2.3.3.2 | the separate-event rule and the no-row-for-migration rule are stated |
| OD-71 | *"Polymatech filed for an IPO last year but their IPO was rejected. If they file for that IPO again... we should create a new row because everything is different"*, then, shown OD-35's text: *"Keep OD-35 (same row)"* for a draft SEBI RETURNS and the company refiles. **Confirms OD-35 unchanged: a withdrawn draft, or one lapsed twelve months after SEBI's observations with no RHP, starts a NEW row (Polymatech, boAt / Imagine Marketing are the named cases); a draft SEBI returned and the company refiled without withdrawing updates the SAME row.** Scope clarified by OD-83: withdrawal means a SEBI withdrawal or draft lapse, never an exchange postponement. | 2026-09-23 | §2.3.3.2 | OD-35's lapsed-draft rule stands and the returned-then-refiled case is stated as same-row |
| OD-83 | *"Same IPO, one row (Recommended)"* — 2026-09-23, spec-verified first (Spec basis: OD-35, OD-68, OD-71, §2.3.3.2, F-131). **An exchange postponement or relaunch of the same issue — same company, same shares and price band, new exchange dates — is the SAME IPO and updates the same row (as OD-68 already says). "Withdrawn" in OD-71 (which starts a new row) means only a SEBI withdrawal or a lapse of the DRAFT offer document, never an exchange postponement. When an exchange assigns a new record number to the relaunch, the old record is retired once the new one binds to the row.** Measured: Dhanwel Hybrid Seeds — BSE IPO_NO 7794 (23 Jun 2026, 2,700,000 shares, band 95–99, note "issue ... has been postponed") then IPO_NO 7900 (19–21 Aug 2026, same shares and band), Chittorgarh id 2846 unchanged, listed 26 Aug 2026; IC Electricals — NSE symbol ICEL (25–30 Jun 2026, "-Issue postponed") then ICELCO (3–7 Jul 2026), same 48,39,600 shares, band 94–99, same CIN U31909DL2005PLC139412. | 2026-09-23 | §2.3.3.2 | §2.3.3.2 states that an exchange postponement or relaunch updates the same row and that OD-71's withdrawal means a SEBI withdrawal or draft lapse only |
| OD-84 | *"By filing status (Recommended)"* — 2026-09-23, spec-verified first (Spec basis: OD-35, OD-71, OD-83, §2.3.3.1 part 3, F-130, F-139). **Before an IPO has open dates, one ATTEMPT is one filed draft offer document (DRHP) together with everything that follows it — updated draft (UDRHP), RHP, prospectus, addenda and corrigenda. A NEW full draft starts a new attempt only when the previous attempt is withdrawn, returned, or lapsed (twelve months after SEBI's observations, OD-35); the status is read from NSE's offer-documents feed (Approved/Withdrawn) and SEBI's processing-status reports (F-139). Once open dates exist, OD-35's 180-day rule applies as before. Rows sharing a CIN or ISIN merge only when they are the same attempt (§2.3.3.1 part 3).** Measured: Hero Motors — DRHP received 28-08-2024, SEBI "Issue Withdrawn" 05-10-2024; DRHP received 30-06-2025, observation issued 12-09-2025; prospectus 22-09-2026, IPO 16–18 Sep 2026 → two attempts, the IPO belongs to the 2025 one. NSE — SEBI filing 33921 of 30 Dec 2016 ("Issuer needs to file fresh draft offer document") and DRHP 102189 of 18 Jun 2026 → two attempts. Imagine Marketing (boAt) — DRHP 55666 of 28 Jan 2022, UDRHP-I 97510 of 29 Oct 2025 → the 2022 draft lapsed, so a new attempt. | 2026-09-23 | §2.3.3.1, §2.3.3.2 | §2.3.3.2 defines an attempt by filing status before open dates exist and names the status sources |
| OD-85 | *"Go with your recommendation but verify all scenarios first and ensure it correctly handles all cases"* — 2026-09-23. Chosen option: a new table of each source's own record number, many per IPO (option 1 of 3; option 2 "one column per source" fails a relaunch, option 3 "store nothing" leaves name re-matching every cycle). Verified before recording on 18 real scenarios (F-149): as first stated it failed 8; with the four fixes below 15 pass, 2 are outside any key table (first match of a name-only record — OD-68 hold; ISIN is share-class level), 1 needed OD-86. **The table `ipo_source_keys` holds only OFFERING-level source numbers — BSE `IPO_NO` (key type BSE_IPO_NO), the Chittorgarh page id (CG_PAGE_ID; the slug is ignored, F-148) and the NSE issue symbol with its series (NSE_ISSUE = SYMBOL\|SERIES). Company- or share-level numbers (CIN, ISIN, PAN, BSE listing scrip code, BSE's `Symbol` field) stay on `ipos`; SEBI and exchange document ids stay on `documents`. Each key has a state: ACTIVE (binds and writes), SUPERSEDED (binds, never writes — an older number after an OD-83 relaunch), RELEASED (offering ended: WITHDRAWN, lapsed, DELISTED, or an NSE key some days after listing — binds nothing, value reusable), DISPUTED (a wrong bind — binds nothing). Every key bind is re-checked against the row (offering type, segment, open date within 180 days, known price band, CIN/ISIN where both exist); a failed check writes nothing and holds the record, a CIN/ISIN contradiction marks the key DISPUTED. A record whose keys hit two rows writes nothing and reports the duplicate. No key hit → the existing order (CIN, ISIN, symbol, name with OD-68 hold). A key is written in the same transaction as the bind or row create, and its id goes into `field_sources.data_lineage`. A second key of the same source and type supersedes the older one only when OD-83's test holds (same shares, same price band, older record postponed or strictly earlier); otherwise hold. The table is on the merge tool's repoint list with a plain unique index (no partial or expression index), so merges move keys and log them.** | 2026-09-23 | §2.3.3.2 | §2.3.3.2 states the table's scope, the four states, the re-check on every bind, the same-transaction write and the repoint rule, with the verified scenario table |
| OD-86 | *"Allow a narrow exception (Recommended)"* — 2026-09-23, spec-verified first (Spec basis: OD-83, OD-69, OD-38/OD-49, F-127, F-131). **The merge tool may merge two rows whose open dates differ ONLY for an OD-83 relaunch: same number of shares, same price band, same symbol or same CIN, and the older record marked postponed by the exchange. Every other refusal in OD-69 stands. Such a merge is logged and reversible (OD-38).** Measured: BSE still serves Dhanwel's postponed record IPO_NO 7794 ("23 Jun 2026 to 23 Jun 2026", note "has been postponed") beside 7900 (19–21 Aug 2026), both 2,700,000 shares, band 95–99, symbol DHANWEL (F-144). | 2026-09-23 | §2.3.3.2, §2.3.3.3 | §2.3.3.3 states the relaunch exception with its four conditions |
| OD-87 | *"Identity, status + dates (Recommended)"* — 2026-09-24, spec-verified first (Spec basis: §2.1 opening-day row, the OD-31 subsection, §7.4). **The opening-day check writes identity, status, and the open and close dates — nothing else.** Status is derived from those two dates, so an IPO first seen at 09:45 with no dates could not show as OPEN and the live jobs would skip it until 14:00. Still never price band, lot size, issue size, subscription or any document. The check also no longer depends on a stored row: it reads the two exchange lists and acts on any IPO whose listed or stored open date is today (IST), because the IPO it exists for is the one not yet stored. Real case: NSE list 2026-09-24 — Moneyview Limited, A-One Steels India, Green Asia Impex, each open 24-Sep, close 28-Sep. | 2026-09-24 | §2.1 | §2.1's opening-day row names identity, status and open/close dates, and says the day is decided from the fetched lists or stored rows |
| OD-88 | *"(a) NSE creates (Recommended)"* — 2026-09-24, spec-verified first (Spec basis: §2.1 opening-day row, OD-87, OD-85, #860). **The opening-day check creates a new IPO row only from the NSE list, which states the segment. An IPO on the BSE list that is not on the NSE list and not stored is NOT created: it is logged by name with the reason and left to the 14:00 data job.** Rows already stored are updated from either list (status and the open and close dates, OD-87). Why: an IPO is never created without a segment (#860 — the segment decides which manifest ranks its fields get), and the BSE board row carries no segment. Consequence, not a new rule: an NSE row whose list states no segment is likewise not created. Every column the check writes carries its `field_sources` row. Real cases: BSE board 2026-08-27 — Kwick Forensic Solutions Limited (IPO_NO 7913) and Lumino Industries Limited (IPO_NO 7910) opened on the BSE list only; NSE list 2026-08-21 — Augmont Enterprises Limited (series EQ, MAINBOARD). **Related: F-190** (2026-09-26) measures this rule being violated for `companyName` specifically: 47 of 396 staging IPOs have a `company_name` with no `field_sources` row at all, traced to the consolidation orchestrator's create branch not tracking sources — open for owner decision whether the create path needs a build fix or a wider provenance-backfill contract. | 2026-09-24 | §2.1 | §2.1's opening-day row says new rows come only from the NSE list; `scraper/tests/integration/opening-day-create.integration.test.ts` creates the NSE row through the real `IPORepository.create` with one `field_sources` row per column, and a BSE-only newcomer is not created and is logged by name |
| OD-89 | *"(a) Drop step 2 (Recommended)"* — 2026-09-24, spec-verified first (Spec basis: OD-34, §2.3 binding order table, F-125, OD-85). **Step 2 of OD-34 ("the SEBI draft filing number") is dropped. The identity binding order is: CIN, then each source's own record number (OD-85: BSE IPO number, NSE issue, Chittorgarh page id), then the exchange symbol, then the normalised name.** Why: SEBI numbers each document separately and nothing links a draft's number to its RHP's (F-125, e.g. DRHP 102189, RHP 104428, Prospectus 104637); the only per-offering number, the observation-letter number, is printed only in the RHP/Prospectus (filled in 10 of 12) and unfilled in 6 of 7 DRHPs, by which time CIN is usually known. No column, no migration and no extractor are added for it. | 2026-09-24 | §2.3 | the §2.3 binding table lists CIN, source record keys, symbol, name, and F-125 is marked resolved by OD-89 |
| OD-90 | *"(a) Admin review queue (Recommended)"* — 2026-09-24, spec-verified first (Spec basis: OD-30, section 2.5.5, E-1, section 2.2.1, F-163). **SPEC CHANGE to OD-30: a corrigendum is applied after ADMIN review, not automatically.** The pipeline reads each stored corrigendum (text layer, else OCR, marked) and records a SUGGESTION per changed field: the field, the stored value, the proposed value, the quoted sentence and its page. An admin accepts or dismisses each suggestion; an accepted one is written as an ADMIN value, which already outranks every source and holds, so no separate freeze column is needed. An exchange-owned field (E-1, e.g. close_date) shows the exchange value beside the suggestion, and nothing is written without the admin. Why: of three real corrigenda (Rays of Belief, Skyways, Hy-Tech) only one changes a field a document may write, and the three use unrelated phrasings (F-163). | 2026-09-24 | section 2.5.5 | section 2.5.5 states that corrigenda produce admin-reviewed suggestions (field, old, new, quote, page) and that an accepted one is an ADMIN write |
| OD-91 | *"Going forward"* — 2026-09-24, spec-verified first (Spec basis: section 2.5, section 2.5.5, OD-65, OD-73, F-164). **Each document's extraction writes a per-document record of the fields it produced (`document_field_receipts`), in the same transaction that marks the document COMPLETED. Supersession (section 2.5) reopens a plan row only when the newer, higher-ranked document's own record has that field, and the DOC fetcher credits the best-ranked document whose record has the field. The 28 existing staging rows (F-164) keep their value and chosen document, and no document is read again (OD-65 kept); no backfill re-extraction.** A record is not provenance: it does not re-stamp `field_sources`, so OD-73 is unchanged. **Round-2 details (2026-09-24, owner-delegated, spec-conformant):** (1) the per-field document-family table is one config file (`scraper/config/document-families.json`), and one rule module (`scraper/config/plan-supersession-rule.mjs`) is run by both the scraper and the PULL-FROZEN audit; (2) each record stores the normalised value the document extracted, and the DOC fetcher credits a recorded document only when that value equals the column's current value (OD-73 "identical"); otherwise the current choice stands and the mismatch is logged with ids; (3) the fixed-price test (section 2.5.5 Rule 3) reads `ipo_details.issue_type` for every table's field, the same on the write path and in the fetcher; (4) `ipos.offering_type` and `ipos.segment` are copied from the stored row as identity context and `ipos.lead_managers` is read from the stored row, so no document record covers them. **Superseded for `ipos.segment` by OD-129 (#1233):** the offer document's listing sentence decides the board, so `ipos.segment` is a document field that each document claims and records like `listing_exchanges`; `ipos.offering_type` and `ipos.lead_managers` stay as stated here. | 2026-09-24 | section 2.5 | section 2.5 names the per-document record as the input to supersession and to the DOC fetcher's choice, and states that documents extracted before it keep their rows |
| OD-92 | *"owner delegation 2026-09-24: go with the recommendation if it conforms to the spec"* — 2026-09-24 (item 19; Spec basis: section 2.3.3.3 "a merge log, not a diff ... the rows themselves" and "every automatic merge is reversible", OD-38, OD-86). **The merge log stores, whole and inside the merge transaction, every row the merge deletes: the direct scraper-derived children of the removed IPO AND every row their foreign-key cascades remove, plus every reference a SET NULL cascade clears and the prior state of any source key an OD-86 relaunch merge supersedes. The unmerge restores all of it. Entries logged before this change are partly reversible, and the tool says what it cannot restore and refuses unless told `--partial`.** Measured before recording: the one staging merge (rays-of-belief-ltd-o into rays-of-belief-ltd, 2026-09-24) logged 540 deleted rows in 13 tables as counts only, including 119 gmp_records and 2 documents. Rules of the unmerge, recorded here under the same delegation (inferred, not spec-stated; they keep "restores both rows" from undoing work done after the merge): (1) on the survivor it restores ONLY the columns the merge carried, and the provenance rows of those fields, to their pre-merge values; every other survivor column and every other provenance row keeps its current value, and updated_at goes back only when nothing wrote the row after the merge; (2) it refuses when a carried column or its provenance row changed after the merge, naming them, unless each is named in `--force-fields`, which accepts carried columns only; (3) before any write it checks every row it would restore against every unique index (read from the catalog), and on any clash it prints "refused: <table> <constraint> collides with survivor row <id>" for each, writes nothing, and says to resolve or remove the named rows and re-run; (4) logged values are restored inside the database, so bigints above 2^53 and numeric scale come back exactly, and both ipos rows are read back against the log, rolling back on any mismatch. Wording fix in the same row: the tool path in section 2.3.3.3 is `scraper/scripts/repair-merge-duplicate-ipo.ts` (`--unmerge <merge-id>`); `scripts/merge-duplicate-ipo.mjs` does not exist. | 2026-09-24 | §2.3.3.3 | a merge then unmerge on ipodhan_test leaves every affected table row-for-row equal to the pre-merge snapshot, including an OD-86 relaunch merge (scraper/tests/integration/merge-unmerge-roundtrip.integration.test.ts) |
| OD-93 | *"go with the recommendation if it conforms to the spec"* — owner delegation 2026-09-24, applied to the item 21 read-side choices that OD-39, OD-40 and OD-72 leave open. Spec basis: OD-39 (the source and when it was last confirmed), OD-40 (one authenticated call per cycle with the touched slugs), OD-72 (source and READ date; the time of a live figure; a missed OD-19 slot alerts the admin), OD-19 and section 2.1 (the live-figures job every 30 minutes, 10:00-18:30 IST, on a bidding day), the IST rule. Five choices, each conforming: (1) **the read date** is a new plan-row column `chosen_confirmed_at`, stamped when a row is recorded SUPPLIED with its evidence; `updated_at` moves on any write and is not that date; rows already SUPPLIED with a chosen source when the column was added DO have a recorded read time (`last_attempt_at`, stamped in the same write as the SUPPLIED answer) and are backfilled from it in the same migration, 236 rows on staging; a SUPPLIED row that names no source gets no date; a key-facts block shows a date only when every field in it has one; (2) **the wording** is "From <source>, read <d Mon yyyy>" in IST, and a live figure reads "<figure> as at <h:mm AM/PM>, <d Mon>" from the source's own observation time; (3) **the cache key** of the provenance line is its own slug-keyed key `ipo:fieldplan:provenance:<slug>`, dropped by the OD-40 call with the page's key (section 2.11 had placed the line inside the `getIPOBySlugKey` payload, which the built page does not do); (4) **a missed live slot** is one of the 17 half-hour slots from 10:00 to 18:30 IST on a weekday that is not a market holiday, for an IPO whose open and close dates span that day, in which no subscription figure dated by the source falls; every live wake, including one that hit its deadline, judges EVERY ended slot of the IST day, so skipped wakes are still judged; an IPO gets ONE admin alert per IST day, at its first missed slot (dedupeKey `live-slot-miss:<env>:<ipo>:<day>`), and one end-of-day summary lists each IPO with all its missed slots; titles name the environment (staging or prod), severity P2; a claim is written only after the Notifier accepted the alert, and a failed or unconfigured send is logged at warn with its reason and retried by the next wake; a live cron dead for the WHOLE day is outside this check, and the data job's freshness SLO `open-ipo-gmp-subscription` is what sees it (the nightly detection floor has no subscription-freshness check); (5) **the touched slugs** are mirrored into one Redis set, read and cleared atomically (RENAME, then read), so a crash between a write and the end-of-cycle call is revalidated by the next cycle's one call. Measured on staging 2026-09-24 before building: 236 SUPPLIED plan rows, none with a stored read date; for the 14:00 IST slot, 9 of 19 bidding IPOs had no figure inside the slot (anand-seamless-ltd, s-k-offset-ltd and 7 more) while 10 did; over 15-23 Sep the per-IPO rule sends 4 to 18 alerts a weekday (38 to 170 IPO-slot misses a day); on 23 Sep every bidding IPO missed the 17:00 and 18:00 slots. (If a parallel change takes this id first, this row is renumbered.) | 2026-09-24 | §2.11 | section 2.11 names `chosen_confirmed_at` as the read date, the slug-keyed provenance cache key dropped by the OD-40 call, the live-figure time line, the missed-slot admin alert rule, and the Redis-backed touched slugs |
| OD-94 | *"owner delegation 2026-09-24: go with the recommendation if it conforms to the spec"* — 2026-09-24 (item 12, #679; Spec basis: OD-69 "the merge tool refuses a pair whose CIN, symbol, ISIN or open date differ", OD-70 "a listed company's later event ... is its own row of its own type", OD-86 "a merge of two rows whose open dates differ ONLY for an OD-83 relaunch", OD-38, §1.11 offering types, §2.3.3.2, §2.3.3.3). **The merge tool also compares offering_type, close_date and listing_date. It refuses a pair whose offering types are both populated and differ, in every case, relaunch included, because two offering types are two offers. It refuses a pair whose close dates, or whose listing dates, are both populated and differ, unless the OD-86 relaunch test passes, because a relaunch moves every date. An empty side is not a disagreement. Every refusal names the column and both values in the tool output.** Measured before recording: on ipodhan_staging the pair cube-highways-trust (IPO, 2026-07-19 / 07-26 / 07-29) and cube-highways-trust-cube-highways-trust-invit (INVITS, 2026-07-22 / 07-24 / 08-03) was accepted in both directions (#679), and the IPO row is already gone on staging: its slug redirects to the INVITS row with reason DUPLICATE_MERGE and no ipo_merge_log entry. The Rays of Belief merge (same type, same three dates) and the Dhanwel relaunch (F-144, dates moved by the exchange) still pass. (Numbered OD-94 because OD-91 is reserved by open PR #992 and OD-93 is on main; renumber if either moves.) | 2026-09-24 | §2.3.3.2, §2.3.3.3 | scraper/tests/unit/duplicate-ipo-merge.test.ts "offering type and close/listing dates (#679, OD-94)" pins the Cube Highways refusal both ways, the Rays of Belief acceptance and the Dhanwel relaunch acceptance |
| OD-95 | *"owner delegation 2026-09-24: go with the recommendation if it conforms to the spec"* — 2026-09-24 (#968; Spec basis: section 2.3.5 "takes effect at the next cycle" and "effective order ... recorded on the plan row", OD-73 "after that only a HIGHER-ranked source may change it", OD-65, section 2.5.1, OD-91). **Under an active override, "higher-ranked" (OD-73) means higher in the override's effective order. A settled (SUPPLIED) plan row reopens only when (1) the incoming order comes from an override, (2) its policy_origin differs from the one the row recorded, and (3) it ranks a source above the settling source that was not already above it in the row's recorded order. A plain re-plan, including a registry version bump, reopens no SUPPLIED row. The reopen is stored on the row (`ipo_field_plan.reopened_under_policy`), so every later plan pass and walk honours it: the walk asks only the sources ranked above the settling source, and a source at or below it is not asked, so it cannot overwrite the settled value. The value on the page stays until a higher source answers. If no higher source has the field (every one gives a definitive no), or the override expires or is replaced by one that no longer outranks the settling source before a higher source answered, the row returns to SUPPLIED with its previous value and evidence. A row re-supplied under the override keeps the new value after the override expires, because it came from a higher-ranked source at the time it was written.** Why: the first attempt (#967) reopened on "chosen source is rank 2 or 3", which is true on every re-plan with no override, so 24 staging SUPPLIED rows would have reopened every data slot; and its "ask only above rank N" narrowing lasted one pass. Measured read-only on ipodhan_staging before building: 236 SUPPLIED rows, 0 active overrides; the #967 condition selects 24 of them, this rule 0; re-applying the Swap Test override (ipos.issue_size CHITTORGARH over DOC) reopens exactly 2 (lcc-projects-ltd, rentomojo-ltd, both settled by DOC) and leaves the 17 CHITTORGARH-settled rows alone. An ADMIN value (section 2.7) is not reopened by an override. **Fix round 1 (Tier A review of #1005, same delegation):** (a) a row is reopened at most ONCE per distinct override: when a reopen ends without a new value, the row records the order it was tried under (the override's policy_origin and its ranks), so the next plan pass under the same override changes nothing; only a different effective order can reopen it again. (b) A higher source that answers but loses to the field-priority matrix counts as a definitive no for that override: the row is restored (tried once) and the refused value is recorded in the admin conflicts list under the named reason OVERRIDE_SOURCE_LOST_TO_PRIORITY (admin-only, not an alert; the OD-61 and OD-75 shape). (c) Before a reopened row is restored, the OD-91 supersession rule is run for it against the IPO's completed documents; if a better document with this field completed during the reopen, the row is handed to supersession (PENDING with superseded_by) instead of the outranked evidence being restored. (d) When the override ends, the plan pass makes the row due and the walk performs the restore, so (a) and (c) apply to every restore. (e) Migration 0061 (reopened_under_policy) is applied before this code runs; the deploy applies migrations before starting the new release. | 2026-09-24 | §2.3.5, §3.2 | section 2.3.5 states the override reopen rule, the stored narrowing and the expiry rule; scraper/tests/unit/services/settled-field-override-reopen.test.ts and scraper/tests/integration/settled-field-override-reopen.integration.test.ts pin no-override-reopens-nothing, narrowing-survives-two-passes, lower-rank-never-overwrites and override-expiry-no-flip-flop |
| OD-96 | *"owner delegation 2026-09-24: go with the recommendation if it conforms to the spec"* — 2026-09-25 (#993 round 1; Spec basis: §1 `DOC` = "the IPO's own offer document, best available type", row 20 `company_description` and row 32 `cin` rank DOC first, row 10 `registrar_id` is class C "derived; never sourced", OD-7 nothing is blanked, OD-91 document families). **A document writes a field only when that field's manifest document family contains the document's type.** The family is the one the DOC fetcher reads the field back with (`scraper/config/document-families.json` through `plan-supersession-rule.mjs` `familyForField`, no copy); a field with no manifest documentType keeps that rule's meaning (the writing document's own type is its family). A refused column is not written by that document and its stored value stays (OD-7); the persister lists it in `skipped_out_of_family`. Why: once `ipos` provenance names its document (#993), a price-band advertisement writing an RHP-family field (`ipos.company_description`, `ipos.cin`) leaves a row the fetcher refuses to credit (CHECK_FAILED) and OD-73 never lets it recover. Measured read-only on ipodhan_staging 2026-09-25: every out-of-family pair is PRICE_BAND_AD writing an RHP-family field — ipos.company_description 3 rows / 3 IPOs, ipo_details.compliance_officer 21, compliance_officer_email 16, company_description 12, pre_ipo_placement 12, compliance_officer_phone 11, ipo_intermediaries name/role 148 rows / 11 IPOs, promoters name 16 / 5, financial_statements eps 16, financial_data 11; each of the 26 IPOs with a completed advertisement also has a completed RHP, DRHP or PROSPECTUS, so no value goes unfilled. `ipos.registrar_id` is derived inside `upsertIPO` (`scraper/src/services/data-persister.ts` `resolveRegistrarIdSafe(sanitizeRegistrar(scrapedIPO.registrar))`), not sourced; it has no manifest entry. **Applied to `ipos` in #993; extending it to the child tables reverses the DEEPA-walk rows W-76 and W-88 (the advertisement writes syndicate members, banks and the compliance officer) and is open for owner decision.** | 2026-09-25 | §2.5 | scraper/tests/unit/services/filing-persister.test.ts "OD-96: a price-band advertisement does not write ipos.cin"; scraper/tests/unit/services/document-family-gate.test.ts |
| OD-97 | *"owner delegation 2026-09-24: go with the recommendation if it conforms to the spec"* — 2026-09-25 (item 22; Spec basis: OD-36 and section 2.2.1 "Image-only pages go to OCR, marked": "a field whose only source is an OCR page never wins a disagreement against a text page"; OD-73; OD-65 and OD-91, no re-read; F-167). **The OCR mark travels with each value, and an OCR-only value loses a disagreement to a text-page value.** (a) The extractor envelope lists `ocr_pages`; a receipted value is marked `TEXT` (every page behind it has a text layer), `OCR` (every page behind it was OCR'd) or `MIXED` (some of each, or no page named inside an OCR'd document). The mark is stored in `document_field_receipts.source_text` and `ocr_confidence` (the lowest OCR page confidence), and in `field_sources.data_lineage.ocr` wherever the filing persister writes provenance. (b) Values written before this change carry no mark and count as unknown; the rule fires only when the incoming side is known `OCR` and the stored value is one a known `TEXT` read of the same IPO produced from a document of the same or better rank for the field (see (d)), and it does not fire on `MIXED` or unknown. (c) In a disagreement between two offer-document values for the same field, the known OCR-only value loses to the known text-page value, whatever the document order: an OCR value is not written over a text-supported stored value, and a text value is written over an OCR one as before. It decides between candidate values only and does not reopen a settled field by itself (OD-73). If the stored side, the text reads or the OCR value's own document cannot be read, the OCR-only value is held back. (d) **Rank scope** (supervisor decision under the owner delegation 2026-09-24, #1012 fix round 1, Tier A review MAJOR-1): a text read outvotes an OCR-only value only when it was read from a document of the SAME OR BETTER rank for that field than the OCR value's own document, ranked by the one plan-row supersession comparator (section 2.5; OD-30: within a type the later filing wins and the final prospectus is terminal; across types the precedence table; section 1 `DOC` = "the IPO's own offer document, best available type"; the field's family is its manifest documentType's family). A text read of an older or lower-ranked document never beats a better document: a DRHP text read does not outvote an RHP OCR value, while an RHP text read does outvote a DRHP OCR value. A same-type pair with a missing filing_date is unordered, so the text read counts and the stored value is kept. (e) An OCR-only value's provenance confidence is its lowest OCR page confidence on the 0-100 scale, not a flat 100. It covers the receipted scalar columns of `ipos` and `ipo_details`; whole-row tables keep a document-level mark only. | 2026-09-25 | section 2.2.1 | section 2.2.1's OCR row states the per-value mark, where it is stored, the unknown rule and the OCR-loses rule, and cites F-167 |
| OD-98 | *"owner delegation 2026-09-24: go with the recommendation if it conforms to the spec"* — 2026-09-25 (F-158/OD-90 follow-up; Spec basis: OD-90 "the pipeline reads each stored corrigendum", OD-56 "a LISTED document is attempted once, and again only for a new document", OD-65 "no re-read of an already-read document"). **The EXTRACTION pass (PASS 2) picks up a stored, never-read document (`extraction_status` PENDING, type extractable, `purged_unread`=false, file present) even when its IPO is OUTSIDE the live window `loadCandidateIpos` gates discovery/fetching on. Discovery and fetching stay live-window only — nothing else changes.** A document already sitting on disk with nothing left to fetch must not stay stranded once its IPO leaves the live window: skyways-air-services-ltd is LISTED with `listing_date` 2026-09-01 (24 days before this decision), and `LIVE_WINDOW_DAYS_AFTER_LISTING` is 10, so `loadCandidateIpos` never visits it again — re-admitting its corrigendum (id `3b77bc3b-e44a-4d3d-9622-edb71763e9e8`) to PENDING (the readmit-stranded-corrigenda repair) would otherwise leave it PENDING forever. Measured on staging: the stored file exists (`/var/www/ipodhan/shared/prospectus/staging/8340f7fc-.../CORRIGENDUM-d3a6094a.pdf`, 1,391,575 B, sha matches, `purged_unread`=false). Built at class level: `selectExtractionOnlyCandidates` (`scraper/src/services/document-cycle.ts`) reads the SAME `isExtractableDocType` predicate OD-90/#989 widened, additive to the live-window candidate set (never a double dispatch), so any IPO holding such a document — not only Skyways — is covered. | 2026-09-25 | §2.5.5 | scraper/tests/unit/services/document-cycle-extraction-only-candidates.test.ts (a LISTED IPO past its live window holding a PENDING stored CORRIGENDUM is a candidate; the same IPO with no such document, or with only a PENDING ADDENDUM, is not; the live-window gate `isInLiveWindow` that governs discovery independently excludes it) |
| OD-99 | *"owner delegation 2026-09-24: go with the recommendation if it conforms to the spec"* — 2026-09-25 (structural write refusals; Spec basis: OD-62 a reason code, never a silent null; OD-78 same cause, same outcome, no retry; #884/#923 gap codes, a configuration gap is not a failed attempt and is re-asked when its gap key changes). **A write the consolidated writer refuses for a STRUCTURAL reason is recorded, never silently re-queued.** A structural refusal (`MISSING_ROW_KEY`, `CHILD_TABLE_CONSOLIDATION_DISABLED`, `CONSOLIDATION_DISABLED`: the writer will refuse the same way every time it is asked) settles the plan row `CHECK_FAILED` with reason code `COVERAGE_GAP`, gap code `WRITER_CANNOT_ACCEPT`, the skip reason in `cause` and `last_attempt_at` set. Like every configuration gap it is NOT charged as an attempt (#923), so it can never reach the attempts cap and be locked out of reopening. It is asked again only when its gap key changes, and that key carries the writer's capability for the table (the consolidation flags, whether the table is keyable as one row per IPO, a writer version bumped by a code fix), so a writer fix reopens it; when no per-field key exists that cycle it is parked under the writer capability alone. A transient drop (a lost lock, an error mid-write) keeps the PENDING re-queue of section 2.3. Measured before the fix on staging 2026-09-25: 26 `gmp_records.gmp` rows looped on every wake as `MISSING_ROW_KEY` (failure class `dropped-write-strands-a-plan-row-pending`); after it they read `CHECK_FAILED` `WRITER_CANNOT_ACCEPT`, and the GMP job (section 2.1) keeps `gmp_records` itself fresh. | 2026-09-25 | section 2.3 | section 2.3's write-result paragraph states the structural refusal, the uncharged writer gap key and the transient re-queue, and cites OD-99 |
| OD-101 | *"Add PARTIAL shape (Recommended)"* — 2026-09-25 (#1027, item 32; Spec basis: §7.1 item 32, OD-52 §8.5 "every build card lists the ids it implements ... CI refuses a PR that breaks the chain"; the item-32 build card's own "The line's two accepted shapes, and nothing else"; the 2026-09-25 contract's item 32 step "Resolve each of the 10 unknown cards to DONE or NOT STARTED ... then make check-build-cards.mjs refuse unknown outright"). **A build card's `Status:` line gains a third accepted shape, `Status: PARTIAL <date> PRs #… proof … parked #NNN[, #NNN]`, for an item whose built part is proven and whose remainder is genuinely parked.** It is accepted only when every named issue is open and labelled `parked`, checked via one `gh issue view <n> --json state,labels` call per distinct issue number for the whole run (never per card), injected into a pure predicate so `scripts/tests/check-build-cards-status.test.mjs` needs no network for it. An unreachable `gh` fails the card closed; the local-only `--offline-parked-check=skip` flag is refused whenever `process.env.CI` is set. `REFUSE_UNKNOWN` is added as the constant the supervisor flips, once every `UNKNOWN_ALLOWED` card resolves to DONE / NOT STARTED / PARTIAL, to refuse `unknown` outright and let `UNKNOWN_ALLOWED` be emptied — not flipped in this change, because six cards (items 6, 7, 9, 19, 21, 22) still read `unknown`. Options (b) (write DONE and bury the parked remainder in the card body) and (c) (keep `unknown` and the allow-list until every parked piece closes) were rejected: reasoning in issue #1027. | 2026-09-25 | §8.5 | `docs/design/check-build-cards.mjs`'s `PARTIAL_RE` accepts the shape only when `validateStatusLine` resolves every named parked issue to open + `parked`; `scripts/tests/check-build-cards-status.test.mjs` pins acceptance, a closed issue, a missing `parked` label, an unresolved issue, `gh` unreachable (closed and, under the flag, open), the CI refusal of the flag, and the `REFUSE_UNKNOWN` flip |
| OD-100 | *"Remove from walk (Recommended)"* — 2026-09-25 (#1022; review round 2 MAJOR-1 generalizes the rule; Spec basis: §2.1 job table — GMP job "writes `gmp_records` only"; Live-figures job "subscription and the demand graph ... never touch ... a field plan row"; Post-listing price job "`ipos.current_price` and its as-of stamp ... never touches a document or a static field"; OD-73 "Live figures ... are never settled"). **A live figure with its own scheduled job in §2.1's job table is owned by that job, not by the field-plan walk — it gets no plan row at all, whatever rank the field-source table states.** The rule is driven from ONE declared list (`docs/design/field-source-resolution.spec.mjs`'s `JOB_OWNED_TABLES` for a table a job owns wholesale, `JOB_OWNED_FIELDS` for a job that owns specific columns of a table it does not own wholesale), read by `add()`'s generic `jobOwned` opt — the manifest generator excludes any field so marked, generically, never a per-table special case. Today that list is: **`gmp_records`** (whole table — the GMP job); **`subscriptions`** and **`ipo_demand_graph`** (whole tables — the Live-figures job, same job, same wake). **Not** `listing_performance.current_price*`: the Post-listing price job writes only `ipos.current_price` (`scraper/src/scheduler/post-listing-price.ts`), which is not a field-plan field, and no scheduled job writes the `listing_performance` quote columns, so they stay walk-owned (supervisor correction 2026-09-25 of review round 2; `JOB_OWNED_FIELDS` is empty today). The INVESTORGAIN_GMP field-plan fetcher (`field-plan-walk-investorgain-gmp-fetcher.ts`, item 6's stage-2 adapter) is retired along with its registration — subscriptions/demand-graph already had NSE/BSE walk fetchers registered, which is exactly why their rows were looping CHECK_FAILED (the same MISSING_ROW_KEY-shaped structural refusal class as gmp_records, OD-99) instead of never being asked. Existing rows are not left to linger: `scripts/repair-retire-manifest-removed-fields.ts` deletes every `ipo_field_plan` row whose `(table_name, field_name)` has left the manifest (snapshot + delete in one transaction, by the exact row ids snapshotted; ledgered, undoable). Measured on staging 2026-09-25 (dry run): 1,604 rows found and slated for retirement across the now-job-owned field keys (re-measured after the correction; see the PR body), 0 rows for any other field key. Item 6's "GMP walk proof" piece is PARKED-OWNER no more — it is dropped as not applicable. | 2026-09-25 | §2.1, §1 | §2.1's job table and §1's job-owned rows state the rule and cite OD-100; item 6's row states the proof is not applicable GMP part superseded by OD-172 (2026-12-06). |
| OD-72 | *"Why the scraper will scrape the same IPO multiple times?... just because the field data is old, that doesn't mean that the data is stale... It can be correct also"* — shown that the 2026-09-08 time-threshold marker conflicts with OD-65, the owner chose *"Facts, no marker"*. **The time-based stale marker is retired.** A field shows only true facts: its source and when it was read (*"From the offer document, read 21 Sep 2026"*); a live bidding figure shows the time of the figure (*"Subscription as at 10:30 PM, 22 Sep"*). A scheduled live refresh that misses its OD-19 slot raises an ADMIN alert naming the IPO and the slot, never a label on the public page. **Kept, because it states a fact rather than an age:** the corrigendum marker of §2.5 (a correction notice has been filed for this field). Supersedes the 2026-09-08 staleness decision in §2.6 and §2.11 | 2026-09-23 | §2.5, §2.6, §2.11 | no section marks a field stale by age; §2.11's line states source and read date; the missed-slot admin alert is stated |
| OD-73 | *"Rank decides"* — chosen 2026-09-23 when shown that OD-65 says a settled field is never reopened but never says WHEN a field is settled, with seven days of staging data: 17 IPOs' price bands and dates rewritten in 24 h with IDENTICAL values (Adroit Industries 126 -> 126), and one real change (Vivekanand Cotspin issue size BSE Rs 19.2 cr -> CHITTORGARH Rs 22.2 cr). **A field is settled once the best-ranked source seen so far (§1.11 ranking; the offer document, or the exchange for exchange-only fields) has set it. After that only a HIGHER-ranked source may change it; an equal- or lower-ranked website that later differs is ignored for the page (OD-65) and recorded in the admin conflicts list (OD-61, OD-63). An identical incoming value is never written and never re-stamps provenance. Live figures — status, subscription, listing-day prices — are never settled and follow OD-19's refresh slots. An exchange postponement updates the same row (OD-35), because the exchange outranks websites for dates.** | 2026-09-23 | §3.2 | the settled rule, the higher-rank exception, the identical-value no-op and the live-figure exclusion are stated, with the Adroit and Vivekanand cases |
| OD-74 | *"One-time repair"* — chosen 2026-09-23 for item 14, shown that #728's earlier choice (let CHITTORGARH overwrite) cannot happen: CHITTORGARH re-reads only LIVE IPOs and OD-65 forbids going back. **The 17 real IPO rows whose issue size was computed from BSE's share count (staging: kwality-walls-india-ltd Rs 1,303.0 cr, morganite-crucible-india-ltd Rs 218.0 cr, cms-info-systems-ltd Rs 167.9 cr ... piyush-ltd Rs 0.7 cr; only 1 of 17 has a read offer document) are repaired ONCE by a productized, re-runnable, dry-run-first tool that reads each IPO's CHITTORGARH detail page a single time and writes the printed total with its provenance; the tool never reads the same IPO again.** Staging first; production only with the release, on the owner's word. The zeros are settled by OD-77 (measured 49 on staging, not 19: 17 TENDER/BUYBACK derived NOT_APPLICABLE, 32 OFS/RIGHTS/NCD/IPO marked NOT_SOURCED) | 2026-09-23 | §5.2 | the one-time repair, its single read per IPO and the dry-run-first rule are stated with the 17 named rows |
| OD-75 | *"Yes, own reason"* — follow-up to OD-73, chosen 2026-09-23 with the data: zero cases in 30 days on staging of a source changing its own earlier value, against 24,008 admin-conflict rows in the same 30 days (why T-286 banned same-source rows). **When a website changes a value IT set earlier, the page keeps the old value (OD-73) and the change is recorded in the admin conflicts list under its own named reason (a source changed its own value), visible to the admin, never to readers (OD-61), and never sent as an alert (T-286's flood protection stays)** | 2026-09-23 | §3.2 | the self-change rule, its named reason and the no-alert rule are stated |
| OD-76 | *"Plan, then walk"* — chosen 2026-09-23 after the first real staging cycle of the 22:00 job and three failed reviews of an off-spec fix (#912, which added a separate document-reading path §6.1 forbids). Measured: 238 of 274 LISTED IPOs on staging have NO field plan (plans exist only for IPOs live after the generator was switched on, ~2026-09-16); all 10 IPOs the job picked (e.g. riyaasat-lifestyle-ltd, advit-jewels-ltd, turtlemint-fintech-solutions-ltd) had 0 plan rows and 1-2 unread offer documents, so the walk had nothing to do and each was recorded DONE. **For each IPO it picks, the job first runs the EXISTING plan generator (creating that IPO's plan rows exactly as for a live IPO), then the same §2.4 walk, which uses the values already extracted from the IPO's offer documents (reading a still-PENDING document stays the document cycle's job, OD-33; that cycle is not limited by IPO status). One code path. (Corrected 2026-09-23: the first wording said the walk reads documents itself; it does not.) An IPO whose plan could not be generated (or has no rows) is never recorded DONE; an IPO whose walk asked nothing is DONE only when every one of its plan rows is already settled (OD-73), never when fields were still due.** | 2026-09-23 | §6.1 | §6.1 states generate-then-walk and the never-DONE-without-a-walk rule; no section describes a separate document path for closed IPOs |
| OD-77 | *"Add NOT_SOURCED"* — chosen 2026-09-23, spec-verified first: 49 staging rows store issue size = 0. §1.11 already settles 17 of them — TENDER (16) and BUYBACK (1) are "corporate actions, not offerings", so issue size is `NOT_APPLICABLE`, derived from `offering_type` and never stored (§2.7); their 0 is removed. For the other 32 — OFS 19 (e.g. coal-india-ltd, nhpc-ltd), RIGHTS 6, NCD 5, IPO 2 (advenzymes, light-of-life-trust) — §1.11 does not list issue size as not-applicable, so the 0 is a MISSING value, and none of OD-62's four codes is true for it. **OD-62 gains a fifth reason code, `NOT_SOURCED`: no source we read supplies this field for this offering. The 32 zeros are replaced with it (staging now; production with the release) and the page shows the field as not available. Sourcing the real amounts from the rank-1 sources §1.11 names (letter of offer, NCD prospectus, the exchange's OFS notice) is separate, later work.** See F-214: `scraper/config/field-manifest.json`'s `ipos.issue_size` entry still has an empty `na` list -- no TENDER/BUYBACK entry -- confirmed 2026-09-30 (found by the #1327 builder; #1327 fixes the reader payload but not the manifest's own `na` list). | 2026-09-23 | §1.11, §5.3 | OD-62 lists five codes; §1.11's TENDER/BUYBACK row states issue size is derived NOT_APPLICABLE |
| OD-78 | *"Like FAILED"* — chosen 2026-09-23, spec-verified: §6.1 rule 2 covers DONE (never again) and FAILED (again only when its cause class changes) but says nothing about PARTIAL. Measured on staging: 238 of 274 LISTED IPOs have never been walked, and while the #884 config gap lasts every walked IPO ends PARTIAL (four anchor-investor fields name the offer document with no document type), so re-picking PARTIAL nightly would give the same newest ten IPOs every slot forever. **A PARTIAL IPO is picked again only when its cause class changes or the source RANKINGS change (the rank lists and capable flags — not any manifest edit); never-walked IPOs take the nightly slots first.** Same reasoning as §6.2: same cause, same outcome, no retry. Clarified by OD-82: the rankings include the document type a `DOC` rank reads. | 2026-09-23 | §6.1, §6.2 | §6.1 rule 2 names PARTIAL; the version that re-opens PARTIAL/FAILED rows is defined as the ranks-and-capability fingerprint |
| OD-79 | *"This recommendation is based on requirements from spec, then yes"* — 2026-09-23, after the third review of the item 17 rebuild proved an IPO recorded `DONE` with 37 plan rows still open (the walk asked 5 fields: 3 answered, 2 not yet available; 35 more rows open). Spec basis: OD-19 ("do not repeat which are already done" — DONE means finished, never looked at again), §6.2 (`cause_class` is "the class of what stopped it" for PARTIAL — PARTIAL means stopped before finishing), OD-76 (nothing asked → DONE only when every row is settled), OD-73 (what "settled" means). **The closed-IPO job records `DONE` only when EVERY plan row of the IPO is settled (OD-73), whatever the walk asked; otherwise `PARTIAL`, re-picked per OD-78.** | 2026-09-23 | §6.1, §6.2 | §6.1 states the every-row-settled DONE rule for every walk, not only a walk that asked nothing |
| OD-80 | *"Add FIELDS_PENDING"* — 2026-09-23. §6.2's five cause classes (`DOCUMENT_UNOBTAINABLE`, `EXTRACTOR_MISSING`, `VALIDATION_REJECTED`, `SOURCE_UNREACHABLE`, `WRITE_SKIPPED`) have no true value for an IPO left `PARTIAL` because fields remain that are not due yet or are waiting to retry (review probe: 2 not yet available, 30 not due, 5 retrying; nothing was down, missing, rejected or skipped); the code was writing `SOURCE_UNREACHABLE`, which would report "site down" falsely. **A sixth cause class, `FIELDS_PENDING`, is added to §6.2 and to the `closed_ipo_resourcing` cause list (one additive migration, approved by the owner with this decision); the per-state counts stay in `cause_detail`.** | 2026-09-23 | §6.2 | §6.2 lists six cause classes including FIELDS_PENDING |
| OD-81 | *"On an event (Recommended)"* — 2026-09-23, spec-verified first. OD-78 re-picks a PARTIAL IPO only when its cause class or the source rankings change; for cause `FIELDS_PENDING` (OD-80: fields remain not due yet or waiting to retry) neither ever changes on its own, so such an IPO would never be walked again. Spec basis: OD-56 (an IPO is read once per STAGE CHANGE; a field whose source did not exist at the previous stage is a first read at the next stage), OD-62 (`NOT_PUBLISHED_YET` means ask again at the next stage boundary), §2.5.1 triggers 2 and 3 (a field is re-asked when its source publishes it, e.g. `isin` at listing, or when a better document arrives), OD-66 (a new document is read for its own fields), and "never on a backoff timer" (§2). Measured on staging 2026-09-23: 51 CLOSED IPOs with field plans will cross to LISTED (e.g. axiom-gas-engineering-ltd closed 2026-09-22, lists 2026-09-25); 354 documents across 58 IPOs were first seen after the IPO closed in the last 30 days (e.g. hero-motors-ltd closed 2026-09-18, PROSPECTUS and BASIS_OF_ALLOTMENT_AD first seen 2026-09-20). **A `PARTIAL` IPO with cause `FIELDS_PENDING` is picked again only on an event: (1) its stage changed since the last attempt (CLOSED to LISTED), (2) a new document for it was first seen after the last attempt, or (3) the source rankings changed (OD-78). No timer, never nightly without one of these; never-walked IPOs still take the nightly slots first, at most ten a night. Other PARTIAL/FAILED causes keep OD-78 unchanged.** | 2026-09-23 | §6.1, §6.2 | §6.1 rule 2 names the three FIELDS_PENDING re-pick events and states that no timer re-picks an IPO |
| OD-82 | *"Counts as ranking"* — 2026-09-23, spec-verified first (Spec basis: §1 source labels, "`DOC` = the IPO's own offer document, best available type"; §2.5 and §6.5, documents are ranked by type; §6.2 `resourced_at_version`; OD-78; OD-81 event 3; Appendix A rows 132–134 and 137). **Clarifies OD-78: the "source rankings" whose change re-picks a PARTIAL/FAILED IPO are the rank lists, the capable flags AND the document type a `DOC` rank reads — because a `DOC` rank means a document of a stated type. Prose, notes and key order still never count. One shared definition (the field-manifest fingerprint) is used by the closed-IPO job's resourcing version and the field-plan gap key.** Measured: the four anchor-investor fields (`anchor_investors.total_shares_offered`, `total_amount_raised`, `anchor_investors_count`, `investor_list`) rank `DOC` only with no document type, so they are never askable (#884); 155 manifest entries carry a document type; staging `closed_ipo_resourcing` holds 10 rows, all DONE, 0 PARTIAL, so the one-time re-pick when the definition changes touches nothing today. | 2026-09-23 | §6.1, §6.2 | OD-78's rankings wording names the document type of a DOC rank, and one fingerprint definition is cited |
| OD-102 | *"when admin goes to it, obviously after logging as an admin, he will have an edit button... at the sections level also and also at whole IPO level... I want to see the, all the three four sources of that particular each particular field. as per the spec... each source field should have a value associated with it it can be null it can be actual value it can be something else and there should be also be a text field at the end... he will select and save it once saved that will be the final data saved and it will be marked that it was updated by admin... nobody should replace it no scraper or anything should replace it in future for that particular IPO... should be applicable for each IPO... we will not let admin edit for the fields which are derived"* -- 2026-09-25, the owner's statement of the admin editing feature (Spec basis: §2.7, OD-61, OD-63, Appendix A). **Admin editing lives on the public IPO detail page.** A logged-in admin sees an Edit control for the whole IPO and for each section; a reader never does. Edit opens an edit view in which EVERY editable field lists each source Appendix A names for it (ranks 1 to 3) with the value the scraper actually got from that source (a value, an abstention per OD-60, or a failure cause), plus a free-text option last. The admin picks one and saves; the saved value is an ADMIN value (§2.7): it outranks every source, is marked as updated by admin, and no scraper or job replaces it for that IPO. It applies to every IPO. Derived fields are read-only. **SPEC CHANGE to OD-61**, which recorded per-page admin editing as "not in scope now": it is now in scope. §2.7 is confirmed, not changed. Whether pages other than the IPO detail page get the same control is open (§9.5). Measured the same day: no admin screen shows more than two source values, none offers a free-text value, and the per-source store is empty (F-168). | 2026-09-25 | §9, §9.2 | §9.2 states the Edit control on the IPO page, the per-source list from Appendix A ranks, the free-text option, the ADMIN write that holds, and derived fields read-only |
| OD-103 | *"let's go with your recommendation of uh, every ask every listed source once in the same first round"* -- 2026-09-25, chosen over (A) show only what was collected and (C) a live fetch-all button (Spec basis: §2.4, OD-58, OD-60, OD-65, OD-73). **SPEC CHANGE to §2.4 ("SUPPLIED -> ... write it, record the evidence, stop"): in the FIRST round for an IPO (the first read at each stage, OD-56 -- worded so on 2026-09-25 after an independent review), every source Appendix A lists for a field is asked once, and each answer -- a value, an abstention (OD-60), or a failure cause -- is stored as a witness of that field.** The published value is unchanged: the highest-ranked SUPPLIED answer (OD-73). No later round re-asks a settled field to collect witnesses (OD-65 unchanged). Why: the admin edit view (OD-102) shows each source's scraped value, and OD-58 already required agreement between independent witnesses, which a loop that stops at the first answer can never produce. Measured: F-168 (0 witness rows on staging; no witness column on production). | 2026-09-25 | §2.4, §9.3 | §2.4 carries the OD-103 amendment; §9.3 states that the edit view reads the stored witnesses and shows a never-asked source as such |
| OD-104 | *"B"* -- 2026-09-25, chosen over (A) only the owner with one shared login and (C) roles with maker-checker approval (Spec basis: none on admin identity -- the spec said nothing about who the admins are or how they log in; searched login, admin user/role/identity, resolved_by, edited_by, approve. Today's build per `.claude/rules/admin-route-auth.md`: one shared `ADMIN_AUTH_TOKEN` and a free-typed admin name). **The admins are the owner plus one or two trusted people. Each admin has a personal login, and every admin write (a value picked or typed, a value cleared, a conflict or suggestion settled) records that admin's name. All admins have the same powers; there is no approval step.** Because OD-102 puts the Edit control on the public IPO page, the public site must recognise a logged-in admin; a reader session never sees an admin control. Approval roles (C) can be added later on top of personal logins without reworking the write path. See F-207: prod's web env carries only `ADMIN_API_TOKEN`, not `ADMIN_AUTH_TOKEN` or `ADMIN_PANEL_ENABLED` (both present on staging) -- whichever admin-auth mechanism ships needs these present on prod before the OD-133/OD-135 release. | 2026-09-25 | §9.2 | §9.2 states personal logins, the admin name on every write, equal powers, no approval step |
| OD-105 | *"find out what are the type of categories of fields one is that's never read from anywhere they are calculated one is which gets read in every scraping a multiple times a day and one that gets read when a new documents arrive... what I meant was the fields that uh, up gets updated when a new document is arrived not the one that gets updated daily and not the ones which are calculated"* -- 2026-09-25, the owner's clarification of OD-102's scope, given in reply to a question about how an admin value behaves on live fields (Spec basis: §1 classes, OD-19, OD-56, OD-66, OD-73, E-1 §1.2.1). **The admin per-source editing of OD-102 covers the fields read when a new document arrives -- class D, 162 fields. It does NOT cover the fields read many times a day (class X subscription and demand graph, W grey market, M market prices, and `ipos.status` -- 19 fields) nor the calculated fields (class C, 13), which are read-only.** So the lock question for live fields does not arise: they are not admin-editable. Class I stays read-only except its three `ADMIN` settings. The E-1 timetable fields other than status -- all ten of E-1 minus status (read from the exchange, never from the document) fit none of the three groups and are asked separately (§9.5). | 2026-09-25 | §9.2 | §9.2 item 7 limits the per-source edit view to class D, lists X, W, M and status as not editable and C as read-only |
| OD-106 | *"Go with your recommendation."* -- 2026-09-25, option (A) of three, chosen over (B) the admin value holds forever and (C) not editable (Spec basis: E-1 §1.2.1 "a stale close date on a live IPO -- the single most damaging error this site can make", OD-35, OD-73, §2.7, OD-102, OD-105; real case F-131, the Dhanwel postponement and relaunch). **SPEC CHANGE to §2.7 for the E-1 timetable fields other than `ipos.status` only: they are admin-editable with the same per-source panel (NSE, BSE, Chittorgarh, then a typed value), but when NSE or BSE later publishes a NEWER date that differs from the admin value, the exchange date replaces it and the admin is alerted with the IPO and both dates.** For every class D field the admin value still holds until an admin clears it (§2.7, OD-102). Not measured: how often an exchange date was wrong and needed a human. | 2026-09-25 | §2.7, §9.2 | §2.7 names the E-1 exception; §9.2 item 7 marks the E-1 fields other than status as editable with exchange override and alert |
| OD-107 | *"Go with your recommendation."* -- 2026-09-25, option (A) of three, chosen over (B) edit existing rows only and (C) per-row ownership (Spec basis: none on admin row edits -- the spec said nothing about an admin adding or removing rows; related OD-102, OD-66, §2.10, Appendix A #21; measured F-174). **For list-shaped document data (lead managers, promoters, peer companies, anchor investors, intermediaries, financial-statement years, risk factors) the admin can add, edit and remove whole rows. Once an admin changes a list, the WHOLE list is admin-owned for that IPO: no scraper replaces or extends it. A later document that brings a different list is shown to the admin as a suggestion (rows to add or remove), never applied by itself.** | 2026-09-25 | §9.2 | §9.2 item 8 states add/edit/remove rows, whole-list admin ownership, and later-document lists as suggestions |
| OD-108 | *"Go with your recommendation."* -- 2026-09-25, option (A) of three, chosen over (B) notes optional and (C) a failed check blocks the save (Spec basis: the per-field check column of §1 and Appendix A; none on admin-typed values -- the spec said nothing about checks, units or reasons for them; measured F-156). **A value an admin TYPES must pass the same §1 check as a scraped value; it is entered in the unit the reader sees and the screen shows, before saving, the value that will be stored and how the page will display it; every typed value carries a short source note (document and page, or a URL). A PICKED source value needs no note. A typed value that fails its check can still be saved, only with a written reason, and the reason is kept with the audit row.** Why: F-156 -- issue size is stored in rupees but the admin form labels it crore, so typing 875 for Rs 875 cr stores Rs 875; and the form's crore warning fires on 336 of 337 real values. | 2026-09-25 | §9.2 | §9.2 item 12 states the §1 check, reader-unit entry with a stored-value preview, the required source note for typed values, and save-with-reason on a failed check |
| OD-109 | *"Go with your recommendation."* -- 2026-09-25, option (A) of three, chosen over (B) keep "From a manual correction" and (C) no line for admin values (Spec basis: OD-39 "The reader should see where a number came from and when it was last confirmed", OD-61, OD-72; none on admin wording; today `web/components/ipo-detail/FieldProvenanceLine.tsx:40` prints ADMIN as "a manual correction"). **The reader line for an admin value tells the true source and never says "correction": an admin who PICKED a source shows that source and the date it was read ("From NSE, read 25 Sep 2026"); an admin who TYPED a value shows "Checked by the IPODhan team, <date>". The admin's own name is never shown to a reader; it stays in the audit row.** | 2026-09-25 | §2.11, §9.2 | §2.11 and §9.2 item 13 state picked-source wording, "Checked by the IPODhan team" for typed values, no "correction", no admin name |
| OD-110 | *"Go with your recommendation."* -- 2026-09-25, option (A) of three, chosen over (B) inline editing on every page and (C) also registrar and market-holiday pages (Spec basis: OD-102 "I don't know whether all other pages should also have this edit feature or not but IPO details obviously should have", OD-105; none otherwise). **Admin editing of IPO data happens only on the IPO detail page. Every IPO row on the list, calendar, tracker and prospectus pages shows an admin-only "Edit" link that opens that IPO's editor. Registrars and market holidays stay in the existing admin screens, outside this feature.** | 2026-09-25 | §9.2 | §9.2 item 14 states detail-page-only editing, the admin-only Edit link on list pages, and registrars and holidays out of scope |
| OD-111 | *"Go with your recommendation."* -- 2026-09-25, option (A) of three, chosen over (B) no creating and (C) create with a name only (Spec basis: spec-deviation-guideline.md §5 -- REITS/INVITS 5, NCD 7, BUYBACK/TENDER 17 rows per §1.11 are admin-owned and "show admin-supplied provenance"; §5 identity merges "a human confirms"; OD-34; OD-68; none on admin-created rows; not measured: whether the scraper ever missed an IPO entirely). **An admin may create a new IPO row by hand, entering the company name, the offering type and at least one identifier that binding uses under OD-89 (CIN, an exchange or aggregator record number per OD-85, or the NSE or BSE symbol; corrected 2026-09-25 -- the first wording offered the SEBI filing number, which OD-89 removed from binding). When the scraper later finds the same offering it binds to that row through the identifier (OD-34) instead of creating a second one; a later match on name alone is held for review (OD-68). For the admin-owned types the source panel is mostly empty, so values are typed under OD-108.** | 2026-09-25 | §9.2 | §9.2 item 15 states admin-created rows, the required identifier, and scraper binding by OD-34 |
| OD-112 | *"Go with your recommendation."* -- 2026-09-25, option (A) of three, chosen over (B) a daily digest only and (C) an instant alert for every item (Spec basis: OD-106 alert on an exchange override; OD-72 and OD-93 "one admin alert per IPO per day" for a missed live slot plus an end-of-day summary; item 35; signal-ownership.md R3; spec-deviation-guideline.md §5.1; none on admin-editing alerts otherwise; channel: the shared Notifier gateway, which already delivers IPODhan alerts to Telegram per GLOBAL.md §2; measured F-173: about 84 real disagreements, 19 on live IPOs). **Admin alerts go through the Notifier gateway to Telegram, to all admins, at two levels: an INSTANT alert only for an UPCOMING or OPEN IPO (the exchange replaced an admin date, a new real disagreement, a newer document disagreeing with an admin value); everything else in ONE daily digest at 09:00 IST, grouped by IPO with live IPOs first, with counts and a direct link into each IPO's editor.** See F-211: the notifier compares the digest time and prints alert times in the process's LOCAL hour, not IST by name, and its pm2 env carries no explicit `TZ` -- open for owner decision. | 2026-09-25 | §9.2 | §9.2 item 16 states the Notifier/Telegram channel, instant alerts for live IPOs only, and the 09:00 IST digest grouped by IPO |
| OD-113 | *"Go with your recommendation."* -- 2026-09-25, option (A) of three, chosen over (B) any admin manages admins and (C) accounts in a config file changed by deploy (Spec basis: OD-104 "same powers, no approval step"; none on account management -- searched add/remove admin, account, password reset, deactivate; today one shared token per `.claude/rules/admin-route-auth.md`). **Only the owner adds an admin, removes one, or resets a password. OD-104's equal powers cover data, not accounts. A removed admin loses access at once; every edit they made stays in place and stays attributed to them in the audit trail.** | 2026-09-25 | §9.2 | §9.2 item 6 states owner-only account management and that a removed admin's edits stay attributed |
| OD-114 | *"just give the basic uh, feature for admin email phone number and name okay and maybe telegram id do not uh, complicate too many things this is not my area of priority right now maintaining the IPOs not maintaining the admins"* -- 2026-09-25, given in reply to the mobile question, about the admin accounts of OD-104 and OD-113 (Spec basis: OD-104, OD-112, OD-113; none on admin account fields). **An admin account holds only name, email, phone number and an optional Telegram ID; the admin logs in with email and password. Nothing more is built for admin management now (no roles, no two-factor login, no self-service screens beyond the owner adding, removing and resetting per OD-113).** Alerts (OD-112) go to the IPODhan Telegram chat the Notifier gateway already delivers to; the stored Telegram ID identifies the admin but is not yet used for per-person delivery, because the gateway's `POST /notify` has no recipient field (GLOBAL.md §2). Risk stated, not acted on: a password is the only guard on a value that outranks every source (§2.7). | 2026-09-25 | §9.2 | §9.2 item 6 lists the four account fields, email-and-password login, and nothing further for admin management |
| OD-115 | *"Go with your recommendation."* -- 2026-09-25, option (A) of three, chosen over (B) single fields only on a phone and (C) desktop only (Spec basis: none on mobile -- searched mobile, phone, responsive; OD-112 sends live-IPO alerts to Telegram). **The IPO editor works fully on a phone: the per-source panel stacks vertically with large tap targets, and every rule (OD-107 lists, OD-108 units, notes and checks, OD-111 create) behaves as on a desktop. If list editing proves costly on a small screen, lists and create may fall back to desktop-only (option B) as a build decision; it does not change what the feature does.** | 2026-09-25 | §9.2 | §9.2 item 21 states full phone editing with the stacked panel and the B fallback |
| OD-116 | *"Go with your recommendation."* -- 2026-09-25, option (A) of three, chosen over (B) hard delete and (C) no removal from the editor (Spec basis: OD-53 "frozen as non-IPO listings with a notice (reusing the OD-8 withdrawn-page freeze mechanism)", OD-38 "every automatic merge is logged and reversible", spec-deviation-guideline.md §5; none on admin removal; real cases F-174: coal-india-ltd, bharat-heavy-electricals-ltd, bank-of-maharashtra, central-bank-of-india stored as CLOSED IPOs). **An admin never deletes an IPO row. A wrong row (a non-IPO, a corporate action, a row that should not exist) is HIDDEN with a written reason through the OD-8/OD-53 freeze mechanism: it leaves every public page, the scraper stops walking it, and its identifiers stay so the scraper recognises it instead of recreating it. Unhide restores it with its data. A true duplicate is merged with the existing merge tool (OD-38), which the admin confirms.** | 2026-09-25 | §9.2 | §9.2 item 23 states hide-with-reason via the freeze mechanism, no delete, identifiers kept, unhide, duplicates via the OD-38 merge |
| OD-117 | *"Go with your recommendation."* -- 2026-09-25, option (A) of three, chosen over (B) the admin wins on both and (C) split (Spec basis: E-1 §1.2.1 "the single most damaging error", OD-106, OD-107; raised by the independent review of §9; real cases: anchor lists empty on 107 of 112 non-listed IPOs, F-174; no measured case of listing exchanges changing after the first read). **Every E-1 field follows OD-106 the same way. `anchor_investors.bid_date` follows OD-106 even inside an admin-owned anchor list (OD-107): the exchange's newer, different date replaces the admin's and alerts; the investor rows themselves stay admin-owned. For `listing_exchanges`, "newer" means the exchange now publishes a value different from the one it published when the admin saved; that value replaces the admin's and alerts.** See F-206: the code's `E1_EXCHANGE_STATED_FIELDS` constant and the manifest's class-T field list are not asserted to be the same set, so this decision's premise (they mean the same 9 fields) is unchecked. | 2026-09-25 | §9.2 | §9.2 item 7 states that bid_date follows OD-106 inside an admin-owned list and what "newer" means for listing_exchanges |
| OD-118 | *"Go with your recommendation."* -- 2026-09-25, option (A) of three, chosen over (B) reuse the OD-8 notice page and (C) redirect every hidden row to the home page (Spec basis: §2.9 and OD-8 "stays at its URL with a clear withdrawal notice rather than redirecting -- people who applied will search for it", OD-116, OD-38, OD-53, the existing `ipo_slug_redirects` table; raised by the independent review of §9; no fresh count of such rows -- the `i_same_ipo_two_rows` floor check did not run on 2026-09-25). **Corrects OD-116's mechanism: a hidden row is NOT shown through the OD-8 freeze. A hidden non-IPO row's address answers 410 Gone and leaves the sitemap, every list and search; its data stays in the database for admins and unhide restores it. A duplicate is not hidden but merged (OD-38), and its old address redirects to the surviving IPO through `ipo_slug_redirects`. A genuinely WITHDRAWN IPO keeps OD-8's notice page; OFS rows keep OD-53's notice.** | 2026-09-25 | §9.2 | §9.2 item 23 states 410 Gone for a hidden non-IPO row, merge plus redirect for a duplicate, and the OD-8 page only for WITHDRAWN |
| OD-119 | *"B"* -- 2026-09-25, option (B) of three, chosen over (A) not editable, frozen with the OD-53 notice (recommended) and (C) only notice text and basic facts (Spec basis: OD-53, spec-deviation-guideline.md §5 "OFS ... out of scope for both scraper and admin", OD-102 "applicable for each IPO", §1.11 -- all 19 OFS rows have 0 lot size and 0 documents; raised by the independent review of §9). **SPEC CHANGE to spec-deviation-guideline.md §5 (admin side only): the OFS rows are admin-editable like any IPO in the same editor, under the same rules (OD-107 lists, OD-108 typed values with notes, OD-109 reader line, OD-116/OD-118 hide).** Unchanged: OD-53's scraper side -- the pull walk still spends nothing on them, so their source panel is empty and every value is typed; and their page keeps the OD-53 non-IPO notice. | 2026-09-25 | §9.2 | §9.2 item 4 states OFS rows are admin-editable with typed values and keep the OD-53 notice; spec-deviation-guideline.md §5 OFS row says admin-editable |
| OD-120 | *"Go with your recommendation."* -- 2026-09-25, option (A) of three, chosen over (B) admin values survive a relaunch and (C) clear only price and timetable fields (Spec basis: §2.9 "its document-sourced fields are invalidated the moment the relaunch filing arrives -- the old terms must not survive the relaunch", OD-102; real case F-131, Dhanwel; raised by the independent review of §9). **§2.9 applies to admin values too: when a POSTPONED IPO's relaunch filing arrives, admin values on its document fields are cleared with the rest and the new filing's values are used. The cleared admin values stay in the audit trail, and the admins get ONE alert listing each cleared value with a one-click re-apply for those still true.** | 2026-09-25 | §2.9, §9.2 | §2.9 says a relaunch clears admin values on document fields; §9.2 item 27 states the alert with re-apply |
| OD-121 | *"Go with your recommendation"* -- 2026-09-25, after the owner sent the first version back: *"think from admin perspective... why will admin delete something either the data is correct or or he didn't like the data... refreshing the data could be one of the reason but in that case why would we not just manually update it"*. Option (A) of three, chosen over (B) A plus a "Return to automatic" button and (C) delete returns to the sources (Spec basis: §2.7 "Clearing the override returns the field to the loop automatically", OD-62, OD-109, §9.2 items 9, 11 and 22, the §2.4 clarification). **SPEC CHANGE to §2.7: an admin DELETE means "keep this field empty". It saves an admin empty value with a short reason (as OD-108 asks of a typed value); it holds like any admin value, the scraper never refills it, and the reader sees the field as not available with no source line. A newer value from a document or the exchange still arrives as a suggestion (and an instant alert on a live IPO). To get a source's value back, the admin picks that source in the panel. There is no "return to automatic" action.** Why: an admin deletes a value because it is wrong or does not apply; bringing back the sources' value would re-show exactly what they removed. §2.7's worry, a field "frozen out of the loop forever, invisibly", is met by the suggestions, which keep newer values visible. The only system-initiated release of an admin hold is the relaunch rule (OD-120). | 2026-09-25 | §2.7, §9.2 | §2.7 and §9.2 items 3, 11 and 22 state that delete keeps the field empty and that a source value comes back only by an admin pick |
| OD-122 | *"(B) Add it to the completion list. Nothing goes to production until admin editing is built and proven on staging."* -- 2026-09-25, chosen over (A) track it separately (recommended) (Spec basis: `.claude/rules/staging-is-the-release-gate.md` R1-R2 "every remaining pull-model build item implemented and proven on staging", `docs/design/pull-model-completion-state.md`). **Admin data editing (§9, OD-102 to OD-121) is a release-gate build item: it is item 36 of `pull-model-completion-state.md`, and no production deploy is planned while it is not BUILT and proven on staging.** Consequence stated at the time of the decision: every production release waits for the whole admin feature, including already-merged fixes waiting for a release (for example the admin-route authentication fix). | 2026-09-25 | §9 | §9 states that admin editing is release-gate item 36 |
| OD-123 | *"NOT_SOURCED now (Rec.)"* -- 2026-09-26, chosen over (B) find the real printed totals from each prospectus first and (C) leave the rows flagged (Spec basis: manifest ranks for `ipos.issue_size` are DOC then CHITTORGARH only; OD-74 one-time repair from the Chittorgarh detail page; OD-62 "a field no source could supply stores a REASON CODE"; OD-77 `NOT_SOURCED`; §9 admin editing). **An IPO whose issue size is held only from a source the manifest does not rank for it (BSE, NSE, MONEYCONTROL), and for which neither a stored offer document nor a Chittorgarh detail page exists, stores `NOT_SOURCED` instead of that value; the page shows the field as not available.** Measured 2026-09-26 on staging: 7 rows (piyush-ltd Rs 0.70 cr, nirbhay-colours-india-ltd Rs 1.48 cr, induss-food-products-and-equipments-ltd Rs 12.08 cr, banganga-paper-industries-ltd Rs 13.30 cr, sanmitra-commercial-ltd Rs 22.46 cr, morganite-crucible-india-ltd Rs 218.00 cr, kwality-walls-india-ltd Rs 1,303.04 cr). Applied by the same productized, dry-run-first repair tool as OD-74/OD-77; staging now, production with the release. A real printed total can be restored later only through the §9 admin editor, with its source. Closes #979. | 2026-09-26 | §2.5.4, §6.2 | the nightly check `c_issue_size_noncapable_source` reads 0 after the repair |
| OD-124 | *"Show gain % on card (Rec.)"* -- 2026-09-26, chosen over (B) a separate listed-IPO card and (C) do not build (Spec basis: none on card layout -- searched: listing gain, card, recently listed; the value is already sourced in `listing_performance.listing_gain_percent`, 84 of 97 LISTED mainboard IPOs on staging). **A LISTED IPO shown on a card shows its listing gain as a signed, colour-coded percent; when the value is missing it shows nothing, never 0%.** Real rows: Karamtara Engineering Rs 254 -> Rs 352 (+38.58%), Rentomojo Rs 404 -> Rs 534.25 (+32.24%), Manika Plastech Rs 43 -> Rs 43.14 (+0.33%). **Wording correction, 2026-09-26 (owner-questions Q4):** the decision itself is unchanged; only its location and done-when were wrong. The rule is met on the LIVE listing pages by `ListingIndexClient` (`web/components/listing/ListingIndexClient.tsx`)'s `listingGainPercent` column -- signed, colour-coded, an em dash when missing -- not by `IPOCardEnhanced`, which renders on no page today (0 hits for any route importing it). #58 was closed as already met. | 2026-09-26 | §2.11 (read side) | `ListingIndexClient`'s existing gain-percent rendering on `/mainboard-ipos` and `/sme-ipos`, signed/colour-coded/em-dash-when-missing |
| OD-125 | *"No reviews; retire (Rec.)"* -- 2026-09-26, chosen over (B) keep the empty pages and decide later and (C) aggregate named brokers' views with links (Spec basis: none -- this spec covers sourced facts, not editorial opinion; searched: review, score, recommend. Reason given: a subscribe/avoid call published by an AP can count as research-analyst activity under SEBI rules, and no RA registration is recorded in GLOBAL.md). **IPODhan publishes no opinion reviews of IPOs. The empty reviews pages and routes (mainboard and SME review lists) and the never-invoked review scraper/repository path are retired; the facts pages stay.** The IPO score widget is kept and its scale is reconciled with the live score API (widget expects 0-25, API returns 0-10; measured on staging: hy-tech-engineers-ltd 5, tempsens-instruments 6.2). Anchor investors are facts and stay on the IPO page. Closes #167 when built. | 2026-09-26 | §2.11 (read side) | the retired routes return 404 or redirect and are absent from the sitemap; the score widget renders the API value on its own scale |
| OD-291 | **SPEC CHANGE (class 3)** amending OD-280. **Coordinator decision** (owner mode, design log D85, 2026-12-24; not an owner quote). The score counted 3 points no IPO could earn before listing or at all (listing gain 2, price-to-book 1, written by no job) and gave every IPO a flat 0.25 for a company age no field holds, so shown scores were too low. **The method:** financial strength up to 3 (revenue growth, profit margin, ROE, 1 each), P/E against the industry figure up to 1, subscription up to 2 (overall 1, QIB 1), issue size up to 0.5; the score is the points earned divided by 6.5, times 10, to one decimal. Listing gain, price-to-book and company age are not inputs. **Too few inputs:** the OD-280 rule is unchanged except that a listed IPO no longer needs a listing gain: revenue (two years), profit, ROE, P/E, issue size and a current subscription reading (total and QIB) are all required, otherwise the reader sees "Score: awaited", never a number. A `scoreRange` on the old 0-100 scale is read as the matching 0-10 range. | 2026-12-24 | §2.11 (read side) | `web/tests/unit/ipo-scoring-realtime.test.ts` (scale), `web/tests/unit/lib/services/ipo-current-score.test.ts` (awaited) |
| OD-280 | **SPEC CHANGE (class 3)** amending OD-125. **Coordinator decision** (owner mode, design log D80, 2026-12-23; not an owner quote). OD-125 recorded that a subscribe/avoid call published by an AP can count as research-analyst activity and that no RA registration is recorded, yet dashboard cards showed `Apply/Consider/Skip` and the public APIs returned advice text (production, 23 Dec: 6 of 6 open and 5 of 5 upcoming IPOs read Skip, on scores up to 7 days old). **No apply, consider, skip, subscribe or avoid verdict and no advice wording appears on any public page, tooltip or public API.** The score number stays (OD-125), but is worked out from the inputs stored at read time and shown only when revenue (two years), profit, ROE, P/E, issue size, a current subscription reading (open: read in the last 24 hours; bidding over: read on or after the close day) and, once listed, the listing gain are all present; otherwise it is not available. Price-to-book is not required because no job writes it. No stored `ipo_scores` row is served and a public read writes nothing. `GET /api/ipos/[slug]/rating` is retired. | 2026-12-23 | §2.11 (read side) | `web/tests/unit/meta/no-advice-words.test.ts` fails on advice wording in the web app; `ipo-current-score.test.ts` proves the missing and out-of-date cases |
| OD-284 | **SPEC CHANGE (class 3)** amending Appendix A rows 63 and 72. *Decided by the coordinator as owner (design log D51, approved by Abhay as D74 on 2026-12-23).* Market capitalisation and P/E on every reader surface are computed when the page is read and never taken from a stored figure: market cap = shares after the issue (offer document, `ipo_details.shares_post_issue`) x upper price; P/E = upper price / latest full-year diluted EPS (`financial_statements`), never for a loss, never annualised from a part year. The figure the document prints (`ipo_valuation`) is a cross-check and a mismatch shows blank. Chittorgarh no longer supplies market cap. | 2026-12-23 | Appendix A rows 63, 72 | row E-mockup-mcap-pe |
| OD-126 | *"owner delegation 2026-09-24: go with the recommendation if it conforms to the spec"* (OD-95) -- 2026-09-26, contract 1 (#394/#343/#73; Spec basis: field 13 `sector` D, DOC then CG, check F1 "non-empty, from the fixed sector list"; the spec names no list. Searched: sector, fixed sector list, F1). **The fixed sector list is Chittorgarh's own industry list: 197 code-to-name pairs from its industry index, stored in `scraper/config/sector-list.json`.** CG is field 13's rank-2 source and its detail pages carry exactly one industry code (F-179); all 5 sector values stored on staging before this decision are in the list. A sector not in the list is not written; absent stays NULL, never an empty string. | 2026-09-26 | field 13, §1 | the walk writes `ipos.sector` only from the list; `j_sector_populated` counts empty strings as empty |
| OD-127 | *"owner delegation 2026-09-24: go with the recommendation if it conforms to the spec"* (OD-95) -- 2026-09-26, #932 + #777 (Spec basis: OD-81 event (1) "its stage changed since the last attempt (CLOSED to LISTED)"; OD-56 "read once per STAGE CHANGE"; §6.1 rule 2; §2 "never on a backoff timer"). **OD-81 event (1) is decided from a RECORDED status, not inferred: every closed-IPO job attempt stores the IPO's status as the job selected it (`closed_ipo_resourcing.status_at_attempt`, migration 0063, nullable), and a PARTIAL / FIELDS_PENDING IPO is re-picked on a forward stage change (CLOSED -> LISTED), per OD-81 event (1): recorded CLOSED, LISTED now; a backward flip is not a stage change. A row last attempted before the column existed (NULL) keeps the earlier inference once -- LISTED now and `listing_date` on or after the IST date of the last attempt -- and that attempt records the status.** Why: the inference (#919) missed a status that turned LISTED more than a day after `listing_date` while the job attempted the IPO in the lag, and a LISTED IPO with no `listing_date`. Measured read-only on ipodhan_staging 2026-09-26: LISTED IPOs with NULL `listing_date` 0 of 275; `closed_ipo_resourcing` PARTIAL 59, DONE 1 (all 60 will read NULL after the migration); how often a late status flip happens is unmeasured, because no status history existed. | 2026-09-26 | §6.1 | §6.1 rule 2 names the recorded status; scraper/tests/unit/scheduler/closed-ipo-job.test.ts and the OD-81 case of scraper/tests/integration/closed-ipo-job-plan-then-walk.integration.test.ts |
| OD-128 | Decided in the goal, under the contract delegation ("decided in the goal", spec-conformant) -- 2026-09-26, #648 (Spec basis: §2.10's child-table provenance gap -- `financial_statements`, `promoters`, `ipo_intermediaries`, `peer_companies`, `anchor_investors` written with no consolidated `field_sources` provenance path; a retry was rejected because it fails the same way, on both marker-write failure branches). **A failed provenance-marker (sentinel) write on a child-row-unresolved mark is logged as a named `provenance-marker-write-failed` event carrying its cause (message + code), counted per cycle, and read nightly by the floor check `m_provenance_marker_write_failed`. The residual limit this leaves (a failed mark reads as "writer not live", indistinguishable from the flag being off) is documented in the row-key coverage check's own header.** Done-when: PR #1168 (`child-row-unresolved-noter.ts`'s `createChildRowNoter` factory, both `filing-persister.ts` and `anchor-persister.ts` callers; `scripts/lib/scraper-wake-detection.mjs`'s `checkProvenanceMarkerWriteFailed`). | 2026-09-26 | §2.10 | `scraper/tests/unit/services/child-row-unresolved-noter.test.ts` red-first on a rejecting `trackFieldUpdate`, green after; `m_provenance_marker_write_failed` registered in `scripts/audit-detection-floor.mjs` and `docs/reviews/detection-checks/m_provenance_marker_write_failed.json` |
| OD-129 | *"Document first (Rec.)"* -- 2026-09-27, chosen over (B) the document decides the board only and (C) keep exchange-first (Spec basis: field row 17 `listing_exchanges`; E-1 §1.2.1 "the filing wins wherever a change to the fact forces a new filing"; OD-30; OD-64; F-197). **SPEC CHANGE to E-1 and row 17: `listing_exchanges` leaves E-1. Which exchanges an IPO lists on, and on which board (main board, BSE SME, NSE Emerge), come from the offer document's listing sentence ("proposed to be listed on ..."): Prospectus, then RHP, then DRHP (the later filing wins, OD-30); a price band advertisement counts only when it names the exchanges. Only when no document has been read: the exchange feed, then Chittorgarh. Chittorgarh always cross-checks; a disagreement goes to the admin queue, never silently overwritten.** Why: changing the listing exchange forces a new filing, so the document stays current by construction, unlike the bidding timetable E-1 was made for. Measured (F-197): 33 IPOs' documents name exchanges and board; 32 agree with the stored value; the one disagreement is national-stock-exchange-of-india-ltd, stored [BSE, NSE], whose RHP lists it on BSE only. The E-1 table (§1.2.1, 10 -> 9 fields), row 17's source order and the design check D3 are updated with the #938 code change. Closes the #938 question. | 2026-09-27 | §1.2.1, row 17 | national-stock-exchange-of-india-ltd reads listing_exchanges [BSE] on staging with DOC provenance; a new IPO's listing_exchanges carries DOC provenance once its RHP is read |
| OD-130 | *"Add the open year (Rec.)"* -- 2026-09-27, chosen over (B) `-2`/`-3` and (C) keep holding every case for an admin (Spec basis: none on the slug of a second same-name row -- searched: slug, second, suffix, collision; row 12 `slug` unique + redirects; OD-35 new offering = new row; OD-68 page-status suffix stripping; existing convention `<slug>-ofs-<year>`). **A genuinely separate offering whose base slug is already taken gets `<slug>-<open-year>` (e.g. `acme-industries-ltd-2027`); if that is also taken, `<slug>-<open-year>-<segment>` (e.g. `acme-industries-ltd-2027-sme`). The first row's slug never changes. The identity matcher never strips a year or segment suffix (it keeps `-ofs-<year>` today).** Until built, such rows stay held (IDENTITY_HELD_FOR_REVIEW); no real case on staging on 2026-09-27. | 2026-09-27 | row 12, §2.3.3 | a unit test creates a second same-name offering and gets `<slug>-<year>`, and a held case is released into a row with that slug |
| OD-131 | *"Rejected = never set (Rec.)"* -- 2026-09-27, chosen over (B) allow a same-source correction of a timetable date that failed validation and (C) leave as is (Spec basis: OD-73; OD-75 "when a website changes a value IT set earlier"; field 7 `listing_date`). **Clarifies OD-75, no rule change: a value the write path refused (sanitizer or validation) was never set. No provenance row is written for a refused value, and an existing provenance row whose value is not stored does not make the source's next valid value a "changed own value"; that value is a first write.** Measured 2026-09-27 on staging: 13 IPOs carry a `listingDate` provenance row with no stored `listing_date` (CLOSED: glass-wall-systems-india-ltd, jindal-supreme-india-ltd, lumino-industries-ltd, vama-wovenfab-ltd, veegaland-developers-ltd; OPEN 7; UPCOMING 1). **Corrected 2026-09-27 (owner-questions Q8, verified in code):** the second half of the rule is already how the code behaves (the #1227 builder and its Tier A review measured that a later valid value IS treated as a first write), and glass-wall's missing listing date has two other causes: #1228 (the field walk has no `listingDate` mapping from NSE/BSE/CG) and #1229 (the date sanitizer, `validators.ts`, runs on the partial update and nulls a listing date when the update carries no open/close date). The write-path half (no provenance row for a refused value) is built in #1227 (contract 1, #70); clearing the 13 unstored rows is a row repair for the data contract. | 2026-09-27 | §3.2 | a refused value writes no provenance row (unit test in #1227) |
| OD-132 | *"Explicit delisted status (Rec.)"* -- 2026-09-27, chosen over (B) keep OD-38 as written and (C) flag for the admin only (Spec basis: OD-38; F-184). **SPEC CHANGE to OD-38's delisting half: an IPO becomes DELISTED after three consecutive reads in which an exchange EXPLICITLY reports the scrip delisted (NSE `Permanent Suspended`, BSE `Delisted`), with every other exchange that lists it asked and none in an outage; the price job then stops. A no-such-symbol 404 never counts toward it.** Why (F-184, measured 2026-09-26 on live NSE/BSE): a delisted stock never answers no-such-symbol (NSE says Permanent Suspended for HDFC, IDFC, CAIRN, ESSAROIL, HEXAWARE; BSE says Delisted for HDFC), and NSE's 404 body is identical for a wrong series, a never-existing symbol and a renamed, still-trading company (ADANITRANS, now ADANIENSOL). OD-38's merge-log and Notifier halves are unchanged. Staging 2026-09-27: 278 LISTED, 0 DELISTED. Implemented by PR #1170 (#983). | 2026-09-27 | §2.3, §2.9 | the recorded fixture: the five delisted symbols reach DELISTED on the third read, ADANITRANS never does |
| OD-133 | *"A: Admin core, then ship (Recommended)"* -- 2026-09-28, chosen over (B) keep the current release gate and (C) ship current main now, admin after (Spec basis: `.claude/rules/staging-is-the-release-gate.md` R2; OD-122; `docs/design/pull-model-completion-state.md` 26 built / 3 partial / 1 not built; contract 1 final report, 15 PARKED). **SPEC CHANGE to the release gate R2: the finish line is ONE production release carrying every fix merged to `main`, the admin-route auth fix, and the admin editing core (§9, OD-102/OD-103) plus the admin queue of conflicts and missing values (OD-62/OD-63), built and proven on staging. OD-122 stands. The remainders of items 6, 7 and 19, and every proof that waits on a real-world event, no longer block that release; the fields they affect reach the admin through the queue instead.** Why (owner, 2026-09-28): the project must reach a logical closure; data a scraper cannot read reliably goes to the admin, while data that is easy to find stays the scraper's job. Measured at the decision: prod last released 2026-09-07, 378 fix commits on `main` not on prod, 134 open issues. See F-213: four scraper flags default by `DEPLOY_SLOT` (ON on staging, OFF on prod unless the prod env sets them explicitly) -- "proven on staging" does not by itself mean the equivalent prod env carries the same flag values; measured effect #1316. | 2026-09-28 | release gate (`.claude/rules/staging-is-the-release-gate.md` R2), OD-122 | `docs/contracts/plans/2026-09-28-finish-line-plan.md`; R2 carries the narrowing |
| OD-134 | *"A: Two-test rule (Recommended)"* -- 2026-09-28, chosen over (B) send every open data issue to the admin and (C) owner decides per field (Spec basis: OD-62, OD-63, OD-123, OD-133, run-discipline A1; the spec had no rule for when a scraper defect becomes admin work). **A data problem on a field is the SCRAPER's to fix when the value is plainly present on a page or document the pipeline already fetches (NSE, BSE, the offer document, Chittorgarh) and is stored empty or wrong for many IPOs. It goes to the ADMIN (through the OD-63 queue, every source's value shown per OD-102) when (1) no fetched source carries it, or (2) two fix rounds have already failed, or (3) the sources give it right on some reads and wrong on others. The test is applied per field with a measurement, never by impression.** Why (owner, 2026-09-28): "if something is already available in a document or a website then why should admin get it"; unreliable or unfindable data goes to the admin so the project can close. See F-204 (applying this test to the 16 OD-134 issues: most already reachable via the queue by plan state; six are code defects, not admin-field-edit candidates under this test). | 2026-09-28 | OD-62, OD-63, §9 | finish-line plan "Scraper or admin" table; applied per field with a measurement |
| OD-135 | *"A: Fix-a-value core (Recommended)"* -- 2026-09-28, chosen over (B) all of §9 before the release and (C) queue plus a typed value only (Spec basis: §9.2 items 1-28; OD-122; OD-133). **SPEC CHANGE to OD-122's scope: the first production release needs only the fix-a-value core of §9 -- items 1, 2, 3, 5, 6, 7, 10, 11, 12, 13, 17, 19, 20, 22 and 24 -- plus the OD-63 admin queue (conflicts and missing values, each linking to the field in the editor) and the admin-route auth fix. Items 8, 9, 14, 15, 16, 18, 21, 23, 25, 26, 27 and 28 follow in a later release.** Why (owner, 2026-09-28): the core is everything needed to correct a value; the rest is convenience, and building all of §9 first roughly doubles the time to the first release. | 2026-09-28 | §9.2, OD-122 | finish-line plan step 3 lists the release-1 §9 items |
| OD-136 | *"A: Live IPOs first (Recommended)"* -- 2026-09-28, chosen over (B) everything in one flat list and (C) live IPOs only (Spec basis: OD-63; #818, 28,120 open items across 268 IPOs; 12,701 plan rows with no value). **The OD-63 admin queue is ORDERED, never filtered: first, IPOs that are UPCOMING, OPEN, or CLOSED and not yet listed, for the fields the public IPO page shows; then those IPOs' other fields; then LISTED IPOs, collapsed, newest listing first. Nothing is hidden.** Why (owner, 2026-09-28): readers decide on live IPOs, so a missing price band days before open outranks a missing row on an old listing. | 2026-09-28 | OD-63, §9.4 | the admin queue build (finish-line plan step 3) orders live IPOs first |
| OD-137 | *"A: Store per-source answers (Recommended)"* -- 2026-09-28, chosen over (B) field-level reason only (Spec basis: OD-103; §9.3; OD-62; OD-63; failure class #684 r_provenance_parent_not_null). **SPEC CHANGE (schema): a field no source could supply stores each ranked source's answer of the pass (value, abstention, or failure cause, same shape as a witness) on its plan row, in a new nullable column `ipo_field_plan.answers`; `field_sources.witnesses` stays for fields that have a stored value. The admin panel (§9.3) reads `field_sources.witnesses` when the field has a stored value, and `ipo_field_plan.answers` only when it has none (a pass that lost to a higher-priority stored value, e.g. ADMIN, leaves answers on the plan row, but the panel still reads the witnesses).** Why (owner, 2026-09-28): an admin opening an empty field needs to know which source to chase ("NSE: not published yet, BSE: failed, Chittorgarh: not printed"), which a single field-level reason cannot tell. Real case: vishal-nirmiti-ltd (staging, UPCOMING), price band NOT_AVAILABLE_YET. | 2026-09-28 | §2.4, §9.3, OD-103 | `ipo_field_plan.answers` (migration 20260928084209); §2.4 OD-103 paragraph names it |
| OD-138 | *"fix the code and test but don't wait for the actual data"* -- 2026-09-28 (owner, while scoping contract 2) (Spec basis: `.claude/rules/defect-fix-contract.md` item 5; `.claude/rules/staging-is-the-release-gate.md` R2; OD-133). **SPEC CHANGE to the proof order: an item is DONE when its code is merged with its tests green, its review passed and it is deployed to staging. A staging real-data reading is recorded when one is available and never waited for (no waiting on a new IPO, a new document or a data slot). Every proof still owed is listed in the pre-release brief, and the owner decides the production release with that list in front of him.** Why (owner, 2026-09-28): waiting on real-world events kept work open for days; the owner takes the remaining proof risk at release time, knowingly. | 2026-09-28 | defect-fix contract item 5, release gate R2, OD-133 | `docs/contracts/2026-09-28-contract-2-finish-line-and-admin.md` decision 3; defect-fix-contract item 5 carries the pointer |
| OD-139 | Decided by the run 2026-09-29, **confirmed by the owner 2026-09-29 ("Confirm as written (Rec.)", chosen over exchange-event-only and any-new-document)** -- (spec-conformant default, run-discipline A2, the owner away; spec basis: none on "relaunch filing" itself -- searched relaunch, POSTPONED, filing, §2.9, OD-83, OD-86, OD-120; §2.9 says only "the relaunch filing arrives" without defining the term OD-120's admin-clear rule and §9.2 item 27's alert depend on). **A relaunch filing is the OD-83 relaunch event (a new exchange source record superseding the IPO's old source key, or the OD-86 relaunch merge), or an offer document (RHP, PROSPECTUS, PRICE_BAND_AD) first discovered after the IPO became POSTPONED whose own fields show a different window or price band than the stored ones. A postponement notice, an addendum or corrigendum of the old offer, a re-extraction of an old document, or a side document is not a relaunch filing.** Why: §2.9's invalidation rule and OD-120's admin-clear-with-alert rule both fire "the moment the relaunch filing arrives", and §9.2 item 27 needs the same trigger to build the alert; without a definition, the trigger cannot be coded. No live POSTPONED row exists to test it against (F-208, 0 rows on staging 2026-09-29). | 2026-09-29 | §2.9, OD-83, OD-86, OD-120, §9.2 item 27 | §9.2 item 27's own text states this definition (added by the item 27 build) |
| OD-140 | *"Admin-only edit route (Rec.)"* -- 2026-09-29, option (A) of three, chosen over (B) build public pages for non-IPO rows and (C) revert OD-119 to not editable (Spec basis: OD-110, OD-119, OD-53, §9.2 items 1, 4, 18; raised as owner question Q3 because the public detail page renders only offering type IPO (`REAL_IPO_OFFERING_TYPES = ['IPO']`, `packages/shared/src/utils/offering-type.ts:21`; `web/app/ipos/[slug]/page.tsx` returns 404 for the rest), so OD-119's "their page keeps the OD-53 notice" assumed a page that does not exist; 19 OFS rows, none editable on 2026-09-29). **SPEC CHANGE to OD-110 for non-IPO rows only: a row whose offering type is not IPO (OFS, NCD, RIGHTS, BUYBACK, TENDER, REITS, and a row whose type an admin corrects away from IPO under item 18) is edited on the admin-only route `/admin/ipos/<slug>/edit`, which renders the same editor component as the IPO detail page. Public behaviour is unchanged: those rows keep their 404 / OD-53 notice. Release 1 edits IPO-type rows only (OD-135); the admin route is Phase B item 4.** | 2026-09-29 | §9.2 | §9.2 item 14 names the admin-only route for non-IPO rows |
| OD-141 | *"Only top exchange (Rec.)"* -- 2026-09-29, option (A) of three, chosen over (B) either exchange releases and the page takes the releasing exchange's value and (C) either exchange releases and the normal walk decides (Spec basis: OD-106, OD-117, §9.2 item 28(a), Appendix A rank for the date fields NSE, BSE, CHITTORGARH; raised as owner question Q4 because under the literal "NSE or BSE" a BSE-only move released the admin value and the next walk, asking NSE first, re-showed the date the admin had rejected; no staging case yet, the OD-106 build is parked as #1287). **SPEC CHANGE to OD-106 (narrows "NSE or BSE"): an admin value on an E-1 field is released only when the highest-ranked exchange that states that field (NSE for the date fields) publishes a newer value. A newer value from a lower-ranked exchange alone does not release it; it appears in the admin queue as a disagreement (OD-63). Applies to admin EMPTY values the same way (item 28(a)).** See F-212: NSE and BSE together only SERVE 2 of the 6 E-1 timetable fields (open/close date); the other four (listing, allotment, basis, refund/credit) have no exchange fetcher able to release an admin value at all -- open for owner decision. | 2026-09-29 | §9.2 | §9.2 item 28(a) states only the highest-ranked stating exchange releases an admin value |
| OD-142 | *"Keep + flag in queue (Rec.)"* -- 2026-09-29, option (A) of three, chosen over (B) drop at save (the §2.8 text as written) and (C) keep silently (the code on 2026-09-29) (Spec basis: §2.8 "drops and rebuilds that IPO's plan rows, keeping values whose rank-1 source is unchanged"; §9.2 item 18; OD-63; raised as owner question Q5. Not asked, already settled by item 18: a field the corrected type makes not-applicable disappears from the page). **SPEC CHANGE to §2.8: when a plan rebuild (a save of offering_type, segment or listing_exchanges) changes a still-applicable field's rank-1 source, the stored value is KEPT on the page and listed in the admin queue as "source no longer first" until the new rank-1 source answers; that answer then replaces it by the normal walk.** | 2026-09-29 | §2.8, §9.2 | §2.8 and §9.2 item 18 state that a still-applicable value whose rank-1 source changed is kept and queued |
| OD-143 | *"Asia/Kolkata (Recommended)"* -- 2026-09-30, option (A) of three, chosen over (B) TZ=UTC anyway and (C) TZ=UTC plus a notifier code change (Spec basis: OD-112 and §9.2 item 16 "one daily digest at 09:00 IST"; F-211; `ist-timezone.md`; replaces the 2026-09-29 walk's decision 2, which said UTC). **The shared Notifier's pm2 process runs with `TZ=Asia/Kolkata`, set in its own ecosystem file, so its digest time and printed alert times stay in IST.** Why: the notifier compares and prints the process's local hour (F-211); UTC would move the 09:00 digest to 14:30 IST and print UTC times. IPODhan's own processes keep `TZ=UTC` (stored times are UTC); the notifier is a display and scheduling edge. `h_pm2_env_tz` checks presence only, so it passes. F-211 is resolved by this row. | 2026-09-30 | §9.2 | §9.2 item 16 names the notifier's TZ as Asia/Kolkata (OD-143) |
| OD-144 | *"Plan's ranking wins (Rec.)"* -- 2026-09-30, option (A) of three, chosen over (B) the write-priority matrix wins and an admin clears the item and (C) make the matrix per-type everywhere (Spec basis: OD-142 "until the new rank-1 source answers; that answer then replaces it by the normal walk"; §2.8; §1 per-type ranking; the write-priority matrix is not described in this spec; raised as owner question Q-C3-5 after the P2 Tier A review found that after a MAINBOARD -> SME_BSE correction the matrix (ADMIN > NSE > BSE for the date fields) kept NSE's value and the queue item never cleared). **For a field kept and queued under OD-142, the rank-1 source of the plan for the row's CURRENT offering type and segment decides the write: its answer replaces the kept value and clears the "source no longer first" item, even where the global write-priority matrix ranks the kept value's source higher.** | 2026-09-30 | §2.8 | §2.8 states the current-type plan rank decides the write for a value kept under OD-142 |
| OD-145 | *"Unknown keeps hold (Rec.)"* -- 2026-09-30, option (A) of three, chosen over (B) no automatic release at all (queue only) and (C) keep OD-106 parked (Spec basis: OD-106, OD-117, OD-141 "the highest-ranked exchange that states that field", §9.2 item 28(a); raised as owner question Q-C3-3 after the 4th Tier A round of #1287 reproduced a released rejected date: a silent NSE failure was read as "states nothing"). **Only an explicit "not printed" answer means an exchange does not state a field. A not-found, an ambiguous match, an empty board or a failed read is UNKNOWN, and UNKNOWN always keeps the admin value; it never hands the decision to a lower-ranked exchange and never records a baseline.** If the build of this rule fails its Tier A review, (B) applies without a further question: an exchange change never replaces an admin value and only raises a queue item (plus the OD-112 instant alert for a live IPO). | 2026-09-30 | §9.2 | §9.2 item 28(a) states that an unknown exchange answer keeps the admin value (OD-145) |
| OD-146 | "See, my idea is to complete all the work, all the implementation and coding related work, release everything in staging, test everything there, and then deploy everything all together in production ... do not give me any other ideas ... focus first on completing everything and making everything work on staging. Only then, after everything properly works, we will deploy to production. This rule and clarity should always be there." -- owner, 2026-09-30 (Spec basis: `.claude/rules/staging-is-the-release-gate.md` R1-R2; OD-133; contract 3 decision 12). **SPEC CHANGE, supersedes OD-133's narrowing and every 'release 1 / next release' split: all implementation and coding work is completed first; every change is merged, deployed to STAGING and tested there; only when everything works on staging is production deployed, ONCE, with everything together. No partial production release, no 'ship the core now, the rest later'. Work is never held back from staging to protect a smaller release: a PR that is reviewed and green merges and goes to staging.** Items that need a real-world event (OD-138) are read when they happen; what production needs from the owner (env flags, the owner account) is listed in the pre-deploy brief. | 2026-09-30 | §7, release gate | staging-is-the-release-gate.md R0 states the everything-first rule; CLAUDE.md points to it |
| OD-147 | *"Keep off, close (Rec.)"* -- 2026-09-30, owner decision from the contract-3 triage (#365), chosen over turning NSE OFS discovery on (Spec basis: OD-53, §1.11 OFS row). **`ENABLE_NSE_OFS` stays off in every environment: OFS-through-stock-exchange offers are not discovered, consistent with OD-53 (frozen as non-IPO listings, not walked). #365 closes; turning it on would be a SPEC CHANGE to OD-53 needing a real NSE OFS payload proof first.** | 2026-09-30 | §1.11 | §1.11 OFS row names ENABLE_NSE_OFS as off (OD-147) |
| OD-148 | *"Exempt unwalked types (Rec.)"* -- 2026-09-30, owner decision from the contract-3 triage (#1114) (Spec basis: OD-53, OD-147, §1.11; none on the freshness check itself). **The nightly `g_freshness_per_type` check covers only the offering types the scraper walks, read from the same per-type source the walk uses (no second hand-kept list); OFS, RIGHTS, NCD and any other unwalked type are exempt, because their staleness is by design.** | 2026-09-30 | §1.11 | the check's registry entry names the exemption and cites OD-148 |
| OD-149 | *"Build all 23 (Rec.)"* -- 2026-09-30, owner decision from the contract-3 triage (Spec basis: none on repo tooling/CI; OD-146 finish all implementation first). **The 23 open defects in the repo's own tooling, tests, CI and deploy scripts (e.g. #1282 deploy lock, #1178/#1181/#1182 tests failing on the CI runner, #1169 disabled components, #1315 mobile-menu accessibility, #607/#613 worktree tools) are implementation work under OD-146 and are built before the production deploy.** Also recorded: #1223 is settled by OD-3 (Moneycontrol retired) and needs a retire-by date in code; "DOCUMENTS" flagged as a dead source is a check defect, since DOC is a live source (§1 labels). | 2026-09-30 | §7 | the contract-4 build list carries the 23 items |
| OD-150 | *"A hidden row is view-only for admins."* -- 2026-09-30, owner decision relayed with the item 23 round-3 brief (#1289), answering the round-2 SPEC QUESTION "can a hidden row be edited?" (Spec basis: OD-116, OD-118, §9.2 item 23; none on editing a hidden row). **A hidden row is VIEW-ONLY for admins. The editor shows its data read-only with one action, "Unhide to edit"; every admin write to a hidden row (field values and lists) is refused with a clear error (`IPO_HIDDEN`, HTTP 409) until it is unhidden. The scraper writes nothing to a hidden row by one predicate, `scraperWriteBlocked` = `scraper_locked` OR `hidden_at IS NOT NULL`, read by every place that reads the scraper lock, and its candidate selection skips hidden rows; there is no database trigger (a hand-listed trigger broke every `brlm_track_record` write in round 2). A nightly check (`d_hidden_ipo_child_writes`) flags any child row written after its IPO was hidden, with the table list read from the database's own foreign keys.** | 2026-09-30 | §9.2 | §9.2 item 23 states view-only for admins, the one scraper-write predicate and the nightly check |
| OD-151 | *"The bar is the spec's own words."* -- 2026-09-30, owner decision relayed with the item 23 round-4 brief (#1289, PR #1349), after a third red on the "zero scraper writes" bar (Spec basis: OD-116 "it leaves every public page, the scraper stops walking it, and its identifiers stay so the scraper recognises it instead of recreating it", OD-118, OD-150, §9.2 item 23). **Corrects OD-150's "the scraper writes nothing to a hidden row". The bar for a hidden row is OD-116's own words: it leaves every public page; the scraper stops WALKING it (no candidate selection, no plan walk, no document discovery or stored-zip expansion for it, no price or closed-IPO job); its identifiers stay so it is not recreated; and its data stays for admins, view-only (OD-150). "Zero scraper writes of any kind" is NOT required: a stray child write from a non-walk path (for example a GMP record matched by name and date) may land; it is invisible to readers and the nightly check `d_hidden_ipo_child_writes` flags it for review. A write that reaches a hidden row through the admin hold (`filterPatchUnderHold`) is DROPPED and logged, never thrown, so one hidden row never aborts a job for other IPOs; admin writes to a hidden row are still refused with `IPO_HIDDEN` (HTTP 409).** | 2026-09-30 | §9.2 | §9.2 item 23 states the walk-exclusion bar, drop-not-throw, and that the nightly check flags stray child writes for review |
| OD-152 | *"Defer past release"* -- 2026-10-01, option (C) of three, chosen over (A) research which E-1 dates NSE/BSE publish and build fetchers for them and (B) a SPEC CHANGE narrowing the exchange release to open/close dates (Spec basis: §1.2.1 E-1, rank NSE > BSE > CG for the timetable fields; OD-106, OD-117, OD-141, OD-145; findings F-212, F-218; real cases: 0 today, because these dates are sourced from the offer document or Chittorgarh). **The exchange-release coverage gap stays open and is NOT part of the first release: the NSE and BSE fetchers serve only open and close dates, so for listing, allotment, basis, refund, credit and the anchor bid date an admin value is never released or alerted by an exchange (F-212, F-218). OD-106/OD-117/OD-141 stand unchanged as the target; the gap is named in the pre-deploy brief as a known limitation. #1281 stays parked behind it.** | 2026-10-01 | §1.2.1, §9.2 | the pre-deploy brief lists F-212/F-218 as a known first-release gap and #1281 stays parked |
| OD-153 | *"Clear + ask rank 2"* -- 2026-10-01, chosen over keeping the old value marked "stale reader" (#1247 item 3; Spec basis: §6 rule 4 "if that fails too the field is written null with a reason", the #1379 rule-4 table (which governs the plan row, not a value an older reader already stored), OD-62, OD-33; real case: German Green `inventoryTurnover` 23.14 read from its DRHP by the pre-#771 ratio reader, kept today because the filing persister writes non-null values only). **When a re-read of a document by a newer extractor version REFUSES a value that an older read of the SAME document stored, the stored value is cleared to empty with the refusal as its reason (OD-62: a reason, never a bare null), and the next-ranked source is asked in the same pass (rule 4 applied to the stored value). An admin-held value is never cleared by a scraper.** | 2026-10-01 | §6 | a refused re-read leaves no value from the refused reader; the field shows rank 2's value or an empty value with the refusal as its reason |
| OD-154 | *"Rest = post-issue (Rec.)"* -- 2026-10-01, chosen over (B) non-price fields keep the first stored value and (C) the owner lists the post-issue fields (#1364, PR #1413; Spec basis: §1.3 "Document type order inside rank 1" names two orders but never lists which fields are "final post-issue facts"; OD-30 "the final prospectus is terminal"; "a newer document can heal an older one"; the per-class field count was unmeasured when asked). **A document field is price-dependent when the field manifest ranks a price band advertisement (`PRICE_BAND_AD`) for it, and follows `PRICE_BAND_AD / CORRIGENDUM > RHP > PROSPECTUS > DRHP`. EVERY other document field is a final post-issue fact and follows `PROSPECTUS > CORRIGENDUM > PRICE_BAND_AD > RHP > DRHP`, so the final Prospectus replaces an RHP value. No document field is left without an order.** | 2026-10-01 | §1.3 | every document field resolves to one of the two orders; a Prospectus value replaces a disagreeing RHP value for every non-price field |
| OD-155 | *"Re-read both (Rec.)"* -- 2026-10-01, chosen over re-reading only the changed document (#1245 item 2; Spec basis: §2 "One download, one read" (OD-33) and §5.3 rule 5 name only a new extractor version or new bytes of THAT document as triggers; OD-66; the spec said nothing about a pair refused together; real cases unmeasured). **When the W-45 cross-document check refuses a price band advertisement and an RHP together because they disagree about the same restated figure, new bytes on EITHER document re-admit BOTH documents of that refused pair for one read. It is an event trigger, not a timer, so OD-33 stands.** | 2026-10-01 | §2, §5.3 | a corrected file on one side of a W-45-refused pair re-reads both sides once |
| OD-156 | *"Newer doc may remove (Rec.)"* -- 2026-10-01, chosen over never removing (#1166 item 1; Spec basis: §1.7 fields 121-128 DOC 1 / CG 2; §1 `DOC` = best available type; §1.3 "a newer document can heal an older one"; OD-154; OD-107 admin lists never trimmed; the spec said nothing about list membership; real cases: A-One Steels DRHP and RHP list the same 3 peers, no removal case measured). **A document peer list removes a stored document peer it no longer names, but only when the stored row came from the SAME or an OLDER document type (order per OD-154: DRHP < RHP < PROSPECTUS). Each document-written peer row therefore records its real document type (today every such row is stamped DRHP). A peer that came only from Chittorgarh, or that an admin added, is never removed by a document list.** | 2026-10-01 | §1.7 | a newer document's shorter peer list removes the dropped document peers and nothing else |
| OD-157 | *"Keep, mark retired (Rec.)"* -- 2026-10-01, chosen over deleting the records with the row (#1166 item 3; Spec basis: §2.10 child-table provenance and OD-128 cover writing a child row's source records but not a deleted row's; OD-32 keeps the record and drops the bytes; real cases unmeasured). **When a replacing source set deletes a child row (first case: a newer document's peer list removes a document peer it no longer names, OD-156; wording corrected 2026-10-01, the earlier example of a document deleting Chittorgarh-only peers contradicted OD-156), the deleted row's source records are kept and marked retired, with the date and the reason (which set replaced it). Every reader (admin editor provenance view, nightly audits, the walk) skips retired records, so nothing reads a deleted row as live.** | 2026-10-01 | §1.7, §2.10 | no live source record points at a deleted child row; a retired record names when and why its row was removed |
| OD-158 | *"Clear + ask rank 2 (Rec.)"* -- 2026-10-01, the stated-absence state of OD-153, asked after the first OD-153 build was withdrawn (Tier A review of #1412: the extractor reports a missed label and a refusal the same way, so the build cleared merely-missed values; Spec basis: OD-153, §6 rule 4, OD-62, OD-121, spec rule 10; real case as asked: German Green `inventoryTurnover` 23.14; CORRECTED the same day by F-219: the current reader MISSES that row (its label wraps across lines), it does not state absence, so German Green falls under the 'misses the label -> kept' row; no measured real case of a stated absence yet). **When a newer extractor version re-reads the SAME document and STATES that the document does not print a field an older read stored, the stored value is cleared with the reason "current reader: not printed" and the next rank is asked in the same pass, exactly as for a refusal (OD-153). The full answer-state table is in §6 under rule 4; a missed label, a low-confidence OCR page and an extractor failure never clear a stored value.** | 2026-10-01 | §6 | a stored value from an older reader survives only while the current reader also reads it, or misses / fails to read it |
| OD-159 | *"Accept SPEC CHANGE (Rec.)"* -- 2026-10-01, chosen over keeping OD-92 as written (#1298, PR #1425; Spec basis: OD-92 rule 1 "every other survivor column and every other provenance row keeps its current value", rule 2 "`--force-fields` ... accepts carried columns only", OD-92 "every automatic merge is reversible" and "the rows themselves", OD-86; the relaunch clear did not exist when OD-92 was written; real proof: 13 child tables restored exactly on ipodhan_test). **SPEC CHANGE to OD-92 rules 1 and 2: when the merge was an OD-86 relaunch merge, `--unmerge` also reverses the relaunch clear row by row: every survivor child row the clear deleted, inserted or changed (lists and their provenance, one-row child values, admin holds, the relaunch audit rows, field-plan and fetch state) goes back to its pre-merge state, captured inside the merge transaction. A captured row changed after the merge refuses the unmerge and is named; it may be forced with `--force-fields relaunch:<table>:<id>`. A deleted row that exists again, or a unique-key clash, refuses and cannot be forced (rule 3 unchanged).** | 2026-10-01 | §2.3.3.3 | after a relaunch merge and an unmerge, the survivor and every child row equal their pre-merge state, except updated_at |
| OD-160 | *"Keep (Rec.)"* -- 2026-10-01, chosen over (B) clear every persister hold-back like a refusal and (C) keep the reconciliation legs but clear a mis-shaped CIN (#1420, PR #1436; Spec basis: OD-153 "a validation rule REFUSES it"; §6 rule 4 "a refusal is either an OD-21 rule (`VALIDATION_RULE_FAILED:<rule>`) or the #1229 merged-record date rule"; §2.6 "a field that currently holds a value which passed its check is never blanked"; real cases: Kanohar fresh ₹60 cr wrong while total ₹1,055.74 cr right, Glass Wall fresh ₹260 cr wrong). **Only the reader's own REFUSED state and an OD-21 / #1229 rule refusal clear a stored value under OD-153. When the persister holds back a value the newer reader read cleanly (the fresh + OFS = total reconciliation fails and both legs are withheld; a CIN that is not 21 characters), the value the older reader stored is KEPT and the hold-back is recorded as its cause.** Settled by the spec in the same question, no new decision: a derived value (issue size from fresh + OFS) is kept when one of its inputs is refused (§2.6); a field absent from the newer output, or an output carrying no answer state, is kept ("returns no result", and "no code may clear a value on `passed: false` alone"); an OCR value that loses to a text value is not a refusal (the text value is the reader's answer). | 2026-10-01 | §6 | a persister hold-back, a derived total, a missing field and an OCR-vs-text pick never clear a stored value; only a reader refusal or an OD-21 / #1229 refusal does |
| OD-161 | *"Document wins if text (Rec.)"* -- 2026-10-02, chosen over keeping the stored website value and listing the difference (Spec basis: OD-73 "only a HIGHER-ranked source may change it"; OD-91(2) "credits a recorded document only when that value equals the column's current value ... otherwise the current choice stands"; OD-97; OD-61; S-05; §2.7; F-225). **SPEC CHANGE to OD-91(2) for a column a LOWER-ranked website owns. The DOC fetcher reads a document's answer from its own record (`document_field_receipts`), never from who owns the stored value. (a) Equal value: the document is credited, nothing is written, provenance is not re-stamped (OD-73 identical-value rule, OD-91(2) unchanged). (b) Different value, field where the document outranks the owning source: the document's value replaces the website's when the value is read from a text page (OD-97 mark TEXT) and passes the field's checks; an OCR-only or MIXED value never replaces it and the difference goes to the admin conflicts list (OD-61); every replacement is also listed for the admin. (c) Fields where the exchange outranks the document (E-1 timetable, S-05) and ADMIN values (§2.7) are unchanged.** OD-91(2)'s "otherwise the current choice stands" still governs document-versus-document records. Measured read-only on ipodhan_staging 2026-10-02: 4,769 plan rows / 77 IPOs refused as NO_DOCUMENT_PROVENANCE; for `ipos` fields 149 document records sit on a website-owned column (CHITTORGARH 113 / 43 IPOs, BSE 46 / 23, NSE 11 / 5, ADMIN 4, MONEYCONTROL 4), 139 equal and 10 different (e.g. ashutosh-fibre-ltd lot 2,400 vs NSE 1,200; runwal-enterprises-ltd band max 305 vs NSE 302; national-stock-exchange-of-india-ltd band 1.7 OCR vs CHITTORGARH 1,700, kept by (b)). Part of the document-yield plan (F-224, F-225, F-226); built and proven on staging before release (OD-146). | 2026-10-02 | §2.4, §2.5 | section 2.5 states the receipt-based DOC answer and the three cases; a unit test pins equal-credit, text-replaces, OCR-kept and exchange-first-unchanged |
| OD-162 | *"Yes, document answers (Rec.)"* -- 2026-10-02, chosen over keeping OD-91(4) (Spec basis: §1.2 row 21 `lead_managers` D, DOC > BSE > CG; row 114 `ipo_intermediaries.name` must reconcile with `ipos.lead_managers`; OD-91(4); OD-161; F-225). **SPEC CHANGE to OD-91(4) for `ipos.lead_managers` only: once the offer-document cover reader reads the book running lead managers from the document itself, that read is the document's answer for the field. It is recorded in `document_field_receipts` and used like any rank-1 answer; a different stored value follows OD-161. `ipos.offering_type` stays copied identity context with no record.** Measured read-only on ipodhan_staging 2026-10-02: 96 IPOs have no lead managers and no source; the rest come from CHITTORGARH 178, BSE 84, NSE 24, MONEYCONTROL 6, ADMIN 2, DRHP 1 (national-stock-exchange-of-india-ltd's are from BSE although its RHP prints them on page 2). | 2026-10-02 | §2.5, §1.2 | OD-91's row and section 2.5 state the lead_managers exception; a unit test pins that a cover-page BRLM read writes a receipt and a copied value does not |
| OD-163 | *"One answers-only round (Rec.)"* -- 2026-10-02, chosen over recording other sources' answers going forward only (Spec basis: OD-103 "No later round re-asks a settled field to collect witnesses (OD-65 unchanged)"; OD-65; OD-73; §9.3; owner 2026-10-02 "no source should be ignored"; F-226). **(a) Conforms to OD-103: every path that writes a stored value records the answers of the other sources Appendix A lists for that field (or the write goes through the walk), not only the field walk. (b) SPEC CHANGE to OD-103's no-re-ask clause: each IPO that already has stored values without those answers gets ONE answers-only round, which asks every listed source once and only records its answer (value, abstention or failure cause); it never changes a value on the page (OD-73), never reopens a settled field, and is never repeated for that IPO. Live, upcoming and closed IPOs run it in the normal data slots; LISTED IPOs run it through the 22:00 closed-IPO job inside its cap.** **Amended by OD-169 (2026-10-03): CLOSED and UPCOMING non-IPO offerings except OFS also run it through the 22:00 job.** Measured read-only on ipodhan_staging 2026-10-02: 20,008 of 20,532 stored values have no other-source answers (LISTED 15,174 / 304 IPOs, CLOSED 3,241 / 47, OPEN 1,552 / 12, UPCOMING 41 / 2); by writer SYSTEM 18,396 rows (516 with answers), FILING_PERSISTER 1,091 (8). | 2026-10-02 | §2.4, §6.1, §9.3 | section 2.4's OD-103 amendment names the write paths and the one answers-only round; a test pins that the round writes no page value and runs once per IPO |
| OD-164 | *"Approve, start (Rec.)"* -- 2026-10-02 (Spec basis: OD-73, OD-91, OD-103, OD-146, OD-161, OD-162, OD-163, §5.6, F-223..F-226; staging-is-the-release-gate R3). **The document-yield and every-source plan, stated as behaviour. (a) The field walk reads the document's answer for EVERY table the manifest ranks DOC for, not only `ipos` and `ipo_details`: each per-row plan row is mapped to its child row by row_key, a section the document states absent counts as that answer (the stated-absence list), each table's not-applicable list is honoured, and the re-offered rows are spent inside the existing per-cycle cap. (b) A deterministic cover reader exists for every ranked offer-document type (DRHP, RHP, PROSPECTUS; price band advert and corrigendum where they print the field), mainboard and SME layouts: registrar, book running lead managers, company website, compliance officer and contact; the company description stays out (§5.6 model case). (c) Objects of the offer are read under the real heading variants, in crore, with check F4. (d) A document that completed but delivered far fewer fields than its type gives is never silent: a check reports it by document identity; it is a check, not a new extraction status. (e) Every source Appendix A lists for a field is asked; a listed source/field pair with no mapping is either mapped after a real-page check or brought to the owner as a SPEC CHANGE, never dropped. (f) An OCR amount off by a power of ten against a text or exchange value is flagged, and an OCR identifier (CIN) never overwrites a text one. (g) One extractor version bump after (b) and (c), naming the document types it changes. (h) Order: the detection checks are built before the fixes; everything is proven on staging and nothing is deployed to production (OD-146).** Measured read-only on ipodhan_staging 2026-10-02: 28,760 child-table rank-1-DOC plan rows with 0 SUPPLIED; 0 of 77 IPOs with registrar, lead managers, website or objects read from a document; 20,008 of 20,532 stored values without other-source answers (F-224, F-225, F-226). | 2026-10-02 | §2.5.6, §2.4, §2.5, §7.1 | section 2.5.6 states (a)-(h) and names the five planned checks; items 37 to 45 in section 7.1 build them in dependency order |
| OD-165 | *"Add as item 46 (Rec.)"* -- 2026-10-02, chosen over a separate later plan (Spec basis: §5.6 groups C financials and D promoters "deterministic", "pdfplumber reads a column-aligned restated statement reliably"; §1.2 ranks them DOC first; OD-164; #1179; #545). **The document-yield plan also covers the offer-document TABLES that real layouts defeat: peer comparison, financial statements and ratios (incl. current ratio), promoters and WACA. Readers are fixed against real fixtures (the National Stock Exchange DRHP and RHP plus every document the `doc_yield_per_document` check names), the same answer states as OD-164(b), and the single re-read (item 45) waits for this item so stored documents are re-read once, not twice.** Measured: NSE's DRHP and RHP fail `issuer_ratio_yield` (#1179, 14 of 57 judged documents fail); VANS and Papadmalji RHPs gave 0 promoters and 0 peers (#545, `prospectus_promoters_peers_yield`). | 2026-10-02 | §2.5.6, §7.1 | §2.5.6 lists the tables; item 46 in §7.1 and the completion state |
| OD-166 | *"Keep it, flag for admin (Rec.)"* -- 2026-10-02, chosen over refusing the value as §1.2 row 46 was written (Spec basis: §1.2 row 46 `compliance_officer_email` "email form; domain matches the company website" (E4); OD-164(b); F-228). **SPEC CHANGE to row 46: a compliance officer email must be a valid email form and is refused otherwise; an email whose domain differs from the company website is KEPT and listed for the admin to look at, never refused.** Why: a company commonly owns several domains, so a mismatch is a hint, not proof of a wrong value. Measured: the National Stock Exchange RHP prints `nse_ipo@nse.co.in` with website `www.nseindia.com` (F-228); refusing would leave a correct email empty. | 2026-10-02 | §1.2 | row 46's check cell states the keep-and-list rule |
| OD-167 | *"Yes, after 3-IPO re-check (Rec.)"* -- 2026-10-02, chosen over showing the 20 first and keeping them ranked (Spec basis: §2.3.5 "Capability -- can this source serve this field at all? Who decides: reality, proven by fetching" and "a hand-authored rank naming an incapable source is the same defect as an auto-appended one"; OD-164(e); OD-152; Appendix A rows 70, 72, 116, 141, 173, 214-221; F-226, F-230). **SPEC CHANGE to Appendix A: of the 59 source/field pairs item 43 found unprinted on a source's IPO page, a pair is removed from that field's ranks (the source marked not capable, the next source moving up) only after it is re-checked on three IPOs (one mainboard, one SME, one closed) and still not printed; each removal is recorded with its page evidence; a pair found printed on re-check is mapped instead.** Settled without a removal: 12 exchange timetable-date pairs stay as OD-152 decided (deferred past release); 23 pairs the source serves on another page or feed are mapping work (exchange quote data for listing and current prices, rows 214-221; the Chittorgarh peer page, row 173; the exchanges' listed-securities ISIN; the exchange allocation circular, rows 70 and 72; BSE's one-letter status code; Chittorgarh RoNW for ROE); 4 pairs the spec records as observed stay ranked unless the re-check disproves them (promoters.name row 141, financial_statements.basis row 116, promoter holding pre/post). Owner's correction the same day: verify every recommendation against the spec before asking (my first recommendation, to keep incapable pairs ranked as 'not printed', contradicted §2.3.5). | 2026-10-02 | Appendix A, §2.3.5 | each removed pair's Appendix A row names OD-167 and its evidence |
| OD-168 | *Supervisor decision D2 (with the Tier A reviewer of PR #1491), reversible; owner to confirm* -- 2026-10-03 (Spec basis: OD-73 "only a HIGHER-ranked source may change it; an equal- or lower-ranked website that later differs is ignored for the page and recorded in the admin conflicts list"; OD-61; OD-137; #684; F-233). **SPEC CHANGE: financial_data: a value with no recorded source is kept against a non-rank-1 answer; a differing answer is recorded as a witness and listed for the admin.** A stored financial_data value with no `field_sources` row has an unknown owner (it may be the offer document's), so an answer from a source below the plan's rank-1 never replaces it; an equal answer confirms it (the answering source then owns it); a differing answer is listed in the admin conflicts list under the admin-only reason `UNTRACKED_STORED_VALUE_DIFFERS` (value1 = stored, value2 = the answer; the stored side's source is unknown, so both source columns name the answering source), and the pass's answers stay on the plan row (OD-137), because a value with no provenance row has no witness row to carry them (#684). Other child tables keep the existing untracked rule, and only financial_data's stored values are handed to the consolidator. The admin listing is written only when `ENABLE_CONFLICT_DETECTION=true` (feature-flags.ts, default off), as for every conflicts row. Measured read-only on ipodhan_staging 2026-10-02 (`docs/design/probes/f233-financial-data-fill-population.mjs`): 1,780 stored financial_data values in 94 IPOs have no field_sources row -- market_cap 94, net_worth 94, pre_ipo_eps 94, total_assets 94, promoter_holding_pre_issue 93, eps 92, pe_ratio 92, post_ipo_eps 92, profit_fy2024 92, reserves_and_surplus 92, ronw 92, ebitda_fy2024 91, total_income_fy2024 91, total_borrowing 90, promoter_holding_post_issue 89, roe 82, total_income_fy2023 80, profit_fy2023 79, ebitda_fy2023 78, debt_to_equity 77, revenue_fy2023 1, revenue_fy2024 1. Open: which plan state a pass ends in after such a keep (no existing state means "settled with a value of unknown owner"; today the provisional path ends NOT_AVAILABLE_YET and a rank-2-after-rank-1-failure path ends CHECK_FAILED). Either way the field is re-asked every data slot with no cap while it is kept: one extra ask per such field per slot, for as long as the stored value has no recorded source. The owner decides whether to settle it. | 2026-10-03 | §2.4, §9.3 | `scraper/tests/unit/services/walk-financial-data-writer.test.ts`; `walk-financial-data-writer-f233.integration.test.ts` |
| OD-169 | *Supervisor decision (with the Tier A reviewer of PR #1494), decided overnight under owner delegation, reversible; owner to confirm* -- 2026-10-03 (Spec basis: OD-163(b) "Live, upcoming and closed IPOs run it in the normal data slots; LISTED IPOs run it through the 22:00 closed-IPO job inside its cap"; OD-53 (the OFS rows are frozen, "the pull walk spends no document budget on them"); §1.11 (per-type exceptions, manifest `na` lists); issue #1493). **SPEC CHANGE to OD-163(b): CLOSED and UPCOMING non-IPO offerings (RIGHTS, NCD, TENDER, BUYBACK, INVITS, REITS; except OFS, frozen by OD-53) run the one answers-only round through the 22:00 closed-IPO job, after every walk pick and inside its cap, because the data slots walk `offering_type = 'IPO'` only. The job never walks an UPCOMING row (answers-only pick only), and the round never asks a field the manifest's §1.11 `na` list excludes for the offering type.** Why: the round calls every listed source live, so an OFS pick would make live exchange and Chittorgarh calls on frozen rows. Measured read-only on ipodhan_staging 2026-10-03 (`docs/design/probes/answers-round-population.out.json`, `answers-round-closed-selection.out.json`): 51 CLOSED/UPCOMING non-IPO rows with `answers_round_at` NULL (CLOSED RIGHTS 6, OFS 19, NCD 7, TENDER 16, BUYBACK 1, INVITS 1; UPCOMING NCD 1); with this rule 13 become answers-only picks (CLOSED RIGHTS 6, NCD 6; UPCOMING NCD 1), 23 are already walk picks that run the round after their walk, and 15 OFS stay out. **Stated cost:** the walk backlog (331 picks at the current version) sorts first, so at the cap of 10 a night these picks wait about 33 nights. **Known gap (follow-up):** an UPCOMING row stamped by this round gets no answers for values stored after the stamp, because OD-163(a)'s after-round coverage runs at the IPO's next walk and this job never walks an UPCOMING row. | 2026-10-03 | OD-163, OD-53, §1.11, §6.1 | `scraper/tests/unit/scheduler/closed-ipo-job.test.ts`; `closed-ipo-answers-round-selection.integration.test.ts` (an OFS row is never selected); PR #1494 |
| OD-170 | *Supervisor decision (with the Tier A reviewer of PR #1497), decided overnight under owner delegation, reversible; owner to confirm* -- 2026-10-03 (Spec basis: OD-34, OD-35 (identity: exchange identifiers first, never a guess); OD-59 (identifiers match exactly); OD-85 (the ACTIVE `NSE_ISSUE` source key); F-236; F-237). **An NSE `/api/ipo-detail` reply for an SME issue prints no company name (`dataList[0].title` is null, `companyName` is the symbol), so the name half of the walk's identity check can never hold. Such a reply proves identity ONLY when (a) the IPO's key series is SME AND the reply has exactly that no-name shape (a reply carrying any other name is still refused), (b) the symbol asked is the IPO's ACTIVE `NSE_ISSUE` key, and (c) the open AND close dates NSE states -- the "Revised/Extended Issue Period" row when printed, else "Issue Period" -- equal the stored `ipos.open_date` and `close_date`, both present. Anything else is CHECK_FAILED "detail identity unproven". The ipo-detail open/close date fields read the same row, so identity and supplied dates never disagree.** Side effect, fails closed: a relaunched SME issue with new dates (OD-83) reads CHECK_FAILED until the board path updates the stored dates. Mainboard replies keep the symbol AND company-name check (PR #1488). | 2026-10-03 | OD-34, OD-35, OD-59, OD-83, OD-85, §1.2, F-236, F-237 | `scraper/tests/unit/services/field-plan-walk-nse-detail-mappings.test.ts` (SME identity accepted/refused, Revised period read for dates and identity); PR #1497 |
| OD-171 | *Supervisor decision (with the Tier A reviewer of the #1498 PR), decided overnight under owner delegation, reversible; owner to confirm* -- 2026-10-03 (Spec basis: OD-81 event (2) "a new document for it was first seen after the last attempt"; OD-82 (rankings = rank lists, capable flags and the DOC document type -- a re-read is none of these); OD-56/OD-65 (a SETTLED field is never re-read within a stage; CHECK_FAILED and NOT_AVAILABLE_YET are not settled); OD-66; OD-161 (the DOC answer is the document's own record); §2 "never on a backoff timer"; §2.5.1; F-239, F-240). **SPEC CHANGE (OD-82 does not cover it; OD-81 event (2) names a new document, not a new read of an existing one): a READ or RE-READ of a document, after a plan row's last attempt, is an event for that row when the document is of the type the DOC rank reads for the field (the manifest document type's family) and its record (`document_field_receipts`) holds a non-empty value for the field. The time is the document's `documents.extracted_at`, which every completed read and re-read stamps; the record's `created_at` is not used (an upsert keeps it, and scripts/lib/doc-yield-checks.mjs reads it as the first record ever written), so a re-read that CHANGES the value and one that does not both count. A DOC-ranked row in PENDING, NOT_AVAILABLE_YET or CHECK_FAILED is then offered once at the next walk of its IPO, whatever its attempts count, gap stamp or slot, after the IPO's ordinary due rows and inside the existing walk budget (no budget or timer is added); the DOC rank answers from the record (OD-161, no network). The attempt stamps `last_attempt_at` -- also when the write is dropped or the record fails -- so one re-read offers the row at most once. SUPPLIED and terminal rows are never re-opened this way (OD-56, OD-65; supersession stays OD-91). A record that matches no plan row exactly (table, row_key, field) re-opens nothing; a field the manifest gives no document type re-opens nothing. An admin-held row keeps its held-read rule (§2.4). Decided for review MAJOR 2 of #1501 (supervisor, under owner delegation, reversible).** Measured read-only on ipodhan_staging 2026-10-03: 232 DOC rank-1 rows on 52 IPOs held a record newer than their last attempt and no claim leg offered them (77 at the CHECK_FAILED attempts cap, 123 gap-stamped with an unchanged key, 31 LISTED outside the live window, 1 held), e.g. nityas-gems-and-jewellery-ltd price_range_min at 16 attempts with a 2026-10-03 record of 70 and ipos.objectives NULL beside an RHP record. Not covered here: 78 rows on LISTED IPOs outside the live window are re-asked only when the closed-IPO job re-picks the IPO (OD-81), and an empty column with no provenance row was unanswered by the DOC fetcher (F-240, fixed under OD-161). **Amended 2026-10-03 (SPEC CHANGE, decided under owner delegation, reversible; owner to confirm): a change to the DOC fetcher's answer logic (`DOC_FETCHER_LOGIC_SINCE`, scraper/src/services/extractor-version-floors.ts) counts like a re-read. A row as above whose last attempt is BEFORE that moment is offered once when the same document's record for the field is non-empty and was read by an extractor version at or above the document type's re-read floor (the floor the DOC fetcher judges a record current by; version from `document_fetch_state`); no recorded version or no floor re-opens nothing. Same order, budget and stamping as above, so the attempt moves `last_attempt_at` past the moment and the row is offered at most once. A future change to the DOC fetcher's answer logic moves the moment in the same change. Why: rows the older fetcher answered CHECK_FAILED from a record it could not use (F-240) had no re-read after their last attempt, so nothing asked them again; measured read-only on ipodhan_staging 2026-10-03 with the moment at 2026-10-03T08:00Z (13:30 IST, the window that first served #1504): 24 more rows on 9 IPOs, all CHECK_FAILED (ipos.cin 9, ipos.objectives 5, compliance officer email 4 / phone 3, lead_managers 2, registrar 1), including nityas-gems-and-jewellery-ltd ipos.objectives.** | 2026-10-03 | §2.5.1 | §2.5.1 lists trigger 8; scraper/tests/integration/field-plan-walk-receipt-reopen-1498.integration.test.ts pins re-open past the cap and the gap stamp, no second offer for the same record, and no re-open for an older record, a SUPPLIED row or a row with no DOC rank; scraper/tests/integration/field-plan-walk-fetcher-change-reask.integration.test.ts pins the fetcher-change re-ask (once, not after the moment, not below the floor or with no version, live tier first) |
| OD-172 | *"Approve as planned (Recommended)"*, *"Keep, unused (Recommended)"*, *"Override: ship GMP removal"* -- 2026-12-06, owner, three answers to one brief (Spec basis: §2.1 GMP job row, rows 164–166, OD-28, OD-57(d), OD-100, OD-105, OD-125 (a SEBI-driven retirement precedent), OD-146; F-247). **IPODhan publishes no grey market premium (GMP), following SEBI's advisory PR No. 76/2026 of 23 Nov 2026 (F-247). No public page, component, API response, page title, description, keyword, share text or export carries a GMP figure, a GMP-derived number or a GMP-based reason; the IPO score and the recommendation engine take no GMP input. The two public GMP API routes (`/api/gmp/history/[ipoId]`, `/api/ipos/[slug]/gmp/latest`) answer 410 Gone; the admin GMP route and screens are removed, and the generic admin editor neither shows nor accepts the historical GMP columns (corrected 2026-12-06: the spec first said three public routes; the third was the admin route). The GMP job of §2.1 and the INVESTORGAIN_GMP source stop: nothing writes `gmp_records` any more. Existing GMP data (the `gmp_records` rows and the historical GMP columns on `ipos`) is KEPT, unread, with no migration; dropping it is a separate gated decision. One explainer page says why the site shows no GMP and points readers to the exchanges' official subscription figures. Release: this removal may go to production once proven on staging, ahead of the rest of the work; OD-146's one-release rule otherwise stands. How the scores lose their GMP input (2026-12-06; the owner's answers did not say, so this is best practice, not an owner decision): the star ratings drop their GMP factor and normalize over the factors that remain; the 0–10 score keeps its 2-point market-performance component, now listing gains alone, so an IPO that has not listed scores 0 on it; a reader's saved sort preference of GMP falls back to score. Values already stored while GMP was an input are retired with it (2026-12-06, best practice, review of #1524): every web read of `ipos` selects all columns except the three historical GMP columns, so no page or API carries them; a stored 0–10 score from any algorithm version other than `realtime-v2.0` is ignored and recomputed; stored star ratings are recomputed for every status by `calculate-ratings --gmp-repair` (dry run unless `--apply`), and an admin-overridden rating that still cites GMP is listed for the admin, not changed. Supersedes OD-28's GMP half, OD-100's GMP-job ownership of `gmp_records`, and OD-57(d) for GMP.** | 2026-12-06 | §2.1, §1 rows 164–166 | `scripts/ci/check-no-public-gmp.mjs` passes in CI (no GMP in public pages, components, public API routes or SEO metadata) and the live check `no_public_gmp` in `scripts/audit-prod.mjs` reads clean against staging, then prod |
| OD-173 | *"Small GMP hotfix on prod line (Recommended)"* -- 2026-12-07, owner (Spec basis: OD-172 "may go to production once proven on staging, ahead of the rest of the work"; OD-146; `.claude/rules/branching-model.md` hotfix route). **OD-172 reaches production as a GMP-only hotfix built on the production line (`release/prod-2026-12-07-next-patch`, serving daaca098), not as a release cut from `main`.** Measured 2026-12-07: moving #1524 onto that line gives 83 merge conflicts, and a cut from `main` would ship every unfinished item (OD-146). The hotfix removes GMP from every public page and API response and makes both public GMP API routes answer 410, at the data boundary and in page copy. It carries no schema change, no data write and no other fix; admin and scraper are untouched. Proof order: the same build is deployed to the staging slot first and the `no_public_gmp` check reads clean there, then production takes it on the owner's word on the pre-deploy brief, then the check reads clean on production. Staging returns to `main` at its next deploy. The hotfix is never merged into `main`, which already holds the full OD-172 change (#1524). Baseline read on production 2026-12-07 (read-only): 12 of 19 surfaces carry GMP, `/api/gmp/history/1` answers 500 and `/api/ipos/<slug>/gmp/latest` answers 200. Whether production stores star ratings that need the `--gmp-repair` step is not measured: the production release predates #1530, so the repair workflow (`rating-repair.yml`) refuses it. Staging stores 0 ratings (run 47782612182). The hotfix's public rating carries no GMP factor either way. **Shipped 2026-12-07 (19:16 IST):** hotfix ea16ccca (PR #1535, merged into the release branch as 63defb7d) proved on staging (run 47832767259: 0 of 19 surfaces carry GMP, both routes 410), then deployed to production (run 47834125298, served sha ea16ccca); production read after the flip: 0 of 19 surfaces, both routes 410. Reaching staging needed two release-line deploy fixes, carried in the same hotfix: the seven exact `left_loners` numeric(18,2) widenings registered as known drift, and the deploy's drift assert honouring that registry (backport of #464). | 2026-12-07 | OD-172, OD-146 | `no_public_gmp` (`scripts/audit-prod.mjs`) clean on the hotfix build on staging, then on production |
| OD-174 | *"Yes, amend for this release"* -- 2026-12-12, owner, on a decision card asking "Amend OD-146 so one release of main can go to prod before 15 Dec?" (Spec basis: OD-146, OD-173, `.claude/rules/staging-is-the-release-gate.md` R0 and R1; the spec is silent on a second ahead-of-the-rest release). **SPEC CHANGE (class 3), one release only: OD-146's "deploy production ONCE, only after everything works on staging, with everything together" is amended so that a single production release may be cut from `main` (frozen as `release/prod-<date>`) while items of `pull-model-completion-state.md` are still PARTIAL.** Reason (measured 2026-12-12): production serves ea16ccca, main as of f0c66b6b (2026-09-07) plus six web-only hotfix commits, 937 commits behind `main`; the missing Chittorgarh-first IPO discovery (#354) is why 8 of 9 IPOs on Chittorgarh's live lists were absent from production, and five of them open 15 to 18 Dec 2026. Everything else in OD-146 stands: the release is proven on staging first (checklist in `/mnt/project-files/release/prod-release-plan-2026-12-12.md`), runs in a 21:00-23:30 IST window, is deployed only on the owner's word on the pre-deploy brief, and does not make production a standing target: after it, OD-146 applies again unchanged and the remaining PARTIAL items still ship together. | 2026-12-12 | OD-146 | the 15 Dec openings exist on production with the right dates; `audit:data`, `audit:substance` and `no_public_gmp` clean on production after the flip |
| OD-175 | *Supervisor decision, reversible; OWNER TO CONFIRM (Abhay asked on 2026-12-12 to fix the Svatantra Microfin open date and deploy the same day)* -- 2026-12-12 (Spec basis: E-1 §1.2.1 and row 5 `open_date` NSE, BSE, website; OD-73 "only a HIGHER-ranked source may change a settled field"; W-160 date-order escape, which let only an exchange correct a held date set that breaks the order. SPEC CHANGE, narrow: **a held open/close pair that is impossible on its face (open not before close) may be replaced by a full, strictly ordered open/close/listing triple that CHITTORGARH itself stated in the same payload, on a live IPO (UPCOMING, OPEN), when neither date is held by NSE, BSE or ADMIN.** Why: NSE and BSE list an IPO only days before it opens, so nothing could ever correct the pair before then. The exchange-consensus escape and the Kanohar shape (held pair ordered, out of order only against listing) stay exchange-only. Real case: Svatantra Microfin on staging, stored open 2027-03-19 and close 2026-12-18 while Chittorgarh report 82 states 2026-12-16 to 2026-12-18 and listing 2026-12-23. The WRITER of 2027-03-19 is not proven (no provenance read was possible); the fix covers the class whoever wrote it. | 2026-12-12 | §1.2.1, §2.7 | scraper/tests/unit/services/data-consolidation-hold-escape.test.ts ("Svatantra" cases) |
| OD-176 | *"So fix everything, test everything, and we will deploy it today itself."* -- 2026-12-12, owner, on the Chittorgarh comparison (Spec basis: §2.1 job table "Live-figures job" and the note after it, "The exchanges publish the closing day's final subscription after 17:00"; OD-28 live window; OD-56 "closed (allotment basis, final subscription)" is read once at the closed stage; OD-19 "subscription-related work can run every hour or even thirty minutes"; the snapshot guard T-299 never reduces a figure unless consolidated and share-count-backed). **The final subscription figure is read once after bidding ends.** Measured 2026-12-12: Encube Ethicals (closed 7 Dec) stored 81.75x, exchange and Chittorgarh 85.96x; TMC 3.32 vs 3.50; Travelstack 0.95 vs 0.96; the live job reads OPEN IPOs only, and the status flips to CLOSED at the next IST midnight, so no job ever read the final figure. On a live wake outside 10:00-18:30 IST, a MAINBOARD IPO (offering type IPO, with an exchange symbol; SME is skipped, unproven) whose close date is today (after 18:30 IST) or within the last two IST days is read from NSE `/api/ipo-active-category` (whole market) and written through `createSubscriptionSnapshot`. The close-day evening read is written so readers have the figure that night but is not final; a read on a LATER IST day marks the IPO done in Redis and it is never read again. No answer is retried on later wakes, at most 1 attempt per 55 minutes and 6 in all, then it is left alone and the live job exits non-zero naming the IPO. An admin-locked or field-protected subscription is never written and is not retried. A figure equal to the stored one writes no new row. **Amended 2026-12-23 (D54, the figure freezes at the exchange's final one):** the pass also reads NSE for an NSE SME and BSE for a BSE-only IPO; until those closed-issue answers are proven, a zero, lower or untimed one is not stored and never fails the live job. **Amended 2026-12-24 (coordinator as owner, row E-final-subscription-early; SPEC CHANGE, class 3).** Quoted: *"The close-day evening read is written so readers have the figure that night but is not final; a read on a LATER IST day marks the IPO done"* and *"A figure equal to the stored one writes no new row."* Measured on production 24 Dec: readings from before the close were kept and labelled final (Cloud Interiors 2.35x against 21.14x, Vishwas 3.42x against 9.65x). **New rule:** the exchange sends no final mark, so a figure is final only when two readings taken after bidding closed (17:00 IST on the close day) agree, the second on a later IST day; a newly written figure is never marked done by the read that wrote it; an equal total whose stored reading is from before the close is written again; an answer the exchange times before the close is not stored by this pass; only readings of the same book are compared. While the figure is not final, or has no share counts, the IPO is asked again for 30 days after close (those late reads never fail the live job). The IPO page says "Final" only for a snapshot recorded as confirmed (or written from Chittorgarh's final table); a single after-close reading is shown as not yet confirmed. **Repair of figures read before the close (coordinator as owner, 24 Dec 09:22 IST):** the exchange is asked again whatever the age and wins; where it gives no usable answer, the whole snapshot comes from Chittorgarh's subscription report (total and every category from one source, market maker left out for SME), shown with its source and "as on" time. This amends OD-268 (4) for these rows only: an exchange reading proven to be from before the close may be followed by a Chittorgarh figure. Tool: `repair-final-subscription-early`, dry run first; apply needs the coordinator's yes on the list. | 2026-12-12 | §2.1 | the job table has a "Final-subscription pass" row, and `scraper/tests/unit/final-subscription-pass.test.ts` proves the Encube case, the two-stage once-only rule, the window edges, the attempt spacing and cap and the protection check; behind `ENABLE_FINAL_SUBSCRIPTION_PASS` (default off; the owner sets it per slot); SME IPOs are skipped until NSE's answer for a closed SME symbol is proven **Amended again 2026-12-24 10:00 IST (coordinator):** an after-close reading is also confirmed when Chittorgarh's final total agrees with it on the same definition (printed totals match, or for SME match once the market maker's shares are taken out), or when the shares bid are identical on a different shares-offered count (10:13 IST; the stored figure stays). An unconfirmed reading of a listed issue reads 'Last reading' with date and time. The repair also replaces a close-day reading taken before 19:00 IST whose bids are below Chittorgarh's, and a one-exchange total of a two-exchange issue. **Amended 2026-12-31 (coordinator as owner, row E-final-pass-gaps-30dec; SPEC CHANGE, class 3).** Quoted: *"an after-close reading is also confirmed when Chittorgarh's final total agrees with it"*. Measured on production 30-31 Dec (Oswal Cables, Transline Technologies): Chittorgarh's 17:54 table confirmed the 18:03 reading, and NSE's later answer differed. **New rule:** Chittorgarh's total confirms only a reading the exchange itself timed at 19:00 IST on the close day or later; a reading with no exchange time is not confirmed this way. An earlier reading stays not yet confirmed until the exchange repeats it on a later day. A mark written for a new reading carries nothing of an earlier reading's mark. A figure only Chittorgarh supplied (no exchange reading) follows the same rule: the page says it is final only when Chittorgarh's own table is timed 19:00 IST or later on the close day, or on a later day; otherwise it reads as not yet confirmed (after listing, the last reading). **D297 (31 Dec 2026):** the live window now ends with the 19:30 scan, so on the close day this pass starts after it, not after 18:30. |
| OD-177 | *"You have to do everything yourself. Okay, so you have all my approvals"* -- 2026-12-12, owner, on the data-fix plan (Spec basis: OD-34 as amended by OD-89, CIN is the first identity step; item 44 identity binding, which already refuses a SEBI or company-page document on a CIN mismatch; OD-30, a document outranks every aggregator, so a wrong document overwrites good values). **A document that prints another IPO's CIN is refused whole, whichever source supplied it.** Measured 2026-12-13 on staging (provenance-readings run 49023553217): Kanohar Electricals (CIN U31909UP1972PLC003635, band 601-632, lot 23) stored band 172-182 and lot 82 from `PRICE_BAND_AD-acd5ae37.pdf`, which BSE's Kanohar record linked (`.../8888888/PreAnchor/Price_Band_20260903192213.zip`) and whose bytes equal NSE's RATIOS_GLASSWALL.zip, a Glass Wall Systems (India) advertisement (CIN U74999MH2010PLC207187). Both opened 2026-09-08. Item 44 checks the SEBI and company rungs only; an exchange-linked document was never checked. Answer states for the printed CIN: (1) equals this IPO's stored CIN: read; (2) no CIN printed, or not 21 characters: read (no evidence); (3) differs from the stored CIN (or none is stored) and no other IPO row holds it (private-to-public conversion, OCR misread): read; (4) another IPO row of a different company holds it and that IPO opens within 30 days of this one: refused whole, nothing written, no receipt, error logged with both names; (5) another row holds it but it is the same company (an earlier issue, a duplicate row), or it opens more than 30 days apart, or either open date is unknown (the first CIN on a page can be a registrar's or lead manager's, and some of them have had an IPO): read; (6) the CIN lookup fails: the read fails and is retried, nothing written. The paired advertisement-and-RHP agreement check (W-45) ignores a refused document, so it cannot fail this IPO's own pair | 2026-12-13 | §2.3 | `scraper/src/services/document-other-ipo-guard.ts`, called in `persistFilingExtraction` before the first write; failure class `document-of-another-ipo-read-onto-this-ipo`; not covered: a wrong document that prints no CIN or whose owner has no CIN stored (the reference comparison is the detection); rows already written from such a document need a repair (separate change) |
| OD-178 | *"while we are fixing or testing this issue, we should not adhere to these strict times of staging runs ... whenever we have our work complete, we should move to the staging ... Instead of wasting time for waiting for the staging time."* -- 2026-12-13, owner (Spec basis: section 2.1 job slots, OD-19 three data-job slots a day, OD-27 one lock per job; none of them covers a wake asked for by hand). **A staging wake may be started on demand; production keeps its slots.** The manual workflow `scraper-run-now.yml` runs the same wake command cron runs, on the staging slot only, with `SCRAPER_ON_DEMAND=1`. The scraper then clears that job's own "last ran" stamps before its gates read them (`scraper/src/scheduler/on-demand-wake.ts`), so the job's slot gates open for that one cycle; the cycle stamps them again and the scheduled cadence carries on. Per-row gates open for that one cycle too (decided 2026-12-13 under the owner's standing word of 2026-12-12, *"if you have any questions, go with your recommendation"*; staging only): a document or plan row already tried in the current slot is tried once more, measured against the moment the on-demand run started, so a row this run has already tried is not tried twice; and the weekend / holiday rule for closed and listed IPOs does not apply to it. Still NOT opened: OD-56 (a LISTED IPO's open document row is attempted once per stage), the attempt caps, a gap row under an unchanged key, and "an unchanged document is not re-read". **Answer states:** (1) asked for on staging: stamps cleared, the job runs now; (2) a cycle of that job already runs: the wake logs `wake-skipped` and nothing starts (OD-27 unchanged, never queued, never killed); (3) asked for on any other slot: refused, the wake runs as a scheduled one; (4) the stamps cannot be cleared (Redis down): the wake runs as a scheduled one; (5) a job with no slot stamp (live, price, opening): runs as it does on every wake. The 2-hour ceiling (OD-55) and "never re-read a document because time passed" (section 2.1: an unchanged document is still not re-read; only the slot gate opens) are unchanged. | 2026-12-13 | §2.1 | Found while building: the closed job reads its stamp under `catch-up-cadence:` but writes it under `scheduler:last-run:`, so it is due on every closed wake (twice a night); open defect. |
| OD-179 | *"you should not fix anything specific to IPO. The implementation that you do should be applicable to all of them"* -- 2026-12-13, owner; decided under his standing word of 2026-12-12 (*"if you have any questions, go with your recommendation"*). (Spec basis: section 6.1 the closed-IPO job is "exactly the pull walk" for closed and listed IPOs; OD-78 and OD-81 list the events that re-pick an IPO; OD-56 once per stage change; none names a plan row reopened from outside the job.) **OD-81 gains event (4): a plan row of the IPO was reopened after the job's last attempt and has not been asked since.** Reopened means state PENDING with a `next_due_at` (a generated row has none; a repair, a supersession or an override writes one) later than `closed_ipo_resourcing.last_attempt_at`, with no attempt on the row since that moment. It applies whatever the last outcome was (DONE too), to CLOSED and LISTED alike, inside the same nightly cap and after never-walked IPOs. No timer: once the job attempts the IPO its record is later than the reopen, so one reopen gives one pick. Why: the data job walks only IPOs its document cycle selects, and a closed or listed IPO whose documents are all read is never selected, so a field reopened on it was never asked again. **Answer states:** (1) reopened and not asked since: picked once; (2) reopened before the last attempt: not picked (the job already saw it); (3) asked since the reopen by any walk: not picked; (4) the row settles or leaves PENDING: not picked; (5) the IPO was never walked: picked first on the existing rule. | 2026-12-13 | §6.1 | Found on staging 2026-12-13: the foreign-document repair (OD-177) reopened 9 fields on Kanohar Electricals (LISTED) and two data runs, one of them on demand, left them unasked. Kanohar is the test case; the rule serves every closed or listed IPO and every reopener. Code: `scraper/src/scheduler/closed-ipo-job.ts` (both copies of the selection). Not built yet: a nightly check for a PENDING plan row with a due time older than two nights on a closed or listed IPO. |
| OD-180 | *"Okay, go ahead with your recommendation."* (owner, 2026-12-13 09:59 IST, on a three-option question: (A) yes until the IPO lists, recommended, (B) keep OD-75, (C) yes always; Spec basis: OD-65, OD-73 "only a HIGHER-ranked source may change it", OD-75 "when a website changes a value IT set earlier, the page keeps the old value", chosen on "zero cases in 30 days"; manifest ranks for `ipos.issue_size` are DOC then CHITTORGARH). **Amends OD-75 for three money totals only: until an IPO lists (status UPCOMING, OPEN or CLOSED), CHITTORGARH may replace ITS OWN earlier value of `issue_size`, `fresh_issue` and `ofs_issue` with a newer read. From LISTED on the value is frozen and OD-75 stands. Every other field, every other source and every other status keep OD-75 unchanged; rank still decides between different sources, so this never replaces an ADMIN or document value.** Why: a website states a draft total early and the final total once the band is set. Measured 2026-12-13 on staging over 400 days: 51 of 385 issue sizes differ from the reference; sampled rows are a source's early figure its own final figure could not replace (steamhouse-india-ltd: "consolidator kept CHITTORGARH value 4250000000.00 over CHITTORGARH 4140000000"; swara-baby-products-ltd Rs 799.88 cr stored 2026-11-27 against Rs 631.71 cr; admach-systems-ltd and ksh-international-ltd stored 2026-07-01). **Answer states:** same source, newer read, status UPCOMING/OPEN/CLOSED, different value: replaced, provenance row updated with the previous value. Read not newer than the stored row: kept. Status LISTED, WITHDRAWN, any other or unknown: kept, OD-75 row recorded (fail closed). Source null, zero or empty: abstained (OD-60), kept. Source failed or timed out: nothing written. Stored value from ADMIN, a document or a higher-ranked source: kept (OD-73). **Rows already LISTED when this lands are not changed by this rule; they need one catch-up pass by the scan-all reference reconcile tool, with counts before and after (not built in this change).** **Built so far: `issue_size`, and (16 Dec 2026) `fresh_issue` and `ofs_issue`: the report-82 fill (`chittorgarh-fresh-ofs-fill.ts`, decision `fresh-ofs-refresh-decision.ts`) replaces the pair only when both legs are its own earlier write, as one pair, with the previous value on the provenance row of each changed leg; LISTED/other status keeps the value and records the OD-75 INFO row; a zero report leg that differs from the stored leg abstains. A live read carries no read time and counts as the newest read.** | 2026-12-13 | §3.2 | `scraper/tests/unit/services/website-self-correction-od180.test.ts` runs each answer state on the real `consolidateIPOData`; the 400-day reference comparison counts issue-size differences |
| OD-181 | *"Okay, go ahead with your recommendation."* (owner, 2026-12-13 09:59 IST, the OD-180 answer, which names this pass: "they need one catch-up pass by the scan-all reference reconcile tool"), and *"you should not fix anything specific to IPO"* (owner, 2026-12-13); the ADMIN-rank part is decided under his standing word of 2026-12-12 (*"if you have any questions, go with your recommendation"*). (Spec basis: OD-74 one-time repair by a re-runnable, dry-run-first tool; OD-73 only a higher-ranked source may change a settled value; OD-131 a repair never relabels an ADMIN provenance row; OD-180 frozen from LISTED; OD-85 the Chittorgarh page id is the identity.) **One catch-up of `ipos.issue_size` for every CLOSED or LISTED IPO, from the total Chittorgarh's IPO list (report 82, column "Total Issue Amount (Incl.Firm reservations)") states for the row's own page id. Each IPO is written at most once by this pass and is frozen after it (OD-180). The value is written with CHITTORGARH provenance, never at ADMIN rank.** **Answer states, by who owns the stored value:** CHITTORGARH: replaced. BSE, NSE or any other source: kept (owner, 2026-12-13 10:40 IST: *"the source should be a credible source ... either BSE, NSE or the IPO own documents, not any other website, not even Chittorgarh"*; so this pass corrects Chittorgarh's own figures only and never overrules another source). Confirmed by the owner 2026-12-13 10:42 IST on a decision card, *"Allow Chittorgarh's final figure to replace Chittorgarh's own earlier figure?"*: chose *"Yes, only over its own figures"*. ADMIN whose provenance note starts `repair: chittorgarh-detail` (the T-452 repair tool filed Chittorgarh's whole-crore figure at ADMIN rank): replaced and relabelled CHITTORGARH, the one exception to OD-131, because no admin typed it. Any other ADMIN value, including a T-452 value an admin has saved since (its provenance carries the admin write's `method` or `adminKeys`): kept. A field an admin holds or a locked IPO: kept, and shown as kept in the dry run.  A document value (DRHP label): kept and counted as a document-backed difference. A value with no provenance row: kept for review. **By what the list says:** no row or no total for the page id, total blank or zero, list read failed or empty: nothing written. Two list rows for one page id with different totals: nothing written. Equal within Rs 0.005 cr: nothing written, provenance not re-stamped. Row has no chittorgarh.com page id: nothing written (a name is never used as identity). Two stored rows carry the same page id: neither written. Stated total more than 10 times, or less than a tenth of, the stored value: nothing written, left for review (a misprint would be frozen). Row or its provenance changed between the read and the write: skipped. Scope: offering type IPO, not hidden. Nothing stored: nothing written (a blank is filled by the normal walk, not by this pass). Already written by this pass: nothing written. Why: 51 of 385 issue sizes on staging differ from the reference over 400 days; the sampled rows are a Chittorgarh early figure (steamhouse-india-ltd Rs 425 cr stored, Rs 414 cr stated) or a T-452 whole-crore figure at ADMIN rank that blocks the precise one (shanti-inorganics-ltd Rs 47.00 cr stored, Rs 47.24 cr stated), and no job reads Chittorgarh for a closed or listed IPO. Staging first; production only with the release. | 2026-12-13 | §3.2, §5.2 | `scraper/scripts/repair-issue-size-from-report82.ts` (dry run by default) with `scraper/scripts/lib/issue-size-report82-catch-up.ts`; `scraper/tests/unit/scripts/issue-size-report82-catch-up.test.ts` runs each answer state and `scraper/tests/integration/repair-issue-size-report82.integration.test.ts` runs the real tool on Postgres (dry run, apply, second apply); the dry run prints one verdict per differing row and a count per verdict; the 400-day reference comparison counts issue-size differences before and after |
| OD-182 | *"you should not fix anything specific to IPO. The implementation that you do should be applicable to all of them"* (owner, 2026-12-13), decided under his standing word of 2026-12-12 (*"if you have any questions, go with your recommendation"*). (Spec basis: OD-85 the Chittorgarh page id is the offering-level identity and lives in `ipo_source_keys`; OD-34 a name is the last identity step and a name-only bind is never trusted alone; OD-35 one row is one offering, told apart by its open date; §2.3.1 a page link is never built from a slug; OD-181 a row with no page id is passed by.) **A stored IPO row that holds no Chittorgarh page link gets one from Chittorgarh's IPO list (report 82) only when two facts agree: the folded company name and the open date both match exactly one list row. The link is the list row's own href (never built from a slug); the CG_PAGE_ID key is bound in the same transaction (bound via NAME). The pass writes no field value.** **Answer states:** name and open date match one list page that no other row holds: linked. No list row folds to the name: nothing written. Stored row has no open date, or the list row has none: nothing written. Name matches but the open dates differ, even by one day: nothing written (amended by OD-185: a whole window stored exactly one day early agrees) (the open date is first corrected from a credible source, then the next run links). Two list pages with the same name and open date: nothing written. Two unlinked stored rows reach one page: neither linked, and a held, locked, ended, hidden or non-IPO twin counts as the second row. The page is already another row's link or bound key (hidden and non-IPO rows included): nothing written. The row already carries a Chittorgarh page key in any state (disputed, superseded, released): nothing written, left for review. The row holds a link that is not a Chittorgarh IPO page: kept. Two list rows for one page disagree on the open date: nothing written. Link held by an admin or IPO locked: kept. Offering ended (WITHDRAWN, DELISTED, LAPSED): skipped. List read failed or empty: nothing written. Row's link, open date, status or visibility changed between read and write: skipped. Scope: offering type IPO, not hidden, every status that has not ended. Why: measured on staging 2026-12-13, 56 CLOSED or LISTED IPOs hold no link because the link is written only while an IPO is UPCOMING or OPEN and seen by the list scraper; 27 of the 29 remaining issue-size differences are these rows. Measured against the live list the same day: 36 match on name and open date, 7 match on name with a different open date (6 by one day, Stanbik Agro by nine), 13 have no list row by name. | 2026-12-13 | §2.3.1, §2.3.3.2 | `scraper/scripts/link-chittorgarh-page-from-report82.ts` (dry run by default) with `scraper/scripts/lib/chittorgarh-page-link-plan.ts`; `scraper/tests/unit/scripts/chittorgarh-page-link-plan.test.ts` runs each answer state and `scraper/tests/integration/link-chittorgarh-page-report82.integration.test.ts` runs the real tool on Postgres (dry run, apply, second apply); the dry run prints one verdict per unlinked row and a count per verdict |
| OD-183 | *"Your ultimate goal is to fix these issues. Let me know if there is any existing issue or existing rule which is blocking you from doing it. You can take my approval and you can bypass that rule or change that rule after my approval."* (owner, 2026-12-13 10:38 IST) and, on the same question for issue size, *"Yes, only over its own figures"* (owner, 2026-12-13 10:42 IST); decided under his standing word of 2026-12-12 (*"if you have any questions, go with your recommendation"*). (Spec basis: OD-73 and OD-75, a website may not move a date it set and only NSE and BSE refresh their own dates; W-117, the exchanges own the bidding window while it can move; OD-181, the same catch-up for issue size; OD-85 the Chittorgarh page id is the identity; owner 2026-12-13 10:40 IST: *"the source should be a credible source ... either BSE, NSE or the IPO own documents, not any other website, not even Chittorgarh"*.) **Amends OD-75 for `ipos.open_date` and `ipos.close_date` of an issue that has closed (status CLOSED or LISTED) only: one catch-up from the dates Chittorgarh's IPO list (report 82) states for the row's own page id. The bidding window of a closed issue can no longer move, the exchanges no longer serve it, and the stored date is whatever a website wrote at the time. Each date is written at most once by this pass, with CHITTORGARH provenance, and status is never written. While an issue is UPCOMING or OPEN, OD-73 and OD-75 stand unchanged.** **Answer states, by who owns the stored date:** CHITTORGARH: replaced (a source corrects only its own figure). A retired website (MONEYCONTROL, API_FALLBACK, INVESTORGAIN_GMP): kept by default; replaced only when the run is given the owner's explicit allowance (`--replace-retired-website`), asked of the owner on a decision card 2026-12-13 12:20 IST, *"Allow Chittorgarh's dates to replace dates written by the retired Moneycontrol source?"*, and not passed before he answers yes. NSE or BSE: kept. A document (DRHP label): kept. ADMIN: kept. No provenance row: kept for review. Any label, when NSE, BSE, a document or an admin has stated a date for the field in its recorded witnesses (provenance is not re-stamped when a second source repeats a value, OD-73): kept. Any other source: kept. Field held by an admin or IPO locked: kept. **By what the list says:** no row for the page id, or no date in it: nothing written. Two list rows for one page id with different dates: nothing written. Same date: nothing written, provenance not re-stamped. Row has no chittorgarh.com page id, or two stored rows carry the same page id: nothing written. Nothing stored: nothing written (a blank is filled by the normal walk). List date more than 30 days from the stored date: left for review. The window as it would stand after the write has open after close, is longer than 21 days, opens or closes today or later, or closes on or after the stored listing date: nothing written, left for review. One list read (a year or a segment) empty or failed: nothing written. Row or provenance changed between read and write: skipped. Already written by this pass: nothing written. Why: measured on staging 2026-12-13 over 400 days, 15 open dates and 12 close dates differ from the reference. Read by provenance (run 49076744070): mopshop-distribution-ltd, farm-peace-ltd and paluck-technologies-ltd carry dates MONEYCONTROL wrote on 2026-09-03 and 2026-09-04 (Mopshop open Saturday 2026-08-15 against 2026-08-19; Farm Peace 2026-08-29 written over CHITTORGARH's 2026-09-01), BSE and NSE answer NOT_AVAILABLE_YET for these LISTED rows and they hold no document; sai-urja-indo-ventures-ltd holds CHITTORGARH's own 2026-09-23 against its final 2026-09-25. 13 of the 14 issue types still blank after the earlier-years fill are these rows, because that fill needs the open date to agree. | 2026-12-13 | §3.2 | `scraper/scripts/repair-open-close-dates-from-report82.ts` (dry run by default) with `scraper/src/services/timetable-dates-report82-catch-up.ts` (moved under `src/` by OD-188); `scraper/tests/unit/services/timetable-dates-report82-catch-up.test.ts` runs each answer state and `scraper/tests/integration/repair-open-close-dates-report82.integration.test.ts` runs the real tool on Postgres (dry run, apply without and with the allowance, second apply); the dry run prints one verdict per differing date and a count per verdict |
| OD-184 | *"Yes, only over its own figures"* (owner, 2026-12-13 10:42 IST, on Chittorgarh replacing Chittorgarh's own earlier figure) and *"the source should be a credible source ... either BSE, NSE or the IPO own documents, not any other website, not even Chittorgarh"* (owner, 2026-12-13 10:40 IST); decided under his standing word of 2026-12-12 (*"if you have any questions, go with your recommendation"*). (Spec basis: §1.2 rows 14 and 15 and the manifest rows 14 and 15, where the price band is ranked DOC, then the exchange, then CG, so Chittorgarh is a ranked source that may fill a blank; row 14, a book-built band has floor below cap and a fixed-price issue has floor equal to cap; T-308, a lone price on the list is never written as a book-built band; OD-75 a website may not change its own value; OD-181 and OD-183, the same catch-up for issue size and dates; OD-85 the Chittorgarh page id is the identity.) **Amends OD-75 for `ipos.price_range_min` and `ipos.price_range_max` of an issue that has closed (status CLOSED or LISTED) only: one catch-up from the band Chittorgarh's own detail page states for the row's page id. The page is read only for a row where an end of the band is blank, a band not stored as fixed-price has floor equal to cap, or the list's final price is not the stored cap. Each end is written at most once by this pass, with CHITTORGARH provenance. While an issue is UPCOMING or OPEN, the normal walk and OD-75 stand unchanged.** **Answer states, by what the page says:** a `Price Band` row (floor to cap): that band is the reference. Only an `Issue Price` row and the issue is stored as FIXED_PRICE: floor and cap are both that price. Only an `Issue Price` row and the issue is stored as book-built or has no stored type: nothing written (the final issue price can sit below the cap; real case Dove Soft, band 104 to 111, issue price 110). A `Price Band` row whose value cannot be read: nothing written (the issue price row is not used in its place). Neither row: nothing written. Page read failed or timed out: nothing written, nothing concluded. Page band with floor above cap, cap above 1.2 times the floor, floor below the stored face value, a price not in whole rupees, or a band on an issue stored as fixed-price: left for review. **By who owns the stored end:** blank: filled, unless an admin owns the blank (ADMIN provenance row) or a credible source's recorded witness states a different price, in which case it is kept. CHITTORGARH: replaced (a source corrects only its own figure). NSE or BSE: kept. A document (DRHP label): kept. ADMIN: kept. No provenance row on a stored value: kept for review. Any label, when NSE, BSE, a document (witness code DOC) or an admin has stated a price for the field in its recorded witnesses (OD-73 does not re-stamp provenance when a second source repeats a value): kept. Any other source, a retired website included: kept. Field held by an admin or IPO locked: kept. Same price: nothing written, provenance not re-stamped. Page price more than twice or less than half the stored price: left for review. The band as it would stand after the write has an end blank, floor above cap, or cap above 1.2 times the floor: nothing written, left for review. Row has no chittorgarh.com page id, or two stored rows carry the same page id: nothing written. One list read (a year or a segment) empty or failed: nothing written. Row or provenance changed between read and write: skipped. Already written by this pass: nothing written. Why: measured on staging 2026-12-13 over 400 days, the cap differs on 21 IPOs and is blank on 11. Read by provenance (run 49082977699): admach-systems-ltd, exato-technologies-ltd and apollo-techno-industries-ltd hold a CHITTORGARH write of 2026-07-01 with the cap equal to the floor (Admach 227 and 227 against the page's 227 to 239), no exchange or document witness with a value, and 17 of the 21 share that shape; ajwa-projects-ltd and dudani-retail-ltd are FIXED_PRICE issues with nothing stored (Ajwa's page states Issue Price 203), 10 rows share that shape, and no source visits a closed issue for its price. The 5% minimum spread row 14 states is not used as a guard here: real pages state narrower bands (Dachepalli Publishers 100 to 102). | 2026-12-13 | §1.2, §3.2 | `scraper/scripts/repair-price-band-from-chittorgarh-detail.ts` (dry run by default) with `scraper/scripts/lib/price-band-chittorgarh-catch-up.ts`; `scraper/tests/unit/scripts/price-band-chittorgarh-catch-up.test.ts` reads three real pages captured 2026-12-13 and runs each answer state; `scraper/tests/integration/repair-price-band-chittorgarh-detail.integration.test.ts` runs the real tool on Postgres (dry run, apply, second apply); the dry run prints one verdict per band end of every candidate row and a count per verdict |
| OD-185 | Decided under the owner's standing word of 2026-12-12 (*"if you have any questions, go with your recommendation"*) and his rule of 2026-12-13 08:57 IST that every fix serves the whole class. (Spec basis: OD-182, a row with no Chittorgarh page link is linked only when the folded name AND the open date agree with exactly one list row; OD-85 the page id is the identity; OD-35 the same-offering window; the IST rule, a date read through a local-time parse moves one day.) **Amends OD-182: the open date also agrees when the stored bidding window is the list's window moved one day early as a whole, that is stored open date = list open date minus one day AND stored close date = list close date minus one day. A page that opens on the stored day itself is always preferred; the one-day-early reading is used only when no list row of that name opens on the stored day. The link stays identity only: no date is written by the link, and the dates are then corrected by OD-183 under its own ownership rules.** **Answer states:** open and close both one day early, one list page of that name: linked. Only the open date one day early, or no stored close date, or the list row has no close date: not linked (OPEN_DATE_DIFFERS). A shift of two days or more, or one day late: not linked. Two list pages of that name both one day after the stored window: not linked. Two stored rows reach the page, exact or shifted: neither linked. Page already held by another row or key, row held, locked, ended, hidden or already keyed: as OD-182. Stored window changed between plan and write: skipped. Why: measured on staging 2026-12-13, 6 unlinked LISTED rows (bai-kakaji-polymers-ltd, k-v-toys-india-ltd, modern-diagnostic, shipwaves-online-ltd, sundrex-oil, western-overseas-study-abroad-ltd) hold CHITTORGARH-written open and close dates exactly one day before the list's (K.V.Toys stored open 2025-12-07, a Sunday, against 2025-12-08), so OD-182 cannot link them and their issue size, price band, issue type and fresh issue cannot be caught up. stanbik-agro-ltd, 9 days apart, stays unlinked. | 2026-12-13 | §3.2 | `scraper/scripts/lib/chittorgarh-page-link-plan.ts` (`windowAgreement`, `dayBefore`); `scraper/tests/unit/scripts/chittorgarh-page-link-plan.test.ts` runs each answer state; `scraper/tests/integration/link-chittorgarh-page-report82.integration.test.ts` links the shifted row and leaves the open-only row on real Postgres |
| OD-186 | *Red comparison and audit items: amended by OD-390.* *"How about as and when we fix an issue and verify it on staging, we deploy it on production."* -- owner, 2026-12-13 14:24 IST; and, on the counter-proposal checked by an independent reviewer, *"If it approves and agrees with it, you can update the plan."* (14:25 IST). (Spec basis: OD-146 everything first and one production deploy; OD-174 one release of `main` with PARTIAL items in a 21:00-23:30 IST window; OD-172 no public GMP; `.claude/rules/staging-is-the-release-gate.md` R0.) **SPEC CHANGE (class 3): OD-146's "deploy production ONCE, with everything together" is replaced by a measured gate, in two steps.** **Step 1, the catch-up release (the OD-174 release), goes out when all five hold:** (1) the staging sha has run one staging data cycle, and the 400-day reference comparison (`scripts/audit-reference-diff.mjs --since-days 400`) shows no field worse on staging than on production read the same day and no whole-site invariant broken on staging that production does not also break; (2) `audit:data`, `audit:substance`, `no_public_gmp`, `prod-verify` and `phone-360-check` are clean on staging; (3) production's would-be row-key duplicates (the keys the staged promotion backfills) read zero, or are repaired, before `release/prod-<date>` is cut; (4) the slot-aware scraper flags are set on production or their OFF state is accepted in the release brief; (5) after the flip the staging data tools are rerun on production from the release branch, dry run first, and (2) is read again on production. **Step 2, every later release:** a fix goes to production once it has run one staging data cycle, the comparison is no worse than production with no new broken invariant, and `audit:data`, `audit:substance` and `no_public_gmp` are clean; a release that carries a migration is deployed only with a database dump from the same night; a data tool is dry-run on production before its apply; at most one release a day, 21:00-23:30 IST, always from a frozen `release/prod-<date>` branch. Unchanged: staging proof before production, the branching model, the never-items, OD-172. Known risk accepted for step 1 (reviewer, 2026-12-13): the staged promotion path of `scripts/deploy-linux.sh` was never run on a database as old as production's and its stage 1 is not reversible without a restore; a failed release is recovered from the nightly 02:00 IST dump. | 2026-12-13 | OD-146, OD-174 | step 1: the five conditions read and recorded in the release brief; the comparison rerun on production after the release |
| OD-187 | *"Make sure the root is fixed. Output will automatically get fixed, right? So that is the rule of all the reviewers and fixes."* and *"fixing the framework, not the output. If frameworks is fixed, that issue as well as all future issues will get fixed."* -- owner, 2026-12-13 15:15 IST. (Spec basis: `.claude/rules/defect-fix-contract.md` items 2 and 4, a fix covers the class and bad rows are repaired by a re-runnable tool; the spec is silent on the order of the root fix and the repair.) **Every data defect is fixed first in the live path (scraper, consolidator, priority matrix, scheduled job, or the rule in this spec), so an IPO that opens next week gets the right value with no tool run. A one-time repair of stored rows is only the follow-up of a merged root fix, run across the whole class with before and after counts; stored rows of closed and listed IPOs do not heal on their own, so the follow-up is still required. The repair and the live path call the same decision function under `scraper/src/`. Reviewers reject an output-only fix. After every staging deploy and every night the 400-day reference comparison is compared with a stored baseline, and a field, missing-IPO count or invariant that got worse is a failure.** Measured 2026-12-13 by an independent review of PRs 1583-1589: six of seven were hand-started repair tools (OD-181 to OD-185 and the three-year fill); still wrong in the live path after an issue closes: issue size (the Chittorgarh writer runs for UPCOMING and OPEN only), the page link, a late price band, the listing date (a tentative date is stored, never refreshed, and can flip status to LISTED), and CLOSED or LISTED list rows that are never created. Root fixes owed, in order: the comparison baseline guard; one nightly job that applies the OD-181 to OD-185 decisions to CLOSED and recently LISTED rows; the listing-date rule; creation of missing closed rows. Rule: `.claude/rules/root-cause-first.md`. | 2026-12-13 | §3.2, OD-180 to OD-185 | the baseline guard runs after a staging deploy and fails on a worse count; each owed root fix merged with its test |
| OD-188 | *"Make sure the root is fixed. Output will automatically get fixed"* -- owner, 2026-12-13 15:15 IST (OD-187); *"Yes, only over its own figures"* (owner, 2026-12-13 10:42 IST); and, on dates written by the retired Moneycontrol source, *"Okay, go with your recommendation."* (owner, 2026-12-13 14:06 IST); decided under his standing word of 2026-12-12 (*"if you have any questions, go with your recommendation"*). (Spec basis: OD-73 and OD-75, a website may not move a date it set and only NSE and BSE refresh their own dates; OD-183, the one-time catch-up of open and close dates of a closed issue; OD-187, root first; OD-85, the Chittorgarh page id is the identity; the spec is silent on who refreshes a tentative listing date after the issue closes.) **SPEC CHANGE (class 3), two parts. Part 1: the OD-183 catch-up of `ipos.open_date` and `ipos.close_date` is no longer a hand-started tool only. The daily closed-row reconcile of the live scraper (OD-187) runs the same decision over every CLOSED and LISTED IPO row, with the owner's allowance for retired-website dates switched on, so an issue that closes next week is corrected with no tool run. The answer states of OD-183 stand unchanged, including "written at most once". Part 2, amends OD-75 for `ipos.listing_date` of an issue that has closed (status CLOSED or LISTED) only: Chittorgarh may fill a blank listing date and may replace a listing date that Chittorgarh itself wrote, as often as its list (report 82) changes, because a listing date printed before listing is tentative and the exchanges stop serving the row. A date stated by NSE, BSE, a document or an admin is never replaced. Status is never written by this pass. While an issue is UPCOMING or OPEN, OD-73 and OD-75 stand unchanged.** **Answer states for the listing date, by who owns the stored date:** blank: filled, unless its provenance row is ADMIN (an admin cleared it) or NSE, BSE, a document or an admin has stated a date in the recorded witnesses, then kept blank. CHITTORGARH: replaced, with no once-only limit. A retired website (MONEYCONTROL, API_FALLBACK, INVESTORGAIN_GMP): replaced in the daily job (owner 14:06 IST), kept by the tool unless it is run with `--replace-retired-website`. NSE or BSE: kept. A document (DRHP label): kept. ADMIN: kept. No provenance row on a stored date: kept for review. Any label, when NSE, BSE, a document or an admin has stated a listing date in the recorded witnesses: kept. Any other source: kept. Field held by an admin or IPO locked: kept, re-checked at write time. **By what the list says:** no row for the page id, or no listing date in it: nothing written. Two list rows for one page id that disagree on any of the three dates: nothing written. Same date: nothing written, provenance not re-stamped. Row has no chittorgarh.com page id, or two stored rows carry the same page id: nothing written. No close date (as it will stand after this pass): left for review. List listing date on or before the close date, or more than 30 days after it: left for review. List date more than 30 days from a stored listing date: left for review. One list read (a year or a segment) empty or failed: nothing written, the job logs an error. Row or provenance changed between read and write: skipped and retried the next day. Why: measured on staging 2026-12-13 15:00 IST over 400 days, listing date differs on 4 IPOs and is blank on 1, and 3 of the 4 broken invariants are a stored CHITTORGARH listing date equal to the close date (antala-industries, shree-tnb-polymers) or a LISTED row with no listing date (integris-medtech); sai-urja-indo-ventures-ltd holds an early CHITTORGARH listing date. No job read a closed row's dates, so the same defects returned for every new issue (independent review 15:20 IST). Not in this decision, queued next: the status rule (flip to LISTED only on an exchange-confirmed date or a listing price). | 2026-12-13 | §3.2 | `scraper/src/services/timetable-dates-report82-catch-up.ts` (`decideListingDateCatchUp`) and `scraper/src/services/timetable-dates-pass.ts` (`runTimetableDatesPass`), called by `scraper/src/scheduler/closed-row-reconcile.ts` behind `ENABLE_CLOSED_ROW_RECONCILE` and by `scraper/scripts/repair-open-close-dates-from-report82.ts`; `scraper/tests/unit/services/timetable-dates-report82-catch-up.test.ts` runs each answer state, `scraper/tests/unit/scheduler/closed-row-reconcile.test.ts` the job step, and `scraper/tests/integration/repair-open-close-dates-report82.integration.test.ts` the pass on Postgres (own date replaced, blank filled, exchange date kept, date before close left, hold kept) |
| OD-192 | *"So you have full approval of deciding when to deploy it. The earlier the better."* -- owner, 2026-12-13 16:57 IST; decided under his standing word of 2026-12-13 00:05 IST (all approvals for merges, deploys and data writes) and 2026-12-12 (*"if you have any questions, go with your recommendation"*). (Spec basis: OD-186 check 3, no would-be row-key duplicates on production before the cut; OD-146 one deploy; `docs/ops/prod-ops-recipes.md` 8c and 8d, the backfill and dedupe tools; `scripts/deploy-linux.sh` `stage_promotion_prereqs`, which until now ran the risk-factor dedupe as a dry run and said "the deploy refuses rather than delete rows on its own"; the spec is silent on who removes surplus duplicate child rows during the upgrade.) **SPEC CHANGE (class 3): on a database where the row-key promotion is still pending, the deploy itself removes surplus duplicate rows after the key backfill and before the real migrate: `ipo_intermediaries` rows sharing (ipo_id, role, normalized_name) and `ipo_risk_factors` rows sharing (ipo_id, heading_hash). Each tool keeps the fullest row, writes every deleted row in full to its ledger, never touches an admin-owned list, and refuses a group whose rows differ in content. Both tools run as a dry run first, so a refused group stops the deploy before anything is deleted and before the flip; the ledgers are copied to `shared/repair-ledgers/<slot>/<release>/` because a failed deploy removes its release directory. A database that already has the promotion is not touched. OD-186 check 3 is read with `schema-readings.yml` Reading 3, which computes the would-be keys in SQL on a database that does not carry the key columns yet and names every group the tools would refuse; the release is cut only when that count is zero.** **Answer states of the reading:** zero would-be duplicate groups: go. Groups present, all collapsible (rows identical in content or one row carries everything): go, the deploy removes the surplus rows. Any group not collapsible, any group whose would-be key is blank (no tool collapses a blank key and the promotion refuses two blank rows on one IPO), any duplicate group in `promoters` or `peer_companies` (no dedupe tool exists), any name or heading with odd whitespace the SQL cannot fold, or any admin-owned list on these tables: no release until it is read and resolved. The reading prints `RELEASE_BLOCKERS`; both numbers must be 0. Query failed: no release. Why: measured on production 2026-12-13 17:35 IST (run 49106609794): 1 intermediary group (bonfiglioli-transmissions-ltd, BRLM, "axis capital" twice) and 26 risk-factor groups with 37 surplus rows on 18 IPOs. The dry run exits 0 when every group is collapsible, so the real migrate would have reached the promotion precheck and stopped with stage 1 (76 migrations) already committed and the old release still serving. Rehearsed 2026-12-13 on local Postgres from a database at the journal state before `20260909153933` with seeded duplicates: stage 1, both backfills, both dedupes, real migrate, 78 of 78 applied and the four UNIQUE constraints present; a seeded differing-content group was refused by the tool and named by the reading beforehand. | 2026-12-13 | §8 | `scripts/deploy-linux.sh` (`stage_promotion_prereqs`: `dedupe-ipo-intermediaries.ts --apply`, `repair-risk-factor-heading-hash.ts --dedupe --apply`); `.github/workflows/schema-readings.yml` Reading 3 (`WOULD_BE_COLLISIONS`, `NOT_COLLAPSIBLE`) |
| OD-193 | *Red comparison and audit items: amended by OD-390.* *"First of all, remove these deployment times. I don't think until all the issues are fixed we should limit ourselves to these 2 or 3 deployment times. It just delays our deployments."* -- owner, 2026-12-13 17:31 IST. (Spec basis: OD-186 step 1 and step 2, a release window of 21:00-23:30 IST and at most one release a day; OD-174, the same window for the catch-up release.) **SPEC CHANGE (class 3), amends OD-186 and OD-174: the fixed 21:00-23:30 IST window and the one-release-a-day cap are removed. A release goes to production as soon as its gate checks pass. There is no time restriction of any kind for now, database migrations included (owner, 2026-12-13 17:38 IST: *"don't worry about the market hours ... let's focus on fixing the app and the correct data ... we will bring back these timings later once the app is stable and the data is correct"*). This is TEMPORARY: a release window is to be restored, by a new decision, once the data is correct and the app is stable. Every other condition of OD-186 stands (staging proof, comparison no worse than production or the named accepted items, audits and no-GMP clean, from a frozen `release/prod-<date>` branch, data tools dry-run first).** Why: the window delayed fixes that were already proven, and wrong data is live on the site today, so a correct release sooner outweighs a quiet-hours rule. | 2026-12-13 | §8 | `.claude/rules/staging-is-the-release-gate.md` R0a and `CLAUDE.md` state the amended rule; no code enforces a window (`scripts/deploy-linux.sh` and `deploy-linux.yml` carry none) |
| OD-194 | *Supervisor decision under owner delegation (owner 2026-12-13/14: decide and keep working; reversible; owner to confirm)* -- 2026-12-14 (Spec basis: §2 "One download, one read" (OD-33) names a new extractor version or new bytes as the only re-read triggers and "no backoff timer"; §2.2 says a read that did not finish is resumable; #959 round 3 bounds unfinished reads by a COUNT, never a clock. The spec said nothing about a reader whose program could not be started.) **A recorded failure that says the reader's program could not be started (`nice` could not run the interpreter: "No such file or directory" / "not found") is not a read of the document: no byte was read, so it is no verdict on those bytes. Such a document is offered again at the next data-job pass, at most until its retry count reaches 3 (`READER_NEVER_STARTED_CAP`); from then it waits for a new extractor version or new bytes like any structural failure. No clock is read. Scope as built: the recorded text is the one `nice` prints (the anchor reader, and the corrigendum reader where its error reaches a FAILED row); the filing reader records a missing interpreter as `spawn failed ... ENOENT` and is not covered. A stored row is healed when its IPO is offered to the extraction pass (the live window) and its retry count is below 3.** Why: production 2026-12-13, the anchor reader was started as `python`, which the server does not have; Atomberg Technologies, Oravel Stays and Lalbaba Engineering anchor reports were stamped FAILED at the current extractor version and would never be read again although the files are fine (PR 1605 fixed the program name). | 2026-12-14 | §2 (decision row only; section text unchanged) | `scraper/src/utils/python-bin.ts` `readerNeverStarted`; `documentExtractionBlocked` in `scraper/src/services/filing-auto-persist.ts`; `scraper/tests/unit/services/extraction-no-backoff-timer.test.ts` case OD-194 |
| OD-195 | *Supervisor decision under owner delegation (owner 2026-12-13/14: decide and keep working; reversible; owner to confirm)* -- 2026-12-14 (Spec basis: OD-187 root cause first; OD-190 LISTED only on evidence; OD-85 source keys; OD-136 live IPOs first; searched: missing row, create missing, never-seen; the spec said nothing about IPOs that closed before the database knew them. Measured 2026-12-13 on the 400-day comparison: 20 list rows with no stored row on staging, 28 on production.) **The daily closed-row reconcile names every Chittorgarh list page that has no stored row (`planMissingRows`, by page id and name, own alert key), and, behind `ENABLE_CREATE_MISSING_ROWS` (slot-aware: on for staging, off for production until the owner sets it), runs one Chittorgarh scrape with `allowedStatuses = []` and `createMissingStatuses = ['CLOSED']`: only a company the database has never matched is written, through the normal write door and identity resolution, as CLOSED. Existing rows are skipped before the write door by that run. The list the reconcile reads is report 82 for every calendar year that the last 420 days touch (found 2026-12-14: all 20 missing rows opened Nov-Dec 2025, and report 82 is keyed by calendar year, so the current-year read never held them). LISTED still comes only from the status updater on evidence (OD-190).** Why: the status gate dropped every brand-new row that was not UPCOMING or OPEN, so an IPO that closed before the scraper first saw it was never created. | 2026-12-14 | OD-187, OD-190, OD-85 | `scraper/src/services/missing-row-plan.ts`, `scheduler/closed-row-reconcile.ts`, `BaseScraperOrchestrator.allowCreatingStatuses` |
| OD-196 | *Supervisor decision under owner delegation (owner standing go-ahead 2026-12-12/13; red-team item B16); reversible.* (Spec basis: OD-177 and OD-34 (CIN first); matrix section 3 step 4 (cover names the company); OD-107 (admin-owned lists left alone); none says what the intermediary dedupe does with a contact held only by a deleted row, searched: dedupe, intermediaries, phone, email.) **Two amendments to OD-177's guard family. (1) The cover-page company check for a document with no printed CIN needs ALL of the name: the stored name, minus corporate-form words (limited, ltd, private, pvt, public, a leading "the"), must appear whole in the cover text after case, spacing, punctuation and "&"/"and" are folded, OR every word of it must be a word of the cover, a word of 5+ letters allowed one character of difference ("Holdings" / "HOLDING", "Lalbaba" / "Lalbabaa"); it was a 60% token overlap. The replay on staging 2026-12-14 (documents with a readable cover: 83 of 636; the rest have no stored file or no text layer) refused two real covers under the first, spelling-exact cut (Sobo Films Holdings, Lalbaba Engineering), which is why the one-character allowance exists. A name with nothing left after folding is not judged (read). A cover with no text layer still skips the check (E4). (2) The `ipo_intermediaries` dedupe never deletes a sole contact: when the survivor's phone, email, grievance email, contact person or SEBI number is empty and a deleted row holds it, the value is copied onto the survivor first, and both the copy and the delete are in the ledger; rows holding two different values stay a CONFLICT and nothing is deleted.** Answer states for the cover: (1) name appears whole: read; (2) a near-twin name (a word missing or a different word of 5+ letters): refused as wrong_company; (3) no text layer or extraction failed: skipped, recorded; (4) name is all form words: read. | 2026-12-14 | §2.3 | `scraper/src/services/document-download-verifier.ts` `coverNamesCompany` (live path, every document download); `scraper/scripts/dedupe-ipo-intermediaries.ts` (repair tool; no live writer deletes intermediaries). Risk: a legitimate cover that prints the name differently from the stored name (an abbreviation) is now refused; refusals are logged as wrong_company and counted. |
| OD-197 | *"Go with your recommendation."* (owner, 2026-12-14 06:56 IST, to the question: may the Chittorgarh band restore a book-built IPO whose stored floor equals its cap, in that exact case only, with every change logged). (Spec basis: OD-184, which keeps a price an exchange, a document or an unknown writer stored; the owner rule of 2026-12-13 10:40 IST that only BSE, NSE or the IPO's own documents may override a stored value; §1.2 row 14, a book-built band has floor below cap; T-308; OD-194 and PR 1612, which stop a final prospectus's one offer price being written as a band end.) **Amends OD-184 and the owner rule for one case: `ipos.price_range_min` and `ipos.price_range_max` of a CLOSED or LISTED issue that is not stored as FIXED_PRICE and whose stored floor equals its stored cap. When the Chittorgarh detail page of the row's page id states a `Price Band` with floor below cap, and the stored price lies inside that band, each end that differs is written from the page band with CHITTORGARH provenance, whoever wrote the stored price (a document, an exchange, a retired website, or no recorded writer). The lineage of each write carries `rule: OD-197`, the replaced source and what the page stated.** **Answer states.** Stored end equals the page end: nothing written. Field held by an admin or IPO locked: kept. ADMIN provenance on the end: kept. A credible source (NSE, BSE, DOC, ADMIN witness) has stated for that end a price that is neither the stored one price nor the page's figure: kept for review (a third band is a disagreement for a person). Issue stored as FIXED_PRICE: not this case, OD-184 decides. Stored floor differs from stored cap: not this case, OD-184 decides. Stored price outside the page band: not this case, OD-184 decides. Page states one `Issue Price` and no band, an unreadable band, floor equal to cap, or nothing; page read failed: nothing written. Every band guard of OD-184 stands (whole rupees, floor not above cap, cap at most 1.2 times the floor, floor not below face value, no page id, duplicate page id, row changed between read and write). One end would be written while the other is kept and differs from the page: nothing written, left for review. OD-184's write-once freeze does not apply to this case: a row that collapses again is restored again (a restored row is no longer collapsed, so nothing repeats). The daily closed-row pass and the one-time tool call the same decision function (`decidePriceBandCatchUp`, `isCollapsedBookBuiltBand`). Reach: the daily pass reads CLOSED rows, and LISTED rows inside 30 days where `ENABLE_LISTED_RECORRECT` is on; older LISTED rows, and rows with no page id, are reached only by the one-time tool run across all IPOs. Why: a final PROSPECTUS prints one offer price; until PR 1612 the field walk stored it as the floor, so Mehta Hitech Industries went from 225 to 240 to 240 and 240 on production at 00:07 IST 14 Dec 2026 (A35). Production then held 9 rows with floor equal to cap and not FIXED_PRICE (3 stored as book-built: mehta-hitech-industries-ltd, matangi-rubber-ltd, gaja-alternative-asset-management-ltd; 6 with no stored type), staging 24. The collapsed end is owned by a document or an exchange, so OD-184 kept it and nothing could restore it. | 2026-12-14 | §1.2 rows 14, 15 | `scraper/tests/unit/services/price-band-chittorgarh-catch-up.test.ts` |
| OD-198 | *"Go with your recommendation."* (owner, 2026-12-14 06:56 IST, to the question: may the reference list replace, on closed IPOs, an open or close date an exchange stated before the issue was extended, or one with no recorded source, with every change logged). (Spec basis: OD-183, which keeps an exchange date and an untracked date; OD-73, under which NSE and BSE refresh their own dates while an issue is live (`sameSourceRefresh`); the owner rule of 2026-12-13 10:40 IST that only BSE, NSE or the IPO's own documents may override a stored value. This row is a named exception to that rule, like the retired-website exception of 2026-12-13 14:06 IST.) **Decision.** For a CLOSED or LISTED IPO ("closed" is read as: bidding has ended), the date Chittorgarh's IPO list (report 82) states for the row's own page id may replace a stored `openDate` or `closeDate` in two cases only. (a) **No recorded writer:** the field has no `field_sources` row. (b) **Stated before the extension:** the field's owner is NSE or BSE; the stored close date is before 2026-12-13, the day production began letting an exchange refresh its own date (`EXCHANGE_SELF_REFRESH_LIVE_DAY`; an issue that closed on or after it was restated by the exchange to the end, so its date is never stale in this way); the stored close is itself exchange-owned or unsourced (a Chittorgarh close being corrected is not an extension); the list's close date is later than the stored close date; the field's provenance row last changed value on or before the stored close day (IST; `field_sources.updated_at` moves only when the value changes, so this test alone does not prove staleness and the close-day limit above carries the rule); and the list date for the field is not earlier than the stored one. **Reach.** The one-time tool only (`repair-open-close-dates-from-report82.ts`, dry run by default, rule only with `--replace-stale-or-unsourced`; workflow input `replace_stale_or_unsourced`, default off), over CLOSED and LISTED rows of any age with a page id; the daily closed-row job does not apply it, because the class has no live path left: new rows carry provenance and exchanges refresh their own dates. Both dates of a row are decided from the same reading, so open and close are written in one run. After a write the field is Chittorgarh's with the tool's lineage: frozen for the tool (OD-183), while the daily job keeps following the list for CLOSED rows and recently listed ones (OD-189). The close-day limit is production's day: staging has had OD-73 since 2026-09-23, so on staging each exchange WRITE in the dry run is read by a person before an apply. A field with an admin edit recorded is kept in both cases, and a close that is held or admin-edited is no evidence of an extension for the open date. **Answer states.** A credible source (NSE, BSE, the IPO's document, admin) recorded as a witness stating the list date: write. The stale exchange's own witness repeating the stored date: write (it is the value being replaced). Any other credible witness date: `KEEP_CREDIBLE_WITNESS`, left for a person. Exchange row written after the stored close day, or with no write day, or a list close that is not later: `KEEP_EXCHANGE`, unchanged from OD-183. Admin value, document-owned value, locked IPO, admin-held field: kept, unchanged. Unsourced or exchange-owned field with an admin edit recorded in `field_protection_metadata.manually_edited_at`, protected or not: `KEEP_ADMIN`. No list row, two list rows that disagree, no page id, duplicate page id: no write, unchanged. Every OD-183 window check still applies to the result (shift of at most 30 days, open not after close, window of at most 21 days, close before the listing date, nothing in the future); a failed check is `REVIEW_IMPLAUSIBLE`. `listingDate` is not covered (OD-188, OD-190 stand). **Why it is safe to state as a class.** The live path already lets an exchange move its own date (OD-73, on production since 2026-12-13), so a new extended issue is right with no tool run; the stored rows of issues that closed before that cannot heal, because BSE's board lists only live issues. Real rows on production, 2026-12-14: Shree TNB Polymers (BSE stated 25 to 29 Sep on 24 Sep; list 28 Sep to 5 Oct; listed 8 Oct), Antala Industries (BSE close 2 Nov stated 2 Nov; list 5 Nov), Shipwaves Online and Western Overseas Study Abroad (no recorded writer, one day off the list). **Logged.** The write keeps the previous value and source and carries lineage `od: OD-198` and `replacedSource`. One decision function (`decideDatesCatchUp`, `scraper/src/services/timetable-dates-report82-catch-up.ts`) serves the daily closed-row job (rule off) and the tool (rule on). | 2026-12-14 | §3.2 | `scraper/tests/unit/services/timetable-dates-report82-catch-up.test.ts`; `scraper/tests/integration/repair-open-close-dates-report82.integration.test.ts` (the real tool, rule on and off, and the pass on Postgres) |
| OD-199 | *"Go with your recommendation."* (owner, 2026-12-14 07:53 IST, to the question: may a reference-site listing date more than 30 days in the past count as enough evidence for LISTED on archive rows, or those rows stay CLOSED forever). (Spec basis: OD-190, which makes LISTED depend on a listing price or an exchange-backed listing date; OD-73 and OD-75 on listing dates; searched: LISTED evidence, aged, historical, archive; the spec said nothing about a tentative date that has grown old.) **Decision.** Amends OD-190: a listing date more than 30 whole days before today (IST) counts as listing evidence whatever its source, provided the row's close date is not after it (a close after the listing date means the date is stale or corrupt), so a CLOSED row with that date becomes LISTED on the next status-updater run and the historical assembler writes LISTED for such a row and CLOSED otherwise. One shared function decides (`hasListingEvidence` with `today`, `isAgedListingDate`, `packages/shared/src/utils/ipo-status-ladder.ts`); the web status updater and `historical-ipo-assembler.ts` both call it. A date 30 days back or fewer stays tentative. Why: a tentative date cannot stay tentative for a month, and without this an archive row has no price source and sits CLOSED past its listing date forever (floor check `d_closed_past_listing_date`). | 2026-12-14 | OD-190, OD-73, OD-75 | `packages/shared/src/utils/ipo-status-ladder.ts`, `web/lib/services/status-updater-service.ts`, `scraper/src/services/historical-ipo-assembler.ts` |
| OD-200 | *"Yes, please add the risk tiers and the 1 week test to the setup as you recommended."* (owner, 2026-12-14 09:00 IST; at 09:30 IST he shortened the test to three days, first report 17 Dec; and 08:50 IST: approved the independent review system with scope and final release checks). (Spec basis: OD-186 and OD-193 on release timing; OD-187 on reviews; searched: independent review, reviewer, release scope; the spec said nothing about reviews before code or before a release.) **SPEC CHANGE (class 3), amends OD-193: a production release's contents are reviewed by an independent reviewer (S1) at least 2 hours before the cut, and a final check (S2) runs before the deploy dispatch; a hotfix for an actively-losing defect runs S1 and S2 back to back. Amended by Abhay, 29 Dec 2026 16:24 IST (design log D260): no 2-hour wait; the release review says GO only after all tests and audits finished on that exact version with no open problem, and the release goes live at once. Tier 1 changes get a design review before code and every non-exempt PR a diff check; every review writes a log record, the morning red-team posts a daily scorecard per review type, and on 17 Dec 2026 it recommends keep, trim or cut per type (Abhay decides). Every design review must name the check that fails if the change breaks on production (owner, 2026-12-14 09:30 IST).** Why: reviews found 3 high and 4 medium defects in the pre-flight and backup steps before merge on 14 Dec, and a late self-review missed a name-check defect. | 2026-12-14 | §8 | `.claude/rules/independent-review.md`, `.claude/agents/review-*.md`; enforced by `.github/workflows/review-gate.yml` (tracker row B26, flags only); the `deploy-linux.yml` final_review input is still open (row B24) |
| OD-201 | *Standing go-ahead of the owner (2026-12-12 19:11 IST) to act on Claude's recommendation, with the 2026-12-13 10:40 IST rule that a website may not override a stored value while BSE, NSE and the IPO's own documents may; no new owner answer was asked.* (Spec basis: OD-57, OD-73, OD-184, §1.2 Appendix A rows 4 and 9, §1.11, §6.1; searched: registrar, lot_size, lotSize, detail page, fill only, blank. Row 9 lists Chittorgarh (CG) third for `registrar`; row 4 lists CG third for the SME lot only. §6.1 says a closed IPO is walked by the same walk with no separate path; the walk's Chittorgarh fetcher finds an IPO only through the live list (`field-plan-walk-chittorgarh-fetcher.ts`), so it never reaches a closed IPO's stored page; this pass is the daily closed-row reconcile's own step for that gap, and a fetcher fallback to the stored page link is the structural follow-up, tracker A17.) **Decision.** The Chittorgarh detail page of a CLOSED or LISTED row may FILL a blank `registrar`, and a blank `lot_size` of an SME row, never replace one. Mainboard and no-segment rows are not filled: row 4 does not rank CG for them, and no real mainboard row needs it (14 Dec 2026 reading: the three rows blank on both slots are all SME). A fill is kept out when the field is stored, admin-held or write-locked, when a provenance row of another source exists for it, when an active document receipt covers it, when the page id is shared by two rows, or (lot size) when the row has no final band or lot x band cap fails the lot-economics window of §1.2 row 4. The lot is read only from the anchored key-details row; no row, a lot of 1 or two different values gives nothing. Provenance is CHITTORGARH, confidence 60, lineage `tool=detail-registrar-fill, od=OD-201`. It runs in the daily closed-row reconcile (`scraper/src/services/detail-registrar-fill.ts`, step 5); the lot part is behind `ENABLE_DETAIL_LOT_FILL` (slot-aware: on for staging, off on production until the owner sets it). Detection: the 400-day comparison names every CLOSED/LISTED row with no lot size (`lot_blank`, `scripts/lib/reference-diff.mjs`). Does not change the matrix source order. *(Amended by OD-236, 16 Dec 2026: mainboard rows are filled too; the sentence "Mainboard and no-segment rows are not filled" now reads: a row with no segment is not filled.)* | 2026-12-14 | OD-57, OD-73, OD-184 | `scraper/src/services/detail-registrar-fill.ts`, `scraper/src/scheduler/closed-row-reconcile.ts`, `scraper/src/config/feature-flags.ts`, `scripts/lib/reference-diff.mjs` |
| OD-202 | *Proposed by Claude 2026-12-14 (owner to confirm; his standing go-ahead of 2026-12-13 covers decisions on Claude's recommendation).* (Spec basis: the T-292 P2-5 and #180 create guard has no OD row; OD-183 and OD-188 on the dates pass; OD-195 on creating missing rows; searched: first insert, hard date, uncorroborated, on create.) **SPEC CHANGE (class 3), amends the create-only hard-date trust guard: a brand-new row keeps its open and close date when the source is CHITTORGARH, the status is CLOSED or LISTED, the close date is before today (IST), the open date is on or before it and the window is at most 21 days. Listing date is never kept on create (the dates pass fills it under OD-188); every other source and case loses all three dates as before.** Answer states: CHITTORGARH + CLOSED/LISTED + past close + valid window = open and close stored with CHITTORGARH lineage; close today, future or missing = all three dropped; UPCOMING or OPEN = all dropped; MONEYCONTROL or API_FALLBACK = all dropped; NSE, BSE, DRHP, ADMIN = all kept. Why: staging 14446576 created 36 CLOSED rows from the list on 14 Dec 03:50Z with no open, close or listing date, and the dates pass cannot fill a blank (OD-183). **Amended 29 Dec 2026 (row E-cg-new-row-no-dates): an UPCOMING or OPEN row from CHITTORGARH also keeps its open and close date on create when both are stated, open is on or before close, the window is at most 21 days and the close date is not past. Cause: design log D46 creates the row because the page lists these dates, the field sheet shows a date as soon as there is a value, and the next read of the same page stored them anyway, so the drop only left a new IPO dateless for hours. Listing date is still never kept on create.** **Amended 2026-12-30 (D202 source order; requirement 1.5; replaces the one-day tie-break and the live hold for open and close date of an UPCOMING or OPEN IPO):** one order decides, whatever the size of the difference: the IPO's own exchange (mainboard: the designated exchange in the RHP; else the only listed one; else NSE), then the other exchange, then the offer document, then a website. A source replaces the stored date when its place is higher than or the same as the place of the source that set it; a lower one never does; a source agreeing from a higher place takes the date over. The shown status follows the shown close date. A lower source's differing date is listed once for the admin (`DATE_DIFFERS_SOURCE_ORDER`), never a dispute. A website reading that would replace a date must also pass the new-row plausibility test (both dates in order, window at most 21 days, close not past on the day of reading, and an UPCOMING IPO's open date not past), else it is held. Admin and locked values, the plausibility checks and the one-day window rules are unchanged; the offer document keeps its old rules against another offer document. | 2026-12-14 | §2 | `scraper/src/utils/hard-date-source-trust.ts` `hardDatesToKeepOnCreate`, both create doors; test `hard-dates-kept-on-create.test.ts` |
| OD-203 | *Proposed by Claude 2026-12-14 (owner to confirm, like OD-202; his standing go-ahead of 2026-12-13 covers decisions on Claude's recommendation).* (Spec basis: OD-183 'Nothing stored: nothing written (a blank is filled by the normal walk)'; OD-188 and OD-198 on the dates pass; OD-202 on create; section 6.1 on the walk; tracker A17; searched: blank date, nothing stored, KEEP_EMPTY, filled by the normal walk.) **SPEC CHANGE (class 3), amends OD-183: the DAILY closed-row reconcile fills a blank open or close date of a CLOSED or LISTED row from the row's own Chittorgarh list row. The one-time tool keeps OD-183 (nothing stored, nothing written). Why: the normal walk (the list scraper) reads UPCOMING and OPEN rows only, so a closed row left blank, such as the 36 rows the reconcile created on staging 14 Dec 2026, stays blank for ever.** Answer states (a blank date, closed or listed row, page id on the row): admin-written or admin-cleared blank (OD-121) = stays blank, named in the review alert; held or manually edited = stays blank, named; a credible source (DOC, DRHP, NSE, BSE, price-band advert, corrigendum) has a witness for the field = stays blank, named; another website's provenance row with nothing stored = filled; list row states the date = filled, with CHITTORGARH lineage and od OD-203; list row states no date, or only one of the two = the missing one stays blank; list close today or later, open after close, or a window over 21 days = nothing written, review; link verdict LINK_NAME_MISMATCH, LINK_PAGE_SHARED or NAME_UNCHECKABLE in the same run = nothing written (the page may not be the row's own), review; duplicate page id or ambiguous list row = nothing written; listing date = filled by OD-188 once a close date stands (unchanged); a stored date = OD-183, OD-188 and OD-198 unchanged; UPCOMING and OPEN rows = not in this pass. Detection: site invariant `date_blank_with_page` in the reference guard names every such blank by slug. Rollback: filled rows are found by field_sources lineage od OD-203 (caller closed-row-reconcile); a wrong fill is reverted by correcting the date through the admin, which holds it. | 2026-12-14 | §6.1 | `scraper/src/services/timetable-dates-report82-catch-up.ts` (`fillBlankFromList`), `timetable-dates-pass.ts` (`blankFill`), `closed-row-reconcile.ts`; invariant in `scripts/lib/reference-diff.mjs`; tests in `timetable-dates-report82-catch-up.test.ts` and the Postgres integration file |
| OD-204 | *Proposed by Claude 2026-12-14 (owner to confirm, like OD-202 and OD-203; his standing go-ahead of 2026-12-13 covers decisions on Claude's recommendation).* (Spec basis: OD-181/189 issue size, OD-183/188/198/203 dates, OD-184/197 price band, OD-201 lot, A17 registrar; section 6.1 on the walk; tracker B18 part 2 and E1674; searched: stored page link, verifier_url, LINK_NAME_MISMATCH, LINK_PAGE_SHARED, NAME_UNCHECKABLE, wrong page.) **SPEC CHANGE (class 3), amends OD-181/189, OD-183/188/198/203, OD-184/197, OD-201 and the registrar fill: the DAILY closed-row reconcile and the one-time dates tool write NO value of a row whose stored Chittorgarh page link failed the link check (verdict LINK_NAME_MISMATCH, LINK_PAGE_SHARED or NAME_UNCHECKABLE). Why: the link check of OD-182 only named a bad link; every later step still read that page and wrote from it, and once a wrong open date was copied the window agreed and the check read LINK_RENAMED.** The set of such rows is built once per run from the link check and given to the dates, issue size, price band and registrar and lot steps as a required parameter (a step called without it throws). Where OD-203 says 'a stored date = OD-183, OD-188 and OD-198 unchanged', that now reads 'unchanged for a row with a safe link verdict'. Answer states per verdict (row with a stored page link): LINK_OK = steps run as before; LINK_RENAMED = steps run as before, NOT proven safe (a wrong link to another company that opened the same day can read this; the verdict count is how it is measured); LINK_NAME_MISMATCH, LINK_PAGE_SHARED, NAME_UNCHECKABLE = no step writes the row, and it is named in the review alert; PAGE_NOT_IN_LIST = dates and issue size run as before (no page to read), price band unchanged (reads the stored link's own detail page), registrar and lot unchanged; linked or created in this same run (no verdict yet) = run as before, because a link written this run was proven on name and open date and a created row comes from the page itself. A row leaves the set when the next daily check reads LINK_OK or LINK_RENAMED, after an admin fixes the link or the name or the names converge. Detection: the run checks that no step wrote a row of the set and that the set size equals the count of the unsafe verdicts taken separately; either failure is announced on its own owner alert (UNSAFE_LINK_WRITE, UNSAFE_SET_SIZE_MISMATCH) and the run is reported failed; on a size mismatch every linked row is skipped. **Amended 2026-12-14 (E1675, SPEC CHANGE): the same skip now covers the daily report-82 issue type and fresh and OFS fills (step d2 of the 30-minute cycle) and three hand tools (issue size from report 82, price band from the detail page, the one-time OD-74 issue size tool). The fills keep their name index and page-id map over ALL stored rows and refuse AFTER resolving, so a hidden twin cannot become the only holder and an ambiguous name stays ambiguous. The fills build the set from the report they already read (current year only), so a linked row whose page is outside that read has no verdict (PAGE_NOT_IN_LIST) and is not skipped there; the open-date identity check on name matches limits that. The hand tools read report 82 for every year and refuse on a short or empty read (a short list would mark every link PAGE_NOT_IN_LIST and give an empty set); OD-74 `--undo` and `--zeros` are unchanged, and a row whose page comes from lineage or a per-company lookup (no stored link) is outside the class. Step d2 checks itself the same way (UNSAFE_LINK_WRITE, UNSAFE_SET_SIZE_MISMATCH, own alert, step reported failed). The one-time issue size tool of detail pages by name (`backfill-issue-size-chittorgarh-detail.ts`) never reads the stored link and is outside the class.** **Amended 2026-12-14 (E1681, SPEC CHANGE): the hand tool `reconcile-stuck-closed.ts` and its classifier now take the same set: a row that would be moved to LISTED, however its list row was matched, becomes REVIEW when its slug is in the set, and the tool's apply loop refuses a LISTED write for such a row (UNSAFE_LINK_WRITE, run fails). LINK_RENAMED still runs as before. The tool reads report 82 once (every year, short read refused) for both its list rows and the set.** **Amended 2026-12-14 (E1684, SPEC CHANGE): a seventh verdict, LINK_NAMESAKE_WINDOW, joins the unsafe set: the stored page's name agrees but another list page folds to the same name (a relaunch or duplicate page) and the stored window does not agree with the stored page's (same open day or one day early), or a date is missing, or the stored page is not in the list while a same-name page is. No step writes such a row and it is named in the review alert. A row with no same-name page is unaffected, so the wrong-open-date repair is not disabled. The unsafe-verdict count used by the set-size self-check is now derived from `UNSAFE_LINK_VERDICTS`, not written by hand; the verdict count has seven entries. Real data 14 Dec 2026: 0 of 1048 list records share a folded name across pages (latent).** **Amended 2026-12-17 (E1680, SPEC CHANGE): the document discovery verifier rung is covered by binding the BYTES, not by a second page rule. A NSE/BSE document reached through the stored Chittorgarh page link (not through the IPO's own exchange record) is refused as `identity_cin_mismatch` when its cover prints a CIN that is not the IPO's, by the same `verifyDocumentIdentity` decision the SEBI and company rungs use (OD-34/OD-89). Answer states: cover CIN equals the IPO's = stored; cover prints another CIN = refused, nothing stored, the rung reads `VERIFIER:failed:corrected_link_failed` with the refusal in the attempts; no CIN printed, no CIN stored, or an unreadable cover = stored as before (nothing to contradict, so no good document is lost; exchange documents stay un-date-bound). Survives renames and shared pages, which a page-title test would not. Detection: the nightly `d_document_of_another_ipo` cin leg (PR 1578). Real data: 0 unsafe links on prod two cycles running (17 Dec 2026, run 49966806279), so this is latent and closes the class before a case appears.** **Not covered by this decision (own tracker row): the key-bound persist path of the 30-minute cycle (E1682).** | 2026-12-14 | §6.1 | `scraper/src/services/unsafe-link-slugs.ts`, `closed-row-reconcile.ts`, the dates, issue size, price band and registrar passes (`skipSlugs`), `scraper/scripts/repair-open-close-dates-from-report82.ts`, `chittorgarh-issue-type-job.ts`, `chittorgarh-issue-type-fill.ts`, `chittorgarh-fresh-ofs-fill.ts`, `scraper/scripts/lib/unsafe-link-for-tools.ts` (E1675), `scraper/src/services/stuck-closed-classifier.ts` and `scraper/scripts/reconcile-stuck-closed.ts` (E1681), `scraper/src/services/linked-page-check.ts` (E1684); check `docs/reviews/detection-checks/c_unsafe_link_write.json`; tests in `unsafe-link-slugs.test.ts`, `closed-row-reconcile.test.ts` and the four pass integration files |
| OD-205 | *Proposed by Claude 2026-12-14 (owner to confirm, like OD-202; his standing go-ahead of 2026-12-13 covers decisions on Claude's recommendation).* (Spec basis: OD-96 (document family gate), OD-154 (order of documents inside a family), OD-30 (later filing wins inside one type), OD-158 and section 2.6 (no blanking across documents), OD-7; section 6.1 (same walk); tracker E3, issue #1520; searched: company_address, companyAddress, issuer address, complianceOfficerPhone, registered office.) **The filing persister stores the issuer's registered office and contact from the cover reader: `ipo_details.company_address`, `company_city`, `company_state`, `company_pincode`, `company_phone`, `company_email`.** The reader already emits all six; only the persister mapping was missing (govindah-nutrition-ltd RHP read 14 Dec 2026: 252 receipts, none for a `company_*` column). Decisions: (1) phone and email reuse the compliance-officer contact reading (real case govindah-nutrition-ltd: email `cs@govinvent.com`, website govindahnutrition.com, so the email is the issuer's own address, not the website domain); (2) the registered office is stored, not the corporate office; (3) only RHP, DRHP and PROSPECTUS write these columns (OD-96); a PRICE_BAND_AD's reading is filed as a receipt and never written; (4) between two documents the OD-154 order decides (PROSPECTUS above CORRIGENDUM above RHP above DRHP) through the one comparator `compareDocumentsForField`, and inside one type the later filing date wins (OD-30); the same document always rewrites its own value; (5) a value too long for its column is refused alone, and nothing is ever blanked across documents (OD-158); (6) no flag: the extractor version bump re-reads every stored RHP, DRHP and PROSPECTUS once at deploy. **Accepted mixed case, in plain words:** one IPO can carry a PROSPECTUS address beside an RHP city, when the PROSPECTUS city is MISSED (not printed) and the RHP printed one; each value is stored as its own document printed it, with its own receipt, and neither document blanks the other (OD-158). **Accepted gap, in plain words:** two different documents of the same type with no usable filing dates keep the first one written, so the stored value then depends on read order (the staging proof counts the IPOs with two such documents of different sha). Spec basis for that tie rule: none, the spec says nothing about two undated same-type documents (searched: filing date, same type, tie). Detection: `issuer_address_blank` and `issuer_pincode_implausible` in the 400-day comparison, by slug. | 2026-12-14 | §2.6, §6.1 | `scraper/src/services/filing-persister.ts` (`dropIssuerOutranked`), `filing-persist-deps.ts`, `filing-clearable-columns.ts`, `extractor-version-floors.ts`, `scripts/lib/reference-diff.mjs` |
| OD-206 | *Proposed by Claude 2026-12-14 (clarifies OD-199, which is not edited; owner approved building it 2026-12-14 12:42 IST, 'Go ahead with your recommendation', and skipping a third design review).* (Spec basis: OD-190, OD-199, OD-83, OD-132, §2.9; searched: LISTED evidence, aged, close date, relaunch, terminal.) **Decision.** OD-199's aged-date rule counts only when (a) the row has a close date that is not after the listing date, (b) its open date is not after the listing date, and (c) its status is not WITHDRAWN, POSTPONED or DELISTED. A missing close date is never proof the issue closed. A passed listing date with no close date and no evidence makes the target CLOSED (open on or before listing), never OPEN with no end; a listing date earlier than the open date is a relaunched issue's old date and is ignored. The historical assembler judges the close date it stores (open or listing date as fallback), so the web updater and the assembler agree. Nightly floor checks name what the rule cannot see: `d_listed_by_aged_rule_only` (every LISTED row with no price and no exchange-stated listing date, an unrecorded withdrawal looks exactly like this: accepted risk, made visible) and `d_live_past_listing_date`. Prod 14 Dec 12:40 IST: 372 LISTED, none with a missing close date, so no stored row changes. | 2026-12-14 | OD-199, OD-190, OD-83 | `packages/shared/src/utils/ipo-status-ladder.ts`, `web/lib/services/status-updater-service.ts`, `scraper/src/services/historical-ipo-assembler.ts`, `scripts/audit-detection-floor.mjs` |
| OD-207 | *Proposed by Claude 2026-12-14 (SPEC CHANGE, class 3; owner to confirm like OD-202; coordinator (owner) decides under his standing word of 2026-12-14 15:19 IST, test: readers never see provably impossible data).* (Spec basis: OD-201, OD-184, OD-75, OD-57, §1.2 Appendix A row 4, §1.11, spec-verified-recommendations rule 10; searched: lot_size, lotSize, replace, window, CHITTORGARH, detail page.) OD-201 says the detail page may FILL a blank lot of an SME row, *'never replace one'*, and *'Mainboard and no-segment rows are not filled: row 4 does not rank CG for them'*. OD-184 records the owner's *'the source should be a credible source ... either BSE, NSE or the IPO own documents, not any other website, not even Chittorgarh'* (10:40 IST, 2026-12-13) and his *'Yes, only over its own figures'* (10:42 IST, on Chittorgarh replacing Chittorgarh's own earlier figure, said about the price band). **Decision.** OD-207 extends exactly that 10:42 pattern from the price band to the lot. The Chittorgarh detail page of a CLOSED or LISTED IPO (any segment) may REPLACE a stored `lot_size` only when ALL hold: the lot's provenance source is CHITTORGARH; stored lot x stored price-band cap breaks the SEBI retail window of the row's segment (`lotEconomicsViolation`, §1.2 row 4); the page prints one unambiguous anchored lot that differs from the stored one; and the page lot x the same cap passes the window. Mainboard is included because a Chittorgarh-written mainboard lot is a value the matrix never ranked CG for, and this undoes CG's own impossible write, it does not rank CG. Answer-state table: stored in window -> keep; stored out of window, CG-owned, page lot different and in window -> REPLACE (provenance previousValue = the old lot, lineage od OD-207); page lot also out of window -> keep and log the slug; page absent, ambiguous or fetch failed -> keep; page lot equal to stored -> keep; held, write-locked, protected, document receipt, exchange-owned, other-source or untracked lot -> keep; no page id, shared page id or unsafe link -> keep; no stored cap -> keep. Never blanks a lot and never touches the band. Flag: the replace shares `ENABLE_DETAIL_LOT_FILL` (ON on staging, OFF on production until the owner sets it), which now means fill AND replace of an impossible Chittorgarh lot. Measured 14 Dec 2026 (prod public API against the live pages, 364 CLOSED/LISTED rows with a stored page link, run finished 14 Dec 16:50 IST): 361 page lots equal stored, 3 differ (om-power-transmission-ltd 100 vs 85, stallion-india-fluorochemicals-ltd 4000 vs 165, narmadesh-brass-industries-ltd 100 vs 240), all 3 stored lots outside the window and all 3 page lots inside it; no differing lot inside the window. Rows without a stored link (icici-prudential-asset-management-company-ltd, maruti-interior-products-ltd, aaa-technologies-ltd) are tracker rows E-fl-lot-2 and E-fl-lot-4. | 2026-12-14 | OD-201, OD-184, OD-75 | `scraper/src/services/detail-registrar-fill.ts`, `scraper/src/config/feature-flags.ts` |
| OD-208 | *Supervisor decision under owner delegation (coordinator is owner for approvals, 2026-12-14 15:28 IST; tracker rows E-fl-otherdoc, A11); reversible: the repair clears values and deactivates one document, both re-readable.* (Spec basis: OD-177, OD-196, OD-34 (CIN first), OD-187 (root first); searched: shared sha256, same bytes, another IPO, cover name, UNDECIDED.) **Decision.** When the same bytes (sha256) are active documents of two IPOs of different companies opening within 30 days, the repair decides whose they are from the stored cover pages (document_pages, first 3, of either copy): FOREIGN for a copy only when the cover prints the OTHER IPO's stored CIN and not this one's, or when it prints no CIN and `coverNamesCompany` (OD-196) is true for the other company and false for this one. Every other state is UNDECIDED and is listed, never repaired (**amended by OD-222**: the state "no page text on either copy" is decided by value evidence, not left UNDECIDED): the cover prints this IPO's own CIN, prints a CIN that is neither's or both, names both or neither company, or a company name under 10 letters. Answer states: stated an owner -> FOREIGN copy repaired like OD-177 (clear the values that document wrote, retire provenance, delete receipts, deactivate the document); not decidable -> nothing written, the floor check d_document_of_another_ipo keeps naming the pair. Rediscovery: a text cover naming another company is refused again at download (OD-196); a scanned cover with no CIN can come back and the nightly shared-bytes leg and a re-run of the tool find it again. *(Amended by OD-232: a pair with no text evidence either way can have both copies FOREIGN by `uncertain_owner`.)* | 2026-12-14 | OD-177, OD-196, OD-187 | `scraper/src/services/shared-bytes-owner.ts`, `scraper/src/services/foreign-document-repair.ts`, `scraper/scripts/repair-foreign-documents.ts` |
| OD-209 | *Proposed by Claude 2026-12-14 (owner approved the build and waived the design review 2026-12-14 15:08 IST, 'Go ahead with your recommendation').* (Spec basis: §2.3.3.1 part 3, OD-71, OD-84, OD-116, OD-38 and the §2.3.3.3 merge-notice rule; searched: shared CIN, ISIN, symbol, scrip code, union of populated fields, daily sweep.) **SPEC CHANGE (class 3), amends §2.3.3.1: the daily duplicate sweep merges two rows that share a well-formed CIN or ISIN, only when (a) neither row is WITHDRAWN, POSTPONED, DELISTED, hidden or scraper-locked, (b) segment and offering type are equal, (c) both open dates are set and equal, (d) the issue sizes are within 1% or one is blank, (e) the row that would be dropped holds no subscription or GMP-era rows, and the merge's own dry run lists no deleted rows in any reader-facing child table (ipo_details, ipo_demand_graph, listing_performance, financial_data, documents, peers, intermediaries and any table not on the short provenance list: field_sources and its siblings, plans, logs, derived ipo_scores; an unknown table or an unreadable dry run holds), so the merge never takes anything off the page, and (f) the survivor is clear: a tie on completeness AND child data is a HOLD (owner decision 14 Dec 2026). Symbol and BSE scrip code are NOT merge keys (symbols are reused across companies). The sweep never sets an issue size and never writes an ADMIN value: a carried field with no recorded source on the dropped row is skipped, not stamped ADMIN.** Answer states per pair: all six hold = MERGE (logged in ipo_merge_log, owner notice, reversible by --unmerge); size more than 1% apart = HOLD, named, never overridden; open date blank = HOLD; dropped row has child data, a child count could not be read, the dry run lists a reader-facing delete, or the survivor ties = HOLD, owner notified; ended, hidden or locked row, other segment, other offering type, other open date = NOT_TWINS; merge refused or failed at the write = REFUSED or FAILED, owner notified; CIN or ISIN not well formed (placeholder such as NA) = not a key. Flag ENABLE_IDENTITY_TWIN_MERGE is ON staging and OFF on prod until the owner sets it on the server. | 2026-12-14 | §2.3.3.1 | `scraper/src/services/identity-twin-plan.ts`, `identity-twin-apply.ts`, `scheduler/jobs/duplicate-sweep-job.ts`; check `i_same_ipo_two_rows`; tests `identity-twin-plan.test.ts` |
| OD-210 | *Proposed by Claude 2026-12-14 (coordinator, as owner, assigned the build 12:37Z; design review D PASS reviews/20261214-D-E-bse-ipo-no-gap-2).* (Spec basis: OD-85, OD-34, OD-35, §2.3.3.2; searched: bse_ipo_no, BSE_IPO_NO, recordSourceKeys, recheckKeyBind, twin.) **BSE issue number resolves for rows the board no longer lists.** The BSE detail endpoint takes the issue number, so a keyless row needs it. A pass inside the closed-row reconcile (and a hand tool for old rows) reads BSE detail for unbound numbers and links a number to a row ONLY when the compact company name is equal, the open date is equal, the close date is equal (an extended issue: open only), and the price maximum is equal when both are known, and the OD-85 re-check (offering type, segment, dates within 180 days, price band, CIN/ISIN) passes in the same transaction that writes the key and `ipos.bse_ipo_no`. Answer states: one match = LINK; another stored row (hidden or not) with the same name within 180 days = TWIN, nothing written; two rows match = AMBIGUOUS, nothing written; number already bound to another row = TAKEN; row already keyed = HAS_KEY; dates differ = DATE_DIFFERS; no BSE row = NO_MATCH; row has no open date = NO_DATE; a failed or empty BSE read = no verdict, never a write; a failed re-check = BIND_REFUSED, nothing written. Unresolved rows are reported as `slug:bseKey:VERDICT` review items. The pass judges rows closed within 45 days; older rows are linked by the tool. *Range amended 2026-12-24 (the live read stopped at the lowest bound number, 8079, so rows with older numbers were never matched):* the read starts at the stored keys' window, goes DOWN until 50 records in a row opened more than 30 days before the oldest keyless row it judges, and UP until 30 numbers in a row hold no record. It reads at most 400 numbers a live run. A keyless row that opened more than 120 days ago (live) or 400 days ago (tool) is not judged and gets a SKIPPED line. A read cut short by the cap or by any failed read is INCOMPLETE and links nothing. Rides ENABLE_CLOSED_ROW_RECONCILE (no flag of its own). *Added 2026-12-23:* BSE states no price on a fixed-price issue; such a record is read when it is `Equity`, has a market lot above 1 and names a lead manager (rights: lot 1, no lead manager; OFS and debt: not `Equity`), and the market lot must then be equal when both are known. *Added 2026-12-23 (black-opal read twice in two 150-number chunks, 8017 and 8059):* "one match" counts only when every number in the range was read; if any was not (cap, failed read, stopped pass) a match is INCOMPLETE and nothing is linked. A match that differs from the number the row already shows = NUMBER_DIFFERS. A row with an ACTIVE key and no number gets it copied from the key (COLUMN_FILL); an ACTIVE key that differs from the row's number = KEY_COLUMN_DIFFERS, not written. The tool prints a SKIPPED line with the reason for every row it does not judge. | 2026-12-14 | §2.3.3.2 | `scraper/src/services/bse-ipo-no-link-plan.ts`, `bse-ipo-no-link.ts`, `scheduler/closed-row-reconcile.ts`, `scripts/link-bse-ipo-no.ts`; workflow `repair-bse-ipo-no.yml` (the tool reads every number down to the oldest row it judges, in one run); check `bse_ipo_no_missing_for_bse_listed_row` |
| OD-211 | *Decided by the coordinator as owner under Abhay's delegation, 2026-12-14 18:10 IST, on his test of 14 Dec 09:50Z: show only what is correct and cannot mislead a visitor; a value no BSE, NSE or document stands behind is replaced or left blank, never kept wrong.* (Spec basis: OD-181, OD-182, OD-185, OD-189, OD-198, OD-34, OD-35; searched: unwitnessed, no provenance row, open date differs, KEEP_UNTRACKED, page link.) **SPEC CHANGE (class 3), amends OD-182 and OD-185 (link) and OD-181 and OD-189 (issue size).** Quoted text changed. OD-182: *"Name matches but the open dates differ, even by one day: nothing written ... (the open date is first corrected from a credible source, then the next run links)."* OD-189 (restating OD-181): *"BSE, NSE, a document, an admin value and a value with no provenance row are kept."* **(1) Link.** A CLOSED or LISTED row with no page link whose open date matches no list page (same day or one day early) is still linked when ALL hold: exactly one list page folds to its company name; that page's close date equals the stored close date (both set); no field_sources row or witness from NSE, BSE, a document (DOC, DRHP, RHP, PROSPECTUS, PRICE_BAND_AD, CORRIGENDUM) or ADMIN backs the stored open date; the page is free (no PAGE_TAKEN) and no twin reaches it (twins give STORED_AMBIGUOUS). The decision carries `via: OD-211` and each such link raises a review line `pageLink:LINK_OD211` in the closed-row reconcile; the write is unchanged and re-proves the three facts under the row lock. Otherwise OPEN_DATE_DIFFERS stands. The link writes no field; the dates, band and issue-size steps then run under their own rules. **(2) Issue size.** A stored value with no provenance row is no longer kept: it is replaced by the stated total, with CHITTORGARH provenance and the change logged, subject to the unchanged plausibility gate (a total over 10 times or under a tenth of the stored value is left for review). A witness lives on the provenance row, so a value with no row has none; the replacement therefore overrules no source. Every such write raises a review line `issueSize:WRITE_UNTRACKED`. Measured 14 Dec 2026 before the change: prod 0 rows in this state (run 49288390410), staging 0 (run 49288394400); the count after the A52b prod apply is read in a dry run before any prod apply. **Answer states:** see (1) and (2); every other state keeps its earlier answer. The link tool and the daily job share one function. | 2026-12-14 | §2.3.1, §3.2 | `scraper/src/services/chittorgarh-page-link-plan.ts`, `chittorgarh-page-link.ts`, `issue-size-report82-catch-up.ts`, `scheduler/closed-row-reconcile.ts`; tests `chittorgarh-page-link-od211.test.ts`, `link-chittorgarh-page-report82.integration.test.ts`, `issue-size-report82-pass.integration.test.ts` |
| OD-212 | *Proposed by Claude 2026-12-14 (SPEC CHANGE, class 3, amends OD-97(b); coordinator (owner) decides under Abhay's standing delegation of 2026-12-14 15:19 IST, and his answer relayed 15:21 IST: 'Hold back an OFS or fresh value that was read only by OCR, and refill it from the reference instead'; test: readers never see a figure that may be a misread).* (Spec basis: F-248, OD-97 (a)-(d), OD-73, F-51 and item 13 (fresh + OFS = total within 0.5%), OD-161(b), F-240 (an OCR-only value is not written into an empty column by the DOC walk); searched: ocr_pages, OCR mark, lone leg, freshIssue, ofsIssue, fillFreshOfsIfNull.) OD-97(b) fires only against a text-supported stored value, so an OCR-read lone leg with nothing to disagree with is written. Measured 14 Dec 2026 on staging: travelstack-tech-ltd ofs_issue 4,626,520,000 written from a price band advert read by OCR (confidence 0.77) against a real OFS of 447.66 Cr (F-248: fresh 198.71 Cr + OFS 447.66 Cr = the 646.37 Cr issue; a second advert reads 152.25 Cr) inside an issue of 6,463,700,000: a misread that is below the whole issue, so the arithmetic of PR 1711 (a leg larger than the whole issue) cannot see it. **Decision.** When the filing persister's extraction carries exactly one of `ipo_details.freshIssue` and `ipo_details.ofsIssue` (the other is absent from that extraction), and the value's mark is known `OCR` (OD-97(a)), the value is HELD BACK unless it equals the whole issue within `FRESH_OFS_TOLERANCE` (an all-fresh or all-OFS issue). The legs are then filled from Chittorgarh report 82 by the existing fresh/OFS fill (`runFreshOfsFillJob`, `fillFreshOfsIfNull`), which fills an empty leg only while no stored value disagrees. Answer-state table: OCR lone leg inside the tolerance of the stored or printed total -> write (all-one-kind issue); OCR lone leg below the total -> hold back, the existing reconciliation warning logs kind `ocr_lone_leg` with the ipoId, the leg and the stated or stored total; TEXT or MIXED or unknown mark -> unchanged (OD-97(b): the mark must be known OCR); both legs in the extraction -> unchanged (the pair rule of F-51 applies); the other leg stored in the database but absent from this extraction is NOT looked at (known gap, tracker row A16 follow-up); the DOC walk already refuses an OCR-only value into an empty column (F-240) and is not changed here; no stored or printed total and no other leg -> unchanged (nothing to compare; the existing rules apply); admin-held, locked or admin-protected leg -> unchanged; the reference page absent or ambiguous -> the leg stays blank (a blank is better than a misread). Never clears a stored value; stored rows are repaired by a separate tool run (REPAIR PR, same predicate). Flag: `ENABLE_OCR_LONE_LEG_HOLD`, ON staging, OFF on production until the owner sets it. Fields at risk: a correct OCR lone leg below the total is blank until the fill; `ipo_valuation.ofsShares` from the same OCR read is still written (only an ofs_form_disagreement withholds it; follow-up on tracker row A16). Detection: floor check `d_ocr_lone_leg_below_total` (stored lone leg with OCR lineage, not the whole issue; rows from before the lineage carried the mark are unknown and not seen) plus reference-diff-guard `ofsIssueCr` differ. | 2026-12-14 | OD-97(b), F-51, F-240 | `scraper/src/services/filing-persister.ts`, `scraper/src/services/field-plan-walk-doc-fetcher.ts`, `scraper/src/services/fresh-ofs-arithmetic.ts` |
| OD-214 | *Proposed by Claude 2026-12-14 (coordinator (owner) decides under Abhay's standing delegation of 2026-12-14 15:19 IST).* (Spec basis: OD-85 (NSE_ISSUE key is SYMBOL and series joined by a bar as NSE sent it), OD-164(e) and item 43 (the NSE rank answers detail-only fields from ipo-detail), section 1.2 NSE row, OD-88 (opening-day creation states the segment); searched: series, EQUITY, EQ, NSE_ISSUE, segment.) Measured 14 Dec 2026 on staging (provenance-readings run 49303755768): the stored NSE keys of mainboard IPOs read SYMBOL, a bar, EQUITY (atomberg-technologies-ltd, fibe), bound by scraper:NSE from the board's own series text, so the NSE board now sends series EQUITY where fixtures to 3 Oct say EQ. The walk's ipo-detail reader accepted only EQ and SME, so tick_size, sponsor_banks, ipo_market_timings, category_details, max_retail_subscription ended CHECK_FAILED 'ipo-detail not asked'; the segment detector (series === EQ) also left segment null for NSE records. Decision: EQ and EQUITY are both the mainboard series, interpreted in one function (scraper/src/utils/nse-series.ts canonicalNseSeries) used by the ipo-detail reader and the segment detector; the stored key text is not changed; any other series stays refused. Fix kind LIVE-PATH. | 2026-12-14 | OD-85, OD-88, OD-164(e) | `scraper/src/utils/nse-series.ts`, `scraper/src/services/field-plan-walk-nse-fetcher.ts`, `scraper/src/scrapers/nse-api-client.ts` |
| OD-216 | *Supervisor decision under owner delegation (coordinator is owner for approvals, 2026-12-14; tracker rows E1687, A53; reversible: one flag-free SQL and ordering change, reverted by revert; design review B3-rr waived by the coordinator (owner) 2026-12-14 18:32 IST).* (Spec basis: OD-98 "Discovery and fetching stay live-window only - nothing else changes", OD-32 (§0.5.1, live window), OD-56 "a LISTED document is attempted once", §2.7 caveat on LISTED rotation; searched: live window, LIVE_WINDOW_DAYS_AFTER_LISTING, never discovered, bse_ipo_no, document_fetch_state.) **SPEC CHANGE (class 3), amends OD-98 and OD-32: discovery and fetching stay live-window only EXCEPT for a never-settled keyed LISTED row. A LISTED IPO past the 10-day live window is a discovery candidate when (a) it holds an exchange key (`bse_ipo_no` not null or a non-blank symbol) and (b) it is never settled: no `documents` row and no `document_fetch_state` row with `attempted_at_stage` set and a state other than WANTED or BLOCKED_ALL.** In-window LISTED rows always sort and enrich before the backlog; the backlog has its own enrichment bound (twice the LISTED cap), so it can never push a newly listed IPO out. A row settles through the normal OD-56 attempt: a document found, or a concluded fetch outcome (NOT_FOUND and the like) stamped with the stage, so each backlog row is read once. Answer states: keyed, LISTED, outside the window, never settled = candidate; any document or concluded outcome = not a candidate; no exchange key = not a candidate (key resolution is OD-210's class); all sources failed (BLOCKED_ALL) = not settled by this rule and, by the runner's existing write, not retried either (known limit, follow-up row E1688; AMENDED by OD-226: an outage visit no longer stamps the stage, so such a row stays due for its first two visits); hidden, WITHDRAWN, POSTPONED, non-IPO = unchanged. Extraction stays one document per cycle, so the backlog drains over days; the floor check `d_never_settled_keyed_listed` lists what is left by slug. **History:** shipped as PR 1731 on 2026-12-14; WITHDRAWN 2026-12-16 (early morning IST) by revert 14ab3aad because the OCR read of a price band advert replaced confirmed close dates (KSH International 12-18 to 12-19, Behari Lal 08-14 to 08-17; F-251); REINSTATED 2026-12-16 after the guards OD-221 (PR 1764: an OCR or MIXED value never replaces a website-owned stored value) and OD-224 (PR 1776: nor a stored value with no recorded writer). Open limits that stay with their rows: OCR into a blank column (E-ocr-blank-hold), a foreign advert with another CIN (E-doc-cin-foreign), BLOCKED_ALL rows (E1688). **Amended 2026-12-23 (E-offer-doc-official-copy, SPEC CHANGE): in (b), only an ACTIVE `documents` row on a non-third-party host counts: a stored link to a third-party IPO site is never shown to a reader, so the row is still looking for its official copy (12 LISTED SME IPOs on production held only such a link and had no `document_fetch_state` row at all). In (a), on a BSE-only row the symbol is BSE's and is not an exchange key: only `bse_ipo_no` is, so a visit never settles such a row before its exchange record can be asked.** | 2026-12-14 | OD-98, OD-32 | `scraper/src/services/document-state-machine.ts` (`isDiscoveryCandidate`), `scraper/src/services/document-cycle.ts` (`CANDIDATE_IPOS_SQL`, `loadCandidateIpos`, `orderAndCapCandidates`), tests `document-candidate-window.test.ts`, `document-never-settled.integration.test.ts`; check `d_never_settled_keyed_listed` |
| OD-218 | *Decided by the coordinator as owner, 2026-12-14 'Yes to option B' (13:27Z), under Abhay's delegation of 2026-12-14 15:19 IST; test: readers never see a wrong figure.* (Spec basis: OD-184, OD-197, OD-73 sameSourceRefresh, OD-85, the owner rule of 2026-12-13 10:40 IST, matrix order for `priceRangeMin`/`priceRangeMax`: ADMIN, DRHP, NSE, BSE, MONEYCONTROL; searched: KEEP_EXCHANGE, sameSourceRefresh, previous_source, Runwal 302.) **SPEC CHANGE (class 3), amends OD-184, whose text keeps an NSE or BSE band end (`NSE or BSE: kept`): an NSE- or BSE-owned `ipos.price_range_min` or `ipos.price_range_max` of a CLOSED or LISTED issue that the Chittorgarh detail page disputes is kept UNLESS the owning exchange itself now states the figure the page states.** Extends OD-73's same-source refresh to the closed rows' band. Chittorgarh never overrides an exchange: the page only triggers the question, and the value and its source are the exchange's own (NSE or BSE, its own confidence, lineage `od: OD-218, method: EXCHANGE_RECHECK`, with the replaced source and value and what the exchange stated). An NSE-owned end is corrected only by NSE and a BSE-owned end only by BSE; the other exchange's statement never counts (matrix rank, OD-73). **Answer states** (stored s, page figure r differing from s, the owning exchange now states x): x equals r = WRITE r with the exchange as source; x equals s = kept, review line `REVIEW_EXCHANGE_CONFIRMS_STORED`; x differs from both = kept, review line `REVIEW_THREE_FIGURES`; read failed, timed out, empty, no NSE_ISSUE key, no BSE issue number, more than one active key, identity not proven, the end not stated, or the per-run cap of 20 exchange reads reached = kept (KEEP_EXCHANGE), nothing concluded; a credible witness (NSE, BSE or a document with code DOC) of a third figure = kept before any exchange is asked (KEEP_CREDIBLE_WITNESS); **SPEC CHANGE (E-band-xchg-3, class 3, reporting only, decided by the coordinator as owner under Abhay's delegation of 2026-12-14 15:19 IST):** the witness rule is stated as the code has it, a credible witness of any figure other than the page's, except the owning exchange's own earlier statement of the stored figure, keeps the end before the exchange is asked; such a kept NSE- or BSE-owned end (stored figure not blank) is reported as review line `EXCHANGE_END_WITNESS_CONFIRMS_STORED` (the witness states the stored figure) or `EXCHANGE_END_WITNESS_THIRD_FIGURE` (the witness states another figure), each with the page figure and the witness source and value, and nothing is written; the two answers that make no request (more than one active NSE key, an NSE key whose series is not mainboard (EQ or EQUITY, OD-214) or SME) carry noKey like no key, so they spend no exchange read and count no failed read; held, locked, ADMIN or DRHP end = unchanged. Every OD-184 guard stands (whole rupees, floor not above cap, cap at most 1.2 times the floor, face value, page id, duplicate page id, row changed between read and write). The one-time freeze of OD-184 does not apply to an exchange-owned end. **Reach:** the candidate rule is not widened (a row is read when an end is blank, a book-built band has floor equal to cap, or the list's final price lies outside the stored band), so a wrong exchange cap that still contains the final price is not read; the daily closed-row pass covers CLOSED rows and LISTED rows inside 30 days (`ENABLE_LISTED_RECORRECT`); older LISTED rows, like the first case, are reached only by the one-time tool `repair-price-band-from-chittorgarh-detail.ts`, which now calls the same decide function and the same exchange reader. UPCOMING and OPEN rows stay with the walk. Why: runwal-enterprises-ltd stores cap 302 from NSE (written 2026-09-30 03:00:18Z, previous 305 from BSE, no lineage), while NSE's own detail reply and the Chittorgarh page state 290 to 305 (302 occurs in NSE's reply only as a demand-graph point); nothing ever asked NSE again, because an exchange-owned end was always kept. The writer of 302 is not proven. | 2026-12-14 | §1.2 rows 14, 15 | `scraper/src/services/price-band-chittorgarh-catch-up.ts`, `price-band-pass.ts`, `exchange-band-reader.ts`, `scraper/src/scheduler/closed-row-reconcile.ts`, `scraper/scripts/repair-price-band-from-chittorgarh-detail.ts`; tests `price-band-chittorgarh-catch-up.test.ts`, `exchange-band-reader.test.ts` (real NSE reply for Runwal), `price-band-exchange-recheck.integration.test.ts`, `repair-price-band-exchange-recheck.integration.test.ts`; check `c_band_exchange_recheck` |
| OD-220 | *Decided by the coordinator as owner under Abhay's delegation, 2026-12-15, on his report (15 Dec 17:45Z): an IPO still read "Closing soon" at 23:15 IST on its close day, after bidding had ended at about 17:00 IST (Atomberg).* (Spec basis: OD-213, §2.1 live window to 18:30, spec row 47 `ipo_details.upi_cutoff_time`; searched: close date, cut-off, upi_cutoff_time, Closing soon, determineStatus.) **SPEC CHANGE (class 3), amends OD-213.** Quoted: OD-213 *"Every row with a close date keeps the date ladder."* **New rule: on its close day an IPO's LABEL (list chip, tab, home chip, detail badge) reads Closed from the bidding cut-off instant, the IPO's own `upi_cutoff_time` when it parses, else 17:00 IST; before it, "Closing soon".** The cut-off is an IST-anchored instant computed by one shared function (`packages/shared/src/utils/bidding-cutoff.ts`, also used by the detail page UPI timer). **The STORED `ipos.status` is unchanged by this decision: it stays OPEN until the IST day ends** (OD-213, the NSE, BSE and Chittorgarh ladders), so the live subscription and demand-graph reads and the final-subscription window to 18:30 (§2.1, OD-176) keep working; an IPO therefore moves from the Open tab to the Closed tab at the cut-off. The clock is read in the browser only after hydration (server render and first client render use the IST day rule), so a page cached before the cut-off flips within a minute of being open. **Source for 17:00:** exchange bidding window 10:00 to 17:00 on every day including the close day, UPI mandate acceptance to 17:00 on the close day (exchange notice as quoted by Upstox help, NSE circular IPO68604, Chittorgarh *IPO Bidding Time Limit on Last day*, searched 15 Dec 2026); some categories (NII) can end earlier by notice, and the label turns Closed at the LAST category's end, so it never says Closed while any bid can still be placed. The IPO's own `upi_cutoff_time` is passed to the detail badge and the UPI timer; list and home payloads do not carry it and use 17:00. Detection: `c_label_after_cutoff` (prod-verify sweep with a pinned clock at 16:59 and 17:01 IST). **Clarification, 16 Dec 2026 (E-status-closeday-2, not a SPEC CHANGE):** the detail-page timeline follows the same cut-off (its Bidding Close step is reached from the cut-off instant; before the clock is read it uses the IST day only, then remounts), all its other steps compare IST days, and the hub live-figures selection (`isLiveIPO`) uses the IST day and stays live to the END of the close day because the final subscription read runs until 18:30 IST. Detection: `c_timeline_after_cutoff` (pinned clock at 16:59 and 17:01 IST, reads each step's `data-status`). **Clarification, 30 Dec 2026 (E-check-closeday-open-after-cutoff, workflow page requirement 9.3):** the cut-off rule is applied where the website reads an IPO, not only in the browser: every reader read (server HTML, lists and their Open and Closed filters, dashboard, detail page, calendar, `/api/ipos`) says CLOSED for a stored OPEN whose bidding has ended, also on a later day when the status job has not run (`web/lib/utils/reader-status.ts`). The stored `ipos.status` and admin reads are unchanged. Lists use 17:00, the detail page uses the IPO's own `upi_cutoff_time`. | 2026-12-15 | §3.2 | `packages/shared/src/utils/bidding-cutoff.ts`, `web/components/listing/ipo-status.tsx`, `web/components/ipo/IPOHeader.tsx`, `web/components/ipo-detail/UPIDeadlineTimer.tsx`, `web/components/ipo/IPOTimelineWidget.tsx`, `web/components/ipo/timeline-milestone.ts`, `web/lib/services/ipo-live-status.ts`; tests `bidding-cutoff.test.ts`, `IPOTimelineWidget.test.tsx`, `ipo-live-status.test.ts`, `ipo-status.test.tsx`, `IPOHeader.test.tsx`, `production-verification.spec.ts` |
| OD-221 | *Decided by the coordinator as owner under Abhay's delegation, 2026-12-16, on staging evidence of 15 Dec: KSH International close date 2025-12-18 (Chittorgarh) became 2025-12-19 and Behari Lal Engineering close date 08-14 (Moneycontrol) became 08-17, both from OCR reads of price band adverts (provenance run 49623796341).* (Spec basis: OD-161(b), OD-97, OD-97(b), OD-73, OD-177, F-240; searched: OCR, MIXED, website-owned, dropOcrOutranked, data_conflicts, price band advert.) **SPEC CHANGE (class 3), extends OD-97(b) from the field walk to the filing persister.** Quoted: OD-161(b) *"a document's value replaces a website-owned stored value only when read from a text page; an OCR-only or MIXED value never replaces it"*. The persister applied it only through OD-97, which drops an OCR value when a TEXT receipt supports the stored one; a price band advert has no text twin, so its OCR value passed and outranked the website source in the matrix. **New rule: when the filing persister is about to write an OCR or MIXED value into `ipos` or `ipo_details` and the stored value is non-blank, differs, and `field_sources` names a website source (NSE, BSE, CHITTORGARH, MONEYCONTROL, INVESTORGAIN_GMP, API_FALLBACK) as its owner, the stored value is kept.** One shared function `ocrValueKeepsWebsiteOwner` (`scraper/src/services/ocr-value-mark.ts`) decides for the persister and the walk. **Answer states:** TEXT mark = unchanged; OCR or MIXED over a website owner with a differing non-blank value = kept, listed as skipped (`skipped_lower_priority_source`) and, except for exchange-first date columns, listed for the admin (OD-61, rule `OD-161(b)`); owner ADMIN, DRHP, none or unreadable = unchanged, except an owner read that FAILS = the OCR value is withheld (fail closed); blank stored column = unchanged here (F-240 and OD-212 own the empty-column case; follow-up E-ocr-blank-hold); a foreign company's advert (different CIN) is a separate defect (follow-up E-doc-cin-foreign). Stored rows already overwritten are restored by a follow-up repair option of the dates tool, not by this change. Detection: `d_ocr_value_over_website`. | 2026-12-16 | §2.5 | `scraper/src/services/ocr-value-mark.ts`, `scraper/src/services/filing-persister.ts`, `scraper/src/services/field-plan-walk-doc-fetcher.ts`; tests `ocr-keeps-website-owner.test.ts`, `filing-persister-ocr-loses.test.ts`; check `d_ocr_value_over_website` |
| OD-222 | **SPEC CHANGE** amending OD-208 (amended by OD-232). *Decided by the coordinator as owner under Abhay's delegation, 2026-12-16 03:40 IST (tracker row E-fl-otherdoc-2, parent A11); design reviewed PASS by the independent design reviewer (reviews/20261216-D-E-fl-otherdoc-2-2); reversible: the repair clears values and deactivates one document, both re-readable.* (Spec basis: OD-208, OD-177, OD-196, OD-131, OD-187; searched: shared sha256, UNDECIDED, no page text, document_pages, cover, value evidence.) **Conflicting text quoted (OD-208):** "Every other state is UNDECIDED and is listed, never repaired: no page text on either copy, ...". **Why it changes:** Kanohar Electricals' copy of the shared file (BSE PRICE_BAND_AD, sha acd5ae37, also Glass Wall Systems' NSE copy) was read from its text layer on 5 Sep 2026, before the `document_pages` table existed (migration 20260910180241, 10 Sep 2026), and the file is purged, so no cover text exists for either copy; on 16 Dec 2026 prod shows 11 Glass Wall values on Kanohar's page (description, compliance officer, email, phone, fresh issue and others). **Decision.** For a pair with no cover text on either copy, the copy on IPO A is FOREIGN by `value_match` only when at least two DISTINCTIVE values of company-specific columns only (description, compliance officer, officer email and phone, company address, phone and email, objects of the offer; never registrar, lead managers, bankers, exchange, city or sector, which many IPOs share) the shared document wrote onto A (text of 8+ characters that is not a date, time, number or JSON; an email by its domain unless the domain is a free-mail service such as gmail.com; a phone number of 8-15 digits, found only inside one printed number (digit groups joined by one space, tab, hyphen or bracket on one line); text made only of exchange, place or legal-form words such as NSE Emerge or Mumbai is not distinctive) are printed in the stored page text of the OTHER holder B's other active documents (sha256 different from the pair's), and none of A's distinctive values is printed in the stored page text of A's own other active documents. Text of 8+ words also matches when 85% of its distinct words sit inside one window of 1.5 times its length (OCR drops letters); a value found in neither text is neutral; B's OCR receipt values are never used. The repair then clears every value the document wrote (OD-208/OD-177 contract) plus, for the one named pair ipo_details.companyDescription and ipos.companyDescription, the ipos column when it holds the same text and has no lineage. **Answer states:** values found in B's text and none in A's, 2 or more -> FOREIGN, repaired; found in B's text, fewer than 2 -> UNDECIDED; any value found in A's own text -> UNDECIDED (mixed document); no page text on B's other documents -> UNDECIDED; found in neither text -> neutral, not counted; page text of A's other documents missing -> counted as no hit for A, B's two matches are still required; the same document's values on both IPOs -> the copy whose own text prints them is UNDECIDED, so both copies are never FOREIGN. *(Amended by OD-232: for a copy with no text evidence either way, both copies can be FOREIGN by `uncertain_owner`.)* A kept value still named as residue in field_extraction_failures when it cannot be cleared. Cleared fields stay blank until a later source fills them (a blank shows as awaited, never a guess). Live path unchanged: new reads store page text and are refused by OD-177 and OD-196. **Amendment 16 Dec 2026 (E-fl-evidence-hardening, design review reviews/20261216-D-E-fl-evidence-hardening-2; narrows FOREIGN only, never widens it):** the two values needed must be DISTINCT facts: one fact stored in two columns (the same description in `ipos` and `ipo_details`, one email domain (or a subdomain of it) or one phone (with or without its country or trunk prefix) in two columns, a description inside a longer one) counts once. The other holder's text is read with exactly ONE separator between the digit groups of a phone; this IPO's own text is also read loosely (any run of separators), so a phone printed there with a double space still counts as a hit and keeps the pair UNDECIDED. | 2026-12-16 | OD-208, OD-177, OD-196, OD-187 | `scraper/src/services/shared-bytes-owner.ts`, `scraper/src/services/foreign-document-repair.ts`, `scraper/scripts/repair-foreign-documents.ts` |
| OD-223 | **SPEC CHANGE** amending OD-201. *Decided by the coordinator as owner under Abhay's delegation (his words 14 Dec 2026 09:57Z: "as technical product manager, you take care of all these decisions"), 16 Dec 2026 (tracker row E-reg-blank-prov; reserved od/223); design reviewed PASS by the independent design reviewer (reviews/20261216-D-E-reg-blank-prov-2); reversible: a Chittorgarh fill is conf 60 and any later exchange or document value outranks it.* (Spec basis: OD-201, OD-131, OD-57, OD-96, §1.2 Appendix A row 9; searched: registrar, lot_size, provenance, KEEP_OTHER_SOURCE.) OD-201 kept a fill out of a blank registrar or SME lot "when a provenance row of another source exists for it". **Amended: only a provenance row whose source is ADMIN keeps the fill out (an admin clear is a person's decision; admin holds and write locks stay separate guards, and a document receipt still keeps a blank lot out). A provenance row of any other source on a field that is blank names a value that is not stored; by OD-131 it owns nothing, so the fill proceeds.** Measured 16 Dec 2026 on production: 24 of 27 LISTED rows with a blank registrar carry such a row (NSE 17, DRHP 5, MONEYCONTROL 2; newest written 5 Nov 2026 by code that ran on production before release 1) and every one was refused as KEEP_OTHER_SOURCE in the daily pass for ever. No matrix change: the fill's own provenance is CHITTORGARH conf 60. | 2026-12-16 | OD-201, OD-131, OD-57 | `scraper/src/services/detail-registrar-fill.ts`, `scraper/tests/unit/services/detail-registrar-fill.test.ts` |
| OD-225 | **SPEC CHANGE (class 3)** amending OD-218 and OD-145 for one case only. *Decided by the coordinator as owner under Abhay's delegation (his words 14 Dec 2026 09:57Z: "as technical product manager, you take care of all these decisions"), 16 Dec 2026 (tracker row E-pb-issueprice-band; reserved od/225); design reviewed PASS (reviews/20261216-D-E-pb-issueprice-band-3, design-sha256 31e167497f83).* (Spec basis: OD-184, OD-197, OD-218, OD-145, OD-85; searched: noKey, KEEP_EXCHANGE, impossible, issue price, Runwal.) **Conflicts quoted.** OD-218: "read failed, timed out, empty, no NSE_ISSUE key, no BSE issue number, more than one active key, identity not proven, the end not stated, or the per-run cap ... reached = kept (KEEP_EXCHANGE)". OD-145: an ambiguous read is UNKNOWN. **Rule:** an NSE- or BSE-owned `price_range_max` of a CLOSED or LISTED issue is replaced by the Chittorgarh page cap when ALL hold: the exchange answer is one of the four states the reader marks `noKey` (no ACTIVE NSE_ISSUE key, more than one ACTIVE NSE key, an NSE key that is not EQ, EQUITY or SME, no BSE issue number), so no request was made and no read failed; the stored cap is below the final issue price; the list's final price equals the page cap; no credible witness (NSE, BSE or a document, code DOC) states a third figure; the end is not ADMIN, held or locked; and every OD-184 guard stands. Source CHITTORGARH, lineage `rule: OD-225, replacedValue, listPrice`. **Why the exception is safe:** a cap below the final issue price that the list and the page both print is impossible whatever the exchange says, and no exchange statement exists to replace (none can be obtained once the key is released, OD-85); the conclusion does not depend on which exchange owns the end. A failed, timed-out, empty or capped read, an unwired reader, a floor end and any case where the stored cap is not below the price stay KEEP_EXCHANGE exactly as OD-218 says. **Reach:** an IPO inside its 30-day key window is still asked first (OD-218); OD-225 is the net once the key is gone, reached by the daily pass for CLOSED and LISTED under 30 days and by the one-time tool `repair-price-band-from-chittorgarh-detail.ts` for older LISTED rows. Why: runwal-enterprises-ltd stores cap 302 (NSE) while the list, the page and the issue price state 305; its key was released and its documents are purged. | 2026-12-16 | §1.2 rows 14, 15 | `scraper/src/services/price-band-chittorgarh-catch-up.ts`, `price-band-pass.ts`, `scraper/scripts/repair-price-band-from-chittorgarh-detail.ts`; tests `price-band-chittorgarh-catch-up.test.ts`, `price-band-exchange-recheck.integration.test.ts`, `repair-price-band-exchange-recheck.integration.test.ts`; check `issue_price_outside_band` |
| OD-226 | *Decided by the coordinator as owner under Abhay's delegation (his words 14 Dec 2026 09:57Z: "as technical product manager, you take care of all these decisions"), 16 Dec 2026 (tracker row E1688; reserved od/226); design reviewed under row E1688.* (Spec basis: OD-56 "the scraper reads an IPO once per STAGE CHANGE ... never more" and "a field whose source did not yet exist ... is a FIRST read", OD-62 `SOURCE_UNREACHABLE` (the site was down) is a different state from a miss, OD-216 which recorded this as a known limit, F-151 no timed retry, F-157 the cost of a retry timer: 448 BLOCKED_ALL rows tried 26,534 times; searched: BLOCKED_ALL, all_sources_failed, attemptedAtStage, outage.) **SPEC CHANGE (class 3), amends OD-216 and the "once per stage" reading of OD-56 for one outcome only.** Quoted conflict: OD-216 "all sources failed (BLOCKED_ALL) = not settled by this rule and, by the runner's existing write, not retried either (known limit, follow-up row E1688)". **New rule: a visit whose outcome is `all_sources_failed` (every source errored, timed out or served a bad file, after at least four rungs) is an OUTAGE, not a concluded read, so it does not stamp `attempted_at_stage`. The row stays due on the next data-job slots. The third outage visit at the same stage stamps the stage and the row then waits for the normal OD-56 events (a new document seen, a stage change). A concluded read at any visit (found, no_link, NOT_FOUND) stamps as before.** The visit count lives in the row's own `last_attempt` log (a CHAIN line `outage_visit[<stage>]: n`, scoped to the stage so a clock carried from an earlier stage never shortens it); no column, no timer, no backoff. Answer states: all sources failed, visit 1 or 2 = due again next slot, not stamped; visit 3 = stamped; chain_incomplete (fewer than four rungs) = unchanged, not stamped; found, no_link, NOT_FOUND = stamped on the first visit as before; a row stamped before this rule (the E1688 backlog) is not reopened by the live path and is the follow-up repair E1688b; if a chain_incomplete visit or another writer replaces the row's `last_attempt`, the visit marker is lost and the count restarts (no new endless loop: chain_incomplete already retries every slot). The check `m_outage_stamped_early` flags a stamp under 6 h of outage and will list every pre-fix stamped row on its first night. Why: an outage on the single LISTED visit left a row without its document for good (prod `m_blocked_all_age` lists PROSPECTUS rows blocked for 1846 to 2230 hours); three visits bound the cost that F-157 measured, and the trigger is a real outage, not the clock. | 2026-12-16 | §2.5, §3 | `scraper/src/services/document-state-machine.ts` (`outageStaysDue`, `priorOutageVisits`, `outageVisitMarker`), `scraper/src/services/document-discovery-runner.ts`; tests `document-state-machine-outage-due.test.ts`, `document-discovery-runner-outage-due.test.ts`; check `m_outage_stamped_early` |
| OD-224 | *Decided by the coordinator as owner under Abhay's delegation, 2026-12-16, in review of the E1687 re-land (D-E1687-reland-1 B1): the re-land sends about 185 old LISTED rows back through OCR reads of price band adverts, and many of them predate provenance.* (Spec basis: OD-221, OD-161(b), OD-97, F-240; searched: OCR, MIXED, unowned, no provenance row, findByField.) **SPEC CHANGE (class 3), extends OD-221.** OD-221 keeps a stored value only when `field_sources` names a website or exchange owner. **New rule: when the filing persister is about to write an OCR or MIXED value over a NON-BLANK stored value that differs and that has NO `field_sources` row (no known writer), the stored value is kept**, listed as skipped and for the admin like OD-221. **Answer states:** owner a website or exchange = kept (OD-221); owner none = kept (this row); owner ADMIN or DRHP (a document's own earlier value, written by the persister with its provenance row) = unchanged; a value a document text read supports but that has no provenance row = kept like any unowned value (the integration test asserts this: stored lot size 190 stays against an OCR 185) (ADMIN is protected by section 2.7; a DRHP-owned value is held by source priority, as the persister labels every document type DRHP, and by OD-97 against text receipts); blank stored value = unchanged (F-240 persister door, follow-up E-ocr-blank-hold); TEXT mark = unchanged; owner unreadable = OCR value withheld (OD-221). **Relation to OD-211 and OD-217** (quoted: OD-211 *"a value no BSE, NSE or document stands behind is replaced or left blank, never kept wrong"*; OD-217 *"a value not backed by BSE, NSE or a document shows blank or awaited; never a wrong value"*): those rows replace an unbacked value only with a figure that IS backed, the Chittorgarh page figure under their own guards, run by their own tools. They do not say an OCR read backs a value: OD-161(b) says *"a document's value replaces a website-owned stored value only when read from a text page; an OCR-only or MIXED value never replaces it"* (OD-224 extends that from a website-owned stored value to one with no recorded writer), and the 15 Dec staging misreads (KSH 12-18 to 12-19, Behari Lal 08-14 to 08-17) show an OCR read can be the wrong one. With no writer on the stored value and an unproven OCR read, neither value is backed, so this row keeps what the row already shows, lists the difference for the admin, and leaves the replacement to the OD-211 and OD-217 tools, a text read or an exchange, which are the owners of that decision. Why: with no known writer there is nothing independent to say the OCR read is better, and the product rule is that when unsure the reader keeps seeing the stored value. Detection: `d_ocr_value_over_website` is unchanged (it names OCR values that already overrode a website value). | 2026-12-16 | §2.5 | `scraper/src/services/ocr-value-mark.ts`, `scraper/src/services/filing-persister.ts`; tests `ocr-keeps-website-owner.test.ts`, `filing-persister-ocr-loses.test.ts` |
| OD-227 | *Decided by the coordinator as owner under Abhay's delegation (his words 14 Dec 2026 09:57Z: "as technical product manager, you take care of all these decisions"), 16 Dec 2026 12:07 IST, after Abhay's 11:59 IST question (tracker row E-feat-allot-done; reserved od/227); reversible: presentation only.* (Spec basis: OD-176 (the figure after close is not final), OD-220 (close-day clock); searched: allotment chance, allotment date, listing date, registrar, forecast.) **Decision (web presentation only; no rule in sections 2-7 changes).** The retail allotment-arithmetic card (a one-in-N ratio from the latest subscription figure) is a forward-looking number, so it is hidden once allotment is done and one line replaces it: "Allotment done; check status with the registrar." **Rule.** For a MAINBOARD IPO with status CLOSED or LISTED: done when today's IST calendar day is AFTER the allotment date; the allotment day itself still shows the card. A blank allotment date uses the listing date. Both blank: not done, the card is shown as before. **A stored date earlier than the close date is bad data and is not trusted** (it would show the note right after close): that date counts as blank. SME never shows the card or the note. **Answer states:** allotment date today or later = card (if its own gates pass); allotment date earlier than today = note; allotment blank, listing earlier than today = note; listing today or later = card; both blank or unreadable = card as before; a date before the close date = treated as blank. Clock: `istDateIso(new Date())` read in the server render; page ISR is 300 s, so the switch shows within 5 minutes of IST midnight. | 2026-12-16 | OD-176, OD-220 | `web/lib/utils/allotment-chance.ts` (`isAllotmentDone`, `isAllotmentCardIssue`), `web/components/ipo-detail/AllotmentChanceCard.tsx`; tests `allotment-chance.test.ts`, `AllotmentChanceCard.test.tsx` |
| OD-228 | *Decided by the coordinator as owner under Abhay's delegation (his words 14 Dec 2026 09:57Z: "as technical product manager, you take care of all these decisions"), 16 Dec 2026 (tracker row A31b; reserved od/228); design reviewed PASS by the independent design reviewer (reviews/20261216-D-A31b-2); reversible: the repair deletes rows the live reader rewrites when it reads the document again.* (Spec basis: OD-217 (a value that cannot be shown right shows blank), OD-157 (provenance of a removed row is retired), OD-107 (an admin-held list is left alone), OD-187 (root first), spec section 6.1; searched: bank, sponsor, escrow, public issue, ipo_intermediaries, joined.) **Decision.** The advertisement reader before PR 1714 (A31) joined several bank roles into one name ("Axis Bank Limited \u2022 Sponsor Banks : HDFC Bank Limited"). The reader is fixed and live on prod; the stored rows it wrote cannot be re-read (on prod the advert PDFs are purged and no page text was stored: 6 of 6 offender adverts, read 16 Dec 2026). A repair tool (`scraper/scripts/repair-bank-names.ts`, workflow `repair-bank-names.yml`) finds, on every slot and every IPO, each visible sponsor, escrow or public-issue bank row of a real IPO whose name holds a colon or a character other than letters, digits, space and & ( ) , ' . / - (`scraper/src/services/bank-name-shape.ts`, the nightly floor check d_intermediary_bank_names applies this rule and, since A31c, two more split-name signals the repair does not act on) and DELETES it, retiring its provenance to field_sources_retired. It never splits or rewrites the name: a joined name cannot be attributed to one role with certainty, so the role shows blank (awaited) rather than a guess. For some rows a correct leading bank name is lost with it and nothing on prod can refill it; that blank is permanent until a new read, and the full deleted name stays in the ledger and in field_sources_retired. **Widened 24 Dec 2026 (coordinator decision, tracker row E-c21-bank-names-after-1925):** scan misreads carry no odd symbol ("ICICE Bank Limited"), so a bank name is now stored only if it also passes the digit, bracket and neighbour-text tests and names a bank on SEBI's Bankers to an Issue or UPI issuer bank registers (`scraper/src/services/registered-issue-banks.json`, re-read with `scripts/refresh-issue-bank-register.mjs`); otherwise the role is blank and never corrected. The live write, the repair and the nightly check call one function (`scraper/src/services/bank-name-rule.mjs`); the repair's delete set is that function's refusals, and the nightly check also lists a refused name while its role is blank. The repair is applied only after the root fix is live and the dry run has been read. **Answer states:** name fails the rule -> row deleted; name passes -> untouched; BRLM, REGISTRAR, SYNDICATE and SUB_SYNDICATE rows -> never judged; hidden IPO -> untouched; list held by an admin -> not written, listed as HELD; re-run -> zero found. Dry run by default; apply needs `--expect-db`; prod apply only from a release/prod-* branch. | 2026-12-16 | OD-217, OD-157, OD-107, OD-187 | `scraper/src/services/bank-name-shape.ts`, `scraper/scripts/repair-bank-names.ts`, `.github/workflows/repair-bank-names.yml` |
| OD-217 | *Decided by the coordinator as owner under Abhay's delegation (his words 14 Dec 2026 09:57Z: "as technical product manager, you take care of all these decisions"), 14 Dec 2026 19:38 IST: "a value not backed by BSE, NSE or a document shows blank or awaited; never a wrong value" (the owner's decision test of 09:50Z: show only data that is correct, best and cannot mislead a visitor).* (Spec basis: OD-184 ("the source should be a credible source ... either BSE, NSE or the IPO own documents, not any other website, not even Chittorgarh"; Chittorgarh fills blanks and replaces only its own figures), OD-207 (a Chittorgarh-written lot that breaks the SEBI window is replaced from the page), OD-211 (precedent: a stored value with no provenance row is replaced by the page's figure, because nothing backs it), OD-197 (a collapsed band), §1.2 rows 4, 14 and 18 (a face value is not a price; a fixed price may equal the face value only when the issue is priced there); searched: face value, face_value, lot_size, lotSource, KEEP_OTHER_SOURCE.) **Amends OD-207 for the lot only: a stored `ipos.lot_size` that has NO `field_sources` row and breaks the SEBI window of its segment is replaced by the lot the row's own Chittorgarh detail page prints when that lot passes the window, with the same guards as OD-207 (not held, no document receipt, one unshared page id, page lot present and different). A lot owned by any other source (NSE, BSE, DOC, ADMIN, another label) is kept. A row whose stored cap equals its stored face value is not judged (its band is a mis-filed face value, the window test against it proves nothing); its lot waits for the band repair. Provenance CHITTORGARH, lineage `od: OD-217`, `method: CHITTORGARH_DETAIL_PAGE_REPLACE_UNTRACKED`. It runs only where `ENABLE_DETAIL_LOT_FILL` is on (staging; prod is the owner's switch).** **The face-value-as-band class is a repair of a retired writer, not a new rule:** a row whose price floor, price cap and face value are one number carries a mis-filed face value (the tool header of `repair-face-value-band-chittorgarh.ts`, lane C item 2 slice 6, 16 Sep 2026: "an ingestion path stored the face value as price_range_min AND price_range_max"; 5 rows then, provenance showed BSE wrote 2). The repair existed and was applied on staging only; production still holds two members (stanbik-agro-ltd 1000/1000, face value 1000; maruti-interior-products-ltd 10/10, lot 1000), measured 14 Dec 2026 by an API scan of 401 prod and 441 staging rows. The tool resolves the real issue price from Chittorgarh report 82 by company name (ambiguous or unmatched names are printed and never written) and the real face value from the detail page, each change with CHITTORGARH provenance. A new manual workflow `repair-face-value-band-chittorgarh.yml` makes it reachable (dry run default; prod apply only from `release/prod-*`; `blank_unsourced` blanks the band of an unresolved member, shown as awaited, per the owner's rule above). Why a replace by Chittorgarh is allowed here: the stored values have no backing and are contradicted by the issue's own listing, which is OD-211's reasoning. **Writer still possible?** `bse-scraper.ts` still reads an Offer Price as the band and has no face-value guard; no class member was created after the 16 Sep repair (0 of 842 current rows on either slot other than the two prod rows, both created before it), but absence of members is the only evidence. The nightly floor check `d_band_equals_face_value` (P2, one notify per member) turns a new member into a same-night failure under signal-ownership R4; a real issue priced exactly at its face value also matches the check and is read by a person, because the repair tool only writes where report 82 names a different price. **Answer states.** Class row, report 82 names exactly one price: band and face value written. Ambiguous or no match: nothing written (or the band blanked only with `blank_unsourced`). Row locked or admin-held: kept. Prod: the 10 ADMIN stamps the stuck-closed tool wrote on Stanbik on 13 Dec 2026 16:13 UTC (A52, PR 1705) are cleared first by the A52b repair (PR 1710). Reach: the daily band pass reads CLOSED rows and LISTED rows under 30 days (`ENABLE_LISTED_RECORRECT`, on for prod since 14 Dec 07:39 IST); older LISTED rows such as Stanbik (listed 2025-12-19) are reached only by the repair tool. | 2026-12-14 | OD-184, OD-207, OD-211 | `scraper/src/services/detail-registrar-fill.ts`, `.github/workflows/repair-face-value-band-chittorgarh.yml`, `scripts/lib/detection-floor-checks.mjs` (`checkBandEqualsFaceValue`), `scraper/tests/unit/services/detail-registrar-fill.test.ts` |
| OD-189 | Owner decision recorded 2026-12-13 (queued decision 2 on the workflows page, recommendation yes, accepted under his standing word of 2026-12-12 *"if you have any questions, go with your recommendation"* and his instruction to take ownership of building the new workflows, 17:15 IST). (Spec basis: OD-180 "from LISTED on the value is frozen"; OD-181 "each IPO is written at most once by this pass"; OD-187 root first; owner 2026-12-13 10:40 IST, only BSE, NSE or the IPO's own documents may overrule a stored value.) **SPEC CHANGE (class 3), amends OD-180 and OD-181 for `ipos.issue_size` only: the daily closed-row reconcile (OD-187) corrects the issue size of every CLOSED IPO, and, behind the flag `ENABLE_LISTED_RECORRECT`, of every IPO listed less than 30 days ago, against Chittorgarh's list (report 82), on every run, not once. After 30 days from the listing date the value is frozen and OD-75 stands.** The answer states of OD-181 stand unchanged: only a CHITTORGARH figure, or a T-452 repair value at ADMIN rank, is replaced; BSE, NSE, a document, an admin value and a value with no provenance row are kept; equal within Rs 0.005 cr is not written and not re-stamped; a stated total more than 10 times or less than a tenth of the stored value is left for review. The one-time tool keeps its freeze. Why: a late revision of the final total (and a total re-read after a document is later extracted) otherwise stays wrong on the row forever. | 2026-12-13 | §3.2 | `scraper/src/services/issue-size-report82-pass.ts` (called by the daily job) with `scraper/src/services/issue-size-report82-catch-up.ts` (`recorrect`); `scraper/tests/integration/issue-size-report82-pass.integration.test.ts` runs the pass on Postgres (dry run, correct, correct again, listed window, second run); the 400-day reference comparison counts issue-size differences |
| OD-190 | Owner decision of 2026-12-13 (queued decision 1 and the status rule on the workflows page, recommendation yes, accepted under his standing word of 2026-12-12 *"if you have any questions, go with your recommendation"* and his 2026-12-13 instruction to take ownership of building the new workflows). (Spec basis: OD-73 and OD-75; OD-188, Chittorgarh may refresh its own tentative listing date; spec section 3.2 status ladder, OD-83; the spec is silent on what makes an IPO LISTED.) **SPEC CHANGE (class 3): an IPO becomes LISTED only on evidence: a stored listing price (`ipos.listing_price_historical` or `listing_performance.listing_price`), or a listing date whose provenance label is NSE or BSE, or whose recorded witnesses include an NSE or BSE answer for the same date. A listing date written by Chittorgarh or a retired website is tentative: it never makes an IPO LISTED, and a row whose date has passed without evidence stays CLOSED. The Chittorgarh list scraper never writes LISTED. A row already LISTED is never walked back by this rule (the forward-only ladder, OD-83, still governs any backward move).** **Answer states:** exchange-labelled date, date arrived: LISTED. Exchange witness of the same date: LISTED. Listing price stored: LISTED. Chittorgarh or retired-website date only: CLOSED. Exchange witness of a different date: CLOSED. Date in the future: unchanged. Row already LISTED: kept. Why: measured on staging 2026-12-13, five CLOSED or LISTED rows carry a tentative Chittorgarh listing date that equals the close date or precedes it (antala-industries, shree-tnb-polymers, sai-urja-indo-ventures, ravita, integris-medtech); a passed tentative date flipped them to LISTED with no listing price. **Dependency:** the listing-performance updater also reads CLOSED rows whose listing date has passed, so the listing price (the evidence) can arrive for a row a website dated; until it or an exchange date arrives the row stays CLOSED. Not covered here, owed as follow-ups: the consolidator `status` write and the historical assembler are not yet gated by the same rule, and a nightly check for a CLOSED row 2 or more days past its listing date with no evidence. | 2026-12-13 | §3.2 | `packages/shared/src/utils/ipo-status-ladder.ts` (`hasListingEvidence`) used by `web/lib/services/status-updater-service.ts`; `packages/shared/src/utils/ipo-status-ladder-listing-evidence.test.ts` runs each answer state; `web/tests/unit/services/status-updater.test.ts`; the 400-day reference comparison counts listing-date invariants |
| OD-213 | *Decided by the coordinator as owner under Abhay's delegation, 2026-12-14 18:46 IST, on his test of 14 Dec 09:50Z: show only what cannot mislead a visitor.* (Spec basis: OD-190, OD-199, OD-206, OD-83; searched: close date, listing date, CLOSED, website date, determineStatus.) **SPEC CHANGE (class 3), amends OD-206 and OD-190.** Quoted: OD-206 *"A passed listing date with no close date and no evidence makes the target CLOSED (open on or before listing), never OPEN with no end"*; OD-190 *"Chittorgarh or retired-website date only: CLOSED"*. **New rule: a listing date that only a website stated never decides CLOSED; only a stored close date earlier than today does.** A row with no close date whose open date has arrived is OPEN (web status updater computeTargetStatus) and OPEN in the Chittorgarh list status (`determineStatus`); with no open date it is left as is (web) or UPCOMING (list). Every row with a close date keeps the date ladder. LISTED still comes only from evidence (OD-190). The accepted cost: an issue that closed but has no close date can read OPEN until a close date or an exchange date arrives; floor check `d_live_past_listing_date` names each such row and the new `d_closed_without_close_date` names any CLOSED row with no close date. Measured 14 Dec 2026 19:2x IST: prod 13 CLOSED, 0 without a close date; staging 13 CLOSED, 0. | 2026-12-14 | §3.2 | `web/lib/services/status-updater-service.ts`, `scraper/src/scrapers/chittorgarh-scraper.ts`, `scripts/audit-detection-floor.mjs`; tests `status-updater.test.ts`, `chittorgarh-scraper.test.ts`, `audit-detection-floor.test.mjs` |
| OD-230 | *Decided by the coordinator as owner under Abhay's delegation, 2026-12-16, from the design review of tracker row E-status-updater-prov (D-E-status-updater-prov-1, -2).* (Spec basis: OD-88 (every column a write sets carries its `field_sources` row), OD-73 and OD-83 (the forward-only status ladder compares a date row's time with the status row's), OD-131 (an ADMIN row is never taken over), section on the segment inference ('record the inference in provenance as a derived value, never as a scraped one'); searched: status provenance, field_sources status, derived.) **Clarification of OD-88, not a narrowing.** The web status updater (`web/lib/services/status-updater-service.ts`, called by the scraper's status job and the admin route) derives `ipos.status` from the open, close and listing dates. **Rule: each flip it makes refreshes the `(ipos, '', status)` `field_sources` row in the same transaction: `previous_value` = the old status, `previous_source` = the stored source, `updated_at` = the database clock, `updated_by` = SYSTEM_STATUS_UPDATER, and `data_lineage` gains `{lastFlip:{by:'status-updater', from, to}}` (history, replaced at the next flip). The row's `source` and `confidence` are NOT changed** (the source enum has no derived label, and a new one would change every rank rule; the derivation is recorded as lineage). **Answer states:** row present and not ADMIN = refreshed; row ADMIN = untouched (guard in the UPDATE's WHERE); row absent (old rows, no backfill, E-fl-prov decision of 16 Dec 2026) = the flip proceeds, nothing is created, counted `statusProvenanceMissing`; the flip's transaction fails = neither table changes, counted `failedFlips`, the other flips proceed. **Effect on readers:** the ladder's newer-than-status test (OD-83) reads the real flip time; the time-based consolidation rule for same-rank sources lets a scrape taken before the flip lose to it. **Detection:** floor check `d_status_row_older_than_driving_date` (an OPEN or CLOSED IPO whose status row was written before its open or close date). | 2026-12-16 | OD-88, OD-73, OD-83, OD-131 | `web/tests/unit/services/status-updater-provenance.test.ts`, `scripts/tests/audit-detection-floor.test.mjs` |
| OD-232 | **SPEC CHANGE** amending OD-208 and OD-222. *Decided by the coordinator as owner under Abhay's delegation, 2026-12-16 16:07 IST (tracker row E-fl-otherdoc, parent A11); reversible: the repair clears values and deactivates one document, both re-readable.* (Spec basis: OD-208, OD-222, OD-177, OD-196, OD-131, OD-187 and the owner decision test 'when a value is uncertain, show blank/awaited, never a guess'; searched: shared sha256, UNDECIDED, no page text, uncertain owner, blank.) **Rule.** For a shared-bytes pair whose two copies have no cover text, when OD-222's value evidence leaves a copy UNDECIDED (the other IPO's other documents have no stored text, or fewer than 2 distinct facts match) and none of the distinctive values (OD-222's evidence columns: company description, compliance officer, email, phone, address, objectives) that copy's document wrote is printed in this IPO's own other documents (`ownHits` empty), and the document wrote at least one value there, the copy is FOREIGN `by uncertain_owner`: the repair clears the values it wrote, retires their provenance, reopens their plan rows, deletes its receipts and deactivates it, exactly as for any FOREIGN copy. The fields stay blank/awaited until a source confirms them. **Answer states.** other IPO has no text, no own hit, values written: FOREIGN; fewer than 2 facts, no own hit, values written: FOREIGN; any own hit (mixed document): UNDECIDED; the copy wrote no value: UNDECIDED; text exists and 2+ facts match with no own hit: FOREIGN `value_match` (OD-222, unchanged); a value this IPO's own other documents agree with, an admin-held, hidden or scraper-locked value: kept (repair, unchanged). `ownHits` is now read even when the other IPO has no text. **Cost accepted.** Both copies of a pair can be FOREIGN, and a true owner whose own documents do not confirm a value loses it until another source supplies it. Quoted text overridden: OD-222 'so both copies are never FOREIGN'; OD-208 'Everything else is UNDECIDED and is listed, never repaired'. **Apply both halves together:** when both copies of a pair are FOREIGN, apply with `--all` or both slugs; deactivating one copy removes the pair from the finder, so a one-sided apply would leave the other copy's values showing. Expected comparison effect: the `ipo_details` detail fields and `ipos.companyDescription` of the blanked copy go blank (Kanohar's reference-diff line may move from DIFFER 300 vs 60 to BLANK). Fix kind: REPAIR of a retired writer (documents read before page text was stored, 10 Sep 2026; their live-path root fixes are PR 1575/OD-177 and PR 1628/OD-196, and OD-222 is repair-only); the decision `decideUncertainOwner` stays under `scraper/src/services/` shared with the pair finder. | 2026-12-16 | OD-208, OD-222, OD-177, OD-196, OD-187 | `scraper/src/services/shared-bytes-owner.ts`, `scraper/src/services/foreign-document-repair.ts` |
| OD-235 | **SPEC CHANGE (class 3)** amending OD-182 and OD-185. *Decided by the coordinator as owner under Abhay's delegation, 2026-12-16 19:50 IST, after ICICI Prudential Asset Management (open 12 Dec 2025, Chittorgarh page 2525): the stored row (name "ICICI Prudential Asset Management Company Limited", ISIN INE346A01027) never got its page link because the list prints "Asset Management (ICICI Prudential AMC)" and no folded name matched, and the 400-day comparison listed it as missing.* (Spec basis: OD-182 a page link needs the folded name AND the open date; OD-185 the one-day-early window; §2.3.3.1 part 3 and OD-71/OD-83 a shared ISIN proves the same company, not the same offering, so a date test stays; OD-69 a name alone never joins two records; searched: ISIN, page link, NO_NAME_MATCH, missing row.) **When no list row folds to a stored row's company name, a list row that prints the SAME ISIN (report 82 `~isin`) counts as its candidate page, and the unchanged OD-182/OD-185 date tests then decide: same open day, or the whole window one day early, one page, no other row reaching it. A name that folds to a list row still wins; the ISIN is never used when a name matches. The 400-day comparison and the missing-row list use the same rung (the comparison also requires the open dates within one day). The ISIN must be a well-formed 12-character ISIN; the link writes no value.** **Answer states:** same ISIN and window agrees, one page: linked (reason says ISIN). Same ISIN but the window differs (a re-listed offering): OPEN_DATE_DIFFERS, not linked. ISIN differs, blank, or malformed on either side: unchanged (NO_NAME_MATCH). Two stored rows reach the page by ISIN, or one by name and one by ISIN only (a probable duplicate row): neither linked, left for review. The OD-211 close-date rescue is a name-rung rule and does not run on the ISIN rung (an unwitnessed wrong open date on an ISIN-reached page stays OPEN_DATE_DIFFERS). The decision stays `planPageLinks` under `scraper/src/services/`, shared by the reconcile and the hand tool. | 2026-12-16 | OD-182, OD-185, OD-71, OD-83, OD-69, OD-187 | `scraper/src/services/chittorgarh-page-link-plan.ts`, `scraper/src/services/missing-row-plan.ts`, `scripts/lib/reference-diff.mjs` |
| OD-236 | **SPEC CHANGE (class 3)** amending OD-201 (and OD-184's reading of it). *Decided by the coordinator as owner under Abhay's delegation (his words 14 Dec 2026 09:57Z), 16 Dec 2026 20:28 IST, tracker row E-bse-ref-lot-blank; reserved od/236; after Abhay asked 'Can't you get the lot size from chittorgarh.com'.* (Spec basis: OD-201, OD-184, OD-207, OD-223, OD-57(b), §1.2 Appendix A row 4, §6.1; searched: lot_size, lotSize, MAINBOARD, detail page, fill, blank, NOT_SME.) OD-201 filled a blank lot of an SME row only, on the reading that no real mainboard row needed it. Measured 16 Dec 2026 on production (public API, 439 rows): 18 LISTED MAINBOARD rows have no `lot_size` and no `lotSize` provenance row from any source (17 real, plus the junk row A25); the Chittorgarh page of each prints a lot, and lot x stored band cap is 14,280 to 15,000 for all, inside the mainboard window; 15 of the 18 have no document at all, EAAA (lot 9) has a price-band ad whose lot the extractor did not pass. **Decision.** The Chittorgarh detail page of a CLOSED or LISTED row of segment SME **or MAINBOARD** may FILL a blank `lot_size`, with every other OD-201 guard unchanged: never replaces a stored lot; kept out when admin-held, write-locked, protected, ADMIN-sourced blank (OD-223), an active document receipt covers the lot, the page id is shared, the link is unsafe (OD-204), there is no settled band, or lot x band cap fails the lot-economics window of its own segment (`lotEconomicsViolation`). A row with no segment is still not filled (verdict NO_SEGMENT, was NOT_SME). The owner order of OD-184 is kept: a BSE, NSE or document value outranks this fill (conf 60 CHITTORGARH, replaced by any later rank-1 to rank-3 value as before); the matrix source order is not changed. Same flag as OD-201 and OD-207, `ENABLE_DETAIL_LOT_FILL` (on for staging, off on production until set). **Second root cause fixed with it:** the pass's own lot reader only knew the old table markup (`<td>` cells) and returned nothing on the page Chittorgarh prints today (key-stats list, `ipo-stat__value`), so even an SME fill could not fire; it now also reads that markup, anchored on the same `title="Lot Size"` label, one unambiguous value (real fixture `scraper/tests/fixtures/chittorgarh/eaaa-india-alternatives-key-stats-2026-12-16.html`). Answer states: page lot present, one value, in window, blank stored lot -> FILL; page absent, ambiguous, 1, or fetch failed -> keep blank; page lot out of window -> keep blank and name the slug. After the live path ships, one repair run of the same pass over all blank mainboard lots (17 expected to 0, A25 excluded); the nightly 400-day comparison `lot_blank` count is the detection. | 2026-12-16 | OD-201, OD-184, OD-207 | `scraper/src/services/detail-registrar-fill.ts`, `scraper/tests/unit/services/detail-registrar-fill.test.ts` |
| OD-237 | **SPEC CHANGE (class 3)** amending the fresh/OFS fill of OD-85/OD-180 (report 82). *Decided by the coordinator as owner under Abhay's delegation (his words 14 Dec 2026 09:57Z), 16 Dec 2026 21:36 IST, tracker row E-fresh-ofs-unverified; reserved od/237; decision test: a value we cannot verify shows blank.* (Spec basis: OD-85, OD-180, OD-184, OD-57(b), OD-131, §1.2 Appendix A row 3 (`fresh + OFS = total ±0.5%`), OD-204; searched: fresh_issue, ofs_issue, freshIssue, report 82, reconcile, CRITICAL conflict.) The fill reconciled the report's split with the issue amount of the SAME report, which proves the report agrees with itself and nothing more. Measured 16 Dec 2026 on production (run 49838035188), kanohar-electricals-ltd: split 3,000,000,000 + 7,557,400,000 = 10,557,400,000 = `ipos.issueSize`, which is itself CHITTORGARH-owned (an NSE value 10,712,144,040 was replaced on 8 Sep) while an unresolved CRITICAL conflict holds Chittorgarh 10,557,400,000 against NSE 7,027,688,926. **Decision.** The report-82 fill, and the OD-180 replacement of its own earlier pair, write `fresh_issue` and `ofs_issue` only when ALL hold: the stored `ipos.issue_size` exists; its provenance source is an exchange (NSE, BSE), a document (DRHP, the scraper_source that stands for every offer document) or ADMIN, OR it is CHITTORGARH-owned AND `field_sources.witnesses` for `ipos.issueSize` holds a SUPPLIED NSE, BSE, DRHP or DOC answer with a value (an independent reading; a Chittorgarh size equal to the split is self-agreement and never counts, and a `DOCUMENT_VALUE_STORED` credit has no value and may predate a later value change, so it never counts), in which case the band is judged against that witness value (coordinator ruling 17 Dec 2026 08:21 IST, row E-fresh-ofs-unverified; witnesses exist only where `ENABLE_VERDICT_WRITER` is on); (fresh + OFS) / issue size lies in 0.80 to 1.05 (the report's split is the NET public offer, an exchange size is shares x price floor and a document size is gross, so the two are never equal: measured 16 Dec 2026 on the public API over 430 stored splits, the ratio is 1.00 for 162 rows, 0.95 for 236 SME rows, 0.826 lowest, 1.114 highest); and no unresolved CRITICAL `data_conflicts` row exists for `ipos.issueSize`. Otherwise the split is left blank and counted by verdict (`withheldByIssueSize`: NO_ISSUE_SIZE, ISSUE_SIZE_NOT_VERIFIED, ISSUE_SIZE_CONFLICT, SPLIT_OUTSIDE_ISSUE_SIZE_BAND). A document value (filing persister) is unchanged and still outranks. Answer states: size exchange-owned and equal, no open CRITICAL -> write; no size, size Chittorgarh-owned with no independent witness, no provenance row, size outside the band, open CRITICAL -> blank; a row that already keeps its value is not judged by this guard; admin holds and links of OD-204 apply as before. A stored pair this fill wrote earlier that fails the guard is blanked by a one-time repair (counts before and after), because Kanohar-class rows keep the unverified split for ever otherwise. Detection: the repair's dry run lists the class; the withheld counters are in the fill's end-of-run log line. | 2026-12-16 | OD-85, OD-180, OD-184 | `scraper/src/services/fresh-ofs-issue-size-guard.ts`, `scraper/src/services/chittorgarh-fresh-ofs-fill.ts`, `scraper/src/services/chittorgarh-issue-type-job.ts` |
| OD-238 | **SPEC CLARIFICATION (class 2, extends OD-175 to stored rows)**. *Decided by the coordinator as owner under Abhay's delegation, 16 Dec 2026, tracker row A12; reserved od/238; decision test: a wrong allotment date shows blank, never a guess.* (Spec basis: OD-175, OD-73, OD-131, OD-223, §5.3 date ordering rule, `sanitizeIpoDates`; searched: allotment, date ordering, sanitizeIpoDates, isDateSequenceCoherent.) The write boundary (`sanitizeIpoDates`) only judges a date set when a date write arrives, so a stored row whose sequence broke AFTER the write is never re-judged. Measured 16 Dec 2026 on production (audit run 49799212734, provenance run 49857687176): Ravita Engineering (close 2026-10-16, allotment 2026-10-16), Green Asia Impex (close 2026-10-01, allotment 2026-09-29), Acme India (close 2026-10-06, allotment 2026-10-06), every allotment date written by the retired MONEYCONTROL source. **Rule:** the daily closed-row reconcile runs the same `sanitizeIpoDates` over every stored CLOSED and LISTED row (step 6, `scraper/src/services/date-sequence-heal.ts`). When the only change it asks for is the allotment date, the date is blanked (the field refills from a source through the normal fill tools) if its writer is retired, untracked or Chittorgarh and it is neither admin-edited nor held. Any other change (open, close or listing date), an exchange- or document-owned allotment date, an ADMIN value and a held value are never written; each is named in the review list as `slug:dateSequence:VERDICT:fields`. The value-less provenance row stays (OD-131, OD-223). No flag: the rule only removes a value the write boundary already refuses. Detection: the audit hard check `Date ordering (open<=close<allotment<listing)` (consumer: audit-readings) stays the independent check; the heal's counts and review list are in the reconcile's end-of-run log lines. | 2026-12-16 | OD-175, OD-73, OD-131, OD-223 | `scraper/src/services/date-sequence-heal.ts`, `scraper/src/scheduler/closed-row-reconcile.ts`, `scraper/src/utils/validators.ts` |
| OD-233 | **SPEC CHANGE (class 3)** amending OD-209, OD-69 and OD-94 for typo-name twins. *Decided by the coordinator as owner under Abhay's delegation, 2026-12-16 19:31 IST (tracker row E-typo-twin; Spec basis: §2.3.3.1, OD-209, OD-69, OD-94, OD-68, F-55; searched: typo twin, misspelt name, exchange identity.)* Two visible rows that are one IPO under a misspelt name and share no CIN or ISIN (prod: global-ocean-logistics-india and global-ocean-logistics-inda-ltd) are merged by the daily duplicate sweep when: same segment and offering type, neither row ended, hidden or locked, close dates within one day, equal listing dates (or both blank), names at least 0.9 similar after folding legal suffixes, and exactly ONE of the two rows carries an exchange identity (ISIN, NSE symbol or BSE scrip code). That row SURVIVES; if both or neither carry one the pair is a HOLD named to the owner, never guessed. The exchange row's open, close and listing dates win (EXCHANGE_OWNED), so the one-day gap in open or close date is not a refusal for this class only. Every other field keeps the value with recorded provenance; where the two disagree and neither has provenance the field is left blank and awaited. The dropped row must hold no reader-facing child data (OD-209 e), a dump is written first by the merge itself (ipo_merge_log, reversible by --unmerge), and every merge or hold is posted to the Notifier. Merge-gate states (amending OD-69/OD-94 and #672 for this class only): the folded-name refusal is waived because the typo is the point (names must still be 0.9 similar and within 3 edits); the one-day open and close gap is waived and the survivor's dates stand; a well-formed exchange identity means a valid ISIN, a non-placeholder NSE symbol or a 5-6 digit BSE scrip code, never a placeholder (NA, -, 0); two different well-formed CINs = NOT_TWINS; issue size or price band that disagree between the two rows is NOT a refusal and NOT a guess: the survivor keeps the value only if it has recorded provenance, otherwise the field is blanked and awaited (the dropped row's value is carried only if it alone has provenance), and every such blank is named in the merge notice. *Amendment 2026-12-17 (row E-typo-twin-blank-field-w1): a price band is one unit. It stands only when every end it holds is recorded on ONE row (the survivor, or else the dropped row); a band with one end sourced on one row and the other end unsourced or sourced only on the other row is blanked at both ends and awaited, because a half band misleads. A blanked field's survivor provenance row is deleted in the same transaction (the merge log's fieldSourcesBefore restores it on unmerge), and the merge is refused for re-planning if the survivor's recorded sources for these fields changed between the plan and the row lock.* *Amendment 2026-12-17 (row E-typo-twin-admin-band, decided by the coordinator, 17 Dec 01:06 IST): a value or marker recorded as ADMIN on either row is never blanked, replaced or deleted by this rule; when a price band or issue size cannot stand as one unit without losing an ADMIN end, the pair is held for review (the merge is refused, owner notified) instead of merging that field.* Answer states: one exchange identity, all checks hold = MERGE; both or neither exchange identity = HOLD; dates more than one day apart, other segment or offering type, ended/hidden/locked = NOT_TWINS; dropped row has child data or the merge is refused = HOLD or REFUSED, owner notified. Flag ENABLE_TYPO_TWIN_MERGE, ON staging, OFF on prod until the owner sets it. | 2026-12-16 | §2.3.3.1 | `scraper/src/services/typo-twin-plan.ts` (pure plan, this PR); the merge gate and sweep wiring follow in the next PR; check `d_typo_twin_pair`; tests `typo-twin-plan.test.ts` |
| OD-234 | **SPEC CHANGE (class 3)** amending OD-199 and OD-206 (OD-190 stands). *Decided by the coordinator as owner under Abhay's delegation, 2026-12-16 19:46 IST, after the staging listing-existence reading (run 49815716673, 16 Dec 2026): of 8 LISTED rows resting on the 30-day rule alone, NSE and BSE both answered with their lists up that Twinkle Papers and Sri Priyanka Geo Commex are not listed; Pine Labs, Groww, Maruti Interior and Net Pix are; two InvITs are another class.* (Spec basis: OD-190, OD-199, OD-206, OD-83, S2 witnesses (`field_sources.witnesses`), rule 10 answer-state table; searched: LISTED evidence, aged, listing existence, not listed, witness.) **Decision.** OD-199's 30-day acceptance is a guess, and two fresh exchange answers outweigh it. The daily listing-existence read records, as a witness on the listing date's `field_sources` row, `{source: NSE or BSE, value: null, outcome: NOT_LISTED, at}` for each exchange whose list was up and complete and did not hold this issue (a name, symbol, ISIN or scrip-code match that `hitConflict` accepts). `hasListingEvidence` then refuses the aged-date rule (and only that rule) when BOTH exchanges hold a NOT_LISTED witness no older than 7 days. A listing price, an exchange-stated listing date or an exchange witness carrying the same date still count as before, whatever NOT_LISTED says. A stored LISTED row is not walked back (OD-83, status updater line 'a lost witness never walks a LISTED row back'); the reader sees the label "Listing not confirmed" in place of the Listed chip and the listing facts, and the status text stays out of the Listed filter count. A row not yet LISTED does not become LISTED on the aged date while the answers stand. Offering types other than IPO (InvITs, REITs, trusts) are another class and are not read. **Answer states per issue.** FOUND_ON_EXCHANGE = no witness is written (the exchange-stated evidence follows from the normal read), the aged rule counts as before; NOT_FOUND on NSE and on BSE, both lists up with at least their minimum row counts = two NOT_LISTED witnesses; one exchange not found and the other found, FOUND_CONFLICT (a hit naming another company or a listing date outside the issue's window), UNDETERMINED (a list unavailable, short or ambiguous) = NO witness written and an older one is not renewed (UNREAD: the rule behaves exactly as before, fail open); a NOT_LISTED witness older than 7 days = UNREAD; a later exchange FOUND or an exchange-stated listing date = the label disappears at the next read. Reads run daily and every write is the witness only, never `ipos.status`, `ipos.listing_date` or a price. Nightly floor: `d_listed_by_aged_rule_only` keeps listing every LISTED row on the aged rule alone; a new check `d_listed_but_not_on_exchange` lists LISTED rows with two fresh NOT_LISTED witnesses until the exchanges list them or an admin decides. No GMP anywhere (OD-172). | 2026-12-16 | §2.9 | `packages/shared/src/utils/ipo-status-ladder.ts` (rule, this PR); `scraper/src/services/listing-existence-verdict.ts` and the daily witness write, the floor check and the web label follow in the next PRs; tests `ipo-status-ladder-listing-evidence.test.ts` |
| OD-239 | **SPEC CHANGE (class 3)** amending OD-76 and OD-179. *Decided by the coordinator as owner under Abhay's delegation, 2026-12-16 22:55 IST (OD-239 reserved on the tracker, approved), on the proof of prod run 49852224923 (read-only plan-readings): 376 of 445 prod IPOs are LISTED with no `ipos.sector` plan row although 377 of them hold an active Chittorgarh page key, so sector is filled on 47 of 445 (floor `j_sector_populated`). Spec basis: OD-76 plans an IPO only when it has none; OD-179 says a generated row carries no `next_due_at` and never makes an IPO due; OD-81 event (4) picks an IPO once for a row that became due after the last attempt; OD-56 and section 2 forbid a timer.* **(1) The closed-IPO job reconciles the plan of every IPO it resources, not only an IPO with none: the one planting function inserts the keys the current manifest ranks for the IPO and the IPO lacks, re-ranks a non-SUPPLIED row only on a real order change, and never touches a SUPPLIED row. (2) Once per nightly run, before selection, the job runs the same planting function over every visible LISTED or CLOSED IPO that already has a resourcing row. A row that pass INSERTS is stamped `next_due_at = now` (UTC), so under OD-81 event (4) the IPO is picked once, inside the same ten-a-night cap, and the ordinary walk asks the row. A row that already existed is never stamped by this pass.** Why: a field added to the manifest after an IPO was planted (here sector) never reached closed or listed IPOs, because the plan was generated once and a DONE IPO is never picked again. **Answer states:** (1) the manifest ranks a field the IPO has no row for: row inserted, stamped due, IPO picked once, then asked by the ordinary walk; (2) the IPO already holds every ranked row: nothing written, nothing stamped, not picked; (3) the planter throws for one IPO: that IPO is logged and skipped, the pass continues, the next night retries; (4) the whole pass throws: logged, selection runs without it; (5) the field's source later gives no value (Chittorgarh page prints none): the row settles NOT_PRINTED or stays NAY by the existing walk rules and the stored value stays blank, never guessed; (6) a SUPPLIED row: never touched; (7) hidden IPOs and IPOs closing today are not in the pass. Nightly cap stays ten (coordinator ruling 2026-12-16 22:34 IST, source load); a one-time catch-up repair for the 376 calls the same planting code, rate-limited the same way, dry run first, after PR 1864 is live. | 2026-12-16 | §6.1 | Prod run 49852224923: 376 LISTED IPOs without a sector plan row. Code: `scraper/src/scheduler/closed-ipo-job.ts` (`resourceClosedIpo` always plants), `scraper/src/scheduler/closed-ipo-plan-reconcile.ts`, wired in `scraper/src/index.ts`. Tests: `closed-ipo-plan-reconcile.test.ts`, `closed-ipo-job-plan-then-walk.test.ts`, integration `closed-ipo-plan-reconcile.integration.test.ts`. Detection: floor `j_sector_populated`. |
| OD-240 | **SPEC CHANGE (class 3)** amending OD-164(e) and OD-73 (Item 43 round 2). *Decided by the coordinator as owner under Abhay's delegation, 2026-12-16 23:31 IST (od/240 reserved, option (a) approved), tracker row E-fin-kpi-stale; decision test: a value that is out of date shows the page's current value, never the old one.* (Spec basis: OD-73, OD-164(e), OD-167, OD-154, §2.4 provisional fetch; searched: roe, ronw, debtToEquity, preIpoEps, sameSourceRefresh, KPI, financial_data.) Measured 16 Dec 2026 on staging: 9 of 69 LISTED IPOs with stored KPI values differ from their Chittorgarh page (Integris Medtech roe 5.35 / ronw 1.48 / preIpoEps 6.52 against 12.63 / 7.47 / 26.92; Ravita roe 128.31 against 48.90). Every one is provenance CHITTORGARH, written once while the IPO was UPCOMING or OPEN (the document rank answered NOT_AVAILABLE_YET), and never replaced, because the matrix gave these fields no same-source refresh, so CHITTORGARH-vs-CHITTORGARH kept the stored value. **Decision.** For `financial_data.roe`, `ronw`, `debt_to_equity`, `pre_ipo_eps`, `post_ipo_eps`, a newer CHITTORGARH value replaces the stored value when the stored value's source is also CHITTORGARH (`sameSourceRefresh` limited to CHITTORGARH). A document (DRHP) or ADMIN value is never replaced by it (OD-73 stands; the sources differ, so the rank decides). The walk keeps re-asking these fields while the document rank has not answered (§2.4), so a republished table is picked up on the next pass. Plan-row states: while the document rank answers NOT_AVAILABLE_YET the row stays open and the next pass refreshes the value (covered). If the document rank answers NOT_PRINTED, CHITTORGARH becomes the SUPPLIED winner, the row is terminal and a page republished afterwards is NOT picked up by the walk (NOT covered by this decision; the one-time repair of stored rows re-reads the page for it, and the staging plan-row reading owed after the 07:00 17 Dec train counts how many stale rows are in this state; a non-zero count opens its own row for a re-pick of terminal KPI rows). Answer states: stored CHITTORGARH, page prints a different value -> replace; stored CHITTORGARH, page prints the same -> unchanged; stored DRHP or ADMIN -> kept, the page value is a witness; page prints no table or the fetch fails -> stored value kept, no write. Detection: `kpi_stale_vs_chittorgarh` in `scripts/audit-reference-diff.mjs` (CLOSED or LISTED IPOs; a value matching no cell of the latest 31-March column is named by slug; a page that cannot be read is named as `kpi_page_unread` with its cause, never counted as a pass), consumed nightly by `reference-diff-guard.yml`. | 2026-12-16 | OD-73, OD-164, OD-167 | `scraper/src/config/field-priority-matrix.ts`, `scripts/audit-reference-diff.mjs`, `scripts/lib/reference-diff.mjs` |
| OD-241 | **SPEC CHANGE (class 3)** amending spec rows 61-66 and OD-205 ("no rank 2: printed only in the filing"). *Decided by the coordinator as owner under Abhay's delegation, 2026-12-17 08:23 IST (od/241 reserved), tracker row A53; decision test: a blank registered office helps no reader, and a value the IPO's own page prints cannot mislead.* (Spec basis: rows 61-66, OD-96, OD-154, OD-205, OD-158; searched: company_address, companyAddress, registered office, issuer address, company_city, company_pincode.) Measured 17 Dec 2026 on prod (public API, 435 non-UPCOMING IPOs): 378 blank, 57 filled by the document path (E3), 185 of the blank hold a document and wait for the 3-per-cycle re-read, 193 hold none; 369 of the 378 carry a Chittorgarh page link and every such page prints a structured issuer record (infrax-renewable page 3163: `402-403, R K Prime 2, Mahapuja Dham Chok, 150 Feet Road, Malviyanagar`, Rajkot, Gujarat, 360004, +91 7874074000, investor@infraxrenewable.com). **Decision: CHITTORGARH is rank 2 for the six `ipo_details` columns `company_address`, `company_city`, `company_state`, `company_pincode`, `company_phone`, `company_email`, below the offer document, fill-only.** (1) Only a BLANK column is filled; a value written by a document, an admin or any other source is never touched, and an admin hold or a hidden IPO is left alone. (2) An offer document always wins: a later RHP, DRHP or PROSPECTUS read replaces a value whose provenance is CHITTORGARH, whatever its type (`dropIssuerOutranked`); the OD-154 order between documents is unchanged. (3) Store only what the page prints, no inference: the address is the page's own address lines joined with `, ` (never plus city or pin code); a blank, a placeholder (`N/A`, `-`), a pin code that is not 6 digits, a malformed email or two different records on one page answer absent or refused, and the column stays blank. (4) The page must name the same company as the stored row (folded name compare); a page of another company is skipped and listed by slug. **Answer states** (the page's answer, per column): prints a valid value = fill if blank; prints nothing or a placeholder = stays blank, goes to the back of the queue and is not re-read for 20 h; prints an invalid value = refused with the reason, stays blank; page unreachable or HTTP error = that row failed: it goes to the back of the queue and is not re-read for 20 h, named in the log, and the step fails only when it is systemic (at least 3 pages read in the cycle and at least half of them failed; amended by E-A53-followups, 17 Dec 2026, coordinator as owner); page names another company = skipped, not re-read for 20 h. **Accepted difference, in plain words:** the page can print the corporate office where the offer document prints the registered office (panchatv-bharat: page `Gandhi Nagar, East Delhi`, RHP `Rohini, North West Delhi`); the document replaces it as soon as it is read, and until then the reader sees the page's address rather than a blank. **Live path:** one step in the due-step cycle (`aggregator:CHITTORGARH_ISSUER_CONTACT`, every aggregator interval, all statuses, 25 pages per cycle, least recently tried row first: open and upcoming IPOs lead with 5 of the 25 reads kept for other issues, newest open date first among rows never tried. *Amended 23 Dec 2026 by the coordinator as owner, rows E-contact-fill-memo-cadence and E-market-maker-unreadable-rows: the step runs about once a day, so the earlier 24 h and 6 h waits had expired by the next run and the same 25 unreadable rows were read for ever.*) serves new IPOs and the stored rows alike; the walk's CHITTORGARH rank serves the same reader when the child-table writer is on. Detection: `issuer_address_blank` in the 400-day comparison and the prod guard. | 2026-12-17 | rows 61-66, OD-96, OD-154, OD-205 | `scraper/src/scrapers/chittorgarh-detail-issuer-contact.ts`, `scraper/src/services/chittorgarh-issuer-contact-fill.ts`, `scraper/src/services/filing-persister.ts` (`dropIssuerOutranked`), `scraper/src/services/field-plan-walk-chittorgarh-fetcher.ts`, `docs/design/field-source-resolution.spec.mjs` |
| OD-242 | **SPEC CHANGE (class 3)** amending OD-81, OD-179 and OD-171. *Decided by the coordinator as owner under Abhay's delegation, 2026-12-18 09:57 IST (OD-242 reserved on the tracker, approved), on the proof of prod Plan readings runs 50221225806 and 50221559474 (read-only): 151 DOC rank-1 CHECK_FAILED rows on 23 LISTED IPOs hold a value record newer than their last attempt, none attempted since (attempts 0); 146 pass OD-171's own predicate (document-type family, not held-read current, not claimed, not hidden) and are offered by no job. Spec basis: OD-171 re-opens a non-settled DOC-ranked row once when a newer document record answers it, but only inside a walk; OD-81 lists the events that re-pick a LISTED or CLOSED IPO (stage change, new document first seen, ranking change) and a re-read of a document already stored is none of them; OD-179 adds the reopened-row event; the data job's PASS 3 walks only the IPOs its document cycle selects (live window, open document rows); OD-56 and section 2 forbid a timer.* **(1) A re-read document is a re-pick event: a visible LISTED or CLOSED IPO, closed before today, is due again, whatever its last outcome, when one of its documents (active, COMPLETED) was re-read after BOTH the closed-IPO job's last attempt on it AND the last attempt of a non-settled (PENDING, NOT_AVAILABLE_YET, CHECK_FAILED) plan row that names DOC among its ranks, and that document holds a non-empty value record for that row's field. (2) The closed-IPO job's walk receives the same document-type table and fetcher-change marker the data job's PASS 3 does (`buildFieldPlanWalkReopenDeps`), so OD-171's claim leg runs there and the ordinary walk applies the exact OD-171 predicate.** Answer states: a re-read with a record for another field, an empty value, or a SUPPLIED row picks nothing; a pick whose walk finds the document type outside the field's family asks nothing and costs one slot once; the job's new `last_attempt_at` is later than the re-read, so the event fires once per re-read, never on a timer, and stays inside the ten-a-night cap. Known limits (follow-up): an attempt the walk budget cuts before the receipt leg consumes the event until the next re-read; the selection omits OD-171's fetcher-change branch and the document-type family filter. Why: the re-read of a LISTED IPO's document runs in extraction, not in a walk, so nothing re-asked the fields it answered. | 2026-12-18 | §6.1, OD-171 | Prod Plan readings runs 50221225806 and 50221559474 (DOC_RANK1_NEWER_ROWS: 151 rows / 23 IPOs). Code: `scraper/src/scheduler/closed-ipo-job.ts` (event 5), `scraper/src/services/field-plan-walk-deps.ts` (`buildFieldPlanWalkReopenDeps`). Tests: `closed-ipo-job.test.ts`, integration `closed-ipo-receipt-reread-selection.integration.test.ts`. Detection: floor `doc_rank1_unanswered_with_offer_doc`, plan-readings `DOC_RANK1_BY_RECEIPT_CLASS`. |
| OD-243 | **SPEC CHANGE (class 3)** amending OD-236 and OD-184. *Approved by the coordinator under Abhay's standing delegation, 18 Dec 2026 11:02 IST (tracker od/243, row E-upcoming-lot-face-blank), and confirmed by Abhay on the decision card of 18 Dec 2026 11:14 IST.* (Spec basis: OD-236, OD-201, OD-184, OD-223, OD-207, §1.2 Appendix A rows 4 and 18, §2.4 provisional value, §6.1; searched: lot_size, face_value, faceValue, UPCOMING, MAINBOARD, detail page, fill, blank, NOT_PUBLISHED_YET.) OD-236 let the Chittorgarh detail page fill a blank lot of a CLOSED or LISTED row; the field manifest ranks only DOC, BSE, NSE for a MAINBOARD `ipos.lot_size` and `ipos.face_value`, so a live IPO whose price band is out, but whose exchange and document values are not yet published, shows a blank. **Decision.** The Chittorgarh detail page of a row of segment SME or MAINBOARD may FILL a blank `lot_size` when the row is UPCOMING or OPEN (CLOSED and LISTED unchanged, OD-236), and a blank `ipos.face_value` in ANY status. Blank only, never replace. Every OD-201 and OD-236 guard stays: not admin-held or write-locked, not a blank an ADMIN cleared, no active document receipt for the field, one unshared page id, a safe link (OD-204), a settled price band for the lot, and the lot x cap window of the row's own segment. A face value must be one of {1, 2, 5, 10} (§1.2 row 18); another printed value, or none, keeps the blank. Provenance CHITTORGARH, confidence 60, lineage `tool=detail-registrar-fill, od=OD-243`. Same flag as OD-201 (`ENABLE_DETAIL_LOT_FILL`, on for staging, off on production until set). The registrar fill stays CLOSED and LISTED only; live rows are read first in the pass. Answer states: page prints one allowed value and every guard passes -> FILL; a value already stored by any source -> keep; page prints none, an unallowed face value, two lots, a lot of 1, or the read failed -> keep blank; lot x cap outside the window -> keep blank and name the slug; no band -> the lot waits (a face value still fills). **Why ranking Chittorgarh last is safe here.** A later DOC, BSE or NSE value outranks the fill through the normal write door (CHITTORGARH is the lowest rank for both fields and carries no same-source refresh), and the field-plan walk keeps re-asking a field whose plan row is NOT_AVAILABLE_YET, so the fill is replaced when the authoritative source answers. Measured 18 Dec 2026 10:55-11:00 IST on production against each IPO's own Chittorgarh page (434 IPO rows): stored lot equals the page lot on 431 of 431 rows; the 3 blank lots (Sagar Defence 153, Supreet Chemicals 105, Krishna Buildspace 110) pass the window (lot x cap 14,994, 14,910, 14,960); stored face value equals the page on 344 of 389 rows (the 45 that differ are 44 LISTED rows storing the exchange default 10 where the page prints 1, 2 or 5, and 1 CLOSED SME row storing 1 where the page prints 10: a separate wrong-value class with its own tracker row, not changed here); all 45 blank face values print on the page (31 x 10, 6 x 1, 6 x 2, 2 x 5). Why the three blanks exist: Sagar Defence has 0 documents and its BSE and NSE plan rows answer NOT_AVAILABLE_YET; Supreet Chemicals has DRHP and RHP read with no face value or lot receipt and no price band ad yet; Krishna Buildspace has its price band ad read (band and face value) with no lot receipt (document lane). Detection: `face_value_blank` in the 400-day comparison (`scripts/lib/reference-diff.mjs`) names every OPEN, CLOSED or LISTED row with no face value; `lot_blank` is unchanged. | 2026-12-18 | OD-236, OD-184, OD-201 | `scraper/src/services/detail-registrar-fill.ts`, `scripts/lib/reference-diff.mjs`, `scraper/tests/unit/services/detail-registrar-fill.test.ts`, `scraper/tests/integration/detail-registrar-fill.integration.test.ts` |
| OD-244 | **SPEC CHANGE (class 3)** amending OD-100 (its sentence that `listing_performance.current_price*` "stay walk-owned"). *Decided by the coordinator as owner under Abhay's delegation, 2026-12-18 15:00 IST (OD-244 reserved on the tracker, row E-child-quote-fetcher-mapping), Option A, after the independent review of PR 1972 blocked a walk mapping of the two quote columns.* (Spec basis: OD-100, OD-54, OD-29, §2.1 job table, §1 rows 174-175 and 220-221; searched: current_price_bse, current_price_nse, listing_performance, JOB_OWNED_FIELDS, quote, post-listing price.) **Decision: `listing_performance.current_price_bse` and `current_price_nse` are job-owned. The field-plan walk plans no row for them and never asks BSE or NSE for them (the generator excludes both through `JOB_OWNED_FIELDS`, `docs/design/field-source-resolution.spec.mjs`).** Why: (1) two writers: the listing step (Chittorgarh report 25 upsert, `listing-reconciliation.ts`, `listing-performance-repository.ts`) rewrites both columns, even to null, for every matched LISTED IPO on each run, so a walk value would be overwritten while `field_sources` still named BSE or NSE; (2) a walk answer is SUPPLIED, which is terminal, so a walk-read "current" price would be read once and frozen with no as-of time, while the readers serve it as the current price; (3) the walk is not the refresh path OD-54 and OD-29 describe: the Post-listing price job writes only `ipos.current_price` (`scraper/src/scheduler/post-listing-price.ts`), so a per-exchange 15-minute read of these two columns is NOT built (follow-up row owed, below). Answer states: the listing step matches the IPO in report 25 and prints a quote -> stored; it matches and prints none -> the upsert stores null (today's behaviour, unchanged); it does not match -> the column stays as it is; the walk never writes, replaces or nulls them. Existing plan rows for the two fields are retired by `scraper/scripts/repair-retire-manifest-removed-fields.ts` (dry run first, as in OD-100). Known limits (follow-ups, not changed here): the per-exchange quotes served to readers are refreshed only by Chittorgarh report 25 and carry no as-of time, so a stale value is not detected; a later job that writes the two columns must also write the as-of time and `current_gain_percent`, which the listing step rewrites together with them. | 2026-12-18 | OD-100, OD-54, OD-29 | Opus review record `reviews/20261218-R-E-child-quote-fetcher-mapping-1` (B1, B2). Code: `docs/design/field-source-resolution.spec.mjs` (`JOB_OWNED_FIELDS`), `scraper/config/field-manifest.json` (regenerated). Tests: `manifest-child-columns.test.ts`. Detection: the manifest-current check `scripts/ci/check-field-manifest-current.mjs`. |
| OD-245 | **SPEC CHANGE (class 3)** amending OD-171, OD-81 and OD-56 (terminal rows). *Decided by the coordinator as owner under Abhay's delegation, 2026-12-18 (od/245 reserved), tracker row E-timeline-reread-stage-gate (ARCH-3); decision test: a date the Chittorgarh page prints must reach the reader once the reader can read it.* (Spec basis: OD-171, OD-56, OD-65, OD-81, OD-179, OD-242, section 2 "never on a backoff timer", section 2.5.1; searched: EXHAUSTED, terminal, reader, extractor version, initiation_of_refunds_date, credit_of_shares_date.) Measured 18 Dec 2026 on prod after PR 1910: Sobo Films and Meta Tech still show Refunds Initiated and Shares Credited as TBD. The old reader matched only the old span layout and answered "not here" on every current page, so every rank answered not-here and the walk recorded EXHAUSTED (terminal, next_due_at NULL); no claim leg offers EXHAUSTED, and the closed-IPO job re-picked an IPO only on OD-81 events, so a reader fix reached none of them. **Decision.** (1) `FIELD_READER_LOGIC_SINCE` (scraper/src/services/extractor-version-floors.ts) names, per `table.field`, the instant a field's WEBSITE reader last changed; a reader fix lists its field there in the same change, with an instant at or after the change reaches the last environment. (2) A plan row of that field in EXHAUSTED, CHECK_FAILED or NOT_AVAILABLE_YET, last attempted before the instant, is offered once by the claim's `reader_changed` leg (after the IPO's ordinary due rows, inside the walk budget; no timer). SUPPLIED and NOT_PRINTED rows are never re-opened this way; a field not listed re-opens nothing. (3) The closed-IPO job re-picks a visible LISTED or CLOSED IPO, closed before today, when one of its such rows was last attempted before the instant AND the job's last attempt on the IPO was before the instant (event 6, section 6.1), so IPOs outside the data job's live window are reached; its walk already carries the marker through `buildFieldPlanWalkReopenDeps`. **Answer states** (what the re-ask finds, per row): the page now prints a date = SUPPLIED and written through the normal door (rank, hold and admin rules unchanged); prints nothing = EXHAUSTED again with a new `last_attempt_at` past the instant, not re-asked until the next reader change; fetch fails or times out = CHECK_FAILED, re-asked by the ordinary slot rule; page names another company or the IPO has no page link = unchanged, no write. The attempt stamps `last_attempt_at` past the instant, so each row is asked at most once per reader change. Known limit: an attempt the walk budget cuts before the leg consumes the job's event until the next reader change. | 2026-12-18 | OD-171, OD-81 | scraper/src/services/extractor-version-floors.ts (`FIELD_READER_LOGIC_SINCE`), packages/shared/src/repositories/ipo-field-plan-repository.ts (`reader_changed` leg), scraper/src/scheduler/closed-ipo-job.ts (event 6); tests scraper/tests/integration/field-plan-walk-reader-change-reask.integration.test.ts and closed-ipo-reader-change-selection.integration.test.ts |
| OD-246 | **SPEC CHANGE (class 3)** amending OD-244 (its known limit: per-exchange quotes carry no as-of time and no job refreshes them) and building what OD-54 and OD-29 describe. *Decided by the coordinator as owner under Abhay's delegation, 2026-12-18, tracker row E-current-price-asof (od/246 reserved).* (Spec basis: OD-244, OD-54, OD-29, §2.1 job table, §1 rows 174-175; searched: current_price_bse, current_price_nse, current_gain_percent, post-listing price, as-of.) **Decision: the 15-minute Post-listing price job is the ONLY writer of `listing_performance.current_price_bse`, `current_price_nse`, `current_price` and `current_gain_percent`, and writes each exchange's quote with that exchange's own as-of instant in the new columns `current_price_bse_as_of` and `current_price_nse_as_of`. The listing step (Chittorgarh report 25) no longer writes any of the four columns.** NSE is read first and BSE is read as well when the ISIN gives a scrip code (one extra call per IPO per run; a failed BSE read only means no BSE quote that run). Each quote and its as-of only move forward; the headline `current_price` is NSE first, then BSE, and `current_gain_percent` is computed from it against the stored issue price, by the same pure rule the readers use (`servedCurrentQuotes`, `packages/shared/src/utils/current-quote.ts`). A row the listing step has not created is never created by the job; an admin-held column is not written. **Readers serve a quote only with an as-of younger than 7 days, and serve the as-of with it; otherwise the cell is blank.** Why 7 days: the job runs only in market hours, so the longest normal gap is a Friday close until the Monday open (about 65 h) and a long holiday cluster is about 6 days; past 7 days the job has stopped writing the row (stopped job or the IPO left its 90-day window), so the price is no longer current. Values stored by report 25 before this change have no as-of and are therefore not served; no repair is needed. **Added 2027-01-01 (requirement 10.7, Workflow 10, tracker row W10-05):** inside the 90-day window a served current price is shown as delayed by 15 minutes with the exchange's time. From day 91 after `ipos.listing_date` the last price stays with its date, is labelled a last price, and no current gain is served; a quote last written before the window's final 7 days stays blank. A split or bonus stays blank (OD-282). | 2026-12-18 | OD-244, OD-54, OD-29 | Code: `scraper/src/scheduler/post-listing-price.ts`, `packages/shared/src/repositories/listing-performance-repository.ts` (`writeCurrentQuotes`), `packages/shared/src/utils/current-quote.ts`, `scraper/src/services/listing-reconciliation.ts`. Tests: `current-quote.test.ts`, `post-listing-price.test.ts`, `listing-performance-current-quotes.integration.test.ts`. |
| OD-257 | **SPEC CHANGE (class 3)** amending design-log decision D36 (write-path field rule 3: every STATED value carries a quote and a page). *Decided by Abhay, 2026-12-18 18:20 IST (message cmsg_01CYghrDrn4xJyM1i1BJNyBpMrazdSV91JZ8RUBVPjCBYf, "Approved"), recorded as D48 (M-WRITE) and tracker row E-W-D48-web-provenance; od/257 reserved.* (Spec basis: D36, D13, D23, OD-172; searched: quote, page, pageLink, write gate, shadowGate, STATED_QUOTE_MISSING.) Measured 18 Dec 2026 12:35 IST on prod and staging (scraper-log-readings topic write-gate): at every door wouldRefuse equals writes, all code STATED_QUOTE_MISSING, because a value read from a web page or an API has no quote and no page. Enforcing D36 as written would refuse every write. **Decision.** (1) A quote and a page are required only for document reads (RHP, DRHP, advert, prospectus, corrigendum, addendum, anchor report). (2) A web or API read (NSE, BSE, Chittorgarh, Moneycontrol, the fallback API) carries the source URL and the fetch time instead; a blank or malformed URL, or a missing or unparseable fetch time, is refused as `WEB_URL_MISSING` or `WEB_FETCH_TIME_MISSING`. (3) A web cell that does carry a quote must still contain its value (`VALUE_NOT_IN_QUOTE`); the quote is optional, a wrong quote is never accepted. (4) ADMIN and LEGACY rows keep the reason rule (D13, D23); URL and time do not excuse them. (5) A value of NOT_FOUND needs neither. **Live path:** the orchestrator base class opens a fetch scope (`withFetchProvenance`) with the source URL and the time the fetch returned, around every record it processes; the field-plan walk opens the same scope around each write, with its fetcher's source URL and the time the fetcher answered (stamped on the answer); the URL is coarse (the source's API or site, not the page of one IPO) and a scraper may override it. A write with no scope (a script calling `upsertIPO` directly, or a job writing through `ipoRepository.update` with a web source) gets no made-up default: it is counted as `WEB_URL_MISSING` and listed per door, so the gap stays visible until that writer opens a scope. An empty list is no value even with URL and time. Enforcement stays OFF; the gate is log-only and W12 is a separate decision. Answer states: URL and time present = pass; URL or time missing = counted would-refuse with its own code; document source with no quote or page = counted as before. | 2026-12-18 | D36, D13, D23 | `packages/shared/src/write-path/fetch-provenance.ts`, `write-gate.ts`, `source-row.ts`, `scraper/src/base/BaseScraperOrchestrator.ts`, `scraper/src/base/source-urls.ts`, `scraper/src/services/field-plan-walk.ts` (`runWrite`) |
| OD-247 | **SPEC CHANGE (class 3)** amending OD-246 (its "NSE first, then BSE" headline pick) and row 171-172. *Decided by the coordinator as owner under Abhay's delegation, 2026-12-18, tracker row E-price-headline-fresher (od/247 reserved).* (Spec basis: OD-246, OD-244, OD-54, rows 171-175; searched: current_price, as-of, headline, NSE first.) **Decision: the headline `current_price` is the served quote with the NEWER exchange as-of; on an equal as-of it is NSE. Only quotes already served under OD-246 (as-of under 7 days) compete. `current_gain_percent` is computed from the headline, by the same pure rule (`servedCurrentQuotes`) in the price job and every reader. The current-gain sort orders by the gain a reader is served, blanks last (`servedGainSql`, `web/lib/repositories/served-gain-sql.ts`).** Why: with NSE first, a quote days old beat a BSE quote minutes old, so the headline price and gain could be stale while a fresh quote existed. No tolerance band: both quotes are real and each is shown with its own as-of, so a switch between them is never a wrong value; a band would bring back the stale-headline case. | 2026-12-18 | OD-246, OD-244 | Code: `packages/shared/src/utils/current-quote.ts`, `web/lib/repositories/served-gain-sql.ts`. Tests: `current-quote.test.ts`, `listing-performance-current-quotes.integration.test.ts`, `served-gain-sort.integration.test.ts`. |
| OD-248 | **SPEC CHANGE (class 3)** refining OD-68, OD-69 and the identity ladder (CIN, then symbol or scrip code, then name plus open date, else hold; the source's own offering keys of OD-85 and OD-89 keep their place in that ladder, this row does not reorder it). *Decided by Abhay 2026-12-18 09:25 IST (design log D38, "go with your recommendation of option C"), after he rejected both "hold" and "pass through" as the answer to a doubtful claim.* (Spec basis: OD-68 no match holds, OD-69 a name alone never joins two records, OD-34/OD-89 CIN first, F-55; searched: identity, held claim, lookup, CIN, cover.) **When a claim is in doubt (the strongest key fails its re-check, a key is missing, or no row matches), the system first fetches the missing proof itself and only then holds.** It reads the exchange issue page (BSE or NSE) and the IPO's offer-document cover (the CIN, name and registrar the cover prints) in parallel and binds only when BOTH official sources agree. A web search is a lead only and never binds alone. A failed or unreadable cover counts as not found, never as a guess. A claim is held only when proof cannot be found or the two sources disagree (OD-249), and the hold states its reason ("two companies print this CIN", "no official source prints it"). The lookup is capped per claim per day (cap value in the rules table). **Answer states:** both sources give the same key = bind through the ladder; one source unreadable or silent = hold, re-checked next cycle (OD-256); sources disagree = OD-249. **Open and unverified:** which fields each exchange payload returns (BSE scrip master read gave 42 of 55 prod rows with no exchange id; NSE not readable from the build host), and the per-claim cap. | 2026-12-18 | §2.3 | design log D38; research `/mnt/project-files/identity/d38-d40-lookup-twins-disagreement.md`; no code yet, first build PR is fix plan P2.2 |
| OD-249 | **SPEC CHANGE (class 3)** extending OD-248. *Decided by Abhay 2026-12-18 09:48 IST (design log D40, option D).* (Spec basis: OD-248, OD-69, OD-177, F-55; searched: disagree, third source, majority, awaited.) **When the two official sources of OD-248 disagree, a third official source is fetched (the other exchange's page, or Chittorgarh's page ISIN or CIN, used as a third reading, not as proof alone). If two of three agree, the claim binds to that answer and the odd source's values are refused: the odd document or page is flagged and none of its values is written. If there is no majority, the claim is held, the affected fields show "awaited", and the claim is re-checked every day (OD-256).** An upcoming or open IPO reaches the admin review screen the same day; a listed IPO after 3 days (the 3 days are a guess, unmeasured, and live in the admin-editable rules table, not in code). **Answer states:** 2 of 3 agree = bind and refuse the odd source; 3 different answers or a third source unreadable = hold, awaited; all three agree = bind. Real case: Kanohar and Glass Wall (tracker row A11): the exchange record said Kanohar while the advert printed Glass Wall's CIN; the third-source read is what shows which one is odd. | 2026-12-18 | §2.3 | design log D40; research `/mnt/project-files/identity/d38-d40-lookup-twins-disagreement.md`; no code yet (fix plan P2.2, P2.3) |
| OD-250 | **SPEC CHANGE (class 3)** amending OD-182, OD-185 and OD-235 (the page-link rule: folded name AND open date, the one-day-early window, plus the ISIN rung; OD-211's close-date rescue is kept as a score input). *Decided by Abhay 2026-12-18 10:17 IST (design log D41, option B), after he asked for fuzzy name plus other facts instead of an exact name.* (Spec basis: OD-182, OD-185, OD-211, OD-235, OD-69; searched: page link, folded name, NO_NAME_MATCH, score.) **A stored IPO is linked to its Chittorgarh page (and any other list match of the same kind) by a score, not by an exact folded name.** Name similarity of about 70% or more after expanding abbreviations (AMC, Pru, Ltd, Co.) is the entry ticket; points are added for the same open date, the same close date, the same ISIN, the same segment and an issue size within tolerance. **A link is made only when the best score is at least 9 and at least 3 ahead of the runner-up; otherwise the claim is held (OD-256).** Two rows that tie both stay held and count as a twin signal (OD-254). The thresholds (70%, 9, 3) and the point values live in the admin-editable rules table, never in code. The link still writes no value (OD-182). **Answer states:** one clear winner = linked; no candidate over 70% = NO_NAME_MATCH as today; two tied = held; a candidate whose page then fails OD-252 is not trusted. **Measured 18 Dec 2026:** on Chittorgarh's 723 IPOs against prod 443 and staging 447 rows, hiding each stored link and re-finding it: exact name plus open date got 421 of 434 right on prod (13 missed, for example "Oravel Stays Limited" against "Oravel Stays (OYO)"), the score got 434 of 434 and 431 of 431 on staging with 0 wrong (lowest right score 9, highest wrong candidate 6). Caveat: the stored links were made by a date-using rule, so the test favours dates; the thresholds come from one data set and must be re-validated on a staging run before any build. | 2026-12-18 | §2.3.3.1 | design log D41; research `/mnt/project-files/identity/q4-link-scoring-2026-12-18.md`, script `/mnt/project-files/identity/link-scoring-eval-2026-12-18.py`; fix plan P2.2 (staging re-validation first) |
| OD-251 | **SPEC CHANGE (class 3, CONDITIONAL: design approved, NOT in force and NOT approved to build until its staging replay passes)** amending OD-177 answer state 4. *Decided by Abhay 2026-12-18 10:27 IST (design log D42, option C' as a design plus a staging replay).* (Spec basis: OD-177, OD-208, F-55; searched: advert, newspaper page, CIN, block, foreign CIN.) A price-band advert is a whole newspaper page printing several advertisers' CINs (measured: 18 stored adverts print a CIN different from the IPO's; 14 are other advertisers on the same page, 4 are the IPO's own CIN written differently: PTC to PLC change, one OCR digit, a state move). **A block on the page counts as the IPO's own only if ALL THREE agree: its CIN matches (exact, a PTC/PLC change, or one digit off), its name scores 70% or more, and its price band does not contradict the exchange's band. Other blocks are ignored, not refused. Any doubt keeps the field "awaited" (never guessed) and goes to OD-249.** **CONDITION (pass mark):** a replay on staging against every advert still stored; 0 wrong values. One wrong value means more checks and more research, and only a 0-wrong replay brings this back as foolproof. **Answer states:** all three agree = the block's values may be read; a garbled or changed own CIN, no qualifying block, or two alike names on one page (Epack Prefab and Praruh Technologies) = blank and awaited, never a wrong value. **Known gaps (accepted as the safe direction, blank not wrong):** block-cutting accuracy is unmeasured (no block cutter exists in the code today) and the replay base is thin (487 of 636 stored files purged, 83 readable covers). OD-177 refused 0 documents on prod and staging, so the measured live risk today is 0. | 2026-12-18 | §2.3 | design log D42 (status decided_conditional); research `/mnt/project-files/identity/q5-advert-page-blocks-2026-12-18.md`; fix plan P2.3 step 0 is the replay |
| OD-252 | **SPEC CHANGE (class 3)** amending OD-204 (a page link is "safe" while LINK_RENAMED or PAGE_NOT_IN_LIST). *Decided by Abhay 2026-12-18 10:39 IST (design log D43, option C).* (Spec basis: OD-204, OD-182, OD-235, OD-250; searched: link safe, LINK_RENAMED, PAGE_NOT_IN_LIST, unsafe link.) **A stored Chittorgarh page link is judged by scoring the linked page itself (the OD-250 score: name, open and close dates, ISIN when printed), not by whether the page appears in the list we read. Pass = safe, fail = unsafe. If the page cannot be read or parsed, the row keeps its last verdict and is retried; a row that never had a verdict is unsafe, so no value is written and the field is awaited.** For the 13 prod IPOs that have no independent second source (7 NSE-only listed SME IPOs: Clear Secured, Invicta Diagnostic, Speb Adhesives, Curis Lifesciences, Finbud, Shreeji Global FMCG, Jayesh Logistics; 5 upcoming IPOs with no ISIN or scrip code yet: Sagar Defence, Maharaja Polyfab, Supreet Chemicals, Krishna Buildspace, Ecofuel; 1 tie: Maruti Interior), **no NEW value is written from the Chittorgarh link until that second source is stored; the values they already show stay.** The other 42 of the 55 prod rows with no exchange id are found on BSE's scrip master and get that id stored by the OD-248 lookup (40 of 40 where Chittorgarh also prints an ISIN equal the BSE ISIN, 0 disagree). No exception is needed: the worst case is a missing update, never a wrong value. A nightly count of page parse failures is the detection. **Answer states:** page passes = safe; fails = unsafe, awaited; unreadable with an old verdict = old verdict kept; unreadable and never judged = unsafe. **Tightened 2026-12-23 (row E-id-relaunch-dates):** a page that closed before the row opened, or opens after the row closed, is not used whatever it scores, by the stored link or an equal ISIN; a stored FAIL verdict also stops the list values. **Amended by D107 (coordinator, 2026-12-24; not live, PR 2211):** a stored full-year figure is blanked, never replaced, when company name and opening date match the page and the figure equals that page's part-year column exactly and differs from its full-year figure, even where this rule writes no new value from the link; each blanked value is logged with its old value. | 2026-12-18 | §2.3.3.1 | design log D43; research `/mnt/project-files/identity/q6-link-safety-2026-12-18.md`; fix plan P2.1 |
| OD-253 | **SPEC CHANGE (class 3)** amending OD-130 (same-name slugs) and the slug rule in row 12 of Appendix A. *Decided by Abhay 2026-12-18 11:43 IST (design log D44, option C, with the accepted ranking exception).* (Spec basis: OD-130, OD-68, row 12 `slug`, `ipo_slug_redirects`; searched: slug, redirect, rename, 308.) **A slug is fixed once published, except when it is provably wrong: it carries brand or "-ipo" text, a twin suffix such as "-o", or its company name was corrected within the first 7 days. Then it changes once, with a permanent 308 redirect kept at least one year and never deleted earlier. MERGE FIRST: a twin merge runs first, writes the redirect row for the dropped slug and frees it; only then may the survivor be renamed. The survivor of a merge keeps the older row's slug. On every rename the Redis redirect keys of ALL that IPO's old slugs are deleted.** Real case: rays-of-belief-ltd (named "...For Profit Social Enterprise") and rays-of-belief-ltd-o share one CIN; the survivor keeps rays-of-belief-ltd, "-o" becomes a 308, then the name is corrected. Measured 18 Dec 2026: 7 of 443 prod slugs differ from the slug of the current name (4 corrected names, 2 with brand text, 1 twin suffix). The redirect response is `no-store` with `cf-cache-status: BYPASS` (Cloudflare does not cache it); only the app's Redis key caches the target for 7 days with no invalidation, so a second rename could give a 2-hop chain (never a wrong page), which the Redis rule above removes. **ACCEPTED EXCEPTION (Abhay):** a brief Google ranking fluctuation on about 7 URLs; which of them Google has indexed cannot be read from the build host. Google's guidance (permanent redirects pass ranking signals, keep them at least a year, short chains) is cited in the research file. **Answer states:** slug equals slug(name) or is not provably wrong = unchanged; provably wrong, merge done, new slug free = renamed once with a 308; new slug taken by the other twin = merge first. | 2026-12-18 | §2.3 | design log D44; research `/mnt/project-files/identity/q7-slugs-2026-12-18.md`; fix plan P2.4 |
| OD-254 | **SPEC CHANGE (class 3)** amending OD-233 (typo-twin merge) and, for twins in general, OD-209, OD-69 and OD-94. *Decided by Abhay 2026-12-18 12:07 IST (design log D45, option C, with the accepted NSE-only exception) and 2026-12-18 09:43 IST (design log D39: merge for every status).* (Spec basis: OD-233, OD-209, OD-69, OD-94, OD-68, OD-248; searched: typo twin, merge, shared CIN, ISIN, twin.) **Two rows are merged as one IPO only on identifier proof, never on name similarity alone: (a) a shared CIN or ISIN, or (b) an ISIN held by one row that an official list (the BSE scrip master) maps to the OTHER row's name, proven through the OD-248 lookup from two official sources.** OD-233's name test (names at least 0.9 similar plus an exchange id on exactly one row) is REMOVED as a merge reason; it may still nominate a candidate pair. OD-233's other gates stay: same segment and offering type, close dates within one day, equal listing dates (or both blank), neither row ended, hidden or locked, no reader-facing child data on the dropped row, a dump written first, the owner notified, reversible with `--unmerge`, and the ADMIN-value and price-band-as-one-unit amendments. **The merge applies to every status (upcoming, open, closed, listed). Safeguards: (1) the dropped slug becomes a permanent redirect to the survivor (OD-253); (2) for a listed IPO the survivor keeps the slug search already ranks, usually the older row, and its name is corrected; (3) every merge is logged (rows, proving key, fields kept) so it can be undone.** Fields where the rows disagree and neither has a recorded source stay blank and awaited (OD-233). *Amendment 2026-12-23 (rows E-id-twin-name-rank, E-id-newer-twin-hold, E-id-unmerge-after-rename): while the merge stands, the spelling the official list proved wrong is refused from every writer (source order unchanged; read from the merge log, so an unmerge lifts it). A survivor newer than the dropped row still merges and takes the older row's link, its own link becoming the redirect (OD-253). Unmerge gives the dropped row its link back even when the survivor holds it.* **ACCEPTED EXCEPTION (Abhay):** an NSE-only SME twin cannot be proven (NSE is not readable from the build host), so it stays two visible rows until NSE data is read; known pairs today: 0. **Answer states:** shared CIN or ISIN, or official-list proof, and all gates hold = MERGE; name match only = HOLD (OD-256), never merged; two different well-formed CINs = NOT_TWINS. Real case: "Global Ocean Logistics India" and "GLOBAL OCEAN LOGISTICS INDA LIMITED" (BSE master: ISIN INE1ITY01011 equals "Global Ocean Logistics India Limited", scrip 544665). Measured: our rows hold exactly 1 pair with name similarity of 0.9 or more in the same segment; Chittorgarh's 723 IPOs hold 0. | 2026-12-18 | §2.3.3.1 | design log D39 and D45; research `/mnt/project-files/identity/q8-twin-proof-2026-12-18.md` and `d38-d40-lookup-twins-disagreement.md`; fix plan P2.4 |
| OD-255 | **SPEC CHANGE (class 3, CONDITIONAL: design approved, NOT final and NOT approved to build until its staging replay passes)** amending OD-88 (a new row is created only from the NSE list). *Decided by Abhay 2026-12-18 12:17 IST (design log D46, design C' with a replay condition).* (Spec basis: OD-88, OD-68, OD-35, OD-83, OD-85, OD-111; searched: new row, create, early row, BSE-only, bind.) **A new IPO gets its row as soon as Chittorgarh lists its open and close dates; fields not yet known show "awaited" and the Chittorgarh page key binds the row. A later exchange record binds to that early row WITHOUT depending on dates: its name similarity must be at least 0.7 and at least 0.1 ahead of every other row (the rule that was replayed), the segment equal, the open date within 180 days (OD-35), and the price band and size, where both are known, not contradicted. Otherwise it is held for review (OD-256) and NEVER creates a second row.** OD-88's rule that a BSE-only IPO is not created and waits for the data job is replaced by this timing; the rule that a row never exists without a segment stays (an early row whose segment is unknown shows its venue fields as awaited, D21). **CONDITION (pass mark):** a staging replay on the next 10 new IPOs records, for each, the early row and the exchange record, and counts binds, holds, would-be twins and wrong binds; 0 wrong binds and 0 twins created. First test case: Transline Technologies (mainboard, opens 28 Dec 2026, Chittorgarh lists it, neither prod nor staging has a row). **Why not the OD-250 score:** measured, it binds 0 of 434 at a 3, 8, 30 or 57 day date shift, and adding the share count as a point gives 1 to 3 wrong binds; name uniqueness bound 433 of 434 with 0 wrong against 723 Chittorgarh IPOs. Real moves exist (OD-83): Dhanwel Hybrid Seeds moved 57 days, IC Electricals 8 days. **Known gaps:** the replay used final names (real early Chittorgarh names against exchange legal names are unmeasured) and the shifts were synthetic. | 2026-12-18 | §2.1 | design log D46 (status decided_conditional); research `/mnt/project-files/identity/q9-new-ipo-row-creation-2026-12-18.md` and the two q9 replay scripts; fix plan P2.3 and the 10-IPO replay gate |
| OD-256 | **SPEC CHANGE (class 3)** extending OD-68 ("a differing date or band holds") and signal-ownership R2 and R3. *Decided by Abhay 2026-12-18 (design log D47, option C, with the accepted exception).* (Spec basis: OD-68, OD-248, OD-249, signal-ownership R2-R3; searched: held claim, hold, review list, expire.) **A held claim is a durable record: the claim, the reason, the candidate rows and the first-seen time. It is re-evaluated automatically every scraper cycle (a key found by the OD-248 lookup can resolve it) and is listed on an admin screen with its age until a person decides or it resolves itself. The nightly check lists EVERY open hold with its age; the old 2-day expiry from the signal is removed. Escalation under OD-249: a P2 notice the same day for an upcoming or open IPO, after 3 days for a listed IPO. A hold whose source stops sending the claim for 30 days is auto-closed and the close is logged. The 3-day and 30-day limits live in the admin-editable rules table (guesses, not measured).** The holds table carries `user_id` from its first migration (project principle 2). **ACCEPTED EXCEPTION (Abhay):** a wrong claim that is never decided can stay open for a long time; it costs a blank, not a wrong value. **Answer states:** key found, claim resolves = closed as RESOLVED; person decides = closed as DECIDED; source silent 30 days = closed as EXPIRED, logged. Measured 18 Dec 2026: 1 hold in 3 nights, Stanbik Agro IPO (slug stanbik-agro) against stanbik-agro-ltd, FAIL on 16 and 17 Dec then GONE on 18 Dec only because the check's window is 2 days; it is unresolved (stored open date 3 Dec 2025, Chittorgarh 12 Dec 2025, link score 4); it is the first test case. Unverified: whether the scraper re-checks holds today. | 2026-12-18 | §2.3 | design log D47; research `/mnt/project-files/identity/q10-held-claims-2026-12-18.md`; fix plan P2.3 and the new holds table |
| OD-258 | **SPEC CHANGE (class 3)** amending OD-72, OD-93(2) and OD-39 (the reader line names the source). *Owner words, Abhay 20 Dec 2026 08:40 IST, after seeing "From Chittorgarh, read 14 Dec 2026" on an IPO page: "Go with your recommendation" (recommendation: never name third-party sites on the page; show only official sources by name; everything else shows "Updated <date>").* Decided by the coordinator as owner; tracker row E-source-label-thirdparty. (Spec basis: OD-39, OD-72, OD-93, OD-109, section 2.11; searched: read, From, Chittorgarh, provenance.) **Decision: the reader line names a source only when it is official: the offer document (DOC, DRHP, RHP, PROSPECTUS, CORRIGENDUM, PRICE_BAND_AD), NSE or BSE ("From the offer document, read 21 Sep 2026", unchanged). Every other source code (Chittorgarh, API fallback, a mixed block, any code not listed) shows "Updated <IST date>" with the same read date and no source name; with no recorded date it shows nothing. The admin-typed line of OD-109 is unchanged.** Why: naming a competitor sends readers there and weakens trust in our own data. Known limit: a block mixing only official sources is also shown as "Updated <date>" because the stored code is MULTIPLE; the date is the date the source was read, not the date the value changed. Follow-up row (not built here): values on upcoming and open IPOs older than 24 h are marked due for re-read in the data path. | 2026-12-20 | OD-72, OD-93, OD-39 | `web/components/ipo-detail/FieldProvenanceLine.tsx` (`officialSourceWords`); tests `web/tests/unit/components/ipo-detail/FieldProvenanceLine.test.tsx`. |
| OD-259 | **SPEC CHANGE (class 3)** amending OD-190 and OD-234. *Decided by the coordinator as owner under Abhay's delegation (brief for row E-sobo-status-stuck-closed, 22 Dec 2026).* (Spec basis: OD-190, OD-199, OD-206, OD-234; searched: LISTED evidence, listing existence, scrip master, not listed.) **Decision.** A CLOSED IPO whose stored listing date is before today (IST) and that the NSE or BSE security list holds is recorded with a witness `{source: NSE or BSE, value: null, outcome: LISTED_ON_EXCHANGE, at}` on the listing date's `field_sources` row, and `hasListingEvidence` counts it. It replaces OD-234's sentence "FOUND_ON_EXCHANGE = no witness is written" for CLOSED rows. **Answer states.** One trusted hit (ISIN, symbol, scrip code, exact name, or a BSE name differing only by a plural on the IPO's own board with exactly one such row) = witness written; ambiguous, another company, or a date outside the issue window = nothing; a list unreadable = the other list alone; no hit = nothing (this read never writes NOT_LISTED). On or before the listing date, without a today, or for a WITHDRAWN, POSTPONED or DELISTED row the witness does not count. The read runs before each status update, fetches the lists only when a row is waiting, and is not flag-gated because it only adds positive evidence. Measured 22 Dec 2026 on production: sobo-films-holdings (BSE 545064, MT) listed 16 Dec and still CLOSED, its Chittorgarh page printing no listing-day price. | 2026-12-22 | §2.9 | `scraper/src/scheduler/jobs/closed-listed-witness-job.ts`, `packages/shared/src/utils/ipo-status-ladder.ts`; tests `scheduler-closed-listed-witness.test.ts`, `ipo-status-ladder-listing-evidence.test.ts` |
| OD-260 | **SPEC CHANGE (class 3)** amending §1.2 Appendix A row 18 and OD-243's "face value in {1,2,5,10}". *Decided by the coordinator as owner under Abhay's delegation (brief for row E-facevalue-allowlist, 22 Dec 2026).* (Spec basis: OD-62, OD-243; searched: face_value, {1,2,5,10}, denomination.) **Decision.** An equity face value is a whole rupee from 1 to 10. One rule (`isEquityFaceValue`, `scraper/src/utils/fabricated-face-value.ts`, and the same range in `scraper/config/validation-rules.json`) serves every reader and the write door. A decimal is refused, never rounded (OD-62); a value above 10 is a misread and is refused. Measured: Tempsens Instruments prints Rs 4, which the list {1,2,5,10} refused. | 2026-12-22 | §1.2 row 18 | `scraper/src/utils/fabricated-face-value.ts` |
| OD-261 | **SPEC CHANGE (class 3)** amending OD-237 (which readings verify a report-82 fresh/OFS split, and what happens to a stored pair that contradicts the issue size). *Decided by the coordinator as owner, 23 Dec 2026 00:51 IST, rows A1 / A3 / E-fl-fresh-ofs-refresh; reserved od/261.* (Spec basis: OD-237, OD-180, OD-73, OD-60; searched: fresh_issue, ofs_issue, report 82, witnesses, data_conflicts, CRITICAL.) Measured on production 22 Dec (scraper log run 51147126185): 9 IPOs withheld as ISSUE_SIZE_NOT_VERIFIED. A new IPO's `ipos.issue_size` is Chittorgarh-owned and the NSE/BSE figure is kept only in `data_conflicts`, never in `field_sources.witnesses`. **Decision.** (1) The guard also counts one exchange reading from `data_conflicts` for the same IPO's `ipos.issueSize`: an NSE or BSE value, the LATEST one detected before the issue opened (IST; any time when the open date is blank). An older reading superseded by it never counts. From the open day the exchange figure is net of the anchor portion (Supreet 400 cr -> 280 cr, Anjali Labtech 1,100 -> 770), so it is not an issue size. **What the figure is:** shares offered x the LOWER price band (from the open day without the anchor portion), not the issue size, so it can only be at or below the true size; a split must therefore ALSO fit the stored issue size in the same band and never passes on the exchange figure alone. Like for like at the cap: when the price band is known and that pre-open reading x cap / floor equals the split total within 0.5%, the split is verified even above the 1.05 ratio (Transline 408.03 x 265/252 = 429.07; Krishna 127.71 x 136/129 = 134.64); it must still fit the stored issue size; otherwise the band rule applies unchanged. If the exchange readers stop claiming issue size from it, they keep recording it for this check. The 0.80 to 1.05 band and the open-CRITICAL block are unchanged; not widened (coordinator: that would fit the band to two IPOs). (2) A pair the fill wrote itself whose fresh + OFS lies outside 0.80 to 1.05 of the stored issue size is replaced by the report's pair when that pair passes the guard and the OD-180 rules allow a replacement, and otherwise BLANKED in the live fill with its provenance retired, on any status (a LISTED row's OD-180 freeze does not protect a pair that contradicts the page's own issue size). Admin holds and scraper locks still win. **Answer states:** reading in band -> write; no pre-open exchange reading, reading out of band, only Chittorgarh or document conflict values, another field's conflict -> blank; open CRITICAL -> no write, and a contradicting own pair is blanked. **Still blank on 23 Dec:** maharaja-polyfab (no exchange reading); it fills when an exchange or document issue size is stored. Known limit: an exchange figure equal to the stored one writes no conflict row, so it cannot be counted. | 2026-12-23 | OD-237, OD-180 | `scraper/src/services/exchange-shares-offered-reading.ts`, `scraper/src/services/fresh-ofs-blank-pair.ts`, `scraper/src/services/chittorgarh-fresh-ofs-fill.ts` |
| OD-262 | **SPEC CHANGE (class 3)** amending Appendix A's `financial_data` / child-table ranks, OD-164(e) and OD-240: a document-only field is never filled from Chittorgarh. *Coordinator ruling 23 Dec 2026 01:41 IST on row E-mockup-blanks, applying design decision D52 (the coordinator states Abhay settled that Chittorgarh only checks these fields); reserved od/262.* (Spec basis: OD-73, OD-164(e), OD-168, OD-240; searched: Chittorgarh, financial_data, provisional fetch, document-only, D52.) **Decision.** The child-table write door refuses a CHITTORGARH value for every document-only column (financial ratios and statements, market cap, promoter holding, peers, promoters, risk factors, reservation quantities, company description and the other columns listed in `scraper/src/services/document-only-fields.ts`), with the reason `DOCUMENT_ONLY_FIELD`; the field stays blank until the offer document supplies it. Dates, contacts, website, ISIN and face value are not affected. The same refusal applies to the `ipos` door of the field-plan walk (`company_description`, `objectives`), which no longer rank Chittorgarh in the manifest (row E-d52-followups). OD-240's same-source KPI refresh therefore no longer writes. Stored Chittorgarh values (staging: 4,422 counted on 23 Dec) are cleared by a separate repair run after this is merged; until then they stay as they are. | 2026-12-23 | §2.4, OD-164, OD-240 | `scraper/tests/unit/document-only-fields-d52.test.ts` |
| OD-263 | **Order now kept in** [module 1 spec §1](https://claude.ai/artifact/BS57Mb4zp1HNCXnT6W8ru1#1-source-order); (1) confirmed by D202, (3) replaced there. **SPEC CHANGE (class 3)** amending OD-4, OD-57(a)/(b) (which source wins a disagreement) and the hold proposed with D63. *Abhay, 23 Dec 2026 01:26 IST (design log D63): "keep it same for the whole IPO"; the rest decided by the coordinator as owner, row E-rank-order-before-on.* (Spec basis: OD-4, OD-57, OD-237, OD-261, design log D26-D30, D63; searched: source order, issue_size, hold.) **(1)** One source order per IPO for every field, old and new, the IPO's own exchange first (D26-D30 by field family, D63). It replaces OD-4's and OD-57's document-first rule for money, share counts and names once `ENABLE_RANK_TABLE_ORDER=on`; OD-57(c) and admin values are unchanged, status stays date-based. **(2)** The NSE/BSE "issue size" is shares offered x the floor price. A public issue only (a rights issue has one fixed price, so there the product is the issue size and is stored). The exchanges print no issue size: the figure is never stored as `ipos.issue_size`, with the switch off or on. It is still recorded as a disagreeing reading (OD-261), and an exchange-stored size already in the table never blanks a split larger than itself. **(3)** Hold: while an exchange and the filed offer document (RHP, corrigendum, addendum; a document of unrecorded type counts when it is the stored value) disagree on price band, lot or face value, the document's figure is shown, whichever arrived first. The price band advert holds nothing (read by OCR; every disagreement measured 23 Dec 2026 was the advert misread) and the prospectus holds nothing (it prints the final price). | 2026-12-23 | §1.2 | `source-order.test.ts`, `data-consolidation-exchange-issue-size.test.ts`, `source-order-dryrun-64.test.ts`; nightly `d_source_order_exceptions` |
| OD-264 | **SPEC CHANGE (class 3)** amending OD-234. *Decided by the coordinator as owner under Abhay's delegation (brief for row E-witness-smreit, 23 Dec 2026).* (Spec basis: OD-234, OD-259, OD-83; searched: listing existence, NOT_LISTED, REIT, InvIT, trust.) **Decision.** Absence of an identifier is not proof of absence: a row with no symbol, ISIN or BSE scrip code that no list holds reads UNDETERMINED, never NOT_FOUND. The daily read also covers REITs, InvITs and SM REITs (replacing OD-234's sentence that other offering types are not read), looking them up in NSE `REITS_L.csv` and `INVITS_L.csv` as well as the equity lists and the BSE scrip master. Those trust lists are partial (3 REITs on 23 Dec 2026) and BSE's active equity list (5170 rows) held no REIT or InvIT units that day, so a trust no list holds is UNDETERMINED, never NOT_FOUND. **Answer states.** A trusted hit = as OD-234; no hit and no identifier, or no hit on trust units = no NOT_LISTED witness is written and any older one is removed; no hit with an identifier on a non-trust issue with both lists up = two NOT_LISTED witnesses, as OD-234. Measured 23 Dec 2026: PropShare Celestia (BSE 544752, listed 24 Apr 2026) stored with no identifier read NOT_FOUND on staging (run 51189390501). | 2026-12-23 | §2.9 | `scraper/src/services/listing-existence-verdict.ts`, `listing-existence-match.ts`; tests `listing-existence-trusts.test.ts` |
| OD-265 | **SPEC CHANGE (class 3)** amending OD-248. *Built to the coordinator's brief for row E-id-fill-reits (23 Dec 2026, coordinator as owner under Abhay's delegation); the source and the scheme-name reading below were chosen in the build and reported to the coordinator.* (Spec basis: OD-248, OD-69, OD-252, OD-264; searched: scrip master, identity fill, REIT, InvIT, trust units.) **Decision.** The daily BSE key fill also covers REIT, InvIT and SM REIT rows. BSE's active equity list carries no trust units, so their scrip code and ISIN are read from BSE's daily equity file (BhavCopy, series IF), newest day first over at most 30 days until each wanted ISIN is seen. **The proof is unchanged:** the BSE ISIN must equal the row's stored ISIN or the ISIN on the row's own linked list page, a shared or relaunched page gives nothing, and one code or ISIN belongs to one IPO, REIT or InvIT row. An SM REIT that BSE lists under its scheme name alone (PropShare Celestia for "Property Share Investment Trust-Propshare Celestia") passes the name check only when the part after "Trust-" is near-exactly that name. A unit that is on NSE only, or did not trade in the window, stays blank. | 2026-12-23 | §2.3.3.1 | five listed units matched against BSE's quote record |
| OD-266 | **SPEC CHANGE (class 3)** amending OD-209(e) and OD-254 (when child data holds a twin merge). *Coordinator ruling 23 Dec 2026 as owner under Abhay's delegation (row E-A36i), verbatim: "subscription rows are not by themselves a reason to hold. When the pair is proven to be one issue (same CIN or ISIN and the same bid dates), move the child rows to the survivor, drop exact duplicates, and keep them restorable by unmerge. Hold only when the two sets contradict each other for the same time and category, or when the dates show two different issues."* (Spec basis: OD-209, OD-254, OD-92, OD-253.) When the two rows share a CIN or ISIN and both open and close dates are set and equal, the dropped row's reader-facing child rows (subscriptions, documents, financial data, listing performance and the other per-IPO tables) move to the survivor: a row the survivor has no counterpart for moves; an agreeing counterpart is filled where blank and the duplicate deleted; a counterpart that states something else refuses the whole merge. A listing row's live prices and name copy are not compared. Unmerge puts every row back, including a moved or dropped row that was deleted after the merge (the merge log holds those rows whole, with their dependants; a merge logged without them is reported as only partly reversible). A survivor row the merge only filled gives back the filled columns; anything written to it since (a new price) stays on the survivor and is reported, and only a filled column that now says something else blocks the undo. A pair proven only by name (typo twin) keeps the earlier rule. A moved document that was deleted and fetched again under the same link after the merge does not block the undo: the newer row moves back to the restored IPO (rows E-id-unmerge-warns). The registrar's name and link are carried together (row E-registrar-id-merge). On unmerge, a survivor's fetch state, plan rows, extraction failures and open conflict suggestions written since the merge about a document that goes back are reopened or removed (row E-id-unmerge-refetch-state). | 2026-12-23 | §2.3.3.1 | `packages/shared/src/repositories/merge-child-move.ts`, rays-of-belief pair as the test |
| OD-267 | **SPEC CHANGE (class 3)** amending OD-180 and OD-237 (what the list's fresh/OFS columns mean). *Decided by thread "Store true fresh issue for SMEs" under the coordinator's brief (coordinator as owner), 23 Dec 2026, row E-metatech-issuesize-two-fields; reserved od/267.* (Spec basis: OD-85, OD-180, OD-237, OD-261, Appendix A row 3 `fresh + OFS = total`; searched: market maker, fresh_issue, ofs_issue, report 82, firm reservations.) On SME issues report 82's Fresh Capital and Offer for sale leave out the market maker's reserved part (23 Dec: 215 of 216 SME rows of 2026, 0 of 147 mainboard). **Decision.** `fresh_issue` and `ofs_issue` are the whole figures. One leg zero: the other leg is the total incl. firm reservations, written only within 0.5% of the stored, verified issue size. Both legs positive: which holds the reserved part is not stated, so nothing is stored (never assumed to be fresh). The fill's own stored net pair is corrected (replaced when proven, blanked otherwise): by the live cycle until the IPO lists (amends OD-180's refresh: a wrong figure, not a newer reading, so blanking is allowed), and on LISTED rows only by the one-time repair (amends OD-180's freeze). A LISTED pair that also contradicts the issue size is blanked live, as OD-261. | 2026-12-23 | §2.3.3.1 | unit and integration tests on real list rows (Sobo, Meta Tech, Conceptia, Maharaja Polyfab) |
| OD-268 | **SPEC CHANGE (class 3)** extending OD-263 to subscription by category. *Decided by the coordinator as owner, 19 Dec 2026 13:04 IST (design log D59); recorded here 23 Dec (row E-proc-specs-sync).* (Spec basis: OD-263, OD-257, design log D26, D29, D63; searched: subscription, category, stale, flicker.) It amends §1.9 rows 154 to 157 ("newest wins" then holds only among exchange readings once one exists); Appendix A rows 204 to 206 (employee, bNII, sNII) have no Chittorgarh source and this row adds none. **Decision.** (1) Order: the IPO's own exchange, then the other exchange (mainboard only), then Chittorgarh. (2) Each reading stores its URL, fetch time and as-of time. (3) The figure refreshes while the IPO is open and freezes on the exchange's final table. (4) Once any exchange reading exists for an IPO, a Chittorgarh figure is never shown for that IPO again (except the OD-176 amendment of 24 Dec 2026: replacing an exchange reading proven to be from before the close); an exchange reading more than 2 hours old while open stays on the page with its as-of time and does not fall back. | 2026-12-23 | §2.5 | Not built in full (row E-sub-detail, approved 23 Dec, design log D74) |
| OD-269 | **Changed** for the offer document as a source of these dates: [module 1 spec §1](https://claude.ai/artifact/BS57Mb4zp1HNCXnT6W8ru1#1-source-order). **SPEC CHANGE (class 3)** to the refund and credit-of-shares dates (Appendix A rows 39 and 40). *Coordinator as owner, 19 Dec 2026 13:05 IST (design log D60); its source order replaced by Abhay, 23 Dec 2026 01:26 IST (design log D63).* (Spec basis: OD-263, §1.2.1 E-1; searched: refund, credit_of_shares, derived, awaited.) **Decision.** `initiation_of_refunds_date` and `credit_of_shares_date` are never derived from other dates. §1.2.1 E-1 stands unchanged: NSE, then BSE, then Chittorgarh, and the offer document is not a source for these two fields. Where none of them states a date, the value stays blank and the page reads that the date is awaited. D60 also named the RHP's tentative date; this row does not add it as a source. | 2026-12-23 | §1.2.1 | `E1_EXCHANGE_STATED_FIELDS` in `packages/shared/src/repositories/field-sources-repository.ts`; never-derived: no dedicated test named |
| OD-270 | **SPEC CHANGE (class 3)** for the competitive strengths and About blocks. *Decided by the coordinator as owner, 19 Dec 2026 13:06 IST (design log D61).* (Spec basis: D33 value-in-quote check, SEBI-safe content; searched: strength, About, company_description.) **Decision.** Competitive strengths are shown word for word from the RHP, the heading plus its first sentence, length-capped, each with its quote and page, under the label "As stated by the company in the offer document". The About text carries the same label when it comes from the RHP. | 2026-12-23 | §2.11 | Contract: `packages/shared/src/write-path/new-field-registry.ts` (`competitive_strengths`). Reader and page label not built |
| OD-271 | **SPEC CHANGE (class 3)** for document reading. *Abhay, 23 Dec 2026 00:47 IST (design log D70: "I don't want to pay for updated plan which requires Claude API") and 01:05 IST (design log D71: approved all 4 PRs).* (Spec basis: §5.6 O-7, OD-262, OD-263; searched: language model, Claude API, cross-check, pass mark.) **Decision.** (1) No paid API or new paid service reads a document. (2) Built as four steps, test first: stop wrong values; second-site cross-check; simple new fields; hard tables. (3) Each new field or table is behind its own switch, off until it meets its pass mark on real documents with 0 wrong values; Abhay hand-checks at least 5 values per PR. (4) The second site (Chittorgarh) is a check, never a source for a document-only field and never named on the page: compare only for upcoming and open IPOs, same IPO page and period, in ₹ crore; report-only first, then a mismatch holds that value blank and lists it with both numbers and the document page. A missing or unreadable second-site page clears nothing. | 2026-12-23 | §5.6 | Plan: `document-reading/plan-2026-12-23.md` in the project files. Cross-check not built |
| OD-272 | **SPEC CHANGE (class 3)** recording the approved write-path scope. *Abhay, 22 Dec 2026 23:40 IST (design log D64: "Maybe we can prioritize the IPOs which closed in last 1 month").* (Spec basis: design log D23, D50, D58; searched: anchor, selling shareholder, employee discount, blank fill.) **Decision.** (1) The new IPO page fields include anchor investors, selling shareholders (homes: `anchor_investors`, `ipo_selling_shareholders`) and employee discount (`ipo_details.employee_discount`), each with a contract, a write check and a rank row like every other field (contracts and checks were added in PR 2028; the anchor investor and selling shareholder checks are not yet called by any writer). (2) Bad writes are blocked one entry point at a time, each switch brought to Abhay (D50). (3) The blank fill of old rows runs only for IPOs closed in the last month (the tool refuses to run without `--closed-since`; the operator passes the date); older IPOs wait until Abhay asks. | 2026-12-23 | §1 | `new-field-registry.ts`, `new-field-checks.ts`; `scraper/scripts/backfill-legacy-rows-chittorgarh.ts --closed-since`, test `backfill-legacy-rows-closed-window.test.ts` |
| OD-273 | **SPEC CHANGE (class 3)** to what an SME IPO page shows, changing the approved mockup, which hid the line. *Abhay, 23 Dec 2026 10:43 IST (design log D75).* (Spec basis: OD-261, OD-267; searched: offer for sale, OFS line, SME page.) **Decision.** An SME IPO page shows the offer for sale line whenever the stored fresh issue and offer for sale split adds up to the issue size. Where it does not add up, the line stays hidden. | 2026-12-23 | §2.11 | Row E-sme-ofs-line-hidden, building; `web/components/ipo-detail/IssueFactsCards.tsx` |
| OD-274 | **SPEC CHANGE (class 3)** amending Appendix A row 168 (`listing_performance.listing_price`) and the listing step. *Decided by the coordinator as owner under Abhay's delegation, 2026-12-23 07:41 IST, tracker row E-listing-price-open.* (Spec basis: OD-54, OD-145, OD-190, D27, D63; searched: listing price, listing_price, listing_open_price, listing day.) **Decision: the listing price is the opening price on listing day, read from the daily file of the IPO's own exchange (the RHP's designated exchange, else its only listing exchange, else BSE), with the day's close shown beside it and the gain worked from the open against the issue price. Until an exchange file proves the listing day, readers see blank, never the report 25 figure.** Why: the stored value was the reference site's first-day close while the page called it the opening price. Answer states: a matching row by ISIN or BSE scrip code (or, with no stored ISIN, a single NSE symbol row) that is a first trading day (BSE previous close 0, NSE previous close = issue price) = stored; no matching row = blank; a row that is not a first day = blank; the own exchange's file unread = blank, never handed to the other (OD-145); no issue price, or a gain outside -95% to 900% = blank. The report 25 value stays in `listing_price` as listing evidence (OD-190) and is served only when `listing_open_price` is present. | 2026-12-23 | §1.9 | `scraper/src/services/listing-day-price.ts`, `packages/shared/src/utils/listing-day.ts`; `scraper/tests/unit/services/listing-day-price.test.ts`, `packages/shared/src/utils/listing-day.test.ts`; substance check `checkListingPerformance` (listing price differs from open) |
| OD-275 | **SPEC CHANGE (class 3)** amending OD-196 (1). *Decided by the coordinator as owner under Abhay's delegation (row E-id-doc-no-cin-similar-name), 2026-12-23; reversible.* (Spec basis: OD-34/OD-89 CIN first; OD-177; OD-196; matrix section 3 step 4.) **A downloaded document with a readable page 1 is stored only when it is proven to be this IPO's: (a) the page prints the IPO's own CIN (same state, year and registration number); or (b) it prints the company's name whole, as a name of its own (words together and in order, followed by Limited, Ltd, Private or Pvt, not preceded by another name word); or (c) the file is the NSE archive named for the IPO's own symbol.** Words scattered over the page, a longer name that contains ours, and one-character spelling slack no longer prove it (a plural "s" still does). Stock exchanges, depositories and registrars are named on other issuers' documents, so their own are proven by (a) or (c). A document not proven is not stored; it is listed in the discovery attempts and asked again next cycle: `wrong_company` only when the text layer prints another CIN or names another company, else `unproven_company`. A scanned page 1 is read by OCR first; if OCR still cannot read it, `unreadable_cover`; if OCR cannot run at all, the old skip stands (E4). Documents already stored are not re-judged. Measured 2026-12-23: the old rule accepted most current covers for "National Stock Exchange of India Limited"; the new one accepts all 106 current documents with a text layer and all 42 scanned ones read by OCR, and no text-layer cover passes for another IPO's name (578 names); upcoming and open IPOs: 26 judged, 0 refused. **Tightened 2026-12-23 (row E-id-doc-name-proof-edges):** (b) does not apply when page 1 prints CINs and none is the IPO's (OCR text excepted), and a line break does not start a name when the line above is up to three bare words (a wrapped longer name). | 2026-12-23 | section 2.2 | scraper/tests/unit/services/document-issuer-proof.test.ts |
| OD-276 | **SPEC CHANGE (class 3)** to OD-7 for tables read from offer documents. *Decided by the coordinator as owner under Abhay's delegation, 2026-12-23* (Spec basis: §1 document type order, OD-30, OD-156, OD-7; real case: Oswal Cables, whose page kept the DRHP's peer P/E values while the RHP printed others). **The RHP or prospectus replaces the draft's tables: peers, promoters and risk factors (promoter acquisition ranges come from the advert only today). A table the final document was searched for and could not be read is held blank when the draft alone is on record as printing it, not left showing the draft's rows; a draft read again after a final document writes none of these tables and no `ipo_details` column the final document printed; a restated year the draft alone printed is removed once the final document gives three newer years. Rows from another source or another document, admin-owned lists and admin holds are never removed.** | 2026-12-23 | §1.7 | an RHP with an unreadable peer table leaves no DRHP peer row |
| OD-277 | **SPEC CHANGE (class 3)** extending OD-268 (subscription). *Decided by thread "Correct wrong subscription times on IPOs" under the coordinator's brief (coordinator as owner), 23 Dec 2026, row E-sub-nii-market-maker.* (Spec basis: OD-263, OD-268, OD-85; searched: subscription, market maker, BSE_ONLY.) **Decision.** (1) A mainboard IPO listed on both NSE and BSE: one exchange's book alone is not its subscription. It is not stored, and a stored one-book row is not returned to any reader; the page shows the last both-exchange figure or nothing. (2) A BSE SME book: the market maker's reserved shares are taken out of NII. The exchange does not say whether the market maker has bid yet, so NII times and bid are stored only when the NII bids are below the reserved count (it is not in) or the reading is at or after 17:00 IST on the close date (it is in); otherwise they are blank. bNII and sNII are blank. When the reserved count cannot be read, all of NII is blank. The total stays the exchange's own, includes the market maker, and the page says so. (3) Shares offered are the exchange's own count. (4) NSE series `EQ` and `EQUITY` are one OD-85 source key. (5) A reading with a total of zero and no shares bid is not stored and not returned to any reader: BSE's bid table answers all zeros for fixed-price SME issues that do have bids (Maharaja Polyfab, Meta Tech Ventures, 23 Dec 2026). **Amended by OD-397 for an NSE SME:** where the maker's bid is not given apart and the portion is under 1% of NII, NII and bNII are shown with a note. | 2026-12-23 | §2.5 | Built (row E-sub-nii-market-maker) |
| OD-281 | **SPEC CHANGE (class 3)** amending OD-276 for the financial figures. *Decided by the coordinator as owner under Abhay's delegation, 2026-12-23* (Spec basis: §1 document type order, OD-30, OD-276; real cases: Shriram Food Industry and Eco Fuel Systems, whose RHP gave no statements and whose pages kept the DRHP's). **Once the IPO has its RHP or prospectus on file, whether or not its financial statements have been read yet, a figure only the draft printed is blank, in `financial_statements` and `financial_data`: also when the final document could not be read, was read only in part, or had the figure refused; a figure the advert or another document also printed, one with no record of its document, and an admin hold are kept. A final figure about 10x or more from the draft's is a unit or digit misread: it is blank and on the nightly list, never written over the draft; a misread column also holds the years the draft never printed, and two misread amount columns hold every amount. Basic earnings per share is not held by that rule: a share split or bonus restates it tenfold, and the RHP reader emits it only when a second place in the document (the Basis for Issue Price table or another EPS row) agrees; with no such agreement it is blank. A restated year the draft alone printed is still removed only once the final document gives three newer years; until then it stays blank. A draft read after a final document writes no financial figure. A value the RHP or prospectus was read and refused (`ipos`, `ipo_details`) is recorded as refused and listed nightly, and no draft fills it (23 Dec 2026, PR 2040 review W6).** *Wording amended 24 Dec 2026 by the coordinator as owner (tracker row E-doc-figure-gate-edges): this row said "is read"; the rule starts when the document is on file, because from then on a draft figure is unproven and blank is safer. When the record of which document printed a figure cannot be read, every such figure is blank on every IPO, listed ones past OD-287's 30 days included. A stored figure and a record are the same number only as the column holds them (two decimals), with no margin.* **Amended by OD-357: a profit or net worth the final document proves by its own printed return is not judged against the draft.** | 2026-12-23 | §1.7 | an RHP that gives no statements leaves no DRHP figure on the page; an RHP revenue 10x the DRHP's is blank and listed |
| OD-286 | **SPEC CHANGE (class 3)** amending Appendix A row 22 (`ipos.isin`, DOC first) and building its DOC rank. *Decided by the coordinator as owner under Abhay's delegation, 2026-12-23, tracker row E-link-check-refuses-good-pages.* (Spec basis: OD-252, OD-248, OD-69, OD-264; searched: isin, second source, offer document, NO_SECOND_SOURCE.) **Decision: OD-252 is unchanged; the second source it needs is read from the offer document.** The DRHP, RHP or PROSPECTUS fills `ipos.isin` only when blank, and only with the ISIN it states for the company's own equity shares: a sentence naming the company (or the ISIN definitions row), security type 01, a right check digit, no second equity ISIN anywhere in the document, and not from an OCR page. The page and sentence are kept. An exchange ISIN outranks it: the rank is now NSE, BSE, then the document. A differing stored ISIN, or one another IPO holds, is listed for admin and nothing is written. **Answer states:** stated once for the company = value; nothing stated, two equity ISINs, or only a preference or debt ISIN = blank. **Amended 2026-12-24 (coordinator as owner, tracker row E-isin-draft-kept): "only when blank" has one exception, an ISIN that only a DRHP printed is replaced by a different one the RHP or PROSPECTUS states (same checks); and a document that prints the stored ISIN is recorded and counts as its OD-252 second source.** | 2026-12-23 | §2.3.3.1 | offer documents of Oswal Cables, Shriram Food, Harit, Apar, Sillverton |
| OD-287 | **SPEC CHANGE (class 3)** amending OD-281 for figures with no record of their document, which OD-281 kept. *Decided by the coordinator as owner under Abhay's delegation, 2026-12-23.* Reason: an unproven figure must not look final (real case: Oswal Cables, whose pages showed figures no document record carries after its RHP was published). **On an upcoming, open or closed IPO that has its RHP or prospectus, and on a listed one for 30 days after listing, a `financial_statements` or `financial_data` company figure that no document receipt carries with the stored number is blank; an admin hold is kept.** Listed IPOs past 30 days keep such a figure. The read-time P/E (OD-284) takes its EPS and PAT through the same rule. It is decided when the figure is read, so stored values are not changed and a later read that prints the figure brings it back. A figure only the draft printed is blank everywhere, never shown with a draft label (OD-281 unchanged). The 30 days are included because Social Worth Technologies, listed 17 December, showed revenue about 1% of the second site's total income (23 Dec 2026). | 2026-12-23 | §1.7 | an upcoming IPO with an RHP shows no financial figure that no document record carries; a listed IPO past 30 days shows it |
| OD-283 | **SPEC CHANGE (class 3)** amending OD-248. *Decided in the build of row E-listing-price-no-identity (23 Dec 2026, coordinator brief, coordinator as owner under Abhay's delegation).* (Spec basis: OD-248, OD-69, OD-252, OD-265; searched: identity fill, recent days, NSE equity list, ISIN, listing price.) **Decision.** (1) A listed IPO, REIT or InvIT with no ISIN and no BSE code stays in the daily identity fill past the 400-day window, up to 1,095 days, and the Chittorgarh list is read back to the oldest listed row still missing its ISIN, not only the current year. (2) NSE's equity list (mainboard and SME) is an official source like BSE's scrip master: for an issue with no BSE scrip, the list page ISIN that NSE lists under the same company name fills the ISIN. No BSE code is written for it. (3) A bracketed alias in a stored name is ignored in the name check. A name alone still never joins two records (OD-69); with no list page ISIN the fields stay blank. | 2026-12-23 | §2.3.3.2 | a listed NSE-only issue gets its ISIN from two sources; a 440-day-old unidentified row is filled |
| OD-282 | **SPEC CHANGE (class 3)** amending OD-246 (when a stored current price is served). *Decided by the coordinator as owner under Abhay's delegation, 2026-12-23, tracker rows E-price-bonus-split and E-share-action-followups.* (Spec basis: OD-246; no earlier row covers a change of share basis.) Real cases: Orient Technologies (bonus 1:10, ex 5 Jan 2026, too small for the price files to show), Bosch (bonus 3:1 and split, both ex 23 Dec 2026). **Rule: from the ex-date of a bonus issue, share split, consolidation or capital reduction after listing, no current price, current gain, change since issue, since-listing range or chart is served; the IPO page names every such change of that day. Nothing is adjusted by a computed factor. The action comes only from the exchanges' own corporate action data (BSE's list, NSE's daily `bc` file). Until its ex-date, a stored action follows that data: a moved date replaces it, and a withdrawn one clears it once every exchange that lists the IPO has been read. Rights issues, demergers and schemes of arrangement are not handled.** | 2026-12-23 | §1.7 | a 1:10 bonus is not shown as a price fall |
| OD-285 | **SPEC CHANGE (class 3)** amending OD-240 and the Appendix A KPI rows. *Decided by the coordinator as owner under Abhay's delegation, 2026-12-23, tracker row E-kpi-part-year-return; not an owner quote.* (Spec basis: OD-164(e), OD-167, OD-240, OD-275; searched: roe, ronw, KPI, stub, annualised, financial_data.) A return, EPS or P/E figure is shown only with its full fiscal year proven (`financial_data.kpi_periods`, or the offer document's statement rows for the latest full year), and the year is named beside it. A part-year figure is never shown as a yearly one and never annualised by us; a post-issue EPS or P/E the source built on an annualised part year is not shown. A scheduled step proves stored values from the IPO's own Chittorgarh page and replaces a part-year value the page wrote; a document or admin value is never replaced. An admin-saved figure is final (OD-102) and is shown as saved, with no year named. | 2026-12-23 | §1.11 | a part-year return is not shown as a yearly one |
| OD-279 | **SPEC CHANGE (class 3)** amending OD-32 and the order of OD-164(g)'s re-read. *Coordinator decision 23 Dec 2026 (design log D81) under Abhay's delegation, tracker row E-doc-reread-order.* (Spec basis: OD-22, OD-32, OD-164(g), §0.5.1, §2.5.6 item 7; searched: re-read, purge, retention, hard cap.) **Decision.** (a) The re-read passes visit upcoming and open IPOs first, soonest opening first, then closed ones; files the purge takes within 24 hours go ahead of both. (b) The purge keeps an IPO's PDF files past the seven days while a stored document of it is still waiting for an extractor-version re-read, never beyond the 30-day hard cap, which is unchanged. A re-read that ended FAILED or MANUAL_REVIEW is not waiting and holds nothing; with filing extraction switched off nothing is held; withdrawn issues are purged as before. Each purge run logs how many IPOs are held this way, their ids and the bytes held. Why: with 3 reads a cycle, putting upcoming IPOs first would otherwise delete closed IPOs' files before their re-read. **Amendment to (a), 23 Dec 2026** (coordinator decision under Abhay's delegation, tracker row E-rhp-missing-upcoming): upcoming IPOs come before open ones, each soonest opening first. Before any other re-read, the final offer document (PROSPECTUS or RHP, with the RHP's due price band advertisement) of every upcoming, open or closed-within-14-days IPO is offered, the closed ones latest closed first. Files the purge takes within 24 hours still go ahead of all. Why: one IPO's drafts and advertisements could take a cycle's slots and leave the next IPO's final prospectus unread past its opening day (Oswal Cables, 28 Dec). **Second amendment to (a), 24 Dec 2026** (coordinator brief under Abhay's delegation, tracker row E-final-doc-years-missing): "closed-within-14-days" above reads **listed within 30 days (closed within 30 days when no listing date is stored)**, the same 30 days for which the page hides figures no final document confirms (OD-281/287). Why: Airpro, Foodlink and Gujarat Victory were past day 14, behind 184 other IPOs in the queue, with their draft's years on the page (staging read 24 Dec). | 2026-12-23 | §0.5.1, §2.5.6 | re-reads upcoming first; a pending re-read delays the purge up to the hard cap |
| OD-288 | **SPEC CHANGE (class 3)** amending OD-85 (the ACTIVE `NSE_ISSUE` key holds `ipos.symbol`) and OD-129 (a feed never widens a document-held exchange set). *Decided by thread "Show both exchanges and right symbol" under the coordinator's brief (coordinator as owner), 23 Dec 2026, rows E-listing-venue-missing-bse, E-mksons-wrong-nse-symbol, E-ipo-details-exchanges-both.* (Spec basis: OD-85, OD-129, row 17 `listing_exchanges`, row 41 `ipo_details.exchanges`; searched: NSE_ISSUE, listed symbol, equity list, scrip list, both exchanges.) **Decision.** Once a day every LISTED IPO, FPO, REIT and InvIT row with an ISIN is compared, by ISIN and company name, with NSE's lists of listed securities and BSE's active scrip list. (1) A board that lists the ISIN and is not shown is added; boards are never removed. A set an offer document holds is widened only when the document's own record (`ipo_details.exchanges`) also names the board; an ADMIN set is never changed; an SME row never gets a second board. (2) The symbol NSE lists the ISIN under replaces the issue-time symbol; the old one is kept as an alias and its `NSE_ISSUE` key is superseded. (3) A document sentence naming two exchanges for an SME issue is not claimed for any column or provenance row. (4) A run that would change more than 25 rows writes nothing and raises an alert; a shown board missing from its list is logged, never removed; an ADMIN symbol is never changed; every change logs old value, new value and source. | 2026-12-23 | §1.2 | Built (rows E-listing-venue-missing-bse, E-mksons-wrong-nse-symbol, E-ipo-details-exchanges-both) |
| OD-290 | **SPEC CHANGE (class 2)** amending OD-81 and OD-245 (what makes a closed IPO due). *Coordinator decision 23 Dec 2026 under Abhay's delegation, tracker row E-c21-1910-unproven-prod.* (Spec basis: OD-81, OD-99, OD-245; no earlier row covers a writer switch turning on.) The closed-IPO job also picks an IPO closed within the last 31 days (the owner asked for blanks to be filled only for the last month) whose plan rows the writer refused while child table consolidation was off, once it is on, on its own cap of 30. See section 6.1. | 2026-12-23 | §6.1 | on its own cap of 30, ahead of the reader-change picks |
| OD-292 | **SPEC CHANGE (class 3)** amending OD-92 rule (1). *Coordinator decision 24 Dec 2026 as owner under Abhay's delegation, row E-id-unmerge-doc-values* (Spec basis: OD-92, OD-159, OD-62, §2.3.3.3; searched: unmerge, documentId, wrong document). **`--unmerge` also blanks every value on the survivor that was written after the merge from a document that goes back to the restored IPO (the value's `field_sources.data_lineage` names that document), child tables included, and asks for it again.** Values from any other source stay. A value a person set or holds stays and is named. A document value written since the merge with no recorded document is listed for a check by hand, never guessed. A column that cannot be empty is listed. Where only a document read writes the table, the survivor's own document that prints it is queued to be read again. A dry run lists the same. *Row E-unmerge-missed-tables:* the same covers rows with no `field_sources` record, proven by what each document printed (its receipts; for the anchor book, a returned anchor report): selling shareholders, the reservation split and the anchor book are removed and read again; a lead manager track record row goes back to the restored IPO. | 2026-12-24 | §2.3.3.3 | `scraper/tests/integration/unmerge-returned-document-values.integration.test.ts` |
| OD-293 | **SPEC CHANGE (class 3)** amending OD-271 point (4) and the document-reading plan 3d, which compared upcoming and open IPOs only. *Decided by the coordinator as owner under Abhay's delegation, 2026-12-24.* (Spec basis: OD-271, OD-287; searched: second site, cross-check, upcoming and open.) Reason: a figure held blank while the IPO was open came back when its document was re-read after the close. **The second-site check and its hold cover upcoming, open and closed IPOs, and listed ones for 30 days after listing (the OD-287 window).** A listed IPO past 30 days is not compared. Only statement figures read from our own document are compared, never ratios. Their net worth row is not used when their own table prints net worth below reserves in any period (real case: Vishwas Refoils, whose table swaps the net worth years): those figures are listed as having no second value. The hold switch stays off. | 2026-12-24 | §5.6 | re-read a closed IPO's document with a held figure: it stays blank |
| OD-294 | **SPEC CHANGE (class 3)** adding one page field. *Coordinator decision 24 Dec 2026 as owner under Abhay's delegation, design log D88, row E-lm-combined-track-record.* (Spec basis: §1.2 rows 117-120, `brlm_track_record`; searched: track record, BRLM, lead manager.) **Decision.** When the price band advertisement prints one track record figure for all of an IPO's lead managers together, it is stored in `ipo_details.lead_managers_combined_record` with its period, quote and page, and shown as one line that says it covers all the lead managers together, never one of them. Where a figure per manager exists, that is shown instead. It is stored only when the IPO holds two or more lead managers and the period the advert states reads whole; otherwise nothing is shown. No advice or verdict words. Off until `ENABLE_DOC_LM_COMBINED_RECORD=true`. A `brlm_track_record` row is keyed by manager, date and IPO, so two IPOs never share one row. | 2026-12-24 | §2.11 | `scraper/scripts/lm_combined_record.py`, `scraper/src/services/filing-lm-combined.ts`; tests `extract-filing-lm-combined.test.ts`, `filing-persister-lm-combined.test.ts` |
| OD-295 | **SPEC CHANGE (class 1)** implementing D36. *Coordinator decision 24 Dec 2026 under Abhay's delegation, rows E-W12-doc-merge-evidence and E-W12-doc-quote-gaps* (Spec basis: OD-91, OD-161, §9.2 item 9, F-205; searched: quote, page, document_field_receipts). **A value read from an offer document keeps its proof on the document's own record: `document_field_receipts.quote` (the line that prints it) and `page`, or `derived_from` (the quoted figures and unit) for a calculated column. The filing writer fills them for the one-to-one columns of `ipos`, `ipo_details` and `financial_data`; no line that prints the value means no quote, never a made-up one. When the field walk takes a value from a document, it passes that record's proof to the `ipos` merge write, only where the record holds the same value.** List and table rows carry no quote until the readers send one (D55). Documents read before this keep no quote until they are read again. | 2026-12-24 | §9.2 item 9 | `scraper/tests/unit/services/document-value-proof.test.ts`, `scraper/tests/integration/document-field-receipts.integration.test.ts` |
| OD-296 | **SPEC CHANGE (class 3)** amending OD-262, OD-271 point (4), Appendix A's `financial_data` and child-table ranks and the new-field rank rows: Chittorgarh is the last-ranked VALUE source for document figures. *Abhay, 24 Dec 2026 07:03 IST (design log D94: "whatever you are not able to fetch from documents, fetch it from Chittorgarh"). Replaces the coordinator's line in D52 that Chittorgarh is never a value source; design ranks D26 to D30 unchanged.* (Spec basis: OD-73, OD-240, OD-262, OD-271, OD-281, OD-287; searched: Chittorgarh, document-only, financial_data, KPI, second site.) **Decision.** (1) Chittorgarh ranks last for financial statements, KPIs, shareholding, reservation, shares before and after, objects amounts and market maker. Written text (description, strengths) is never copied from it. (2) Every ordinary write door still refuses it for a document-only column (OD-262); the one writer is a checked blank fill behind `ENABLE_CHITTORGARH_VALUE_FILL` (unset: on in staging, off in production and any unknown slot; production is turned on by a reviewed change after the staging proof), for upcoming and open IPOs and those closed in the last 30 days; older IPOs are postponed. Filled after the field error rates of 24 Dec 2026 (row E-cg-coverage): yearly total income, EBITDA, PAT, net worth, reserves, total assets; the latest 31 March ROE, RoNW, debt to equity, ROCE and NAV; and the matching `financial_data` net worth, reserves, assets, ROE, RoNW and debt to equity. NOT filled: borrowings, pre and post issue EPS, promoter holding, P/B, revenue. (3) The fill writes a blank cell, or a cell it owns (source Chittorgarh, no document record of that number, and unchanged since the fill wrote it). A document value always replaces it; it never replaces a document, exchange or admin value. (4) Left blank: figures whose page does not say restated; a basis that differs from the documents' rows, or any overlapping figure that disagrees; a figure equal to a superseded draft figure once the RHP or prospectus is filed; a figure ten times away from a document figure; net worth above total assets. Year, consolidated or standalone, unit and part-year end date are stored with a statement figure; `financial_data` balance-sheet columns take the latest full year only. (5) Each value carries the fill's mark with the number, page URL and fetch time, and the page is read again every 6 hours, so a changed page changes the value. (6) The final-figure read rule (OD-281, OD-287) shows a marked number that no draft record carries. (7) The D52 detection counts only unmarked Chittorgarh values. | 2026-12-24 | §2.4, OD-262, OD-271, OD-287 | `scraper/tests/unit/services/chittorgarh-value-fill-plan.test.ts`, `scraper/tests/integration/chittorgarh-value-fill.integration.test.ts` **Amended 26 Dec 2026 (row E-fill-rounding-blank):** a document figure within half of the page's last printed digit (₹0.005 crore, in the row's unit) is the same figure, not a contradiction; the fill then stores the document's own figure, recorded as the document's. A larger difference is treated as before. |
| OD-297 | **SPEC CHANGE (class 3)** amending OD-284 (added figures; its market cap and diluted-EPS P/E are unchanged). *Coordinator decision, 2026-12-24, row E-valuation-from-fills; not an owner quote.* (Spec basis: OD-284, OD-285, OD-287, OD-296; searched: post-issue EPS, price to book, P/BV, market cap.) The IPO page also computes, at read time and from the latest full fiscal year's one statement row (so one basis, named beside the figure): **EPS after the issue** = profit / shares after the issue; **P/E after the issue** = upper price / that EPS; **price to book** = price / net asset value per share at that year end. A price band shows a range for P/E on diluted EPS and for price to book; figures that depend on the share count are at the upper price. Blank, never guessed: a loss; a part year; no unit; a market cap that is itself blank; fewer shares after than before; a multiple under 2 or over 1000; an EPS above 1.02x or below 0.2x the diluted EPS, or a diluted EPS that shows a loss; a consolidated statement, or one whose group or parent-only status is unknown (with or without a diluted EPS), whose printed return on net worth is more than 1% away from profit / net worth (the profit may include the minority share; real cases: Lalbaba Engineering, Neptune Holidays); a printed post-issue EPS more than 5% away; for price to book, net worth / book value per share outside 0.8x to 1.25x the shares before the issue. | 2026-12-24 | OD-284 | row E-valuation-from-fills |
| OD-298 | **SPEC CHANGE (class 3)** amending OD-237 and OD-261 (which open issue-size conflict blocks the fresh/OFS fill). *Ruled by the coordinator as owner under Abhay's delegation, 24 Dec 2026, row E-upcoming-28dec-complete; reserved od/298.* (Spec basis: OD-237, OD-261, OD-180; searched: CRITICAL, data_conflicts, shares offered, anchor.) BSE's issue-size figure is shares offered x the LOWER price band, from the open day without the anchor portion, so it can sit far below the real total (Anjali Labtech: 770 cr against 1,100 cr) and its open CRITICAL conflict kept a correct split blank. **Decision.** An open CRITICAL `ipos.issueSize` conflict against a BSE figure stops counting only when ALL hold: (1) NSE or the final document (RHP or prospectus, never a draft) states the other side's total; (2) fresh + offer for sale adds up to that total within 0.5%; (3) BSE's figure is lower. "NSE states" = the NSE-owned stored size, a supplied NSE witness, or NSE's latest reading taken before the open day. In every other case, and while any one open conflict fails, the conflict still blocks. A released total counts as an independent reading for OD-237; the split must still fit the issue size the page shows. **Answer states:** all three -> write (or replace the fill's own stale pair); any missing -> ISSUE_SIZE_CONFLICT, and a contradicting own pair is blanked as under OD-261. | 2026-12-24 | OD-237, OD-261 | `scraper/src/services/fresh-ofs-issue-size-guard.ts`, `scraper/src/services/issue-size-conflict-readings.ts` |
| OD-299 | **SPEC CHANGE (class 3)** amending OD-176. *Coordinator decision 24 Dec 2026 as owner under Abhay's delegation, row E-fill-subscription-closed* (Spec basis: OD-176 read window and once-only rule, D54; searched: final subscription, share counts, two IST days). **A final subscription figure without share counts is asked for again.** Measured 24 Dec 2026: closed IPOs held a total only, or nothing, because the pass stopped two IST days after close and treated an equal total as done. New rule: an IPO whose stored final reading has no share counts is re-asked from its exchange until 30 days after close (LISTED rows included), under the same attempt spacing, cap and protection checks. These late reads never fail the live job. An equal total that brings share counts is written. | 2026-12-24 | §2.1 | `scraper/tests/unit/final-subscription-pass.test.ts` proves the late read and the equal-total write; behind `ENABLE_FINAL_SUBSCRIPTION_PASS` |
| OD-300 | **SPEC CHANGE (class 3)** amending OD-296. *Coordinator decision 24 Dec 2026 as owner under Abhay's delegation, row E-fill-offer-fields* (Spec basis: OD-296, D94, Appendix A row 30, check E7; searched: company website, lead manager, promoters). **Two classes of wrong stored value.** Measured 24 Dec 2026 on 448 IPOs: 13 of 252 websites were a lead manager's or address text ("H.No"), and 26 promoter lists were shorter than the page's list that holds every stored name. Rules: (1) a lead manager's or registrar's domain, sharing no word with the company name, is never stored as the company website; the filing writers refuse it, a sweep blanks it (holds respected) and the Chittorgarh fill then supplies the company's own; (2) Chittorgarh may replace a promoter list only when its list contains every stored name (a cut name counts) and adds names or completes one; a filing re-read does not cut that fuller list back; a list with any name not contained is left and reported. | 2026-12-24 | §2.1 | `scraper/tests/unit/services/offer-class-rules.test.ts`; sweep and fill behind `ENABLE_CHITTORGARH_VALUE_FILL` |
| OD-301 | **SPEC CHANGE (class 3)** amending OD-298 (a second way an open issue-size conflict stops counting). *Ruled by the coordinator as owner under Abhay's delegation, 24 Dec 2026, row E-size-conflicts-open; reserved od/301.* (Spec basis: OD-237, OD-261, OD-298; searched: CRITICAL, data_conflicts, anchor, shares offered.) An exchange's issue-size reading is either shares offered x floor price (from the open day without the anchor portion) or a bare share count recorded as if it were rupees. **Decision.** A conflict between one exchange figure and one other figure stops counting only when the exchange figure is lower, the other total is the one the page shows (within 0.5%), and the exchange's own figures give that total within 0.5% by one of: (a) its share count x floor or cap price; (b) (its public shares + anchor shares) x cap price (fixed share count); (c) anchor rupees + its public book at the floor price (fixed rupee size). The anchor book counts only when it was read from the exchange's anchor report (it has investor names; a website fill has none) and its price per share is inside the band. A website is never the only witness. **Answer states:** backed -> the conflict does not block the fresh/OFS fill; no anchor book, no price band, or a sum that does not close -> ISSUE_SIZE_CONFLICT as before. | 2026-12-24 | OD-298 | `scraper/src/services/fresh-ofs-issue-size-guard.ts`, `scraper/src/services/issue-size-conflict-readings.ts` |
| OD-302 | **SPEC CHANGE (class 3)** to how built document fields are switched on. *Coordinator decision 24 Dec 2026 09:50 IST as owner under Abhay's delegation, row E-built-fields-switched-off; reserved od/302.* (Spec basis: OD-296, D50, D88; searched: switch, ENABLE_DOC, ENABLE_IPO, flag.) **Decision.** (1) One slot rule (`switchOn`, `packages/shared/src/utils/slot-switches.ts`): a listed switch that no server file sets is on in staging and off in production and in an unknown slot; an explicit server value wins. Listed: `ENABLE_DOC_ABOUT`, `ENABLE_DOC_STRENGTHS`, `ENABLE_IPO_STRENGTHS`, `ENABLE_DOC_RESERVATION`, `ENABLE_IPO_MAX_APPLICANTS`, `ENABLE_DOC_MARKET_MAKER_SHARES`, `ENABLE_DOC_SHARE_COUNTS`, `ENABLE_IPO_SHARE_COUNTS`, `ENABLE_DOC_PRE_IPO_PLACEMENT`, `ENABLE_DOC_SELLING_SHAREHOLDERS`, `ENABLE_IPO_SELLING_SHAREHOLDERS`, `ENABLE_DOC_LM_COMBINED_RECORD`, `ENABLE_DOC_OBJECTS_QUOTED`. Not listed: issue size in shares, employee discount, shareholding block, document financial tables, second-site hold and every write-door switch (D50). (2) The reading receipt (`document_fetch_state.read_switches`) records which reader switches were on; a document read while one was off is read again once it is on, upcoming and open IPOs first, with no extractor version bump. (3) The ruled objects table is checked against the stored fresh issue amount when the document prints none; when it is refused the text-read table is saved as before. | 2026-12-24 | E-built-fields-switched-off | `packages/shared/src/utils/slot-switches.ts`, `scraper/src/services/document-read-switches.ts`; tests `slot-switches.test.ts`, `document-read-switches.test.ts` |
| OD-303 | **SPEC CHANGE (class 3)** amending OD-296. *Coordinator decision 24 Dec 2026 as owner under Abhay's delegation, rows E-cg-fill-warnings and E-cg-structure-warnings* (Spec basis: OD-296, D94, R-PR2166 W1-W5, W8, W9; searched: restated, basis, unprinted year, page budget, queue). Two rules of the Chittorgarh value fill. (1) A stored financial year the page does not print gets no figure, and it blocks the other years only while no other year proves the page is on the same basis as the documents; a year the page does print and cannot confirm still blocks the fill. (2) When more pages are due than one cycle may read, open and upcoming IPOs are read first, then pages never read before re-reads, oldest first. | 2026-12-24 | §2.1 | `scraper/tests/unit/services/chittorgarh-value-fill-plan.test.ts`, `scraper/tests/integration/chittorgarh-value-fill.integration.test.ts`; behind `ENABLE_CHITTORGARH_VALUE_FILL` |
| OD-304 | **SPEC CHANGE (class 3)** amending OD-285 and OD-296. *Coordinator brief, 2026-12-24, tracker row E-fin-kpi-stale; not an owner quote.* (Spec basis: OD-73, OD-102, OD-240, OD-285, OD-296; searched: source record, provenance, roe, ronw, debtToEquity, part year, financial_data.) Read on production 24 Dec 2026: 90 listed IPOs hold ROE, RoNW or debt to equity copied from a part-year column, and no source record exists for them. **Decision.** (1) A stored ROE, RoNW or debt to equity with no source record is unproven: the latest full year printed on the IPO's own Chittorgarh page replaces it, unless the offer document's statements print the stored value for their latest full year, those statements are for a newer year than the page, or an admin saved it. A value with a document source is never replaced. (2) Debt to equity is shown only with a proven year, like the returns. (3) Earnings per share and P/E with no source record are not replaced; they stay hidden unless the page proves them. | 2026-12-24 | §1.11, OD-285, OD-296 | `scraper/tests/unit/services/kpi-period-fill.test.ts`, `packages/shared/src/utils/kpi-period.test.ts`, `scraper/tests/integration/chittorgarh-value-fill.integration.test.ts` |
| OD-305 | **SPEC CHANGE (class 3)** amending OD-274 and refining OD-69 for the listing price only. *Built in row E-listing-price-open (24 Dec 2026, coordinator brief).* (Spec basis: OD-69 a name alone never joins two records, OD-182 name plus a date links a page, OD-274, OD-283; searched: listing price, identity, name, daily file.) **Decision: (1) A listed IPO with no stored ISIN match, no symbol match and no BSE scrip code takes its row of the daily file by name, only among securities whose FIRST trading day is the listing date being read (BSE previous close 0, NSE previous close = issue price), with the same name (similarity 0.97 or more) and exactly one ISIN across both files. The blank ISIN is filled from that row as for any matched row. (2) For a day before 8 Jul 2024 with no file at the current address, the exchange's old file (zipped CSV) is read.** Why: Sobo Films (BSE SME, listed 16 Dec 2026) stayed blank although the BSE file of that day names it, and every listing before July 2024 had no readable file. Measured 24 Dec on production rows with identifiers removed: 285 of 381 listed IPOs matched by name, each with its stored ISIN, 0 wrong. | 2026-12-24 | §1.9 | `scraper/src/services/listing-day-price.ts`, `scraper/src/scrapers/exchange-daily-file.ts`; `scraper/tests/unit/services/listing-day-price-unmatched.test.ts` |
| OD-306 | **SPEC CHANGE (class 3)** amending OD-296. *Coordinator brief, 2026-12-24, rows E-cg-offer-fill-warnings and E-final-subscription-time-label; not an owner quote.* (Spec basis: OD-281, OD-287, OD-296, OD-176; searched: draft figure, hidden, overwrite, market maker, offer size.) **Decision.** (1) The checked Chittorgarh fill may replace a stored draft figure that the page hides; never a value a final document, an exchange or an admin gave. (1a) *Coordinator ruling, 2026-12-24.* When Chittorgarh prints the same number as a hidden draft figure, Chittorgarh is recorded as its second source and the page shows it; not when any other document printed another number for that cell. This narrows OD-281 and OD-287 for that case. (2) A Chittorgarh page whose offer total differs from the total our own non-draft document prints gives no after-issue share count, category share or market maker figure, and the fill takes back its own (real case: Apar Advertisers, page 25,07,200 shares, RHP 24,99,200). *Amended 31 Dec 2026 (coordinator, row E-maharaja-mm-shares-blank; from D101 and D202):* a share count stays, or fills, when the IPO's newest filing prints the same number on that count's own row, no stored filing text prints another number there, no correction notice is unchecked and the parts fit the filing's total (two current documents of the newest filing type that print different offer totals leave the total unknown, so no part is shown); percentages, amounts, applicant counts and every other count from the page's total stay withheld, each with its reason (real case: Maharaja Polyfab, market maker 5,44,000 printed, page total 56,52,800 against 56,51,200). *Amended 1 Jan 2027 (coordinator, row E-total-income-blank-after-release):* the filing save step decides (1a) with the same function as the page (`figureOrigin`), so a later final document that does not print such a figure leaves it stored (real case: Mother Agri, total income FY2024 and FY2025 emptied by the prospectus read). | 2026-12-24 | §1.11, OD-281, OD-296 | `scraper/tests/integration/chittorgarh-value-fill.integration.test.ts`, `scraper/tests/unit/services/chittorgarh-issue-structure.test.ts` |
| OD-307 | **SPEC CHANGE (class 3)** amending OD-224 and F-240. *Coordinator brief as owner under Abhay's delegation, 2026-12-24 (tracker row E-ocr-blank-hold); coordinator ruling on this row is required before the merge.* (Spec basis: F-240, OD-97(b), OD-212, OD-224, OD-217; searched: OCR, MIXED, empty column, blank, textReceipts.) **Rule: the filing persister does not write an OCR or MIXED value into an EMPTY `ipos` or `ipo_details` column unless a second source prints the same figure.** Second sources, and no others: (a) the IPO's best text-page read of that field, best meaning the text reads no other text read supersedes under the plan-row comparator, all of which must equal the value; (b) for `ipo_details.faceValue` and `ipo_details.lotMultiple`, the IPO row's own `faceValue` / `lotSize` when `field_sources` names a website or exchange owner. **Answer states:** TEXT or unknown mark = written (OD-97(b)); proven = written; unproven, disagreeing, or text reads unreadable = column stays blank and is listed as skipped, not listed for the admin (nothing is stored to conflict with); the document receipt is still filed. Child tables (financial statements, valuation, peers, shareholding) are not covered. Values already stored are not changed. Measured 2026-12-24 on production, 40 recent IPOs: 82 OCR values written into empty `ipo_details` columns on 11 IPOs, all from price band adverts. | 2026-12-24 | §2.5 | `scraper/src/services/ocr-value-mark.ts`, `scraper/src/services/filing-persister.ts`; test `filing-persister-ocr-blank-hold.test.ts` |
| OD-383 | **SPEC CHANGE (class 3)** adding one second source to OD-307. *Coordinator brief as owner under Abhay's delegation, 2026-12-26 (tracker row E-ocr-share-sum-proof).* (Spec basis: OD-307, D51, OD-284, F-240; searched: shares after the issue, market cap, OCR, post issue.) **Rule: an OCR or MIXED `ipo_details.sharesPostIssue` is written into an empty column when ALL hold:** (a) the best text-layer read of the shares before the issue and of the fresh issue amount, each from an RHP or prospectus, exist; (b) shares before + floor(fresh issue amount / upper price) equals the read count to the single share; (c) the upper price the IPO holds is the one the OCR document prints; (d) count x upper price equals the printed market cap to two decimals of the document's unit; (e) no correction notice is unchecked. Anything else stays held. The market cap on the page follows from the count (D51). No other column gains this source, and no holding percentage is ever released this way. An issue with no fresh shares is not covered. A stored count is replaced by a different OCR or MIXED count only when the new one passes the same proof. | 2026-12-26 | §2.5 | `scraper/src/services/ocr-value-mark.ts`, `scraper/src/services/filing-persister.ts`; test `filing-persister-ocr-share-sum.test.ts` |
| OD-308 | **SPEC CHANGE (class 3).** *Coordinator decision 24 Dec 2026 under Abhay's delegation.* "Promoter holding" means promoter plus promoter group. (1) A figure the documents prove as that total is shown. (2) An unproven stored figure stays only if Chittorgarh's holding before the issue is within 0.5 points; the comparison runs in every slot, because it only decides whether to keep our own figure. It is blanked only after that comparison fails, or after three tries find no page or no figure; a failed read counts no try and fails the cycle step, and a 200 answer with no issuer name, a first list page with no rows or list rows with no company or link is a failed read. A missing page or figure counts as a try only while, in the same cycle, a page already compared is still found in the list and still gives a holding figure, so a layout change on that site blanks nothing. A link answering 404 or 410 is no page, not a failed read. A page whose source read fails shows the holding blank. An unproven holding before the issue decides both columns. (3) Neither: blank. Chittorgarh's figure is NOT shown or stored as ours: against 42 filings it differed by over 0.5 points on 5 (up to 9.47). | 2026-12-24 | §2.4, OD-296 | `scraper/src/services/promoter-holding-check.ts`, `packages/shared/src/utils/promoter-holding-check.ts`; tests `promoter-holding-check.test.ts`, `promoter-holding-basis.test.ts` |
| OD-309 | **SPEC CHANGE (class 3)** amending OD-296. *Coordinator ruling, 2026-12-24, tracker row E-paras-net-worth-source (od/309, partly approved); not an owner quote.* (Spec basis: OD-285, OD-296, OD-304; searched: net worth, reserves, total assets, borrowing, source record, part year.) Read 24 Dec 2026: older runs copied the Chittorgarh page's part-year column into `financial_data` balance-sheet columns, and the checked fill visited none of those IPOs. **Decision.** A stored figure is unproven when it has no source record (or an unmarked Chittorgarh one) and no document record of its number. (1) An unproven net worth, reserves or total assets figure that equals a part-year column of the IPO's own Chittorgarh page is replaced with the latest full year, or blanked when the page has no usable full-year figure; an unproven borrowings figure that equals a part-year column is blanked, never replaced. (2) An unproven per-year total income, profit or EBITDA is replaced only when the page prints a different number for the same full year; it is never blanked, and one the page does not print is left. Revenue is left. (3) This applies at any age, on 10 extra pages a cycle, one read per IPO per 90 days; outside the fill's window nothing blank is filled. A document, exchange or admin value is never changed. Unsourced per-year figures that match the page, or that it cannot check, stay as they are. | 2026-12-24 | OD-296 | `scraper/tests/unit/services/chittorgarh-value-fill-plan.test.ts`, `scraper/tests/unit/services/chittorgarh-value-fill-queue.test.ts`, `scraper/tests/integration/chittorgarh-value-fill.integration.test.ts` |
| OD-314 | **SPEC CHANGE (class 3)**: three OD-302 switches are turned on in production. *Coordinator decision 24 Dec 2026 as owner under Abhay's delegation, row E-show-share-facts-live.* (Spec basis: OD-302, OD-306; searched: switch, share count, selling shareholder, max allottees.) **Decision.** `PRODUCTION_PROVEN_SWITCHES` (`packages/shared/src/utils/slot-switches.ts`): `ENABLE_IPO_SHARE_COUNTS`, `ENABLE_IPO_SELLING_SHAREHOLDERS`, `ENABLE_IPO_MAX_APPLICANTS` are on when unset in production; a server value of `false` switches one off. `ENABLE_DOC_SHARE_COUNTS` stays staging-only: its values were not compared over one staging cycle, and it replaces a Chittorgarh-page figure with any offer document's, a draft's included (OD-154/OD-241). Proof: the 56 current IPOs' stored staging values were compared with Chittorgarh and 22 offer documents, no wrong value found except one offer-size clash (apar) that OD-306 blanks; some stay blank, 8 of 16 seller lists were not checked in filings, and the pages were proven on a local build, not on staging. A Chittorgarh selling-shareholder count is labelled as worked out at the upper price where the offer is a rupee amount, and the price-dependent share counts say 'At the upper price' except on a fixed-price issue. | 2026-12-24 | E-show-share-facts-live | `packages/shared/src/utils/slot-switches.ts`; tests `slot-switches.test.ts`, `derived-and-sellers.test.tsx` |
| OD-318 | **SPEC CHANGE (class 3)**: more document sections on production (amends OD-302's list). *Coordinator decision 24 Dec 2026 as owner under Abhay's delegation, row E-turn-on-doc-sections.* (Spec basis: OD-302, OD-314, D61; searched: switch, ENABLE_DOC, strengths, reservation, objects, shareholding.) **Decision.** (1) `ENABLE_DOC_STRENGTHS`, `ENABLE_IPO_STRENGTHS` and `ENABLE_DOC_OBJECTS_QUOTED` are on in production (measured against the filings; strengths have no other writer; a strengths list with an item that cannot be quoted is not published at all; objects rows are refused when they add up to more than the fresh issue). (2) `ENABLE_DOCUMENT_FINANCIAL_TABLES` and `ENABLE_SHAREHOLDING_BLOCK` follow the slot rule: on in staging so they can be measured, off in production. (3) `ENABLE_DOC_ABOUT` stays off in production until the page prints a source line under About. (4) `ENABLE_DOC_RESERVATION` stays off in production: it would replace share counts already filled from other sources and has not run through a staging cycle with values compared per IPO. An explicit server `false` switches any of them off. | 2026-12-24 | E-turn-on-doc-sections | `packages/shared/src/utils/slot-switches.ts`; tests `slot-switches.test.ts`, `document-read-switches.test.ts` |
| OD-319 | **SPEC CHANGE (class 3)** amending OD-268 for this case only. *Coordinator ruling, 24 Dec 2026, tracker row E-final-sub-base-difference (od/319); not an owner quote.* (Spec basis: OD-263, OD-268, OD-296; searched: subscription, category, blank, market maker, Chittorgarh; OD-258 for the page wording.) **Why:** NSE answers an SME issue's category table with zero shares offered, so no exchange reading carries the category multiples. **Decision.** Chittorgarh may fill a blank subscription category of an SME IPO when all of these hold: the IPO is closed and Chittorgarh's bid book is timed after bidding closed; the cell is blank (an exchange figure is never replaced); Chittorgarh's total matches ours to two decimals once the market maker is removed; its own categories add up to its own total; the cell records Chittorgarh as its source, the page says the figure is not from the exchange (OD-258: the reader line never names a third-party site), and an exchange figure replaces it if one ever arrives. If any of these fails the cell stays blank with the reason. The total stays the exchange's. Mainboard is not included. | 2026-12-24 | OD-268 | `scraper/tests/unit/services/chittorgarh-sme-category-fill.test.ts`, `scraper/tests/integration/chittorgarh-sme-category-fill.integration.test.ts` |
| OD-328 | **SPEC CHANGE (class 3)**: the share reservation and About readers on production (replaces OD-318 items (3) and (4)). *Coordinator decision 24 Dec 2026 as owner under Abhay's delegation, rows E-reservation-read and E-about-source-line.* (Spec basis: OD-302, OD-318, D94, D105; searched: switch, reservation, about, source line.) **Decision.** (1) `ENABLE_DOC_RESERVATION` is on in production: on 48 filings of current IPOs every one that prints category counts was read, 55 of 56 figures agreed with Chittorgarh and the one difference was Chittorgarh's error by the filing's own sum. A fixed-price issue, which has no institutional category, is stored when its two categories add to the offer. Only printed counts are stored; where a filing prints dots the counts stay blank and the page shows the printed percentages with a line saying the counts are not available. When the reader saw the QIB and non-institutional rows print [●] (red herring or prospectus), that is recorded as a stated absence and the line says the document leaves the counts blank until the price is fixed; a red herring record is not shown once a prospectus is on file (row E-reservation-counts-dots; sources tested for the 23 such filings: adverts print none, exchange figures are not comparable, Chittorgarh is barred by D103). (2) `ENABLE_DOC_ABOUT` is on in production: the text is verbatim from the filing and the page prints its source under About ("From the offer document"; a third-party source is never named). A closing "for details see page N" sentence is not kept. No share count is taken from a filing while a corrigendum is on file for the IPO: Apar Advertisers' corrigendum of 16 Dec 2026 revised the issue and category counts its red herring prints (5 of 56 current IPOs had a corrigendum on file on 24 Dec). **Amended, D106 (coordinator, 24 Dec 2026 18:14 IST), narrowing D103/D104 for one case:** where the filing prints [●] for the category counts, Chittorgarh's QIB, non-institutional, retail and employee counts are written only when all hold for that IPO: the filing's blank is recorded; no prospectus and no unchecked corrigendum is on file; the categories add up exactly to the page's total; that total is one the filing prints or an exchange offers (ex anchor, or ex anchor and market maker); each category is within 0.01 of the percentage of the net offer the filing prints. A failed check leaves the stated reason. An employee or market maker count must also be given by the filing or an exchange, and while a corrigendum is unchecked the Chittorgarh fill keeps no share count at all, including one the filing prints. On 24 Dec 4 of 23 such IPOs pass. | 2026-12-24 | E-reservation-read, E-about-source-line | `packages/shared/src/utils/slot-switches.ts`, `scraper/scripts/issue_share_facts.py`, `web/lib/ipo-detail/about-source.ts`; tests `test_issue_share_facts.py`, `about-source.test.ts` |
| OD-310 | **SPEC CHANGE (class 3)** amending OD-277. *Coordinator decision 24 Dec 2026, 13:41 IST, under Abhay's owner mode.* Some SME demand tables on BSE print the shares bid but no shares offered and no times (BSE IPO 8167, 24 Dec 2026). The total is then computed as all shares bid divided by all shares of the issue, the market maker's part in both. Only when: neither SME table prints a total; the BSE detail states the share count and the market maker portion; the book shows the market maker's own bid (one application of exactly that count); the price band is not a range; and the categories add up to the total. A printed total always wins; anything unclear stays blank. No category figures. The reading's provenance row says it was computed from BSE's bids. Proof on 8162, 8156, 8143, 8137, 8128 and 8120: shares bid over issue shares equalled BSE's printed multiple to four decimals. | | | |
| OD-344 | **SPEC CHANGE (class 3)** amending OD-56, OD-98 and §6.1 (the walk reads no document). *Coordinator brief 24 Dec 2026 under Abhay's delegation, tracker row E-final-doc-never-read.* (Spec basis: OD-19, OD-22, OD-55, OD-56, OD-98, §6; searched: closed IPO, old IPO, never read, linked, backfill.) **Decision.** A final offer document (PROSPECTUS or RHP) that is linked but was never read, on a `LISTED` IPO past the live window with no final document read, is downloaded and read by the 22:00 IST closed-job wake: most recently listed first (coordinator ruling 24 Dec; OD-19 says latest closed first, nearly the same order), at most 10 IPOs a night, after the data lock is released, nothing new after 45 minutes or after 23:15 IST. A file whose cover could not be checked is not stored. It goes through the ordinary download checks (cover-page company check on every host); a company-hosted prospectus must also be bound by CIN or filing date (OD-89 binding, which does not cover an RHP). Each failure is recorded on the document row as dead link, scan, refused or unreachable; a settled one is not asked again at the same reader version, an unreachable one at most three nights. Behind `ENABLE_LINKED_DOC_FETCH` (default off). The data-quality watchdog pages the owner when documents are queued and no night has taken one for three days. Why: discovery downloads live-window IPOs only and the extraction-only pass reads stored files only, so 76 IPOs on production (78 documents, 68 never downloaded) were picked up by nothing. | 2026-12-24 | §2.1, §6 | linked final documents of old IPOs are read |
| OD-311 | **SPEC CHANGE (class 3).** *Coordinator assignment 24 Dec 2026 under Abhay's delegation (tracker rows E-plan-bse-sme-bid-facts, E-plan-remove-fields, E-plan-walk-credit).* (Spec basis: §6.4, OD-93, OD-167.) The field plan asks only for what a source can answer and a page shows. (1) BSE's issue detail record answers sponsor banks, tick size and market timings. (2) No row is planned for: ipo_details min_investment (computed), lead_managers (copy of ipos.lead_managers), cut_off_price, registrar_link; financial_data current_ratio, quick_ratio, inventory_turnover; ipo_details.isin and listing prices while the IPO is not listed; and, for SME on BSE only, category_details, max_retail_subscription and the three employee reservation fields, which neither BSE, the price band advert nor Chittorgarh prints for that segment. Already-planned open rows for these keys are deleted at the next planting; a row that holds a value or was reopened by a policy change stays. (3) When every ranked source has failed to supply a field and its own writer has already stored a value, the row closes as SUPPLIED with cause STORED_BY_WRITER and the walk writes nothing. Appendix A ranks do not change. | 2026-12-24 | §6.4, OD-93, OD-167 | `packages/shared/src/services/field-plan-generator.ts` (`unplannedFieldKeys`), `scraper/src/services/field-plan-walk-stored-values.ts`; tests `field-plan-unplanned-fields.test.ts`, `field-plan-walk-stored-values.test.ts`, `field-plan-walk-bse-sme-bid-facts.test.ts` |
| OD-312 | **SPEC CHANGE (class 3).** *Coordinator ruling 24 Dec 2026 14:06 IST (od/312), on Abhay's D99 to D101: a blank's reason is proven for that IPO, never assumed.* Every IPO page field with no value states one of four reasons, from one rule (`web/lib/ipo-detail/blank-reason.ts`). **Not announced yet**: the event that creates the value is provably in the future (price, lot and dates only while UPCOMING with no open date and no price band advert, RHP or Prospectus on file; subscription before bidding; anchor book more than 5 days before bidding; listing price before listing). **Not applicable to this IPO**: the other leg is the whole issue or a source gave a zero, or the offer document states pure offer for sale, loss or no identifiable promoter; the anchor round of an issue an exchange calls fixed-price (nothing is said when the type is missing or doubtful); a field the IPO type does not have is not listed. **Not stated in the offer document**: the newest open record is a stated absence from a completed Prospectus (or the RHP when there is no Prospectus), read by the current reader version, and no source on record gave a value. **Not confirmed yet**: everything else (including any failed evidence read), including an absence recorded by an older reader; it counts as our failure. The page says it in place or in one note; `/api/ipos/[slug]` serves the codes as `blankReasons` (`NOT_ANNOUNCED_YET`, `NOT_APPLICABLE`, `NOT_IN_FILING`, `UNCONFIRMED`). Limit: only sources we ask are checked; the nightly check covers other sites. Replaces the "To be declared" / "Not available yet" / "Date awaited" wording. | 2026-12-24 | §1.11 | Row E-blank-reasons. Tests: `blank-reason.test.ts`, `blank-reasons-evidence.test.ts`. |
| OD-313 | **SPEC CHANGE (class 3)** amending OD-56, OD-81 and OD-216. *Coordinator assignment as owner under Abhay's delegation, 2026-12-24 (tracker row E-current-filings-missing; OD-313 reserved).* (Spec basis: OD-56 once per stage change, OD-81 event list, OD-216 never-settled keyed LISTED rows, section 2 "never on a backoff timer"; searched: bse_ipo_no, IPO_NO, not_on_board, identifier, E1687.) A BSE issue's filings are read from BSE's detail record, which needs the IPO number; BSE's board lists only live and forthcoming issues. A row asked at LISTED with no number stayed closed after the number was bound, because a LISTED row is asked once and another document type's NOT_APPLICABLE row counted the IPO as settled. **Decision: holding the IPO number while BSE has never answered for it is an event.** (1) An open row of a LISTED IPO that holds its BSE number, and whose last visit logged BSE `not_on_board` or `board_unavailable` (asked with no number), is due again. (2) Such a LISTED IPO outside the live window is a candidate, behind the in-window rows and inside the backlog bound, when its RHP or PROSPECTUS row is in that state and it holds no official copy of either. (3) The visit made with the number keeps the row due until it concludes (BSE's detail record answers and the visit is neither an outage, such as a failed file download, nor `chain_incomplete`), for at most three visits (OD-226's limit). **Answer states:** number filled after the last visit = asked again; BSE answers and the visit concludes, with or without a link = the row's normal state, never repeats; BSE call or file download fails on the first or second visit = asked again in the next data slot; fails three times = the row's normal state; key bound but number not yet on the IPO row = waits until it is filled; no number, or the last visit already asked with it and got an answer = unchanged; document found = the normal store and read path. | 2026-12-24 | OD-56, OD-81, OD-216 | `scraper/src/services/document-state-machine.ts` (`listedRowDue`, `isDiscoveryCandidate`), `scraper/src/services/document-cycle.ts` (`CANDIDATE_IPOS_SQL`); tests `document-late-exchange-key.test.ts`, `document-late-exchange-key.integration.test.ts`. Production 2026-12-24: mother-agri-food-ltd and cloud-interiors-ltd (IPO_NO 8128, 8120) held no document; their rows last asked BSE on 15 and 14 Dec with `not_on_board` (no number then). |
| OD-317 | **SPEC CHANGE (class 3)** amending OD-32 and OD-279 (purge and re-read). *Coordinator brief 24 Dec 2026 under Abhay's delegation, tracker row E-purged-filing-reread.* (a) A current IPO's (upcoming, open, or listed within 30 days) final filing (RHP or prospectus) that needs a re-read but whose file was purged is downloaded again from its stored link, at most 3 a run. Only the same bytes (sha256) are kept. The 30-day hard cap does not delete a file that was stored within the last 30 days and still waits for its re-read, so a restored file is not fetched again and again. (b) A link that fails or serves a different file is recorded on the document with the time and reason, and asked again after 24 hours. (c) The daily gap list names every current final filing still waiting for a re-read, with why; one that was already waiting in the earlier list is reported as overdue. Why: PDFs are deleted 7 days after a successful read, so a later reader fix could never reach them and the page kept the old reading with nothing saying so. | 2026-12-24 | §2.1, §2.5.6 | a later reader fix reaches current IPOs whose filing was purged |
| OD-320 | **SPEC CHANGE (class 3)** amending OD-19 (when documents are read) for re-reads only, and OD-279. *Coordinator decision 24 Dec 2026 as owner under Abhay's delegation, tracker row E-doc-reread-55.* (Spec basis: OD-19, OD-55, OD-279, §2.1, §2.5.6 item 7; searched: re-read, data job, slot, between slots.) **Decision.** A wake between data slots reads the final offer documents (PROSPECTUS or RHP, with the RHP's due price band advertisement) of upcoming, open and just-closed or just-listed IPOs that an extractor version bump re-opened. It reads nothing else: no discovery, no new document, no draft. At most 6 reads (7 with a pair) and no new IPO after 10 minutes, one document at a time under the document cycle's lock and the box lock. It is off 07:30 to 08:00, 09:15 to 10:00, 13:30 to 14:00 and 21:30 to 24:00 IST, so no data slot, opening-day check or closed-IPO wake is skipped. A document it has read once at an extractor version is not read by it again, even if it still shows as pending; such ids are logged. Why: a cycle offers 3 reads and runs about 8 times a day (prod 23 Dec), so 56 current IPOs took days to show a release's document fixes. **Amended 25 Dec 2026** (coordinator decision, row E-doc-reread-55): the same read also runs after a cycle whose ONLY unfinished pass is `listed_deferred`. That leftover can last all day (25 Dec: every cycle since midnight on staging and production), so the slot is never stamped and the between-slot read would never run. | 2026-12-24 | §2.1, §2.5.6 | current IPOs' final documents re-read within a day of a release |
| OD-321 | **SPEC CHANGE (class 3)** amending OD-296 and OD-281/OD-287. *Coordinator decision 24 Dec 2026 13:40 IST as owner under Abhay's delegation, after his question why Chittorgarh was not filling the gaps; rows E-cg-fill-staging-proof and E-cg-fill-draft-conflict.* (Spec basis: D94, OD-296, OD-303, OD-306; searched: Chittorgarh, value fill, draft, part year, debt to equity.) **Decision.** (1) `ENABLE_CHITTORGARH_VALUE_FILL` unset is ON in production as well as staging; a server value `false` switches it off. (2) A figure for which a non-draft document record holds only a different number is neither written by the fill nor shown because the fill marked it, at any age. (3) One column names a fiscal year: the 31 March one; a part-year column older than the newest 31 March column is not read, and a year two part-year columns claim is left blank (real case: Veritas Finance, a fourth column headed 30 Sep 2024). (4) A debt to equity ten times away from the same year's printed borrowings over net worth is not written (real case: Ecofuel Systems, 33.02 against 0.33). **Narrowed the same day (coordinator D103, after a check of about 40 filings):** the fill writes total income, EBITDA, net worth and total assets (part-year columns only as their own labelled column), debt to equity and the offer facts. It writes no profit after tax, reserves, ROE, RoNW, ROCE, net asset value, share count (fresh, offer for sale, total, before and after the issue, market maker, category reservation) or promoter name, and no selling-shareholder list that has a row without an amount. A selling shareholder's share count is not stored either. The closing bid book (subscription, with shares offered and bid per category, as the exchange table shows it) is not covered by this narrowing. An older part-year reserves copy is blanked. Its own earlier values in those fields are taken back. A value may return when the same number stands in the filing for that metric and year (a later task). | 2026-12-24 | §1.11, OD-281, OD-296 | `scraper/tests/unit/services/chittorgarh-value-fill-plan.test.ts`, `web/tests/unit/lib/final-figures.test.ts`, `scraper/tests/unit/config/lane-b-flags-slot-aware.test.ts` |
| OD-315 | **SPEC CHANGE (class 3)** amending mockup v2's mainboard-only anchor block and D94's staging-only UPI rule text. *Decided by the coordinator as owner under Abhay's delegation, 24 Dec 2026 14:48 IST (design log D102); reserved od/315.* (Spec basis: D94, OD-220, mockup v2 approval of 20 Dec; searched: anchor, SME, UPI cut-off, computed, risk factors.) (1) An SME IPO page shows the anchor block, in the mainboard layout, when the round was read from the exchange's anchor allocation report; second-site figures alone do not prove an SME round. (2) The "5:00 PM on the last day (SEBI rule)" UPI cut-off text is shown on production too when no source printed a time. (3) Numbered materiality notes printed before "INTERNAL RISK FACTORS" are not risk factors. | 2026-12-24 | D94, OD-220 | `web/lib/ipo-detail/anchor-shown.ts`, `web/lib/ipo-detail/derived-fields.ts`, `scraper/scripts/extract_filing.py` |
| OD-325 | **SPEC CHANGE (class 3)** amending OD-302. *Coordinator ruling 24 Dec 2026 as owner under Abhay's delegation, row E-objects-peers-left; not an owner quote.* (Spec basis: OD-302, OD-318.) `ipos.objectives` is written only by the ruled-table reader (`objects_table`) of the RHP or prospectus; a draft never writes it, so an IPO with only a draft shows none. The older text-read table (`objects_of_offer`) is never saved, because it passed its check with most lines lacking an amount; a later read that finds no acceptable table keeps the list already stored. The field-plan walk writes a stored receipt only when each line carries `basis: table`. A table whose amounts differ slightly from the same table printed elsewhere in the document is refused (`objects_figures_differ_between_pages`); the page stays blank with that reason. | 2026-12-24 | E-objects-peers-left | `scraper/src/services/filing-persister.ts`, `scraper/scripts/offer_text_facts.py`; tests `filing-persister-objects-item40.test.ts`, `filing-objectives-write.integration.test.ts`, `test_offer_text_facts.py` |
| OD-327 | **SPEC CHANGE (class 3)** amending OD-321. *Coordinator decision D104, 24 Dec 2026 16:23 IST as owner under Abhay's delegation; row E-cg-fill-filing-gate.* (Spec basis: D94, D103, OD-296, OD-321; searched: Chittorgarh, value fill, filing text, share count, promoter, profit after tax.) **Decision.** A figure OD-321 withholds may fill a blank only when the same figure stands in that IPO's own stored RHP or prospectus text, on the row for that field and, for profit, in the column for that year or part year, on a restated statement of profit and loss. This covers profit after tax in the statement rows, the share counts (before and after the issue, total, fresh, offer for sale, market maker, category reservation) and the promoter names (exactly the cover's whole list). A header, unit or row that cannot be read without doubt, two places that disagree, or no stored text leaves the field blank. A value another writer stored is never replaced, except that a proven, longer promoter list replaces a shorter one (OD-300). *Added 24 Dec 2026 18:14 IST (coordinator):* a wrapped column head is read only when every profit the page prints stands on that row in order. ROE, RoNW, ROCE, net asset value and reserves fill only when the filing prints the same figure once for that period (as read by the ratio reader, wired when that reader ships; two readings that differ, a statutory ratio note, or no reader leaves them blank), in the statement rows only. The reservation rows and the selling shareholders' share counts stay as in OD-321. | 2026-12-24 | §1.11, OD-321 | `scraper/tests/unit/services/chittorgarh-filing-proof.test.ts`, `scraper/tests/integration/chittorgarh-value-fill.integration.test.ts` |
| OD-326 | **SPEC CHANGE (class 3)** amending OD-327. *Coordinator decision D108, 24 Dec 2026 as owner under Abhay's delegation; row E-cg-fill-filing-gate.* (Spec basis: D103, D106, OD-327; searched: share count, market cap, dots, corrigendum.) **Decision.** Where the filing prints [●] or no count, a Chittorgarh share count (issue total, fresh, offered for sale, shares after the issue) may fill a blank only when all hold: no prospectus and no unchecked correction notice on file; the filing prints the page's pre-issue count; before plus fresh equals after and fresh plus sold equals the total, exactly; the filing prints no other number for any of them; and the total equals an exchange's offered total (with or without the anchor and market maker portions); only while no exchange gives one may it instead be within one lot, at the upper price, of the rupee size a filing printed. A different count stored by another writer in any of the five leaves all of them blank. A count from the filing, or worked out from it (D105), comes first; a later filing or exchange reading that disagrees takes the Chittorgarh count back. Market cap follows from the proven count and price and is not stored from Chittorgarh. | 2026-12-24 | §1.11, OD-327 | `scraper/tests/unit/services/chittorgarh-issue-structure.test.ts`, `scraper/tests/integration/chittorgarh-issue-structure-fill.integration.test.ts` |
| OD-324 | **SPEC CHANGE (class 3), amends OD-308.** *Coordinator decision 24 Dec 2026 under Abhay's delegation.* (1) A difference from Chittorgarh blanks a promoter holding only when our filing has not proven it. A proven figure stays shown, is still compared once, and a difference over 0.5 points raises an alarm (the cycle step fails once, naming both figures). (2) For an unproven figure, a missing or differing second figure is believed only while the site still reads that column: in the same cycle one of our figures agreed in it, or a page already compared still reads in that column the figure it gave before. A page printing the same holding before and after the issue proves neither. Otherwise nothing is counted or blanked and the cycle step fails. A partial layout change, where the old pages still read, is not caught by this. | 2026-12-24 | OD-308 | `scraper/src/services/promoter-holding-check.ts`; test `promoter-holding-check.test.ts` |
| OD-329 | **SPEC CHANGE (class 3).** *Coordinator decision 24 Dec 2026 under Abhay's delegation.* (1) Maximum allottees are worked out when the page is read, marked as ours, never stored. sNII and bNII: each part's shares divided by the smallest non-institutional application (the larger part has no higher minimum: the documents' allotment clause says "not less than the minimum application size"), rounded down. They show only when the two parts held are exactly one third and two thirds (within 2 shares) of the non-institutional count; a third is never derived. Institutions: no fixed number. (2) The net offer is the issue less the market maker and employee shares, shown in every slot, only when the held category counts make exactly that figure; an issue with no institutional category is allowed when the other two close it. Where the offer document prints the counts blank, the row says so. | 2026-12-24 | §1.3, OD-302 | `web/lib/utils/max-applicants.ts`, `web/lib/ipo-detail/derived-fields.ts`; test `max-allottees-net-offer.test.tsx` |
| OD-333 | **Total borrowings from a filing.** *Coordinator decision 24 Dec 2026 under Abhay's owner mode, tracker row E-eps-borrowings-revenue-read; not an owner quote.* Definition: long-term plus short-term borrowings off the balance sheet. (1) A subsidiary's own table is never a second figure. (2) Where a filing prints consolidated and standalone totals, consolidated wins, and a standalone balance sheet never confirms a figure where a consolidated one exists. (3) A printed total that the two balance sheet rows add up to exactly stands, whatever another table (a KPI table included) prints. Without the two rows, the total is read only when printed the same in two places; with them and no exact match it stays blank. A capitalisation statement is dated only by the balance sheet column that adds up to it or by its own 'as at' words. The sum of the two rows is never published on its own. | 2026-12-24 | E-eps-borrowings-revenue-read | `scraper/scripts` borrowings reader and its tests |
| OD-323 | **SPEC CHANGE (class 3).** *Coordinator assignment 24 Dec 2026 under Abhay's delegation (tracker row E-risk-factor-wrong-text).* (Spec basis: fields 146/147/159.) A risk factor is one of the company's own risk headings. Text that is not one (a table row, a stray fragment) is blank: not stored, and a row stored earlier is not shown. The chapter is read from its "SECTION ... RISK FACTORS" heading; a bare "RISK FACTORS" subheading is used only where the document prints no such heading. | 2026-12-24 | E-risk-factor-wrong-text | `scraper/scripts/extract_filing.py`, `packages/shared/src/utils/risk-factor-heading-key.ts`; tests `test_extract_filing_risk_factors.py`, `ipo-risk-factors-repository.test.ts` |
| OD-322 | **SPEC CHANGE (class 3)** amending OD-314. *Coordinator decision 24 Dec 2026 as owner under Abhay's delegation, row E-share-counts-live (design log D104).* (Spec basis: OD-154, OD-241, OD-302, OD-314; searched: switch, share count, selling shareholder, DRHP, draft.) **Decision.** (1) `ENABLE_DOC_SHARE_COUNTS` and `ENABLE_DOC_SELLING_SHAREHOLDERS` are on when unset in production; a server value of `false` switches one off. (2) A DRHP writes neither share counts nor a seller list, so a draft never replaces a later document's, an exchange's or a website's value. Proof: the two readers on 43 current filings: shares before 38 right, 0 wrong, 5 blank; shares after 19, 0, 24; 15 seller lists right and one with a footnote in the last name, fixed with a test. Right means equal to Chittorgarh or to the filing's own arithmetic. An RHP of a price-band issue prints no after-issue count, so it stays blank. | 2026-12-24 | §2.5, OD-154 | `packages/shared/src/utils/slot-switches.ts`, `scraper/src/services/filing-share-facts.ts`, `scraper/src/services/filing-text-facts.ts`; tests `slot-switches.test.ts`, `filing-share-facts.test.ts`, `filing-text-facts.test.ts`, `test_issue_share_facts.py`, `test_offer_text_facts.py` The third reader, the share counts of "The Issue" table (fresh, offer for sale, total), is on the same way. A count is completed only from the filing itself: a cover sentence stating the offer for sale, its own "no offer for sale" (answered as 0), and fresh plus offer for sale equals total; a count already read is never replaced except by "none". A seller list is saved only when it adds up to the offer for sale. |
| OD-337 | **SPEC CHANGE (class 3)** amending OD-325. *Coordinator assignment 24 Dec 2026 under Abhay's delegation, row E-objects-peers-left; not an owner quote.* (Spec basis: OD-325, OD-302.) Where the objects table has no ruled rows, the running-text table is saved only when every label is whole, one line is general corporate purposes, and at least two printings of the table in the same document state the same amounts and no other. In a table printing the total need, the part paid from the issue and internal accruals, the object's amount is the part paid from the issue, and only when it and the rest add up to the total. Amounts printed in thousands are read. | 2026-12-24 | E-objects-peers-left | `scraper/scripts/offer_text_facts.py`; tests `test_offer_text_facts.py` |
| OD-335 | **SPEC CHANGE (class 3)** amending OD-318 (2): the document financial tables are on in production. *Coordinator decision 24 Dec 2026 as owner under Abhay's delegation, row E-c37-merge-groups.* (Spec basis: OD-318, OD-314, OD-102, OD-304; searched: switch, FINANCIAL_TABLES, borrowings, admin.) **Decision.** `ENABLE_DOCUMENT_FINANCIAL_TABLES` is proven for production: on 58 current filings every new balance sheet, borrowing and ratio figure matches its quoted filing line and no figure that was read before changed or disappeared. With the switch on, a value an admin saved stays (ROE, RoNW, debt to equity, EPS before and after the issue), and where the document's latest full year gives no figure the stored one stays (a right value shown today never goes blank; `hideUnprovenPeriodFigures` still blanks one without a proven year). The tables are not shown on a withdrawn or delisted IPO. An explicit server `false` switches it off. `ENABLE_SHAREHOLDING_BLOCK` stays off in production. | 2026-12-24 | E-c37-merge-groups | `packages/shared/src/utils/slot-switches.ts`, `web/lib/ipo-detail/document-financials.ts`; tests `slot-switches.test.ts`, `document-financials.test.ts` |
| OD-345 | **SPEC CHANGE (class 3)** extending the final-document rule of OD-30 and OD-156 to the reservation split. *Coordinator assignment 24 Dec 2026 as owner under Abhay's delegation, row E-draft-split-outlives-final; not an owner quote.* (Spec basis: §1 document type order, OD-30, OD-156, OD-325; searched: draft, final document, allocation, reservation.) **Decision.** A draft-written split is replaced only when a final document (RHP or prospectus) gives a clear, different split. When the final read is ambiguous, refused or blank, the stored split stays. One exception (coordinator, 25 Dec): a split that an older read of the same document wrote is cleared when a newer reader version refuses it in this read, as a misread; a failed or empty read clears nothing. A draft read after a final document writes none. Why: Shriram Food's draft printed 50/15/35, its RHP 1/29/70; Ecofuel's RHP reads as ambiguous (1.03 against 50) and its 50/15/35, set by corrigendum, is right. (Coordinator ruling 25 Dec: a correct live value never goes blank.) | 2026-12-24 | §1, §2.5 | `scraper/src/services/filing-persister.ts`, `scraper/src/services/final-refusal-clear.ts`; tests `filing-persister-draft-split.test.ts`, `final-refusal-clear.integration.test.ts` |
| OD-330 | **SPEC CHANGE (class 3)** amending OD-164(g) and §2.5.6 item 7 (the re-read order). **A new reader version must not send a filing that has not been read yet to the back of the queue.** The order stays: files about to be purged, then upcoming and open IPOs by opening date, then IPOs listed in the last 30 days, then older ones. Inside the last two groups the IPO last read at the oldest reader version goes first (for a final-documents visit, the version of its final documents); ties keep the earlier order (latest closed, then purge date). A document that has no fetch-state row cannot be stamped as read and sorts last, so it cannot hold the head of the queue. | 2026-12-24 | §2.5.6 | every current IPO is reached even when several releases each change the reader version |
| OD-316 | **SPEC CHANGE (class 3).** *Coordinator decisions 24 Dec 2026 under Abhay's delegation, row E-post-issue-holding.* Promoter and promoter group holding AFTER the issue comes from the offer documents only. (1) The printed figure comes first (table, combined row or sentence). (2) A printed percentage that disagrees with its own printed share counts by more than 0.05 is refused and shown blank (Airpro: 68.12% printed for 67.37% of shares). (3) Only a prospectus is worked out: (group shares before the issue less the shares promoters and their group sell) over shares after the issue, and only when the seller list adds up to the offer for sale. (4) An unpriced offer document is recorded as not stating it. (5) Chittorgarh no longer supplies it, and a stored figure with no document proof is not shown. Measured on 23 prospectuses: every value read equals the printed figure or the filing's own counts (Dhoot: 82.77 printed, 82.78 by counts; printed stands). *Amended by coordinator brief 24 Dec 2026 (row E-holding-from-filing):* (3) now covers any offer document that prints the share count after the issue, not only a prospectus; the page labels the figure expected until listing; no holding is taken from a document while a corrigendum is on file for the IPO. **Added 24 Dec 2026 (coordinator decision, row E-holding-from-filing):** the after-issue figure and the shares-held line stay only when the same filing gives them or its own share counts work out to them; otherwise they are blank. A figure from a price band advert, or from a draft once the final filing is read, is blank unless the filing read supplies it. | 2026-12-24 | §2.4, amends OD-308 | `scraper/scripts/post_issue_holding.py`; `scraper/scripts/test_post_issue_holding.py` |
| OD-336 | **SPEC CHANGE (class 3)** amending mockup v2's mainboard-only selling shareholders block (11b). *Coordinator decision 25 Dec 2026 00:00 IST as owner under Abhay's delegation (design log D119), row E-sme-sellers-hidden; reserved od/333.* (Spec basis: OD-272, OD-314, OD-315, OD-322, mockup v2 approval of 20 Dec; searched: selling shareholder, SME, mainboard only.) An SME IPO page shows the selling shareholders block, in the mainboard layout, when the list was read from the filing; the save step keeps a filing list only when it adds up to the offer for sale. A list holding any row filled from Chittorgarh is not shown on an SME page, and without a filing list the block stays blank with its reason. | 2026-12-25 | OD-272, OD-315 | `web/lib/ipo-detail/sellers-shown.ts`; test `sellers-shown.test.ts` |
| OD-331 | **SPEC CHANGE (class 3)** amending OD-284. *Coordinator assignment, 24 Dec 2026, under Abhay's owner mode, row E-pe-printed-backup; not an owner quote.* (Spec basis: OD-284, OD-285, OD-296, OD-297; searched: P/E, printed, backup, Chittorgarh.) Where no P/E can be worked out because no diluted EPS is stored for the latest full year, the IPO page shows, in this order: (1) the P/E the prospectus, RHP or price band advert prints at the upper price, named as printed there; (2) Chittorgarh's pre-issue P/E, marked as the backup source with its basis (that full year's profit over the shares held before the issue), taken by the checked fill only when the page's own market cap gives the share count, that count turns the year's profit into the printed EPS within 2%, and the upper price over that EPS is the printed P/E within 1%. No backup where the page labels any figures consolidated (the owners' share of that profit is not shown). Stored in `financial_data.backup_pe`, `backup_pe_year` and `backup_pe_cap`, never `pe_ratio`; shown only while the upper price equals `backup_pe_cap`, and always with the words 'Chittorgarh, last full-year profit over shares before the issue'. A printed P/E five times or more away from the backup shows nothing, and a prospectus figure needs its price. Nothing for a loss, a stored diluted EPS the calculation refused, a printed 'not ascertainable', or a newer full year than the backup divides. Never a peer's or an industry's P/E. Page only: the score, peer medians, compare tool and APIs keep the calculated P/E. **Amended 25 Dec 2026** (coordinator, owner mode, row E-pe-printed-backup): the Chittorgarh backup is NOT shown anywhere. Chittorgarh divides the year's profit by today's share count, so it differed from the printed P/E on staging (Vishwas 11.90 against 11.39, Foodlink 34.29 against 34.85). The fill still stores it, only to refuse a printed figure five times or more away. | 2026-12-24 | OD-284 | row E-pe-printed-backup |
| OD-332 | **SPEC CHANGE (class 3)** amending OD-296 and OD-321. *Coordinator brief, 24 Dec 2026, row E-cg-net-debt-equity; not an owner quote.* (Spec basis: D103, OD-296, OD-321; searched: debt to equity, net debt, Chittorgarh.) The Chittorgarh value fill writes no debt to equity, into `financial_data` or a statement row, and takes back the values it wrote. **Why:** the source's KPI row "Debt/Equity" holds Net Debt to Total Equity on some pages (TMC Transformers: 0.13 printed, debt to equity in the filing 0.66) under the same label, so the plain figure cannot be told apart. | 2026-12-24 | §1.11, OD-296, OD-321 | `scraper/tests/unit/services/chittorgarh-value-fill-plan.test.ts` |
| OD-334 | **SPEC CHANGE (class 3)** amending OD-285 and OD-304 for debt to equity. *Coordinator brief, 25 Dec 2026, row E-kpi-fill-net-debt-equity; not an owner quote.* (Spec basis: OD-285, OD-304, OD-332; searched: debt to equity, net debt, year proof.) The year fill (KPI period fill) takes nothing from Chittorgarh for debt to equity: it neither replaces a stored value nor names its year from the page. An admin value is still stamped. It also never replaces a stored figure that a document receipt of the IPO carries, whatever source is recorded. | 2026-12-25 | §1.11, OD-304, OD-332 | `scraper/tests/unit/services/kpi-period-fill.test.ts`, `scraper/tests/integration/chittorgarh-value-fill.integration.test.ts` |
| OD-338 | **SPEC CHANGE (class 3)** amending OD-312. *Coordinator ruling 24 Dec 2026 as owner under Abhay's delegation, on D99 to D101; not an owner quote.* (Spec basis: OD-312, OD-325.) "Objects of the issue" has two more proven blank reasons, each from the current reader's answer on the RHP or Prospectus. (1) A pure offer for sale (the objects chapter says the company receives no proceeds, no fresh issue anywhere, none read and none stored) shows **Not applicable to this IPO**, with: the company receives no money from this issue, so there are no objects to fund. (2) Where the filing's own objects figures differ between pages, the page shows **The offer document's own figures do not agree**, with the page number. A supplied source value or a refusal keeps **Not confirmed yet**. | 2026-12-24 | E-objects-peers-left | `objects-blank-reason.ts`, `blank-reason.ts` and their tests |
| OD-342 | **Coordinator decision, 25 Dec 2026, as owner under Abhay's delegation, row E-reread-overwrites-dates; not an owner quote.** (Spec basis: rows 5 and 6 and section 1.2.1, the document is not a source for the timetable; OD-57(a); OD-73.) **A document never replaces a stored open, close, allotment or listing date that another source holds, or one with no recorded source, in any status.** The persister and both consolidation write doors ask one function (`scraper/src/services/document-bid-date-guard.ts`). **Two departures from section 1.2.1, kept on purpose:** a document still fills a BLANK open or close date, so no page loses its only date; and a price band advertisement stating a LATER date than a website holds is still heard, because an extension or postponement only moves a date later (an NSE, BSE or admin date is never replaced). A date a document filled records no source for these columns, so it is held the same way: a later RHP or prospectus does not correct it, only a website, an exchange, an admin or a later advert does. Measured 25 Dec 2026 on production: re-reading RHPs had put the originally planned window over revised dates on Dhanwel Hybrid Seeds, Shree TNB Polymers and G.V. Electricals. | 2026-12-25 | §1.2.1 | coordinator relay |
| OD-350 | **SPEC CHANGE (class 3)** on how a debt to equity ratio printed in a statutory note is read. *Coordinator brief, 25 Dec 2026, as owner under Abhay's delegation, row E-read-ratio-rows-27dec (a refusal may be loosened only by better proof); not an owner quote.* (Spec basis: §1 document type order, OD-30, OD-322; searched: debt to equity, statutory ratios, two places.) Real case: Supreet Chemicals, whose filing prints the ratio with its numerator and denominator only in the ratio note. **Decision.** A debt to equity cell printed in a statutory ratio note is filed without a second printing when, for the same date, the row's numerator equals the balance sheet's long and short term borrowings, its denominator equals the balance sheet's total equity, and numerator divided by denominator rounds to the printed ratio. A different value read from another table for that year keeps the cell blank. | 2026-12-25 | E-read-ratio-rows-27dec | `kpi_table.py` and `test_ratio_rows_27dec.py` |
| OD-347 | **SPEC CHANGE (class 3).** *Coordinator brief, 25 Dec 2026, as owner under Abhay's delegation, row E-incred-cash-flow-wrong; not an owner quote.* (Spec basis: §1 document type order, OD-30; searched: cash flow, operating, price band advertisement.) Real case: InCred's page showed 5.75 and 28.1 crore for FY2024 and FY2025 against -1,372.56 and -2,815.75 in the prospectus, from pieces of a figure the advertisement's OCR cut apart. **Decision.** (1) Operating cash flow is read from a filing's statement of cash flows and summary, filed per year when two printed places agree; a row saying only money used or an outflow, with no bracket or minus, is left blank; it never decides which basis the other figures use. (2) An advertisement row whose figures are visibly cut apart is not read. | 2026-12-25 | E-incred-cash-flow-wrong | `kpi_table.py`, `extract_filing.py`, `filing-period-figures.ts` and their tests |
| OD-346 | **SPEC CHANGE (class 2)** A SEBI ICDR citation from the other chapter is never stored or shown: regulation 6(x) on an SME issue, or regulations 229 to 280 on a mainboard issue. Some SME filings print mainboard cover text beside their own 229(2) eligibility (ecofuel DRHP, a-j-packaging and optimystix RHPs). The write path refuses it (a final filing's refusal also clears a draft's copy) and the page and API blank a stored one. | 2026-12-25 | §1 | a filing's typo is not shown as the legal basis of the issue |
| OD-341 | **SPEC CHANGE (class 3)** amending §1 "Document type order inside rank 1" and OD-154, for face value only. *Coordinator ruling 24 Dec 2026 as owner under Abhay's delegation; not an owner quote.* (Spec basis: §1, OD-97, OD-154, OD-161(c).) **The face value printed in a final filing (RHP or prospectus) ranks above the price band advertisement:** `PROSPECTUS > CORRIGENDUM > RHP > PRICE_BAND_AD > DRHP`. A text-read RHP or prospectus value replaces a value an advertisement or a website set; an OCR read of a filing gets no such preference; an advertisement that disagrees with a filing's text read writes nothing. The field walk, plan supersession and the PULL-FROZEN audit use the same order. Reason: a scanned advertisement read Paptech's face value as Rs 1 and it stayed live against the RHP's printed Rs 10. | 2026-12-24 | §1, OD-154 | `scraper/tests/unit/services/filing-persister-face-value-final-filing.test.ts` |
| OD-340 | **SPEC CHANGE (class 3)**, a narrow exception to OD-30 and OD-154. *Coordinator ruling 24 and 25 Dec 2026 under Abhay's delegation, row E-promoter-names-left.* Reason: a truncated advert list must not hide promoters the RHP prints. **Decision.** The RHP's longer promoter list may replace the price band advert's only when both hold: it contains every name in the advert's stored list, and the advert's latest read by the new reader gave no complete list (blank, or not closed with "and"). When the new reader reads a complete list from the advert, the advert keeps winning, so a promoter it really dropped is not restored. **How it is told apart:** an advert read that finished (every page read, and the price band read, even if its check refused it, or the promoter statement found) and gave no list marks that file's stored promoter receipts `source_text = 'STALE'` (26 Dec 2026, coordinator, row C38: it no longer queues the RHP to be read again, because resetting the RHP's reader version blanked its stated ROE/RoNW; the RHP replaces the list at its next normal read); a later complete read writes the receipt again and so clears the mark. A failed, timed-out, partial or empty-text read marks nothing. **Readers of `source_text`, grep 25 Dec 2026:** nothing in `web/` or `packages/shared/src` reads it; the scraper jobs and check scripts that do (OCR precedence, ISIN, lead managers, cover-column repair, issue size, document-yield checks, field-plan walk) look only for TEXT, OCR or MIXED and treat STALE as unknown. **Limit:** if the RHP was re-read before the advert, the list completes at the RHP's next read. | 2026-12-24 | §1, OD-30, OD-154 | `scraper/src/services/document-table-rank.ts`, `scraper/src/services/filing-persister.ts`; tests `document-table-rank-cut-advert-list.test.ts`, `filing-persister-stale-advert-list.test.ts`, `field-plan-walk-doc-own-record-item41.test.ts` |
| OD-343 | **Coordinator decision, 25 Dec 2026, as owner under Abhay's delegation, row C37; not an owner quote.** (Spec basis: OD-284, OD-297, OD-331.) **No P/E is calculated where the stored diluted EPS is under ₹1**, at the upper price, the floor or after the issue: filings print it to two decimals, and that rounding alone moves the P/E (Sagar Defence Engineering: 98 ÷ 0.49 = 200.00, the price band advertisement prints 201.52). The figure stays blank; showing the printed P/E is separate work. EPS of ₹1 or more is unchanged. | 2026-12-25 | §1.2.1 | coordinator relay |
| OD-352 | **SPEC CHANGE (class 3)** amending OD-312 and the recent-peers rule of design log D74. *Coordinator brief 25 Dec 2026 as owner under Abhay's delegation, tracker row E-no-anchor-and-blank-reasons; not an owner quote.* (Spec basis: OD-312, OD-315, OD-158; searched: anchor portion, recently listed, peers.) (1) An RHP or Prospectus that states this offer has no anchor investor portion makes the anchor block **Not applicable to this IPO**, with that reason. Only a printed statement about this offer counts; a missing anchor letter, a definition or a conditional sentence never does. (2) 'Recently listed in the same industry' shows from one peer; its medians still need three. | 2026-12-25 | §1.11 | `scraper/scripts/anchor_portion_statement.py`, `web/lib/services/industry-peers-summary.ts`; tests `blank-reason-no-anchor.test.ts`, `IndustryPeersSection.test.tsx` |
| OD-364 | **SPEC CHANGE (class 2)** A new stored field, `ipo_details.net_offer_shares`. *Coordinator assignment 25 Dec 2026, row E-derive-small-fields; not an owner quote.* (Spec basis: OD-296, D105; searched: net offer, share counts, employee reservation.) **The offer document's own "Net Offer" row is read and shown.** A red herring can leave every category count as dots while printing the net offer (Shriram Food: 2,63,00,000 of 2,64,00,000, employee reservation 1,00,000), so working it out from the categories left the page blank. The figure is kept only when it is the offer size less the market maker and employee reservations the same table prints, never from a draft, and is not shown while a corrigendum is on file. With no printed row the page works it out as before, and says which of the two it shows. It is also not shown when it is above the offer size less the reservations we hold. **Amends OD-329 (2):** the net offer row no longer says the document prints it blank. That line was inferred from blank category counts, which prove nothing about the net offer row (Shriram Food printed it with every category count as dots); with neither a printed nor a worked-out figure the row is left out. | 2026-12-25 | §1.11 | the page shows the net offer the document prints |
| OD-351 | **SPEC CHANGE (class 3)** amending OD-56, OD-81 and OD-216. *Coordinator assignment as owner under Abhay's delegation, 2026-12-25 (tracker row E-integris-mcap-lost).* (Spec basis: OD-56 once per stage change, OD-81 event 2, OD-216 live window, section 2 "never on a backoff timer", D113 older IPOs postponed; searched: prospectus, live window, SEBI, listed.) Reason: a LISTED row is asked once, so a prospectus SEBI listed after that visit, or one whose title could not be read then ("Limited- Prospectus", fixed by PR 2036 on 23 Dec), was never asked for again. **Decision. SEBI's final-prospectus list naming a company is an event.** (1) For IPOs listed within the last 30 days that hold no official prospectus, the list's first page is read once per data slot. A failed or unreadable read changes nothing, is logged and is not repeated in that slot. (2) A name matches only when exactly one prospectus row and exactly one such IPO share the company key; anything close or doubled is logged and skipped. (3) A named IPO's prospectus row is due again, and it is a candidate outside the 10-day window, at most once per data slot, behind the in-window rows and inside the listed cap. (4) The download keeps the existing cover-page identity check. | 2026-12-25 | OD-56, OD-81, OD-216 | `scraper/src/services/sebi-final-listing.ts`, `document-state-machine.ts` (`planIpoCycle`), `document-cycle.ts` (`CANDIDATE_IPOS_SQL`, `loadCandidateIpos`); tests `sebi-final-listing.test.ts` |
| OD-353 | **SPEC CHANGE (class 3).** *Coordinator decision, 25 Dec 2026, as owner under Abhay's delegation, row E-cross-doc-advert-veto; not an owner quote.* (Spec basis: §1 document type order, OD-30, OD-155, OD-281; searched: cross-document, W-45, advert, withheld.) Real case: InCred on staging, where an OCR read of the price band advertisement stored a contribution-to-revenue percentage row as revenue and every later prospectus read was withheld whole for disagreeing with it. **Decision.** In the cross-document check a figure stored from a price band advertisement does not withhold a prospectus read that outranks it for that column and reads the figure from its text layer, provided every record an RHP, corrigendum or prospectus left for that column matches the figure now read. Every other stored figure is still compared (an RHP, a corrigendum, another prospectus, and an advertisement against an RHP, which it outranks), so one misread of a text layer cannot replace a figure another final document printed. An OCR read still cannot set a stored figure aside. No stored value is deleted by this rule; the agreeing document writes over it. | 2026-12-25 | E-cross-doc-advert-veto | `filing-persister.ts` cross-document check and its tests |
| OD-360 | **SPEC CHANGE (class 2)** to Appendix A rows 182/183 and F-22. *Coordinator goal of 26 Dec 2026 (no wrong value on a current IPO page); exchange convention proven on the filings.* The anchor lock-in ends on allotment date + 29 days (50%) and + 89 days (the rest): the exchanges count the allotment day as day 1. BSE lock-in annexures: Patel Retail (notice 20250825-56), allotment 22 Aug 2025, "upto 20th September, 2025" and "upto 19th November, 2025"; Aequs (notice 20251209-62), allotment 8 Dec 2025, "upto 06th January, 2026" and "upto 07th March, 2026". The page had shown one day later on every IPO. | 2026-12-26 | §2.5 | `packages/shared/src/utils/anchor-lock-in.ts` and its consumer tests |
| OD-355 | **Coordinator decision, 25 Dec 2026, as owner under Abhay's delegation, row E-fresh-issue-discount-shriram; not an owner quote.** **SPEC CHANGE (class 3)** narrowing D75's split from share counts and filling the advert's amount. (Spec basis: OD-160, OD-154; searched: employee discount, fresh issue, cover share counts, price band advertisement.) **Decision.** (1) With an employee discount, shares x price is the amount of neither leg: a printed amount is used; an issue with one leg takes the printed total issue size; with both legs and no printed amount neither leg is worked out. A worked-out leg never replaces one a higher-ranked document stated. (2) Where the price band moves the fresh issue amount, the price band advertisement's amount at the cap price is published as printed, never computed, and only when both of its columns match their own price within 0.5%; otherwise nothing. (3) Not covered: a discount announced only after the document was read (row proposal E-discount-known-late). | 2026-12-25 | §1.2.1 | coordinator relay |
| OD-361 | **SPEC CHANGE (class 3)** amending OD-176 and OD-299. *Coordinator brief, 26 Dec 2026, as owner under Abhay's delegation, row E-sub-counts-blank; not an owner quote.* (Spec basis: OD-176, OD-299, OD-319; searched: subscription, share counts, bidDetails, SME.) **Subscription share counts per category.** (1) A stored reading that states a category multiple without that category's shares bid has no share counts for OD-299: it is asked again, and a new answer that adds counts is stored even when the total is unchanged; an already final total stays final. (2) NSE answers an SME issue's category table with zero shares offered and leaves the individual investors out of it, so for such a symbol the bids per category are read from NSE `ipo-detail` `bidDetails`, with the offered total and multiple from its demand graph, only when the categories add up to the total. Those NII bids include the market maker's own, which is not a public bid (OD-277): it is taken out of NII and bNII only where a bNII sub-row shows one application for exactly the portion the issue information states, or where NII bids are zero; otherwise NII and bNII bids stay blank, also below that portion, since a market maker can bid less than it (Green Asia bid 3,36,000 of 3,55,200), and the page says NSE's figure can include the maker's bid. NSE publishes no offered shares per category for an SME: the page shows the bids and says so, and claims no category multiple from the exchange (OD-319 may still fill it after close). **Amended by OD-397 for an NSE SME:** where the maker's bid is not given apart and the portion is under 1% of NII, NII and bNII are shown with a note. | 2026-12-26 | OD-176 | `scraper/tests/unit/subscription-share-counts.test.ts` |
A figure read from the draft prospectus (DRHP) reads *"From the draft offer document"*, and a block holding any draft figure reads the same; the line changes back when the final filing replaces the value.
| OD-356 | **SPEC CHANGE (class 3)** amending OD-312's anchor clause. *Coordinator brief 25 Dec 2026 as owner under Abhay's delegation, tracker row E-fixed-price-page; not an owner quote.* (Spec basis: OD-312, OD-315; searched: fixed price, anchor, S-HNI, price band.) (1) A fixed-price offer's page words one issue price, never a band, floor, cap or upper price, and its lot table has the individual row and one 'Other investors (min)' row, never S-HNI or B-HNI: such offer documents split the public part only into individuals at the minimum application size and everyone else (Maharaja Polyfab prospectus, PDF page 73). (2) The anchor block is **Not applicable to this IPO** when an exchange calls the issue fixed-price, or when an offer document did and its RHP or prospectus is on file, no exchange says otherwise and the stored prices are one price. A type from Chittorgarh alone still says nothing. (3) *Coordinator brief 26 Dec 2026, row E-fixed-price-subscription-tables:* the reservation and subscription tables and the trend chart name the second category 'Other Investors' and show no bNII or sNII row or allottee figure; where a QIB figure is printed, QIB and NII keep their printed names. No number changes. | 2026-12-25 | OD-312 | `web/components/ipo-detail/LotDetailsSection.tsx`, `web/lib/services/blank-reasons-read.ts`, `web/app/ipos/[slug]/page.tsx` |
| OD-359 | **SPEC CHANGE (class 3)** amending OD-312. *Coordinator ruling, 26 Dec 2026 01:11 IST, as owner under Abhay's delegation, row E-page-text-faults; not an owner quote.* (Spec basis: OD-312, OD-338, OD-352; searched: employee discount, employee reservation, not applicable.) The employee discount is **Not applicable to this IPO** ("no shares are set aside for employees") when a stored category reading's QIB, NII and retail shares add up to everything offered and no reading carries an employee figure. Without that proof, including before bidding opens, it stays Not confirmed yet. | 2026-12-26 | §1.11 | `web/lib/services/blank-reasons-read.ts` (`noEmployeePortionByExchange`); test `blank-reason-no-employee.test.ts` |
| OD-358 | **SPEC CHANGE (class 3)** amending OD-312. *Coordinator approval of the design for row E-blank-cause-record, 26 Dec 2026, under Abhay's delegation; not an owner quote.* (Spec basis: OD-312, OD-158; searched: answer state, missed, blank reason.) **The reader's answer for every field is kept, not only the values it read.** When a document read completes, each field's answer state (VALUE, REFUSED, STATED_NOT_PRINTED, MISSED, LOW_CONFIDENCE_OCR), with the reason and page where given, is stored once per document in `document_field_states` and replaced by the next completed read. It is internal: no public page or API returns it. It changes no stored value and no page wording. **Ruled in the same approval, built in later PRs and not yet in force:** one recorded cause per IPO and page field; "not stated in the offer document" only with a printed statement or whole-document proof, switched on field by field after a hand check of 20 documents (mainboard, NSE SME, BSE SME, scanned ones included); fault causes are not in the public API; no dedicated re-read. | 2026-12-26 | §1.11 | `scraper/src/services/document-field-answers.ts`, `filing-auto-persist.ts`; tests `document-field-answers.test.ts`, `filing-auto-persist*.test.ts` |
| OD-357 | **SPEC CHANGE (class 3)** amending OD-281. *Coordinator ruling, 25 Dec 2026, as owner under Abhay's delegation, row E-veritas-profit-blank; not an owner quote, and Abhay has not reviewed the wording.* (Spec basis: OD-281, OD-30; searched: net worth, RoNW, misread, average.) Real case: Veritas Finance, whose draft was read with profit 6, 4 and 4 (Rs million) where it prints 754.04, 1,764.04 and 2,450.52, so OD-281 blanked the RHP's correct profit. **A final document's profit and net worth are not judged against the draft when (1) the same document prints the return on net worth for that year and basis, (2) profit divided by the document's printed average net worth, or its closing net worth, or the average of its opening and closing net worth, equals that printed return, at most 0.1 percentage point off (where the document prints an average for that year, only that one is used), and (3) net worth or profit matches the draft, or the draft's own figures fail this same check.** A draft return about 8x or more from the final one, the line OD-281 applies, leaves the draft as judge. A printed return under 1% is no proof, and such a year counts towards nothing. Each other year of a column released this way is written only if its own printed return passes the same check. Otherwise OD-281 applies unchanged. The average net worth is read only from a row labelled average net worth (or average equity beside a return on net worth), is proof only, and is never shown or stored. **Where the draft record holds no return on net worth** the figure stays blank unless (i) the draft's profit matches the final one, or the document's printed average net worth is what ties, and (ii) at least two years of the column tie, each printed return used being under 100%. **Who decided what:** the coordinator set the rule and limits (i) and (ii); the build thread proposed this no-return exception (neither real draft record holds a return); Abhay has not reviewed this wording. **Also added by the build thread, not ruled on, and it only blanks more:** in (3), a draft whose profit and net worth are both off by one factor is not treated as failing, because that is the final table's unit. | 2026-12-25 | §1.7 | Veritas FY24-26 profit is written from page 293's average and Anjali Labtech FY25-26 net worth is written, FY24 blank; a profit 1.5x its own return, and a table in the wrong unit, stay blank |
| OD-354 | **SPEC CHANGE (class 3)** amending OD-325 and OD-337. *Coordinator assignment 25 Dec 2026 under Abhay's delegation, row E-read-objects-27dec; not an owner quote.* (Spec basis: OD-325, OD-337, OD-338.) Only where no table is accepted under OD-325 and OD-337, a list is also saved from the objects chapter when the filing proves it: (1) a ruled table headed Objects, Purpose or Objective, including one carried over a page and one whose lettered sub-rows add up to their object, when every line is priced and the lines add up to a net-proceeds figure the chapter prints (a single object needs no general corporate purposes line); (2) where the general corporate purposes line alone is unpriced, when every priced amount is printed again on another page; (3) an unruled table whose rows are numbered 1 to n, under the same unpriced rule. A total-cost column is read only where each priced row prints the same figure as its deployment column. Anything else stays blank. The cover's column heading above an "Offer for Sale: Not applicable" row and the words "fresh offer document" are not a mention of a fresh issue (OD-338). | 2026-12-25 | E-read-objects-27dec | `scraper/scripts/objects_layouts.py`, `objects_of_offer.py`; tests `test_objects_layouts.py` |
| OD-348 | **SPEC CHANGE (class 3)** amending Appendix A's `financial_statements` rows. *Coordinator brief, 2026-12-25, tracker row E-read-ratio-rows-2; not an owner quote.* (Spec basis: OD-285, OD-296, OD-350; searched: part period, part year, interim, stub.) The offer document's revenue, total income, EBITDA and profit for the part period beside its full years are stored on their own row with the period end, and shown as a part period ("6M Sep 2026"), never as a year and never annualised. Each figure needs all of: a statement of profit and loss page whose header names the part period and its end date; the same row holding the accepted full-year figures (so the basis and unit are the same); a second page printing the same row; and no page printing another part-period figure beside those full years. Otherwise it stays blank. | 2026-12-25 | OD-285 | `scraper/scripts/test_part_period_pnl.py`, `scraper/tests/unit/services/filing-persister-period-figures.test.ts` |
| OD-349 | **SPEC CHANGE (class 3)** narrowing which ratio rows OD-350 treats as the statutory note. *Coordinator brief, 2026-12-25, tracker row E-read-ratio-rows-2; not an owner quote.* (Spec basis: OD-350; searched: statutory, Schedule III, debt service coverage.) A row beside a debt service coverage ratio counts as the statutory note (which may confirm a figure but never decide one) only when the rows around it also list a turnover ratio, or its page speaks of numerator, denominator or Schedule III. A key financial indicators or indebtedness table that merely lists the coverage ratio decides like any other table. The two-printings and no-differing-value rules are unchanged. | 2026-12-25 | OD-350 | `scraper/scripts/test_ratio_headers_c39.py` |
| OD-375 | **SPEC CHANGE (class 3)** amending OD-37 and §2.2.1 (download host allow-list) and the rule that the Chittorgarh page is a link verifier only. *Coordinator decision, 26 Dec 2026 09:44 IST, as owner under Abhay's delegation, row E-utazzo-no-document; not an owner quote.* (Spec basis: §1 DOC is the IPO's own offer document, OD-30, OD-37, OD-184, OD-177; searched: Chittorgarh, verifier, allow-list, third-party, document source.) Real case: Utazzo Services (BSE SME), whose final prospectus was linked only as Chittorgarh's own copy two days before bidding. **Decision.** When the exchange, SEBI and company-site steps give no RHP or Prospectus, the copy hosted on the IPO's own Chittorgarh page may be downloaded and read, per document type (an official RHP held does not stop a Prospectus copy). It is stored only if it is a single PDF, its cover title is that type, the cover names the company, and its CIN matches or its cover date fits the IPO. It never counts as found: the official copy is still searched for. In the offer-document ranking of stored values (price, post-issue and financial figures) the copy loses to any official RHP, Prospectus, corrigendum or price band advertisement, whatever their dates; it outranks an official draft by the normal order. No other document type is taken, no other host is added, and no reader page names or links the site. | 2026-12-26 | E-utazzo-no-document | `document-discovery-runner.ts` verifier rung and `document-discovery-third-party-copy.test.ts` |
| OD-368 | **SPEC CHANGE (class 3).** *Abhay, 26 Dec 2026 10:44 IST: module specs are always kept current; 10:52 IST (cmsg_01CYghrDrn4xJyM1i1BJNyBpVNVsVNgAMR75YiA1tJjmqd): "if Chittorgarh can show a value, that means it can calculate the value. Then why we can't calculate the value?" Row E-spec-module-3.* (Spec basis: D63, D94, D101, OD-296, OD-312, OD-332.) **Decision.** (1) Module 3 (document reading) is specified field by field on the [module 3 spec page](https://claude.ai/artifact/FdJYUHZmejDbuH1WeqwRYb) (the original since D214, 28 Dec 2026); a change to its behaviour updates that page in the same PR. (2) His direction: where we cannot take Chittorgarh's figure, we work it out ourselves. (3) 10:56 IST (cmsg_01CYghrDrn4xJyM1i1BJNyBpNEPPaHhubC6BAjBJhrLu8h): he asked to add five rules to the spec (printed figures only read; ratios printed, else calculated from the filing; calculated figures labelled; each formula proven first; Chittorgarh only an alarm for these fields); they are in §3A of that file. The module 3 discussion is not final; the two-Claude-check step stays proposed; no code changes with this row. | 2026-12-26 | §0.0.1, OD-296, OD-312 | [module 3 spec page](https://claude.ai/artifact/FdJYUHZmejDbuH1WeqwRYb) |
| OD-380 | **SPEC CHANGE (class 3)** recording the write-path decisions that had no row. *Abhay, 26 Dec 2026 10:44 IST (design log D131: keep the module specs updated); each decision's own date and author are in the module spec.* (Spec basis: OD-263, OD-257, OD-272, design log D2 to D64; searched: write path, source order, rank table, admin, lock, limits, quote.) **Decision.** Module 1 (write path, merge rules and value contract) has one spec, now the [module 1 spec page](https://claude.ai/artifact/BS57Mb4zp1HNCXnT6W8ru1) (D214): the four source orders (D26 to D30, D63), the single-value rules (D14 to D19, D22, D25, D33 to D37), admin edits (D13, D31), door enforcement (D50, D64), the three locks (D24) and the pending items. This records decisions already taken; it switches nothing on. Its status column says what is live, shadow or off; its pending order is proposed, not approved. | 2026-12-26 | §1.2 | none: documentation only |
| OD-381 | **SPEC CHANGE (class 3)** for a lock after listing. *Abhay, 17 Dec 2026 19:09 IST (design log D20: "Yes, agree. Go with your recommendation"), with D49.* (Spec basis: OD-106, OD-121, design log D20, D23, D49, D54; searched: lock, 7 days, after listing.) **Decision.** IPO detail fields lock 7 days after listing. After the lock only NSE or BSE (dates, listing price, status) or an admin with a reason may change them, and the change is flagged. Market price is never locked. The one-time legacy cleanup may pass the lock only to fill a blank. Today the lock is only counted; nothing is refused. Writes approved later for listed or closed IPOs (OD-296, OD-309, OD-344) stay allowed; how an enforced lock lets them through is open and must be settled before enforcement. | 2026-12-26 | §2.7 | `packages/shared/src/write-path/listing-lock.test.ts` |
| OD-382 | **SPEC CHANGE (class 3)** recording the identity module's home and build order. *Abhay, 22 Dec 2026 23:45 IST (design log D66).* (Spec basis: OD-248 to OD-256, OD-265, OD-266, design log D12, D38 to D47; searched: identity, build order, twin, slug.) **Decision.** Module 2 (identity) has one spec, now the [module 2 spec page](https://claude.ai/artifact/8dv4ateb1pXU7i9bq4Btxp) (D214). Build order: PR 1 matching and proof, PR 2 merges and page links, PR 3 newspaper adverts and early pages only if both staging tests give zero wrong results; any wrong result goes back to Abhay. | 2026-12-26 | §2.3.1 | none: documentation only |
| OD-384 | **SPEC CHANGE (class 3)** amending OD-106 and OD-117 for `ipos.status` and listing price. *Abhay, 26 Dec 2026 11:04 IST (design log D136: "Yes, I agree with both the recommendations of module 1"); confirms D13.* (Spec basis: OD-106, OD-117, OD-141, OD-145, design log D13; searched: admin value, exchange override, status, listing price.) **Decision.** A newer NSE or BSE value for dates, listing price or status replaces an admin-set value and alerts Abhay. Our own calculated status never replaces an admin-set value. OD-141 (which exchange may release) and OD-145 (an unknown answer keeps the hold) are unchanged. Built today for the date fields only (open and close are what the exchange readers serve, OD-152); status and listing price are not built. | 2026-12-26 | §2.7, §9.2 | `exchange-override-rule.test.ts` (dates); status and listing price: none yet |
| OD-385 | **SPEC CHANGE (class 3)**, an exception to "exchange first" (design log D29, D63). *Abhay, 26 Dec 2026 11:04 IST (design log D137).* (Spec basis: OD-261, OD-263(2), design log D30; searched: issue size, exchange first, cross-check.) **Decision.** Issue size comes from the offer document first; the exchange is a cross-check and a mismatch raises an alert. The final prospectus still wins after bidding (D30). The exchange figure is still never stored (OD-263(2)). Today's conflict alert compares it unadjusted (shares offered x floor price), so a like-for-like check is not built. | 2026-12-26 | §1.2 | `source-order.test.ts` (never stored); alert: none yet |
| OD-386 | **SPEC CHANGE (class 3)** amending OD-316 and OD-308. *Coordinator decision 26 Dec 2026 under Abhay's delegation, row E-advert-holding-shares-borrowings; not an owner quote.* (Spec basis: OD-308, OD-316; searched: price band advert, holding, floor, cap.) **Decision.** (1) The price band advert's promoter and promoter group holding table is read; a figure is taken only from the total rows, each percentage equal to its share count over the capital. (2) The holding before the issue from it may be stored and is kept when a later filing gives none. (3) After the issue, both ends of the band are stored in `ipo_valuation.holding_post_pct_at_floor` and `_at_cap`; the page's after-issue holding stays blank until the price is fixed, and the cap figure is never shown as final. (4) OD-316 is otherwise unchanged: the after-issue holding shown comes from the offer documents. | 2026-12-26 | §2.4, amends OD-316 | `scraper/scripts/post_issue_holding.py`; `scraper/scripts/test_advert_holding.py` |
| OD-388 | **SPEC CHANGE (class 3)** extending §2.9 WITHDRAWN. *Decided by the coordinator as owner under Abhay's delegation, 26 Dec 2026, row E-withdrawn-shown-listed; narrowed 28 Dec 2026, row W1-05: OD-199 stays.* (Spec basis: OD-8, OD-83, OD-190, OD-199, OD-234, §2.9; searched: withdrawn, listing evidence.) **Case:** an issue pulled after bidding leaves the exchange boards, so no reader sees the withdrawal and the row waits as if it would list. **Decision.** The daily status step sets WITHDRAWN only when all of these hold in one run: Chittorgarh's own withdrawn flag, the listing date passed, no exchange record of a listing, both exchange lists read with a normal row count, and the issue in neither. It judges only IPOs closed within the last 7 days (D177) and never changes a LISTED row. It takes back only its own status (to CLOSED) when an exchange list holds the issue. An admin status is never touched. | 2026-12-28 | §2.9 | `withdrawal.test.ts`, `withdrawal-job.integration.test.ts` |
| OD-389 | **SPEC CHANGE (class 3)** amending OD-73 and OD-35 for one case. *Abhay chose "Build the guard now" (decision card cmsg_01CYghrDrn4xJyM1i1BJNyBpVMhu5ZRm4zhUQtRbNJZxsw, 2026-12-26 15:33 IST); the card said the guard would refuse a one-day bidding window from an exchange, for every IPO. The details below were decided by the coordinator and the building thread.* A one-day opening and closing window from NSE or BSE never replaces a stored window of more than one day on an IPO or FPO, and changes no status; repeated reads do not release it. The kept dates may come from any source. A correction notice, a document or an admin still moves them; offers for sale, rights and debt issues are not judged. The BSE board walk and opening-day job take only a close-after-open pair (`bse-bidding-window.ts`); the record write doors and NSE readings use `one-day-exchange-window.ts`, which accepts a one-day window when nothing longer is stored. A refusal there is a log line only (`one_day_window_refused`), never a `data_conflicts` row, because an open row on a date field holds the status transitions. The orchestrator judges the record before admin-held fields are filtered out. Read later the same day: BSE notice 20261224-47 says the Utazzo issue is postponed, so a one-day record can be BSE's mark of a postponement; this rule does not decide postponement. | 2026-12-26 | §1.11 | `one-day-exchange-window.test.ts`, `one-day-exchange-window.integration.test.ts` |
| OD-390 | **SPEC CHANGE (class 3), amends OD-186 and OD-193.** *Abhay, 26 Dec 2026 19:19 IST (design log D175).* (Spec basis: OD-186 condition 1, OD-193 named accepted items; searched: release gate, comparison, audit, accepted.) **Decision.** A red test-live comparison or a worse data audit does not stop a release and does not go to Abhay when every red item is traced and was there before the release, no right value turns wrong, the release review agrees, and each item has an owner and a tracker row. An unknown cause, a failed code test, a security check or a rollback check still stops it. The release script reads the list (`--known-red`, `scripts/ci/release-known-red.mjs`); a listed wrong value that moved to another wrong value is not the listed item (a comparison run from a release that prints no values marks them `VALUE NOT CHECKED` for the reviewer to compare by hand). | 2026-12-26 | n/a (release process) | `release-known-red.test.mjs`; alert: the release brief prints NO-GO |
| OD-391 | **SPEC CHANGE (class 3)** amending OD-296. *Coordinator brief, 27 Dec 2026, tracker row E-offer-doc-overwrites-final-amount; not an owner quote.* (Spec basis: OD-296, OD-161, OD-30; searched: up to, final amount, prospectus, Chittorgarh, after close.) Before an issue closes, the offer document's "up to" amount is right to show. **After the close** (status closed or listed, or the close date passed in IST), a stored issue size, fresh issue, offer for sale, share count after the issue, net offer or category share count that came from a website, an exchange or the final prospectus, or has no source record, is replaced only by the **final prospectus** or the exchange (an exception to D94, for these amounts after the close only); share counts are taken from one document as a set; a red herring, draft or price band advertisement does not replace it, and neither fresh issue nor offer for sale is written when the other is kept. An empty column may still be filled; an empty fresh or offer-for-sale leg beside a final issue size or final other leg takes such a document's amount only when the legs add up to the final issue size (Swara Baby: the RHP's "up to" Rs 500 cr never sits beside the final Rs 181.66 cr offer for sale). **Compliance contacts (at any time, not only after the close):** an OCR or MIXED reading never replaces a compliance officer name, email or phone that a text page gave; it may fill an empty one where OD-307 allows; a newer text reading replaces it; an admin value stays; name, email and phone are one contact, so a scan writes a part of it only when what stays stored is the same person's. **Why:** Travelstack's final fresh issue of Rs 198.71 crore was about to become the RHP's "up to" Rs 200 crore. | 2026-12-27 | §1.11, OD-296 | `scraper/tests/unit/services/filing-persister-final-amount.test.ts`, `filing-persister-scanned-contact.test.ts` |
| OD-392 | **SPEC CHANGE (class 3)** amending OD-284 (which figure is served when both exist). *Coordinator assignment, 27 Dec 2026, as owner under Abhay's delegation, tracker row E-pe-from-rounded-eps; not an owner quote.* (Spec basis: OD-284, OD-331, design log D146 value steps: the reader before our calculation; searched: P/E, printed, rounded EPS.) Real case: Oswal Cables prints 69.25x at the upper price and 65.33x at the floor; the page showed 69.28x and 65.36x, our division by the diluted EPS rounded to 1.53. **Decision.** Where our P/E and the P/E the prospectus or price band advert prints agree within 1%, the printed figure is served on every reader surface and is not marked as calculated; the floor likewise. A figure is served only from a row whose upper price is the IPO's (only the advert may omit its price, as in OD-331); a floor figure from a row at another floor price is not used. A printed floor that disagrees with ours gives no floor, in the tile and in the table. A disagreement at the upper price still shows nothing, and with nothing printed the P/E is our calculation (OD-284). | 2026-12-27 | OD-284 | row E-pe-from-rounded-eps |
| OD-393 | **SPEC CHANGE (class 3)** amending OD-248 and OD-283. *Coordinator ruling, 2026-12-24, tracker row E-listed-second-source; not an owner quote. Older IPOs are postponed (owner, 2026-12-24, D113).* (Spec basis: OD-69, OD-248, OD-283, OD-305; searched: scrip code, ISIN, listing date, name alone, first trading day.) The key fill needs a second ISIN reading, so a just-listed BSE SME IPO (Sobo Films Holdings, listed 16 Dec 2026) had no symbol, ISIN or BSE code. **Decision.** An IPO that listed in the last 30 days or later, with no ISIN and no BSE code, takes them from the exchange's own list when the company name (similarity at least 0.97, as OD-305) **and** the listing date both match exactly one security: NSE's equity list (its stated listing date; a dual listing also takes BSE's code from the scrip master), else BSE's daily equity file of the listing date, only a security on its first day there (previous close 0), named by BSE's scrip master or that file. No candidate or more than one writes nothing. Listings older than that are not touched. Ten BSE files a day. Blanks only; admin holds win; one code belongs to one IPO. | 2026-12-24 | E-listed-second-source | tests `listing-debut-key.test.ts`, `listing-debut-key.integration.test.ts` |
| OD-394 | **SPEC CHANGE (class 3), amends OD-324 (1).** *Owner decision D215 and requirement 1.14 of the workflow page (a run called failed only because a check kept our own value gives no alert), tracker row W1-14, 29 Dec 2026.* A proven promoter holding that differs from Chittorgarh by over 0.5 points stays shown, and both figures are recorded as a remark on the completed run (job-run record). It no longer fails the cycle step or the run. A failed or uncounted read still fails the step. | 2026-12-29 | OD-324 | `scraper/src/services/promoter-holding-check.ts` (`holdingCheckStepResult`), `scraper/tests/unit/services/promoter-holding-check.test.ts` |
| OD-395 | **SPEC CHANGE (class 3)** adding a database guard behind §9.2 item 19 and D50. *Coordinator ruling 26 Dec 2026 as owner under Abhay's delegation, row E-lock-guard-database; not an owner quote.* (Spec basis: §9.2 item 19, section 2.7.) A trigger on every admin-editable table records every attempt to change an admin-locked value (table, field, old and new value, the program and statement). It ships in `log` mode, which lets the write through; `enforce` keeps the stored value, and switching it on in production is Abhay's decision (D50). The admin save is recognised by a mark on its own transaction, never by database user. It does not replace the W12 gate role (who may write a table); it covers which values no writer may change. Limit: a writer that deletes and re-inserts a row is not seen by it, and whole-list holds are not guarded. At install it lists locked fields that already differ from the admin's last saved value. Reading the record (row E-lock-guard-attempts-unread): each attempt is listed once in the 09:00 IST admin digest (§9.2 item 16) with IPO, field, program and IST time, and records are deleted after 90 days. An unmerge is marked like an admin save; a merge is not, so a merge that changes a held value is still recorded. | 2026-12-26 | E-lock-guard-database | `admin_lock_guard` trigger, `lock_guard_settings`, `locked_write_attempts`, `admin-txn-mark.ts` |
| OD-396 | **SPEC CHANGE (class 3)** amending OD-305 for the listing price only. *Coordinator ruling, 2026-12-30, tracker row E-sagar-listing-price-missing, requirement 1.10; not an owner quote.* (Spec basis: OD-69 a name alone never joins two records, OD-274, OD-283, OD-305; searched: listing price, name, daily file, truncated.) **Decision: BSE cuts a security name at 30 characters. On the stored listing date a BSE first-day row (previous close 0) also counts when its name is exactly ours cut at 30 characters, and nothing contradicts it: no other IPO of ours reads the same when cut, a stored symbol equals the row's, and NSE's previous close for that ISIN is inside our price band. A cut name never moves a listing date. In any other case the price stays blank and reaches the 09:00 digest (requirement 1.11).** Why: Sagar Defence (listed 30 Dec 2026) had a symbol but no ISIN, scrip code or issue price; BSE printed "Sagar Defence Engineering Limi" (0.91 likeness) and the page stayed Closed with no price. The likeness limit of 0.97 is unchanged. | 2026-12-30 | §1.9 | `scraper/src/services/listing-day-price.ts`; `scraper/tests/unit/services/listing-day-price-short-name.test.ts` |
| OD-397 | **SPEC CHANGE (class 3)** amending OD-277 and OD-361 for an NSE SME only. *Owner decision D290 (requirement 1.31 of the workflow page), 30 Dec 2026; not an owner quote; row E-nii-nse-sme-with-note.* (Spec basis: OD-277, OD-361, OD-319; searched: market maker, NII, SME, bidDetails.) **Decision.** Where NSE does not give the market maker's bid apart and the portion it states is under 1% of the NII bids, NII and bNII bids are shown as NSE states them, with the note that they may include the market maker's bid; the mark is stored on the same reading (`subscriptions.nii_may_include_market_maker`), so no figure is shown without it. From 1% on, or with no stated portion, both stay blank with their reason. A bid given apart is subtracted as before, with no note. BSE SME and mainboard do not change. The 09:00 SME category report does not flag a figure shown with the note. A Chittorgarh after-close fill, whose counts leave the maker out, replaces the marked counts and removes the mark. An IPO closed within 7 days whose NII was left out is asked again. | 2026-12-31 | OD-277 | `scraper/tests/unit/subscription-nii-with-note.test.ts` |
| OD-398 | **SPEC CHANGE (class 3)** amending OD-386 (3). *Coordinator decision 31 Dec 2026 17:04 IST under Abhay's delegation, row E-advert-holding-range-on-page; not an owner quote.* (Spec basis: requirement 2B.15, OD-386, OD-316; searched: holding, floor, cap, range.) **Decision.** Before the price is fixed the page may show the after-issue promoter and promoter group holding as the floor to cap range from the price band advert, only when both ends are proven against the capital after the issue (the advert's grand total when it prints 100%, else the shares before the issue plus the advert's fresh shares at that end) and the advert's price band is the current one. It ends when the price is fixed (listed, an issue price or a prospectus on file), unless both ends are one figure. An unproven or missing end stays blank with its reason. OD-386 (1), (2) and (4) are unchanged. | 2026-12-31 | §2.4, amends OD-386 | `scraper/scripts/post_issue_holding.py`; `web/lib/ipo-detail/promoter-holding-basis.ts` |
| OD-399 | **SPEC CHANGE (class 3)** amending, for `ipos.listing_date` only, the field-plan attempts cap and OD-73's silence on agreement. *Coordinator ruling, 1 Jan 2027, as owner under Abhay's delegation, row E-exchange-listing-followups, requirement 9.4; not an owner quote.* (Spec basis: OD-73, OD-103, OD-190, OD-199, OD-215 on the workflow page.) **(1) The exchange is asked until it answers: a `listing_date` plan row held because a source did not answer is offered past the five-attempt cap, once per data-job slot, while the IPO is CLOSED or LISTED and closed within 7 days; an admin-held date is excluded. (2) An exchange that states the listing date already stored from another source has answered: its answer is kept as a witness on the listing date's `field_sources` row and the plan row is SUPPLIED; the value, its source and its time are not changed (OD-73). The witness counts as listing evidence (OD-190, OD-199). (3) A listing day that passes with no NSE or BSE date is reported to the owner once per IPO, for IPOs closed within 7 days.** | 2026-12-31 | §0.0.1 | the past-cap ask, the recorded agreement (listing date only) and the one alarm are stated |

### 0.0.2 Decisions that are still yours — the design does NOT assume an answer

These are owner comments the design does **not** answer for him. Nothing here depends on a
particular answer, and **D10c fails if any section writes one of them up as settled.** They are in
one place so the list of what needs him is not scattered through a tracker.

**Seven of them are no longer here.** O-1 (cadence), O-2 (money unit) and O-3 (partial failure) were
answered by the owner on the morning of 2026-09-09 and moved to §0.0.1 as OD-19, OD-20 and OD-21.
**O-12** (the five retail rupee columns) and **O-13** (the grey-market premium and the market-hours
gate) were answered that afternoon and moved as **OD-48** and **OD-28**. **O-14** (the OFS page
shape) and **O-15** (the post-listing price licence question) were answered that evening and moved
as **OD-53** and **OD-54**. A row leaves this table only by being decided, never by being assumed.

**How a new fork gets added (OD-24).** When work on this design meets a decision that is genuinely
the owner's — irreversible, outward-facing, a change to the public product, or two valid builds with
no best-practice winner — it is added here as `O-16` onward with the question in one sentence, the
recommended answer and the reason. Every section that depends on it opens with **PROVISIONAL on
O-nn**, and the work continues on the recommendation rather than stopping. Check **D14** ties the two
together: a marker with no row, or a row this run added with neither a marker nor the words "blocks
nothing", fails the gate.

| id | The comment, or the fork | Status / recommendation | Why it is still his |
|---|---|---|---|
| O-7 | *"Language model, only for the last stretch, and under strict conditions."* | STANDING CONSTRAINT | Recorded as a constraint in §5.6. Nothing in the phase-1 build uses a language model, so there is nothing to approve yet. |
| O-16 | Should a source that LOOKED for a field and found it genuinely absent be able to say so, or is silence the only way to record that? Today the two are indistinguishable: `data-persister.ts:1408` wrote a provenance row for an explicit `null`, which read as "Chittorgarh supplied this symbol" while `ipos.symbol` was null — 61 such rows on staging, 8 of them live. | RECOMMENDATION: delete the false rows and keep silence as the only record for now (a row asserting a value that never existed is a false claim, and a false claim is worse than no claim). The alternative — a "checked, absent" marker with its own confidence — is genuinely more useful ("the NSE has no symbol for this SME issue" is real information a later pass should not re-derive) but needs a new column and a rule for how consolidation treats it, so it is a schema change, not a filter fix. | Two valid builds with no best-practice winner, and the second changes the provenance schema every audit and every proof reads. The filter fix lands either way, so this **blocks nothing**; it decides only whether a confirmed absence becomes recordable afterwards. |

### 0.0.3 The standard of proof this document is held to (OD-25)

Prose cannot prove behaviour. The single most expensive lesson of this design's first four rounds was
that a confident sentence about a source ("that site carries no restated per-year table", "Chittorgarh
prints a P/BV") survives every reading until somebody actually fetches the page — and then it turns
out that 51 of the ranks built on such sentences were wrong. So every claim in this document about
**how a source behaves, what a document contains, what our own code does, or what the data holds**
must cite one of exactly three things:

1. **A probe** — a small read-only script under `docs/design/probes/`, with its output saved beside
   it as `<name>.out.txt` or `<name>.out.json`. The probe is the claim; the output is the evidence.
2. **A saved payload** under `docs/design/probes/fixtures/`, carrying the URL it came from and the
   date it was fetched.
3. **A `file:line` citation** into this repository, which check **D11** re-resolves on every run —
   a citation nobody can follow is indistinguishable from an invented one.

**What a probe may and may not do.** It may read production and staging through the read-only tunnel
(`docs/ops/prod-ops-recipes.md` §1), fetch NSE, BSE, SEBI, Chittorgarh and InvestorGain pages, and
run the **existing** extractors from `scraper/src` **on the laptop** against PDFs copied read-only out
of the document store. It may not write to any database, may not run on the production box (the VPS
serves live traffic), and may not add a dependency — it uses what `scraper/` and `web/` already have.

**An unreachable source is recorded as unreachable.** Three attempts, then the row's evidence reads
`unreachable on <date>, rank carried as judgement` and it is listed as such. A payload is never
invented to fill a gap, and a rank never rests on a plausible-sounding sentence.

Check **D15** enforces the appendix half of this: every rank of every field in Appendix A.1 carries an
evidence reference that resolves to a file that exists.

### 0.0.4 How this design is deviated from

This document is the SSOT. Code follows it; a change to what the system does goes into this document
first, or into it in the same pull request. The process for departing from it is
`docs/design/spec-deviation-guideline.md`, with the 30-second version in
`.claude/rules/spec-adherence.md`. Owner decisions, 2026-09-19. Three classes:

- **Class 1 — card defect.** The card or this document asserts a fact about the codebase that is
  false. Build to the stated intent, correct the card in the same pull request, name it in the PR's
  Spec-deviation block. Not a deviation. If the false claim means the intent cannot be met, class 3.
- **Class 2 — minor.** It changes what the pipeline ATTEMPTS, not what it publishes or stores
  differently, and it falls inside what this document already calls configuration (§7.6), a
  validation rule (§5.3) or a per-type exception (§1.11). Allowed only on proof across two differing
  IPOs of every type it touches, with thin types written as `unproven for type X`, confirmed by an
  independent reviewer on a different model, and written into §1.11 or §7.6 in the same PR.
- **Class 3 — major.** Stops and goes to the owner. Any decision with an `OD-` id, anything a reader
  or admin sees, any source or precedence change, any owner-stated number, the schema or an enum, a
  production data repair, anything §7.2 lists as not cleanly reversible, a dropped scope, a relaxed
  Definition of Done, a paid call, or a second deviation on the same requirement.

**OD-24's "record `O-nn`, mark PROVISIONAL, continue on the recommendation" applies ONLY to class-3
items that §7.2 lists as reversible behind a flag with no stored value rewritten.** Every other
class-3 item waits for the owner's word before code.

---

## 0. What is true today, measured

### 0.1 Where the data actually comes from

`field_sources` on production, 2026-09-08 ~14:48 IST. This is the provenance table: one row per
(IPO, table, field), holding which source last wrote it.

| Source | Records | Share |
|---|---:|---:|
| Chittorgarh (website) | 4,635 | 69.8% |
| BSE | 801 | 12.1% |
| **Offer documents** (`DRHP` slot) | **595** | **9.0%** |
| NSE | 393 | 5.9% |
| Moneycontrol (website) | 206 | 3.1% |
| Admin (manual) | 8 | 0.1% |
| **Total** | **6,638** | |

**The target is 100% of the fields the offer document prints** (owner, 2026-09-08 — see §2.1.1).
Not a blended share: every field the document carries comes from the document, and each exception is
named. Measured on the best-covered IPO on production, that set is 56 fields and 47 of them come
from the document today (84%); on the typical IPO it is zero.

**But that single number hides the real diagnosis.** Split the same table by which table the field
lives in:

| Table the field belongs to | Provenance rows | From documents | Share |
|---|---:|---:|---:|
| `ipos` — the core row | 6,216 | 173 | **2.8%** |
| `financial_data` | 160 | 160 | 100% |
| `ipo_details` | 143 | 143 | 100% |
| `ipo_risk_factors` | 26 | 26 | 100% |
| `financial_statements` | 25 | 25 | 100% |
| `documents` | 24 | 24 | 100% |
| `ipo_intermediaries` | 22 | 22 | 100% |
| `ipo_valuation` | 14 | 14 | 100% |
| `promoters` | 7 | 7 | 100% |
| `peer_companies` | 1 | 1 | 100% |

Every table except `ipos` is **already 100% document-sourced**, because only the document path ever
writes them. Inside `ipos`, Chittorgarh alone holds 74.6% and the document holds 2.8%.

So this is not a ranking problem and never really was. **Where the document path runs, it already
wins everything it touches. It runs on 27 of 327 IPOs.** The problem is reach, and the pull model is
the fix for reach.

### 0.2 The headline fields, document against website

Same table, same moment. Every one of these six is printed on the front page of the offer document.

| Field | From documents | From websites (CG + MC) | From exchanges (NSE + BSE) |
|---|---:|---:|---:|
| Issue size | 4 | 221 | 56 |
| Price band (min / max) | 2 | 154 | 128 |
| Lot size | 2 | 157 | 52 |
| Lead managers | 2 | 224 | 63 |
| Registrar | 1 | 222 | 66 |
| ISIN | 13 | 233 | 43 |

### 0.3 Why the priority list does not fix this

The offer document has ALREADY outranked the websites for issue size since 9db4529d merged this
morning (O-5). It still supplied that value 4 times against 277. The reason is structural, and it is
the whole point of this design:

> The write path is PUSH. Each scraper wakes on its own schedule, scrapes whatever it can see, and
> calls `DataConsolidationOrchestrator.consolidatedUpsertIPO(scrapedIPO, source, confidence)` with
> exactly ONE source at a time. That function compares the arriving value against the stored one,
> looks both up in `field-priority-matrix.ts`, and keeps the higher-ranked one
> (`data-consolidation-service.ts`, reason `SOURCE_PRIORITY`).

A ranking can only decide a contest between sources that both turned up. If the document extractor
never runs for an IPO, the document's value never enters the comparison and its rank is irrelevant.
**The websites are not winning an argument. They are the only source that showed up.**

### 0.4 How little of the document path reaches an IPO

| Measure | Count | Of 327 IPOs |
|---|---:|---:|
| IPOs on production | 327 | 100% |
| IPOs with any document stored | 116 | 35% |
| IPOs with any document extracted | 27 | 8.3% |
| IPOs with any document-sourced field | 27 | 8.3% |

Documents by type and extraction status (`documents`, 256 rows):

| Group | COMPLETED | PENDING | FAILED | MANUAL_REVIEW |
|---|---:|---:|---:|---:|
| Types the extractor understands (DRHP, RHP, PROSPECTUS, PRICE_BAND_AD) | 60 | **91** | 4 | 0 |
| Anchor allocation report (its own extractor) | 2 | 7 | 2 | 12 |
| Types with **no extractor at all** | 0 | **78** | 0 | 0 |

The 78 with no extractor: ratios / basis-for-offer-price 32, security parameters 23, sample
application forms 14, bidding centres 8, basis-of-allotment advertisement 1.

**176 of 256 stored documents have never been opened. 91 of those are types we can already read.**

### 0.5 The three hard limits this design must live inside

Read out of the code this session:

- `CYCLE_BUDGET.EXTRACTIONS_PER_CYCLE = 1` (`document-state-machine.ts`), with the runtime spawn
  budget `DEFAULT_MAX_SPAWNS_PER_CYCLE = 3` filings plus
  `DEFAULT_ANCHOR_MAX_SPAWNS_PER_CYCLE = 1` anchor (`filing-auto-persist.ts`).
- `EXTRACT_TIMEOUT_MS = 10 * 60 * 1000` — ten minutes per document, inside a
  `DEFAULT_WAKE_BUDGET_MS = 20 * 60 * 1000` wake shared with everything else. **Superseded by OD-55
  (owner, 2026-09-11); see §2.1.** The per-document budget is removed — a document job reads a filing
  completely, unbounded, except a 2-hour hung-process ceiling that is a crash guard, not a time limit.
- `LIVE_WINDOW_DAYS_AFTER_LISTING = 10` (`document-state-machine.ts:749`) — an IPO listed more than
  ten days ago gets **no document state rows at all**. **Removed by OD-23, as amended by OD-32; see §0.5.1.**

That last one was the migration blocker, and it was bigger than it looked:

| Bucket | IPOs |
|---|---:|
| UPCOMING / OPEN / CLOSED (document work allowed) | 76 |
| LISTED within 10 days (document work allowed) | 23 |
| **LISTED more than 10 days ago (no document work at all)** | **228** |

**70% of the site's IPOs sat structurally outside the document path.** And their PDFs were being
deleted: `decidePurge` (`document-store.ts:264`) removes an IPO's directory at
`close_date + DEFAULT_RETENTION_DAYS` (7, `document-store.ts:32`), with a hard ceiling of
`DEFAULT_MAX_RETENTION_DAYS` (30, `document-store.ts:45`) and `DEFAULT_MAX_STORE_GB`
(5, `document-store.ts:46`). The database rows and the source URLs survived; the files did not.

#### 0.5.1 What is kept, and for how long (OD-32, owner 2026-09-09 — replaces OD-23)

> Owner: *"We read the document, retain it for a week so that we re-read it if previous reads were
> not successful and then delete it."*

OD-279 (amends OD-32): the files of an IPO with an extractor-version re-read still pending are kept past the seven days, never beyond the 30-day hard cap.

Two different things were being called "the document", and OD-23 kept both when only one needs
keeping. OD-32 separates them:

| What | Kept for | Why |
|---|---|---|
| **The extracted text**, page by page, with the page number on every page | **the life of the IPO row** | this is what every later re-read reads. A website disagreement (§3), a fixed extractor, a new field — none of them need the PDF back, they need the words |
| **The PDF file itself** | **seven days after its LAST SUCCESSFUL extraction** | the week exists so a failed or partial extraction can be retried against the original bytes. Once a successful extraction is on record, the bytes have done their job |
| **The row in `documents`** — URL, type, filing date, sha256, the exchange's own document id | the life of the IPO row | it is how we know we already have this document and must not fetch it again |

Three rules follow, and check **D17** enforces all three:

- `LIVE_WINDOW_DAYS_AFTER_LISTING` (`document-state-machine.ts:749`) stops gating document work. An
  IPO's documents are workable for the life of the IPO row.
- The purge clock changes its anchor — and the code is already further along than an earlier draft
  of this section claimed. `decidePurge` (`document-store.ts:264`) has had a three-arm rule since
  T-403 M7: past the soft window it purges only when **every document is read**, keeps an unread one
  until the 30-day hard cap (`DEFAULT_MAX_RETENTION_DAYS`, `document-store.ts:45`), and purges
  regardless past that cap. It is `isPurgeDue` (`document-store.ts:231`) that tests the date alone,
  and this section previously described that function while citing the other one's line.
  So OD-32 changes two things, not four: the soft window's **anchor** moves from `close_date` to
  **last successful extraction**, and the **hard cap stops deleting an unread document** — today a
  file nobody managed to read is destroyed at day 30 with nothing stored in its place.
- **Nothing re-downloads an already-extracted document.** After the seven days the PDF is gone on
  purpose, and a design section that asks for it back is a defect, not a feature — that is exactly
  what D17 fails on.

**The counter-case this rule has to answer.** "What if the extractor improves in six months and we
want to re-run it on a document whose PDF is deleted?" Then it re-runs **on the stored text**, which
is what §3's re-read loop already does. The only loss is a re-run of the PDF-to-text step itself —
which matters for exactly one class of failure, an image-only scan that OCR handled badly, and that
class is caught inside the seven days by the extraction-failure reading (§4), not six months later.

**Why the storage matters more than it looks.** Every IPO that closes today joins the closed-IPO
backlog tomorrow. Under the OLD rule it lost its documents seven days after *closing*, whether or not
anything had ever read them, so the backlog grew and each new member got harder to fix at the same
time. OD-32 keeps the text forever and the bytes only while they are still useful; the backlog stops
compounding, and the 22:00 job (§6) drains it.

**The gap this opens, which a review caught and which matters more than it reads.** Move the soft
window's anchor to *last successful extraction* AND stop the hard cap deleting unread files, and an
unread PDF has **no purge trigger left at all**. While the reader is unwired nothing reaches
EXTRACTED, so "the last seven days' extractions" is an empty set and the store grows without bound.
That is not hypothetical: this project lost production to a full disk on 2026-06-13.

So OD-32 ships with a **third arm, not two**: a document that has failed extraction its full retry
count, or has sat unread past the hard cap, is purged **with its failure recorded** — the row and the
URL survive, the bytes do not, and the failure is what the next re-read attempt reads. The 5 GB
ceiling (`DEFAULT_MAX_STORE_GB`, `document-store.ts:46`) is the backstop, and it is a backstop rather
than a policy: reaching it means the third arm is not working.

**The number behind the ceiling** — the current on-disk size of the document store, and the size
projected at 500 IPOs — comes from `docs/design/probes/document-store-size.mjs`, whose saved output
is the evidence for the compression rule above. A retention policy with no measured store size
behind it is a wish.

### 0.6 The matrix has forgotten two thirds of the site

Built from `packages/shared/src/db/schema.ts` (35 tables, 574 real columns), the live API responses,
and the repositories `web/app/ipos/[slug]/page.tsx` loads — deliberately NOT from the priority
matrix, so a field the matrix forgot still appears.

| | Count |
|---|---:|
| Publishable columns across the 18 published tables | 307 |
| **Populated on production — this mapping's scope** | **194** |
| Entirely empty on production | 113 |
| Distinct keys in `field-priority-matrix.ts` | 77 |
| **Populated published fields the matrix covers** | **64** |
| **Populated published fields with NO matrix entry** | **130** |

Two thirds of what the site publishes has no source ranking at all. That includes everything the
document work of the last month created — `ipo_valuation` (17 live fields), `financial_statements`
(11), `ipo_risk_factors`, `promoters`, `anchor_investors`, `ipo_intermediaries`,
`documents.filing_date` — and all 23 live `ipo_details` fields. For 130 fields there is no argument
for the document to win.

**Also, and this was undercounted until it was measured** (`probes/matrix-dead-keys.mjs`):
**27 of the 77 matrix keys are snake_case and therefore unreachable**, because consolidation writes
camelCase. An earlier draft said thirteen, and said they were duplicates. Only **5** are duplicates
in the harmless sense — `close_date` beside `closeDate`, `lot_size` beside `lotSize`,
`company_description`, `gmp_price`, `open_date`. The other **22 are orphans**, and an orphan is
worse than a duplicate: the live camelCase field has **no matrix entry at all**, so it takes the
default rules on every cycle and nobody has ever chosen its source order. They include
`total_subscription`, `retail_subscription`, `qib_subscription`, `nii_subscription`, `listing_price`,
`issue_price`, `min_investment`, `roe_percentage`, `pb_ratio` and `peer_companies`.

The draft's own example was also wrong: `revenue_fy1` is not a mis-cased `revenueFy2022`. It is the
real camelCase name of a *third* table, `ipo_financials` (`packages/shared/src/db/schema.ts:582-587`),
which nothing in `scraper/src` writes.

### 0.7 Verification exists; nothing consumes it

`data_conflicts` holds 31,014 rows on production. **2,398 are unresolved**, including all 578
`leadManagers` conflicts and 495 of the `faceValue` ones. We already detect that two sources
disagree and we already write it down. What does not exist is any path from that row back to the
IPO's own document to settle it. The nightly audit reads our own rows; the reverse sweep
(`scripts/audit-reverse-sweep.mjs`) checks whether an IPO exists at all, not whether its values are
right.

### 0.8 Money is stored in four different units

Measured, not read off a comment:

| Table and field | Unit actually stored | Evidence (min / median / max) |
|---|---|---|
| `ipos.issue_size` | **rupees** | 50,000 / 563,500,800 / 106,030,000,000 |
| `ipo_details.fresh_issue`, `ofs_issue` | **rupees** | 600,000,000 / — / 7,329,740,000 |
| `ipo_valuation.mcap_at_floor/cap` | **rupees** | 17,014,000,000 / — / 78,581,730,000 |
| `financial_data.*` (market cap, net worth, income, EBITDA, …) | **crore** | market cap 40.46 / 172.17 / 50,095.75 |
| `anchor_investors.total_amount_raised` | **crore** | 12.81 / — / 216.00 |
| `financial_statements.revenue / total_income / ebitda / pat / net_worth / op_cash_flow` | **whatever the document printed**, tagged per row by the `unit` column | 55 rows MILLION, 10 rows LAKH |

Four units, six tables, one concept. `financial_statements` does not normalise at all — it stores
the document's own unit and leaves the conversion to whoever reads it.

### 0.9 A live defect this design has to fix, not merely describe

`financial_data` has hard-coded `*Fy2022`, `*Fy2023`, `*Fy2024` columns. Annu Projects Limited's
offer document reports five fiscal years, FY2022 through FY2026, and all five are already in our
`financial_statements` table. The two newest have nowhere to go.

Checked against the live site this session
(`GET https://ipodhan.com/api/ipos/annu-projects-ltd/financials`): the newest total income
ipodhan.com publishes is **FY2024, ₹155.42 crore**. The document says **FY2026, ₹244.59 crore**.
We hold the right number and publish one two years out of date.

---

## 1. The field mapping

### 1.1 How to read it

**Replaced for the order of sources (D200, 28 Dec 2026).** Which source wins is now only in [module 1 spec, section 1](https://claude.ai/artifact/BS57Mb4zp1HNCXnT6W8ru1#1-source-order). Only the ranking between sources is replaced; every other rule here stands. The ranks in §1 and Appendix A also describe what `field-manifest.json` configures today.

**240 published fields are here: 194 populated on production today, plus 46 published columns the
offer document prints but that hold no data at all today** (F-13 — scoping this mapping to only
what's already populated was backwards; a field is empty precisely because no document was ever read
for it). **§1 gives the reasoning per group; Appendix A gives the implementable per-field table with
per-type variations, and where the two differ Appendix A wins.** Each falls into one of six classes,
and the class decides whether a source ranking is even meaningful:

| Class | Meaning | Ranking |
|---|---|---|
| **D** | The offer document prints it | 1 document · 2 exchange · 3 website |
| **T** | The bidding timetable — **named exception E-1** (§1.2.1) | 1 NSE · 2 BSE · 3 website; document is not a source |
| **X** | Other live or exchange-governed data (subscription, demand graph) | 1 exchange · 2 website · 3 document |
| **W** | Neither document nor exchange publishes it (grey market) | website only |
| **M** | Market data after listing | 1 exchange · 2 website |
| **C** | We compute it; it has no external source | formula + named inputs, no ranking |
| **I** | Our own pipeline produces it (bookkeeping) | writer named, no ranking |

Class counts across the 240, computed from the field list rather than estimated:
**D 162 · T 10 · X 13 · M 4 · W 1 · C 13 · I 37 = 240** (authoritative count, from the generated
spec in Appendix A — an earlier estimate in this section was slightly off and Appendix A wins). The
pull loop walks the D, T, X, W and M fields — **190 of the 240**. The 10 T fields are the named
exception E-1 (§1.2.1) and are the only fields excluded from the 100% rule. The 13 C fields are
recomputed after their inputs settle (2 of them — the anchor lock-in dates — moved here from T,
F-22). The 37 I fields are written by the pipeline itself and are never sourced.

**Document type order inside rank 1**, inherited from 9db4529d: for price-dependent fields
`PRICE_BAND_AD / CORRIGENDUM > RHP > PROSPECTUS > DRHP`; for final post-issue facts
`PROSPECTUS > CORRIGENDUM > PRICE_BAND_AD > RHP > DRHP`. A newer document can heal an older one; an
older draft can never overwrite a final advertisement.

**Which fields are which (OD-154, 2026-10-01).** A field is price-dependent when the field manifest ranks
`PRICE_BAND_AD` for it; every other document field is a final post-issue fact and follows the second order, so
the final Prospectus replaces a disagreeing RHP value. No document field is left without an order.
**One exception (OD-341):** face value follows `PROSPECTUS > CORRIGENDUM > RHP > PRICE_BAND_AD > DRHP`.

Source labels: `DOC` = the IPO's own offer document, best available type · `NSE` · `BSE` ·
`CG` = Chittorgarh · `MC` = Moneycontrol · `IG` = InvestorGain (grey market) · `REG` = the
registrar's own site · `ADMIN` = manual, always above every rank.

`rows` = production population measured this session. `unit` — `keep` means no change; **`→ Cr`**
marks an O-2 conversion. "Doc §" cites `docs/reviews/wp-c-extraction-contract.md` §1 groups A–F
where that contract already names the section; new rows extend it in the same shape.

### 1.2 `ipos` — the core row (32 live fields)

| # | Field | rows | Cls | 1 | 2 | 3 | Unit | Doc § | Check before write | Verify against / disagreement means | Exceptions by type |
|---|---|---:|---|---|---|---|---|---|---|---|---|
| 1 | `symbol` | 259 | D | DOC | NSE | BSE | keep | E7 cover | `^[A-Z0-9&-]{1,20}$`; matches the exchange's symbol for the same ISIN | NSE + BSE. Disagreement = re-read the cover. | SME/BSE: BSE is rank 2, NSE absent |
| 2 | `company_name` | 327 | D | DOC | NSE | BSE | keep | cover | legal-name form (ends Limited/Ltd); normalised name matches the exchange's ±1 token | CG, MC. Disagreement on the legal suffix is not a conflict; a different entity is. | — |
| 3 | `issue_size` | 327 | D | DOC | BSE | CG | **→ Cr** | A5+A6 | `fresh + OFS = total ±0.5%`; `shares_at_cap × cap ≈ total ±0.5%`; > ₹1 cr and < ₹50,000 cr | CG, MC, BSE. Disagreement = re-read A5/A6 from the PBA, never adopt the website number. | Rights/OFS/NCD: no PBA — rank 1 becomes the offer letter, rank 2 BSE |
| 4 | `lot_size` | 266 | D | DOC | BSE | NSE | keep | A3 | **two-sided, against the CAP in both segments** — issuers size the lot at the top of the band (Tata Technologies: 30 × ₹500 = ₹15,000 exactly), so a floor-based test drifts low and false-fails a legal lot. Mainboard `₹10,000 ≤ lot × cap ≤ ₹15,000`. SME per lot `lot × cap ≥ ₹1,00,000`, and per application from **2025-07-01** `lot_multiple × lot × cap ≥ ₹2,00,000`. An earlier draft used the cap for mainboard and the floor for SME in the same sentence, which false-fails a book-built SME at band ₹95–100 with a lot of 1,000 (F-66, F-67). **`lot_multiple` is populated on 8 of 330 rows**, so the second invariant is aspirational today — see §4.6 | NSE, BSE, CG. | **SME: minimum application is 2 lots since SEBI's 2025 rule** — the check is on `2 × lot × floor`, which is what caused the Qualiance false alarm | *(Amended by OD-236, 16 Dec 2026: the Chittorgarh detail page may also FILL a blank MAINBOARD lot, same guards as OD-201; the matrix order is unchanged. Amended by OD-243, 18 Dec 2026: the fill also covers an UPCOMING or OPEN row.)*
| 5 | `open_date` | 327 | **T** | **NSE** | **BSE** | CG | keep | B2 | `open ≤ close`; within 90 days of the RHP filing date | the other exchange, then CG. **The document is NOT a verification source** — see §1.2.1 | **Named exception E-1 (§1.2.1).** Owner decision 2026-09-08. |
| 6 | `close_date` | 327 | **T** | **NSE** | **BSE** | CG | keep | B2 | **scoped by offering type** (F-71): `close ≥ open` always; for IPO and FPO the issue must be **kept open** for 3 to 10 working days — an INCLUSIVE count, so the test is `3 ≤ working_days_inclusive(open, close) ≤ 10`, which for a Monday open and a Wednesday close is 3. **`working_days_inclusive` is defined once, in §4.6, and it needs a holiday calendar we already hold** — `market_holidays` is reference data in the schema, and a rule that counts working days without naming its holiday source is not implementable. Written as a difference it is 2, and false-fails nearly every mainboard IPO. SEBI ICDR **Reg 46** for a public issue, **Reg 140** for a further public offer, including any price-band extension; for RIGHTS a calendar bound of roughly 7–30 days; for NCD its own window from the prospectus. Applied unconditionally, the public-issue bound rejects all 8 legitimate rights issues on production | as 5 | **Named exception E-1** |
| 7 | `listing_date` | 266 | **T** | **NSE** | **BSE** | CG | keep | B6 | `listing > close`; **effective-dated**, and counted the same inclusive way as row 6 (`working_days_inclusive`, §4.6): `listing ≤ close + 3` working days for issues OPENING on or after **2023-12-01** (voluntary from 2023-09-01), `≤ close + 6` before that. Unconditional, it rejects roughly 200 legitimate LISTED rows the 22:00 job walks backwards into — the F-65 class exactly | as 5 | **Named exception E-1** |
| 8 | `status` | 327 | **T** | **NSE** | **BSE** | CG | keep | — | must be a legal transition (UPCOMING→OPEN→CLOSED→LISTED); never regresses without an ADMIN row | our own date arithmetic. A status contradicting the dates is a conflict. | **Named exception E-1.** WITHDRAWN / POSTPONED only from the exchange or ADMIN |
| 9 | `registrar` | 267 | D | DOC | BSE | CG | keep | E3 | resolves to a row in `registrars` by name or SEBI reg no. | CG, MC. Disagreement = re-read E3. | — |
| 10 | `registrar_id` | 267 | **C** | — | — | — | keep | — | FK resolved from field 9 | derived; never sourced | — |
| 11 | `rating_override` | 327 | **I** | ADMIN | — | — | keep | — | boolean, admin-only | — | — |
| 12 | `slug` | 327 | **C** | — | — | — | keep | — | `generateIPOSlug(company_name)`; unique; old slug written to `ipo_slug_redirects` | — | — |
| 13 | `sector` | 196 | D | DOC | CG | MC | keep | F1 | non-empty, from the fixed sector list (OD-126: CG's 197-name industry list, F-179) | CG. | — |
| 14 | `price_range_min` | 300 | D | DOC | NSE | BSE | keep | A1 | **book-built only**: `floor < cap` AND `1.05 × floor ≤ cap ≤ 1.20 × floor`, both segments. ICDR Reg 30(2) caps the band at 120% of the floor; a December 2021 amendment set a 5% minimum spread; Chapter IX applies both to SME, so the `≤ 1.4 ×` SME carve-out an earlier draft carried **does not exist** and would have passed an illegal 40% band. **`issue_type = FIXED_PRICE` skips all three** — floor = cap, so the strict inequality AND the new lower bound both fail on a legal fixed-price issue; the first version of this fix exempted only the upper bound and would have failed every one of the 50 single-price SME rows. `floor ≥ face_value` always | NSE, BSE, CG. Disagreement = re-read the PBA cover. | Fixed-price issues: floor = cap; the ratio check is skipped |
| 15 | `price_range_max` | 300 | D | DOC | NSE | BSE | keep | A1 | as 14 | as 14 | as 14 |
| 16 | `last_scraped_at` | 327 | **I** | — | — | — | keep | — | pipeline clock, UTC | — | — |
| 17 | `listing_exchanges` | 327 | D | DOC | NSE | BSE | keep | A15 | non-empty subset of {NSE, BSE}; an SME row may not claim both unless both confirm | CG, and the exchange feed once a document has been read: a board the document does not name goes to the admin queue (OD-129) | **Left E-1 by OD-129** (the offer document's listing sentence; the feeds only before a document is read). Also **the only field that distinguishes SME-on-NSE from SME-on-BSE** — `ipos.exchange` is NULL on all 327 rows and `bse_scrip_code` on 0 of 327 |
| 18 | `face_value` | 327 | D | DOC | BSE | NSE | keep | A2 | a whole rupee from 1 to 10 (OD-260); `floor ≥ face_value` | CG. | *(Amended by OD-243, 18 Dec 2026: the Chittorgarh detail page may FILL a blank face value in any status, blank only, last rank.)* |
| 19 | `allotment_date` | 239 | **T** | **NSE** | **BSE** | CG | keep | B3 | `> close`, `< listing` | as 5 | **Named exception E-1** — it moves whenever the window moves |
| 20 | `company_description` | 159 | D | DOC | CG | MC | keep | F1 | ≤ 1,200 chars; no boilerplate ("The company was incorporated…" alone fails) | CG. | — |
| 21 | `lead_managers` | 231 | D | DOC | BSE | CG | keep | E1 | non-empty array; each name resolves or is recorded as new; count matches `bse_payload_lead_manager_count` when present | BSE, CG. **578 unresolved conflicts today** — this field is the re-read loop's first customer. | — |
| 22 | `isin` | 150 | D | NSE | BSE | DOC | keep | E7 | `^INE[A-Z0-9]{9}$`; check digit valid | NSE, BSE. | Pre-listing an ISIN may not exist yet → `NOT_AVAILABLE_YET`, not a failure |
| 23 | `segment` | 321 | D | DOC | NSE | BSE | keep | A15 | MAINBOARD or SME; must agree with the lot-value check in field 4 | NSE, BSE, CG. | — |
| 24 | `offering_type` | 327 | D | DOC | BSE | CG | keep | A11 | one of the 14 enum values; `IPO` requires a DRHP or RHP to exist | BSE `IR_flag`, CG. A corporate action mis-typed as an IPO is the Mopshop/Sarda class. | **No matrix entry today** despite being the field that decides whether a row belongs on the site at all |
| 25 | `scraper_locked` | 327 | **I** | ADMIN | — | — | keep | — | admin-only | — | — |
| 26 | `last_manual_edit_at` | 87 | **I** | — | — | — | keep | — | set by the admin write path | — | — |
| 27 | `objectives` | 137 | D | DOC | CG | MC | **→ Cr** | F4 | sum of objects + GCP ≈ net proceeds ±1%; GCP ≤ 25% of gross | CG. | Rights/OFS: no objects section; expect empty, not a gap |
| 28 | `bse_ipo_no` | 10 | **I** | BSE | — | — | keep | — | integer from the BSE payload | — | BSE-listed only |
| 29 | `bse_payload_lead_manager_count` | 10 | **I** | BSE | — | — | keep | — | integer; used only as the cross-check in field 21 | — | BSE-listed only |
| 30 | `company_website` | 30 | D | DOC | CG | — | keep | E7 | resolves over HTTPS; same registered domain as the filing | — | — |
| 31 | `verifier_url` | 213 | **I** | — | — | — | keep | — | our own audit pointer | — | — |
| 32 | `cin` | 27 | D | DOC | — | — | keep | E7 | `^[UL]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6}$` | MCA lookup (not built). No second source exists — a document-only field. | — |

**Amended by OD-129 (2026-09-27), SPEC CHANGE, row 17:** `listing_exchanges` is sourced from the offer document's listing sentence (Prospectus > RHP > DRHP; a price band advertisement only when it names the exchanges), which also gives the board (main board, BSE SME, NSE Emerge) and the designated exchange (row 48 of §1.3). Only when no document has been read: the exchange feed, then CG. CG always cross-checks; a disagreement goes to the admin queue. The row's class and source columns were changed with the #938 code change (§1.2.1 amendment).
*Clarified 2026-10-01 (supervisor, spec-conformant):* for the listing sentence, a price band advertisement that names the exchanges ranks below RHP and above DRHP; within one type the later filing date wins (as built in #1363).

**Amended by OD-130 (2026-09-27), row 12:** when the base slug is already taken by a genuinely separate offering (OD-35), the new row's slug is `<slug>-<open-year>`, then `<slug>-<open-year>-<segment>`; the first row's slug never changes, and the identity matcher never strips a year or segment suffix.

### 1.2.1 E-1 — the fields where the exchange wins, under the re-filing test (S-05)

**Replaced for the order of sources (D200, 28 Dec 2026).** Which source wins is now only in [module 1 spec, section 1](https://claude.ai/artifact/BS57Mb4zp1HNCXnT6W8ru1#1-source-order). Only the ranking between sources is replaced; which fields E-1 covers and the rules enforcing it stand until the code changes.

**This is no longer an exception. It is an application of a rule.**

The owner confirmed the governing principle on 2026-09-08, and it lives in
`docs/specs/per-ipo-due-step-pipeline.md` **S-05** — the SSOT for source tiers. It is not restated
here; the one line that matters is:

> **The filing wins wherever a change to the fact forces a new filing. The exchange wins where it
> does not.**

Almost every fact obliges the issuer to re-file when it changes, so the document stays current by
construction and tier 1a is right. The bidding timetable is the one group where nothing is re-filed:
a price band advertisement is printed once and is **never reprinted when a window is extended**.

That reading removes the contradiction between this design and the approved source-tier spec (finding
F-43): S-03 stands untouched, and E-1 is what S-05 produces when applied to the timetable — not a
carve-out from it. The practical consequence is unchanged from the owner's original instruction:
**NSE first, BSE second, Chittorgarh third, and the document is not a source for these fields.**

**Source order for every field in E-1:** round 1 **NSE**, round 2 **BSE**, round 3 Chittorgarh.
The offer document is not a source for these fields at any round.

Two narrow departures for the open and close dates (blank fill, and a later date in a price band advertisement) are recorded as OD-342.

**Why.** The price band advertisement does print an indicative timetable, so by the letter of the
100% rule these would be document fields. But the advertisement is printed once and **is never
reissued when a company extends its bidding window.** NSE and BSE update the same day; the PDF does
not. Sourcing these from the document would publish a stale close date on a live IPO — the single
most damaging error this site can make, and the reason the W-117 rule exists.

**The fields in E-1 — nine.** The owner named five and then directed (2026-09-08): *"list the
full timetable family for me to see and understand. Apply the same rule to all the timetable
fields."* The full family, established by walking every date- and schedule-like field among the 194
fields known at the time and testing each against one question — **does this value change when the
bidding window changes?** Two of the twelve originally named here were removed 2026-09-08 closing
F-22: `anchor_investors.lock_in_50_percent_date` and `lock_in_remaining_date` are not independently
sourced at all — they are **derived** (`allotment_date + 29 / + 89 days`, OD-360) and move automatically
whenever field 4 moves, so E-1 membership was never the right frame for them. See the note below the
table.

| # | Field | Contract § | Rows | Source today | Effect of E-1 |
|---|---|---|---:|---|---|
| 1 | `anchor_investors.bid_date` | B1 | 2 | document (no provenance row) | **flips to exchange-first** |
| 2 | `ipos.open_date` | B2 | 289 | 236 web · 50 exch · 3 doc | already exchange-first; websites demoted to round 3 |
| 3 | `ipos.close_date` | B2 | 289 | 237 web · 49 exch · 3 doc | as 2 |
| 4 | `ipos.allotment_date` | B3 | 289 | 234 web · 49 exch · 6 doc | **6 document values flip** |
| 5 | `ipo_details.basis_of_allotment_date` | B3 | 3 | 3 doc (100%) | **flips** |
| 6 | `ipo_details.initiation_of_refunds_date` | B4 | 7 | 7 doc (100%) | **flips** |
| 7 | `ipo_details.credit_of_shares_date` | B5 | 3 | 3 doc (100%) | **flips** |
| 8 | `ipos.listing_date` | B6 | 289 | 238 web · 51 exch · 0 doc | already exchange-first |
| 9 | `ipos.status` | — | 289 | 230 web · 56 exch · 3 doc | named by the owner; position in the timetable |

**Amended by OD-129 (2026-09-27), SPEC CHANGE:** `ipos.listing_exchanges` (formerly row 10 of the table above) leaves E-1. Changing where an IPO lists forces a new filing, so under this section's own test the document wins: the offer document's listing sentence ("proposed to be listed on ...") decides the exchanges and the board, Prospectus > RHP > DRHP. F-197 measured it: 33 IPOs' documents name them; 32 agree with the stored value; the one disagreement is NSE's own IPO (BSE only), a stored error. The table above (10 -> 9 rows), the E-1 count ("ten" -> "nine"), design check D3, the `E1-SOURCE` check and Appendix A row 17 were changed together with the #938 code change, because the check code and this count must move in one change.

**Removed from E-1, F-22 (2026-09-08):** `anchor_investors.lock_in_50_percent_date` and
`lock_in_remaining_date` (contract § not applicable — these have no exchange or document filing of
their own). They are class **C**, computed as `allotment_date + 29 days` and `allotment_date + 89
days` (OD-360) — **that regulation reading is UNVERIFIED against the circular text**
and should be confirmed before this design is built from. Separately: **the live scraper does not
compute them this way today.** `scraper/src/scrapers/anchor-investors-scraper.ts:302` derives both
dates from the anchor **bid** date instead of the allotment date, which lands roughly a week early —
an existing production bug, tracked separately, not fixed by this design.

**Deliberately NOT in E-1, and why.** Two fields sit in the same printed table but cannot go stale,
because they hold a **time of day rather than a date**: when a window is extended the date moves,
5 PM is still 5 PM.

| Field | § | Rows | Reason it stays document-first |
|---|---|---:|---|
| `ipo_details.upi_cutoff_time` | B7 | 9, all document | clock time, not a date |
| `ipo_details.bid_windows` | B8 | 10, all document | per-investor-class clock windows, not dates |

Three more date fields stay document-owned because they record history rather than schedule:
`documents.filing_date` (26 rows — the RoC filing date never moves, and the document-type healing
rule in §6.2 depends on it), `brlm_track_record.as_of_date`, and `ipo_details.designated_exchange`
(a structural fact of the offer, not a schedule item).

Adding the two clock-time fields to E-1 would cost nothing operationally, but it would put fields in
the exception list that the exception's own reason does not cover — which is how an exception list
becomes a dumping ground. E-1 is held to exactly the fields that can go stale. If the owner would
rather they be included for consistency, it is a two-row change here.

**On SME.** The order is NSE then BSE as instructed. For a single-exchange IPO the absent exchange
simply has no payload and answers `NOT_PRINTED` at zero cost — an SME-on-BSE IPO therefore resolves
on BSE in round 2, and an SME-on-NSE IPO on NSE in round 1. No separate rule is needed; the existing
per-type source resolution in §2.2 handles it.

**Related: F-189** (2026-09-26) measured this order not being followed in the SME document-discovery
code path: BSE was never called for an SME IPO, only NSE, so a BSE-only-listed SME IPO (29 of 44
measured) never resolved. **Built in #1201 (2026-09-30), no owner decision needed:** the SME path asks NSE first
and BSE second (only when NSE left a due type without a link or a download failed; never for an SME IPO whose
`listing_exchanges` are known to exclude BSE). BSE's board and core payload carry SME issues (F-215). Measured population: 106 SME-on-BSE, 61 SME-on-NSE.

**The document is deliberately NOT a verification source for E-1 fields.** A printed date and an
extended date legitimately differ, so comparing them would generate a permanent stream of false
disagreements and bury the real ones. Verification for E-1 is the other exchange, plus our own date
arithmetic (`open ≤ close < allotment < refund ≤ credit < listing`, and `listing ≤ close + 3`
working days).

**E-1 is counted, not hidden.** Check 4.3b reports the nine E-1 fields as a fixed, named exclusion
alongside the round-1 yield, so "100% of document-owned fields" is always read against a visible
list of what was excluded and why. If that list ever grows without a decision recorded here, check
4.6 alarms.

### 1.3 `ipo_details` — issue mechanics (23 live fields)

Every field here is class **D**: the offer document is the only place these are printed in full.
Rank 2 is the exchange circular where one exists, rank 3 Chittorgarh's detail page.
**None of the 23 has a matrix entry today.** `ipo_details` exists for only 20 of 327 IPOs.

| # | Field | rows | 1 | 2 | 3 | Unit | Doc § | Check | Verify / disagreement | Exceptions |
|---|---|---:|---|---|---|---|---|---|---|---|
| 33 | `company_description` | 9 | DOC | CG | MC | keep | F1 | ≤ 1,200 chars | CG | duplicate of `ipos.company_description`; §5.5 says which one wins |
| 34 | `issue_type` | 15 | DOC | BSE | CG | keep | A11 | BOOK_BUILDING / FIXED_PRICE / HYBRID; FIXED_PRICE requires floor = cap | CG | SME is commonly FIXED_PRICE — not an anomaly |
| 35 | `fresh_issue` | 8 | DOC | BSE | CG | **→ Cr** | A5 | `fresh + OFS = issue_size ±0.5%` | CG | OFS-only: legitimately 0, not missing |
| 36 | `ofs_issue` | 4 | DOC | BSE | CG | **→ Cr** | A6 | as 35 | CG | fresh-only: legitimately 0 |
| 37 | `face_value` | 14 | DOC | BSE | — | keep | A2 | equals `ipos.face_value` | `ipos.face_value` — a mismatch is an internal conflict, not a source conflict | — |
| 38 | `basis_of_allotment_date` | 3 | **NSE** | **BSE** | CG | keep | B3 | `> close < listing` | the other exchange | class **T**, **named exception E-1** |
| 39 | `initiation_of_refunds_date` | 7 | **NSE** | **BSE** | CG | keep | B4 | `≥ allotment` | the other exchange | class **T**, **named exception E-1** |
| 40 | `credit_of_shares_date` | 3 | **NSE** | **BSE** | CG | keep | B5 | `≥ refunds`, `≤ listing` | the other exchange | class **T**, **named exception E-1** |
| 41 | `exchanges` | 20 | DOC | NSE | BSE | keep | A15 | equals `ipos.listing_exchanges` | internal | — |
| 42 | `data_source` | 20 | **I** | — | — | keep | — | our own label | — | — |
| 43 | `last_verified_at` | 20 | **I** | — | — | keep | — | pipeline clock | — | — |
| 44 | `compliance_officer` | 10 | DOC | — | — | keep | E4 | non-empty person name | none — document-only | — |
| 45 | `compliance_officer_phone` | 5 | DOC | — | — | keep | E4 | Indian phone form | none | — |
| 46 | `compliance_officer_email` | 8 | DOC | — | — | keep | E4 | email form (refused otherwise); a domain different from the company website is KEPT and listed for the admin, never refused (OD-166, F-228) | none | — |
| 47 | `upi_cutoff_time` | 9 | DOC | NSE | — | keep | B7 | time-of-day on the close date | NSE circular | — |
| 48 | `designated_exchange` | 8 | DOC | NSE | BSE | keep | A14 | one of {NSE, BSE}; must be in `listing_exchanges` | internal | SME-on-BSE: always BSE |
| 49 | `lot_multiple` | 8 | DOC | BSE | — | keep | A3 | positive integer; `lot_multiple × lot × floor` is the true minimum | BSE | **SME: 2 since the 2025 rule** — this is the field that records it, rather than doubling `lot_size` |
| 50 | `allocation_pct` | 6 | DOC | NSE | — | keep | A13 | **split by route, keyed on field 54 `sebi_regulation_cited`** (F-68): Reg 6(1) book-built → QIB **≤** 50, NII ≥ 15, retail ≥ 35; Reg 6(2) → QIB ≥ 75, NII ≤ 15, retail ≤ 10; fixed-price → its own split. The three net-offer categories must **sum to 100 ± 0.5**, not merely stay under it, and the anchor portion is part of the QIB share — never added on top | NSE circular | Fixed-price SME: different split, check relaxed to ≤ 100 only |
| 51 | `pre_ipo_placement` | 5 | DOC | — | — | keep | D6 | boolean | none | absent for Rights/OFS |
| 52 | `bid_windows` | 10 | DOC | NSE | — | keep | B8 | each window inside open..close | NSE | — |
| 53 | `promoter_shares_held` | 1 | DOC | — | — | keep | D2 | `≤ total pre-issue shares` | none | — |
| 54 | `sebi_regulation_cited` | 6 | DOC | — | — | keep | A12 | matches `Reg \d+\(\d+\)` | none | — |
| 55 | `promoter_group_transactions_since_drhp` | 3 | DOC | — | — | keep | D7 | array; empty is a valid answer and must be stored as empty, not null | none | only meaningful when a DRHP preceded the RHP |

### 1.4 `financial_data` — the legacy financial row (26 live fields)

All class **D**, rank 1 DOC, rank 2 CG, rank 3 MC. All already stored in **crore** — this table is
the unit the rest of the database should move to, not away from.

**This whole table is on notice.** Its `*Fy2022/23/24` columns are hard-coded fiscal years, and
§0.9 shows that costs us the two newest years on a live IPO. §5.2 proposes `financial_statements`
becomes the source of truth and `financial_data` becomes a derived view of its three newest years.

| # | Fields | rows | Unit | Doc § | Check | Verify / disagreement |
|---|---|---:|---|---|---|---|
| 56–58 | `revenue_fy2022/23/24` | 3 / 11 / 22 | crore (keep) | C1 | ≥ 0; years consecutive; unit line found in the document and applied | CG detail page. Disagreement = re-read the restated P&L. |
| 59–61 | `profit_fy2022/23/24` | 4 / 126 / 155 | crore (keep) | C1 | sign consistent with the Risk Factors table when both are present | CG |
| 62 | `net_worth` | 160 | crore (keep) | C2 | `= reserves + share capital ±1%` | CG |
| 63 | `pe_ratio` | 135 | ratio (keep) | A9 | `= cap ÷ post-issue EPS ±1%`; loss-making → null with reason, never 0 | CG. A PE where EPS ≤ 0 is a defect, not a disagreement. |
| 64 | `eps` | 149 | ₹/share (keep) | C6 | sign matches PAT | CG |
| 65 | `roe` | 123 | % (keep) | — | −100 ≤ x ≤ 100 outside a loss year | CG |
| 66 | `debt_to_equity` | 115 | ratio (keep) | — | 0 ≤ x ≤ 50 | CG |
| 67 | `reserves_and_surplus` | 140 | crore (keep) | C2 | with 62 | CG |
| 68 | `total_assets` | 144 | crore (keep) | C2 | `≥ net_worth` | CG |
| 69 | `total_borrowing` | 133 | crore (keep) | C2 | `≤ total_assets` | CG |
| 70–71 | `promoter_holding_pre/post_issue` | 140 / 136 | % (keep) | D8 | `post < pre` when there is a fresh issue; `post = pre × pre_shares ÷ (pre_shares + fresh) ±1%` | CG |
| 72 | `market_cap` | 142 | crore (keep) | A8 | `= post-issue shares × cap ±0.5%` | CG. Must agree with `ipo_valuation.mcap_at_cap` after that field's unit conversion — today they are in different units (§0.8). |
| 73–74 | `pre_ipo_eps`, `post_ipo_eps` | 140 / 133 | ₹/share (keep) | C6 | `post ≤ pre` when fresh shares are issued | CG |
| 75 | `ronw` | 138 | % (keep) | A10 | matches `ipo_valuation.ronw_weighted_3y` within 1pp, or the difference is explained (single-year vs weighted) | CG |
| 76–78 | `ebitda_fy2022/23/24` | 2 / 120 / 148 | crore (keep) | C1 | `≤ total_income` | CG |
| 79–81 | `total_income_fy2022/23/24` | 3 / 126 / 153 | crore (keep) | C1 | `≥ revenue` | CG |

Item 43 round 2 (OD-164(e), 2026-10-03): the field walk's Chittorgarh fetcher reads rows 59-62, 65-81 from the IPO's detail page, fail-closed: money in crore converted once from the table's own unit line (a missing or unknown unit is refused), fiscal years by the printed period label, snapshots from the latest printed period, `market_cap` from the Post IPO cell (row 72), `roe` from the ROE row or, when none is printed, RoNW (OD-167). Not mapped: `revenue_fy*` (F-230) and `eps` (CG prints only pre/post-IPO EPS). These answers are recorded but not yet written: the walk's writer has no row key for `financial_data` (F-233, a technical gap: under OD-73 and these ranks a CG answer may fill an empty field or stand as a witness, never replace a DOC value). F-234: the older CG backfill stored the Pre IPO market cap.

### 1.5 `financial_statements` — the per-year financial rows (11 live fields)

All class **D**. **Six of the eleven have Chittorgarh at rank 2 and Moneycontrol at rank 3** — CG's
detail page carries a restated per-fiscal-year "Company Financials" table
(`scraper/src/scrapers/chittorgarh-detail-fields.ts`, `getTableById(html,'financialTable')`) giving
revenue, total income, EBITDA and PAT per year plus the fiscal years themselves. The five that stay
document-only are `basis`, `unit`, `eps_basic`, `eps_diluted` and `op_cash_flow` — CG prints a single
pre/post-issue EPS pair and no basis, unit or cash-flow line. **Appendix A is authoritative for the
per-field ranks.** A field here that the document cannot supply stays null — there is nowhere else
to go, and that is the correct answer, not a failure.

**This table should become the source of truth for financials** (§5.2), which makes its unit
handling the single most important unit decision in this design.

| # | Field | rows | Unit | Doc § | Check | Verify / disagreement |
|---|---|---:|---|---|---|---|
| 82 | `fiscal_year` | 83 | keep | C1 | read from the statement header, never assumed; consecutive within the IPO | the header itself — a non-consecutive set fails the whole group |
| 83 | `basis` | 83 | keep | C8 | RESTATED or STANDALONE, read from the header | — |
| 84 | `unit` | 83 | **see below** | C7 | MILLION / LAKH / CRORE, read from the document's own unit line | — |
| 85 | `revenue` | 65 | **→ Cr** | C1 | ≥ 0 | `financial_data.revenue_fy*` for the overlapping years, after conversion |
| 86 | `total_income` | 63 | **→ Cr** | C1 | `≥ revenue` | as 85 |
| 87 | `ebitda` | 53 | **→ Cr** | C1 | `≤ total_income` | as 85 |
| 88 | `pat` | 67 | **→ Cr** | C1 | sign consistent with EPS | as 85 |
| 89 | `net_worth` | 54 | **→ Cr** | C2 | positive unless the document shows accumulated losses | as 85 |
| 90 | `eps_basic` | 52 | ₹/share (keep) | C6 | sign matches PAT | CG |
| 91 | `eps_diluted` | 12 | ₹/share (keep) | C6 | `|diluted| ≤ |basic|` | CG |
| 92 | `op_cash_flow` | 12 | **→ Cr** | C3 | same year set as C1 | none |

**The `unit` column decision.** Today the amounts are stored raw (55 rows MILLION, 10 LAKH) and the
`unit` column tells the reader what to do. That is a trap: any query that forgets to join on `unit`
is wrong by 10× or 100×. Under O-2 the amounts are **converted to crore on write** and `unit` is
kept as a record of what the document printed, not as an instruction to the reader. Renaming it
`source_unit` in the same migration makes that unambiguous.

### 1.6 `ipo_valuation` — the price-band advertisement table (17 live fields)

All class **D**, **document-only** (rank 1 DOC, no rank 2 or 3 — no website prints shares-at-floor).
`pricing_event` distinguishes the PBA row from the Prospectus row, so both are kept and the newer
event wins on read.

| # | Field | rows | Unit | Doc § | Check | Notes |
|---|---|---:|---|---|---|---|
| 93 | `pricing_event` | 14 | keep | — | PRICE_BAND_AD or PROSPECTUS | the row key; never overwritten across events |
| 94–95 | `price_floor`, `price_cap` | 10 / 10 | ₹/share (keep) | A1 | `floor < cap`; equal `ipos.price_range_min/max` | an internal mismatch is a defect, not a source conflict |
| 96–97 | `shares_at_floor / _cap` | 6 / 6 | count (keep) | A7 | `shares_floor > shares_cap`; `shares × price ≈ fresh amount ±0.5%` | |
| 98–99 | `mcap_at_floor / _cap` | 4 / 4 | **→ Cr** | A8 | `mcap_floor < mcap_cap`; `= post-issue shares × price ±0.5%` | **stored in rupees today** while `financial_data.market_cap` is in crore |
| 100–101 | `pe_at_floor / _cap` | 3 / 3 | ratio (keep) | A9 | null with `pe_not_ascertainable_reason` when loss-making — never 0 | the reason column is 0% populated, so today "not ascertainable" is indistinguishable from "not extracted" |
| 102 | `ronw_weighted_3y` | 12 | % (keep) | A10 | 3 years present and weighted per the document's footnote | |
| 103–104 | `face_value_multiple_floor / _cap` | 8 / 8 | **C** | A4 | `= price ÷ face_value ±0.01` | computed, not extracted — check it against the printed value when the document prints one |
| 105–106 | `fresh_shares_at_floor / _cap` | 6 / 6 | count (keep) | A7 | `fresh + OFS = total` at the same price point | |
| 107 | `ofs_shares` | 7 | count (keep) | A7 | as 105 | 0 for a fresh-only issue |
| 108–109 | `total_shares_at_floor / _cap` | 5 / 6 | count (keep) | A7 | `= fresh + OFS` at that price point | |

### 1.7 The remaining document tables (fields 110–137)

| # | Table.field | rows | Cls | 1 | 2 | 3 | Unit | Doc § | Check | Verify / disagreement |
|---|---|---:|---|---|---|---|---|---|---|---|
| 110 | `promoters.name` | 27 | D | DOC | — | — | keep | D1 | non-empty; matches a name in the shareholding table | none |
| 111 | `promoters.waca` | 5 | D | DOC | — | — | ₹/share keep | D3 | `cap ÷ WACA` equals the printed multiple ±1%; a nil WACA (bonus) is null with reason `bonus_nil`, never 0 | none |
| 112 | `promoters.is_promoter_group` | 27 | D | DOC | — | — | keep | D1 | boolean from the table it was read in | none |
| 113 | `ipo_intermediaries.role` | 161 | D | DOC | BSE | — | keep | E1–E6 | one of the 7 enum roles | BSE payload for BRLM and registrar |
| 114 | `ipo_intermediaries.name` | 161 | D | DOC | BSE | CG | keep | E1–E6 | non-empty | BSE, CG. Must reconcile with `ipos.lead_managers` for the BRLM rows. |
| 115 | `ipo_risk_factors.seq` | 2130 | D | DOC | — | — | keep | F2 | consecutive from 1; unique per IPO | none |
| 116 | `ipo_risk_factors.heading` | 2130 | D | DOC | — | — | keep | F2 | ≥ 20 headings for a mainboard IPO; unique | none |
| 117–120 | `brlm_track_record.*` | 2 each | D | DOC | — | — | counts keep | E2 | `closed_below ≤ issues_3y`; `as_of_date ≤ RHP filing date` | none |
| 121 | `peer_companies.company_name` | 326 | D | DOC | CG | — | keep | C9 | non-empty | CG |
| 122 | `peer_companies.is_listed` | 326 | D | DOC | CG | — | keep | C9 | boolean | CG |
| 123 | `peer_companies.pe_ratio` | 307 | D | DOC | CG | — | ratio keep | C9 | > 0 or null; never 0 for a profitable peer | CG |
| 124–125 | `peer_companies.eps`, `diluted_eps` | 321 / 256 | D | DOC | CG | — | ₹ keep | C9 | `|diluted| ≤ |basic|` | CG |
| 126 | `peer_companies.ronw` | 321 | D | DOC | CG | — | % keep | C9 | −100..100 | CG |
| 127 | `peer_companies.nav` | 316 | D | DOC | CG | — | ₹ keep | C9 | > 0 | CG |
| 128 | `peer_companies.pbv_ratio` | 5 | D | DOC | CG | — | ratio keep | C9 | `= price ÷ NAV ±1%` | CG |
| 129–130 | `peer_companies.data_source`, `last_updated` | 326 | I | — | — | — | keep | — | pipeline | — |
| 131 | `anchor_investors.bid_date` | 2 | **T** | **NSE** | **BSE** | CG | keep | B1 | `< open_date` | the other exchange. **Named exception E-1 (§1.2.1)** |
| 132 | `anchor_investors.total_shares_offered` | 2 | D | DOC | — | — | count keep | — | `= Σ investor_list.shares ±0` | internal |
| 133 | `anchor_investors.total_amount_raised` | 2 | D | DOC | — | — | crore (keep) | — | `= Σ investor_list.amount ±0.5%`; `= shares × cap ±0.5%` | internal |
| 134 | `anchor_investors.anchor_investors_count` | 2 | D | DOC | — | — | keep | — | `= len(investor_list)` | internal |
| 135–136 | `anchor_investors.lock_in_*_date` | 2 each | **C** | — | — | — | keep | — | `= allotment_date + 29d / + 89d` (OD-360) | derived, not sourced — **reclassed out of E-1, F-22 (2026-09-08)**; the live scraper computes both from `bid_date` instead of `allotment_date` (`anchor-investors-scraper.ts:302`), ~1 week early — a production bug, tracked separately |
| 137 | `anchor_investors.investor_list` | 2 | D | DOC | — | — | amounts **→ Cr** | — | Σ `percent_of_issue` ≤ 100 | internal |

**F-185 (2026-09-26):** 0 of 4 real RHP/DRHP documents (A-One Steels RHP and DRHP, German Green RHP,
Green Asia RHP; PR #1161) print a Highest/Lowest peer summary line, so a document-level summary
cross-check never fires on real documents; peer figures are only ever read row-by-row from the peer
table (fields 121-130 above). **F-186:** document peer-table figures are never persisted anyway — the
extractor returns printed text (e.g. `'132.00'`), and `filing-persister.ts`'s `numOrNull` (~732-734)
accepts numbers only, so a document-sourced peer set saves `company_name`/`is_listed` alone and
Chittorgarh is the only source that actually writes fields 123-128 (#1165, open build item).
*2026-10-01 (#1165 fix, branch fix/1165-1166-document-peers):* printed peer figures are now parsed at one
place (`scraper/src/services/printed-number.ts`: commas incl. lakh grouping, brackets as negative, `%`/`x`
suffixes, placeholders as absent); an unparseable cell is stored null and reported with its printed text.
Measured on the German Green RHP fixture: 5 document peers persist with EPS, diluted EPS, RoNW and NAV.

**Peer list membership (OD-156, 2026-10-01).** A document peer list removes a stored document peer it no
longer names only when that row came from the same or an older document type; each document-written peer row
records its real document type. Chittorgarh-only and admin-added peers are never removed by a document list.
The rank order of §1.7 applies to list membership too: Chittorgarh (rank 2) may add a peer and fill an empty
figure of a document-written row, but never deletes, relabels or overwrites a document-written peer row or its
recorded document type (Tier A review of #1426, 2026-10-01).

**Source records of a deleted row (OD-157, 2026-10-01).** When a replacing source set deletes a child row, the
row's source records are kept, marked retired with the date and the replacing set; every reader skips retired
records.

### 1.8 `documents` — the filing register (15 live fields)

Class **I** throughout except `filing_date`. These describe our own handling of a PDF, and the pull
loop reads them rather than sourcing them.

| # | Field | rows | Cls | Written by | Check |
|---|---|---:|---|---|---|
| 138 | `type` | 256 | I | the classifier (`document-classifier.ts`) | one of the 15 enum types; a misclassification is what makes an old draft outrank a final ad, so this is a **Tier A** field |
| 139–140 | `title`, `url` | 256 | I | discovery | URL is absolute and on an allowed host |
| 141 | `file_size` | 93 | I | download | > 0; under the store cap |
| 142 | `uploaded_at` | 256 | I | download | UTC |
| 143 | `exchange` | 256 | I | discovery | NSE / BSE / BOTH |
| 144–146 | `media_type`, `sequence_number`, `is_active` | 256 | I | discovery | only one active row per (IPO, type) |
| 147–150 | `extraction_status`, `extracted_at`, `extraction_error`, `retry_count` | 256 / 62 / 18 / 256 | I | extraction | `retry_count` bounded by §3.4 |
| 151 | `sha256` | 115 | I | download | 64 hex; identity of the file for the re-read loop |
| 152 | `filing_date` | 24 | **D** | DOC cover, rank 2 BSE payload | `< open_date`; **this is the field the document-type healing rule depends on**, and it is populated on only 24 of 256 documents |

**`extraction_status` value set and attempt history (F-183, #676, #634; measured 2026-09-26).** The spec
named no value set for `extraction_status`; F-183 measured three different ones in the code and the
values actually written on staging. The one set is now `PENDING`, `IN_PROGRESS`, `COMPLETED`, `FAILED`,
`MANUAL_REVIEW`, `NOT_EXTRACTABLE` (`DOCUMENT_EXTRACTION_STATUSES` in `packages/shared/src/db/schema.ts`,
enforced by the column type and the CHECK `ck_documents_extraction_status`, and audited nightly by
`d_extraction_status_declared`). `extraction_error` holds the LAST attempt's cause only. Every failed attempt's
cause, with its attempt number and time, is kept in `document_extraction_attempts` (migration 0065), so a
document at the `retry_count` ceiling can show whether it failed the same way every time. Attempts made before
0065 were never recorded and are not reconstructed.

Attempt rows are kept for the life of the `documents` row (#1159 item 4): OD-32 deletes a document's bytes,
never its record, so the history of a document that never succeeded survives the PDF purge. Growth is bounded
by the `retry_count` ceiling, about ten rows per document per extractor version.

### 1.9 Live market data (fields 153–184)

| # | Table.field | rows | Cls | 1 | 2 | 3 | Unit | Check | Verify / disagreement |
|---|---|---:|---|---|---|---|---|---|---|
| 153 | `subscriptions.timestamp` | 27,489 | I | — | — | — | keep | UTC, monotonic per IPO | — |
| 154–157 | `subscriptions.qib / nii / retail / total_subscription` | 27,489 | **X** | NSE | BSE | CG | × keep | 0 ≤ x ≤ 5,000; `total ≈ Σ categories` weighted by shares offered ±2% | CG. Newest wins (`timeBased`). The document never prints these. |
| 158–160 | `employee`, `b_nii`, `s_nii` | 3,693 / 2,075 / 2,075 | **X** | NSE | BSE | — | × keep | `bNII + sNII ≈ nii` ±2% | — |
| 161–162 | `total_shares_bid`, `shares_offered` | 2,349 | **X** | NSE | BSE | — | count keep | `shares_offered` equals the document's `shares_at_cap` ±0.5% — **the one place the document verifies the exchange** | DOC. A disagreement here means the price band moved or our extraction is wrong. |
| 163 | `scope` | 126 | I | — | — | — | keep | BSE_ONLY / NSE_ONLY / CONSOLIDATED | — |
| 164–166 | `gmp_records.timestamp / gmp / source` | 8,369 | **W** | IG | CG | — | ₹/share keep | `|gmp| ≤ 3 × cap`; newest wins | the two grey-market sources against each other. No document, ever. **Job-owned (OD-100, #1022): the GMP job (§2.1) writes this table every 30 minutes; the field-plan walk never asks for it and `gmp_records.gmp` carries no manifest row or plan row at all.** **RETIRED (OD-172, 2026-12-06): SEBI PR 76/2026. Nothing writes or publishes this table; existing rows are kept, unread.** |
| 167 | `gmp_records.gmp_percentage` | 8,365 | **C** | — | — | — | % | `= gmp ÷ cap × 100 ±0.1` | recomputed, never taken from the site |
| 168 | `listing_performance.listing_price` | 237 | **M** | NSE | BSE | CG | ₹ keep | > 0; within ±90% of issue price or flagged | CG |
| 169 | `listing_performance.issue_price` | 237 | **C** | — | — | — | ₹ | `= ipos.price_range_max` at listing | internal mismatch is a defect |
| 170 | `listing_gain_percent` | 237 | **C** | — | — | — | % | `= (listing − issue) ÷ issue × 100 ±0.01` | recomputed |
| 171–172 | `current_price`, `current_gain_percent` | 237 | **M / C** | NSE | BSE | — | ₹ / % | price > 0; gain recomputed. **Headline = the served quote with the newer as-of, NSE on a tie (OD-247).** | CG |
| 173 | `last_updated` | 237 | I | — | — | — | keep | pipeline clock | — |
| 174–175 | `current_price_bse / _nse` | 177 / 136 | **M** | BSE / NSE | — | — | ₹ keep | the two differ by < 5% during market hours or one is stale | each other **Job-owned (OD-244, OD-246, 2026-12-18): written by the 15-minute post-listing price job with a per-exchange as-of, never by the walk or report 25.** |
| 176–178 | `symbol`, `company_name`, `listing_date` | 235 / 237 / 237 | **C** | — | — | — | keep | copies of `ipos.*`; must equal them | internal |
| 179 | `data_source` | 237 | I | — | — | — | keep | pipeline label | — |
| 180–184 | `ipo_demand_graph.timestamp / price_point / is_cut_off / cumulative_quantity / exchange` | 245 | **X** | NSE | BSE | — | keep | `price_point` inside the band or `is_cut_off`; quantity monotonic | the other exchange |

### 1.10 `registrars` — reference data (fields 185–194)

Class **D** for the identity fields, rank 1 DOC (§E3 prints the registrar's name, SEBI registration
number and address), rank 2 the registrar's own website (`REG`), rank 3 Chittorgarh. This is
per-registrar reference data, not per-IPO, so it is refreshed on the reference cadence (§2.6), not
in the per-IPO walk.

| # | Field | rows | Cls | 1 | 2 | 3 | Check |
|---|---|---:|---|---|---|---|---|
| 185–186 | `name`, `short_name` | 19 | D | DOC | REG | CG | non-empty; unique |
| 187–188 | `email`, `phone` | 15 | D | DOC | REG | — | contact form valid |
| 189 | `website` | 19 | D | REG | DOC | — | resolves over HTTPS |
| 190 | `allotment_check_url` | 14 | **I** | REG | — | — | resolves; **the only field here with a live health check** |
| 191 | `address` | 15 | D | DOC | REG | — | non-empty |
| 192 | `active` | 19 | **I** | ADMIN | — | — | boolean |
| 193–194 | `allotment_url_healthy`, `allotment_url_checked_at` | 19 / 14 | **I** | — | — | — | our own probe |

### 1.11 Exceptions by IPO type, gathered

Written once here rather than duplicated into every row.

| Type | Population today | Exceptions that apply |
|---|---:|---|
| **Mainboard IPO** | 99 | The base case. Full document set; both exchanges available as rank 2 and 3. |
| **SME on BSE** | 106 | `listing_exchanges = ["BSE"]`. **NSE cannot be rank 2 or 3 for any field** — there is no NSE payload. **Minimum application, corrected twice and now cited.** For issues opening **on or after 2025-07-01** (NSE and BSE circulars of 2025-06-18, implementing SEBI's March-2025 ICDR amendment) an individual must bid a **minimum of 2 lots with an application value ABOVE ₹2,00,000**; the "Retail Individual Investor" category is replaced by **"Individual Investor"**. Before that date the minimum was 1 lot at ₹1,00,000, and **167 SME rows on production predate the rule** (F-67), so the rule carries a specific effective DATE — not "the 2025 framework" — exactly as §5.3 requires.

The check is stated ONCE, here and in §1.2 row 4, and it is stated **per lot** so that it can actually fail:

    lot × cap ≥ ₹1,00,000                       (the per-lot invariant, both eras)
    lot_multiple × lot × cap > ₹2,00,000         (the application invariant, from 2025-07-01)

Clarified 2026-10-01 (supervisor, #721): §1.2 row 4 governs; cap, not floor. This block earlier read `lot × floor`, which contradicted §1.2 row 4 ("two-sided, against the CAP in both segments"); the write rule and the audit checks use the cap.

An earlier draft wrote it as `lot_multiple × lot × floor ≥ ₹1,00,000`, which with `lot_multiple = 2` reduces to `lot × floor ≥ ₹50,000` — **the weaker form this very paragraph identifies as F-66, re-adopted by accident.** A review caught it. Applying the mainboard check instead is what produced the Qualiance false alarm. Commonly FIXED_PRICE, so the `cap ≤ 1.2 × floor` check is skipped and floor = cap is expected. Designated exchange is always BSE. |
| **SME on NSE** | 61 | Mirror image: `listing_exchanges = ["NSE"]`, **BSE cannot be rank 2 or 3**. Same 2-lot rule. |
| **SME on both** | 5 | Unusual for SME. Treat as mainboard for ranking, but flag for review — this is more likely a data error than a genuine dual listing, and §4 gives it a check. |
| **Rights issue** | 8 | No DRHP, no price band advertisement, no anchor round, no lot size in the IPO sense. Rank 1 is the letter of offer; where no document type exists for it, rank 1 falls to BSE. Fields 93–109, 131–137 are `NOT_APPLICABLE`, not gaps. **Three facts a rights-issue reader needs most are not among the 240 fields at all (F-72): the RECORD DATE, the ENTITLEMENT RATIO (for example 3 for every 5 held) and the rights-entitlement trading window.** Named here as a gap this design surfaces rather than closes — the same treatment the NCD row gets — with the letter of offer as rank 1 and the exchange's rights-issue circular as rank 2 when they are added. **The bidding-window check does not apply**: §1.2 row 6's `close ≤ open + 10 working days` is SEBI ICDR Reg 46, a PUBLIC-issue rule; a rights issue is legitimately open 7–30 calendar days (F-71). |
| **OFS** | 19 | **MEASURED 2026-09-09 by `probes/ofs-rows.mjs`, and the answer is the exchange mechanism** (F-70). Of the 19 rows: **0 have a lot size, 0 have any document at all, 0 have a fresh issue, 0 have `ofs_issue` set, and exactly 1 of the 19 has a price band.** **The counts alone would NOT settle it**, and a review was right to say so: zero documents is partly our own coverage gap (`filing_date` is populated on 24 of 256 documents), and "no fresh issue" is equally true of a 100%-OFS public issue, which is common. What settles it is the **company names** — Coal India, BHEL, NHPC, NLC India, Hindustan Zinc, IRFC, IndiGrid and three public-sector banks, **every one already listed** when the row was created, which a public issue by definition is not. Two further tests belong in the build and are named here so they are not forgotten: the company has a **prior listing date or ISIN**, and an exchange OFS runs **T-day non-retail, T+1 retail**, so `close = open + 1`. That is SEBI's OFS-through-stock-exchange — a promoter of an already-LISTED company selling in a one- or two-day auction with a floor price — not the offer-for-sale COMPONENT of a public issue, which is what field 36 `ipo_details.ofs_issue` measures. **Two sentences this row used to carry are therefore false and are gone**: "`issue_size = ofs_issue`" (no row has `ofs_issue` at all) and the implication that a document ladder applies (no row has a document). The price band, lot size, anchor and allotment fields are `NOT_APPLICABLE` for this type, not gaps. **One row is an outlier and is not swept up with the rest**: HMA Agro Industries carries a price band but no lot size and no document, so it is reviewed individually rather than typed by the majority — 18 of 19 is a finding, not a rule. **DECIDED (OD-53, 2026-09-09): these 18 rows — already-listed public-sector names with no lot size and no document — are frozen as non-IPO listings with a notice, reusing the OD-8 withdrawn-page freeze mechanism (the page stays, it says what it is, and it points at the listed company), out of phase 1.** The pull walk spends no document budget on them; they leave the §4 denominators the same way a WITHDRAWN row does. HMA Agro Industries is reviewed individually rather than frozen with the majority, per the outlier note above. |
| **NCD** | 7 | Debt. Price band, EPS, PE, promoter holding and peer comparison are all `NOT_APPLICABLE`. Its own prospectus is rank 1 for coupon, tenor and rating — **none of which we currently store**, which is a gap this design surfaces rather than closes. |
| **INVITS / REITS** | 5 | `segment` is NULL for all 5 today. Unit-based, not share-based; lot size and face value do not apply in the same sense. Out of the pull model's first release — say so explicitly rather than letting them fail every check. |
| **BUYBACK / TENDER** | 17 | Corporate actions, not offerings. **Issue size is `NOT_APPLICABLE` for them, derived from `offering_type` and never stored (§2.7); a stored 0 is removed (OD-77).** They should arguably not be on an IPO site at all (the Mopshop / Sarda class). Field 24 `offering_type` is the guard; §4.6 gives it a check. |
| **FPO** | **0 today** | The brief asked for follow-on offers. **There are none on production.** The rule is written and not exercised: no draft prospectus stage, so rank 1 is the RHP or prospectus directly; everything else follows mainboard. Because no row exercises it, it carries a higher risk of being wrong than any other line in this table. |

### 1.11.1 Retired source: Moneycontrol (owner decision, 2026-09-09)

**Moneycontrol is retired as a source.** It holds no rank in this design.

**What it actually served**, corrected — I stated "nine fields" from one grep of one file, which was
wrong. Across `moneycontrol-scraper.ts` and `moneycontrol-orchestrator-v2.ts` it produces about
**fifteen core fields plus four subscription figures**: allotment date, close date, company name,
ISIN, issue size, listing date, listing exchange, lot size, offering type, open date, price band low
and high, segment, status, symbol, and the QIB/NII/retail/total subscription multiples.
(`field_sources` also carries `faceValue` and `registrar` rows from Moneycontrol that neither file
maps today — pre-refactor writes.)

**The conclusion is unchanged, and it is the reason to retire it: for every one of those fields, the
offer document plus NSE plus BSE — or the document plus Chittorgarh — already fill the top three.**
Moneycontrol is fourth-best at everything and reaches a rank nowhere. Its ~180 provenance rows exist
only because the **push** model let it win by arriving first, not because it was preferred.

**Retirement is not deletion, and the order matters:**

1. **Now, in this design:** zero ranks, and no capability entry. The pull loop never asks it.
2. **Next:** stop scheduling the scraper. This is where the saving is — one fewer source fetched
   every aggregator run.
3. **Not done:** the `MONEYCONTROL` value stays in the `scraper_source` enum, and the ~180 existing
   provenance rows stay exactly as they are. **Those rows are the historical truth of where a value
   came from** — rewriting them would be falsifying provenance. They will be superseded naturally as
   the pull loop re-sources those fields from the document.
4. **Kept, and separate:** `moneycontrol-rss.ts` reads an IPO **news** feed, not IPO data. It is a
   different thing that happens to share a domain name and is untouched by this decision.

**What we lose:** nothing this design ranks. **What to watch:** if a field ever falls through all
three ranks on an IPO where Moneycontrol used to supply it, that is an `EXHAUSTED` row (§2.6) and it
is visible — it is not silence.

### 1.12 Retired fields — never write these (owner decision, 2026-09-08)

The public API returns **19 fields that are `null` on all 327 production IPOs**, and the `ipos` table
carries **6 more columns not even declared in `schema.ts`** — orphaned, unreachable from Drizzle,
readable only by raw SQL. Twenty-five in total.

**They are not gaps. They are duplicates of data that is already flowing**, and the live homes are
full while the mirrors are empty:

| The empty API fields | Where the data actually lives | Volume there | Source |
|---|---|---:|---|
| `subscriptionRetail` · `subscriptionHni` · `subscriptionQib` · `subscriptionTotal` | `subscriptions` | **27,514 rows · 111 IPOs** | NSE → BSE |
| `gmpPrice` · `gmpPercentageHistorical` · `gmpUpdatedAtHistorical` — and the orphans `gmp`, `gmp_percentage`, `gmp_updated_at` | `gmp_records` | **8,400 rows · 90 IPOs** | InvestorGain → Chittorgarh |
| `listingPriceHistorical` · `listingDateHistorical` · `listingGainPercentage` · `listingGainAmount` · `currentPrice` · `currentGainPercentage` · `currentGainAmount` · `currentPriceUpdatedAt` | `listing_performance` | **242 rows · 242 IPOs** | NSE/BSE for prices; the gains are computed |
| `historicalDataSource` · `historicalDataScrapedAt` | `listing_performance.data_source` / `last_updated` | — | our own pipeline |
| orphans `price_band_low` · `price_band_high` | `ipos.price_range_min/max` | 300 IPOs | DOC → NSE → BSE |
| orphan `exchange` | `ipos.listing_exchanges` | 327 IPOs | NSE → BSE (E-1) |

So `ipos.subscription_total` is null on all 327 IPOs while `subscriptions` holds 27,514 rows. Same
data — one column empty, one table full.

**Why this matters to the pull model specifically.** These are a trap. The design introduces a
configuration file listing every field and its sources (§2.3.5). While a column exists *and* appears
in the API, someone eventually adds it to that config and starts writing to it **in parallel with the
child table the rest of the codebase reads** — the exact duplicate-write problem this design exists
to remove, reintroduced by a leftover.

**The owner's decision, 2026-09-08, in three steps:**

1. **Now, in this design: all 25 are marked `never write`.** No plan row, no rank, no config entry.
2. **Next release, as its own small change: the 19 stop appearing in the API response.** This is
   near-zero risk and not really a breaking change — **a field that is `null` on every IPO is already
   functionally absent to every consumer.** A reader gets `null` today and `undefined` afterwards;
   both are falsy and every consumer already handles the empty case, because that is all it has ever
   received. Only code testing for the *key's existence* rather than its value would notice, and the
   owner confirmed **nothing outside this repo reads this API**.
3. **Later, after phase 1: drop the columns**, behind a per-table consumer audit. That is the part
   that carries real risk — `listing_performance.current_price` is populated and shares a name with
   the dead `ipos.current_price`, so a name-based grep cannot tell them apart.

**Two exceptions held back deliberately: `rating` and `ratingRationale`.** These are not mirrors of
anything. They would be **IPODhan's own view of an IPO**, for which no external source exists or
should. `ipo_scores` holds 10 rows and `ipo_reviews` holds zero — **an unbuilt feature, not dead
weight.** They leave the API response with the other 17 (they are null either way, so nothing is
lost), but **the columns stay**, so the product decision remains open rather than being closed as a
side effect of tidying.

## 2. How we go and get it — the pull loop

**Scope: phase 1 only.** 19 IPOs, status OPEN or UPCOMING, all `offering_type = 'IPO'`, mainboard or
SME (measured 2026-09-08). No closed IPO is read or written. Closed IPOs follow afterwards, one at a
time, newest close date first — that is section 6, and none of it is specified here.

Every claim below about how the system behaves today carries the file and line it was read from.
Anything not cited is a proposal, not a fact. That rule exists because the first draft of this
section asserted seven things about our own code that were false, and an implementer who trusted
them would have built the wrong thing.

### 2.1 What runs, and when — the owner's cadence, decided 2026-09-09

**This supersedes D-13's timing for everything below.** D-13 (owner, 2026-09-03,
`docs/walks/2026-09-02-deepa-pipeline-walk.md`) moved discovery off "every wake" and onto four IST
slots; its code is `scraper/src/scheduler/due-step-cycle.ts:15`. On **2026-09-09** the owner replaced
that timing (OD-19):

> *"Offer document never on a clock. Live figures only during bidding. Subscription-related work can
> run every hour or even thirty minutes, but not the scraper that is fetching the IPO data. Three
> runs a day, midnight, eight in the morning, two in the afternoon. Add another cycle at ten o'clock
> at night that deals only with old IPOs, latest closed first, at most 10 old IPOs a day, do not
> repeat which are already done."*

D-13's *principle* survives — work runs on named occasions, not on a drumbeat. Its *slots* do not.

#### The scheduled work, in full

| Job | When (IST) | Lock it takes | What it touches | What it must never do |
|---|---|---|---|---|
| **Data job** | **00:00, 08:00, 14:00** | `heavy` | discovery; document download and extraction (unbounded per document except the 2-hour hung-process ceiling, OD-55); the per-field pull walk; verification reads | never re-read a document because time passed; never cap a document read by wall-clock time short of the hung-process ceiling |
| **Opening-day check** | about **09:45**, only on a day an IPO is due to open (OD-31) | `heavy`, skipped if held | the two exchange lists only: register a new or changed IPO so the live jobs can see it | never fetch, download or extract a filing; it writes identity, status and the open and close dates, nothing else (OD-87); a new row is created only from the NSE list, which states the segment, and an IPO on the BSE list only waits for the data job (OD-88); "a day an IPO is due to open" is read from the two fetched lists or the stored rows, so an IPO not yet stored is still caught |
| **Live-figures job** | **every 30 minutes, 10:00 to the 19:30 scan** (D297), only on a day when at least one IPO is OPEN | `live` | subscription and the demand graph (OD-28) | never touch a document, a field plan row, or any static field |
| **Final-subscription pass** (OD-176) | on a `live` wake **outside 10:00 to the 19:30 scan** (D297), for an IPO that closed today (after the 19:30 scan) or in the last two days, and for up to 30 days while the figure is not final or lacks share counts | `live` | `subscriptions` only: the consolidated NSE figure (BSE's own figure for a BSE-only IPO, and NSE for an NSE SME, per D54), once per IPO, at most one attempt per 55 minutes and 6 in all; final only when two readings taken after the close agree, the second on a later IST day | never touch a document, a field plan row or a static field; never read an IPO again once its final figure is stored |
| ~~**Grey-market premium**~~ **RETIRED (OD-172)** | ~~**every 30 minutes** on the same wake, whenever any IPO is UPCOMING or OPEN — evenings, weekends and holidays included (OD-28, F-41)~~ | ~~`live`~~ | ~~`gmp_records` only~~ | ~~never gated on bidding hours, and never touches a document or a static field~~ |
| **Post-listing price** | **every 15 minutes during exchange market hours, for 90 days after listing**, then it stops (OD-29) | `live` | `ipos.current_price` and its as-of stamp, from the free NSE and BSE public quote endpoints | never a broker feed, and never touches a document or a static field |
| **Closed-IPO job** | **22:00** | `heavy` | at most **10** IPOs a night, status LISTED or CLOSED, close date before today, ordered by close date **descending**, each marked done so it is never picked twice | never start while the heavy lock is held |

**Measured 2026-09-23 on staging (open for owner decision):** **F-142** — after item 7 slice S2 (#935) the 22:15 IST non-slot data wake skipped discovery and the document cycle, but the website list scrapers (`--source=all`) still ran: "Chittorgarh listing report fetched" 12 times and 8 new IPOs created. This row's "three runs a day" is therefore not yet what staging does; slice S2b fixes it. **F-143** — `gmp_records` has no write-time column (its `timestamp` is the source's own as-of time), so the grey-market row's writes cannot be counted by when they happened. **F-151 (2026-09-24, staging):** the 00:00 slot stayed "incomplete" for 16 wakes and never closed, because the document retry timer (30/60 minutes, document-state-machine.ts:465-477) makes the same open documents due on every wake and the 60-second discovery budget runs out each time — the timed retry this section already removes; F-152 records the same breach in the field walk; the data job therefore ran every 30 minutes all night instead of once per slot (#943).

**F-199 (#620, 2026-09-27):** the mechanism behind the 60-second discovery budget draining is now identified — the SEBI listing page is company-independent but was re-fetched per IPO and per document type (~8 SEBI requests per IPO, 176 of 200 network calls on one cycle, 0 documents found); fixed by per-cycle reuse (66 requests for 59 IPOs), PR #1276. See also F-198 (a SEBI zero-result search page answers HTTP 200 like a real page).

Six pieces of scheduled work, and one rule that binds all of them: **no job ever kills a running
cycle.**

*(The owner's words of 2026-09-09 morning define three jobs and the no-kill rule; the opening-day
check, the grey-market split and the post-listing price window were decided that afternoon as OD-31,
OD-28 and OD-29. They are listed as separate rows because they have separate schedules and separate
locks, not because anyone renamed a rule into a job.)*

#### The two locks (OD-27)

The owner's rule: *"The live figures job should have its own lock. The data job and the ten o'clock
job can share the heavy one. The data job must never block the live figures."*

| Lock | Held by | TTL | What happens when it is held |
|---|---|---|---|
| `heavy` | the data job, the opening-day check, the closed-IPO job | 2 h + slack (derived below, OD-55) | the arriving job **skips this occurrence and logs the skip with the holder's start time**; it never kills, never queues, never waits |
| `live` | the live-figures job, the grey-market fetch, the post-listing price fetch | 4 min | the arriving wake skips; these are single HTTP reads, so a held lock means the previous one is stuck and that is what the skip line reports |

Two locks, not one, for a measured reason: a data job may legitimately run for up to the 2-hour
hung-process ceiling reading a single large document (OD-55), and on a closing day the subscription
figure must keep moving through all of it. Under one lock a 14:00 data job could blank the
most-watched number on the site for hours. Check **D17** fails the design if the live-figures job is ever
described as taking, waiting on, or being skipped by the heavy lock.

#### One download, one read (OD-33)

The owner's rule: *"Once a scraper scrapes an IPO document it should not rescrape the same document
again. Only a new document for an existing IPO is scraped."* Written as four rules with a test each:

| Rule | Test | Where it stands today |
|---|---|---|
| The same bytes are never downloaded twice: identity is the sha256 of the content, not the URL | a second discovery of the same PDF at a different URL produces zero downloads | already true — `document-state-machine.ts:670` compares the hash before storing |
| A COMPLETED document is never extracted a second time | re-running a cycle over an IPO whose filings are all COMPLETED spawns no extractor | partly true; the exception below is the only one allowed |
| The one allowed re-extraction is an extractor-version change, and only for the fields that failed | a bumped `extractorVersion` re-runs only rows whose field set is incomplete | `extractorVersion` exists (`document-state-machine.ts:295`); the field-level condition is build item 8. Until item 8, the limit is per document TYPE: `EXTRACTOR_VERSION_CHANGES` (`filing-auto-persist.ts`) records which types each version changed, and each type's re-read floor is derived from it, so a bump that does not name a type does not re-read it (#1247; guard test `extractor-version-floors.test.ts`) |
| The timed backoff retry is removed | no code path schedules a document fetch by elapsed time | **not true today** — the 15-minute backoff doubling to 6 hours over 10 attempts still exists and is deleted by OD-21 and this rule |

Measured 2026-09-24 (F-157): what that timer cost. 448 staging document rows in BLOCKED_ALL had been attempted 26,534 times, and their logs are mostly sources that ANSWERED without the document (no link, not on board, no symbol, 404), not outages.

Re-measured 2026-09-26 (F-176): 460 BLOCKED_ALL rows remain on 103 real IPOs, 339 blocked over 7 days, including RHP on 20 and DRHP on 19 live IPOs.

Every later re-read (a website disagreement, a fixed extractor) works from the **stored text**, never
from a fresh download — which is what makes OD-32's seven-day PDF window safe.

**A pair refused together (OD-155, 2026-10-01).** When the W-45 cross-document check refuses a price band
advertisement and an RHP together, new bytes on either document re-admit both documents of that pair for one
read. This is an arrival event, like (a) below.

**A document is read once, on arrival**, and again only when (a) a newer document *type* arrives for
that IPO, (b) the extractor version changes, or (c) the re-read loop of §3 asks for it. There is no
interval, no backoff timer and no nightly re-extraction of a document that has not changed. This is
the whole of *"offer document never on a clock"*, and check **D12** fails the design if any section
puts a document read back on an interval.

**Verification reads go to the exchanges first — NSE, then BSE — and only then to websites** (owner,
2026-09-09). §2.5 orders the verification sources on that rule.

#### The opening-day check, and why 09:45 is a measured number (OD-31)

The 08:00 data job can run before either exchange has published the day's opening list, and the next
data job is at 14:00 — so an IPO that opens at 10:00 could be invisible on the site for the first
four hours of its own bidding window. The fix is a **discovery-only** check: fetch the two exchange
lists, register anything new or changed, and stop. It downloads nothing and extracts nothing, which
is why it is safe to run on a clock without violating *"offer document never on a clock"*.

The time is not a guess, and its provenance is stated rather than assumed. Probe
`probes/exchange-list-change-time.mjs` records, on days an IPO is due to open, the wall-clock time
at which each exchange's list first shows the new row; the check is placed **15 minutes after the
later of the two**. **Run today (2026-09-09) via its `--from-fixtures` method** — no IPO was due to
open today, so the probe could not poll live — it read the saved NSE/BSE payloads already on disk
and reported, correctly, `insufficient`: a single dated snapshot carries the date it was fetched,
not the minute the exchange first published the row, and appearance time cannot be recovered from
it. **09:45 therefore remains PROVISIONAL**, exactly as it was before this round, until three real
opening-day observations exist (`--watch`, run on a day an IPO opens). Its output is
`probes/exchange-list-change-time.out.json`, and the number in the table above is read from it.

#### Post-listing prices: 15 minutes, 90 days, and no broker feed (OD-29)

After listing, the page's most-asked question stops being "what is the GMP" and becomes "where is it
trading". The owner's decision: *"yes I accept 15-minute delayed prices from the exchanges' public
endpoints, with the 90-day windows."*

- **Source:** the same free public NSE and BSE quote endpoints the scrapers already reach — no new
  vendor, no key, no cost (§7.4 counts the calls).
  **Measured 2026-09-24 (F-150):** BSE `getScripHeaderData` answers without cookies (Hero Motors 544936:
  98.51). NSE `quote-equity` answers 403 even with a session; NSE `GetQuoteApi` (`getSymbolData`) answers
  with the same session, but only for the stock's real trading series — `EQ` for mainboard, and `SM` or
  `ST` for SME depending on the stock (IC Electricals `SM` 134.5, VINOD `ST` 72.85); a wrong series is a
  404, which is therefore not by itself evidence of delisting.
  **Measured 2026-09-24 (F-155):** no `ipos` row stores a BSE scrip code (0 of 387 on staging), so the BSE
  call needs one first: BSE `ListofScripData` (one call, 5,047 active equity scrips) maps `ISIN_NUMBER` to
  `SCRIP_CD` (CSM Technologies INE0ZK601013 -> 544806, 103.62). Both BSE calls refuse a bare User-Agent.
  **Measured 2026-09-24 (F-162):** 8 of the 129 LISTED rows inside the 90-day window store an ISIN, so
  BSE can be asked for few of them (the ISIN gap belongs to the pull walk, item 6: F-160); NSE
  `getSymbolData` itself returns the ISIN; BSE's `segment=Equity` list includes the SME groups M and MT; a
  refusal can arrive as an HTTP 200 HTML page. Under §2.3.3.3's "three consecutive no-such-symbol
  answers", an unknown answer is not a no-such-symbol answer: a run where BSE cannot be asked (no ISIN) or
  either exchange gave an outage page does not count.
- **Window:** every 15 minutes during exchange market hours, for 90 days after the listing date;
  after that the job stops for that IPO and the page keeps the last value it had.
- **Label:** the page shows the price **with the timestamp it was read at, marked "delayed"**. A
  price with no as-of stamp is the defect this rule exists to prevent.
- **What is refused, and why:** a broker feed (Zerodha Kite, Angel One SmartAPI, Upstox) is licensed
  for the account holder's own use. No broker feed reaches the public site.
- **DECIDED (OD-54, 2026-09-09) — and the caveat stays recorded, because it is a legal question, not
  an engineering one.** A review pointed out that the licence trigger is **redistribution**, not
  where the number came from: NSE's Data Sharing and Usage Policy says a subscriber "shall not be
  permitted to redistribute any Market Data, except as agreed in the Relevant Agreement", and
  nseindia.com's terms of use prohibit automated extraction and redistribution. **Free to fetch is
  not free to republish.** An earlier draft asserted the free endpoints were fine; that assertion was
  withdrawn and recorded as O-15. The owner's words: *"yes I accept 15-minute delayed prices from
  the exchanges' public endpoints, with the 90-day windows"* — accepting the licensing caveat
  knowingly, as a Zerodha Authorised Person. The design proceeds on the 15-minute-delayed, labelled
  and dated price on that basis, not on an open fork.

#### Why these numbers, and what they cost

Two or three mainboard IPOs open in a typical week; the static facts about an issue change on the
day a document is filed, not every half hour. Three data passes a day is roughly ten times more
often than the underlying data actually moves. What genuinely moves within a day is the
subscription book, the demand graph and the grey-market premium — and those are the live-figures
job, which is a handful of HTTP calls and touches nothing static. The exchanges publish the closing
day's final subscription after 17:00, and NSE still changes its figure after 18:30, which is why the live window runs to the 19:30 scan
(D297) rather than 17:00.

The cost of the change is latency on a document filed at, say, 09:00: it is picked up at 14:00
rather than within the hour. That is accepted deliberately — the alternative, which is what runs
today, is a scraper that treats elapsed time as a reason to re-open a document it has already read,
and gets killed mid-extraction for its trouble.

#### The force-kill goes, and the per-document budget goes with it (OD-55, owner 2026-09-11 — supersedes the OD-19 timing this subsection used to carry)

Today the scraper is started `--no-autorestart --cron-restart="*/30 * * * *"`
(`scripts/deploy-linux.sh:237` computes that default). A cycle still running on the half hour is
**killed**, and because extraction is a blocking `spawnSync` the signal handler that releases locks
cannot run — so `FILING_EXTRACTION_LOCK_TTL_MS` (`filing-auto-persist.ts:530`, 45 minutes) is held to
expiry and the next wakes lose their extraction slot. That force-kill is what made a 10-minute
extraction timeout necessary in the first place, and it is also what an intermediate draft of this
design (OD-19) proposed to raise to 30 minutes rather than remove.

**The owner rejected the timed cap outright, not just its size:** *"Accuracy is more important than
completing everything fast. There's no need to hurry. Let the scraper take whatever time it needs to
scrape each of the documents of each of the IPOs and get everything right. Do not create any new
scraping loop; update the existing scraper so that in the first round itself it reads the document
carefully and gets all the details. Who set up that ten-minute limit? I never approved that."* A
prospectus whose financial statements are drawn pages (ESDS: about 60 of 555 pages needing OCR at
roughly 46 seconds a page, 50 minutes total) has to be read completely, in the first pass, not
partially and re-queued.

**What OD-55 changes, concretely:**

- **`EXTRACT_TIMEOUT_MS` (`filing-auto-persist.ts:166`) is removed, not raised.** There is no
  10-minute, no 30-minute, and no other typed per-document extraction budget. A document job reads a
  filing for as long as reading it correctly takes.
- **A 2-hour hung-process ceiling remains — a crash guard, not a budget.** It exists to catch a
  genuinely stuck process (a hung PDF library, a corrupt file that never returns), not to cap a slow
  but progressing OCR pass. When it trips, the extractor does not fail the whole document silently:
  it records **every page it had not yet read, by page number, with the reason it stopped** (timeout
  vs. crash vs. malformed page) — never a bare "N pages unread" count, per `signal-ownership.md` R1.
  Those recorded pages are exactly what the seven-day PDF retention (OD-32, §0.5.1) exists to let a
  later pass retry. Concretely, the 2-hour ceiling is implemented as the extractor spawn's own
  timeout, with the per-page skip records written by the extractor process itself on termination —
  not by a wrapper polling it from outside. The `heavy` lock's TTL is that 2-hour ceiling plus slack,
  never a value derived from spawn count × a per-document timeout, because the document job reads one
  document at a time and the timed-spawn-count arithmetic that produced 10/30/90-minute figures no
  longer has a per-document timeout to multiply.
- **The document job has its own lock and never delays the live-figure job.** This restates, for
  extraction specifically, what OD-27 already established for the job table as a whole (§2.1's two
  locks, above): `heavy` (document work) and `live` (subscription, demand graph, GMP, post-listing
  price) are separate locks, and a document job running long — now potentially far longer than 50
  minutes, since there is no wake budget capping it — still never blocks or delays a live-figures
  wake, because the live-figures job never waits on `heavy`.
- **OCR runs single-threaded, at low process priority** (`nice`/equivalent), so a long OCR pass on a
  2-vCPU box shares the machine with the web app and the notifier rather than starving them — the
  owner asked for accuracy without hurry, not for accuracy at the cost of the site going slow while a
  document is read.
- **The document job stays outside market hours by default.** It is not scheduled to compete with the
  live-figures job's window (10:00 to the 19:30 scan, D297); the three data-job slots (00:00, 08:00, 14:00) remain as the
  normal occasions it runs, unbounded once started.
- **No deferred or second OCR queue is built.** A document is read to completion in its own job, once;
  the only retry path is the existing re-read loop (§3) working from stored text, not a separate
  backlog worker for slow OCR.

**What this removes from the earlier (OD-19) derivation.** The three-constant coupling that used to
live here — `EXTRACT_TIMEOUT_MS` (`filing-auto-persist.ts:166`) → wake budget
`DOCUMENT_CYCLE_WAKE_BUDGET_MS` (`document-cycle.ts:182`) → `FILING_EXTRACTION_LOCK_TTL_MS`
(`filing-auto-persist.ts:530`) → `maxAnchorSpawnsWithinLockTtl` (`filing-auto-persist.ts:541`) —
existed only because extraction had a typed timeout that had to fit inside a typed wake budget that
had to fit inside a typed lock TTL, and `CYCLE_LOCK_TTL_MS` (`scraper/src/index.ts:179`) derived from
that same wake budget. With the per-document timeout removed, that whole chain of derived numbers no
longer applies to document extraction: the `heavy` lock's TTL is sized to the 2-hour hung-process
ceiling plus slack, not to a spawn-count-times-timeout product, and `DEFAULT_MAX_SPAWNS_PER_CYCLE`
(`filing-auto-persist.ts:500`) stops being budget-bound because there is no per-document budget left
for it to be bound against. The never-start-without-full-budget invariant is restated below against
the 2-hour ceiling, not against a wake budget.

**The invariant, restated against the hung-process ceiling.** The design still needs one rule so a
long-running extraction cannot silently hold the `heavy` lock past what the ceiling promises:

> **A filing extraction is never started unless the hung-process ceiling (2 h) has not already been
> consumed by a prior attempt on the same document in the current lock hold; the ceiling bounds one
> document's read, not the job's total wall-clock time.**

The lock TTL for the `heavy` lock derives from the 2-hour ceiling plus `LOCK_SLACK_MS`, not from
`spawns × timeout`, because spawn count no longer multiplies a fixed per-document timeout.

The practical effect on throughput: a data job now reads every document it opens to completion, in
the first pass, however long that legitimately takes — the owner's explicit trade: slower per-cycle
throughput, zero partial reads. What this design tracks instead of a timeout-driven throughput number
is **completed extractions vs. hung-process trips**, which §4 makes a named check.

#### 2.1.1 One correction to how D-13 was built: grey-market premium is gated with subscription, and should not be

D-13 said *"live numbers"*. The implementation put **subscription, demand graph and GMP behind one
market-hours gate** (`scraper/src/index.ts:343` runs `live:GMP` only inside
`isMarketHoursIST`). Those three do not have the same shape:

- **Subscription and the demand graph only exist during bidding hours.** Gating them is correct.
- **The grey market is an informal market that is most active in the evening**, and it trades at
  weekends. Gating it to 10:00–17:00 weekdays freezes the number exactly when readers look at it.

**Measured on production, 2026-09-08 22:03 IST:**

| | Before the scheduler (pre-04 Sep) | After |
|---|---:|---:|
| GMP fetches on a Saturday or Sunday | 2,045 | **0** |

and the newest `gmp_records` row was **16:02 IST while it was 22:03** — six hours stale, and it stays
that way until 10:00 the next morning. `timestamp` is our own fetch clock, not the source's
(the InvestorGain orchestrator, deleted by OD-172, set `timestamp: new Date()`), so this was our gap, not
InvestorGain's. Over a Friday-to-Monday weekend the published figure reaches **about 65 hours old**.

**APPROVED by the owner, 2026-09-08.** Split the live step. Subscription and demand graph stay
inside the market-hours gate. **GMP runs on every wake while an IPO is UPCOMING or OPEN, including
evenings, weekends and holidays.** It is one HTTP request against one page and it is the single
most-read number on an IPO page outside market hours.

This is a change to D-13's *implementation*, not to D-13. Finding **F-41**, approved.

#### 2.1.2 The overnight hole under D-13, and why F-42's evening slot is not built

Under D-13's four slots, discovery had a **15-hour hole overnight** (17:30 to 08:30). Price band
advertisements are commonly filed in the evening for an issue that opens the next morning; if that is
the real pattern, the site showed no price band for the whole evening before an issue opened — the
window in which people actually research it.

**This was a hypothesis, not a measured fact, and it cannot be measured from our own data**:
discovery only ran at those four slots, so our record of when a document "appeared" is a record of
when we looked. A fifth slot around 21:00 IST was proposed to close it, and **APPROVED by the owner on
2026-09-08** (finding **F-42**).

**Superseded the next day by OD-19 (owner, 2026-09-09)**, which replaced D-13's slots outright with
three data-job runs at **00:00, 08:00 and 14:00 IST** (the job table above). OD-19 names three runs and
no evening data run, so the F-42 slot is not built. The hole it targeted is now 14:00 to 00:00 (10
hours) rather than 17:30 to 08:30 (15 hours), and the 00:00 run reads an evening filing before the
08:00 run on the day an issue opens. This paragraph records that supersession; it is a wording fix to
match OD-19, not a new decision.

#### 2.1.3 A contradiction with an existing approved spec, surfaced rather than buried

`docs/specs/per-ipo-due-step-pipeline.md` §6 (source tiers S-03/S-04, decided 2026-09-03) says tier-1a
filings are the truth for *"every static field (terms, **timeline**, financials, promoters,
intermediaries, objects, risks)"*, and that a tier-1b exchange value must never override a filing
value.

**Exception E-1 in this design does the opposite for the bidding timetable** — it puts NSE and BSE
above the document for open, close, allotment and listing dates, because a printed advertisement is
never reissued when a window is extended (W-117).

Both have a real reason. They cannot both stand. The design's position is that E-1 is the narrower
and later rule and should win **for the twelve timetable fields only**, leaving §6 intact everywhere
else — but that is a change to an approved spec and it is the owner's to confirm. Until then §6 and
E-1 disagree in writing, and no implementer should be asked to guess which one governs.

### 2.2 The process this has to survive, which the first draft ignored

The scraper is **one pm2 process, not a cluster**, started
`--no-autorestart --cron-restart="*/30 * * * *"` (`scripts/deploy-linux.sh:681-682`). Three facts
follow, and together they set the shape of everything below:

1. **`cron-restart` on a running process is a restart, not a skip.** A walk still running at the
   thirty-minute boundary is killed.
2. **The worst-case extraction pass is 30 minutes** — `DEFAULT_MAX_SPAWNS_PER_CYCLE = 3`
   (`filing-auto-persist.ts:500`) × `EXTRACT_TIMEOUT_MS = 10 min` (`filing-auto-persist.ts:166`) —
   against a 30-minute cron. So being killed mid-walk is not an edge case. **It is the normal
   operating state.**
3. **Extraction is `spawnSync`** (`filing-auto-persist.ts:170`), which blocks the event loop, so the
   signal handler that releases locks (`document-cycle.ts:84-128`) cannot run during it. The process
   is killed outright and `FILING_EXTRACTION_LOCK_KEY` stays held for its full 45-minute TTL
   (`filing-auto-persist.ts:500-551`) — costing the next two wakes their extraction slot.

**Therefore the walk commits one field at a time and is resumable from any point.** No multi-IPO
batch held in memory and flushed at the end; no four-pass sequence that only makes sense if it
completes. Each field's outcome is written before the next field is attempted. A kill loses at most
the field in flight.

This replaces the first draft's four sequential passes per IPO, which were exactly the wrong shape
for a process on a thirty-minute drumbeat.

**And the drumbeat itself is going (OD-19, §2.1).** The `cron_restart` force-kill is removed and each
job skips its turn rather than killing the cycle in progress, so fact 1 above stops being true the
day item 7 ships. The one-field-at-a-time rule survives that change anyway, for a different reason: a
2-vCPU box can still lose a process to an OOM kill, a deploy or a crash mid-extraction, and a walk
that is only resumable when it was allowed to finish is not resumable. What the removal buys is that
being interrupted stops being the **normal** case and becomes the exceptional one.


#### 2.2.1 What arrives is not always a clean PDF (OD-36, OD-37)

A filing link on an exchange page is not a promise. Five things that really happen to these
documents were unwritten until now, and each is a rule with one real fixture behind it.

**Document handling (OD-36).**

| Rule | What it means in the loop | The fixture that proves the case is real |
|---|---|---|
| **Multi-part filings are extracted per part** | a filing published as Volume I / Volume II (or an NSE `.zip` holding several PDFs) is extracted part by part, and the **part number is written into provenance** beside the page number, so a field's citation reads "part 2, page 118" and can be checked | `probes/fixtures/` — the Skyways NSE archive is a 23 MB zip (`document-discovery-runner.ts:200` records the case that set the download budget) |
| **Image-only pages go to OCR, marked** | **already built.** `scraper/scripts/ocr_pages.py` exists and `extract_filing.py`'s `run()` already takes an `ocr_confidence` map keyed by page (`scraper/scripts/extract_filing.py:2590`). What this design ADDS is one rule on top of it: a field whose only source is an OCR page never wins a disagreement against a text page. **Built (OD-97, F-167):** each value carries its mark (`TEXT` / `OCR` / `MIXED`) in `document_field_receipts.source_text` and in provenance; an OCR-only value is not written over a stored value that a text-page read of a same-or-better-ranked document of the same IPO produced; values from before the mark are unknown and the rule leaves them alone | the OCR path is exercised today; the fixture is captured by `probes/extract-real-pdf.mjs` on a real filing |
| **A password-protected PDF gets one blank attempt** | try the empty password once, and on failure stop: the document is marked `unreadable` **with the cause recorded**, and nothing retries it on a clock | a real encrypted filing, captured as a fixture with its error string |
| **Content is sniffed before it is stored** | **already built, and better than this design first claimed.** `verifyDownload` (`scraper/src/services/document-download-verifier.ts:274`) refuses an HTML body, refuses an unacceptable content-type, unwraps a zip to its PDF member, and requires the `%PDF` magic bytes (`document-download-verifier.ts:331`) — with a size floor re-applied after unzipping, because a 60 KB zip can unpack to a 2 KB stub. Nothing is added here | the first draft of this section said "nothing asserts the body actually is a PDF". That was false, and the build card for item 22 caught it |
| **The exchange's own document id is stored beside the URL** | NSE and BSE both carry a stable identifier for a filing; storing it means a moved or re-hosted link is still recognisably the same document | `documents` gains the column; the discovery runner already knows the id at parse time |

*Measured shape of the multi-part case (F-154, 2026-09-24): all 41 distinct NSE offer-document zips on staging hold two or more PDFs, none a Volume I/II split; they bundle the offer document with a GID and, in 5 of 41, a corrigendum or price-band notice, which the one-member unwrap drops (4 of those 5 IPOs have no corrigendum document at all). Extracting per part therefore means each member becomes its own typed document, its zip position in `part_number`, so OD-30 precedence applies to the corrigendum.*

*A member is typed by its own name; an ABRIDGED prospectus (NSE ships one in `FORMS_<SYM>.zip` with the application forms) is never typed as the Prospectus, the same rule the SEBI rung applies (F-159, measured 2026-09-24).*

*Fixture status for the blank-password rule (F-153, 2026-09-24): the one real encrypted filing found locally, a BSE anchor allocation report, carries an owner password only and opens on the blank attempt in both pdfplumber and pypdfium2, so the extractor needs no new dependency; a real filing whose blank attempt FAILS has not been captured yet.*

**Download limits (OD-37).** These bound a request whose URL came off a page we do not control.
More of this is already built than the first draft of this section believed — the build card for
item 22 read the code and corrected four claims here. What survives is stated as what is MISSING,
which is the only useful form for an implementer.

| Limit | Value | Where it stands today |
|---|---|---|
| **Host allow-list** | NSE, BSE (`bseindia.com` and `bsesme.com`, the site of BSE's SME platform, where SME draft offer documents are filed), SEBI, **the registrars in the `registrars` table**, and the issuer's own host as printed in its filing | mostly built: `TRUSTED_DOCUMENT_HOSTS` (`company-host-source.ts:336`) with exact-or-DNS-suffix matching (`company-host-source.ts:375`) and the company-rung rule (`company-host-source.ts:395`). **New:** the registrar hosts, which are data rather than a constant |
| **Private and loopback addresses refused** | any **resolved** address in a private, loopback, link-local or unique-local range is refused before the request is made | **partly built, and the gap is precise.** `PRIVATE_HOST_PATTERNS` (`scraper/src/services/company-host-source.ts:225`) already refuses private-looking HOSTNAMES on one rung. It matches the string, not the address, so a public name that resolves to `127.0.0.1` still passes — the DNS-rebinding case. The new part is resolving first, then judging the address |
| **A size ceiling, enforced while the body streams** | the response is abandoned **the moment it passes the cap**, not after it has been read | **half built, and the half that is missing is the one that matters.** A cap already exists — `MAX_DOCUMENT_BYTES = 150 MB` (`document-download-verifier.ts:34`), checked at `document-download-verifier.ts:300`. But it is checked AFTER `defaultFetcher` has buffered the whole body with `await res.arrayBuffer()` (`document-discovery-runner.ts:619`), so a 2 GB response is fully held in memory on an 8 GB box and only then refused as `too_large`. The design's rule is that the ceiling is enforced DURING the read. Whether the number stays 150 MB or drops to 100 MB is a configuration value (§7.6); measurement says either is generous — the mean stored document is 7.4 MB and the largest type averages 11 MB (`probes/document-store-size.out.json`) |
| **Two-minute timeout** | one request, 120 seconds | **already true** — `DOWNLOAD_TIMEOUT_MS = 120_000` (`document-discovery-runner.ts:206`), split from the 20-second API budget after a 25 MB RHP timed out at exactly 20,018 ms |
| **Every refusal is logged with URL, host and reason** | the refusal joins the per-cycle failure reading as an identity, not a count | **new**, and it is the half that matters: a limit that refuses silently is indistinguishable from a source that has no document (`.claude/rules/signal-ownership.md`, R1) |

One test per rule, and the tests live with the download path rather than with the extractor —
these are network rules, and they have to fail closed when the network misbehaves, not when a PDF
parser does.

### 2.3 Where the loop records what it asked

The loop needs somewhere to record *what was asked and what came back*, because `field_sources`
records only successful writes — a field never attempted and a field attempted and failed look
identical in it, both absent.

One new table, `ipo_field_plan`, one row per (IPO, table, field):

| Column | Purpose |
|---|---|
| `ipo_id`, `table_name`, `field_name` | the key |
| `rank1_source`, `rank2_source`, `rank3_source` | resolved for this IPO's type, so an SME-on-BSE IPO never lists NSE |
| `state` | `PENDING` · `SUPPLIED` · `NOT_PRINTED` · `NOT_AVAILABLE_YET` · `CHECK_FAILED` · `EXHAUSTED` |
| `chosen_source`, `chosen_rank`, `chosen_document_id`, `chosen_document_type`, `chosen_sha256`, `chosen_page` | what won, and **on what evidence** — this is what makes §2.5 work |
| `attempts`, `last_attempt_at`, `next_due_at` | per-field backoff |
| `claimed_at`, `claim_token` | so a killed walk's in-flight row is reclaimable, mirroring `isStaleInProgress` (`document-state-machine.ts:730`) |
| `verify_due_at`, `verify_state`, `verify_source`, `verify_value`, `disagreement_count` | §3's state, scheduled rather than accidental |
| `manifest_version` | so the plan is reconciled when the manifest changes, never regenerated per cycle |

**The plan row is written from the *result* of the write, never in parallel with it.**
`consolidatedUpsertIPO` returns `skipped: true, skipReason: 'LOCK_NOT_ACQUIRED'`
(`data-consolidation-orchestrator.ts:137-139`) when it cannot take its per-slug lock — silently. A
plan row marked `SUPPLIED` against a write that was dropped is a false-clean state that every check
downstream would read as success. So: a skipped return leaves the row `PENDING` with `attempts`
untouched.

**Structural refusals are recorded, not re-queued (OD-99).** The PENDING re-queue above is for a
TRANSIENT drop only (a lost lock, an error mid-write). When the writer refuses for a structural
reason it will give on every ask (`MISSING_ROW_KEY`, `CHILD_TABLE_CONSOLIDATION_DISABLED`,
`CONSOLIDATION_DISABLED`), re-queuing loops the row forever: it is claimed first on every wake and no
state names the cause (staging 2026-09-25: 26 `gmp_records.gmp` rows). Such a refusal settles the
row `CHECK_FAILED`, reason code `COVERAGE_GAP`, gap code `WRITER_CANNOT_ACCEPT`, the skip reason in
`cause`, and it is not charged as an attempt (#923). It is asked again only when its gap key
changes; that key carries the writer's capability for the table, so a writer fix reopens it (OD-78,
#884).

### 2.3.1 Every non-document fetch must prove the page is this IPO

**The mechanism, observed 2026-09-08.** A Chittorgarh IPO URL is
`/ipo/<slug>-ipo/<number>/`. **Only the number identifies the page; the slug is ignored.** Asking
for `/ipo/prasol-chemicals-ipo/1234/` returns HTTP 200 and the *Empyrean Cashews* page — a real,
well-formed page for a different company, with no redirect and no error.

**This is not a live defect today, and the design should not pretend otherwise.** The scraper does
not construct these URLs; it reads the href from a link on the listing page
(`scraper/src/scrapers/chittorgarh-scraper.ts:72-77`) and stores it as `ipos.verifier_url`. Six
stored URLs were fetched and checked on 2026-09-08 — Prasol, Glass Wall Systems, Pranav
Constructions, Kanohar Electricals, Veegaland, Manipal Payment — and every one served the right
company.

**It matters for the pull model for two reasons that are specific to this design.**

1. **A wrong URL is inherited forever.** `verifier_url` is stored per IPO (213 of 327 populated).
   If one was ever captured against the wrong listing row, every later fetch repeats the error
   silently, and nothing in the system re-checks it.
2. **The pull loop is new code that fetches rank-2 and rank-3 values on demand.** When a stored URL
   is missing — 114 of 327 IPOs have none — the tempting shortcut is to build one from the slug.
   That is exactly the path that returns another company's page with a 200.

**The rule, and it costs one string comparison:**

> Before any value is read from a fetched page, the page must name the IPO we asked about, compared
> through the existing company-name normaliser. If it does not match: read nothing, record
> `IDENTITY_MISMATCH` on the plan row, and clear the stored URL so it is rediscovered from the
> listing page rather than reused.

No extra request, no new dependency. And the standing check that turns a silent inheritance into a
detected one: **for every IPO holding a `verifier_url`, the nightly audit asserts the page names
that IPO** — reported by IPO name, never as a count.

#### 2.3.2 Which fields this touches, and the second identity problem it does not solve

**Two different identity failures, and the rule above only fixes one.**

| How we reach the source | Identity risk | Guarded by |
|---|---|---|
| **Per-IPO page** — Chittorgarh detail, via the stored `verifier_url` | the URL can serve another company's page | §2.3.1 above |
| **One list for all IPOs** — InvestorGain GMP (`data-read/331`), the Chittorgarh listing page | the page is right; the **row binding** can be wrong | **nothing yet — F-46** |

**Exposure of the per-IPO path, by the approved rank of the website:**

| Website's rank | Fields | Which |
|---|---:|---|
| Rank 1 | **1** | `gmp_records.gmp` — but it is list-fetched, so §2.3.1 does not apply to it |
| Rank 2 | **47** | nearly all of `financial_data`, `financial_statements`, `peer_companies`, plus `ipo_valuation.mcap_at_cap` / `pe_at_cap`, `promoters.name`, `ipos.sector` / `company_description` / `objectives` |
| Rank 3 | 37 | the long tail |

**Nothing where a website is rank 1 is fetched by per-IPO URL**, so the honest severity of §2.3.1 is
medium, not high. Today the exposure is smaller still: `financial_data` and `financial_statements`
are 100% document-sourced on production, so rank 2 is rarely reached.

**The pull model is what changes that.** Its whole shape is *"when round 1 fails its check, ask round
2"* — and round 2 for the financials **is** the Chittorgarh detail page. A path that is rare today
becomes the path taken on every failed extraction. If the stored URL is wrong, we write another
company's revenue, profit and net worth onto this IPO, and **every arithmetic check passes**, because
those numbers are internally consistent for the company they actually belong to.

**The second problem, unguarded (F-46).** List sources bind a row to our IPO by normalised company
name (the InvestorGain orchestrator did this until OD-172 deleted it; Chittorgarh still does). The page-identity rule cannot help: the page
is correct, the binding is not. Measured on production, **24 distinct fields holding 4,825 values**
come from the Chittorgarh listing page this way — `segment` 242, `offeringType` 241, `listingDate`
238, `closeDate` 237, `openDate` 236, `isin` 228, `faceValue` 226, `issueSize` 221, `registrar` 219,
`leadManagers` 219 — and `gmp_records.gmp`, the one field where a website is rank 1, is bound the
same way. This design needs a stated binding rule: what counts as a match, what a near-match does,
and what an ambiguous match does. It does not have one yet.

#### 2.3.3 Binding a list row to an IPO (F-46)

For a list source the page is never wrong — the binding is. The rule:

**Bind on the strongest key the row carries, and never on a partial or similarity match.**

1. `symbol` (exchange ticker) — exact.
2. `isin` — exact.
3. Normalised company name — exact after
   `packages/shared/src/utils/company-name-normalizer.ts`, which lowercases, expands `&`, and
   strips punctuation, a trailing parenthetical, a trailing `IPO`/`FPO`, and the legal suffix
   (`Limited`, `Ltd`, `Private Limited`, `Pvt Ltd`). **This is exact-match on a normalised string,
   not fuzzy matching** — nothing binds on substring, edit distance or "closest".

**Outcomes, all three of which must be recorded:**

| Result | What happens |
|---|---|
| Exactly one IPO matches | bind, and continue |
| **More than one matches** | `AMBIGUOUS` — bind nothing, write no value, record both candidates by name |
| **No IPO matches** | `UNBOUND` — not an error. This is how a newly announced IPO is found, and it is the signal discovery consumes. Record it by name so it is visible rather than dropped |

**And one cross-check the binding gets for free.** A list row carries its own dates. **If the row's
open or close date disagrees with the IPO it just bound to, the binding is suspect** — record it and
write nothing. A wrong binding almost always shows up here first, because two different IPOs rarely
share a bidding window.

**A measurement I read backwards, corrected 2026-09-09.** On 2026-09-08 I ran the normalisation
across all 327 production IPOs, found **zero** pairs collapsing to the same string, and reported that
as reassuring. **That reading was wrong, and it was wrong in the dangerous direction.**

Zero collisions does not mean the matching is safe. It means **the normaliser is too weak to ever
merge two rows — including two rows that describe the same company.**

Proven live, on an IPO that opens today:

```
ASSET RECONSTRUCTION COMPANY (INDIA) LIMITED  ->  "asset reconstruction company (india)"
Asset Reconstruction Co.(India) Ltd.          ->  "asset reconstruction co (india)"
                                                                    ^^^^^^^ vs ^^
```

It strips `Limited`, `Ltd`, `Private Limited` and `Pvt Ltd` — **but not `Company` against `Co.`** So
production carries **two rows for one mainboard IPO**, both UPCOMING, both opening 9 September, both
priced 132–139, and the site shows it twice with different numbers (F-55). This is the **W-108
class** from 2026-09-03 — a second *Rays of Belief* row where *"identity tiers 1–5 all missed"* —
recurring.

**So the binding rule above is necessary but not sufficient.** Exact-match on a normalised name is
only as good as the normalisation, and a normaliser that never collides is a normaliser that never
detects a duplicate either. Two things follow, and both belong to the loop rather than to a repair:

1. **The normaliser must strip corporate-form words as WHOLE WORDS, wherever they sit** — not
   only in trailing position. This is a correction of an earlier reading of this design (F-60):
   `company` and `co` are **already** in the normaliser's list (T-293 added them), so the cause of
   the ARCIL collision failure was never a missing word. Verified live in Node on 2026-09-09:
   `"ASSET RECONSTRUCTION COMPANY (INDIA) LIMITED"` normalises to
   `asset reconstruction company india`, and `"Asset Reconstruction Co.(India) Ltd."` to
   `asset reconstruction co india` — they still fail to collide. The reason is **pipeline order**:
   the parenthetical `(India)` is never made trailing before the `company|co` suffix regex runs, so
   the word is not in suffix position when the regex looks for it. The fix is the whole-word strip
   already shipped in `scripts/lib/repair-invariants/duplicate-ipo-rows.mjs`, not another word in a
   list that already contains it.
2. **Duplicate detection is a check that runs at discovery**, on a deliberately stricter key than
   the binding key. A sweep with such a key over production finds exactly one duplicate group today:
   this one. Binding and de-duplication want opposite error biases, so they must not share a key.

**The de-duplication key, specified.** Written and measured 2026-09-09; the shipped implementation
is `scripts/lib/repair-invariants/duplicate-ipo-rows.mjs`, which the ARCIL repair used as its
held-proof. Lowercase, replace `.,()&'"-` with a space, delete the words below as whole words, then
delete all remaining whitespace:

```
private  pvt  limited  ltd  company  co  corporation  corp  incorporated  inc
and  the  of  india  indian
```

Two rows are the same IPO when this key matches **and** they share an open date. The open-date
condition is what keeps the key safe: it is deliberately lossy — `india` and `industries`-style
words are dropped — so on its own it would over-merge. Two genuinely different companies almost
never open the same day, and if they do, the AMBIGUOUS outcome above already covers it.

**Measured, both directions.** Before the merge, this key found exactly one duplicate group on
production — the Asset Reconstruction pair — which the shipped normaliser missed entirely. After the
merge, across all **329** production IPOs it produces **329 distinct keys**: zero false merges. So
the fold is strong enough to catch the duplicate the shipped one missed, and not so strong that it
collapses two real companies. Run on staging it reports **12** groups, all of a different defect
(F-57, slug-suffix rows), which is why the check takes a scope argument rather than a bare count.

**Why this is a de-duplication key and not the binding key.** Binding must never bind the wrong row,
so it errors toward `UNBOUND`. De-duplication must never miss a duplicate, so it errors toward
flagging. Sharing one key would force one of those to be wrong. The binding key stays the strict one
in the numbered list above; this looser key only ever raises a duplicate for review — **it never
merges anything by itself.** The ARCIL merge was run by an owner-authorised tool with a dry run, a
backup and a refusal on any disagreeing strong identifier; nothing in the loop merges rows.

#### 2.3.3.1 One row per IPO — identity is late-binding, so the rule cannot be enforced at insert

**Owner, 2026-09-09: "Is there a unique ID for each IPO? If yes then there should be only one row
for each IPO for that unique ID."** Agreed on the principle. The data shows why it is not happening,
and the reason is not a missing rule — it is timing.

**Measured on production, 2026-09-09:**

| Status | IPOs | ISIN | Symbol | CIN | BSE no. |
|---|---:|---:|---:|---:|---:|
| UPCOMING | 13 | **0** | 12 | 8 | 9 |
| OPEN | 6 | **0** | 5 | 5 | 4 |
| CLOSED | 60 | 1 | 12 | 0 | 0 |
| LISTED | 251 | 149 | 234 | 18 | 0 |

**Corrected 2026-09-23 (F-136, F-137): the equity ISIN exists before the IPO** (the company's shares
are dematerialised before the draft is filed — NSE's tripartite depository agreements date from
2007/2016), **but our sources did not carry it for open or upcoming IPOs**: the offer documents we
read do not print it for mainboard issues, and neither exchange API returned it. NSDL's free public
search returns it by name before listing (Himalayan Solar INE1B7I01014 and Himalaya Nutravedics
INE1OTR01013, both before listing), and NSE's offer-documents feed and SME RHPs carry it from the
draft stage. And the duplicate proves the point about our own data: the second Asset Reconstruction
row carries **no identifier of any kind**
— no symbol, no ISIN, no CIN, no BSE number. There was nothing to key on.

**So the rule takes the shape of late-binding identity, in four parts:**

1. **Create on the best identity available.** At discovery that is the normalised name — which is
   why §2.3.3's normaliser must fold corporate-form words, not only the legal suffix.
2. **Every time a stronger identifier arrives, check it against every other row** — AND sweep for
   collisions that are already there. When the second row is assigned its symbol it becomes
   `ARCIL`, **and `ARCIL` already exists**. That collision is the detection, and it is guaranteed to
   arrive before listing even though it is absent today.

   **On arrival is not enough, and a walkthrough proved it (F-103).** Two LISTED rows on production
   share CIN `U85110DL2017PLC322623` right now, with issue sizes 67% apart. Both identifiers
   arrived long ago, so an arrival-triggered check can never fire for them: the rule as first
   written would leave a live duplicate in place for ever and report nothing. So the rule has two
   halves — the arrival check above, **and a standing sweep** in the nightly audit that groups every
   row by each identifier it holds and reports any group of more than one, by name. The sweep is
   what catches the ones already in the data; the arrival check is what stops new ones forming.
3. **Converging identifiers mean a merge, not an alert.** Two rows sharing one symbol, one CIN or
   one ISIN are the same IPO by definition. The merge is automatic, keeps the union of populated
   fields, and preserves the provenance of both — a warning nobody reads is what produced the
   current state. Qualified by OD-71 and OD-83 (2026-09-23): a shared CIN or ISIN proves the same
   COMPANY or share class, not the same offering — a withdrawn or lapsed draft and its later
   refiling share both (NSE: SEBI filing 33921 of 30 Dec 2016 and DRHP 102189 of 18 Jun 2026; Hero
   Motors: DRHP withdrawn 05-10-2024 and DRHP of 30 Jun 2025, F-130), so rows sharing them merge
   only when they are the same attempt; an attempt is defined by filing status before open dates
   exist (OD-84).
4. **Use CIN earlier than we do.** It is on 8 of 13 upcoming IPOs and, unlike a symbol or an ISIN,
   it exists from incorporation — long before any exchange assigns anything, and we already extract
   it from the filing (§E7). It is not sufficient alone, because one company can return with a
   rights issue or an FPO, but **CIN plus open date is a strong pair available early**.

**The gap this closes.** We hold four candidate identifiers and have **no rule for what happens when
two rows converge on one**. That absence, not the identifiers, is what let a mainboard IPO exist
twice on the day it opened.


#### 2.3.3.2 The binding order, and what counts as one offering (OD-34, OD-35)

§2.3.3.1 says identity is late-binding. This says, in order, **what binds** — because "check every
identifier against every row" is not a rule until you say which identifier wins when two disagree.

**The binding order (OD-34).** First match wins; a later identifier never re-opens an earlier bind.

| # | Identifier | Available from | Why it is at this rank |
|---|---|---|---|
| 1 | **CIN** | incorporation — before any exchange knows the company exists | it is the only identifier that cannot be reassigned, and we already extract it from the filing (§E7). On production it is on 8 of 13 upcoming rows |
| 2 | **Each source's own record number (OD-85)** | the day a source first lists the issue | replaces the SEBI draft filing number, which does not exist in that form (F-125); dropped by OD-89 |
| 3 | **The exchange symbol** | days before listing | unique among live issues, but reused across time and absent for most of an IPO's life |
| 4 | **The normalised name** | discovery, always | the weakest, and the only one available at the moment a row is created |

**F-229 (measured 2026-10-02, item 44):** the final Prospectus is published by SEBI, not by the exchanges, so an exchange "no link" never settles a PROSPECTUS or BASIS_OF_ALLOTMENT_AD once the IPO is CLOSED/LISTED; discovery escalates to the SEBI and company rungs and writes `EXCHANGES:no_link[due_after_close]` in the chain. 48 of 84 BLOCKED_ALL PROSPECTUS rows on staging had skipped SEBI; NSE's is SEBI document 104637. An abridged prospectus is never stored as the Prospectus (F-159).

**F-125 (measured 2026-09-23):** SEBI numbers each document (DRHP/RHP/Prospectus/corrigendum)
separately and nothing links a draft's number to its RHP's; the only per-offering number is the
observation-letter number, printed only in the RHP/Prospectus. So step 2's "SEBI draft filing
number" names an identifier that does not exist in that form. **Resolved by OD-89 (2026-09-24): step 2 is
dropped and replaced by the sources' own record numbers (OD-85).**

A row bound on nothing stronger than the name carries the flag **`name-bound`** until an identifier
arrives. The flag is not decorative: a `name-bound` row may not be auto-merged with another
`name-bound` row (that is two guesses agreeing, not evidence), and the nightly audit reports the
`name-bound` rows by name — never as a count (`signal-ownership.md` R1).

**The test this rule owes** is a REAL rename pair, not a synthetic one: a company whose draft and its
RHP carry different names.

**Measured, and there is no such pair in our data (F-102).** A probe folded every DRHP's document
title against its row's `company_name`: all 19 fold to their own name, and the two apparent hits are
BSE prospectuses mis-typed as `DRHP` and titled "Prospectus GID" — a document-typing defect, not a
rename. So the test is written against a rename pair captured from the **exchange's** own filing
history, the fixture records which company and which two filings, and this paragraph records that
our own data could not supply one. A test built on a synthetic pair would prove only that the code
does what the test author imagined.

**One row is one offering (OD-35).** The identifier answers "same company". This answers "same
offering", which is the question that actually decides whether to write into a row or create one.

| Situation | Rule | Why |
|---|---|---|
| Same identifier, open dates within **180 days** of each other (or one not yet open) | **same offering** — write into the existing row | a postponed issue keeps its identity; 180 days is wider than any real postponement and narrower than any real re-offering |
| Same identifier, offering type changes (IPO → FPO, IPO → rights) | **new row**, linked by `company_id` | an FPO is a different offering with different terms. Writing it into the IPO row is how a page starts showing two issues' numbers mixed |
| Same identifier, a **new draft** arrives while the existing row has **no open date** | the lapsed-draft rule below | this is the case the owner raised, and it is the only one where the answer depends on time |

**The lapsed-draft rule.** A new draft for a company whose existing row never opened:

- If the existing row is **WITHDRAWN**, or **SEBI's observations on its draft are older than the
  validity period and no RHP has been filed**, the old offering has lapsed: **freeze it** with a forward-linking
  notice (the OD-8 mechanism — the page stays, it says what happened, and it points at the new row)
  and **create a new row**.
- Otherwise it is a **re-filing of the same offering** and it updates the existing row (S-05).

**The period is twelve months FROM THE OBSERVATION DATE, and it is cited, not remembered.** SEBI ICDR
Regulations 2018, **Regulation 44(1)**: *"A public issue/rights issue may be opened within twelve
months from the date of issuance of observations by SEBI, in terms of Regulation 44(1), 85 and 140."*

**The clock starts at the observation letter, not at the filing.** A review caught an earlier draft
measuring from the DRHP's filing date, which is wrong in the direction that destroys data: SEBI's
observations routinely arrive three to twelve months after a draft is filed, so a DRHP filed in
January 2025 whose observations came in November 2025 is valid until November 2026 — and the
filing-date reading would have frozen its row in January 2026 and minted a duplicate. The observation
date is published in SEBI's own "Processing Status of Draft Offer Documents".

**And we do not hold it anywhere.** `grep -in observation packages/shared/src/db/schema.ts` returns
nothing: there is no column for it, and no field in the manifest. So this rule **cannot fire today**
— which makes it, as written, a rule that can never fail, the exact class this round was fixing.
Stated plainly rather than left as a nice sentence: the lapsed-draft rule needs a new field
(`ipos.sebi_observation_date`, sourced from SEBI's processing-status page), it is listed in §4.6 with
the other rules whose input does not exist, and until that field lands **no row is ever declared
lapsed** — an unknown observation date means not lapsed, never a guess. The clause is saved
at `probes/fixtures/sebi-icdr-observation-validity-2026-09-09.txt` with the URL it came from and
what SEBI's own site did and did not serve on the day.

Two things that fixture also records, and which change the shape of the rule:

1. **An eighteen-month class exists** (Regulation 59C is cited alongside 44(1) in SEBI's own
   April 2026 circular commentary). Its verbatim text was not reachable in this run, so it is
   recorded as reported rather than verified.
2. **SEBI grants one-time relaxations** — the circular of 2026-04-07 extended letters expiring
   between 2026-04-01 and 2026-09-30 to 2026-09-30.

So the threshold is **configuration with a dated reason, never a constant in code** (OD-51), and the
rule is written to fail safely: a draft past the period is frozen only when **no RHP has arrived**,
so a relaxation nobody noticed costs a stale notice, never a deleted row.

**Matching an incoming record, decided per scenario (OD-68 to OD-71, 2026-09-23).** Every merge run so
far (15 on production, 27 on staging) cleaned up ONE IPO stored twice; no automatic merge has ever
run (the scraper's `iposMerged` counter is a hard-coded 0). The duplicates came from matching, so the
rules sit here, at the match:

| Scenario | Real data | Rule |
|---|---|---|
| S1: a page-status suffix lands in the slug | `rays-of-belief-ltd` (NSE, Rs 74.99 cr) and `rays-of-belief-ltd-o` (NSE+BSE, Rs 125 cr) both live on 2026-09-23; G.V. Electricals, H.R. Hygiene, Shree Balaji (Mala) Textiles were 5 rows each until 2026-08-22 | strip `-o`/`-p`/`-lt`/`-ct` before matching (OD-68) |
| S2: two sources spell the name differently | `ic-electricals-co-ltd` / `-company-ltd`, `dhanwel-hybird` / `-hybrid`, `atharva-poly-plast` / `-polyplast`, ARCIL `co` / `company` | bind by OD-34's identifiers; a name match needs the same price band where both are known and an open date within 180 days (a moved date on an exact-name match is a postponement and updates the row); a same-name, same-segment live row with a differing known date or band that did not bind means hold for review, not a new row (OD-68) |
| S3: a page title stored as the name | `purple-style-labs-ltd-pernia-s-pop-up-studio-ipo`, `national-stock-exchange-of-india-ltd-nse-ipo` | strip title text on write; rename with a slug redirect (OD-68) |
| S4: the same company files again | Polymatech (DRHP Oct 2023, withdrawn 2024, refiling for 2026); boAt / Imagine Marketing (DRHP 2022, abandoned, refiled 2025) | OD-35 unchanged: withdrawn or lapsed = new row; returned-then-refiled = same row (OD-71) |
| S5: a listed company's later event | OFS, TENDER, RIGHTS, BUYBACK rows; SME-to-mainboard migrations | own row of its own type; a migration creates no row (OD-70) |
| S6: different companies, similar names | Himalayan Solar / Himalaya Nutravedics; Technocraft Ventures / Technocrats Plasma | never joined on name; the merge tool refuses differing identifiers or open dates (OD-69) |
| S7: one IPO on both exchanges | 100 of 307 IPOs dual-listed; 99 correctly one row, 1 split (Rays of Belief) | each exchange writes into the one bound row (OD-68) |

Our data holds no refile yet (rows exist only since 2025-12-01, none is WITHDRAWN, and only 41 of 174
filing documents carry a filing date), so S4's tests use the named public cases as fixtures.

**An exchange postponement is the same IPO, not a new one (OD-83).** OD-68 already updates the same
row when an exchange moves an IPO's dates; OD-83 makes explicit that this includes a postponement the
exchange itself labels "issue postponed" followed by a relaunch under a new record number, once the
company, shares and price band match. "Withdrawn" in OD-71 — the trigger for starting a new row — means
only a SEBI withdrawal of the draft offer document or a lapse under OD-35's twelve-month rule; it never
means an exchange-side postponement. Dhanwel Hybrid Seeds (BSE IPO_NO 7794 postponed in June 2026, then
IPO_NO 7900 in August, same 2,700,000 shares and 95–99 band, one unchanged Chittorgarh id) and IC
Electricals (NSE symbol ICEL postponed in June, relaunched as ICELCO in July, same 48,39,600 shares,
94–99 band and CIN) are both one row, updated, not two.

**Before open dates exist, an attempt is defined by filing status (OD-84).** §2.3.3.1 part 3 says
converging identifiers merge only when rows are the "same attempt" and leaves what an attempt is as an
open question (F-130). OD-84 answers it: one attempt is one filed draft offer document (DRHP) plus
everything that follows it in that filing lineage — UDRHP, RHP, prospectus, addenda, corrigenda. A new
full DRHP starts a new attempt only when the prior one is withdrawn, returned, or lapsed twelve months
after SEBI's observations (OD-35); status comes from NSE's offer-documents feed and SEBI's
processing-status reports (F-139). Once an open date exists, OD-35's 180-day rule takes over as before.
Hero Motors (DRHP withdrawn 05-10-2024, a second DRHP received 30-06-2025 that became the 16–18 Sep 2026
IPO) and NSE itself (a 2016 SEBI filing requiring a fresh draft, then a DRHP filed 18-06-2026) are each
two attempts under this rule; Imagine Marketing/boAt's 2022 DRHP lapsing into a 2025 UDRHP is one
attempt continuing, not two.

**Offering type and the other two dates are compared too (OD-94).** Besides OD-69's identifiers and open date, the merge tool refuses a pair whose offering_type values are both populated and differ, relaunch or not: an IPO row and an InvIT row are two offers (OD-70). It also refuses a pair whose close_date or listing_date values are both populated and differ, except under the OD-86 relaunch test, which legitimately moves every date. An empty side is not a disagreement, and the refusal names the column and both values. The staging pair cube-highways-trust (IPO) and cube-highways-trust-cube-highways-trust-invit (INVITS) is the named case (#679).

#### Source record keys (OD-85, OD-86)

**Scope.** `ipo_source_keys` holds only OFFERING-level source numbers: BSE's `IPO_NO`, the
Chittorgarh page id (its slug is ignored, F-148), and the NSE issue symbol carried together with
its series. It does NOT hold company- or share-level numbers — CIN, ISIN, PAN, BSE's listing scrip
code, or BSE's `Symbol` field stay on `ipos` as before, and SEBI or exchange document ids stay on
`documents`. The table exists because each source assigns its own record number to the SAME
offering and that number can change under a relaunch (F-127) while nothing on `ipos` records it.

**States.**

| State | Binds | Writes | Holds the unique value |
|---|---|---|---|
| ACTIVE | yes | yes | yes |
| SUPERSEDED | yes | no | yes |
| RELEASED | no | no | no — value is reusable |
| DISPUTED | no | no | no |

ACTIVE is the current, correct key for a live offering. SUPERSEDED is an older number left behind
by an OD-83 relaunch — it still matches so a stray write is not silently orphaned, but it never
writes. RELEASED means the offering itself has ended (WITHDRAWN, lapsed, DELISTED, or an NSE key
some days after listing) and its value is free to be reused. DISPUTED is a bind later found wrong
by the CIN/ISIN re-check.

**The read rule.** On each incoming record: (1) try each key type the record carries against
`ipo_source_keys` for a match; (2) re-check any match against the target row — offering type,
segment, open date within 180 days, known price band, and CIN/ISIN where both exist; (3) a failed
check writes nothing and holds the record, and a CIN/ISIN contradiction marks the key DISPUTED; (4)
if the record's keys hit two different rows, nothing is written and the duplicate is reported; if
no key hits at all, fall back to the existing order — CIN, ISIN, symbol, name, with the OD-68 hold.
(2026-09-24, build clarification; applies OD-85/OD-86, no new decision) A key value that is
DISPUTED on a row is never bound to that row again by any path — key or fallback order — until an
admin resolves the dispute; the record is held and logged `key_disputed_rebind_refused`.

**The write rule.** A key is written in the same transaction as the bind or the row create, never
after it, and its id is recorded into `field_sources.data_lineage`. A second key of the same source
and key type supersedes the older one ONLY when OD-83's test holds — same number of shares, same
price band, and the older record postponed or strictly earlier; otherwise the write is held rather
than guessed.

**Schema.**

```
ipo_source_keys
  id
  ipo_id            FK -> ipos.id ON DELETE CASCADE
  source
  key_type
  key_value         trimmed, upper-cased
  attrs             jsonb
  state
  binding_value     = key_value when ACTIVE/SUPERSEDED, else NULL
  record_open_date
  bound_via         CIN | ISIN | SYMBOL | NAME | KEY | CREATE | HOLD_RESOLUTION | BACKFILL
  bound_by
  bound_at
  state_changed_at
  state_reason
  superseded_by

  UNIQUE(source, key_type, binding_value)   -- plain unique index
  CHECK (binding_value consistent with state)
  INDEX(ipo_id)
```

(2026-09-24, build clarification; applies OD-85/OD-86, no new decision) `bound_via` addition:
KEY = the record bound because another of its own keys already pointed at the row; CREATE = the
key was written together with a newly created row.

**Verified on 18 real scenarios, 2026-09-23 (F-149).**

| # | scenario | real values | result with the OD-85 design |
|---|---|---|---|
| 1 | NSE IPO | BSE 7977, CG 3151, NSE:NSE\|EQ; ISIN INE721I01024 on ipos; SEBI 102189/104428/104637 on documents | one row, three keys — PASS |
| 2 | Dhanwel relaunch | BSE 7794 (23 Jun, postponed, still served) → 7900 (19–21 Aug), same 2,700,000 shares, band 95–99, DHANWEL; CG 2846 | 7900 binds, OD-83 test passes, 7794 SUPERSEDED and writes nothing — PASS |
| 3 | IC Electricals | NSE ICEL → ICELCO, same 48,39,600 shares, band 94–99, CIN U31909DL2005PLC139412 | first match may need the OD-68 hold; then ICEL SUPERSEDED — PASS |
| 4 | Hero Motors two attempts | DRHP withdrawn 05-10-2024; DRHP 30-06-2025 → IPO 16–18 Sep 2026; BSE 7971; CG 2225 | a withdrawn row's keys are RELEASED, so the 2026 records match fresh under OD-84 — PASS (whether CG 2225 dates from the 2024 draft: inferred, not verified) |
| 5 | Rays of Belief pair | rays-of-belief-ltd (MOMSBELIEF) and -o; BSE 7920 "MOMSBELIEF " (trailing space); CG 2787 | trimmed symbol binds; keys split across two rows → duplicate reported, nothing written; a merge moves keys — PASS |
| 6 | Look-alikes | Himalayan Solar (HIMALAYAN, CG 2716, INE1B7I01014) vs Himalaya Nutravedics (BSE 7983/HNIL, INE1OTR01013) | never joined; a wrong bind is caught by the CIN/ISIN re-check → DISPUTED — PASS |
| 7 | Vinod Texworld | NSE SME VINOD, CG 2718 | one row, two keys — PASS |
| 8 | boAt / Polymatech | SEBI 55666, 97510; 77644 | document ids, not in this table — PASS |
| 9 | Later OFS by the same company | OFS uses the company symbol (Coal India, IRFC on prod) | series in the key + type re-check + RELEASED after listing → own row (OD-70) — PASS |
| 10 | Symbol reused after delisting | no real case measured | RELEASED value is reusable — PASS for the table; the existing symbol tier is unfixed (F-146) |
| 11 | Source changes its own id, no relaunch | no real case measured | supersede only if every check is equal, else hold — PASS |
| 12 | Bad first match found later | as #6 | DISPUTED; values traced by key id in data_lineage and recomputed from the remaining witnesses — PARTIAL (previous_value keeps one step only) |
| 13 | Merge / unmerge | REPOINT_TABLES; merge log repointedIds | keys move on merge and are logged — PASS (unmerge not built yet) |
| 14 | Withdrawn / lapsed then refiled | Hero Motors, Polymatech | as #4 — PASS |
| 15 | SME migration; REIT/InvIT/NCD | NSE series SME, DEBT/NCD | series keeps them apart — PASS (not verified live) |
| 16 | Shared namespaces | BSE Symbol "NSE" = NSE symbol "NSE" | one key per (source, type, value); BSE Symbol not a key — PASS |
| 17 | Document ids | SEBI / exchange | on documents — PASS |
| 18 | Concurrent binds | — | unique constraint + same transaction → one row — PASS |
| 19 | Backfill from existing rows | ipos.bse_ipo_no; CG id from verifier_url | two rows claiming one key → neither inserted, pair reported — PASS |
| 20 | Resolving an OD-68 hold | ICEL-type | "bind to row X" writes an ADMIN key — PASS |

**What it does not solve.** The first match of a name-only record still falls to the OD-68 hold;
existing duplicates are surfaced, not merged, by this table alone; the existing symbol tier
(F-146) still has no status or date limit of its own; ISIN is share-class level, so an FPO can
still hit the IPO row by ISIN; and attempt detection before open dates (OD-84) and the missing
observation date (F-125) are unchanged by this table.

**Default, reversible, in configuration:** an NSE key is RELEASED 30 days after listing.

#### Identity research on real IPOs, 2026-09-23 (measured; open for owner decision)

Twelve findings from a research pass across NSE, BSE, Chittorgarh and SEBI documents for real,
currently-open and recently-filed IPOs, evidenced in `docs/design/findings.json` as F-124 through
F-135. None of these change OD-34, OD-35, OD-68, OD-69 or OD-71 by themselves — each rule change
candidate listed below (F-134) needs its own owner decision recorded as an OD row before it lands
in the binding order or the matching rules.

**(a) What each identifier actually carries, on the same real IPO (NSE IPO itself), F-1 to F-3:**

| identifier | which sources carry it | NSE IPO value |
|---|---|---|
| CIN | offer documents only (DRHP/RHP cover pp. 1, 3); never NSE API, BSE API or Chittorgarh | `U67120MH1992PLC069769` |
| SEBI draft filing number | SEBI per-document only, one number per DRHP/RHP/Prospectus, none linking a draft to its RHP | DRHP 102189 (18 Jun 2026), RHP 104428 (11 Sep 2026), Prospectus 104637 (22 Sep 2026) |
| exchange symbol / record number | NSE symbol (NSE+BSE APIs); BSE IPO_NO + ScripCode (issue-stage, discarded by our scraper); BSE listing code (Chittorgarh pre-listing only); Chittorgarh page id; ISIN (Chittorgarh, a day before listing) | symbol `NSE`; BSE IPO_NO 7977, ScripCode 4827; Chittorgarh page id 3151 |

**Findings, cited by F-id:**

- **F-124** — websites never carry the CIN; only offer documents print it, and only the DRHP feeds
  it today even though the price band ad and RHP also print it.
- **F-125** — SEBI has no single "draft filing number"; it numbers each document separately (see the
  note on OD-34 step 2 above).
- **F-126** — each source has its own record number (NSE symbol, BSE IPO_NO/ScripCode/listing code,
  Chittorgarh page id, ISIN), and we store almost none of them; the BSE scraper fetches by IPO_NO
  and discards it (`bse-api-scraper.ts:449`).
- **F-127** — source record numbers change when an issue is postponed and relaunched (Dhanwel BSE
  IPO_NO 7794→7900; IC Electricals NSE symbol ICEL→ICELCO), while Chittorgarh kept one id.
- **F-128** — the CIN itself changes before an IPO (PTC→PLC), sometimes with its industry code
  (Himalayan Solar, Himalaya Nutravedics, Vinod Texworld); the stable part is state+year+registration
  number.
- **F-129** — offer documents print other companies' CINs (subsidiaries, group companies, the lead
  manager's own CIN); only the cover-page CIN is the issuer's, and current extraction already takes
  the right one for NSE IPO.
- **F-130** — a draft has no open date, so OD-35's 180-day window cannot be computed before an IPO
  opens (Hero Motors, boAt/Imagine Marketing, NSE IPO's own older 2016 filing, Polymatech).
- **F-131** — OD-71 and OD-35 conflict on an exchange postponement + relaunch: if Dhanwel's June
  attempt reads as WITHDRAWN, OD-71 would refuse the August record as a new row while OD-35 (same
  CIN, dates 57 days apart) calls it the same offering. Needs an owner decision.
- **F-132** — name spellings of one IPO vary widely across sources, and some sources embed status
  text inside the name field itself.
- **F-133** — BSE-specific field quirks: a trailing space on Symbol, ScripCode being an issue-stage
  code rather than the listing code, Issue_Size_No_of_shares excluding the anchor portion, and a
  null listing code pre-listing.
- **F-134** — the three-part identity logic (CIN for company; CIN+type+180-day window for offering;
  each source's own number re-binds its record) tested 2 PASS / 4 FAIL on real IPOs. Candidate rule
  changes are listed in the finding and are NOT decided: postponement is not withdrawal; flag rows
  sharing a CIN for merge; match ISIN then trimmed symbol before names; a draft-stage rule; key the
  company on the CIN's stable part; strip status text from names. Each would need its own OD row.
- **F-135** (area "data", not identity) — NSE IPO itself lists on BSE only per its own documents,
  while our row's `listing_exchanges` says both BSE and NSE because NSE ran the bidding; bears on
  OD-64 (issue #938).
- **F-136** — the equity ISIN exists before the IPO (NSE: NSDL/CDSL tripartite agreements 2007/2016; RHP p.536 lets the company freeze the ISIN from the RHP date to listing), but the DRHP/RHP do not print it and no exchange API returned it during the IPO; a free pre-listing lookup is unproven (NSDL unreachable from the laptop). This corrects the working assumption that the ISIN only exists at listing. Update F-137: a free pre-listing lookup is now proven (NSDL public JSON).
- **F-137** — a free pre-listing ISIN source exists: NSDL's public JSON search (nsdl.com/web/api/v1/participant/search), HTTP 200, no login, no captcha; returned ISINs for two not-yet-listed SME IPOs (Himalayan Solar INE1B7I01014, Himalaya Nutravedics India INE1OTR01013), each also corroborated by the NSE in-principle filing XML and the SME RHP text. Chittorgarh's ISIN column stays blank until listing.
- **F-138** — MCA master data (name -> CIN) is not usable by a scraper: both the search and detail endpoints require a captcha-bound encrypted payload; data.gov.in's company master is a stale (FY2021) dataset needing an API key. The CIN, including its old->new change, is only reliably available from the offer document.
- **F-139** — SEBI's processing-status data (free, weekly + yearly archive PDFs) is PDF-only, lags a new filing by weeks, and is prone to a `pdftotext -layout` row-misalignment trap; NSE's `/api/corporates/offerdocs` (SME and equities) gives ISIN, PAN, DRHP/RHP/prospectus dates and status directly for NSE-filed issues, with no equivalent found yet for BSE-only SME in-principle filings.
- **F-140** (area "tooling") — curl is blocked by the BSE and MCA CDNs (403) where the scraper's Node fetch client succeeds (200); a curl-based laptop probe is not evidence the scraper itself is blocked.
- **F-141** — PAN is available early (at DRHP stage) from NSE's offer-documents API for NSE-filed issues; whether BSE-only issues expose a PAN early is not measured.

#### 2.3.3.3 Delisting, and undoing a merge that was wrong (OD-38)

Two things this design creates and therefore has to be able to reverse.

**Delisting.** The post-listing price job (§2.1) reads a symbol every 15 minutes. When the exchange
answers *"no such symbol"* or reports the scrip as delisted **three consecutive times**, the job
stops for that IPO, the row's status becomes **DELISTED with the date of the third read**, and the
page is frozen with the withdrawn-notice mechanism (OD-8). Three reads rather than one because a
single bad answer from an exchange endpoint is a normal event and a status change is not.

**F-184 (2026-09-26, decided by OD-132):** real delisted stocks answer NSE 200
"Permanent Suspended" / BSE "Delisted", never no-such-symbol; the no-such-symbol 404 is byte-identical
for a wrong series, a never-existed symbol and a renamed live company (ADANITRANS→ADANIENSOL).

**Amended by OD-132 (2026-09-27), SPEC CHANGE to the paragraph above:** only an EXPLICIT delisted answer counts. An IPO becomes DELISTED after three consecutive reads in which an exchange reports the scrip delisted (NSE `Permanent Suspended`, BSE `Delisted`), with every other exchange that lists it asked and none in an outage; a no-such-symbol answer never counts toward the three (it is also what a renamed, still-trading company returns).

**Every automatic merge is reversible.** §2.3.3.1 makes converging identifiers merge automatically,
which is right — a warning nobody reads is what produced the duplicate row we already had — but an
automatic merge that cannot be undone is a one-way door on a guess:

| Rule | What it means |
|---|---|
| **A merge log, not a diff** | before the merge, both original rows are stored whole: every field value and every provenance row, keyed by the merge id. Not "what changed" — the rows themselves |
| **An `unmerge` command** | `scraper/scripts/repair-merge-duplicate-ipo.ts` gains `--unmerge <merge-id>`: it restores both rows from the log and **re-points the slug redirect** so the page that was redirected goes back to its own row (path corrected by OD-92) |
| **A live merge is announced** | a merge touching an IPO that is OPEN or UPCOMING posts to the Notifier immediately (`GLOBAL.md` §2), because that is the case where a wrong merge is visible to readers within the hour |
| **The tool writes through the shared write path** | it does not hold its own SQL. This is build item 19, and it is also what makes PR #432's gate green — see §8.3 |

OD-86 narrows this: a merge of two rows with differing open dates is allowed only for the relaunch
exception — same shares, same price band, same symbol or CIN, the older record marked postponed by
the exchange, and the two rows' open dates within 180 days (OD-35's window); every other refusal
above still stands. (2026-09-24, build clarification; applies OD-85/OD-86, no new decision)

**Amended by OD-159 (2026-10-01), SPEC CHANGE:** after an OD-86 relaunch merge, `--unmerge` also reverses the relaunch
clear row by row (lists and their provenance, one-row child values, admin holds, relaunch audit rows, plan and fetch
state), from a capture taken inside the merge transaction. A captured row changed after the merge refuses the unmerge
unless named in `--force-fields relaunch:<table>:<id>`; rules 1 and 2 below are read with this exception.

OD-92 makes the log hold "the rows themselves" for everything a merge removes, not only the two IPO rows: every deleted child row and every row a foreign-key cascade removes below it, whole; every reference a SET NULL cascade clears; the prior state of source keys an OD-86 relaunch merge supersedes. `--unmerge` restores all of it in one transaction, parent rows before child rows. A merge logged before OD-92 is partly reversible: the tool lists what the log lacks and restores what it holds only with `--partial`. On the survivor it restores only the columns the merge carried and their provenance; newer values in other columns stay, except those read from a document that goes back, which are blanked and asked again (OD-292). It refuses when a carried column changed after the merge unless named in `--force-fields`, and it refuses, writing nothing, when a restored row would clash with an existing row under a unique key, naming each clash (inferred rules, recorded in OD-92).

#### 2.3.4 A correct page still contains other companies' numbers

The two rules above get us to the right page and bind it to the right IPO. **Neither stops the third
mistake: reading a value from the right page that belongs to a different company.**

**Observed 2026-09-08 on Chittorgarh's Prasol Chemicals page.** It shows a `PE Ratio` column — inside
a table headed *"Recently Listed IPOs in Specialty Chemicals"*, listing Sudeep Pharma and others. A
scraper matching that label anywhere on the page would have written **Sudeep Pharma's P/E of 47.61
onto Prasol Chemicals**, and no arithmetic check would object: it is a perfectly plausible P/E.

**The rule:**

> A value is only read from within the page section that is about **this** IPO. Extraction anchors
> on the section — the company's own financial table, its own valuation block — never on a label
> matched across the whole document. A label that appears in more than one section is a defect in
> the extractor, not a value.

This is the same failure as §2.3.1 moved one level in: there, the wrong page; here, the right page's
wrong table. `financial_data.pe_ratio` lost Chittorgarh as a source because of it, and the existing
scraper already applies this discipline in one place — the issue-size prose fallback anchors on the
page's own company name (`chittorgarh-detail-fields.ts:551`). The rule generalises what that comment
already knows.

### 2.3.5 The priority order is configuration, not code (owner requirement, 2026-09-08)

**Replaced for the order of sources (D200, 28 Dec 2026).** Which source wins is now only in [module 1 spec, section 1](https://claude.ai/artifact/BS57Mb4zp1HNCXnT6W8ru1#1-source-order). Only the order itself is replaced: configurability, override validation, expiry and the checks below stand.

**The requirement.** *"For each field, make these priorities configurable. If we decide to change
them later, it should be easy configuration. We should not be required to change the code."*

Today the order lives in `scraper/src/config/field-priority-matrix.ts` — TypeScript. Changing which
source leads a field means editing code, opening a PR, passing CI and deploying. That is the wrong
cost for a decision that is not a code decision.

#### Two separate things, and only one of them is configurable

The day's verification work makes the distinction sharp, and it is what keeps this safe:

| | What it is | Who decides | Changes how |
|---|---|---|---|
| **Capability** | Can this source serve this field **at all**? | reality — proven by fetching | the verification job updates it |
| **Priority** | Of the sources that *can*, which do we **prefer**? | the owner | **configuration** |

Chittorgarh **cannot** serve `financial_data.pe_ratio` — the only P/E on its page belongs to other
companies (§2.3.4). NSE **cannot** serve any of the 33 financial fields — its API returns bidding
and demand data only. **No configuration may make an incapable source rank 1**, because the result
is not a different value, it is a permanent `NOT_PRINTED` and a silent slide to whatever is below.

So priority is configurable **within** capability, never over it.

#### Where the configuration lives

Three layers, each overriding the one above, reusing patterns this repo already has:

1. **The registry — `config/field-sources.json`, in the repo.** One row per field: its ranks, its
   unit, its check, its exceptions. This is what `field-source-resolution.spec.mjs` already
   generates for Appendix A; it stops being a document artefact and becomes the file the scraper
   reads. Changing it is a data edit reviewed like any other change, then deployed.
2. **The override table — `field_source_overrides`**, shaped on the existing
   `field_protection_metadata` (which is already per-field, per-IPO, with `edited_by`, `edit_note`
   and `is_permanent`). Columns: `table_name`, `field_name`, `ipo_id` (nullable — null means every
   IPO), `rank1/2/3`, `reason`, `set_by`, `set_at`, `expires_at`. **Takes effect at the next cycle
   with no deploy.**
3. **A per-IPO admin override**, which already exists as field protection and is untouched.

Effective order = the first valid layer, resolved once per walk and recorded on the plan row.

**A settled field under an override (OD-95, #968).** An override that ranks a source above the one that settled a field reopens that field once, at the next cycle, and only when the override actually changed the order in a way that outranks the settling source. The reopened row records the override (`reopened_under_policy`), and the walk then asks only the sources above the settling source, so a lower-ranked source cannot overwrite the value (OD-73). If no higher source has the field, or the override ends first, the row returns to its previous settled value; a value a higher source supplied under the override stays after the override expires. A re-plan with no override reopens no settled row. A row is reopened at most once per distinct override (it records the order it was tried under); a higher source that loses to the priority matrix ends the reopen and is listed for the admin (OVERRIDE_SOURCE_LOST_TO_PRIORITY); and a better document that completed during the reopen takes the row through supersession (OD-91) instead of the old evidence coming back.

#### Four rules that keep this from becoming a foot-gun

A free-form config over the write path is a way to break production quietly at 2am. So:

- **An override is validated before it takes effect.** Every named source must be capable of that
  field, and the order must satisfy S-05 (`per-ipo-due-step-pipeline.md`). An invalid override is
  refused and logged — never partially applied.
- **An override expires.** `expires_at` defaults to 30 days. A change meant to be permanent goes
  into the registry, where it is reviewed. This stops the override table quietly becoming the real
  configuration that nobody reads.
- **Provenance records which configuration produced the value** — registry version or override id.
  Without it, "why does this field say that?" is unanswerable after any config change.
- **A nightly check reports every active override by field and reason**, and fails on one that is
  expired, invalid, or older than its stated intent. An override nobody remembers is the same class
  as a stale ranking in code, only harder to find.

#### What configuration cannot do, stated plainly

- **Reordering sources that already work: pure configuration.** No deploy.
- **Adding a new source** (another website, another exchange feed): needs a scraper for it, and a
  capability entry proven by fetching. **That is code.**
- **Adding a new field:** needs a column, an extractor and a check. **That is code.**

So the honest promise is: *changing the order is configuration; changing what we can reach is not.*

### 2.4 What the loop does, per field

Measured 2026-09-24 (F-161): on staging the walk has supplied 236 of 17,491 plan rows (1.3%); 984 rows ask the offer document and get not-available-yet although that IPO RHP or DRHP is extracted. Cause (item 6 fix): the DOC fetcher matched only the manifest's named `documentType` (`PRICE_BAND_AD` for 980 of the 984), not the best available offer document §1 defines; after the fix none answer not-available-yet (99 supplied, 873 wait on extraction coverage, 12 on a column reader).

```
for each IPO in phase 1, at each of the four slots:
  for each field in the plan, in dependency order:

    if an admin protection row exists for this field  -> skip; do not store a state (§2.7)

    for rank in 1, 2, 3:
        answer = ask(source[rank])
        SUPPLIED   -> value passes its §1 check: write it, record the evidence, stop
        CHECK_FAILED / EXTRACT_FAILED -> record the named check or cause, try the next rank
        NOT_PRINTED       -> this source never carries it: try the next rank, no retry, no error
        NOT_AVAILABLE_YET -> it will exist but does not yet: try the next rank for a
                             PROVISIONAL value, and keep the field due so rank 1 reclaims it

    all three ranks failed -> state = EXHAUSTED, and see §2.6
```

**Amended by OD-103 (2026-09-25):** in the first read of each stage for an IPO (OD-56) the loop does not stop at the first SUPPLIED rank. At the draft-document stage the exchanges usually have nothing yet; they are asked again at the open stage, when they publish. It asks every rank Appendix A lists for the field once and stores each answer (value, abstention per OD-60, or failure cause) as a witness in `field_sources.witnesses`; the value written for the page is still the highest-ranked SUPPLIED answer (OD-73). A settled field is never re-asked later to collect witnesses (OD-65). The witnesses are what the admin edit view shows per source (§9.3). Measured before the change: F-168. **OD-163 (2026-10-02, F-226):** the answers are recorded by every path that writes a stored value, not only the walk; IPOs that already have values without them get one answers-only round (every listed source asked once, answers recorded, no page value changed, never repeated). Each witness carries its `outcome` (SUPPLIED, NOT_PRINTED, NOT_AVAILABLE_YET, CHECK_FAILED or FAILED) and, when it is not SUPPLIED, a null value and its `cause`; only SUPPLIED witnesses count as agreeing or disagreeing answers (OD-60), and a witness stored before this wording has no `outcome` and is read as SUPPLIED. The witnesses are stored whenever the pass stores a value: the SUPPLIED winner, or a provisional value under NOT_AVAILABLE_YET. A field with no stored value has no field_sources row (a row there means a source supplied the stored value, failure class #684); per OD-137 its per-rank answers of that pass are stored on the plan row instead, in `ipo_field_plan.answers`, in the same shape as a witness. Measured after the first change: F-196.

**Clarified 2026-09-25 (independent review of §9; follows from OD-106, OD-107 and §9.2 item 9):** the
"skip" above means "never WRITE", not "never read". A field an admin holds is still asked at the
reads that OD-56 and OD-66 already schedule (a stage change, a new document); the answer is stored as a
witness and, when it differs from the admin value, becomes a suggestion in the admin queue (§9.2
items 8 and 9). It is written only in the one case OD-106 names (a newer, different NSE or BSE date on
an E-1 field). No extra read is scheduled for a held field (OD-65). Without this, items 8 and 9 and
OD-106 could never fire, because the loop would never see the newer value.

**F-200 (2026-09-28):** as measured on `main`, the walk's code does the opposite of this
clarification — an admin-held field is skipped before any source is asked, so no witness is ever
stored for it and items 8/9 and OD-106 cannot fire for any held field. Fixed in #1280 (3f1cc6d7,
main and staging): the walk now reads admin-held fields.

**F-209 (2026-09-29):** the fix in #1280 makes the walk READ a held field again, but the DOC
fetcher answering that read still resolves it from `field_sources`, which on a held field IS the
ADMIN row (the admin save writes that row, §9.2 item 3) — so a held field's read can only ever echo the
admin's own value back, never a document's. Proved red in the item 9 integration test 2026-09-29.
Fix on branch `feat/item9-document-suggestions`: held reads answer from
`document_field_receipts` (OD-91's best document) instead of `field_sources`. See the failure
class `held-read-answered-by-own-admin-provenance`.

### 2.5 When a supplied value is asked for again

The first draft said a correct value is frozen and never re-asked. That is wrong, and it was the
single worst error in the document: a draft prospectus filed in July gives an internally consistent
issue size that passes its check and freezes; the September RHP prints the final, larger number; the
site publishes the July figure for the life of the IPO.

**The rule is not "don't re-ask a correct value". It is "don't re-ask while the evidence still
holds".**

> A field is not re-asked while `chosen_document_id` is still the best available document, of the
> highest-precedence type, for that field.

When a document reaches `EXTRACTED` that outranks the stored one — a higher-precedence type, or the
same type with a newer `filing_date` — every plan row whose `chosen_document_id` it supersedes goes
`SUPPLIED → PENDING` in the same transaction, with `superseded_by` recorded. The next slot re-asks
those fields and the newer document wins.

**OD-91 (2026-09-24, F-164):** "the newer document" is decided by each document's own record of the fields it produced (`document_field_receipts`, written at extraction). A row reopens only when the outranking document's record has the field, and the DOC fetcher credits the best-ranked document whose record has it. Documents extracted before the record existed are not re-read (OD-65), so their rows stay as they are.

**OD-161 (2026-10-02, F-225):** the DOC fetcher takes a document's answer from that record, never from who owns the stored value. When a lower-ranked website owns the column: an equal value credits the document and writes nothing; a different value replaces the website's only when the document outranks it for the field and the value is read from a text page and passes the field's checks (an OCR-only value never replaces; the difference goes to the admin conflicts list); exchange-first timetable fields and ADMIN values are unchanged. A text value that fails the field's checks is not written; the stored value stays (§3.2) and the document's value is listed for the admin under FAILED_VALIDATION with the failed check (OD-62, OD-63, OD-95(b)). **OD-162:** `ipos.lead_managers` read from the document's own cover page is a document answer with a record (OD-91(4) no longer applies to it).

**F-240 (2026-10-03, under OD-161):** An `ipos` or `ipo_details` column that is EMPTY and has no provenance row is answered from the same record: nobody owns the value, so the best in-family document's value is written through the walk's normal write (which records the provenance row). Only a read at or above its document type's re-read floor counts (the floor item 45's re-read uses), and the value must pass the column's real SQL type: a plain non-negative decimal within the column's numeric precision and scale for a numeric column, a whole number for an integer column, greater than zero for a size, price or lot column, a real `YYYY-MM-DD` day between 1900 and 2100 for a date column, an enum member, and for `objectives`, `lead_managers` and `listing_exchanges` a list of the expected items; anything else is not written. Two current family records that the comparator cannot order and that differ are not written. **SPEC CHANGE (reversible, supervisor under owner delegation):** an OCR-only or MIXED value is not written into an empty column, although OD-97(b) says its rule "does not fire on MIXED or unknown" and fires only against a stored text value; reason: with nothing stored and no other source to compare, a value no text page backs would be the first and only value a reader sees (the F-231 class of OCR misreads). It is not listed for the admin either, since nothing is stored to conflict with; the plan row's cause names it. A current read whose record carries no mark (mark unknown) is written, per OD-97(b) ("it does not fire on MIXED or unknown"); a read below its type's re-read floor is never used here, whatever its mark.

**OD-96 (2026-09-25, #993):** a document writes a field only when that field's manifest document family contains the document's type — the same family the DOC fetcher credits with — so a value is never written from a document the fetcher will refuse; the stored value stays (OD-7). Applied to `ipos`; child tables open for owner decision (W-76, W-88).

**Precondition, and it is not optional.** The design cannot inherit this from the September 8th
merge. `decideSupersession` is *specified and unit-tested but explicitly not wired* — the code says
so itself: *"NOT YET CALLED BY THE RUNNER, and deliberately so"*
(`document-state-machine.ts:15-23`), and there is no non-test caller anywhere in `scraper/src`. It
orders by `filing_date`, which is populated on **24 of 256 documents**. So wiring supersession, and
backfilling `filing_date`, are both prerequisites of the pull loop, not parts of it.

Measured again 2026-09-24 (F-164): still unwired, and `ipo_field_plan` has no `superseded_by`
column. On staging 3 SUPPLIED rows (Jindal Supreme, Glass Wall Systems, LCC Projects, all
`company_description`) stay chosen from an RHP after the IPO's PROSPECTUS was extracted, and
`filing_date` is populated on 48 of 345 documents. Check `PULL-FROZEN` (§4) waits on this wiring.

#### 2.5.1 Every trigger that re-asks a field, in one place

The triggers below were scattered across five sections of an earlier draft. An implementer would
have had to assemble them to know when the loop actually runs, which is how a mechanism gets
half-built. They are listed here once, and §2.5's evidence rule is trigger 3 rather than the whole
story.

| # | Trigger | Concrete case | Can it hit a field that already holds a value? |
|---|---|---|---|
| 1 | State is `PENDING` — never supplied | an SME prospectus not yet filed: the price band is asked four times a day and comes back empty | No — nothing to protect |
| 2 | `NOT_AVAILABLE_YET` reclaim | `isin` does not exist before listing; the field stays due and is taken the moment the exchange assigns it | Only a provisional lower-rank value, which is replaced, not blanked |
| 3 | **A better document arrived** (§2.5) | July's draft said the fresh issue was ₹400 cr; September's prospectus prints ₹320 cr after a pre-IPO placement. Every field from the draft returns to `PENDING` | **Yes** |
| 4 | **Scheduled verification** (§3.1) | every supplied field on a live IPO is re-checked against rank 2 weekly; `leadManagers` (578 unresolved conflicts) and `faceValue` (495) every slot | **Yes — the common one** |
| 5 | **A disagreement was found** (§3.2) | Chittorgarh disagrees with the document, so that one value is re-read from that page of that PDF | **Yes** |
| 6 | **The plan was invalidated** (§2.8) | Mopshop stored as `FPO`, corrected to `IPO`: its ranks were resolved for the wrong type, so the plan is rebuilt | **Yes** |
| 7 | **A visible bidding date moved** (S-05) | NSE moves the close date from 2 to 4 September; allotment, refund and credit dates move with it, and the advertisement is never reprinted | **Yes** |
| 8 | **A re-read of the document the DOC rank reads, or a change to the DOC fetcher's answer logic** (OD-171) | the walk asked nityas-gems-and-jewellery-ltd's price band before the price band advert's re-read; the re-read (documents.extracted_at after the last attempt) holds a record of 70, so the row (16 attempts, past the cap) is asked once more and the document credited | Only a non-settled row (PENDING, NOT_AVAILABLE_YET, CHECK_FAILED); a SUPPLIED value is never reopened by a record |
| 9 | **A change to a field's website reader** (OD-245) | the Chittorgarh timetable reader of PR 1910 can read the refund date; the rows the old reader settled EXHAUSTED (Sobo Films, Meta Tech) are asked once more, then the date is stored | Only EXHAUSTED, CHECK_FAILED, NOT_AVAILABLE_YET rows of a listed field attempted before the change; SUPPLIED and NOT_PRINTED are never reopened |

**This is why §2.6 matters.** Triggers 3–7 all reach a field that already holds a good value. Under
the deleted "blank it" rule, a live IPO's price band would disappear because Chittorgarh happened to
be down during a Tuesday-afternoon verification pass. The field keeps its value; only the plan row
records that we could not reconfirm it, and the page states its source and the date it was read (OD-72, which retired
the 2026-09-08 time-threshold marker).

#### 2.5.2 A re-ask must not rewrite an unchanged value

Triggers 3-7 re-ask fields that already hold good values, and trigger 4 does it on a schedule. At
phase-1 size that is **19 IPOs x ~150 sourced fields = roughly 2,850 checks a week**. If each one
wrote, we would produce about **148,000 writes a year of pure churn**, each dragging a provenance
row and a cache invalidation with it.

**The rule (owner decision, 2026-09-08): verification is a read. It writes only when something changed.**

| Outcome of a re-ask | What is written |
|---|---|
| Same value, check passes | **nothing** — only `verify_state` and the timestamp on the plan row |
| Different value from a better document (trigger 3) | the new value, a provenance row, a cache drop |
| Different value from a verification source | no data write — this opens the re-read loop (§3.2) |
| Re-read produces a correction | the corrected value, provenance, cache drop |

**This also protects a signal we would otherwise destroy.** `ipos.updated_at` and
`field_sources.updated_at` must keep meaning *the value changed*, not *we looked at it*. The moment
verification writes on every pass, every freshness check downstream reads noise.

**What already exists, and does not need rebuilding.** Two layers landed in September and the pull
loop uses them rather than inventing a third:

- **A normalised comparison** — `areEquivalent` + `normalizeChosen`
  (`scraper/src/services/data-consolidation-service.ts:919-932`). It exists because Postgres returns
  a numeric as the string `"6800000000.00"` while the scraper holds the number `6800000000`, so
  every re-scrape of an unchanged number used to count as a write. The same comparison now decides
  both the row update and the provenance row, so the two cannot disagree.
- **A row-level gate** — the update is built as a diff and skipped when the diff is empty
  (`scraper/src/services/data-persister.ts:2258`). An earlier version keyed on a counter that never
  counted `listingExchanges`, `registrarId` or `offeringType`, so a resolved registrar could be
  dropped forever.

**One open gap this design inherits, and it stops being cosmetic here.** Walk item **W-106**
(2026-09-03) records that `valueActuallyChanged` is dead on every tested path — a higher-priority
source arriving with an equivalent value is treated as convergence before the check is consulted. It
was filed as *"not a behaviour defect; a misleading counter"* and left open.

Under the pull model that counter is the only thing separating *"verification confirmed 2,850 fields
and nothing changed"* from *"verification rewrote 2,850 fields identically."* **A dead counter makes
the no-op suppression unverifiable**, so W-106 becomes a prerequisite rather than a follow-up, and
check `PULL-NOOP` below is what proves it: writes per cycle divided by fields re-asked per cycle,
which on a quiet day must be near zero.

#### 2.5.3 Computed fields need their formulas audited — no source ranking can catch a wrong one

**Found by the owner, 2026-09-08.** `anchor_investors.lock_in_50_percent_date` and
`lock_in_remaining_date` are computed, not sourced. The live code computes both from the **anchor bid
date** (`scraper/src/scrapers/anchor-investors-scraper.ts:302`):

```
lockIn50PercentDate = bidDate + 30 days
lockInRemainingDate = bidDate + 90 days
```

**The regulation says the clock starts at allotment.** SEBI ICDR 2018, Schedule XIII Part A: 50% of
an anchor's allotment is locked for 30 days **from the date of allotment**, the remaining 50% for 90
days from allotment — the split rule for issues opening on or after 1 April 2022. Verified against
the regulation on 2026-09-08 rather than taken from memory.

**Fixed (row E-anchor-lockin-date, 2026-12-23):** the web computes both dates at read time from
`ipos.allotment_date` (`packages/shared/src/utils/anchor-lock-in.ts`); nothing computes them from the bid
date and the two columns are written empty. An IPO with no allotment date shows "Awaited".

**Measured impact.** ESDS Software: bid 27 Aug, allotment 2 Sep. We publish a 50% lock-in expiry of
**26 Sep**; the correct date is **2 Oct** — **six days early**, on a date traders watch because it is
when anchor shares become sellable and supply reaches the stock. Three more rows carry the same wrong
base and cannot yet be checked because their allotment date is not in yet.

**The general lesson, and it is a gap in this design.** **No source ranking could ever have caught
this.** A wrong formula takes correct inputs and produces a plausible output; every priority rule,
every conflict check and every arithmetic bound in §1 is blind to it, because nothing disagrees.
Sourcing discipline protects every sourced field and does nothing for the **13 computed ones**.

**So computed fields get their own audit, on the same standard as sources:**

| # | Field | Formula | Audited against |
|---|---|---|---|
| 1–2 | `lock_in_50_percent_date`, `lock_in_remaining_date` | `allotment_date` + 29 / + 89 (OD-360) | **SEBI ICDR Sch. XIII Part A — verified** |
| 3–4 | `face_value_multiple_floor/cap` | price ÷ face value | the multiple printed on the advertisement (§A4) |
| 5 | `gmp_percentage` | gmp ÷ price cap × 100 | recomputed, never taken from the source |
| 6 | `issue_price` | `ipos.price_range_max` at listing | the prospectus |
| 7–8 | `listing_gain_percent`, `current_gain_percent` | (price − issue) ÷ issue × 100 | arithmetic on stored inputs |
| 9 | `slug` | `generateIPOSlug(company_name)` | uniqueness + the redirect table |
| 10 | `registrar_id` | FK from `registrar` | the registrars table |
| 11–13 | `listing_performance.symbol` / `company_name` / `listing_date` | copies of `ipos.*` | must equal the source row — a divergence is a defect, not a disagreement |

**Every formula carries the authority it derives from** — a regulation, a printed value, or a stored
input — and a test asserts it. A formula with no cited authority is the same defect as a source rank
with no evidence, which is what this design spent 2026-09-08 removing.

#### 2.5.4 Issue-size components are provisional until the prospectus, and the check runs inside one document

**Amended by OD-123 (2026-09-26):** an IPO whose issue size is held only from a source the manifest does not rank for it (BSE, NSE, MONEYCONTROL), with no stored offer document and no Chittorgarh detail page, stores `NOT_SOURCED` (OD-62, OD-77) instead of that value; the page shows it as not available. A real printed total can come back only through the §9 admin editor, with its source. Applying it to the 7 existing rows is a row repair (data contract).

`ipo_details.pre_ipo_placement` is a boolean. A red herring prospectus says *"Fresh Issue of up to
₹400 crore, subject to reduction by a Pre-IPO Placement of up to ₹80 crore"*; if the placement
happens, the final prospectus prints ₹320 crore. A yes/no records **that** it happened, never **by
how much** — and the issue size feeds market cap, shares at cap and the P/E, which cross-check
against each other and therefore **agree while all being wrong**.

**Measured 2026-09-08: the flag is `false` on 5 IPOs and `null` on 20. It has never once been
`true`** across 25 extractions, which is itself worth checking — a boolean that is never true may be
a detector that never fires rather than a fact that never occurs.

**Two rules, which cost nothing and are needed before the loop runs:**

1. **Issue-size fields are provisional until sourced from a `PROSPECTUS`.** An RHP figure is an
   upper bound (*"up to"*), not a final number.
2. **`fresh + OFS = total` is evaluated within ONE document, never across two.** Comparing a draft's
   fresh issue against a final total fails a correct extraction — and under the deleted blanking
   rule that failure would have destroyed the data.

**This check already fails on production, and diagnosing it (2026-09-09) found two extractor bugs
and cleared the websites of blame.**

Running the check as specified over the rows carrying both components: **six of nine fail.** The
provenance column explains it in one look — **every passing row took its total from the document;
every failing row took its total from a website while its components came from the document.** Two
sources describing the same offer, under no obligation to agree.

**But the websites are right, and our extraction is wrong.** NSE states each offer in words, which
settles it independently:

| IPO | NSE's own wording | Our stored fresh | Reconciliation |
|---|---|---:|---|
| **Kanohar** | fresh Rs 3,000 mn + OFS 11,957,915 shares | **₹60 cr** — wrong, NSE says ₹300 cr | 300 + (11,957,915 × ₹632) = **₹1,055.74 cr = the stored total, exactly** |
| **Glass Wall** | fresh Rs 600 mn + OFS 20,213,722 shares | **₹260 cr** — wrong, NSE says ₹60 cr | 60 + (20,213,722 × ₹182) = **₹427.89 cr = exact** |
| **Pranav** | fresh Rs 3,156 mn + OFS 2,856,869 shares | ₹315.60 cr — correct | implied OFS ₹35.43 cr ÷ 2,856,869 = **₹124/share = its stored cap, exactly** |
| **Prasol** | fresh Rs 800 mn + OFS Rs 4,200 mn | ₹80 cr — correct | 80 + 420 = **₹500 cr = exact** |
| **Karamtara** | fresh Rs 6,750 mn + OFS Rs 2,000 mn | ₹675 cr — correct | 675 + 200 = **₹875 cr = exact** |

**Two distinct defects, and the second is the common one:**

1. **`ofs_issue` is never extracted — all six.** The offer for sale is stated two ways: in rupees
   (*"OFS aggregating up to Rs. 4,200 million"*) and in shares (*"OFS of up to 20,213,722 equity
   shares"*). Neither form is being captured. The share form additionally needs multiplying by the
   cap price, which is where §1's unit discipline applies.
2. **`fresh_issue` is mis-extracted on two of six** — Kanohar reads ₹60 cr against NSE's ₹300 cr,
   Glass Wall ₹260 cr against ₹60 cr. Both are wrong in the *digits*, not the units, so a
   magnitude bound would not catch them. **Only the reconciliation check does.**

**What this says about the design.** The check specified here would have caught all six on day one;
it is not built. And §2.6's rule earns itself again: under the deleted blanking rule, six live IPOs
would have had their issue size destroyed by a check that was correctly failing on a *component*
that was never extracted.

**Asset Reconstruction is still unexplained** — `ofs_issue` ₹732.97 cr against a total of ₹696.06 cr,
a component larger than the whole, with no fresh issue recorded and no NSE symbol to check against.
It needs its own look.

Under §2.6 the pull loop handles these correctly: the check fails, the existing value stays, and an
`EXHAUSTED` row makes the gap visible instead of blanking the field. The data above shows the check
earning its place before a line of it is built.


#### 2.5.5 Two documents of the same type, and what a corrigendum does (OD-30)

**Amended by OD-90 (2026-09-24):** a corrigendum is applied only after admin review. The pipeline turns it into suggestions (field, stored value, proposed value, quoted sentence, page); an admin accepts each as an ADMIN value or dismisses it.

Measured 2026-09-24 (F-158): no extractor reads a corrigendum today. Measured the same day (F-163): of three real corrigenda (Rays of Belief, Skyways, Hy-Tech), only one changes a field a document may write; open for owner decision. CORRIGENDUM is absent from the one extractable-type list, so a stored corrigendum is admitted as NOT_EXTRACTABLE and this subsection has no input yet.

**Follow-up (OD-98, 2026-09-25):** #989 put CORRIGENDUM on the extractable list, but a corrigendum stranded NOT_EXTRACTABLE *before* that fix is never re-admitted by anything, and the document cycle's discovery/extraction candidate set is live-window only — a LISTED IPO past `LIVE_WINDOW_DAYS_AFTER_LISTING` (10 days) is never revisited, so re-admitting the row to PENDING alone would leave it PENDING forever (measured: skyways-air-services-ltd, listed 2026-09-01, 24 days before this decision). OD-98 widens PASS 2 (extraction) only — never discovery — to also consider any IPO holding a stored, never-read, extractable document (PENDING, `purged_unread`=false), regardless of live window. **Amended 2026-12-14 (see the decision row on never-settled LISTED discovery):** a LISTED IPO past the live window with an exchange key and no document and no concluded fetch outcome is also a discovery candidate (the never-settled backlog); everything else here stands.

§2.5 says a better document supersedes a worse one, and `DOCUMENT_PRECEDENCE`
(`document-types.ts:53`) says which type is better: `PROSPECTUS` 100, `BASIS_OF_ALLOTMENT_AD` 90,
`CORRIGENDUM` 80, `ADDENDUM` 75, `PRICE_BAND_AD` 70, `RHP` 50, `DRHP` 10. That table answers "which
TYPE wins". It does not answer the three questions below, and each of them has already produced a
wrong value on a real site.

**Rule 1 — within one type, the later filing date wins, and an old re-extraction never wins.**

> Two documents of the same type are ordered by `filing_date`. A re-extraction of the OLDER one
> **never** overwrites a value that came from the newer one, whatever order the extractions finish in.

The failure this stops is not hypothetical: a re-extraction is triggered by an extractor-version
bump, which fires across the whole corpus at once, so the old document's extraction can land after
the new one's on any given cycle. The guard is that supersession compares `(precedence,
filing_date)` of the SOURCE documents, never the order in which extractions completed.
**Named test:** `same-type-later-filing-wins` — two RHPs, the older extracted second, asserting the
stored value is the newer document's.

**Rule 2 — a corrigendum overrides only the fields it names, and freezes them.**

A corrigendum is not a replacement document. It is a list of corrections, and it usually corrects two
or three fields out of two hundred. So:

> A corrigendum overrides **only the fields it explicitly names**, and those fields are then
> **frozen against every earlier document of any type** until a newer corrigendum or the final
> prospectus arrives.

Without the freeze, the next re-extraction of the RHP quietly restores the number the corrigendum
existed to correct — the RHP still says it, and nothing in a type-precedence table says "except the
bit the corrigendum fixed".
**Named test:** `corrigendum-overrides-named-fields-only` — a corrigendum naming the price band
must move the band and must leave the lot size, the objects and the financials exactly as the RHP
had them; a following RHP re-extraction must not move the band back.

**And what the page shows while the corrigendum is still UNREAD (F-100).** This is not a corner
case: the only corrigendum on production today belongs to an IPO that opens tomorrow, and its state
is PENDING. A corrigendum exists precisely because a published number is wrong, so continuing to
show the old number as confirmed is the one thing the design must not do.

> From the moment a CORRIGENDUM document is **discovered** — before it is downloaded, before it is
> read — every field it could touch is marked **being rechecked** on the page (the grey §2.11
> marker), and the corrigendum is put at the **front of the extraction queue**, ahead of the
> ordinary document budget.

Which fields "it could touch" is unknown until it is read, so the honest scope is the fields of the
document type it corrects: a corrigendum to a price-band advertisement marks the band, the lot and
the dates. Over-marking for a few hours costs a grey line on a page; under-marking publishes a
number we already know to be wrong.

**Rule 3 — the prospectus is terminal, with one exception, and the exception needs a rule the
precedence table cannot express.**

> After the final prospectus, no document changes a document-owned field **except a corrigendum to
> the prospectus**.

Here is the gap, found by reading the table rather than trusting it: `CORRIGENDUM` is **80** and
`PROSPECTUS` is **100**, so on precedence alone a corrigendum filed *after* the prospectus **loses**
— which is the opposite of what the law of the document says. The design's rule is therefore stated
in terms the numbers cannot carry:

- A corrigendum whose `filing_date` is **after** the prospectus's, and which names the prospectus,
  is treated as **precedence 100 + 1** for the fields it names — an amendment to the terminal
  document, not a lower-ranked filing.
- **What decides book-built versus fixed-price is field 34, `ipo_details.issue_type`** — and it is
  populated on **19 of 330 rows** (measured on production, 2026-09-09). So on 311 rows this rule
  cannot currently be evaluated at all. Until the field is filled, an issue with `floor = cap` is
  treated as fixed-price on that evidence alone, and the fallback is written down here rather than
  left for an implementer to invent. §4.6 lists this with the other rules whose input is missing.
- A corrigendum whose `filing_date` is **before** the prospectus is superseded by it in full, as
  the numbers already say.
- **And "terminal" is not terminal for a fixed-price issue.** A fixed-price issue has no RHP: the
  Prospectus is filed with the Registrar of Companies **before the issue opens**, so PROSPECTUS
  (precedence 100) is the FIRST document rather than the last. Read literally, rule 3 would lock
  every later filing out of the ~167 commonly fixed-price SME rows on production from day one. So
  the rule is stated as: **the prospectus is terminal for a BOOK-BUILT issue**; for a fixed-price
  issue it is the baseline, and later filings of any type supersede it normally. A review caught
  this, and OD-46's fixed-price SME walkthrough is where it would otherwise have been discovered.
- **Named test:** `corrigendum-after-prospectus-wins-for-named-fields`, and its mirror,
  `corrigendum-before-prospectus-is-superseded`.

**Where this lands in the build.** All three are **build item 6**, which owns the plan's state
transitions: rules 1 and 3 change the supersession comparator it consumes, and rule 2 adds a
`frozen_by_document_id` column to the plan row. §2.5's precondition still stands: `decideSupersession` is specified and unit-tested but
**not wired**, and `filing_date` is populated on 24 of 256 documents, so ordering by filing date is a
rule this design creates rather than one it inherits.

#### 2.5.6 Document yield and every-source coverage (OD-164)

Owner approval 2026-10-02 of the plan that follows from F-224, F-225 and F-226. It applies to every IPO: all statuses, MAINBOARD and SME, every offering type, every table the manifest ranks DOC for, and every source Appendix A lists. No page value changes by this section alone; it states what the walk, the reader and the checks must do.

**Why it exists (F-224, F-225).** The National Stock Exchange RHP was extracted, yet its record delivered 4 of the DOC-first fields (face value, CIN, listing exchanges, issue type) while the document prints registrar (page 4), book running lead managers (page 2), website and compliance officer (page 1) and objects of the offer (page 112). Across staging, 0 of 77 IPOs got registrar, lead managers, website or objects from a document, and 28,760 child-table rank-1-DOC plan rows have 0 SUPPLIED (19,497 NOT_AVAILABLE_YET, 8,913 CHECK_FAILED, 350 PENDING), because the DOC reader in `field-plan-walk-doc-fetcher.ts` serves only `ipos` and `ipo_details` and the extractor has no cover-block reader. Separately 4,769 plan rows on 77 IPOs are refused as NO_DOCUMENT_PROVENANCE because the fetcher judged the document by who owns the stored value (OD-161). F-226: the walk keeps other sources' answers only for the values it writes; SYSTEM-written values have 516 of 18,396 with witnesses and FILING_PERSISTER 8 of 1,091 (OD-163).

**Behaviour required.**

1. **Every table (a).** The DOC read path covers each child table; a per-row plan row is mapped to its child row by row_key. Answer states for each row: found with a value; the section stated absent by the document (the stated-absence list, e.g. "does not have an identifiable promoter"); row missing; document unreadable. Each table's not-applicable list holds (e.g. risk factors for TENDER and BUYBACK). Adding tables changes the gap key and re-offers rows; they are spent inside the existing per-cycle cap (§2.1 budgets), and the staging proof reads how many drain per day. **An IPO-level child-table plan row (row_key '') is credited, never written** (OD-161(a) "the document is credited, nothing is written"; OD-73; OD-76): its answer is the document's own section record (`field_sources` field `rows`, row_key '', which carries the document lineage; the keyed per-row provenance rows carry none, F-227) plus the stored rows; the plan row becomes SUPPLIED from DOC with that document as evidence and the writer is not called, because the filing persister already stored the rows. Answer states for such a row: found (a family `rows` record and at least one stored row with the column filled) = SUPPLIED, credited; column empty (record present, the column null on every stored row) = CHECK_FAILED transient; stated absent (no stored rows and an open failure whose reason is on the stated-absence list, from a family document) = NOT_PRINTED; row missing (no `rows` record) = CHECK_FAILED transient; wrong family or a record naming no document = CHECK_FAILED transient; unreadable = CHECK_FAILED transient (item 38).
2. **Cover reader (b).** One deterministic reader for the SEBI-mandated cover block of DRHP, RHP and PROSPECTUS (and the price band advert and corrigendum where printed), both layouts: registrar to `registrars.*` and `ipos.registrar`; book running lead managers to `ipo_intermediaries.*` and, by OD-162, `ipos.lead_managers`; company website; compliance officer and contact. The company description stays out (§5.6). Answer states per field: printed value; stated not printed; not found; unreadable.
3. **Objects of the offer (c).** Accepts the real headings ("Requirement of funds and utilisation of Net Proceeds", "Schedule of implementation", "Objects of the Offer"), payload in crore (§1.2 row 27), check F4 (objects plus general corporate purposes about equal net proceeds within 1%, general corporate purposes at most 25%), persisted with provenance. A pure offer for sale keeps the manifest's not-applicable reason.
4. **No silent partial read (d).** A COMPLETED document that delivered far fewer fields than its type gives is reported by the check `doc_yield_per_document`, by document identity. The extraction status set is unchanged (F-183).
5. **No source ignored (e).** For every NO_MAPPING source and field pair a real-page fixture decides: the page prints it, so it is mapped; or it does not, and the owner receives the evidence and a SPEC CHANGE for that pair. A rank or capability change reopens PARTIAL closed-IPO rows (OD-78, OD-82), budgeted. Answer states: value; page states none; page empty; fetch failed; ambiguous match. **OD-167 (2026-10-02):** a pair is removed only after a three-IPO re-check (mainboard, SME, closed) confirms the source does not print it; a field the source serves on another page or feed is mapping work, never a removal.
6. **OCR guards (f).** An OCR amount off by a power of ten against a text or exchange value is flagged (the NSE band read 1.7 and 1.785 against 1,700 and 1,785); an OCR identifier never overwrites a text one (the NSE CIN read ...089769 against ...069769). OD-97 marking keeps an OCR value from winning over a text or exchange value.
7. **One re-read (g).** After items 39, 40 and 46 (the table readers, OD-165: peers, financial statements and ratios, promoters) merge, a single extractor version bump names the changed document types; re-reads stay inside the 3-spawn-per-cycle cap with 1 reserved. First measure how many documents still hold their file after OD-32 purges (unverified; OD-67 noted 46 of 307). The passes visit upcoming IPOs first, then open ones, offer live and just-closed IPOs' final offer documents before other documents (OD-279 as amended), and the purge holds a pending re-read up to the hard cap (OD-279).
8. **Order (h).** The five checks below are built first (staging-is-the-release-gate R3). All of it is proven on staging; no production deploy or write (OD-146).

**The five planned checks** (registered as `notCoveredByThisManifest` in `docs/reviews/detection-checks/` until `scripts/audit-detection-floor.mjs` implements each):

| Check id | Reports, by identity |
|---|---|
| `doc_yield_per_document` | fields delivered per COMPLETED offer document against the fields its type should give (NSE RHP: 4 receipts would FAIL) |
| `doc_rank1_unanswered_with_offer_doc` | rank-1 DOC plan rows left unanswered while a COMPLETED offer document exists, by IPO |
| `witness_missing_on_stored_value` | a stored value whose listed sources have no recorded answer, by IPO and field |
| `listed_source_never_asked` | a source and field pair Appendix A lists that is never asked or has no mapping (extends the coverage-gap baseline) |
| `ocr_amount_magnitude` | an OCR amount off by a power of ten against a text or exchange value |

F-231 records a price-band advert whose pattern let an optional currency-glyph slot swallow the leading digit (glass-wall-systems-india-ltd 172-182 stored as 72-82; 18 of 76 staging adverts read differently once fixed, PR #1483); no decision changes (#1477).

The owner's offer-document test of 2026-10-03 (NSE DRHP d88fad44, 164 manifest fields read from the PDF: 100 printed, 6 recorded from the document, 94 missed) traces the misses to six classes, each open with no decision change: F-241 (a document's own record, OD-91, covers only `ipos` and `ipo_details`), F-242 (about 20 readers run only for price band adverts although DRHP, RHP and PROSPECTUS are in that family), F-243 (multi-column cover text breaks the lead-manager and registrar readers, item 39), F-244 (the DRHP rule also blanks price-independent share counts), F-245 (a DRHP's filing date is written to the RHP row, which can mis-order supersession, OD-30) and F-246 (fields with no reader at all, extends F-225).

Baselines at the time of writing (staging, 2026-10-02, read-only): 28,760 child-table rank-1-DOC rows with 0 SUPPLIED; 4,769 plan rows on 77 IPOs carrying NO_DOCUMENT_PROVENANCE at ~13:15 IST (5,995 at the morning measurement in F-225, before the day's data slots re-walked rows); 0 of 77 IPOs with cover fields from a document; 20,008 of 20,532 stored values without other-source answers. Evidence: F-224, F-225, F-226; issue #1454. Build items: §7.1 items 37 to 46. The design is not ready for release while those items are NOT BUILT (staging-is-the-release-gate R0, OD-146).

### 2.6 When all three sources fail

The first draft said: write null with a reason, never leave a stale value. **That is deleted, for
two reasons.**

It is not implementable through the writer this design keeps. When the incoming value is null and a
value is stored, `consolidatedUpsertIPO` returns the stored value with reason `NO_INCOMING_VALUE`
and logs nothing (`data-consolidation-service.ts:1063-1080`). A null cannot pass through it. The
plan would record `EXHAUSTED` while the stale value kept serving — a silent divergence between what
we believe and what the site shows.

And it is dangerous even if it worked. Any check that is wrong for a class of IPO would delete that
class's correct data. That is not hypothetical: the first draft's `face_value ∈ {1,2,5,10}` is wrong
for an NCD at ₹1,000, and `listing ≤ close + 3 working days` is wrong for anything that listed
before December 2023.

**The rule instead:**

> A field that currently holds a value which passed its check is never blanked. `EXHAUSTED` marks
> the plan row, not the data. A field that has never held a value stays absent.

**Owner decision, 2026-09-08:** confirmed, **with a staleness marker on the page**. **Superseded 2026-09-23 by OD-72:** the time-threshold marker is retired, because after OD-65 a settled value is never re-confirmed by design, so age says nothing about correctness; the page states the source and read date instead. A value we could
not reconfirm keeps serving, but once the gap passes the threshold the page shows *last confirmed on
<date>* rather than presenting it as current. That gives the honesty of blanking without the
destruction — nothing vanishes, and nothing pretends to be fresher than it is.

An `EXHAUSTED` row on a live IPO is a visible gap with an owner (§4), not an edit.

### 2.7 Admin overrides

An admin value outranks everything. The first draft stored the field as `NOT_APPLICABLE`, which made
the override a one-way door: clear it, and the field is frozen out of the loop forever, invisibly.

`NOT_APPLICABLE` is **derived, not stored** — the walk checks for a live protection row each time it
reaches the field. Clearing the override returns the field to the loop automatically.

**Amended by OD-121 (2026-09-25), SPEC CHANGE:** an admin never "clears back to the loop". An admin
DELETE saves an admin empty value that holds like any other admin value, and a source's value comes
back only when an admin picks it. Newer values still reach the admin as suggestions (§2.4
clarification) at the reads OD-56 schedules. **Caveat:** an IPO the walk no longer reads -- listed more
than `LIVE_WINDOW_DAYS_AFTER_LISTING` (10) days ago (OD-98), and the listed IPOs OD-78 leaves unwalked --
receives no newer value, so there the admin's value or empty is final unless an admin changes it. The
only system releases of an admin hold are a relaunch (OD-120) and a newer E-1 exchange value (OD-106,
OD-117).

**Amended by OD-106 (2026-09-25):** one exception to "outranks everything". For the E-1 timetable fields
other than `ipos.status`, a NEWER date from NSE or BSE that differs from the admin value replaces it,
and the admin is alerted with the IPO and both dates, because a stale close date on a live IPO is the
worst error this site can make (E-1). Every class D field keeps the rule unchanged (OD-102).

### 2.8 When the plan itself is wrong

The ranks are resolved per IPO type. If the type is corrected, the ranks are wrong and nothing in the
first draft rebuilt them.

**Measured: no IPO has ever had a committed type change** — across all 327 rows, no stored previous
value of `offering_type` or `segment` differs from the current one. But **a wrong type that is later
corrected has happened**: Mopshop Distribution Ltd was stored `FPO` on Moneycontrol's word against
Chittorgarh's `IPO`, logged the same disagreement 24 times, and was corrected by hand to `IPO`/`SME`.

So `offering_type`, `segment` and `listing_exchanges` are **plan-invalidating fields**: a write to
any of them drops and rebuilds that IPO's plan rows, keeping values whose rank-1 source is unchanged. A still-applicable value whose rank-1 source changed is also kept, and listed in the admin queue as
"source no longer first" until the new rank-1 source answers (OD-142); that answer replaces the kept value even where the write-priority matrix ranks the kept value's source higher (OD-144).

**Phase-1 precondition: three IPOs have no segment, and our own data already answers it.**

`CENTURY BUSINESS MEDIA`, `OM GALAXY` and `RAKSAN TRANSFORMERS` are UPCOMING with
`segment = NULL`. No rank set resolves for them, because SME and mainboard carry different
lot-value checks — so the walk cannot run on them as they stand.

They do not need a source. **The minimum application value separates the two segments cleanly**,
because SEBI sets it: a mainboard lot is about ₹15,000, an SME lot is about ₹1,00,000–1,50,000.
Measured across the 262 IPO rows that carry both a lot size and a price cap:

| Segment | IPOs | Median lot × cap | Range |
|---|---:|---:|---|
| MAINBOARD | 94 | **₹14,880** | 100 – 360,000 |
| SME | 168 | **₹127,600** | 10,000 – 150,000 |
| **The three unknowns** | 3 | **₹118,400** | 109,200 – 144,000 |

All three sit inside the SME band and roughly **eight times** the mainboard median, and all three
are BSE-only, which no mainboard IPO of that lot value would be. They are SME.

**The rule:** when `segment` is absent, infer it as SME if `lot_size × price_range_max ≥ ₹50,000`
and the IPO lists on a single exchange; otherwise MAINBOARD. Record the inference in provenance as
a derived value, never as a scraped one, and let a later document or exchange value overwrite it
under S-05. Flag any IPO where the inference and a sourced `segment` disagree — that combination
means one of the two is wrong and it is exactly the Qualiance false-alarm shape.

**The data repair itself is a production write and is the owner's call** (finding F-40); the design
only states the rule.

### 2.9 Statuses outside the three the first draft named

The first draft's tiers covered UPCOMING, OPEN, CLOSED and LISTED. The enum has six
(`packages/shared/src/db/schema.ts`, `ipoStatusEnum`). A phase-1 IPO can become either of the other
two at any time:

**Owner decision, 2026-09-08.**

- **POSTPONED — not terminal, it comes back.** Stays in scope at the normal four-slot cadence. A
  relaunched issue almost always carries a revised price band and a new window, so **its
  document-sourced fields are invalidated the moment the relaunch filing arrives** (§2.5 trigger 3)
  — the old terms must not survive the relaunch. **This includes admin values (OD-120)**: they are
  cleared with the rest, kept in the audit trail, and listed in one alert with a re-apply option.
  *Clarified 2026-10-01 (supervisor, spec-conformant): the POSTPONED transition time is
  ipos.postponed_at, stamped at the status write; unknown means no automatic clear and the IPO is
  listed for the admin.* (#1304 M1: a database trigger stamps it on the database clock on every write
  that moves status to POSTPONED; `scraper/scripts/backfill-postponed-at.ts` fills older rows from the
  status provenance row; the nightly check `d_postponed_at_unknown` is the admin's list.)
- **How WITHDRAWN is set (OD-388).** An exchange's own withdrawal notice; an admin or `correct-field` on an official notice; or the daily step, on the facts in OD-388, for IPOs closed within the last 7 days.
- **WITHDRAWN — terminal.** The walk stops. **Existing values are kept as a record**, because
  someone who applied wants to see what they applied to. The page **stays at its URL** with a clear
  withdrawal notice rather than redirecting — people who applied will search for it. **GMP and
  subscription polling stop**, because a withdrawn issue with a ticking grey-market premium reads as
  live and is actively misleading. And the IPO **leaves the §4 denominators**, so a dead issue does
  not drag the coverage numbers of the live ones.

Neither status appears on production today, but `document-cycle.ts` reserves a slot every cycle for
the withdrawal purge path, so both occur.

**Built 2026-09-30 (#1298, #1345; F-208 recorded the gap).**
- *Status.* POSTPONED is not in `TERMINAL_IPO_STATUSES` (`scraper/src/services/data-consolidation-service.ts`;
  WITHDRAWN and DELISTED stay terminal). A stored POSTPONED is kept against every non-ADMIN write (reason
  `POSTPONED_KEPT_NO_RELAUNCH`) until a relaunch filing (OD-139) has arrived since the postponement; then
  the IPO's listing exchange (NSE/BSE) reporting a non-POSTPONED status replaces it and the forward-only
  ladder (#1256) takes over. The evidence (`readPostponedRelaunchState`,
  `packages/shared/src/services/relaunch-admin-clear.ts`) is a `Relaunch Filing` / `Relaunch Cleared` audit
  row or an OD-83 / OD-86 SUPERSEDED source key newer than the postponement time (ipos.postponed_at, #1304); a failed read keeps
  POSTPONED. A second postponement needs a new relaunch. The legacy fallback write door keeps POSTPONED.
- *Invalidation, then refill.* At the relaunch filing, in one transaction with item 27's admin clear
  (OD-120): every non-admin value with provenance source `DRHP` on a document field of a one-row table, set
  before the relaunch started, is emptied (a NOT NULL column keeps its value), its provenance removed and
  its plan row re-asked; identity (company name, symbol, CIN, ISIN) and E-1 fields are kept; the multi-row
  document lists (promoters, peer companies, intermediaries, risk factors, financial statements) lose the
  rows and provenance written before the relaunch unless an admin holds the list; NOT_APPLICABLE document
  plan rows reopen, and on an exchange-record or merge relaunch the RHP / PROSPECTUS / PRICE_BAND_AD rows
  reopen too. One `Relaunch Filing` audit row records it. Order per trigger: an offer document is judged
  against the values stored BEFORE it writes (a dry run of the persister gives its receipt), the
  invalidation commits, then the document's values are persisted (two transactions: the persister writes
  through the process-wide pool, which would wait on the clear's row lock; a failed persist leaves the
  fields empty and re-asked, and the retry is idempotent). The completion transaction's clear runs again
  as a second layer and keeps every value written after the relaunch started. An OD-86 relaunch merge with
  a POSTPONED side runs the invalidation inside the merge transaction before the carried values are
  written, refills the emptied `ipos` fields from the newer record, and never carries the postponed row's
  document values; such a merge is refused unless the caller passes the document-field test.
- *Documents.* A POSTPONED IPO is no longer treated as withdrawn by the document cycle
  (`deriveIssueShape`, the purge path): its plan stays open, and after a relaunch the RHP is hunted again.
- *Not built:* the OD-86 unmerge does not restore values the merge's relaunch invalidation emptied.

### 2.10 What this needs that does not exist yet

Stated plainly, because the first draft buried the largest piece of work inside a sentence saying
nothing changes.

`consolidatedUpsertIPO` consolidates **`tableName: 'ipos'` only**
(`data-consolidation-orchestrator.ts:187`). The eight child tables — `ipo_details`,
`financial_statements`, `ipo_valuation`, `ipo_risk_factors`, `promoters`, `anchor_investors`,
`ipo_intermediaries`, `peer_companies` — are written by `persistFilingExtraction` through their own
repositories, with no priority resolution and no `field_sources` rows. That is *why* they measure as
100% document-sourced: nothing else writes them.

**162 of the 194 fields therefore have no consolidated writer at all.** Extending the consolidation
contract to those eight tables is a first-class piece of work and a hard prerequisite of the walk —
without it, the loop has nowhere to write 84% of what it extracts.

---

### 2.11 What the reader sees (OD-39, OD-40, OD-41)

**Amended by OD-109 (2026-09-25):** for an admin value the line names the source the admin picked
(with that source's read date), or reads "Checked by the IPODhan team, <date>" for a typed value; it
never says "correction" and never shows an admin's name.

**Amended by OD-124 (2026-09-26):** a LISTED IPO in a listing view shows its listing gain as a signed, colour-coded percent; a missing value shows nothing, never 0% (met by the listing table, see the OD-124 row).

**Amended by OD-125 (2026-09-26):** IPODhan publishes no opinion reviews of IPOs; the review pages and routes and the never-invoked review writer are retired. The IPO score widget stays, on the same scale as the live score API. Anchor investors are facts and stay on the IPO page.

Everything above this point is about getting the right number into the database. This section is
about the only part a reader ever meets. It exists because the design had a measurable hole: the
system already records where every value came from and when it was last confirmed, and **not one
pixel of that reaches the page**.

**What exists, and what does not — measured, not assumed.**

| Piece | State today | Citation |
|---|---|---|
| A per-field provenance record | **exists and is populated** — `field_sources` (`packages/shared/src/db/schema.ts:1376`) | — |
| A repository to read it | **exists** — `FieldSourcesRepository` (`web/lib/repositories/field-sources-repository.ts:53`), including `getIPOSourceMap(ipoId)` (`web/lib/repositories/field-sources-repository.ts:143`), which returns exactly the per-field summary a page needs | — |
| Any page or component that reads it | **DOES NOT EXIST.** A search of `web/app` and `web/components` for that repository returns zero hits; only two scripts and the integration tests import it | measured 2026-09-09 |
| A confidence badge | exists — `ConfidenceBadge` (`web/components/ipo/ConfidenceBadge.tsx:32`) renders HIGH / MEDIUM / LOW. It says how sure we are; it never says **who told us, or when** | — |
| A "last confirmed" marker | **DOES NOT EXIST** in the UI. §2.6 writes the staleness state; nothing displays it | — |

So the read side is not a new capability. It is a **wire that was never connected**, and OD-39 is
the instruction to connect it.

Measured 2026-09-24 (F-166, issue #999): the time shown with a live BSE figure is wrong at the
source today. BSE's `Maxdt` is an IST clock time read as UTC, so intraday BSE-only figures are
dropped as "future" (465 skips on prod) and the 17:00 day-end figure is stored as 22:30 IST. The
OD-72 line "Subscription as at ..." is only as true as that parse, so the fix lands before the
line is trusted for BSE-only IPOs.

#### The component (OD-39)

One shared component, rendered under each key-facts block on the IPO detail page:

> **From the offer document, confirmed 6 September 2026**

- **Where the words come from:** `chosen_source`, `chosen_document_type` and the read date
  `chosen_confirmed_at` on the plan row (§2.3), stamped when the row is recorded SUPPLIED with its
  evidence (OD-93; `updated_at` is not that date, because any write to the row moves it; rows
  already SUPPLIED with a source were backfilled from `last_attempt_at`, the same write's instant). Read by
  `IpoFieldPlanRepository.getIPOProvenanceMap` (`web/lib/repositories/ipo-field-plan-repository.ts`) —
  one query per page, not one per field. A row supplied before the read date was stored names its
  source with no date, and a block shows a date only when every field in it has one (OD-72: no
  fabricated date). The words are *"From the offer document, read 21 Sep 2026"*, in IST. Only official sources are named (offer document, NSE, BSE); any other source shows *"Updated 21 Sep 2026"* with no site name (OD-258).
- **A live figure shows the time of the figure (OD-72):** *"Subscription as at 10:30 PM, 22 Sep"*,
  from the source's own observation time (`subscriptions.timestamp`), in IST.
- **A missed live slot is an admin alert, not a public label (OD-72, OD-93):** a bidding IPO with
  no subscription figure dated inside one of the 20 half-hour live slots (10:00 to 20:00 IST, the last being the 19:30 scan, D297; weekdays
  that are not market holidays) is named, with its first missed slot, in one admin alert per IPO per
  IST day, and every missed slot appears in one end-of-day summary; every wake judges every ended slot
  of the day, so a skipped wake is still judged. F-165 measured the
  need on staging: 9 of 19 bidding IPOs had no figure inside the 14:00 IST slot on 2026-09-24.
- **RETIRED by OD-72 (2026-09-23) — kept here as history:** ~~A stale value says so, in grey:~~ *"last confirmed 28 August 2026, being rechecked"*. That is the
  §2.6 state finally becoming visible: a value we could not reconfirm is kept and marked, never
  blanked.
- **A conflict stays admin-only.** An unresolved disagreement (§3.4) is not shown to the public. A
  reader cannot act on "two sources disagree"; showing it converts our internal uncertainty into
  their doubt about every other number on the page.
- **The cache key it lives under, and the one it must NOT use:** the detail page's real key is
  `getIPOBySlugKey` — that is what `IPORepository.findBySlug` caches under
  (`web/lib/repositories/ipo-repository.ts:389`). `getIPODetailKey` exists in
  `web/lib/cache/cache-keys.ts:47` and looks like the obvious choice, but its only caller is an
  admin edit route (`web/app/api/admin/ipos/` — the per-id route handler, line 298) invalidating a
  key nothing populates. A revalidate that drops the wrong key is a correction that never reaches the page, so
  the design names the key rather than the function that sounds right. TTL is
  `CacheTTL.IPO_DETAIL = 900` seconds (`web/lib/cache/cache-keys.ts:16`). **Wording fixed by OD-93:**
  the provenance map is a second cached read beside the page payload, under its own slug-keyed key
  `getIPOProvenanceKey(slug)` = `ipo:fieldplan:provenance:<slug>`, and the OD-40 call drops it
  together with `getIPOBySlugKey`; an earlier draft said the line was part of the page payload, which
  the built page does not do.

#### Making a correction visible within the cycle, not within the hour (OD-40)

A correction written at 14:20 can currently sit unseen behind **two** independent timers: the Redis
entry for the detail page (15 minutes) and Next's own page cache. The home page sets
`revalidate = 300` (`web/app/page.tsx:28`); the IPO detail page sets **no `revalidate` at all** —
grep for `export const revalidate` under `web/app/ipos/[slug]/` returns nothing — so its rebuild
behaviour is Next's default rather than a decision anyone made. Publishing a fix and having the page
keep the old number for the rest of the afternoon is the failure this rule closes.

> At the end of a cycle that wrote published fields, the writer drops the Redis keys for the touched
> IPOs **and then calls one authenticated endpoint on the site with the touched slugs**. The endpoint
> revalidates those IPO pages and the list pages. **One call per cycle**, not one per IPO or per
> field.

- **The endpoint is new.** A search of `web/` for `revalidatePath` / `revalidateTag` / `/api/revalidate`
  returns **zero** matches: nothing in this application has ever revalidated a path on demand.
- **Authenticated**, because an unauthenticated revalidate endpoint is a free way for anyone to make
  the site rebuild every page on demand.
- **The touched slugs survive a restart (OD-93).** They are mirrored into one Redis set; a crash
  between a write and the end-of-cycle call leaves them there, and the next cycle's one call sends
  them with its own.
- **Failure is not fatal.** If the call fails, the timed rebuild still applies and the correction
  appears on the next natural revalidation; the failure is logged with its cause
  (`signal-ownership.md` R6), never swallowed.
- **The detail page also gets an explicit `revalidate`**, so its fallback behaviour is a stated
  number rather than a framework default.

#### After a merge, the old page must not outlive the merge (OD-41)

An automatic merge (§2.3.3.1) retires a slug. Three rules — and after reading the code for the
item-21 build card, **all three are already true**. This subsection is therefore a statement of what
must not regress, not a list of work. That is worth saying plainly: a design that invents work
already done costs an implementer a day and costs the reader their trust in the rest of it.

| Rule | State today |
|---|---|
| **A permanent redirect from the retired slug** | **already true.** `web/app/ipos/[slug]/page.tsx:233` calls `permanentRedirect()` — a real 308, deliberately not `redirect()`, which Next 15.5.4 serves as a 307. The design keeps it and names it rather than reinventing it |
| **The sitemap contains live rows only** | **already true, and worth stating.** `web/app/sitemap.ts` reads every IPO (limit 1000) and excludes any slug present in `ipo_slug_redirects` (`web/app/sitemap.ts:79`). It is built on request, not at build time (`web/app/sitemap.ts:14`) |
| **A canonical tag on every IPO page** | **already true.** `web/lib/seo/metadata.ts:203` sets `alternates.canonical` to `/ipos/<slug>` for every IPO page, and the detail page's `generateMetadata` (`web/app/ipos/[slug]/page.tsx:130`) uses it. A first draft of this section said it did not exist, because it grepped the page file rather than the metadata helper the page calls — absence in one file is not absence. This item does no work here |

The sitemap is regenerated as part of the OD-40 call, so a merge is reflected in the sitemap on the
same cycle rather than up to 15 minutes later.

#### The post-listing price, on the page (OD-29)

The column already exists: `ipos.current_price` `numeric(10,2)`
(`packages/shared/src/db/schema.ts:329`) with `current_price_updated_at`
(`packages/shared/src/db/schema.ts:332`). So the as-of stamp OD-29 requires is not a schema change —
it is a column nobody displays. The page shows the price **with that timestamp and the word
"delayed"**, and when the 90-day window has closed it shows the last value with its date rather than
an empty space.

## 3. What happens when sources disagree — the re-read loop

### 3.1 Why this cannot be left to chance

We already detect disagreements: `data_conflicts` holds 31,014 rows, **2,398 unresolved**, including
all 578 `leadManagers` conflicts and 495 of the `faceValue` ones. Nothing consumes them.

But a conflict row is only written when a *second* source arrives and disagrees. Under §2.4 a
supplied field is not re-asked, so no second value is produced, so no conflict is written — the
first draft's re-read loop could never have fired on exactly the fields it was meant to protect.

**So verification is scheduled, not accidental.** `verify_due_at` on the plan row: every supplied
field on a phase-1 IPO is checked against its rank-2 source at least weekly, and the fields with
standing conflict counts — `leadManagers`, `faceValue`, `registrar` — every slot.

### 3.2 What happens on a disagreement

**Amended by OD-131 (2026-09-27), clarifies OD-75:** a value the write path refused (sanitizer or validation) was never set. No provenance row is written for it, and an existing provenance row whose value is not stored never makes the source's next valid value a "changed own value"; that value is a first write.

**Amended by OD-180 (2026-12-13):** until an IPO lists, CHITTORGARH may replace its own earlier `issue_size`, `fresh_issue` and `ofs_issue` with a newer read (Steamhouse Rs 425 cr -> Rs 414 cr); from LISTED on the value is frozen. Nothing else in the table above changes.

**When a field is settled (OD-73, 2026-09-23).** OD-65 closes a settled field to later website
changes; this is what "settled" means. A field is settled once the best-ranked source seen so far has
set it. After that:

| Incoming | Rule | Real case (staging, week to 2026-09-23) |
|---|---|---|
| the same value again | no write, no provenance re-stamp | Adroit Industries price band 126 -> 126; 17 IPOs rewritten in 24 h, none changed |
| a different value from a HIGHER-ranked source | replaces it | Vivekanand Cotspin issue size BSE Rs 19.2 cr -> CHITTORGARH Rs 22.2 cr (the only real change that week) |
| a different value from an equal or lower-ranked source | ignored for the page; recorded in the admin conflicts list | none that week |
| the SAME source changing its own earlier value | ignored for the page; admin conflicts list under its own named reason, never an alert (OD-75) | none in 30 days |
| a new date from the exchange (postponement) | updates the same row (OD-35) | none that week |
| status, subscription, listing-day prices | never settled; OD-19 refresh slots | refreshed every slot |


```
1. re-fetch the winning document's bytes and re-hash them
2. re-extract only this field, at the recorded page first
3. write an extraction receipt: sha256 computed now, extractor run id, page, timestamp
4. compare:
     same value, check passes -> the document is confirmed; mark the other source
                                 wrong for this field; resolve the conflict
     different, check passes  -> the first extraction was wrong; write the correction
     different, check fails   -> leave the stored value; do not adopt the other source
5. still disagreeing after the bound -> unresolved_disagreement, and it becomes visible (§3.4)
```

**The website's number is never adopted.** That is the whole instruction behind this design.

**But that claim is only safe if the re-read really happened.** If the file is gone and the
re-download fails, an implementation could fall back to the cached extraction, return the same wrong
number, and record "verified against the document" — confirming a wrong value forever and then
defending it against the source that was right. **That is why step 3 exists: a re-read counts only
if it produced a receipt with a hash computed from bytes on disk during this cycle.** No receipt, no
verification.

### 3.3 What stops it looping

| Bound | Value |
|---|---|
| Re-reads per (IPO, field, document `sha256`) | **2** — a third attempt on the same bytes cannot give a different answer |
| Re-reads per document per day | **1** — all of a document's disputed fields are re-read together |
| Re-reads per IPO per slot | **1** |
| Reset | a new `sha256`, or a higher-precedence document type |

Keying on the bytes rather than a retry counter is what makes "we already tried this" a fact about
the evidence instead of a number someone can reset.

### 3.4 Where an unresolved disagreement ends up

`unresolved_disagreement` on the plan row; a line in the nightly report with both values and both
sources, by IPO and field name; and — for a phase-1 IPO — a GitHub issue, because a live IPO with a
disputed price band is a user-facing defect.

---

## 4. How we would know it worked

**The rule this section is built on.** The old version of it opened by warning that a check counting
all-time rows can never alarm on a collapse — and then made the same mistake one level down, by
using ratios whose *denominators* are produced by the machinery under test. If a document type
mis-resolved, fewer fields counted as document-owned, the denominator shrank, and the score went
**up**. The worse the extraction, the better the number.

So every check below obeys four rules:

1. **A named denominator floor, asserted first.** A ratio whose denominator moved more than 5%
   overnight reports UNVERIFIABLE, never PASS.
2. **A type-independent denominator.** What the document *should* print for this offering type — a
   fixed constant — never what the document that happened to resolve says it prints.
3. **An id, an emitting script, and a line in the nightly report** that the existing delta consumer
   reads. A line in a process log is not detection.
4. **Failures resolve to identities.** Never "12 failed" — always which IPO and which field.

| id | What it asks | Healthy | Alarms when |
|---|---|---|---|
| `PULL-PLAN` | plan rows per IPO = the committed manifest, and the manifest hash is unchanged | equal | any mismatch, or a manifest hash that moved without a commit |
| `PULL-WALK` | every phase-1 IPO walked this slot | 19 of 19 | fewer than all, twice running — **and separately, phase-1 count ≥ 1** |
| `PULL-YIELD` | of the fields the offer document should print for a mainboard/SME IPO, how many round 1 supplied | rising toward 100% | falls, **or the denominator moves more than 5% overnight** |
| `PULL-EXCUSED` | `NOT_PRINTED` count per (IPO, document type), NEW vs yesterday by name | stable | a document's excused set grows at all — this is what catches a mis-resolved type |
| `PULL-EXHAUST` | `EXHAUSTED` rows by (IPO, field, reason), NEW vs GONE vs SAME | shrinking | any NEW one on a phase-1 IPO |
| `PULL-NOOP` | writes per cycle ÷ fields re-asked per cycle | near zero on a day with no filings | rises without a matching document arrival — verification is rewriting unchanged values |
| `PULL-NOBLANK` | fields that went from a value to absent this slot | **0** | any non-zero — this is the guard on §2.6 |
| `PULL-WRITE` | plan rows marked `SUPPLIED` whose write returned `skipped` | **0** | any non-zero |
| `PULL-FROZEN` | `SUPPLIED` rows whose `chosen_document_id` has been superseded | **0** | any non-zero — the guard on §2.5 |
| `PULL-ADMIN` | fields skipped for admin reasons with no live protection row | **0** | any non-zero — the guard on §2.7 |
| `PULL-TYPE` | plan rows whose resolved ranks do not match the IPO's current type; IPOs with a null segment | 0 / 0 | any non-zero |
| `E1-SOURCE` | for the nine E-1 fields, `field_sources.source` is never `DRHP` | true | any E-1 field written by the document path — **asserts the outcome, not the declared intent** |
| ~~`REREAD-RECEIPT`~~ | **RETIRED 2026-09-21 by OD-65** — measured a re-read loop that is now explicitly not wanted ("one IPO, one round of document read"), was never built (zero `reread` hits in `scraper/src`), and whose §3.2 receipt premise contradicts OD-32's 7-day file purge (#853). No replacement: the behaviour is withdrawn, not moved | n/a | n/a |
| ~~`REREAD-VERDICT`~~ | **RETIRED 2026-09-21 by OD-65** — same reason as `REREAD-RECEIPT` | n/a | n/a |
| ~~`REREAD-LATENCY`~~ | **RETIRED 2026-09-21 by OD-65** — same reason as `REREAD-RECEIPT`. Also mis-sized from the start: scoped from "578 leadManagers conflicts"; the real count after removing same-source rows, null-on-one-side rows and byte-identical values is **1 on staging, 2 on prod** | n/a | n/a |
| `CHECK-ROSTER` | every id above appears in tonight's report | all present | any missing — **a check that crashed must not read as "no findings"** |

`CHECK-ROSTER` exists because the current delta consumer parses only PASS and FAIL: a check that
throws vanishes from the output and is reported as GONE, printed as "no new findings", exit 0. A
check that dies would otherwise look like an improvement.

**None of this is evidence until it has run against real data.** The first proof is a staging slot
whose log line names a counter that moved — `PULL-YIELD` rising and `PULL-EXHAUST` falling on the
same night. A passing unit test is not proof, and neither is a clean read taken immediately after a
repair.

---

### 4.5 The test corpus, and why a fixture without provenance is not evidence (OD-43)

Every check in §4 is only as good as the data it runs against. This design's own history is the
argument: the round that produced it found **51 wrong source ranks**, each built on a confident
sentence about a page nobody had fetched. A test fixture with no record of where it came from is the
same failure wearing a filename.

**Half of this is already built, and the design has to say so.** A first pass at this section
counted "carries a URL or a date in its first lines" and reported 13 of 55 — which measured the
wrong thing. The repository already has a **fixture-provenance gate** (`scripts/ci/require-fixture-provenance.mjs`,
T-518), wired into the PR gate, with a real convention: a sibling `<file>.meta.json` carrying
`sourceUrl` and `capturedAt`, plus, for an HTML fixture, a check that the page's OWN embedded
company name matches both the meta and the filename. It exists because a captured page filed under
one company's name turned out to be another company's page, and a test asserting against it passed.

**What is measured, 2026-09-09, by running the gate rather than by counting bytes:**

| | Count |
|---|---:|
| Fixtures the gate scans | **53** |
| New provenance violations | **0** |
| Fixtures grandfathered in `config/fixture-provenance-baseline.json` (shrink-only) | **53** |
| PDFs committed to the repository | **0** |

So the rule is enforced for every NEW fixture, and **every existing one is still exempt**. The
backlog is the whole corpus, and the baseline is shrink-only, so it can only ever get better.

**The rules (OD-43).**

| Rule | What it means |
|---|---|
| **One directory per source** | `scraper/tests/fixtures/<source>/…` — `nse/`, `bse/`, `sebi/`, `chittorgarh/`, `investorgain/`, `registrar/`. A file's directory says who served it, so a source's whole shape can be re-captured in one pass |
| **A header on every fixture** | already the convention and already gated: a sibling `<file>.meta.json` with `sourceUrl`, `capturedAt` and either `company` or `pageType`. For an HTML fixture the page's own company name must match both the meta and the filename (`scripts/ci/require-fixture-provenance.mjs`). This design adds nothing here except the instruction to drain the baseline |
| **PDFs are never committed** | the extracted **text** plus the PDF's sha256 goes in, and the PDF does not. This is the same rule as OD-32 seen from the other side: the words are the evidence, the bytes are a working file |
| **A weekly live shape check, per source** (`CORPUS-SHAPE`) | one scheduled job re-fetches the live page behind each fixture and compares its SHAPE — the labels and the structure the extractor depends on, never the values, which are supposed to change. On a difference it files an issue naming the source, the fixture and the label that moved |
| **The 53 grandfathered fixtures are backfilled or deleted** | one pass down `config/fixture-provenance-baseline.json`: if the source page can be re-fetched and still matches, the `.meta.json` is written from that fetch and the baseline entry drops out; if it cannot, the fixture is deleted and its test re-pointed at a fresh capture. There is no third option — an unattributable fixture stays a liability forever, and the baseline is shrink-only precisely so that the list cannot grow while nobody is looking |

**Why the weekly check earns its cost.** The alternative is discovering a markup change when a field
silently stops being extracted, which is exactly the class this whole design exists to stop. The
check is a handful of HTTP requests a week, and it fails *loudly*, on a shape, before any value on
the site is wrong. It is registered under OD-42 with a named consumer, like every other check.

### 4.6 Every rule names the field it needs, and what it does when that field is empty

This section exists because four edge-case walkthroughs and a second review round arrived at the same
conclusion from different directions, and it is the most important thing this design learned about
itself:

> **The rules are well written one at a time, and several of them cannot run at all, because the
> field they key on is empty on production.**

A rule whose input is absent does not fail loudly. It silently does nothing — which is
indistinguishable from a rule that passes, and is exactly the "check that cannot fail" this document
spends §4 warning about, arriving through a different door.

#### What is actually populated, measured 2026-09-09 through the read-only tunnel

Re-measured 2026-09-26 (pending inventory): sector is empty on 369 of 390 IPO rows though field 13 names DOC then CG (F-175); 8,421 field-plan rows sit in CHECK_FAILED, re-claimed but unexplained (F-177). Contract 1 (2026-09-26): Chittorgarh detail pages carry one numeric industry code that its industry index names (F-179, OD-126); the lead-manager provenance upsert failed with 42P10 on every call while its log dropped the database cause (F-180); same-source unresolved conflicts are still created daily from four code defects (F-181, bears on OD-75 and #818); the nightly floor audits production, which lags main by many migrations, so a check reading a new column must probe for it (F-182).

| Field | The rules that key on it | Populated | Of |
|---|---|---:|---:|
| `documents.filing_date` | §2.5.5's three same-type and corrigendum rules; supersession ordering | **27** | 266 documents |
| `ipo_details` (the row itself) | every rule about lot, band, issue type, application size | **25** | 330 IPOs |
| `ipo_details.issue_type` | book-built vs fixed-price: §1.2 row 14's exemption, §2.5.5's terminal rule | **19** | 330 IPOs |
| `ipo_details.lot_multiple` | the SME per-application invariant (§1.2 row 4, §1.11) | **8** | 330 IPOs |
| SEBI observation date | §2.3.3.2's lapsed-draft rule | **0 — no column exists** | — |
| `company_id` / a companies table | §2.3.3.2's IPO → FPO link | **0 — does not exist** | — |

Read that as a whole and the pattern is unmistakable: **six rules, five missing inputs, and not one
of them was noticed by reading the rules.** They were found by walking four real IPOs and by a
reviewer asking, of each new sentence, "is its input populated?"

#### The rule this design now imposes on itself

> **Every normative rule states the field it reads, and what it does when that field is empty.**
> "Nothing happens" is an acceptable answer only when it is written down. An unstated fallback is a
> defect, and the reviewer or the walkthrough that finds it is doing the work the rule should have
> done.

Three fallbacks are settled here rather than left to an implementer:

| Rule | Input | What it does when the input is absent |
|---|---|---|
| §2.5.5 same-type ordering | `filing_date` | falls back to **document precedence, then the exchange's own document id, then discovery order** — and records `ordered_without_filing_date` on the plan row, so the audit can count how often it happened rather than the ordering being silently arbitrary |
| §1.2 row 14 / §2.5.5 terminal | `issue_type` | `floor = cap` is treated as fixed-price on that evidence alone; the row is flagged `issue_type_inferred` and the flag is what a reviewer looks for |
| §2.3.3.2 lapsed draft | SEBI observation date | **no row is ever declared lapsed.** Unknown means not lapsed |

And two are build items rather than fallbacks, because there is nothing to fall back to:

- **`filing_date` backfill** — already item 17's job, and now named as a *prerequisite* of §2.5.5
  rather than a nice-to-have. Ninety per cent of documents lack it.
- **`company_id`** — §2.3.3.2's IPO → FPO link names a column that does not exist. Item 12 owns it.

#### `working_days_inclusive`, defined once

Rows 6 and 7 of §1.2 both count working days, and neither said what that means:

> `working_days_inclusive(a, b)` = the number of days from `a` to `b` **inclusive of both ends**,
> counting only days that are not a Saturday, not a Sunday, and not in the exchange holiday
> calendar. Monday to Wednesday is **3**.

The holiday calendar is reference data the schema already carries; a working-day rule that does not
name its holiday source is not implementable, and the two rules that use this were written for a day
without naming it.

**F-220 (2026-10-02, open):** the calendar the schema carries is not clean. On staging the 23 NSE-only 2025 trading-holiday rows are each one day early (Good Friday on Thursday 2025-04-17; the BOTH row has 2025-04-18), and they are the only NSE-vs-BSE difference in `market_holidays`. NSE and BSE trading holidays are one set; a working-day rule reads the trading holidays of either exchange only after those 23 rows are retired (#1380). **F-221 (2026-10-02, open):** the staging 2026 rows also miss three upcoming NSE holidays (14 Sep, 20 Oct, 10 Nov) and misdate or invent five more against the exchange list; the calendar must be taken from the exchange list, never typed from festival dates, before the working-day rules judge 2026. **F-222:** NSE publishes only the current year (CM segment), so a year is reconciled from NSE while it is current.

**F-223 (2026-10-02, open):** the same one-day-early shift reaches IPO dates. On staging the real `listing_t3` rule over 312 IPOs (2025-2026 listings) passes 296 and fails 16, 12 of them at exactly 4 working days, and the close date of those 12 comes from CHITTORGARH (10) or NSE (2): ICICI Prudential AMC closed 2025-12-16 on three public sources and staging stores 2025-12-15. Weekend open or close dates for offering type IPO: 8. The mechanism is suspected (the IST-through-UTC shift of F-220 in the Chittorgarh date parse), not yet proven. Exchange-first timetable fields stay exchange-first (§1.2.1); a document never outranks an exchange on a date (OD-161(c)).

#### Why this is a section and not a finding

A finding gets fixed once. This is a **question to ask of every rule**, including the ones written
after today: *what does this read, is it there, and what happens when it is not?* The traceability
check (§8.5, build item 20) is where it becomes mechanical — a rule id whose named input is a column
that does not exist is a check CI can run, and it is the natural next arm of that check.

## 5. The open comments, answered inside the design

### 5.1 O-1 — when the pull runs, and why

**ANSWERED by the owner on 2026-09-09 (OD-19).** This section used to end with *"what is still owed
to Abhay: a target number."* He gave it. The cadence is now three named jobs and one rule, specified
in full in **§2.1**, and this section only records what changed and why the old answer was wrong.

**What the design proposed before, and what he decided instead:**

| | The design's proposal (2026-09-08) | The owner's decision (2026-09-09) |
|---|---|---|
| Wake | keep the 30-minute wake, make it a no-op when nothing is due | no 30-minute wake for data at all — **three data jobs a day**, 00:00 / 08:00 / 14:00 |
| Documents | processed on the four discovery slots and on state changes | **never on a clock**; read once on arrival, again only on a new reason |
| Live figures | every in-hours wake | **every 30 minutes, 10:00 to the 19:30 scan (D297), only when an IPO is OPEN** |
| Backlog | "its own nightly window", unscheduled | **22:00, at most 10 closed IPOs a night, newest close date first, never repeated** |
| Kill | unaddressed — the cron force-restart stayed | **no job ever kills a running cycle**; a job that finds the lock held skips its turn |

**Why the design's own proposal was the weaker answer.** It kept a 30-minute drumbeat and made the
work inside it conditional. That is the shape that produced the problem in the first place: a
half-hourly process that must decide, every half hour, whether to do nothing — and that gets killed
on the boundary when it decides to do something. The owner's version removes the drumbeat instead of
teaching it restraint. The only thing genuinely lost is latency on a document filed between jobs,
and §2.1 states that cost out loud rather than hiding it.

**What this section still owes.** Nothing to the owner. To the implementer it owes the derivation of
the new budgets, which is in §2.1 under *"the force-kill goes"*, and the completed-extractions
counter that makes the before-and-after comparable, which is a named check in §4.

### 5.2 O-2 — money in crore

**ANSWERED by the owner on 2026-09-09 (OD-20):** *"Crore should be the default for every amount
column."*

#### What counts as an amount column, and who decides

Not a sentence — a probe. `docs/design/probes/amount-columns.mjs` reads
`packages/shared/src/db/schema.ts` and classifies **every** numeric and bigint column into one of
eight classes, and **refuses to finish if a single column is left unruled**. Its saved output
(`amount-columns.out.json`) is the evidence behind the table below, and check **D13** fails the gate
if this table and that output disagree.

The classes, and what happens to each:

| Class | Meaning | Under OD-20 |
|---|---|---|
| `CRORE` | an aggregate rupee amount at company or issue scale | **converted to crore, `numeric(12,2)`** |
| `RUPEES_KEPT` | a rupee amount at retail scale | stays in rupees — see **O-12** |
| `PER_SHARE` | a rupee value per share (price, EPS, NAV, WACA, GMP) | unchanged |
| `PERCENT` · `RATIO` · `MULTIPLE` | percentages, ratios, subscription multiples | unchanged |
| `SHARE_COUNT` | counts of shares or bids | unchanged |
| `NON_MONEY` | numeric but not money (a file size) | unchanged |

Converting a price, a percentage or a share count would make it harder to read, not easier — that
was true in the original comment and the probe does not change it.

#### The columns, and which of them actually move

Generated by the probe; never hand-edited here. **The class says what a column MEANS; the unit says
what it holds today, and only the second decides whether a repair tool goes anywhere near it.** A
first version of this section presented all thirty-seven as "numeric → crore", which would have sent
a repair at twenty-five columns that are already in crore and divided them by ten million a second
time. The build-card round caught it by reading the writers.

| Table | Column | Unit stored TODAY | What OD-20 does to it |
|---|---|---|---|
| `anchor_investors` | `total_amount_raised` | CRORE — already crore - this is the reference the rest converge on | nothing — already crore |
| `financial_data` | `ebitda_fy2022` | CRORE — already crore at the writer level (financial-data-scraper.ts and the filing persister use toCrore) | nothing — already crore |
| `financial_data` | `ebitda_fy2023` | CRORE — already crore at the writer level (financial-data-scraper.ts and the filing persister use toCrore) | nothing — already crore |
| `financial_data` | `ebitda_fy2024` | CRORE — already crore at the writer level (financial-data-scraper.ts and the filing persister use toCrore) | nothing — already crore |
| `financial_data` | `market_cap` | CRORE — already crore at the writer level (financial-data-scraper.ts and the filing persister use toCrore) | nothing — already crore |
| `financial_data` | `net_worth` | CRORE — already crore at the writer level (financial-data-scraper.ts and the filing persister use toCrore) | nothing — already crore |
| `financial_data` | `profit_fy2022` | CRORE — already crore at the writer level (financial-data-scraper.ts and the filing persister use toCrore) | nothing — already crore |
| `financial_data` | `profit_fy2023` | CRORE — already crore at the writer level (financial-data-scraper.ts and the filing persister use toCrore) | nothing — already crore |
| `financial_data` | `profit_fy2024` | CRORE — already crore at the writer level (financial-data-scraper.ts and the filing persister use toCrore) | nothing — already crore |
| `financial_data` | `reserves_and_surplus` | CRORE — already crore at the writer level (financial-data-scraper.ts and the filing persister use toCrore) | nothing — already crore |
| `financial_data` | `revenue_fy2022` | CRORE — already crore at the writer level (financial-data-scraper.ts and the filing persister use toCrore) | nothing — already crore |
| `financial_data` | `revenue_fy2023` | CRORE — already crore at the writer level (financial-data-scraper.ts and the filing persister use toCrore) | nothing — already crore |
| `financial_data` | `revenue_fy2024` | CRORE — already crore at the writer level (financial-data-scraper.ts and the filing persister use toCrore) | nothing — already crore |
| `financial_data` | `total_assets` | CRORE — already crore at the writer level (financial-data-scraper.ts and the filing persister use toCrore) | nothing — already crore |
| `financial_data` | `total_borrowing` | CRORE — already crore at the writer level (financial-data-scraper.ts and the filing persister use toCrore) | nothing — already crore |
| `financial_data` | `total_borrowings` | CRORE — already crore at the writer level (financial-data-scraper.ts and the filing persister use toCrore) | nothing — already crore |
| `financial_data` | `total_income_fy2022` | CRORE — already crore at the writer level (financial-data-scraper.ts and the filing persister use toCrore) | nothing — already crore |
| `financial_data` | `total_income_fy2023` | CRORE — already crore at the writer level (financial-data-scraper.ts and the filing persister use toCrore) | nothing — already crore |
| `financial_data` | `total_income_fy2024` | CRORE — already crore at the writer level (financial-data-scraper.ts and the filing persister use toCrore) | nothing — already crore |
| `financial_statements` | `ebitda` | PER_ROW_UNIT — financial_statements carries its own unit column per row and never normalises; it is read correctly at derive time rather than converted | nothing — read via its own `unit` column at derive time |
| `financial_statements` | `net_worth` | PER_ROW_UNIT — financial_statements carries its own unit column per row and never normalises; it is read correctly at derive time rather than converted | nothing — read via its own `unit` column at derive time |
| `financial_statements` | `op_cash_flow` | PER_ROW_UNIT — financial_statements carries its own unit column per row and never normalises; it is read correctly at derive time rather than converted | nothing — read via its own `unit` column at derive time |
| `financial_statements` | `pat` | PER_ROW_UNIT — financial_statements carries its own unit column per row and never normalises; it is read correctly at derive time rather than converted | nothing — read via its own `unit` column at derive time |
| `financial_statements` | `rent_expense` | PER_ROW_UNIT — financial_statements carries its own unit column per row and never normalises; it is read correctly at derive time rather than converted | nothing — read via its own `unit` column at derive time |
| `financial_statements` | `revenue` | PER_ROW_UNIT — financial_statements carries its own unit column per row and never normalises; it is read correctly at derive time rather than converted | nothing — read via its own `unit` column at derive time |
| `financial_statements` | `total_income` | PER_ROW_UNIT — financial_statements carries its own unit column per row and never normalises; it is read correctly at derive time rather than converted | nothing — read via its own `unit` column at derive time |
| `ipo_details` | `fresh_issue` | RUPEES — written in rupees by the filing persister | **converted, and existing rows repaired from source** |
| `ipo_details` | `ofs_issue` | RUPEES — written in rupees by the filing persister | **converted, and existing rows repaired from source** |
| `ipo_financials` | `profit_fy1` | CRORE — already crore at the writer level (financial-data-scraper.ts and the filing persister use toCrore) | nothing — already crore |
| `ipo_financials` | `profit_fy2` | CRORE — already crore at the writer level (financial-data-scraper.ts and the filing persister use toCrore) | nothing — already crore |
| `ipo_financials` | `profit_fy3` | CRORE — already crore at the writer level (financial-data-scraper.ts and the filing persister use toCrore) | nothing — already crore |
| `ipo_financials` | `revenue_fy1` | CRORE — already crore at the writer level (financial-data-scraper.ts and the filing persister use toCrore) | nothing — already crore |
| `ipo_financials` | `revenue_fy2` | CRORE — already crore at the writer level (financial-data-scraper.ts and the filing persister use toCrore) | nothing — already crore |
| `ipo_financials` | `revenue_fy3` | CRORE — already crore at the writer level (financial-data-scraper.ts and the filing persister use toCrore) | nothing — already crore |
| `ipo_valuation` | `mcap_at_cap` | RUPEES — written in rupees by the filing persister | **converted, and existing rows repaired from source** |
| `ipo_valuation` | `mcap_at_floor` | RUPEES — written in rupees by the filing persister | **converted, and existing rows repaired from source** |
| `ipos` | `issue_size` | RUPEES — normalizeCurrency stores rupees; the column comment in schema.ts says so | **converted, and existing rows repaired from source** |

So the honest summary of OD-20's data work is much smaller than the class count suggests: **five
columns hold rupees and need converting with a source-backed repair.** The rest either already hold
crore, or (the `financial_statements` family) carry their own per-row `unit` and are read correctly
at derive time rather than converted at all.

`ipos.objectives` is not in that list because it is not a numeric column: it is a JSON payload whose
*amounts inside* are mixed. It converts too, and the item-11 build card specifies the shape of the
converted payload and the reader that keeps old rows readable.

#### The conversion is not unit-neutral downstream, and that is a live surprise

`web/lib/services/ipo-scoring-realtime.ts:314-316` scores an IPO by issue size against thresholds of
1,000 / 500 / 100 — **crore thresholds, applied to a column holding rupees.** Asset Reconstruction's
stored `issue_size` today is 7,329,740,494, so it clears "greater than 1000" and takes the full half
point, and so does every other IPO on the site. The star-rating calculator (`rating-calculator.ts`,
retired by OD-280) did the same thing.

That means the crore conversion is not only a storage change: **it is the first time this score will
actually discriminate between a 40-crore SME issue and a 3,000-crore mainboard one.** Every IPO's
fundamentals score and rating will move on the day it ships. That is the correct behaviour and it is
still a visible change to what readers see, so it belongs in the release note rather than being
discovered afterwards. Recorded as F-95.

#### The five rupee columns, and the scale they must survive (OD-48, decided)

**DECIDED by the owner, 2026-09-09** (this was O-12; it is now **OD-48** in §0.0.1).

Five columns are rupee amounts by any honest reading, and converting them would make the site worse:
`ipo_details.min_investment` (a retail application of about 15,000 rupees, which in crore reads
`0.0015`), `ipo_details.max_retail_subscription` and `ipo_details.max_employee_subscription`
(the 2-lakh and 5-lakh regulatory ceilings, which people read in lakh), and `gmp_records.kostak_rate`
and `subject_rate` (per-application rates quoted in hundreds of rupees).

**They stay in rupees, each carrying a unit tag on the column**, and "crore is the default" means
exactly that — a default with five named, reasoned exceptions rather than a rule with silent ones.

The owner attached one condition: *"ensure that no error should occur even for world's largest IPOs
in rupees terms."* That is a precision question, and it is answered by arithmetic rather than by
optimism:

| Where the number lives | Type | Largest value it can hold | The largest thing it has to hold |
|---|---|---|---|
| a crore column | `numeric(12,2)` | 9,999,999,999.99 crore | Saudi Aramco at Rs 2,50,000 crore is 0.0000025% of the ceiling |
| a rupee column | **`numeric(18,2)`** (MEASURED on the live schema 2026-09-21, not the `numeric(15,2)` this table stated until then — see below) | 9,999,999,999,999,999.99 rupees (Rs 1,00,00,00,000 crore) | Aramco's Rs 2.5 lakh crore = 2,500,000,000,000 — **0.025% of the ceiling**, one four-thousandth, not one quarter |
| JavaScript, if a value is ever read as a `number` | IEEE-754 double | 9,007,199,254,740,991 exactly (about 90 lakh crore) | the rupee column's own ceiling is 900 times smaller, so no rupee value can lose a rupee in transit |

> **CORRECTION, 2026-09-21 — this table said `numeric(15,2)` and the schema says `numeric(18,2)`.**
> All five rupee columns (`ipos.issue_size`, `ipo_details.fresh_issue`, `ipo_details.ofs_issue`,
> `ipo_valuation.mcap_at_floor`, `ipo_valuation.mcap_at_cap`) are `numeric(18,2)` on the live
> database — verified against `information_schema.columns` and by writing the Aramco value through
> the type. Owner of the limit: `packages/shared/src/db/schema.ts:287` (and 1203, 1204, 2085, 2086).
> Saudi Aramco uses 0.025% of the ceiling, Hyundai India 0.0028%, our largest stored row (NSE,
> Rs 26,579.64 cr) 0.0027%.
>
> **Consequence: the overflow argument for converting these five columns to crore does not hold.**
> The owner's test was "if the current field can hold the world's largest IPO, there is no need to
> change it" — it can, with a factor of 4,000 to spare. Storage stays in rupees; display converts at
> the edge (`formatIssueSizeCrores`), and the two readers that compared crore thresholds against the
> rupee column are fixed (F-95/F-77, PR #871). Registered as
> `docs/reviews/failure-classes/spec-states-a-capacity-the-schema-does-not-have.json`.

Measured 2026-09-24 (F-156): the unit tags do not yet follow this. `field-manifest.json` tags these five rupee-stored columns `crore`, and the admin issue-size label and validation assume crore, although both are keyed to `issueSize` while the admin screen that writes the column reads `issue_size`, so they are dead code rather than a live error (F-156 correction); item 11 makes the tags follow the unit stored today.

**The named test (build item 11) feeds three real scales through every amount column, every
conversion, every API route and every page formatter**, and asserts no overflow, no rounding at the
last rupee, and a correct display string at each:

1. **Aramco scale** — an issue of Rs 2,50,000 crore (`2,500,000,000,000` rupees), the largest IPO ever
   priced anywhere.
2. **Indian largest scale** — Hyundai Motor India at Rs 27,870 crore, the largest issue in this
   market, which the site will actually have a row for.
3. **SME floor scale** — an issue of Rs 5 crore, where the risk is the opposite one: a crore column
   rounding a small number away.

The test also asserts that the numeric guard added in #423 **does not fire** at Aramco scale — a
guard that rejects a legitimate world-record issue is the same defect as one that lets a share count
through as rupees, pointing the other way.

#### How existing rows are repaired

**Never by arithmetic on the stored number.** A row whose unit is unknown cannot be divided by
10,000,000 and trusted — that is precisely how a share count once became a rupee amount. The repair
is a re-runnable tool that, per row, re-reads the value **from its source** (the offer document via
the extractor, or the exchange payload) and writes the crore value with a fresh `field_sources` row;
a row whose source cannot be re-read is left alone and reported, not guessed. Dry-run is the default,
`--apply` is explicit, and the proof that it held is
`scripts/assert-repair-held.mjs <invariant> --cycles 2` on staging, because a clean read straight
after a repair proves nothing about whether the next real scraper cycle overwrites it.

#### What the public sees while this happens

The API serves **both** shapes for one release: the existing field keeps its name and its old unit,
and a new crore field appears beside it. The old field is retired in the following release. The
item-11 build card names every API route and every web formatter this touches, and the release it
happens in.

#### And the defect worth fixing in the same change (§0.9)

`financial_data`'s hard-coded fiscal-year columns already publish a two-year-old figure for a live
IPO. `financial_statements` becomes the source of truth for financials and `financial_data` becomes
a derived projection of its three most recent fiscal years. That removes the hard-coding, fixes Annu
Projects, and gives the unit conversion one place to happen instead of two.

### 5.3 O-3 — one bad field must not discard the row, and must not loop

**ANSWERED by the owner on 2026-09-09 (OD-21):** *"Go with your recommendation"* — per-field
validation before the write. This is no longer "the cheap half" of anything; it is the whole of
build item 4.

**F-216 (2026-10-01, measured by the #1368 build, PR #1369):** this rule is not wired in production yet.
The consolidator's validation step needs a field-validation-failures repository that no production
service passes (only unit tests inject it), so no production write is validated per field. Tracked as #1370.

#### The rule

1. **Every extracted field is validated on its own, before the write.** Not the document, not the
   row — the field.
2. **A field that fails is dropped from the write** and recorded in a **failure row** carrying:
   the IPO, the table and column, the document id and sha256 it came from, the rule id that
   rejected it, the value as extracted (truncated, never silently reshaped), and the cause in plain
   words. A failure that cannot be classified from its own row is a defect of the logger
   (`signal-ownership.md` R6).
3. **The remaining fields are written.** Rentomojo's lead managers, dates, registrar and ISIN go in
   even when `fresh_issue` is rejected. Nothing is all-or-nothing.
4. **The pull loop then asks rank 2 for the dropped field** (§2.5), and if that fails too the field
   is written null with a reason (§2.8) — *"keep that field blank and get it from other sources"*.
5. **A document is re-extracted only when a new reason exists**: a newer document type arrives, the
   extractor version changes, or the re-read loop asks. **Never on a backoff timer.** Seven
   re-extractions of the same bytes becomes impossible by construction rather than by a retry limit
   somebody remembers to set.

**How the walk applies rule 4 (#1379, F-217).** F-217 (2026-10-01) measured that before #1379 a refused
value was recorded as `LOST_TO_HIGHER_PRIORITY`, rank 2 was not written, and rank 1's same bytes were
re-written every data slot. The states below follow from rules 4-5, OD-56, OD-62, OD-66 and §2.4 (every
rank is asked once per pass, OD-103, so "ask rank 2" means "write rank 2's answer of the same pass"); no
new decision. A refusal is either an OD-21 rule (`VALIDATION_RULE_FAILED:<rule>`) or the #1229
merged-record date rule.

| Rank-1 value refused, and then | Plan row | Asked next, and when |
|---|---|---|
| rank 2 supplied a valid value | `SUPPLIED`, chosen = rank 2; rank 1's witness is `CHECK_FAILED` with the refusal | nothing more in this stage; only the §2.5.1 triggers re-ask it |
| rank 2 (and every lower rank) refused too | `CHECK_FAILED` / `FAILED_VALIDATION`, every refusal in `cause`, not charged | parked under the field's validation key; re-asked once when the key changes: a stage change (OD-56), a new COMPLETED document in the field's family (OD-66, rule 5), an extractor version (rule 5), the manifest entry, provenance or override, or the validation rules (rules are configuration, above; inferred, not spec-stated) |
| rank 2 not printed, not available yet, a definitive or structural failure | same as above | same as above (OD-62: `FAILED_VALIDATION` is fixed in the extractor, not by asking again) |
| rank 2 failed transiently (throw, timeout, unflagged check failure) | `CHECK_FAILED` / `FAILED_VALIDATION`, charged | next OD-19 data slot (§2.4), bounded by the attempts cap; rank 1's byte-identical answer under the same key is not written again (its refusal token rides on `cause`) |
| no rank 2 exists | as "refused too" | as "refused too" |
| rank 1's next document arrives | the key changes | rank 1 is asked and validated once more |

No validation key for the IPO (key source unreadable): charged `CHECK_FAILED`, next slot, bounded by the
attempts cap, and the value is re-validated each time. A rank-1 `NOT_AVAILABLE_YET` whose provisional rank
is refused tries the next lower rank in the same pass, and does not re-write the refused bytes at the next
slot.

**A value an older reader already stored (OD-153, 2026-10-01).** The table above governs the plan row. When the
rank-1 value being refused was stored by an OLDER extractor version reading the SAME document, the refusal also
clears that stored value to empty, with the refusal as its reason, and rank 2 is asked in the same pass as
above. The refused reader's number is never left on the page. An admin-held value is never cleared.

**Answer states for a re-read of the same document (OD-153, OD-158, 2026-10-01).** An older extractor version
stored value V from document D; a newer version re-reads D. What the newer reader answers decides V:

| Newer reader's answer for the field | V | Asked next |
|---|---|---|
| reads the same value | kept, restamped with the new version | nothing |
| reads a different value that passes its checks | replaced by the new value | nothing |
| reads a value and the READER refuses it, or an OD-21 / #1229 rule refuses it (OD-153, OD-160) | cleared, reason = the refusal | rank 2, same pass |
| STATES the document does not print the field (OD-158) | cleared, reason "current reader: not printed" | rank 2, same pass |
| misses the label (pattern found nothing) | kept | nothing |
| page read by OCR below the confidence floor | kept | nothing |
| extractor throws, times out or returns no result | kept | nothing (the read itself is retried as today) |
| the persister holds back a cleanly read value (fresh + OFS reconciliation fails; CIN not 21 characters) (OD-160) | kept, the hold-back recorded as cause | nothing |
| a value derived from fields (issue size from fresh + OFS) when one input is refused (OD-160, §2.6) | kept | nothing |
| the field is absent from the newer output, or the output carries no answer state (OD-160) | kept | nothing |
| V is admin-held (any answer) | kept | nothing |

A build of this table MUST first make the reader's output distinguish these states: on 2026-10-01 the
extractor emitted `value: None, passed: False` for both a missed label and a refusal (Tier A review of #1412),
so no code may clear a value on `passed: false` alone. F-219 (2026-10-01) adds that the ratio reader sends refusals and pattern misses out as PASSING nulls; the output contract must separate the states before any build (#1420). A row whose lineage records no extractor version is
treated as unknown and is never cleared.

**Related: F-193** (2026-09-26) measures a consequence of the retry ceiling this rule shares a
boundary with: the 10-attempt block marker for a stuck extraction overwrote its own
`extraction_error` cause, so 4 of 6 staging documents at the ceiling could not say whether they were
blocked by their own content or by a transient environment failure (a spawn timeout, resource
exhaustion) — fixed by keeping kind + last cause in the marker (PR #1190).

#### The validation rules are configuration, not code

Same file family as the priority configuration (OD-5, §2.3.5), so a rule can be corrected without a
deploy. Each rule carries: the id it reports on failure, the columns it applies to, the offering
types and segments it applies to, **the date range it is valid for**, and the assertion itself.

**The date range is load-bearing, and it is what closes F-10.** `face_value ∈ {1, 2, 5, 10}` is
right for an equity IPO and wrong for an NCD at 1,000. `listing ≤ close + 3 working days` is right
today and wrong for anything that listed before December 2023, when T+6 was the rule. Applied
without effective dates to the closed-IPO backlog, a correct 2022 row would be rejected by a 2026
rule and silently blanked — a check that damages the data it was written to protect. Every rule
therefore states the window it governs, and a value outside every window is **not** a failure: it is
recorded as `NO_RULE_APPLIES` and written.

#### What this does not do

It does not make a doubtful value acceptable. A field that no rank can supply and no rule can pass
stays empty with its reason attached, and §4's checks count it. The purpose is that one bad field
costs one field.

#### 5.3.1 One rule this design owes immediately: `lot_multiple` is a count of LOTS

**F-63, found by the domain review on 2026-09-09 and confirmed against the extraction fixture.**
`docs/design/probes/fixtures/extraction/asset-reconstruction-company-india-ltd-PRICE_BAND_AD.json`
emits `lot_size = 107` **and `lot_multiple = 107`**, and production stores 107 in `lot_multiple` for
an IPO that is open right now.

`lot_multiple` is the number of **lots** in a minimum application: **1** for a mainboard issue, and
**2** for an SME issue since 2025. It is never a share count. With 107 in it, a minimum application
computed as `lot_multiple × lot_size × floor` reads **Rs 15,12,468** instead of **Rs 14,873** — a
hundredfold error on the number a retail reader uses to decide whether they can afford to apply.

The only check the design stated for it was "a positive integer", which 107 passes happily. Under
OD-21 the rule becomes explicit, scoped and effective-dated:

| Rule id | Applies to | Assertion | From |
|---|---|---|---|
| `lot-multiple-range` | `ipo_details.lot_multiple`, all segments | `1 <= value <= 10` | a minimum application is one or two lots; ten is a generous ceiling, and 107 is not a near miss |
| `lot-multiple-sme` | `ipo_details.lot_multiple`, segment SME, effective **2025-07-01** onward | `value = 2` | NSE and BSE circulars of 2025-06-18, effective 2025-07-01: a minimum of two lots and an application value of at least ₹2,00,000. This table said 2025-01-01 while §1.11 said 2025-07-01 — six months apart, and the rows in between legitimately carry `lot_multiple = 1` |
| `lot-multiple-not-lot-size` | `ipo_details.lot_multiple` | `value != ipos.lot_size` unless `lot_size <= 10` | the specific failure observed: the extractor copying the lot size into the multiple |

The extractor emitting one into the other is a live defect, not a design question. It belongs to
build item 4, which is where per-field validation lands, and the third rule above is what stops it
reaching a reader while the extractor is corrected.

### 5.4 O-4 — the unextracted backlog, drained without starving a live IPO

**Updated 2026-09-09 (OD-19, OD-22).** The backlog tier now has a real window: **22:00 IST, at most
ten closed IPOs a night**, specified in §6. F-35's objection — a third extractor on a 2-vCPU box that
already took a Cloudflare 522 outage from two concurrent ones — is answered by *when* rather than by
*whether*: the 22:00 job runs when neither data job nor live-figures job does, and it skips its turn
outright if the cycle lock is held. The live tier keeps absolute priority, so a live IPO can never
queue behind history. The causes and the answers below are unchanged; only the scheduling is.

**Re-measured this session: 176 unextracted, not 172.** The three causes hold:

| Cause | Documents | The design's answer |
|---|---:|---|
| No extractor exists for the type | 78 | Build **one**: the **ratios / basis-for-offer-price** document (32 pending — it carries the KPIs, the WACA and the peer set, all rank-1 document fields in §1). **Deliberately left unread, and recorded as such:** the basis-of-allotment advertisement (1 — see below), sample application forms (14), bidding centres (8), security parameters (23). All report `NOT_APPLICABLE` in the manifest rather than sitting in a backlog forever. |
| Budget of 3 filings per cycle | 91 | Demand-ordered allocation (§2.7) plus the **22:00 closed-IPO job** (§6). The live tier keeps absolute priority, so a live IPO can never queue behind history. This converts 91 already-downloaded documents into data with no new parsing code — the single biggest win here. |
| 10-minute extraction cap | the Skyways class | A separate, longer budget for large or scanned documents, run in the backlog window only (**the closed-IPO work**), where a 40-minute extraction costs nothing. The live path keeps its 10-minute cap so it cannot blow the wake budget. |

O-4 is already marked APPROVED by the owner, so this section is the *how*, not a request.

**F-27 — the basis-of-allotment advertisement is stored and deliberately not read (owner decision,
2026-09-08).** An earlier draft scheduled an extractor for it. **Nothing exists to hold what that
extractor would produce** — there is no field anywhere for the allotment ratio, applications
received, valid applications, shares allotted per category, or oversubscription per category. Every
column we have with "allot" in its name is about something else: the allotment *date*, the
registrar's allotment-check *URL*, and `retail_max_allottees`.

Building a parser whose output is discarded is waste, and the ordering was my error — the extractor
was scheduled without checking there was a target.

**Why not build the fields either.** We hold **exactly one such document**, and it is published only
*after* an issue closes, so most of the 19 open and upcoming IPOs have not filed one. More
importantly, the question users actually ask — *"did I get shares?"* — **is already answered**: we
link to the registrar's allotment-check page, and 14 of 19 registrars have one with 18 healthy.

The gap is the *other* question — *"what were the odds?"*, the ratio people quote after an
oversubscribed issue. **That is a product decision about what IPODhan publishes, not a sourcing
decision**, and it does not belong in this design.

**So: the document keeps being discovered and stored, and is marked `NOT_APPLICABLE` for
extraction with this reason attached.** If the allotment ratio later becomes a feature, the
documents will have been accumulating rather than being thrown away — and the correct order then is
fields first, extractor second.

### 5.5 O-5 — the document outranks websites: what is inherited and what remains

Merged this morning as 9db4529d. The design inherits all of it: `DRHP` directly after `ADMIN` on
every field the extraction contract says a filing carries; a newer document heals an older one;
document types ranked so an old draft cannot overwrite a final advertisement; timeline dates
deliberately keeping the exchanges first (W-117).

**What remains after it, and why the ranking alone was never going to be enough:**

1. **130 of 194 published fields still have no ranking at all** (§0.6, measured against the live
   `field-priority-matrix.ts`, a different artifact from this design's Appendix A). Appendix A now
   ranks all 240 — but **it resolves only 3 of the 11 offering types phase 1 actually needs
   (MAINBOARD, SME-BSE, SME-NSE)**; the other 8 (F-11) are DROPPED-BY-SCOPE and **reopen for the closed-IPO work**.
2. **The staging-cycle proof for 9db4529d is still owed.** It is listed at 90%, not 100%, for that
   reason.
3. **Nothing re-sources the existing rows.** The flip changes who wins the *next* write. 91% of
   today's data was written before it. That is §6 — **entirely the closed-IPO work** under the owner's
   2026-09-08 scope cut; phase 1 touches no closed IPO's already-written rows.
4. **The duplicate-key problem** (§0.6): 13 matrix keys in snake_case match nothing. They should be
   deleted in the same change that builds the plan, or they will quietly look like coverage.
   **Done 2026-10-01 (#1186):** all 13 deleted, with 7 more of the same class (the 5 snake_case twins,
   `industry`, `peer_companies`); measured on staging first, no recorded source decision changed
   (`probes/matrix-dead-keys-impact.mjs`). A unit test now refuses any matrix key that is not the
   camelCase name of a column the consolidator writes, with no allow-list.

### 5.6 O-7 — where a language model is genuinely needed, and where it is not

Treated as a constraint the design obeys, per Abhay's conditions: the model never writes a value, it
proposes one with the page number and the exact sentence; every arithmetic check must still pass; a
website disagreement sends it back to the document, never to the website's number; model-sourced
values are marked in provenance so their accuracy is measurable and the whole thing can be switched
off; deterministic extraction is always tried first.

Stated per field group, which is what the brief asked for:

| Field group | Deterministic extraction is enough? | Why |
|---|---|---|
| A Issue terms (price band, lot, face value, issue size, share counts, market cap) | **Yes** | Printed on the cover in fixed labelled forms, with arithmetic that cross-checks itself. Never needs a model. |
| B Timeline | **Yes** | A labelled table. And the exchanges outrank the document here anyway. |
| C Financials (P&L, cash flow, EPS, unit, basis) | **Yes for the tables**, no for the unit line when it is set in prose | `pdfplumber` reads a column-aligned restated statement reliably. The one weak point is the "₹ in million" line when it appears as a sentence rather than a header — and getting that wrong is a 10× error, so it is the single best candidate for a model *proposal* checked against magnitude bounds. |
| D Promoter and WACA | **Mostly** | Two labelled tables. The exception is the footnote defining how the multiple was weighted, which is prose. |
| E Intermediaries, CIN, registered office | **Yes** | Labelled lines with strict formats (CIN has a regex, SEBI registration numbers have a form). |
| F1 Business description | **No — genuine model case** | It is a paragraph. There is no deterministic way to pick the right one, and today we take it from Chittorgarh instead (159 rows), which is exactly the substitution O-8 objects to. |
| F2 Risk factors (headings) | **Yes for headings**, no for summarising bodies | Numbered headings are a regex. We store `seq` and `heading` only, so no model is needed for what we publish today. |
| F4 Objects of the offer | **Yes** | A table with amounts that must sum to net proceeds. |
| F5 Litigation | **No — model case, if we ever publish it** | Prose summary. Not published today; out of scope. |
| Scanned documents with no text layer | **No — OCR, then deterministic** | Not a language-model problem. Recorded as `NEEDS_OCR` and left. |

So: of the document-sourced (class D) fields, **two** are genuine model candidates — the
business description, and the unit line as a proposal-with-check. Everything else is deterministic.
That is the honest answer to "last stretch only": the last stretch is small, and we should not reach
for it until the deterministic 119 are actually being read.

---

## 6. The closed-IPO job — scheduled, capped, and never repeating itself

**This section used to say "not scheduled".** On 2026-09-09 the owner put closed IPOs into the build
(OD-22) with a job of their own:

> *"Add another cycle at ten o'clock at night that deals only with old IPOs, latest closed first, at
> most 10 old IPOs a day, do not repeat which are already done."*

So this is a specification now, not a deferral. It is the third of the three jobs in §2.1.

### 6.1 What the job does

**At 22:00 IST, once a day.** It starts only if the data job's cycle lock is free; if the 14:00 job
is somehow still running, the 22:00 job skips its turn and says so. It never kills anything.

**Which IPOs it picks, in order:**

1. `status` is `LISTED` or `CLOSED`, and `close_date` is before today.
2. Not already marked done, and not marked failed **or partial** with the **same cause class** as last time, unless the source rankings changed since (OD-78). A `PARTIAL` IPO whose cause is `FIELDS_PENDING` (OD-80) is picked again only on an event since its last attempt — its stage changed, a new document for it was first seen, or the source rankings changed (OD-81) — never on a timer. Never-walked IPOs come first.
3. Ordered by `close_date` **descending** — newest closed first, which is the owner's sequence.
4. **At most ten.**

**Re-read re-pick (OD-242, amends OD-81, OD-179 and OD-171):** a visible `LISTED` or `CLOSED` IPO, closed before today, is picked again when one of its stored documents was re-read after both the job's last attempt and the last attempt of a non-settled plan row that ranks `DOC`, and that document holds a non-empty value record for the row's field (same field-name conversion as OD-171). The walk then runs with the data job's document-type table, so OD-171's claim leg re-opens the row once. No timer; once per re-read; inside the ten-a-night cap.

**Reader-change re-pick (OD-245, amends OD-171 and OD-81):** a visible `LISTED` or `CLOSED` IPO, closed before today, is picked again when a plan row of it in EXHAUSTED, CHECK_FAILED or NOT_AVAILABLE_YET, for a field listed in `FIELD_READER_LOGIC_SINCE`, was last attempted before that field's instant and the job's own last attempt on the IPO was also before it. The walk's `reader_changed` claim leg then asks the row once. No timer; once per reader change. These picks ride their own cap of 30 a night, after the ordinary ten-a-night picks and never taking their slots, most recently closed first, and stopped for the night once more than half of at least four lane walks were source-unreachable (`closed-ipo-reader-lane.ts`; a closed-IPO backlog of 381 would otherwise take about 38 nights). A lane walk is source-unreachable when it threw, or when a reopened field asked since the reader change is left CHECK_FAILED by something other than a `[gap:` cause, a rejected value or a lost priority. Other fields failing on the same IPO do not count (prod 2026-12-22: every lane walk had 37 to 144 other failures, so the lane stopped after four). **Writer-refused re-pick (OD-290):** on its own cap of 30, ahead of the reader-change picks and outside that lane's stop, a `LISTED` or `CLOSED` IPO closed within the last 31 days is picked when a plan row of it is `CHECK_FAILED` with a `CHILD_TABLE_CONSOLIDATION_DISABLED` write refusal, the switch is now on, the row is under the attempts cap and carries no held-read stamp. The walk rewrites the cause, which ends the pick; a walk that fails or runs out of time is picked again.

**Plan reconcile (OD-239, amends OD-76 and OD-179):** before it selects, once a night, the job runs the existing plan generator over every visible `LISTED` or `CLOSED` IPO it has already resourced, so an IPO planted before the manifest gained a field (here `ipos.sector`) gets that row. A row this pass inserts is stamped `next_due_at = now` (UTC); under OD-81 event (4) the IPO is then picked once, inside the same ten-a-night cap, and the ordinary walk asks the row. A row that already existed is never stamped, a `SUPPLIED` row is never touched, and an IPO whose plan is already complete is not picked. If the planter fails for one IPO it is logged and skipped; if the whole pass fails, selection runs without it. If the source later prints no value, the row settles by the existing walk rules and the stored value stays blank. The same planting function serves every IPO; there is no second code path.

**What it does to each one (OD-76):** if the IPO has no field plan yet, it first runs the existing plan generator for that IPO; then exactly the pull walk of §2.4 over that IPO's field plan. An IPO whose plan could not be generated (or has no rows) is never recorded `DONE`; an IPO is `DONE` only when every one of its plan rows is settled (OD-73), whatever the walk asked (OD-79); otherwise `PARTIAL`. Otherwise:, with the
same ranks, the same validation and the same provenance. There is no separate "migration" code path
— a closed IPO is walked by the same walk as a live one, which is the only way the walk stays worth
trusting. The one difference is priority: the closed-IPO job may never take a resource a live IPO
wants, so it runs at 22:00 when the data jobs do not, and it yields the cycle lock rather than
competing for it.

### 6.2 The done-marker, and why a boolean is not enough

*"Do not repeat which are already done"* needs somewhere to record it. One new table,
`closed_ipo_resourcing`, one row per IPO:

| Column | Purpose |
|---|---|
| `ipo_id` (PK) | the IPO |
| `first_attempt_at`, `last_attempt_at`, `attempts` | when, and how often |
| `outcome` | `DONE` · `PARTIAL` · `FAILED` |
| `cause_class` | for `PARTIAL`/`FAILED`: the class of what stopped it — `DOCUMENT_UNOBTAINABLE`, `EXTRACTOR_MISSING`, `VALIDATION_REJECTED`, `SOURCE_UNREACHABLE`, `WRITE_SKIPPED`, `FIELDS_PENDING` (OD-80: fields remain not due yet or waiting to retry) |
| `cause_detail` | the cause text, so the failure is readable from its own row |
| `fields_written`, `fields_left_empty` | what actually changed, so "we did 10 last night" can be checked against "and 340 fields moved" |
| `resourced_at_version` | the extractor/manifest version it was done under, so a later version can legitimately re-do it |

**Why not a `resourced` boolean on `ipos`.** A boolean answers "have we touched it" and nothing else.
The two questions that actually come up are *"why did that one fail"* and *"which failures are worth
retrying now"*, and a boolean answers neither. The retry rule is precisely the one the owner's words
imply: a `DONE` row is never picked again; a `FAILED` row is picked again **only when its cause class
has changed** — a new extractor exists, the document became obtainable, the rule that rejected it was
corrected. Same cause, same outcome, no retry. That is what stops the job spending all ten of its
nightly slots on the same ten impossible IPOs forever.

### 6.3 The one thing nobody knows yet: are the old documents still there

This was the largest unknown in the whole design, and OD-23 as amended by OD-32 has now removed
**half** of it: from here on, the extracted TEXT of every document is kept for the life of the IPO
row (the PDF for seven days after its last successful extraction, §0.5.1), so no IPO closing today
will ever join this backlog with nothing readable in it. The other half — the IPOs that already lost their files to the seven-day purge
— is a question about the outside world, and it is answered by measurement, not by hope.

`docs/design/probes/old-document-availability.mjs` downloads offer documents for at least twelve
LISTED IPOs on production at three ages (about 1 month, 6 months and 12+ months since listing, four
at each age, mainboard and SME both represented), first from the URL stored in `documents.url`
(there is no `source_url` column — an earlier draft of this section named one that does not exist,
which is exactly the class of error check D11 exists to catch for code citations and which nothing
was catching for column names) and, when that fails, from NSE's, BSE's and SEBI's public document
pages. It
records the HTTP status, the byte size and the first page of text for each attempt. The result — per
source and per age, what is still obtainable — is a table in this design and in the final report.

**If a class turns out to be unobtainable**, those IPOs' fields stay website-sourced and carry a
`source_note` the site can show. That is a worse answer than the document, and it is an honest one.

### 6.4 The preconditions, re-checked against the decisions of 2026-09-09

The five preconditions this section used to list have moved:

| Finding | Was | Now |
|---|---|---|
| **F-09** re-downloaded PDFs deleted by the next purge | blocked the first closed IPO | **answered by OD-23 as amended by OD-32** — the purge stops deleting on a close-date clock and deletes seven days after a successful extraction instead, by which time the text is stored for good; §0.5.1. The code half is build item 18 |
| **F-10** checks wrong for a class silently blank that class | blocked the first closed IPO | **answered by OD-21** — validation rules carry effective dates, and a value outside every window is recorded, not rejected; §5.3. The code half is build item 4 |
| **F-30** four of six gates are prose, not commands | blocked the first closed IPO | **still open**, owned by build item 10: each check becomes a named script with an exit code |
| **F-31** `field_sources` holds one prior value | blocked the first closed IPO | **still open**, owned by build item 17: the snapshot is taken **before** the first closed IPO is walked, not after |
| **F-35** a third extractor on a 2-vCPU box | blocked a backlog drain | **still open**, owned by build item 7: the 22:00 slot is the decided answer, and the lock-skip rule is what enforces it |

### 6.5 The document-type precondition, unchanged

A re-extraction must resolve a **real document type**, or type ranking degrades to
newest-write-wins and an old draft overwrites a final price band advertisement.
`documents.filing_date` is populated on a minority of rows and the healing rule depends on it.
Backfilling it is part of build item 17, not a separate errand.

### 6.6 Switch-over: how the site moves onto the pull model without a bad hour (OD-44)

*(The contract that commissioned this round called this §6.5. That number was already the
document-type precondition, so the section is §6.6 and the register says so — renumbering a section
that other text points at is how a cross-reference quietly starts lying.)*

Nothing above says how the site gets **from** today's push pipeline **to** the pull model. A flag
flipped for everything at once has one certain outcome: some fields improve, some regress, and
nobody can tell which because they all moved together.

**The unit of switch-over is one IPO, and within it, one reconciliation group.**

| Rule | Why |
|---|---|
| **Reconciliation groups flip together, never field by field** | issue size, fresh issue, OFS, price band and lot size are arithmetically tied: `fresh + OFS = total`, `issue size = shares x price`. Flipping `fresh_issue` to the document while `ofs_issue` still comes from the exchange produces a page whose parts do not equal its total — a visible, embarrassing state that no individual field is wrong in |
| **Every member of a group must be answered before the group flips** | if the document gives four of the five, the group waits. A partly-answered group is the same defect as a partly-flipped one |
| **Fields outside a group flip individually** | `registrar`, `isin`, `face_value` and the long tail have no arithmetic partner; flipping them one at a time is safe and keeps the blast radius at one value |
| **Order: open and upcoming IPOs first, one cycle each** | they are the ones being read. A regression there is seen in minutes, which is exactly why they go first — the fastest feedback, on the smallest set (19 rows on production today) |
| **Then the backlog, through the 22:00 job, at ten a night** | the closed and listed IPOs flip on the same schedule that re-sources them, so no separate migration run exists to go wrong |

**The proof that a flip held — and it is not "the tests pass".**

> Two consecutive staging cycles in which the audit's reconciliation failures **for the flipped IPOs**
> go to zero, read from the cycle logs by identity (which IPO, which group), never as a count.

Two cycles, not one, for the reason `.claude/rules/defect-fix-contract.md` gives in its own words: a
clean read straight after a change proves nothing about whether the **next** real cycle overwrites
it. The first cycle shows the flip worked; the second shows the pipeline did not undo it.

**Rollback is per field, and it is data, not a deploy.** Every flipped field's previous value and its
provenance are in `field_sources`, so unflipping is a configuration change plus a restore from the
recorded value — no release, no revert, no waiting for a deploy window (§7.5). That is what makes
this switch-over safe to start before every last question is answered: the cost of being wrong about
one group on one IPO is one config edit.

**What would make this stop.** Two flips rolled back for the same reason is not bad luck, it is a
wrong rule: the switch-over pauses and the rule is fixed in the design before any further IPO flips.

## 7. Cost, sequence, and what I am not sure about

### 7.1 Sequence

**Twenty-two items.** (Eighteen after the first round; the owner's decisions of 2026-09-09 afternoon added four: the merge tool on the shared write path, the traceability check, the read side, and the document-handling and download limits — the last of these because OD-36 and OD-37 otherwise had no implementer, which this section's own rule forbids.) Three of the owner's decisions of 2026-09-09 created work that no
existing item owned: the job scheduler and the budget derivation that comes with removing the
force-kill (folded into item 7, which already owned budgets), the closed-IPO job (item 17) and the
document-retention change (item 18). Item 16 is the Moneycontrol retirement (OD-3). Inventing
nowhere to put them would have left three owner decisions with no implementer.

| # | Piece | Depends on | Tier | Rough size | Module (§7.6) |
|---|---|---|---|---|---|
| 1 | **The child-table consolidated writer** — **PREREQUISITE FOUND 2026-09-09 (F-74): `normalized_name` does not exist on `promoters`, `peer_companies` or `ipo_intermediaries`** (`probes/duplicate-scan.mjs`, read against production; verified against `packages/shared/src/db/schema.ts`). The card's UNIQUE constraints name a column that has never been written, so the migration cannot run as specified: the column is added and backfilled first, THEN the duplicate scan is re-run with the real normaliser, THEN the constraint is added. Under a stand-in lower-and-trim normalisation there are zero duplicate groups today, which is encouraging and is not the same test — — extend the consolidation contract to `ipo_details`, `financial_statements`, `ipo_valuation`, `ipo_risk_factors`, `promoters`, `anchor_investors`, `ipo_intermediaries`, `peer_companies`: per-field priority resolution, `field_sources` rows, `data_conflicts` rows | — | **A** | **large — and it is the gate on everything below** | `consolidation` |
| 2 | Field manifest + priority configuration: which document type prints which field, and the rank order, as one validated configuration file family | — | B | small — the spec turned into data | `config` |
| 3 | Matrix cleanup: delete the 13 dead snake_case keys, adopt the manifest | 2 | B | medium, mechanical | `config` |
| 4 | **Per-field validation before the write (OD-21)** — the failure row, the rule configuration, and the effective dating that closes F-10 | 2 | **A** | medium — it is a write-path change, not a helper | `validation` |
| 5 | `ipo_field_plan` table + generator | 1, 2, 3 | **A** | medium | `plan` |
| 6 | The pull walk over the plan | 5, 15 | **A** | large — the core | `walk` |
| 7 | **The job scheduler and the budgets** — the three jobs of §2.1 with their cron lines and PM2 change, the removal of the `cron_restart` force-kill, the lock-skip rule, the new extraction/wake/lock budgets and the never-spawn-without-budget invariant; then demand-ordered tiering (O-4) | — (scheduler) · 6 (tiering) | **A** | medium | `schedule` |
| 8 | The ratios / basis-for-offer-price extractor (32 pending documents) | — | B | medium, independent | `extraction` |
| 9 | The re-read loop | 6 | **A** | medium | `re-read` |
| 10 | The verification checks in §4, each a named script with an exit code (closes F-30) | 6, 9 | B | medium — nothing above is proven without it | `verification` |
| 11 | **Crore conversion (OD-20)** for the amount columns §5.2 lists, the source-backed repair tool, the one-release API overlap, and `financial_data` becomes derived | 10 | **A** | large, own release | `consolidation + read-side` |
| 12 | Fold corporate-form words into the name normaliser, and run duplicate detection at discovery on the stricter key in §2.3.3 — F-46, F-55 | — | **A** | small code, high blast radius: it changes what binds to what | `discovery (identity)` |
| 13 | Extract `ofs_issue` in both the rupee form and the share form, fix `fresh_issue`, gate the write on `fresh + OFS = total ±0.5%` — F-51 | 2 | **A** | medium — it is wrong on 6 of 9 live IPOs today | `extraction` |
| 14 | **BSE share count to rupees — mostly ALREADY BUILT (F-94)** — `computeBSEIssueSize` (`scraper/src/scrapers/bse-api-scraper.ts:147-151`) already multiplies the share count by the floor price, and `scraper/tests/unit/scrapers/bse-api-scraper.test.ts:113-130` carries three passing regression tests. What is left: confirm those tests still assert the CLASS, and wire the two existing detection checks (`c_issue_size_consistency`, `c_issue_size_floor`) into the pull model's nightly audit. Do not rebuild the conversion | 13 | C | small — verification, not construction | `extraction` |
| 15 | Revive `valueActuallyChanged` so no-op suppression can be measured — F-49 | — | B | small; **prerequisite of item 6**, which cannot be verified without it | `consolidation` |
| 16 | **Retire Moneycontrol (OD-3)** — stop scheduling it; keep the enum value and the provenance rows already written | — | C | small | `discovery` |
| 17 | **The closed-IPO job (OD-22)** — the 22:00 schedule, `closed_ipo_resourcing`, the selection query and cap, the `field_sources` snapshot that closes F-31, and the `documents.filing_date` backfill | 6, 7, 10 | **A** | medium | `schedule` |
| 18 | **Document retention (OD-32)** — remove the live window, store the extracted text per page for the life of the IPO row, and re-anchor the purge to last-successful-extraction + 7 days | — | B | small, and it stops the backlog compounding | `download (store)` |

| 19 | **The merge tool on the shared write path (OD-49)** — `scripts/merge-duplicate-ipo.mjs` stops holding raw SQL against `ipos` and writes through the consolidation path, plus the merge log and the `unmerge` command of §2.3.3.3 | 1 | **A** | small code, high blast radius: it is the gate blocking PR #432 | `consolidation` |
| 20 | **The traceability CI check (OD-52)** — `scripts/ci/check-design-traceability.mjs`: every design rule id has a build item, every build item's ids have a test, no test claims an unknown id, and a rule whose text changed drags its card and its test with it (§8.5) | 2 | B | small, and it is what makes "we followed the design" a command rather than a claim | `verification` |
| 21 | **The read side (OD-39, OD-40, OD-41)** — the source-and-confirmed-on line under each key-facts block, the stale marker, the end-of-cycle revalidate call, and the canonical / sitemap / redirect rules after a merge (§2.11) | 1, 6 | B | medium — it is the only item a reader can see | `read-side` |
| 22 | **Document handling and download limits (OD-36, OD-37)** — multi-part filings, OCR routing, the one blank-password attempt, content sniffed before store, the exchange document id; and the host allow-list extended to the registrars, the private-address refusal, the 100 MB cap and the refusal log line (§2.2.1) | — | **A** | medium — it is the network boundary, and it fails closed | `download` |
| 37 | **Detection first (OD-164)** — the five checks of §2.5.6 (`doc_yield_per_document`, `doc_rank1_unanswered_with_offer_doc`, `witness_missing_on_stored_value`, `listed_source_never_asked`, `ocr_amount_magnitude`), each with identity output, a failure-class link and a CI self-test | 6, 10 | B | medium — extends the existing coverage-gap checks | `verification` |
| 38 | **The walk reads every child table (OD-164(a))** — a DOC read path per child table, per-row plan rows mapped by row_key, answer-state table, not-applicable lists, re-offered rows spent inside the per-cycle cap | 5, 6, 15, 37 | **A** | large | `walk` |
| 39 | **Offer-document cover reader (OD-164(b), OD-162)** — registrar, book running lead managers, website, compliance officer and contact for DRHP, RHP, PROSPECTUS, price band advert and corrigendum, mainboard and SME, real fixtures | 37 | **A** | large | `extraction` |
| 40 | **Objects of the offer (OD-164(c))** — real heading variants, crore, check F4, persisted with provenance | 37 | B | medium | `extraction` |
| 41 | **A document answer is judged by its own record (OD-161)** — equal value credits, text replaces a lower-ranked website value, OCR never replaces, exchange-first dates and ADMIN unchanged | 6, 37 | **A** | medium | `walk` |
| 42 | **Witnesses on every write path plus one answers-only round (OD-163)** — every path that writes a stored value records the other listed sources' answers, or routes through the walk; then one answers-only round per existing IPO | 6, 37 | **A** | large | `consolidation` |
| 43 | **Close source mapping gaps (OD-164(e))** — every NO_MAPPING source and field pair decided by a real-page fixture: mapped, or a SPEC CHANGE brought to the owner | 37 | B | medium | `discovery` |
| 44 | **OCR guards and the NSE PROSPECTUS block (OD-164(f))** — magnitude flag, OCR identifier never overwrites a text one, diagnose the BLOCKED_ALL fetch | 37 | B | small | `extraction` |
| 46 | **Offer-document table readers on real layouts (OD-165)** — peer comparison, financial statements and ratios, promoters and WACA; real fixtures (NSE DRHP+RHP and every document `doc_yield_per_document` names); answer states as OD-164(b) | 37 | **A** | large | `extraction` |
| 45 | **One re-read after the cover reader, objects and tables (OD-164(g), OD-165)** — a single extractor version bump naming the changed document types, inside the 3-spawn cap | 39, 40, 46 | B | small code, drains over days | `re-read` |

**Item 1 is first, by owner decision (2026-09-08), and nothing from item 5 onward is contracted until
it lands.**

**Items 12–15 are the code halves of findings this design settled but cannot itself fix.** They are
listed here rather than left in the register because a finding whose fix has no build item is a
finding nobody owns. Two of them are live data defects, not future risks: item 13 is wrong on **6 of
9** live IPOs right now, and item 12 is the gap that let production carry the same mainboard IPO
twice on the day it opened. Item 15 is small and unglamorous and still blocks item 6 — without it,
"verification confirmed 2,850 fields" and "verification rewrote 2,850 fields identically" are
indistinguishable.

`consolidatedUpsertIPO` consolidates **`tableName: 'ipos'` only**
(`data-consolidation-orchestrator.ts:187`) — **32 of the 240 fields.** The eight child tables are
written by `persistFilingExtraction` through their own repositories, with no priority resolution, no
provenance and no conflict rows. That is precisely *why* §0.1 measures them as 100%
document-sourced: nothing else can write them.

So **208 of 240 fields have no consolidated writer at all**, and the pull loop would have nowhere to
put 87% of what it extracts. An earlier draft buried this under a bullet claiming the write path was
unchanged. An implementer trusting that would have built the walk, run it, and found that the walk
works and the writes go nowhere. **It is the largest single piece of work here and it was described
as no work at all.**

**Deliberately not done first: the walk.** Building it early would "work" — on 32 fields — and give a
confident reading on the easiest third of the problem while the hard part is untouched.

Items 4, 8, 16 and 18 are genuinely independent and can start immediately, in parallel with item 1,
without prejudging anything. Item 7's scheduler half is independent too; its tiering half is not.
Everything from 5 onward is one design and should not be half-built.

### 7.2 What is reversible and what is not

- **Reversible:** items 1, 2, 3, 9, 10, 15, 16, 18 — additive or subtractive behind a flag, with no
  stored value rewritten. Item 18 (retention) is reversible only in the sense that the constants go
  back; documents already deleted under the old rule do not come back, which is the argument for
  doing it early rather than late.
- **Reversible with effort:** items 4, 5, 6, 7, 8, 12, 13, 14 — they change what gets written, but
  `field_sources` records the previous value and source for every field, so a bad batch can be rolled
  back per field. Item 7's scheduler half is a configuration change and is reversible immediately;
  its budget half needs the new invariant to go back with it.
- **Not cleanly reversible:** item 11 (the crore conversion) once the public API has served the new
  shape, and item 17 (the closed-IPO job) once website-sourced values on historical rows have been
  overwritten. Both need a staging proof that is real, not a green test, and item 17 additionally
  needs F-31's `field_sources` snapshot taken **before** the first row is walked — that snapshot is
  the only thing that makes "roll it back per field" true past the first overwrite.

### 7.3 What I am not sure about, plainly

1. **Whether the old PDFs are still downloadable.** This was the single biggest unknown in the whole
   document, and it is now half answered and half measured rather than deferred. **Half answered:**
   OD-32 keeps every document's extracted text for the life of its IPO row, so no IPO closing from
   here on will ever reach the backlog with nothing readable — the unknown applies only to the IPOs that already lost
   theirs to the seven-day purge. **Half measured:** `probes/old-document-availability.mjs` (§6.3)
   downloads real documents for LISTED IPOs at three ages from `documents.source_url` and from NSE,
   BSE and SEBI, and reports per source and per age what is still obtainable. Where a class turns out
   to be unobtainable, those fields stay website-sourced with a `source_note`, and the design says so
   rather than promising a number.
2. ~~Whether `ipo_field_plan` should be a new table or columns on `field_sources`~~ **RESOLVED
   2026-09-09: a new table.** `field_sources` records what a *successful write* used; the plan has to
   record what was *asked for and did not come back*, which is a different row with a different
   lifetime — a field never attempted and a field attempted and failed are indistinguishable in
   `field_sources`, both simply absent. Bolting plan state onto it would overload one table with two
   meanings, and the per-field backoff and claim columns would be null for every provenance row. The
   DDL and the two queries the walk runs against it are in the item-5 build card.
3. **The FPO rules are unexercised.** Zero rows on production. They are written from the general
   pattern and have a higher chance of being wrong than anything else in §1.11.
4. ~~The target metric~~ **RESOLVED by the owner, 2026-09-08: the target is 100%, per field, not a
   blended average** (§2.1.1). I had proposed 90% of a chosen denominator; that was the wrong shape,
   because a blended percentage lets the worst fields hide inside a good average and nobody has to
   name which ones. The rule is: if the offer document prints the field, the offer document supplies
   it, and **every fall-through to round 2 or 3 is a named exception with a reason** (§2.5) rather
   than an accepted residue.

   The measured context that remains useful:

   | | Value | Source |
   |---|---:|---|
   | Document-owned fields on a real mainboard IPO (Deepa Jewellers) | 56 of 61 tracked | `field_sources`, this session |
   | Of those, supplied by the document today | 47 (**84%**) | same |
   | Fields it currently loses to a website **that the document prints** | 9 — company name, lead managers, lot size, registrar, symbol, price band low/high, segment, offering type | same |
   | Fields that can never be document-owned | 5 — open date, close date, listing date, status, listing exchange | the W-117 rule (§1.2) |

   So 100% is reachable on the document-owned set; the 5 excluded fields are excluded by our own
   deliberate decision, not by a shortfall. **What still needs the owner's word is whether those 5
   stay excluded** — see item 7.
5. ~~Whether `financial_data` should become derived or be dropped~~ **RESOLVED 2026-09-09: derived.**
   Dropping it is cleaner and breaks the public API shape for every consumer of the three hard-coded
   fiscal-year columns; deriving it from `financial_statements` keeps that shape, fixes the live Annu
   Projects defect (§0.9) and gives the crore conversion one place to happen instead of two. It ships
   inside item 11, not as a separate change, because doing the derivation and the unit conversion in
   two releases would mean converting the same numbers twice.
6. **The cost in wall-clock of draining the closed-IPO backlog.** At the owner's cap of ten IPOs a
   night, 228 historical IPOs is **at least 23 nights** if every night succeeds — and nights on which
   documents turn out to be unobtainable will retry nothing, so the real figure is longer and depends
   on the availability probe of §6.3. That arithmetic is the honest floor; the extraction time per
   IPO is not modelled here and should not be quoted from this document.

7. ~~The timeline fields~~ **RESOLVED by the owner, 2026-09-08.** They stay on the exchanges as
   named exception E-1, NSE first and BSE second, and the owner then directed that the rule apply to
   the **full timetable family**, not only the five he first named. E-1 was established at
   **twelve fields** by testing every date- and schedule-like field among the 194 against one
   question — does this value change when the bidding window changes? — then reduced to **ten**
   closing F-22 (2026-09-08): the two anchor lock-in dates are **derived** (`allotment_date + 29d /
   + 89d`), not independently sourced, so they were never really E-1 members and are now class C
   (§1.2.1).

   The three I had missed at the time were all in `anchor_investors` — the anchor bidding date and
   the two lock-in expiry dates, which move with the allotment date. Two of those three (the lock-ins)
   are the ones since reclassed out of E-1 by F-22.

   **Two judgement calls I made inside that instruction, both flagged rather than silent:**
   `upi_cutoff_time` and `bid_windows` are in the same printed table but hold a **time of day, not a
   date** — when a window is extended the date moves and 5 PM is still 5 PM. I left them
   document-first, because putting fields in an exception list that the exception's reason does not
   cover is how such a list becomes a dumping ground. A two-row change if the owner prefers
   consistency over precision here.

8. **A data-hygiene defect found while doing this, not yet fixed.** `field_sources` holds two
   different keys for the same concept: `ipos.listingExchange` (224 rows) and `ipos.listingExchanges`
   (208 rows). Only the plural matches a real column; the singular writes provenance for a column
   that does not exist. Any per-field report on that concept is currently split across two names.
   Small, but it belongs in the matrix cleanup (§7.1 item 2) rather than being left to be
   rediscovered.

---

### 7.4 What this costs to run (OD-45)

Owner, 2026-09-09: the running cost has to be **measured**, per job, against the box we actually
have. Two cost surprises in one month — a GitHub Actions bill and a VPS disk fill — both came from a
number nobody had ever computed.

#### The box, read from the host rather than remembered

`probes/plan-limits.mjs`, from the Hostinger API payload saved at
`probes/fixtures/hostinger-plan-2026-09-09.json`:

| | |
|---|---|
| Plan | **KVM 2**, Ubuntu 24.04 LTS, `72.61.240.224` |
| CPU | **2 vCPU** |
| Memory | **8 GB** |
| Disk | **100 GB** (102,400 MB) |
| Bandwidth | **7.81 TB/month** (8,192,000 MB) |

One correction falls out of that fetch: this project's own notes described the disk as 96 GB. It is
100 GB. A cost table built on the remembered number would have been wrong before its first row.

#### What each job costs, per day

`probes/job-cost.mjs`. The **request sizes are measured** — every one is the byte size of the real
payload this design's probes fetched on 2026-09-09 and committed under `probes/fixtures/` — and the
**call counts are derived** from the cadence in §2.1 over 19 live IPOs, 10 closed IPOs a night and
about 3 new filings a day.

| Job | Calls/day | Bytes/day | GB/month |
|---|---:|---:|---:|
| Data job (00:00, 08:00, 14:00) | 123 | 22.57 MB | 0.66 |
| Opening-day check (~09:45) | 2 | 0.01 MB | 0.00 |
| Live figures (every 30 min, 10:00–18:30 when measured) | 342 | 0.12 MB | 0.00 |
| Grey-market premium (every 30 min, all day) | 48 | 1.61 MB | 0.05 |
| Post-listing price (every 15 min, market hours) | 3,175 | 59.91 MB | 1.76 |
| Closed-IPO job (22:00, ten a night) | 20 | 24.79 MB | 0.73 |
| **Total** | **3,710** | **109.02 MB** | **3.19** |

**3.19 GB a month is 0.04% of the plan's bandwidth.** The honest conclusion is that **bandwidth is
not a constraint on this design and never will be** — and saying so is the point of measuring. The
post-listing price job carries 55% of the bytes (small quotes, but 3,175 of them a day) and the two
jobs that download documents carry 43%; everything else is rounding error.

#### The constraints that ARE real

| Resource | Ceiling | What this design uses | The binding rule |
|---|---|---|---|
| **CPU** | 2 vCPU, shared with the web app and the notifier | a 50-minute wake budget, dominated by PDF extraction | never start an extraction with less than `EXTRACT_TIMEOUT_MS` of wake left (§2.1). CPU seconds per cycle are **not** measured here — a laptop cannot measure them honestly. They are read from a staging cycle log, and the first release that ships item 7 must print them |
| **Disk** | 100 GB, currently 0.74 GB of documents (`probes/document-store-size.out.json`, production) | a working set: the last seven days' PDFs plus anything not yet extracted (OD-32) | the 5 GB store ceiling, now easy rather than tight — OD-32 turned an archive into a working set |
| **Politeness at the source** | not ours to set | 835 requests a day across four hosts, the busiest being 48 GMP page reads | this is well under any published rate limit, and the design's own rule that a refusal is logged with its cause (§2.2.1) is what would tell us if a source disagreed |
| **Paid APIs** | — | **zero** | phase 1 makes no paid call. Any future paid call needs its own line in this table and the owner's approval before it is written into a config |

The politeness row's "835 requests a day" was counted before the post-listing price job existed. With it the
count is **3,710 requests a day** (the cost table above), the busiest being that job's 3,175 NSE and BSE quote
reads, paced 400 ms apart; still four hosts and still under any published rate limit.

#### The budgets, and the alarm

Each job carries a **daily call budget and a daily byte budget in configuration** (§7.6), set at
roughly twice the table above so ordinary variation never pages anyone. The alarm is deliberately
slow: **a job over 150% of its line for three consecutive days** posts to the Notifier. One busy day
— five IPOs opening at once — is normal; three in a row is a change in behaviour, and that is what
is worth waking someone for.

The budgets are also the safety net on a bug this design can plausibly write: a walk that re-asks a
field it should have marked supplied would show up here as a call count climbing with no new IPOs,
days before anyone noticed anything on the site.

### 7.5 How this ships (OD-50)

Owner, 2026-09-09: *"Avoid lot of deployments … GitHub starts asking for payment … deployment should
not happen every day. If there is any urgent code change, it should happen the same day in the
evening. If it is a normal code change, then it can be delayed for a week, or maybe it can happen on
weekends."*

A design that produces twenty-one build items and no shipping plan produces twenty-one deploys. This
section is the plan, and it is part of the design because the release grouping decides which items
must land together to keep the site consistent.

#### The branching model, restated (SSOT: `docs/ops/branching-model.md`)

| Branch | Role |
|---|---|
| `main` | integration. Every item lands here by PR. **Every push auto-deploys staging**, so staging is always soaking the next release |
| `release/prod-<date>` | the frozen production line, cut from `main` at a sha that has soaked. **Production deploys only from this branch**, tagged `prod-<date>` after the served sha is verified |
| `feat/*`, `fix/*`, `chore/*` | short-lived work branches in worktrees, PR'd into `main` |
| `hotfix/*` | an outage-class fix for the CURRENT production line: branched from the release branch, deployed from it, then cherry-picked into `main` — never the other way round |

#### The two cadences

| Class | What qualifies | When it ships |
|---|---|---|
| **Urgent** | a live defect on an **OPEN or UPCOMING** IPO (a wrong price band, a wrong issue size, a page that will not render), or an outage | **the same day, in the 21:00–23:30 IST window.** One deploy, complete and locally proven |
| **Normal** | everything else, including every item in §7.1 | **batched into one weekly release**, cut on a weekend or in the owner's named window |

And the rule that binds both: **never two production deploys in one day.** The reason is not
elegance. Five production deploys in a single day in September consumed the scraper's cron slots and
enough GitHub Actions minutes that GitHub asked for billing — a cost the project pays directly.

#### Keeping the Actions bill down, concretely

- **Local gates first.** `npm run lint:ci`, `tsc --noEmit`, the unit suites and the design gate all
  run on the laptop. A push is for work that has already passed, never to see whether it passes.
- **Full suites on `workflow_dispatch`.** Integration and E2E do not run per PR by design; they are
  dispatched once per release bundle.
- **Docs-only commits skip CI** — this design's own PRs are docs-only and cost nothing.
- **One PR per item, one merge per item, one deploy per bundle.** Stacked PRs where items depend on
  each other, so a bundle is reviewed as a set rather than as five separate green checks.

#### The release grouping — which items ship together, and why

Each row is one weekly release. Items are grouped so that no release leaves the site in a state where
a page's parts do not add up to its total.

| Release | Items | Why these together | Reader-visible? |
|---|---|---|---|
| **R1 — foundation** | 1 (child-table writer), 2 (field manifest + priority config), 3 (matrix cleanup), 15 (`valueActuallyChanged`), 20 (traceability CI) | nothing above item 5 can be built or **proved** until the writer, the configuration family and the traceability check exist. Item 15 is here because without it no later release can tell "confirmed 2,850 fields" from "rewrote 2,850 fields identically" | no |
| **R2 — the live defects** | 12 (name normaliser + duplicate detection), 13 (`fresh` / `ofs` / total), 14 (BSE share count to rupees), 19 (merge tool on the shared write path), 16 (retire Moneycontrol) | these are wrong on production **today** — item 13 on 6 of 9 live IPOs. They are grouped because 12 and 19 are the two halves of one story (detect a duplicate, merge it reversibly), and 13/14 are the two halves of the issue-size arithmetic | yes — numbers change |
| **R3 — the loop** | 4 (per-field validation), 5 (`ipo_field_plan`), 6 (the pull walk), 9 (the re-read loop), 10 (the §4 checks as scripts) | the loop is one mechanism. Shipping the plan table without the walk, or the walk without the checks, gives a release nobody can verify | no (behaviour identical until switch-over begins) |
| **R4 — schedule and documents** | 7 (jobs, budgets, force-kill removal), 17 (closed-IPO job), 18 (retention per OD-32), 8 (ratios extractor) | 17 and 18 both depend on 7's scheduler, and 18 changes what 17 can find. 8 rides along: independent, and it unblocks 32 pending documents | no |
| **R5 — money and the reader** | 11 (crore conversion + repair + API overlap), 21 (the read side) | item 11 is the one release the owner asked to keep on its own because it changes every amount on the site; 21 ships with it so the reader learns **where a number came from** in the same release the numbers change shape | yes — the biggest visible change |

**The switch-over (§6.6) is not a release.** It is configuration applied per IPO after R3, so the
riskiest part of this design ships without a deploy at all.

**One rule the grouping must not break:** an item in a later release must never be a prerequisite of
an earlier one. §7.1's `Depends on` column is the check, and item 20's CI job enforces the other
direction — a release is refused while any rule id in its items lacks a green test (§8.5).
### 7.6 Configuration over code, and the modules this splits into (OD-51)

Owner, 2026-09-09: *"For settings, we should use customization not code changes … when I said change
the source of the field from currently one to three, you should just make a small customization
change, not a code change … everything is properly modularized and can easily be updated without
affecting the whole code."*

That is one requirement with two halves. **Half one: every knob is data.** **Half two: the code
behind the knobs is separable enough that turning one does not move the others.**

#### Half one — every tunable this design names, in configuration

Nothing in this table may be a literal in a `.ts` file. Each is loaded at process start, validated
against a JSON schema, and re-read per cycle so a change takes effect on the next cycle rather than
on the next deploy.

| What | Named in | Example of a change that must NOT need a deploy |
|---|---|---|
| Per-field source ranks and per-source capability | OD-5, §2.3.5, Appendix A | *"take `registrar` from three sources instead of one"* — the owner's own example |
| Job cadence and slots | OD-19, OD-31, §2.1 | moving the opening-day check from 09:45 to 09:30 after the probe re-measures |
| Lock names and TTLs | OD-27, §2.1 | raising the heavy lock TTL when the wake budget changes |
| Budgets and caps | §2.1 | extraction timeout, wake budget, spawns per cycle, the 10-a-night closed-IPO cap |
| Validation rules and their effective dates | OD-21, §5.3 | a lot-size rule that changes for issues priced after a date |
| Retention | OD-32, §0.5.1 | the seven-day PDF window, the 5 GB ceiling |
| The download host allow-list | OD-37, §2.2.1 | a new registrar's domain — data, because `registrars` is a table |
| Unit tags per column | OD-48, §5.2 | which columns are rupees and which are crore |
| Reconciliation groups | OD-44, §6.6 | which fields must flip together |
| Per-job cost budgets and the alarm threshold | OD-45, §7.4 | raising a job's daily call budget |
| The lapsed-draft period | OD-35, §2.3.3.2 | SEBI's own relaxation of 2026-04-07 moved this in the real world |

**Two rules keep this honest.**

1. **A schema, validated at start, with the process refusing to run on invalid configuration.** A
   silently-ignored bad rank is worse than a crash: it looks like the change was made.
2. **A config-diff test.** A rank change is reviewed as a **diff of the resolved plan** — "these 14
   fields would now resolve differently" — not as a diff of a JSON file. That is what makes a
   config edit reviewable by someone who did not write it.

**How configuration reaches production without a code release — decided here, with the reason.**
The options were a database-held config with an admin screen, or a config-only deploy path. **The
design takes the config-only deploy path**: the configuration files live in the repository, and a
change to them alone ships through a lightweight path that copies the files and signals a reload,
with no build and no PM2 restart. The reason is that the alternative puts the rules that decide what
gets published into the same database the pipeline writes to — so a bad write, or a restore from a
backup, could silently change what the site believes. Configuration in git also gets what the owner
actually wants from a change: a diff, a reviewer, a date, and a one-command revert. The admin screen
remains available later for the small set of values a non-engineer would genuinely turn (the cap, the
thresholds), and it would write to the same files.

#### Half two — the modules, and the rule that keeps them apart

Ten modules, each with one responsibility and a stable interface. Every build item in §7.1 names the
module it lives in.

| Module | Owns | Must not |
|---|---|---|
| `discovery` | finding that an IPO or a filing exists; identity binding (§2.3.3.2) | fetch a document body, or decide a field's value |
| `download` | fetching bytes, the host allow-list, the limits (§2.2.1), the store and its retention (§0.5.1) | parse a PDF |
| `extraction` | bytes to text to typed values, with page and part provenance | decide which source wins |
| `validation` | per-field rules before the write (§5.3), effective dating | write anything |
| `consolidation` | the single write path: precedence, supersession, `field_sources` | know what a scraper is |
| `plan` | `ipo_field_plan` — what was asked, what came back (§2.3) | fetch |
| `walk` | the per-field pull loop over the plan (§2.4) | contain source-specific logic |
| `verification` | the §4 checks, the re-ask schedule, the audit scripts | fix anything |
| `re-read` | the disagreement loop (§3) | bypass consolidation |
| `read-side` | what the reader sees (§2.11): the provenance line, the revalidate call, canonical and sitemap | write to the pipeline's tables |

**The dependency rule: a lower layer never imports a higher one.** The order is
`discovery → download → extraction → validation → consolidation`, with `plan`, `walk`, `verification`
and `re-read` above them, and `read-side` above everything, reading only through repositories.

**And a test that fails when the rule is broken** — a static import-graph check in CI, not a
convention in a document. Conventions about layering are obeyed until the first deadline; a failing
build is obeyed always. It is part of build item 20, beside the traceability check, because both
answer the same question: does the code still match what this design says it is?

## 8. Definition of done for this document

### 8.1 Where this document stands

Run `node docs/design/check-design-consistency.mjs --gate` for the live position — it is the only
statement of status that cannot go stale, and it fails if any sentence below stops being true. As of
the implementation-ready round of 2026-09-09 it reports **19 checks**, D1 to D16.

**What this document is now:** the mapping for all 240 fields and all IPO types (§1, Appendix A) with
105 of 387 (field, source) pairs backed by a payload this repository holds; the pull loop (§2); the
re-read loop (§3); how we would know it worked (§4); the owner's decisions folded in and enforced by
a check each (§0.0.1, D12–D15); the closed-IPO job specified rather than deferred (§6); the build
sequence (§7.1) with **a build card per item** under `docs/design/build-cards/`, gated by D16; and
two real IPOs walked field by field under `docs/design/walkthroughs/`.

**What it is still not:** proof that the code will behave. §4 is the set of checks that would prove
it. None has been run against a built system, because nothing is built. The walkthroughs are the
closest thing to a rehearsal, and a rehearsal is not a performance.

### 8.2 What is measured, what is cited, what is judgement, and what is provisional

The difference matters more than the page count, and this round moved several rows of this table.

| Rests on | Examples | How far to trust it |
|---|---|---|
| **Backed by a saved payload** | 105 of 387 (field, source) pairs in Appendix A; the unit each amount column holds today; the store size; whether an old document is still downloadable; what the real extractor produces on four real offer documents | Re-runnable: every probe is one command, its output is committed beside it, and D15 ratchets the count |
| **Measured this round** | 27 unreachable matrix keys of 77, 22 of them orphans (§0.6); 149 of 240 fields empty on a live mainboard IPO (walkthrough); the ten-a-night arithmetic behind §7.3 item 6 | Generated, not typed. Where a measured number contradicted an earlier written one, the measurement won — four times |
| **Read from the code, cited** | the cadence, the budget derivation, the write path, the 32-of-240 consolidation gap | 30 citations, each re-resolved by D11 to a file and a line that exists |
| **Judgement** | the build ORDER, the tier sizes, where a re-read stops, what counts as a conflict, which of two owner statements governs when they collide | Argued in place, never measured. This is the part worth disagreeing with |
| **Provisional on an owner fork** | O-7 (the language-model constraint) — nothing else remains provisional; O-14 and O-15 were decided this evening (OD-53, OD-54) | Written on a stated recommendation, marked in place, and D14 fails if a marker loses its row |

**The part with the worst track record is still claims about our own code**, and this round added to
the evidence for that. Four separate statements in this document were wrong about our own code and
were caught only because somebody read the code or ran a probe: the amount-column conversion scope,
build item 14 already existing, the count of dead matrix keys, and the root cause of F-46. D7 guards
seven specific disproved claims; it cannot catch an eighth. When a claim about existing behaviour
matters to a decision, open the citation.

**And the checks themselves are not exempt.** D10c has now been wrong in both directions — once
passing while examining nothing, once failing a row that merely quoted history. Every check added
this round was deliberately broken before it was trusted, and both runs are in the progress log.

### 8.3 What is still yours

Findings: **53 fixed, 7 open, 6 deferred with a named trigger, 1 not doing.** The open ones are
each owned by a build item and named in §7.1; none of them blocks scoping.

Owner forks, all in §0.0.2, none of which stops work — each is written on a recommendation and marked
where it applies:

| | Recommendation the design is written on | Blocks |
|---|---|---|
| **O-7** language model | standing constraint; nothing in phase 1 uses one | nothing |

Seven of the comments that were open a day ago are now decisions in §0.0.1, each with a check
enforcing it: the cadence, the money unit and partial failure in the morning (OD-19, OD-20, OD-21),
the five retail rupee columns and the grey-market premium in the afternoon (OD-48, OD-28), and the
OFS page shape and the post-listing price licence question that evening (OD-53, OD-54). **O-7 is the
only fork still left**, and it does not block phase 1 — it is written on a recommendation and marked
in place per OD-24.

#### The one thing that blocks a merge, and it is not a design question (OD-49)

`pr-gate` is red on PR #432, and it is not that branch's doing. `scripts/merge-duplicate-ipo.mjs`
arrived on the base branch and writes to `ipos` with raw SQL, which is exactly what the write
ratchet exists to notice.

**The fix is to route that write through the shared write path** — build item 19. The ratchet's
baseline is shrink-only by its own header, and adding the script to it would be recording that a
one-off tool may write to the core table however it likes. **Never grandfather the script.** Until
item 19 lands on the base branch, PR #432 and this run's PR both meet the same red check, and the
order in which they merge is yours to choose:

1. **Merge #432 first**, then this PR on top of it — two smaller reviews, and the item-19 fix lands
   after both.
2. **Let this PR supersede #432** — one review of the finished design, and #432 closes unmerged.

Either way item 19 is the unblocker, and neither PR changes behaviour, so nothing on the site waits
on this decision.

**And there are TWO merge tools, which the item-19 card found by reading rather than by assuming.**
`scripts/merge-duplicate-ipo.mjs` is the singular, owner-run one that item 19 targets and that the
ratchet is failing on today. `scraper/scripts/merge-duplicate-ipos.ts` (plural) is an older automatic
clustering tool which **also** writes raw SQL to `ipos` and is **already in the ratchet baseline**
(`config/write-ratchet-baseline.json`, line 97) — grandfathered before that rule existed. It is out
of item 19's scope, and naming it here is deliberate: the baseline is shrink-only, so the honest
reading is that the project owes a second routing job, not that the second tool is fine. It becomes
item 19's follow-on the first time anything touches it.

### 8.4 Done means

You have read it and said it is right, or named what is wrong. Implementation is then a separate
decision with its own contracts, tiers and budgets — item 1 first, by your decision, and nothing
from item 5 onward contracted until it lands.

---

### 8.5 How implementation proves it followed this design (OD-52)

The owner's question, 2026-09-09: *how will the implementation prove it has followed this design, rule
by rule?*

The honest starting point is that it could not. This document states **144 rules** across 41
sections. Nobody can hold that in their head while reading a pull request, so "we built what the
design says" was unfalsifiable — not dishonest, just uncheckable, which over twenty-two build items
is the same thing.

The fix is to give every rule a **name that the design, the build card, the test and CI all use**.

#### (a) Every rule gets a stable id

`docs/design/generate-rule-index.mjs` reads this document and writes `docs/design/rules.json`: one
entry per rule with its id (`R-001` …), its section, a hash of its text, and the date it was first
seen. What counts as a rule is deterministic and written at the top of the generator: a blockquote,
a row of a Rule-headed table, or any paragraph or table row in sections 2–7 carrying **must**,
**never** or **always**.

The extraction is deliberately broad. A false positive costs one line in a build card; a false
negative is a rule nobody has to implement — which is the failure this whole mechanism exists to
prevent. **Measured 2026-09-09: 144 rules, 41 sections.** The first version of the generator found
30, all of them in sections written that same afternoon, and reported itself "in step" — a
traceability index covering a sixth of the design is worse than none, because it hides the gap it
was built to show.

**An id is bound to the hash of its rule text.** Re-running never renumbers an unchanged rule. When a
rule's wording changes it gets a new id and the old one is **retired in place, never reused** — so
the card and the test that named the old id immediately fail, and a changed rule drags its
implementation and its test along with it. That is the property the owner actually asked for.

#### (b) Every build card lists the rules it implements

Each of the twenty-two cards carries a **Rules implemented** heading listing its R-ids, and a
**Known gaps** heading. Check **D19** in the design gate fails when any live R-id is claimed by no
card.

Some rules are not code. §7.5's deploy cadence, §7.3's uncertainties and §5.6's language-model
constraint are rules about **how we work**, and pretending a build item implements them would be the
decoration this mechanism is meant to kill. They are declared instead in
`docs/design/rules-unclaimed.json`, each with a reason, and D19 fails on any id that is neither
claimed by a card nor declared there. Unclaimed is allowed; **unclaimed and silent is not.**

#### (c) Every test declares the rules it covers

A test that implements a rule opens with a header comment:

```
// implements: R-012, R-045
```

One line, greppable, and it survives a file move — which a path-based mapping does not.

#### (d) CI refuses a pull request that breaks the chain

`scripts/ci/check-design-traceability.mjs` (build item 20 — designed here, written by the
implementer) fails a PR when:

1. a live R-id has no build item,
2. a build item's R-id has no test anywhere in the tree,
3. a test declares an R-id that does not exist (a typo, or an id that was retired),
4. a rule's hash changed and neither its card nor its test was touched in the same PR.

Rule 4 is the one that earns the check. The first three catch omissions at build time; the fourth
catches the case that actually happens — someone improves a sentence in the design six weeks from
now, and nothing anywhere notices that the code no longer matches it.

#### (e) A release is refused while a rule in it is unproven

§7.5 groups the items into five releases. A release is not cut while any R-id belonging to its items
lacks **a green test and its staging proof line**. This is the design's own
`defect-fix-contract.md` applied to the build: a merge to `main` is how a proof is obtained, and the
release cut is where the proof is required.

#### (f) Per pull request, a conformance review

The reviewer is given **only the R-ids the PR claims and the diff**, and answers one question: does
this diff implement these rules, all of them, and nothing they do not say? A reviewer holding the
whole design reviews the code they expected; a reviewer holding five specific rules reviews the code
that is there.

#### What this does not do

It proves the code implements the **rules as written**. It cannot prove the rules are right — that is
what the walkthroughs (§8.2), the probes (§0.0.3) and the review rounds are for. A design can be
faithfully implemented and still be wrong about the world, and no amount of id-matching would say so.

## 9. Admin data editing

**Release gate (OD-122).** This feature is build item 36 of `pull-model-completion-state.md`: no
production deploy is planned until it is built and proven on staging. Tracking issue #1108.

**Why this section exists.** The scraper will sometimes store a wrong value, or none. The owner's
remedy is an admin who corrects the IPO by hand, choosing between what each source said or typing a
value. Until 2026-09-25 the admin rules were scattered (§2.7, OD-61, OD-63, OD-90, the scraper/admin
boundary in `spec-deviation-guideline.md` §5); this section states them together, and every owner
answer about admin editing lands here as an OD row plus text, in the turn it is given.

### 9.1 What exists today, measured 2026-09-25

- Admin pages exist (`web/app/admin/`): a legacy per-IPO editor `/admin/edit/[slug]`, the
  conflicts screen `/admin/conflicts` (which also carries the OD-90 corrigendum accept/dismiss),
  a schema-driven "dynamic admin" for every table, audit, pipeline, reviews, settings. Six pages
  (conflicts, reviews, pipeline, anchor investors, metrics, edit) are missing from the admin
  navigation, which has five entries (`web/app/admin/layout.tsx:41-47`).
- No screen shows more than two source values for a field, and none offers a free-text value
  (the conflict model is `source1/value1` against `source2/value2`).
- The per-source store is empty: F-168.
- Resolving a conflict writes the chosen value only for table `ipos`: F-169.
- The dynamic-admin save writes no protection row and no audit row: F-170.
- The legacy save never drops the detail page's cache key: F-171.
- The admin queue is almost entirely listed IPOs, and humans have resolved 1 conflict in 19,106: F-172.
- List-shaped data (lead managers, promoters, peers, anchors, intermediaries, financial rows, risk
  factors) is empty on most non-listed IPOs: F-174.
- **F-202 (2026-09-28):** 160 IPOs on staging have no `ipo_field_plan` rows at all; the admin queue
  already totals 48,907 items across three groups (9,229 on 103 IPOs, 3,302 on 73, 36,376 on 245).
  See also F-203 (36 phantom EXHAUSTED rows with `reason_code` NULL and no rank tried).

### 9.2 The owner's feature (OD-102)

1. **Where.** On the public IPO detail page. A logged-in admin sees an Edit control for the whole
   IPO and one per section. A reader never sees it.
2. **What the edit view shows, per editable field.** Every source Appendix A lists for the field
   (ranks 1 to 3), each with the value the scraper got from that source, then a free-text option.
3. **Save.** The picked or typed value is written as an ADMIN value (§2.7): it outranks every
   source, is marked as updated by admin, and no scraper or job replaces it for that IPO. Deleting
   a value keeps the field empty (OD-121): an admin empty value with a reason, which holds the same
   way; the reader sees the field as not available. A source's value comes back only by picking it.
   Every time the save stores (provenance, hold, audit) is read from the database clock, once per
   save; the times it is ordered against are database-stamped too (documents.created_at by default,
   and a conflict's detected_at and resolved_at by now() on every write path), so items 9 and 27
   order the save against a document or a conflict on one clock (F-210: the app host's clock
   differs from the database's by about 0.3 s and nothing keeps them in step). A CI ratchet
   (scripts/ci/check-app-clock-timestamps.mjs) fails on a new `new Date()` timestamp in the shared
   admin, repository and service code and the admin API routes.
4. **Scope.** Every IPO. This includes the 19 OFS rows (OD-119): the scraper still skips them (OD-53),
   so every value is typed under item 12, and their page keeps the OD-53 non-IPO notice. **F-201
   (2026-09-28, open for owner decision):** as measured on `main`, only offering type IPO renders a
   public detail page (`REAL_IPO_OFFERING_TYPES = ['IPO']`); OFS/NCD/RIGHTS/BUYBACK/TENDER/REITS rows
   404, so there is no page to keep the OD-53 notice on, or to host this item's Edit control for any
   non-IPO type.
5. **Derived fields are read-only.** A value computed from other fields (for example minimum
   investment = lot size x price) is never edited directly; correcting its inputs corrects it.
6. **Who (OD-104).** The owner plus one or two trusted people, each with a personal login. Every
   admin write records the admin's name. All admins have the same powers; no approval step. The
   public site recognises a logged-in admin so the Edit control can appear on the IPO page.
   Only the owner adds, removes or resets an admin (OD-113); a removed admin loses access at once,
   and their past edits stay, still attributed to them.
   An account holds only name, email, phone number and an optional Telegram ID, and the admin logs
   in with email and password (OD-114). Nothing more is built for admin management now.
7. **Which fields the edit view offers (OD-105, using the §1 classes).**

   | Group (owner's words) | §1 class | Fields | Admin editing |
   |---|---|---:|---|
   | read when a new document arrives | D | 162 | **yes -- the full per-source panel (OD-102)** |
   | read many times a day | X, W, M and `ipos.status` | 19 | no |
   | calculated | C | 13 | no (read-only; OD-102 "derived") |
   | the exchange timetable, never from the document (E-1) | T except status | 9 | **yes, per-source panel; a newer, different NSE or BSE date replaces the admin value and alerts the admin (OD-106); this holds for the anchor bid date even inside an admin-owned anchor list, and for `listing_exchanges` "newer" means the exchange now publishes a different value than when the admin saved (OD-117)**. See F-218: no NSE or BSE fetcher states the anchor bid date, so that release cannot fire today -- open for owner decision |
   | our own bookkeeping | I | 37 | no, except the two `ADMIN` settings on the IPO (`ipos.rating_override`, `ipos.scraper_locked`), which show a plain value or on/off control; `registrars.active` stays in the existing registrar admin screen (OD-110) |


8. **Lists (OD-107).** For list-shaped document data -- lead managers, promoters, peer companies,
   anchor investors, intermediaries, financial-statement years, risk factors -- the admin can add,
   edit and remove whole rows. Once an admin changes a list, the whole list is admin-owned for that
   IPO; a later document's different list becomes a suggestion (rows to add or remove), never an
   automatic change. Why rows and not only picks: most of these lists are empty today (F-174).
   *Clarified 2026-10-01 (supervisor, spec-conformant; #1294 item 2, follows from this item and item 25):*
   an OPEN list suggestion is recomputed against the admin's CURRENT list whenever the admin edits the
   list (rows to add, remove or change are rewritten), and closes when the document's list now equals
   the admin's; it is never re-keyed on the admin's list, so a dismissed suggestion for the same
   document list never returns.
9. **A newer document after an admin save** (follows from OD-102, OD-107, OD-63, OD-66). When a
   document read after an admin save supplies a different value for an admin-held field, the
   admin value stays; the document's value is stored as a witness and listed in the admin queue
   (§9.4) as a suggestion with the document and page. Nothing is overwritten. **F-205 (2026-09-28,
   fixed by OD-295):** `document_field_receipts` keeps the page, and the suggestion names it; a value
   with no recorded page (calculated, a list row, or read before OD-295) names the document only.
   *Clarified 2026-10-01 (supervisor, spec-conformant; #1300, follows from this item and item 25):* an
   OPEN suggestion closes by itself (reason `ACCEPTED_BY_ADMIN_EDIT`) only when the admin saves the field
   to the value it proposes; a save of any other value leaves it open, and a dismissed suggestion never
   returns.
10. **A save is live at once** (follows from OD-40 and §2.11). An admin save drops the detail
    page's cache keys (`getIPOBySlugKey(slug)` and `getIPOProvenanceKey(slug)`) and calls the
    authenticated revalidate endpoint for that slug, so a reader sees the new value on the next
    request, not up to 900 s later (the defect F-171 describes).
11. **One write function, several entry points** (follows from §2.7, OD-104 and the failure class
    `admin-write-path-skips-part-of-the-write-contract`). Every admin write -- the IPO page editor,
    the queue, corrigendum accept (OD-90), list edits -- goes through one shared function that writes
    the value, records `ADMIN` provenance with the admin's name, sets protection, writes the audit
    row with the previous value, and drops the cache keys of item 10. There is no "return to the
    loop": delete keeps the field empty and picking a source brings its value back (OD-121); the
    audit row keeps what was there before every change.
    The queue and the corrigendum accept are entry points into the same editor and function (§9.4),
    not separate writers. An accepted corrigendum suggestion is an admin PICK of the document, so the
    reader line is OD-109's picked form ("From the offer document, read <date>").
12. **A typed value (OD-108).** It must pass the field's §1 check, the same one a scraped value
    passes. It is entered in the unit the reader sees (issue size in Rs crore), and before saving
    the screen shows what will be stored and how the page will show it ("stores Rs 8,75,00,00,000,
    shows Rs 875 cr"). It needs a short source note (document and page, or a URL); a picked source
    value does not. If the check fails, the admin may still save with a written reason, kept on the
    audit row. Why: F-156.
13. **What a reader sees (OD-109).** A picked value shows its real source and read date ("From NSE,
    read 25 Sep 2026"); a typed value shows "Checked by the IPODhan team, 25 Sep 2026". The word
    "correction" is never used, and no admin's name is shown to a reader.
14. **Where editing appears (OD-110).** Only on the IPO detail page. List, calendar, tracker and
    prospectus pages show an admin-only "Edit" link per IPO row that opens that IPO's editor.
    Registrars and market holidays stay in the existing admin screens, outside this feature.
    A non-IPO row (OFS, NCD, RIGHTS, BUYBACK, TENDER, REITS) has no public detail page, so it is
    edited on the admin-only route `/admin/ipos/<slug>/edit` with the same editor (OD-140).
15. **Creating an IPO (OD-111).** An admin may create a row by hand with the company name, the
    offering type and at least one identifier binding uses (OD-89: CIN, an exchange or aggregator
    record number per OD-85, or the NSE or BSE symbol; not the SEBI filing number, which OD-89 dropped).
    The scraper later binds to it by that identifier instead of adding a duplicate; a name-only
    match is held for review (OD-68). For the admin-owned types (`spec-deviation-guideline.md` §5)
    values are mostly typed, under item 12.
16. **Alerts (OD-112).** Through the Notifier gateway to the one IPODhan Telegram chat (the gateway
    has no per-person recipient, OD-114), which every admin joins. Instant only for
    an UPCOMING or OPEN IPO (exchange replaced an admin date, a new real disagreement, a newer
    document disagreeing with an admin value); everything else in one daily digest at 09:00 IST,
    grouped by IPO, live first, with counts and a link into each IPO's editor.
    The notifier process runs with TZ=Asia/Kolkata so this 09:00 is IST (OD-143).
17. **Every IPO, every status** (follows from OD-102 "applicable for each IPO"). Listed and closed
    IPOs are editable exactly like live ones.
18. **Plan-invalidating fields** (follows from §2.8). Saving `offering_type`, `segment` or
    `listing_exchanges` rebuilds that IPO's plan, which changes which sources each field has; the
    editor says so before the save. An admin correcting a misclassified type fixes the SAME row (the
    §2.8 Mopshop precedent): OD-35's "an offering-type change is a new row" is about a genuinely new
    offering, not a correction. A field the corrected type makes not-applicable (§1.11, e.g. issue
    size on a BUYBACK) follows the type rule and disappears from the page; any admin value on it is
    kept in the audit row, not shown.
    A still-applicable value whose rank-1 source changed stays on the page and is queued as "source no
    longer first" until the new rank-1 source answers (OD-142).
19. **Scraper and admin at the same moment** (follows from §2.7 and OD-102). The scraper re-checks
    the protection row inside the same transaction as its write, so an admin save that lands in the
    middle of a cycle is never overwritten by that cycle.
20. **Two admins on one field** (follows from OD-104). A save is refused if the field changed after
    the editor was opened; the admin sees the newer value and who set it, and saves again if still
    needed. No save silently undoes another admin's.
21. **On a phone (OD-115).** Full editing; the source panel stacks vertically with large tap
    targets and every rule behaves as on a desktop. Fallback if lists prove costly: lists and create
    on desktop only.
22. **No "re-scrape this IPO" button** (follows from OD-65 "one IPO, one round" and OD-56 "once per
    stage change"). The editor shows what the sources said; it never triggers a new read. A newer value
    reaches the admin as a suggestion at the reads OD-56 already schedules (§2.4 clarification).
23. **A row that should not exist (OD-116, OD-118).** Never deleted. The admin hides it with a
    written reason: its address answers 410 Gone, it leaves the sitemap, every list and search, the
    scraper stops walking it, and its identifiers stay so it is not recreated. Its data stays for
    admins; unhide restores it. A true duplicate is instead merged with the OD-38 merge tool
    (confirmed by the admin) and its old address redirects to the surviving IPO through
    `ipo_slug_redirects`. This is not the OD-8 freeze: a genuinely WITHDRAWN IPO keeps OD-8's notice
    page, and OFS rows keep OD-53's.
    While hidden, the row is view-only for admins (OD-150): the editor shows its data with one action,
    "Unhide to edit", and every admin write is refused (`IPO_HIDDEN`). The scraper is stopped by one
    predicate, `scraperWriteBlocked` (`scraper_locked` OR hidden), which every reader of the scraper
    lock uses, plus candidate selection that skips hidden rows; no database trigger.
    The bar (OD-151, correcting OD-150's "writes nothing"): the scraper stops WALKING a hidden row (no
    candidate selection, plan walk, document discovery or stored-zip expansion, price or closed-IPO
    job). A write that still reaches it through the admin hold is dropped and logged, never thrown, so
    one hidden row never aborts a job for other IPOs. Zero writes of any kind is not required: a stray
    child write from a non-walk path (e.g. a GMP record matched by name and date) may land, is
    invisible to readers, and the nightly check `d_hidden_ipo_child_writes` flags it for review.
24. **Source values never reach a reader** (follows from OD-61). The per-source values, witnesses and
    suggestions are fetched by the edit view through its own logged-in request. They are never part
    of the public page payload or its cache keys.
25. **Suggestions and alerts do not repeat** (follows from OD-66 and OD-93). A dismissed suggestion
    for the same field and the same document never returns; a different, newer document may raise a
    new one, judged on its own fields. An instant alert is sent once per IPO, event type and IST day,
    using the gateway's `dedupeKey`, the same shape as OD-93's missed-slot alert.
26. **Editing an identifier keeps the old one** (follows from OD-68 "that should never happen" and
    OD-85). When an admin changes or clears a CIN, symbol, ISIN or source record number, the old
    value is kept (an alias, or a source key kept as SUPERSEDED by the admin edit) that binding still
    matches, so the next scrape binds to this row instead of creating a second one. Because an admin
    often removes an identifier that was wrong (it can belong to another company or offering), a
    record that matches a row ONLY through a value an admin removed, while the row now carries a
    different value or none, binds only when corroborated by the OD-68 name fold or by the same open
    date and the same known price band (both bounds when both are known); a source key superseded by
    the OD-83 relaunch path is not an admin-removed value and keeps binding as before. Otherwise the
    record is held for review on the OD-68 hold path, never bound and never created (decided under
    OD-68 during the 2026-09-29 unattended run; a spec-conformant decision, not a spec change).
    *Clarified 2026-10-01 (supervisor, spec-conformant; #1290, follows from this item and OD-68):* when
    the admin types into row B's editor an identifier that another row A keeps ONLY as an admin-removed
    value (a source key an admin edit superseded, or an alias), the identifier moves to B: A's copy is
    closed (the key RELEASED, the alias removed), B binds it, and an `ADMIN_IDENTIFIER_MOVED` audit row
    on A records it; no new button. An identifier another row binds on its own account (ACTIVE key, live
    column, or a key superseded by the OD-83/OD-86 relaunch path) is refused naming that row, and a
    failed lookup refuses the save. Applies to CIN, symbol, ISIN and each source record number.
27. **A relaunched IPO (OD-120).** When a POSTPONED IPO's relaunch filing arrives, admin values on
    its document fields are cleared with the rest (§2.9). They stay in the audit trail, and one
    alert lists each cleared value with a one-click re-apply for those still true. A "relaunch filing" is
    exactly (a) an exchange record that supersedes the IPO's older source key under OD-83, or an OD-86
    relaunch merge, or (b) an RHP, PROSPECTUS or PRICE_BAND_AD first discovered after the IPO became
    POSTPONED whose own open/close date or price band differs from the stored one; a postponement notice,
    an addendum or corrigendum of the old offer, a re-extraction of an old document or a side document
    clears nothing, and a value set after the relaunch began (a re-apply) is kept until the IPO is
    postponed again (defined 2026-09-29, spec-conformant decision while the owner was away).
28. **Round-2 review clarifications** (independent review, 2026-09-25; each follows from the decisions
    named). (a) An admin EMPTY value on an E-1 field is replaced by a newer exchange value with an
    alert, like any admin value there (OD-106, OD-117 "every E-1 field follows OD-106 the same way");
    an admin who blanks a date is missing the right date, which is what the exchange then supplies.
    Only the highest-ranked exchange that states the field (NSE for dates) releases an admin value or
    empty; a newer value from a lower-ranked exchange alone shows in the queue as a disagreement (OD-141).
    An unknown answer (not found, ambiguous, empty board, failed read) keeps the admin value; only an
    explicit "not printed" passes the decision down the ranking (OD-145).
    (b) Removing rows from an admin-owned list (OD-107) takes a short reason and an audit row, as a
    delete does (OD-121); removing every row leaves the list admin-empty.
    *Clarified 2026-10-01 (supervisor, spec-conformant; #1294 item 4, follows from item 8 and this
    item):* the OD-38 duplicate merge never deletes or replaces an admin-owned list silently: when the
    dropped row has an admin-owned list (admin-empty included) or the survivor's admin-owned list would
    receive a carried column, the merge (dry run included) is refused, naming the IPO and the list.
    (c) A relaunch (OD-120)
    releases admin EMPTY values too, and its alert reads "you had blanked X; the new filing says Y".
    (d) For IPOs the walk no longer reads (OD-78, OD-98), no suggestion arrives, so the admin value or
    empty is final there (§2.7 caveat).
### 9.3 Where the per-source values come from (OD-103)

The edit view reads the witnesses stored for the field (§2.4 as amended by OD-103). Each source
Appendix A lists appears in its rank order with one of: the value it gave; that it abstained
(OD-60); the cause it failed with; or, for an IPO whose first round ran before OD-103, that it was
never asked. The source that currently supplies the page is marked.

### 9.4 The admin queue, as the existing decisions already settle it

No owner question was needed here; each point follows from a decision already made.

- **The queue is the to-do list; the IPO page editor is where a value is changed.** OD-63 says the
  admin supplies a value "through the existing field-edit and field-protection path"; OD-102 makes
  that path the IPO page editor. So an item in `/admin/conflicts` opens the IPO page editor at that
  field, and there is one place where an admin value is written.
- **Most of today's queue is not a disagreement by the spec's own definitions (F-173).** A source
  changing its own earlier value has its own reason and is never an alert (OD-75); an empty answer
  is an abstention, not a vote (OD-60); values equal in meaning agree (OD-59). Those rows leave the
  disagreement list under those reasons; they are not deleted.
- **What remains is ordered for one person (`spec-deviation-guideline.md` §5.1):** live and upcoming
  IPOs first, grouped by IPO, open count in the nightly report (item 35).

### 9.5 Still open

An independent review on 2026-09-25 showed the discovery round was not complete. Fixed in the text
where earlier decisions already decide it (§2.4 clarification; OD-103 per stage; OD-111 identifier;
items 7, 11, 16, 18, 24-26). Still the owner's to decide, asked one at a time:

None: the five questions raised by the review are answered (OD-117 to OD-121).

---

## Appendix A — the complete per-field source resolution (all 240 fields, all IPO types)

**This appendix is the implementable form of §1 and, where they differ, it wins.** §1 explains the
reasoning per group; some of its rows resolve a whole table in one sentence ("all of `financial_data`
is rank 1 DOC, rank 2 Chittorgarh, rank 3 Moneycontrol"), which is readable but not something code
can be built from. Every one of the 240 fields below carries its own three sources, its own per-type
variation, and — where there is no rank 2 or 3 — the reason there is none, so a blank is never
mistaken for an omission.

Generated from a single specification: **240 fields — 194 populated on production today, plus 46
published columns the offer document prints that hold no data at all today** (`neverPopulated: true`
in the spec), added closing F-13. Scoping this appendix to only-what's-populated was backwards: a
field is empty precisely because no document was ever read for it. Every populated production field
is still in the spec, zero difference. The 46 never-populated fields cannot be checked against
production the same way — there is nothing on production to check against — so their source ranks are
asserted from the extraction contract (`docs/reviews/wp-c-extraction-contract.md` §1) and stay
unverified until the first document actually populates one. This must be re-run whenever a field is
added.

### A.0 The verification this appendix passed

Reviewed three times on 2026-09-08 at the owner's insistence. Each pass found real defects that
reading the document would not have shown. The current state:

| Check | Result |
|---|---|
| Every populated production field is in the spec, zero difference | **194 = 194** |
| Published columns the document prints with zero rows today (F-13), added to the spec | **46**, each flagged `neverPopulated: true` |
| Sourced fields with fewer than three sources that give **no reason** | **0** |
| Fields where SME silently loses a source mainboard has | **0** |
| Exchange-specific values fetchable for a venue the stock is not listed on | **0** |

**Mainboard source depth, stated plainly rather than claimed complete:**

<!-- generated:source-depth — regenerate with `node docs/design/generate-appendix-a.mjs --write`. Hand-editing these numbers is what D2/D21 exist to catch: this table said three-sources 97 / two 22 / one 71 for the whole of this session while the spec's own STATS().depth returned 50/72/68 (Moneycontrol's retirement moved fields between buckets and nobody regenerated the count that describes it). -->
| | Fields |
|---|---:|
| Three sources | **43** |
| Two sources, reason stated (§A.3) | 77 |
| One source, reason stated (§A.3) | 72 |
| No source — computed (class C) or written by our own pipeline (class I) | 50 |
| **Total** | **242** |
<!-- end-source-depth -->

**Not every sourced field has three, and they never will.** 147 of them have fewer (80 two-source, 67
one-source) because a second publisher does not exist, or publishes a *different* number that would
be wrong to substitute — every one carries its reason inline in this appendix's Note column, and the
original 40 (the fields present before this session) are narrated by name in **§A.3**. Claiming three
sources for the anchor investor list or for share counts at the floor price would mean inventing one.

**Three rounds of defects this review caught.** All were in versions already committed, and none was
visible by reading the document:

1. **28 SME fields silently had only two sources.** The resolver deleted the absent exchange and left
   a hole instead of promoting the next real source, so `ipos.symbol` on a BSE-listed SME read
   `DOC · BSE · —` when the answer is `DOC · BSE · CG`. Measured on production, **Chittorgarh covers
   167 of 172 SME IPOs (97%, 3,272 rows) while BSE has written data for only 8** — so the dash was
   discarding SME's most reliable non-document source. Fixed by resolving from an ordered **pool**:
   ranks are the first three sources the IPO type actually has, so a hole cannot appear while a real
   source remains.

2. **An NSE price could be fetched for a stock that does not trade on NSE.** `current_price_nse` on a
   BSE-only SME fell through to Chittorgarh instead of being N/A. Now N/A in both directions.

3. **I asserted "no website publishes a restated financial statement". That was false, and our own
   scraper disproves it.** `scraper/src/scrapers/chittorgarh-detail-fields.ts` reads Chittorgarh's
   restated "Company Financials" table (`getTableById(html, 'financialTable')`) and extracts revenue,
   total income, EBITDA and PAT **per fiscal year**, plus the fiscal years themselves. Six
   `financial_statements` fields had been marked document-only on the strength of my assumption; they
   now carry Chittorgarh at rank 2 and Moneycontrol at rank 3. The five that remain document-only —
   `basis`, `unit`, `eps_basic`, `eps_diluted`, `op_cash_flow` — are the ones Chittorgarh genuinely
   does not print. Three `ipo_valuation` fields were corrected the same way: the price floor and cap
   are the same numbers as `ipos.price_range_min/max` and are published by both exchanges, and the
   market cap at the cap price is the single market-cap figure Chittorgarh prints.

   Mainboard fields with three sources went **68 → 103 → 112** across the three passes.

4. **The pool() resolver silently overrode a field's own `only:` declaration.** Found and fixed
   2026-09-08 while closing F-13. Any field in a WEB_OK table (`ipos`, `ipo_details`,
   `financial_data`, `peer_companies`, `subscriptions`, `listing_performance`, `registrars`,
   `ipo_intermediaries`, `gmp_records`) that carried an explicit `only:` reason for having no rank 2
   still got Chittorgarh/Moneycontrol auto-appended, so the generated row contradicted its own Note
   column — `ipo_details.compliance_officer` read `DOC · CG · MC` next to the note "no rank 2: named
   only in the filing". Ten already-committed fields were wrong this way (`ipos.cin`,
   `compliance_officer`/`_phone`/`_email`, `promoter_shares_held`, `sebi_regulation_cited`,
   `promoter_group_transactions_since_drhp`, `gmp_records.gmp`,
   `listing_performance.current_price_bse`/`_nse`); the 46 F-13 additions would have tripled it.
   `pool()` now returns early when `f.o.only` is set — mainboard three-source count corrected
   **112 → 97** for that reason alone (before the 46 new fields' own contribution).

**Fourth verification round, 2026-09-08/09 — the exchanges and Moneycontrol, against live payloads.**
Chittorgarh had been checked page-by-page; NSE, BSE and Moneycontrol had only been checked by API
shape and code reading. Doing it properly corrected **fifty-one ranks**:

| Source | Claimed | Verified | Correction |
|---|---:|---:|---|
| **Moneycontrol** | 46 fields | **9 + subscription** | Reading all three MC scrapers: they map `closeDate, companyName, issueSize, listingDate, offeringType, openDate, priceRange, segment, status`. **No financials, no peers, no promoters, no valuation, no sector, no description.** All 46 claims were false |
| **NSE** | 53 fields | mostly right, **3 wrong, 6 missing** | `/api/ipo-detail` `issueInfo` genuinely carries registrar, lead managers, issue type, sponsor bank, tick size and market timings — which I had as filing-only or BSE-ranked. It does **not** carry `designated_exchange`, `retail_max_allottees` or the allocation percentages |
| **BSE** | 54 fields | mostly right, **1 wrong** | `GetMkt_ISSUE_BBS_IPO` carries registrar, lead managers, sponsor bank, tick size, market timings — but **not** `issue_type`, which I had ranked to BSE |

**F-235 (2026-10-03, #1486):** NSE keeps serving `/api/ipo-detail` after an IPO leaves its current and
upcoming boards, and corrects values there (Runwal Enterprises: boards no longer list RUNWALENTR; ipo-detail
states 'Rs. 290 to Rs. 305' where the stored NSE value was 302). The walk's NSE fetcher therefore reads
ipo-detail by the IPO's ACTIVE `NSE_ISSUE` key (OD-85, never a name search) when the IPO is off the boards;
empty detail is an abstention (OD-60), a failed read is CHECK_FAILED (OD-145). No timer: the read happens
only when the walk asks (§2, OD-56).

**Item 43, NSE ipo-detail fields (OD-164(e), §2.5.6 item 5, 2026-10-03):** the walk's NSE fetcher maps the
`issueInfo` rows this table names, for the fields Appendix A ranks NSE for: `ipos.registrar`, `lead_managers`,
`face_value`, and `ipo_details.issue_type`, `sponsor_banks`, `tick_size`, `ipo_market_timings`,
`upi_cutoff_time`, `employee_discount`, `max_retail_subscription`, `max_employee_subscription`,
`category_details`, `sub_categories_upi`. They come from the same one-per-IPO-per-cycle ipo-detail read as
F-235, for IPOs on or off the boards (the boards carry none of them). Names as printed; a duplicated label,
an unparseable value or one the column cannot hold is CHECK_FAILED (fail closed); "NA", "-" or a missing row
is an abstention (OD-60). SME replies carry no company name (F-236); by OD-170 (decision D3, 2026-10-03) their identity
is proven only by an SME key, the no-name reply shape (companyName = the symbol), the IPO's ACTIVE `NSE_ISSUE`
key, and stated open AND close dates (the Revised/Extended row when printed) equal to the stored ones; else
CHECK_FAILED. A relaunched SME issue with new dates (OD-83) reads CHECK_FAILED until the board path updates the
stored dates (fails closed). The open/close date fields read the same row as the identity check: an
extended issue's "Revised/Extended Issue Period" when printed, else "Issue Period" (F-237, OD-170). NSE's 73-character SME market-timings text exceeds the 50-character column (F-238). Not mapped:
`ipo_valuation` price floor/cap (rows keyed by a document's pricing event) and the `bidDetails` share counts
(not `issueInfo`).

**The Moneycontrol result has a consequence worth stating.** After correction, **Moneycontrol earns
zero ranks** — not because it is excluded, but because for all nine fields it serves, the document
and both exchanges are better and already available. It never reaches the top three. It contributes
206 provenance rows today only because the **push** model let it win by arriving first. **Under the
pull model the Moneycontrol scraper would never be consulted.** Whether to keep running it is the
owner's call, not this design's.

**The cause was structural, and it is fixed at the source.** The generator's `pool()` appended
Chittorgarh and Moneycontrol to any field in a "web-covered" table without asking whether either
source serves it. That is the design's own capability-versus-priority rule (§2.3.5) being broken by
the tool that generates the table. `pool()` now filters on an **observed capability list** — on the
way in as well as the way out, because a hand-authored rank naming an incapable source is the same
defect as an auto-appended one.

**One trap this round exposed and did not fix.** BSE's detail payload names its size field
`Issue_Size_No_of_shares` — **a share count, not rupees.** `ipos.issue_size` ranks BSE second. Using
that value directly is precisely the *"share count stored as issue size"* class this repo's own
`recurrence-detection-gate.md` was written for. The rank stays, because BSE does serve the concept;
**the extractor must convert, and the §1 arithmetic check is what catches it if it does not.**

**Class counts (authoritative, superseding the estimate in §1.1): D 162 · T 10 · X 13 · M 4 · W 1 ·
C 13 · I 37 = 240.** Of these, **71 fields have no rank 2 at all** (the one-source row above) — the
reason is stated on each row and is almost always "no website or exchange publishes this" (CIN, the
promoter tables, risk factors, the anchor book, the valuation table, and now the 46 F-13 fields).
That is a finished answer, not a gap.

**Reading the columns.** `R1/R2/R3` are the mainboard IPO order. `SME-BSE` and `SME-NSE` give the
resolved order for those two types, where the absent exchange is dropped rather than left as a dead
rank. `N/A` means the field does not exist for that offering type and is not a gap to chase.

**The SME document-type order is different, and this matters.** Measured on production, SME IPOs have
**zero PRICE_BAND_AD documents** (mainboard has **13**, not the 12 this sentence carried until `probes/document-types-by-segment.mjs` measured it) and one DRHP (mainboard has 18); their document
set is dominated by the prospectus (64). So for SME the rank-1 document order is
**PROSPECTUS > RHP > CORRIGENDUM > DRHP**, not the mainboard's
**PRICE_BAND_AD > CORRIGENDUM > RHP > PROSPECTUS > DRHP**. For 173 SME IPOs — over half the site —
the price band, share counts and market cap come from the prospectus. The earlier draft assumed the
advertisement existed everywhere; it does not.

#### The fifth verification round, 2026-09-09 — every rank against a saved payload

The four earlier rounds checked this appendix against itself, against the code, and (in round four)
against live pages read by hand. This round did it mechanically, and the numbers below are generated
by `probes/evidence-map.mjs` rather than counted by a person.

Every (field, source) pair the appendix resolves — across the mainboard, SME-BSE and SME-NSE columns
— was looked up in the **saved payload** for that source: the real NSE and BSE responses, the real
Chittorgarh pages, the real InvestorGain report, and the real output of `extract_filing.py` run on
four real offer documents.

<!-- generated:evidence-summary — regenerate with `node docs/design/generate-appendix-a.mjs --write`. Hand-editing these numbers is what D2 exists to catch: this table said 114 of 386 with NSE 19/38 for hours after the mapper was tightened and the real answer became 105 of 387 with NSE 15/42. -->
| Source | Rank backed by a saved payload | Searched, nothing matched | Not probed this round |
|---|---:|---:|---:|
| `DOC` | 14 | 149 | 0 |
| `NSE` | 21 | 36 | 0 |
| `BSE` | 14 | 41 | 0 |
| `CG` | 22 | 79 | 0 |
| `IG` | 1 | 0 | 0 |
| `REG` | 3 | 4 | 0 |
| `ADMIN` | 0 | 0 | 3 |

**75 of 387 pairs are backed by a payload we hold.** Check **D15** enforces that number as a ratchet: it may rise, and the gate fails if it falls — and since 2026-09-09 it also refuses a reference whose cited label is not actually in the file it points at.

**What the other 312 mean, precisely, because this is where an honest report is easy to fake.**
<!-- /generated:evidence-summary -->
"Searched, nothing matched" is **not** proof that the source lacks the field. It means: in the
payload saved for the two IPOs walked in this round, no label matched that column. Three separate
things produce it, and they need different answers:

1. **The source genuinely does not carry it** — a real rank correction, and the reason to look.
2. **The source carries it for a different IPO type** — see F-58: NSE returns a rich labelled block
   for a mainboard IPO and an empty one for an SME IPO, so an SME-NSE rank can look unproven while
   the mainboard rank is solid.
3. **The source carries it but this page had not filled it yet** — see F-59: Chittorgarh prints a
   peer table with a P/BV column for one IPO and no peer table at all for another that opened three
   days ago. That is `NOT_AVAILABLE_YET` on a plan row, not a missing capability.

**Two sources were not probed at all this round** and say so rather than being credited: the
registrar sites (`REG`, 7 pairs) have no probe yet, and `ADMIN` fields (3 pairs) have no external
source by design.

**A matched pair records the label it matched**, so a reviewer who disagrees can argue with the
evidence rather than with the total. That mattered: the first version of this mapper reported 231
backed pairs by matching loosely, and its matches included `ipos.registrar` against a plausibility
check, `gmp_records.gmp` against a page title and `financial_statements.pat` against "PAT Margin".
Tightening it to full-token matches on real table labels, with a block on tokens that change what a
number means, cut the total to 114 — and made every one of them auditable.

### A.1 The 240 fields

| # | Field | Cls | R1 | R2 | R3 | SME-BSE | SME-NSE | Doc § | Note / why no lower rank |
|---:|---|---|---|---|---|---|---|---|---|
| 1 | `ipos.symbol` | D | DOC | NSE | BSE | DOC · BSE · CG | DOC · NSE · CG | E7 cover |  |
| 2 | `ipos.company_name` | D | DOC | NSE | BSE | DOC · BSE · CG | DOC · NSE · CG | cover |  |
| 3 | `ipos.issue_size` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | A5+A6 | BSE MOVED FROM RANK 2 TO capable:false (review round 5, item C). The 2026-09-09 ARCIL measurement (below, kept for history) proposed a fix -- add the anchor portion back, use the cap price -- that was NEVER implemented in computeBSEIssueSize (scraper/src/scrapers/bse-api-scraper.ts): it still does shares x floor with no anchor add-back. Measured LIVE 2026-09-16 on all 6 live mainboard IPOs (issue #<TBD-BSE-ISSUE-SIZE>, filed review round 5 item E): BSE-derived issue_size is 41-76 percent BELOW the printed total on 6/6 -- Hero Motors 7,000,000,084 vs printed 10,000,000,000; SS Retail 3,543,935,252 vs 5,007,500,000; NSE 150,692,948,700 vs 265,796,400,000; Jindal Supreme 827,164,800 vs 1,248,800,000; Manika Plastech 855,476,760 vs 1,255,000,000; Sonaselection 940,940,000 vs 1,415,700,000. UNVERIFIED HYPOTHESIS: BSE’s Issue_Size_No_of_shares is the PUBLIC portion excluding anchors/reservations, not the non-anchor-only gap the 2026-09-09 note described -- the magnitude is too large (41-76% vs the 30-33.5% ARCIL case) to be the same single cause; not yet confirmed against a per-IPO anchor-allocation breakdown. capable:false until the real quantity BSE prints is identified and either mapped correctly or the anchor add-back is actually implemented and re-measured. HISTORICAL NOTE (2026-09-09, ARCIL): Issue_Size_No_of_shares read as the NON-ANCHOR share count -- NSE said the offer was 52,731,946 shares including a 15,819,583 anchor portion; BSE reported exactly 36,912,363, the remainder. Multiplying BSE shares by the floor price understated the issue by 33.5 percent, by the cap price by 30 percent. The correct total (total shares x cap price = 7,329,740,494) is what production stores. |
| 4 | `ipos.lot_size` | D | DOC | BSE | NSE | DOC · BSE · CG | DOC · NSE · CG | A3 |  |
| 5 | `ipos.open_date` | T | NSE | BSE | CG | BSE · CG · — | NSE · CG · — | — | **E-1** (§1.2.1) |
| 6 | `ipos.close_date` | T | NSE | BSE | CG | BSE · CG · — | NSE · CG · — | — | **E-1** (§1.2.1) |
| 7 | `ipos.listing_date` | T | NSE | BSE | CG | BSE · CG · — | NSE · CG · — | — | **E-1** (§1.2.1) |
| 8 | `ipos.status` | T | NSE | BSE | — | BSE · — · — | NSE · — · — | — | **E-1** (§1.2.1) **OD-167:** CG removed, not printed on 3 re-checked IPOs (docs/design/probes/od167-recheck.out.json). |
| 9 | `ipos.registrar` | D | DOC | NSE | BSE | DOC · BSE · CG | DOC · NSE · CG | E3 | VERIFIED: NSE issueInfo returns "Name of the Registrar"; BSE detail returns Registrar with address |
| 10 | `ipos.registrar_id` | C | — | — | — | — · — · — | — · — · — | — | computed: FK resolved from registrar |
| 11 | `ipos.rating_override` | I | ADMIN | — | — | ADMIN · — · — | ADMIN · — · — | — | no rank 2: admin-only by design; no external source exists |
| 12 | `ipos.slug` | C | — | — | — | — · — · — | — · — · — | — | computed: generateIPOSlug(company_name) |
| 13 | `ipos.sector` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | F1 | Moneycontrol retired 2026-09-09 (MC_SERVES is empty); NSE/BSE payloads carry no sector field, so CG is the only remaining website source |
| 14 | `ipos.price_range_min` | D | DOC | NSE | BSE | DOC · BSE · CG | DOC · NSE · CG | A1 |  |
| 15 | `ipos.price_range_max` | D | DOC | NSE | BSE | DOC · BSE · CG | DOC · NSE · CG | A1 |  |
| 16 | `ipos.last_scraped_at` | I | — | — | — | — · — · — | — · — · — | — |  |
| 17 | `ipos.listing_exchanges` | D | DOC | NSE | CG | DOC · CG · — | DOC · NSE · CG | A15 | OD-129 (#938, F-197): left E-1. The offer document listing sentence ("proposed to be listed on ...") decides the exchanges and the board, Prospectus > RHP > DRHP; a price band ad only when it names the exchanges (scraper/src/services/listing-sentence.ts, read from every processed document). Only when no document has been read: the exchange feed, then CG. After a document, a feed or CG naming another board is a data_conflicts row (OD129_DOCUMENT_LISTING_DISAGREES), never a union. **OD-167:** BSE removed, not printed on 3 re-checked IPOs (docs/design/probes/od167-recheck.out.json). |
| 18 | `ipos.face_value` | D | DOC | BSE | NSE | DOC · BSE · CG | DOC · NSE · CG | A2 |  |
| 19 | `ipos.allotment_date` | T | NSE | BSE | CG | BSE · CG · — | NSE · CG · — | — | **E-1** (§1.2.1) |
| 20 | `ipos.company_description` | D | DOC | — | — | DOC · — · — | DOC · — · — | F1 | D52 / OD-262: a document-only field, Chittorgarh only checks it and never fills it |
| 21 | `ipos.lead_managers` | D | DOC | NSE | BSE | DOC · BSE · CG | DOC · NSE · CG | E1 | VERIFIED: NSE returns "Book Running Lead Managers"; BSE returns Book_Running_Lead_Manager |
| 22 | `ipos.isin` | D | NSE | BSE | DOC | BSE · DOC · CG | NSE · DOC · CG | E7 | OD-286: an exchange ISIN outranks the offer document; the document fills a blank. |
| 23 | `ipos.segment` | D | DOC | NSE | CG | DOC · CG · — | DOC · NSE · CG | A15 |  **OD-167:** BSE removed, not printed on 3 re-checked IPOs (docs/design/probes/od167-recheck.out.json). |
| 24 | `ipos.offering_type` | D | DOC | BSE | CG | DOC · BSE · CG | DOC · CG · — | A11 |  |
| 25 | `ipos.scraper_locked` | I | ADMIN | — | — | ADMIN · — · — | ADMIN · — · — | — | no rank 2: admin-only by design; no external source exists |
| 26 | `ipos.last_manual_edit_at` | I | — | — | — | — · — · — | — · — · — | — |  |
| 27 | `ipos.objectives` | D | DOC | — | — | DOC · — · — | DOC · — · — | F4 | D52 / OD-262: a document-only field, Chittorgarh only checks it and never fills it |
| 28 | `ipos.bse_ipo_no` | I | BSE | — | — | BSE · — · — | BSE · — · — | — | no rank 2: BSE payload identifier |
| 29 | `ipos.bse_payload_lead_manager_count` | I | BSE | — | — | BSE · — · — | BSE · — · — | — | no rank 2: BSE payload cross-check only |
| 30 | `ipos.company_website` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | E7 |  |
| 31 | `ipos.verifier_url` | I | — | — | — | — · — · — | — · — · — | — |  |
| 32 | `ipos.cin` | D | DOC | — | — | DOC · — · — | DOC · — · — | E7 | no rank 2: no website or exchange publishes the CIN |
| 33 | `ipo_details.company_description` | D | DOC | — | — | DOC · — · — | DOC · — · — | F1 | D52 / OD-262: a document-only field, Chittorgarh only checks it and never fills it |
| 34 | `ipo_details.issue_type` | D | DOC | NSE | CG | DOC · CG · — | DOC · NSE · CG | A11 | CORRECTED: NSE returns "Issue Type: Book Building". BSE detail does NOT carry it - an earlier draft ranked BSE here |
| 35 | `ipo_details.fresh_issue` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | A5 |  **OD-167:** BSE removed, not printed on 3 re-checked IPOs (docs/design/probes/od167-recheck.out.json). |
| 36 | `ipo_details.ofs_issue` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | A6 |  **OD-167:** BSE removed, not printed on 3 re-checked IPOs (docs/design/probes/od167-recheck.out.json). |
| 37 | `ipo_details.face_value` | D | DOC | BSE | CG | DOC · BSE · CG | DOC · CG · — | A2 |  |
| 38 | `ipo_details.basis_of_allotment_date` | T | NSE | BSE | CG | BSE · CG · — | NSE · CG · — | — | **E-1** (§1.2.1) |
| 39 | `ipo_details.initiation_of_refunds_date` | T | NSE | BSE | CG | BSE · CG · — | NSE · CG · — | — | **E-1** (§1.2.1) |
| 40 | `ipo_details.credit_of_shares_date` | T | NSE | BSE | CG | BSE · CG · — | NSE · CG · — | — | **E-1** (§1.2.1) |
| 41 | `ipo_details.exchanges` | D | DOC | NSE | CG | DOC · CG · — | DOC · NSE · CG | A15 |  **OD-167:** BSE removed, not printed on 3 re-checked IPOs (docs/design/probes/od167-recheck.out.json). |
| 42 | `ipo_details.data_source` | I | — | — | — | — · — · — | — · — · — | — |  |
| 43 | `ipo_details.last_verified_at` | I | — | — | — | — · — · — | — · — · — | — |  |
| 44 | `ipo_details.compliance_officer` | D | DOC | — | — | DOC · — · — | DOC · — · — | E4 | no rank 2: named only in the filing |
| 45 | `ipo_details.compliance_officer_phone` | D | DOC | — | — | DOC · — · — | DOC · — · — | E4 | no rank 2: named only in the filing |
| 46 | `ipo_details.compliance_officer_email` | D | DOC | — | — | DOC · — · — | DOC · — · — | E4 | no rank 2: named only in the filing |
| 47 | `ipo_details.upi_cutoff_time` | D | DOC | NSE | — | DOC · — · — | DOC · NSE · — | B7 | clock time, not a date — deliberately NOT in E-1 **OD-167:** CG removed, not printed on 3 re-checked IPOs (docs/design/probes/od167-recheck.out.json). |
| 48 | `ipo_details.designated_exchange` | D | DOC | — | — | DOC · — · — | DOC · — · — | A14 | no rank 2: observed absent from both exchange payloads 2026-09-09 - neither NSE issueInfo nor BSE detail names a designated exchange |
| 49 | `ipo_details.lot_multiple` | D | DOC | BSE | CG | DOC · BSE · CG | DOC · CG · — | A3 |  |
| 50 | `ipo_details.allocation_pct` | D | DOC | — | — | DOC · — · — | DOC · — · — | A13 | no rank 2: observed absent 2026-09-09 - an earlier draft matched "Anchor Allocation Report" and mistook a document link for the allocation percentages |
| 51 | `ipo_details.pre_ipo_placement` | D | DOC | — | — | DOC · — · — | DOC · — · — | D6 | no rank 2: disclosure exists only in the filing; stored as a boolean today, but a pre-IPO placement reduces the fresh issue and should carry an amount — issue-size fields are provisional until sourced from a PROSPECTUS |
| 52 | `ipo_details.bid_windows` | D | DOC | NSE | — | DOC · — · — | DOC · NSE · — | B8 | clock windows, not dates — deliberately NOT in E-1 **OD-167:** CG removed, not printed on 3 re-checked IPOs (docs/design/probes/od167-recheck.out.json). |
| 53 | `ipo_details.promoter_shares_held` | D | DOC | — | — | DOC · — · — | DOC · — · — | D2 | no rank 2: capital-structure table only |
| 54 | `ipo_details.sebi_regulation_cited` | D | DOC | — | — | DOC · — · — | DOC · — · — | A12 | no rank 2: printed only on the advertisement |
| 55 | `ipo_details.promoter_group_transactions_since_drhp` | D | DOC | — | — | DOC · — · — | DOC · — · — | D7 | no rank 2: disclosure exists only in the filing |
| 56 | `ipo_details.cut_off_price` | D | DOC | — | — | DOC · — · — | DOC · — · — | A13 | no rank 2: the cut-off price is fixed only in the offer document; no website republishes it separately from the price band |
| 57 | `ipo_details.min_investment` | D | DOC | — | — | DOC · — · — | DOC · — · — | A13 | no rank 2: a derived investment-amount display, not separately published elsewhere |
| 58 | `ipo_details.isin` | D | DOC | NSE | BSE | DOC · BSE · CG | DOC · NSE · CG | E7 |  |
| 59 | `ipo_details.registrar_link` | D | DOC | — | — | DOC · — · — | DOC · — · — | E7 | no rank 2: no website separately publishes the per-IPO registrar link |
| 60 | `ipo_details.lead_managers` | D | DOC | BSE | CG | DOC · BSE · CG | DOC · CG · — | E7 |  |
| 61 | `ipo_details.company_address` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | E6 | OD-241: the IPO's own Chittorgarh page prints the registered office record (address lines, city, state, pin code, phone, email); fill-only below the offer document |
| 62 | `ipo_details.company_phone` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | E6 | OD-241: the IPO's own Chittorgarh page prints the registered office record (address lines, city, state, pin code, phone, email); fill-only below the offer document |
| 63 | `ipo_details.company_email` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | E6 | OD-241: the IPO's own Chittorgarh page prints the registered office record (address lines, city, state, pin code, phone, email); fill-only below the offer document |
| 64 | `ipo_details.company_city` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | E6 | OD-241: the IPO's own Chittorgarh page prints the registered office record (address lines, city, state, pin code, phone, email); fill-only below the offer document |
| 65 | `ipo_details.company_state` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | E6 | OD-241: the IPO's own Chittorgarh page prints the registered office record (address lines, city, state, pin code, phone, email); fill-only below the offer document |
| 66 | `ipo_details.company_pincode` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | E6 | OD-241: the IPO's own Chittorgarh page prints the registered office record (address lines, city, state, pin code, phone, email); fill-only below the offer document |
| 67 | `ipo_details.qib_shares_offered` | D | DOC | NSE | — | DOC · — · — | DOC · NSE · — | A13 | no rank 2: the exchange circular carries the allocation |
| 68 | `ipo_details.nii_shares_offered` | D | DOC | NSE | — | DOC · — · — | DOC · NSE · — | A13 | no rank 2: the exchange circular carries the allocation |
| 69 | `ipo_details.retail_shares_offered` | D | DOC | NSE | — | DOC · — · — | DOC · NSE · — | A13 | no rank 2: the exchange circular carries the allocation |
| 70 | `ipo_details.retail_max_allottees` | D | DOC | NSE | — | DOC · — · — | DOC · NSE · — | A16 | no rank 2: the exchange circular carries the allocation |
| 71 | `ipo_details.employee_shares_offered` | D | DOC | NSE | — | DOC · — · — | DOC · NSE · — | A16 | no rank 2: the exchange circular carries the allocation |
| 72 | `ipo_details.anchor_shares_offered` | D | DOC | NSE | — | DOC · — · — | DOC · NSE · — | A16 | no rank 2: the exchange circular carries the allocation |
| 73 | `ipo_details.max_retail_subscription` | D | DOC | NSE | — | DOC · — · — | DOC · NSE · — | A16 | no rank 2: the exchange circular carries the allocation |
| 74 | `ipo_details.max_employee_subscription` | D | DOC | NSE | — | DOC · — · — | DOC · NSE · — | A16 | no rank 2: the exchange circular carries the allocation |
| 75 | `ipo_details.employee_discount` | D | DOC | NSE | — | DOC · — · — | DOC · NSE · — | A16 | no rank 2: the exchange circular carries the allocation |
| 76 | `ipo_details.sponsor_banks` | D | DOC | NSE | BSE | DOC · BSE · — | DOC · NSE · — | E6 | CORRECTED 2026-09-09: BOTH exchanges carry it - NSE issueInfo "Sponsor Bank", BSE detail Sponsor_Bank. An earlier draft called it filing-only **OD-167:** CG removed, not printed on 3 re-checked IPOs (docs/design/probes/od167-recheck.out.json). |
| 77 | `ipo_details.tick_size` | D | DOC | NSE | BSE | DOC · BSE · — | DOC · NSE · — | A1 | CORRECTED 2026-09-09: BOTH exchanges carry it - NSE "Tick Size", BSE Tick_Size **OD-167:** CG removed, not printed on 3 re-checked IPOs (docs/design/probes/od167-recheck.out.json). |
| 78 | `ipo_details.ipo_market_timings` | D | DOC | NSE | BSE | DOC · BSE · — | DOC · NSE · — | B8 | CORRECTED 2026-09-09: BOTH exchanges carry it - NSE "IPO Market Timings", BSE IPO_Market_Timings **OD-167:** CG removed, not printed on 3 re-checked IPOs (docs/design/probes/od167-recheck.out.json). |
| 79 | `ipo_details.category_details` | D | DOC | NSE | — | DOC · — · — | DOC · NSE · — | A13 | no rank 2: the exchange circular carries the allocation |
| 80 | `ipo_details.sub_categories_upi` | D | DOC | NSE | — | DOC · — · — | DOC · NSE · — | B7 | no rank 2: the exchange circular carries the allocation |
| 81 | `financial_data.revenue_fy2022` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | C1 | Moneycontrol retired 2026-09-09 (MC_SERVES is empty); NSE/BSE payloads carry no restated financials, so CG is the only remaining website source |
| 82 | `financial_data.revenue_fy2023` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | C1 | Moneycontrol retired 2026-09-09 (MC_SERVES is empty); NSE/BSE payloads carry no restated financials, so CG is the only remaining website source |
| 83 | `financial_data.revenue_fy2024` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | C1 | Moneycontrol retired 2026-09-09 (MC_SERVES is empty); NSE/BSE payloads carry no restated financials, so CG is the only remaining website source |
| 84 | `financial_data.profit_fy2022` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | C1 | Moneycontrol retired 2026-09-09 (MC_SERVES is empty); NSE/BSE payloads carry no restated financials, so CG is the only remaining website source |
| 85 | `financial_data.profit_fy2023` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | C1 | Moneycontrol retired 2026-09-09 (MC_SERVES is empty); NSE/BSE payloads carry no restated financials, so CG is the only remaining website source |
| 86 | `financial_data.profit_fy2024` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | C1 | Moneycontrol retired 2026-09-09 (MC_SERVES is empty); NSE/BSE payloads carry no restated financials, so CG is the only remaining website source |
| 87 | `financial_data.net_worth` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | C2 | Moneycontrol retired 2026-09-09 (MC_SERVES is empty); NSE/BSE payloads carry no restated financials, so CG is the only remaining website source |
| 88 | `financial_data.eps` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | C6 | Moneycontrol retired 2026-09-09 (MC_SERVES is empty); NSE/BSE payloads carry no restated financials, so CG is the only remaining website source |
| 89 | `financial_data.roe` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | — | Moneycontrol retired 2026-09-09 (MC_SERVES is empty); NSE/BSE payloads carry no restated financials, so CG is the only remaining website source |
| 90 | `financial_data.debt_to_equity` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | — | Moneycontrol retired 2026-09-09 (MC_SERVES is empty); NSE/BSE payloads carry no restated financials, so CG is the only remaining website source |
| 91 | `financial_data.reserves_and_surplus` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | C2 | Moneycontrol retired 2026-09-09 (MC_SERVES is empty); NSE/BSE payloads carry no restated financials, so CG is the only remaining website source |
| 92 | `financial_data.total_assets` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | C2 | Moneycontrol retired 2026-09-09 (MC_SERVES is empty); NSE/BSE payloads carry no restated financials, so CG is the only remaining website source |
| 93 | `financial_data.total_borrowing` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | C2 | Moneycontrol retired 2026-09-09 (MC_SERVES is empty); NSE/BSE payloads carry no restated financials, so CG is the only remaining website source |
| 94 | `financial_data.promoter_holding_pre_issue` | D | DOC | — | — | DOC · — · — | DOC · — · — | D8 | OD-308: read from the offer document; no website figure is stored as ours |
| 95 | `financial_data.promoter_holding_post_issue` | D | DOC | — | — | DOC · — · — | DOC · — · — | D8 | OD-316: printed or worked out from the offer document; no website supplies it |
| 96 | `financial_data.market_cap` | D | DOC | — | — | DOC · — · — | DOC · — · — | A8 | OD-284: computed from the offer document share count x upper price; no website supplies it |
| 97 | `financial_data.pre_ipo_eps` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | C6 | Moneycontrol retired 2026-09-09 (MC_SERVES is empty); NSE/BSE payloads carry no restated financials, so CG is the only remaining website source |
| 98 | `financial_data.post_ipo_eps` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | C6 | Moneycontrol retired 2026-09-09 (MC_SERVES is empty); NSE/BSE payloads carry no restated financials, so CG is the only remaining website source |
| 99 | `financial_data.ronw` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | A10 | Moneycontrol retired 2026-09-09 (MC_SERVES is empty); NSE/BSE payloads carry no restated financials, so CG is the only remaining website source |
| 100 | `financial_data.pe_ratio` | D | DOC | — | — | DOC · — · — | DOC · — · — | A9 | no rank 2: observed 2026-09-08: CG prints a PE Ratio column only for OTHER recently listed IPOs in a comparison table, never this IPO own |
| 101 | `financial_data.ebitda_fy2022` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | C1 | Moneycontrol retired 2026-09-09 (MC_SERVES is empty); NSE/BSE payloads carry no restated financials, so CG is the only remaining website source |
| 102 | `financial_data.ebitda_fy2023` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | C1 | Moneycontrol retired 2026-09-09 (MC_SERVES is empty); NSE/BSE payloads carry no restated financials, so CG is the only remaining website source |
| 103 | `financial_data.ebitda_fy2024` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | C1 | Moneycontrol retired 2026-09-09 (MC_SERVES is empty); NSE/BSE payloads carry no restated financials, so CG is the only remaining website source |
| 104 | `financial_data.total_income_fy2022` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | C1 | Moneycontrol retired 2026-09-09 (MC_SERVES is empty); NSE/BSE payloads carry no restated financials, so CG is the only remaining website source |
| 105 | `financial_data.total_income_fy2023` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | C1 | Moneycontrol retired 2026-09-09 (MC_SERVES is empty); NSE/BSE payloads carry no restated financials, so CG is the only remaining website source |
| 106 | `financial_data.total_income_fy2024` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | C1 | Moneycontrol retired 2026-09-09 (MC_SERVES is empty); NSE/BSE payloads carry no restated financials, so CG is the only remaining website source |
| 107 | `financial_data.current_ratio` | D | DOC | — | — | DOC · — · — | DOC · — · — | C9 | no rank 2: KPI table only |
| 108 | `financial_data.quick_ratio` | D | DOC | — | — | DOC · — · — | DOC · — · — | C9 | no rank 2: KPI table only |
| 109 | `financial_data.inventory_turnover` | D | DOC | — | — | DOC · — · — | DOC · — · — | C9 | no rank 2: KPI table only |
| 110 | `financial_statements.fiscal_year` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | C1 | CG restated table carries this per fiscal year |
| 111 | `financial_statements.revenue` | D | DOC | — | — | DOC · — · — | DOC · — · — | C1 | CG restated table carries this per fiscal year **OD-167:** CG removed, not printed on 3 re-checked IPOs (docs/design/probes/od167-recheck.out.json). |
| 112 | `financial_statements.total_income` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | C1 | CG restated table carries this per fiscal year |
| 113 | `financial_statements.ebitda` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | C1 | CG restated table carries this per fiscal year |
| 114 | `financial_statements.pat` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | C1 | CG restated table carries this per fiscal year |
| 115 | `financial_statements.net_worth` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | C2 | CG gives the most-recent year only, not the full series |
| 116 | `financial_statements.basis` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | C8 | OBSERVED on a live CG page: heading gives restated/consolidated, footer gives the unit, and a note flags a year on a different basis |
| 117 | `financial_statements.unit` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | C7 | OBSERVED on a live CG page: heading gives restated/consolidated, footer gives the unit, and a note flags a year on a different basis |
| 118 | `financial_statements.eps_basic` | D | DOC | — | — | DOC · — · — | DOC · — · — | C6 | no rank 2: observed absent from a live CG detail page 2026-09-08 - it prints a single pre/post-issue EPS pair, never the per-fiscal-year basic-vs-diluted split, and no cash-flow line |
| 119 | `financial_statements.eps_diluted` | D | DOC | — | — | DOC · — · — | DOC · — · — | C6 | no rank 2: observed absent from a live CG detail page 2026-09-08 - it prints a single pre/post-issue EPS pair, never the per-fiscal-year basic-vs-diluted split, and no cash-flow line |
| 120 | `financial_statements.op_cash_flow` | D | DOC | — | — | DOC · — · — | DOC · — · — | C3 | no rank 2: observed absent from a live CG detail page 2026-09-08 - it prints a single pre/post-issue EPS pair, never the per-fiscal-year basic-vs-diluted split, and no cash-flow line |
| 121 | `financial_statements.dscr` | D | DOC | — | — | DOC · — · — | DOC · — · — | C4 | no rank 2: DSCR appears only in the Risk Factors financial tables |
| 122 | `financial_statements.rent_expense` | D | DOC | — | — | DOC · — · — | DOC · — · — | C5 | no rank 2: rent expense line appears only in Other Financial Information |
| 123 | `ipo_valuation.price_floor` | D | DOC | NSE | BSE | DOC · BSE · CG | DOC · NSE · CG | A1 | same number as ipos.price_range_min |
| 124 | `ipo_valuation.price_cap` | D | DOC | NSE | BSE | DOC · BSE · CG | DOC · NSE · CG | A1 | same number as ipos.price_range_max |
| 125 | `ipo_valuation.mcap_at_cap` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | A8 | CG prints a single market cap, which is the at-cap figure |
| 126 | `ipo_valuation.pe_at_cap` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | A9 | CG prints a single post-issue P/E, which is the at-cap figure (same logic as mcap_at_cap) |
| 127 | `ipo_valuation.holding_post_pct_at_floor` | D | DOC | — | — | DOC · — · — | DOC · — · — | A8 | no rank 2: only the price band advert prints the holding at the floor price |
| 128 | `ipo_valuation.holding_post_pct_at_cap` | D | DOC | — | — | DOC · — · — | DOC · — · — | A8 | no rank 2: only the price band advert prints the holding at the cap price |
| 129 | `ipo_valuation.mcap_at_floor` | D | DOC | — | — | DOC · — · — | DOC · — · — | A8 | no rank 2: CG prints only ONE market cap (the at-cap one); no website prints the value at the floor price |
| 130 | `ipo_valuation.pe_at_floor` | D | DOC | — | — | DOC · — · — | DOC · — · — | A9 | no rank 2: CG prints only ONE P/E (post-issue, at cap); no website prints the value at the floor price |
| 131 | `ipo_valuation.ronw_weighted_3y` | D | DOC | — | — | DOC · — · — | DOC · — · — | A10 | no rank 2: CG prints a single-year RoNW; the 3-year WEIGHTED average is a different metric and appears only in the advertisement |
| 132 | `ipo_valuation.pricing_event` | I | DOC | — | — | DOC · — · — | DOC · — · — | — | no rank 2: not a sourced value - it records WHICH document produced the row (PRICE_BAND_AD vs PROSPECTUS) |
| 133 | `ipo_valuation.shares_at_floor` | D | DOC | — | — | DOC · — · — | DOC · — · — | A7 | no rank 2: a share COUNT at a specific price point; websites publish the rupee issue size, never the share split at floor vs cap |
| 134 | `ipo_valuation.shares_at_cap` | D | DOC | — | — | DOC · — · — | DOC · — · — | A7 | no rank 2: a share COUNT at a specific price point; websites publish the rupee issue size, never the share split at floor vs cap |
| 135 | `ipo_valuation.fresh_shares_at_floor` | D | DOC | — | — | DOC · — · — | DOC · — · — | A7 | no rank 2: a share COUNT at a specific price point; websites publish the rupee issue size, never the share split at floor vs cap |
| 136 | `ipo_valuation.fresh_shares_at_cap` | D | DOC | — | — | DOC · — · — | DOC · — · — | A7 | no rank 2: a share COUNT at a specific price point; websites publish the rupee issue size, never the share split at floor vs cap |
| 137 | `ipo_valuation.ofs_shares` | D | DOC | — | — | DOC · — · — | DOC · — · — | A7 | no rank 2: a share COUNT at a specific price point; websites publish the rupee issue size, never the share split at floor vs cap |
| 138 | `ipo_valuation.total_shares_at_floor` | D | DOC | — | — | DOC · — · — | DOC · — · — | A7 | no rank 2: a share COUNT at a specific price point; websites publish the rupee issue size, never the share split at floor vs cap |
| 139 | `ipo_valuation.total_shares_at_cap` | D | DOC | — | — | DOC · — · — | DOC · — · — | A7 | no rank 2: a share COUNT at a specific price point; websites publish the rupee issue size, never the share split at floor vs cap |
| 140 | `ipo_valuation.face_value_multiple_floor` | C | — | — | — | — · — · — | — · — · — | — | computed: price_floor ÷ face_value |
| 141 | `ipo_valuation.face_value_multiple_cap` | C | — | — | — | — · — · — | — · — · — | — | computed: price_cap ÷ face_value |
| 142 | `ipo_valuation.pe_not_ascertainable_reason` | D | DOC | — | — | DOC · — · — | DOC · — · — | A9 | no rank 2: reason text printed only alongside a null PE in the document |
| 143 | `promoters.name` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | D1 | OBSERVED 2026-09-08 on a live CG IPO page: "Company Promoters: <names>". An earlier draft called this document-only; a real fetch disproved it |
| 144 | `promoters.waca` | D | DOC | — | — | DOC · — · — | DOC · — · — | D3 | no rank 2: basis-for-offer-price table only |
| 145 | `promoters.is_promoter_group` | D | DOC | — | — | DOC · — · — | DOC · — · — | D1 | no rank 2: capital-structure table only |
| 146 | `ipo_intermediaries.role` | D | DOC | BSE | CG | DOC · BSE · CG | DOC · CG · — | E1–E6 |  |
| 147 | `ipo_intermediaries.name` | D | DOC | BSE | CG | DOC · BSE · CG | DOC · CG · — | E1–E6 |  |
| 148 | `ipo_risk_factors.seq` | D | DOC | — | — | DOC · — · — | DOC · — · — | F2 | no rank 2: risk factors exist only in the filing |
| 149 | `ipo_risk_factors.heading` | D | DOC | — | — | DOC · — · — | DOC · — · — | F2 | no rank 2: risk factors exist only in the filing |
| 150 | `brlm_track_record.brlm_name` | D | DOC | — | — | DOC · — · — | DOC · — · — | E2 | no rank 2: only the advertisement prints it. CG has lead-manager performance pages that MIGHT serve as rank 2 - unverified and unscraped, listed as a candidate in A.3, not as a rank |
| 151 | `brlm_track_record.as_of_date` | D | DOC | — | — | DOC · — · — | DOC · — · — | E2 | no rank 2: historical, never moves |
| 152 | `brlm_track_record.issues_3y` | D | DOC | — | — | DOC · — · — | DOC · — · — | E2 | no rank 2: only the advertisement prints it. CG has lead-manager performance pages that MIGHT serve as rank 2 - unverified and unscraped, listed as a candidate in A.3, not as a rank |
| 153 | `brlm_track_record.closed_below_issue_price` | D | DOC | — | — | DOC · — · — | DOC · — · — | E2 | no rank 2: only the advertisement prints it. CG has lead-manager performance pages that MIGHT serve as rank 2 - unverified and unscraped, listed as a candidate in A.3, not as a rank |
| 154 | `promoters.shares_held` | D | DOC | — | — | DOC · — · — | DOC · — · — | D2 | no rank 2: capital-structure table only |
| 155 | `promoters.waca_last_year` | D | DOC | — | — | DOC · — · — | DOC · — · — | D4 | no rank 2: basis-for-offer-price table only |
| 156 | `ipo_intermediaries.sebi_reg_no` | D | DOC | — | — | DOC · — · — | DOC · — · — | E3 | no rank 2: SEBI registration number printed only in the intermediaries section |
| 157 | `ipo_intermediaries.contact_person` | D | DOC | — | — | DOC · — · — | DOC · — · — | E4 | no rank 2: named only in the filing |
| 158 | `ipo_intermediaries.phone` | D | DOC | — | — | DOC · — · — | DOC · — · — | E4 | no rank 2: named only in the filing |
| 159 | `ipo_intermediaries.email` | D | DOC | — | — | DOC · — · — | DOC · — · — | E4 | no rank 2: named only in the filing |
| 160 | `ipo_intermediaries.grievance_email` | D | DOC | — | — | DOC · — · — | DOC · — · — | E4 | no rank 2: named only in the filing |
| 161 | `ipo_risk_factors.body` | D | DOC | — | — | DOC · — · — | DOC · — · — | F2 | no rank 2: risk factors exist only in the filing |
| 162 | `ipo_risk_factors.kpis` | D | DOC | — | — | DOC · — · — | DOC · — · — | F3 | no rank 2: concentration KPIs exist only in the filing |
| 163 | `promoter_acquisition_ranges.period` | D | DOC | — | — | DOC · — · — | DOC · — · — | D5 | no rank 2: the WACA 1y/18m/3y table exists only in the filing |
| 164 | `promoter_acquisition_ranges.waca` | D | DOC | — | — | DOC · — · — | DOC · — · — | D5 | no rank 2: the WACA 1y/18m/3y table exists only in the filing |
| 165 | `promoter_acquisition_ranges.cap_multiple` | D | DOC | — | — | DOC · — · — | DOC · — · — | D5 | no rank 2: the WACA 1y/18m/3y table exists only in the filing |
| 166 | `promoter_acquisition_ranges.price_low` | D | DOC | — | — | DOC · — · — | DOC · — · — | D5 | no rank 2: the WACA 1y/18m/3y table exists only in the filing |
| 167 | `promoter_acquisition_ranges.price_high` | D | DOC | — | — | DOC · — · — | DOC · — · — | D5 | no rank 2: the WACA 1y/18m/3y table exists only in the filing |
| 168 | `peer_companies.company_name` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | C9 |  |
| 169 | `peer_companies.is_listed` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | C9 |  |
| 170 | `peer_companies.pe_ratio` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | C9 |  |
| 171 | `peer_companies.eps` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | C9 |  |
| 172 | `peer_companies.diluted_eps` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | C9 |  |
| 173 | `peer_companies.ronw` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | C9 |  |
| 174 | `peer_companies.nav` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | C9 |  |
| 175 | `peer_companies.pbv_ratio` | D | DOC | CG | — | DOC · CG · — | DOC · CG · — | C9 | CORRECTED 2026-09-09: a real CG page carries both a company-level Price to Book Value row and a peer-table P/BV Ratio column; the 2026-09-08 absence was one page that had not been filled, not a capability limit (F-59) |
| 176 | `peer_companies.data_source` | I | — | — | — | — · — · — | — · — · — | — |  |
| 177 | `peer_companies.last_updated` | I | — | — | — | — · — · — | — · — · — | — |  |
| 178 | `peer_companies.financial_statement_type` | D | DOC | — | — | DOC · — · — | DOC · — · — | C8 | no rank 2: CG does not print which basis (restated/standalone) the peer figures use |
| 179 | `anchor_investors.bid_date` | T | NSE | BSE | CG | BSE · CG · — | NSE · CG · — | — | **E-1** (§1.2.1) |
| 180 | `anchor_investors.total_shares_offered` | D | DOC | — | — | DOC · — · — | DOC · — · — | anchor report | no rank 2: the anchor allocation report IS the exchange filing; there is no separate second publisher of the anchor book |
| 181 | `anchor_investors.total_amount_raised` | D | DOC | — | — | DOC · — · — | DOC · — · — | anchor report | no rank 2: the anchor allocation report IS the exchange filing; there is no separate second publisher of the anchor book |
| 182 | `anchor_investors.anchor_investors_count` | D | DOC | — | — | DOC · — · — | DOC · — · — | anchor report | no rank 2: the anchor allocation report IS the exchange filing; there is no separate second publisher of the anchor book |
| 183 | `anchor_investors.investor_list` | D | DOC | — | — | DOC · — · — | DOC · — · — | anchor report | no rank 2: the anchor allocation report IS the exchange filing; there is no separate second publisher of the anchor book |
| 184 | `anchor_investors.lock_in_50_percent_date` | C | — | — | — | — · — · — | — · — · — | — | computed: EFFECTIVE 2022-04-01 ONWARD: allotment_date + 29 days (OD-360; SEBI ICDR 2018 Schedule XIII Part A, the 50/30 and 50/90 split introduced for issues opening on or after 1 April 2022). BEFORE that date the split did not exist and this field must be left empty rather than computed - F-65: an unconditional formula walked backwards by the 22:00 closed-IPO job would publish a lock-in expiry that never legally existed. Live code uses bid_date (anchor-investors-scraper.ts:302) rather than allotment_date: a production bug, about a week early |
| 185 | `anchor_investors.lock_in_remaining_date` | C | — | — | — | — · — · — | — · — · — | — | computed: EFFECTIVE 2022-04-01 ONWARD: allotment_date + 89 days (OD-360; SEBI ICDR 2018 Schedule XIII Part A, the 50/30 and 50/90 split introduced for issues opening on or after 1 April 2022). BEFORE that date the split did not exist and this field must be left empty rather than computed - F-65: an unconditional formula walked backwards by the 22:00 closed-IPO job would publish a lock-in expiry that never legally existed. Live code uses bid_date (anchor-investors-scraper.ts:302) rather than allotment_date: a production bug, about a week early |
| 186 | `documents.type` | I | — | — | — | — · — · — | — · — · — | — |  |
| 187 | `documents.title` | I | — | — | — | — · — · — | — · — · — | — |  |
| 188 | `documents.url` | I | — | — | — | — · — · — | — · — · — | — |  |
| 189 | `documents.file_size` | I | — | — | — | — · — · — | — · — · — | — |  |
| 190 | `documents.uploaded_at` | I | — | — | — | — · — · — | — · — · — | — |  |
| 191 | `documents.exchange` | I | — | — | — | — · — · — | — · — · — | — |  |
| 192 | `documents.media_type` | I | — | — | — | — · — · — | — · — · — | — |  |
| 193 | `documents.sequence_number` | I | — | — | — | — · — · — | — · — · — | — |  |
| 194 | `documents.is_active` | I | — | — | — | — · — · — | — · — · — | — |  |
| 195 | `documents.extraction_status` | I | — | — | — | — · — · — | — · — · — | — |  |
| 196 | `documents.extracted_at` | I | — | — | — | — · — · — | — · — · — | — |  |
| 197 | `documents.extraction_error` | I | — | — | — | — · — · — | — · — · — | — |  |
| 198 | `documents.retry_count` | I | — | — | — | — · — · — | — · — · — | — |  |
| 199 | `documents.sha256` | I | — | — | — | — · — · — | — · — · — | — |  |
| 200 | `documents.filing_date` | D | DOC | — | — | DOC · — · — | DOC · — · — | B9 | historical — never moves; the doc-type healing rule depends on it **OD-167:** BSE removed, not printed on 3 re-checked IPOs (docs/design/probes/od167-recheck.out.json). |
| 201 | `subscriptions.timestamp` | I | — | — | — | — · — · — | — · — · — | — |  |
| 202 | `subscriptions.qib_subscription` | X | NSE | BSE | CG | BSE · CG · — | NSE · CG · — | — | no rank 2: no document can carry a live figure |
| 203 | `subscriptions.nii_subscription` | X | NSE | BSE | CG | BSE · CG · — | NSE · CG · — | — | no rank 2: no document can carry a live figure |
| 204 | `subscriptions.retail_subscription` | X | NSE | BSE | CG | BSE · CG · — | NSE · CG · — | — | no rank 2: no document can carry a live figure |
| 205 | `subscriptions.total_subscription` | X | NSE | BSE | CG | BSE · CG · — | NSE · CG · — | — | no rank 2: no document can carry a live figure |
| 206 | `subscriptions.employee_subscription` | X | NSE | BSE | — | BSE · — · — | NSE · — · — | — | no rank 2: no document can carry a live figure |
| 207 | `subscriptions.b_nii_subscription` | X | NSE | BSE | — | BSE · — · — | NSE · — · — | — | no rank 2: no document can carry a live figure |
| 208 | `subscriptions.s_nii_subscription` | X | NSE | BSE | — | BSE · — · — | NSE · — · — | — | no rank 2: no document can carry a live figure |
| 209 | `subscriptions.total_shares_bid` | X | NSE | BSE | — | BSE · — · — | NSE · — · — | — | no rank 2: no document can carry a live figure |
| 210 | `subscriptions.shares_offered` | X | NSE | BSE | — | BSE · — · — | NSE · — · — | — | no rank 2: no document can carry a live figure |
| 211 | `subscriptions.scope` | I | — | — | — | — · — · — | — · — · — | — |  |
| 212 | `gmp_records.timestamp` | I | — | — | — | — · — · — | — · — · — | — |  |
| 213 | `gmp_records.gmp` | W | IG | CG | — | IG · CG · — | IG · CG · — | — | no rank 2: grey market has no official source, ever |
| 214 | `gmp_records.source` | I | — | — | — | — · — · — | — · — · — | — |  |
| 215 | `gmp_records.gmp_percentage` | C | — | — | — | — · — · — | — · — · — | — | computed: gmp ÷ price_range_max × 100 |
| 216 | `listing_performance.listing_price` | M | NSE | BSE | CG | BSE · CG · — | NSE · CG · — | — | no rank 2: post-listing market data |
| 217 | `listing_performance.issue_price` | C | — | — | — | — · — · — | — · — · — | — | computed: ipos.price_range_max at listing |
| 218 | `listing_performance.listing_gain_percent` | C | — | — | — | — · — · — | — · — · — | — | computed: (listing − issue) ÷ issue × 100 |
| 219 | `listing_performance.current_price` | M | NSE | BSE | CG | BSE · CG · — | NSE · CG · — | — | no rank 2: post-listing market data |
| 220 | `listing_performance.current_gain_percent` | C | — | — | — | — · — · — | — · — · — | — | computed: (current − issue) ÷ issue × 100 |
| 221 | `listing_performance.last_updated` | I | — | — | — | — · — · — | — · — · — | — |  |
| 222 | `listing_performance.current_price_bse` | M | BSE | — | — | BSE · — · — | N/A · N/A · N/A | — | no rank 2: BSE quote by definition |
| 223 | `listing_performance.current_price_nse` | M | NSE | — | — | N/A · N/A · N/A | NSE · — · — | — | no rank 2: NSE quote by definition |
| 224 | `listing_performance.symbol` | C | — | — | — | — · — · — | — · — · — | — | computed: copy of ipos.symbol |
| 225 | `listing_performance.company_name` | C | — | — | — | — · — · — | — · — · — | — | computed: copy of ipos.company_name |
| 226 | `listing_performance.listing_date` | C | — | — | — | — · — · — | — · — · — | — | computed: copy of ipos.listing_date (E-1 sourced) |
| 227 | `listing_performance.data_source` | I | — | — | — | — · — · — | — · — · — | — |  |
| 228 | `ipo_demand_graph.timestamp` | I | — | — | — | — · — · — | — · — · — | — |  |
| 229 | `ipo_demand_graph.price_point` | X | NSE | BSE | — | BSE · — · — | NSE · — · — | — | no rank 2: live bid book; no document can carry it. Also N/A whenever ipo_details.issue_type = FIXED_PRICE (F-26) — a fixed-price issue has no bid book |
| 230 | `ipo_demand_graph.is_cut_off` | X | NSE | BSE | — | BSE · — · — | NSE · — · — | — | no rank 2: live bid book; no document can carry it. Also N/A whenever ipo_details.issue_type = FIXED_PRICE (F-26) — a fixed-price issue has no bid book |
| 231 | `ipo_demand_graph.cumulative_quantity` | X | NSE | BSE | — | BSE · — · — | NSE · — · — | — | no rank 2: live bid book; no document can carry it. Also N/A whenever ipo_details.issue_type = FIXED_PRICE (F-26) — a fixed-price issue has no bid book |
| 232 | `ipo_demand_graph.exchange` | X | NSE | BSE | — | BSE · — · — | NSE · — · — | — | no rank 2: live bid book; no document can carry it. Also N/A whenever ipo_details.issue_type = FIXED_PRICE (F-26) — a fixed-price issue has no bid book |
| 233 | `registrars.name` | D | DOC | REG | CG | DOC · REG · CG | DOC · REG · CG | E3 |  |
| 234 | `registrars.short_name` | D | DOC | REG | — | DOC · REG · — | DOC · REG · — | E3 |  **OD-167:** CG removed, not printed on 3 re-checked IPOs (docs/design/probes/od167-recheck.out.json). |
| 235 | `registrars.email` | D | DOC | REG | CG | DOC · REG · CG | DOC · REG · CG | E3 |  |
| 236 | `registrars.phone` | D | DOC | REG | CG | DOC · REG · CG | DOC · REG · CG | E3 |  |
| 237 | `registrars.website` | D | REG | DOC | CG | REG · DOC · CG | REG · DOC · CG | E3 | the registrar itself is authoritative for its own URL |
| 238 | `registrars.allotment_check_url` | I | REG | — | — | REG · — · — | REG · — · — | — | no rank 2: the registrar owns this URL |
| 239 | `registrars.address` | D | DOC | REG | — | DOC · REG · — | DOC · REG · — | E3 |  **OD-167:** CG removed, not printed on 3 re-checked IPOs (docs/design/probes/od167-recheck.out.json). |
| 240 | `registrars.active` | I | ADMIN | — | — | ADMIN · — · — | ADMIN · — · — | — | no rank 2: admin-only by design; no external source exists |
| 241 | `registrars.allotment_url_healthy` | I | — | — | — | — · — · — | — · — · — | — |  |
| 242 | `registrars.allotment_url_checked_at` | I | — | — | — | — · — · — | — · — · — | — |  |

### A.2 Offering-type coverage

How many of the 240 fields apply to each offering type. A high `N/A` count is correct, not a
shortfall: a buyback has no price band, no anchor book and no peer comparison.

| Offering type | IPOs on prod | Fields N/A | Fields with a live resolution |
|---|---:|---:|---:|
| FPO | 0 | 0 | 242 |
| RIGHTS | 8 | 40 | 202 |
| OFS | 19 | 47 | 195 |
| NCD | 7 | 88 | 154 |
| INVITS | 3 | 94 | 148 |
| REITS | 2 | 94 | 148 |
| TENDER | 16 | 115 | 127 |
| BUYBACK | 1 | 115 | 127 |


**FPO shows 240 applicable and 0 N/A because it follows mainboard exactly, minus the draft-prospectus
stage. There are zero FPO rows on production, so none of it has ever been exercised — it is the least
trustworthy column in this appendix and is flagged as such in §7.3 item 3.**

**OFS and BUYBACK (20 IPOs) have never had a single provenance row written**, so for them this
appendix describes an intention rather than a correction of existing behaviour.

