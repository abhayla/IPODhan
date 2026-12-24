"""
Offline unit test for the C3b Stage E RHP-PDF extractor (NO network, NO LLM).

Feeds the pure core (extract_from_texts) the VERBATIM captured text of the
Anubhav Plast RHP restated-P&L page (75) + the EBITDA/Net-Worth annexure page
(133), and asserts the mapped per-fiscal-year values equal exactly what the RHP
prints — including that the leading interim (December 31, 2025) column is dropped,
never mislabelled into an annual slot.

Run:  cd scraper && python -m pytest scripts/test_extract_financials_pdf.py -q
"""
import json
import os

import pytest
import re
import importlib.util

HERE = os.path.dirname(__file__)
spec = importlib.util.spec_from_file_location("efp", os.path.join(HERE, "extract_financials_pdf.py"))
efp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(efp)

FIXTURE = os.path.join(HERE, "..", "tests", "fixtures", "anubhav-rhp-financial-pages.json")


def load_pages():
    with open(FIXTURE, encoding="utf-8") as f:
        return [(int(idx), text) for idx, text in json.load(f)]


def test_extracts_annual_columns_and_drops_interim():
    r = efp.extract_from_texts(load_pages())
    assert r["unit"] == "lakhs"
    assert r["annualYears"] == [2025, 2024, 2023]  # interim Dec-2025 not an annual year


def test_revenue_from_operations_per_fiscal_year():
    m = efp.extract_from_texts(load_pages())["metrics"]
    # Page 75: "Revenue from operations 22 8,048.88 9,816.74 8,732.69 8,713.69"
    # 8,048.88 is the interim (Dec 2025) column and MUST be dropped.
    assert m["revenue"] == {2025: 9816.74, 2024: 8732.69, 2023: 8713.69}


def test_total_income_profit_eps():
    m = efp.extract_from_texts(load_pages())["metrics"]
    assert m["totalIncome"][2024] == 8740.66
    assert m["profit"] == {2025: 599.68, 2024: 207.99, 2023: 74.36}
    assert m["eps"][2024] == 2.60


def test_ebitda_and_networth_from_other_annexure():
    m = efp.extract_from_texts(load_pages())["metrics"]
    # Page 133: "EBITDA (3) 1,028.96 1,218.34 663.88 425.83" → interim dropped.
    assert m["ebitda"] == {2025: 1218.34, 2024: 663.88, 2023: 425.83}
    # "Net worth (11) 2,084.51 1,554.94 955.26 747.27" → interim dropped.
    assert m["netWorth"][2025] == 1554.94


def test_empty_input_yields_nothing():
    r = efp.extract_from_texts([(0, "no financial statement here")])
    assert r["metrics"] == {}
    assert r["annualYears"] == []


# --------------------------------------------------------------------------- #
# W-33 — the Deepa Jewellers RHP annexure page. pdfplumber inserts a space after
# the FIRST character of every numeric cell ("1 9,266.76"), so the old tokenizer
# read 13,970.10 as 3,970.10 and 10,245.68 as 245.68. These tests assert (a) the
# repaired parse equals what the document prints and (b) the named plausibility
# checks REJECT the old, wrong output.
# --------------------------------------------------------------------------- #
DEEPA_FIXTURE = os.path.join(HERE, "..", "tests", "fixtures", "extractor", "deepa-rhp-pages.json")

WRONG_PRE_FIX = {
    "revenue": {2026: 3970.1, 2025: 1.0, 2024: 245.68},
    "profit": {2026: 5.8, 2025: 2.0, 2024: 43.47},
    "eps": {2026: 95.0, 2025: 2.0, 2024: 97.0},
}
TRUE_VALUES = {
    "revenue": {2026: 19266.76, 2025: 13970.10, 2024: 10245.68},
    "profit": {2026: 1047.88, 2025: 405.80, 2024: 243.47},
    "eps": {2026: 12.78, 2025: 4.95, 2024: 2.97},
    "ebitda": {2026: 1463.37, 2025: 560.06, 2024: 357.71},
}


def load_deepa():
    with open(DEEPA_FIXTURE, encoding="utf-8") as f:
        return [(int(idx), text) for idx, text in json.load(f)]


def test_deepa_split_digit_cells_are_repaired():
    """"1 9,266.76" must tokenise as one number, not as 1 and 9,266.76."""
    assert efp.money_values("I. Revenue from operations 23 1 9,266.76 1 3,970.10 1 0,245.68")[-3:] == [
        19266.76, 13970.10, 10245.68]
    # A correctly tokenised row must be left ALONE by the same repair.
    assert efp.money_values("III. Total income 19,277.25 14,001.00 10,257.29") == [
        19277.25, 14001.00, 10257.29]


def test_deepa_metrics_match_the_printed_statement():
    r = efp.extract_from_texts(load_deepa())
    assert r["unit"] == "millions"          # W-35: "(All amounts are in Rs million...)"
    assert r["unitStated"] is True
    assert r["annualYears"] == [2026, 2025, 2024]
    for key, expected in TRUE_VALUES.items():
        assert r["metrics"][key] == expected, key
    assert r["rejected"] == {}


def test_plausibility_rejects_the_pre_fix_output():
    """Every check that should have caught the W-33 numbers actually fails on
    them — and passes on the true ones."""
    ok, detail, offenders = efp.check_yoy_ratio_within_bounds(WRONG_PRE_FIX)
    assert ok is False and "revenue" in offenders, detail
    ok, _d, _o = efp.check_yoy_ratio_within_bounds(TRUE_VALUES)
    assert ok is True

    # PAT 5.8 vs revenue 3970.1 passes the revenue test, but EPS 95 on a PAT of
    # 5.8 million cannot be: 95 x 82,000,000 shares is nowhere near 5.8.
    shares = {2026: 82_000_000, 2025: 82_000_000, 2024: 82_000_000}
    ok, detail, offenders = efp.check_eps_times_shares_matches_pat(WRONG_PRE_FIX, shares)
    assert ok is False and offenders == ["eps"], detail

    # A mis-read that puts PAT above revenue is rejected outright.
    ok, detail, offenders = efp.check_pat_not_above_revenue(
        {"revenue": {2026: 100.0}, "profit": {2026: 250.0}})
    assert ok is False and offenders == ["profit"], detail

    # EBITDA below PAT in a profitable year is impossible.
    ok, detail, offenders = efp.check_ebitda_at_least_pat(
        {"profit": {2026: 1047.88}, "ebitda": {2026: 5.8}})
    assert ok is False and offenders == ["ebitda"], detail


def test_unit_must_be_stated_next_to_the_table():
    ok, detail, _o = efp.check_unit_stated_near_table(True, "in Rs million", 73, 73)
    assert ok is True and "73" in detail
    ok, detail, _o = efp.check_unit_stated_near_table(True, "in Rs million", 21, 255)
    assert ok is False and "not adjacent" in detail
    ok, detail, _o = efp.check_unit_stated_near_table(False, None, None, 255)
    assert ok is False


def test_cross_document_agreement():
    ad = {"revenue": {2026: 19266.76}, "profit": {2026: 1047.88}}
    rhp = {"revenue": {2026: 19266.76}, "profit": {2026: 1047.88}}
    ok, _d, _o = efp.check_cross_document_agreement(ad, rhp)
    assert ok is True
    ok, detail, offenders = efp.check_cross_document_agreement(
        ad, {"revenue": {2026: 3970.10}, "profit": {2026: 5.8}})
    assert ok is False and offenders == ["profit", "revenue"], detail


def test_metrics_that_fail_a_check_are_dropped_not_emitted():
    """A page whose numbers are implausible yields NO metric for the offender."""
    page = "\n".join([
        "Restated Statement of Profit and Loss",
        "(All amounts are in Rs million)",
        "31 March 2026 31 March 2025 31 March 2024",
        "Revenue from operations 19,266.76 13,970.10 10,245.68",
        "Profit for the year 40,000.00 405.80 243.47",
    ])
    r = efp.extract_from_texts([(0, page)])
    assert "profit" not in r["metrics"]
    assert "pat_not_above_revenue" in r["rejected"]["profit"]
    assert r["metrics"]["revenue"] == {2026: 19266.76, 2025: 13970.10, 2024: 10245.68}


# --------------------------------------------------------------------------- #
# W-128 — SME RHP "Key Performance Indicators" table headed "FY 2025-26
# FY 2024-25 FY 2023-24" instead of the mainboard "March 31, YYYY" form.
# Before the fix this header did not parse at all, so the KPI table was never
# picked up as a P&L candidate; the extractor then read fiscal_years=[2026] and
# every *_by_fy value from unrelated content elsewhere in the document (the
# production defect: revenue_by_fy {2026: 3722.94} — the KPI table's own
# FY2023-24 column, mislabelled — plus a PAT/net-worth value pulled from an
# entirely different table).
# --------------------------------------------------------------------------- #
QUALIANCE_FIXTURE = os.path.join(
    HERE, "..", "tests", "fixtures", "sme", "qualiance-rhp-kpi-pages-84-85.txt")


def load_qualiance():
    """Split the captured pdfplumber page-text fixture (marked
    "===== PAGE N") into the [(page_index, text)] shape extract_from_texts
    expects — the same shape extract_filing.py's extract_rhp() feeds it."""
    with open(QUALIANCE_FIXTURE, encoding="utf-8") as f:
        raw = f.read()
    pages = []
    for chunk in raw.split("===== PAGE ")[1:]:
        header, _, body = chunk.partition("\n")
        pages.append((int(header.strip()) - 1, body))
    return pages


def test_qualiance_kpi_table_fy_range_header():
    r = efp.extract_from_texts(load_qualiance())
    assert r["unit"] == "lakhs"
    assert r["annualYears"] == [2026, 2025, 2024]
    m = r["metrics"]
    assert m["revenue"] == {2026: 7689.11, 2025: 5307.24, 2024: 3722.94}
    assert m["ebitda"] == {2026: 1671.67, 2025: 797.05, 2024: 486.15}
    assert m["profit"] == {2026: 1186.90, 2025: 489.85, 2024: 283.93}
    assert m["netWorth"] == {2026: 2473.65, 2025: 1382.25, 2024: 892.40}
    assert r["rejected"] == {}


def test_unparseable_year_header_yields_no_year_and_no_metrics():
    """A KPI/summary table whose header the parser cannot read (no recognised
    March-31 / FY-YYYY-YY / FY-YYYY form) is skipped outright — never defaulted
    to the current or latest year."""
    page = "\n".join([
        "Key Performance Indicators of our Company",
        "(Rs. In Lakhs)",
        "Particulars Period A Period B Period C",
        "Revenue from operations 7,689.11 5,307.24 3,722.94",
    ])
    r = efp.extract_from_texts([(0, page)])
    assert r["annualYears"] == []
    assert r["metrics"] == {}


# --------------------------------------------------------------------------- #
# W-128 round 2 (PR #283 review) — three untested edges.
# --------------------------------------------------------------------------- #

def test_prose_year_far_above_table_does_not_inject_phantom_column():
    """A prose sentence naming an unrelated fiscal year well above the table
    ("... for FY 2018-19") must not inject a phantom 4th column — only the
    year header immediately above the data row counts."""
    pages = load_qualiance()
    idx, text = pages[0]
    lines = text.split("\n")
    data_row = next(i for i, ln in enumerate(lines)
                     if re.search(r"revenue\s+from\s+operations", ln, re.I))
    lines.insert(max(0, data_row - 12),
                 "as required under the SEBI ICDR Regulations for FY 2018-19")
    pages[0] = (idx, "\n".join(lines))
    r = efp.extract_from_texts(pages)
    assert r["annualYears"] == [2026, 2025, 2024]


def test_align_allows_up_to_two_leading_note_tokens():
    """Sr.No + Note-No columns (two bare small integers) before the real
    annual values must still align correctly."""
    align = efp._align_factory([2026, 2025, 2024], [2026, 2025, 2024])
    assert align("12 4 1,234.00 1,100.00 900.00") == {
        2026: 1234.00, 2025: 1100.00, 2024: 900.00}


def test_align_rejects_a_wider_peer_comparison_row():
    """A row repeating the same header across several peer companies carries
    far more values than two leading notes and must fail closed."""
    align = efp._align_factory([2026, 2025, 2024], [2026, 2025, 2024])
    peer_row = ("7,689.11 5,307.24 3,722.94 3,98,763.81 3,86,423.96 "
                "2,37,888.47 1,57,863.70 1,39,513.40 1,08,735.50")
    assert align(peer_row) is None


def test_dec_interim_dedupes_by_year_when_wrapped_and_prose_mention_present():
    """A header naming "December 31" once as a wrapped column ("December
    31,\\n2025") and once more in unrelated prose must count ONE interim
    column, not two, and must not drop it as a bare mention when the real
    year is only one line below."""
    header = "\n".join([
        "Note: figures for the period ended December 31 are provisional estimates only.",
        "Particulars",
        "December 31,",
        "2025",
        "March 31, 2025 March 31, 2024 March 31, 2023",
    ])
    assert efp._count_interim_columns(header) == 1


# --------------------------------------------------------------------------- #
# W-129 — plausibility gate additions. The Qualiance International production
# defect (2026-09-04, pre-W-108/W-128 code path): fiscal_years=[2026] only,
# revenue 3722.94, net worth 30.0, PAT -4.0 (all Rs lakhs), issue size Rs 45.11
# Cr — every named check of the OLD gate passed on this shape. These tests
# prove the two new checks (fiscal-year floor, net-worth-vs-issue-size) reject
# it, and that the post-W-128 correct shape (3 years, net worth 2,473.65 lakh)
# passes cleanly.
# --------------------------------------------------------------------------- #
QUALIANCE_ISSUE_SIZE_RUPEES = 45.11 * 1e7  # Rs 45.11 Cr, in rupees

QUALIANCE_PRE_FIX_METRICS = {
    "revenue": {2026: 3722.94},
    "profit": {2026: -4.0},
    "netWorth": {2026: 30.0},
}

QUALIANCE_CORRECT_METRICS = {
    "revenue": {2026: 7689.11, 2025: 5307.24, 2024: 3722.94},
    "totalIncome": {2026: 7689.11, 2025: 5307.24, 2024: 3722.94},
    "profit": {2026: 1186.90, 2025: 489.85, 2024: 283.93},
    "netWorth": {2026: 2473.65, 2025: 1382.25, 2024: 892.40},
    "eps": {2026: 12.0, 2025: 5.0, 2024: 3.0},
}


def test_min_two_fiscal_years_rejects_single_year_pnl():
    ok, detail, offenders = efp.check_min_two_fiscal_years(QUALIANCE_PRE_FIX_METRICS)
    assert ok is False, detail
    assert set(offenders) == {"revenue", "profit"}


def test_min_two_fiscal_years_passes_three_years():
    ok, _detail, offenders = efp.check_min_two_fiscal_years(QUALIANCE_CORRECT_METRICS)
    assert ok is True and offenders == []


def test_min_two_fiscal_years_not_applicable_with_no_pnl_metrics():
    ok, _detail, offenders = efp.check_min_two_fiscal_years({"netWorth": {2026: 30.0}})
    assert ok is True and offenders == []


def test_years_from_header_only_rejects_a_year_outside_the_header():
    metrics = {"revenue": {2026: 100.0, 2020: 5.0}}
    ok, detail, offenders = efp.check_years_from_header_only(metrics, [2026, 2025, 2024])
    assert ok is False and offenders == ["revenue"]
    assert "2020" in detail


def test_years_from_header_only_passes_when_every_year_is_in_the_header():
    ok, _detail, offenders = efp.check_years_from_header_only(
        QUALIANCE_CORRECT_METRICS, [2026, 2025, 2024])
    assert ok is True and offenders == []


def test_net_worth_vs_issue_size_rejects_the_qualiance_pre_fix_value():
    ok, detail, offenders = efp.check_net_worth_vs_issue_size(
        QUALIANCE_PRE_FIX_METRICS, "lakhs", QUALIANCE_ISSUE_SIZE_RUPEES)
    assert ok is False and offenders == ["netWorth"], detail


def test_net_worth_vs_issue_size_passes_the_correct_value():
    ok, detail, offenders = efp.check_net_worth_vs_issue_size(
        QUALIANCE_CORRECT_METRICS, "lakhs", QUALIANCE_ISSUE_SIZE_RUPEES)
    assert ok is True and offenders == [], detail


def test_net_worth_vs_issue_size_is_none_without_an_issue_size():
    """Absent issue size the check must report None (not evaluated) — never
    False, which would silently reject a perfectly good net worth."""
    ok, _detail, offenders = efp.check_net_worth_vs_issue_size(
        QUALIANCE_PRE_FIX_METRICS, "lakhs", None)
    assert ok is None and offenders == []


def test_unit_matches_magnitude_rejects_revenue_read_at_wrong_scale():
    metrics = {"revenue": {2026: 0.5, 2025: 0.4, 2024: 0.3}}
    ok, detail, offenders = efp.check_unit_matches_magnitude(
        metrics, "lakhs", QUALIANCE_ISSUE_SIZE_RUPEES)
    assert ok is False and offenders == ["revenue"], detail


def test_unit_matches_magnitude_not_applicable_below_10cr_issue():
    metrics = {"revenue": {2026: 0.5}}
    ok, _detail, offenders = efp.check_unit_matches_magnitude(metrics, "lakhs", 5 * 1e7)
    assert ok is True and offenders == []


def test_run_plausibility_rejects_qualiance_pre_fix_shape():
    checks, kept, rejected = efp.run_plausibility(
        QUALIANCE_PRE_FIX_METRICS, True, "Rs. In Lakhs", 84, 84,
        annual_years=[2026], unit="lakhs",
        issue_size_rupees=QUALIANCE_ISSUE_SIZE_RUPEES)
    by_name = {c["name"]: c for c in checks}
    assert by_name["min_two_fiscal_years"]["passed"] is False
    assert by_name["net_worth_vs_issue_size"]["passed"] is False
    assert "revenue" in rejected and "netWorth" in rejected
    assert kept == {}


def test_run_plausibility_passes_qualiance_correct_shape():
    checks, kept, rejected = efp.run_plausibility(
        QUALIANCE_CORRECT_METRICS, True, "Rs. In Lakhs", 84, 84,
        annual_years=[2026, 2025, 2024], unit="lakhs",
        issue_size_rupees=QUALIANCE_ISSUE_SIZE_RUPEES)
    assert rejected == {}
    for c in checks:
        assert c["passed"] in (True, None), c
    assert kept == QUALIANCE_CORRECT_METRICS


def test_run_plausibility_no_issue_size_does_not_reject_net_worth():
    """(c) no issue size supplied -> net_worth_vs_issue_size is None and
    nothing is rejected on its account."""
    checks, _kept, rejected = efp.run_plausibility(
        QUALIANCE_CORRECT_METRICS, True, "Rs. In Lakhs", 84, 84,
        annual_years=[2026, 2025, 2024], unit="lakhs", issue_size_rupees=None)
    by_name = {c["name"]: c for c in checks}
    assert by_name["net_worth_vs_issue_size"]["passed"] is None
    assert "netWorth" not in rejected


def test_mainboard_fixture_still_passes_with_new_checks():
    """(d) a mainboard fixture already in the tests still passes unchanged."""
    r = efp.extract_from_texts(load_deepa())
    assert r["rejected"] == {}
    for c in r["checks"]:
        assert c["passed"] in (True, None), c


# --------------------------------------------------------------------------- #
# W-133 — production defect (2026-09-04, Qualiance International SME RHP): the
# KPI table (pages 84-85) yields revenue/EBITDA/PAT/net worth for 3 years, but
# has no EPS or total-income row, so those two stayed None and status was
# PARTIAL even though the document's restated Statement of Profit and Loss
# (built as a same-style fixture here) carries both, consistent with the KPI
# numbers. The extractor must continue to that second page and fill ONLY the
# metrics the KPI table is missing — never overwriting a KPI-table value — and
# cross-check the metrics both pages share (revenue/PAT) before trusting the
# fill.
# --------------------------------------------------------------------------- #
QUALIANCE_PNL_FIXTURE = os.path.join(
    HERE, "..", "tests", "fixtures", "sme", "qualiance-rhp-pnl-page.txt")


def _load_txt_pages(path):
    with open(path, encoding="utf-8") as f:
        raw = f.read()
    pages = []
    for chunk in raw.split("===== PAGE ")[1:]:
        header, _, body = chunk.partition("\n")
        pages.append((int(header.strip()) - 1, body))
    return pages


def load_qualiance_with_pnl():
    """The KPI pages (84-85) plus the restated P&L page — as extract_rhp()
    would feed multiple pages of the SAME PDF to extract_from_texts."""
    return load_qualiance() + _load_txt_pages(QUALIANCE_PNL_FIXTURE)


def test_w133_fills_eps_and_total_income_from_pnl_page():
    r = efp.extract_from_texts(load_qualiance_with_pnl())
    m = r["metrics"]
    # Filled from the restated P&L page (the KPI table has neither row).
    assert m["totalIncome"] == {2026: 7704.61, 2025: 5317.04, 2024: 3729.05}
    assert m["eps"] == {2026: 12.49, 2025: 5.16, 2024: 2.99}
    # KPI-table values are UNCHANGED — never overwritten by the P&L page.
    assert m["revenue"] == {2026: 7689.11, 2025: 5307.24, 2024: 3722.94}
    assert m["profit"] == {2026: 1186.90, 2025: 489.85, 2024: 283.93}
    assert m["netWorth"] == {2026: 2473.65, 2025: 1382.25, 2024: 892.40}
    assert r["rejected"] == {}
    by_name = {c["name"]: c for c in r["checks"]}
    assert by_name["kpi_vs_pnl_agreement"]["passed"] is True


def test_w133_status_ok_once_pnl_page_fills_the_gap():
    r = efp.extract_from_texts(load_qualiance_with_pnl())
    assert r["status"] == "OK"


def test_w133_status_stays_partial_without_a_pnl_page():
    """The KPI-only fixture (no restated P&L page in the document text handed
    to the extractor) has no source for EPS/total income — status MUST stay
    PARTIAL, not be silently upgraded."""
    r = efp.extract_from_texts(load_qualiance())
    assert "eps" not in r["metrics"]
    assert "totalIncome" not in r["metrics"]
    assert r["status"] == "PARTIAL"


def test_w133_disagreement_rejects_pnl_sourced_metrics_only():
    """A restated P&L page whose revenue disagrees with the KPI table by more
    than 1% must not contribute EPS/total income — and must leave the KPI
    table's own revenue/PAT/net worth untouched."""
    disagreeing_pnl_page = "\n".join([
        "Restated Statement of Profit and Loss",
        "(₹ in Lakhs)",
        "Particulars For the year ended For the year ended For the year ended",
        "March 31, 2026 March 31, 2025 March 31, 2024",
        "I. Revenue from operations 8,500.00 5,307.24 3,722.94",
        "II. Other income 15.50 9.80 6.11",
        "III. Total income (I+II) 8,515.50 5,317.04 3,729.05",
        "VII. Profit for the year 1,186.90 489.85 283.93",
        "Earnings per equity share (Face value of ₹ 10 each):",
        "Basic (₹) 12.49 5.16 2.99",
    ])
    pages = load_qualiance() + [(300, disagreeing_pnl_page)]
    r = efp.extract_from_texts(pages)
    assert "totalIncome" not in r["metrics"]
    assert "eps" not in r["metrics"]
    # KPI values are never touched by a rejected P&L page.
    assert r["metrics"]["revenue"] == {2026: 7689.11, 2025: 5307.24, 2024: 3722.94}
    assert r["metrics"]["profit"] == {2026: 1186.90, 2025: 489.85, 2024: 283.93}
    by_name = {c["name"]: c for c in r["checks"]}
    assert by_name["kpi_vs_pnl_agreement"]["passed"] is False
    assert "revenue" in by_name["kpi_vs_pnl_agreement"]["detail"]
    # MINOR-2: totalIncome/eps were never present in `metrics` (the fill was
    # rejected before it happened) — `rejected` must not name keys that never
    # existed, only keys actually present and stripped.
    assert r["rejected"] == {}
    assert r["status"] == "PARTIAL"


def test_w133_kpi_vs_pnl_agreement_none_when_nothing_overlaps():
    """MINOR-1: when the KPI table and the P&L-fill page share no
    revenue/PAT year to cross-check, `kpi_vs_pnl_agreement` must report
    passed=None (not evaluated) — never a rubber-stamped True — per
    run_plausibility's own convention for unevaluated checks."""
    no_overlap_pnl_page = "\n".join([
        "Restated Statement of Profit and Loss",
        "(₹ in Lakhs)",
        "Particulars For the year ended For the year ended For the year ended",
        "March 31, 2023 March 31, 2022 March 31, 2021",
        "III. Total income (I+II) 8,515.50 5,317.04 3,729.05",
        "Earnings per equity share (Face value of ₹ 10 each):",
        "Basic (₹) 12.49 5.16 2.99",
    ])
    pages = load_qualiance() + [(300, no_overlap_pnl_page)]
    r = efp.extract_from_texts(pages)
    by_name = {c["name"]: c for c in r["checks"]}
    assert by_name["kpi_vs_pnl_agreement"]["passed"] is None


def test_w133_mainboard_fixture_unaffected_no_fill_attempted():
    """A mainboard fixture whose pages already carry every headline metric
    (revenue/totalIncome/profit/eps/ebitda/netWorth, Anubhav Plast) has
    nothing missing — the W-133 fill/cross-check must be a no-op (no
    `kpi_vs_pnl_agreement` check emitted) and status must read OK."""
    r = efp.extract_from_texts(load_pages())
    names = {c["name"] for c in r["checks"]}
    assert "kpi_vs_pnl_agreement" not in names
    assert r["status"] == "OK"


def test_w133_deepa_mainboard_fixture_stays_partial_no_networth():
    """The Deepa fixture never carries net worth — the W-133 fill only ever
    touches totalIncome/eps, so status correctly stays PARTIAL and no
    `kpi_vs_pnl_agreement` check is emitted (nothing to fill from a second
    page in this single-page fixture)."""
    r = efp.extract_from_texts(load_deepa())
    assert r["rejected"] == {}
    names = {c["name"] for c in r["checks"]}
    assert "kpi_vs_pnl_agreement" not in names
    assert r["status"] == "PARTIAL"


def test_strip_nul_bytes_backstop_cleans_a_real_shaped_result():
    """W-138: a misencoded font glyph can hand `detect_unit_detail` a raw
    page-text phrase containing a NUL byte (`unitPhrase` is the one field in
    this extractor's output that carries verbatim page text). Postgres
    refuses a NUL byte in text/jsonb outright (22P05), so it must never
    reach the printed JSON. Simulate the misencoding on a real, fully-shaped
    result (the Anubhav Plast fixture) rather than a synthetic dict, so the
    test proves the shared backstop is safe on the actual output shape this
    script emits."""
    r = efp.extract_from_texts(load_pages())
    r["unitPhrase"] = "in \x00 lakhs"
    cleaned = efp.strip_nul_bytes(r)
    assert "\x00" not in cleaned["unitPhrase"]
    assert cleaned["unitPhrase"] == "in  lakhs"
    # every other field survives untouched
    assert cleaned["metrics"] == r["metrics"]
    assert cleaned["annualYears"] == r["annualYears"]


def test_strip_nul_bytes_is_wired_at_both_emission_points():
    """Guards against the wrapper being un-wired by a future edit: both
    `print(json.dumps(...))` call sites in main() must route through
    strip_nul_bytes."""
    src = open(os.path.join(HERE, "extract_financials_pdf.py"), encoding="utf-8").read()
    assert src.count("print(json.dumps(strip_nul_bytes(") >= 2


# ------------------------------------------------------------------------- #
# Oswal Cables DRHP page 285 (verbatim). The page prints EPS as "(A) Basic" and,
# under "Number of shares used in computing earnings per share", the share count
# as "(1) Basic". Production showed Basic EPS 18,90,00,000.
# ------------------------------------------------------------------------- #
OSWAL = os.path.join(HERE, "..", "tests", "fixtures", "oswal-cables-drhp-pnl-page.json")


def oswal_pages():
    with open(OSWAL, encoding="utf-8") as f:
        return [(int(idx), text) for idx, text in json.load(f)]


def test_oswal_eps_is_the_earnings_row_not_the_share_count():
    m = efp.extract_from_texts(oswal_pages())["metrics"]
    assert m["eps"] == {2025: 1.58, 2024: 1.41, 2023: 0.59}


def test_share_count_rows_are_never_eps_when_the_earnings_row_is_unreadable():
    pages = [(i, t.replace("(A) Basic 1.58 1.41 0.59", "")) for i, t in oswal_pages()]
    assert "eps" not in efp.extract_from_texts(pages)["metrics"]


def test_an_eps_row_that_mentions_the_share_count_is_still_eps():
    swaps = {
        "(A) Basic 1.58 1.41 0.59": "Basic EPS (on weighted average number of shares) 1.58 1.41 0.59",
        "Earning Per Equity Share: (in Rs.) 33": "Earnings per equity share (weighted average number of shares)",
    }
    for old, new in swaps.items():
        pages = [(i, t.replace(old, new)) for i, t in oswal_pages()]
        assert efp.extract_from_texts(pages)["metrics"]["eps"] == {2025: 1.58, 2024: 1.41, 2023: 0.59}


@pytest.mark.parametrize("label", [
    "Basic weighted average number of shares", "(1) Basic weighted average number of equity shares",
    "Basic and Diluted weighted average no. of shares", "Basic - Number of equity shares",
])
def test_a_count_row_opening_with_basic_is_never_eps(label):
    # E-doc-eps-followups W6, on the real Oswal page: its share count, in lakhs, printed above the earnings row.
    pages = [(i, t.replace("(A) Basic 1.58 1.41 0.59", label + " (in lakhs) 1,890.00 1,890.00 1,890.00\n(A) Basic 1.58 1.41 0.59"))
             for i, t in oswal_pages()]
    assert efp.extract_from_texts(pages)["metrics"]["eps"] == {2025: 1.58, 2024: 1.41, 2023: 0.59}


def _oswal_pages():
    with open(os.path.join(os.path.dirname(__file__), "..", "tests", "fixtures",
                           "oswal-cables-drhp-pnl-page.json"), encoding="utf-8") as fh:
        return [(p["page"], p["text"]) if isinstance(p, dict) else tuple(p) for p in json.load(fh)]


def _eps_check(result):
    return next(c for c in result["checks"] if c["name"] == "eps_times_shares_matches_pat")


def test_eps_is_checked_against_the_share_count_the_statement_prints():
    r = efp.extract_from_texts(_oswal_pages())
    assert _eps_check(r)["passed"] is True and "skipped" not in _eps_check(r)["detail"]
    assert r["metrics"]["eps"] == {2025: 1.58, 2024: 1.41, 2023: 0.59}


def test_an_eps_that_the_share_count_and_profit_cannot_give_is_blank():
    pages = [(i, t.replace("(A) Basic 1.58 1.41 0.59", "(A) Basic 15.80 14.10 5.90"))
             for i, t in _oswal_pages()]
    r = efp.extract_from_texts(pages)
    assert "eps" not in r["metrics"]
    assert _eps_check(r)["passed"] is False
