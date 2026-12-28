"""E-balance-ratio-missed-9: rows printed in current filings that the financial readers missed.

Every row below is copied from the named filing's text.
"""
import kpi_table as K
import kpi_table_layout as L
from extract_financials_pdf import extract_from_texts


def _metrics(*pages):
    return extract_from_texts(list(enumerate(pages)))["metrics"]


# Krishna Buildspace RHP p277, with the rupee glyph blanked as extract_filing does.
KRISHNA = """Key Performance Indicators
Particulars Fiscal 2026 Fiscal 2025 Fiscal 2024
Revenue from Operations(1)   in million 2,558.14 1,832.87 1,720.83
Total Income(2)   in million 2,569.03 1,845.33 1,727.56
EBITDA(3)   in million 425.10 284.14 225.20
Net Worth(10)   in million 816.20 460.73 297.95"""


def test_a_units_column_without_its_rupee_glyph_is_still_a_units_column():
    metrics = _metrics(KRISHNA)
    assert metrics["ebitda"] == {2026: 425.1, 2025: 284.14, 2024: 225.2}
    assert metrics["netWorth"] == {2026: 816.2, 2025: 460.73, 2024: 297.95}


# Conceptia RHP p59: an AS statement prints "Total revenue" for revenue plus other income.
CONCEPTIA = """RESTATED CONSOLIDATED STATEMENT OF PROFIT AND LOSS
(Rs. in Lakhs)
Particulars 31.03.2026 31.03.2025 31.03.2024
31 March 2026 31 March 2025 31 March 2024
Revenue from operations (net) 27 9,178.14 6,219.53 6,819.25
Other income 28 56.15 124.06 61.00
Total revenue 9,234.29 6,343.59 6,880.25
Profit/(loss) for the year 602.99 179.04 312.84"""


def test_total_revenue_is_total_income_when_revenue_and_other_income_add_up_to_it():
    assert _metrics(CONCEPTIA)["totalIncome"] == {2026: 9234.29, 2025: 6343.59, 2024: 6880.25}


def test_total_revenue_that_is_not_the_sum_is_not_total_income():
    assert "totalIncome" not in _metrics(CONCEPTIA.replace("9,234.29", "9,534.29"))


# Sagar Defence RHP p398: net worth was negative in Fiscal 2024.
SAGAR = """Key Performance Indicators
(in millions)
Particulars Fiscal 2026 Fiscal 2025 Fiscal 2024
Revenue from operations 2,545.88 1,038.77 395.01
Net Worth 4,514.42 2,679.78 (14.37)"""


def test_a_turn_from_negative_to_positive_net_worth_is_not_a_misread():
    assert _metrics(SAGAR)["netWorth"] == {2026: 4514.42, 2025: 2679.78, 2024: -14.37}


def test_a_positive_net_worth_step_that_large_is_still_refused():
    assert "netWorth" not in _metrics(SAGAR.replace("(14.37)", "14.37"))


def test_a_footnote_mark_in_the_oldest_column_is_not_a_negative_net_worth():
    for tail in ("- (1)", "(1)"):
        assert "netWorth" not in _metrics(SAGAR.replace("(14.37)", tail))


# Conceptia RHP p228: the pre-bonus row does not say so; the row beside it says it is after the bonus.
NAV_PAGE = """Restated ratios for the year ended March 31
Particulars 31 March 2026 31 March 2025 31 March 2024
Net Asset Value Per Share (based on equity shares outstanding at the end of the year) 482.83 350.30 309.00
Net Asset Value Per Share (based on number of equity shares after giving effect to bonus) 30.18 21.89 19.31"""


def _values(pages, key):
    return sorted({r[2] for r in K._rows(pages) if r[0] == key and r[1] == (2026, 3, 31)})


def test_the_nav_row_beside_an_after_bonus_row_is_the_one_before_the_bonus():
    assert _values([(0, NAV_PAGE)], "nav") == [30.18]


def test_a_single_nav_row_is_still_read():
    assert _values([(0, NAV_PAGE.rsplit("\n", 1)[0])], "nav") == [482.83]


# Maharaja Polyfab p172: an industry report's analysis of "audited financials provided by the company"
# prints other figures than the restated ones.
INDUSTRY = """Financial Performance Analysis
Particulars Fiscal 2026 Fiscal 2025 Fiscal 2024
ROCE (%) 34.24 24.37 16.93
Source: Audited Financials as provided by the company."""


def test_an_industry_report_table_of_unrestated_financials_is_not_read():
    assert _values([(0, INDUSTRY)], "roce") == []
    assert _values([(0, INDUSTRY.split("\nSource")[0])], "roce") == [34.24]


def _total(page, value, line, statutory):
    return ("totalBorrowing", (2026, 3, 31), value, None, page, line, "Total Borrowings", True, statutory)


# Supreet Chemicals: the reconciliation on p337 is read from positions; the balance sheet p245 has the two rows.
def test_a_position_read_total_that_the_balance_sheet_rows_add_up_to_stands():
    sheet = ("totalBorrowing", (2026, 3, 31), 193.35, None, 244, 30, "Borrowings + Borrowings", True, True)
    figures, _ = K._borrowing_figures([sheet, _total(336, 193.35, ("pos", 30), True)])
    assert figures[((2026, 3, 31), None)]["value"] == 193.35


def test_a_position_read_total_the_balance_sheet_does_not_add_up_to_is_not_read():
    sheet = ("totalBorrowing", (2026, 3, 31), 193.35, None, 244, 30, "Borrowings + Borrowings", True, True)
    assert K._borrowing_figures([sheet, _total(336, 190.0, ("pos", 30), True)])[0] == {}


def test_two_position_reads_without_a_balance_sheet_prove_nothing():
    reads = [_total(336, 193.35, ("pos", 30), True), _total(340, 193.35, ("pos", 8), True)]
    assert K._borrowing_figures(reads)[0] == {}
