"""Each column takes its year from its own heading (row E-column-year-by-position)."""
import pytest

from extract_financials_pdf import extract_from_texts

VALUES = {2026: 120.67, 2025: 110.0, 2024: 100.0}
TITLE = "Restated Consolidated Statement of Profit and Loss, Key Performance Indicators\n(₹ in lakhs)\n"


def _read(heading, cells):
    row = " ".join("%.2f" % c for c in cells)
    page = TITLE + "Particulars %s\nRevenue from operations %s\nTotal income %s\n" % (heading, row, row)
    return extract_from_texts([(0, page)], segment="SME")["metrics"].get("revenue")


@pytest.mark.parametrize("heading", [
    "March 31, 2026 March 31, 2025 March 31, 2024 September 30, 2026",
    "31 March 2026 31 March 2025 31 March 2024 30 September 2026",
    "31st March 2026 31st March 2025 31st March 2024 30th September 2026",
])
def test_part_period_right_of_the_years_shifts_nothing(heading):
    assert _read(heading, [120.67, 110.0, 100.0, 66.0]) in (VALUES, None)


@pytest.mark.parametrize("heading", [
    "March 31, 2026 March 31, 2025 March 31, 2024 September 30, 2026 September 30, 2025",
    "31 March 2026 31 March 2025 31 March 2024 30 September 2026 30 September 2025",
])
def test_two_part_periods_right_of_the_years_shift_nothing(heading):
    assert _read(heading, [120.67, 110.0, 100.0, 66.0, 55.0]) in (VALUES, None)


@pytest.mark.parametrize("heading", [
    "March 31, 2024 March 31, 2025 March 31, 2026",
    "31 March 2024 31 March 2025 31 March 2026",
    "Fiscal 2024 Fiscal 2025 Fiscal 2026",
    "FY 2024 FY 2025 FY 2026",
    "FY 2023-24 FY 2024-25 FY 2025-26",
])
def test_years_printed_oldest_first_keep_their_own_figure(heading):
    assert _read(heading, [100.0, 110.0, 120.67]) == VALUES


def test_part_period_left_of_the_years_still_reads():
    heading = "September 30, 2026 March 31, 2026 March 31, 2025 March 31, 2024"
    assert _read(heading, [66.0, 120.67, 110.0, 100.0]) == VALUES


def test_years_in_no_order_are_refused():
    assert _read("Fiscal 2026 Fiscal 2024 Fiscal 2025", [120.67, 100.0, 110.0]) is None
