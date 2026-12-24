"""Figures printed once, handed to the Chittorgarh filing gate (row E-cg-fill-filing-gate)."""
import kpi_unconfirmed as U

HEAD = "Key performance indicators\nParticulars March 31, 2026 March 31, 2025\n"


def pages(*texts):
    return [{"i": i, "text": t} for i, t in enumerate(texts)]


def test_a_figure_printed_once_is_listed_with_its_row_period_and_page():
    got = U.records(pages(HEAD + "Return on Capital Employed (%) 48.37% 56.09%"))
    assert {"field": "roce", "period_end": "2026-03-31", "basis": None, "value": 48.37, "unit": "percent",
            "page": 0, "row": "Return on Capital Employed (%) 48.37% 56.09%"} in got


def test_a_figure_two_places_print_is_not_listed():
    row = HEAD + "Return on Capital Employed (%) 48.37% 56.09%"
    assert not U.records(pages(row, row))


def test_two_places_that_differ_are_not_listed():
    assert not U.records(pages(HEAD + "Return on Capital Employed (%) 48.37% 56.09%",
                               HEAD + "Return on Capital Employed (%) 40.00% 50.00%"))
