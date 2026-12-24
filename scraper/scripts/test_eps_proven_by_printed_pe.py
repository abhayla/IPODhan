"""E-pe-blank-52: a latest-year diluted EPS from a table the column reader does not take is kept only
when the filing's own printed P/E on the issue price gives it back.

The four fixtures are the real pdfplumber text of public filings; each has its source URL beside it.
"""
import json
import os
import re

import pytest

from extract_filing import Emitter, extract_rhp
from extract_financials_pdf import prove_diluted_eps_by_pe

FIXTURES = os.path.join(os.path.dirname(__file__), "..", "tests", "fixtures", "extractor")
YEARS = [2026, 2025, 2024]


def pages(name):
    with open(os.path.join(FIXTURES, "%s-pe-proof-pages.json" % name), encoding="utf-8") as fh:
        data = json.load(fh)
    return [(i, re.sub(r"[`\u20b9]", " ", t)) for i, t in data["pages"]]


def made_up(pe_row, eps_rows="March 31, 2026 8.00\nMarch 31, 2025 6.00\n",
            price="in relation to the Issue Price of Rs. 80/- per Equity Share"):
    return [(1, "BASIS FOR ISSUE PRICE\nEarnings per Share\nPeriod Basic and Diluted EPS\n" + eps_rows
             + "Price to Earnings (P/E) ratio " + price + "\nParticulars P/E Ratio\n" + pe_row
             + "\nIndustry P/E\n")]


OWN = "P/E ratio based on the Basic & Diluted EPS, as restated for FY 2026 10.00"


@pytest.mark.parametrize("name,eps", [("meta-tech", 6.64), ("balajee", 6.95), ("shreyas", 8.82), ("yogiraj", 7.33)])
def test_the_latest_year_is_read_when_the_printed_pe_gives_it_back(name, eps):
    assert prove_diluted_eps_by_pe(pages(name), YEARS)[0] == {2026: eps}


def test_the_prospectus_reader_emits_only_the_latest_year():
    emit = Emitter("balajee-rhp.pdf")
    statement = ("Restated Consolidated Statement of Profit and Loss\n(Rs. in lakhs)\n"
                 "Particulars March 31, 2026 March 31, 2025 March 31, 2024\n"
                 "Revenue from operations 1,400.83 1,159.33 800.49\nTotal Income 1,416.88 1,161.93 828.73\n"
                 "Profit after tax 279.53 129.26 78.64")
    extract_rhp([(0, statement)] + pages("balajee"), emit, doc_type="RHP")
    assert emit.fields["eps_diluted_by_fy"]["value"] == {"2026": 6.95}


def test_the_made_up_control_is_read():
    assert prove_diluted_eps_by_pe(made_up(OWN), YEARS)[0] == {2026: 8.0}


@pytest.mark.parametrize("row", [
    "Industry Average P/E 10.00",
    "Peer Limited 10.00",
    "Highest- Peer Limited 10.00",
    "P/E ratio based on the Weighted Average EPS, as restated 10.00",
    "P/E ratio based on the Basic & Diluted EPS of the listed peer for FY 2026 10.00",
    # Another year's row, and a row on basic EPS only.
    "P/E ratio based on the Basic & Diluted EPS, as restated for FY 2025 10.00",
    "P/E ratio based on the Basic EPS, as restated for FY 2026 10.00",
    "P/E ratio based on the Basic & Diluted EPS, as restated for FY 2026 [\u25cf]",
])
def test_only_the_issues_own_latest_year_pe_is_proof(row):
    assert prove_diluted_eps_by_pe(made_up(row), YEARS) == ({}, None)


def test_a_figure_from_before_a_bonus_does_not_give_the_printed_pe():
    pre = made_up(OWN, eps_rows="March 31, 2026 80.00\nMarch 31, 2025 60.00\n")
    assert prove_diluted_eps_by_pe(pre, YEARS) == ({}, None)


def test_the_same_figure_in_both_columns_is_read():
    both = made_up(OWN, eps_rows="March 31, 2026 8.00 8.00\nMarch 31, 2025 6.00 60.00\n")
    assert prove_diluted_eps_by_pe(both, YEARS)[0] == {2026: 8.0}


def test_a_pe_without_a_named_price_is_not_proof():
    assert prove_diluted_eps_by_pe(made_up(OWN, price="for the peers"), YEARS) == ({}, None)


def test_a_price_the_cover_does_not_give_is_refused():
    assert prove_diluted_eps_by_pe(made_up(OWN), YEARS, price_cap=90.0) == ({}, None)


def test_a_floor_and_cap_pe_must_both_agree():
    band = "P/E at Floor Price of Rs. 72.00 of Rs. 80.00 Cap Price"
    good = "P/E ratio based on the Basic & Diluted EPS, as restated for FY 2025-26 9.00 10.00"
    bad = good.replace("9.00 10.00", "9.50 10.00")
    assert prove_diluted_eps_by_pe(made_up(good, price=band), YEARS)[0] == {2026: 8.0}
    assert prove_diluted_eps_by_pe(made_up(bad, price=band), YEARS) == ({}, None)


# Shapes the review found: the P/E says which figure the filer divided by, not that it is the diluted,
# consolidated, post-bonus one. So any other latest-year EPS figure in the section means blank.
@pytest.mark.parametrize("eps_rows", [
    # Basic beside a different diluted.
    "March 31, 2026 8.00 7.50 3\nMarch 31, 2025 6.00 5.50 2\n",
    "Financial Year ending March 31, 2026 8.00 7.50 3\nFinancial Year ending March 31, 2025 6.00 5.50 2\n",
    # Standalone, then a consolidated table.
    "March 31, 2026 8.00\nMarch 31, 2025 6.00\nConsolidated EPS\nMarch 31, 2026 9.00\nMarch 31, 2025 7.00\n",
])
def test_two_different_latest_year_figures_mean_blank(eps_rows):
    assert prove_diluted_eps_by_pe(made_up(OWN, eps_rows=eps_rows), YEARS) == ({}, None)


@pytest.mark.parametrize("heading", ["Pro forma EPS", "Pre bonus EPS"])
def test_a_pro_forma_or_pre_bonus_only_section_is_refused(heading):
    shown = made_up(OWN, eps_rows=heading + "\nMarch 31, 2026 8.00\nMarch 31, 2025 6.00\n")
    assert prove_diluted_eps_by_pe(shown, YEARS) == ({}, None)
