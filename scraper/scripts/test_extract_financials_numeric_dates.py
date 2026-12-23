"""
SME statements that head their columns with numeric dates (NO network). The header and row text is
copied from the final prospectuses named on each case (E-doc-sme-lakhs-no-figures).

Run:  cd scraper && python -m pytest scripts/test_extract_financials_numeric_dates.py -q
"""
import importlib.util
import os

HERE = os.path.dirname(__file__)
spec = importlib.util.spec_from_file_location("efp", os.path.join(HERE, "extract_financials_pdf.py"))
efp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(efp)


def statement(header, rows, title="Restated Statement of Profit and Loss"):
    return "\n".join([title, "(Amount in Rs. Lakhs)", header, rows])


def read(*pages):
    return efp.extract_from_texts(list(enumerate(pages)), segment="SME")["metrics"]


# Conceptia Technologies RHP p59: a part period, then three March year ends, digits split by pdfplumber.
def test_dotted_dates_and_split_digits():
    m = read(statement(
        "For the period/year ended\nParticulars Note No.\n30.06.2026 31.03.2026 31.03.2025 31.03.2024",
        "Revenue from operations (net) 27 1 ,604.73 9 ,178.14 6 ,219.53 6 ,819.25"))
    assert m["revenue"] == {2026: 9178.14, 2025: 6219.53, 2024: 6819.25}


# ECO Fuel RHP p59: "31-Mar-" with the two-digit years on the next line; FY2024 is the figure a
# reader sees as profit 7.36 crore.
def test_month_name_dates_with_wrapped_years():
    m = read(statement(
        "Particulars Note Period Year Year Year\nNo. ended ended ended ended\n30-Sep-26 31-Mar- 31-Mar- 31-Mar-\n26 25 24",
        "(i) Revenue from operations 25 7441.43 9506.63 8102.62 7572.38\n"
        "(ix) Profit for the year (vii - viii) 753.91 1235.87 1226.12 736.10"))
    assert m["revenue"] == {2026: 9506.63, 2025: 8102.62, 2024: 7572.38}
    assert m["profit"] == {2026: 1235.87, 2025: 1226.12, 2024: 736.10}


# Maharaja Polyfab RHP p248: two-digit years, a note reference "IV-21" and a formula "(8-9)" in the rows,
# under a title that says "Profit & Loss" on other prospectuses (Maxwell p65).
def test_two_digit_years_note_and_formula_references():
    m = read(statement(
        "PARTICULARS Note\n30-09-26 31-03-26 31-03-25 31-03-24",
        "1 Revenue From Operations IV-21 3,298.44 5,617.00 2,348.69 1,850.41\n"
        "10 Profit/(Loss) for the Year (8-9) 664.38 1,065.92 287.44 82.03",
        title="Restated Statement of Profit & Loss"))
    assert m["revenue"] == {2026: 5617.00, 2025: 2348.69, 2024: 1850.41}
    assert m["profit"] == {2026: 1065.92, 2025: 287.44, 2024: 82.03}


# Johnsoncab RHP p81: the part period carries its own year beside the bare March years.
def test_part_period_date_beside_bare_years():
    m = read(statement(
        "For the period ended As at 31st March,\nParticulars on August 31,2026 2026 2025 2024",
        "Revenue from Operations 11,303.62 21,047.41 13,979.13 8,833.89"))
    assert m["revenue"] == {2026: 21047.41, 2025: 13979.13, 2024: 8833.89}


# ECO Fuel RHP p102: a working-capital table with the years in the opposite order, whose funding row
# is labelled "Net Worth". It was read as net worth with the years swapped.
def test_ascending_dated_table_is_not_read_as_net_worth():
    pnl = statement("30.09.2026 31.03.2026 31.03.2025 31.03.2024",
                    "Revenue from operations 7441.43 9506.63 8102.62 7572.38")
    capital = "\n".join(["31-Mar-24 31-Mar-25 31-Mar-26 30-Sept-26", "Particulars",
                         "Net Worth 4,416.35 6,059.09 6,955.53 7,825.34"])
    assert "netWorth" not in read(pnl, capital)


# Fail closed: dates in a sentence are not a column header, and an unordered header is not guessed.
def test_prose_or_unordered_dates_give_nothing():
    row = "Revenue from operations 100.00 200.00 300.00"
    assert read(statement("We restated 31.03.2026 31.03.2025 31.03.2024 as follows", row)) == {}
    assert read(statement("31.03.2024 31.03.2026 31.03.2025", row)) == {}


# Appl Containers RHP p156 and p488 print different net worth for the year before: neither is stored.
def test_two_disagreeing_net_worth_tables_give_no_net_worth():
    pnl = statement("31.03.2026 31.03.2025 31.03.2024", "Revenue from operations 11756.38 32581.96 24394.14")
    kpi = "Net Worth (20) (in Lakhs) 9,670.22 9,347.79 2,453.46 (2,738.20)"
    later = "Net worth 9,347.79 8,757.26 3,565.60"
    assert "netWorth" not in read(pnl, later, kpi)
    peers = "Net Worth (in Lakhs) 9,347.79 6,299.50 12,327.07"
    assert read(pnl, later, peers)["netWorth"] == {2026: 9347.79, 2025: 8757.26, 2024: 3565.60}
