"""E-eps-borrowings-revenue-read: the total borrowings a filing prints is published only when a second
place agrees, and the two borrowing rows beside it (long term and short term) can confirm or refute it.

Every fixture page is the real pdfplumber text of a public filing; the source URL is beside it.
"""
import json
import os

import pytest

import kpi_table

FIXTURES = os.path.join(os.path.dirname(__file__), "..", "tests", "fixtures", "extractor")


def pages(name):
    with open(os.path.join(FIXTURES, "%s-borrowings-pages.json" % name), encoding="utf-8") as fh:
        return [(i, t) for i, t in json.load(fh)["pages"]]


def borrowings(page_texts):
    rows = kpi_table.period_rows(page_texts)[0]
    return {r["periodEnd"]: r["totalBorrowing"] for r in rows if "totalBorrowing" in r}


def test_a_capitalisation_total_confirmed_by_the_two_borrowing_rows_is_read():
    # Rs 2,993.55 million, printed once; long term 170.66 + short term 2,822.89 on another page adds up to it.
    assert borrowings(pages("ujin"))["2026-06-30"] == 299.36


def test_a_table_total_confirmed_by_the_two_borrowing_rows_is_read():
    got = borrowings(pages("airpro"))
    assert got["2026-03-31"] == 4.97 and got["2025-03-31"] == 8.96


def test_a_total_the_two_borrowing_rows_do_not_add_up_to_is_refused():
    assert "2026-03-31" not in borrowings(pages("harit"))


def test_the_sum_of_the_two_rows_is_never_published_on_its_own():
    only_rows = [p for p in pages("ujin") if p[0] in (0, 439)]
    assert borrowings(only_rows) == {}


# The owner's three rules (coordinator, 24 Dec 2026). The pages below are made up, to fix each rule on
# its own; the real filings behind them are proven by the fixtures above.
def sheet(basis, long_term, short_term, unit="lakhs"):
    return ("RESTATED %s STATEMENT OF ASSETS AND LIABILITIES\n(Rs. in %s)\n"
            "Particulars 30-09-26 31-03-26\nLong Term Borrowings 5 %s\nShort Term Borrowings 7 %s"
            % (basis, unit, long_term, short_term))


def capitalisation(basis, total, when="as at September 30, 2026"):
    return ("RESTATED %s CAPITALISATION STATEMENT\n(Rs. in lakhs)\nPre-Issue %s\nTotal Borrowings (C) %s [*]"
            % (basis, when, total))


def read(*texts):
    return kpi_table.period_rows(list(enumerate(texts)))[0]


def figures(*texts):
    return {r["periodEnd"]: (r["totalBorrowing"], r["isConsolidated"]) for r in read(*texts)
            if "totalBorrowing" in r}


def test_a_subsidiarys_own_table_is_never_a_second_figure():
    subsidiary = ("Summary of accumulated profits or losses of our Subsidiary\n(Rs. in lakhs)\n"
                  "Particulars 30-09-26\nTotal Borrowings 500.00")
    got = figures(sheet("CONSOLIDATED", "1,000.00 900.00", "2,000.00 800.00"),
                  capitalisation("CONSOLIDATED", "3,000.00"), subsidiary)
    assert got["2026-09-30"] == (30.0, True)


def test_the_consolidated_total_wins_over_the_standalone_one():
    got = figures(sheet("CONSOLIDATED", "1,000.00 900.00", "2,000.00 800.00"),
                  sheet("STANDALONE", "100.00 90.00", "200.00 80.00"),
                  capitalisation("CONSOLIDATED", "3,000.00"), capitalisation("STANDALONE", "300.00"))
    assert got["2026-09-30"] == (30.0, True)


def test_a_standalone_sheet_never_confirms_a_figure_where_a_consolidated_one_exists():
    unlabelled = "Indebtedness\n(Rs. in lakhs)\nParticulars 30-09-26 31-03-26\nTotal Borrowings 300.00 170.00"
    got = figures(sheet("CONSOLIDATED", "1,000.00 900.00", "2,000.00 800.00"),
                  sheet("STANDALONE", "100.00 90.00", "200.00 80.00"), unlabelled)
    assert got == {}


def test_the_total_the_balance_sheet_rows_add_up_to_stands_over_a_table_that_differs():
    other = "Key Performance Indicators\n(Rs. in lakhs)\nParticulars 30-09-26 31-03-26\nTotal Borrowings 3,015.00 1,690.00"
    got = figures(sheet("CONSOLIDATED", "1,000.00 900.00", "2,000.00 800.00"),
                  capitalisation("CONSOLIDATED", "3,000.00"), other)
    assert got["2026-09-30"] == (30.0, True)
    assert "2026-03-31" not in got  # 1,690.00 is printed, and the two rows add up to 1,700.00


def test_a_capitalisation_total_is_never_dated_by_other_text_on_its_page():
    undated = ("Balance Sheet of restated summary statements\n(Rs. in lakhs)\n"
               "Long Term Borrowings 1,000.00\nShort Term Borrowings 2,000.00")
    page = ("Our lease expires on March 31, 2026\nCONSOLIDATED CAPITALISATION STATEMENT\n(Rs. in lakhs)\n"
            "Pre-Issue Post-Issue\nTotal Borrowings (C) 3,000.00 [*]")
    assert figures(undated, page) == {}


def test_a_note_reference_and_a_figure_split_after_its_first_digit_are_read():
    assert kpi_table._borrowing_values(" Annexure IV, Note 8 9 32.86 7 65.99") == [932.86, 765.99]
    assert kpi_table._borrowing_values(" IV-5 1 ,309.58 1,168.70") == [1309.58, 1168.70]


def test_an_undated_consolidated_sheet_still_stops_a_standalone_figure():
    undated = ("RESTATED CONSOLIDATED STATEMENT OF ASSETS AND LIABILITIES\n(Rs. in lakhs)\n"
               "Long Term Borrowings 1,000.00 900.00\nShort Term Borrowings 2,000.00 800.00")
    got = figures(undated, sheet("STANDALONE", "100.00 90.00", "200.00 80.00"),
                  capitalisation("STANDALONE", "300.00"))
    assert got == {}


def test_an_undated_sheet_that_does_not_add_up_to_a_total_refuses_it():
    undated = ("Restated summary of assets and liabilities\n(Rs. in lakhs)\n"
               "Long Term Borrowings 1,000.00 900.00\nShort Term Borrowings 2,000.00 800.00")
    twice = capitalisation("CONSOLIDATED", "3,100.00")
    assert figures(undated, twice, twice) == {}


def test_a_debt_notes_own_two_rows_do_not_confirm_the_total_under_them():
    note = sheet("CONSOLIDATED", "1,000.00 900.00", "2,000.00 800.00") + "\nTotal Borrowings 3,000.00 1,700.00"
    assert figures(note) == {}


def test_a_sentence_naming_consolidated_statements_does_not_label_the_figure():
    tail = "i) The aforesaid statement has been prepared as per the restated consolidated statement of profits and"
    assert kpi_table._basis_at([tail, "Total Debt 1.00"], 1) is None


def test_an_annexure_heading_names_the_accounts():
    assert kpi_table._basis_at(["Annexure I - Restated Consolidated Summary Statement of Assets"], 0) == "consolidated"


# E-gross-debt-label-unread: other names for the same total. Rows copied from the filing named.
def labelled(row, long_term="683.42", short_term="1,649.76", heading="31-03-26 31-03-25"):
    sheet_page = ("RESTATED CONSOLIDATED STATEMENT OF ASSETS AND LIABILITIES\n(Rs. in million)\n"
                  "Particulars %s\nLong Term Borrowings 5 %s 232.64\nShort Term Borrowings 7 %s 951.63"
                  % (heading, long_term, short_term))
    note = ("Notes to Restated Financial Information\n(Amount in Rs. Million, unless otherwise stated)\n"
            "Particulars 31st March 2026 31st March 2025\n%s" % row)
    return figures(sheet_page, note)


@pytest.mark.parametrize("row", [
    "Gross Debt 2,333.18 1,184.27",                       # Oswal Cables p376
    "Total fund based borrowings* (Rs. in million) 2,333.18 1184.27",  # Oswal Cables p268
    "Add: Total Debt 2,333.18 1,184.27",                  # Matangi Rubber p386
    "Debt (i) 2 ,333.18 1,184.27",                        # Travelstack Tech p336
])
def test_another_name_for_the_total_is_read_when_the_two_balance_rows_add_up_to_it(row):
    assert labelled(row)["2026-03-31"] == (233.32, True)


@pytest.mark.parametrize("row", [
    "Net Debt (A) 2,333.18 1,184.27",
    "Gross Debt 2,347.87 1,190.00",
    "Debt service coverage ratio 2,333.18 1,184.27",
    "Debt Equity Ratio 2,333.18 1,184.27",
])
def test_net_debt_another_amount_or_a_debt_ratio_is_not_read(row):
    assert "2026-03-31" not in labelled(row)


def test_another_name_alone_with_no_balance_sheet_is_not_read():
    note = ("Notes (Rs. in million)\nParticulars 31st March 2026 31st March 2025\nGross Debt 2,333.18 1,184.27")
    assert figures(note, note) == {}


# A row that names no set of accounts takes the set of the balance sheet that adds up to it.
def alone(row):
    return ("Note (Rs. in lakhs)\nParticulars 30-09-26 31-03-26\n%s" % row)


STANDALONE = sheet("STANDALONE", "500.00 400.00", "600.00 300.00")
CONSOLIDATED_ELSEWHERE = capitalisation("CONSOLIDATED", "3,000.00", when="as at June 30, 2025")


def test_a_standalone_amount_under_another_name_is_never_shown_as_consolidated():
    note = alone("Gross Debt 1,100.00 700.00")
    assert "2026-09-30" not in figures(STANDALONE, CONSOLIDATED_ELSEWHERE, note, note)


def test_a_standalone_amount_does_not_blank_a_consolidated_total():
    total = capitalisation("CONSOLIDATED", "3,000.00")
    got = figures(STANDALONE, total, total, alone("Gross Debt 1,100.00 700.00"))
    assert got["2026-09-30"] == (30.0, True)
