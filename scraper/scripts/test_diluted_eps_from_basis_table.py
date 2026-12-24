"""E-diluted-eps-blank: the offer document's diluted EPS is read, and only a full-year, restated figure.

Every page is the real pdfplumber text of a public filing; the source URL is in each fixture.
"""
import json
import os
import re

import pytest

from extract_filing import Emitter, extract_rhp
from extract_financials_pdf import _basis_diluted_eps, _basis_eps, prove_diluted_eps, prove_eps

FIXTURES = os.path.join(os.path.dirname(__file__), "..", "tests", "fixtures", "extractor")


def pages(name):
    with open(os.path.join(FIXTURES, "%s-diluted-eps-pages.json" % name), encoding="utf-8") as fh:
        data = json.load(fh)
    return [(i, re.sub(r"[`₹]", " ", t)) for i, t in data["pages"]]


@pytest.mark.parametrize("name,years,expected", [
    # Two columns, diluted lower than basic.
    ("integris", [2026, 2025, 2024], {2026: 27.03, 2025: 5.73, 2024: -1.38}),
    ("lalbaba", [2026, 2025, 2024], {2026: 5.8, 2025: 3.99, 2024: 2.64}),
    # Losses, and no statement header was read to name the years.
    ("atomberg", [], {2026: -3.09, 2025: -2.62, 2024: -5.07}),
    # One column headed "Basic and Diluted EPS".
    ("airpro", [2026, 2025, 2024], {2026: 6.39, 2025: 2.69, 2024: 1.51}),
])
def test_diluted_eps_is_read_from_the_basis_table(name, years, expected):
    assert prove_diluted_eps(pages(name), years)[0] == expected


def test_a_post_bonus_column_is_taken_and_never_the_pre_bonus_one():
    assert _basis_diluted_eps(pages("cloud-interiors"))[0] == {2026: 7.13, 2025: 3.0, 2024: 0.99}


def test_a_pre_bonus_table_is_passed_over_for_the_post_bonus_one():
    # The filing prints the pre-bonus table first (5.93 and 6.20 become 8.75 and 9.84 before the bonus).
    assert _basis_diluted_eps(pages("shreyas"))[0] == {2026: 8.82, 2025: 6.2, 2024: 5.51}


def test_a_figure_printed_in_one_place_only_is_refused():
    table_pages = pages("integris")[:2]  # the two table pages only
    assert prove_diluted_eps(table_pages, [2026, 2025, 2024]) == ({}, None)


def test_a_year_the_table_does_not_print_is_refused():
    assert prove_diluted_eps(pages("integris"), [2027, 2026, 2025]) == ({}, None)


def test_the_prospectus_reader_emits_diluted_eps_without_the_part_year():
    emit = Emitter("integris-rhp.pdf")
    extract_rhp(pages("integris"), emit, doc_type="RHP")
    field = emit.fields.get("eps_diluted_by_fy")
    assert field is not None
    assert field["value"] == {"2026": 27.03, "2025": 5.73, "2024": -1.38}


@pytest.mark.parametrize("name", [
    # Standalone 10.45 above consolidated 10.49, the figure its P/E uses.
    "ic-electricals",
    # Three years standalone (FY2026 3.78) above one year consolidated (5.80).
    "carver",
])
def test_a_standalone_table_with_a_consolidated_one_below_it_is_refused(name):
    assert _basis_diluted_eps(pages(name)) == ({}, None)
    assert prove_diluted_eps(pages(name), [2026, 2025, 2024]) == ({}, None)


@pytest.mark.parametrize("name", ["ic-electricals", "carver"])
def test_basic_eps_follows_the_same_standalone_rule(name):
    # Standalone 10.45 / 3.78 printed above the consolidated 10.49 / 5.80: neither is proven by the first table.
    assert _basis_eps(pages(name)) == ({}, None)
    assert prove_eps(pages(name), {2026: 3.78, 2025: 1.69, 2024: 1.18}, None) == {}
    assert prove_eps(pages(name), {2026: 10.45, 2025: 7.21, 2024: 4.0}, None) == {}


def test_a_subsidiary_s_eps_table_gives_no_diluted_eps():
    lead = "The financial highlights of our subsidiary Integris Foods Private Limited are set out below:\n"
    theirs, at = [], None
    for index, text in pages("integris"):
        lines = text.split("\n")
        if at is None and _basis_diluted_eps(pages("integris"))[1] == index:
            at = next(n for n, ln in enumerate(lines) if re.search(r"(?i)\bbasic\b.*\bdiluted\b", ln))
            lines.insert(at, lead.strip())
        theirs.append((index, "\n".join(lines)))
    emit = Emitter("integris-rhp.pdf")
    extract_rhp(theirs, emit, doc_type="RHP")
    assert (emit.fields.get("eps_diluted_by_fy") or {}).get("value") is None
