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


def ratio(*lines):
    page = "\n".join(("RESTATED STATEMENT OF RATIO ANALYSIS",) + lines)
    return financial_ratios.read_ratio([(0, page)], "current_ratio", (2026, 3, 31))["value"]


@pytest.mark.parametrize("sentence", [
    "Tax Expense has increased by 41.60 % from Rs 297.47 lakhs for FY 2024-25 to Rs 421.23 lakhs for FY 2025-26.",
    "The ratios for the quarter ended 30 June 2026 are computed on unannualised figures, comparative ratios for the year ended 31 March 2026 are",
])
def test_a_sentence_naming_two_dates_does_not_order_the_columns(sentence):
    assert ratio(sentence, "Current Ratio 1.55 1.53") is None


def test_a_sentence_is_not_passed_to_reach_another_tables_heading():
    assert ratio("Particulars 31-03-2026 31-03-2025 % change", "Trade ratio 2.00 1.00",
                 "These ratios for 31-03-2025 are not comparable with 31-03-2024 figures.",
                 "Current Ratio 1.23 0.90") is None


def test_words_after_the_last_date_do_not_hide_a_heading():
    assert ratio("Particulars 31-03-2026 31-03-2025 % change",
                 "Trade ratio 2.00 1.00",
                 "31-03-2025 31-03-2024 % change compared to previous year",
                 "Current Ratio 1.23 0.90 36.67%") is None


@pytest.mark.parametrize("heading", ["31.03.26 31.03.25", "31/03/26 31/03/25",
                                     "For the year ended March 31, 2026 For the year ended March 31, 2025"])
def test_a_heading_with_two_digit_years_or_heading_words_is_read(heading):
    assert ratio(heading, "Current Ratio 1.55 1.53") == 1.55


@pytest.mark.parametrize("sentence", [
    "Between Fiscal 2025 and Fiscal 2026, EBITDA increased by 43.10% on higher sales.",
    "Our revenue grew between March 31, 2025 and March 31, 2026",
    "Fiscal 2025 to Fiscal 2026 saw our margins improve.",
])
def test_a_sentence_with_only_and_or_to_between_its_dates_is_not_a_heading(sentence):
    assert ratio("Particulars 31-03-26 31-03-25", "Trade ratio 2.00 1.00", sentence,
                 "Current Ratio 1.55 1.53") is None
