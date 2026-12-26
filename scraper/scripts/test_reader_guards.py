"""Cash flow (row E-cash-flow-reader-warns) and part-period (row E-part-period-guards) guards."""
import pytest

import kpi_table as K
import part_period_pnl as PP

CASH = "Restated Statement of Cash Flows\n(₹ in lakhs)\nParticulars March 31, 2026 March 31, 2025\n"


def _cash(row):
    reads = K._rows([(0, CASH + row + "\n"), (1, CASH + row + "\n")])
    return [r[2] for r in reads if r[0] == "opCashFlow"]


def test_cash_flow_row_reads_when_whole():
    assert _cash("Net Cash from Operating Activities (682.13) (2,079.89)")


@pytest.mark.parametrize("row", [
    "Net Cash from Operating Activities (682.13) (2,079.89",
    "Net Cash from/(used in) Operating Activities (A) 7 0.98 (525.01)",
    "Net cash used in/(generated from) operating activities 26,874.42 1,200.00",
])
def test_damaged_or_ambiguous_cash_row_stays_blank(row):
    assert _cash(row) == []


SPLIT = "Net Cash from Operating Activities 12 0.98 (525.01)"


def test_split_cash_figure_never_files_its_tail():
    assert _cash(SPLIT) == []


def test_split_cash_figure_is_rejoined_when_printed_whole_elsewhere():
    note = "Net cash generated from operating activities was Rs 120.98 lakhs in Fiscal 2026."
    reads = K._rows([(0, CASH + SPLIT + "\n"), (1, CASH + SPLIT + "\n"), (2, note)])
    assert [r[2] for r in reads if r[0] == "opCashFlow"] == [120.98 * 0.01, -525.01 * 0.01] * 2


def test_figure_that_only_matches_the_tail_proves_nothing():
    assert not [r for r in K._rows([(0, CASH + SPLIT + "\n"), (2, "Capital work 120.98")])
                                       if r[0] == "opCashFlow"]


def _read(metric, value, basis, page):
    return (metric, (2025, 3, 31), value, basis, page, 1, "q", metric == "opCashFlow", False)


def test_cash_flow_never_joins_a_year_of_unknown_basis():
    reads = [_read("nav", 40.0, None, p) for p in (1, 2)] + [_read("opCashFlow", 5.0, "consolidated", p) for p in (3, 4)]
    reads += [("roe", (2024, 3, 31), 10.0, "consolidated", p, 1, "q", False, False) for p in (1, 2)]
    rows, _ = K.period_rows([], reads)
    year = next(r for r in rows if r["periodEnd"] == "2025-03-31")
    assert "opCashFlow" not in year or year["isConsolidated"] is True


def _ronw(period, value, page):
    return ("ronw", period, value, None, page, 1, "q", False, False)


def test_near_figure_proves_nothing_for_a_ratio_printed_two_ways():
    year, part = (2025, 3, 31), (2025, 6, 30)
    reads = [_ronw(year, 10.0, 1), _ronw(year, 12.0, 2), _ronw(part, 1.61, 1), _ronw(part, 1.60, 2)]
    figures, _ = K.read_period_figures([], reads)
    assert (part, None) not in figures
    figures, _ = K.read_period_figures([], [_ronw(part, 1.61, 1), _ronw(part, 1.60, 2)])
    assert figures[(part, None)]["ronw"]["value"] == 1.61


HEAD = "Restated Consolidated Statement of Profit and Loss\n(₹ in lakhs)\n"


def _part(heading, rows):
    text = HEAD + heading + "\n" + rows
    pnl = {"unit": "lakhs", "unitStated": True,
           "metrics": {"revenue": {2026: 100.0, 2025: 90.0}}}
    return PP.read([(0, text), (1, text)], pnl)


ROW = "Revenue from operations 30.00 100.00 90.00\n"


@pytest.mark.parametrize("heading,end", [
    ("Particulars June 30, 2026 March 31, 2026 March 31, 2025", "2026-06-30"),
    ("Particulars 30-Jun-26 31-Mar-26 31-Mar-25", "2026-06-30"),
])
def test_part_period_after_the_newest_year_is_read(heading, end):
    assert [r["periodEnd"] for r in _part(heading, ROW)] == [end]


def test_part_period_dated_in_a_finished_year_is_refused():
    assert _part("Particulars December 31, 2024 March 31, 2026 March 31, 2025", ROW) == []


def test_dash_in_the_part_column_does_not_read_the_note_number():
    heading = "Particulars June 30, 2026 March 31, 2026 March 31, 2025"
    assert _part(heading, "Revenue from operations 27 - 100.00 90.00\n") == []


def test_part_column_of_another_basis_is_refused():
    heading = "Note Consolidated\nFor the six month period Standalone Standalone\nJune 30, 2026 March 31, 2026 March 31, 2025"
    assert _part(heading, ROW) == []


def test_part_column_of_the_newest_years_basis_is_read():
    heading = "Particulars June 30, 2026 March 31, 2026 March 31, 2025\n(Standalone) (Standalone) (Consolidated)"
    assert [r["periodEnd"] for r in _part(heading, ROW)] == ["2026-06-30"]


def test_a_dash_in_a_row_formula_is_not_an_empty_cell():
    heading = "Particulars June 30, 2026 March 31, 2026 March 31, 2025"
    row = "Revenue from operations (I - II) 30.00 100.00 90.00\n"
    assert [r["revenue"] for r in _part(heading, row)] == [0.3]


def test_two_exact_printings_still_prove_a_disputed_ratio():
    year, older = (2025, 3, 31), (2024, 3, 31)
    reads = [_ronw(older, 10.0, 1), _ronw(older, 12.0, 2), _ronw(year, 55.43, 1), _ronw(year, 55.43, 2),
             _ronw(year, 55.42, 3)]
    figures, _ = K.read_period_figures([], reads)
    assert figures[(year, None)]["ronw"]["value"] == 55.43


SPANNED = "Particulars June 30, 2026 March 31, 2026 March 31, 2025\nParticulars Consolidated Standalone"


def _placed(standalone_at):
    """Three columns centred at 320, 400 and 480; "Consolidated" and "Standalone" centred where given."""
    words = [(w - 20, w + 20, 10, 16, t) for w, t in (standalone_at[0], standalone_at[1])]
    words += [(x - 15, x + 15, 30, 36, t) for x, t in ((320, "30.00"), (400, "100.00"), (480, "90.00"))]
    return {0: words, 1: words}


def _spanned(words):
    pnl = {"unit": "lakhs", "unitStated": True, "metrics": {"revenue": {2026: 100.0, 2025: 90.0}}}
    text = HEAD + SPANNED + "\n" + ROW
    return PP.read([(0, text), (1, text)], pnl, words)


def test_spanning_basis_label_without_positions_stays_blank():
    assert _spanned(None) == []


def test_spanning_basis_label_over_the_part_column_only_stays_blank():
    assert _spanned(_placed(((320, "Consolidated"), (440, "Standalone")))) == []


def test_spanning_basis_label_covering_the_part_and_newest_year_reads():
    assert _spanned(_placed(((360, "Consolidated"), (480, "Standalone"))))
