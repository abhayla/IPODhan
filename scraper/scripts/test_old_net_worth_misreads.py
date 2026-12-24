"""E-old-net-worth-misreads: each test is one way a wrong figure reached an IPO page, or one way the right
figure was left unread so the wrong one stayed. All pages are real RHP text."""
import json
import os

import extract_financials_pdf as fin
from set_aside_figures import set_aside_figures

FIXTURES = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "tests", "fixtures", "extractor")


def _pages(name):
    with open(os.path.join(FIXTURES, name + ".json"), encoding="utf-8") as fh:
        return [(int(i), text) for i, text in json.load(fh)["pages"]]


def test_a_subsidiarys_kpi_table_is_not_read_as_the_issuers():
    pages = _pages("a-one-steels-rhp-subsidiary-kpi-pages")
    out = fin.extract_from_texts(pages)
    assert out["metrics"]["revenue"] == {2026: 414856.74, 2025: 354178.09, 2024: 383421.25}
    assert out["metrics"]["netWorth"] == {2026: 81952.16, 2025: 67663.1, 2024: 42179.07}
    # ...and the subsidiary's profit, already on the page, can be proven to be another company's.
    assert {623.85, -985.29, 1619.89} <= set(set_aside_figures(pages, out.get("metricPages"))["pat"])


def test_prose_naming_two_companies_above_a_year_header_is_not_a_peer_table():
    out = fin.extract_from_texts(_pages("elevate-campuses-rhp-net-worth-pages"))
    assert out["metrics"]["netWorth"] == {2026: 9562.89, 2025: 6997.8, 2024: 6557.7}


def test_a_different_ebitda_elsewhere_does_not_discard_the_net_worth():
    out = fin.extract_from_texts(_pages("sonaselection-rhp-net-worth-pages"))
    assert out["metrics"]["netWorth"] == {2026: 1041.63, 2025: 700.71, 2024: 388.81}


def test_a_footnote_mark_is_not_the_newest_years_figure():
    out = fin.extract_from_texts(_pages("nityas-gems-rhp-wrapped-kpi-pages"))
    assert out["metrics"]["profit"] == {2026: 223.15, 2025: 97.88, 2024: 40.24}
    assert out["metrics"]["revenue"] == {2026: 2028.94, 2025: 968.45, 2024: 536.55}


def test_a_return_on_net_worth_is_set_aside_as_a_net_worth():
    # Nityas' page showed 12.24 / 7.02 / 4.38 Cr: the percentages 122.44 / 70.17 / 43.75 read as millions.
    pages = _pages("nityas-gems-rhp-wrapped-kpi-pages")
    assert {122.44, 70.17, 43.75} <= set(set_aside_figures(pages)["netWorth"])


def test_the_digits_of_a_date_are_not_a_profit():
    out = fin.extract_from_texts(_pages("fusion-klassroom-rhp-profit-pages"))
    assert out["metrics"]["profit"] == {2026: 760.12, 2025: 290.42, 2024: 34.38}


def test_a_kpi_table_without_profit_takes_it_from_the_statement_that_matches_its_revenue():
    pages = _pages("glass-wall-rhp-pat-and-equity-pages")
    out = fin.extract_from_texts(pages)
    assert out["metrics"]["profit"] == {2026: 837.89, 2025: 575.1, 2024: 202.51}
    assert {1535.0, 1140.43} <= set(set_aside_figures(pages, out.get("metricPages"))["netWorth"])
