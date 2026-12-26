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


@pytest.mark.parametrize("heading", [
    "March 31, 2026 (12 months) March 31, 2025 (12 months) March 31, 2024 (12 months)",
    "period ended March 31, 2026 period ended March 31, 2025 period ended March 31, 2024",
    "Twelve months ended March 31, 2026 Twelve months ended March 31, 2025 Twelve months ended March 31, 2024",
])
def test_full_year_wording_is_not_a_part_period(heading):
    assert _read(heading, [120.67, 110.0, 100.0]) == VALUES


def _words(part_x):
    words = []
    for top, row in ((10, [(300, "March"), (320, "31,"), (335, "2026"), (380, "March"), (400, "31,"), (415, "2025"),
                           (460, "March"), (480, "31,"), (495, "2024")]),
                     (20, [(part_x, "September"), (part_x + 40, "30,"), (part_x + 55, "2026")])):
        words += [(x, x + 12, top, top + 6, text) for x, text in row]
    return {0: words}


def _read_placed(part_x, cells):
    row = " ".join("%.2f" % c for c in cells)
    page = (TITLE + "Particulars March 31, 2026 March 31, 2025 March 31, 2024\nSeptember 30, 2026\n"
            "Revenue from operations %s\nTotal income %s\n" % (row, row))
    return extract_from_texts([(0, page)], segment="SME", words_by_page=_words(part_x))["metrics"].get("revenue")


def test_part_date_placed_left_of_the_years_reads():
    assert _read_placed(180, [66.0, 120.67, 110.0, 100.0]) == VALUES


def test_part_date_placed_right_of_the_years_shifts_nothing():
    assert _read_placed(540, [120.67, 110.0, 100.0, 66.0]) in (VALUES, None)
