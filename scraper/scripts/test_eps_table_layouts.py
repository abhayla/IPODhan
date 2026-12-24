"""E-pe-blank-52: layouts of the Basis for Issue Price EPS table that left diluted EPS, and so the
P/E, blank on current IPO pages.

Every fixture page is the real pdfplumber text of a public filing; the source URL is beside it.
"""
import json
import os
import re

import pytest

from extract_filing import Emitter, extract_rhp
from extract_financials_pdf import prove_diluted_eps, prove_eps

FIXTURES = os.path.join(os.path.dirname(__file__), "..", "tests", "fixtures", "extractor")
YEARS = [2026, 2025, 2024]


def pages(name):
    with open(os.path.join(FIXTURES, "%s-combined-eps-pages.json" % name), encoding="utf-8") as fh:
        data = json.load(fh)
    return [(i, re.sub(r"[`₹]", " ", t)) for i, t in data["pages"]]


def edited(name, old, new):
    changed = [(i, t.replace(old, new)) for i, t in pages(name)]
    assert changed != pages(name)
    return changed


@pytest.mark.parametrize("name,expected", [
    # Rows numbered without a full stop, "Financial Year ending".
    ("alps", {2026: 12.72, 2025: 6.05, 2024: 5.53}),
    # The oldest year is printed as a dash.
    ("dasra", {2026: 19.83, 2025: 14.7}),
    ("balajee", {2026: 6.95, 2025: 3.21}),
    # The second place is a line of figures under its label.
    ("govindah", {2026: 10.87, 2025: 8.07, 2024: 3.3}),
    ("aj-packaging", {2026: 10.2, 2025: 6.96, 2024: 5.22}),
    # A pre-bonus table with the post-bonus one after it.
    ("shreyas-bonus", {2026: 8.82, 2025: 6.2, 2024: 5.51}),
    # Two columns: bonus adjusted, then the book figures before the bonus.
    ("meta-tech", {2026: 6.64, 2025: 1.98, 2024: 0.16}),
    ("yogiraj", {2026: 7.33, 2025: 5.19, 2024: 1.72}),
])
def test_diluted_eps_is_read(name, expected):
    assert prove_diluted_eps(pages(name), YEARS)[0] == expected


def test_a_dash_in_the_latest_year_is_refused():
    latest_missing = edited("dasra", "March 31, 2026 19.83", "March 31, 2026 -")
    assert prove_diluted_eps(latest_missing, YEARS) == ({}, None)


def test_a_pre_bonus_table_alone_is_refused():
    pre_only = edited("shreyas-bonus", "As per Restated Financial Statements (Post Bonus)", "Notes")
    pre_only = [(i, t.split("Notes")[0]) for i, t in pre_only]
    assert prove_diluted_eps(pre_only, YEARS) == ({}, None)


def test_a_figure_printed_in_the_table_only_is_refused():
    table_only = [p for p in pages("alps") if p[0] != 59]
    assert prove_diluted_eps(table_only, YEARS) == ({}, None)


def test_the_prospectus_reader_emits_the_years_beside_a_dash():
    emit = Emitter("dasra-rhp.pdf")
    extract_rhp([(0, "(Rs. in lakhs)")] + pages("dasra"), emit, doc_type="RHP")
    assert emit.fields["eps_diluted_by_fy"]["value"] == {"2026": 19.83, "2025": 14.7}


# Made-up pages: shapes the review of the change found, each of which must stay blank or read right.
def made_up(table, proof):
    head = "BASIS FOR ISSUE PRICE\nQuantitative factors\n"
    return [(1, head + table), (9, "Key figures\n" + proof)]


def rows(values, years=(2024, 2025, 2026)):
    return "".join("March 31, %d %s\n" % (y, v) for y, v in zip(years, values))


PRE = ["66.40", "57.08", "18.91"]  # 2026, 2025, 2024 before the bonus
POST = {2026: 8.82, 2025: 6.2, 2024: 5.51}


def test_a_book_column_printed_first_is_not_taken_as_the_adjusted_one():
    table = ("Basic & Diluted EPS (Rs.)\nParticulars As per Restated With Retrospective Weight\n"
             "(Book Value) Effect of Bonus#\n" + rows(["18.91 1.89", "57.08 5.71", "66.40 6.64"]))
    proof = "EPS - (As per end of Restated period) 66.40 57.08 18.91"
    assert prove_diluted_eps(made_up(table, proof), YEARS) == ({}, None)


def test_a_retrospective_book_title_does_not_drop_a_real_diluted_column():
    table = ("EPS with retrospective effect of bonus, book value per share\nPeriod Basic Diluted\n"
             + rows(["3.00 2.00", "4.00 3.00", "6.64 5.00"]))
    proof = "Diluted EPS 5.00 3.00 2.00"
    assert prove_diluted_eps(made_up(table, proof), YEARS)[0] == {2026: 5.0, 2025: 3.0, 2024: 2.0}


def test_one_pre_bonus_heading_over_two_tables_is_not_read():
    table = ("Earnings per Share (Pre Bonus)\nStandalone\nPeriod Basic and Diluted EPS\n"
             + rows(["18.00", "56.00", "65.00"])
             + "Consolidated\nPeriod Basic and Diluted EPS\n" + rows(reversed(PRE)))
    proof = "Basic and Diluted EPS 66.40 57.08 18.91"
    assert prove_diluted_eps(made_up(table, proof), YEARS) == ({}, None)


@pytest.mark.parametrize("title", ["Return on Net Worth", "Net Asset Value"])
def test_a_table_after_a_pre_bonus_one_needs_its_own_post_bonus_heading(title):
    table = ("Earnings per Share (Pre Bonus)\nPeriod Basic and Diluted EPS\n" + rows(reversed(PRE))
             + "Basic and Diluted EPS = profit / shares\n" + title + "\n"
             + rows(["15.20", "20.10", "25.30"]))
    proof = "EPS is defined in the notes\n" + title + "\n25.30 20.10 15.20"
    assert prove_diluted_eps(made_up(table, proof), YEARS) == ({}, None)


def test_figures_under_another_label_prove_nothing():
    table = "Earnings per Share\nPeriod Basic and Diluted EPS\n" + rows(["5.51", "6.20", "8.82"])
    proof = "Basic and Diluted EPS 1.00 1.00 1.00\nReturn on Net Worth (%)\n8.82 6.20 5.51"
    assert prove_diluted_eps(made_up(table, proof), YEARS) == ({}, None)


def test_pre_bonus_figures_under_a_wrapped_label_do_not_replace_the_statement_eps():
    table = "Earnings per Share\nPeriod Basic and Diluted EPS\n" + rows(reversed(PRE))
    proof = "Basic and Diluted Earnings per share before the\nbonus\n66.40 57.08 18.91"
    assert prove_eps(made_up(table, proof), POST, 3) == {}


@pytest.mark.parametrize("label", [
    "Basic and Diluted Earnings per share before the\nbonus",
    "Basic and Diluted Earnings per share (pre\nbonus)",
])
def test_a_wrapped_pre_bonus_label_proves_nothing(label):
    table = "Earnings per Share\nPeriod Basic and Diluted EPS\n" + rows(reversed(PRE))
    assert prove_diluted_eps(made_up(table, label + "\n66.40 57.08 18.91"), YEARS) == ({}, None)


def test_a_footnote_is_not_a_post_bonus_heading():
    table = ("Earnings per Share (Pre Bonus)\nStandalone\nPeriod Basic and Diluted EPS\n"
             + rows(["18.00", "56.00", "65.00"])
             + "* Post bonus issue, the number of shares has increased.\nConsolidated\n"
             + "Period Basic and Diluted EPS\n" + rows(reversed(PRE)))
    proof = "Basic and Diluted EPS 66.40 57.08 18.91"
    assert prove_diluted_eps(made_up(table, proof), YEARS) == ({}, None)
