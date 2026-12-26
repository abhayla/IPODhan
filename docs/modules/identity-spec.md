# Module 2 spec: Identity (M-ID)

The one home for what module 2 must do (OD-382): which stored IPO a web page, exchange row or document belongs to. The thread brief is [identity-matching.md](identity-matching.md). Rules written in full as OD rows in [the pull-model spec](../design/data-sourcing-pull-model.md) are summarised here and governed there.

State checked 26 Dec 2026: main `2f77f146`, production `72394a323997`.

Words: **Live** decides today. **Shadow** logs only. **Off** built, switched off. **Not built**. **Not checked**: the code was not read for this rule. All decisions below are Abhay's unless marked C (coordinator).

## 1. Rules

| Rule | Spec | Today |
|---|---|---|
| D12: match by CIN, then exchange symbol or code, then name plus open date. No match, or two, is held, never guessed. A document whose CIN belongs to another IPO is refused | OD-248, OD-177 | The live matcher is `scraper/src/utils/match-ipo.ts`; whether it follows this order: not checked. The shared `matchIpo` has no live caller |
| D38: a doubtful claim looks up its own proof (exchange page and offer-document cover together) and binds only when both official sources agree; a web search never binds alone | OD-248 | Shadow (daily key lookup); BSE code and ISIN fill is live and writes blanks only |
| D40: if the two disagree, a third official source decides 2 of 3; with no majority the fields stay awaited and are re-checked daily. Upcoming and open IPOs reach the admin the same day, listed ones after 3 days | OD-249 | Shadow |
| D47: a held claim is a durable record with reason, candidates and first-seen time, re-checked every cycle, shown with its age on an admin screen; closed after 30 days of silence from its source | OD-256 | Live |
| D41: page links are made by a score (name about 70% or more, open and close dates, ISIN, board, size): best at least 9 and 3 ahead, else hold. Limits live in the rules table | OD-250 | **Partly.** Stored links are judged by the score (live, D43). A new link is still chosen by the exact-name rule; the score runs beside it in shadow |
| D43: a stored page link is judged by scoring the page itself; unreadable keeps the last verdict; never judged means no new value | OD-252 | Live |
| D39, D45: twins merge only on proof (shared CIN or ISIN, or an ISIN the BSE list maps to the other row), for every status, with the dropped link redirected, the merge logged and reversible | OD-254, OD-266 | Off on production (`ENABLE_IDENTITY_TWIN_MERGE`, `ENABLE_TYPO_TWIN_MERGE`), on for staging |
| D44: a slug is fixed unless provably wrong (brand or "-ipo" text, a twin suffix, a name corrected within 7 days); it changes once, with a redirect kept at least a year; merge first; the older row's slug survives | OD-253 | Off everywhere (`ENABLE_SLUG_RENAME`) |
| D42: a newspaper advert block counts only if CIN, name (70% or more) and price band all agree. Design and staging replay only | OD-251 | Not built. Pass mark: 0 wrong values |
| D46: a new IPO gets its row when Chittorgarh lists its dates; a later exchange record binds by name without dates and never makes a second row. Design only | OD-255 | Early-row recorder runs; row creation not built. Pass mark: 0 wrong binds, 0 twins over the next 10 new IPOs |
| D21: venue is its own ranked claim; board known but venue unknown uses the stricter SME rules; a later move to mainboard is a note only | module 1 spec, section 1.1 | Used by the source order, which is off |
| D66: build order PR 1 (matching and proof), PR 2 (merges and links), PR 3 (adverts and early pages) only if both staging tests give 0 wrong; any wrong result goes back to Abhay | OD-382 | PR 1 and PR 2 are on production; PR 3 not started |

## 2. Edge cases

- Exception accepted by Abhay: an NSE-only SME twin cannot be proven while NSE data is unread, so it stays two rows.
- Exception accepted by Abhay: renaming about 7 links may move search ranking for a short time.
- Exception accepted by Abhay: a wrong claim nobody decides stays held; it costs a blank, never a wrong value.
- A company name alone never joins two records (OD-69). A later offering by the same company is a new row (OD-35, OD-85).
- Child rows move to the survivor when the pair has the same CIN or ISIN and the same bid dates; contradicting rows hold the merge (OD-266, C).
- REIT and InvIT codes come from BSE's daily file (OD-265, C). Listed rows with no ISIN stay in the fill for up to 3 years, and NSE's list is also proof (OD-283, C). A listing price may be taken by name only under OD-305 (C).
- Unmerge gaps were fixed (PRs 2090, 2093, 2098, 2160, 2162, all on production). A production unmerge has not been run.

## 3. Pending items

**Finishing these items is approved** (Abhay, 26 Dec 2026 11:04 IST: "finish the module 2 pending work"); the switch owners and the D66 condition on item 4 are unchanged. **The order and timing are proposed:** item 1 can put wrong information on a page, so it would run beside module 3 with its switch after Monday 28 Dec; 2 to 4 wait until module 3 is finished.

| # | What is left | Depends on | Test that proves it | Who flips | What a reader can see wrong until then |
|---|---|---|---|---|---|
| 1 | Merge duplicate IPOs: dry run on production, coordinator checks the list, then switch on | Dry run list. Global Ocean is judged "not twins" on staging because its two open dates differ (16 and 17 Dec 2025); settle that first | Merge log rows on the run, old links redirect, no sourced value blanked, dry-run unmerge lists nothing missing | Abhay (server line `ENABLE_IDENTITY_TWIN_MERGE=true`; typo twins stay off) | One company shown twice with different figures. Live on 26 Dec: Rays of Belief (two pages) and Global Ocean Logistics (two pages) |
| 2 | Rename seven provably wrong links | Item 1 (merge first); an OD row for Global Ocean's misspelt link | One redirect hop per old link, old cached redirect keys gone | Abhay (`ENABLE_SLUG_RENAME=true`) | Odd links such as a "-o" page address |
| 3 | Missing exchange codes: the fixes (PR 2136, BSE number read window) are on production. Count what is still blank, run the BSE number repair and the second listing price repair as dry runs, then apply | Fresh yes for the second price repair | Count of listed IPOs with a blank listing price falls; dry run before apply | Coordinator for the BSE number repair; Abhay for the price repair | Blank listing price on listed IPOs |
| 4 | Newspaper adverts and early pages (PR 3) | Both staging tests at 0 wrong | D42 replay over stored adverts; D46 record over the next 10 new IPOs | Build starts only on a 0-wrong result; anything wrong goes to Abhay | Nothing wrong: a field stays "awaited" and a new IPO can appear later |

## 4. Keeping this current

Every module 2 decision is listed above by its D number. The daily check should compare the tracker's M-ID `designlog` entries with the numbers here and report any that is missing (proposed, not wired). A PR that changes a rule here edits this file in the same PR.
