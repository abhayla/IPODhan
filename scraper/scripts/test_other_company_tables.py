"""Row E-subsidiary-net-worth: a subsidiary's or group company's table is never read as the issuer's.

Every page is a real capture (fixtures/other-company/*.json carry the source URL).
"""
import json
import os

import pytest

import other_company_tables as O
from extract_financials_pdf import extract_from_texts

_HERE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures", "other-company")


def pages(name):
    with open(os.path.join(_HERE, name + ".json"), encoding="utf-8") as f:
        return {int(k): v for k, v in json.load(f)["pages"].items()}


def emptied(page_texts, page):
    after = dict(O.without_other_companies(page_texts))[page].split("\n")
    before = dict(page_texts)[page].split("\n")
    return [b for b, a in zip(before, after) if b != a]


def test_a_subsidiary_net_worth_table_is_not_read_as_the_issuers():
    # Ujin's RHP risk factor prints associate Altra Agro's net worth before the issuer's own.
    t = pages("ujin-rhp")
    table = t[40][t[40].index("Set forth below are details of the net worth"):]
    result = extract_from_texts([(0, t[0]), (39, t[39]), (40, table), (378, t[378])])
    assert result["metrics"]["revenue"][2026] == 21943.26
    assert "netWorth" not in result["metrics"]


@pytest.mark.parametrize("name,page,figure", [
    ("ujin-drhp", 150, "Net Worth (10.40) (60.41) (79.60) (20.80)"),
    ("anjali-drhp", 54, "Net Worth (₹ million) 215.99 42.98 19.62"),
    ("tmc-drhp", 294, "Net worth 390.13 219.69 75.68"),
])
def test_each_other_company_table_is_emptied(name, page, figure):
    gone = emptied(sorted(pages(name).items()), page)
    assert figure in gone


@pytest.mark.parametrize("name,page", [
    ("ujin-rhp", 450),       # the issuer's own net worth
    ("ujin-rhp", 378),       # the issuer's own restated statement
    ("tmc-drhp", 264),       # "our financial performance" prose
    ("travelstack-rhp", 345),  # "Other financial information" heading above the issuer's ratios
])
def test_the_issuers_own_pages_are_left_alone(name, page):
    assert emptied(sorted(pages(name).items()), page) == []


# Integris: the lead-in wraps and its second line carries the fiscal years, which were counted as a table row,
# so another company's figures were read as the issuer's (FY25 borrowings 15.85 crore against 17,294.58 million).
@pytest.mark.parametrize("page,figure", [
    (356, "Net worth"),      # its lead-in is at the foot of page 355
    (369, "Total borrowings 137.28 133.96 158.49 29.52"),
])
def test_a_lead_in_wrapped_over_its_years_still_introduces_another_company(page, figure):
    gone = emptied(sorted(pages("integris-rhp").items()), page)
    assert any(line.startswith(figure) for line in gone)


@pytest.mark.parametrize("header", [
    "Particulars 2026 2025 2024",
    "Fiscal 2026 2025 2024",
    "March 31, 2026 March 31, 2025",
])
def test_a_column_header_of_dates_is_not_joined_into_the_lead_in(header):
    # Review R-PR2282-1 W1: the header would carry "associates" from the first row into an own table's lead-in.
    text = "\n".join(["Summary.", "Financials", header, "Share of associates - - -", "Net worth 390.13 219.69 75.68"])
    assert emptied([(0, text)], 0) == []


def test_the_sentence_that_marks_a_page_as_not_own_stays():
    # "We did not audit ... subsidiaries" is what stops the page's totals being read.
    t = sorted(pages("shreyas-rhp").items())
    assert "We did not audit the financial statements of the subsidiaries" in dict(O.without_other_companies(t))[229]


def test_a_former_name_of_a_registrar_is_not_the_issuer():
    text = "UJIN PHARMA LIMITED\nRegistrar: MUFG Intime India Private Limited (formerly known as Link Intime India Private Limited)"
    padding = "\n".join(["Some line about the offer and its registrar"] * 4)
    text = "UJIN PHARMA LIMITED\n" + padding + "\n" + text.split("\n", 1)[1]
    assert O.issuer_names([(0, text)]) == {("ujin pharma", "limited")}
