"""E-eps-borrowings-revenue-read: a filing whose profit and loss page yields no EPS row still gets its
basic EPS from the Basis for Issue Price table, when a second row prints it and no statement disagrees.

Every fixture page is the real pdfplumber text of a public filing; the source URL is beside it.
"""
import json
import os
import re

import pytest

import extract_filing
from extract_filing import Emitter, extract_rhp
from extract_financials_pdf import prove_basis_basic_eps

FIXTURES = os.path.join(os.path.dirname(__file__), "..", "tests", "fixtures", "extractor")
YEARS = [2026, 2025, 2024]


def pages(name):
    with open(os.path.join(FIXTURES, "%s-basic-eps-pages.json" % name), encoding="utf-8") as fh:
        data = json.load(fh)
    return [(i, re.sub(r"[`₹]", " ", t)) for i, t in data["pages"]]


@pytest.mark.parametrize("name,expected", [
    # Basic and diluted differ; the basic column is taken.
    ("svatantra", {2026: 9.17, 2025: 8.18, 2024: 7.21}),
    ("social-worth", {2026: 8.6, 2025: 3.87, 2024: 3.86}),
    # The statement prints the pre-bonus row above the adjusted one that agrees.
    ("vishwas", {2026: 7.9, 2025: 4.51, 2024: 4.18}),
])
def test_basic_eps_is_read_from_the_basis_table(name, expected):
    assert prove_basis_basic_eps(pages(name), YEARS)[0] == expected


def test_the_prospectus_reader_emits_it():
    emit = Emitter("svatantra-rhp.pdf")
    unit_line = (0, "(Rs. in million)")
    extract_rhp([unit_line] + pages("svatantra"), emit, doc_type="RHP")
    field = emit.fields["eps_basic_by_fy"]
    assert field["value"] == {"2026": 9.17, "2025": 8.18, "2024": 7.21}


def test_a_figure_printed_in_the_table_only_is_refused():
    table_only = [p for p in pages("svatantra") if p[0] != 133]
    assert prove_basis_basic_eps(table_only, YEARS) == ({}, None)


def test_a_statement_that_prints_other_figures_refuses_it():
    statement = (900, "RESTATED STATEMENT OF PROFIT AND LOSS\nBasic ( ) 8.66 2.24 9.71 8.81 7.12")
    without_agreeing = [p for p in pages("svatantra") if "profit and loss" not in p[1].lower()]
    assert prove_basis_basic_eps(without_agreeing + [statement], YEARS) == ({}, None)


def test_a_year_the_table_does_not_print_is_refused():
    assert prove_basis_basic_eps(pages("svatantra"), [2027, 2026, 2025]) == ({}, None)


def _with_rejected_statement_eps(monkeypatch, page_texts):
    real = extract_filing.extract_pnl_from_texts

    def rejected_eps(*args, **kwargs):
        pnl = real(*args, **kwargs)
        pnl["annualYears"] = YEARS
        pnl["metrics"] = {k: v for k, v in (pnl.get("metrics") or {}).items() if k != "eps"}
        pnl["rejected"] = {"eps": "outside the year-on-year band"}
        return pnl

    monkeypatch.setattr(extract_filing, "extract_pnl_from_texts", rejected_eps)
    emit = Emitter("svatantra-rhp.pdf")
    extract_rhp([(0, "(Rs. in million)")] + page_texts, emit, doc_type="RHP")
    return emit.fields["eps_basic_by_fy"]


def test_a_table_figure_stands_when_the_statement_eps_was_rejected(monkeypatch):
    field = _with_rejected_statement_eps(monkeypatch, pages("svatantra"))
    assert field["value"] == {"2026": 9.17, "2025": 8.18, "2024": 7.21}


def test_a_rejected_statement_eps_stays_rejected_without_a_proven_table(monkeypatch):
    field = _with_rejected_statement_eps(monkeypatch, [p for p in pages("svatantra") if p[0] != 133])
    assert field["value"] is None
    assert field["check"]["name"] == "plausibility_rejected"
