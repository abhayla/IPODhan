#!/usr/bin/env python3
"""
WP C-2 (T-430) — deterministic filing extractor (NO LLM).

Reads a stored IPO filing PDF (RHP / PRICE_BAND_AD / PROSPECTUS / DRHP) and emits
JSON only. Never touches the database; the Node consumer persists (WP C-3).

Contract: docs/reviews/wp-c-extraction-contract.md §1 (what each field group is,
where it lives, how it is read, and the arithmetic check it must pass) and §2
(document-shape edge cases). Every emitted field carries its value, the page it
came from, the source document, and the named check that was run. A field whose
check FAILS is emitted as null with a reason — never as a guess.

Usage:
  PYTHONIOENCODING=utf-8 python extract_filing.py <pdf-path> --doc-type PRICE_BAND_AD
  python extract_filing.py --texts pages.json --doc-type PRICE_BAND_AD   (offline seam)
"""
import sys
import os
import re
import json

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import memory_guard  # noqa: E402 — light (no heavy deps), safe to import first
import box_lock  # noqa: E402 — light, safe to import first (W-178c round 2)
import peer_companies  # noqa: E402 — pure-python, no heavy deps (item 8a)
import post_issue_holding  # noqa: E402 — pure-python, no heavy deps
import shareholding_tables  # noqa: E402 — pure-python, no heavy deps (part 4b)
import kpi_table_layout  # noqa: E402 — pure-python (document reading 4a3)
import kpi_table  # noqa: E402 — pure-python (document reading 4a)
from other_company_tables import without_other_companies  # noqa: E402 — pure-python
import financial_ratios  # noqa: E402 — pure-python, no heavy deps (item 8b)
import answer_states  # noqa: E402 — pure-python, stdlib only (#1420)
import company_isin  # noqa: E402 — pure-python, stdlib only
import advert_market_cap  # noqa: E402 — pure-python, stdlib only
import cover_share_split  # noqa: E402 — pure-python, stdlib only
import cover_block  # noqa: E402 — pure-python, stdlib only (item 39)
import objects_of_offer  # noqa: E402 — pure-python, stdlib only (item 40)
from issue_share_facts import COUNTS_BLANK_REASON, read_issue_share_facts  # noqa: E402 — stdlib only
from market_maker_name import read_market_maker_name  # noqa: E402 — stdlib only
from lm_combined_record import read_combined  # noqa: E402 — stdlib only (D88)
import offer_text_facts  # noqa: E402 — pure-python, stdlib only (document reading PR 3b)
import offer_doc_terms  # noqa: E402 — pure-python, stdlib only (F-242)
import offer_timetable  # noqa: E402 — pure-python, stdlib only
import fresh_issue_amount  # noqa: E402 — pure-python, stdlib only
import part_period_pnl  # noqa: E402 — pure-python (part-period revenue and profit, OD-348)
import predecessor_basis  # noqa: E402 — pure-python, stdlib only
import pre_ipo_placement  # noqa: E402 — pure-python, stdlib only
from anchor_portion_statement import NO_ANCHOR_REASON, read_no_anchor_page  # noqa: E402 — stdlib only
from answer_states import judge, missed, refused  # noqa: E402

# W-178c round 2: how long this process waits to acquire the box lock before
# giving up as "busy" this cycle — kept independent of ANCHOR_LOCK_WAIT_S
# (anchor_report_text.py) because the two scripts run at very different
# durations (a full RHP extraction vs. a page-text sidecar); each gets its
# own wait tuned to its own typical runtime.
DEFAULT_EXTRACTOR_LOCK_WAIT_S = 90


def _extractor_lock_wait_s():
    raw = os.environ.get("EXTRACTOR_LOCK_WAIT_S")
    if raw is None:
        return DEFAULT_EXTRACTOR_LOCK_WAIT_S
    try:
        value = int(raw)
    except ValueError:
        return DEFAULT_EXTRACTOR_LOCK_WAIT_S
    return value if value >= 0 else DEFAULT_EXTRACTOR_LOCK_WAIT_S


def _emit_memory_ceiling_and_exit(exc):
    """W-137 round 3: the ONE choke point for 'this looked like the memory
    ceiling, emit the JSON and exit 3' — called both from the guarded heavy
    import below AND from `main()`'s own try/except, so a memory failure
    reaches this same JSON-then-exit path whether it happens before `main()`
    ever runs or during extraction itself. A VPS run at a very low cap
    (`EXTRACTOR_MAX_RSS_MB=60`) previously exited 1 with EMPTY stdout because
    the failure landed in code that ran before `main()`'s own try/except
    existed — a raw traceback with no JSON at all, which the node caller
    cannot distinguish from a crash.
    """
    if not memory_guard.is_memory_exhaustion(exc):
        raise exc
    try:
        print(memory_guard.memory_ceiling_error_json(memory_guard.max_rss_mb()))
    except Exception:
        # Even `json`/`memory_guard` itself failing to run is still the
        # ceiling — stdout must never come back empty.
        print('{"error": "memory ceiling exceeded"}')
    sys.exit(memory_guard.EXIT_MEMORY_CEILING)


# W-137 round 3: install the ceiling BEFORE the heavy import, and guard the
# import itself — under a very low cap, pdfplumber's C-extension init (via
# extract_financials_pdf) can trip the ceiling before `main()` ever runs.
try:
    memory_guard.install_memory_ceiling()
    # Reuse, do not copy (T-430 DoD): the column/number helpers already proven on RHPs.
    from extract_financials_pdf import (
        _in_unit,
        money_values,
        _normalize_numbers,
        extract_from_texts as extract_pnl_from_texts,
        prove_eps,
        prove_diluted_eps,
        prove_part_period_eps,
        prove_diluted_eps_by_pe,
        prove_basis_basic_eps,
        check_pat_not_above_revenue,
        check_ebitda_at_least_pat,
        check_yoy_ratio_within_bounds,
        check_cross_document_agreement,
    )
    from set_aside_figures import set_aside_figures
    from pdf_text import without_padding_spaces
except BaseException as _import_exc:  # noqa: BLE001
    _emit_memory_ceiling_and_exit(_import_exc)

DOC_TYPES = ("RHP", "PRICE_BAND_AD", "PROSPECTUS", "DRHP")

STATUS_OK = "OK"
STATUS_PARTIAL = "PARTIAL"
STATUS_NEEDS_OCR = "NEEDS_OCR"
# D6/W-57: a run whose text came (wholly or partly) from the OCR route.
STATUS_OK_OCR = "OK_OCR"
STATUS_PARTIAL_OCR = "PARTIAL_OCR"
# OD-55 (owner, 2026-09-11): the read was STOPPED before every page was read —
# the hung-process ceiling tripped, or a page could not be read at all.
#
# Deliberately NOT folded into STATUS_PARTIAL_OCR, whose meaning stays "a field
# check failed and the text came from OCR". That is a statement about
# CONFIDENCE in pages that were read; this one is about COVERAGE. They call for
# opposite responses: low confidence needs a human to check a number (re-reading
# the same page cannot improve it), while missing pages can simply be re-read
# from the retained PDF (OD-32's seven-day retention exists for that). One
# string for both would make the envelope unreadable.
#
# Coverage outranks confidence when both apply: the missing pages are the
# actionable half, so they must not be hidden behind a confidence caveat.
STATUS_INCOMPLETE_PAGES = "INCOMPLETE_PAGES"
# OD-36 (item 22 slice 22-5, F-153): a password-protected PDF gets exactly one
# blank-password attempt. On failure this is the terminal outcome — never a
# crash, never retried on a clock. F-153 measured 3 of 45 local filings as
# owner-password-only (blank opens them; not this path) versus a genuine
# user-password PDF, which the blank attempt cannot open.
STATUS_PDF_PASSWORD_PROTECTED = "PDF_PASSWORD_PROTECTED"


# Shared with `anchor_report_text.py` (item 22 slice 22-5, round 2): the
# anchor extractor opens PDFs the same way (pdfplumber, one blank-password
# attempt) and needs the identical detection — see `pdf_password_errors.py`'s
# module comment for why this lives in one place instead of two.
from pdf_password_errors import is_pdf_password_error as _is_pdf_password_error


def _password_protected_envelope(pdf_path, doc_type, cause):
    """The terminal envelope for a PDF the blank-password attempt could not
    open. Same shape as a normal `run()` result (page_texts empty, status
    names the cause) so the node caller's existing envelope parsing needs no
    new branch — only `extraction_status` is new."""
    return {
        "doc_type": doc_type,
        "source_file": os.path.basename(pdf_path),
        "page_texts": [],
        "extraction_status": STATUS_PDF_PASSWORD_PROTECTED,
        "extraction_status_cause": str(cause) or type(cause).__name__,
        "unit": None,
        "fiscal_years": [],
        "fields": {},
    }

# `[●]` (and the `[•]`/`[.]` variants pdfplumber emits) marks a cell that cannot be
# filled until the issue is priced — E3: null with reason, never a guess.
TBD = re.compile(r"\[\s*[•●○▪·.\-]\s*\]")

# W-92: some filings' font encoding maps the Rupee glyph (₹) to a backtick or a
# question mark instead — pdfplumber then reads "Bid Amount is more than
# `0.50 million)" or "?0.50 million" verbatim. Only a backtick/`?` DIRECTLY
# against a digit (optionally one space between) is a rupee-symbol misread;
# nothing else about the line is touched.
#
# W-138: a THIRD misencoding was found live (PRASOLCHEM's price-band ad) — the
# same glyph came through as a literal NUL byte ("Bid Amount is up to
# \x000.50 million)"). Postgres refuses to store a NUL byte in text/jsonb at
# all (22P05 "unsupported Unicode escape sequence"), so this variant is not
# just a display glitch like the backtick/`?` ones — an unrepaired NUL crashes
# every persist attempt for the document, forever (the extractor is
# deterministic, so retrying does not change the output). Folded into the same
# repair since it is the same root cause (an unmapped custom-font glyph) and
# the same fix (rewrite to "Rs ").
RUPEE_GLYPH_RX = re.compile(r"[`?\x00]\s*(?=\d)")


def _normalize_rupee_glyph(line):
    """Repair a misencoded ₹ glyph (backtick, `?`, or a NUL byte) immediately
    before a digit."""
    return RUPEE_GLYPH_RX.sub("Rs ", line)

MONTHS = {m: i + 1 for i, m in enumerate(
    ["january", "february", "march", "april", "may", "june",
     "july", "august", "september", "october", "november", "december"])}
_MONTH_ALT = (r"(January|February|March|April|May|June|July|August|September|October"
              r"|November|December)")
DATE_RX = re.compile(_MONTH_ALT + r"\s+(\d{1,2}),?\s*(20\d{2})", re.I)
# OCR of a SCANNED newspaper reads the comma after the day as a digit or a speck
# ("BID/OFFER OPENS ON: TUESDAY, SEPTEMBER 01 1 2026"). Tolerate at most ONE such
# noise token between the day and the four-digit year. A month NAME must still
# precede the day, so a bare run of numbers can never be read as a date, and the
# timetable ordering check still guards whatever this repair produces.
DATE_OCR_NOISE_RX = re.compile(
    _MONTH_ALT + r"\s+(\d{1,2})\s*[.,]?\s+(?:[^\w\s]|\d)\s+(20\d{2})", re.I)

_SENTENCE_SPLIT_RX = re.compile(r"(?<=[.!?])\s+")


def _cut_column_splice(text):
    """(cut_text, was_cut) — a prose field (business_description) whose
    neighbouring newspaper column got spliced in shows up as a sentence that is
    almost all upper-case (a heading/notice line from the other column). Keep
    sentences from the start while each one still reads as sentence-case prose
    (upper-case-letter ratio below 0.6) or is too short to judge (<4 words);
    stop at the first sentence that fails both. Applies to text-layer AND OCR
    routes alike — a text-layer ad with a bad column order can splice too."""
    if not text:
        return text, False
    sentences = [s.strip() for s in _SENTENCE_SPLIT_RX.split(text.strip()) if s.strip()]
    kept = []
    cut = False
    for s in sentences:
        words = s.split()
        letters = [c for c in s if c.isalpha()]
        upper_ratio = (sum(1 for c in letters if c.isupper()) / len(letters)) if letters else 0.0
        if len(words) < 4 or upper_ratio < 0.6:
            kept.append(s)
        else:
            cut = True
            break
    return " ".join(kept).strip(), cut


CIN_RX = re.compile(r"\b([UL]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6})\b")
# A figure printed WITH the rupee mark — pdfplumber renders the sign as "`" in
# newspaper ads and as "₹" in prospectuses.
CURRENCY_AMOUNT = re.compile(r"[`₹]\s*(\(?-?[\d,]+(?:\.\d+)?\)?)")


# --------------------------------------------------------------------------- #
# checks (§1). Each returns (passed: bool, detail: str). Named, one per rule.
# #1420: a branch that rejects a value it was GIVEN returns refused(...) (the
# opt-in REFUSED marker); an absent or unusable input returns missed(...); a
# plain (False, detail) is read as MISSED (answer_states.check_state).
# --------------------------------------------------------------------------- #
def check_price_band(floor, cap, segment="MAINBOARD"):
    """floor < cap, and cap within the regulatory band width of floor."""
    if floor is None or cap is None:
        return missed("floor or cap missing")
    limit = 1.4 if segment == "SME" else 1.2
    if not floor < cap:
        return refused("floor %s not < cap %s" % (floor, cap))
    if cap > limit * floor:
        return refused("cap %s > %sx floor %s" % (cap, limit, floor))
    return True, "%s < %s <= %sx floor" % (floor, cap, limit)


def check_lot_value(lot, floor, segment="MAINBOARD"):
    """lot x floor must clear the SEBI minimum application value (Rs 10,000).

    An SME lot is far larger: an individual applies for two lots, above Rs 2 lakh."""
    if lot is None or floor is None:
        return missed("lot or floor missing")
    value = lot * floor
    if segment == "SME":
        if not 50000 <= value <= 400000:
            return refused("SME lot value %s outside 50000..400000" % value)
        return True, "lot value %s" % value
    if value < 10000:
        return refused("lot value %s < 10000" % value)
    if value > 20000:
        return refused("lot value %s > 20000 (implausible for a retail lot)" % value)
    return True, "lot value %s" % value


def check_face_multiple(price, face, printed):
    """The ad prints floor/cap as multiples of face value; recompute and compare."""
    if None in (price, face, printed) or face == 0:
        return missed("price, face value or printed multiple missing")
    computed = price / face
    if abs(computed - printed) > 0.01 * max(1.0, abs(printed)):
        return refused("computed %s != printed %s" % (computed, printed))
    return True, "%s/%s = %s == %s" % (price, face, computed, printed)


def check_shares_amount(shares, price, amount_mn, tol=0.005):
    """shares x price ~= the issue amount, in Rs million, within +/-0.5%."""
    if None in (shares, price, amount_mn) or amount_mn == 0:
        return missed("shares, price or amount missing")
    computed = shares * price / 1_000_000.0
    drift = abs(computed - amount_mn) / abs(amount_mn)
    if drift > tol:
        return refused("%sx%s = %.2fmn vs printed %s (%.4f%%)" % (
            shares, price, computed, amount_mn, drift * 100))
    return True, "%.2fmn ~= %s (%.4f%%)" % (computed, amount_mn, drift * 100)


def check_monotonic_shares(shares_floor, shares_cap):
    if shares_floor is None or shares_cap is None:
        return missed("missing")
    if not shares_floor > shares_cap:
        return refused("shares at floor %s not > at cap %s" % (shares_floor, shares_cap))
    return True, "%s > %s" % (shares_floor, shares_cap)


def check_monotonic_mcap(mcap_floor, mcap_cap):
    if mcap_floor is None or mcap_cap is None:
        return missed("missing")
    if not mcap_floor < mcap_cap:
        return refused("mcap at floor %s not < at cap %s" % (mcap_floor, mcap_cap))
    return True, "%s < %s" % (mcap_floor, mcap_cap)


def check_mcap_consistency(mcap_floor, floor, shares_floor, mcap_cap, cap, shares_cap, tol=0.005):
    """Market cap, price and fresh-issue share count must be mutually consistent,
    not just individually monotonic (MAJOR-2). mcap (Rs million) / price gives the
    POST-issue share count at that price point; subtracting the fresh-issue shares
    at that same price point gives the implied PRE-issue share count. That implied
    count must agree whether computed at floor or at cap, within +/-0.5% — a
    mismatch means at least one of mcap/shares/price was misread from the table.
    """
    if None in (mcap_floor, floor, shares_floor, mcap_cap, cap, shares_cap) or not floor or not cap:
        return missed("missing inputs")
    pre_floor = mcap_floor * 1_000_000.0 / floor - shares_floor
    pre_cap = mcap_cap * 1_000_000.0 / cap - shares_cap
    denom = max(abs(pre_floor), abs(pre_cap), 1.0)
    drift = abs(pre_floor - pre_cap) / denom
    if drift > tol:
        return refused("implied pre-issue shares %.0f (floor) != %.0f (cap) (%.4f%%)" % (
            pre_floor, pre_cap, drift * 100))
    return True, "implied pre-issue shares %.0f ~= %.0f (%.4f%%)" % (pre_floor, pre_cap, drift * 100)


def check_sum_equals(parts, total, label, tol=0.5):
    """Component rows must add up to the printed total (offer size, selling
    shareholders vs the offer for sale)."""
    parts = [x for x in (parts or []) if x is not None]
    if total is None or not parts:
        return missed("%s: missing parts or total" % label)
    s = sum(parts)
    if abs(s - total) > tol:
        return refused("%s: parts sum %s != printed total %s" % (label, s, total))
    return True, "%s: %s == %s" % (label, s, total)


def check_ratio_equals(numerator, denominator, printed, label, tol=0.01):
    """numerator/denominator must reproduce a printed ratio (P/E from price and
    EPS, cap price over WACA) within +/-1%."""
    if None in (numerator, denominator, printed) or not denominator:
        return missed("%s: missing input" % label)
    computed = numerator / denominator
    drift = abs(computed - printed) / max(abs(printed), 1e-9)
    if drift > tol:
        return refused("%s: %s/%s = %.4f vs printed %s (%.2f%%)" % (
            label, numerator, denominator, computed, printed, drift * 100))
    return True, "%s: %.4f ~= %s" % (label, computed, printed)


def check_weighted_average(series, weights, printed, label, tol=0.01):
    """A printed weighted average must be reproducible from the year series and
    the printed weights — the check that catches a mis-read year column."""
    if printed is None or not series or not weights:
        return missed("%s: missing series, weights or printed average" % label)
    years = [y for y in series if y in weights]
    if not years:
        return missed("%s: no year has both a value and a weight" % label)
    total_w = sum(weights[y] for y in years)
    if not total_w:
        return refused("%s: weights sum to zero" % label)
    computed = sum(series[y] * weights[y] for y in years) / total_w
    if abs(computed - printed) > max(tol * abs(printed), 0.005):
        return refused("%s: computed %.4f != printed %s" % (label, computed, printed))
    return True, "%s: %.4f ~= %s" % (label, computed, printed)


def check_mean_equals(values, printed, label, tol=0.005):
    if printed is None or not values:
        return missed("%s: missing values or printed average" % label)
    computed = sum(values) / len(values)
    if abs(computed - printed) > max(tol * abs(printed), 0.005):
        return refused("%s: mean %.4f != printed %s" % (label, computed, printed))
    return True, "%s: mean %.4f ~= %s" % (label, computed, printed)


def _combine(*results):
    """Chain multiple (passed, detail) check results — first failure wins."""
    for result in results:
        if not result[0]:
            # The result itself, so an absent input (answer_states.Missed) stays
            # a miss; it still compares equal to (False, detail).
            return result if result[0] is False else (False, result[1])
    return True, "; ".join(detail for _passed, detail in results)


def check_allocation(qib, nii, retail):
    """Spec 1.3 field 50: Reg 6(1) is QIB <= 50, NII >= 15, retail >= 35; Reg 6(2) is QIB >= 75,
    NII <= 15, retail <= 10; either way the three are the whole Net Offer. A QIB portion far under 50
    is legal (Shriram Food: 1 / 29 / 70)."""
    parts = [p for p in (qib, nii, retail) if p is not None]
    if len(parts) != 3:
        return missed("one or more allocation percentages missing")
    total = sum(parts)
    split = "QIB %s + NII %s + Retail %s" % (qib, nii, retail)
    if abs(total - 100) > 0.5:
        return refused("%s = %s, not the whole Net Offer" % (split, total))
    capped = qib <= 50 and nii >= 15 and retail >= 35
    floored = qib >= 75 and nii <= 15 and retail <= 10
    if not (capped or floored):
        return refused("%s fits neither Reg 6(1) nor Reg 6(2)" % split)
    return True, "%s = %s" % (split, total)


def _working_days_between(a, b):
    """Weekdays strictly after `a` up to and including `b` (Mon-Fri only).

    Holidays are deliberately NOT accounted for — the exchange holiday calendar
    is not available to this offline extractor. This is a documented
    approximation (WP C-3 follow-up: wire the real holiday calendar), not a claim
    of exact settlement-day accuracy.
    """
    from datetime import timedelta
    n = 0
    d = a + timedelta(days=1)
    while d <= b:
        if d.weekday() < 5:  # Mon=0 .. Fri=4
            n += 1
        d += timedelta(days=1)
    return n


def check_timeline(dates):
    """anchor < open <= close < allotment <= refund <= credit < listing, and T+3
    WORKING days (Sat/Sun skipped; holidays ignored — see _working_days_between)."""
    from datetime import date
    order = ["anchor_bid_date", "open_date", "close_date", "basis_of_allotment_date",
             "refund_date", "credit_date", "listing_date"]
    dates = dates or {}
    present = [(k, dates[k]) for k in order if dates.get(k)]
    if len(present) < 2:
        return missed("fewer than two dates found")
    strict = {("anchor_bid_date", "open_date"), ("close_date", "basis_of_allotment_date"),
              ("credit_date", "listing_date")}
    for (ka, a), (kb, b) in zip(present, present[1:]):
        if (ka, kb) in strict:
            if not a < b:
                return refused("%s %s not < %s %s" % (ka, a, kb, b))
        elif a > b:
            return refused("%s %s > %s %s" % (ka, a, kb, b))
    if dates.get("close_date") and dates.get("listing_date"):
        c = date(*[int(x) for x in dates["close_date"].split("-")])
        l = date(*[int(x) for x in dates["listing_date"].split("-")])
        wd = _working_days_between(c, l)
        if wd > 3:
            return refused("listing %s more than 3 working days after close %s "
                            "(%s working days, Sat/Sun skipped, holidays ignored)" % (l, c, wd))
    return True, " < ".join("%s=%s" % (k, v) for k, v in present)


def check_category_sum(parts, total, tol=0.0):
    """Category rows must reconcile with the printed total (BRLM track record)."""
    if total is None or not parts:
        return missed("missing parts or total")
    s = sum(parts)
    if abs(s - total) > tol:
        return refused("parts sum %s != printed total %s" % (s, total))
    return True, "parts sum %s == total %s" % (s, total)


# ---- lead manager track record (section E) ----------------------------------
# The advertisement prints a sentence ("... have handled N public issues ..., out of which M issues
# closed below the issue price on listing date") and usually a table. The sentence is often broken
# over lines with the neighbouring column's text between its halves.
_TR_HANDLED_RX = re.compile(r"handled\s*(\d(?:[ ]?\d){0,3})\s*public\b", re.I)
# "... have handled" at the end of a line: the neighbouring column sits before the number.
_TR_HANDLED_SPLIT_RX = re.compile(r"(?<!\d)(\d(?:[ ]?\d){0,3})\s*public\s*issues\s*in\b", re.I)
_TR_CLOSED_RX = re.compile(r"of[\s.]*which\s*,?\s*(\d(?:[ ]?\d){0,2}(?!\d)|nil\b|none\b)", re.I)
# The word that must follow the count on its own line. A count at the end of a line can have lost a
# digit there, so it is believed only when the table prints the same figures.
# A second count before "out of which" means the sentence splits its total (this year and the earlier
# ones, or SME and main board): the first number alone is not the total.
_TR_SECOND_COUNT_RX = re.compile(r"(?:\d|\bnil)\s*(?:SME\s+|main\s*board\s+)?(?:public\s*)?issues?\b", re.I)
_TR_ADDED_COUNT_RX = re.compile(r"\band\s+(?:\d{1,3}|nil)(?=\s*(?:$|public|SME|main|issues?))", re.I | re.M)
_TR_AFTER_CLOSED_RX = re.compile(r"[ ]*(?:issues?|public|offers?|closed|have|were)\b", re.I)
_TR_TOTAL_RX = re.compile(r"(?:^|\s)Total\s+(\d+)\s+(\d+)\s*$")
_TR_COMMON_RX = re.compile(r"Common\s*Issues?\b", re.I)
_TR_ROW_RX = re.compile(
    r"((?:[A-Z&(][\w&.,()'-]*\s+|and\s+|of\s+(?=India)){0,9}(?:Limited|Ltd\.?|LLP)\)?)"
    r"\s*[*#^@A]{0,3}\s+(\d+|Nil)\s+(\d+|Nil)\s*$")
_TR_NAME_JUNK_RX = re.compile(r"^(?:(?:Red|Herring|Prospectus|Heming|Last|of|and|the)\s+)+")


def _tr_int(text):
    t = re.sub(r"\s", "", text).lower()
    return 0 if t in ("nil", "none") else int(t)


def _track_sentences(lines):
    """[(line index, total, closed below, names one manager, count is whole)] per readable sentence."""
    found = []
    for i, line in enumerate(lines):
        window = "\n".join(lines[i:i + 5])
        m = _TR_HANDLED_RX.search(window)
        if not m or m.start() > len(line):
            m = _TR_HANDLED_SPLIT_RX.search(window, len(line)) if re.search(r"handled\s*$", line, re.I) else None
            if not m:
                continue
        c = _TR_CLOSED_RX.search(window, m.end())
        if not c or not re.search(r"closed|below", window[c.end():c.end() + 400], re.I):
            continue
        between = window[m.end():c.start()]
        if _TR_SECOND_COUNT_RX.search(between) or _TR_ADDED_COUNT_RX.search(between):
            continue
        before = " ".join(lines[max(0, i - 2):i] + [window[:min(m.start(), len(line))]])
        sole = (not re.search(r"BRLMs|Lead\s*Managers", before, re.I)
                and bool(re.search(r"\bBRLM\b|Lead\s*Manager\b|\bhas\s*(?:handled)?\s*$", before, re.I)))
        whole = bool(_TR_AFTER_CLOSED_RX.match(window, c.end()))
        found.append((i, _tr_int(m.group(1)), _tr_int(c.group(1)), sole, whole))
    return found


def _track_rows(lines, start, total_at, total, closed):
    """The per-manager rows above the Total line, only when BOTH columns add up to it."""
    rows, common = [], (0, 0)
    for line in lines[start:total_at]:
        if _TR_COMMON_RX.search(line):
            m = re.search(r"\s(\d+|Nil)\s+(\d+|Nil)\s*$", line, re.I)
            if not m:
                return [], missed("common issues line lost a figure")
            common = (_tr_int(m.group(1)), _tr_int(m.group(2)))
            continue
        m = _TR_ROW_RX.search(line)
        if m:
            # A sentence of the neighbouring column can end just before the name ("Equity Share. Axis ...").
            name = re.split(r"(?<=[a-z]{4}\.)\s+", m.group(1).strip())[-1]
            rows.append({"brlm": _TR_NAME_JUNK_RX.sub("", name),
                         "issues_3y": _tr_int(m.group(2)), "closed_below": _tr_int(m.group(3))})
    if not rows:
        return [], missed("no manager rows")
    over = [r["brlm"] for r in rows if r["closed_below"] > r["issues_3y"]]
    if over:
        return [], refused("closed below issue price > issues for %s" % over)
    for key, shared, printed in (("issues_3y", common[0], total), ("closed_below", common[1], closed)):
        check = check_category_sum([r[key] for r in rows] + [shared], printed)
        if not check[0]:
            return [], check
    return rows, check


def read_track_record(lines):
    """(rows, rows check, line index, total issues, closed below, sentence names one manager).

    Anything that cannot be verified is blank: rows that do not add up, sentences that print
    different figures, or a table that adds up to something other than the sentence."""
    blank = ([], missed("no readable track record"), -1, None, None, False)
    sentences = _track_sentences(lines)
    totals = [(i, int(m.group(1)), int(m.group(2)))
              for i, m in ((i, _TR_TOTAL_RX.search(ln)) for i, ln in enumerate(lines)) if m]
    if not sentences:
        # Table only: a line that is nothing but the total.
        for i, total, closed in totals:
            if re.match(r"\s*Total\s", lines[i]) and closed <= total:
                rows, check = _track_rows(lines, max(0, i - 14), i, total, closed)
                return rows, check, i, total, closed, False
        return blank
    if len({(t, c) for _, t, c, _, _ in sentences}) != 1:
        return blank
    at, total, closed, _, _ = sentences[0]
    sole = all(s[3] for s in sentences)
    if closed > total:
        return [], missed("sentence refused"), at, total, closed, sole  # check_track_record refuses it
    near = [(t, c) for i, t, c in totals if at < i <= at + 30]
    if any(t == total and c != closed for t, c in near):
        return blank  # the table prints another closed-below count for the same issues
    if not any(s[4] for s in sentences) and (total, closed) not in near:
        return blank
    check = missed("no table total")
    for i, t, c in totals:
        if at < i <= at + 30:
            rows, check = _track_rows(lines, at, i, t, c)
            if rows and (t, c) != (total, closed):
                return blank
            if (t, c) != (total, closed):
                check = refused("table total %s %s != sentence %s %s" % (t, c, total, closed))
                rows = []
            return rows, check, at, total, closed, sole
    return [], check, at, total, closed, sole


def check_track_record(total_issues, closed_below):
    if total_issues is None or closed_below is None:
        return missed("missing")
    if closed_below > total_issues:
        return refused("closed below issue price %s > total issues %s" % (closed_below, total_issues))
    return True, "%s of %s" % (closed_below, total_issues)


def check_holding_dilution(pre_pct, post_pct, shares_held=None, fresh_shares=None, tol=0.01,
                           sold_shares=0.0):
    """A fresh issue can only dilute: post % must be below pre %.

    When the promoter's absolute pre-issue share count AND the fresh-issue share
    count are both known (D8), also recompute post = pre * pre_shares /
    (pre_shares + fresh) — where pre_shares (total pre-issue outstanding shares)
    is derived from the promoter's own held shares and pre-issue percentage — and
    require it to reproduce the printed post-issue %% within +/-1%%.
    """
    if pre_pct is None or post_pct is None:
        return missed("missing")
    if not post_pct < pre_pct:
        return refused("post-issue %s%% not < pre-issue %s%%" % (post_pct, pre_pct))
    if shares_held and fresh_shares and pre_pct:
        # A promoter who is ALSO a selling shareholder is diluted twice: by the
        # fresh issue AND by the shares they sell in the offer for sale. Ignoring
        # the sale made this check fail on every fresh-issue-plus-OFS book
        # (Deepa Jewellers: printed 35.45%, fresh-only formula says 41.62%).
        pre_shares = shares_held * 100.0 / pre_pct
        expected_post = (shares_held - (sold_shares or 0.0)) * 100.0 / (pre_shares + fresh_shares)
        drift = abs(expected_post - post_pct) / max(abs(expected_post), 1e-6)
        if drift > tol:
            return refused("formula post %.4f%% != printed %s%% (%.4f%%)" % (
                expected_post, post_pct, drift * 100))
        return True, "%s%% -> %s%% (formula %.4f%% within %.1f%%)" % (
            pre_pct, post_pct, expected_post, tol * 100)
    return True, "%s%% -> %s%%" % (pre_pct, post_pct)


def check_waca_multiple(cap_price, waca, printed_multiple, tol=0.01):
    """cap / WACA must reproduce the printed 'X times' multiple within +/-1%."""
    if None in (cap_price, waca, printed_multiple) or not waca:
        return missed("cap price, WACA or printed multiple missing")
    computed = cap_price / waca
    drift = abs(computed - printed_multiple) / abs(printed_multiple)
    if drift > tol:
        return refused("%s/%s = %.2f vs printed %s (%.2f%%)" % (
            cap_price, waca, computed, printed_multiple, drift * 100))
    return True, "%.2f ~= %s" % (computed, printed_multiple)


def check_fy_series(series, fiscal_years):
    """A per-fiscal-year series must cover exactly the header's consecutive years."""
    if not series:
        return missed("no values")
    if not fiscal_years:
        return missed("fiscal years not read from a header row")
    years = sorted(int(y) for y in fiscal_years)
    if any(years[i] + 1 != years[i + 1] for i in range(len(years) - 1)):
        return missed("fiscal years not consecutive: %s" % years)
    if sorted(int(k) for k in series) != years:
        return refused("series years %s != header years %s" % (sorted(series), years))
    # A prose sentence enumerates its periods ("for Fiscal 2026, Fiscal 2025 and
    # Fiscal 2024 were `(147.30) million, ...") and those year tokens parse as
    # money. If one survived into a value slot the row was mis-read: null it.
    leaked = [k for k, v in series.items() if float(v) in {float(y) for y in years}]
    if leaked:
        return refused("year token leaked into the value of %s (%s)" % (
            sorted(leaked), [series[k] for k in sorted(leaked)]))
    return True, "%s years %s" % (len(series), years)


# A lender's operating cash flow can be several times its income (loans disbursed), so only a
# figure that is out of all proportion (Transline was about 700 times revenue) is refused.
OCF_TO_INCOME_MAX = 20.0
OCF_TO_PROFIT_MAX = 500.0


def check_cash_flow_scale(ocf, revenue, pat):
    """Cash flow sized against revenue, or profit when no revenue row was read; with neither
    there is nothing to judge it by and it is refused (Transline: Rs 2,65,870 cr)."""
    if not ocf:
        return missed("no values")
    for base, limit, what in ((revenue, OCF_TO_INCOME_MAX, "revenue"), (pat, OCF_TO_PROFIT_MAX, "profit")):
        top = max((abs(float(v)) for v in (base or {}).values()), default=0.0)
        if top:
            worst = max(abs(float(v)) for v in ocf.values())
            if worst > top * limit:
                return refused("cash flow %s is over %s times the largest %s %s" % (worst, limit, what, top))
            return True, "within %s times %s" % (limit, what)
    return missed("no revenue or profit figure to size the cash flow against")


def check_sign_consistency(eps_series, pat_series):
    """EPS sign must agree with PAT sign for every shared year."""
    if not eps_series or not pat_series:
        return missed("no shared years")
    shared = set(eps_series) & set(pat_series)
    if not shared:
        return missed("no shared years")
    bad = [y for y in shared if (eps_series[y] < 0) != (pat_series[y] < 0)]
    if bad:
        return refused("sign mismatch in %s" % sorted(bad))
    return True, "signs agree across %s years" % len(shared)


def check_percentage(pct):
    if pct is None:
        return missed("missing")
    if not 0 < pct <= 100:
        return refused("%s outside (0, 100]" % pct)
    return True, "%s" % pct


def check_cin(cin):
    if not cin:
        return missed("missing")
    if not CIN_RX.fullmatch(cin):
        return refused("%s does not match the CIN pattern" % cin)
    return True, cin


def check_text_length(text, limit):
    if not text:
        return missed("missing")
    if len(text) > limit:
        return refused("%s chars > %s" % (len(text), limit))
    return True, "%s chars" % len(text)


def check_min_count(n, minimum):
    if n is None:
        return missed("missing")
    if n < minimum:
        return refused("%s < required %s" % (n, minimum))
    return True, "%s" % n


def check_date_before(a, b, label):
    if not a or not b:
        return missed("missing")
    if not a < b:
        return refused("%s not before %s (%s)" % (a, b, label))
    return True, "%s < %s" % (a, b)


# --------------------------------------------------------------------------- #
# emission helpers
# --------------------------------------------------------------------------- #
from json_safe import strip_nul_bytes as _strip_nul_bytes  # noqa: E402


class Emitter:
    def __init__(self, source_doc):
        self.source_doc = source_doc
        self.fields = {}
        self.failed = 0
        self.entity_basis_read = False

    # #1420 / F-219: every record carries `state` (answer_states.py), the answer
    # the reader gave - VALUE, REFUSED, STATED_NOT_PRINTED, MISSED or (set later
    # by ocr_pages.annotate_fields) LOW_CONFIDENCE_OCR. `value`, `page` and
    # `check` keep their pre-#1420 shape so every existing consumer reads the
    # same envelope; only `state` and, on a refusal, `refused_value` are new.
    def put(self, name, value, page, check_name, check_result):
        passed, detail = check_result
        if not passed:
            self.failed += 1
        state = answer_states.check_state(value, check_result)
        self.fields[name] = {
            "value": value if passed else None,
            "page": page if passed else None,
            "source_doc": self.source_doc,
            "check": {"name": check_name, "passed": bool(passed),
                      "detail": detail if passed else "check_failed: %s" % detail},
            "state": state,
        }
        if state == answer_states.REFUSED:
            self.fields[name]["refused_value"] = value
            # #1420 round 3: keep the page the refusal was read from, so
            # ocr_pages.annotate_fields can tell a refusal off an untrusted
            # OCR page (LOW_CONFIDENCE_OCR, value kept) from a real one.
            self.fields[name]["refused_page"] = page

    def refuse(self, name, refused_value, page, check_name, reason):
        """A value the reader READ and a validation rule rejected (OD-153).

        A failed check carrying the refused value - never a passing null. The
        detail is the bare reason, as the ratio reader always emitted it,
        because scripts/lib/ratio-yield-verdict.mjs matches it exactly."""
        self.failed += 1
        self.fields[name] = {
            "value": None, "page": None, "source_doc": self.source_doc,
            "check": {"name": check_name, "passed": False, "detail": reason},
            "state": answer_states.REFUSED,
            "refused_value": refused_value,
            "refused_page": page,
        }

    def null(self, name, reason, page=None):
        """A field the document does not carry a value for: a stated absence
        when `reason` is on the shared allow-list, otherwise a miss."""
        self.fields[name] = {
            "value": None, "page": page, "source_doc": self.source_doc,
            "check": {"name": "not_extractable", "passed": True, "detail": reason},
            "state": answer_states.null_state(reason),
        }

    def put_c_money(self, unit, name, value, page, check_name, check_result):
        """A C-group money field (MAJOR-1 / C7): writable ONLY when an explicit
        unit line was found. `unit` is None -> null with reason unit_unknown,
        regardless of whether the value itself would otherwise pass its check —
        a number with no known unit is not a value, it is a guess."""
        if unit is None:
            self.null(name, "unit_unknown", page)
        else:
            self.put(name, value, page, check_name, check_result)


def _num(tok):
    vals = money_values(tok)
    return vals[0] if vals else None


def _iso(text):
    m = DATE_RX.search(text or "")
    if not m:
        return None
    return "%04d-%02d-%02d" % (int(m.group(3)), MONTHS[m.group(1).lower()], int(m.group(2)))


def _iso_ocr(text):
    """(iso, repaired) — the strict reading first, then the one-noise-token OCR
    repair. `repaired` is True only when the tolerant pattern was needed, so the
    caller can drop the date if it breaks the timetable ordering."""
    iso = _iso(text)
    if iso:
        return iso, False
    m = DATE_OCR_NOISE_RX.search(text or "")
    if not m:
        return None, False
    return ("%04d-%02d-%02d" % (int(m.group(3)), MONTHS[m.group(1).lower()],
                                int(m.group(2))), True)


# The offer sentence on the cover restates the fresh-issue SIZE and the OFS SHARE
# COUNT in prose. On a scanned copy the table cells are the first thing OCR
# mangles (a leading digit dropped, a share count split across a space) while the
# sentence survives — so it is the fallback source for exactly those two figures.
_PROSE_FRESH_RX = re.compile(
    r"FRESH ISSUE OF UP TO[^\n]{0,120}?AGGREGATING UP TO\s*[^\d\n]{0,4}"
    r"([\d,]+(?:\.\d+)?)\s*MILLION", re.I)
_PROSE_OFS_SHARES_RX = re.compile(
    r"OFFER FOR SALE OF UP TO\s+(\d[\d,\s]{4,14}?)\s*EQUITY SHARES", re.I)


def _prose_fresh_issue_amount_line(lines):
    """(amount_mn, line_index) from the offer sentence, or (None, -1)."""
    for i, ln in enumerate(lines):
        m = _PROSE_FRESH_RX.search(ln)
        if m:
            return _num(m.group(1)), i
    return None, -1


def _prose_ofs_shares_line(lines):
    """(share_count, line_index) from the offer sentence, or (None, -1).

    OCR splits the count into groups ("11 848340"). The groups are joined ONLY
    when the joined number is 6-9 digits, so a genuinely small printed count is
    never inflated by swallowing the digits of a neighbouring figure."""
    for i, ln in enumerate(lines):
        m = _PROSE_OFS_SHARES_RX.search(ln)
        if m:
            digits = re.sub(r"[,\s]", "", m.group(1))
            if 6 <= len(digits) <= 9:
                return float(digits), i
    return None, -1


def _rupee_sign_read_as_seven(prose_value, floor_cell, cap_cell):
    """The offer sentence's amount when OCR read the rupee sign as a leading 7 ("78,000.00" for
    "Rs 8,000.00"). Only when the two table cells disagree and the larger one is what follows that 7:
    a lone cell is not enough, a scan also drops leading digits from the table."""
    if None in (prose_value, floor_cell, cap_cell) or floor_cell == cap_cell:
        return prose_value
    larger = max(floor_cell, cap_cell)
    if "%.2f" % prose_value == "7" + "%.2f" % larger:
        return larger
    return prose_value


def _agrees_within(a, b, tol=0.005):
    if a is None or b is None or a == 0:
        return False
    return abs(a - b) / abs(a) <= tol


# A WACA-table cell: Not Applicable / N.A., Nil, or a number. Footnote markers
# ("0.00(1) (2)", "Nil(3)") and asterisks are dropped first so they never read as
# cells; a range dash and words such as "times" are not cells.
_WACA_FOOTNOTE_RX = re.compile(r"\(\d{1,2}\)|\*+")
_WACA_CELL_RX = re.compile(
    r"(?P<na>\bNot\s+Applicable\b|\bN\.\s?A\.?(?!\w)|\bNA\b)"
    r"|(?P<nil>\bNil\b)"
    r"|(?P<num>(?<![\w.])\d[\d,]*(?:\.\d+)?(?![.\d])(?!(?![xX])\w))", re.I)


def _waca_row_cells(text):
    """[(kind, value)] in column order; kind is NA, NIL or NUM (value a float)."""
    out = []
    for m in _WACA_CELL_RX.finditer(_WACA_FOOTNOTE_RX.sub(" ", text or "")):
        if m.group("na"):
            out.append(("NA", None))
        elif m.group("nil"):
            out.append(("NIL", None))
        else:
            out.append(("NUM", float(m.group("num").replace(",", ""))))
    return out


def _promoter_row_says_bonus_nil(line, surname):
    """True only when the promoter row "<surname> <shares> <WACA> <one-year>"
    prints Nil in its last-one-year cell (the third cell after the name)."""
    cells = _waca_row_cells(re.sub(r"^\s*" + re.escape(surname), "", line or "", flags=re.I))
    return len(cells) >= 3 and cells[2][0] == "NIL"


def _put_table_or_prose(emit, name, table_value, table_page, check_name, check_result,
                        prose_value, prose_page):
    """Offer-table field precedence: an arithmetic-checked table value wins; a
    table value whose check FAILS falls back to the same figure read from the
    offer sentence; a passing table value the prose contradicts is nulled rather
    than published (one of the two was mis-read and we cannot tell which)."""
    passed = bool(check_result[0])
    if passed and prose_value is not None and not _agrees_within(table_value, prose_value):
        emit.null(name, "table_prose_disagree", table_page)
        return
    if passed or prose_value is None:
        emit.put(name, table_value, table_page, check_name, check_result)
        return
    emit.put(name, prose_value, prose_page, "prose_fallback",
             (True, "table check %s failed (%s); offer sentence reads %s"
                    % (check_name, check_result[1], prose_value)))
    emit.fields[name]["source_text"] = "prose"


def _find_row(lines, rx, minvals, start=0):
    """First line matching `rx` that actually CARRIES at least `minvals` numbers.

    A price band advertisement mentions its own table headings in prose one
    paragraph earlier ("...and the post Offer market capitalization of the
    Company, each at the Floor Price..."). Taking the first textual match read the
    prose line, found no numbers, and nulled a field the document does print.
    """
    idx = _find(lines, rx, start)
    while idx >= 0:
        if len(money_values(lines[idx])) >= minvals:
            return idx
        idx = _find(lines, rx, idx + 1)
    return -1


def _find(lines, rx, start=0):
    for i in range(start, len(lines)):
        if rx.search(lines[i]):
            return i
    return -1


# MAJOR-1: `extract_financials_pdf.detect_unit` silently defaults to "lakhs" when
# no "in <unit>" line is found (it is a numeric-column-alignment helper, not a
# write-gate, and its default must NOT change). C7 of the extraction contract
# requires an EXPLICIT unit line for any C-group money field to be written — so
# this extractor does its own presence check, over the cover page and every
# other page, and never falls back to a default.
#
# T-511 (#403): "lac"/"lacs" is added alongside "lakh"/"lakhs" — the same
# amount, spelled the way older BSE-style price-band ads print it (verified
# against SteamHouse's real ad, which used "million" but confirmed the
# comparator's unit vocabulary was one spelling short of the class named in
# the defect: Rs/INR/₹/lakh/lakhs/lac/lacs/crore/cr/mn/million with or
# without separators).
#
# T-511 (#403) root cause: the OCR route (D6/W-57) misreads a scanned ₹ glyph
# as an unrelated Unicode character — not a fixed handful of ASCII lookalikes
# like the text-layer misencodings W-92/W-138 repair, but effectively any
# codepoint RapidOCR's recognizer confuses it for (observed on SteamHouse's
# real price-band ad: "(in 天 million)", "in 使 million)" — a different CJK
# ideograph each time). That stray glyph sits BETWEEN "in" and the unit word,
# so `in\s+(million|...)` never matched even though the phrase was printed
# and OCR'd correctly apart from the one glyph. `_UNIT_NOISE` absorbs exactly
# one such token — one or more characters that could not be part of the unit
# word itself (no ASCII letters, no digits) — so the phrase still resolves to
# the unit that follows it, without loosening the match enough to swallow a
# real word ("in the ordinary course of business" does not match: "the" is
# ASCII letters, not noise, and it is not one of the unit words either).
_UNIT_NOISE = r"(?:[^\sA-Za-z0-9]+\s+)?"
UNIT_RX = re.compile(
    r"(?:₹|rs\.?|rupees?)?\s*in\s+" + _UNIT_NOISE +
    r"(million|millions|lakh|lakhs|lac|lacs|crore|crores)",
    re.I)


def _find_unit(page_texts):
    """Explicit unit-line detection (C7). Returns (unit, page) or (None, None) —
    never a guess, never the shared module's silent default."""
    for idx, text in page_texts:
        cleaned = re.sub(r"[`₹’]", " ", text or "")
        m = UNIT_RX.search(cleaned)
        if m:
            u = m.group(1).lower()
            if u.startswith("lakh") or u.startswith("lac"):
                return "lakhs", idx
            if u.startswith("cror"):
                return "crores", idx
            return "millions", idx
    return None, None


# E-listed-figures-far-too-small: two ways a matching row is not the amounts it looks like. A share
# ("Contribution of our subsidiary to revenue from operations (in %) 81.29%") was stored as revenue
# Rs 81.29 million, and OCR's "(480. 1 6)" was stored as the figure 6. Neither is repaired: blank.
_SHARE_ROW_RX = re.compile(
    r"\bin\s*%|\(\s*%|\bpercentage\b|\bcontribution\s+of\b|\d\s*%(?:\s+\(?-?[\d,.]+\)?\s*%)+", re.I)
_SPLIT_FIGURE_RX = re.compile(r"\d\.\s+\d|\d\s+\.\d|\(\s*-?\d[\d,.]*\s+[\d,.]*\d\s*\)")


def _row_holds_amounts(line):
    cleaned = re.sub(r"\(\s+|\s+\)", lambda m: m.group(0).strip(), line)
    return not (_SHARE_ROW_RX.search(cleaned) or _SPLIT_FIGURE_RX.search(cleaned))


# --------------------------------------------------------------------------- #
# PRICE_BAND_AD extraction (groups A, B, C-as-reprinted, D, E, F)
# --------------------------------------------------------------------------- #
# --- W-74 (E5/F5): syndicate members and litigation notices -----------------
#
# Both sections sit in the small print of the price band advertisement, which a
# newspaper sets in two columns. The PDF text layer merges the columns into one
# physical line, so the right column arrives glued to the tail of the left
# column's prose. The helpers below recover the right column from the shape of
# the list itself rather than from x-coordinates the text layer has already lost.

SUB_SYNDICATE_RX = re.compile(r"SUB[\s-]?SYNDICATE\s+MEMBERS?\s*:", re.I)
SYNDICATE_RX = re.compile(r"(?<!SUB-)(?<!SUB )SYNDICATE\s+MEMBERS?\s*:", re.I)
_NAME_END_RX = re.compile(r"(?:Limited|Ltd|LLP|Inc|Corporation)\.?\)?\s*$", re.I)
_NAME_START_RX = re.compile(r"^[(\"']?[A-Z0-9&]")

# A notice worth publishing names a legal instrument, not the word "notice" on
# its own - the ad prints "public notice/ press release" in its own bid-period
# boilerplate, which is not litigation.
LITIGATION_RX = re.compile(
    r"(?:received\s+(?:a|an)\s+(?:legal\s+|show[\s-]cause\s+|termination\s+|"
    r"cease[\s-]and[\s-]desist\s+)?notice"
    r"|show[\s-]cause\s+notice|legal\s+notice|termination\s+notice"
    r"|cease[\s-]and[\s-]desist"
    r"|(?:trade\s?mark|patent|copyright|licen[cs]e)[^.]{0,80}?(?:infringement|terminat)"
    r"|infringement\s+(?:notice|proceedings?|suit)"
    r"|arbitration\s+proceedings?|civil\s+suit|criminal\s+(?:complaint|proceedings?))",
    re.I)

LITIGATION_SUMMARY_MAX = 500


def _column_tail(line):
    """The right-hand column of a merged two-column line, when that column is a
    semicolon-separated list of firm names. Walks back from the first ';' over
    the capitalised tokens of the entry it closes; the first lower-case prose
    word ("... Limited at | Securities Limited;") is the column boundary."""
    semi = line.find(";")
    if semi < 0:
        return None
    start = semi
    for m in reversed(list(re.finditer(r"\S+", line[:semi]))):
        if _NAME_START_RX.match(m.group(0)):
            start = m.start()
        else:
            break
    return line[start:].strip()


def _split_firm_names(blob):
    """';' and ',' both separate entries in the printed list; no entry in it
    carries an internal comma. Trailing separators leave empty pieces."""
    out = []
    for piece in re.split(r"[;,]", blob):
        name = piece.strip().strip(";")
        if len(name) > 3 and _NAME_START_RX.match(name):
            out.append(name)
    return out


def syndicate_members(lines):
    """[{name, role}] for the lead Syndicate Member and every sub-syndicate
    member the advertisement lists. Returns ([], None) when neither is printed."""
    members = []
    anchor = None

    li = _find(lines, SYNDICATE_RX)
    if li >= 0:
        m = SYNDICATE_RX.search(lines[li])
        lead = lines[li][m.end():].split(",")[0].strip()
        if len(lead) > 3:
            members.append({"name": lead, "role": "SYNDICATE"})
            anchor = li

    si = _find(lines, SUB_SYNDICATE_RX)
    if si >= 0:
        m = SUB_SYNDICATE_RX.search(lines[si])
        parts = [lines[si][m.end():].strip()]
        # The list runs on into the same column of the following lines until an
        # entry ends on a corporate suffix - the only in-text signal that the
        # last name is complete.
        for nxt in lines[si + 1:si + 5]:
            if _NAME_END_RX.search(parts[-1]):
                break
            tail = _column_tail(nxt)
            if not tail:
                break
            parts.append(tail)
        for name in _split_firm_names(" ".join(parts)):
            members.append({"name": name, "role": "SUB_SYNDICATE"})
        if anchor is None:
            anchor = si

    return members, anchor


ISSUE_BANK_RXS = [
    ("SPONSOR_BANK", re.compile(r"SPONSOR\s+BANKS?\(?s?\)?\s*:", re.I)),
    ("ESCROW_BANK", re.compile(r"ESCROW\s+COLLECTION\s+BANKS?\(?s?\)?\s*:", re.I)),
    ("PUBLIC_ISSUE_BANK",
     re.compile(r"PUBLIC\s+(?:OFFER|ISSUE)\s+ACCOUNT\s+BANKS?\(?s?\)?\s*:", re.I)),
]


_APOSTROPHE_VARIANTS_RX = re.compile("[\u2018\u2019\u02bc\u0060\u00b4]")
_INTRAWORD_DASH_RX = re.compile("(?<=\\S)[\u2010-\u2013\u2212](?=\\S)")


def _normalise_bank_glyphs(blob):
    """A31c-W1: typographic apostrophes become ' and a dash variant joining two
    words ("Co\u2013operative", U+2010..U+2013, U+2212) becomes "-", so the
    value is not cut inside a real name ("St Mary\u2019s Co\u2013op Bank Ltd").
    A dash with a space on either side stays a separator."""
    return _INTRAWORD_DASH_RX.sub("-", _APOSTROPHE_VARIANTS_RX.sub("'", blob))


def _bank_names(blob):
    """The banks named after one "<ROLE> BANK(s):" label.

    The advertisement prints these labels several to a line, separated by "|"
    or a bullet, and ends each list with a full stop, so the value runs only to
    the first "|", ".", or symbol glyph (A31: prod stored "Axis Bank Limited
    \u2022 Sponsor Banks : HDFC Bank Limited" as ONE name, with U+2022) - reading to
    end-of-line would swallow the NEXT role's banks. Any character that is not a
    letter, digit, space or one of & ( ) , ' / - ends the value, so the next
    layout's separator glyph is covered too.
    A name that still holds a ":" carries ANOTHER label ("Refund Bank : Kotak
    ..."): it belongs to a role this function was not asked for, so it is dropped
    rather than filed under the wrong role (the refund bank has no role).
    Two banks in one role are joined by "and" (never a comma inside a name).
    """
    value = re.split(r"[^\w\s&(),'/:\-]", _normalise_bank_glyphs(blob), maxsplit=1)[0]
    out, dropped = [], []
    for piece in _split_bank_value(value):
        name = piece.strip()
        if ":" in name:
            # signal-ownership R6: a dropped piece is named, never silent
            sys.stderr.write("issue_banks: dropped a piece holding another label: %r\n" % name)
            if not re.match(r"refund\s+banks?\s*:", name, flags=re.I):
                dropped.append(name)
            continue
        if len(name) > 3 and _NAME_START_RX.match(name):
            out.append(name)
        elif name:
            dropped.append(name)
            sys.stderr.write("issue_banks: dropped a piece that is not shaped like a bank name: %r\n" % name)
    _bank_names.dropped = dropped
    return out


_BANK_WORD_RX = re.compile(r"bank(?:ing)?\b", re.I)


def _split_bank_value(value):
    """Split on ; and , always, and on " and " only when the text to its left
    already holds a word ending in bank/banking ("Axis Bank Limited and HDFC
    Bank Limited" splits; "The Jammu and Kashmir Bank Limited" stays whole)."""
    pieces = []
    for part in re.split(r"[;,]", value):
        cur = ""
        for seg in re.split(r"(\s+and\s+)", part, flags=re.I):
            if re.fullmatch(r"\s+and\s+", seg, flags=re.I):
                if _BANK_WORD_RX.search(cur):
                    pieces.append(cur)
                    cur = ""
                else:
                    cur += seg
            else:
                cur += seg
        pieces.append(cur)
    return pieces


def issue_banks(lines):
    """[{name, role}] for the sponsor / escrow-collection / public-issue-account
    banks the advertisement names. Returns ([], None) when none is printed.

    The refund bank is deliberately NOT emitted: `intermediary_role` has no
    REFUND_BANK member, so a row for it could not be filed without a migration.
    """
    banks, anchor = [], None
    issue_banks.dropped = []
    for role, rx in ISSUE_BANK_RXS:
        idx = _find(lines, rx)
        if idx < 0:
            continue
        m = rx.search(lines[idx])
        for name in _bank_names(lines[idx][m.end():]):
            banks.append({"name": name, "role": role})
        issue_banks.dropped += [(role, d) for d in _bank_names.dropped]
        if anchor is None:
            anchor = idx
    return banks, anchor


# --- W-88 (B8): per-investor-class bid submission windows -------------------
#
# The advertisement prints, under "Submission of Bids (other than Bids from
# Anchor Investors)", one row per investor class and application channel with
# the clock window that class may bid in. The newspaper sets this beside a
# SECOND table (the indicative timetable), so the PDF text layer interleaves
# the two: a row's own wrap lines arrive several lines below it with the other
# table's rows in between. The helper therefore never joins "the next line" —
# it joins only a line that is unmistakably the continuation of an activity
# whose parentheses are still open (see _is_activity_wrap).

BID_WINDOW_HEADING_RX = re.compile(
    r"SUBMISSION\s+OF\s+BIDS\s*\(\s*OTHER\s+THAN\s+BIDS\s+FROM\s+ANCHOR\s+INVESTORS",
    re.I)
# The window itself always runs "Only between <time> ... IST"; everything after
# the IST is the other column spliced onto the same physical line.
BID_WINDOW_RX = re.compile(r"(Only\s+between\b.*?\bIST)", re.I)
# Two rows print their window over two lines, the second carrying only the day.
BID_WINDOW_TAIL_RX = re.compile(r"^on\s+Bid\s*/\s*Offer\s+Closing\s+Date\.?$", re.I)
BID_WINDOW_SCAN_LINES = 60
BID_WINDOW_WRAP_LOOKAHEAD = 8
BID_ACTIVITY_MAX = 300


# A row of the SEBI bid table starts with one of these; anything else is the tail of a wrapped label or
# the neighbouring column. A word this long is a label whose spaces the scan lost.
BID_ACTIVITY_START_RX = re.compile(r"^(?:Submission|Upward|Downward|Modification|Revision)\b")
BID_ACTIVITY_WORD_MAX = 30
_CLOCK = r"(\d\s?\d?)\s*[.:]\s*(\d\d)\s*\.?\s*([ap])\s*\.?\s*m\s*\.?"
BID_WINDOW_TIMES_RX = re.compile(
    r"Only\s+between\s+" + _CLOCK + r"\s*and\s+(up\s?to\s+)?" + _CLOCK, re.I)


def _clean_window(window):
    """The printed window rebuilt from its two times, or None when they cannot be read."""
    m = BID_WINDOW_TIMES_RX.search(window)
    if not m:
        return None
    times = []
    for hour, minute, half in ((m.group(1), m.group(2), m.group(3)), (m.group(5), m.group(6), m.group(7))):
        h, mm = int(hour.replace(" ", "")), int(minute)
        if not (1 <= h <= 12 and mm <= 59):
            return None
        times.append("%d.%02d %s.m." % (h, mm, half.lower()))
    tail = " on Bid/ Offer Closing Date" if re.search(r"Closing\s+Date", window, re.I) else ""
    return "Only between %s and %s%s IST%s" % (times[0], "up to " if m.group(4) else "", times[1], tail)


def _clean_activity(activity):
    """The row label, or None when the scan did not keep it readable."""
    label = re.sub(r"\bof\.\s", "of ", activity).replace("Non-Retail.,", "Non-Retail,")
    if not BID_ACTIVITY_START_RX.match(label):
        return None
    if any(len(word) > BID_ACTIVITY_WORD_MAX for word in label.split()):
        return None
    return label


def _paren_balanced(text):
    return text.count("(") <= text.count(")")


def _is_activity_wrap(line):
    """(accept, text) for a line that MIGHT continue an activity label whose
    parentheses are still open.

    Two shapes are accepted, and nothing else:
      * a mid-sentence wrap, which starts with a lower-case letter
        ("banking, mobile banking and syndicate ASBA applications ...");
      * a CLOSING wrap, whose text up to its first ')' closes more parentheses
        than it opens ("Bid Amount is more than `0.50 million)").
    The second test is what keeps the neighbouring timetable out: its rows
    ("Initiation of refunds (if any, for Anchor Investors) / unblocking ...")
    do carry a ')', but they OPEN their own bracket first, so the prefix is
    balanced and the line is rejected. A closing wrap is cut at that ')', so
    the right-hand column glued to its tail never enters the label.
    """
    if not line.strip():
        return False, ""
    close = line.find(")")
    prefix = line[:close + 1] if close >= 0 else line
    if close >= 0 and prefix.count(")") > prefix.count("("):
        return True, prefix
    if line.lstrip()[:1].islower():
        return True, prefix if close >= 0 else line
    return False, ""


def bid_windows(lines):
    """[{activity, window}] for every bid-submission row the advertisement
    prints under its "Submission of Bids" heading. Returns ([], None) when the
    heading is absent."""
    # W-92: scoped to this field only — a global rupee-glyph normalisation
    # broke PRICE_BAND_RX's `\S?\s*<digit>` match (it expects at most one
    # non-space char before the number, not the two of "Rs "), so the repair
    # is applied on a LOCAL copy of the lines, never the shared `lines`/
    # `all_lines` every other field in extract_price_band_ad reads.
    lines = [_normalize_rupee_glyph(ln) for ln in lines]
    start = _find(lines, BID_WINDOW_HEADING_RX)
    if start < 0:
        return [], None
    end = min(len(lines), start + BID_WINDOW_SCAN_LINES)
    hits = [i for i in range(start, end) if BID_WINDOW_RX.search(lines[i])]

    rows, anchor = [], None
    for n, idx in enumerate(hits):
        m = BID_WINDOW_RX.search(lines[idx])
        activity = " ".join(lines[idx][:m.start()].split())
        j, joined = idx + 1, 0
        while (not _paren_balanced(activity)
               and j < end and joined < BID_WINDOW_WRAP_LOOKAHEAD):
            accept, text = _is_activity_wrap(lines[j])
            if accept:
                activity = "%s %s" % (activity, " ".join(text.split()))
                joined += 1
            j += 1
        activity = activity.rstrip("#^*. ").strip()

        window = " ".join(m.group(1).split())
        tail_end = hits[n + 1] if n + 1 < len(hits) else min(end, idx + 4)
        for k in range(idx + 1, tail_end):
            if BID_WINDOW_TAIL_RX.match(lines[k].strip()):
                window = "%s %s" % (window, " ".join(lines[k].split()))
                break

        activity, window = _clean_activity(activity), _clean_window(window)
        if not activity or not window or not _paren_balanced(activity):
            continue
        rows.append({"activity": activity[:BID_ACTIVITY_MAX], "window": window})
        if anchor is None:
            anchor = idx
    return rows, anchor


# --- W-88 (D7): promoter-group transactions since the DRHP ------------------
#
# The ad states, in one sentence, whether the promoters or promoter group have
# transacted shares of 1% or more of the paid-up capital since the DRHP. The
# NEGATIVE form ("have not undertaken any transaction ...") is a real answer,
# not a missing one, and is emitted as an empty list.
PROMOTER_GROUP_TXN_RX = re.compile(
    r"promoters?\s+or\s+members?\s+of\s+the\s+promoter\s+group.{0,240}?"
    # `.` not `[^.]`: the sentence is already the bound (the caller splits on
    # ". "), and a printed percentage carries its own dot ("1.4%").
    r"transaction.{0,240}?(?:from|since)\s+the\s+DRHP", re.I)
PROMOTER_GROUP_TXN_NEGATIVE_RX = re.compile(r"\bhave\s+not\b|\bhas\s+not\b|\bno\s+transaction",
                                            re.I)
PROMOTER_GROUP_TXN_MAX = 500


# #545 round 3: the cover statement has several SEBI ICDR wordings, not one.
# Measured on real RHP covers: "OUR PROMOTERS:" (A-One Steels, Green Asia),
# "PROMOTERS OF OUR COMPANY:" (Moneyview) and "THE PROMOTERS OF OUR COMPANY:"
# (Acevector). The lead-in must END in a separator (":" / dash) or "ARE"/"IS", so
# the table-of-contents heading "OUR PROMOTERS AND PROMOTER GROUP ... 305" is
# never read as a statement.
OUR_PROMOTERS_RX = re.compile(
    r"^\s*(?:THE\s+)?(?:OUR\s+PROMOTERS?|PROMOTERS?\s+OF\s+(?:OUR|THE)\s+(?:COMPANY|ISSUER))"
    r"\s*(?:(?P<sep>:)|(?P<dash>[\-–—])(?=\s)|\s(?P<verb>ARE|IS)\b)\s*", re.I)


def promoter_statement_tail(line):
    """The text after the promoter statement's lead-in on `line`, or None.

    A separator dash must stand apart ("COMPANY - A, B"), never sit inside a word
    ("PROMOTER-GROUP ENTITIES", #545 r1). The dash and "ARE"/"IS" forms are
    accepted only on an upper-case line: the cover prints the statement in
    capitals, while body prose ("Our Promoters are also interested in ...") is
    mixed case and must not be split into names."""
    m = OUR_PROMOTERS_RX.match(line or "")
    if not m:
        return None
    if (m.group("verb") or m.group("dash")) and line != line.upper():
        return None
    return line[m.end():]

# A statement line that ends mid-list ("A, B AND") continues on the next line.
_PROMOTER_LIST_CONTINUES = re.compile(r"(,|\bAND)\s*$", re.I)

# The cover wraps the statement anywhere, mid-name included ("... AND MANOJ" / "KANHAIYALAL AGRAWAL").
# An upper-case line of name characters that is not the next cover block is the rest of the list.
_PROMOTER_WRAP_LINE = re.compile(r"^(?=.*[A-Z])[A-Z0-9 .,&'\u2019()/\-]+$")
_PROMOTER_BLOCK_END = re.compile(
    r"^(?:DETAILS|INITIAL|PUBLIC (?:ISSUE|OFFER)|TYPE|FRESH|OFFER|ISSUE|SIZE|RED HERRING|DRAFT|PROSPECTUS|"
    r"BOOK|PLEASE|SCAN|CORPORATE|REGISTERED|GENERAL|NOTICE|NOT |RISK|STATUTORY|ABRIDGED|PAGE|OUR |THE |DATED|\(|100%)")


def _promoter_list_wraps(statement, following):
    line = following.strip()
    if line and _stop_for_comma(statement, line):
        return True
    if not line or statement.rstrip().endswith(".") and not _CORPORATE_SUFFIX_RX.search(statement.rstrip()):
        return False
    return bool(_PROMOTER_WRAP_LINE.match(line)) and not _PROMOTER_BLOCK_END.match(line)


def _stop_for_comma(statement, following):
    """OCR reads the comma at a line end as a full stop ("... RUSHABH SAVLA." / "KIRTIKUMAR GALA AND ...").
    A comma list that has not reached its closing "AND" is unfinished."""
    head, line = statement.rstrip(), following.strip()
    if not (head.endswith(".") and "," in head and not _CORPORATE_SUFFIX_RX.search(head)
            and not re.search(r"\bAND\b", head, re.I) and re.search(r"\bAND\b", line, re.I)):
        return False
    if not _PROMOTER_WRAP_LINE.match(line) or _PROMOTER_BLOCK_END.match(line) or _NOT_A_NAME_RX.search(line):
        return False
    # The rest of a list is names; a heading ("TERMS AND CONDITIONS") has one-word parts.
    return all(len(part.split()) > 1 for part in re.split(r",|\bAND\b", line, flags=re.I))


_NOT_A_NAME_RX = re.compile(
    r"\b(?:NOT|DOES|IDENTIFIABLE|PROMOTERS?|ISSUE|OFFER|SHARES?|DETAILS|OUR|TERMS|FACTORS?|PRICE|BOOK|BID|BASIS|ALLOTMENT|LISTING|DATES|ASBA|UPI|RISK|NONE|PROFESSIONALLY)\b",
    re.I)


def _advert_statement(lines, i):
    """The whole list stated on line `i` of an advert, or None when where it ends cannot be told.

    Tighter than the cover's wrap rule: an advert's next line is often other copy. A line is joined only
    when the list itself says more is coming; any other upper-case line that could be the rest of a name
    makes the reading unclear, so a cut or padded name is never shown."""
    statement, j = promoter_statement_tail(lines[i]), i
    while j + 1 < len(lines):
        following = lines[j + 1].strip()
        if _stop_for_comma(statement, following):
            statement = statement.rstrip()[:-1] + ","
        elif not (_PROMOTER_LIST_CONTINUES.search(statement) or re.match(r"(?:LIMITED|LTD|AND)\b", following, re.I)):
            break
        if not _PROMOTER_WRAP_LINE.match(following):
            break
        j += 1
        statement = statement.rstrip() + " " + following
    if _PROMOTER_LIST_CONTINUES.search(statement):
        return None
    following = lines[j + 1].strip() if j + 1 < len(lines) else ""
    head = statement.rstrip()
    closed = head.endswith(".") and not _CORPORATE_SUFFIX_RX.search(head)
    if (not closed and _PROMOTER_WRAP_LINE.match(following) and not _PROMOTER_BLOCK_END.match(following)
            and not _NOT_A_NAME_RX.search(following)):
        return None
    return statement if _advert_list_is_proven(statement) else None


def _advert_list_is_proven(statement):
    """A comma list is whole only when its last part closes it with "AND"; OCR can drop the line that did.
    A list left open is never shown from an advert: the offer document's cover states it."""
    tail = _take_state_promoter(_GLUED_AND_HONORIFIC_RX.sub(r"\1 AND", statement))[1].rstrip(" .")
    if tail.endswith("&"):
        return False
    return "," not in tail or bool(re.search(r"\bAND\b", tail.rsplit(",", 1)[1], re.I))


# The State as promoter is one name with commas inside it, printed as the cover prints it.
_STATE_PROMOTER_RX = re.compile(
    r"^\s*(?P<head>(?:THE\s+)?PRESIDENT\s+OF\s+INDIA)[,.]?\s*(?P<through>ACTING\s+THROUGH\s+(?:THE\s+)?MINISTRY\s+OF\s+[A-Z&, ]+?)"
    r"[,.]?\s*(?P<gov>GOVERNMENT\s+OF\s+INDIA)(?P<rest>(?:\s*,|\s*AND\b).*|\s*\.?\s*)$", re.I)
_SMALL_WORDS_RX = re.compile(r"(?<= )(Of|The|And|Acting|Through)\b")


def _take_state_promoter(statement):
    """(the State promoter's name or None, the rest of the list)."""
    m = _STATE_PROMOTER_RX.match(statement)
    if not m:
        return None, statement
    name = ", ".join(" ".join(m.group(g).split()).strip(" ,") for g in ("head", "through", "gov"))
    name = _SMALL_WORDS_RX.sub(lambda w: w.group(1).lower(), name.title())
    return name, re.sub(r"^[\s,.]*(?:AND\b)?", "", m.group("rest"), flags=re.I)


# "GAURAV CHORDIAAND MS. KIRTI": an honorific right after the glued word proves the lost space.
_GLUED_AND_HONORIFIC_RX = re.compile(r"([A-Za-z]{3,})AND(?=\s+(?:MR|MRS|MS|M/S)\.)", re.I)

# Some covers print the lead-in alone and the list under it, closed by the next cover block ("DETAILS OF ...").
_PROMOTER_HEADING_RX = re.compile(
    r"^\s*(?:NAMES?\s+OF\s+THE\s+)?(?:THE\s+)?PROMOTERS?\s+OF\s+(?:OUR|THE)\s+(?:COMPANY|ISSUER)\s*$")
_ENUMERATOR_RX = re.compile(r"(?:\bAND\s+)?\(\s*[IVX]{1,4}\s*\)", re.I)
_PROMOTER_HEADING_LINES = 5


def _read_headed_list(lines, i, evidence):
    """The names under a bare "PROMOTERS OF ... COMPANY" heading, or [] unless every part is a name."""
    following = [ln.strip() for ln in lines[i + 1:i + 2 + _PROMOTER_HEADING_LINES]]
    end = next((n for n, ln in enumerate(following) if ln.startswith("DETAILS OF")), None)
    if not end:
        return []
    statement = " ".join(following[:end])
    if _ENUMERATOR_RX.match(statement):
        statement = _ENUMERATOR_RX.sub(",", statement).replace(";", ",")
    elif statement != statement.upper() or not all(
            _PROMOTER_LIST_CONTINUES.search(ln) for ln in following[:end - 1]):
        return []  # one name per line has no separators to split on
    if _NOT_A_NAME_RX.search(statement):
        return []
    names = _split_promoter_statement(statement, evidence) or []
    parts = [p for p in re.split(r",|\bAND\b", statement, flags=re.I) if p.strip(" .")]
    return names if len(names) == len(parts) else []


# The cover statement sits on the first pages of every SEBI ICDR offer document.
_PROMOTER_COVER_PAGES = 5


_CORPORATE_SUFFIX_RX = re.compile(r"\b(?:Ltd|Pte|Pvt|Inc|Co|Corp|Llp|Llc|Bv|Plc)\.$")


_CORPORATE_NAME_END_RX = re.compile(r"\b(?:LIMITED|LTD\.?|LLP)[\s.]*$", re.I)


_AFTER_COMPANY_SUFFIX_AND_RX = re.compile(r"\b(LIMITED|LTD\.?|LLP)\s+AND\b", re.I)


_CORPORATE_NAME_TAIL_WORDS_RX = re.compile(r"(?:\s+(?:PRIVATE|PVT\.?|LIMITED|LTD\.?|LLP))+[\s.]*$", re.I)


# The body section that profiles each promoter; a contents line ends in a page number and does not match.
_PROMOTER_SECTION_RX = re.compile(r"^\s*(?:SECTION\s+\S+\s*[:\-\u2013]\s*)?OUR\s+PROMOTERS?\s+AND\s+PROMOTER\s+GROUP\s*$",
                                  re.I | re.M)
_PROMOTER_SECTION_PAGES = 10

PROMOTERS_AND_JOIN_UNCLEAR = "promoters_and_join_unclear"


def promoter_evidence(page_texts):
    """The text an ambiguous "A AND B" is checked against: the promoter section, else the whole document."""
    pages = [t or "" for _i, t in page_texts]
    starts = [n for n, t in enumerate(pages) if _PROMOTER_SECTION_RX.search(t)]
    keep = sorted({n + k for n in starts for k in range(_PROMOTER_SECTION_PAGES) if n + k < len(pages)})
    return "\n".join(pages[n] for n in keep) if keep else "\n".join(pages)


def _name_rx(name):
    words = _CORPORATE_NAME_TAIL_WORDS_RX.sub("", " ".join(name.split())).split()
    return re.compile(r"(?<![A-Za-z])" + r"\s+".join(map(re.escape, words)) + r"(?![A-Za-z])", re.I)


def _resolve_and_join(name, evidence):
    """[name] when it is one company, its parts when they are separate promoters, None when neither shows.

    A part counts as its own only where it is printed without its partner, so a sentence that merely
    joins two promoters ("held by A and B") cannot make them one, and a company's own "and" cannot
    split it."""
    pieces = re.split(r"\bAND\b", name, maxsplit=1, flags=re.I)
    if len(pieces) == 1:
        return [name]
    head, tail = pieces[0].strip(), pieces[1].strip()
    if not head or not tail:
        return None
    text = " ".join(evidence.split())
    first = re.escape(tail.split()[0])
    head_alone = any(not re.match(r"\s+AND\s+" + first, text[m.end():], re.I)
                     for m in _name_rx(head).finditer(text))
    joined_before = re.compile(r"(?<![A-Za-z])" + r"\s+".join(map(re.escape, head.split())) + r"\s+AND\s*$", re.I)
    tail_alone = any(not joined_before.search(text[:m.start()]) for m in _name_rx(tail).finditer(text))
    if head_alone and tail_alone:
        rest = _resolve_and_join(tail, evidence)
        return None if rest is None else [head] + rest
    whole_alone = any(not re.search(r"(?:\bAND|,)\s*$", text[:m.start()], re.I)
                      for m in _name_rx(name).finditer(text))
    return [name] if whole_alone and not head_alone else None


_GLUED_AND_RX = re.compile(r"([A-Za-z]{3,})AND(?=\s+[A-Za-z])", re.I)


def _unglue_and(raw, evidence):
    """"PUNEET TALERAAND GAURAV TALERA": restore the lost space when the document prints both names."""
    text = " ".join(evidence.split())
    for m in reversed(list(_GLUED_AND_RX.finditer(raw))):
        head = re.split(r",|\bAND\b", raw[:m.end(1)], flags=re.I)[-1].strip()
        tail = re.split(r",|\bAND\b", raw[m.end():], flags=re.I)[0].strip()
        if len(head.split()) > 1 and len(tail.split()) > 1 and _name_rx(head).search(text) and _name_rx(tail).search(text):
            raw = raw[:m.end(1)] + " " + raw[m.end(1):]
    return raw


# Two names run together ("MRIDUL BABBAR LAKSHAY DANG. SAURABH AVINASH PATIL", an OCR advert): a full stop
# after a whole word, with a full name (two words or more) on BOTH sides. A stray stop inside one name
# ("MR. MOHAMMED. IMRAN", "PROF. C GUPTA") is not that.
_RUN_TOGETHER_RX = re.compile(
    r"[A-Za-z]{2,}\s+(?!CORP\.)[A-Za-z]{4,}\.\s+[A-Za-z]{2,}\s+[A-Za-z]{2,}", re.I)


def promoter_names_from_statement(raw, document=""):
    """Split the text after "OUR PROMOTER(S):" into title-cased names; [] when a join is unclear."""
    return _split_promoter_statement(raw, document) or []


def _split_promoter_statement(raw, document):
    """The names, or None when which "AND" separates two promoters cannot be told."""
    raw = (raw or "").strip()
    raw = re.split(r"\s{2,}|(?<=[a-z])\s+INITIAL PUBLIC", raw)[0]
    raw = _unglue_and(_GLUED_AND_HONORIFIC_RX.sub(r"\1 AND", raw), document)
    state, raw = _take_state_promoter(raw)
    if state is None and re.search(r"\bACTING\s+THROUGH\b", raw, re.I):
        return None  # a State promoter in a wording not read here is never shown in pieces
    if _RUN_TOGETHER_RX.search(raw):
        return None
    names = [state] if state else []
    segments = raw.split(",")
    parts = []
    for n, segment in enumerate(segments):
        # An "AND" right after a company suffix always separates two promoters.
        chunks = _AFTER_COMPANY_SUFFIX_AND_RX.sub(r"\1\n", segment).split("\n")
        for m, chunk in enumerate(chunks):
            # "A, B AND VANDANA RUBBER AND CHEMICALS PRIVATE LIMITED": in the closing company of a
            # comma list only the first "AND" separates; the rest belong to its own name. Without
            # commas that cannot be told, so every "AND" separates, as before.
            closing = len(segments) > 1 and n == len(segments) - 1 and m == len(chunks) - 1
            many = len(re.findall(r"\bAND\b", chunk, re.I)) > 1
            once = closing and many and _CORPORATE_NAME_END_RX.search(chunk)
            split = re.split(r"\bAND\b", chunk, maxsplit=1 if once else 0, flags=re.I)
            if once:
                resolved = _resolve_and_join(split[-1].strip(), document)
                if resolved is None:
                    return None
                split = split[:-1] + resolved
            parts += split
    for part in parts:
        name = part.strip().title()
        # A corporate promoter ends in an abbreviation ("Starfish I Pte. Ltd.");
        # its dot is part of the name. Any other trailing dot is punctuation.
        if not _CORPORATE_SUFFIX_RX.search(name):
            name = name.strip(".")
        # "&" and "/" are kept: a promoter can be a firm ("Jallan & Sons") or
        # carry a joint name ("A/B Holdings"); dropping them lost the row (#545).
        if (3 <= len(name) <= 60 and re.match(r"^[A-Za-z][A-Za-z .'&/()\-]+$", name)
                and name.count("(") == name.count(")")):
            names.append(name)
    return names


# The cover prints the issuer's registered name on the line just above its CIN.
_CIN_LINE_RX = re.compile(r"corporate\s+identity\s+number|\bCIN\s*[:\-]", re.I)
_COVER_NAME_RX = re.compile(r"^[A-Z0-9][A-Z0-9 &.,'()\-]*\b(?:LIMITED|LTD\.?)\s*$")


def read_cover_company_name(page_texts):
    """The issuer's name as its own offer-document cover prints it, or None.

    #545 round 2: the peer reader needs it to recognise the issuer's row in a
    comparison table printed with no divider, instead of assuming row 1 is the
    issuer."""
    for _index, text in page_texts[:_PROMOTER_COVER_PAGES]:
        lines = [ln.strip() for ln in (text or "").split("\n")]
        for i, line in enumerate(lines):
            if i and _CIN_LINE_RX.search(line) and _COVER_NAME_RX.match(lines[i - 1]):
                return lines[i - 1]
    return None


# Item 46 (OD-165): a widely held issuer's cover says so in place of the list -
# "OUR COMPANY DOES NOT HAVE AN IDENTIFIABLE PROMOTER" (NSE RHP pages 0 and 2).
# On the stated-absence list (scraper/src/config/stated-absence-reasons.json).
NO_IDENTIFIABLE_PROMOTER = "promoters_issuer_states_no_identifiable_promoter"
_NO_IDENTIFIABLE_PROMOTER_RX = re.compile(
    r"\bdoes\s+not\s+have\s+(?:an?|any)\s+identifiable\s+promoters?\b", re.I)


def cover_states_no_identifiable_promoter(page_texts):
    """The first cover page stating the issuer has no identifiable promoter, or None.

    Cover pages only (the same window as the promoter statement): the sentence in
    body prose never stands in for the cover's own statement."""
    for index, text in page_texts[:_PROMOTER_COVER_PAGES]:
        if _NO_IDENTIFIABLE_PROMOTER_RX.search(" ".join((text or "").split())):
            return index
    return None


def read_cover_promoters(page_texts):
    """(names, page) from a prospectus's cover "OUR PROMOTERS: A, B AND C".

    #545. RHP/DRHP covers print the statement on two or three of their first
    pages, and one of them may wrap the list onto a second line. Each occurrence
    is read with its continuation joined, and the fullest reading wins, so a
    wrapped copy can never shorten the list another copy prints whole.
    A copy whose join is unclear gives ([], its page): a shorter copy never stands in for it.
    """
    best, best_page, cut_page = [], None, None
    evidence = promoter_evidence(page_texts)
    for index, text in page_texts[:_PROMOTER_COVER_PAGES]:
        lines = (text or "").split("\n")
        for i, line in enumerate(lines):
            statement = promoter_statement_tail(line)
            if statement is None:
                continue
            j = i
            while j + 1 < len(lines) and (_PROMOTER_LIST_CONTINUES.search(statement)
                                          or re.match(r"\s*(?:LIMITED|LTD|AND)\b", lines[j + 1], re.I)
                                          or line == line.upper() and _promoter_list_wraps(statement, lines[j + 1])):
                j += 1
                if _stop_for_comma(statement, lines[j]):
                    statement = statement.rstrip()[:-1] + ","
                statement = statement.rstrip() + " " + lines[j].strip()
            if _PROMOTER_LIST_CONTINUES.search(statement):
                cut_page = index  # the page ended mid-list
                continue
            if _RUN_TOGETHER_RX.search(_take_state_promoter(statement)[1]):
                cut_page = index  # another copy of the statement may read whole
                continue
            names = _split_promoter_statement(statement, evidence)
            if names is None:
                return [], index
            # More names first, then more of each name: a copy that wraps inside the last one is cut short.
            if (len(names), sum(map(len, names))) > (len(best), sum(map(len, best))):
                best, best_page = names, index
    if not best and cut_page is None:
        # Only when no statement line was read, so a list read today cannot change.
        for index, text in page_texts[:_PROMOTER_COVER_PAGES]:
            lines = (text or "").split("\n")
            for i, line in enumerate(lines):
                if _PROMOTER_HEADING_RX.match(line):
                    names = _read_headed_list(lines, i, evidence)
                    if len(names) > len(best):
                        best, best_page = names, index
    return best, best_page if best else cut_page


def emit_cover_promoters(page_texts, emit):
    cover_names, cover_page = read_cover_promoters(page_texts)
    stated_none_page = cover_states_no_identifiable_promoter(page_texts)
    if not cover_names and stated_none_page is not None:
        # Item 46 (OD-165, OD-158): the cover STATES there is no promoter (NSE RHP
        # p0/p2) - a stated absence, never the cover-miss reason.
        emit.null("promoter_name", NO_IDENTIFIABLE_PROMOTER, stated_none_page)
        emit.null("promoter_names", NO_IDENTIFIABLE_PROMOTER, stated_none_page)
    elif cover_names:
        emit.put("promoter_name", cover_names[0], cover_page, "promoter_name_present",
                 (True, cover_names[0]))
        emit.put("promoter_names", cover_names, cover_page, "promoter_names_present",
                 (True, "%s" % cover_names))
    else:
        reason = (PROMOTERS_AND_JOIN_UNCLEAR if cover_page is not None
                  else "our_promoters_statement_not_on_cover")
        emit.null("promoter_name", reason, cover_page)
        emit.null("promoter_names", reason, cover_page)


def promoter_group_transactions(lines):
    """([{summary}], anchor) — the promoter-group transactions the ad discloses
    since the DRHP. [] when the ad states there were none; (None, None) when the
    ad does not carry the sentence at all, which is NOT the same answer."""
    for idx, line in enumerate(lines):
        for sentence in re.split(r"(?<=\.)\s+", line):
            if not PROMOTER_GROUP_TXN_RX.search(sentence):
                continue
            summary = " ".join(sentence.split())[:PROMOTER_GROUP_TXN_MAX].strip()
            if PROMOTER_GROUP_TXN_NEGATIVE_RX.search(summary):
                return [], idx
            return [{"summary": summary}], idx
    return None, None


def litigation_notices(lines):
    """[{summary}] for each litigation / IP-dispute notice the advertisement
    describes. Each summary is the sentence carrying the notice, capped at
    LITIGATION_SUMMARY_MAX characters. Returns ([], None) when none is printed."""
    found, anchor, seen = [], None, set()
    for idx, line in enumerate(lines):
        for sentence in re.split(r"(?<=\.)\s+", line):
            if not LITIGATION_RX.search(sentence):
                continue
            summary = " ".join(sentence.split())[:LITIGATION_SUMMARY_MAX].strip()
            if len(summary) < 20 or summary in seen:
                continue
            seen.add(summary)
            found.append({"summary": summary})
            if anchor is None:
                anchor = idx
    return found, anchor


# One optional rupee glyph (never a digit) and the space after it, before a printed amount.
_GLYPH_SLOT = r"(?:[^\s\d]\s*)?"


# No company filing an IPO has promoters holding fewer shares than this.
MIN_PROMOTER_SHARES = 10_000


_RISK_TEXT_RX = re.compile(r"adversely\s+affect|legal\s+proceedings", re.I)

# "THE FLOOR PRICE IS 9.50 TIMES AND THE CAP PRICE IS 10.00 TIMES (OF) THE FACE VALUE"
_FLOOR_TIMES_FACE_RX = re.compile(
    r"FLOOR PRICE IS\s+([\d.]+)\s+TIMES(?=[^.]{0,20}(?:OF\s+)?(?:THE\s+)?FACE VALUE|\s+AND\s+THE\s+CAP)", re.I)


def _advert_face_value_misread(face, floor, whole, split_face):
    """Why an advert's face value cannot be what the page prints, or None.

    Adverts are often scans. The same page states the floor price as a multiple of the face
    value, so a misread ("1 0/-" read as 1, the rupee glyph read as a leading 7) contradicts it."""
    if face is None:
        return None
    if split_face:
        return "face_value_digits_split"
    m = _FLOOR_TIMES_FACE_RX.search(whole)
    if m and floor and face > 0:
        try:
            times = float(m.group(1))
        except ValueError:
            return None
        if times > 0 and abs(floor / face - times) > 0.02 * times:
            return "face_value_contradicts_floor_multiple"
    return None


def _put_market_cap(emit, lines, mi, page, doc_unit, floor, cap, fresh_floor, fresh_cap):
    """Market cap and shares after the issue from the advert's market-capitalisation row.

    A row that prints share counts proves each side by its own arithmetic. A row that prints the
    two amounts only is proven against the fresh-issue shares, as before."""
    share_names = ("post_offer_shares_at_floor", "post_offer_shares_at_cap")
    amounts = money_values(lines[mi]) if mi >= 0 else []
    unit, sides = advert_market_cap.read_row(lines, mi, floor, cap) if mi >= 0 else (None, {})
    # A row of two amounts and no share counts is proven against the fresh issue instead.
    if len(amounts) == 2 and not any(sides.values()):
        check = _combine(
            check_monotonic_mcap(amounts[0], amounts[1]),
            check_mcap_consistency(amounts[0], floor, fresh_floor, amounts[1], cap, fresh_cap),
        )
        for side, value in zip(("floor", "cap"), amounts):
            emit.put("market_cap_at_%s" % side, value, page, "market_cap_ordering_and_consistency", check)
        for name in share_names:
            emit.null(name, "market_cap_row_has_no_share_count", page)
        return
    for side in ("floor", "cap"):
        pair = sides.get(side)
        if not pair or not doc_unit:
            why = "market_cap_row_not_proven" if mi >= 0 else "market_cap_row_not_in_document"
            emit.null("market_cap_at_%s" % side, why, page)
            emit.null("post_offer_shares_at_%s" % side, why, page)
            continue
        shares, amount = pair
        # The persister converts every amount with the document's unit, not the table's.
        value = round(amount * _UNIT_MILLIONS[unit] / _UNIT_MILLIONS[doc_unit.lower().rstrip("s")], 4)
        detail = (True, "%s x band price == %s %s" % (shares, amount, unit))
        emit.put("market_cap_at_%s" % side, value, page, "post_offer_shares_x_price_equals_market_cap", detail)
        emit.put("post_offer_shares_at_%s" % side, shares, page,
                 "post_offer_shares_x_price_equals_market_cap", detail)


_PRICE_GLYPH = r"(?:RS\.?\s*)?" + _GLYPH_SLOT
_PE_SENTENCE_RX = re.compile(r"PRICE\s*(?:TO|/)\s*EARNINGS?\s*(?:\(\s*)?(?:\(?\s*\"?P\s*/\s*E|RATIO)", re.I)
_PE_TIMES_RX = re.compile(r"(\d{1,4}(?:\.\d{1,2})?)\s*TIMES", re.I)
_PE_END_RX = re.compile(r"COMPARED|AVERAGE|INDUSTRY|BIDS\s*CAN|WEIGHTED", re.I)


def _advert_pe(lines, floor, cap):
    """(floor P/E, cap P/E, line index) from the advert's headline sentence, or (None, None, index).

    Kept only when the sentence says diluted EPS (the basis the site computes on) and the two
    ratios stand to each other as the two band prices do, which fixes which end each belongs to
    and rejects a misread digit."""
    start = -1
    for i, line in enumerate(lines):
        if not _PE_SENTENCE_RX.search(line):
            continue
        start = i
        sentence = " ".join(lines[i:i + 4])
        sentence = sentence[_PE_SENTENCE_RX.search(sentence).start():]
        times = list(_PE_TIMES_RX.finditer(sentence))[:2]
        if len(times) != 2 or not floor or not cap:
            continue
        span = sentence[:times[1].end()]
        # "BASIC AND DILUTED EPS" is one figure for both; "BASIC EPS" alone or beside another is not.
        span = re.sub(r"BASIC\s*(?:AND|&)\s*(?=DILUTED)", "", span, flags=re.I)
        if not re.search(r"DILUTED\s*EPS", span, re.I) or re.search(r"BASIC", span, re.I) \
                or _PE_END_RX.search(sentence[:times[1].start()]):
            continue
        low, high = sorted(float(m.group(1)) for m in times)
        # Each ratio is printed to two decimals.
        if low > 0 and abs(high / low - cap / floor) <= 0.006 / low + 0.006 / high:
            return low, high, i
    return None, None, start


# "4.000.00" and "22.095.00": the grouping comma read as a full stop. Two decimal points are never printed.
_STOP_FOR_COMMA_RX = re.compile(r"(?<=\d)\.(?=\d{3}\.\d{2}(?!\d))")
# "AMAN ANUP GOYAL. ORIENT DEALTRADE ...": a comma read as a full stop joins two promoters into one.
_STOP_INSIDE_NAME_RX = re.compile(r"\b(?!(?:Shri|Messrs)\.)[A-Za-z]{4,}\.\s+[A-Za-z]{2,}")


def _million_factor(page_texts):
    """Millions in one of the advert's stated unit; 1 when it states none (the million case)."""
    unit = _find_unit(page_texts)[0]
    return _UNIT_MILLIONS.get((unit or "").lower().rstrip("s"), 1.0)


_UNIT_MILLIONS = {"million": 1.0, "lakh": 0.1, "lac": 0.1, "crore": 10.0}


# The advert prints the issuer's number with its own name, at the top of the first page; further down
# are the banks', the registrar's and, on a newspaper page, other companies'. OCR may split the digits.
_ADVERT_CIN_RX = re.compile(r"\b([UL]\d{5}[A-Z]{2}\d{4}\s?[A-Z]{3}\d{6})\b")
_ADVERT_HEAD_LINES = 40


def not_an_english_advert(page_texts):
    """Why this file is not an English price band advertisement, or None. NSE's zip can hold a
    newspaper page in another language or a corrigendum; their numbers read like the advert's."""
    text = "\n".join(t or "" for _i, t in page_texts)
    if sum("\u0900" <= c < "\u0d80" for c in text) > 0.05 * len(text):
        return "indian_language_page"
    # Only a file that IS a corrigendum: its title is at the head and it prints no bid lot. A genuine
    # advert carries a notice about one further down.
    head = [ln.strip() for ln in text.split("\n") if ln.strip()][:15]
    if (any(re.match(r"\W*CORRIGENDUM\b", ln) for ln in head)
            and not re.search(r"BIDS\s*CAN\s*BE\s*MADE", text, re.I)):
        return "corrigendum"
    if len(text) > 3000 and not re.search(r"PRICE\s*BAND|EQUITY\s*SHARE", text, re.I):
        return "no_english_advert_text"
    return None


def _broken_amounts(line):
    """OCR cut a figure apart ("(28, 1 57.45)"): the pieces are not the columns' values."""
    return bool(re.search(r"\d,\s+\d", line)) or line.count("(") != line.count(")")


def _emit_advert_table_holding(emit, table, floor, cap, fresh=(None, None)):
    """The advert table's own totals: the promoters' (A) for the single-class percentages, and promoters plus
    group for the share count and the page's holding, the same basis the offer document's table gives. The figure after the
    issue is kept at each end of the price band; it is one figure only when the offer has one price."""
    page, a = table["page"], table["promoters"]
    check = "advert_total_is_count_over_capital"
    proven = post_issue_holding.advert_post_proven(table, *fresh)
    # The count stands beside the promoters-and-group percentage, so it covers the same holders.
    held = a[0][0] + table["group"][0][0]
    emit.put("promoter_shares_held", held, page, check, (True, "total (A) %d + (B) %d" % (a[0][0], table["group"][0][0])))
    emit.put("promoter_holding_pre_pct", a[0][1], page, check, (True, "%s" % a[0][1]))
    for name, column in (("promoter_group_holding_pre_pct", 0), ("promoter_group_holding_post_pct_at_floor", 1),
                         ("promoter_group_holding_post_pct_at_cap", 2)):
        value = post_issue_holding.advert_group_pct(table, column)
        detail = "%s + %s" % (a[column][1], table["group"][column][1])
        if column == 0:
            emit.put(name, value, page, check, (True, detail))
        elif proven:
            emit.put(name, value, page, "advert_holding_is_count_over_post_issue_capital", (True, detail))
        else:
            emit.refuse(name, value, page, check, "not_proven_over_post_issue_capital")
    if proven:
        emit.put("promoter_holding_post_pct_at_cap", a[2][1], page, check, (True, "%s" % a[2][1]))
    else:
        emit.refuse("promoter_holding_post_pct_at_cap", a[2][1], page, check, "not_proven_over_post_issue_capital")


def extract_price_band_ad(page_texts, emit, segment="MAINBOARD"):
    all_lines = [(i, _STOP_FOR_COMMA_RX.sub(",", _normalize_numbers(ln)))
                 for i, t in page_texts for ln in (t or "").split("\n")]
    lines = [ln for _i, ln in all_lines]
    page_of = [i for i, _ln in all_lines]
    whole = "\n".join(lines)
    to_mn = _million_factor(page_texts)

    def in_mn(amount):
        return None if amount is None else amount * to_mn

    def page_for(idx):
        return page_of[idx] if 0 <= idx < len(page_of) else None

    # ---- A1/A2: price band + face value ------------------------------------
    floor = cap = face = None
    split_face = False
    i = _find(lines, re.compile(r"PRICE BAND\s*:", re.I))
    if i >= 0:
        # #1477 / F-231: the optional slot before each number is the rupee glyph, and only a NON-digit
        # can be one. As `\S?` it swallowed the price's own leading digit whenever the glyph was not
        # printed (OCR drops it): "PRICE BAND: 172.00 TO 182.00" read 72 / 82 (glass-wall), and a
        # face value of 10 read 0.
        m = re.search(r"PRICE BAND\s*:\s*" + _PRICE_GLYPH + r"([\d,]+(?:\.\d+)?)\s*(?:/-)?\s*TO\s*" + _PRICE_GLYPH
                      + r"([\d,]+(?:\.\d+)?)", lines[i], re.I)
        # OCR prints the zero of "10/-" as the letter O; the floor multiple below still checks the number.
        fm = re.search(r"FACE VALUE\s*(?:OF\s*)?" + _PRICE_GLYPH + r"([\d,]+(?:\.\d+)?)",
                       re.sub(r"(?<=\d)O(?=\s*/-)", "0", lines[i]), re.I)
        if m:
            floor, cap = _num(m.group(1)), _num(m.group(2))
        if fm:
            face = _num(fm.group(1))
            # OCR splits "10/-" into "1 0/-": a number followed by more digits is not the number.
            split_face = re.match(r"\s+\d", fm.string[fm.end():]) is not None
    band = check_price_band(floor, cap, segment)
    emit.put("price_band_floor", floor, page_for(i), "price_band_ordering", band)
    emit.put("price_band_cap", cap, page_for(i), "price_band_ordering", band)
    # "60/- TO" does not read as a band, but its first number is still the floor to check against.
    lead = re.search(r"PRICE BAND\s*:\s*" + _PRICE_GLYPH + r"([\d,]+(?:\.\d+)?)", lines[i], re.I) if i >= 0 else None
    misread = _advert_face_value_misread(face, floor or (_num(lead.group(1)) if lead else None), whole, split_face)
    if misread:
        emit.null("face_value", misread, page_for(i))
    else:
        emit.put("face_value", face, page_for(i), "face_value_positive",
                 judge(face is not None, face is not None and face > 0, "%s" % face))

    # ---- A3: lot size + multiple -------------------------------------------
    lot = lot_multiple = None
    j = _find(lines, re.compile(r"BIDS CAN BE MADE FOR A MINIMUM OF", re.I))
    if j >= 0:
        block = " ".join(lines[j:j + 3])
        m = re.search(r"MINIMUM OF\s+([\d,]+)\s+EQUITY SHARES", block, re.I)
        mm = re.search(r"MULTIPLES OF\s+([\d,]+)\s+EQUITY SHARES", block, re.I)
        lot = _num(m.group(1)) if m else None
        lot_multiple = _num(mm.group(1)) if mm else None
        # An SME advert states the two-lot minimum application; the lot is the multiple.
        # Anything else means one of the two was misread, and a doubled lot passes every value check.
        if segment == "SME" and lot:
            if lot_multiple and lot == 2 * lot_multiple:
                lot = lot_multiple
            elif lot != lot_multiple:
                lot = None
    emit.put("lot_size", lot, page_for(j), "lot_min_application_value",
             check_lot_value(lot, floor, segment))
    emit.put("lot_multiple", lot_multiple, page_for(j), "lot_multiple_matches_lot",
             judge(lot_multiple is not None and lot is not None, lot_multiple == lot,
                   "%s == lot %s" % (lot_multiple, lot) if lot_multiple == lot
                   else "%s != lot %s" % (lot_multiple, lot)))

    # ---- A4: floor/cap as multiples of face value --------------------------
    # Two printed wordings: "THE FLOOR PRICE AND THE CAP PRICE ARE x TIMES AND y
    # TIMES the face value" and, split into two clauses, "THE FLOOR PRICE IS x
    # TIMES ... AND THE CAP PRICE IS y TIMES ..." (Deepa Jewellers).
    k = _find(lines, re.compile(r"FLOOR PRICE (?:AND THE CAP PRICE ARE|IS)", re.I))
    fm_floor = fm_cap = None
    if k >= 0:
        block = re.sub(r"(?<=\d)\s+(?=\.\d)", "", " ".join(lines[k:k + 3]))  # OCR's "71 .00"
        m = re.search(r"ARE\s+([\d.]+)\s+TIMES\s+AND\s+([\d.]+)\s+TIMES", block, re.I)
        if m:
            fm_floor, fm_cap = float(m.group(1)), float(m.group(2))
        else:
            f = re.search(r"FLOOR PRICE IS\s+([\d.]+)\s+TIMES", block, re.I)
            c = re.search(r"CAP PRICE IS\s+([\d.]+)\s+TIMES", block, re.I)
            fm_floor = float(f.group(1)) if f else None
            fm_cap = float(c.group(1)) if c else None
    emit.put("floor_multiple_of_face", fm_floor, page_for(k), "floor_multiple_recomputed",
             check_face_multiple(floor, face, fm_floor))
    emit.put("cap_multiple_of_face", fm_cap, page_for(k), "cap_multiple_recomputed",
             check_face_multiple(cap, face, fm_cap))

    # ---- A7/A8: the fresh-issue / market-cap table -------------------------
    shares_floor = amt_floor = shares_cap = amt_cap = None
    # The arithmetic below proves the row, so an OCR that drops the capital I ("Fresh ssue") is accepted.
    fi = _find_row(lines, re.compile(r"^\s*Fresh\s+[Il1|]?ssue(?:\s+Size)?\s+[\d,]", re.I), 4)
    if fi >= 0:
        vals = money_values(lines[fi])
        if len(vals) >= 4:
            shares_floor, amt_floor, shares_cap, amt_cap = vals[-4:]
    # The offer-for-sale row: singular OR the "Offer for Sales" plural the Deepa
    # Jewellers ad prints, and either the 4-cell (shares + amount at each price)
    # or the amount-only shape.
    ofs_amount = ofs_amount_cap = ofs_shares = ofs_shares_cap = None
    oi = _find_row(lines, re.compile(r"^\s*Offer\s*for\s*sales?\b", re.I), 1)
    if oi >= 0:
        vals = money_values(lines[oi])
        if len(vals) >= 4:
            ofs_shares, ofs_amount, ofs_shares_cap, ofs_amount_cap = vals[-4:]
        elif vals:
            ofs_amount = vals[-1]
        else:
            ofs_amount = 0.0
    mi = _find_row(lines, advert_market_cap.LABEL_RX, 2)
    total_shares_floor = total_amount_floor = total_shares_cap = total_amount_cap = None
    ti2 = _find(lines, re.compile(r"^\s*Total (?:Offer|Issue) Size\b", re.I))
    if ti2 >= 0:
        vals = money_values(lines[ti2])
        if len(vals) >= 4:
            total_shares_floor, total_amount_floor = vals[-4], vals[-3]
            total_shares_cap, total_amount_cap = vals[-2], vals[-1]

    emit.put("shares_at_floor", shares_floor, page_for(fi), "shares_x_price_equals_amount",
             check_shares_amount(shares_floor, floor, in_mn(amt_floor)))
    emit.put("shares_at_cap", shares_cap, page_for(fi), "shares_x_price_equals_amount",
             check_shares_amount(shares_cap, cap, in_mn(amt_cap)))
    prose_fresh_amt, pf_idx = _prose_fresh_issue_amount_line(lines)
    prose_fresh_amt = _rupee_sign_read_as_seven(prose_fresh_amt, amt_floor, amt_cap)
    prose_ofs_shares, po_idx = _prose_ofs_shares_line(lines)

    # A fixed share count whose amount differs by column is a band that moves the amount. The cap-price figure
    # is published as printed, never computed, and only when both columns match their own price (an employee
    # discount stays in 0.5%) and the printed total less the offer for sale is that same figure. Otherwise
    # nothing: the offer sentence names no price, so it cannot stand in.
    if None not in (amt_floor, amt_cap, shares_floor) and shares_floor == shares_cap and amt_floor != amt_cap:
        ofs_at_cap = 0.0 if oi < 0 else ofs_amount_cap
        if (amt_cap > amt_floor
                and check_shares_amount(shares_floor, floor, in_mn(amt_floor))[0]
                and check_shares_amount(shares_cap, cap, in_mn(amt_cap))[0]
                and None not in (total_amount_cap, ofs_at_cap) and abs(total_amount_cap - ofs_at_cap - amt_cap) <= 0.02):  # rounding only
            emit.put("fresh_issue_amount", amt_cap, page_for(fi), "fresh_issue_amount_consistent",
                     (True, "%s at the cap price, %s at the floor" % (amt_cap, amt_floor)))
        else:
            emit.null("fresh_issue_amount", "cap_price_amount_not_proven", page_for(fi))
    else:
        _put_table_or_prose(
            emit, "fresh_issue_amount", amt_floor, page_for(fi), "fresh_issue_amount_consistent",
            judge(amt_floor is not None and amt_cap is not None, amt_cap == amt_floor,
                  "%s at both prices" % amt_floor if amt_floor == amt_cap
                  else "%s vs %s" % (amt_floor, amt_cap)),
            # Two amounts in the ratio of the two prices are a moving band (whatever the share cells read), and the
            # offer sentence names no price. A garbled row of a fixed amount has no such ratio and keeps it.
            None if (amt_floor and amt_cap and floor and cap and cap > floor
                     and abs(amt_cap / amt_floor - cap / floor) <= 0.005 * cap / floor) else prose_fresh_amt,
            page_for(pf_idx))

    # An offer-table AMOUNT is only ever published when the shares x price
    # arithmetic of its own row holds. A scanned copy loses a leading digit
    # ("1,990.52" read as ",990.52" -> 1) and a non-negativity test would happily
    # publish that stray 1 as the offer-for-sale size.
    ofs_row_empty = oi >= 0 and ofs_shares is None and ofs_amount == 0.0
    # An offer for sale of a fixed AMOUNT sells fewer shares at the cap: each side proves itself.
    amount_fixed = (ofs_shares is not None and ofs_shares_cap != ofs_shares and ofs_amount == ofs_amount_cap
                    and check_shares_amount(ofs_shares, floor, in_mn(ofs_amount))[0]
                    and check_shares_amount(ofs_shares_cap, cap, in_mn(ofs_amount_cap))[0])
    if amount_fixed:
        detail = (True, "%s at both prices" % ofs_amount)
        emit.put("ofs_amount", ofs_amount, page_for(oi), "ofs_shares_x_price_equals_amount", detail)
        emit.put("ofs_amount_at_cap", ofs_amount_cap, page_for(oi), "ofs_shares_x_price_equals_amount", detail)
        emit.null("ofs_shares", "offer_for_sale_shares_depend_on_price", page_for(oi))
    elif ofs_row_empty:
        emit.put("ofs_amount", 0.0, page_for(oi), "ofs_row_carries_no_amount", (True, "0"))
        emit.null("ofs_shares", "offer_for_sale_row_has_no_share_count", page_for(oi))
        emit.null("ofs_amount_at_cap", "offer_for_sale_row_has_no_cap_amount", page_for(oi))
    elif ofs_shares is None and prose_ofs_shares is None:
        emit.null("ofs_amount", "offer_for_sale_amount_not_arithmetic_checkable", page_for(oi))
        emit.null("ofs_shares", "offer_for_sale_row_has_no_share_count", page_for(oi))
        emit.null("ofs_amount_at_cap", "offer_for_sale_row_has_no_cap_amount", page_for(oi))
    else:
        ofs_check = _combine(
            check_shares_amount(ofs_shares, floor, in_mn(ofs_amount)),
            check_shares_amount(ofs_shares, cap, in_mn(ofs_amount_cap)),
        )
        _put_table_or_prose(emit, "ofs_shares", ofs_shares, page_for(oi),
                            "ofs_shares_x_price_equals_amount", ofs_check,
                            prose_ofs_shares, page_for(po_idx))
        emit.put("ofs_amount", ofs_amount, page_for(oi),
                 "ofs_shares_x_price_equals_amount", ofs_check)
        emit.put("ofs_amount_at_cap", ofs_amount_cap, page_for(oi),
                 "ofs_shares_x_price_equals_amount", ofs_check)
    # A table with no offer-for-sale row is a fresh issue: the total adds nothing to it.
    offered_shares, offered_amount = (0.0, 0.0) if oi < 0 else (ofs_shares, ofs_amount)
    if total_shares_floor is None:
        emit.null("total_offer_shares_at_floor", "total_offer_size_row_not_in_document", page_for(ti2))
        emit.null("total_offer_amount_at_floor", "total_offer_size_row_not_in_document", page_for(ti2))
    else:
        tot_check = _combine(
            check_sum_equals([shares_floor, offered_shares], total_shares_floor,
                             "fresh + OFS shares at floor", tol=1.0),
            check_sum_equals([amt_floor, offered_amount], total_amount_floor,
                             "fresh + OFS amount at floor", tol=0.02),
        )
        emit.put("total_offer_shares_at_floor", total_shares_floor, page_for(ti2),
                 "total_offer_size_reconciles", tot_check)
        emit.put("total_offer_amount_at_floor", total_amount_floor, page_for(ti2),
                 "total_offer_size_reconciles", tot_check)
    # The cap-side total is checked on its own arithmetic (fresh at cap + OFS),
    # never inferred from the floor-side total: at the cap the fresh leg buys
    # fewer shares while the OFS leg is a fixed share count, so the two totals
    # differ and one cannot stand in for the other.
    if total_shares_cap is None:
        emit.null("total_offer_shares_at_cap", "total_offer_size_row_has_no_cap_share_count",
                  page_for(ti2))
    else:
        # A share cell counts as a part of the sum only when its own row proves it.
        fresh_at_cap = shares_cap if check_shares_amount(shares_cap, cap, in_mn(amt_cap))[0] else None
        offered_at_cap = ofs_shares_cap if amount_fixed else offered_shares
        if fresh_at_cap is None or offered_at_cap is None:
            # A part of the sum is unreadable: the total row still proves itself at the cap price.
            # Held tighter than a sum of parts, and what is left after a proven offer for sale
            # must also be the fresh issue: a misread middle digit moves a count by little.
            cap_check = check_shares_amount(total_shares_cap, cap, in_mn(total_amount_cap), tol=0.0005)
            if cap_check[0] and offered_at_cap and amt_cap:
                cap_check = check_shares_amount(total_shares_cap - offered_at_cap, cap, in_mn(amt_cap),
                                                tol=0.0005)
        else:
            cap_check = check_sum_equals([fresh_at_cap, offered_at_cap], total_shares_cap,
                                         "fresh + OFS shares at cap", tol=1.0)
        emit.put("total_offer_shares_at_cap", total_shares_cap, page_for(ti2),
                 "total_offer_size_reconciles", cap_check)
    emit.put("shares_monotonic", shares_floor is not None and shares_cap is not None,
             page_for(fi), "more_shares_at_floor_than_cap",
             check_monotonic_shares(shares_floor, shares_cap))
    _put_market_cap(emit, lines, mi, page_for(mi), _find_unit(page_texts)[0], floor, cap, shares_floor, shares_cap)
    emit.put("issue_structure", "FRESH_ONLY" if ofs_amount == 0 else "FRESH_AND_OFS", page_for(oi),
             "issue_structure_from_ofs_row", (ofs_amount is not None, "ofs=%s" % ofs_amount))

    # ---- A9/A10: P/E and weighted average RoNW -----------------------------
    pi = _find(lines, re.compile(r"PRICE TO EARNINGS RATIO IS NOT ASCERTAINABLE", re.I))
    if pi >= 0:
        emit.null("pe_at_floor", "not_ascertainable_loss", page_for(pi))
        emit.null("pe_at_cap", "not_ascertainable_loss", page_for(pi))
    ri = _find(lines, re.compile(r"WEIGHTED AVERAGE RETURN ON NET WORTH", re.I))
    # E-ronw-old-reader-pro-forma: the advert's return table is refused under a pro forma heading, as kpi_table's is.
    tails = kpi_table.page_tails(page_texts)

    def pro_forma(idx):
        page = page_for(idx)
        first = page_of.index(page)
        return kpi_table._pro_forma(lines[first:idx + 1], idx - first, tails.get(page - 1, ()))

    ronw = None
    if ri >= 0 and not pro_forma(ri):
        # OCR splits the last decimal off ("46.1 7 %"): rejoined only where the percent sign closes it.
        m = re.search(r"IS\s*(\(?)\s*(\d+(?:\.\d+)?)\s*%?\s*\)?",
                      re.sub(r"(\d\.\d)\s(\d)(?=\s*\)?\s*%)", r"\1\2", lines[ri]), re.I)
        if m:
            ronw = -float(m.group(2)) if m.group(1) else float(m.group(2))
    emit.put("weighted_average_ronw", ronw, page_for(ri), "ronw_within_plausible_range",
             judge(ronw is not None, ronw is not None and -1000 <= ronw <= 1000, "%s" % ronw))

    # ---- A12/A13/A14: regulation, allocation, designated exchange ----------
    gi = _find(lines, re.compile(r"BOOK BUILDING PROCESS IN ACCORDANCE WITH REGULATION", re.I))
    reg = None
    if gi >= 0:
        m = re.search(r"REGULATION\s+(\d+\(\d+\))", lines[gi], re.I)
        reg = m.group(1) if m else None
    emit.put("book_building_regulation", reg, page_for(gi), "regulation_cited",
             (reg is not None, "%s" % reg))
    # Under Regulation 6(2) the QIB portion is "NOT LESS THAN 75%"; under 6(1) it
    # is "NOT MORE THAN 50%" with NII/Retail as "NOT LESS THAN". Accept either
    # direction for every category, and read across the 3 lines the ad wraps the
    # bullet list over.
    ai = _find(lines, re.compile(r"QIB PORTION\s*:", re.I))
    qib = nii = retail = None
    if ai >= 0:
        block = " ".join(lines[ai:ai + 3])
        bound = r"\s*:\s*NOT\s+(?:MORE|LESS)\s+THAN\s*([\d.]+)\s*%"
        m = re.search(r"QIB PORTION" + bound, block, re.I)
        n = re.search(r"NON-?\s?INSTITUTIONAL PORTION" + bound, block, re.I)
        r = re.search(r"(?:RETAIL(?:\s+INDIVIDUAL)?|INDIVIDUAL\s+INVESTORS?)\s+PORTION" + bound, block, re.I)
        qib = float(m.group(1)) if m else None
        nii = float(n.group(1)) if n else None
        retail = float(r.group(1)) if r else None
    alloc = check_allocation(qib, nii, retail)
    emit.put("qib_pct", qib, page_for(ai), "allocation_sums_and_qib_floor", alloc)
    emit.put("nii_pct", nii, page_for(ai), "allocation_sums_and_qib_floor", alloc)
    emit.put("retail_pct", retail, page_for(ai), "allocation_sums_and_qib_floor", alloc)
    di = _find(lines, re.compile(r"SHALL BE THE DESIGNATED STOCK EXCHANGE", re.I))
    dex = None
    if di >= 0:
        m = re.search(r"\b(NSE|BSE)\b\s+SHALL BE THE DESIGNATED", lines[di], re.I)
        dex = m.group(1).upper() if m else None
    emit.put("designated_stock_exchange", dex, page_for(di), "designated_exchange_known",
             (dex in ("NSE", "BSE"), "%s" % dex))

    # ---- A: the issue price is not fixed until the Prospectus (E3) ---------
    ip = _find(lines, re.compile(r"AT A PRICE OF", re.I))
    if ip >= 0 and TBD.search(lines[ip]):
        emit.null("issue_price", "not_priced_yet", page_for(ip))

    # ---- B: the indicative timetable ---------------------------------------
    # Every label is printed in several shapes across issuers ("BID/OFFER OPENS
    # ON" vs "Bid/Issue opens on", "Anchor Investor bidding date" vs "ANCHOR
    # INVESTOR BID/ OFFER PERIOD OPENS AND CLOSES ON", "Credit of the Equity
    # Shares to depository accounts" vs "...to dematerialised accounts").
    labels = {
        "anchor_bid_date": re.compile(
            r"Anchor Investor bidding date|Anchor Investor Bid\s*/?\s*Offer Period", re.I),
        "open_date": re.compile(r"Bid\s*/\s?(?:Issue|Offer)\s+opens on", re.I),
        "close_date": re.compile(r"Bid\s*/\s?(?:Issue|Offer)\s+closes on", re.I),
        "basis_of_allotment_date": re.compile(r"Finalisation of Basis of Allotment", re.I),
        "refund_date": re.compile(r"Initiation of refunds", re.I),
        "credit_date": re.compile(
            r"Credit of (?:the )?Equity Shares to (?:demateriali|depository)", re.I),
        "listing_date": re.compile(r"Commencement of trading of the Equity Shares", re.I),
    }
    tt = _find(lines, re.compile(r"indicative timetable", re.I))
    dates, date_pages, repaired = {}, {}, set()
    for name, rx in labels.items():
        idx = _find(lines, rx, max(tt, 0))
        if idx < 0:
            idx = _find(lines, rx)  # some ads print the headline dates above the table
        if idx < 0:
            continue
        # The newspaper's two-column layout splits "On or about" from its date, and
        # the intervening line belongs to the OTHER column — so look ahead up to two
        # lines, stopping at the next event label so a date is never stolen from it.
        iso, was_repaired = None, False
        for look in range(idx, min(idx + 3, len(lines))):
            if look > idx and any(r.search(lines[look]) for n, r in labels.items() if n != name):
                break
            iso, was_repaired = _iso_ocr(lines[look])
            if iso:
                break
        if iso:
            dates[name] = iso
            date_pages[name] = page_for(idx)
            if was_repaired:
                repaired.add(name)
    tl = check_timeline(dates)
    # A date that only parsed because of the OCR-noise repair and then breaks the
    # anchor < open < close ordering is a bad REPAIR, not a bad document: drop it
    # (with its own reason) and re-check the rest, rather than nulling the whole
    # timetable on it.
    dropped = set()
    if not tl[0]:
        for name in sorted(repaired):
            trial = {k: v for k, v in dates.items() if k != name}
            if check_timeline(trial)[0]:
                dropped.add(name)
                dates = trial
                tl = check_timeline(dates)
                break
    for name in labels:
        if name in dropped:
            emit.null(name, "date_order_after_ocr_repair", date_pages.get(name))
        else:
            emit.put(name, dates.get(name), date_pages.get(name), "timeline_ordering", tl)

    ui = _find(lines, re.compile(r"UPI mandate end time", re.I))
    upi = None
    if ui >= 0:
        m = re.search(r"(\d{1,2})[.:](\d{2})\s*(a\.?m|p\.?m)", lines[ui], re.I)
        if m:
            hh = int(m.group(1))
            if m.group(3).lower().startswith("p") and hh != 12:
                hh += 12
            upi = "%02d:%02d" % (hh, int(m.group(2)))
    emit.put("upi_cutoff_time", upi, page_for(ui), "upi_cutoff_parsed", (upi is not None, "%s" % upi))

    # ---- B9: RHP filing date (cover) ---------------------------------------
    # Read the date that FOLLOWS "dated" — the sentence often carries an earlier,
    # unrelated date (incorporation, conversion) that a whole-line scan would take.
    dated_rx = re.compile(r"red herring prospectus\s+dated\s*:?\s*", re.I)
    fi2 = _find(lines, dated_rx)
    rhp_date = None
    if fi2 >= 0:
        m = dated_rx.search(lines[fi2])
        rhp_date = _iso(lines[fi2][m.end():])
    emit.put("rhp_filing_date", rhp_date, page_for(fi2), "rhp_filed_before_open",
             check_date_before(rhp_date, dates.get("open_date"), "RHP filing before bid open"))

    # ---- C: fiscal years + the reprinted financial rows --------------------
    fiscal_years = []
    hy = _find(lines, re.compile(r"^\s*20\d{2}\s+20\d{2}\s+20\d{2}\s*$"))
    if hy < 0:
        # KPI-table header form: "Particulars Fiscal 2026 Fiscal 2025 Fiscal 2024".
        hy = _find(lines, re.compile(r"Fiscal\s+20\d{2}\s+Fiscal\s+20\d{2}\s+Fiscal\s+20\d{2}", re.I))
    if hy >= 0:
        seen = []
        for y in re.findall(r"20\d{2}", lines[hy]):
            if int(y) not in seen:
                seen.append(int(y))
        fiscal_years = seen
    # MAJOR-1 (C7): the unit must be read EXPLICITLY, never defaulted — search the
    # whole ad (it is a single/few-page cover document) for an "in <unit>" line.
    unit, unit_page = _find_unit(page_texts)

    def series_row(rx, count, start=0, whole=False):
        """First line matching `rx` that actually CARRIES the year columns.

        The old version took the first textual match and gave up when it had too
        few numbers — so a prose mention ("negative cash flows from operating
        activities:") shadowed the sentence three lines later that holds the
        three yearly figures.
        """
        if not fiscal_years:
            return None, None
        idx = _find(lines, rx, start)
        while idx >= 0:
            vals = money_values(lines[idx])
            if len(vals) >= count and _row_holds_amounts(lines[idx]) and not (whole and _broken_amounts(lines[idx])):
                tail = vals[-count:]
                return {str(fiscal_years[n]): tail[n] for n in range(count)}, page_for(idx)
            idx = _find(lines, rx, idx + 1)
        return None, None

    YEAR_TOKEN = re.compile(r"\b(?:Fiscal|FY|March\s+31,)\s*20\d{2}", re.I)

    def prose_series(rx, count, span=3):
        """Read a year series out of a SENTENCE rather than a table row.

        The advertisement states some figures only in prose ("Net cash (used in) /
        generated from operating activities for Fiscal 2026, Fiscal 2025 and
        Fiscal 2024 were `(147.30) million, `(98.64) million and `48.45 million"),
        and the newspaper's two-column layout wraps that sentence over several
        lines with the neighbouring column spliced in. Join the following lines,
        drop the period tokens, and take the leading `count` figures.
        """
        if not fiscal_years:
            return None, None
        idx = _find(lines, rx)
        while idx >= 0:
            joined = YEAR_TOKEN.sub(" ", " ".join(lines[idx:idx + span]))
            # Only figures printed WITH the currency mark are data; the list
            # numbering of the risk factors ("9.", "18.") is not.
            vals = [money_values(m.group(1))[0]
                    for m in CURRENCY_AMOUNT.finditer(joined)
                    if money_values(m.group(1))]
            if len(vals) >= count:
                head = vals[:count]
                return {str(fiscal_years[n]): head[n] for n in range(count)}, page_for(idx)
            idx = _find(lines, rx, idx + 1)
        return None, None

    def optional_series(name, rx, count, reason):
        """A row many ads simply do not print: null WITH a reason, not a failed
        arithmetic check (a document that never carried the row is not a defect)."""
        series, page = series_row(rx, count)
        if series is None:
            emit.null(name, reason)
            return None
        emit.put_c_money(unit, name, series, page, "%s_year_series" % name,
                         check_fy_series(series, fiscal_years))
        return series

    ncols = len(fiscal_years) or 3
    pat, pat_page = series_row(
        re.compile(r"Profit/\(Loss\) after tax|Profit after tax\s*\(PAT\)", re.I), ncols)
    # The newspaper's two-column layout can split the phrase "operating
    # activities" across lines, so the sentence that CARRIES the figures reads
    # "activities for Fiscal 2026, ... were `(147.30) million, ...".
    ocf_rx = re.compile(r"operating activities|activities for Fiscal\s+20\d{2}", re.I)
    ocf, ocf_page = series_row(ocf_rx, ncols, whole=True)
    if ocf is None or not check_fy_series(ocf, fiscal_years)[0]:
        ocf, ocf_page = prose_series(ocf_rx, ncols)

    emit.put("fiscal_years", fiscal_years, page_for(hy), "fiscal_years_consecutive",
             check_fy_series({str(y): 0 for y in fiscal_years}, fiscal_years))
    emit.put("unit", unit, unit_page, "unit_not_stated",
             (unit is not None, "%s" % unit if unit else "no explicit unit line found"))
    emit.put_c_money(unit, "pat_by_fy", pat, pat_page, "pat_year_series",
                      check_fy_series(pat or {}, fiscal_years))
    optional_series("dscr_by_fy", re.compile(r"Debt service coverage ratio", re.I), ncols,
                    "row_not_in_document")
    optional_series("rent_by_fy", re.compile(r"Rent expenses", re.I), ncols,
                    "row_not_in_document")
    revenue = optional_series(
        "revenue_by_fy", re.compile(r"Revenue from operations\s*\(", re.I), ncols,
        "row_not_in_document")
    ebitda = optional_series(
        "ebitda_by_fy", re.compile(r"\bEBITDA\s*(?:\([ivx]+\))?\s*\(", re.I), ncols,
        "row_not_in_document")
    ocf_check = check_fy_series(ocf or {}, fiscal_years)
    if ocf_check[0]:
        ocf_check = check_cash_flow_scale(ocf, revenue, pat)
    emit.put_c_money(unit, "op_cash_flow_by_fy", ocf, ocf_page, "op_cash_flow_year_series",
                      ocf_check)
    # Plausibility, on the ad's own reprinted rows (W-33): the same named checks
    # the RHP path runs, so an absurd-but-well-formed series is nulled here too.
    fin_metrics = {k: {int(y): v for y, v in (series or {}).items()}
                   for k, series in (("revenue", revenue), ("profit", pat), ("ebitda", ebitda))
                   if series}
    plaus = {
        "pat_not_above_revenue": check_pat_not_above_revenue(fin_metrics),
        "ebitda_at_least_pat": check_ebitda_at_least_pat(fin_metrics),
        "yoy_ratio_within_bounds": check_yoy_ratio_within_bounds(fin_metrics),
    }
    for cname, (passed, detail, offenders) in plaus.items():
        emit.put("financial_plausibility_%s" % cname, bool(passed) or None, None, cname,
                 (passed, detail))
        if not passed:
            for key in offenders:
                field = {"revenue": "revenue_by_fy", "profit": "pat_by_fy",
                         "ebitda": "ebitda_by_fy"}[key]
                emit.put(field, None, None, cname, (False, detail))

    # EPS: "March 31, 2026 (41.98) (41.98) 3" — basic, diluted, weight, per year.
    # "March 31, 2026 (41.98) (41.98) 3" / "Fiscal 2026 12.78 12.78 3". The cells
    # are matched positionally FROM THE START of the line: a newspaper's two-column
    # merge appends the neighbouring column's prose (and its digits) to the same
    # line, so the old "the line has exactly four numbers" rule dropped every EPS
    # row that happened to sit beside a footnote.
    NUM = r"\(?-?[\d,]*\.?\d+\)?"
    EPS_ROW = re.compile(
        r"^\s*(?:March\s+31,\s*|Fiscal\s+)(20\d{2})\s+(%s)\s+(%s)\s+(\d+)(?!\S)" % (NUM, NUM))
    eps_basic, eps_diluted, eps_weight, eps_page = {}, {}, {}, None
    for idx, ln in enumerate(lines):
        m = EPS_ROW.match(ln)
        if not m or m.group(1) in eps_basic:
            continue
        cells = money_values(" ".join(m.group(2, 3, 4)))
        if len(cells) == 3:
            eps_basic[m.group(1)], eps_diluted[m.group(1)], eps_weight[m.group(1)] = cells
            eps_page = page_for(idx)
    emit.put_c_money(unit, "eps_basic_by_fy", eps_basic or None, eps_page, "eps_year_series",
                      check_fy_series(eps_basic, fiscal_years))
    emit.put_c_money(unit, "eps_diluted_by_fy", eps_diluted or None, eps_page, "eps_year_series",
                      check_fy_series(eps_diluted, fiscal_years))
    emit.put_c_money(unit, "eps_sign_matches_pat", bool(eps_basic and pat), eps_page,
                      "eps_sign_matches_pat", check_sign_consistency(eps_basic, pat or {}))
    # Weighted average EPS: recomputable from the year series and the printed
    # weights — the check that would have caught a mis-read EPS column.
    wi_eps = _find(lines, re.compile(r"^\s*Weighted Average\s+[\d.]+", re.I))
    weighted_eps = None
    if wi_eps >= 0:
        vals = money_values(lines[wi_eps])
        weighted_eps = vals[0] if vals else None
    if weighted_eps is None:
        emit.null("eps_weighted_average", "weighted_average_eps_row_not_in_document")
    else:
        emit.put("eps_weighted_average", weighted_eps, page_for(wi_eps),
                 "weighted_eps_matches_year_series",
                 check_weighted_average(eps_basic, eps_weight, weighted_eps, "weighted EPS"))

    # RoNW year series: "Fiscal 2026 56.45% 3".
    ronw_series, ronw_weight, ronw_page, pro_forma_rows = {}, {}, None, False
    for idx, ln in enumerate(lines):
        m = re.match(r"\s*Fiscal\s+(20\d{2})\s+([\d.]+)\s*%\s+(\d+)(?!\S)", ln)
        if m and pro_forma(idx):
            pro_forma_rows = True
        elif m and m.group(1) not in ronw_series:
            ronw_series[m.group(1)] = float(m.group(2))
            ronw_weight[m.group(1)] = float(m.group(3))
            ronw_page = page_for(idx)
    if not ronw_series:
        emit.null("ronw_by_fy", "ronw_year_table_is_pro_forma" if pro_forma_rows
                  else "ronw_year_table_not_in_document")
    else:
        emit.put("ronw_by_fy", ronw_series, ronw_page, "weighted_ronw_matches_year_series",
                 check_weighted_average(ronw_series, ronw_weight, ronw, "weighted RoNW"))

    # P/E at each end of the band, recomputed from price / diluted EPS.
    pe_floor = pe_cap = None
    pei = _find_row(lines, re.compile(r"^\s*Based on diluted EPS", re.I), 3)
    if pei >= 0:
        # "Based on diluted EPS for Fiscal 2026 13.15 13.85" — the year token
        # leads, the two P/E cells trail.
        vals = money_values(lines[pei])
        if len(vals) >= 3:
            pe_floor, pe_cap = vals[1], vals[2]
    eps_latest = None
    if eps_diluted and fiscal_years:
        eps_latest = eps_diluted.get(str(max(fiscal_years)))
    pe_check = None
    if pe_floor is not None:
        pe_check = _combine(
            check_ratio_equals(floor, eps_latest, pe_floor, "P/E at floor"),
            check_ratio_equals(cap, eps_latest, pe_cap, "P/E at cap"),
        )
    said_floor, said_cap, si = _advert_pe(lines, floor, cap)
    proven_table = bool(pe_check and pe_check[0])
    if said_cap is not None and proven_table and (said_floor, said_cap) != (pe_floor, pe_cap):
        # Both are proven and they differ: one was misread, and neither is kept.
        emit.null("pe_at_floor", "pe_sentence_table_disagree", page_for(si))
        emit.null("pe_at_cap", "pe_sentence_table_disagree", page_for(si))
    elif said_cap is not None and not proven_table:
        # An unproven table row can be an older year's, so the headline sentence is read instead.
        detail = (True, "%s / %s == %s / %s, diluted EPS" % (said_cap, said_floor, cap, floor))
        emit.put("pe_at_floor", said_floor, page_for(si), "pe_ratio_matches_price_band", detail)
        emit.put("pe_at_cap", said_cap, page_for(si), "pe_ratio_matches_price_band", detail)
    elif pe_floor is None:
        if not emit.fields.get("pe_at_floor"):
            emit.null("pe_at_floor", "pe_sentence_not_proven" if si >= 0 else "pe_table_not_in_document")
            emit.null("pe_at_cap", "pe_sentence_not_proven" if si >= 0 else "pe_table_not_in_document")
    else:
        emit.put("pe_at_floor", pe_floor, page_for(pei), "pe_equals_price_over_diluted_eps", pe_check)
        emit.put("pe_at_cap", pe_cap, page_for(pei), "pe_equals_price_over_diluted_eps", pe_check)

    bi = _find(lines, re.compile(r"Restated Consolidated Financial Information", re.I))
    bs = _find(lines, re.compile(r"Restated Financial Information", re.I))
    basis = "restated_consolidated" if bi >= 0 else ("restated_standalone" if bs >= 0 else None)
    if basis is None:
        emit.null("financial_basis", "financial_basis_not_stated")
    else:
        emit.put("financial_basis", basis, page_for(bi if bi >= 0 else bs),
                 "financial_basis_stated", (True, basis))

    # ---- D: promoter and cost of acquisition -------------------------------
    # "OUR PROMOTER: X" and "OUR PROMOTERS: A, B AND C" — the plural form was
    # silently unmatched, which then broke every promoter-row lookup downstream.
    prom, prom_names = None, []
    pn = next((i for i, ln in enumerate(lines) if promoter_statement_tail(ln) is not None), -1)
    if pn >= 0:
        statement = _advert_statement(lines, pn)
        prom_names = (None if statement is None
                      else _split_promoter_statement(statement, promoter_evidence(page_texts)))
        prom = prom_names[0] if prom_names else None
    list_unclear = prom_names is None or any(_STOP_INSIDE_NAME_RX.search(name) for name in prom_names)
    if list_unclear and (prom_names is None or _STOP_INSIDE_NAME_RX.search(prom)):
        emit.null("promoter_name", PROMOTERS_AND_JOIN_UNCLEAR, page_for(pn))
        emit.null("promoter_names", PROMOTERS_AND_JOIN_UNCLEAR, page_for(pn))
    elif list_unclear:
        # The first name is whole; only the list after it is in doubt.
        emit.put("promoter_name", prom, page_for(pn), "promoter_name_present", (bool(prom), "%s" % prom))
        emit.null("promoter_names", PROMOTERS_AND_JOIN_UNCLEAR, page_for(pn))
    else:
        emit.put("promoter_name", prom, page_for(pn), "promoter_name_present", (bool(prom), "%s" % prom))
        emit.put("promoter_names", prom_names or None, page_for(pn), "promoter_names_present",
                 (bool(prom_names), "%s" % prom_names))

    # Promoter selling shareholders: name, shares offered and WACA per share. The
    # share counts must add up to the offer for sale — a real arithmetic tie
    # between two different tables of the same advertisement.
    pss, pss_page = [], None
    for idx, ln in enumerate(lines):
        if not re.search(r"Promoter Selling Shareholder", ln, re.I):
            continue
        name = re.split(r"Promoter Selling Shareholder", ln, flags=re.I)[0].strip()
        if not re.match(r"^[A-Za-z][A-Za-z .'\-]{2,59}$", name):
            continue
        vals = money_values(ln)
        big = [v for v in vals if v >= 1000]
        if not big:
            continue
        pss.append({"name": name.title(), "shares_offered": max(big), "waca": vals[-1]})
        pss_page = page_for(idx)
    if not pss:
        emit.null("promoter_selling_shareholders", "no_promoter_selling_shareholder_table")
    else:
        emit.put("promoter_selling_shareholders", pss, pss_page,
                 "selling_shareholder_shares_sum_equals_ofs",
                 check_sum_equals([r["shares_offered"] for r in pss], ofs_shares,
                                  "promoter selling shareholders vs offer for sale", tol=1.0))

    shares_held = pre_pct = post_pct_cap = None
    sh_page = None
    if prom:
        si = _find(lines, re.compile(
            r"^\s*1\.\s+" + re.escape(prom) + r"[\^*#\u00b0]*\s+[\d,]", re.I))
        if si >= 0:
            vals = money_values(lines[si])
            if len(vals) >= 7:
                shares_held, pre_pct = vals[1], vals[2]
                post_pct_cap = vals[6]
            sh_page = page_for(si)
    table = post_issue_holding.advert_table(page_texts)
    if table is not None:
        fresh = tuple(shares if (emit.fields.get(name) or {}).get("value") else None for shares, name in
                      ((shares_floor, "shares_at_floor"), (shares_cap, "shares_at_cap")))
        _emit_advert_table_holding(emit, table, floor, cap, fresh)
    else:
        # A scan splits "28,61,460" into "28 1 .6 1 .460" (Travelstack showed "28 shares held"): then every
        # column of the row is shifted, so none of them is kept.
        split_count = shares_held if shares_held is not None and shares_held < MIN_PROMOTER_SHARES else None
        # The row read is the first promoter's alone. It is the promoters' holding only when the table's own
        # total of the promoters says the same three figures (Oswal showed one promoter's 26.42 for 52.83).
        unreason = None
        if shares_held is not None and len(prom_names or []) > 1:
            unreason = "more_than_one_promoter_named"
        elif shares_held is not None and not post_issue_holding.advert_total_matches(
                page_texts, shares_held, pre_pct, post_pct_cap):
            unreason = "no_promoter_total_row_says_the_same"
        if unreason is not None:
            for field, value in (("promoter_shares_held", shares_held), ("promoter_holding_pre_pct", pre_pct),
                                 ("promoter_holding_post_pct_at_cap", post_pct_cap)):
                emit.refuse(field, value, sh_page, "one_row_is_not_the_promoters_holding", unreason)
        if split_count is not None:
            shares_held = pre_pct = post_pct_cap = None
            emit.refuse("promoter_shares_held", split_count, sh_page, "promoter_shares_plausible",
                        "promoter_shares_below_%d" % MIN_PROMOTER_SHARES)
        elif unreason is None and shares_held is not None:
            # No group total was read, so this count may leave out holders the page's percentage includes.
            emit.refuse("promoter_shares_held", shares_held, sh_page, "holders_do_not_match_the_percentage",
                        "advert_prints_the_promoters_count_only")
        elif unreason is None:
            emit.put("promoter_shares_held", shares_held, sh_page, "promoter_shares_positive",
                     judge(shares_held is not None, shares_held is not None and shares_held > 0,
                           "%s" % shares_held))
        sold_by_prom = next((r["shares_offered"] for r in pss
                             if prom and r["name"].lower() == prom.lower()), 0.0)
        dil = check_holding_dilution(pre_pct, post_pct_cap, shares_held, shares_cap,
                                     sold_shares=sold_by_prom)
        if unreason is None:
            emit.put("promoter_holding_pre_pct", pre_pct, sh_page, "fresh_issue_dilutes_promoter", dil)
            emit.put("promoter_holding_post_pct_at_cap", post_pct_cap, sh_page,
                     "fresh_issue_dilutes_promoter", dil)

    waca = None
    wi = -1
    if prom:
        surname = prom.split()[-1]
        wi = _find(lines, re.compile(r"^\s*" + re.escape(surname) + r"\s+[\d,]{6,}\s+[\d.]+", re.I))
        if wi >= 0:
            vals = money_values(lines[wi])
            if len(vals) >= 2:
                waca = vals[1]
    if waca is None and pss:
        # The cost-of-acquisition column of the selling-shareholder table carries
        # the same figure when the standalone WACA table is not printed.
        waca = next((r["waca"] for r in pss if prom and r["name"].lower() == prom.lower()), None)
        wi = -1 if waca is None else wi
    emit.put("promoter_waca", waca, page_for(wi) if wi >= 0 else pss_page,
             "promoter_waca_positive",
             judge(waca is not None, waca is not None and waca > 0, "%s" % waca))
    # #1420 round 2: a stated absence is read from the field's OWN cell. The
    # promoter row is "<surname> <shares> <WACA> <last-one-year cell>"; a Nil in
    # any other cell is not a statement about waca_last_1y.
    if wi >= 0 and _promoter_row_says_bonus_nil(lines[wi], surname):
        emit.null("waca_last_1y", "bonus_nil", page_for(wi))

    # "Last three years <WACA> <cap multiple> <lowest> - <highest>": each field
    # takes its own column. Deepa prints "0.00(1) (2) Not Applicable Nil(3) -
    # 80.00(1)", a WACA of 0.00 and a multiple that does not apply; only the cell
    # that itself reads Not Applicable is a stated absence.
    na_3y = "not_applicable_no_qualifying_transaction"
    t3 = _find(lines, re.compile(r"^\s*Last three years\b", re.I))
    cells_3y = []
    if t3 >= 0:
        cells_3y = _waca_row_cells(re.sub(r"^\s*Last three years\b", "", lines[t3], flags=re.I))
    waca_cell = cells_3y[0] if cells_3y else None
    mult_cell = cells_3y[1] if len(cells_3y) > 1 else None
    waca_3y = waca_cell[1] if waca_cell and waca_cell[0] == "NUM" else None
    mult_3y = mult_cell[1] if mult_cell and mult_cell[0] == "NUM" else None
    wc = check_waca_multiple(cap, waca_3y, mult_3y)
    if waca_cell and waca_cell[0] == "NA":
        emit.null("waca_last_3y", na_3y, page_for(t3))
    elif waca_3y is not None and mult_cell and mult_cell[0] == "NA":
        emit.put("waca_last_3y", waca_3y, page_for(t3), "waca_non_negative",
                 judge(True, waca_3y >= 0, "%s (multiple not applicable)" % waca_3y))
    else:
        emit.put("waca_last_3y", waca_3y, page_for(t3), "cap_over_waca_equals_printed_multiple", wc)
    if mult_cell and mult_cell[0] == "NA":
        emit.null("cap_multiple_last_3y", na_3y, page_for(t3))
    else:
        emit.put("cap_multiple_last_3y", mult_3y, page_for(t3),
                 "cap_over_waca_equals_printed_multiple", wc)

    # "- Based on secondary transactions 70.20 2.39 times 2.52 times": the WACA
    # and BOTH printed multiples, each recomputable from the price band.
    sec = _find(lines, re.compile(r"Based on secondary transactions\s+[\d.]+", re.I))
    if sec < 0:
        emit.null("waca_secondary_transactions", "secondary_transaction_waca_row_not_in_document")
        emit.null("floor_multiple_of_waca_secondary", "secondary_transaction_waca_row_not_in_document")
        emit.null("cap_multiple_of_waca_secondary", "secondary_transaction_waca_row_not_in_document")
    else:
        vals = money_values(lines[sec])
        w_sec = f_mult = c_mult = None
        if len(vals) >= 3:
            w_sec, f_mult, c_mult = vals[-3:]
        sec_check = _combine(
            check_ratio_equals(floor, w_sec, f_mult, "floor / secondary WACA"),
            check_ratio_equals(cap, w_sec, c_mult, "cap / secondary WACA"),
        )
        emit.put("waca_secondary_transactions", w_sec, page_for(sec),
                 "price_over_secondary_waca_equals_printed_multiple", sec_check)
        emit.put("floor_multiple_of_waca_secondary", f_mult, page_for(sec),
                 "price_over_secondary_waca_equals_printed_multiple", sec_check)
        emit.put("cap_multiple_of_waca_secondary", c_mult, page_for(sec),
                 "price_over_secondary_waca_equals_printed_multiple", sec_check)

    pp = _find(lines, re.compile(r"has not undertaken (?:a |any )?pre-?IPO placement", re.I))
    emit.put("pre_ipo_placement", False if pp >= 0 else None, page_for(pp),
             "pre_ipo_placement_stated", (pp >= 0, "explicitly stated as none"))

    # ---- E: intermediaries + BRLM track record -----------------------------
    ei = _find(lines, re.compile(r"SEBI Registration Number", re.I))
    regs = re.findall(r"\b(IN[MR]\d{9})\b", lines[ei]) if ei >= 0 else []
    brlm_regs = [r for r in regs if r.startswith("INM")]
    registrar_reg = next((r for r in regs if r.startswith("INR")), None)
    emit.put("brlm_sebi_regs", brlm_regs or None, page_for(ei), "brlm_reg_numbers_found",
             (len(brlm_regs) >= 1, "%s" % brlm_regs))
    emit.put("registrar_sebi_reg", registrar_reg, page_for(ei), "registrar_reg_number_found",
             (registrar_reg is not None, "%s" % registrar_reg))

    tr_rows, tr_check, at_line, total_issues, closed_below, sole = read_track_record(lines)
    tr_page = page_for(at_line)
    emit.put("brlm_track_record", tr_rows or None, tr_page, "brlm_rows_reconcile_with_total", tr_check)
    trec = check_track_record(total_issues, closed_below)
    emit.put("brlm_issues_3y_total", total_issues, tr_page, "closed_below_le_total", trec)
    emit.put("brlm_closed_below_total", closed_below, tr_page, "closed_below_le_total", trec)
    emit.put("brlm_sole_manager_sentence", True if sole else None, tr_page,
             "brlm_sentence_names_one_manager", (True, "sole" if sole else "not stated"))
    combined = None if sole or not trec[0] else read_combined(lines, at_line, total_issues, closed_below)
    emit.put("brlm_combined_record", combined, tr_page, "brlm_sentence_names_several_managers",
             (True, "period read" if combined else "no combined figure"))

    # Listed-peer comparison table. A peer row is a company name followed by the
    # full 10-column accounting-ratio set; the issuer's own row is excluded by the
    # same rule (its price-dependent cells are still "[.]").
    peers, peers_page = [], None
    for idx, ln in enumerate(lines):
        m = re.match(r"^\s*(.{3,60}?(?:Limited|Ltd\.?))\s+(\d.*)$", ln)
        if not m:
            continue
        vals = money_values(m.group(2))
        if len(vals) < 10:
            continue
        face, price, revenue_ops, mcap, pb, pe, eps_b, eps_d, ronw_pct, nav = vals[:10]
        peers.append({"name": m.group(1).strip(), "face_value": face, "closing_price": price,
                      "revenue_from_operations": revenue_ops, "market_cap": mcap,
                      "pb": pb, "pe": pe, "eps_basic": eps_b, "eps_diluted": eps_d,
                      "ronw_pct": ronw_pct, "nav": nav})
        peers_page = page_for(idx)
    peer_avg = None
    pa = _find(lines, re.compile(r"^\s*Average\s+[\d.]+\s*$", re.I))
    if pa >= 0:
        vals = money_values(lines[pa])
        peer_avg = vals[-1] if vals else None
    peer_check = check_mean_equals([r["pe"] for r in peers], peer_avg,
                                   "industry peer group P/E")
    if not peers:
        emit.null("peer_companies", "peer_comparison_table_not_in_document")
        emit.null("industry_peer_pe_average", "peer_comparison_table_not_in_document")
    else:
        emit.put("peer_companies", peers, peers_page,
                 "peer_pe_average_matches_printed", peer_check)
        emit.put("industry_peer_pe_average", peer_avg, page_for(pa),
                 "peer_pe_average_matches_printed", peer_check)

    gk = _find(lines, re.compile(r"Contact person\s*:", re.I))
    co = None
    if gk >= 0:
        m = re.search(r"Contact person\s*:\s*([A-Za-z .'\-]+?)\s*,", lines[gk], re.I)
        co = m.group(1).strip() if m else None
    emit.put("compliance_officer", co, page_for(gk), "compliance_officer_present",
             (bool(co), "%s" % co))

    # W-88 E4: the same cover line that names the compliance officer prints the
    # company's telephone and e-mail. They are read off THAT line only -- the
    # advertisement repeats "Telephone:" and "E-mail:" for every BRLM and for
    # the registrar, so a document-wide search would file a bank's switchboard
    # as the issuer's grievance contact.
    co_phone = co_email = None
    if gk >= 0:
        pm = re.search(r"Telephone\s*:\s*([+0-9][0-9 ()+\-]{6,30})", lines[gk], re.I)
        if pm:
            co_phone = " ".join(pm.group(1).split()).strip(" -")
        em = re.search(r"E-?mail\s*:\s*([^\s;,]+@[^\s;,]+)", lines[gk], re.I)
        if em:
            co_email = em.group(1).rstrip(".;,")
    if co_phone is None:
        emit.null("compliance_officer_phone", "no_telephone_on_the_contact_person_line",
                  page_for(gk))
    else:
        emit.put("compliance_officer_phone", co_phone, page_for(gk),
                 "phone_fits_column_and_has_enough_digits",
                 (len(co_phone) <= 50 and sum(c.isdigit() for c in co_phone) >= 8,
                  co_phone))
    if co_email is None:
        emit.null("compliance_officer_email", "no_email_on_the_contact_person_line",
                  page_for(gk))
    else:
        emit.put("compliance_officer_email", co_email, page_for(gk),
                 "email_fits_column_and_is_addressable",
                 (len(co_email) <= 255 and co_email.count("@") == 1, co_email))

    cin = None
    cidx = _find(lines[:_ADVERT_HEAD_LINES], _ADVERT_CIN_RX)
    if cidx >= 0:
        cin = re.sub(r"\s", "", _ADVERT_CIN_RX.search(lines[cidx]).group(1))
    emit.put("cin", cin, page_for(cidx), "cin_matches_mca_pattern", check_cin(cin))

    # ---- F1 / F3 -----------------------------------------------------------
    # The one-paragraph business description sits between the offer tables and the
    # "THE OFFER IS BEING MADE THROUGH THE BOOK BUILDING PROCESS" line. Issuers
    # open it with "WE ARE A ..." or "Our Company <verb> ...".
    bd_start = _find(lines, re.compile(
        r"^\s*(?:WE ARE A\b|Our Company (?:is|processes|manufactures|operates|provides|"
        r"designs|develops|owns|distributes)\b)", re.I))
    desc = None
    if bd_start >= 0:
        buf = []
        for ln in lines[bd_start:bd_start + 8]:
            if re.match(r"^\s*THE (?:ISSUE|OFFER) IS BEING MADE", ln, re.I):
                break
            buf.append(ln.strip())
        desc = offer_text_facts._without_print_noise(" ".join(buf).strip())
    spliced = False
    if desc:
        desc, spliced = _cut_column_splice(desc)
    if desc and _RISK_TEXT_RX.search(desc):
        # A two-column advert can run the risk factors into the business paragraph.
        emit.null("business_description", "description_is_risk_text", page_for(bd_start))
    elif spliced and (not desc or len(desc) < 60):
        emit.null("business_description", "description_column_splice", page_for(bd_start))
    else:
        emit.put("business_description", desc, page_for(bd_start), "description_within_length",
                 check_text_length(desc, 1200))

    # Objects of the offer — many price band advertisements do not reprint them.
    obj_idx = _find(lines, re.compile(r"^\s*OBJECTS OF THE (?:OFFER|ISSUE)\b", re.I))
    if obj_idx < 0:
        emit.null("objects_of_offer", "objects_section_not_in_document")
    else:
        objs = []
        for ln in lines[obj_idx + 1:obj_idx + 12]:
            t = ln.strip()
            if not t or re.match(r"^[A-Z ]{12,}$", t):
                break
            objs.append(t)
        emit.put("objects_of_offer", objs or None, page_for(obj_idx), "objects_listed",
                 (bool(objs), "%s entries" % len(objs)))

    # W-32: concentration KPIs are read GENERICALLY from the risk-factor /
    # justification sentences ("<subject> ... representing X%, Y% and Z% of ..."),
    # not as issuer-specific named fields. Each entry keeps the sentence's own
    # subject as its label plus one percentage per fiscal year.
    kpis, kpi_page = concentration_kpis(all_lines, fiscal_years)
    if not kpis:
        emit.null("concentration_kpis", "no_concentration_sentence_found")
    else:
        bad = [k for k in kpis if not (0 < k["value_pct"] <= 100)]
        emit.put("concentration_kpis", kpis, kpi_page, "concentration_percentages_in_range",
                 (not bad, "%s entries" % len(kpis) if not bad else "out of range: %s" % bad))

    # ---- E5/F5 (W-74): syndicate members + litigation notices --------------
    members, syn_idx = syndicate_members(lines)
    if not members:
        emit.null("syndicate_members", "section_not_found")
    else:
        overlong = [m["name"] for m in members if len(m["name"]) > 255]
        emit.put("syndicate_members", members, page_for(syn_idx),
                 "syndicate_member_names_storable",
                 (not overlong, "%s members" % len(members) if not overlong
                  else "names over 255 chars: %s" % overlong))

    banks, bank_idx = issue_banks(lines)
    if not banks:
        emit.null("issue_banks", "bank_line_found_no_storable_name" if bank_idx is not None
                  else "no_sponsor_escrow_or_public_issue_bank_line")
    else:
        overlong = [b["name"] for b in banks if len(b["name"]) > 255]
        dropped = ["%s:%s" % d for d in issue_banks.dropped]
        detail = ("%s banks" % len(banks) if not overlong else "names over 255 chars: %s" % overlong)
        if dropped:
            detail += "; dropped: %s" % dropped
        emit.put("issue_banks", banks, page_for(bank_idx), "issue_bank_names_storable",
                 (not overlong, detail))

    # ---- B8 (W-88): per-investor-class bid submission windows -------------
    windows, win_idx = bid_windows(lines)
    if not windows:
        emit.null("bid_windows", "submission_of_bids_heading_not_found")
    else:
        bad = [w["activity"] for w in windows if len(w["activity"]) > BID_ACTIVITY_MAX]
        emit.put("bid_windows", windows, page_for(win_idx), "bid_window_rows_bounded",
                 (not bad, "%s rows" % len(windows) if not bad
                  else "activities over %d chars: %s" % (BID_ACTIVITY_MAX, bad)))

    # ---- D7 (W-88): promoter-group transactions since the DRHP ------------
    pg_txns, pg_idx = promoter_group_transactions(lines)
    if pg_txns is None:
        emit.null("promoter_group_transactions_since_drhp", "statement_not_found")
    else:
        emit.put("promoter_group_transactions_since_drhp", pg_txns, page_for(pg_idx),
                 "promoter_group_transactions_stated",
                 (True, "%s disclosed transactions" % len(pg_txns)))

    notices, lit_idx = litigation_notices(lines)
    if not notices:
        emit.null("litigation_notices", "section_not_found")
    else:
        overlong = [n["summary"] for n in notices
                    if len(n["summary"]) > LITIGATION_SUMMARY_MAX]
        emit.put("litigation_notices", notices, page_for(lit_idx),
                 "litigation_summaries_bounded",
                 (not overlong, "%s notices" % len(notices) if not overlong
                  else "summaries over %d chars: %s" % (LITIGATION_SUMMARY_MAX, overlong)))

    return {"unit": unit, "fiscal_years": fiscal_years}


CONCENTRATION_TRIGGER = re.compile(
    r"\b(?:representing|accounted for|contributed|contributing|comprising|constituting)\b", re.I)
# A concentration sentence is ABOUT a concentration; the trigger word alone also
# appears in unrelated prose that happens to sit beside a percentage column.
CONCENTRATION_SUBJECT = re.compile(
    r"\b(?:top\s+\d+\s+\w+|concentrat\w*|significant portion|"
    r"(?:southern|northern|eastern|western|south|north|east|west)\s+india|"
    r"geograph\w*|single (?:customer|supplier|brand)|largest\s+\w+)\b", re.I)
PCT = re.compile(r"(\d{1,3}(?:\.\d{1,2})?)\s*%")
# The sentence's SUBJECT is what the percentages are about — take the words that
# immediately precede the first predicate verb.
_PREDICATE = re.compile(
    r"\b(amounted|accounted|contributed|contributing|represent\w*|stood|was|were|is|are|had)\b",
    re.I)
_LEAD_NOISE = re.compile(r"^(?:our|we|the|its|their|a|an|of|for|and|in|to)$", re.I)


def _kpi_label(prefix):
    """Slug of the sentence subject that the percentages describe."""
    verb = _PREDICATE.search(prefix)
    subject = prefix[:verb.start()] if verb else prefix
    words = [w for w in re.findall(r"[A-Za-z0-9]+", subject)
             if not re.fullmatch(r"(?:19|20)\d{2}", w)][-6:]
    while words and (_LEAD_NOISE.match(words[0]) or words[0].isdigit()):
        words.pop(0)
    if len(words) < 2 or any(len(w) >= 3 and w.isdigit() for w in words):
        return None
    return "_".join(w.lower() for w in words)


def concentration_kpis(all_lines, fiscal_years):
    """Generic replacement for the three Purple-Style-Labs-specific fields (W-32).

    Scans concentration sentences in the risk-factor / justification prose for a
    run of percentages and returns [{label, value_pct, fiscal_year}]. Lines are
    read pairwise because the newspaper layout wraps a sentence across two lines,
    and a repeated percentage tuple is emitted once (the same fact is restated in
    the "Justification for Basis for the Offer Price" section).
    """
    out, page, seen_label, seen_values = [], None, set(), set()
    texts = [ln for _i, ln in all_lines]
    for idx in range(len(texts)):
        # Three lines: the newspaper wraps a long concentration sentence over up
        # to three physical lines of its column.
        joined = " ".join(texts[idx:idx + 3])
        for sentence in re.split(r"(?<=[.])\s+(?=[A-Z0-9])", joined):
            trig = CONCENTRATION_TRIGGER.search(sentence)
            if not trig or not CONCENTRATION_SUBJECT.search(sentence):
                continue
            pcts = [float(m.group(1)) for m in PCT.finditer(sentence[trig.start():])]
            label = _kpi_label(sentence[:trig.start()])
            if not pcts or not label or label in seen_label:
                continue
            years = [int(y) for y in re.findall(r"Fiscal\s+(20\d{2})", sentence)]
            years = sorted(set(years), reverse=True) or sorted(fiscal_years, reverse=True)
            pcts = pcts[:len(years)] if years else pcts
            key = tuple(pcts)
            if not pcts or key in seen_values:
                continue
            seen_label.add(label)
            seen_values.add(key)
            for n, value in enumerate(pcts):
                out.append({"label": label, "value_pct": value,
                            "fiscal_year": years[n] if n < len(years) else None})
            if page is None:
                page = all_lines[idx][0]
    return out, page


# --------------------------------------------------------------------------- #
# RHP / PROSPECTUS / DRHP extraction (group C from the restated P&L, F2 count)
# --------------------------------------------------------------------------- #
def extract_objects_of_offer(page_texts):
    """E5 (item 40): the utilisation table as (items, page); ([], None) unless a table was read.
    The full answer (stated none / unreadable / not found, the F4 verdict) is
    objects_of_offer.read_objects_of_offer."""
    ans = objects_of_offer.read_objects_of_offer(page_texts)
    if ans["state"] != "TABLE":
        return [], None
    return ans["items"], ans["page"]


_RF_HEAD_RX = re.compile(r"^\s*(?:(?:SECTION\s*[-–—:]?\s*[IVXL]+\s*[-–—:]?\s*)RISK FACTORS?|RISK FACTORS)\s*$", re.I)
_SECTION_RX = re.compile(r"^\s*SECTION\s*[-–—:]?\s*[IVXL]+\b", re.I)
_RF_ITEM_RX = re.compile(r"^(\d{1,3})\.\s+(.+)$")
# A risk-factor category banner ("INTERNAL RISKS", "RISKS RELATING TO OUR
# BUSINESS") sits between two risk factors; it is neither's body.
_RF_BANNER_RX = re.compile(r"^[A-Z0-9][A-Z0-9 ,&'’()/-]*\bRISKS?\b[A-Z0-9 ,&'’()/-]*$")


# A numbered table row is not a risk factor. Only shapes a sentence cannot open with count, because
# dropping a real factor ends the 1..N sequence and loses every factor after it: two amount cells or two
# dates side by side (a range such as "1,200.50 - 1,300.00 million" is text), a serial number then a
# date ("35 September 16, 2026"), or a grouped figure then a name with no verb ("3,500 Anushree Prabhu").
_RF_AMOUNT = r"(?:\(?\d[\d,]*\.\d+\)?|\d{1,3}(?:,\d{2,3})+)"
_RF_MONTH = (r"(?:January|February|March|April|May|June|July|August|September|October|November|December)")
_RF_DATE = r"(?:\d{1,2}[./-]\d{1,2}[./-]\d{4}|" + _RF_MONTH + r"\s+\d{1,2},\s*\d{4})"
_RF_RANGE_RX = re.compile(_RF_AMOUNT + r"\s*[-–—]\s*" + _RF_AMOUNT + r"(?=\s+[a-z])")
_RF_TABLE_ROW_RX = re.compile(
    r"(?:^|\s)(?:" + _RF_AMOUNT + r"\s+(?:" + _RF_AMOUNT + r"|[-–—])|[-–—]\s+[-–—])(?=\s|$)|"
    + _RF_DATE + r"\s+" + _RF_DATE + r"|^\d{1,4}\s+" + _RF_MONTH + r"\s+\d{1,2},", re.I)
_RF_FIGURE_THEN_NAME_RX = re.compile(r"^" + _RF_AMOUNT + r"\s+[A-Z]")
_RF_VERB_RX = re.compile(r"\b(?:is|are|was|were|be|been|has|have|had|may|might|could|can|will|would|shall|should)\b", re.I)


def _rf_is_table_row(text):
    if _RF_TABLE_ROW_RX.search(_RF_RANGE_RX.sub("range", text)):
        return True
    return bool(_RF_FIGURE_THEN_NAME_RX.match(text)) and not _RF_VERB_RX.search(text)


def _rf_real_candidates(cands):
    """#502/#503: pick which numbered lines are the chapter's own risk factors.

    `cands` is the ordered list of every "<n>. text" line in the chapter. The
    chapter numbers its risk factors 1..N once; a table or list INSIDE a risk
    factor restarts at "1." (a properties table, a top-ten-customers table, a
    list of regulator notices) and then runs 2, 3, ... — so its row "2." sits
    exactly where the next risk factor "2." is awaited. Strict sequence alone
    took those rows as risk factors (prasol: 8 notice rows and 10 property
    rows; hy-tech: the customer rows) and published their cells as headings.

    So a restart at "1." opens a NESTED run. A line whose number both
    continues the chapter and continues the open nested run is ambiguous; it
    belongs to the nested run when the same number appears again later as an
    ORPHAN (its previous numbered line is not n-1) — that later line is the
    risk factor printed after the table ended. Accepting a risk factor closes
    any nested run, because a list never outlives the risk factor holding it."""
    real, expected, nested = [], 1, None
    for i, (_pos, n) in enumerate(cands):
        if n == expected:
            if nested == n and any(
                cands[j][1] == n and cands[j - 1][1] != n - 1 for j in range(i + 1, len(cands))
            ):
                nested += 1
                continue
            real.append(i)
            expected += 1
            nested = None
        elif n == 1:
            nested = 2
        elif nested is not None and n == nested:
            nested += 1
    return real


def _rf_split_heading(joined, limit):
    sentence = next((m for m in re.finditer(r"[.?!](?=\s|$)", joined)
                     if not _RF_ABBREVIATION_RX.search(joined[:m.end()])), None)
    if sentence:
        # A found first sentence is used verbatim — W-80: never truncate it,
        # even past `limit`, so a short heading is never mangled by a cap
        # meant for the no-sentence fallback below.
        heading = joined[:sentence.end()]
    elif len(joined) <= limit:
        heading = joined
    else:
        # No sentence-ending punctuation within reach: cut at the last word
        # boundary before `limit` chars (never mid-word, never mid-number —
        # both are single unbroken tokens with no internal whitespace) and
        # mark the cut with an ellipsis so a truncated heading is visibly
        # partial rather than looking like a complete, un-terminated one.
        cut = joined[:limit].rstrip()
        last_space = cut.rfind(" ")
        if last_space > 0:
            cut = cut[:last_space]
        return cut.rstrip() + "…", joined[len(cut):].strip()
    return heading.strip(), joined[len(heading):].strip()


# The banner that opens the factors themselves. Some chapters print numbered "materiality" notes before it.
_RF_INTERNAL_RX = re.compile(r"^\s*INTERNAL\s+RISKS?(?:\s+FACTORS?)?\s*:?\s*$", re.I)
_RF_MAX_NOTES = 5
# The chapter's own heading carries its section number. A bare "RISK FACTORS" is also printed as a
# subheading inside the offer summary, and the numbered tables under it are not risk factors.
_RF_SECTION_HEAD_RX = re.compile(r"^\s*SECTION\s*[-–—:]?\s*[IVXL]+\s*[-–—:]?\s*RISK FACTORS?\s*$", re.I)
# A full stop after one of these does not end the risk factor's first sentence.
_RF_ABBREVIATION_RX = re.compile(
    r"(?:\b(?:Mr|Mrs|Ms|Dr|Shri|Smt|No|i\.e|e\.g|M/s|viz|Lt|Pte)|\bU\.\s?S|\bU\.\s?K|\bU\.\s?A\.\s?E|\b[A-Z])\.$")


def _rf_drop_preamble(lines, start):
    """Drop what precedes the first "INTERNAL RISK FACTORS" banner when the numbering restarts
    at 1 after it and only a short note list came before: otherwise the notes are stored as risk
    factors 1..3 and the real 1..3 are swallowed."""
    if start is None:
        return lines
    numbers = lambda part: [int(m.group(1)) for m in map(_RF_ITEM_RX.match, part) if m]
    before, after = numbers(lines[:start]), numbers(lines[start:])
    if before and max(before) <= _RF_MAX_NOTES and after[:1] == [1]:
        return lines[start:]
    return lines


def extract_risk_factors(page_texts, limit=480):
    """E8: the numbered risk factors of the RISK FACTORS chapter, each with its
    heading AND its body (spec fields 146/147/159: `heading`, `body`).

    The chapter heading is matched in ANY of its printed forms ("SECTION II -
    RISK FACTORS" as well as a bare "RISK FACTORS"); a line carrying dot
    leaders is the table of contents, not the chapter. Which numbered lines are
    risk factors is decided by `_rf_real_candidates` (chapter sequence, with
    tables/lists inside a risk factor recognised by their restart at "1.").
    heading = the risk factor's first sentence; body = the rest of its text up
    to the next risk factor (page numbers and category banners dropped). One
    row per NUMBER: `_rf_real_candidates` accepts each number once, so a
    reprinted factor (same number again) is never a second row, while two
    genuine factors that share a first sentence (different numbers) are both
    kept with their own bodies. The heading text is never a dedupe key."""
    lines, first_page, in_section, internal_at = [], None, False, None

    def is_chapter_page(found):
        # A contents page lists other sections beside this one.
        return (any(_RF_SECTION_HEAD_RX.match(ln) for ln in found)
                and not any(_SECTION_RX.match(ln) and not _RF_HEAD_RX.match(ln) for ln in found))

    numbered = any(is_chapter_page([ln.strip() for ln in (t or "").split("\n") if "...." not in ln])
                   for _, t in page_texts)
    for idx, text in page_texts:
        raw = [ln.strip() for ln in (text or "").split("\n")]
        headings = [ln for ln in raw if "...." not in ln]
        if not in_section:
            if is_chapter_page(headings) if numbered else any(_RF_HEAD_RX.match(ln) for ln in headings):
                in_section = True
                first_page = idx
            else:
                continue
        elif any(_SECTION_RX.match(ln) and not _RF_HEAD_RX.match(ln) for ln in headings):
            break
        for ln in raw:
            if internal_at is None and _RF_INTERNAL_RX.match(ln):
                internal_at = len(lines)
            if not ln or re.match(r"^\d{1,4}$", ln) or _RF_INTERNAL_RX.match(ln) or _RF_HEAD_RX.match(ln) or _RF_BANNER_RX.match(ln):
                continue
            lines.append(ln)
    lines = _rf_drop_preamble(lines, internal_at)
    cands = []
    for pos, ln in enumerate(lines):
        m = _RF_ITEM_RX.match(ln)
        if m and not _rf_is_table_row(m.group(2)):
            cands.append((pos, int(m.group(1))))
    real = [cands[i] for i in _rf_real_candidates(cands)]
    out = []
    for k, (pos, n) in enumerate(real):
        end = real[k + 1][0] if k + 1 < len(real) else len(lines)
        first = _RF_ITEM_RX.match(lines[pos]).group(2)
        joined = re.sub(r"\s+", " ", " ".join([first] + lines[pos + 1:end])).strip()
        heading, body = _rf_split_heading(joined, limit)
        out.append({"n": n, "heading": heading, "body": body or None})
    return out, first_page


# --------------------------------------------------------------------------- #
# W-147: the OFFERING HEADLINE off an RHP / PROSPECTUS / DRHP COVER
# --------------------------------------------------------------------------- #
# The price band advertisement is the only document `extract_price_band_ad`
# reads, and it is the only emitter of the offering headline (issue size, price,
# face value, lot size, fresh vs OFS legs). Mainboard issues almost always
# publish one; SME issues (107 BSE SME + 60 NSE Emerge live on prod) frequently
# do NOT — so for those the headline could never come from a filing at all.
#
# Every SEBI ICDR cover carries the same block: the "DETAILS OF THE ISSUE" table
# and, one or two pages later, the all-caps offer sentence ("INITIAL PUBLIC
# OFFER OF UP TO <n> EQUITY SHARES OF FACE VALUE Rs 10 EACH ... AT A PRICE OF
# Rs <p> PER EQUITY SHARE ... AGGREGATING TO Rs <a> LAKHS"). That sentence is
# the source read here.
#
# UNITS (the W-109 trap): the cover states its own unit ("Lakhs") next to each
# amount, while `filing-persister.ts` multiplies every money field by the
# DOCUMENT-level unit (`extraction.unit`, from `_find_unit` over every page —
# typically the financial statements' unit). Emitting the cover's lakh figure
# raw would be multiplied as if it were millions or crores. So every amount here
# is converted from ITS OWN printed unit into the document unit with exact
# integer factors, and is emitted as null when either unit is unknown.

_COVER_PAGES = 3
# A prospectus whose selling-shareholder tables overflow the cover states the offer on page 4 or later.
_OFFER_SENTENCE_PAGES = 6
_CV_CCY = r"(?:rs\.?|inr|rupees?)?"

FIXED_PRICE_RX = re.compile(r"fixed\s+price\s+(?:issue|offer|process)", re.I)
BOOK_BUILT_RX = re.compile(r"book[\s-]*(?:built|building)\s+(?:issue|offer|process)", re.I)
COVER_FACE_VALUE_RX = re.compile(
    r"FACE\s+VALUE\s+(?:OF\s+)?" + _CV_CCY + r"\s*([\d,]+(?:\.\d+)?)", re.I)
# Some offer sentences omit the words "face value": "... EQUITY SHARES OF 10 EACH" (Paptech).
COVER_SHARES_EACH_RX = re.compile(
    r"EQUITY\s+SHARES\s+OF\s+" + _CV_CCY + r"\s*([\d,]+(?:\.\d+)?)\s*(?:/\s*-)?\s*EACH\b", re.I)
COVER_PRICE_RX = re.compile(
    r"AT\s+(?:A|AN)\s+(?:(?:ISSUE|OFFER)\s+)?PRICE\s+OF\s+" + _CV_CCY +
    r"\s*([\d,]+(?:\.\d+)?)\s*/?\s*-?\s*PER\s+EQUITY\s+SHARE", re.I)
COVER_BAND_RX = re.compile(
    r"PRICE\s+BAND\s*(?:OF|:)?\s*" + _CV_CCY + r"\s*([\d,]+(?:\.\d+)?)\s*(?:TO|[-–])\s*"
    + _CV_CCY + r"\s*([\d,]+(?:\.\d+)?)\s*(?:/?\s*-?\s*)?PER\s+EQUITY\s+SHARE", re.I)
COVER_OFFER_SHARES_RX = re.compile(
    r"(?:INITIAL\s+PUBLIC\s+(?:OFFER(?:ING)?|ISSUE)|PUBLIC\s+(?:OFFER(?:ING)?|ISSUE)"
    # A footnote mark may sit against "EQUITY" with no space ("60,02,400 *EQUITY", Eco Fuel).
    r"|THE\s+ISSUE|THE\s+OFFER)\s+(?:OF\s+(?:UP\s*TO\s+)?|UP\s*TO\s+)([\d,]+)(?:\s*[\^&*#@~$]+\s*|\s+)EQUITY\s+SHARES",
    re.I)
COVER_AGGREGATING_RX = re.compile(
    r"AGGREGAT(?:ING|E|ES)\s+(?:UP\s*TO|UPTO|TO)?\s*" + _CV_CCY +
    # W-147 round 2 / MINOR-1: covers print the unit half a dozen ways —
    # "Lakh(s)", "Lac(s)", "Crore(s)", "Cr"/"Cr.", "Million(s)", "Mn". All six
    # spellings convert identically; recognising only three silently dropped the
    # aggregate on the rest.
    r"\s*([\d,]+(?:\.\d+)?)\s*/?\s*-?\s*"
    r"(LAKHS?|LACS?|CRORES?|CRS?\.?|MILLIONS?|MN\.?)(?![A-Z])", re.I)
COVER_LOT_RX = re.compile(
    r"MINIMUM\s+(?:BID\s+)?LOT(?:\s+SIZE)?\s+(?:IS|OF|WILL\s+BE)\s+([\d,]+)\s+EQUITY\s+SHARES",
    re.I)
# A book-built cover prints the share count as "[*]" until the price is set, so there is no offer
# sentence to parse. The face value printed straight after that count is still the company's.
COVER_PLACEHOLDER_FACE_RX = re.compile(
    r"(?:PUBLIC\s+(?:OFFER(?:ING)?|ISSUE)|THE\s+(?:ISSUE|OFFER))\s+OF\s+(?:UP\s*TO\s+)?"
    r"\[[^\]\n]{0,3}\]\s+EQUITY\s+SHARES\s+(?:OF|HAVING)\s+(?:A\s+)?FACE\s+VALUE\s+(?:OF\s+)?"
    + _CV_CCY + r"\s*([\d,]+(?:\.\d+)?)", re.I)
# Everything after these phrases restates a SUBSET of the offer (the market maker
# reservation, the net issue), at its own share count and its own amount. Reading
# past them publishes the market-maker slice as the issue size.
COVER_OFFER_TAIL_RX = re.compile(
    r"\bOF\s+WHICH\b|\bWILL\s+BE\s+RESERVED\b|\bTHE\s+(?:ISSUE|OFFER)\s+LESS\b"
    r"|\bNET\s+(?:ISSUE|OFFER)\b|\bRESERVATION\s+PORTION\b", re.I)
COVER_NO_OFS_RX = re.compile(
    r"ENTIRE\s+(?:ISSUE|OFFER)\s+CONSTITUTES\s+(?:A\s+)?FRESH\s+ISSUE", re.I)
# The second wording for a nil OFS: the cover's offer-for-sale block prints
# "Not Applicable" / "Nil" instead of a sentence (VAHH Chemicals). Only trusted
# together with COVER_OFS_PRESENT_RX below finding no OFS share count anywhere on
# the cover, and with the shares x price == aggregate identity holding — which is
# itself independent evidence that the printed aggregate IS the whole offer.
COVER_OFS_NIL_RX = re.compile(
    r"(?:OFFER|ISSUE)\s+FOR\s+SALE\b.{0,400}?\b(?:NOT\s+APPLICABLE|NIL)\b", re.I | re.S)
COVER_OFS_PRESENT_RX = re.compile(
    r"OFFER\s+FOR\s+SALE\s+(?:OF\s+(?:UP\s*TO\s+)?|UP\s*TO\s+)[\d,]+\s*[\^&*#@~$]*\s+EQUITY\s+SHARES", re.I)

# The offer sentence's own words for what is being offered. A cover whose offer table cannot be resolved
# (a wrapped type cell, an unexpected table title) is still settled by this sentence.
COVER_SENTENCE_OFS_RX = re.compile(r"\bTHROUGH\s+(?:AN\s+)?OFFER\s+FOR\s+SALE\b", re.I)
COVER_SENTENCE_FRESH_RX = re.compile(r"\bFRESH\s+(?:ISSUE|OFFER)\b", re.I)
# A fresh leg named anywhere on the cover: the offer sentence window is cut at "OF WHICH" / "NET OFFER".
COVER_FRESH_LEG_RX = re.compile(r"\bFRESH\s+(?:ISSUE|OFFER)\s+OF\s+(?:UP\s*TO\b|EQUITY\b|\[|\d)", re.I)

_UNIT_RUPEES = {"lakhs": 1e5, "millions": 1e6, "crores": 1e7}
# Sane issue size per segment, in INR crore. An SME issue is bounded by the SEBI
# ICDR Chapter IX post-issue-capital limit; a mainboard issue below Rs 10 crore
# would not clear Rule 19(2)(b).
_SEGMENT_ISSUE_CRORE = {"SME": (1.0, 500.0), "MAINBOARD": (10.0, 50000.0)}
_TYPICAL_FACE_VALUES = (1.0, 2.0, 5.0, 10.0)


def _canon_unit(word):
    w = (word or "").lower().rstrip(".")
    if w.startswith("lakh") or w.startswith("lac"):
        return "lakhs"
    if w.startswith("cror") or w in ("cr", "crs"):
        return "crores"
    if w.startswith("million") or w == "mn":
        return "millions"
    return None


def _convert_amount(value, from_unit, to_unit):
    """Exact integer-factor conversion between published units, or None when
    either unit is unknown — never a default."""
    if value is None or from_unit not in _UNIT_RUPEES or to_unit not in _UNIT_RUPEES:
        return None
    return value * _UNIT_RUPEES[from_unit] / _UNIT_RUPEES[to_unit]


def _fresh_issue_from_body(page_texts, emit, doc_type, doc_unit):
    """A final document whose cover gave no fresh issue amount: take the one its body states twice.
    Never replaces an amount the cover reader gave."""
    if doc_type not in pre_ipo_placement.FINAL_DOC_TYPES or (emit.fields.get("fresh_issue_amount") or {}).get("value") is not None:
        return
    found = fresh_issue_amount.read(page_texts)
    if "value" not in found:
        return
    value = _convert_amount(found["value"], _canon_unit(found["unit"]), doc_unit)
    if value is not None:
        emit.put("fresh_issue_amount", value, found["page"], "fresh_issue_stated_in_definitions_and_offer",
                 (True, "every statement of the amount in the document is the same"))


def check_cover_arithmetic(shares, price, amount, amount_unit, tol=0.05):
    """shares x price must reproduce the printed aggregate within +/-5% (W-147
    §3). This is the ONE identity that REJECTS a cover value: the three figures
    are printed side by side in the same sentence, so if they do not multiply
    out at least one was misread and there is no way to tell which."""
    if None in (shares, price, amount) or amount_unit not in _UNIT_RUPEES or amount == 0:
        return missed("not checkable (shares, price, amount or unit missing)", passed=None)
    computed = shares * price
    printed = amount * _UNIT_RUPEES[amount_unit]
    drift = abs(computed - printed) / abs(printed)
    if drift > tol:
        return refused("%s x %s = %.2f vs printed %.2f (%.2f%%)" % (
            shares, price, computed, printed, drift * 100))
    return True, "%.2f ~= %.2f (%.2f%%)" % (computed, printed, drift * 100)


def check_cover_issue_size(amount, amount_unit, segment):
    """Issue size inside the segment's sane band, in INR crore (W-147 §3). WARN
    level: an out-of-band size is still published, with the range in the detail —
    only the arithmetic identity rejects."""
    if amount is None or amount_unit not in _UNIT_RUPEES:
        return missed("issue size or unit missing")
    crore = amount * _UNIT_RUPEES[amount_unit] / 1e7
    lo, hi = _SEGMENT_ISSUE_CRORE.get(segment, _SEGMENT_ISSUE_CRORE["MAINBOARD"])
    if not lo <= crore <= hi:
        return True, "WARN: %.2f crore outside the %s range %s-%s crore" % (
            crore, segment, lo, hi)
    return True, "%.2f crore within the %s range %s-%s crore" % (crore, segment, lo, hi)


def check_cover_price(price):
    if price is None:
        return missed("price not printed on the cover")
    if not 1 <= price <= 100000:
        return refused("price %s outside 1-100000 rupees" % price)
    return True, "%s" % price


def check_cover_lot(lot):
    if lot is None:
        return missed("lot size not printed on the cover")
    if not 1 <= lot <= 100000:
        return refused("lot size %s outside 1-100000 shares" % lot)
    return True, "%s" % lot


def check_cover_face_value(face):
    if face is None:
        return missed("face value not printed on the cover")
    if face <= 0:
        return refused("face value %s not positive" % face)
    if face not in _TYPICAL_FACE_VALUES:
        return True, "WARN: %s is not one of %s" % (face, list(_TYPICAL_FACE_VALUES))
    return True, "%s" % face


def check_cover_share_count(shares):
    if shares is None:
        return missed("share count not printed on the cover")
    if not 1000 <= shares <= 1e10:
        return refused("share count %s outside 1e3-1e10" % shares)
    return True, "%s" % shares


def _cover_lines(page_texts, max_pages=_COVER_PAGES):
    """(joined blob, per-line list, page index per line) for the cover pages,
    rupee glyphs stripped so the currency token in every pattern is optional."""
    lines, pages = [], []
    for idx, text in page_texts[:max_pages]:
        for ln in re.sub(r"[`₹’]", " ", text or "").split("\n"):
            lines.append(_normalize_numbers(ln))
            pages.append(idx)
    return " \n".join(lines), lines, pages


def _cover_face_value(blob, sentence):
    """Face value from the offer sentence, else from one whose share count is a placeholder."""
    if sentence:
        m = COVER_FACE_VALUE_RX.search(sentence) or COVER_SHARES_EACH_RX.search(sentence)
    else:
        m = COVER_PLACEHOLDER_FACE_RX.search(blob)
    return _num(m.group(1)) if m else None


def _offer_sentence(blob):
    """The offer sentence's HEAD — from the offer-share count up to the first
    phrase that starts restating a subset of the offer. (text, None) or
    (None, reason)."""
    m = COVER_OFFER_SHARES_RX.search(blob)
    if not m:
        return None, "no 'issue/offer of N equity shares' sentence on the cover"
    window = blob[m.start():m.start() + 2000]
    tail = COVER_OFFER_TAIL_RX.search(window, m.end() - m.start())
    return (window[:tail.start()] if tail else window), None


_HEADLINE_MONEY_FIELDS = ("fresh_issue_amount", "ofs_amount", "ofs_amount_at_cap",
                          "total_offer_amount_at_cap")

# F-244: the draft's "DETAILS OF THE OFFER/ISSUE" table (SEBI ICDR cover format: Type |
# Fresh | OFS | Total | Eligibility). pdfplumber interleaves its columns, so the reader
# keys on what survives the interleave: the TYPE cell on the first DATA row after the
# ELIGIBILITY header (a wrapped header line such as "FRESH ISSUE OFFER FOR SIZE" is not a
# data row), the "up to N" share-count cells, and a NIL / "Not applicable" cell on that row.
DRHP_TABLE_START_RX = re.compile(r"DETAILS\s+OF\s+(?:THE\s+)?(?:OFFER|ISSUE)\b", re.I)
DRHP_TABLE_END_RX = re.compile(
    r"OFFER\s+FOR\s+SALE\s+BY|SELLING\s+SHAREHOLDERS|RISKS\s+IN\s+RELATION", re.I)
DRHP_TYPE_RX = re.compile(
    r"^\s*(FRESH\s+ISSUE\s+AND\b|FRESH\s+ISSUE\b|OFFER\s+FOR\s+SALE\b)", re.I)
# A data row carries a cell value after its type words; a wrapped header line carries none.
DRHP_DATA_CELL_RX = re.compile(r"\bUP\s*TO\b|\bNIL\b|\bNOT\b|\d{1,3}(?:,\d{2,3})+", re.I)
# The fresh cell as the first thing after the type words: "N.A.", "NA", a dash or 0.
_DRHP_NIL_FIRST_CELL_RX = re.compile(r"^\s*(?:N\.\s?A\.?|NA|0|-|\u2013|\u2014)(?=\s)", re.I)
_DRHP_WRAPPED_TYPE_RX = re.compile(r"^\s*FRESH(?:\s+ISSUE)?(?:\s+AND(?:\s+OFFER(?:\s+FOR)?)?)?\s*$", re.I)
DRHP_SLOT_RX = re.compile(r"\bUP\s*TO\b", re.I)
_DRHP_COUNT_AT_RX = re.compile(
    r"\s*(\d{1,3}(?:,\d{2,3})+|\d{4,})(?![\d,])(\.\d+)?"
    r"(\s*(?:LAKHS?|CRORES?|MILLIONS?|BILLIONS?|RS\b))?", re.I)
_DRHP_PLACEHOLDER_AT_RX = re.compile(r"\s*\[[^\]\n]{0,3}\]")
DRHP_PLACEHOLDER_COUNT_RX = re.compile(r"\bUP\s*TO\s+\[\S{0,3}\]\s+EQUITY", re.I)
DRHP_BY_SHARES_HEADER_RX = re.compile(r"\(\s*BY\s+NUMBER\s+OF\s+SHARES\s*\)", re.I)
DRHP_NIL_CELL_RX = re.compile(r"\bNIL\b|\bNOT\s+APPLICABLE\b", re.I)
_DRHP_SHARE_FIELDS = ("shares_at_floor", "shares_at_cap", "ofs_shares",
                      "total_offer_shares_at_cap", "issue_structure")
_DRHP_CELL_WORDS = {"money": "a rupee amount", "placeholder": "a [*] placeholder",
                    "blank": "no figure after 'up to' on the row"}


def _drhp_cell_at(text, pos):
    """What the cell starting at `pos` holds: ("count", n); ("money", None) for a rupee
    figure (decimals, or a lakh/crore/million unit); ("placeholder", None); ("blank", None)."""
    m = _DRHP_COUNT_AT_RX.match(text, pos)
    if m:
        if m.group(2) or m.group(3):
            return "money", None
        return "count", _num(m.group(1))
    if _DRHP_PLACEHOLDER_AT_RX.match(text, pos):
        return "placeholder", None
    return "blank", None


def _drhp_offer_row(blob):
    """(kind, row, None) for the table's first data row, or (None, None, why)."""
    start = DRHP_TABLE_START_RX.search(blob)
    if not start:
        return None, None, "no 'details of the offer' table on the cover"
    end = DRHP_TABLE_END_RX.search(blob, start.end())
    region = blob[start.end():end.start() if end else start.end() + 3000]
    lines = region.split("\n")
    head = next((k for k, l in enumerate(lines) if re.search(r"ELIGIBILITY|ELIGIBLITY", l, re.I)), -1)
    if head < 0:
        return None, None, "offer table header (eligibility column) not found"
    for k in range(head + 1, len(lines)):
        m = DRHP_TYPE_RX.match(lines[k])
        if not m or not DRHP_DATA_CELL_RX.search(lines[k], m.end()):
            continue
        nxt = lines[k + 1] if k + 1 < len(lines) else ""
        word = re.sub(r"\s+", " ", m.group(1).upper())
        # The type cell itself can wrap: "Fresh Issue" / "and Offer for" / "Sale" (Lenskart). When the
        # first line carries no value, the data row is the "Offer for Sale ..." one below it, and the
        # "Fresh Issue [and]" line above belongs to the same cell: it is never an offer for sale alone.
        # A nil printed on the data row itself settles it: that row is an offer for sale alone.
        printed_nil = _row_prints_nil(dict(line=lines[k], after=lines[k][m.end():], next=nxt))
        wrapped = word.startswith("OFFER") and not printed_nil and any(_DRHP_WRAPPED_TYPE_RX.match(l) for l in lines[head + 1:k])
        if wrapped or word.startswith("FRESH ISSUE AND") or (word == "FRESH ISSUE"
                                                             and re.match(r"\s*AND\b", nxt, re.I)):
            kind = "FRESH_AND_OFS"
        else:
            kind = "FRESH_ONLY" if word.startswith("FRESH") else "OFS_ONLY"
        return kind, dict(line=lines[k], after=lines[k][m.end():], next=nxt,
                          header="\n".join(lines[:k]), region=region), None
    return None, None, "offer table has no data row with a type cell"


def _drhp_mixed_counts(row):
    """Fresh + OFS row: its three "up to" cells in the prescribed column order fresh | OFS |
    total. ({field: (value, None) or (None, why)}, None), or (None, why) for a row that
    cannot be split."""
    header = row["header"].upper()
    if not ("FRESH" in header and re.search(r"OFFER\s+FOR|FOR\s+SALE|\bOFS\b", header) and "TOTAL" in header):
        return None, "mixed offer table header does not name fresh / OFS / total columns"
    slots = [_drhp_cell_at(row["line"], m.end()) for m in DRHP_SLOT_RX.finditer(row["line"])]
    if len(slots) != 3:
        return None, "mixed offer table row has %d 'up to' cells, expected 3" % len(slots)
    (fk, fresh), (ok, ofs), (tk, total) = slots
    if fk == ok == tk == "count" and abs(fresh + ofs - total) > 0.5:
        return None, "fresh %s + OFS %s != total %s on the offer table" % (fresh, ofs, total)
    out = {}
    for name, (k, v), leg in (("shares_at_floor", (fk, fresh), "fresh"),
                              ("shares_at_cap", (fk, fresh), "fresh"),
                              ("ofs_shares", (ok, ofs), "OFS"),
                              ("total_offer_shares_at_cap", (tk, total), "total")):
        out[name] = (v, None) if k == "count" else (
            None, "%s leg not printed as a share count (%s)" % (leg, _DRHP_CELL_WORDS[k]))
    return out, None


def _row_prints_nil(row):
    """The data row's other leg reads nil / not applicable; pdfplumber may split it as "Not" on the
    row and "applicable" opening the next line (NSE)."""
    return bool(DRHP_NIL_CELL_RX.search(row["line"]) or _DRHP_NIL_FIRST_CELL_RX.match(row["after"]) or (
        re.search(r"\bNOT\b", row["line"], re.I) and re.match(r"\s*APPLICABLE\b", row["next"], re.I)))


def _drhp_single_leg_count(row):
    """Fresh-only / OFS-only row: (the one share count, None) or (None, why)."""
    region = row["region"]
    # The other leg's NIL / "Not applicable" cell sits on the data row itself.
    nil = _row_prints_nil(row)
    if DRHP_PLACEHOLDER_COUNT_RX.search(region):
        return None, "share count printed as a placeholder"
    counts = [v for k, v in (_drhp_cell_at(region, m.end()) for m in DRHP_SLOT_RX.finditer(region))
              if k == "count" and v]
    if not counts:
        # A table "by number of shares" prints the count right after the type cell with
        # no "up to" (Panchatv: "Fresh Issue 16,75,200 NIL 1809.22"). Accepted only when
        # the header states that unit: a bare number could be rupees in lakhs.
        k, v = _drhp_cell_at(row["after"], 0)
        if k == "count" and v and DRHP_BY_SHARES_HEADER_RX.search(row["header"]):
            counts = [v]
    if len(set(counts)) != 1:
        return None, ("no 'up to N' share count in the offer table" if not counts
                      else "offer table prints different share counts %s" % sorted(set(counts)))
    if not nil:
        return None, "the other leg is not stated as nil / not applicable"
    return counts[0], None


def _drhp_price_independent(blob, cover_page, emit):
    """Answer states per field: a printed share count is put; a leg the data row states
    as NIL / not applicable is put as 0; anything the table does not settle (no table, a
    header-only table, a placeholder or rupee figure where a count belongs, two different
    counts, a mixed row whose cells do not add up) is null with the reason, never guessed."""
    fixed = bool(FIXED_PRICE_RX.search(blob))
    book = bool(BOOK_BUILT_RX.search(blob))
    price_type = "FIXED_PRICE" if fixed and not book else "BOOK_BUILDING" if book and not fixed else None
    emit.put("issue_price_type", price_type, cover_page, "issue_process_named_on_cover",
             (price_type is not None,
              price_type or ("both 'fixed price' and 'book built' on the cover"
                             if fixed and book else "neither wording on the cover")))

    def null_all(why, names=_DRHP_SHARE_FIELDS):
        for name in names:
            emit.null(name, "DRHP: %s" % why, cover_page)

    kind, row, why = _drhp_offer_row(blob)
    if why is not None:
        return null_all(why)

    if kind == "FRESH_AND_OFS":
        emit.put("issue_structure", kind, cover_page, "offer_type_named_on_cover",
                 (True, "the offer table's type cell reads 'Fresh Issue and Offer for Sale'"))
        cells, why = _drhp_mixed_counts(row)
        if why is not None:
            return null_all(why, _DRHP_SHARE_FIELDS[:-1])
        for name, (v, reason) in cells.items():
            if v is None:
                emit.null(name, "DRHP: %s" % reason, cover_page)
            else:
                emit.put(name, v, cover_page, "cover_share_count_plausible",
                         check_cover_share_count(v))
        return

    shares, why = _drhp_single_leg_count(row)
    if why is not None:
        return null_all(why)
    share_check = check_cover_share_count(shares)
    nil = (True, "the cover's offer table states the other leg as nil / not applicable")
    fresh = shares if kind == "FRESH_ONLY" else 0.0
    emit.put("shares_at_floor", fresh, cover_page, "cover_share_count_plausible",
             share_check if fresh else nil)
    emit.put("shares_at_cap", fresh, cover_page, "cover_share_count_plausible",
             share_check if fresh else nil)
    emit.put("ofs_shares", shares - fresh, cover_page, "cover_share_count_plausible",
             share_check if not fresh else nil)
    emit.put("total_offer_shares_at_cap", shares, cover_page, "cover_share_count_plausible",
             share_check)
    emit.put("issue_structure", kind, cover_page, "offer_type_named_on_cover", nil)


_COVER_SPLIT_FIELDS = ("cover_fresh_shares", "cover_ofs_shares", "cover_market_maker_shares")


def _emit_cover_split(blob, total_shares, states_no_ofs, cover_page, emit):
    """The cover's own fresh / offer for sale share counts, for a split printed before any amount (D75)."""
    split, why = cover_share_split.read_split(blob, total_shares, states_no_ofs)
    if split is None:
        for name in _COVER_SPLIT_FIELDS:
            emit.null(name, why, cover_page)
        return
    proof = (True, "fresh %d + offer for sale %d = total %d" % (split["fresh"], split["ofs"], total_shares))
    for name, leg in zip(_COVER_SPLIT_FIELDS, ("fresh", "ofs", "market_maker")):
        if split[leg] is None:
            emit.null(name, "no single market maker reservation count on the cover", cover_page)
        else:
            emit.put(name, split[leg], cover_page, "cover_fresh_plus_ofs_equals_total_shares", proof)


# A fixed-price SME prospectus prints its lot in "Minimum Application Value, Market Lot and Trading
# Lot", not on the cover (Maharaja Polyfab p.363).
CONTRACT_SIZE_RX = re.compile(r"minimum\s+contract\s+size\s+of\s+([\d,]+)\s+Equity\s+Shares", re.I)
MULTIPLES_RX = re.compile(r"in\s+multiples\s+of\s+([\d,]+)\s+Equity\s+Shares", re.I)


def _market_lot(page_texts):
    """(lot, page) only when every "minimum contract size" agrees and an allotment "multiples of"
    sentence states the same number; else (None, None)."""
    sizes, multiples = {}, set()
    for idx, text in page_texts:
        flat = re.sub(r"\s+", " ", text or "")
        for m in CONTRACT_SIZE_RX.finditer(flat):
            sizes.setdefault(_num(m.group(1)), idx)
        multiples.update(_num(m.group(1)) for m in MULTIPLES_RX.finditer(flat))
    if len(sizes) != 1:
        return None, None
    lot, page = next(iter(sizes.items()))
    return (lot, page) if lot in multiples else (None, None)


def _fixed_price_mixed_legs(blob, shares, price_type, floor, cap, doc_unit, mixed):
    """Both rupee legs of a fixed price fresh + offer for sale cover, in the document's unit, or None."""
    if not (mixed and shares and price_type == "FIXED_PRICE" and cap and floor == cap):
        return None
    split, _why = cover_share_split.read_split(blob, shares, False)
    if split is None or not split["fresh"] or not split["ofs"]:
        return None
    read = cover_share_split.read_fixed_price_amounts(blob, split, cap)
    if read is None:
        return None
    amounts, unit = read
    converted = {leg: _convert_amount(value, _canon_unit(unit), doc_unit) for leg, value in amounts.items()}
    if None in converted.values():
        return None
    return dict(converted, fresh_shares=split["fresh"], ofs_shares=split["ofs"])


def extract_offering_headline(page_texts, emit, segment="MAINBOARD", doc_unit=None,
                               doc_type=None):
    """The SEBI ICDR cover-page offering headline, emitted under the SAME field
    names and units `extract_price_band_ad` uses, plus `issue_price_type` and the
    `headline_source` marker the persister ranks below a price band ad.

    W-171: a DRHP is a DRAFT — it has no price band by law (SEBI ICDR requires
    the band only from the RHP/PROSPECTUS stage). Its cover prints a placeholder
    "[*]" for price, but occasionally an earlier round's stale numbers survive a
    copy-paste, which a naive regex would happily read as a real band (prod:
    Kanohar Electricals DRHP misread as band 72/82 against the RHP's true
    601-632). So a DRHP never runs the price/band/lot cover regexes — every
    price-dependent headline field is nulled, unconditionally, before any of
    those patterns is tried. `face_value` is different: it is the company's par
    value, fixed at registration and legitimately printed on a DRHP cover, so it
    is still read.

    F-244: the rule blanks only what depends on a price. The cover's offer table
    states the issue process and the share counts in shares, which a draft prints
    by law too, so `_drhp_price_independent` reads those (and fails closed on any
    table it cannot resolve). Rupee amounts stay null: on a draft they are "[*]".
    """
    if doc_type == "DRHP":
        skip_reason = "DRHP has no price band by law (face value kept)"
        emit.null("headline_source", skip_reason)
        emit.null("headline_skipped_reason", skip_reason)

        blob, _lines, pages = _cover_lines(page_texts)
        cover_page = pages[0] if pages else None
        sentence, _why = _offer_sentence(blob)
        face = _cover_face_value(blob, sentence)
        emit.put("face_value", face, cover_page, "cover_face_value_plausible",
                 check_cover_face_value(face))

        for name in (("price_band_floor", "price_band_cap", "lot_size")
                     + _HEADLINE_MONEY_FIELDS):
            emit.null(name, skip_reason)
        _drhp_price_independent(blob, cover_page, emit)
        return

    blob, _lines, pages = _cover_lines(page_texts)
    if _offer_sentence(blob)[0] is None:
        blob, _lines, pages = _cover_lines(page_texts, _OFFER_SENTENCE_PAGES)
    cover_page = pages[0] if pages else None

    emit.put("headline_source", "PROSPECTUS_COVER", cover_page, "headline_read_from_cover",
             (True, "cover pages 0-%d" % (_COVER_PAGES - 1)))

    # ---- issue price type: the cover names the process in words -------------
    fixed = bool(FIXED_PRICE_RX.search(blob))
    book = bool(BOOK_BUILT_RX.search(blob))
    if fixed and not book:
        price_type = "FIXED_PRICE"
    elif book and not fixed:
        price_type = "BOOK_BUILDING"
    else:
        price_type = None
    emit.put("issue_price_type", price_type, cover_page, "issue_process_named_on_cover",
             (price_type is not None,
              price_type or ("both 'fixed price' and 'book built' on the cover"
                             if fixed and book else "neither wording on the cover")))

    sentence, why = _offer_sentence(blob)
    if sentence is None:
        face = _cover_face_value(blob, None)
        if face is None:
            emit.null("face_value", why, cover_page)
        else:
            emit.put("face_value", face, cover_page, "cover_face_value_plausible",
                     check_cover_face_value(face))
        for name in (("price_band_floor", "price_band_cap", "lot_size",
                      "shares_at_floor", "shares_at_cap", "ofs_shares",
                      "total_offer_shares_at_cap", "issue_structure")
                     + _HEADLINE_MONEY_FIELDS + _COVER_SPLIT_FIELDS):
            emit.null(name, why, cover_page)
        return

    # ---- face value, price / band, share count, aggregate -------------------
    face = _cover_face_value(blob, sentence)

    bm = COVER_BAND_RX.search(blob)
    pm = COVER_PRICE_RX.search(sentence)
    if bm:
        floor, cap = _num(bm.group(1)), _num(bm.group(2))
    elif pm:
        # A fixed-price issue has ONE price; floor == cap is its true shape, not
        # a degenerate band (data-validation.ts exempts FIXED_PRICE from the
        # zero-width-band rejection on exactly this basis).
        floor = cap = _num(pm.group(1))
    else:
        floor = cap = None

    sm = COVER_OFFER_SHARES_RX.search(sentence)
    shares = _num(sm.group(1)) if sm else None

    am = COVER_AGGREGATING_RX.search(sentence)
    amount = _num(am.group(1)) if am else None
    amount_unit = _canon_unit(am.group(2)) if am else None

    # The identity is checked at the CAP: an "aggregating up to Rs X" figure is
    # the offer at the highest price in the band (for a fixed price issue floor
    # == cap, so this is the same number).
    arithmetic_ok, arithmetic_detail = check_cover_arithmetic(shares, cap, amount, amount_unit)
    if arithmetic_ok is False:
        shares = amount = None
        floor = cap = None

    if floor is None:
        price_check = check_cover_price(floor)
    else:
        price_check = _combine(
            check_cover_price(floor),
            judge(cap is not None, cap is not None and floor <= cap, "%s-%s" % (floor, cap)))
    emit.put("price_band_floor", floor, cover_page, "cover_price_within_bounds", price_check)
    emit.put("price_band_cap", cap, cover_page, "cover_price_within_bounds", price_check)
    emit.put("face_value", face, cover_page, "cover_face_value_plausible",
             check_cover_face_value(face))

    lm = COVER_LOT_RX.search(blob)
    lot = _num(lm.group(1)) if lm else None
    lot_page = cover_page
    if lot is None and fixed and segment == "SME":
        lot, lot_page = _market_lot(page_texts)
    emit.put("lot_size", lot, lot_page, "cover_lot_within_bounds", check_cover_lot(lot))

    # ---- fresh vs OFS legs --------------------------------------------------
    # Legs are written when the cover states the offer is ENTIRELY fresh, or when a fixed
    # price cover prints both legs' amounts and each is its share count x that price
    # (_fixed_price_mixed_legs). Any other mixed cover is nulled with the reason, never guessed.
    stated_nil = bool(COVER_NO_OFS_RX.search(blob)) or bool(COVER_OFS_NIL_RX.search(blob))
    entirely_fresh = stated_nil and not COVER_OFS_PRESENT_RX.search(blob)
    # "Not applicable" beside "Offer for Sale" can be the FRESH cell of an offer-for-sale-only
    # table (HD Fire), so the table's own type cell overrules the nil wording.
    kind, offer_row, _why = _drhp_offer_row(blob)
    sold = bool(COVER_SENTENCE_OFS_RX.search(sentence))
    # The sentence is cut where the offer table starts: its "Fresh Issue" column title is not a fresh leg.
    stated = DRHP_TABLE_START_RX.split(sentence)[0]
    sentence_ofs_only = (sold and kind in (None, "OFS_ONLY") and not COVER_SENTENCE_FRESH_RX.search(stated)
                         and not COVER_FRESH_LEG_RX.search(blob))
    # A fresh issue of 0 is stated only when the offer table prints the fresh cell as nil / not
    # applicable, or the offer sentence itself is wholly an offer for sale. A type cell alone can be the
    # second line of a wrapped "Fresh Issue and Offer for Sale".
    table_ofs_only = kind == "OFS_ONLY" and _row_prints_nil(offer_row) and not COVER_FRESH_LEG_RX.search(blob)
    ofs_only = (table_ofs_only or sentence_ofs_only) and not COVER_NO_OFS_RX.search(blob)
    if sold or kind in ("OFS_ONLY", "FRESH_AND_OFS"):
        entirely_fresh = False
    _emit_cover_split(blob, shares, entirely_fresh, cover_page, emit)
    # W-147 round 2 / MAJOR-1: an UNCHECKED identity is not a passed identity.
    # Round 1 treated `arithmetic_ok is None` (price or share count unparseable —
    # e.g. a cover printing "AT A PRICE OF Rs [*]" beside a real aggregate) as
    # good enough, and published the aggregate on no evidence at all. A money
    # field is written ONLY when shares x cap price actually reproduced it.
    arith_check = ((arithmetic_ok is True), arithmetic_detail)
    doc_amount = _convert_amount(amount, amount_unit, doc_unit) if arithmetic_ok is True else None
    uncheckable = arithmetic_ok is None
    nil_ofs = (True, "the cover states the entire issue is a fresh issue")

    legs = _fixed_price_mixed_legs(blob, shares, price_type, floor, cap, doc_unit,
                                   mixed=not (ofs_only or entirely_fresh))

    if ofs_only:
        nil_fresh = (True, "the cover states the offer is an offer for sale only")
        emit.put("issue_structure", "OFS_ONLY", cover_page, "offer_type_named_on_cover", nil_fresh)
        emit.put("fresh_issue_amount", 0.0, cover_page, "offer_type_named_on_cover", nil_fresh)
        emit.put("ofs_shares", shares, cover_page, "cover_share_count_plausible",
                 check_cover_share_count(shares))
        for name in ("total_offer_amount_at_cap", "ofs_amount", "ofs_amount_at_cap"):
            if doc_amount is None:
                emit.null(name, "no aggregate amount reproduced by shares x price", cover_page)
            else:
                emit.put(name, doc_amount, cover_page, "cover_shares_x_price_equals_aggregate",
                         _combine(arith_check,
                                  check_cover_issue_size(amount, amount_unit, segment)))
    elif legs is not None:
        proof = (True, "fixed price %s x fresh %d and offer for sale %d shares = the printed amounts"
                 % (cap, legs["fresh_shares"], legs["ofs_shares"]))
        for name, leg in (("fresh_issue_amount", "fresh"), ("ofs_amount", "ofs"),
                          ("ofs_amount_at_cap", "ofs"), ("total_offer_amount_at_cap", "total")):
            emit.put(name, legs[leg], cover_page, "cover_leg_shares_x_price_equals_amount", proof)
        emit.put("ofs_shares", float(legs["ofs_shares"]), cover_page,
                 "cover_leg_shares_x_price_equals_amount", proof)
        emit.put("issue_structure", "FRESH_AND_OFS", cover_page,
                 "cover_leg_shares_x_price_equals_amount", proof)
    elif not entirely_fresh:
        for name in _HEADLINE_MONEY_FIELDS + ("ofs_shares",):
            emit.null(name, "cover does not state the offer is entirely a fresh issue",
                      cover_page)
        emit.null("issue_structure", "fresh/OFS split not readable from the cover", cover_page)
    elif doc_amount is None:
        if arithmetic_ok is False:
            reason = "aggregate withheld: %s" % arithmetic_detail
        elif uncheckable and amount is not None:
            reason = "aggregate withheld: identity uncheckable (no price/shares)"
        elif amount is not None and (doc_unit is None or amount_unit is None):
            reason = "unit_unknown"
        else:
            reason = "no aggregate amount printed on the cover (price not yet determined)"
        for name in _HEADLINE_MONEY_FIELDS:
            emit.null(name, reason, cover_page)
        emit.put("ofs_shares", 0.0, cover_page, "cover_states_offer_is_entirely_fresh", nil_ofs)
        emit.put("issue_structure", "FRESH_ONLY", cover_page,
                 "cover_states_offer_is_entirely_fresh", nil_ofs)
    else:
        full = _combine(arith_check, check_cover_issue_size(amount, amount_unit, segment))
        emit.put("fresh_issue_amount", doc_amount, cover_page,
                 "cover_shares_x_price_equals_aggregate", full)
        emit.put("total_offer_amount_at_cap", doc_amount, cover_page,
                 "cover_shares_x_price_equals_aggregate", full)
        # A stated-nil OFS leg is a PRESENT leg worth 0 — filing-persister.ts
        # refuses to write ipos.issue_size from one leg alone.
        emit.put("ofs_amount", 0.0, cover_page, "cover_states_offer_is_entirely_fresh", nil_ofs)
        emit.put("ofs_amount_at_cap", 0.0, cover_page,
                 "cover_states_offer_is_entirely_fresh", nil_ofs)
        emit.put("ofs_shares", 0.0, cover_page, "cover_states_offer_is_entirely_fresh", nil_ofs)
        emit.put("issue_structure", "FRESH_ONLY", cover_page,
                 "cover_states_offer_is_entirely_fresh", nil_ofs)

    share_check = check_cover_share_count(shares)
    # At a single fixed price the floor and cap legs are the same share count, and
    # a book-built cover prints one count too (the per-price-point split is the
    # price band ad's table, not the cover's).
    fresh_shares = shares if entirely_fresh else 0.0 if ofs_only else None
    fresh_check = share_check if entirely_fresh else (
        (True, "offer for sale only") if ofs_only else
        (False, "cover does not state the offer is entirely a fresh issue"))
    if legs is not None:
        fresh_shares = float(legs["fresh_shares"])
        fresh_check = check_cover_share_count(fresh_shares)
    emit.put("shares_at_floor", fresh_shares, cover_page, "cover_share_count_plausible",
             fresh_check)
    emit.put("shares_at_cap", fresh_shares, cover_page, "cover_share_count_plausible",
             fresh_check)
    emit.put("total_offer_shares_at_cap", shares, cover_page, "cover_share_count_plausible",
             share_check)


def _emit_offer_text_facts(page_texts, emit, lines_for_page, tables_for_page=None):
    """The company's own summary, its strengths and who is selling (document reading PR 3b)."""
    def read(name, reader):
        # One reader failing on an odd layout must not lose the price, dates and financials of the document.
        try:
            return reader(page_texts, lines_for_page)
        except Exception as exc:  # noqa: BLE001 - the cause is kept in the null's reason
            emit.null(name, "reader_error: %s: %s" % (type(exc).__name__, exc))
            return None

    about = read("about_company", offer_text_facts.read_about)
    if about and about["value"]:
        emit.put("about_company", about["value"], about["page"], "business_summary_read", (True, "read"))
        emit.fields["about_company"]["quote"] = about["quote"]
    elif about:
        emit.null("about_company", about["reason"])
    strengths = read("competitive_strengths", offer_text_facts.read_strengths)
    if strengths and strengths["items"]:
        emit.put("competitive_strengths", strengths["items"], strengths["page"], "strengths_section_read",
                 (True, "%d strengths" % len(strengths["items"])))
    elif strengths:
        emit.null("competitive_strengths", strengths["reason"])
    sellers = read("selling_shareholders", offer_text_facts.read_selling_shareholders)
    if sellers and sellers["state"] == "TABLE":
        emit.put("selling_shareholders", sellers["items"], sellers["page"], "offer_for_sale_table_read",
                 (True, "%d sellers" % len(sellers["items"])))
    elif sellers:
        emit.null("selling_shareholders", sellers["reason"], sellers["page"])
    stated = read("ofs_stated", lambda pages, _lines: offer_text_facts.read_stated_offer_for_sale(pages))
    for key, name in (("shares", "ofs_stated_shares"), ("amount_rupees", "ofs_stated_amount_rupees")):
        if stated and stated[key]:
            emit.put(name, stated[key]["value"], stated[key]["page"], "offer_for_sale_sentence_read", (True, "read"))
    if tables_for_page is None:
        return
    table = read("objects_table", lambda pages, _lines: offer_text_facts.read_objects_table(pages, tables_for_page))
    if table and table["items"]:
        emit.put("objects_table", table["items"], table["page"], "objects_ruled_table_read",
                 (True, "%d objects" % len(table["items"])))
    elif table:
        emit.null("objects_table", table["reason"], table["page"])


def _emit_group_holding(page_texts, emit, doc_type, holding, why):
    """Promoter and group holding before and after the issue (post_issue_holding.py has the rule)."""
    def value(name):
        cell = emit.fields.get(name) or {}
        return cell.get("value")

    stated_none_page = cover_states_no_identifiable_promoter(page_texts)
    if stated_none_page is not None:
        emit.null("promoter_group_holding_pre_pct", NO_IDENTIFIABLE_PROMOTER, stated_none_page)
        emit.null("promoter_group_holding_post_pct", NO_IDENTIFIABLE_PROMOTER, stated_none_page)
        return
    counts = {k: v["value"] for k, v in read_issue_share_facts(page_texts).items() if "value" in v}  # a printed blank has no value
    answer = post_issue_holding.decide(doc_type, page_texts, holding, {
        "shares_pre_issue": counts.get("shares_pre_issue"),
        "shares_post_issue": counts.get("shares_post_issue"),
        "offer": {k: counts.get("offer_shares_" + k) for k in ("total", "fresh", "ofs")},
        "sellers": value("selling_shareholders"),
    })
    pre, post, page = answer["pre"], answer["post"], answer["page"]
    if pre is None:
        emit.null("promoter_group_holding_pre_pct", why or "no_post_issue_holding_in_the_table")
    else:
        emit.put("promoter_group_holding_pre_pct", pre, answer["pre_page"], "shareholding_adds_to_100", (True, "%s" % pre))
    name = "promoter_group_holding_post_pct"
    if answer["state"] == "REFUSED" and holding:
        # The holding table beside it must not print the refused figure either (same list as emitted).
        for row in holding["rows"]:
            row["pctPost"] = row["sharesPost"] = None
    if answer["state"] == "VALUE":
        emit.put(name, post, page, "post_issue_holding_proven", (True, answer["detail"]))
    elif answer["state"] == "REFUSED":
        emit.refuse(name, post, page, post_issue_holding.DISAGREES, answer["detail"])
    elif answer["state"] == "AWAITS":
        emit.null(name, answer["detail"], page)
    else:
        # The table reader's own failure is no reason once the holding was read another way.
        emit.null(name, answer["detail"] if pre is not None else why or answer["detail"])


def _emit_offer_timetable(page_texts, doc_type, emit):
    """The document's own indicative dates. Never stored as the IPO's dates (spec E-1)."""
    if doc_type not in offer_timetable.FINAL_DOC_TYPES:
        return
    dates, pages, _why = offer_timetable.read(page_texts, doc_type, check_timeline)
    # Only what was read is emitted: a row not found says nothing about a stored value.
    for name, value in dates.items():
        emit.put(name, value, pages[name], "indicative_timetable_ordering",
                 (True, "indicative (on or about): %s" % value))


def extract_rhp(page_texts, emit, issue_size_rupees=None, segment="MAINBOARD", words_by_page=None,
                doc_type=None, tables_for_page=None, lines_for_page=None):
    # Strip the rupee glyphs before the shared core: prospectuses write
    # "(<glyph> in million)", and the unit detector's "in <unit>" pattern will not
    # match across the glyph, so it would silently fall back to the SME default.
    # Money parsing is unaffected (the glyph is never part of a number token).
    cleaned = [(i, re.sub(r"[`₹]", " ", t or "")) for i, t in page_texts]
    own_cleaned = without_other_companies(cleaned)
    # W-129: issue_size_rupees (from the caller's --issue-size / the IPO's known
    # issue size) backs the shared core's net_worth_vs_issue_size and
    # unit_matches_magnitude checks. None when not supplied — those checks then
    # report passed=None (not evaluated), never a false rejection.
    # W-148: the segment decides the year-on-year plausibility band — an SME
    # issuer legitimately grows far faster than the mainboard band allows.
    pnl = extract_pnl_from_texts(cleaned, issue_size_rupees=issue_size_rupees,
                                 segment=segment)
    fiscal_years = pnl.get("annualYears") or []
    metrics = pnl.get("metrics") or {}
    # MAJOR-1 (C7): do NOT trust `pnl["unit"]` — the shared module's own detector
    # silently defaults to "lakhs" when no "in <unit>" line is found (that default
    # exists only so numeric column alignment never crashes; it is not a claim the
    # unit is known). This extractor does its own presence check, over every page
    # including the cover, and writes null when no explicit unit line exists.
    unit, unit_page = _find_unit(cleaned)

    emit.put("fiscal_years", fiscal_years, None, "fiscal_years_consecutive",
             check_fy_series({str(y): 0 for y in fiscal_years}, fiscal_years))
    emit.put("unit", unit, unit_page, "unit_not_stated",
             (unit is not None, "%s" % unit if unit else "no explicit unit line found"))

    # W-147: the offering headline off the COVER. An RHP/PROSPECTUS/DRHP reached
    # this function for its financials, objects, risks and CIN only, so an issue
    # with no price band advertisement (most SME issues) had no filing source for
    # its issue size, price, face value, lot size or fresh/OFS legs at all.
    # `unit` (the document-level unit the persister multiplies by) is passed in so
    # the cover's own lakh/crore figures are converted into it exactly.
    extract_offering_headline(page_texts, emit, segment, unit, doc_type=doc_type)
    _fresh_issue_from_body(page_texts, emit, doc_type, unit)
    for name, cell in read_issue_share_facts(page_texts).items():
        if name == "counts_printed_blank":
            for category in ("rsv_qib", "rsv_nii", "rsv_retail"):
                emit.null(category, COUNTS_BLANK_REASON, cell["page"])
            continue
        emit.put(name, cell["value"], cell["page"], "issue_table_arithmetic", (True, "figures add up"))
        emit.fields[name]["quote"] = cell["quote"]

    maker = read_market_maker_name(page_texts) if segment == "SME" else None
    if maker:
        emit.put("market_maker_name", maker["value"], maker["page"], "market_maker_appointment", (True, "stated"))
        emit.fields["market_maker_name"]["quote"] = maker["quote"]

    # A placement can still happen after a DRHP, so only a final document answers.
    if doc_type in pre_ipo_placement.FINAL_DOC_TYPES:
        placed, placed_page, why = pre_ipo_placement.read(page_texts)
        if placed is not None:
            emit.put("pre_ipo_placement", placed, placed_page, "pre_ipo_placement_stated", (True, "stated"))
        elif placed_page is not None:
            emit.refuse("pre_ipo_placement", "conflict", placed_page, "pre_ipo_placement_stated", why)
        else:
            emit.null("pre_ipo_placement", why)
        no_anchor_page = read_no_anchor_page(page_texts)
        if no_anchor_page is not None:
            emit.null("anchor_portion", NO_ANCHOR_REASON, no_anchor_page)

    # #545. The promoters, from the cover statement every offer document prints.
    # Only the price band ad read it before, so an IPO filed as RHP/DRHP alone
    # never got a `promoters` row. Same field names as the ad, so the persister's
    # existing promoters block writes them unchanged.
    emit_cover_promoters(page_texts, emit)

    # The series are in the TABLE's own unit; the persister multiplies every amount by the one
    # document unit, so they are restated in it (and the table's page carries the OCR floor).
    table_unit = pnl.get("unit") if pnl.get("unitStated") else None
    for key, name in (("revenue", "revenue_by_fy"), ("totalIncome", "total_income_by_fy"),
                      ("profit", "pat_by_fy"), ("eps", "eps_basic_by_fy"),
                      ("ebitda", "ebitda_by_fy"), ("netWorth", "net_worth_by_fy")):
        values = metrics.get(key) or {}
        if key == "eps":
            values = prove_eps(own_cleaned, values, (pnl.get("metricPages") or {}).get(key))
        if unit is not None and table_unit is not None:
            values = _in_unit(key, values, table_unit, unit)
        series = {str(k): v for k, v in values.items()}
        page = (pnl.get("metricPages") or {}).get(key) if series else None
        years = fiscal_years
        from_basis = False
        # No statement EPS survived (no row, or a plausibility check rejected the one read): the
        # Basis for Issue Price table, which has its own proof, is used in both cases.
        if key == "eps" and not metrics.get("eps"):
            basic, basic_page = prove_basis_basic_eps(own_cleaned, fiscal_years, metrics.get("profit"))
            if basic:
                series, page, from_basis = {str(k): v for k, v in basic.items()}, basic_page, True
                # Fewer than the statement years only beside a not-applicable predecessor year.
                years = list(basic)
        emit.put_c_money(unit, name, series or None, page, "%s_year_series" % name,
                          check_fy_series(series, years))
        if series and not from_basis and emit.fields[name]["value"] is not None:
            emit.fields[name]["quote"] = (pnl.get("metricQuotes") or {}).get(key)

    # The P&L reader above takes basic EPS only; diluted comes from the Basis for Issue Price table.
    diluted, diluted_page = prove_diluted_eps(own_cleaned, fiscal_years, metrics.get("profit"))
    if diluted:
        emit.put_c_money(unit, "eps_diluted_by_fy", {str(k): v for k, v in diluted.items()},
                         diluted_page, "eps_diluted_by_fy_year_series",
                         check_fy_series(diluted, list(diluted)))
    else:
        # A table the column reader does not take: the latest year only, proven by the printed P/E.
        cap = (emit.fields.get("price_band_cap") or {}).get("value")
        diluted, diluted_page = prove_diluted_eps_by_pe(own_cleaned, fiscal_years, cap)
        if diluted:
            emit.put_c_money(unit, "eps_diluted_by_fy", {str(k): v for k, v in diluted.items()},
                             diluted_page, "eps_diluted_by_fy_year_series",
                             check_fy_series(diluted, list(diluted)))

    # Figures the reader refused to read, so a stored copy of one can be replaced.
    set_aside = set_aside_figures(cleaned, pnl.get("metricPages"))
    if set_aside:
        emit.put("set_aside_figures", set_aside, None, "set_aside_figures_printed", (True, "not the group's"))

    # The RHP cover states its own date: "RED HERRING PROSPECTUS / Dated: August 25, 2026".
    rhp_date = None
    rhp_page = None
    dated_rx = re.compile(r"red herring prospectus\s*(?:\n|\s)*dated\s*:?\s*", re.I)
    for idx, text in page_texts[:3]:
        m = dated_rx.search(text or "")
        if m:
            rhp_date = _iso((text or "")[m.end():m.end() + 60])
            rhp_page = idx
            break
    emit.put("rhp_filing_date", rhp_date, rhp_page, "rhp_filing_date_on_cover",
             (rhp_date is not None, "%s" % rhp_date))

    # W-33: surface the shared core's named plausibility checks, and the metric it
    # rejected, instead of silently emitting a number that failed one.
    # W-129: a check can report passed=None ("not evaluated" — e.g.
    # net_worth_vs_issue_size / unit_matches_magnitude with no --issue-size
    # supplied). Emitter.put's bool(passed) would coerce that to a false/failed
    # field; skip emitting it instead, so "not evaluated" never reads as a pass
    # OR a fail.
    for chk in pnl.get("checks") or []:
        if chk["passed"] is None:
            continue
        emit.put("financial_plausibility_%s" % chk["name"], chk["passed"] or None, None,
                 chk["name"], (chk["passed"], chk["detail"]))
    # When no unit line exists at all, put_c_money has already nulled every money
    # field with the C7 reason `unit_unknown`; do not overwrite that clearer
    # classification with the same finding worded as a plausibility failure.
    for key, reason in ((pnl.get("rejected") or {}) if unit is not None else {}).items():
        name = {"revenue": "revenue_by_fy", "totalIncome": "total_income_by_fy",
                "profit": "pat_by_fy", "eps": "eps_basic_by_fy",
                "ebitda": "ebitda_by_fy", "netWorth": "net_worth_by_fy"}.get(key)
        # A figure the Basis table proved stands; the rejected one was the statement reader's.
        if name and (emit.fields.get(name) or {}).get("value") is None:
            emit.put(name, None, None, "plausibility_rejected", (False, reason))

    if lines_for_page is not None:
        _emit_offer_text_facts(page_texts, emit, lines_for_page, tables_for_page)

    # E5: objects of the offer — the price band advertisement has no objects
    # section at all, so this is an RHP-only field.
    obj_ans = objects_of_offer.read_objects_of_offer(cleaned)
    if obj_ans["state"] == "TABLE":
        emit.put("objects_of_offer", obj_ans["items"], obj_ans["page"], "objects_f4_vs_net_proceeds",
                 obj_ans["f4"])
    elif obj_ans["state"] == "STATED_NONE":
        emit.null("objects_of_offer", obj_ans["reason"], obj_ans["page"])
    elif obj_ans["state"] == "UNREADABLE":
        emit.put("objects_of_offer", None, obj_ans["page"], "objects_table_readable",
                 missed(obj_ans["reason"]))
    else:
        emit.null("objects_of_offer", obj_ans["reason"])

    # E8/F2: the numbered risk factors of the RISK FACTORS chapter.
    risks, first_page = extract_risk_factors(page_texts)
    emit.put("risk_factor_count", len(risks) or None, first_page, "risk_factor_minimum_count",
             check_min_count(len(risks), 20))
    emit.put("risk_factors", risks or None, first_page, "risk_factor_headings_complete",
             check_min_count(len(risks), 20))

    found = None
    for idx, text in page_texts:
        m = CIN_RX.search(text or "")
        if m:
            found = (m.group(1), idx)
            break
    emit.put("cin", found[0] if found else None, found[1] if found else None,
             "cin_matches_mca_pattern", check_cin(found[0] if found else None))
    # Item 39 (OD-164(b), OD-162): registrar, book running lead managers,
    # company website and compliance officer from the cover / Definitions /
    # General Information blocks; candidates must agree, else a MISSED cause.
    cover_block.read_cover_block(page_texts, emit)
    _emit_offer_timetable(page_texts, doc_type, emit)
    company_isin.emit_company_isin(page_texts, emit)
    # W-133 MAJOR-3: `pnl["status"]` (shared core's own OK/PARTIAL verdict —
    # every headline P&L metric present for >= 2 fiscal years) can be PARTIAL
    # even when every per-field check above passed, e.g. a single-fiscal-year
    # document where each metric's lone year matches the (equally short)
    # header exactly — `check_fy_series` reports a clean match, so
    # `emit.failed` never increments, yet the read is genuinely incomplete.
    # Surface it so `run()` can fold it into the document-level status instead
    # of letting it evaporate unread.
    # Item 8a. The listed-peer comparison, read from the RHP where it actually
    # lives. `extract_price_band_ad` has carried a peer block for months, but it
    # matches a flat price-band-ad row and finds NOTHING in a prospectus - the
    # table there is a multi-row, multi-column grid whose column order and
    # column set differ between issuers.
    #
    # `tables_for_page` is optional and absent in most tests, which is
    # deliberate: everything above this line must keep working unchanged when
    # no table reader is supplied, so adding this cannot regress a field that
    # already worked.
    if tables_for_page is not None:
        holding, why = shareholding_tables.extract_shareholding(page_texts, tables_for_page)
        if holding is None:
            emit.null("shareholding", why)
        else:
            emit.put("shareholding", holding["rows"], holding["page"], "shareholding_adds_to_100",
                     (True, "read from page %d" % (holding["page"] + 1)))
        # The page's "promoter holding" is this class only (promoter plus promoter group); a single
        # promoter's row is never it (promoter_holding_pre_pct stays the advert's own read).
        _emit_group_holding(page_texts, emit, doc_type, holding, why)

        found, reason = peer_companies.extract_peer_companies(
            page_texts, tables_for_page, issuer_name=read_cover_company_name(page_texts))
        if found is None:
            # The reason names WHICH miss it was - absent, lookalike-only,
            # section-found-but-unreadable, or extraction failed with its cause.
            # "no peers" alone is unactionable.
            emit.null("peer_companies", reason)
        else:
            passed, detail = peer_companies.check_against_printed_summary(found["peers"], page_texts)
            if passed is None:
                # No printed summary: the list stands on the check that DID run
                # (rows parsed from the located section), and the cross-check is
                # recorded as not run - never as a pass (#545 round 2).
                emit.put(
                    "peer_companies",
                    found["peers"],
                    found["page"],
                    "peer_rows_parsed_from_peer_section",
                    (True, "%d peer row(s) parsed from page %d" % (len(found["peers"]), found["page"])),
                )
            else:
                emit.put("peer_companies", found["peers"], found["page"],
                         "peer_list_matches_printed_summary", (passed, detail))
            emit.fields["peer_companies"]["cross_check"] = {
                "name": "peer_list_matches_printed_summary",
                "status": ("not_cross_checked" if passed is None
                           else "passed" if passed else "failed"),
                "detail": detail,
            }

    # Item 8b slice 3a. The issuer's OWN ratio note (Companies Act Schedule III),
    # READ rather than recomputed - see financial_ratios.py's docstring for the
    # measurement that ruled recomputation out.
    #
    # #771 round 3: the column written is the one whose PERIOD HEADING equals
    # the latest restated statement period - the fiscal year the stored net
    # worth and EPS belong to (filing-persister.ts writes those for the latest
    # annual year) - never a column chosen by position. The basis is compared
    # too when both the ratio header and the P&L statement state one. Anything
    # unreadable writes nothing and names why (spec row 82: a fiscal year is
    # "read from the statement header, never assumed").
    # Item 46 review round 1 (CLASS run): Pooja Logistics' RHP (3a0a6ed7) wraps its
    # KPI header cells so only "2024" parsed as a year; the ratio was then read FOR
    # 31/03/2024 as if that were the latest statement period of an FY2026 document.
    # A single-year header is not a statement period (restated statements carry
    # at least two fiscal years, check_min_two_fiscal_years): the period is unknown
    # and the ratio is a named miss, never a stale year's value.
    # Document reading 4a: ratios and balance-sheet totals per period, each kept only when the
    # document prints the same figure twice (kpi_table.py).
    # Another company's table is never read: its page also loses its word positions, which would rebuild it.
    own_texts = without_other_companies(page_texts)
    emptied = {i for (i, was), (_j, now) in zip(page_texts, own_texts) if was != now}
    own_words = {i: w for i, w in (words_by_page or {}).items() if i not in emptied}
    figures, _refused = (kpi_table_layout.figures(own_texts, own_words) if words_by_page
                         else kpi_table.period_rows(own_texts))
    figures = [f for f in figures if f["cells"]]
    figures = part_period_pnl.merge(figures, part_period_pnl.read(own_texts, pnl))
    _add_part_period_eps(figures, own_texts, emit)
    emit.put("period_figures", figures or None,
             next(iter(figures[0]["cells"].values()))["page"] if figures else None,
             "period_figures_printed_twice", (True, "%d period(s)" % len(figures)))
    basis_statement = predecessor_basis.read(own_texts)
    emit.entity_basis_read = True
    if basis_statement:
        emit.put("entity_basis", basis_statement, basis_statement["page"],
                 "predecessor_statement_read", (True, "the filing says whose figures these years are"))
    averages = kpi_table.average_net_worth(own_texts, own_words)
    emit.put("average_net_worth", averages or None, averages[0]["page"] if averages else None,
             "average_net_worth_row_read", (True, "%d year(s)" % len(averages)))
    latest_period = (max(fiscal_years), 3, 31) if len(fiscal_years) >= 2 else None
    pnl_page = pnl.get("pnlPage")
    stored_basis = financial_ratios.statement_basis(
        next((t for i, t in page_texts if i == pnl_page), "")) if pnl_page is not None else None
    for name in ("current_ratio", "inventory_turnover"):
        read = financial_ratios.read_ratio(own_texts, name, latest_period, stored_basis)
        if read.get("value") is None and read.get("reason") in financial_ratios.REFUSAL_REASONS:
            # #1420 / F-219: a value WAS read and a rule rejected it.
            refused = read.get("read") or {}
            emit.refuse(name, refused.get("value", read.get("refused_values")),
                        refused.get("page"), "ratio_read_as_printed", read["reason"])
        elif read.get("value") is None:
            emit.null(name, read["reason"])
        else:
            emit.put(name, read["value"], read["page"], "ratio_read_as_printed",
                     (True, "as printed: %s for period %s (%s)" % (
                         read["value"], read["period"], read["period_label"])))
        # What the verdict (scripts/lib/ratio-yield-verdict.mjs) judges: the
        # period the value was read for against the statement period, and the
        # evidence behind a "no note" claim.
        emit.fields[name]["ratio_read"] = {
            "period": read.get("period"),
            "period_label": read.get("period_label"),
            "latest_statement_period": (financial_ratios.fmt_period(latest_period)
                                        if latest_period else None),
            "basis": read.get("basis"),
            "statement_basis": stored_basis,
            "value": read.get("value"),
            "current_ratio_line_pages": (read.get("current_ratio_line_pages") or [])[:10],
        }

    # QUICK RATIO is the one derived ratio (no issuer prints it - not a Schedule
    # III ratio). Its three balance-sheet inputs are not among the fields this
    # extractor reads: the shared P&L core carries revenue / PAT / EBITDA /
    # net worth, and no current-assets, inventories or current-liabilities line.
    # So the derivation is NAMED as unavailable rather than fed guesses - a
    # quick ratio computed from an invented input looks exactly like a read one.
    emit.null("quick_ratio", "balance_sheet_inputs_absent:"
              "current_assets,inventories,current_liabilities")

    return {"unit": unit, "fiscal_years": fiscal_years,
            "financial_status": pnl.get("status")}


# --------------------------------------------------------------------------- #
# OD-55: the interrupts that mean "this read was STOPPED", as opposed to
# "this read went wrong". Only these are swallowed so the partial envelope
# survives; everything else (MemoryError above all) keeps reaching main()'s
# handler, whose JSON + exit-75 contract the node caller reads to tell a
# memory kill apart from a slow document.
#
# `KeyboardInterrupt` is here because the child half of the ceiling is
# `spawnSync`'s `timeout`, which sends SIGTERM — and a SIGTERM handler that
# raises is the only way a blocking OCR call can be unwound at all.


class CeilingReached(Exception):
    """Raised by the SIGTERM handler the document job installs, so a blocking
    OCR pass can unwind and still emit its envelope."""


_CEILING_INTERRUPTS = (CeilingReached, TimeoutError, KeyboardInterrupt)


def _stop_reason_for(exc):
    """The cause, not just the fact — it decides what a later pass does.

    A ceiling trip is worth retrying from the retained PDF (OD-32's seven-day
    retention exists for that); a malformed page is not, and re-queuing it
    would burn the same minutes every night forever.
    """
    if isinstance(exc, CeilingReached):
        return "ceiling_reached"
    if isinstance(exc, TimeoutError):
        return "ceiling_reached"
    if isinstance(exc, KeyboardInterrupt):
        return "process_terminated"
    return "stopped:%s" % type(exc).__name__


def _normalise_unread_pages(unread_pages):
    """`[(page, reason), ...]` -> `[{"page": int, "reason": str}, ...]`.

    OD-55 / signal-ownership.md R1. Refuses a bare count with a TypeError
    instead of coercing it: an `int` here is the caller having thrown the page
    identities away, and silently accepting it would put the forbidden
    "N pages unread" shape back into the envelope under a compliant-looking
    field name — a defect that reads as a fix. `bool` is rejected too, because
    `isinstance(True, int)` is True in Python and `unread_pages=True` is the
    same lost-identity mistake wearing a different type.

    A reason is required per page for the same reason the page number is: the
    cause decides what a later pass does (a ceiling trip is worth retrying
    from the stored PDF; a malformed page is not).
    """
    if unread_pages is None:
        return []
    if isinstance(unread_pages, (int, float, bool)):
        raise TypeError(
            "unread_pages must be [(page, reason), ...], not a count (%r) — "
            "a bare count cannot tell a later pass which pages to re-read "
            "(OD-55, signal-ownership.md R1)" % (unread_pages,)
        )
    if isinstance(unread_pages, (str, bytes)):
        raise TypeError(
            "unread_pages must be [(page, reason), ...], not a string (%r)"
            % (unread_pages,)
        )

    out = []
    for entry in unread_pages:
        if isinstance(entry, dict):
            page, reason = entry.get("page"), entry.get("reason")
        else:
            try:
                page, reason = entry
            except (TypeError, ValueError):
                raise TypeError(
                    "each unread page must be (page, reason), got %r" % (entry,)
                )
        if page is None or isinstance(page, bool) or not isinstance(page, int):
            raise TypeError("unread page number must be an int, got %r" % (page,))
        if not reason or not isinstance(reason, str):
            raise ValueError(
                "unread page %r needs a non-empty reason — an unexplained "
                "skip cannot be triaged (OD-55)" % (page,)
            )
        out.append({"page": page, "reason": reason})
    return out


def read_advert_cover_fields(page_texts, emit):
    """Item 39 round 2 (spec 2.5.6 item 2: "the price band advert ... where printed"): the cover
    reader also runs on a price band advertisement, which prints the issuer's website and
    contact block and, on some, the registrar.

    A field the advert's own reader already answered (compliance_officer) keeps that answer;
    the cover reader only adds a field the advert's reader did not emit or MISSED. Every cover field is RHP-family in the field manifest, so
    by OD-96 the persister never writes an advert's answer; it is carried in the envelope as the
    advert's answer (a witness), and for the same reason a refused cover field does not count
    against the advert's own extraction status."""
    shadow = Emitter(emit.source_doc)
    cover_block.read_cover_block(page_texts, shadow)
    for name, field in shadow.fields.items():
        own = emit.fields.get(name)
        if own is None or (own.get("state") == answer_states.MISSED
                           and field.get("state") == answer_states.VALUE):
            emit.fields[name] = field


# F-242: the offer documents in the PRICE_BAND_AD field family (document-families.json).
OFFER_TERM_DOC_TYPES = ("DRHP", "RHP", "PROSPECTUS")


def _add_part_period_eps(figures, own_texts, emit):
    """Earnings per share of a part period, onto its period row (OD-348 reads the profit there)."""
    basic = (emit.fields.get("eps_basic_by_fy") or {}).get("value") or {}
    diluted = (emit.fields.get("eps_diluted_by_fy") or {}).get("value") or {}
    if not basic:
        return
    latest = max(basic, key=int)
    for row in figures:
        if not row.get("partYear") or row["fiscalYear"] != int(latest) + 1:
            continue
        value = prove_part_period_eps(own_texts, row["periodEnd"], basic[latest])
        if value is None:
            continue
        row["epsBasic"] = value
        if diluted.get(latest) == basic[latest]:
            row["epsDiluted"] = value


def run(page_texts, doc_type, source_doc, segment="MAINBOARD", ocr_confidence=None,
        issue_size_rupees=None, tables_for_page=None, unread_pages=None,
        ocr_render=None, words_by_page=None, lines_for_page=None):
    """`ocr_confidence` (D6/W-57): {page_index: confidence} for pages whose text
    came from OCR rather than from the PDF's own text layer. `issue_size_rupees`
    (W-129) backs the net_worth_vs_issue_size / unit_matches_magnitude checks —
    None when the caller has no issue size to pass.

    `unread_pages` (OD-55): pages this run was STOPPED before reading, as
    `[(page_index, reason), ...]`. A bare count is REFUSED (TypeError) rather
    than accepted, because "N pages unread" is exactly the unactionable shape
    signal-ownership.md R1 forbids — a count cannot tell a later pass which
    pages to re-read."""
    emit = Emitter(source_doc)
    # E4/E5: a document with no text layer is classified, never guessed at.
    if not any((t or "").strip() for _i, t in page_texts):
        return {"doc_type": doc_type, "source_doc": source_doc, "pages": len(page_texts),
                "extraction_status": STATUS_NEEDS_OCR, "unit": None, "fiscal_years": [],
                "fields": {}}

    # Every reader below reads these pages, so a file that is not an English advert is emptied for all.
    # The envelope keeps the pages' own text either way (the purge counts a document with none as unread).
    if doc_type == "PRICE_BAND_AD":
        refused = not_an_english_advert(page_texts)
        read = [(i, "") for i, _t in page_texts] if refused else page_texts
        meta = extract_price_band_ad(read, emit, segment)
        read_advert_cover_fields(read, emit)
        if refused:
            sys.stderr.write("price band advert not read: %s\n" % refused)
    else:
        meta = extract_rhp(page_texts, emit, issue_size_rupees=issue_size_rupees,
                           segment=segment, doc_type=doc_type,
                           tables_for_page=tables_for_page, words_by_page=words_by_page,
                           lines_for_page=lines_for_page)
        # F-242 / OD-164: an offer document prints the offer terms the advert reader reads
        # (designated exchange, book-building regulation, UPI mandate end time, allocation
        # portions), and those fields' manifest family includes it. Read with the offer
        # document's own sentences, fail closed (offer_doc_terms.py); never the advert reader.
        if doc_type in OFFER_TERM_DOC_TYPES:
            offer_doc_terms.read_offer_terms(page_texts, emit, check_allocation)

    # W-133 MAJOR-3: fold the shared core's own financial-completeness verdict
    # (pnl["status"], surfaced above as meta["financial_status"]) into the
    # document-level status — a PARTIAL financial read must never be reported
    # as a clean OK just because every individual field check happened to pass.
    status = STATUS_PARTIAL if (emit.failed or meta.get("financial_status") == "PARTIAL") else STATUS_OK
    fields = emit.fields
    if ocr_confidence:
        from ocr_pages import (annotate_fields, CONFIDENCE_FLOOR, guard_ambiguous_thousands,
                               guard_price_band_lost_digit)
        fields = annotate_fields(fields, ocr_confidence, CONFIDENCE_FLOOR)
        # Item 44: an OCR-only "1.700" is never read as 1.7 (nor guessed as 1,700).
        fields = guard_ambiguous_thousands(fields, {i: t for i, t in page_texts})
        # #1477 / F-231: an OCR-only band whose leading digit was lost ("172" read "72") is
        # refused against the advert's own other mentions of that end.
        fields = guard_price_band_lost_digit(fields, {i: t for i, t in page_texts})
        status = STATUS_OK_OCR if status == STATUS_OK else STATUS_PARTIAL_OCR

    # OD-55. Normalised LAST, so coverage outranks confidence: a document that
    # was both OCR'd and cut short reports the missing pages, not the OCR
    # caveat. An empty list means "nothing was skipped" and must NOT set the
    # status — a signal that fires on every healthy document is worthless.
    unread = _normalise_unread_pages(unread_pages)
    if unread:
        status = STATUS_INCOMPLETE_PAGES

    return {
        "doc_type": doc_type,
        "source_doc": source_doc,
        "pages": len(page_texts),
        # Item 18 slice 1b: the TEXT, not just the count.
        #
        # Item 18 deletes the stored PDF on a schedule to reclaim disk (255
        # documents, ~1.05 GB on staging). That is only safe if the text taken
        # OUT of the PDF outlives the file, and until now this envelope reported
        # `len(page_texts)` and threw the text itself away.
        #
        # Pages with no extractable text are dropped HERE as well as on the
        # persister side. A scanned document (NSE's ratios archives are
        # newspaper photographs) then emits an EMPTY list, which is what tells
        # the purge that this PDF has nothing stored and must not be deleted.
        #
        # Size, measured rather than assumed: about 3.4 KB of text per page, so
        # roughly 2 MB for a 600-page prospectus against an 8.3 MB PDF. The
        # caller reads this envelope with spawnSync at maxBuffer 64 MB
        # (filing-auto-persist.ts), so it fits with a wide margin.
        "page_texts": [[i, t] for i, t in page_texts if (t or "").strip()],
        "extraction_status": status,
        # OD-55: the identities, never a count. Omitted entirely (rather than
        # emitted as an empty list) on a complete read, so a consumer testing
        # `if envelope.get("unread_pages")` cannot be misled by a falsy-but-
        # present key, and the common case does not carry a dead field.
        **({"unread_pages": unread} if unread else {}),
        "unit": meta.get("unit"),
        "fiscal_years": meta.get("fiscal_years") or [],
        # OD-97 (item 22): the page indices whose text came from OCR, ALWAYS
        # present on a current envelope. An empty list says "every page came
        # from the PDF's own text layer", which is a known TEXT read; a
        # missing key (an older envelope) is UNKNOWN. The persister marks each
        # value from this list plus the field's own page.
        "ocr_pages": sorted(int(p) for p in (ocr_confidence or {})),
        # #1046: per OCR'd page, the long edge (px) its text was read at and
        # the page's full render long edge. downscaled=True marks a page that
        # only read after a smaller re-render (lower OCR accuracy).
        "ocr_render": [
            {"page": int(p), "long_edge_px": used, "full_long_edge_px": full,
             "downscaled": bool(used and full and used < full)}
            for p, (used, full) in sorted((ocr_render or {}).items())
        ],
        "entity_basis_read": emit.entity_basis_read,
        "fields": fields,
    }


def extract(pdf_path, doc_type, segment="MAINBOARD", ocr=True,
            ocr_dpi=None, ocr_backend=None, issue_size_rupees=None):
    """Read the PDF's text layer; for any page that has none worth trusting,
    fall back to the OCR route (D6/W-57) instead of stopping at NEEDS_OCR."""
    import pdfplumber
    page_texts = []
    try:
        pdf_ctx = pdfplumber.open(pdf_path)
    except Exception as exc:  # noqa: BLE001
        # OD-36: one blank-password attempt (pdfplumber.open with no
        # `password=` kwarg tries "" per pdfplumber's own default). On
        # failure this is TERMINAL — return the envelope with the cause
        # recorded rather than raising into main()'s memory-ceiling handler,
        # which would otherwise crash the whole process and lose the
        # document's identity from the failure.
        if _is_pdf_password_error(exc):
            return _password_protected_envelope(pdf_path, doc_type, exc)
        raise
    words_by_page = {}
    stamped = set()
    with pdf_ctx as pdf:
        # W-137: pdfplumber caches every page's chars/objects for the life of
        # `pdf.pages` — for a 400-page prospectus that pins gigabytes. Extract
        # one page's text, keep only the string, then release that page's
        # cache immediately (`close()` also clears the shared textmap cache).
        for i, p in enumerate(pdf.pages):
            page = without_padding_spaces(p)
            text = page.extract_text() or ""
            page_texts.append((i, text))
            if doc_type == "PRICE_BAND_AD":
                import ocr_pages
                if ocr_pages.text_layer_is_stamp(p):
                    stamped.add(i)
            if doc_type != "PRICE_BAND_AD":
                words_by_page[i] = kpi_table_layout.page_words(page, text)
            p.close()

    ocr_confidence = {}
    # #1046: page -> (long edge its text was read at, the page's full render
    # long edge). A page read smaller than its full render is lower-accuracy
    # OCR, and the envelope says so per page (OD-55: accuracy first).
    ocr_render = {}
    unread_pages = []
    if ocr:
        import ocr_pages
        scanned = [i for i, t in page_texts if i in stamped or ocr_pages.needs_ocr(t)]
        # A price band advert keeps a table cell's number whole and its wide headline lines upright.
        advert_read = {"advert": True} if doc_type == "PRICE_BAND_AD" else {}
        if scanned:
            backend = ocr_backend or ocr_pages.DEFAULT_BACKEND
            if not ocr_pages.backend_available(backend):
                cause = ocr_pages.backend_unavailable_cause(backend)
                sys.stderr.write("ocr backend %s unavailable (%s); pages %s left as-is\n"
                                 % (backend, cause or "cause not recorded", scanned))
                # OD-55: an unavailable backend is not a silent no-op. These
                # pages needed OCR, did not get it, and the document is
                # therefore NOT fully read — say so by page number, with the
                # cause, instead of returning a status that claims a clean read.
                reason = "ocr_backend_unavailable:%s" % backend
                if cause:
                    reason += " [%s]" % cause
                unread_pages = [(i, reason) for i in scanned]
            else:
                # OD-55: OCR one page at a time and keep the recovered text as
                # we go, so that a ceiling kill (SIGTERM from the external
                # supervisor, or the spawn timeout) loses only the page in
                # flight — and so the pages never reached are NAMED.
                #
                # `ocr_pdf_pages` returns only after the whole list is done, so
                # an interrupted run through it yielded nothing at all and
                # could not say what it had missed. Consuming the generator
                # directly is what makes partial progress reportable.
                by_page = dict(page_texts)
                done = set()
                # #1046: pages OCR could not read at any size, with the cause.
                # Named in the envelope (OD-55) instead of failing the document.
                page_failures = {}
                stop_reason = "ceiling_reached"
                dpi = ocr_dpi or ocr_pages.DEFAULT_DPI
                try:
                    for idx, image, scale in ocr_pages.render_pages_scaled(
                        pdf_path, scanned, dpi, ocr_pages.MAX_EDGE_PX
                    ):
                        full_edge = ocr_pages._long_edge(image)
                        # The list hands the render to the helper and drops
                        # this frame's reference, so a failed full-size render
                        # is freed before a smaller one is drawn.
                        ref, image = [image], None
                        try:
                            (text, conf), _used, edge = ocr_pages.read_page_with_fallback(
                                pdf_path, idx, ref, scale,
                                lambda im: ocr_pages.ocr_image(im, backend, **advert_read), dpi)
                        except ocr_pages.OcrPageUnreadable as unreadable:
                            page_failures[idx] = unreadable.reason
                            sys.stderr.write("%s; page named in the envelope\n"
                                             % unreadable)
                            continue
                        by_page[idx] = text
                        ocr_confidence[idx] = conf
                        ocr_render[idx] = (edge, full_edge)
                        done.add(idx)
                except _CEILING_INTERRUPTS as exc:
                    # OD-55: the interrupt is SWALLOWED, not propagated, and
                    # this is the heart of the slice. A 555-page RHP whose OCR
                    # pass is stopped on its 58th page has already spent ~45
                    # minutes recovering 57 pages of real content; re-raising
                    # would throw all of it away and report a failed document,
                    # which is precisely the "partial read discarded" outcome
                    # the owner's decision forbids. So the pages that finished
                    # are kept, the pages that did not are NAMED below, and the
                    # caller gets a readable envelope instead of a traceback.
                    #
                    # Narrow on purpose (`_CEILING_INTERRUPTS`): a MemoryError
                    # must still reach main()'s handler, which has its own
                    # contract (JSON + exit 75) that the node caller reads to
                    # distinguish a memory kill from a slow document.
                    stop_reason = _stop_reason_for(exc)
                    sys.stderr.write(
                        "ocr pass stopped after %d of %d pages (%s); unread pages "
                        "are named in the envelope\n"
                        % (len(done), len(scanned), stop_reason)
                    )
                finally:
                    # Runs on the normal path AND on an interrupt, so the
                    # envelope is shaped from what actually finished rather
                    # than from what was planned.
                    unread_pages = [
                        (i, page_failures.get(i, stop_reason))
                        for i in scanned if i not in done
                    ]
                    page_texts = sorted(by_page.items())

    def tables_for_page(index):
        """Tables from ONE page, opened and closed for that page alone.

        Item 8a. The loop above deliberately keeps only each page's text and
        closes the page immediately, because pdfplumber caches every page's
        characters and objects for the life of `pdf.pages` — on a 400-page
        prospectus that pins gigabytes, under a process carrying a hard
        RLIMIT_AS ceiling (W-137).

        So this re-opens the file for a single page rather than holding tables
        for all of them. That costs one extra open per document and is called at
        most once, only after the cheap text pass has already named the page.
        Extracting tables during the loop above would be a memory regression on
        exactly the path that has a cap.
        """
        with pdfplumber.open(pdf_path) as one:
            page = one.pages[index]
            try:
                return without_padding_spaces(page).extract_tables()
            finally:
                page.close()

    lines_by_page = {}
    open_pdf = []  # one handle for all the pages asked for; each page's cache is released after it

    def lines_for_page(index):
        """The printed lines of one page with each word's position and weight, read once. A page read
        by OCR has none: its words carry no weight and its layout is not the print's."""
        if index not in lines_by_page:
            lines = []
            if index not in ocr_confidence:
                if not open_pdf:
                    open_pdf.append(pdfplumber.open(pdf_path))
                page = open_pdf[0].pages[index]
                # A stand-in page with no word positions has no lines: nothing is read from it.
                words_of = getattr(without_padding_spaces(page), "extract_words", None)
                try:
                    if words_of:
                        lines = offer_text_facts.lines_from_words(
                            words_of(extra_attrs=["fontname"], return_chars=True))
                finally:
                    getattr(page, "close", lambda: None)()
            lines_by_page[index] = lines
        return lines_by_page[index]

    try:
        return run(page_texts, doc_type, os.path.basename(pdf_path), segment,
                   ocr_confidence or None, issue_size_rupees=issue_size_rupees,
                   tables_for_page=tables_for_page,
                   unread_pages=unread_pages or None,
                   ocr_render=ocr_render or None,
                   words_by_page=words_by_page, lines_for_page=lines_for_page)
    finally:
        for handle in open_pdf:
            getattr(handle, "close", lambda: None)()


def main():
    # W-137 round 3: the ceiling is already installed at module load (above,
    # around the heavy import) — not repeated here. The ENTIRE body below is
    # inside one try/except (not just the `extract()`/`run()` call) because a
    # VPS run at a very low cap (`EXTRACTOR_MAX_RSS_MB=60`) tripped the
    # ceiling during ordinary argv handling, BEFORE the try block used to
    # start — that escaped as a raw traceback with empty stdout instead of
    # the JSON + exit 3 contract the node caller depends on.
    try:
        argv = sys.argv[1:]
        doc_type = "RHP"
        if "--doc-type" in argv:
            doc_type = argv[argv.index("--doc-type") + 1].upper()
        if doc_type not in DOC_TYPES:
            print(json.dumps({"error": "unknown doc type %s" % doc_type}))
            sys.exit(2)
        segment = "SME" if "--sme" in argv else "MAINBOARD"
        # W-129: --issue-size <rupees> backs the net-worth/magnitude plausibility
        # checks (the IPO's known issue size); absent it, those checks report
        # passed=None (not evaluated) rather than a false pass or fail.
        issue_size_arg = argv[argv.index("--issue-size") + 1] if "--issue-size" in argv else None
        issue_size_rupees = float(issue_size_arg) if issue_size_arg is not None else None
        positional = [a for a in argv if not a.startswith("--")
                      and a != doc_type and a != issue_size_arg]

        # W-178c round 2: acquire the box lock BEFORE any PDF work (the
        # `--texts` offline seam included, on the same footing — it still
        # runs the same money/OCR-adjacent parsing code, just against
        # already-extracted text). Failure exits 75 (`EXTRACTOR_BUSY_EXIT_CODE`
        # in `low-priority-spawn.ts`) instead of falling through to `main()`'s
        # own except block below, which would misreport this as an
        # extraction bug rather than a busy box.
        if not box_lock.acquire(box_lock.resolve_lock_path(), _extractor_lock_wait_s()):
            print("extractor busy: box lock held (W-178c)", file=sys.stderr)
            sys.exit(75)

        if "--texts" in argv:
            with open(positional[0], "r", encoding="utf-8") as fh:
                pages = json.load(fh)
            out = run([(int(p[0]), p[1]) for p in pages], doc_type,
                      os.path.basename(positional[0]), segment,
                      issue_size_rupees=issue_size_rupees)
        else:
            ocr_dpi = int(argv[argv.index("--ocr-dpi") + 1]) if "--ocr-dpi" in argv else None
            backend = argv[argv.index("--backend") + 1] if "--backend" in argv else None
            out = extract(positional[0], doc_type, segment, ocr="--no-ocr" not in argv,
                          ocr_dpi=ocr_dpi, ocr_backend=backend,
                          issue_size_rupees=issue_size_rupees)
    except SystemExit:
        raise
    except BaseException as exc:  # noqa: BLE001
        # W-137/MAJOR-2/round-3: the RLIMIT_AS ceiling tripped — report a
        # clean, catchable failure instead of letting the kernel OOM-kill
        # this process (and, on the VPS, the pm2 daemon supervising it) out
        # from under us. `is_memory_exhaustion` recognizes `MemoryError`,
        # `OSError` (errno ENOMEM/EAGAIN), message-shaped
        # RuntimeError/RuntimeException, a bare `SystemError` (round 3), and
        # (last resort) ANY exception while the process is already near the
        # configured cap. Anything else re-raises unchanged.
        _emit_memory_ceiling_and_exit(exc)
        return
    print(json.dumps(_strip_nul_bytes(out), indent=2, default=str))


if __name__ == "__main__":
    main()
