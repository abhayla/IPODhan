"""OD-357: the printed average net worth, read as proof for a return on net worth. Rows of Veritas RHP page 293."""
import kpi_table as K
import kpi_table_layout as L
from test_kpi_table_layout import page, row

AT = (250, 340, 430, 520, 610)
AVERAGE = ("32,296.02", "28,511.66", "29,375.55", "25,612.75", "19,974.02")


def _page(label):
    text_rows = [
        row(20, "Key Financial Information (₹ in millions)"),
        row(40, "Particulars", ("As of and for the six months", "As of and for the Financial Year"), at=(250, 430)),
        row(52, "", ("period ended September 30,",), at=(250,)),
        row(64, "", ("2026", "2025", "2026", "2025", "2024"), at=AT),
        row(90, label, AVERAGE, at=AT),
    ]
    return page(1, *text_rows)


def _read(label):
    p = _page(label)
    return K.average_net_worth([(1, p["text"])], {1: p["words"]})


def test_full_years_are_read_in_crore_and_part_years_are_not():
    assert [(r["fiscalYear"], r["value"]) for r in _read("Average Net Worth(8)")] == [
        (2026, 2937.555), (2025, 2561.275), (2024, 1997.402)]


def test_closing_net_worth_and_average_share_capital_are_not_the_average():
    assert _read("Net Worth(7)") == []
    assert _read("Average Equity Share Capital") == []


def test_a_failing_reader_costs_only_its_own_proof(monkeypatch, capsys):
    def boom(*_args):
        raise ValueError("forced")

    monkeypatch.setattr(L, "average_reads", boom)
    assert _read("Average Net Worth(8)") == []
    assert "ValueError: forced" in capsys.readouterr().err
