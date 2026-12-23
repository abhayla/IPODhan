"""E-doc-sobo-year-shift and E-doc-eps-prebonus-cloud: two real filings, page text
by pdfplumber page.extract_text(), the same call the extractor makes.

Sobo Films Prospectus pages 179 and 338 (1-based): the KPI table carries a
4-month part period (31 July 2026) left of the fiscal years. Its header was not
recognised and a prose sentence naming three years was read as the header.

Cloud Interiors RHP: the Basis for Issue Price table prints Pre-Bonus and
Post-Bonus EPS side by side; the pre-bonus column was taken.

Run:  cd scraper && python -m pytest scripts/test_extract_financials_part_period_and_bonus_eps.py -q
"""
import io
import os

from extract_financials_pdf import _basis_eps, extract_from_texts, prove_eps

FIXTURES = os.path.join(os.path.dirname(__file__), "..", "tests", "fixtures", "financial-statements")


def pages(name):
    with io.open(os.path.join(FIXTURES, name + ".txt"), encoding="utf-8") as handle:
        raw = handle.read().replace("\r\n", "\n")
    out = []
    for chunk in raw.split("<<<PAGE "):
        if chunk.strip():
            head, _, body = chunk.partition(">>>")
            out.append((int(head.strip()), body.lstrip("\n")))
    return out


def test_sobo_part_period_column_is_dropped_not_read_as_a_fiscal_year():
    result = extract_from_texts(pages("sobo-prospectus-kpi-part-period-header"), segment="SME")
    assert result["annualYears"] == [2026, 2025]
    assert result["metrics"]["revenue"] == {2026: 2207.29, 2025: 6829.96}
    assert result["metrics"]["profit"] == {2026: 200.46, 2025: 426.91}
    # Page 338 prints four columns (to March 2024) against this statement's three: blank, not shifted.
    assert result["metrics"].get("netWorth") in (None, {2026: 1576.55, 2025: 1376.09})


def test_a_prose_sentence_is_not_the_header_of_a_table_with_a_part_period():
    page = (
        "Key Performance Indicators (Rs. in Lakhs)\n"
        "Some of our details for the period ended July 31, 2026, March 31, 2026, March 31, 2025\n"
        "and March 31, 2024 are below:\n"
        "Particulars Unit\n"
        "Revenue from Operations Lakhs 2,145.39 2,207.29 6,829.96\n"
    )
    assert extract_from_texts([(0, page)], segment="SME")["metrics"] == {}


def test_capitalisation_columns_are_not_read_as_two_fiscal_years():
    result = extract_from_texts(pages("sobo-prospectus-kpi-part-period-header"), segment="SME")
    assert result["metrics"].get("netWorth", {}).get(2025) != 4534.67


def test_cloud_basis_table_gives_the_post_bonus_column():
    basis, _page = _basis_eps(pages("cloud-interiors-rhp-pre-post-bonus-eps"))
    assert basis == {2026: 7.13, 2025: 3.0, 2024: 0.99}


def test_cloud_eps_is_the_post_bonus_series():
    texts = pages("cloud-interiors-rhp-pre-post-bonus-eps")
    result = extract_from_texts(texts, segment="SME")
    assert prove_eps(texts, result["metrics"]["eps"], result["metricPages"]["eps"]) == {
        2026: 7.13, 2025: 3.0, 2024: 0.99}


def test_post_bonus_column_printed_first_is_taken_too():
    page = (
        "BASIS FOR ISSUE PRICE\n"
        "Earnings Per Share\n"
        "Post-Bonus Pre-Bonus\n"
        "Particulars Basic Diluted Weight Basic Diluted\n"
        "March 31, 2026 7.13 7.12 3 156.83 156.80\n"
        "March 31, 2025 3.00 2.99 2 66.04 66.00\n"
    )
    assert _basis_eps([(0, page)])[0] == {2026: 7.13, 2025: 3.0}


def test_pre_and_post_columns_that_cannot_be_paired_are_blank():
    page = (
        "BASIS FOR ISSUE PRICE\n"
        "Earnings Per Share\n"
        "Pre-Bonus Post-Bonus\n"
        "March 31, 2026 156.83 7.13 7.12\n"
        "March 31, 2025 66.04 3.00 2.99\n"
    )
    assert _basis_eps([(0, page)])[0] == {}
