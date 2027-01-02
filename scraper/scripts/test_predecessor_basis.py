"""Which years a filing says are a predecessor business's, or combined with it (E-predecessor-figures-note)."""
import json
import os

import predecessor_basis as B

FIXTURE = os.path.join(os.path.dirname(__file__), "..", "tests", "fixtures", "nexa-defence-rhp-financial-pages.json")


def nexa_pages():
    with open(FIXTURE, encoding="utf-8") as fh:
        return [(i, t) for i, t in json.load(fh)]


def test_nexa_statement_names_both_kinds_of_year():
    found = B.read(nexa_pages())
    assert found["predecessorYears"] == [2024, 2025]
    assert found["combinedYears"] == [2026]
    assert found["predecessor"] == "proprietorship"


def test_ordinary_company_has_no_statement():
    assert B.read([(0, "Our revenue from operations grew in Fiscal 2026. The figures for the Financial Year 2025-26 "
                       "represent the restated results of our Company.")]) is None


def test_combined_meaning_something_else_is_ignored():
    assert B.read([(0, "The figures for the Financial Year 2025-26 represent the combined results of our "
                       "Company and its wholly owned subsidiary."),
                   (1, "The combined holding of the Promoters is 72%. Our Company was formerly a proprietorship.")]) is None


def test_predecessor_mentioned_without_years_is_ignored():
    assert B.read([(0, "Our Company acquired the business of the erstwhile proprietorship concern with effect from "
                       "March 31, 2026. This may affect the comparability of certain KPIs.")]) is None


def test_partnership_and_fiscal_wording():
    found = B.read([(3, "The figures for Fiscal 2024 represent the financial results of the erstwhile partnership firm.")])
    assert found == {"predecessorYears": [2024], "combinedYears": [], "predecessor": "partnership firm", "page": 4}


def test_firm_named_in_another_sentence_is_not_the_earlier_business():
    assert B.read([(0, "The figures for Fiscal 2024 represent the combined results of our Company and its "
                       "subsidiaries. Statutory auditors: R K & Co, a partnership firm.")]) is None


def test_a_range_of_years_gives_every_year_in_it():
    found = B.read([(0, "The figures for the Financial Years 2023-24 to 2025-26 represent the results of the "
                       "predecessor proprietorship business.")])
    assert found["predecessorYears"] == [2024, 2025, 2026]
    found = B.read([(0, "The figures for Fiscal 2023 to Fiscal 2025 represent the results of the erstwhile "
                       "partnership firm.")])
    assert found["predecessorYears"] == [2023, 2024, 2025]
