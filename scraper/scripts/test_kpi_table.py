"""Document reading 4a: per-period ratios and balance-sheet totals. Page text copied from real documents
(Kratikal Tech RHP p129/p177, Appl Containers RHP p154/p155, Technocrats RHP p154 peer table)."""
import pytest

import kpi_table
import kpi_table as k

KRATIKAL = """Details of KPIs as for the financial years ended March 31, 2026 on consolidated basis:
Financial KPIs
For the fiscal ended
Particulars
March 31,2026 March 31, 2025 March 31, 2024
Return on Equity (RoE) (%) 34.95% 43.13% 66.29%
Debt-Equity Ratio (times) 0.00 0.00 0.00"""

KRATIKAL_AGAIN = """Financial KPIs
For the fiscal ended
Particulars
March 31, 2026 March 31, 2025 March 31, 2024
Return on Equity (RoE) (%) 34.95% 43.13% 66.29%"""

PEER = """Key Financial Performance Jyoti CNC Automation LTD
March 31, 2026 March 31, 2025 March 31, 2024
Return on Equity (RoE) (%) 16.71% 20.40% 16.07%"""

STUB = """For the period
For the Year ended on March 31
Particulars ended
June 30, 2026 2026 2025 2024
NAV per Equity Share (19) 70.44 69.74 19.63 -21.91"""


def rows(*pages):
    return kpi_table.period_rows(list(enumerate(pages)))[0]


def test_two_places_that_agree_are_kept_with_their_quote_and_pages():
    out = rows(KRATIKAL, KRATIKAL_AGAIN)
    assert [r["periodEnd"] for r in out] == ["2026-03-31", "2025-03-31", "2024-03-31"]
    assert [r["roe"] for r in out] == [34.95, 43.13, 66.29]
    assert out[0]["cells"]["roe"] == {"page": 0, "secondPage": 1, "quote": "Return on Equity (RoE) (%) 34.95% 43.13% 66.29%"}


def test_a_figure_printed_once_stays_blank():
    assert all("debtToEquity" not in r for r in rows(KRATIKAL, KRATIKAL_AGAIN))


def test_two_places_that_differ_stay_blank():
    out = rows(KRATIKAL, KRATIKAL_AGAIN.replace("34.95%", "43.95%"))
    assert [r["periodEnd"] for r in out if "roe" in r] == ["2025-03-31", "2024-03-31"]


def test_a_listed_peer_table_is_not_the_issuers_figures():
    assert rows(PEER, PEER) == []


def test_part_year_column_keeps_its_own_period_end():
    out = rows(STUB, STUB)
    assert [(r["periodEnd"], r["partYear"], r["fiscalYear"], r["nav"]) for r in out][:2] == [
        ("2026-06-30", True, 2027, 70.44), ("2026-03-31", False, 2026, 69.74)]


def test_a_row_with_a_missing_cell_is_refused_not_shifted():
    broken = KRATIKAL_AGAIN.replace("43.13% 66.29%", "66.29%")
    assert rows(broken, broken) == []


BALANCE = "Restated Statement of Assets and Liabilities\n" + """Statement of assets and liabilities
(Rs in lakhs)
Particulars March 31, 2026 March 31, 2025
Total assets 1,000.00 900.00
Total liabilities 1,400.00 500.00"""


def test_liabilities_above_assets_drop_both_for_that_year():
    out = rows(BALANCE, BALANCE)
    # The year with nothing left has no row at all.
    assert [(r["periodEnd"], r["totalAssets"], r["totalLiabilities"]) for r in out] == [("2025-03-31", 9.0, 5.0)]


def test_money_without_a_stated_unit_is_not_read():
    bare = BALANCE.replace("(Rs in lakhs)\n", "")
    assert rows(bare, bare) == []


# Appl Containers RHP p154: negative net worth makes FY2024 returns meaningless; FY2025 RoE -3646.43% is
# outside what any page should print.
DEEP = """Particulars March 31, 2025 March 31, 2024
Return on Equity (RoE) (%) -3646.43% -64.71%
NAV per Equity Share 19.63 -21.91
Return on Net Worth (%) 211.60% -95.66%"""


def test_returns_on_negative_net_worth_or_beyond_sane_bounds_stay_blank():
    out = rows(DEEP, DEEP)
    by_period = {r["periodEnd"]: r for r in out}
    assert "roe" not in by_period["2025-03-31"] and by_period["2025-03-31"]["ronw"] == 211.6
    assert "roe" not in by_period["2024-03-31"] and "ronw" not in by_period["2024-03-31"]
    assert by_period["2024-03-31"]["nav"] == -21.91


# Oneindig RHP p227: the figure before the bonus issue is not the current one.
def test_a_pre_bonus_net_asset_value_is_not_read():
    page = """Particulars March 31, 2026 March 31, 2025
Net Asset Value Per Share (Rs) (Pre Bonus Issue) 25.67 18.40"""
    assert rows(page, page) == []


# Page shapes below are copied from the period-figure answer set (tests/doc-readers/period-figures).

# Annu Projects prospectus p67: each column's year wraps to the next line.
WRAPPED = "Restated Statement of Assets and Liabilities\n" + """Annu Projects Limited
(in Rs million)
Particulars As at March 31, As at March 31, 2025 As at March 31,
2026 (Consolidated) 2024
(Standalone) (Consolidated)
Total Assets 3,418.23 2,333.66 1,613.39"""


def test_years_wrapped_under_their_months_keep_column_order():
    out = rows("ANNU PROJECTS LIMITED", WRAPPED, WRAPPED)
    assert [(r["periodEnd"], r["totalAssets"]) for r in out] == [
        ("2026-03-31", 341.82), ("2025-03-31", 233.37), ("2024-03-31", 161.34)]


# Govindah Nutrition RHP p258: dashed dates.
DASHED = "Restated Statement of Assets and Liabilities\n" + """(Rs. in Lakhs)
PARTICULARS 31-03-2026 31-03-2025
(b) Reserves & Surplus A 2,720.05 2,099.21
Reserves and Surplus 2,720.05 2,099.21"""


def test_dashed_month_end_dates_head_columns():
    assert [r["reserves"] for r in rows(DASHED, DASHED)] == [27.2, 20.99]


# Gujarat Victory Forgings p135: Basis for Issue Price lists the periods down the side.
DOWN = """4. Return on Net Worth (RoNW):
Period Return on Net Worth (%) Weights
Weighted Average 28.81
Fiscal 2026 37.19 3
Fiscal 2025 23.42 2"""

ACROSS = """Particulars March 31, 2026 March 31, 2025
Return on Net Worth (%) 37.19 23.42"""


def test_a_table_with_periods_down_the_side_is_a_second_place():
    assert [(r["periodEnd"], r["ronw"]) for r in rows(DOWN, ACROSS)] == [
        ("2026-03-31", 37.19), ("2025-03-31", 23.42)]


# Vectras Enprocon RHP p56.
SHEET = "Restated Statement of Assets and Liabilities\n" + """(Rs in lakhs)
Particulars March 31, 2026 March 31, 2025
I. EQUITY AND LIABILITIES:
TOTAL 7,493.52 4,649.54
II. ASSETS:
TOTAL 7,493.52 4,649.54"""


def test_the_two_balance_sheet_totals_are_total_assets():
    assert [r["totalAssets"] for r in rows(SHEET)] == [74.94, 46.5]


def test_two_equal_total_rows_of_a_note_are_not_total_assets():
    # CSM Technologies p357 shape: a segment note, no balance sheet side headings.
    note = """(Rs in lakhs)
Segment assets and liabilities
Particulars March 31, 2026 March 31, 2025
Total 19,924.42 19,671.05
Total 19,924.42 19,671.05"""
    assert rows(note) == []


STATUTORY = """Particulars March 31, 2026 March 31, 2025
Trade payables turnover ratio 4.10 3.90
Return on equity ratio 34.95% 43.13%"""


def test_a_statutory_ratio_row_confirms_an_equal_figure():
    assert [r["roe"] for r in rows(KRATIKAL, STATUTORY)] == [34.95, 43.13]


def test_statutory_rows_alone_never_give_a_figure():
    assert rows(STATUTORY, STATUTORY) == []


def test_a_differing_statutory_row_neither_confirms_nor_refuses():
    other = STATUTORY.replace("34.95%", "30.00%")
    assert "2026-03-31" not in [r["periodEnd"] for r in rows(KRATIKAL, other) if "roe" in r]
    assert [r["roe"] for r in rows(KRATIKAL, KRATIKAL_AGAIN, other) if "roe" in r] == [34.95, 43.13, 66.29]


# Dhaval Packaging p248: the statement page is headed by the issuer's own name.
OWN_NAME = "Restated Statement of Assets and Liabilities\n" + """Dhaval Packaging Limited
(formerly known as Dhaval Packaging Private Limited)
INR in Lakhs
Particulars As at 31.03.2026 As at 31.03.2025
Total Equity and Liabilities 6,642.35 4,789.29"""


def test_the_issuers_own_name_over_a_statement_is_not_a_peer_table():
    assert [r["totalAssets"] for r in rows("DHAVAL PACKAGING LIMITED", OWN_NAME, OWN_NAME)] == [66.42, 47.89]


def test_a_company_named_more_often_than_the_issuer_is_still_another_company():
    other = PEER.replace("Jyoti CNC Automation LTD", "Tata Consumer Products Limited")
    cover = "VISHWAS REFOILS & CONSUMER LIMITED\n" + "Sold to Tata Consumer Products Limited.\n" * 5
    assert rows(cover, other, other) == []


def test_a_subsidiary_of_the_issuer_is_another_company():
    other = PEER.replace("Jyoti CNC Automation LTD", "Wiscon Dalmia Technologies Limited")
    assert rows("WISCON INDUSTRIES LIMITED", other, other) == []


def test_a_down_table_under_another_measure_is_not_return_on_net_worth():
    table = """Return on Net Worth (RoNW)
Return on Capital Employed (%)
Fiscal 2026 18.20
Fiscal 2025 17.10"""
    pe = """Net asset value per Equity Share
Price to earnings ratio (P/E)
Fiscal 2026 18.20"""
    assert rows(table, table) == []
    assert rows(pe, pe) == []


def test_a_pre_bonus_down_table_is_not_net_asset_value():
    table = """Net Asset Value per Equity Share (pre-bonus)
Fiscal 2026 118.20
Fiscal 2025 97.10"""
    assert rows(table, table) == []


def test_a_narrowed_total_is_not_the_total():
    page = """(Rs in lakhs)
Particulars March 31, 2026 March 31, 2025
Total assets (Segment A) 6,642.35 4,789.29
Total debt (net of cash) 1,200.00 900.00"""
    assert rows(page, page) == []


def test_the_first_day_of_a_month_is_not_a_period_end():
    page = """(Rs in lakhs)
Particulars As at April 1, As at April 1,
2023 2022
Total assets 6,642.35 4,789.29"""
    assert rows(page, page) == []


def test_a_first_day_printed_on_the_year_line_is_not_a_period_end():
    page = """(Rs in lakhs)
Particulars As at March As at March As at April
31, 2025 31, 2024 1, 2023
Total assets 6,642.35 4,789.29 3,000.00"""
    assert rows(page, page) == []


def test_a_one_word_cover_name_is_not_trusted():
    other = PEER.replace("Jyoti CNC Automation LTD", "Reliance Industries Limited")
    assert rows("ANNU\nINDUSTRIES LIMITED", other, other) == []


def test_more_headings_of_another_measure_stop_a_down_table():
    for heading in ("Return on Average Equity (%)", "Price-to-Earnings", "P.E. Ratio", "E.P.S.", "Current Ratio",
                    "Capital Employed (%)", "NAV per share (prior to bonus issue)"):
        table = "Net Asset Value per Equity Share\n%s\nFiscal 2026 18.20" % heading
        assert rows(table, table) == [], heading


def test_more_narrowing_brackets_are_refused():
    for label in ("Total debt (net of cash, Rs in lakhs)", "Total debt (Rs in lakhs) (net of cash)",
                  "Total assets* (Segment A)", "Total assets [Segment A]", "Total borrowings (NC)"):
        page = "(Rs in lakhs)\nParticulars March 31, 2026 March 31, 2025\n%s 6,642.35 4,789.29" % label
        assert rows(page, page) == [], label
def test_a_return_printed_as_a_multiple_or_without_a_percent_sign_is_not_read():
    head = "Particulars March 31, 2026 March 31, 2025\n"
    assert rows(head + "Return on Equity (in times) 0.35 0.27", head + "Return on Equity (in times) 0.35 0.27") == []
    assert rows(head + "Return on Equity 0.35 0.27", head + "Return on Equity 0.35 0.27") == []
    pct = head + "Debt to Equity Ratio 25.92% 29.86%"
    assert rows(pct, pct) == []


# LCC Projects prospectus p222: a subsidiary's summary is not the issuer's statement.
def test_money_on_a_subsidiary_summary_page_is_not_read():
    page = """The financial information for Fiscal 2026, Fiscal 2025 and Fiscal 2024 of LCC Engineering Private Limited, as derived
from its audited standalone financial statements are as follows:
(in ₹ million)
Sr. No Particulars March 31, 2026 March 31, 2025 March 31, 2024
5. Total borrowings (including lease liabilities) 33.83 37.77 51.58"""
    assert rows(page, page) == []


# Augmont Enterprises prospectus p370: a subsidiary's balance sheet in the issuer's notes, under the issuer's name.
def test_a_subsidiary_balance_sheet_in_the_issuers_notes_is_not_the_issuers():
    page = """Augmont Enterprises Limited
Amount (INR) in millions unless otherwise stated
Balance sheet of Augmont Goldtech Private Limited as at 31 March 2025 & 31 March 2024 considered for Restated Consolidated Statements
Particulars
As at 31st March 2025 As at 31st March 2024
Total Assets 978.39 787.91
Total equity and liabilities 978.39 787.91"""
    assert rows("AUGMONT ENTERPRISES LIMITED", page) == []


def test_an_april_opening_column_is_never_a_period_end():
    one_line = """Restated Statement of Assets and Liabilities
(Rs in lakhs)
Particulars 31 March 2025 31 March 2024 01 April 2023
Total assets 6,642.35 4,789.29 3,000.00"""
    wrapped = """Restated Statement of Assets and Liabilities
(Rs in lakhs)
Particulars As at March As at March As at April
31, 31, 1,
2025 2024 2023
Total assets 6,642.35 4,789.29 3,000.00"""
    for page in (one_line, wrapped):
        assert all(r["periodEnd"] != "2023-04-30" for r in rows(page, page)), page


def test_a_company_named_between_a_down_heading_and_its_rows_is_not_the_issuer():
    table = """Net Asset Value per Equity Share
Tata Consumer Products Limited
Fiscal 2026 18.20
Fiscal 2025 17.10"""
    assert rows("VISHWAS REFOILS & CONSUMER LIMITED", table, table) == []


# Integris Medtech RHP p177: the KPI table of an unaudited pro forma is not the restated figure.
def test_a_pro_forma_table_is_not_read():
    page = """Key Performance Indicators based on Unaudited Pro Forma Consolidated Financial Information
Key performance Units March 31, 2026 March 31, 2025
Return on Equity (%) NA 4.45%"""
    page = page.replace("March 31, 2026 March 31, 2025\n", "March 31, 2026 March 31, 2025\nGross Margin (%) 43.65% 43.34%\n")
    assert rows(page, page) == []


# The rows-are-periods table of a pro forma set is refused like the rows-across one (E-roe-tile-blank).
def test_a_pro_forma_down_table_is_not_read():
    page = """Unaudited Pro Forma Consolidated Financial Information
Return on Net Worth (RoNW) (%)
Fiscal 2026 18.20
Fiscal 2025 4.45"""
    assert rows(page, page) == []
    assert rows(page.replace("Unaudited Pro Forma", "Restated"), page.replace("Unaudited Pro Forma", "Restated"))


# A pro forma table that runs onto the next page is still pro forma; a restated heading ends it.
def test_a_pro_forma_heading_at_the_end_of_the_page_before_still_applies():
    heading = "Unaudited Pro Forma Consolidated Financial Information"
    table = """Particulars March 31, 2026 March 31, 2025
Return on Equity (%) 6.10% 4.45%"""
    assert kpi_table.period_rows([(1, heading), (2, table), (3, heading), (4, table)])[0] == []
    restated = "Restated Consolidated Financial Information\n" + table
    assert kpi_table.period_rows([(1, heading), (2, restated), (3, heading), (4, restated)])[0]


# Integris Medtech RHP, page 66: the part year and its comparative stand before the three fiscal years,
# so the column dates run in neither direction.
COMPARATIVE_STUB_HEADING = [
    "The table below sets for the details of our total current and non-current borrowings as at the relevant dates:",
    "Particulars As at June 30, As at June 30, As at March 31, As at March 31, As at March 31,",
    "2026 2025 2026 2025 2024",
    "(₹ in million)",
    "Non-current 4,637.10 4,896.70 4,974.36 4,914.50 4,024.17",
]


def test_a_comparative_part_year_before_the_fiscal_years_is_dated():
    assert k._header_columns(COMPARATIVE_STUB_HEADING, 4, 5, 80, "integris medtech") == [
        (2026, 6, 30), (2025, 6, 30), (2026, 3, 31), (2025, 3, 31), (2024, 3, 31)]


def test_a_comparative_part_year_with_the_dates_printed_in_full_is_dated():
    lines = [COMPARATIVE_STUB_HEADING[0],
             "Particulars June 30, 2026 June 30, 2025 March 31, 2026 March 31, 2025 March 31, 2024",
             *COMPARATIVE_STUB_HEADING[3:]]
    assert k._header_columns(lines, len(lines) - 1, 5, 80, "integris medtech") == [
        (2026, 6, 30), (2025, 6, 30), (2026, 3, 31), (2025, 3, 31), (2024, 3, 31)]


@pytest.mark.parametrize("years", [
    "2026 2024 2026 2025 2024",  # the comparative is not the year before
    "2025 2024 2026 2025 2024",  # the part year does not come after the newest fiscal year
    "2026 2025 2026 2024 2023",  # a fiscal year is missing
])
def test_other_disordered_headings_stay_undated(years):
    lines = list(COMPARATIVE_STUB_HEADING)
    lines[2] = years
    assert k._header_columns(lines, 4, 5, 80, "integris medtech") is None
