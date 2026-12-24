"""E-ratio-year-shift, 26 Dec: two heading layouts. Rows copied from the filings named."""
import financial_ratios

# Ujin Pharma RHP page 445.
UJIN = """Note 49: Analytical Ratios
Ratios Formula As at As at As at As at Change in % Change in % Change in % Reason for variation in Reason for variation in
June 30, 2026 March 31, 2026 March 31, 2025 March 31, 2024 in Jun'26* in Mar'26 in Mar'25 March'26 March'25
Current ratio Current assets 1.21 1.19 1.18 1.28 1.68% 0.52% -7.94%
Inventory turnover ratio Revenue from Operations (Net) 6.70 16.97 25.79 17.37 -60.52% -34.18% 48.43%"""

# K K Silk Mills page 204.
KK = """There are no contingent liabilities as on the balance sheet date June 30 2025, March 31 2025, March 31 2024, and March 31 2023.
RESTATED STATEMENT OF RATIO ANALYSIS
Year Year Year
For the
Ended Ended Ended
Ratio Numerator Denominator Period Ended
March 31, March 31, March 31,
June 30, 2025
2025 2024 2023
(e) Inventory turnover Cost of Goods Sold or Average
3.13 2.70 2.85 2.73
ratio Sales Inventory"""


def value(page, key, latest):
    return financial_ratios.read_ratio([(0, page)], key, latest)["value"]


def test_change_column_captions_after_the_dates_are_not_columns():
    assert value(UJIN, "current_ratio", (2026, 3, 31)) == 1.19
    assert value(UJIN, "inventory_turnover", (2026, 3, 31)) == 16.97


def test_a_part_period_on_its_own_line_leads_the_wrapped_year_ends():
    assert value(KK, "inventory_turnover", (2025, 3, 31)) == 2.70


def test_an_older_date_on_its_own_line_is_not_put_in_front():
    page = KK.replace("June 30, 2025\n", "June 30, 2022\n")
    assert value(page, "inventory_turnover", (2025, 3, 31)) is None


def test_one_wrapped_year_end_shows_no_order_so_nothing_leads_it():
    page = """RESTATED STATEMENT OF RATIO ANALYSIS
As at
March 31,
June 30, 2025
2025
Current Ratio 1.10 1.55 40.91%"""
    assert value(page, "current_ratio", (2025, 3, 31)) is None


def test_a_whole_date_above_the_wrapped_heading_is_not_put_in_front():
    page = KK.replace("June 30, 2025\n", "").replace("Year Year Year", "June 30, 2025\nYear Year Year")
    assert value(page, "inventory_turnover", (2025, 3, 31)) is None


def test_a_trailing_month_year_column_without_in_is_kept():
    page = """RESTATED STATEMENT OF RATIO ANALYSIS
Particulars 31 March 2026 31 March 2025 March 2024
Current Ratio - 1.55 1.20"""
    assert value(page, "current_ratio", (2026, 3, 31)) is None
