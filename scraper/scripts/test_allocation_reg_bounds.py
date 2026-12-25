"""E-upcoming-28dec-complete: the category split is judged by the SEBI bounds (spec 1.3 field 50), so
Shriram Food's QIB 1% / NII 29% / retail 70% is read instead of being refused for "QIB < 50".

The advert lines are Shriram Food Industry's, Business Standard 22 Dec 2026 (nsearchives RATIOS_SFIL.zip).
"""
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from extract_filing import check_allocation, run  # noqa: E402

ADVERT = ("THE OFFER IS BEING MADE THROUGH THE BOOK BUILDING PROCESS IN ACCORDANCE WITH REGULATION 6(1) "
          "OF THE SEBI ICDR REGULATIONS.\n"
          "• QIB PORTION: NOT MORE THAN 1% OF THE NET OFFER • NON-INSTITUTIONAL PORTION: NOT LESS THAN "
          "29% OF THE NET OFFER\n"
          "• RETAIL INDIVIDUAL PORTION: NOT LESS THAN 70% OF THE NET OFFER • EMPLOYEE RESERVATION "
          "PORTION: UP TO 1,00,000 EQUITY SHARES.\n")

RHP = ("not more than 1% of the Net Offer shall be available for allocation on a proportionate basis "
       "to QIBs. not less than 29% of the Net Offer shall be available for allocation to "
       "Non-Institutional Bidders and not less than 70% of the Net Offer shall be available for "
       "allocation to Retail Individual Bidders.")


@pytest.mark.parametrize("doc_type,text", [("PRICE_BAND_AD", ADVERT), ("RHP", RHP)])
def test_a_lower_qib_portion_is_read(doc_type, text):
    fields = run([(0, text)], doc_type, "shriram.pdf")["fields"]
    assert [fields[k]["value"] for k in ("qib_pct", "nii_pct", "retail_pct")] == [1.0, 29.0, 70.0]


@pytest.mark.parametrize("split", [(50, 15, 35), (1, 29, 70), (40, 25, 35), (75, 15, 10), (90, 7, 3)])
def test_splits_the_regulations_allow_pass(split):
    assert check_allocation(*split)[0] is True


@pytest.mark.parametrize("split", [
    (65, 15, 20),   # over the 6(1) cap and under the 6(2) floor
    (50, 10, 40),   # NII under its 6(1) floor
    (50, 30, 20),   # retail under its 6(1) floor
    (75, 10, 15),   # 6(2) retail over its cap
    (50, 15, 20),   # not the whole net offer
    (50, 15, 45),   # more than the whole net offer
])
def test_splits_no_regulation_allows_are_refused(split):
    passed, detail = check_allocation(*split)
    assert passed is False, detail
