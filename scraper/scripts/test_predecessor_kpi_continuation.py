"""Nexa Defence RHP (E-nexa-profit-eps-blank): the KPI table runs onto a second page, and the first
years are a proprietorship's, which the Basis for Issue Price table marks N/A for EPS."""
import json
import os

import extract_filing
import extract_financials_pdf as P

FIXTURE = os.path.join(os.path.dirname(__file__), "..", "tests", "fixtures",
                       "nexa-defence-rhp-financial-pages.json")


def _pages():
    with open(FIXTURE, encoding="utf-8") as fh:
        return [(int(i), text) for i, text in json.load(fh)]


def _fields(pages):
    return extract_filing.run(pages, "RHP", "nexa.pdf", "SME", issue_size_rupees=420500000.0)["fields"]


def test_profit_is_read_from_the_second_page_of_the_kpi_table():
    fields = _fields(_pages())
    assert fields["pat_by_fy"]["value"] == {"2026": 497.15, "2025": 104.29, "2024": 76.13}


def test_part_period_profit_is_read_beside_the_full_years():
    rows = _fields(_pages())["period_figures"]["value"]
    row = next(r for r in rows if r["periodEnd"] == "2026-09-30")
    assert (row.get("pat"), row.get("epsBasic"), row.get("epsDiluted")) == (4.5807, 5.66, 5.66)


def test_part_period_eps_needs_the_statement_to_print_it_beside_the_full_year():
    pages = [(i, t.replace("5.66 11.67", "5.99 11.67")) for i, t in _pages()]
    rows = _fields(pages)["period_figures"]["value"]
    assert "epsBasic" not in next(r for r in rows if r["periodEnd"] == "2026-09-30")


def test_eps_is_read_only_for_the_year_the_proprietorship_profit_does_not_contradict():
    fields = _fields(_pages())
    # FY2024 prints N/A; FY2025 prints a loss per share (the company's three-week period) beside the
    # proprietorship's profit, so neither year is shown.
    assert fields["eps_basic_by_fy"]["value"] == {"2026": 11.67}
    assert fields["eps_diluted_by_fy"]["value"] == {"2026": 11.67}


def test_a_page_that_does_not_repeat_the_table_header_is_not_a_continuation():
    pages = [(i, t.replace("Nexa Defence Combined (Nexa Nexa Mumbai", "Peer Company Limited") if i == 220 else t)
             for i, t in _pages()]
    assert (_fields(pages)["pat_by_fy"]["value"] or {}) == {}


def test_without_a_not_applicable_year_a_missing_year_still_refuses_the_eps_table():
    pages = [(i, t.replace("N/A", "-")) for i, t in _pages()]
    assert not _fields(pages)["eps_basic_by_fy"]["value"]
