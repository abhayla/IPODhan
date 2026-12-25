"""Figures printed once, handed to the Chittorgarh filing gate (row E-cg-fill-filing-gate)."""
import kpi_unconfirmed as U

HEAD = "Key performance indicators\nParticulars March 31, 2026 March 31, 2025\n"


def pages(*texts):
    return [{"i": i, "text": t} for i, t in enumerate(texts)]


def test_a_figure_printed_once_is_listed_with_its_row_period_and_page():
    got = U.records(pages(HEAD + "Return on Capital Employed (%) 48.37% 56.09%"))
    assert {"field": "roce", "period_end": "2026-03-31", "basis": None, "value": 48.37, "unit": "percent",
            "page": 0, "row": "Return on Capital Employed (%) 48.37% 56.09%"} in got


def test_two_places_that_differ_are_not_listed():
    assert not U.records(pages(HEAD + "Return on Capital Employed (%) 48.37% 56.09%",
                               HEAD + "Return on Capital Employed (%) 40.00% 50.00%"))


def basis(name, value):
    return ("Restated %s financial information\n" % name) + HEAD \
        + "Return on Capital Employed (%%) %s 56.09%%" % value


def listed(got):
    return [r["value"] for r in got if r["period_end"] == "2026-03-31"]


def test_a_difference_in_one_set_of_accounts_lists_neither():
    assert not listed(U.records(pages(basis("consolidated", "48.37%"), basis("consolidated", "40.00%"),
                                      basis("standalone", "40.00%"))))


def test_a_standalone_figure_is_not_listed_beside_a_consolidated_one():
    assert listed(U.records(pages(basis("consolidated", "48.37%"), basis("standalone", "40.00%")))) == [48.37]


def test_an_impossible_ratio_is_not_listed():
    assert not listed(U.records(pages(HEAD + "Return on Capital Employed (%) 4837.00% 56.09%")))


def test_a_return_on_negative_worth_is_not_listed():
    text = HEAD + "Return on Capital Employed (%) 48.37% 56.09%\nNet Asset Value per Equity Share -5.00 4.00"
    assert not [r for r in U.records(pages(text)) if r["field"] == "roce" and r["period_end"] == "2026-03-31"]


def test_a_short_row_under_a_six_month_heading_is_not_shifted_into_the_fiscal_years():
    # Oswal Cables p56: the third figure wrapped below, so three figures met three fiscal headings.
    text = ("Key performance indicators\nParticulars Metric Six months Fiscal 2026 Fiscal 2025 Fiscal 2024\n"
            "period ended\nSeptember 30,\n2026\nPAT Margin % 6.73 4.62 4.66 5.30\n"
            "Return on Equity % 24.33% 21.05% 33.87%\n27.42")
    assert not [r for r in U.records(pages(text)) if r["field"] == "roe"]


def roe(text):
    return [r["value"] for r in U.records(pages("Key performance indicators\n" + text)) if r["field"] == "roe"]


SHORT = "Return on Equity (%) 24.33% 27.42% 33.87%\n21.05"


def test_a_short_row_is_refused_however_the_part_period_is_written():
    for heading in ("Particulars Period ended Fiscal 2026 Fiscal 2025 Fiscal 2024\nSeptember 30, 2026",
                    "Particulars As at\nFiscal 2026 Fiscal 2025 Fiscal 2024\nSeptember 30, 2026",
                    "Particulars Period ended Fiscal 2026 Fiscal 2025 Fiscal 2024\nJuly 31, 2026",
                    "Particulars H1 2027 Fiscal 2026 Fiscal 2025 Fiscal 2024"):
        assert not roe(heading + "\n" + SHORT), heading


def test_a_short_row_never_takes_the_heading_of_a_table_above():
    text = ("Particulars Fiscal 2026 Fiscal 2025 Fiscal 2024\nRevenue 1.00 2.00 3.00\n"
            "Particulars September 30, 2026 Fiscal 2026 Fiscal 2025 Fiscal 2024\n" + SHORT)
    assert not roe(text)


ABOVE = ("Particulars Fiscal 2025 Fiscal 2024 Fiscal 2023\nRevenue 1.00 2.00 3.00\nEBITDA 1.00 2.00 3.00\n"
         "PAT 1.00 2.00 3.00\nNet worth 1.00 2.00 3.00\nBorrowings 1.00 2.00 3.00\nKey performance indicators\n")
ROW = "Revenue 4.00 1.00 2.00 3.00\nReturn on Equity (%) 11.11% 22.22% 33.33%"


def test_a_part_period_heading_between_keeps_a_table_above_from_dating_the_row():
    for head in ("Particulars September 30, March 31, March 31, March 31,\n2025 2025 2024 2023",
                 "Particulars H1 FY26 FY25 FY24 FY23",
                 "Particulars H1 Fiscal 2026 Fiscal 2025 Fiscal 2024 Fiscal 2023",
                 "Particulars Six months ended Fiscal Fiscal Fiscal\nSeptember 30, 2025 2025 2024 2023",
                 "Particulars 30th\nSeptember, Fiscal 2025 Fiscal 2024 Fiscal 2023\n2025"):
        assert not roe(ABOVE + head + "\n" + ROW), head


def test_an_abbreviated_part_month_is_not_read_as_march():
    for month in ("Sept 30, 2025", "Dec 31, 2025"):
        text = ("Particulars %s March 31, 2025 March 31, 2024 March 31, 2023\n" % month) \
            + "Return on Equity (%) 11.11% 22.22% 33.33%"
        assert not roe(text), month


def test_a_figure_the_filing_prints_twice_still_confirms():
    # The RHP and the prospectus print the same row: the gate must not lose the reading.
    row = HEAD + "Return on Capital Employed (%) 48.37% 56.09%"
    got = U.records(pages(row, row))
    assert [r["value"] for r in got if r["field"] == "roce" and r["period_end"] == "2026-03-31"] == [48.37]


def test_a_short_row_is_not_listed_whatever_the_heading_calls_the_part_period():
    for part in ("H1FY27", "9MFY26", "Q1FY26", "1HFY26", "HY26", "Sep25"):
        head = "Particulars Metric %s FY2026 FY2025 FY2024\n" % part
        wrapped = head + "Return on Equity % 24.33% 21.05% 33.87%\n27.42"
        beside_a_full_row = head + "PAT Margin % 6.73 4.62 4.66 5.30\nReturn on Equity % 24.33% 21.05% 33.87%"
        assert not roe(wrapped), part
        assert not roe(beside_a_full_row), part


def test_a_day_before_may_is_a_part_period():
    for day in ("31 May 2026", "31st May 2026"):
        text = ("Particulars Period ended Fiscal 2026 Fiscal 2025 Fiscal 2024\n%s\n" % day) \
            + "Return on Equity % 24.33% 21.05% 33.87%\n27.42"
        assert not roe(text), day


WRAPPED = ("Key performance indicators\nParticulars H1FY27 FY2026 FY2025 FY2024\nPAT Margin (%) 6.73% 4.62% 4.66% 5.30%\n"
           "Return on Capital Employed (%){}24.33% 21.05% 33.87%\n27.42%\nEBITDA Margin (%) 9.10% 8.20% 7.90% 7.10%")


def test_the_short_row_is_found_when_its_label_has_a_line_of_its_own_or_an_earlier_line_repeats_part_of_it():
    for head, gap in (("", "\n"), ("2\n", " "), ("%\n", " "), ("2\n", "\n")):
        got = U.records(pages(head + WRAPPED.format(gap)))
        assert not [r for r in got if r["field"] == "roce"], (head, gap)


def test_a_wrapped_whole_number_cell_is_seen_too():
    text = ("Particulars H1FY27 FY2026 FY2025 FY2024\nTotal income 2,100 2,000 1,900 1,800\n"
            "Return on Net Worth 1,234 1,100 900\n1,405")
    assert U._short_row(text, "Return on Net Worth 1,234 1,100 900")
