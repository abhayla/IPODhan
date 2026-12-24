"""E-ratio-year-shift: a ratio takes its year from the column heading over it, never from a footnote.

The rows are copied from Maharaja Polyfab's prospectus, page 274 (Annexure IV-35).
"""
import pytest

import financial_ratios

PAGE = """RESTATED STATEMENT OF RATIO ANALYSIS Annexure - IV-35
Particulars 30-09-26 31-03-26 31-03-25 31-03-24
Current Ratio 1.68 1.53 1.23 0.90
Inventory turnover ratio 0.49 1.23 0.67 2.47
Percentage Change in Financial Ratios and Reasons for Variation
Particulars 30-09-26 31-03-26 Variation (%) * Reason *
Current Ratio 1.68 1.53 - -
Inventory turnover ratio * 0.49 1.23 - -
* The ratios for the six-month period ended 30 September 2026 are not comparable with ratios presented for the year ended on 31st March 2026.
Percentage Change in Financial Ratios and Reasons for Variation
Particulars 31-03-26 31-03-25 Variation (%) Reason
Current Ratio 1.53 1.23 24.39% -
Inventory turnover ratio 1.23 0.67 83.58%"""


@pytest.mark.parametrize("key,value", [("current_ratio", 1.53), ("inventory_turnover", 1.23)])
def test_the_latest_full_year_is_read_from_the_heading_with_two_digit_years(key, value):
    assert financial_ratios.read_ratio([(0, PAGE)], key, (2026, 3, 31))["value"] == value


def test_a_footnote_naming_two_dates_is_not_a_column_heading():
    page = "\n".join(["RESTATED STATEMENT OF RATIO ANALYSIS"] + PAGE.split("\n")[8:9] + ["Current Ratio 1.53 1.23 24.39% -"])
    got = financial_ratios.read_ratio([(0, page)], "current_ratio", (2026, 3, 31))
    assert got["value"] is None


def test_commentary_naming_two_years_does_not_order_the_columns():
    page = ("RESTATED STATEMENT OF RATIO ANALYSIS\n"
            "Tax Expense has increased by 41.60 % from ₹ 297.47 lakhs for FY 2024-25 to ₹ 421.23 lakhs for FY 2025-26.\n"
            "Current Ratio 1.55 1.53")
    assert financial_ratios.read_ratio([(0, page)], "current_ratio", (2026, 3, 31))["value"] is None
