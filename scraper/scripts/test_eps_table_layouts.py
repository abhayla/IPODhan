"""E-pe-blank-52: layouts of the Basis for Issue Price EPS table that left diluted EPS, and so the
P/E, blank on current IPO pages.

Every fixture page is the real pdfplumber text of a public filing; the source URL is beside it.
"""
import json
import os
import re

import pytest

from extract_filing import Emitter, extract_rhp
from extract_financials_pdf import prove_diluted_eps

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
