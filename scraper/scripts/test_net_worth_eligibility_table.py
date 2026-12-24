"""E-sme-sub-zero item 2: Appl Containers' page kept the draft's 54.84 Cr net worth. The final
prospectus' eligibility page (adjusted net worth) was read as the figure, contradicted the KPI table,
and both were dropped. The balance sheet's own figures are the ones to read."""
import json
import os

import extract_financials_pdf as fin

FIXTURE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "tests", "fixtures", "extractor",
                       "appl-containers-rhp-net-worth-pages.json")


def _pages():
    with open(FIXTURE, encoding="utf-8") as fh:
        return [(int(i), text) for i, text in json.load(fh)["pages"]]


def test_the_balance_sheet_net_worth_is_read_not_the_eligibility_pages():
    out = fin.extract_from_texts(_pages())
    assert out["metrics"]["netWorth"] == {2026: 9347.79, 2025: 2453.46, 2024: -2738.2}


def test_a_small_net_worth_the_balance_sheet_does_not_print_is_still_refused():
    pages = [(i, t.replace("Total Equity", "Total Capital Employed")) for i, t in _pages()]
    assert fin.extract_from_texts(pages)["metrics"].get("netWorth") != {2026: 9347.79, 2025: 2453.46, 2024: -2738.2}
