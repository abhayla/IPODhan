# Module 2 spec: Identity (M-ID)

The one home for what module 2 must do (OD-382): which stored IPO a web page, exchange row or document belongs to. The thread brief is [identity-matching.md](identity-matching.md). Rules written in full as OD rows in [the pull-model spec](../design/data-sourcing-pull-model.md) are summarised here and governed there.

State checked 26 Dec 2026: main `d477090a`, production `72394a323997`. Production dry runs of 26 Dec are in section 3; nothing was written.

Words: **Live** decides today. **Shadow** logs only. **Off** built, switched off. **Not built**. **Not checked**: the code was not read for this rule. All decisions below are Abhay's unless marked C (coordinator).

## 1. Rules

| Rule | Spec | Today |
|---|---|---|
| D12: match by CIN, then exchange symbol or code, then name plus open date. No match, or two, is held, never guessed. A document whose CIN belongs to another IPO is refused | OD-248, OD-177 | The live matcher is `packages/shared/src/repositories/ipo-identity.ts` (section 1A). `scraper/src/utils/match-ipo.ts` and the shared `matchIpo` have no live caller |
| D38: a doubtful claim looks up its own proof (exchange page and offer-document cover together) and binds only when both official sources agree; a web search never binds alone | OD-248 | Shadow (daily key lookup); BSE code and ISIN fill is live and writes blanks only |
| D40: if the two disagree, a third official source decides 2 of 3; with no majority the fields stay awaited and are re-checked daily. Upcoming and open IPOs reach the admin the same day, listed ones after 3 days | OD-249 | Shadow |
| D47: a held claim is a durable record with reason, candidates and first-seen time, re-checked every cycle, shown with its age on an admin screen; closed after 30 days of silence from its source | OD-256 | Live |
| D41: page links are made by a score (name about 70% or more, open and close dates, ISIN, board, size): best at least 9 and 3 ahead, else hold. Limits live in the rules table | OD-250 | **Partly.** Stored links are judged by the score (live, D43). A new link is still chosen by the exact-name rule; the score runs beside it in shadow |
| D43: a stored page link is judged by scoring the page itself; unreadable keeps the last verdict; never judged means no new value | OD-252 | Live |
| D39, D45: twins merge only on proof (shared CIN or ISIN, or an ISIN the BSE list maps to the other row), for every status, with the dropped link redirected, the merge logged and reversible | OD-254, OD-266 | Off on production (`ENABLE_IDENTITY_TWIN_MERGE`, `ENABLE_TYPO_TWIN_MERGE`), on for staging |
| D44: a slug is fixed unless provably wrong (brand or "-ipo" text, a twin suffix, a name corrected within 7 days); it changes once, with a redirect kept at least a year; merge first; the older row's slug survives | OD-253 | Off everywhere (`ENABLE_SLUG_RENAME`) |
| D42: a newspaper advert block counts only if CIN, name (70% or more) and price band all agree. Design and staging replay only | OD-251 | Not built, and decided against for now (C, 26 Dec): the staging replay read 3 of 121 stored adverts (238 held, 116 files no longer on disk, 1 too large; 107 print no CIN). Pass mark stays 0 wrong values |
| D46: a new IPO gets its row when Chittorgarh lists its dates; a later exchange record binds by name without dates and never makes a second row. Design only | OD-255 | Early-row recorder runs; row creation not built. Pass mark: 0 wrong binds, 0 twins over the next 10 new IPOs |
| D21: venue is its own ranked claim; board known but venue unknown uses the stricter SME rules; a later move to mainboard is a note only | module 1 spec, section 1.1 | Used by the source order, which is off |
| D66: build order PR 1 (matching and proof), PR 2 (merges and links), PR 3 (adverts and early pages) only if both staging tests give 0 wrong; any wrong result goes back to Abhay | OD-382 | PR 1 and PR 2 are on production; PR 3 not started |

## 1A. Before values from different sources join one IPO

Module 1 saves one answer per source per IPO ([module 1 spec](write-path-spec.md) section 0). An answer may be filed under an IPO only when:

| Condition | Spec | State on production (28 Dec 2026 IST; code read on `561e1ed737`, switches from the 26 Dec reading) |
|---|---|---|
| It is matched by CIN, then symbol or code, then name plus open date; no match or two is held, never guessed | D12 | Live matcher: `packages/shared/src/repositories/ipo-identity.ts` (CIN, ISIN, symbol, then name, slug and fuzzy name). Whether every name step also needs the open date: not checked |
| A document whose CIN belongs to another company is refused | D12 | Live (`scraper/src/services/document-other-ipo-guard.ts`) |
| A web page is used only if the page itself scores as this IPO; a doubtful claim needs two official sources | D38, D41, D43 | Stored Chittorgarh links are judged by score; a new link is still chosen by exact name (score in shadow) |
| A held claim stays a recorded claim and files no answer under any IPO | D47 | Live |
| One company has one row, so its answers are not split | D39, D45 | **Not true for every company:** twin merge and slug rename are off on production; Rays of Belief and Global Ocean still have two rows |

This is enough to start collecting from all sources. The Rays of Belief merge (section 3, item 1) runs beside it and does not block the other IPOs. (P)

## 2. Edge cases

- Exception accepted by Abhay: an NSE-only SME twin cannot be proven while NSE data is unread, so it stays two rows.
- Exception accepted by Abhay: renaming about 7 links may move search ranking for a short time.
- Exception accepted by Abhay: a wrong claim nobody decides stays held; it costs a blank, never a wrong value.
- A company name alone never joins two records (OD-69). A later offering by the same company is a new row (OD-35, OD-85).
- Child rows move to the survivor when the pair has the same CIN or ISIN and the same bid dates; contradicting rows hold the merge (OD-266, C).
- REIT and InvIT codes come from BSE's daily file (OD-265, C). Listed rows with no ISIN stay in the fill for up to 3 years, and NSE's list is also proof (OD-283, C). A listing price may be taken by name only under OD-305 (C).
- Unmerge gaps were fixed (PRs 2090, 2093, 2098, 2160, 2162, all on production). A production unmerge has not been run.

## 3. Pending items

**Finishing these items is approved** (Abhay D138, 26 Dec 2026 11:04 IST: "finish the module 2 pending work"); the switch owners and the D66 condition on item 4 are unchanged. **Module 2 runs beside module 3 (Abhay D138):** items 2 to 4 do not wait until module 3 is finished; building them still follows the pace rule (D142) and system first (D153). Item 1 can put wrong information on a page, so its switch is proposed for after Monday 28 Dec.

| # | What is left | Depends on | Test that proves it | Who flips | What a reader can see wrong until then |
|---|---|---|---|---|---|
| 1 | Merge the Rays of Belief pair. Dry run: MERGE, the row at `rays-of-belief-ltd-o` survives and takes the older link `rays-of-belief-ltd`; only its blanks are filled. Approved in principle (C) for one daily sweep, then off again, after the 27 Dec release is live and Monday's five are confirmed | That release; Abhay's switch. While `ENABLE_IDENTITY_TWIN_MERGE` is on, any later pair with the same CIN or ISIN and the same open date also merges in the daily sweep, with an owner notice and no prior approval | Merge log rows, the old link redirects, no sourced value blanked, dry-run unmerge lists nothing missing | Abhay (server line `ENABLE_IDENTITY_TWIN_MERGE=true`; typo twins stay off) | One company shown twice |
| 1b | Global Ocean Logistics stays held (C). BSE issue 7506 and the RHP of 10 Dec 2025 give open 17 Dec, close 19 Dec 2025, band 74 to 78 (16 Dec was the anchor day). The row holding the exchange codes (`-inda-`) stores 16 to 18 Dec and 74 to 74. The cause is fixed first (row E-open-date-anchor-day); the one IPO is not corrected by hand | That row | The `-inda-` dates and band come right through the fixed path | C | Two pages for one company, one with wrong dates and price |
| 2 | Rename `purple-style-labs-ltd-pernia-s-pop-up-studio-ipo` only (C). Ten links differ from their name today: this one and the Rays `-o` twin (handled by item 1) are provably wrong; the other eight stay. The earlier "seven" was a count of links that differ, not of wrong links. Global Ocean's misspelt link would need an OD row | Item 1 | One redirect hop, old cached redirect keys gone | Abhay (`ENABLE_SLUG_RENAME=true`) | An odd page address |
| 3 | Missing exchange codes. Listed rows with no code: symbol 2 of 260 (NSE), BSE scrip code 8 of 336 (BSE), ISIN 6 of 435. BSE issue number dry run: 270 matches, 211 fill a blank. Listing price dry run: 42 prices change and no page shows any of them today (blank there, OD-274). BSE numbers (C): apply the 211 blank fills after the 27 Dec release is live and proven, only where the row is still blank and the same checks pass that day; no stored number changes; the 6 symbol spellings that differ are a separate row. Listing price (C): OD-274 is unchanged; the 42 fills run only after the page names the exchange beside the price (source-label change, row E-hide-backup-source-name, first web change after 27 Dec), because 17 of the listings are on both exchanges | BSE numbers: the 27 Dec release. Listing price: the exchange name live | Count of blank listing prices falls | C | Blank listing price on older listed IPOs |
| 4 | Early pages (P2.9). Adverts (P2.8) are not built (see D42). The early-row record can be read after PR 2333 merges and the release after 27 Dec | That release | D46 record over the next 10 new IPOs: 0 wrong binds, 0 twins | Build only on a 0-wrong result; anything wrong goes to Abhay | Nothing wrong: a new IPO can appear later |

Seen while checking prices: the listing details block prints the price as "opening price on listing day" without naming the exchange. OD-274 picks the RHP's designated exchange, else the only listing exchange, else BSE.

## 4. Keeping this current

Every module 2 decision is listed above by its D number. The daily check should compare the tracker's M-ID `designlog` entries with the numbers here and report any that is missing (proposed, not wired). A PR that changes a rule here edits this file in the same PR.

## 5. Faults found on real pages since 23 December 2026 (D164)

Each line is a rule with its proof: the expected result holds for every IPO. State read 26 Dec 2026, 15:00 IST, against production `72394a3239` and release C39 (PR 2334); release C38 went live later on 26 Dec (`bb49d69791`), and its states read "live". A test under "PR n" exists only on that branch. Review-only cases say so. A PR that fixes a data fault adds or updates its line here.

| Case | What went wrong | Cause | Expected for every IPO | Test that proves it | State | Row |
|---|---|---|---|---|---|---|
| Oswal Cables, Shriram Food, issue split | Fresh and OFS blank | Right page refused for lack of a second identifier | A page that scores as the right one is accepted | `filing-persister-second-site.test.ts`: a listed IPO, or one with no page link, is not checked | live | E-link-check-refuses-good-pages |
| Waterways, AceVector | Chittorgarh match refused | A split reissued the ISIN; a bracketed trade name scored low | Both ISINs and the bracketed name match | `link-and-proof.test.ts`: does not count a reissued equity ISIN of the same issuer against the page | PR 2292, after 27 Dec | E-stored-isin-wrong |
| Sobo Films, listing price and codes | No symbol, ISIN, BSE code or price | Key fill needed a second ISIN a new SME listing has not | The exchange's own daily file proves a new listing | `listing-debut-key.integration.test.ts`: stores the BSE code and ISIN of a just-listed IPO, with the file as its source | PR 2214, after 27 Dec | E-listed-second-source |
| ISIN (review) | A draft's ISIN is kept when the final document prints another | Write-once | The final document's ISIN wins | no test yet | not fixed | E-isin-draft-kept |
| All NSE reads | NSE redirected to another host; a non-list answer counted as success | Final host never checked | A read from an unexpected host or shape is a failure | `nse-redirect-guard-reads.test.ts`: refuses a redirect to another host without requesting it | release C39 (27 Dec) | E-nse-host-redirect |
| Global Ocean, two live pages | The pair is held even with the merge switch on | The only ISIN is recorded from Chittorgarh, and a name match needs official proof (OD-254) | The pair joins when an official source records the ISIN and BSE's scrip master names the other row; the kept row also needs its dates and band corrected | the plan's HOLD is in prod log `[typo-twins] plan`; no test names this pair | open (older IPO, nothing built) | E-id-prod-merge-run |
| Monomark, final prospectus | The issuer's own prospectus is refused | The whole CIN is compared; only the industry code differs (`document-identity-binding.ts:150-155`) | The issuer's own filing is accepted when only the industry code differs (proposed, needs an OD row) | no test yet; `document-verifier-cin-refusal.test.ts` covers true refusals | not fixed | E1680b |

Already stated in this spec, so not repeated: E-listing-price-no-identity (§3 item 3); E-typo-twin (§3 item 1b).
