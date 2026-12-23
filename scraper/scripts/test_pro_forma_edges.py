"""E-kpi-pro-forma-edges, E-ronw-old-reader-pro-forma: a pro forma RoE or RoNW is never read."""
import extract_filing as ef
import kpi_table

HEADING = "Unaudited Pro Forma Consolidated Financial Information"
TABLE = """Particulars March 31, 2026 March 31, 2025
Return on Equity (%) 6.10% 4.45%"""


def rows(*pages):
    return kpi_table.period_rows(list(enumerate(pages, 1)))[0]


def carried(first_lines):
    second = first_lines + "\n" + TABLE
    return rows(HEADING, second, HEADING, second)


def test_a_data_row_saying_restated_does_not_end_the_carry_over():
    assert carried("Restated earnings per share (₹) 5.12 4.30") == []
    assert carried("Profit for the year, as restated 1,204.10 988.00") == []


def test_a_sentence_saying_restated_does_not_end_the_carry_over():
    assert carried("derived from the Restated Consolidated Financial Information and") == []
    assert carried("The adjustments are made to the Restated Financial Statements.") == []


def test_a_restated_table_heading_ends_the_carry_over():
    for heading in ("Restated Consolidated Financial Information", "SUMMARY OF RESTATED FINANCIAL STATEMENTS",
                    "Key Performance Indicators (Restated)",
                    # Horizon Industrial Parks DRHP p675 and p677.
                    "Restated Consolidated Financial Information are given below:", "On Restated basis"):
        assert carried(heading), heading


def test_a_row_labelled_pro_forma_is_refused():
    page = """Particulars March 31, 2026 March 31, 2025
Return on Equity (pro forma) (%) 6.10% 4.45%"""
    apart = lambda text: kpi_table.period_rows([(1, text), (3, text)])[0]  # no carry-over between them
    assert apart(page) == []
    assert apart(page.replace("(pro forma) ", ""))


RONW_TABLE = """Return on Net Worth
Fiscal 2026 18.20% 3
Fiscal 2025 4.45% 2
Weighted Average Return on Net Worth is 12.70%"""
WEIGHTED = "WEIGHTED AVERAGE RETURN ON NET WORTH FOR THE LAST THREE FISCALS IS 12.70%"


def ad(*pages):
    emit = ef.Emitter("PRICE_BAND_AD")
    ef.extract_price_band_ad(list(enumerate(pages, 1)), emit)
    return emit.fields["ronw_by_fy"]["value"], emit.fields["weighted_average_ronw"]["value"]


def test_the_advert_reader_takes_a_restated_return_table():
    assert ad("Restated Consolidated Financial Information\n" + RONW_TABLE + "\n" + WEIGHTED) == (
        {"2026": 18.2, "2025": 4.45}, 12.7)


def test_the_advert_reader_refuses_a_pro_forma_return_table():
    assert ad(HEADING + "\n" + RONW_TABLE + "\n" + WEIGHTED) == (None, None)


def test_the_advert_reader_refuses_a_pro_forma_table_that_runs_on_from_the_page_before():
    assert ad(HEADING, RONW_TABLE + "\n" + WEIGHTED) == (None, None)
