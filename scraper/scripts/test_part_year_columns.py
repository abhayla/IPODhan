"""A half year named beside its year is never read as a full year (row E-hrs-halfyear-filed-as-full-year).

Stacked headings (the mark on another row than the years) are row E-part-period-stacked-heading.
"""
import pytest

import kpi_table
import kpi_table_layout

# HRS Aluglaze RHP, PDF page 131 (lines as the text layer gives them).
HRS = """Particulars HY 2025-26* FY 2024-25 FY 2023-24 FY 2022-23
RoE (%) (7) 20.28 34.24 19.71 18.92
Debt To Equity Ratio(8) 1.67 1.92 2.45 2.19
RoCE (%)(9) 11.52 15.97 10.58 6.88"""


def _rows(table):
    # The same table printed twice: the reader keeps a figure only when two places state it.
    pages = [(1, "Restated KPIs of our Company 2025\n" + table), (2, "The KPIs above are restated.\n" + table)]
    rows, _refused = kpi_table.period_rows(pages)
    return {r["periodEnd"]: r for r in rows}


def _words(line, x, top):
    out = []
    for part in line.split(" "):
        out.append((x, x + 5 * len(part), top, top + 10, part))
        x += 5 * len(part) + 3
    return out


# Both readers together, as the extractor runs them: a text refusal must not be refilled by word position.
def _both(columns, label="Particulars", title=None):
    ws = _words("Restated KPIs 2025", 20, 20)
    if title:
        ws += _words(title[1], title[0], 32)
    ws += _words(label, 20, 44) + [w for x, c in zip((250, 340, 430), columns) for w in _words(c, x, 44)]
    ws += _words("RoE (%)", 20, 70) + [w for x, v in zip((250, 340, 430), ("20.28", "34.24", "19.71"))
                                        for w in _words(v, x, 70)]
    text = "\n".join(r.text for r in kpi_table_layout.build_rows(ws))
    rows, _ = kpi_table_layout.period_rows([{"i": n, "words": ws, "text": text} for n in (1, 2)])
    return {r["periodEnd"]: r.get("roe") for r in rows if r.get("roe") is not None}


FULL_YEARS = {"2025-03-31": 34.24, "2024-03-31": 19.71}


def test_hrs_gives_its_full_years_and_no_year_ending_march_2026():
    rows = _rows(HRS)
    assert "2026-03-31" not in rows
    latest = rows["2025-03-31"]
    assert (latest["roe"], latest["roce"], latest["debtToEquity"]) == (34.24, 15.97, 1.92)
    assert rows["2024-03-31"]["roe"] == 19.71


@pytest.mark.parametrize("mark", [
    "HY 2025-26*", "HY 2025-26 (Unaudited)", "HY FY26", "HY2025-26", "Hy 2025-26", "1H FY26", "1H 2025-26",
])
def test_hy_and_1h_beside_the_year_leave_only_that_column_out(mark):
    columns = (mark, "FY 2024-25", "FY 2023-24")
    assert _both(columns) == FULL_YEARS
    assert sorted(_rows("Particulars %s\nRoE (%%) 20.28 34.24 19.71" % " ".join(columns))) == sorted(FULL_YEARS)


@pytest.mark.parametrize("mark", [
    "H1 FY26", "H1FY26", "H1 2025-26", "Half year 2025-26", "Half-year FY 2025-26", "Half Yearly 2025-26",
])
def test_h1_and_half_year_are_never_a_full_year(mark):
    columns = (mark, "FY 2024-25", "FY 2023-24")
    assert "2026-03-31" not in _both(columns)
    assert "2026-03-31" not in _rows("Particulars %s\nRoE (%%) 20.28 34.24 19.71" % " ".join(columns))


def test_a_half_year_of_a_year_that_has_ended_is_not_that_year():
    assert sorted(_both(("HY 2023-24", "FY 2022-23", "FY 2021-22"))) == ["2022-03-31", "2023-03-31"]


@pytest.mark.parametrize("label", ["Profit and loss", "Ratios and KPIs", "Our KPIs"])
def test_the_words_of_the_label_never_hide_the_mark(label):
    assert _both(("HY 2025-26 (Unaudited)", "FY 2024-25 (Audited)", "FY 2023-24 (Audited)"), label) == FULL_YEARS


def test_a_title_that_mentions_a_half_year_keeps_the_full_years():
    full = {"2026-03-31": 20.28, **FULL_YEARS}
    columns = ("FY 2025-26", "FY 2024-25", "FY 2023-24")
    for x in (20, 250):
        for title in ("The KPIs for HY 2025-26 and FY 2024-25 are given below",
                      "Restated KPIs of our Company (HY and annual) 2025"):
            assert _both(columns, title=(x, title)) == full, (x, title)


def test_a_half_year_balance_sheet_column_confirms_no_other_years_borrowings():
    sheet = ("Restated Statement of Assets and Liabilities\n(Rs in Lakh)\n"
             "Particulars HY 2025-26 FY 2024-25 FY 2023-24\n"
             "Long-term borrowings 100.00 200.00 300.00\nShort-term borrowings 10.00 20.00 30.00")
    reads = list(kpi_table._borrowing_sums([(1, sheet)], ""))
    assert sorted(r[1] for r in reads) == [(2024, 3, 31), (2025, 3, 31)]
