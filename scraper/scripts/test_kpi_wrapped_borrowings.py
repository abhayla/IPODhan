"""A borrowings row of a KPI table that runs over from the page before, which holds its column heading.
Page text copied from the Harit Industries RHP (end of p30, p31 summary of KPIs, p332 balance sheet)."""
import kpi_table

HEADING = """Particulars For the period For the year ended
August 31, 2026 March 31, 2026 March 31, 2025 March 31, 2024
1. Share Capital 1,483.20 1,483.20 100.00 100.00
2. Net Worth 7,038.36 6,367.70 3,917.69 2,700.26
4. Profit after Tax 670.66 1,410.01 1,217.43 734.70
5. Basic EPS (in ₹)* 4.52 9.97 8.70 5.25
27"""

SUMMARY = """(Rs in lakhs, unless otherwise stated)
6. Diluted EPS (in ₹) * 4.52 9.97 8.70 5.25
7. Net Asset Value per 47.45 42.93 27.98 19.29
Equity Share (in ₹)**
8. Total Borrowings (as 8,277.54 7,970.96 5,747.65 6,566.02
per balance sheet)"""

BALANCE_SHEET = """Annexure I - Restated Consolidated Statement of Assets and Liabilities
(All amounts in INR lakhs, unless otherwise stated)
Annexure As at As at As at As at
PARTICULARS V
Note August 31, 2026 March 31, 2026 March 31, 2025 March 31, 2024
Non Current Liabilities
Long term borrowings 5 3,469.11 3,734.65 1,121.12 1,449.60
Current Liabilities
Short term borrowings 7 4,808.43 4,236.31 4,626.53 5,116.42"""

WANT = {"2026-08-31": 82.78, "2026-03-31": 79.71, "2025-03-31": 57.48, "2024-03-31": 65.66}


def borrowings(*pages):
    return {r["periodEnd"]: r["totalBorrowing"] for r in kpi_table.period_rows(list(pages))[0] if "totalBorrowing" in r}


def test_a_total_borrowings_row_headed_on_the_page_before_is_read():
    assert borrowings((30, HEADING), (31, SUMMARY), (332, BALANCE_SHEET)) == WANT


def test_one_printing_alone_still_gives_no_figure():
    assert borrowings((30, HEADING), (31, SUMMARY)) == {}


def test_a_figure_the_balance_sheet_does_not_add_up_to_is_not_filed():
    assert borrowings((30, HEADING), (31, SUMMARY.replace("8,277.54 7,970.96 5,747.65 6,566.02", "8,000.00 7,000.00 5,000.00 6,000.00")), (332, BALANCE_SHEET)) == {}


def test_a_carried_heading_is_not_trusted_against_a_balance_sheet_with_no_dates():
    undated = BALANCE_SHEET.replace("Note August 31, 2026 March 31, 2026 March 31, 2025 March 31, 2024\n", "")
    assert borrowings((30, HEADING), (31, SUMMARY), (332, undated)) == {}
