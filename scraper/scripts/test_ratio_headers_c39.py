"""Column headings and ratio rows the reader left blank (row E-read-ratio-rows-2), on their real layouts.

Run:  cd scraper && python -m pytest scripts/test_ratio_headers_c39.py -q
"""
import kpi_table as K

PERIODS = [(2026, 6, 30), (2026, 3, 31), (2025, 3, 31), (2024, 3, 31)]


def columns(text, count=4):
    lines = text.split("\n")
    return K._header_columns(lines, len(lines) - 1, count, K._HEADER_LINES, "")


def test_a_day_before_the_next_month_belongs_to_that_month():
    # Alps Digital RHP p253.
    assert columns("30th September 31st March 31st March 31st March\nRatio Note\n2026* 2026 2025 2024\nrow") \
        == [(2026, 9, 30), (2026, 3, 31), (2025, 3, 31), (2024, 3, 31)]


def test_two_part_periods_then_the_fiscal_years():
    # Carlsberg RHP p76.
    assert columns("As of September 30 or for the six\nmonth periods ended As of March 31 or for the FY\n"
                   "Particulars 2026 2025 2026 2025 2024\nrow", 5) \
        == [(2026, 9, 30), (2025, 9, 30), (2026, 3, 31), (2025, 3, 31), (2024, 3, 31)]


def test_the_part_period_date_on_the_line_under_the_fiscal_years():
    # Swara Baby RHP p58.
    assert columns("Particulars Three months ended Fiscal 2026 Fiscal 2025 Fiscal 2024\nJune 30, 2026\nrow") == PERIODS


def test_a_part_date_and_bare_years_under_a_fiscal_heading():
    # Watrana RHP p164.
    assert columns("For the three\nmonths period Fiscal\nParticular\nended\nJune 30, 2026 2026 2025 2024\nrow") == PERIODS


def test_a_kpi_table_listing_coverage_and_current_ratio_is_not_the_statutory_note():
    window = "Debt to Equity Ratio 2.93 Debt Service Coverage Ratio 0.21 Current Ratio 1.44"
    assert not K.statutory_row(window, "KEY FINANCIAL INFORMATION " + window)
    assert K.statutory_row(window + " Trade payables turnover ratio 3.1", "")
    assert K.statutory_row(window, "Ratios Numerator Denominator " + window)


def test_the_equals_sign_of_a_column_formula_is_not_a_cell():
    assert K._values("(3) (₹ million) (C) = (A+B) 141.29 413.44 181.11", True) == [141.29, 413.44, 181.11]
